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
import {
  ENGINE_VERSION, engineLineOf, getFormat, parseEngineVersion, versionBumpKind,
  type VersionBumpKind,
} from './registry.js';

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

/**
 * Engine-line compatibility (owner version rule, 2026-12-07): X.Y.Z —
 * feature updates bump Y, small updates bump Z.
 *
 * - Same X.Y line: COMPATIBLE (patch differences never break data;
 *   small updates must not change formats incompatibly).
 * - Older X.Y line: MIGRATION_REQUIRED — the running engine reads the
 *   data through format migration chains (per-format verdicts decide
 *   the details).
 * - Newer X.Y line (or newer generation): INCOMPATIBLE — refuse rather
 *   than misread data from a newer engine.
 * - Malformed: INCOMPATIBLE.
 */
export interface EngineLineAssessment {
  verdict: CompatVerdict;
  foundEngineVersion: string | null;
  runningEngineVersion: string;
  foundLine: string | null;
  runningLine: string | null;
  bump: VersionBumpKind;
  reason: string;
}

export function assessEngineLine(foundEngineVersion: unknown, running: string = ENGINE_VERSION): EngineLineAssessment {
  const run = parseEngineVersion(running);
  const base = { runningEngineVersion: running, runningLine: engineLineOf(running) };
  if (!run) {
    return {
      ...base, verdict: 'INCOMPATIBLE', foundEngineVersion: null, foundLine: null, bump: 'malformed',
      reason: `running engine version ${JSON.stringify(running)} is malformed; refusing to assess compatibility`,
    };
  }
  if (typeof foundEngineVersion !== 'string' || !parseEngineVersion(foundEngineVersion)) {
    return {
      ...base, verdict: 'INCOMPATIBLE', foundEngineVersion: null, foundLine: null, bump: 'malformed',
      reason: `malformed engine version ${JSON.stringify(foundEngineVersion)}; refusing to guess`,
    };
  }
  const found = parseEngineVersion(foundEngineVersion)!;
  const bump = versionBumpKind(foundEngineVersion, running);
  const foundLine = engineLineOf(foundEngineVersion);
  if (found.major === run.major && found.feature === run.feature) {
    return {
      ...base, verdict: 'COMPATIBLE', foundEngineVersion, foundLine, bump,
      reason: `same ${run.major}.${run.feature}.x line (patch differences are compatible by rule)`,
    };
  }
  if (found.major < run.major || (found.major === run.major && found.feature < run.feature)) {
    return {
      ...base, verdict: 'MIGRATION_REQUIRED', foundEngineVersion, foundLine, bump,
      reason: `written by older engine line ${found.major}.${found.feature}.x; formats migrate per-format`,
    };
  }
  return {
    ...base, verdict: 'INCOMPATIBLE', foundEngineVersion, foundLine, bump,
    reason: `written by newer engine ${foundEngineVersion} (running ${running}); upgrade the engine instead of misreading newer data`,
  };
}

export interface ProjectOpenSceneInput {
  sceneId: string;
  formatVersion?: unknown;
}

export interface ProjectOpenAssessment {
  verdict: CompatVerdict;
  basis: string;
  engineLine: EngineLineAssessment | null;
  sceneFormats: { sceneId: string; assessment: CompatAssessment }[];
  reason: string;
}

/**
 * Project-open verdict under the owner numbering rule: the recorded
 * engine line is assessed first (same X.Y compatible, older X.Y
 * migrates, newer X.Y refused), then each recorded scene format gets
 * its own verdict. The overall verdict is the most restrictive one:
 * INCOMPATIBLE/UNKNOWN_FORMAT blocks opening, MIGRATION_REQUIRED means
 * governed migration must run, COMPATIBLE opens as-is.
 */
export function assessProjectOpen(input: {
  engineVersion?: unknown;
  scenes?: readonly ProjectOpenSceneInput[];
  runningEngineVersion?: string;
  basis?: string;
}): ProjectOpenAssessment {
  const engineLine = assessEngineLine(input.engineVersion, input.runningEngineVersion ?? ENGINE_VERSION);
  const sceneFormats = (input.scenes ?? []).map((s) => ({
    sceneId: s.sceneId,
    assessment: assessCompatibility('aether.scene', s.formatVersion),
  }));
  const blockers = sceneFormats.filter((s) => s.assessment.verdict === 'INCOMPATIBLE' || s.assessment.verdict === 'UNKNOWN_FORMAT');
  const migrations = sceneFormats.filter((s) => s.assessment.verdict === 'MIGRATION_REQUIRED');
  let verdict: CompatVerdict;
  let reason: string;
  if (engineLine.verdict === 'INCOMPATIBLE' || blockers.some((s) => s.assessment.verdict === 'INCOMPATIBLE')) {
    verdict = 'INCOMPATIBLE';
    reason = engineLine.verdict === 'INCOMPATIBLE'
      ? engineLine.reason
      : `scene ${blockers[0]!.sceneId}: ${blockers[0]!.assessment.reason}`;
  } else if (blockers.length > 0) {
    verdict = 'UNKNOWN_FORMAT';
    reason = `scene ${blockers[0]!.sceneId}: ${blockers[0]!.assessment.reason}`;
  } else if (engineLine.verdict === 'MIGRATION_REQUIRED' || migrations.length > 0) {
    verdict = 'MIGRATION_REQUIRED';
    reason = migrations.length > 0
      ? `scene ${migrations[0]!.sceneId}: ${migrations[0]!.assessment.reason}`
      : engineLine.reason;
  } else {
    verdict = 'COMPATIBLE';
    reason = engineLine.reason;
  }
  return {
    verdict,
    basis: input.basis ?? 'recorded project engine version',
    engineLine,
    sceneFormats,
    reason,
  };
}
