// G10 rhythm sample builder (2.3.0 U5): two exported-player
// samples sharing the @aether/rhythm sample database —
// "Ember Beat" (140->152 BPM lift, dense streams) and
// "Frost Waltz" (90 BPM 3/4 with a 1.5s stop segment).
// settings.autoBot='rhythm' routes the runtime to the
// deterministic bot clear (seed 7, 20ms jitter); the browser
// E2E compares the browser settlement judgement hash against
// a Node-side GameRuntime run of the same exported scene
// (cross-runtime determinism, RHY-17). Music is procedurally
// synthesized from the chart (musicSchedule) and labelled as
// such — no recorded audio ships in these samples.
//
//   ./node_modules/.bin/tsx tools/build-g10-sample.mts
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  serializeScene, validateSceneData,
  type EntityData, type SceneData,
} from '../packages/engine-core/src/index.js';
import { rhythmSampleDatabase } from '../packages/rhythm/src/index.js';

function ent(id: string, name: string, components: EntityData['components'], tags: string[] = []): EntityData {
  return { id, name, parentId: null, tags, components };
}
function tf(x: number, y: number, z: number, sx = 1, sy = 1, sz = 1): Record<string, unknown> {
  return { position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: sx, y: sy, z: sz } };
}
function mesh(primitive: string, material: string): Record<string, unknown> {
  return { mesh: { assetId: '' }, primitive, material, castShadow: true, receiveShadow: true };
}

async function buildSample(dirName: string, sceneName: string, chartId: string, accent: string): Promise<void> {
  const scene = emptyScene('scene1', sceneName);
  const ex = new CommandExecutor({
    initialScene: structuredClone(scene), registry: builtinRegistry(),
    persistence: new MemoryPersistence(scene),
    initialGrants: { owner: ['scene.edit'] },
  });
  const r = await ex.submit({
    commandId: 'g10-seed-1', actor: 'owner', baseRevision: ex.currentRevision,
    type: 'rhythm.setDatabase', params: { database: rhythmSampleDatabase() },
  });
  if (r.status !== 'committed') throw new Error(`rhythm.setDatabase rejected: ${r.message}`);
  const out: SceneData = ex.getState();
  out.settings['autoBot'] = 'rhythm';
  out.settings['rhythmChart'] = chartId;
  out.settings['materials'] = {
    stageFloor: { baseColor: '#23232a', roughness: 0.9, metalness: 0.05 },
    stageAccent: { baseColor: accent, emissive: accent, emissiveIntensity: 0.35, roughness: 0.5, metalness: 0.1 },
  };
  const prefix = chartId === 'ember-beat' ? 'ember' : 'frost';
  out.entities[`${prefix}-stage`] = ent(`${prefix}-stage`, 'Stage Floor', {
    Transform: tf(0, -0.5, 0, 14, 1, 10), MeshRenderer: mesh('box', 'stageFloor'),
  });
  out.entities[`${prefix}-backdrop`] = ent(`${prefix}-backdrop`, 'Stage Backdrop', {
    Transform: tf(0, 2.5, -4, 12, 5, 0.4), MeshRenderer: mesh('box', 'stageAccent'),
  });
  out.entities[`${prefix}-sun`] = ent(`${prefix}-sun`, 'Sun', {
    Transform: tf(4, 8, 4),
    Light: { kind: 'directional', color: '#ffffff', intensity: 1.1, castShadow: true },
  });
  validateSceneData(out);
  const dir = path.resolve('samples/g10-rhythm', dirName, 'scenes');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'scene1.json'), serializeScene(out));
  console.log(`built samples/g10-rhythm/${dirName}/scenes/scene1.json (${chartId})`);
}

await buildSample('ember-beat', 'Ember Beat', 'ember-beat', '#b3541e');
await buildSample('frost-waltz', 'Frost Waltz', 'frost-waltz', '#3a6ea5');
