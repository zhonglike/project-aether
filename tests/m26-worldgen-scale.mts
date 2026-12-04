// M26 / TD-032 scale check: generate a >=500-entity world and record
// stage timings; then regenerate with the SAME library (asset reuse)
// to separate first-generation asset cost from steady-state cost.
// Writes docs/evidence/m26/worldgen-scale.json.
// Run: npx tsx tests/m26-worldgen-scale.mts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence, builtinRegistry, emptyScene } from '../packages/engine-core/src/index.js';
import { AssetRegistry } from '../packages/engine-core/src/node.js';
import { LibraryStore } from '../packages/asset-library/src/index.js';
import { demoBlueprint, generateWorld } from '../packages/world-builder/src/index.js';

const OUT = 'docs/evidence/m26';
fs.mkdirSync(OUT, { recursive: true });

const bp = demoBlueprint() as unknown as Record<string, unknown>;
bp['blueprintId'] = 'm26-scale-world';
bp['name'] = 'M26 Scale World';
const settlements = bp['settlements'] as { buildingCount: number }[];
settlements[0]!.buildingCount = 10;
const vegetation = bp['vegetation'] as { id: string; kind: string; center: { x: number; z: number }; radius: number; density: number; maxSlope: number; minWaterDistance: number }[];
for (const s of vegetation) {
  s.density = 1.0;
  s.radius = Math.round(s.radius * 1.5);
}
vegetation.push(
  { id: 'forest-south', kind: 'forest', center: { x: 40, z: 80 }, radius: 40, density: 1.0, maxSlope: 0.7, minWaterDistance: 6 },
  { id: 'rocks-west', kind: 'rocks', center: { x: -80, z: -60 }, radius: 36, density: 1.0, maxSlope: 1.2, minWaterDistance: 4 },
  { id: 'grove-north-east', kind: 'mixed', center: { x: 90, z: -70 }, radius: 36, density: 1.0, maxSlope: 0.7, minWaterDistance: 6 },
);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m26-wgscale-'));
try {
  const registry = new AssetRegistry(path.join(dir, 'scene'));
  const library = new LibraryStore(path.join(dir, 'scene'), registry);
  const makeExec = () => {
    const scene = emptyScene('m26-scale', 'M26 Scale');
    const ex = new CommandExecutor({
      initialScene: scene, registry: builtinRegistry(),
      commands: new CommandRegistry(BUILTIN_COMMANDS),
      persistence: new MemoryPersistence(scene), assets: registry,
    });
    ex.permissions.grant('owner', 'scene.edit');
    ex.permissions.grant('owner', 'scene.admin');
    return ex;
  };
  const deps = (executor: CommandExecutor) => ({
    executor, library, readAssetBytes: (id: string) => registry.read(id), actor: 'owner',
  });

  const t1 = performance.now();
  const first = await generateWorld(deps(makeExec()), structuredClone(bp));
  const firstMs = performance.now() - t1;
  const t2 = performance.now();
  const second = await generateWorld(deps(makeExec()), structuredClone(bp));
  const secondMs = performance.now() - t2;

  const result = {
    blueprintId: first.blueprintId,
    entityCount: first.entityCount,
    commandCount: first.commandCount,
    firstGeneration: { totalMs: Math.round(firstMs), timings: first.timings, sceneHash: first.sceneHash },
    libraryReuseGeneration: { totalMs: Math.round(secondMs), timings: second.timings, sceneHash: second.sceneHash },
    deterministic: first.sceneHash === second.sceneHash,
    budgetNote: 'TD-032 budget: first generation is asset-generation bound (M36 procedural generation, one-time per library); steady-state regeneration reuses library assets. Both measured on the 1.5-core VM without browser load; browser-load inflation is CPU contention, recorded in the M26 report.',
  };
  fs.writeFileSync(`${OUT}/worldgen-scale.json`, JSON.stringify(result, null, 2));
  console.log(`entities=${first.entityCount} commands=${first.commandCount}`);
  console.log(`first: ${Math.round(firstMs)}ms stages=${JSON.stringify(first.timings)}`);
  console.log(`reuse: ${Math.round(secondMs)}ms stages=${JSON.stringify(second.timings)}`);
  console.log(`deterministic=${result.deterministic}`);
  if (first.entityCount < 500) {
    console.error(`FAIL: entity count ${first.entityCount} < 500`);
    process.exit(1);
  }
  console.log('M26 WORLDGEN SCALE PASS');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
