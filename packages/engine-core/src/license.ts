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
  /**
   * External-party license declaration state (review #15, M38 action):
   * DECLARED = an external tool/provider claims a license, not yet checked;
   * VERIFIED = independent evidence recorded separately confirms a license;
   * CONFLICTED = a later declaration contradicts recorded evidence (the
   * asset is quarantined until a human resolves it). Declarations never
   * overwrite evidence.
   */
  declaration?: LicenseDeclaration;
}

export type LicenseDeclarationState = 'DECLARED' | 'VERIFIED' | 'CONFLICTED';

export interface LicenseDeclaration {
  state: LicenseDeclarationState;
  /** License id claimed by the external party, when one was declared. */
  declaredLicenseId?: string;
  /** Who declared it, e.g. 'external-tool:ffmpeg', 'provider:tripo'. */
  declaredBy?: string;
  declaredAt?: string;
  /** Independent verification evidence; only verification flows may set this. */
  evidence?: { verifiedBy: string; verifiedAt: string; evidenceRef: string; licenseId: string };
  /** Why the declaration conflicts with recorded evidence (CONFLICTED only). */
  conflictNote?: string;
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
    // FID-04 (judge finding 2026-12-05): catalog-consistency check. A
    // layer naming a catalog license but recording different commercial
    // terms cannot be trusted in either direction (a tampered or
    // mis-transcribed record could launder an NC license into a
    // commercial one) — quarantine until a human resolves it. Records
    // built via layerFromCatalog are exact by construction; custom
    // licenses (not in the catalog) are unaffected. Obligation fields
    // take the stricter of recorded/catalog below.
    const catalogEntry = LICENSE_CATALOG[layer.licenseId];
    if (catalogEntry && layer.verification === 'verified') {
      const ct = catalogEntry.terms;
      if (layer.terms.commercialUse !== ct.commercialUse || layer.terms.embedInCommercialGame !== ct.embedInCommercialGame) {
        quarantined = true;
        restrictiveLayers.push(name);
        reasons.push(`${name} layer terms conflict with catalog for ${layer.licenseId} (recorded commercialUse=${layer.terms.commercialUse}/embed=${layer.terms.embedInCommercialGame}, catalog commercialUse=${ct.commercialUse}/embed=${ct.embedInCommercialGame})`);
        continue;
      }
    }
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
    // Obligations take the stricter of recorded/catalog terms (FID-04).
    const ct = catalogEntry?.terms;
    if (layer.terms.attributionRequired || ct?.attributionRequired) obligations.push(`attribution required (${name}: ${layer.licenseId})`);
    if (layer.terms.shareAlike || ct?.shareAlike) obligations.push(`share-alike applies to derivatives (${name}: ${layer.licenseId})`);
    if (layer.terms.modificationsAllowed === false || ct?.modificationsAllowed === false) obligations.push(`modifications not allowed (${name}: ${layer.licenseId})`);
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

  // Declaration three-state (review #15): a declaration can never upgrade a
  // judgement by itself, and a conflict with recorded evidence quarantines.
  const decl = record.declaration;
  if (decl) {
    if (decl.state === 'CONFLICTED') {
      quarantined = true;
      restrictiveLayers.push('declaration');
      reasons.push(`license declaration conflicts with recorded evidence${decl.conflictNote ? `: ${decl.conflictNote}` : ''}`);
    } else if (decl.state === 'VERIFIED') {
      if (!decl.evidence || decl.evidence.licenseId !== record.asset.licenseId) {
        quarantined = true;
        restrictiveLayers.push('declaration');
        reasons.push('declaration claims VERIFIED without matching verification evidence');
      }
    } else if (decl.state === 'DECLARED' && !decl.evidence && record.asset.verification === 'verified') {
      // A bare declaration must not self-verify the asset layer.
      quarantined = true;
      restrictiveLayers.push('declaration');
      reasons.push('asset layer is marked verified but only an unverified external declaration backs it');
    }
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
  if (r.declaration !== undefined) {
    const d = r.declaration as Partial<LicenseDeclaration> | null;
    if (!d || typeof d !== 'object') errors.push('declaration must be an object');
    else {
      if (!['DECLARED', 'VERIFIED', 'CONFLICTED'].includes(d.state ?? '')) errors.push('declaration.state invalid');
      if (d.state === 'VERIFIED' && (!d.evidence || typeof d.evidence.licenseId !== 'string' || !d.evidence.licenseId)) {
        errors.push('declaration VERIFIED requires evidence.licenseId');
      }
      if (d.state === 'CONFLICTED' && typeof d.conflictNote !== 'string') errors.push('declaration CONFLICTED requires conflictNote');
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Record an external party's license declaration (review #15). A declaration
 * NEVER overwrites verification evidence and can never move a record to
 * VERIFIED by itself:
 * - no prior evidence -> state DECLARED (judgement stays quarantined via the
 *   unverified layers);
 * - prior evidence confirms the same license id -> state stays VERIFIED;
 * - prior evidence confirms a different license id -> state CONFLICTED, the
 *   evidence and layers are preserved untouched, and judgeLicense
 *   quarantines the asset until a human resolves the conflict.
 * Pure function: returns a new record, input is not mutated.
 */
export function applyToolDeclaration(
  record: LicenseRecord,
  decl: { licenseId?: string; declaredBy: string; declaredAt?: string },
): LicenseRecord {
  const at = decl.declaredAt ?? new Date().toISOString();
  const evidence = record.declaration?.evidence;
  const evidenceLicenseId = evidence?.licenseId
    ?? (record.asset.verification === 'verified' ? record.asset.licenseId : undefined);
  const base: LicenseDeclaration = {
    ...(record.declaration ?? { state: 'DECLARED' as const }),
    ...(decl.licenseId ? { declaredLicenseId: decl.licenseId } : {}),
    declaredBy: decl.declaredBy,
    declaredAt: at,
  };
  if (evidenceLicenseId && decl.licenseId && decl.licenseId !== evidenceLicenseId) {
    return {
      ...record,
      declaration: {
        ...base,
        state: 'CONFLICTED',
        conflictNote: `${decl.declaredBy} declares ${decl.licenseId} but recorded evidence confirms ${evidenceLicenseId}`,
      },
      modificationHistory: [
        ...record.modificationHistory,
        { at, note: `license declaration conflict: ${decl.declaredBy} declares ${decl.licenseId}, evidence confirms ${evidenceLicenseId}; quarantined` },
      ],
    };
  }
  if (evidence && evidenceLicenseId && decl.licenseId === evidenceLicenseId) {
    return {
      ...record,
      declaration: { ...base, state: 'VERIFIED' },
      modificationHistory: [
        ...record.modificationHistory,
        { at, note: `license declaration by ${decl.declaredBy} matches recorded evidence (${evidenceLicenseId})` },
      ],
    };
  }
  return {
    ...record,
    declaration: { ...base, state: record.declaration?.state === 'CONFLICTED' ? 'CONFLICTED' : 'DECLARED' },
    modificationHistory: [
      ...record.modificationHistory,
      { at, note: `license declared by ${decl.declaredBy}${decl.licenseId ? `: ${decl.licenseId}` : ' (no license id)'}; not independently verified` },
    ],
  };
}

/**
 * Verify a license with independent evidence (review #15). This is the only
 * path to declaration state VERIFIED: it records the evidence separately
 * from any declaration and upgrades the asset layer from the catalog.
 * Resolving a CONFLICTED record requires evidence naming the true license;
 * the conflicting declaration stays on record for audit.
 */
export function verifyDeclaration(
  record: LicenseRecord,
  evidence: { verifiedBy: string; evidenceRef: string; licenseId: string; verifiedAt?: string },
): LicenseRecord {
  const at = evidence.verifiedAt ?? new Date().toISOString();
  const layer = layerFromCatalog(
    evidence.licenseId,
    'verified',
    `verified by ${evidence.verifiedBy} via ${evidence.evidenceRef}`,
  );
  return {
    ...record,
    asset: layer,
    verifiedBy: evidence.verifiedBy,
    declaration: {
      ...(record.declaration ?? { state: 'VERIFIED' as const }),
      state: 'VERIFIED',
      evidence: { verifiedBy: evidence.verifiedBy, verifiedAt: at, evidenceRef: evidence.evidenceRef, licenseId: evidence.licenseId },
    },
    modificationHistory: [
      ...record.modificationHistory,
      { at, note: `license verified as ${evidence.licenseId} by ${evidence.verifiedBy} (evidence: ${evidence.evidenceRef})` },
    ],
  };
}
