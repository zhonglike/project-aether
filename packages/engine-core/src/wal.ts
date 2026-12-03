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
  /** Called with the encoded frame before writing; may write partial bytes itself and throw. */
  midFrameWrite?: (segmentPath: string, frameBytes: Buffer) => void;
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
    // 'a' = O_APPEND: every write lands atomically at the current EOF, so
    // two writers can never interleave bytes inside a frame; combined with
    // the pre-append size check and epoch-monotonic recovery, a racing
    // stale writer is detected (WAL_EXTERNAL_CHANGE) or truncated
    // (STALE_EPOCH_TAIL), never silently merged.
    this.fd = fs.openSync(path.join(dir, segmentName(this.segmentId)), 'a');
    // Make the recovered prefix durable before serving: a predecessor may
    // have died after writeSync but before fsync, leaving a complete
    // frame only in the page cache. Recovery may ACK retries from its
    // rebuilt terminal table, so the prefix must survive power loss too.
    fs.fsyncSync(this.fd);
  }

  /** Actual current segment size (external-change detection). */
  currentSize(): number {
    return fs.fstatSync(this.fd).size;
  }

  /**
   * Append + fsync. Throws on any failure; caller must not apply.
   * Before writing, verifies the segment size still equals our offset:
   * a mismatch means another writer touched the WAL (authority race) and
   * appending would interleave frames — refuse with WAL_EXTERNAL_CHANGE.
   * The whole frame goes out in one writeSync (writeAllSync continues only
   * after a short write, which on a regular file means ENOSPC/RLIMIT; the
   * resulting incomplete tail is truncated by recovery, never ACKed).
   */
  append(record: WalRecord): WalFrame {
    // LOCK-T17 pause point: at the real write boundary, before the
    // critical section is acquired.
    this.hooks.beforeAppend?.();
    // Critical section (P2 review #4 R3): the wal flock serializes the
    // epoch check with the write. A superseded writer that acquires the
    // flock after takeover fails the in-section epoch check and aborts
    // with zero bytes written — the check/write race is eliminated, not
    // merely detected after the fact.
    this.guard.lock?.acquire();
    try {
      this.guard.epochCheck?.();
      return this.appendLocked(record);
    } finally {
      this.guard.lock?.release();
    }
  }

  private appendLocked(record: WalRecord): WalFrame {
    const actual = this.currentSize();
    if (actual !== this.offset) {
      throw new AetherError(ERR.WAL_EXTERNAL_CHANGE, `WAL segment size ${actual} != expected offset ${this.offset} (external writer)`);
    }
    const logSeq = this.lastLogSeq + 1;
    const recordHash = computeRecordHash(this.lastHash, logSeq, record, this.epoch);
    const frame: WalFrame = { logSeq, prevHash: this.lastHash, recordHash, epoch: this.epoch, record };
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
    fs.closeSync(this.fd);
    this.segmentId += 1;
    this.offset = 0;
    this.fd = fs.openSync(path.join(this.dir, segmentName(this.segmentId)), 'a');
  }

  close(): void {
    try { fs.closeSync(this.fd); } catch { /* already closed */ }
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
 * Epoch monotonicity (P2-R3): `epochFloor` is the checkpoint manifest's
 * authorityEpoch. Epoch-bearing frames must have epoch >= the running
 * maximum (starting at epochFloor); legacy epoch-less frames are accepted
 * only as a prefix before any epoch-bearing frame (pre-upgrade WAL must
 * not be truncated by the floor). The first regression — a CRC+hash-valid
 * frame from a superseded epoch, or a legacy frame after epoch frames —
 * is STALE_EPOCH_TAIL: recovery truncates there and accepts nothing after
 * it. Hash-invalid frames stay CORRUPTED_RECORD (never silently dropped).
 * STALE_EPOCH_TAIL in a non-final segment cannot be truncated safely and
 * is reported as CHAIN_OR_SEQUENCE_BREAK (write-blocked).
 *
 * Excision defense (P2 review #4 R3, defense-in-depth behind the append
 * critical section): when stale-epoch frames sit physically before a
 * successor frame, recovery must never sacrifice the successor's ACKed
 * frame. Two successor shapes are recognized within the same segment:
 *  - bypass: a later frame chains directly onto the accepted prefix
 *    (prevHash == prefix hash, logSeq == expected) with epoch >= running
 *    maximum, and every intervening frame is stale -> the stale frames
 *    are excised (STALE_EPOCH_EXCISED) and scanning continues.
 *  - built-upon: the stale frames chain from the prefix and a later
 *    epoch-valid frame chains onto them (successor recovered including
 *    them) -> they are accepted as history.
 * Iron rule: a hash-valid frame with epoch >= floor that chains onto the
 * accepted prefix is never truncated. Anything else keeps the previous
 * classifications. Excision is applied physically by the store via
 * exciseFrames() under the wal lock, then the WAL is rescanned.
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
  let lastEpoch = anchor.epochFloor ?? 0;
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
      f.epoch === undefined ? seenEpochFrame : f.epoch < lastEpoch;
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
          : `frame epoch ${frame.epoch} < current epoch floor ${lastEpoch} (superseded writer)`;
        // Look ahead within this segment for a successor shape.
        const ahead: { frame: WalFrame; start: number; byteLen: number }[] = [];
        let probe = offset;
        while (probe < data.length && ahead.length < 16) {
          const p = parseFrameAt(data, probe);
          if (!p.ok) break;
          ahead.push({ frame: p.frame, start: probe, byteLen: p.byteLen });
          probe += p.byteLen;
        }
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
          if (f.epoch !== undefined && f.epoch >= lastEpoch) { builtUpon = i; break; }
        }
        if (builtUpon > 0) {
          for (let i = 0; i <= builtUpon; i++) {
            const a = ahead[i]!;
            frames.push(a.frame);
            if (isStale(a.frame)) {
              acceptedStaleHistory.push({ segmentId: segId, offset: a.start, epoch: a.frame.epoch ?? 0, logSeq: a.frame.logSeq });
            }
            if (a.frame.epoch !== undefined) {
              seenEpochFrame = true;
              lastEpoch = Math.max(lastEpoch, a.frame.epoch);
            }
            prevHash = a.frame.recordHash;
            expectedSeq += 1;
            offset = a.start + a.byteLen;
            endSegmentId = segId;
            endOffset = offset;
          }
          continue;
        }
        // Bypass: a later epoch-valid frame chains onto the accepted
        // prefix and everything before it is stale -> excise the stale.
        let bypass = -1;
        for (let i = 1; i < ahead.length; i++) {
          const f = ahead[i]!.frame;
          if (f.prevHash === prevHash && f.logSeq === expectedSeq && f.epoch !== undefined && f.epoch >= lastEpoch) {
            bypass = i;
            break;
          }
          if (!isStale(f)) break;
        }
        if (bypass > 0) {
          for (let i = 0; i < bypass; i++) {
            const a = ahead[i]!;
            excisions.push({
              class: 'STALE_EPOCH_EXCISED', segmentId: segId,
              startOffset: a.start, endOffset: a.start + a.byteLen,
              epoch: a.frame.epoch ?? 0, logSeq: a.frame.logSeq,
            });
          }
          offset = ahead[bypass]!.start;
          continue;
        }
        return staleTail(detail);
      }
      if (frame.logSeq !== expectedSeq) {
        return finish({ corruption: { class: 'CHAIN_OR_SEQUENCE_BREAK', segmentId: segId, offset, detail: `logSeq ${frame.logSeq} != expected ${expectedSeq}` }, endSegmentId: segId, endOffset: offset });
      }
      if (frame.prevHash !== prevHash) {
        return finish({ corruption: { class: 'CHAIN_OR_SEQUENCE_BREAK', segmentId: segId, offset, detail: 'prevHash does not match previous recordHash' }, endSegmentId: segId, endOffset: offset });
      }
      frames.push(frame);
      if (frame.epoch !== undefined) {
        seenEpochFrame = true;
        lastEpoch = frame.epoch;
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

/**
 * Physically remove excised frame byte-ranges from their segments
 * (rewrite via temp file + rename + fsync). Must run under the wal lock
 * during recovery, before the writer opens.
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
    const data = fs.readFileSync(segPath);
    const sorted = [...ranges].sort((a, b) => a.startOffset - b.startOffset);
    const parts: Buffer[] = [];
    let cursor = 0;
    for (const r of sorted) {
      if (r.startOffset > cursor) parts.push(data.subarray(cursor, r.startOffset));
      cursor = Math.max(cursor, r.endOffset);
    }
    if (cursor < data.length) parts.push(data.subarray(cursor));
    const out = Buffer.concat(parts);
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
