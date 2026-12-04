// M16-ACTION-02 ZIP governance tests: traversal / symlink / duplicate /
// bomb rejection, governed pack import (inner files quarantined without
// an inner license declaration; outer license never covers inner files).
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { crc32, layerFromCatalog, type LicenseRecord } from '@aether/engine-core';
import { LibraryStore } from '../src/store.js';
import { unpackZip, safeEntryPath, detectDeclaredLicense, DEFAULT_ZIP_LIMITS } from '../src/zip.js';

// ---- minimal ZIP writer (stored + deflate, unix attrs for symlinks) ----
interface ZipSpec { name: string; data: Uint8Array; method?: 0 | 8; symlink?: boolean; declaredUncompressed?: number }
function buildZip(specs: ZipSpec[]): Uint8Array {
  const chunks: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const s of specs) {
    const name = Buffer.from(s.name, 'utf8');
    const method = s.method ?? 0;
    const comp = method === 8 ? deflateRawSync(s.data) : Buffer.from(s.data);
    const crc = crc32(s.data);
    const uncomp = s.declaredUncompressed ?? s.data.length;
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0); lfh.writeUInt16LE(20, 4); lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(crc, 14); lfh.writeUInt32LE(comp.length, 18); lfh.writeUInt32LE(uncomp, 22);
    lfh.writeUInt16LE(name.length, 26);
    chunks.push(lfh, name, comp);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(0x031e, 4); cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10); cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(uncomp, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(((s.symlink ? 0o120777 : 0o100644) << 16) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    centrals.push(cd, name);
    offset += 30 + name.length + comp.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(specs.length, 8); eocd.writeUInt16LE(specs.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...chunks, cdBuf, eocd]));
}

function makePng(seedByte: number): Uint8Array {
  // Minimal valid PNG: signature + IHDR + IDAT (zlib stored) + IEND with CRCs.
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.from([0, seedByte, seedByte, seedByte]);
  const zlibStored = Buffer.concat([Buffer.from([0x78, 0x01, 0x01, raw.length, 0, 255 - raw.length, 255]), raw, Buffer.from([0, 0, 0, 1])]);
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlibStored), chunk('IEND', Buffer.alloc(0)),
  ]));
}

let dir: string;
let store: LibraryStore;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-zip-'));
  store = new LibraryStore(dir);
});

const outerCC0: LicenseRecord = {
  asset: layerFromCatalog('CC0-1.0', 'verified'),
  author: 'Pack Author', sourceUrl: 'https://example.org/pack',
  acquiredAt: new Date().toISOString(), verifiedBy: 'test', modificationHistory: [],
};

describe('M16-ACTION-02 zip unpack guards', () => {
  it('M16-T40: safeEntryPath rejects traversal/absolute/drive paths', () => {
    expect(safeEntryPath('../evil.png')).toHaveProperty('error');
    expect(safeEntryPath('a/../../evil.png')).toHaveProperty('error');
    expect(safeEntryPath('/abs.png')).toHaveProperty('error');
    expect(safeEntryPath('C:\\evil.png')).toHaveProperty('error');
    expect(safeEntryPath('tex/wood.png')).toEqual({ path: 'tex/wood.png' });
    expect(safeEntryPath('./tex//wood.png')).toEqual({ path: 'tex/wood.png' });
  });

  it('M16-T41: traversal, symlink and duplicate entries are rejected per-entry', () => {
    const zip = buildZip([
      { name: '../evil.png', data: makePng(1) },
      { name: 'link.png', data: new TextEncoder().encode('/etc/passwd'), symlink: true },
      { name: 'ok.png', data: makePng(2) },
      { name: 'ok.png', data: makePng(3) },
    ]);
    const r = unpackZip(zip);
    expect(r.ok).toBe(true);
    expect(r.entries.map((e) => e.path)).toEqual(['ok.png']);
    expect(r.rejected.map((x) => x.reason).join(' | ')).toMatch(/traversal/);
    expect(r.rejected.map((x) => x.reason).join(' | ')).toMatch(/symbolic link/);
    expect(r.rejected.map((x) => x.reason).join(' | ')).toMatch(/duplicate/);
  });

  it('M16-T42: compression bomb ratio and size limits are enforced', () => {
    const bomb = buildZip([{ name: 'bomb.bin', data: new Uint8Array(2_000_000), method: 8 }]);
    const r1 = unpackZip(bomb);
    expect(r1.entries).toHaveLength(0);
    expect(r1.rejected[0]?.reason).toMatch(/compression ratio/);
    const big = buildZip([{ name: 'big.bin', data: new Uint8Array(1000), declaredUncompressed: DEFAULT_ZIP_LIMITS.maxFileBytes + 1 }]);
    const r2 = unpackZip(big);
    expect(r2.rejected[0]?.reason).toMatch(/per-file limit/);
    const many = buildZip(Array.from({ length: 600 }, (_, i) => ({ name: `f${i}.bin`, data: new Uint8Array([1]) })));
    const r3 = unpackZip(many);
    expect(r3.ok).toBe(false);
    expect(r3.error).toMatch(/entry count/);
  });

  it('M16-T43: governed pack import registers inner files in quarantine (outer license does not cover)', () => {
    const zip = buildZip([
      { name: 'textures/wood.png', data: makePng(7), method: 8 },
      { name: 'textures/stone.png', data: makePng(8), method: 8 },
    ]);
    const r = store.importZip(zip, 'pack.zip', { outerLicense: outerCC0 });
    expect(r.ok).toBe(true);
    expect(r.outcomes).toHaveLength(2);
    expect(r.outcomes.every((o) => o.ok)).toBe(true);
    for (const o of r.outcomes) {
      expect(store.menuOf(o.entry!)).toBe('unverified'); // NOT commercial despite outer CC0
      expect(store.judgement(o.entry!).reasons.join(' ')).toMatch(/outer license does not cover/);
    }
    expect(store.counts()).toEqual({ commercial: 0, noncommercial: 0, unverified: 2 });
  });

  it('M16-T44: inner LICENSE declaration is recorded unverified (still quarantined until verified)', () => {
    const zip = buildZip([
      { name: 'LICENSE.txt', data: new TextEncoder().encode('This pack is released under CC0 1.0 Universal.') },
      { name: 'rock.png', data: makePng(9) },
    ]);
    const r = store.importZip(zip, 'cc0pack.zip', { outerLicense: outerCC0 });
    expect(r.declaredLicenseId).toBe('CC0-1.0');
    expect(r.outcomes).toHaveLength(1); // LICENSE file itself is not an asset
    const entry = r.outcomes[0]!.entry!;
    expect(entry.license.asset.licenseId).toBe('CC0-1.0');
    expect(entry.license.asset.verification).toBe('unverified');
    expect(store.menuOf(entry)).toBe('unverified');
    // After manual verification the same entry can move to commercial.
    const verified: LicenseRecord = { ...entry.license, asset: layerFromCatalog('CC0-1.0', 'verified'), verifiedBy: 'manual:test' };
    const upd = store.setLicense(entry.assetId, verified, 'provenance verified against pack page');
    expect(upd.ok).toBe(true);
    expect(store.menuOf(upd.entry!)).toBe('commercial');
  });

  it('M16-T45: malicious zip import leaves the published library unpolluted', () => {
    const zip = buildZip([
      { name: '../../escape.png', data: makePng(11) },
      { name: 'good.png', data: makePng(12) },
      { name: 'broken.png', data: new Uint8Array([1, 2, 3]) },
    ]);
    const r = store.importZip(zip, 'evil.zip', { outerLicense: outerCC0 });
    expect(r.ok).toBe(true);
    expect(r.rejected).toHaveLength(1);
    expect(r.outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(r.outcomes.filter((o) => !o.ok)).toHaveLength(1); // broken.png validation failure, reported
    expect(store.counts().unverified).toBe(1);
    expect(fs.existsSync(path.join(dir, '..', 'escape.png'))).toBe(false);
  });

  it('M16-T46: detectDeclaredLicense maps common declarations, unknown stays undefined', () => {
    expect(detectDeclaredLicense('Licensed under CC BY-NC 4.0')).toBe('CC-BY-NC-4.0');
    expect(detectDeclaredLicense('Apache License 2.0')).toBe('Apache-2.0');
    expect(detectDeclaredLicense('do whatever you want lol')).toBeUndefined();
  });
});
