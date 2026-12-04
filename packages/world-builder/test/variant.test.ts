// F7 variant tests: reproducibility, difference, failure
// zero-pollution, single-Undo restore.
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence,
  builtinRegistry, emptyScene,
} from '@aether/engine-core';
import { AssetRegistry } from '@aether/engine-core/node';
import { LibraryStore } from '@aether/asset-library';
import {
  buildPresetBlueprint, blueprintHash, demoBlueprint, generateWorld,
  variantBlueprint, type WorldGenerationDeps,
} from '../src/index.js';

let dir: string;
let library: LibraryStore;
let registry: AssetRegistry;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-f7-'));
  registry = new AssetRegistry(path.join(dir, 'scene'));
  library = new LibraryStore(path.join(dir, 'scene'), registry);
});

function makeExecutor(): CommandExecutor {
  const scene = emptyScene('f7-test', 'F7 Test');
  return new CommandExecutor({
    initialScene: scene,
    registry: builtinRegistry(),
    commands: new CommandRegistry(BUILTIN_COMMANDS),
    persistence: new MemoryPersistence(scene),
    assets: registry,
  });
}

function deps(executor: CommandExecutor): WorldGenerationDeps {
  return { executor, library, readAssetBytes: (id) => registry.read(id), actor: 'owner' };
}

describe('F7 seed randomizer + variants', () => {
  it('F7-T01 fixed-seed variant is reproducible; differs from original', () => {
    const original = buildPresetBlueprint('island', { seed: 7 });
    const v1 = variantBlueprint(original, 42);
    const v2 = variantBlueprint(original, 42);
    expect(v1.ok).toBe(true);
    expect(v1.source).toBe('template');
    expect(blueprintHash(v1.blueprint)).toBe(blueprintHash(v2.blueprint));
    expect(blueprintHash(v1.blueprint)).not.toBe(blueprintHash(original));
    expect(v1.blueprint.seed).toBe(42);
    const meta = v1.blueprint['variant'] as { fromSeed: number; seed: number };
    expect(meta).toMatchObject({ fromSeed: 7, seed: 42 });
  });

  it('F7-T02 reseed path for non-template blueprints validates clean', () => {
    const demo = demoBlueprint();
    const v = variantBlueprint(demo, 1234);
    expect(v.source).toBe('reseed');
    expect(v.ok, JSON.stringify(v.issues.filter((i) => i.severity === 'error'))).toBe(true);
    expect(blueprintHash(v.blueprint)).not.toBe(blueprintHash(demo));
    const v2 = variantBlueprint(demo, 1234);
    expect(blueprintHash(v.blueprint)).toBe(blueprintHash(v2.blueprint));
  });

  it('F7-T03 variant commit is one transaction; single Undo restores prior world', async () => {
    const ex = makeExecutor();
    const original = buildPresetBlueprint('plains', { seed: 7 });
    await generateWorld(deps(ex), original);
    const hashBefore = ex.getStateHash();
    const revBefore = ex.currentRevision;
    const variant = variantBlueprint(original, 99);
    expect(variant.ok).toBe(true);
    const report = await generateWorld(deps(ex), variant.blueprint);
    expect(report.entityCount).toBeGreaterThan(20);
    expect(ex.getStateHash()).not.toBe(hashBefore);
    // World generation replaces the scene in one transaction: revision
    // advances by exactly one commit step for the whole world.
    expect(ex.currentRevision).toBe(revBefore + 1);
    const undone = await ex.undo('owner');
    expect(undone.status).toBe('committed');
    expect(ex.getStateHash()).toBe(hashBefore);
  }, 180_000);

  it('F7-T04 failed generation leaves the scene untouched (hash assertion)', async () => {
    const ex = makeExecutor();
    const original = buildPresetBlueprint('harbor', { seed: 7 });
    await generateWorld(deps(ex), original);
    const hashBefore = ex.getStateHash();
    const revBefore = ex.currentRevision;
    // Corrupt variant: settlement moved into the lake -> validation error.
    const broken = structuredClone(original);
    const lake = broken.waterways.find((w) => w.kind === 'lake') as { center: { x: number; z: number } };
    broken.settlements[0]!.center = { ...lake.center };
    await expect(generateWorld(deps(ex), broken)).rejects.toThrow();
    expect(ex.getStateHash()).toBe(hashBefore);
    expect(ex.currentRevision).toBe(revBefore);
  }, 180_000);
});
