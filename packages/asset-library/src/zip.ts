// M16-ACTION-02: controlled ZIP unpacking for asset packs.
//
// Security contract (review #12): path traversal rejected, symlinks
// rejected (never followed), duplicate names rejected, decompression
// bombs bounded (entry count, per-file size, total size, compression
// ratio). Parsing is done from the central directory with every field
// validated before any byte is inflated; nothing is written to disk by
// this module — callers feed each extracted file through the normal
// staging governance chain (hash/license/source checks per file).
import { inflateRawSync } from 'node:zlib';

export interface ZipLimits {
  maxEntries: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  /** Max uncompressed/compressed ratio per entry (bomb guard). */
  maxRatio: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 512,
  maxFileBytes: 64 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
  maxRatio: 100,
};

export interface ZipEntry {
  /** Normalized relative path (forward slashes, no leading ./). */
  path: string;
  bytes: Uint8Array;
  compressedBytes: number;
  method: number;
}

export interface ZipUnpackResult {
  ok: boolean;
  entries: ZipEntry[];
  /** Per-entry rejection reasons (entry path -> reason). */
  rejected: { path: string; reason: string }[];
  error?: string;
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

function u16(b: Uint8Array, o: number): number { return b[o]! | (b[o + 1]! << 8); }
function u32(b: Uint8Array, o: number): number {
  return (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;
}

/** Validate + normalize an entry path; returns null when unsafe. */
export function safeEntryPath(raw: string): { path: string } | { error: string } {
  if (!raw) return { error: 'empty entry name' };
  if (raw.includes('\0')) return { error: 'entry name contains NUL' };
  const p = raw.replace(/\\/g, '/');
  if (p.startsWith('/') || /^[a-zA-Z]:/.test(p)) return { error: `absolute path rejected: ${raw}` };
  const parts = p.split('/').filter((s) => s !== '' && s !== '.');
  if (parts.some((s) => s === '..')) return { error: `path traversal rejected: ${raw}` };
  if (parts.length === 0) return { error: 'entry name resolves to empty path' };
  return { path: parts.join('/') };
}

interface CdEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  externalAttrs: number;
  isDir: boolean;
}

function parseCentralDirectory(bytes: Uint8Array): { entries: CdEntry[] } | { error: string } {
  if (bytes.length < 22) return { error: 'zip too small' };
  // Find EOCD: scan the last 64KiB for the signature.
  const scanStart = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= scanStart; i--) {
    if (u32(bytes, i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) return { error: 'zip end-of-central-directory not found' };
  const count = u16(bytes, eocd + 10);
  const cdSize = u32(bytes, eocd + 12);
  const cdOffset = u32(bytes, eocd + 16);
  if (cdOffset + cdSize > bytes.length) return { error: 'central directory out of bounds' };
  const entries: CdEntry[] = [];
  let o = cdOffset;
  for (let i = 0; i < count; i++) {
    if (o + 46 > bytes.length || u32(bytes, o) !== CD_SIG) return { error: `central directory entry ${i} malformed` };
    const method = u16(bytes, o + 10);
    const compressedSize = u32(bytes, o + 20);
    const uncompressedSize = u32(bytes, o + 24);
    const nameLen = u16(bytes, o + 28);
    const extraLen = u16(bytes, o + 30);
    const commentLen = u16(bytes, o + 32);
    const externalAttrs = u32(bytes, o + 38);
    const localOffset = u32(bytes, o + 42);
    if (o + 46 + nameLen > bytes.length) return { error: `central directory entry ${i} name out of bounds` };
    const name = new TextDecoder('utf-8').decode(bytes.subarray(o + 46, o + 46 + nameLen));
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset, externalAttrs, isDir: name.endsWith('/') });
    o += 46 + nameLen + extraLen + commentLen;
  }
  return { entries };
}

function isSymlink(e: CdEntry): boolean {
  // Unix file type in the high 16 bits of external attributes.
  const mode = (e.externalAttrs >>> 16) & 0xffff;
  return (mode & 0o170000) === 0o120000;
}

/**
 * Unpack a ZIP under strict limits. Any structural violation rejects the
 * offending entry (recorded in `rejected`); limit violations that make
 * the archive unsafe as a whole (entry count, total size) fail the whole
 * unpack with ok=false and no entries.
 */
export function unpackZip(bytes: Uint8Array, limits: ZipLimits = DEFAULT_ZIP_LIMITS): ZipUnpackResult {
  const cd = parseCentralDirectory(bytes);
  if ('error' in cd) return { ok: false, entries: [], rejected: [], error: cd.error };
  const files = cd.entries.filter((e) => !e.isDir);
  if (files.length > limits.maxEntries) {
    return { ok: false, entries: [], rejected: [], error: `zip entry count ${files.length} exceeds limit ${limits.maxEntries}` };
  }
  const declaredTotal = files.reduce((s, e) => s + e.uncompressedSize, 0);
  if (declaredTotal > limits.maxTotalBytes) {
    return { ok: false, entries: [], rejected: [], error: `zip declared uncompressed total ${declaredTotal} exceeds limit ${limits.maxTotalBytes}` };
  }

  const entries: ZipEntry[] = [];
  const rejected: { path: string; reason: string }[] = [];
  const seen = new Set<string>();
  let totalOut = 0;

  for (const e of files) {
    const safe = safeEntryPath(e.name);
    if ('error' in safe) { rejected.push({ path: e.name, reason: safe.error }); continue; }
    const p = safe.path;
    if (isSymlink(e)) { rejected.push({ path: p, reason: 'symbolic link entries are rejected' }); continue; }
    if (seen.has(p)) { rejected.push({ path: p, reason: 'duplicate entry name' }); continue; }
    seen.add(p);
    if (e.uncompressedSize > limits.maxFileBytes) {
      rejected.push({ path: p, reason: `entry uncompressed size ${e.uncompressedSize} exceeds per-file limit ${limits.maxFileBytes}` });
      continue;
    }
    if (e.compressedSize > 0 && e.uncompressedSize / e.compressedSize > limits.maxRatio) {
      rejected.push({ path: p, reason: `compression ratio ${(e.uncompressedSize / e.compressedSize).toFixed(1)} exceeds limit ${limits.maxRatio} (possible zip bomb)` });
      continue;
    }
    // Local header: locate data start; sizes come from the central
    // directory (local header may carry zeros with data descriptors).
    const lo = e.localOffset;
    if (lo + 30 > bytes.length || u32(bytes, lo) !== LFH_SIG) {
      rejected.push({ path: p, reason: 'local header malformed' });
      continue;
    }
    const lNameLen = u16(bytes, lo + 26);
    const lExtraLen = u16(bytes, lo + 28);
    const dataStart = lo + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + e.compressedSize;
    if (dataEnd > bytes.length) { rejected.push({ path: p, reason: 'entry data out of bounds' }); continue; }
    const comp = bytes.subarray(dataStart, dataEnd);
    let out: Uint8Array;
    try {
      if (e.method === 0) out = new Uint8Array(comp);
      else if (e.method === 8) out = new Uint8Array(inflateRawSync(comp, { maxOutputLength: limits.maxFileBytes + 1 }));
      else { rejected.push({ path: p, reason: `unsupported compression method ${e.method}` }); continue; }
    } catch (err) {
      rejected.push({ path: p, reason: `inflate failed: ${err instanceof Error ? err.message : String(err)}` });
      continue;
    }
    if (out.length !== e.uncompressedSize) {
      rejected.push({ path: p, reason: `uncompressed size mismatch (declared ${e.uncompressedSize}, actual ${out.length})` });
      continue;
    }
    totalOut += out.length;
    if (totalOut > limits.maxTotalBytes) {
      return { ok: false, entries: [], rejected, error: `zip actual uncompressed total exceeds limit ${limits.maxTotalBytes}` };
    }
    entries.push({ path: p, bytes: out, compressedBytes: e.compressedSize, method: e.method });
  }
  return { ok: true, entries, rejected };
}

/** Detect a catalog license id declared in a package license file's text. */
export function detectDeclaredLicense(text: string): string | undefined {
  const t = text.toLowerCase();
  if (/cc0|creative commons zero|public domain dedication/.test(t)) return 'CC0-1.0';
  if (/cc by-nc-nd|attribution-noncommercial-noderivatives/.test(t)) return 'CC-BY-NC-ND-4.0';
  if (/cc by-nc-sa|attribution-noncommercial-sharealike/.test(t)) return 'CC-BY-NC-SA-4.0';
  if (/cc by-nc|attribution-noncommercial/.test(t)) return 'CC-BY-NC-4.0';
  if (/cc by-sa|attribution-sharealike/.test(t)) return 'CC-BY-SA-4.0';
  if (/cc by-nd|attribution-noderivatives/.test(t)) return 'CC-BY-ND-4.0';
  if (/cc by|creative commons attribution/.test(t)) return 'CC-BY-4.0';
  if (/apache license/.test(t)) return 'Apache-2.0';
  if (/mit license|permission is hereby granted, free of charge/.test(t)) return 'MIT';
  return undefined;
}

export function isLicenseFileName(p: string): boolean {
  const base = p.split('/').pop()?.toLowerCase() ?? '';
  return /^(license|licence|copying|notice)(\.|$)/.test(base) || base.endsWith('.license');
}
