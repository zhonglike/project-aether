import { describe, expect, it, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence,
  builtinRegistry, emptyScene, generateTerrain, layerFromCatalog, sampleSlope,
  type LicenseRecord,
} from '@aether/engine-core';
import { AssetRegistry } from '@aether/engine-core/node';
import { LibraryStore } from '@aether/asset-library';
import { generatorById, coerceParams, writeGlb } from '@aether/modeling';
import { compileGraph, parseGraph } from '@aether/scripting';
import {
  BlueprintStore, PlannerError, blueprintHash, collectWorldBlueprint,
  createLlmPlanner, demoBlueprint, diffBlueprints, fulfillWorldRequirement,
  generateWorld, parseBlueprint, planFromRequirement, planFromUntrustedJson,
  repairWorld, runWorldQuality, terrainParamsFor, validateAgainstTerrain,
  validateBlueprint, writeWorldRequirement,
  type WorldBlueprint, type WorldGenerationDeps,
} from '../src/index.js';

// Evidence categories: REAL generation through M0 transactions on a real
// executor + real M16 library + real M36 generators; synthetic invalid
// blueprints for rejection paths.

let dir: string;
let library: LibraryStore;
let registry: AssetRegistry;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m5-'));
  registry = new AssetRegistry(path.join(dir, 'scene'));
  library = new LibraryStore(path.join(dir, 'scene'), registry);
});

function makeExecutor(): CommandExecutor {
  const scene = emptyScene('m5-test', 'M5 Test');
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

function cloneDemo(): WorldBlueprint {
  return structuredClone(demoBlueprint());
}

describe('M5-T01 blueprint parse + validation', () => {
  it('demo blueprint parses and validates clean; unknown fields preserved', () => {
    const bp = cloneDemo() as unknown as Record<string, unknown>;
    bp['futureField'] = { nested: [1, 2, 3] };
    (bp['pois'] as Record<string, unknown>[])[0]!['futurePoiField'] = 'kept';
    const parsed = parseBlueprint(bp);
    expect(parsed.ok).toBe(true);
    expect((parsed.blueprint as unknown as Record<string, unknown>)['futureField']).toEqual({ nested: [1, 2, 3] });
    expect(parsed.blueprint!.pois[0]!['futurePoiField']).toBe('kept');
    const issues = validateBlueprint(parsed.blueprint!);
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('rejects bad format, oversize input, and non-finite coordinates', () => {
    expect(parseBlueprint({ format: 'nope' }).ok).toBe(false);
    const huge = cloneDemo() as unknown as Record<string, unknown>;
    huge['padding'] = 'x'.repeat(600 * 1024);
    expect(parseBlueprint(huge).ok).toBe(false);
    const nan = cloneDemo();
    nan.pois[0]!.position.x = Number.NaN;
    expect(parseBlueprint(nan).ok).toBe(false);
  });

  it('validator catches settlement-in-river, disconnection, missing start, unreachable quest', () => {
    const inRiver = cloneDemo();
    inRiver.settlements[0]!.center = { x: 20, z: 0 };
    expect(validateBlueprint(inRiver).some((i) => i.code === 'SETTLEMENT_IN_WATER')).toBe(true);

    const disconnected = cloneDemo();
    disconnected.roads = disconnected.roads.filter((r) => r.id !== 'road-main');
    disconnected.bridges = [];
    expect(validateBlueprint(disconnected).some((i) => i.code === 'QUEST_UNREACHABLE')).toBe(true);
    const stranded = cloneDemo();
    stranded.settlements.push({ id: 'far-village', name: 'Far', center: { x: 90, z: 90 }, radius: 14, buildingCount: 2, style: 'village' });
    expect(validateBlueprint(stranded).some((i) => i.code === 'DISCONNECTED')).toBe(true);

    const noStart = cloneDemo();
    noStart.pois = noStart.pois.filter((p) => p.kind !== 'playerStart');
    expect(validateBlueprint(noStart).some((i) => i.code === 'NO_PLAYER_START')).toBe(true);

    const quest = cloneDemo();
    quest.gameplay!.collectCount = 9;
    expect(validateBlueprint(quest).some((i) => i.code === 'QUEST_UNREACHABLE')).toBe(true);
  });

  it('terrain-aware validation rejects a settlement on a cliff', () => {
    const bp = cloneDemo();
    bp.world.terrainPreset = 'mountains';
    bp.world.amplitude = 60;
    const grid = generateTerrain(terrainParamsFor(bp));
    // Find a genuinely steep spot far from the river.
    let steep: { x: number; z: number } | null = null;
    for (let x = -100; x < 100 && !steep; x += 4) {
      for (let z = -100; z < 100; z += 4) {
        if (Math.abs(x - 20) < 30) continue;
        if (sampleSlope(grid, x, z) > 0.8) { steep = { x, z }; break; }
      }
    }
    expect(steep).not.toBeNull();
    bp.settlements[0]!.center = steep!;
    const issues = validateAgainstTerrain(bp, grid);
    expect(issues.some((i) => i.code === 'SETTLEMENT_TOO_STEEP' && i.severity === 'error')).toBe(true);
  });
});

describe('M5-T02 blueprint store versions + diff + rollback', () => {
  it('versions increment, diff is structural, rollback restores content, tamper refused', () => {
    const store = new BlueprintStore(path.join(dir, 'blueprints'));
    const v1 = store.save(cloneDemo());
    expect(v1.version).toBe(1);
    const edited = cloneDemo();
    edited.settlements[0]!.buildingCount = 9;
    edited.pois.push({ id: 'crystal-4', kind: 'crystal', position: { x: 66, z: 14 } });
    const v2 = store.save(edited);
    expect(v2.version).toBe(2);
    expect(v2.contentHash).not.toBe(v1.contentHash);

    const diff = diffBlueprints(store.get('demo-world', 1), store.get('demo-world', 2));
    expect(diff.some((d) => d.path.includes('buildingCount'))).toBe(true);
    expect(diff.some((d) => d.path.includes('crystal-4') && d.kind === 'added')).toBe(true);

    const v3 = store.rollback('demo-world', 1);
    expect(v3.version).toBe(3);
    expect(v3.contentHash).toBe(v1.contentHash);
    expect(store.get('demo-world').settlements[0]!.buildingCount).toBe(6);

    const file = path.join(dir, 'blueprints', 'demo-world.v2.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { blueprint: WorldBlueprint };
    raw.blueprint.seed = 999;
    fs.writeFileSync(file, JSON.stringify(raw));
    expect(() => store.get('demo-world', 2)).toThrowError(/integrity/);
  });
});

describe('M5-T03 planning layer', () => {
  it('rule planner is deterministic and its blueprint validates (Chinese requirement)', () => {
    const text = '做一个有村庄、河流和桥的世界，东边有森林，收集3个水晶的任务，用拉杆打开大门';
    const a = planFromRequirement(text, { seed: 11 });
    const b = planFromRequirement(text, { seed: 11 });
    expect(blueprintHash(a.blueprint)).toBe(blueprintHash(b.blueprint));
    expect(a.planner).toBe('rule');
    expect(a.trace.length).toBeGreaterThan(3);
    expect(validateBlueprint(a.blueprint).filter((i) => i.severity === 'error')).toEqual([]);
    expect(a.blueprint.gameplay?.leverPoiId).toBe('lever-bridge');
  });

  it('LLM planner without credentials refuses; untrusted invalid blueprint rejected', async () => {
    const llm = createLlmPlanner({});
    await expect(llm.plan('a village')).rejects.toMatchObject({ code: 'CREDENTIALS_MISSING' });
    expect(llm.status).toBe('PARTIALLY VERIFIED');

    const bad = cloneDemo();
    bad.pois[0]!.position = { x: 9999, z: 0 };
    expect(() => planFromUntrustedJson(bad, 'llm')).toThrowError(PlannerError);
    const good = planFromUntrustedJson(cloneDemo(), 'agent');
    expect(good.planner).toBe('agent');
  });

  it('agent channel: requirement -> fulfil -> collect; receipt tamper rejected', () => {
    const channelDir = path.join(dir, 'channel');
    const manifest = writeWorldRequirement(channelDir, { requirementId: 'req-1', text: '村庄 河流 桥 森林 任务', seed: 5 });
    expect(() => collectWorldBlueprint(channelDir, manifest)).toThrowError(/not fulfilled/);
    const plan = planFromRequirement(manifest.text, { seed: manifest.seed });
    fulfillWorldRequirement(channelDir, manifest, plan.blueprint);
    const collected = collectWorldBlueprint(channelDir, manifest);
    expect(blueprintHash(collected.blueprint)).toBe(blueprintHash(plan.blueprint));

    const file = path.join(channelDir, 'results', 'req-1.json');
    const payload = JSON.parse(fs.readFileSync(file, 'utf8')) as { receipt: { blueprintHash: string }; blueprint: WorldBlueprint };
    payload.blueprint.seed = 12345;
    fs.writeFileSync(file, JSON.stringify(payload));
    expect(() => collectWorldBlueprint(channelDir, manifest)).toThrowError(/hash does not match/);
  });

  it('architecture: planning modules have no scene write path', () => {
    const srcDir = path.join(process.cwd(), 'src');
    for (const file of ['blueprint.ts', 'validate.ts', 'planner.ts', 'agent-channel.ts', 'store.ts', 'demo.ts']) {
      const src = fs.readFileSync(path.join(srcDir, file), 'utf8')
        .split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
      expect(src, file).not.toMatch(/submitTransaction|CommandExecutor|SceneStore|\.submit\(/);
    }
    const gen = fs.readFileSync(path.join(srcDir, 'generate.ts'), 'utf8');
    expect(gen).toMatch(/submitTransaction/);
  });
});

describe('M5-T04 world generation executor', () => {
  it('demo world generates deterministically; re-submit is idempotent', async () => {
    const ex1 = makeExecutor();
    const r1 = await generateWorld(deps(ex1), demoBlueprint());
    expect(r1.counts.buildings).toBe(6);
    expect(r1.counts.bridges).toBeGreaterThanOrEqual(1);
    expect(r1.counts.vegetation).toBeGreaterThan(10);
    expect(r1.assetReport.generated.length).toBeGreaterThanOrEqual(5);
    expect(r1.assetReport.qualityRejected).toEqual([]);

    const ex2 = makeExecutor();
    const r2 = await generateWorld(deps(ex2), demoBlueprint());
    expect(r2.sceneHash).toBe(r1.sceneHash);
    expect(r2.revision).toBe(r1.revision);

    const again = await generateWorld(deps(ex1), demoBlueprint());
    expect(again.revision).toBe(r1.revision);
    expect(ex1.getStateHash()).toBe(r1.sceneHash);
  });

  it('whole world undoes and redoes as one transaction', async () => {
    const ex = makeExecutor();
    const before = ex.getStateHash();
    const r = await generateWorld(deps(ex), demoBlueprint());
    expect(ex.getStateHash()).not.toBe(before);
    const undone = await ex.undo('owner');
    expect(undone.status).toBe('committed');
    expect(ex.getStateHash()).toBe(before);
    const redone = await ex.redo('owner');
    expect(redone.status).toBe('committed');
    expect(ex.getStateHash()).toBe(r.sceneHash);
  });

  it('generation failure is zero-pollution (dry-run rejects, real executor untouched)', async () => {
    const ex = makeExecutor();
    const bp = demoBlueprint();
    const prefix = `wb-${blueprintHash(bp).slice(0, 8)}`;
    // Pre-occupy a generated entity id so the world transaction must reject.
    const blocker = await ex.submit({
      commandId: 'blocker-1', actor: 'owner', baseRevision: ex.currentRevision,
      type: 'entity.create', params: { entityId: `${prefix}-river-river-main`, name: 'Blocker' },
    });
    expect(blocker.status).toBe('committed');
    const hashWithBlocker = ex.getStateHash();
    await expect(generateWorld(deps(ex), bp)).rejects.toMatchObject({ code: 'GENERATION_REJECTED' });
    expect(ex.getStateHash()).toBe(hashWithBlocker);
    expect(Object.keys(ex.getState().entities)).toEqual([`${prefix}-river-river-main`]);
  });

  it('invalid blueprint never reaches the executor', async () => {
    const ex = makeExecutor();
    const before = ex.getStateHash();
    const bad = cloneDemo();
    bad.settlements[0]!.center = { x: 20, z: 0 };
    await expect(generateWorld(deps(ex), bad)).rejects.toMatchObject({ code: 'BLUEPRINT_INVALID' });
    expect(ex.getStateHash()).toBe(before);
  });

  it('generated gameplay graph compiles under M14', async () => {
    const ex = makeExecutor();
    await generateWorld(deps(ex), demoBlueprint());
    const graphs = ex.getState().settings['graphs'] as Record<string, unknown> | undefined;
    expect(graphs).toBeDefined();
    const graphId = Object.keys(graphs!).find((k) => k.endsWith('-gameplay'))!;
    const parsed = parseGraph(graphs![graphId]);
    expect(parsed.graph).not.toBeNull();
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const compiled = compileGraph(parsed.graph!);
    expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });
});

describe('M5-T05 license-gated asset sourcing', () => {
  function importLibraryHouse(name: string, license: LicenseRecord, seed = 99): string {
    const def = generatorById('house')!;
    const mesh = def.generate(coerceParams(def, { seed }).coerced);
    const res = library.importAsset(writeGlb(mesh), name, {
      license, sourceKind: 'open-source', category: 'architecture',
    });
    expect(res.ok).toBe(true);
    return res.entry!.assetId;
  }

  function licenseWith(licenseId: string, verification: 'verified' | 'unverified'): LicenseRecord {
    return {
      asset: layerFromCatalog(licenseId, verification, 'test fixture'),
      author: 'Fixture Author',
      sourceUrl: 'https://example.invalid/fixture',
      acquiredAt: '2026-12-04T00:00:00.000Z',
      modificationHistory: [],
    };
  }

  it('commercial world excludes noncommercial + unverified assets and reports them', async () => {
    const ncId = importLibraryHouse('nc-house', licenseWith('CC-BY-NC-4.0', 'verified'));
    const uvId = importLibraryHouse('uv-house', licenseWith('CC-BY-4.0', 'unverified'), 100);
    const bp = cloneDemo();
    bp.assetPolicy.mode = 'commercial';
    const ex = makeExecutor();
    const r = await generateWorld(deps(ex), bp);
    const excludedIds = r.assetReport.excluded.map((e) => e.assetId);
    expect(excludedIds).toContain(ncId);
    expect(excludedIds).toContain(uvId);
    expect(r.assetReport.libraryUsed).toEqual([]);
    expect(r.assetReport.fallbacks.some((f) => f.includes('generated houses'))).toBe(true);
    // No placed entity references an excluded asset.
    for (const e of Object.values(ex.getState().entities)) {
      const mesh = e.components['MeshRenderer']?.['mesh'] as { assetId?: string } | undefined;
      expect([ncId, uvId]).not.toContain(mesh?.assetId);
    }
  });

  it('noncommercial world may use the noncommercial asset; unverified still excluded', async () => {
    const ncId = importLibraryHouse('nc-house', licenseWith('CC-BY-NC-4.0', 'verified'));
    const uvId = importLibraryHouse('uv-house', licenseWith('CC-BY-4.0', 'unverified'), 100);
    const ex = makeExecutor();
    const r = await generateWorld(deps(ex), demoBlueprint());
    expect(r.assetReport.libraryUsed.map((u) => u.assetId)).toContain(ncId);
    expect(r.assetReport.excluded.map((e) => e.assetId)).toContain(uvId);
  });
});

describe('M5-T06 quality loop', () => {
  it('diagnose -> unauthorized repair no-op -> authorized repair fixes -> undo restores', async () => {
    const ex = makeExecutor();
    await generateWorld(deps(ex), demoBlueprint());
    const report = runWorldQuality(ex);
    expect(report.reportHash).toMatch(/^[0-9a-f]{64}$/);
    expect(report.config.floatGap).toBeGreaterThan(0);
    const baselineIssues = report.issueCount;

    // Break the world: lift one building 5m into the air.
    const state = ex.getState();
    const building = Object.values(state.entities).find((e) => e.tags.includes('building'))!;
    const pos = building.components['Transform']!['position'] as { x: number; y: number; z: number };
    const lifted = await ex.submit({
      commandId: 'lift-1', actor: 'owner', baseRevision: ex.currentRevision,
      type: 'component.set',
      params: { entityId: building.id, componentType: 'Transform', fields: { position: { x: pos.x, y: pos.y + 5, z: pos.z } } },
    });
    expect(lifted.status).toBe('committed');

    const broken = runWorldQuality(ex);
    expect(broken.issueCount).toBeGreaterThan(baselineIssues);
    expect(broken.diagnostics.issues.some((i) => i.objectId === building.id && i.fix.autoFixable)).toBe(true);

    const hashBefore = ex.getStateHash();
    const denied = await repairWorld(ex, broken, { authorized: false, actor: 'owner' });
    expect(denied.fixedCount).toBe(0);
    expect(ex.getStateHash()).toBe(hashBefore);

    const fixed = await repairWorld(ex, broken, { authorized: true, actor: 'owner' });
    expect(fixed.fixedCount).toBeGreaterThanOrEqual(1);
    expect(fixed.after.issueCount).toBeLessThan(broken.issueCount);
    expect(fixed.after.diagnostics.issues.some((i) => i.objectId === building.id)).toBe(false);
    expect(fixed.after.reportHash).not.toBe(broken.reportHash);

    const undone = await ex.undo('owner');
    expect(undone.status).toBe('committed');
    expect(ex.getStateHash()).toBe(hashBefore);
  });

  it('stale diagnosis is rejected, not applied', async () => {
    const ex = makeExecutor();
    await generateWorld(deps(ex), demoBlueprint());
    const building = Object.values(ex.getState().entities).find((e) => e.tags.includes('building'))!;
    const pos = building.components['Transform']!['position'] as { x: number; y: number; z: number };
    await ex.submit({
      commandId: 'lift-1', actor: 'owner', baseRevision: ex.currentRevision,
      type: 'component.set',
      params: { entityId: building.id, componentType: 'Transform', fields: { position: { x: pos.x, y: pos.y + 5, z: pos.z } } },
    });
    const report = runWorldQuality(ex);
    expect(report.diagnostics.issues.some((i) => i.fix.autoFixable)).toBe(true);
    // Scene moves on after diagnosis: the report is now stale.
    await ex.submit({
      commandId: 'lift-2', actor: 'owner', baseRevision: ex.currentRevision,
      type: 'component.set',
      params: { entityId: building.id, componentType: 'Transform', fields: { position: { x: pos.x, y: pos.y + 9, z: pos.z } } },
    });
    const stale = await repairWorld(ex, report, { authorized: true, actor: 'owner' });
    expect(stale.fixedCount).toBe(0);
    expect(stale.rejected.some((r) => r.code === 'STALE_DIAGNOSIS')).toBe(true);
  });
});

describe('M35 world text keys', () => {
  it('M35-T22: demo world carries quest/NPC/prompt/script localization keys that exist in every game locale', async () => {
    const bad = cloneDemo();
    bad.gameplay!.titleKey = '';
    const rejected = parseBlueprint(bad);
    expect(rejected.ok).toBe(false);
    expect(rejected.errors.some((e) => e.includes('gameplay.titleKey'))).toBe(true);

    const ex = makeExecutor();
    await generateWorld(deps(ex), demoBlueprint());
    const entities = Object.values(ex.getState().entities);
    const quest = entities.map((e) => e.components['Quest']).find(Boolean)!;
    expect(quest['titleKey']).toBe('quest.eastCrystals.title');
    const npc = entities.map((e) => e.components['Npc']).find(Boolean)!;
    expect(npc['displayNameKey']).toBe('npc.elder.name');
    const promptKeys = entities.map((e) => e.components['Interactable']?.['promptKey']).filter(Boolean);
    expect(promptKeys).toContain('prompt.pickupCrystal');
    expect(promptKeys).toContain('prompt.pullLever');

    const graphs = ex.getState().settings['graphs'] as Record<string, unknown>;
    const graphId = Object.keys(graphs).find((k) => k.endsWith('-gameplay'))!;
    const parsed = parseGraph(graphs[graphId]);
    expect(parsed.graph).not.toBeNull();
    const message = parsed.graph!.nodes.find((n) => n.type === 'ui.showMessage')!;
    expect(message.params['textKey']).toBe('quest.eastCrystals.complete');

    const localeKeys: Record<string, Set<string>> = {};
    for (const locale of ['en', 'zh-CN', 'de']) {
      const table = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), `../localization/locales/game.${locale}.json`), 'utf8')) as { entries: Record<string, unknown> };
      localeKeys[locale] = new Set(Object.keys(table.entries));
      for (const key of ['quest.eastCrystals.title', 'quest.eastCrystals.complete', 'npc.elder.name', 'prompt.pickupCrystal', 'prompt.pullLever']) {
        expect(localeKeys[locale].has(key), `${locale}:${key}`).toBe(true);
      }
    }
    const compiled = compileGraph(parsed.graph!, { localeKeys: { base: 'en', byLocale: localeKeys } });
    expect(compiled.plan).not.toBeNull();
    expect(compiled.diagnostics.some((d) => d.code.startsWith('LOCALE_KEY'))).toBe(false);
  });
});
