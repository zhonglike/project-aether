// G15-A A2 command matrix generator/checker.
//
// Reads docs/ai-authoring/capability-manifest.json (117 commands, generated
// from the real TS registry) and writes native/command-matrix.json: the
// TS<->Rust parity contract for the A2 ported subset. Ported commands must
// behave identically on the Rust authority; unported commands must be
// rejected by Rust with UNKNOWN_COMMAND (never silently accepted).
//
// Usage:
//   ./node_modules/.bin/tsx native/tools/command-matrix.mts          (write)
//   ./node_modules/.bin/tsx native/tools/command-matrix.mts --check  (verify, exit 1 on drift)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MANIFEST_PATH = join(ROOT, 'docs/ai-authoring/capability-manifest.json');
const MATRIX_PATH = join(ROOT, 'native/command-matrix.json');
const VECTORS_PATH = join(ROOT, 'native/golden/a2-parity/vectors.json');

/** A2 ported subset (21 commands). Order fixed for stable output. */
export const PORTED_COMMANDS: readonly string[] = [
  'entity.create',
  'entity.delete',
  'entity.rename',
  'entity.setParent',
  'entity.setTags',
  'entity.setFlags',
  'component.set',
  'component.remove',
  'scene.setSetting',
  'scene.incrementCounter',
  'terrain.setHeight',
  'animation.setState',
  'animation.setParameter',
  'animation.setPlayback',
  'racing.setDatabase',
  'racing.startRace',
  'racing.checkpointPass',
  'racing.pause',
  'racing.resume',
  'racing.respawn',
  'racing.settle',
];

type Slice = 'adventure' | 'harbor' | 'vn';

interface ManifestCommand { type: string; capability: string }
interface MatrixCommand {
  type: string;
  capability: string;
  status: 'ported' | 'unported';
  slices: Slice[];
  goldenCovered: boolean;
  /** Extra parity notes (e.g. TD-050 semantics) for specific commands. */
  notes?: string[];
  /** Golden suites beyond a2-parity that cover this command. */
  additionalGoldenSuites?: string[];
}

/** Per-command parity notes pinned by the matrix (TD-050 and successors). */
const COMMAND_NOTES: Record<string, { notes: string[]; additionalGoldenSuites?: string[] }> = {
  'entity.create': {
    notes: [
      'TD-050(2): when params.entityId is not a string (missing/null/number/boolean/object/array), the executor injects a fresh UUID v4 during canonicalize, before footprint computation (TS executor.ts processSubmit/processTransaction semantics). Empty string is a string and is NOT injected; it fails str validation with VALIDATION_ERROR.',
      'TD-050(2): the command fingerprint is computed over the ORIGINAL submitted params (pre-injection); the WAL CommitRecord/TransactionRecord stores the canonical (post-injection) params. Idempotent resubmission is judged by the original fingerprint; WAL replay applies recorded deltas and never re-injects.',
      'TD-050(2): Rust UUID source is the OS random source (/dev/urandom) with fail-closed transient PERSISTENCE_FAULT on entropy failure (no non-cryptographic fallback); TS uses crypto.randomUUID with a Math.random fallback in non-secure contexts. Golden coverage injects TS-captured ids through a deterministic generator.',
      'Deep validation: RpgActor/RpgBattle/RpgNpc/RpgEnemy components via entity.create are named-rejected in Rust (VALIDATION_ERROR, matrix limitation) while TS deep-validates them; see docs/g15a/DEEP_VALIDATION_MATRIX.md.',
    ],
    additionalGoldenSuites: ['td050'],
  },
  'component.set': {
    notes: [
      'Deep validation: Animator fully ported; SpriteRenderer/Camera2D/Collider2D/Tilemap/RpgActor/RpgBattle/RpgNpc/RpgEnemy deep validators are not ported and are named-rejected (VALIDATION_ERROR, matrix limitation). See docs/g15a/DEEP_VALIDATION_MATRIX.md.',
    ],
  },
  'scene.setSetting': {
    notes: [
      'Deep validation: keys "rpg" and "cards" are named-rejected in Rust (VALIDATION_ERROR, matrix limitation) while TS deep-validates the wholesale world replacement. See docs/g15a/DEEP_VALIDATION_MATRIX.md.',
    ],
  },
};

function slicesFor(type: string, ported: boolean): Slice[] {
  if (!ported) return [];
  if (type.startsWith('racing.')) return ['harbor'];
  if (type === 'scene.setSetting') return ['vn', 'adventure'];
  return ['adventure'];
}

/** Command types exercised by the a2-parity golden vectors (empty if absent). */
function goldenCoveredTypes(): Set<string> {
  const covered = new Set<string>();
  if (!existsSync(VECTORS_PATH)) return covered;
  const vectors = JSON.parse(readFileSync(VECTORS_PATH, 'utf8')) as {
    steps?: { envelope?: { type?: string; commands?: { type?: string }[] } }[];
  };
  for (const step of vectors.steps ?? []) {
    if (step.envelope?.type) covered.add(step.envelope.type);
    for (const c of step.envelope?.commands ?? []) {
      if (c.type) covered.add(c.type);
    }
  }
  return covered;
}

function buildMatrix(): { matrix: Record<string, unknown>; commands: MatrixCommand[] } {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as {
    manifestVersion: number;
    engine?: { version?: string };
    commands: ManifestCommand[];
  };
  const portedSet = new Set(PORTED_COMMANDS);
  const manifestTypes = new Set(manifest.commands.map((c) => c.type));
  const missingPorted = PORTED_COMMANDS.filter((t) => !manifestTypes.has(t));
  if (missingPorted.length > 0) {
    throw new Error(`ported commands missing from capability manifest: ${missingPorted.join(', ')}`);
  }
  const covered = goldenCoveredTypes();
  const commands: MatrixCommand[] = manifest.commands.map((c) => {
    const ported = portedSet.has(c.type);
    const extra = COMMAND_NOTES[c.type];
    return {
      type: c.type,
      capability: c.capability,
      status: ported ? 'ported' : 'unported',
      slices: slicesFor(c.type, ported),
      goldenCovered: covered.has(c.type),
      ...(extra ? { notes: extra.notes } : {}),
      ...(extra?.additionalGoldenSuites ? { additionalGoldenSuites: extra.additionalGoldenSuites } : {}),
    };
  });
  const matrix = {
    protocolVersion: 1,
    generatedFrom: {
      manifest: 'docs/ai-authoring/capability-manifest.json',
      manifestVersion: manifest.manifestVersion,
      engineVersion: manifest.engine?.version ?? null,
      commandCount: commands.length,
      portedCount: commands.filter((c) => c.status === 'ported').length,
      unportedCount: commands.filter((c) => c.status === 'unported').length,
      goldenSuite: 'a2-parity',
      additionalGoldenSuites: ['td050'],
      generator: 'native/tools/command-matrix.mts',
    },
    commands,
  };
  return { matrix, commands };
}

function main(): void {
  const check = process.argv.includes('--check');
  const { matrix, commands } = buildMatrix();
  const ported = commands.filter((c) => c.status === 'ported');
  const coveredPorted = ported.filter((c) => c.goldenCovered);
  if (!check) {
    writeFileSync(MATRIX_PATH, JSON.stringify(matrix, null, 2) + '\n');
    console.log(
      `command-matrix: wrote ${MATRIX_PATH} ` +
      `(${commands.length} commands, ${ported.length} ported, ${commands.length - ported.length} unported, ` +
      `${coveredPorted.length}/${ported.length} ported golden-covered)`,
    );
    return;
  }
  // --check: on-disk matrix must agree with the manifest-derived matrix.
  if (!existsSync(MATRIX_PATH)) {
    console.error('command-matrix --check: native/command-matrix.json does not exist');
    process.exit(1);
  }
  const onDisk = JSON.parse(readFileSync(MATRIX_PATH, 'utf8')) as {
    protocolVersion?: number;
    commands?: MatrixCommand[];
  };
  const problems: string[] = [];
  if (onDisk.protocolVersion !== 1) problems.push(`protocolVersion ${String(onDisk.protocolVersion)} != 1`);
  const diskByType = new Map((onDisk.commands ?? []).map((c) => [c.type, c]));
  const expectedByType = new Map(commands.map((c) => [c.type, c]));
  for (const type of expectedByType.keys()) {
    if (!diskByType.has(type)) problems.push(`matrix missing command ${type}`);
  }
  for (const type of diskByType.keys()) {
    if (!expectedByType.has(type)) problems.push(`matrix has unknown command ${type} (not in manifest)`);
  }
  for (const [type, expected] of expectedByType) {
    const actual = diskByType.get(type);
    if (!actual) continue;
    if (actual.capability !== expected.capability) {
      problems.push(`${type}: capability ${actual.capability} != manifest ${expected.capability}`);
    }
    if (actual.status !== expected.status) {
      problems.push(`${type}: status ${actual.status} != expected ${expected.status}`);
    }
    if (JSON.stringify(actual.slices) !== JSON.stringify(expected.slices)) {
      problems.push(`${type}: slices ${JSON.stringify(actual.slices)} != expected ${JSON.stringify(expected.slices)}`);
    }
    // goldenCovered is only checked when the golden package exists;
    // before first generation every entry is legitimately false.
    if (existsSync(VECTORS_PATH) && actual.goldenCovered !== expected.goldenCovered) {
      problems.push(`${type}: goldenCovered ${String(actual.goldenCovered)} != vectors ${String(expected.goldenCovered)}`);
    }
  }
  if (problems.length > 0) {
    console.error(`command-matrix --check: FAIL (${problems.length} drift(s))`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(
    `command-matrix --check: PASS (${commands.length} commands, ${ported.length} ported, ` +
    `${coveredPorted.length}/${ported.length} ported golden-covered)`,
  );
}

main();
