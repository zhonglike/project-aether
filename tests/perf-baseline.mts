// M0 performance & recovery baselines (real measurements, VM environment).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  builtinRegistry, emptyScene, CommandExecutor, serializeScene, deserializeScene, stateHash,
  type CommandEnvelope,
} from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-perf-'));
let seq = 0;
const cmd = (ex: CommandExecutor, type: string, params: Record<string, unknown>): CommandEnvelope => ({
  commandId: `p-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision, type, params,
});

function pct(sorted: number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;
}

const store = new SceneStore(dir);
const scene = emptyScene('perf', 'Perf');
store.create(scene);
const ex = new CommandExecutor({
  initialScene: scene, registry: builtinRegistry(), persistence: store, assets: store.assets,
  initialGrants: { owner: ['scene.edit'] },
});
await ex.recover();

// 1. Commit latency (fsync per commit)
const latencies: number[] = [];
for (let i = 0; i < 200; i++) {
  const t0 = performance.now();
  await ex.submit(cmd(ex, 'entity.create', { entityId: `e${i}`, name: `E${i}` }));
  latencies.push(performance.now() - t0);
}
latencies.sort((a, b) => a - b);
console.log(`commit latency (200 commits, fsync each): p50=${pct(latencies, 0.5).toFixed(2)}ms p95=${pct(latencies, 0.95).toFixed(2)}ms max=${latencies[latencies.length - 1]!.toFixed(2)}ms`);

// 2. Grow WAL to 1000 records, then measure recovery
for (let i = 200; i < 1000; i++) {
  await ex.submit(cmd(ex, 'entity.rename', { entityId: `e${i % 200}`, name: `R${i}` }));
}
store.close();
const t0 = performance.now();
const store2 = new SceneStore(dir);
const loaded = await store2.load();
const recoveryMs = performance.now() - t0;
console.log(`recovery (1000 WAL records, no checkpoint): ${recoveryMs.toFixed(1)}ms, revision=${loaded!.revision}`);

// 3. Checkpoint + recovery
const ex2 = new CommandExecutor({
  initialScene: scene, registry: builtinRegistry(), persistence: store2, assets: store2.assets,
  initialGrants: { owner: ['scene.edit'] },
});
await ex2.recover();
store2.checkpoint(ex2.getState(), ex2.currentRevision, ex2.permissions.epoch, ex2.exportCheckpointState());
store2.close();
const t1 = performance.now();
const store3 = new SceneStore(dir);
await store3.load();
console.log(`recovery (after checkpoint, 0 WAL tail): ${(performance.now() - t1).toFixed(1)}ms`);
store3.close();

// 4. Serialization of a 1000-entity scene
const big = emptyScene('big', 'Big');
for (let i = 0; i < 1000; i++) {
  big.entities[`e${i}`] = {
    id: `e${i}`, name: `Entity ${i}`, parentId: null, tags: ['t'],
    components: { Transform: { position: { x: i, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } } },
  };
}
const t2 = performance.now();
const json = serializeScene(big);
const serMs = performance.now() - t2;
const t3 = performance.now();
const back = deserializeScene(json);
const deserMs = performance.now() - t3;
const t4 = performance.now();
const hash = stateHash(back);
const hashMs = performance.now() - t4;
console.log(`serialization (1000 entities): serialize=${serMs.toFixed(1)}ms deserialize=${deserMs.toFixed(1)}ms hash=${hashMs.toFixed(1)}ms size=${(json.length / 1024).toFixed(0)}KB hash=${hash.slice(0, 12)}`);

fs.rmSync(dir, { recursive: true, force: true });
console.log('PERF DONE');
