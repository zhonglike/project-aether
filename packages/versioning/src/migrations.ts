// M18 migration framework (acceptance #5 + #6):
//
// - Steps are pure functions on plain data, registered with stable ids.
// - Execution works on a deep clone: the caller's original data is never
//   mutated, so a mid-chain failure aborts safely with the original
//   intact and the migration retryable (#5).
// - Idempotency (#6): migrating already-current data is a no-op that
//   returns byte-identical canonical output; re-running the full chain
//   on migrated output yields the same hash. Each step's output version
//   is verified, so a step can never be applied twice to the same data.
// - The result reports every applied step for the audit record (#2).
import { AetherError, ERR, SCENE_MIGRATIONS, canonicalStringify, sha256Hex } from '@aether/engine-core';
import { assessCompatibility } from './compat.js';
import { getFormat } from './registry.js';

export type MigrationFn = (data: Record<string, unknown>) => Record<string, unknown>;

export interface MigrationStep {
  id: string;
  formatId: string;
  fromVersion: number;
  toVersion: number;
  apply: MigrationFn;
}

const STEPS = new Map<string, MigrationStep>();

export function registerMigration(step: MigrationStep): void {
  if (STEPS.has(step.id)) throw new Error(`migration ${step.id} already registered`);
  if (step.toVersion !== step.fromVersion + 1) {
    throw new Error(`migration ${step.id} must upgrade exactly one version`);
  }
  STEPS.set(step.id, step);
}

export function getMigration(id: string): MigrationStep | undefined {
  return STEPS.get(id);
}

export function listMigrations(formatId?: string): MigrationStep[] {
  return [...STEPS.values()]
    .filter((s) => formatId === undefined || s.formatId === formatId)
    .sort((a, b) => a.formatId.localeCompare(b.formatId) || a.fromVersion - b.fromVersion);
}

export function resetMigrationsForTests(): void {
  STEPS.clear();
  registerBuiltinMigrations();
}

export function registerBuiltinMigrations(): void {
  if (STEPS.size > 0) return;
  for (const [from, fn] of Object.entries(SCENE_MIGRATIONS)) {
    const fromVersion = Number(from);
    registerMigration({
      id: `scene.v${fromVersion}-to-v${fromVersion + 1}`,
      formatId: 'aether.scene',
      fromVersion,
      toVersion: fromVersion + 1,
      apply: fn,
    });
  }
}

registerBuiltinMigrations();

export interface MigrationResult {
  data: Record<string, unknown>;
  fromVersion: number;
  toVersion: number;
  appliedSteps: string[];
  /** Canonical hash of the result; stable across idempotent re-runs. */
  resultHash: string;
  /** True when no step ran (already current). */
  noop: boolean;
}

export class MigrationFailure extends Error {
  readonly stepId: string;
  readonly formatId: string;
  constructor(stepId: string, formatId: string, cause: unknown) {
    super(`migration ${stepId} (${formatId}) failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.stepId = stepId;
    this.formatId = formatId;
  }
}

/**
 * Migrate `data` to the format's current version. Throws MigrationFailure
 * (or AetherError MIGRATION_FAILED for incompatible input) without ever
 * mutating `data`.
 */
export function migrateData(formatId: string, data: Record<string, unknown>, versionField = 'formatVersion'): MigrationResult {
  const reg = getFormat(formatId);
  if (!reg) throw new AetherError(ERR.MIGRATION_FAILED, `format ${formatId} is not registered`);
  const assessment = assessCompatibility(formatId, data[versionField]);
  if (assessment.verdict === 'INCOMPATIBLE' || assessment.verdict === 'UNKNOWN_FORMAT') {
    throw new AetherError(ERR.MIGRATION_FAILED, `cannot migrate ${formatId}: ${assessment.reason}`);
  }
  const fromVersion = assessment.foundVersion!;
  let current = structuredClone(data);
  if (assessment.assumedLegacyZero) current[versionField] = 0;
  const applied: string[] = [];
  for (const stepId of assessment.migrationPath) {
    const step = STEPS.get(stepId);
    if (!step) throw new MigrationFailure(stepId, formatId, 'step not registered');
    let next: Record<string, unknown>;
    try {
      next = step.apply(structuredClone(current));
    } catch (e) {
      throw new MigrationFailure(stepId, formatId, e);
    }
    if (next[versionField] !== step.toVersion) {
      throw new MigrationFailure(stepId, formatId, `step output version ${String(next[versionField])} != expected ${step.toVersion}`);
    }
    current = next;
    applied.push(stepId);
  }
  return {
    data: current,
    fromVersion,
    toVersion: reg.currentVersion,
    appliedSteps: applied,
    resultHash: sha256Hex(canonicalStringify(current)),
    noop: applied.length === 0,
  };
}
