// Write-ahead log: length-prefixed CRC32 frames + SHA-256 hash chain.
// Corruption classification (R21-03): INCOMPLETE_TAIL / CORRUPTED_RECORD /
// CHAIN_OR_SEQUENCE_BREAK / STALE_EPOCH_TAIL (P2-R3). Only a demonstrably
// incomplete final frame, or a validly-formed frame from a superseded
// authority epoch at the tail, may be truncated; complete-but-invalid
// frames block writes.
//
// Epoch fencing (P2-R3): every frame written by a current writer carries
// the writer's authority epoch, covered by the record hash. Recovery
// requires epochs to be monotonic non-decreasing (legacy epoch-less frames
// only as a prefix, treated as epoch 0); the first epoch regression is
// truncated as STALE_EPOCH_TAIL and no later frame is accepted. A stale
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

export interface WalScanResult {
  frames: WalFrame[];
  corruption?: { class: CorruptionClass; segmentId: number; offset: number; detail: string };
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
  /** Called with the encoded frame before writing; may write partial bytes itself and throw. */
  midFrameWrite?: (segmentPath: string, frameBytes: Buffer) => void;
  afterWriteBeforeFsync?: () => void;
  fsyncFailure?: boolean;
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

  constructor(dir: string, start: { segmentId: number; offset: number; lastLogSeq: number; lastHash: string; epoch?: number }, hooks: WalHooks = {}, maxSegmentBytes = 8 * 1024 * 1024) {
    this.dir = dir;
    this.segmentId = start.segmentId;
    this.offset = start.offset;
    this.lastLogSeq = start.lastLogSeq;
    this.lastHash = start.lastHash;
    this.epoch = start.epoch ?? 0;
    this.hooks = hooks;
    this.maxSegmentBytes = maxSegmentBytes;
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
 */
export function scanWal(
  dir: string,
  anchor: { segmentId: number; offset: number; nextLogSeq: number; prevHash: string; epochFloor?: number },
): WalScanResult {
  const frames: WalFrame[] = [];
  let expectedSeq = anchor.nextLogSeq;
  let prevHash = anchor.prevHash;
  let endSegmentId = anchor.segmentId;
  let endOffset = anchor.offset;
  let lastEpoch = anchor.epochFloor ?? 0;
  let seenEpochFrame = false;
  const segments = listSegments(dir).filter((id) => id >= anchor.segmentId);
  for (const segId of segments) {
    const segPath = path.join(dir, segmentName(segId));
    const data = fs.readFileSync(segPath);
    let offset = segId === anchor.segmentId ? anchor.offset : 0;
    const isLastSegment = segId === segments[segments.length - 1];
    const staleTail = (detail: string): WalScanResult => isLastSegment
      ? { frames, corruption: { class: 'STALE_EPOCH_TAIL', segmentId: segId, offset, detail }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash }
      : { frames, corruption: { class: 'CHAIN_OR_SEQUENCE_BREAK', segmentId: segId, offset, detail: `${detail} (non-final segment; cannot truncate)` }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
    while (offset < data.length) {
      const remaining = data.length - offset;
      if (remaining < 4) {
        if (isLastSegment) {
          return { frames, corruption: { class: 'INCOMPLETE_TAIL', segmentId: segId, offset, detail: 'truncated length prefix' }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
        }
        return { frames, corruption: { class: 'CHAIN_OR_SEQUENCE_BREAK', segmentId: segId, offset, detail: 'truncated length prefix in non-final segment' }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
      }
      const len = data.readUInt32LE(offset);
      if (remaining < 4 + len + 4) {
        if (isLastSegment) {
          return { frames, corruption: { class: 'INCOMPLETE_TAIL', segmentId: segId, offset, detail: `frame declares ${len} payload bytes, only ${remaining - 4} available` }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
        }
        return { frames, corruption: { class: 'CHAIN_OR_SEQUENCE_BREAK', segmentId: segId, offset, detail: 'incomplete frame in non-final segment' }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
      }
      const payload = data.subarray(offset + 4, offset + 4 + len);
      const storedCrc = data.readUInt32LE(offset + 4 + len);
      if (crc32(payload) !== storedCrc) {
        return { frames, corruption: { class: 'CORRUPTED_RECORD', segmentId: segId, offset, detail: 'CRC32 mismatch on complete frame' }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
      }
      let frame: WalFrame;
      try {
        frame = JSON.parse(payload.toString('utf8')) as WalFrame;
      } catch {
        return { frames, corruption: { class: 'CORRUPTED_RECORD', segmentId: segId, offset, detail: 'payload JSON unparseable despite valid CRC' }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
      }
      const recomputed = computeRecordHash(frame.prevHash, frame.logSeq, frame.record, frame.epoch);
      if (recomputed !== frame.recordHash) {
        return { frames, corruption: { class: 'CORRUPTED_RECORD', segmentId: segId, offset, detail: 'recordHash mismatch (tampered or corrupted payload)' }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
      }
      // Epoch monotonicity before chain checks: a superseded writer's
      // frame typically also breaks seq/chain, but its defining property
      // is the regressed epoch.
      if (frame.epoch === undefined) {
        if (seenEpochFrame) {
          return staleTail('legacy epoch-less frame after epoch-bearing frames (epoch regression to 0)');
        }
      } else if (frame.epoch < lastEpoch) {
        return staleTail(`frame epoch ${frame.epoch} < current epoch floor ${lastEpoch} (superseded writer)`);
      }
      if (frame.logSeq !== expectedSeq) {
        return { frames, corruption: { class: 'CHAIN_OR_SEQUENCE_BREAK', segmentId: segId, offset, detail: `logSeq ${frame.logSeq} != expected ${expectedSeq}` }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
      }
      if (frame.prevHash !== prevHash) {
        return { frames, corruption: { class: 'CHAIN_OR_SEQUENCE_BREAK', segmentId: segId, offset, detail: 'prevHash does not match previous recordHash' }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
      }
      frames.push(frame);
      if (frame.epoch !== undefined) {
        seenEpochFrame = true;
        lastEpoch = frame.epoch;
      }
      prevHash = frame.recordHash;
      expectedSeq += 1;
      offset += 4 + len + 4;
      endSegmentId = segId;
      endOffset = offset;
    }
    endSegmentId = segId;
    endOffset = data.length;
  }
  return { frames, endSegmentId, endOffset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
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
