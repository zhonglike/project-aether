// F6 preset gallery tests: every template validates (spatial +
// terrain), generates a world passing the M13 baseline (no error
// diagnostics), records template metadata, and is deterministic.
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence,
  builtinRegistry, emptyScene, generateTerrain,
} from '@aether/engine-core';
import { AssetRegistry } from '@aether/engine-core/node';
import { LibraryStore } from '@aether/asset-library';
import {
  PRESET_TEMPLATES, PRESET_GENERATOR_VERSION, buildPresetBlueprint,
  blueprintHash, generateWorld, parseBlueprint, runWorldQuality,
  terrainParamsFor, validateAgainstTerrain, validateBlueprint,
  type PresetTemplateId, type WorldGenerationDeps,
} from '../src/index.js';

let dir: string;
let library: LibraryStore;
let registry: AssetRegistry;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-f6-'));
  registry = new AssetRegistry(path.join(dir, 'scene'));
  library = new LibraryStore(path.join(dir, 'scene'), registry);
});

function makeExecutor(): CommandExecutor {
  const scene = emptyScene('f6-test', 'F6 Test');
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

const IDS = PRESET_TEMPLATES.map((t) => t.id);

describe('F6 preset gallery', () => {
  it('F6-T01 gallery lists the four templates', () => {
    expect(IDS).toEqual(['island', 'canyon', 'harbor', 'plains']);
  });

  it.each(IDS)('F6-T02 %s validates clean (spatial + terrain) across seeds', (id: PresetTemplateId) => {
    for (const seed of [7, 42, 123]) {
      const bp = buildPresetBlueprint(id, { seed });
      const parsed = parseBlueprint(bp);
      expect(parsed.ok, parsed.errors.join('; ')).toBe(true);
      const spatial = validateBlueprint(bp).filter((i) => i.severity === 'error');
      expect(spatial, JSON.stringify(spatial)).toEqual([]);
      const terrain = validateAgainstTerrain(bp, generateTerrain(terrainParamsFor(bp))).filter((i) => i.severity === 'error');
      expect(terrain, JSON.stringify(terrain)).toEqual([]);
    }
  });

  it('F6-T03 template metadata recorded (id, generator version, parameter snapshot)', () => {
    const bp = buildPresetBlueprint('harbor', { seed: 99, size: 320, mode: 'commercial' });
    const meta = bp['template'] as { templateId: string; generatorVersion: string; parameters: Record<string, unknown> };
    expect(meta.templateId).toBe('harbor');
    expect(meta.generatorVersion).toBe(PRESET_GENERATOR_VERSION);
    expect(meta.parameters).toMatchObject({ seed: 99, size: 320, mode: 'commercial', terrainPreset: 'valley' });
    expect(bp.seed).toBe(99);
    expect(bp.world.size).toBe(320);
    // Metadata survives a parse round-trip (unknown fields preserved).
    const parsed = parseBlueprint(bp);
    expect(parsed.ok).toBe(true);
    expect((parsed.blueprint!['template'] as { templateId: string }).templateId).toBe('harbor');
  });

  it('F6-T04 determinism: same seed+version+params -> same hash; different seed differs', () => {
    for (const id of IDS) {
      const a = buildPresetBlueprint(id, { seed: 7 });
      const b = buildPresetBlueprint(id, { seed: 7 });
      expect(blueprintHash(a)).toBe(blueprintHash(b));
      const c = buildPresetBlueprint(id, { seed: 8 });
      expect(blueprintHash(c)).not.toBe(blueprintHash(a));
    }
  });

  it.each(IDS)('F6-T05 %s generates a playable world passing the M13 baseline', async (id: PresetTemplateId) => {
    const ex = makeExecutor();
    const bp = buildPresetBlueprint(id, { seed: 7 });
    const report = await generateWorld(deps(ex), bp);
    expect(report.entityCount).toBeGreaterThan(20);
    expect(report.counts.buildings).toBeGreaterThan(0);
    expect(report.counts.pois).toBeGreaterThanOrEqual(5);
    const quality = runWorldQuality(ex);
    const errors = quality.diagnostics.issues.filter((i) => i.severity === 'error');
    expect(errors, JSON.stringify(errors.slice(0, 3))).toEqual([]);
  }, 180_000);
});
