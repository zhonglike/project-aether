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
export const PROJECT_MANIFEST_FORMAT_VERSION = 1;
export const VERSION_STORE_FORMAT_VERSION = 1;
export const ASSET_VERSION_INDEX_FORMAT_VERSION = 1;
export const BACKEND_DB_SCHEMA_VERSION = 1;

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
}

registerBuiltinFormats();

export interface VersionInfo {
  engine: string;
  sdk: string;
  formats: FormatRegistration[];
}

/** The four domains at a glance (engine + sdk + every registered format). */
export function versionInfo(): VersionInfo {
  return { engine: ENGINE_VERSION, sdk: SDK_VERSION, formats: listFormats() };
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
