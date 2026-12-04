// M16 license model: licenses are first-class data (review #11).
//
// Every library asset carries a LicenseRecord. The commercial judgement is a
// pure, reproducible function of that record: verified + commercial allowed
// -> commercial menu; verified + commercial denied -> non-commercial menu;
// anything missing, conflicting, or unverified -> License Unverified
// quarantine. Unknown NEVER defaults to commercial (宁可误隔离不可误放行).
//
// Four layers are recorded separately for AI-related assets (model weights,
// model code, generated output, final asset): an open model does not make
// its output commercially free, so each layer carries its own record and
// the asset judgement is the most restrictive layer.

export type CommercialUse = 'allowed' | 'denied' | 'unknown';
export type VerificationStatus = 'verified' | 'unverified' | 'conflicting';

export interface LicenseTerms {
  commercialUse: CommercialUse;
  attributionRequired: boolean;
  shareAlike: boolean;
  modificationsAllowed: boolean | 'unknown';
  redistributionAllowed: boolean | 'unknown';
  embedInCommercialGame: CommercialUse;
  /** Extra structured restrictions, e.g. 'personal-use-only', 'education-only'. */
  restrictions: string[];
}

export interface LicenseLayer {
  /** SPDX-style identifier when known, e.g. 'CC0-1.0', 'CC-BY-4.0', 'custom'. */
  licenseId: string;
  licenseName: string;
  licenseUrl?: string;
  /** Full license text reference (URL or bundled snapshot id), when captured. */
  licenseTextRef?: string;
  terms: LicenseTerms;
  verification: VerificationStatus;
  /** Why this layer is unverified/conflicting, when applicable. */
  verificationNote?: string;
}

export interface LicenseRecord {
  /** The final asset's own license layer (always present). */
  asset: LicenseLayer;
  /** AI generation provenance layers; present only for AI-generated assets. */
  modelWeights?: LicenseLayer;
  modelCode?: LicenseLayer;
  generatedOutput?: LicenseLayer;
  author: string;
  sourceUrl: string;
  attributionText?: string;
  acquiredAt: string;
  /** Who/what verified this record, e.g. 'adapter:polyhaven', 'manual:owner'. */
  verifiedBy?: string;
  modificationHistory: { at: string; note: string }[];
}

export type LicenseMenu = 'commercial' | 'noncommercial' | 'unverified';

export interface LicenseJudgement {
  menu: LicenseMenu;
  commercialAllowed: boolean;
  /** Human-readable reasons, deterministic order. */
  reasons: string[];
  /** Obligations that apply when used (attribution, share-alike, ...). */
  obligations: string[];
  /** Layers that forced quarantine or denial, by layer name. */
  restrictiveLayers: string[];
}

const UNKNOWN_TERMS: LicenseTerms = {
  commercialUse: 'unknown',
  attributionRequired: false,
  shareAlike: false,
  modificationsAllowed: 'unknown',
  redistributionAllowed: 'unknown',
  embedInCommercialGame: 'unknown',
  restrictions: [],
};

/** Known license catalog: structured terms per license id. */
export const LICENSE_CATALOG: Record<string, { name: string; url: string; terms: LicenseTerms }> = {
  'Aether-Procedural-1.0': {
    name: 'Aether Procedural Output 1.0',
    url: 'internal://aether/procedural-output-1.0',
    terms: { commercialUse: 'allowed', attributionRequired: false, shareAlike: false, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'allowed', restrictions: ['generator-code-is-part-of-project-aether; output rights belong to the project owner; owner-supplied parameters'] },
  },
  'CC0-1.0': {
    name: 'CC0 1.0 Universal',
    url: 'https://creativecommons.org/publicdomain/zero/1.0/',
    terms: { commercialUse: 'allowed', attributionRequired: false, shareAlike: false, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'allowed', restrictions: [] },
  },
  'CC-BY-4.0': {
    name: 'Creative Commons Attribution 4.0',
    url: 'https://creativecommons.org/licenses/by/4.0/',
    terms: { commercialUse: 'allowed', attributionRequired: true, shareAlike: false, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'allowed', restrictions: [] },
  },
  'CC-BY-SA-4.0': {
    name: 'Creative Commons Attribution-ShareAlike 4.0',
    url: 'https://creativecommons.org/licenses/by-sa/4.0/',
    terms: { commercialUse: 'allowed', attributionRequired: true, shareAlike: true, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'allowed', restrictions: ['share-alike-derivatives'] },
  },
  'CC-BY-ND-4.0': {
    name: 'Creative Commons Attribution-NoDerivatives 4.0',
    url: 'https://creativecommons.org/licenses/by-nd/4.0/',
    terms: { commercialUse: 'allowed', attributionRequired: true, shareAlike: false, modificationsAllowed: false, redistributionAllowed: true, embedInCommercialGame: 'allowed', restrictions: ['no-derivatives'] },
  },
  'CC-BY-NC-4.0': {
    name: 'Creative Commons Attribution-NonCommercial 4.0',
    url: 'https://creativecommons.org/licenses/by-nc/4.0/',
    terms: { commercialUse: 'denied', attributionRequired: true, shareAlike: false, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'denied', restrictions: ['noncommercial-only'] },
  },
  'CC-BY-NC-SA-4.0': {
    name: 'Creative Commons Attribution-NonCommercial-ShareAlike 4.0',
    url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    terms: { commercialUse: 'denied', attributionRequired: true, shareAlike: true, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'denied', restrictions: ['noncommercial-only', 'share-alike-derivatives'] },
  },
  'CC-BY-NC-ND-4.0': {
    name: 'Creative Commons Attribution-NonCommercial-NoDerivatives 4.0',
    url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    terms: { commercialUse: 'denied', attributionRequired: true, shareAlike: false, modificationsAllowed: false, redistributionAllowed: true, embedInCommercialGame: 'denied', restrictions: ['noncommercial-only', 'no-derivatives'] },
  },
  'MIT': {
    name: 'MIT License',
    url: 'https://opensource.org/license/mit',
    terms: { commercialUse: 'allowed', attributionRequired: true, shareAlike: false, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'allowed', restrictions: ['include-license-notice'] },
  },
  'Apache-2.0': {
    name: 'Apache License 2.0',
    url: 'https://www.apache.org/licenses/LICENSE-2.0',
    terms: { commercialUse: 'allowed', attributionRequired: true, shareAlike: false, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'allowed', restrictions: ['include-license-notice'] },
  },
};

/** Build a layer from a catalog id; unknown ids yield an unverified layer. */
export function layerFromCatalog(licenseId: string, verification: VerificationStatus = 'verified', note?: string): LicenseLayer {
  const entry = LICENSE_CATALOG[licenseId];
  if (!entry) {
    return {
      licenseId,
      licenseName: licenseId,
      terms: { ...UNKNOWN_TERMS },
      verification: 'unverified',
      verificationNote: note ?? `license id ${licenseId} not in catalog; terms unknown`,
    };
  }
  return {
    licenseId,
    licenseName: entry.name,
    licenseUrl: entry.url,
    terms: { ...entry.terms, restrictions: [...entry.terms.restrictions] },
    verification,
    ...(note ? { verificationNote: note } : {}),
  };
}

/** A fully unverified record (default for imports without license evidence). */
export function unverifiedRecord(partial: Partial<LicenseRecord> & { author?: string; sourceUrl?: string }): LicenseRecord {
  return {
    asset: {
      licenseId: 'unknown',
      licenseName: 'Unknown license',
      terms: { ...UNKNOWN_TERMS },
      verification: 'unverified',
      verificationNote: partial.asset?.verificationNote ?? 'no license evidence recorded',
    },
    author: partial.author ?? '',
    sourceUrl: partial.sourceUrl ?? '',
    ...(partial.attributionText ? { attributionText: partial.attributionText } : {}),
    acquiredAt: partial.acquiredAt ?? new Date().toISOString(),
    modificationHistory: partial.modificationHistory ?? [],
  };
}

function layersOf(record: LicenseRecord): { name: string; layer: LicenseLayer }[] {
  const out: { name: string; layer: LicenseLayer }[] = [{ name: 'asset', layer: record.asset }];
  if (record.modelWeights) out.push({ name: 'modelWeights', layer: record.modelWeights });
  if (record.modelCode) out.push({ name: 'modelCode', layer: record.modelCode });
  if (record.generatedOutput) out.push({ name: 'generatedOutput', layer: record.generatedOutput });
  return out;
}

/**
 * Judge a license record. Pure and reproducible: same record -> same
 * judgement (no clocks, no I/O). Quarantine wins over denial wins over
 * allowance: any unverified/conflicting layer quarantines the asset; else
 * any layer denying commercial use (or commercial embedding) puts it in the
 * non-commercial menu; else it is commercial.
 */
export function judgeLicense(record: LicenseRecord): LicenseJudgement {
  const reasons: string[] = [];
  const obligations: string[] = [];
  const restrictiveLayers: string[] = [];
  const layers = layersOf(record);

  let quarantined = false;
  let denied = false;

  for (const { name, layer } of layers) {
    if (layer.verification !== 'verified') {
      quarantined = true;
      restrictiveLayers.push(name);
      reasons.push(`${name} layer license is ${layer.verification}${layer.verificationNote ? `: ${layer.verificationNote}` : ''}`);
      continue;
    }
    if (layer.terms.commercialUse === 'unknown' || layer.terms.embedInCommercialGame === 'unknown') {
      quarantined = true;
      restrictiveLayers.push(name);
      reasons.push(`${name} layer commercial terms are unknown`);
      continue;
    }
    if (layer.terms.commercialUse === 'denied' || layer.terms.embedInCommercialGame === 'denied') {
      denied = true;
      restrictiveLayers.push(name);
      reasons.push(`${name} layer (${layer.licenseId}) denies commercial use`);
    }
    if (layer.terms.attributionRequired) obligations.push(`attribution required (${name}: ${layer.licenseId})`);
    if (layer.terms.shareAlike) obligations.push(`share-alike applies to derivatives (${name}: ${layer.licenseId})`);
    if (layer.terms.modificationsAllowed === false) obligations.push(`modifications not allowed (${name}: ${layer.licenseId})`);
    for (const r of layer.terms.restrictions) obligations.push(`${r} (${name})`);
  }

  if (!record.author.trim()) {
    quarantined = true;
    reasons.push('author not recorded');
  }
  if (!record.sourceUrl.trim()) {
    quarantined = true;
    reasons.push('source URL not recorded');
  }

  if (quarantined) {
    return { menu: 'unverified', commercialAllowed: false, reasons, obligations, restrictiveLayers };
  }
  if (denied) {
    return { menu: 'noncommercial', commercialAllowed: false, reasons, obligations, restrictiveLayers };
  }
  reasons.push('all layers verified and allow commercial use');
  return { menu: 'commercial', commercialAllowed: true, reasons, obligations, restrictiveLayers };
}

/** Structural validation of a license record (shape + completeness). */
export function validateLicenseRecord(record: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (typeof record !== 'object' || record === null) return { ok: false, errors: ['license record must be an object'] };
  const r = record as Partial<LicenseRecord>;
  const checkLayer = (name: string, layer: unknown, required: boolean) => {
    if (layer === undefined) {
      if (required) errors.push(`${name} layer missing`);
      return;
    }
    if (typeof layer !== 'object' || layer === null) { errors.push(`${name} layer must be an object`); return; }
    const l = layer as Partial<LicenseLayer>;
    if (typeof l.licenseId !== 'string' || !l.licenseId) errors.push(`${name}.licenseId required`);
    if (typeof l.licenseName !== 'string' || !l.licenseName) errors.push(`${name}.licenseName required`);
    if (!l.terms || typeof l.terms !== 'object') errors.push(`${name}.terms required`);
    else {
      if (!['allowed', 'denied', 'unknown'].includes(l.terms.commercialUse)) errors.push(`${name}.terms.commercialUse invalid`);
      if (!['allowed', 'denied', 'unknown'].includes(l.terms.embedInCommercialGame)) errors.push(`${name}.terms.embedInCommercialGame invalid`);
      if (!Array.isArray(l.terms.restrictions)) errors.push(`${name}.terms.restrictions must be an array`);
    }
    if (!['verified', 'unverified', 'conflicting'].includes(l.verification ?? '')) errors.push(`${name}.verification invalid`);
  };
  checkLayer('asset', r.asset, true);
  checkLayer('modelWeights', r.modelWeights, false);
  checkLayer('modelCode', r.modelCode, false);
  checkLayer('generatedOutput', r.generatedOutput, false);
  if (typeof r.author !== 'string') errors.push('author required');
  if (typeof r.sourceUrl !== 'string') errors.push('sourceUrl required');
  if (typeof r.acquiredAt !== 'string' || !r.acquiredAt) errors.push('acquiredAt required');
  if (!Array.isArray(r.modificationHistory)) errors.push('modificationHistory must be an array');
  return { ok: errors.length === 0, errors };
}
