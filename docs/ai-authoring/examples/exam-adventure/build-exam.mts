// Exam Stage B (build): create Ember Vale by following the guide.
// Run: ./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/build-exam.mts
// Writes: /tmp/aether-exam-work/{scene-store,exam-scene.json,exam-ids.json}
// Evidence: docs/evidence/agent-guide/{build-report.json,diagnostics-stage-b.json}
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, builtinRegistry,
  diagnoseQa, diagnoseScene, emptyScene,
} from '../../../../packages/engine-core/src/index.js';
import { SceneStore } from '../../../../packages/engine-core/src/node.js';
import { LibraryStore } from '../../../../packages/asset-library/src/index.js';
import { generateWorld, proceduralWorldLicense } from '../../../../packages/world-builder/src/index.js';
import { coerceParams, generatorById, qualityGate, writeGlb } from '../../../../packages/modeling/src/index.js';
import { compileGraph } from '../../../../packages/scripting/src/index.js';
import {
  Checks, SCENE_ID, WORK, assetIndexOf, buildExamGraph, entityPos, examBlueprint,
  findBySuffix, repairLoop, submitTx, writeEvidence,
} from './exam-lib.mts';

const checks = new Checks();
fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });
const sceneDir = path.join(WORK, 'scene-store');

function openStore(): { store: SceneStore; ex: CommandExecutor; library: LibraryStore } {
  const store = new SceneStore(sceneDir);
  if (!store.exists()) store.create(emptyScene(SCENE_ID, 'Ember Vale'));
  const ex = new CommandExecutor({
    initialScene: emptyScene(SCENE_ID, 'Ember Vale'),
    registry: builtinRegistry(),
    commands: new CommandRegistry(BUILTIN_COMMANDS),
    persistence: store,
    assets: store.assets,
  });
  const library = new LibraryStore(sceneDir, store.assets);
  return { store, ex, library };
}

const { store, ex, library } = openStore();
await ex.recover();

// 1) Generate the world (one atomic transaction; exam graph owns gating).
const t0 = Date.now();
const report = await generateWorld(
  { executor: ex, library, readAssetBytes: (id) => store.assets.read(id), actor: 'owner' },
  examBlueprint(),
);
const worldgenMs = Date.now() - t0;
checks.check('world generated', report.entityCount > 100, `${report.entityCount} entities in ${worldgenMs}ms`);

const scene1 = ex.getState();
const elder = findBySuffix(scene1, '-poi-elder');
const lever = findBySuffix(scene1, '-poi-lever-bridge');
const gate = findBySuffix(scene1, '-poi-gate-bridge');
const signpost = findBySuffix(scene1, '-poi-signpost-bridge');
const gatePos = entityPos(scene1, gate);
const elderPos = entityPos(scene1, elder);

// 2) Exam graph: compile first, refuse to save a broken graph.
const graph = buildExamGraph({ elder, lever, gate, signpost, beacon: 'beacon', warden: 'warden', gatePos });
const compiled = compileGraph(graph);
const compileErrors = compiled.diagnostics.filter((d) => d.severity === 'error');
checks.check('exam graph compiles with zero errors', compiled.plan !== null && compileErrors.length === 0,
  `${graph.nodes.length} nodes, diagnostics: ${JSON.stringify(compiled.diagnostics)}`);

// 3) Extension transaction: quests, beacon, warden, signpost, graph, provenance.
await submitTx(ex, [
  { type: 'component.set', params: { entityId: signpost, componentType: 'Interactable', fields: { kind: 'use', prompt: 'Read signpost', range: 2.5, once: false } } },
  { type: 'entity.create', params: { entityId: 'beacon', name: 'Vale Beacon', tags: ['exam'], components: {
    Transform: { position: { x: 66, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1.6, y: 2.2, z: 1.6 } },
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'crystal', material: 'default' },
    Collider: { shape: 'box', size: { x: 0.8, y: 2.4, z: 0.8 }, offset: { x: 0, y: 1.2, z: 0 }, isTrigger: true },
    Trigger: { action: 'message', message: 'The beacon hums with vale light.', radius: 3.5, once: false },
  } } },
  { type: 'entity.placeOnTerrain', params: { entityId: 'beacon', x: 66, z: 0 } },
  { type: 'entity.create', params: { entityId: 'beacon-quest', name: 'Reach the beacon', tags: ['exam'], components: {
    Transform: { position: { x: 66, y: 0, z: 0 } },
    Quest: { questId: 'beacon-reach', title: 'Reach the beacon', objectiveKind: 'reach', targetId: 'beacon', count: 1, rewardItemId: '' },
  } } },
  { type: 'entity.placeOnTerrain', params: { entityId: 'beacon-quest', x: 66, z: 0 } },
  { type: 'entity.create', params: { entityId: 'elder-quest', name: 'Speak with Elder Mira', tags: ['exam'], components: {
    Transform: { position: { x: elderPos.x, y: elderPos.y, z: elderPos.z } },
    Quest: { questId: 'elder-talk', title: 'Speak with Elder Mira', objectiveKind: 'talk', targetId: elder, count: 1, rewardItemId: '' },
  } } },
  { type: 'entity.create', params: { entityId: 'warden', name: 'Vale Warden', tags: ['exam', 'enemy'], components: {
    Transform: { position: { x: 86, y: 0, z: -20 } },
    Npc: { displayName: 'Vale Warden', behavior: 'patrol', speed: 1.7, senseRange: 7, patrolPoints: [{ x: 86, z: -20 }, { x: 92, z: -8 }] },
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
    Collider: { shape: 'box', size: { x: 0.7, y: 1.8, z: 0.7 }, offset: { x: 0, y: 0.9, z: 0 }, isTrigger: false },
  } } },
  { type: 'entity.placeOnTerrain', params: { entityId: 'warden', x: 86, z: -20 } },
  { type: 'graph.save', params: { graphId: 'exam-gameplay', graph } },
  { type: 'scene.setSetting', params: { key: 'examProvenance', value: { game: 'Ember Vale', guide: 'docs/AI_GAME_AUTHORING_GUIDE.md', stage: 'B', selfScored: true } } },
], 'extension');
checks.check('extension transaction committed', ex.getState().entities['beacon'] !== undefined, `revision ${ex.currentRevision}`);

// 4) One real generated asset through the full gate chain (modeling ->
// quality gate -> license-judged library import -> asset.place).
const def = generatorById('prop')!;
const coerced = coerceParams(def, {});
if (!coerced.ok) throw new Error(`prop params rejected: ${coerced.errors.join('; ')}`);
const mesh = def.generate(coerced.coerced);
const gateResult = qualityGate(mesh);
checks.check('prop mesh passes quality gate', gateResult.ok, gateResult.errors.join('; '));
const glb = writeGlb(mesh);
const imported = library.importAsset(glb, 'exam-prop.glb', {
  license: proceduralWorldLicense('prop'),
  sourceKind: 'ai-generated',
  sourceDetail: 'exam: M36 prop generator',
  tags: ['exam'],
  category: def.category,
});
checks.check('prop asset imported', imported.ok && !!imported.entry, imported.error ?? '');
const propAssetId = imported.entry!.assetId;
const propHash = imported.entry!.contentHash;
await submitTx(ex, [
  { type: 'entity.create', params: { entityId: 'exam-prop', name: 'Vale Shrine Prop', tags: ['exam'], components: {
    Transform: { position: { x: -38, y: 0, z: 10 } },
    Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, offset: { x: 0, y: 0.5, z: 0 }, isTrigger: false },
  } } },
  { type: 'entity.placeOnTerrain', params: { entityId: 'exam-prop', x: -38, z: 10 } },
  { type: 'asset.place', params: { entityId: 'exam-prop', assetId: propAssetId, contentHash: propHash } },
], 'prop-asset');
checks.check('prop asset placed', ex.getState().entities['exam-prop'] !== undefined);

// 5) Diagnose -> repair loop until both detectors are error-clean.
const initialGeo = diagnoseScene(ex.getState(), ex.currentRevision);
const initialQa = diagnoseQa(ex.getState(), ex.currentRevision, { assetIndex: assetIndexOf(library), knownSceneIds: [SCENE_ID], commercialMode: true });
const tDiag = Date.now();
const { rounds, geometry, qa } = await repairLoop(ex, library);
const diagMs = Date.now() - tDiag;
checks.check('diagnostics error-clean after repair loop',
  geometry.issues.filter((i) => i.severity === 'error').length === 0 && qa.issues.filter((i) => i.severity === 'error').length === 0,
  `${rounds.length} repair rounds, ${diagMs}ms`);
const wardenFinal = ex.getState().entities['warden']!.components['Npc']!['patrolPoints'] as { x: number; z: number }[];

// 6) Checkpoint + export scene JSON + ids for later stages.
store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
const stageBHash = ex.getStateHash();
const stageBRevision = ex.currentRevision;
fs.writeFileSync(path.join(WORK, 'exam-scene.json'), JSON.stringify(ex.getState(), null, 2));
const ids = {
  elder, lever, gate, signpost, beacon: 'beacon', warden: 'warden',
  crystals: [findBySuffix(ex.getState(), '-poi-crystal-1'), findBySuffix(ex.getState(), '-poi-crystal-2'), findBySuffix(ex.getState(), '-poi-crystal-3')],
  prop: 'exam-prop', propAssetId, propHash,
  stageBHash, stageBRevision,
};
fs.writeFileSync(path.join(WORK, 'exam-ids.json'), JSON.stringify(ids, null, 2));

// 7) Crash recovery: fresh store/executor recovers identical hash; WAL
// replay past a checkpoint also recovers (probe command, then undo it).
store.close();
const reopened = openStore();
await reopened.ex.recover();
checks.check('crash recovery: hash identical after reopen', reopened.ex.getStateHash() === stageBHash, `rev ${reopened.ex.currentRevision}`);
await submitTx(reopened.ex, [{ type: 'scene.setSetting', params: { key: 'examWalProbe', value: true } }], 'wal-probe');
const probeHash = reopened.ex.getStateHash();
reopened.store.close();
const reopened2 = openStore();
await reopened2.ex.recover();
checks.check('WAL replay past checkpoint recovers probe', reopened2.ex.getStateHash() === probeHash);
const undoR = await reopened2.ex.undo('owner');
checks.check('probe undone, Stage B hash restored', undoR.status === 'committed' && reopened2.ex.getStateHash() === stageBHash);
reopened2.store.checkpoint(reopened2.ex.getState(), reopened2.ex.currentRevision, reopened2.ex.permissions.epoch, reopened2.ex.exportCheckpointState());
reopened2.store.close();

writeEvidence('build-report.json', {
  stage: 'B-build',
  game: 'Ember Vale',
  sceneId: SCENE_ID,
  worldgenMs,
  generation: { entityCount: report.entityCount, commandCount: report.commandCount, counts: report.counts, sceneHash: report.sceneHash, assetReport: report.assetReport },
  examGraph: { nodes: graph.nodes.length, edges: graph.edges.length, compileDiagnostics: compiled.diagnostics },
  propAsset: { assetId: propAssetId, contentHash: propHash, qualityGateOk: gateResult.ok },
  wardenPatrolPointsFinal: wardenFinal,
  revision: stageBRevision,
  stateHash: stageBHash,
  checks: checks.results,
});
writeEvidence('diagnostics-stage-b.json', {
  stage: 'B-diagnostics',
  initial: {
    geometry: { errors: initialGeo.issues.filter((i) => i.severity === 'error').length, warnings: initialGeo.issues.filter((i) => i.severity === 'warning').length, resultHash: initialGeo.resultHash },
    qa: { errors: initialQa.issues.filter((i) => i.severity === 'error').length, warnings: initialQa.issues.filter((i) => i.severity === 'warning').length, reportHash: initialQa.reportHash, skipped: initialQa.skipped },
  },
  repairRounds: rounds,
  final: {
    geometry: { errors: 0, warnings: geometry.issues.filter((i) => i.severity === 'warning').map((i) => ({ type: i.type, objectId: i.objectId, evidence: i.evidence })), resultHash: geometry.resultHash },
    qa: { errors: 0, warnings: qa.issues.filter((i) => i.severity === 'warning').map((i) => ({ type: i.type, objectId: i.objectId, evidence: i.evidence })), reportHash: qa.reportHash },
  },
  diagMs,
});
console.log(`PASS build-exam: ${checks.passed} checks, revision=${stageBRevision} hash=${stageBHash.slice(0, 12)}`);
