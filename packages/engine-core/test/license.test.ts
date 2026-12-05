import { describe, it, expect } from 'vitest';
import {
  judgeLicense, layerFromCatalog, unverifiedRecord, validateLicenseRecord,
  type LicenseRecord,
} from '../src/license.js';
import { checkExport, buildLicensesManifest } from '../src/export-gate.js';

function rec(licenseId: string, extra: Partial<LicenseRecord> = {}): LicenseRecord {
  return {
    asset: layerFromCatalog(licenseId),
    author: 'Jane Author',
    sourceUrl: 'https://example.org/asset/1',
    acquiredAt: '2026-12-04T00:00:00.000Z',
    modificationHistory: [],
    ...extra,
  };
}

describe('M16 license judgement', () => {
  it('M16-T01: CC0 verified -> commercial menu, no obligations', () => {
    const j = judgeLicense(rec('CC0-1.0'));
    expect(j.menu).toBe('commercial');
    expect(j.commercialAllowed).toBe(true);
    expect(j.obligations).toEqual([]);
  });

  it('M16-T02: CC-BY -> commercial with attribution obligation', () => {
    const j = judgeLicense(rec('CC-BY-4.0'));
    expect(j.menu).toBe('commercial');
    expect(j.obligations.some((o) => o.includes('attribution'))).toBe(true);
  });

  it('M16-T03: CC-BY-SA -> commercial with share-alike obligation', () => {
    const j = judgeLicense(rec('CC-BY-SA-4.0'));
    expect(j.menu).toBe('commercial');
    expect(j.obligations.some((o) => o.includes('share-alike'))).toBe(true);
  });

  it('M16-T04: CC-BY-NC -> noncommercial menu, commercial denied', () => {
    const j = judgeLicense(rec('CC-BY-NC-4.0'));
    expect(j.menu).toBe('noncommercial');
    expect(j.commercialAllowed).toBe(false);
    expect(j.restrictiveLayers).toContain('asset');
  });

  it('M16-T05: unverified record -> quarantine, never commercial', () => {
    const j = judgeLicense(unverifiedRecord({ author: 'X', sourceUrl: 'https://x' }));
    expect(j.menu).toBe('unverified');
    expect(j.commercialAllowed).toBe(false);
  });

  it('M16-T06: unknown license id -> unverified layer -> quarantine', () => {
    const j = judgeLicense(rec('SomeCustomLicense-9'));
    expect(j.menu).toBe('unverified');
  });

  it('M16-T07: missing author or source -> quarantine even for CC0', () => {
    expect(judgeLicense(rec('CC0-1.0', { author: '' })).menu).toBe('unverified');
    expect(judgeLicense(rec('CC0-1.0', { sourceUrl: ' ' })).menu).toBe('unverified');
  });

  it('M16-T08: conflicting verification -> quarantine', () => {
    const r = rec('CC0-1.0');
    r.asset.verification = 'conflicting';
    r.asset.verificationNote = 'source page says CC0, file header says NC';
    const j = judgeLicense(r);
    expect(j.menu).toBe('unverified');
    expect(j.reasons.some((x) => x.includes('conflicting'))).toBe(true);
  });

  it('M16-T09: four layers judged separately — NC model output quarantines/denies a CC0 asset', () => {
    const r = rec('CC0-1.0', { generatedOutput: layerFromCatalog('CC-BY-NC-4.0') });
    const j = judgeLicense(r);
    expect(j.menu).toBe('noncommercial');
    expect(j.restrictiveLayers).toContain('generatedOutput');
  });

  it('M16-T10: unverified model-weights layer quarantines even when asset layer is CC0', () => {
    const r = rec('CC0-1.0', { modelWeights: layerFromCatalog('WeirdWeightsLicense') });
    const j = judgeLicense(r);
    expect(j.menu).toBe('unverified');
    expect(j.restrictiveLayers).toContain('modelWeights');
  });

  it('M16-T11: judgement is reproducible (same record -> identical result)', () => {
    const r = rec('CC-BY-SA-4.0', { modelCode: layerFromCatalog('MIT') });
    expect(judgeLicense(r)).toEqual(judgeLicense(structuredClone(r)));
  });

  it('M16-T12: validateLicenseRecord rejects malformed records', () => {
    expect(validateLicenseRecord(rec('CC0-1.0')).ok).toBe(true);
    expect(validateLicenseRecord(null).ok).toBe(false);
    expect(validateLicenseRecord({}).ok).toBe(false);
    const bad = rec('CC0-1.0') as unknown as Record<string, unknown>;
    (bad['asset'] as Record<string, unknown>)['verification'] = 'maybe';
    const v = validateLicenseRecord(bad);
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => e.includes('verification'))).toBe(true);
  });
});

describe('M16 export gate', () => {
  const cc0 = { assetId: 'a1', name: 'rock.glb', contentHash: 'h1', license: rec('CC0-1.0') };
  const nc = { assetId: 'a2', name: 'tree.glb', contentHash: 'h2', license: rec('CC-BY-NC-4.0') };
  const unv = { assetId: 'a3', name: 'mystery.glb', contentHash: 'h3', license: unverifiedRecord({ author: 'X', sourceUrl: 'https://x' }) };

  it('M16-T13: commercial export blocked by NC and unverified assets, per-asset reasons', () => {
    const r = checkExport([cc0, nc, unv], { commercial: true });
    expect(r.ok).toBe(false);
    expect(r.blocked.map((b) => b.assetId)).toEqual(['a2', 'a3']);
    expect(r.blocked[0]!.menu).toBe('noncommercial');
    expect(r.blocked[1]!.menu).toBe('unverified');
    expect(r.blocked[0]!.reasons.length).toBeGreaterThan(0);
  });

  it('M16-T14: commercial export passes with only commercial assets', () => {
    const r = checkExport([cc0], { commercial: true });
    expect(r.ok).toBe(true);
    expect(r.blocked).toEqual([]);
  });

  it('M16-T15: non-commercial export passes but manifest lists every license', () => {
    const r = checkExport([cc0, nc, unv], { commercial: false });
    expect(r.ok).toBe(true);
    expect(r.licensesManifest).toContain('rock.glb');
    expect(r.licensesManifest).toContain('CC-BY-NC-4.0');
    expect(r.licensesManifest).toContain('NOT allowed');
  });

  it('M16-T16: manifest is deterministic and includes attribution + layers', () => {
    const ai = {
      assetId: 'a9', name: 'gen.glb', contentHash: 'h9',
      license: rec('CC-BY-4.0', {
        attributionText: 'Gen by Jane',
        modelWeights: layerFromCatalog('Apache-2.0'),
        modificationHistory: [{ at: '2026-12-04', note: 'decimated' }],
      }),
    };
    const m1 = buildLicensesManifest([ai, cc0]);
    const m2 = buildLicensesManifest([cc0, ai]);
    expect(m1).toBe(m2);
    expect(m1).toContain('Gen by Jane');
    expect(m1).toContain('modelWeights');
    expect(m1).toContain('decimated');
  });

  it('FID-04: catalog-id layer with laundered commercial terms -> quarantined (catalog consistency)', () => {
    const r = rec('CC-BY-NC-4.0');
    // Tampered/mis-transcribed record: NC id but commercial terms recorded.
    r.asset = { ...r.asset, terms: { ...r.asset.terms, commercialUse: 'allowed', embedInCommercialGame: 'allowed' } };
    const j = judgeLicense(r);
    expect(j.menu).toBe('unverified');
    expect(j.commercialAllowed).toBe(false);
    expect(j.reasons.some((x) => x.includes('conflict with catalog'))).toBe(true);
  });

  it('FID-04: catalog-consistent records unchanged; custom license unaffected; stricter catalog obligation applies', () => {
    expect(judgeLicense(rec('CC-BY-NC-4.0')).menu).toBe('noncommercial');
    const custom = rec('CC0-1.0');
    custom.asset = { ...custom.asset, licenseId: 'custom', licenseName: 'Custom', terms: { ...custom.asset.terms } };
    expect(judgeLicense(custom).menu).toBe('commercial');
    // Recorded attribution dropped but catalog requires it -> obligation from catalog.
    const by = rec('CC-BY-4.0');
    by.asset = { ...by.asset, terms: { ...by.asset.terms, attributionRequired: false } };
    const j = judgeLicense(by);
    expect(j.menu).toBe('commercial');
    expect(j.obligations.some((o) => o.includes('attribution'))).toBe(true);
  });
});
