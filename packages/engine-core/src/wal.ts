// Write-ahead log: length-prefixed CRC32 frames + SHA-256 hash chain.
// Corruption classification (R21-03): INCOMPLETE_TAIL / CORRUPTED_RECORD /
// CHAIN_OR_SEQUENCE_BREAK. Only a demonstrably incomplete final frame may be
// truncated; complete-but-invalid frames block writes.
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
  record: WalRecord;
}

export type CorruptionClass = 'INCOMPLETE_TAIL' | 'CORRUPTED_RECORD' | 'CHAIN_OR_SEQUENCE_BREAK';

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

export function computeRecordHash(prevHash: string, logSeq: number, record: WalRecord): string {
  return sha256Hex(`${prevHash}:${logSeq}:${canonicalStringify(record)}`);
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
  private dir: string;
  private hooks: WalHooks;
  private maxSegmentBytes: number;

  constructor(dir: string, start: { segmentId: number; offset: number; lastLogSeq: number; lastHash: string }, hooks: WalHooks = {}, maxSegmentBytes = 8 * 1024 * 1024) {
    this.dir = dir;
    this.segmentId = start.segmentId;
    this.offset = start.offset;
    this.lastLogSeq = start.lastLogSeq;
    this.lastHash = start.lastHash;
    this.hooks = hooks;
    this.maxSegmentBytes = maxSegmentBytes;
    fs.mkdirSync(dir, { recursive: true });
    this.fd = fs.openSync(path.join(dir, segmentName(this.segmentId)), 'a');
  }

  /** Actual current segment size (external-change detection). */
  currentSize(): number {
    return fs.fstatSync(this.fd).size;
  }

  /** Roll back the last appended frame (fencing post-check failure). */
  rollbackLastFrame(preOffset: number, preLogSeq: number, preHash: string): boolean {
    if (this.currentSize() !== this.offset) return false; // foreign append happened; do not clobber
    fs.ftruncateSync(this.fd, preOffset);
    fs.fsyncSync(this.fd);
    this.offset = preOffset;
    this.lastLogSeq = preLogSeq;
    this.lastHash = preHash;
    return true;
  }

  /**
   * Append + fsync. Throws on any failure; caller must not apply.
   * Before writing, verifies the segment size still equals our offset:
   * a mismatch means another writer touched the WAL (authority race) and
   * appending would interleave frames — refuse with WAL_EXTERNAL_CHANGE.
   */
  append(record: WalRecord): WalFrame {
    const actual = this.currentSize();
    if (actual !== this.offset) {
      throw new AetherError(ERR.WAL_EXTERNAL_CHANGE, `WAL segment size ${actual} != expected offset ${this.offset} (external writer)`);
    }
    const logSeq = this.lastLogSeq + 1;
    const recordHash = computeRecordHash(this.lastHash, logSeq, record);
    const frame: WalFrame = { logSeq, prevHash: this.lastHash, recordHash, record };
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
 */
export function scanWal(
  dir: string,
  anchor: { segmentId: number; offset: number; nextLogSeq: number; prevHash: string },
): WalScanResult {
  const frames: WalFrame[] = [];
  let expectedSeq = anchor.nextLogSeq;
  let prevHash = anchor.prevHash;
  let endSegmentId = anchor.segmentId;
  let endOffset = anchor.offset;
  const segments = listSegments(dir).filter((id) => id >= anchor.segmentId);
  for (const segId of segments) {
    const segPath = path.join(dir, segmentName(segId));
    const data = fs.readFileSync(segPath);
    let offset = segId === anchor.segmentId ? anchor.offset : 0;
    const isLastSegment = segId === segments[segments.length - 1];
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
      if (frame.logSeq !== expectedSeq) {
        return { frames, corruption: { class: 'CHAIN_OR_SEQUENCE_BREAK', segmentId: segId, offset, detail: `logSeq ${frame.logSeq} != expected ${expectedSeq}` }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
      }
      if (frame.prevHash !== prevHash) {
        return { frames, corruption: { class: 'CHAIN_OR_SEQUENCE_BREAK', segmentId: segId, offset, detail: 'prevHash does not match previous recordHash' }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
      }
      const recomputed = computeRecordHash(frame.prevHash, frame.logSeq, frame.record);
      if (recomputed !== frame.recordHash) {
        return { frames, corruption: { class: 'CORRUPTED_RECORD', segmentId: segId, offset, detail: 'recordHash mismatch (tampered or corrupted payload)' }, endSegmentId: segId, endOffset: offset, lastLogSeq: expectedSeq - 1, lastHash: prevHash };
      }
      frames.push(frame);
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

/** Truncate an incomplete tail (only called for INCOMPLETE_TAIL). */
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
