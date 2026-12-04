import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { layerFromCatalog, unverifiedRecord, judgeLicense, type LicenseRecord } from '@aether/engine-core';
import { LibraryStore } from '../src/store.js';
import { polyhavenAdapter, ambientcgAdapter, kenneyAdapter, quaterniusAdapter } from '../src/adapters.js';

// Minimal valid GLB (header + JSON chunk) — same construction as pipeline tests.
function makeGlb(name = 'mesh'): Uint8Array {
  const json = JSON.stringify({ asset: { version: '2.0' }, meshes: [{ name }], buffers: [{ byteLength: 0 }] });
  const jsonBytes = new TextEncoder().encode(json);
  const padded = Math.ceil(jsonBytes.length / 4) * 4;
  const total = 12 + 8 + padded;
  const buf = new Uint8Array(total);
  const dv = new DataView(buf.buffer);
  buf.set([0x67, 0x6c, 0x54, 0x46], 0); // glTF
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, padded, true);
  buf.set([0x4a, 0x53, 0x4f, 0x4e], 16); // JSON
  buf.set(jsonBytes, 20);
  for (let i = 20 + jsonBytes.length; i < total; i++) buf[i] = 0x20;
  return buf;
}

function lic(id: string): LicenseRecord {
  return {
    asset: layerFromCatalog(id),
    author: 'Jane Author',
    sourceUrl: 'https://example.org/a',
    acquiredAt: '2026-12-04T00:00:00.000Z',
    modificationHistory: [],
  };
}

let dir: string;
let store: LibraryStore;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-lib-'));
  store = new LibraryStore(dir);
});

describe('M16 library store', () => {
  it('M16-T20: governed import publishes and registers; CC0 lands in commercial menu', () => {
    const r = store.importAsset(makeGlb(), 'rock.glb', { license: lic('CC0-1.0'), tags: ['nature'] });
    expect(r.ok).toBe(true);
    expect(store.menuOf(r.entry!)).toBe('commercial');
    expect(store.list({ menu: 'commercial' })).toHaveLength(1);
    expect(store.counts()).toEqual({ commercial: 1, noncommercial: 0, unverified: 0 });
  });

  it('M16-T21: unverified import publishes into quarantine, never commercial', () => {
    const r = store.importAsset(makeGlb(), 'mystery.glb', { license: unverifiedRecord({}) });
    expect(r.ok).toBe(true);
    expect(store.menuOf(r.entry!)).toBe('unverified');
    expect(store.list({ menu: 'commercial' })).toHaveLength(0);
  });

  it('M16-T22: invalid asset bytes rejected; library unchanged (no pollution)', () => {
    const r = store.importAsset(new TextEncoder().encode('not an asset'), 'bad.glb', { license: lic('CC0-1.0') });
    expect(r.ok).toBe(false);
    expect(store.list()).toHaveLength(0);
  });

  it('M16-T23: structurally invalid license record rejected before staging', () => {
    const bad = { ...lic('CC0-1.0'), asset: { licenseId: 'CC0-1.0' } } as unknown as LicenseRecord;
    const r = store.importAsset(makeGlb(), 'x.glb', { license: bad });
    expect(r.ok).toBe(false);
    expect(store.list()).toHaveLength(0);
    expect(store.stagedLeftovers()).toHaveLength(0);
  });

  it('M16-T24: duplicate content detected by hash, second import returns existing entry', () => {
    const a = store.importAsset(makeGlb(), 'a.glb', { license: lic('CC0-1.0') });
    const b = store.importAsset(makeGlb(), 'b.glb', { license: lic('CC-BY-4.0') });
    expect(b.duplicate).toBe(true);
    expect(b.entry!.assetId).toBe(a.entry!.assetId);
    expect(store.list()).toHaveLength(1);
  });

  it('M16-T25: batch import reports per-item outcomes (one bad file does not swallow others)', () => {
    const out = store.importMany([
      { bytes: makeGlb('one'), name: 'one.glb', license: lic('CC0-1.0') },
      { bytes: new TextEncoder().encode('junk'), name: 'junk.glb', license: lic('CC0-1.0') },
      { bytes: makeGlb('two'), name: 'two.glb', license: lic('CC-BY-NC-4.0') },
    ]);
    expect(out.map((o) => o.ok)).toEqual([true, false, true]);
    expect(store.counts()).toEqual({ commercial: 1, noncommercial: 1, unverified: 0 });
  });

  it('M16-T26: index persists across restart; menus re-derive identically', () => {
    store.importAsset(makeGlb(), 'rock.glb', { license: lic('CC-BY-SA-4.0') });
    const reopened = new LibraryStore(dir);
    const entries = reopened.list();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.menu).toBe('commercial');
    expect(judgeLicense(entries[0]!.license).obligations.some((o) => o.includes('share-alike'))).toBe(true);
  });

  it('M16-T27: tampered index entry is quarantined on load (integrity hash)', () => {
    const r = store.importAsset(makeGlb(), 'rock.glb', { license: unverifiedRecord({}) });
    expect(store.menuOf(r.entry!)).toBe('unverified');
    // Attacker edits index.json to claim CC0 verified without fixing entryHash.
    const indexPath = path.join(dir, 'library', 'index.json');
    const data = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as { entries: Record<string, unknown>[] };
    const e = data.entries[0]! as { license: LicenseRecord };
    e.license = lic('CC0-1.0');
    fs.writeFileSync(indexPath, JSON.stringify(data, null, 2));
    const reopened = new LibraryStore(dir);
    const entries = reopened.list();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.menu).toBe('unverified');
    expect(entries[0]!.integrityError).toContain('integrity');
  });

  it('M16-T28: setLicense moves quarantine -> noncommercial with history; invalid record rejected', () => {
    const r = store.importAsset(makeGlb(), 'm.glb', { license: unverifiedRecord({}) });
    const bad = store.setLicense(r.entry!.assetId, { nope: true } as unknown as LicenseRecord, 'x');
    expect(bad.ok).toBe(false);
    const good = store.setLicense(r.entry!.assetId, lic('CC-BY-NC-4.0'), 'verified NC on source page');
    expect(good.ok).toBe(true);
    expect(store.menuOf(good.entry!)).toBe('noncommercial');
    expect(good.entry!.license.modificationHistory.at(-1)!.note).toContain('verified NC');
  });

  it('M16-T29: staging recovery — adopt publishes into quarantine; discard removes', async () => {
    // Simulate crash: stage directly via registry, never publish.
    const { AssetRegistry } = await import('@aether/engine-core/node');
    const reg = new AssetRegistry(dir);
    reg.stage(makeGlb(), 'orphan.glb');
    expect(store.stagedLeftovers()).toHaveLength(1);
    const rec = store.recoverStaging('adopt');
    expect(rec.adopted).toHaveLength(1);
    const entries = store.list();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.menu).toBe('unverified');
    expect(entries[0]!.sourceDetail).toBe('staging-recovery');

    reg.stage(makeGlb('other'), 'orphan2.glb');
    const rec2 = store.recoverStaging('discard');
    expect(rec2.discarded).toHaveLength(1);
    expect(store.stagedLeftovers()).toHaveLength(0);
  });

  it('M16-T30: search/filter across menus, text, tag, license', () => {
    store.importAsset(makeGlb('a'), 'pine-tree.glb', { license: lic('CC0-1.0'), tags: ['nature'], category: 'trees' });
    store.importAsset(makeGlb('b'), 'stone-house.glb', { license: lic('CC-BY-NC-4.0'), tags: ['building'] });
    expect(store.list({ text: 'pine' })).toHaveLength(1);
    expect(store.list({ tag: 'nature' })).toHaveLength(1);
    expect(store.list({ licenseId: 'CC-BY-NC-4.0' })).toHaveLength(1);
    expect(store.list({ menu: 'noncommercial' })).toHaveLength(1);
    expect(store.list({ category: 'trees' })).toHaveLength(1);
  });

  it('M16-T31: missingFor reports unregistered and corrupt references', () => {
    const r = store.importAsset(makeGlb(), 'rock.glb', { license: lic('CC0-1.0') });
    expect(store.missingFor([r.entry!.assetId, 'nope'])).toEqual([{ assetId: 'nope', reason: 'not registered in library' }]);
  });
});

describe('M16 source adapters (offline fixtures)', () => {
  it('M16-T32: Poly Haven mapping yields CC0 verified record with site license URL', () => {
    const a = polyhavenAdapter.mapAsset({ id: 'rock_01', name: 'Rock 01', type: 0, authors: ['Jane'], tags: ['rock'] });
    const rec = polyhavenAdapter.toLicenseRecord(a);
    expect(judgeLicense(rec).menu).toBe('commercial');
    expect(rec.asset.licenseUrl).toContain('polyhaven.com/license');
    expect(rec.verifiedBy).toBe('adapter:polyhaven');
  });

  // Updated 2026-12-04 (M16-ACTION-01): the real ambientCG API carries no
  // per-asset license field (verified against the live API); licensing
  // rests on the site CC0 statement recorded per asset. The old fixture
  // premise (missing field -> quarantine) described an API that does not
  // exist. New assertions: real-shape mapping -> CC0 commercial with site
  // license URL; a hypothetical per-asset NC field still wins -> denied.
  it('M16-T33: ambientCG real-shape mapping uses site CC0 statement; per-asset field wins when present', () => {
    const real = ambientcgAdapter.mapAsset({
      assetId: 'Fabric087', displayName: 'Fabric 087', dataType: 'Material',
      downloadFolders: { default: { downloadFiletypeCategories: { zip: { downloads: [
        { fullDownloadPath: 'https://ambientcg.com/get?file=Fabric087_2K-JPG.zip', size: 33474556 },
        { fullDownloadPath: 'https://ambientcg.com/get?file=Fabric087_1K-JPG.zip', size: 10132372 },
      ] } } } },
    });
    expect(real.downloadUrl).toContain('Fabric087_1K-JPG.zip'); // smallest zip chosen
    expect(real.byteLength).toBe(10132372);
    const rec = ambientcgAdapter.toLicenseRecord(real);
    expect(rec.asset.licenseUrl).toBe('https://docs.ambientcg.com/license/');
    expect(judgeLicense(rec).menu).toBe('commercial');
    const nc = ambientcgAdapter.mapAsset({ assetId: 'Rock001', displayName: 'Rock', dataType: 'Material', license: { name: 'CC BY-NC 4.0' } });
    expect(nc.licenseEvidence.licenseId).toBeUndefined(); // non-CC0 per-asset name is not mapped to CC0
    expect(judgeLicense(ambientcgAdapter.toLicenseRecord(nc)).menu).toBe('unverified');
  });

  it('M16-T34: Kenney pack without license statement stays unverified', async () => {
    const all = await kenneyAdapter.search('', async () => ({}));
    const sample = all.find((a) => a.remoteId === 'unlicensed-sample-pack')!;
    expect(judgeLicense(kenneyAdapter.toLicenseRecord(sample)).menu).toBe('unverified');
    const kit = all.find((a) => a.remoteId === 'platformer-kit')!;
    expect(judgeLicense(kenneyAdapter.toLicenseRecord(kit)).menu).toBe('commercial');
  });

  it('M16-T35: Quaternius CC-BY pack -> commercial with attribution; unstated -> quarantine', async () => {
    const all = await quaterniusAdapter.search('', async () => ({}));
    const village = all.find((a) => a.remoteId === 'medieval-village-pack')!;
    const j = judgeLicense(quaterniusAdapter.toLicenseRecord(village));
    expect(j.menu).toBe('commercial');
    expect(j.obligations.some((o) => o.includes('attribution'))).toBe(true);
    const sample = all.find((a) => a.remoteId === 'unverified-sample-pack')!;
    expect(judgeLicense(quaterniusAdapter.toLicenseRecord(sample)).menu).toBe('unverified');
  });

  it('M16-T36: Poly Haven search maps catalog through injected transport (offline fixture)', async () => {
    const fixture = {
      rock_01: { name: 'Rock 01', type: 0, authors: ['Jane'], tags: ['rock'] },
      tree_02: { name: 'Tree 02', type: 0, authors: ['Bob'], tags: ['tree'] },
    };
    const out = await polyhavenAdapter.search('rock', async () => fixture);
    expect(out.map((a) => a.remoteId)).toEqual(['rock_01']);
  });
});
