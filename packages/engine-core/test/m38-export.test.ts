// M38 pre-stage (review #14 action 3): quality warnings stay visible in
// export results and in the LICENSES manifest.
import { describe, expect, it } from 'vitest';
import { layerFromCatalog, type LicenseRecord } from '../src/license.js';
import { checkExport } from '../src/export-gate.js';

function rec(licenseId: string): LicenseRecord {
  return {
    asset: layerFromCatalog(licenseId),
    author: 'Jane Author',
    sourceUrl: 'https://example.org/asset/1',
    acquiredAt: '2026-12-04T00:00:00.000Z',
    modificationHistory: [],
  };
}

describe('M38 export gate quality visibility', () => {
  it('M38-T16: part-intersection warnings and waivers appear in result + manifest', () => {
    const result = checkExport([
      {
        assetId: 'asset-1',
        name: 'house.glb',
        contentHash: 'abc123',
        license: rec('CC0-1.0'),
        quality: {
          reportHash: 'deadbeefcafe',
          verdict: 'pass',
          warnings: [{ type: 'part-intersection', message: '12 intersecting triangle pairs between solids', severity: 'warning' }],
          waivers: [{ id: 'W-1', issueType: 'part-intersection', reason: 'kitbash overlap reviewed' }],
        },
      },
    ], { commercial: true });
    expect(result.ok).toBe(true);
    expect(result.qualityWarnings).toHaveLength(1);
    expect(result.qualityWarnings[0]!.warnings[0]!.type).toBe('part-intersection');
    expect(result.licensesManifest).toContain('Quality warning [part-intersection]');
    expect(result.licensesManifest).toContain('Quality waiver W-1');
    expect(result.licensesManifest).toContain('Quality report: deadbeefcafe');
  });

  it('M38-T17: assets without quality data produce no quality warnings', () => {
    const result = checkExport([
      { assetId: 'asset-2', name: 'plain.glb', contentHash: 'def456', license: rec('CC0-1.0') },
    ], { commercial: true });
    expect(result.qualityWarnings).toEqual([]);
    expect(result.licensesManifest).not.toContain('Quality warning');
  });
});
