// M16 export gate: commercial builds are blocked by non-commercial or
// unverified assets, with per-asset reasons; non-commercial exports pass
// but carry a LICENSES manifest. Pure functions over library entries.
import { judgeLicense, type LicenseRecord } from './license.js';

export interface ExportAssetRef {
  assetId: string;
  name: string;
  contentHash: string;
  license: LicenseRecord;
}

export interface ExportBlock {
  assetId: string;
  name: string;
  menu: 'noncommercial' | 'unverified';
  reasons: string[];
}

export interface ExportCheckResult {
  ok: boolean;
  commercial: boolean;
  blocked: ExportBlock[];
  /** LICENSES manifest text (always produced, even when blocked). */
  licensesManifest: string;
  checkedCount: number;
}

/**
 * Check an export's asset set. Commercial exports require every asset to
 * judge commercial; non-commercial exports always pass but still produce
 * the manifest. Deterministic output order (assetId sort).
 */
export function checkExport(assets: ExportAssetRef[], opts: { commercial: boolean }): ExportCheckResult {
  const sorted = [...assets].sort((a, b) => a.assetId.localeCompare(b.assetId));
  const blocked: ExportBlock[] = [];
  for (const a of sorted) {
    const j = judgeLicense(a.license);
    if (opts.commercial && !j.commercialAllowed) {
      blocked.push({
        assetId: a.assetId,
        name: a.name,
        menu: j.menu === 'commercial' ? 'unverified' : j.menu,
        reasons: j.reasons,
      });
    }
  }
  return {
    ok: blocked.length === 0,
    commercial: opts.commercial,
    blocked,
    licensesManifest: buildLicensesManifest(sorted),
    checkedCount: sorted.length,
  };
}

/** Build the LICENSES manifest shipped inside an export package. */
export function buildLicensesManifest(assets: ExportAssetRef[]): string {
  const sorted = [...assets].sort((a, b) => a.assetId.localeCompare(b.assetId));
  const lines: string[] = [
    'THIRD-PARTY ASSET LICENSES',
    '==========================',
    '',
    `Assets: ${sorted.length}`,
    '',
  ];
  for (const a of sorted) {
    const j = judgeLicense(a.license);
    const lic = a.license;
    lines.push(`Asset: ${a.name} (${a.assetId})`);
    lines.push(`  Content hash: ${a.contentHash}`);
    lines.push(`  Author: ${lic.author || '(not recorded)'}`);
    lines.push(`  Source: ${lic.sourceUrl || '(not recorded)'}`);
    lines.push(`  License: ${lic.asset.licenseName} (${lic.asset.licenseId})${lic.asset.licenseUrl ? ` — ${lic.asset.licenseUrl}` : ''}`);
    lines.push(`  Commercial use: ${j.commercialAllowed ? 'allowed' : 'NOT allowed'} (menu: ${j.menu})`);
    if (lic.attributionText) lines.push(`  Attribution: ${lic.attributionText}`);
    for (const layerName of ['modelWeights', 'modelCode', 'generatedOutput'] as const) {
      const layer = lic[layerName];
      if (layer) lines.push(`  ${layerName}: ${layer.licenseName} (${layer.licenseId}), verification: ${layer.verification}`);
    }
    if (j.obligations.length) lines.push(`  Obligations: ${j.obligations.join('; ')}`);
    if (lic.modificationHistory.length) {
      lines.push(`  Modifications: ${lic.modificationHistory.map((m) => `${m.at} ${m.note}`).join('; ')}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
