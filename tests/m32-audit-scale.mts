// M32 TD-012 scale evidence: auditWorld + diagnoseQa timings at
// 1k/5k/20k entities with M26 contamination classification per run.
// Writes docs/evidence/m32/audit-scale.json. Run:
//   npx tsx tests/m32-audit-scale.mts
import { mkdirSync, writeFileSync } from 'node:fs';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  sampleHeight, auditWorld, diagnoseQa, diagnoseScene,
  type SceneData,
} from '../packages/engine-core/src/index.js';
import { LoadMonitor, classifyRun, memorySnapshot } from '../packages/perf-lab/src/index.js';

const OUT = 'docs/evidence/m32';
mkdirSync(OUT, { recursive: true });

const s0 = emptyScene('scale', 'Scale');
const exec = new CommandExecutor({
  initialScene: s0, persistence: new MemoryPersistence(s0), registry: builtinRegistry(),
  initialGrants: { owner: ['scene.edit'] },
});
await exec.recover();
await exec.submit({
  commandId: 'scale-0', actor: 'owner', baseRevision: 0, type: 'terrain.generate',
  params: { seed: 1, preset: 'plains', width: 129, depth: 129, cellSize: 2, amplitude: 0, originX: -128, originZ: -128, waterLevel: -5 },
});
const base = exec.getState();
const ground = sampleHeight(base.terrain.grid!, 0, 0);

function mkScene(count: number): SceneData {
  const s = structuredClone(base);
  const side = Math.ceil(Math.sqrt(count));
  let n = 0;
  for (let i = 0; i < side && n < count; i++) {
    for (let j = 0; j < side && n < count; j++, n++) {
      const id = `crate-${n}`;
      s.entities[id] = {
        id, name: id, parentId: null, tags: [],
        components: {
          Transform: { position: { x: -120 + i * 1.7, y: ground + 0.5, z: -120 + j * 1.7 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
          MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
        },
      } as never;
    }
  }
  return s;
}

interface ScaleRun {
  entities: number;
  auditWorldMs: number;
  diagnoseSceneMs: number;
  diagnoseQaMs: number;
  auditErrors: number;
  qaCollisionIssues: number;
  classification: string;
  classificationReasons: string[];
}

const runs: ScaleRun[] = [];
for (const count of [1000, 5000, 20000]) {
  const scene = mkScene(count);
  const monitor = new LoadMonitor();
  await monitor.start();
  monitor.beginMeasuredSpan();
  const t0 = performance.now();
  const audit = auditWorld(scene);
  const t1 = performance.now();
  diagnoseScene(scene, 1);
  const t2 = performance.now();
  const qa = diagnoseQa(scene, 1, { assetIndex: [] });
  const t3 = performance.now();
  monitor.endMeasuredSpan();
  const load = monitor.stop();
  const cls = classifyRun({ completed: true, load });
  runs.push({
    entities: count,
    auditWorldMs: Math.round(t1 - t0),
    diagnoseSceneMs: Math.round(t2 - t1),
    diagnoseQaMs: Math.round(t3 - t2),
    auditErrors: audit.issues.filter((i) => i.severity === 'error').length,
    qaCollisionIssues: qa.issues.filter((i) => i.detectorClass === 'collision').length,
    classification: cls.classification,
    classificationReasons: cls.reasons,
  });
  console.log(JSON.stringify(runs[runs.length - 1]));
}

const evidence = {
  kind: 'm32-audit-scale',
  evidenceClass: 'REAL-RUNTIME',
  environment: { node: process.version, platform: process.platform, arch: process.arch, memory: memorySnapshot() },
  methodology: 'single-process timings with M26 LoadMonitor contamination classification; resting-crate grid (legal contacts) so any collision issue is a false positive',
  runs,
};
writeFileSync(`${OUT}/audit-scale.json`, JSON.stringify(evidence, null, 2));
console.log('wrote', `${OUT}/audit-scale.json`);
