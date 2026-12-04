// Write-ahead log: length-prefixed CRC32 frames + SHA-256 hash chain.
// Corruption classification (R21-03): INCOMPLETE_TAIL / CORRUPTED_RECORD /
// CHAIN_OR_SEQUENCE_BREAK / STALE_EPOCH_TAIL (P2-R3). Only a demonstrably
// incomplete final frame, or a validly-formed frame from a superseded
// authority epoch at the tail, may be truncated; complete-but-invalid
// frames block writes.
//
// Epoch fencing (P2-R3 + review #4 R3): every frame written by a current
// writer carries the writer's authority epoch, covered by the record
// hash. Appends run inside a wal flock critical section with the epoch
// check inside it (see wal-lock.ts), so a superseded writer aborts with
// zero bytes instead of racing the check. Recovery additionally requires
// epochs to be monotonic non-decreasing (legacy epoch-less frames only
// as a prefix, treated as epoch 0); stale frames physically before a
// successor frame are excised or accepted-as-history per the successor's
// chain shape — a successor's ACKed frame is never truncated. A stale
// writer's frame can therefore never become history after a successor's
// frame, even if it is chain-valid in isolation.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { crc32, sha256Hex } from './hash.js';
import { AetherError, ERR } from './errors.js';
import { canonicalStringify } from './serialize.js';
import type { WalRecord } from './executor.js';

export interface WalFrame {
  logSeq: number;
  prevHash: string;
  recordHash: string;
  /** Writer authority epoch (P2-R3). Absent on pre-epoch legacy frames. */
  epoch?: number;
  /**
   * Wall-clock ms at append (F2 timeline). Envelope metadata only —
   * deliberately outside computeRecordHash so identical records keep
   * identical hashes across executors (epoch excision relies on it).
   */
  ts?: number;
  record: WalRecord;
}

export type CorruptionClass = 'INCOMPLETE_TAIL' | 'CORRUPTED_RECORD' | 'CHAIN_OR_SEQUENCE_BREAK' | 'STALE_EPOCH_TAIL';

export interface WalExcision {
  class: 'STALE_EPOCH_EXCISED';
  segmentId: number;
  startOffset: number;
  endOffset: number;
  epoch: number;
  logSeq: number;
}

export interface WalScanResult {
  frames: WalFrame[];
  corruption?: { class: CorruptionClass; segmentId: number; offset: number; detail: string };
  /** Stale-epoch frames bypassed by successor frames (R3 excision defense). */
  excisions?: WalExcision[];
  /** Stale-epoch frames a successor built upon, accepted as history. */
  acceptedStaleHistory?: { segmentId: number; offset: number; epoch: number; logSeq: number }[];
  /** Position after the last valid frame. */
  endSegmentId: number;
  endOffset: number;
  lastLogSeq: number;
  lastHash: string;
}

export const GENESIS_HASH = '0'.repeat(64);

export function segmentName(id: number): string {
  return `wal-${String(id).padStart(6, '0')}.log`;
}

export function computeRecordHash(prevHash: string, logSeq: number, record: WalRecord, epoch?: number): string {
  // Epoch-bearing frames bind the writer epoch into the hash chain; legacy
  // frames (no epoch field) verify with the original formula.
  return epoch === undefined
    ? sha256Hex(`${prevHash}:${logSeq}:${canonicalStringify(record)}`)
    : sha256Hex(`${prevHash}:${logSeq}:e${epoch}:${canonicalStringify(record)}`);
}

export function encodeFrame(frame: WalFrame): Buffer {
  const payload = Buffer.from(JSON.stringify(frame), 'utf8');
  const out = Buffer.alloc(4 + payload.length + 4);
  out.writeUInt32LE(payload.length, 0);
  payload.copy(out, 4);
  out.writeUInt32LE(crc32(payload), 4 + payload.length);
  return out;
}

export interface WalHooks {
  /** Called at append entry, BEFORE the critical section is acquired (LOCK-T17 pause point). */
  beforeAppend?: () => void;
  /**
   * Called INSIDE the critical section after the epoch check passed,
   * before the frame is handed to the lock holder (LOCK-T19a/T20 pause
   * point: writer in-section, not yet written).
   */
  inCsAfterEpochCheck?: () => void;
  /** Called with the encoded frame before writing; may write partial bytes itself and throw. Direct (unguarded) mode only. */
  midFrameWrite?: (segmentPath: string, frameBytes: Buffer) => void;
  /**
   * Direct mode: after writeAllSync, before fsync. Guarded mode: after
   * the helper's durable append + section release, before fence #2
   * (LOCK-T14/T16 kill-watchdog point; firing inside the section would
   * deadlock against the successor's in-section epoch++).
   */
  afterWriteBeforeFsync?: () => void;
  fsyncFailure?: boolean;
}

/** Critical-section guard for WAL appends (P2 review #4 R3). */
export interface WalAppendGuard {
  lock?: import('./wal-lock.js').WalLock;
  /** Authority epoch check executed INSIDE the critical section. */
  epochCheck?: () => void;
}

/**
 * Write the full buffer or throw. fs.writeSync may write partially (e.g.
 * RLIMIT_FSIZE / disk full mid-frame); an unchecked partial write followed
 * by a successful fsync would ACK a truncated frame that recovery then
 * drops — a lost acknowledged commit (found by LOCK-T09 fault injection).
 */
export function writeAllSync(fd: number, bytes: Buffer | string): void {
  const buf = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes;
  let written = 0;
  while (written < buf.length) {
    const n = fs.writeSync(fd, buf, written, buf.length - written);
    if (n <= 0) throw new Error(`write made no progress at ${written}/${buf.length} bytes`);
    written += n;
  }
}

export class WalWriter {
  private fd: number;
  segmentId: number;
  offset: number;
  lastLogSeq: number;
  lastHash: string;
  /** Authority epoch stamped into every frame (P2-R3). */
  readonly epoch: number;
  private dir: string;
  private hooks: WalHooks;
  private maxSegmentBytes: number;
  private guard: WalAppendGuard;
  /** True when a WalLock guard is present: the lock holder writes (review #5). */
  private get guarded(): boolean { return this.guard.lock !== undefined; }

  constructor(dir: string, start: { segmentId: number; offset: number; lastLogSeq: number; lastHash: string; epoch?: number }, hooks: WalHooks = {}, maxSegmentBytes = 8 * 1024 * 1024, guard: WalAppendGuard = {}) {
    this.dir = dir;
    this.segmentId = start.segmentId;
    this.offset = start.offset;
    this.lastLogSeq = start.lastLogSeq;
    this.lastHash = start.lastHash;
    this.epoch = start.epoch ?? 0;
    this.hooks = hooks;
    this.maxSegmentBytes = maxSegmentBytes;
    this.guard = guard;
    fs.mkdirSync(dir, { recursive: true });
    // Make the recovered prefix durable before serving: a predecessor may
    // have died after writeSync but before fsync, leaving a complete
    // frame only in the page cache. Recovery may ACK retries from its
    // rebuilt terminal table, so the prefix must survive power loss too.
    if (this.guarded) {
      // The lock holder creates+fsyncs the segment (holder == writer).
      // Recovery constructs the writer inside the takeover section; a
      // standalone writer takes the section briefly for this fsync.
      const lock = this.guard.lock!;
      const segPath = path.join(dir, segmentName(this.segmentId));
      if (lock.isHeld) lock.fsyncSegment(segPath);
      else { lock.acquire(15000); try { lock.fsyncSegment(segPath); } finally { lock.release(); } }
      this.fd = -1;
    } else {
      // 'a' = O_APPEND: every write lands atomically at the current EOF,
      // so two writers can never interleave bytes inside a frame.
      this.fd = fs.openSync(path.join(dir, segmentName(this.segmentId)), 'a');
      fs.fsyncSync(this.fd);
    }
  }

  /** Actual current segment size (external-change detection). */
  currentSize(): number {
    if (this.guarded) {
      const p = path.join(this.dir, segmentName(this.segmentId));
      return fs.existsSync(p) ? fs.statSync(p).size : 0;
    }
    return fs.fstatSync(this.fd).size;
  }

  /**
   * Append + fsync. Throws on any failure; caller must not apply.
   * Guarded mode (review #5): the frame is written by the lock holder
   * inside the wal flock critical section — epoch-file check, size
   * check, write and fsync all execute in the holder process, so the
   * flock can never be released while a write may still occur. The
   * Host-side epochCheck (fence #1) runs first inside the section;
   * the holder re-checks the epoch file authoritatively.
   * Direct mode: verifies the segment size still equals our offset
   * before writing (WAL_EXTERNAL_CHANGE on mismatch).
   */
  append(record: WalRecord): WalFrame {
    // LOCK-T17 pause point: at the real write boundary, before the
    // critical section is acquired.
    this.hooks.beforeAppend?.();
    if (!this.guarded) return this.appendDirect(record);
    const lock = this.guard.lock!;
    lock.acquire();
    let frame: WalFrame;
    try {
      this.guard.epochCheck?.();
      // LOCK-T19a/T20 pause point: in-section, epoch check passed,
      // frame not yet handed to the holder.
      this.hooks.inCsAfterEpochCheck?.();
      const logSeq = this.lastLogSeq + 1;
      const recordHash = computeRecordHash(this.lastHash, logSeq, record, this.epoch);
      frame = { logSeq, prevHash: this.lastHash, recordHash, epoch: this.epoch, ts: Date.now(), record };
      const bytes = encodeFrame(frame);
      const segPath = path.join(this.dir, segmentName(this.segmentId));
      const newSize = lock.appendFrame(segPath, this.offset, this.epoch, bytes, { nofsync: this.hooks.fsyncFailure === true });
      this.offset = newSize;
      this.lastLogSeq = logSeq;
      this.lastHash = recordHash;
      if (this.offset >= this.maxSegmentBytes) this.rotate();
    } finally {
      lock.release();
    }
    // Guarded position of the T14/T16 hook: frame durable, section
    // released, fence #2 (store) not yet run.
    this.hooks.afterWriteBeforeFsync?.();
    return frame;
  }

  private appendDirect(record: WalRecord): WalFrame {
    const actual = this.currentSize();
    if (actual !== this.offset) {
      throw new AetherError(ERR.WAL_EXTERNAL_CHANGE, `WAL segment size ${actual} != expected offset ${this.offset} (external writer)`);
    }
    const logSeq = this.lastLogSeq + 1;
    const recordHash = computeRecordHash(this.lastHash, logSeq, record, this.epoch);
    const frame: WalFrame = { logSeq, prevHash: this.lastHash, recordHash, epoch: this.epoch, ts: Date.now(), record };
    const bytes = encodeFrame(frame);
    const segPath = path.join(this.dir, segmentName(this.segmentId));
    if (this.hooks.midFrameWrite) this.hooks.midFrameWrite(segPath, bytes);
    writeAllSync(this.fd, bytes);
    this.hooks.afterWriteBeforeFsync?.();
    if (this.hooks.fsyncFailure) throw new Error('injected fsync failure');
    fs.fsyncSync(this.fd);
    this.offset += bytes.length;
    this.lastLogSeq = logSeq;
    this.lastHash = recordHash;
    if (this.offset >= this.maxSegmentBytes) this.rotate();
    return frame;
  }

  rotate(): void {
    if (!this.guarded) fs.closeSync(this.fd);
    this.segmentId += 1;
    this.offset = 0;
    if (!this.guarded) this.fd = fs.openSync(path.join(this.dir, segmentName(this.segmentId)), 'a');
    // Guarded: the holder creates the new segment on its first APPEND.
  }

  close(): void {
    if (this.fd >= 0) { try { fs.closeSync(this.fd); } catch { /* already closed */ } }
  }
}

export function listSegments(dir: string): number[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => /^wal-\d{6}\.log$/.test(f))
    .map((f) => parseInt(f.slice(4, 10), 10))
    .sort((a, b) => a - b);
}

type ParsedFrame =
  | { ok: true; frame: WalFrame; byteLen: number }
  | { ok: false; class: 'INCOMPLETE_TAIL' | 'CORRUPTED_RECORD'; detail: string };

/** Parse + CRC/hash-validate one frame at `offset`. Pure; no epoch/chain policy. */
function parseFrameAt(data: Buffer, offset: number): ParsedFrame {
  const remaining = data.length - offset;
  if (remaining < 4) return { ok: false, class: 'INCOMPLETE_TAIL', detail: 'truncated length prefix' };
  const len = data.readUInt32LE(offset);
  if (remaining < 4 + len + 4) {
    return { ok: false, class: 'INCOMPLETE_TAIL', detail: `frame declares ${len} payload bytes, only ${remaining - 4} available` };
  }
  const payload = data.subarray(offset + 4, offset + 4 + len);
  const storedCrc = data.readUInt32LE(offset + 4 + len);
  if (crc32(payload) !== storedCrc) {
    return { ok: false, class: 'CORRUPTED_RECORD', detail: 'CRC32 mismatch on complete frame' };
  }
  let frame: WalFrame;
  try {
    frame = JSON.parse(payload.toString('utf8')) as WalFrame;
  } catch {
    return { ok: false, class: 'CORRUPTED_RECORD', detail: 'payload JSON unparseable despite valid CRC' };
  }
  const recomputed = computeRecordHash(frame.prevHash, frame.logSeq, frame.record, frame.epoch);
  if (recomputed !== frame.recordHash) {
    return { ok: false, class: 'CORRUPTED_RECORD', detail: 'recordHash mismatch (tampered or corrupted payload)' };
  }
  return { ok: true, frame, byteLen: 4 + len + 4 };
}

/**
 * Scan WAL from an anchor (segment+offset, expected next logSeq + prevHash).
 * Returns valid frames up to the first corruption, classified.
 *
 * Epoch monotonicity (P2-R3, floor semantics corrected in review #5):
 * staleness is judged against the RUNNING MAXIMUM epoch of accepted
 * frames (starting at 0), never against the checkpoint manifest floor
 * alone. A hash-valid frame that chains onto the accepted prefix in
 * epoch-monotonic order is legitimate history even when its epoch is
 * below the manifest floor (it was ACKed before the checkpoint that
 * recorded the floor, or written by the pre-takeover authority inside
 * its valid window) and is never truncated; such frames are recorded
 * in acceptedStaleHistory. Legacy epoch-less frames are accepted only
 * as a prefix before any epoch-bearing frame. The first regression —
 * a CRC+hash-valid frame whose epoch is below the running maximum, or
 * a legacy frame after epoch frames — is STALE_EPOCH_TAIL: recovery
 * truncates there and accepts nothing after it. Hash-invalid frames
 * stay CORRUPTED_RECORD (never silently dropped). STALE_EPOCH_TAIL in
 * a non-final segment cannot be truncated safely and is reported as
 * CHAIN_OR_SEQUENCE_BREAK (write-blocked).
 *
 * Excision defense (P2 review #4 R3, defense-in-depth behind the append
 * critical section): when superseded frames sit physically before a
 * successor frame, recovery must never sacrifice the successor's ACKed
 * frame. Successor shapes recognized within the same segment:
 *  - bypass: a later frame chains directly onto the accepted prefix
 *    (prevHash == prefix hash, logSeq == expected) with a higher epoch
 *    than every intervening frame -> the intervening frames are
 *    excised (STALE_EPOCH_EXCISED) and scanning continues. Detected
 *    whether the intervening frames are epoch-stale, chain-valid but
 *    bypassed, or chain-broken.
 *  - built-upon: stale frames chain from the prefix and a later
 *    epoch-valid frame chains onto them (successor recovered including
 *    them) -> they are accepted as history.
 * Iron rule: a hash-valid frame that chains onto the accepted prefix
 * in epoch-monotonic order is never truncated. Anything else keeps
 * the previous classifications. Excision is applied physically by the
 * store via the lock holder, then the WAL is rescanned.
 */
export function scanWal(
  dir: string,
  anchor: { segmentId: number; offset: number; nextLogSeq: number; prevHash: string; epochFloor?: number },
): WalScanResult {
  const frames: WalFrame[] = [];
  const excisions: WalExcision[] = [];
  const acceptedStaleHistory: { segmentId: number; offset: number; epoch: number; logSeq: number }[] = [];
  let expectedSeq = anchor.nextLogSeq;
  let prevHash = anchor.prevHash;
  let endSegmentId = anchor.segmentId;
  let endOffset = anchor.offset;
  // Running maximum of accepted frame epochs (review #5 floor fix): the
  // manifest floor never truncates a chain-valid monotonic frame.
  let runningMax = 0;
  const floor = anchor.epochFloor ?? 0;
  let seenEpochFrame = false;
  const segments = listSegments(dir).filter((id) => id >= anchor.segmentId);
  const finish = (extra: Partial<WalScanResult> = {}): WalScanResult => ({
    frames,
    ...(excisions.length > 0 ? { excisions } : {}),
    ...(acceptedStaleHistory.length > 0 ? { acceptedStaleHistory } : {}),
    endSegmentId, endOffset, lastLogSeq: expectedSeq - 1, lastHash: prevHash,
    ...extra,
  });
  for (const segId of segments) {
    const segPath = path.join(dir, segmentName(segId));
    const data = fs.readFileSync(segPath);
    let offset = segId === anchor.segmentId ? anchor.offset : 0;
    const isLastSegment = segId === segments[segments.length - 1];
    const staleTail = (detail: string): WalScanResult => isLastSegment
      ? finish({ corruption: { class: 'STALE_EPOCH_TAIL', segmentId: segId, offset, detail }, endSegmentId: segId, endOffset: offset })
      : finish({ corruption: { class: 'CHAIN_OR_SEQUENCE_BREAK', segmentId: segId, offset, detail: `${detail} (non-final segment; cannot truncate)` }, endSegmentId: segId, endOffset: offset });
    const isStale = (f: WalFrame): boolean =>
      f.epoch === undefined ? seenEpochFrame : f.epoch < runningMax;
    // Look ahead within this segment for a successor-bypass shape: a
    // later frame chaining onto the accepted prefix (prevHash/expectedSeq
    // as of now) whose epoch exceeds every intervening frame's epoch.
    // Returns the index into `ahead` of the bypass frame, or -1.
    const findBypass = (ahead: { frame: WalFrame; start: number; byteLen: number }[]): number => {
      for (let i = 1; i < ahead.length; i++) {
        const f = ahead[i]!.frame;
        if (f.prevHash === prevHash && f.logSeq === expectedSeq && f.epoch !== undefined) {
          const allSuperseded = ahead.slice(0, i).every((a) => (a.frame.epoch ?? 0) < f.epoch!);
          if (allSuperseded) return i;
          return -1;
        }
      }
      return -1;
    };
    const lookAhead = (from: number): { frame: WalFrame; start: number; byteLen: number }[] => {
      const ahead: { frame: WalFrame; start: number; byteLen: number }[] = [];
      let probe = from;
      while (probe < data.length && ahead.length < 16) {
        const p = parseFrameAt(data, probe);
        if (!p.ok) break;
        ahead.push({ frame: p.frame, start: probe, byteLen: p.byteLen });
        probe += p.byteLen;
      }
      return ahead;
    };
    const exciseAhead = (ahead: { frame: WalFrame; start: number; byteLen: number }[], count: number): void => {
      for (let i = 0; i < count; i++) {
        const a = ahead[i]!;
        excisions.push({
          class: 'STALE_EPOCH_EXCISED', segmentId: segId,
          startOffset: a.start, endOffset: a.start + a.byteLen,
          epoch: a.frame.epoch ?? 0, logSeq: a.frame.logSeq,
        });
      }
    };
    while (offset < data.length) {
      const parsed = parseFrameAt(data, offset);
      if (!parsed.ok) {
        if (parsed.class === 'INCOMPLETE_TAIL' && isLastSegment) {
          return finish({ corruption: { class: 'INCOMPLETE_TAIL', segmentId: segId, offset, detail: parsed.detail }, endSegmentId: segId, endOffset: offset });
        }
        const cls = parsed.class === 'INCOMPLETE_TAIL' ? 'CHAIN_OR_SEQUENCE_BREAK' : parsed.class;
        const detail = parsed.class === 'INCOMPLETE_TAIL' ? `${parsed.detail} in non-final segment` : parsed.detail;
        return finish({ corruption: { class: cls, segmentId: segId, offset, detail }, endSegmentId: segId, endOffset: offset });
      }
      const frame = parsed.frame;
      // Epoch monotonicity before chain checks: a superseded writer's
      // frame typically also breaks seq/chain, but its defining property
      // is the regressed epoch.
      if (isStale(frame)) {
        const detail = frame.epoch === undefined
          ? 'legacy epoch-less frame after epoch-bearing frames (epoch regression to 0)'
          : `frame epoch ${frame.epoch} < running maximum epoch ${runningMax} (superseded writer)`;
        const ahead = lookAhead(offset);
        // Built-upon: stale frames chain from the prefix and an
        // epoch-valid frame chains onto them -> accept as history.
        let curHash = prevHash;
        let curSeq = expectedSeq;
        let builtUpon = -1;
        for (let i = 0; i < ahead.length; i++) {
          const f = ahead[i]!.frame;
          if (f.prevHash !== curHash || f.logSeq !== curSeq) break;
          curHash = f.recordHash;
          curSeq += 1;
          if (f.epoch !== undefined && f.epoch >= runningMax) { builtUpon = i; break; }
        }
        if (builtUpon > 0) {
          for (let i = 0; i <= builtUpon; i++) {
            const a = ahead[i]!;
            frames.push(a.frame);
            if (isStale(a.frame) || (a.frame.epoch !== undefined && a.frame.epoch < floor)) {
              acceptedStaleHistory.push({ segmentId: segId, offset: a.start, epoch: a.frame.epoch ?? 0, logSeq: a.frame.logSeq });
            }
            if (a.frame.epoch !== undefined) {
              seenEpochFrame = true;
              runningMax = Math.max(runningMax, a.frame.epoch);
            }
            prevHash = a.frame.recordHash;
            expectedSeq += 1;
            offset = a.start + a.byteLen;
            endSegmentId = segId;
            endOffset = offset;
          }
          continue;
        }
        // Bypass: a later successor frame chains onto the accepted
        // prefix -> excise the intervening superseded frames.
        const bypass = findBypass(ahead);
        if (bypass > 0) {
          exciseAhead(ahead, bypass);
          offset = ahead[bypass]!.start;
          continue;
        }
        return staleTail(detail);
      }
      if (frame.logSeq !== expectedSeq || frame.prevHash !== prevHash) {
        // Chain/seq mismatch: a successor frame further ahead may still
        // chain onto the accepted prefix (intervening frames superseded
        // by epoch) -> excise the intervening frames, keep the successor.
        const ahead = lookAhead(offset);
        const bypass = findBypass(ahead);
        if (bypass > 0) {
          exciseAhead(ahead, bypass);
          offset = ahead[bypass]!.start;
          continue;
        }
        const detail = frame.logSeq !== expectedSeq
          ? `logSeq ${frame.logSeq} != expected ${expectedSeq}`
          : 'prevHash does not match previous recordHash';
        return finish({ corruption: { class: 'CHAIN_OR_SEQUENCE_BREAK', segmentId: segId, offset, detail }, endSegmentId: segId, endOffset: offset });
      }
      // Chain-valid frame: a later successor frame may bypass THIS frame
      // (re-chain onto the current prefix with a higher epoch) — the
      // floor-0 interleaving where the superseded frame is not yet
      // epoch-stale. Excise the bypassed frames, keep the successor.
      {
        const ahead = lookAhead(offset);
        const bypass = findBypass(ahead);
        if (bypass > 0) {
          exciseAhead(ahead, bypass);
          offset = ahead[bypass]!.start;
          continue;
        }
      }
      frames.push(frame);
      if (frame.epoch !== undefined) {
        seenEpochFrame = true;
        // Chain-valid monotonic history below the manifest floor: kept,
        // recorded, never truncated (review #5 floor fix).
        if (frame.epoch < floor) {
          acceptedStaleHistory.push({ segmentId: segId, offset, epoch: frame.epoch, logSeq: frame.logSeq });
        }
        runningMax = Math.max(runningMax, frame.epoch);
      }
      prevHash = frame.recordHash;
      expectedSeq += 1;
      offset += parsed.byteLen;
      endSegmentId = segId;
      endOffset = offset;
    }
    endSegmentId = segId;
    endOffset = data.length;
  }
  return finish();
}

/** Compute a segment's bytes with excised ranges removed (pure read). */
export function excisedSegmentBytes(dir: string, segmentId: number, ranges: WalExcision[]): Buffer {
  const segPath = path.join(dir, segmentName(segmentId));
  const data = fs.readFileSync(segPath);
  const sorted = [...ranges].sort((a, b) => a.startOffset - b.startOffset);
  const parts: Buffer[] = [];
  let cursor = 0;
  for (const r of sorted) {
    if (r.startOffset > cursor) parts.push(data.subarray(cursor, r.startOffset));
    cursor = Math.max(cursor, r.endOffset);
  }
  if (cursor < data.length) parts.push(data.subarray(cursor));
  return Buffer.concat(parts);
}

/**
 * Physically remove excised frame byte-ranges from their segments
 * (rewrite via temp file + rename + fsync). Direct mode; guarded
 * recovery routes the rewrite through the lock holder instead
 * (store.loadFromGeneration). Must run under the wal lock during
 * recovery, before the writer opens.
 */
export function exciseFrames(dir: string, excisions: WalExcision[]): void {
  const bySegment = new Map<number, WalExcision[]>();
  for (const e of excisions) {
    const list = bySegment.get(e.segmentId) ?? [];
    list.push(e);
    bySegment.set(e.segmentId, list);
  }
  for (const [segId, ranges] of bySegment) {
    const segPath = path.join(dir, segmentName(segId));
    const out = excisedSegmentBytes(dir, segId, ranges);
    const tmp = `${segPath}.excise-tmp-${process.pid}`;
    const fd = fs.openSync(tmp, 'w');
    try { writeAllSync(fd, out); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, segPath);
    const dfd = fs.openSync(dir, 'r');
    try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
  }
}

/** Truncate a truncatable tail (INCOMPLETE_TAIL or STALE_EPOCH_TAIL). */
export function truncateTail(dir: string, segmentId: number, offset: number): void {
  const segPath = path.join(dir, segmentName(segmentId));
  const fd = fs.openSync(segPath, 'r+');
  try {
    fs.ftruncateSync(fd, offset);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
