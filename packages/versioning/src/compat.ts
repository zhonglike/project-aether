// M18 compatibility assessment (acceptance #3 + #7): opening old data
// yields an explicit verdict — never a silent misread.
//
//   COMPATIBLE          version == current; read as-is
//   MIGRATION_REQUIRED  older but a complete migration chain exists
//   INCOMPATIBLE        newer than supported, below minReadable, broken
//                       chain, or malformed version value
//   UNKNOWN_FORMAT      format id not registered; refused, never guessed
//
// A missing version field is treated as legacy v0 ONLY for formats that
// define that meaning (legacyZeroWhenMissing); otherwise it is
// INCOMPATIBLE. A non-integer / negative / string version is always
// INCOMPATIBLE — old data is never misread as a new format.
import { getFormat } from './registry.js';

export type CompatVerdict = 'COMPATIBLE' | 'MIGRATION_REQUIRED' | 'INCOMPATIBLE' | 'UNKNOWN_FORMAT';

export interface CompatAssessment {
  formatId: string;
  verdict: CompatVerdict;
  /** Effective version found (after legacy-zero rule); null when unknown. */
  foundVersion: number | null;
  currentVersion: number | null;
  /** True when foundVersion came from the missing-field legacy rule. */
  assumedLegacyZero: boolean;
  /** Migration step ids that would run, in order (MIGRATION_REQUIRED). */
  migrationPath: string[];
  reason: string;
}

export function assessCompatibility(formatId: string, found: unknown): CompatAssessment {
  const reg = getFormat(formatId);
  if (!reg) {
    return {
      formatId, verdict: 'UNKNOWN_FORMAT', foundVersion: null, currentVersion: null,
      assumedLegacyZero: false, migrationPath: [],
      reason: `format ${formatId} is not registered; refusing to guess its layout`,
    };
  }
  const base = { formatId, currentVersion: reg.currentVersion };
  let version: number;
  let assumedLegacyZero = false;
  if (found === undefined || found === null) {
    if (!reg.legacyZeroWhenMissing) {
      return {
        ...base, verdict: 'INCOMPATIBLE', foundVersion: null, assumedLegacyZero: false,
        migrationPath: [],
        reason: `version field missing and format ${formatId} defines no legacy v0; refusing to guess`,
      };
    }
    version = 0;
    assumedLegacyZero = true;
  } else if (typeof found !== 'number' || !Number.isInteger(found) || found < 0) {
    return {
      ...base, verdict: 'INCOMPATIBLE', foundVersion: null, assumedLegacyZero: false,
      migrationPath: [],
      reason: `malformed version value ${JSON.stringify(found)} for format ${formatId}`,
    };
  } else {
    version = found;
  }
  if (version > reg.currentVersion) {
    return {
      ...base, verdict: 'INCOMPATIBLE', foundVersion: version, assumedLegacyZero,
      migrationPath: [],
      reason: `version ${version} is newer than supported ${reg.currentVersion} (written by a newer engine)`,
    };
  }
  if (version < reg.minReadableVersion) {
    return {
      ...base, verdict: 'INCOMPATIBLE', foundVersion: version, assumedLegacyZero,
      migrationPath: [],
      reason: `version ${version} is below the oldest readable ${reg.minReadableVersion}`,
    };
  }
  if (version === reg.currentVersion) {
    return {
      ...base, verdict: 'COMPATIBLE', foundVersion: version, assumedLegacyZero,
      migrationPath: [], reason: 'current version',
    };
  }
  const path: string[] = [];
  for (let v = version; v < reg.currentVersion; v++) {
    const step = reg.migrationSteps[v];
    if (!step) {
      return {
        ...base, verdict: 'INCOMPATIBLE', foundVersion: version, assumedLegacyZero,
        migrationPath: [],
        reason: `no migration step from version ${v} to ${v + 1} for format ${formatId}`,
      };
    }
    path.push(step);
  }
  return {
    ...base, verdict: 'MIGRATION_REQUIRED', foundVersion: version, assumedLegacyZero,
    migrationPath: path,
    reason: `version ${version} -> ${reg.currentVersion} via ${path.join(', ')}`,
  };
}

/** Read a version field from a data record and assess it. */
export function assessRecord(formatId: string, data: Record<string, unknown>, versionField = 'formatVersion'): CompatAssessment {
  return assessCompatibility(formatId, data[versionField]);
}
