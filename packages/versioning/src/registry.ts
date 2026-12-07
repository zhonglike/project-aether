// M18 version registry: the four version domains, kept distinct and
// independently queryable (bridge #27 M18 acceptance #1):
//
//   engine  — the Aether engine release version (semver, e.g. 2.2.0)
//   project — a project's content version (monotonic snapshot counter)
//             plus its on-disk manifest format version
//   resource— versioned data formats (scene, VN story, script graph,
//             asset registry, backend DB schema) and per-asset content
//             versions (content hash + ordinal per logical asset)
//   sdk     — the plugin SDK API version plugins declare compatibility
//             against (M27; the permission gate is reused, not rebuilt)
//
// A "format" is any versioned data shape. Every format registers its
// current version, the oldest version still readable, whether a missing
// version field means the legacy v0 shape, and its migration steps.
import { CURRENT_FORMAT_VERSION } from '@aether/engine-core';

export const ENGINE_VERSION = '2.2.0';
export const SDK_VERSION = '1.0.0';

/**
 * Engine version-numbering rule (owner, 2026-12-07):
 *
 *   X.Y.Z — a FEATURE update (大更新: new modules/game types/format
 *   additions) increments the SECOND digit and zeroes the third
 *   (2.2.0 -> 2.3.0). A SMALL update (小更新: fixes, polish) increments
 *   the THIRD digit (2.3.0 -> 2.3.1). The first digit is reserved for
 *   generational rewrites.
 *
 * Compatibility semantics that follow from the rule:
 * - Same X.Y line (patch differs only): fully compatible both ways.
 *   Small updates must never introduce incompatible data-format
 *   changes; format changes belong to feature updates and ship with
 *   migration steps.
 * - Older X.Y line: the newer engine reads older data through the
 *   format migration chains (MIGRATION_REQUIRED at the format level).
 * - Newer X.Y line: an older engine must refuse (INCOMPATIBLE) —
 *   the data may use formats/features it does not know.
 */
export interface EngineVersionParts { major: number; feature: number; patch: number }

export function parseEngineVersion(v: string): EngineVersionParts | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  if (!m) return null;
  return { major: Number(m[1]), feature: Number(m[2]), patch: Number(m[3]) };
}

export function formatEngineVersion(p: EngineVersionParts): string {
  return `${p.major}.${p.feature}.${p.patch}`;
}

/** Next feature (大更新) version: second digit +1, third zeroed. */
export function nextFeatureVersion(v: string = ENGINE_VERSION): string {
  const p = parseEngineVersion(v);
  if (!p) throw new Error(`malformed engine version: ${v}`);
  return formatEngineVersion({ major: p.major, feature: p.feature + 1, patch: 0 });
}

/** Next small-update (小更新) version: third digit +1. */
export function nextPatchVersion(v: string = ENGINE_VERSION): string {
  const p = parseEngineVersion(v);
  if (!p) throw new Error(`malformed engine version: ${v}`);
  return formatEngineVersion({ major: p.major, feature: p.feature, patch: p.patch + 1 });
}

export type VersionBumpKind = 'same' | 'patch' | 'feature' | 'generation' | 'downgrade' | 'malformed';

/** Classify the change from one engine version to another. */
export function versionBumpKind(from: string, to: string): VersionBumpKind {
  const a = parseEngineVersion(from);
  const b = parseEngineVersion(to);
  if (!a || !b) return 'malformed';
  const cmp = compareEngineVersions(from, to);
  if (cmp === 0) return 'same';
  if (cmp > 0) return 'downgrade';
  if (b.major !== a.major) return 'generation';
  if (b.feature !== a.feature) return 'feature';
  return 'patch';
}

/** The X.Y feature line of an engine version, e.g. `2.2.x`. */
export function engineLineOf(v: string): string | null {
  const p = parseEngineVersion(v);
  return p ? `${p.major}.${p.feature}.x` : null;
}

export interface VersionNumberingRule {
  scheme: 'X.Y.Z';
  /** Digit incremented by a feature update (大更新). */
  featureDigit: 2;
  /** Digit incremented by a small update (小更新). */
  patchDigit: 3;
  current: string;
  nextFeature: string;
  nextPatch: string;
  compatibility: {
    sameFeatureLine: 'COMPATIBLE';
    olderFeatureLine: 'MIGRATION_REQUIRED';
    newerFeatureLine: 'INCOMPATIBLE';
  };
  rule: string;
}

/** Machine-readable form of the owner version-numbering rule. */
export const VERSION_NUMBERING_RULE: VersionNumberingRule = {
  scheme: 'X.Y.Z',
  featureDigit: 2,
  patchDigit: 3,
  current: ENGINE_VERSION,
  nextFeature: nextFeatureVersion(),
  nextPatch: nextPatchVersion(),
  compatibility: {
    sameFeatureLine: 'COMPATIBLE',
    olderFeatureLine: 'MIGRATION_REQUIRED',
    newerFeatureLine: 'INCOMPATIBLE',
  },
  rule: 'Feature updates increment the second digit and zero the third; small updates increment the third digit. Patch differences within one X.Y line are compatible; older feature lines migrate per-format; newer feature lines are refused by older engines.',
};

export const PROJECT_MANIFEST_FORMAT_VERSION = 1;
export const VERSION_STORE_FORMAT_VERSION = 1;
export const ASSET_VERSION_INDEX_FORMAT_VERSION = 1;
export const BACKEND_DB_SCHEMA_VERSION = 2;
export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_STORE_FORMAT_VERSION = 1;

export type VersionDomain = 'engine' | 'project' | 'resource' | 'sdk';

export interface FormatRegistration {
  /** Stable format id, e.g. 'aether.scene'. */
  formatId: string;
  domain: VersionDomain;
  /** Version this build writes. */
  currentVersion: number;
  /** Oldest version this build can still read (via migration chain). */
  minReadableVersion: number;
  /**
   * True when data without a version field is defined to be the v0 shape
   * (pre-versioning legacy). False = missing version field is refused,
   * never guessed (M18 acceptance #7).
   */
  legacyZeroWhenMissing: boolean;
  /** Migration step ids available, keyed by from-version. */
  migrationSteps: Readonly<Record<number, string>>;
  description: string;
}

const REGISTRY = new Map<string, FormatRegistration>();

export function registerFormat(reg: FormatRegistration): void {
  if (REGISTRY.has(reg.formatId)) {
    throw new Error(`format ${reg.formatId} already registered`);
  }
  REGISTRY.set(reg.formatId, reg);
}

export function getFormat(formatId: string): FormatRegistration | undefined {
  return REGISTRY.get(formatId);
}

export function listFormats(): FormatRegistration[] {
  return [...REGISTRY.values()].sort((a, b) => a.formatId.localeCompare(b.formatId));
}

/** Test-only: clear registrations between suites. */
export function resetFormatRegistryForTests(): void {
  REGISTRY.clear();
  registerBuiltinFormats();
}

export function registerBuiltinFormats(): void {
  if (REGISTRY.size > 0) return;
  registerFormat({
    formatId: 'aether.scene',
    domain: 'resource',
    currentVersion: CURRENT_FORMAT_VERSION,
    minReadableVersion: 0,
    legacyZeroWhenMissing: true,
    migrationSteps: { 0: 'scene.v0-to-v1', 1: 'scene.v1-to-v2' },
    description: 'Scene data (engine-core SceneData.formatVersion)',
  });
  registerFormat({
    formatId: 'aether.vn-story',
    domain: 'resource',
    currentVersion: 1,
    minReadableVersion: 1,
    legacyZeroWhenMissing: false,
    migrationSteps: {},
    description: 'Visual-novel story format (visual-novel VN_FORMAT_VERSION)',
  });
  registerFormat({
    formatId: 'aether.script-graph',
    domain: 'resource',
    currentVersion: 1,
    minReadableVersion: 1,
    legacyZeroWhenMissing: false,
    migrationSteps: {},
    description: 'Visual-scripting graph format (scripting GRAPH_FORMAT_VERSION)',
  });
  registerFormat({
    formatId: 'aether.asset-versions',
    domain: 'resource',
    currentVersion: ASSET_VERSION_INDEX_FORMAT_VERSION,
    minReadableVersion: 1,
    legacyZeroWhenMissing: false,
    migrationSteps: {},
    description: 'Asset version index (logical asset -> content versions)',
  });
  registerFormat({
    formatId: 'aether.project-manifest',
    domain: 'project',
    currentVersion: PROJECT_MANIFEST_FORMAT_VERSION,
    minReadableVersion: 1,
    legacyZeroWhenMissing: false,
    migrationSteps: {},
    description: 'Project manifest (project.json written by the version store)',
  });
  registerFormat({
    formatId: 'aether.version-store',
    domain: 'project',
    currentVersion: VERSION_STORE_FORMAT_VERSION,
    minReadableVersion: 1,
    legacyZeroWhenMissing: false,
    migrationSteps: {},
    description: 'Version snapshot store layout (.aether/versions)',
  });
  registerFormat({
    formatId: 'aether.backend-db',
    domain: 'resource',
    currentVersion: BACKEND_DB_SCHEMA_VERSION,
    minReadableVersion: 1,
    legacyZeroWhenMissing: false,
    migrationSteps: {},
    description: 'Backend SQLite schema (services/backend schema_migrations)',
  });
  registerFormat({
    formatId: 'aether.backup',
    domain: 'project',
    currentVersion: BACKUP_FORMAT_VERSION,
    minReadableVersion: 1,
    legacyZeroWhenMissing: false,
    migrationSteps: {},
    description: 'Disaster-recovery backup manifest + content-addressed blob store (.aether/backups)',
  });
  registerFormat({
    formatId: 'aether.backup-store',
    domain: 'project',
    currentVersion: BACKUP_STORE_FORMAT_VERSION,
    minReadableVersion: 1,
    legacyZeroWhenMissing: false,
    migrationSteps: {},
    description: 'Backup store layout (.aether/backups/backup-store.json)',
  });
}

registerBuiltinFormats();

export interface VersionInfo {
  engine: string;
  sdk: string;
  versionRule: VersionNumberingRule;
  formats: FormatRegistration[];
}

/** The four domains at a glance (engine + sdk + every registered format). */
export function versionInfo(): VersionInfo {
  return { engine: ENGINE_VERSION, sdk: SDK_VERSION, versionRule: VERSION_NUMBERING_RULE, formats: listFormats() };
}

/** Compare two semver-ish engine versions. Returns -1/0/1, NaN-safe. */
export function compareEngineVersions(a: string, b: string): number {
  const pa = a.split('.').map((s) => Number.parseInt(s, 10));
  const pb = b.split('.').map((s) => Number.parseInt(s, 10));
  for (let i = 0; i < 3; i++) {
    const x = Number.isFinite(pa[i]) ? pa[i]! : 0;
    const y = Number.isFinite(pb[i]) ? pb[i]! : 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
