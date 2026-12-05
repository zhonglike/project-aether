// Exam Stage C (fault repair): inject 4 faults through M0 commands,
// detect, repair via authorized transactions, retest.
// Run after build-exam.mts: ./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/faults-exam.mts
// Evidence: docs/evidence/agent-guide/stage-c.json (+ per-fault diagnostics)
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, builtinRegistry,
  diagnoseQa, diagnoseScene, emptyScene, planBatchFix, qaReportAsDiagnosticReport,
  type SceneData,
} from '../../../../packages/engine-core/src/index.js';
import { SceneStore } from '../../../../packages/engine-core/src/node.js';
import { LibraryStore } from '../../../../packages/asset-library/src/index.js';
import { compileGraph, type GraphDocument } from '../../../../packages/scripting/src/index.js';
import { allocateOutputDir, buildProject, type BuildAsset } from '../../../../packages/build-export/src/index.js';
import {
  Checks, OBJECTIVES, SCENE_ID, WORK, assetIndexOf, entityPos, interact,
  loadRuntime, settle, submitTx, walkTo, writeEvidence,
} from './exam-lib.mts';

const checks = new Checks();
const sceneDir = path.join(WORK, 'scene-store');
const ids = JSON.parse(fs.readFileSync(path.join(WORK, 'exam-ids.json'), 'utf8')) as {
  elder: string; lever: string; gate: string; beacon: string; crystals: string[];
  prop: string; propAssetId: string; propHash: string;
};

const store = new SceneStore(sceneDir);
const ex = new CommandExecutor({
  initialScene: emptyScene(SCENE_ID, 'Ember Vale'), registry: builtinRegistry(),
  commands: new CommandRegistry(BUILTIN_COMMANDS), persistence: store, assets: store.assets,
});
await ex.recover();
const library = new LibraryStore(sceneDir, store.assets);
checks.check('stage C starts from Stage B state', ex.getStateHash() === ids.stageBHash);

function diagSummary() {
  const geo = diagnoseScene(ex.getState(), ex.currentRevision);
  const qa = diagnoseQa(ex.getState(), ex.currentRevision, { assetIndex: assetIndexOf(library), knownSceneIds: [SCENE_ID], commercialMode: true });
  return { geo, qa };
}
function summarize(d: ReturnType<typeof diagSummary>) {
  return {
    geometry: { errors: d.geo.issues.filter((i) => i.severity === 'error').map((i) => ({ type: i.type, objectId: i.objectId, evidence: i.evidence })), resultHash: d.geo.resultHash },
    qa: { errors: d.qa.issues.filter((i) => i.severity === 'error').map((i) => ({ type: i.type, objectId: i.objectId, evidence: i.evidence })), reportHash: d.qa.reportHash },
  };
}
function collectAssets(): BuildAsset[] {
  const assets: BuildAsset[] = [];
  for (const e of library.list({})) {
    const bytes = store.assets.read(e.assetId);
    if (bytes) assets.push({ assetId: e.assetId, name: e.name, bytes, ext: e.format, license: e.license });
  }
  return assets;
}
function tryBuild(label: string) {
  const scene = ex.getState();
  const graphsRaw = scene.settings['graphs'] ?? {};
  const graphs = (Array.isArray(graphsRaw) ? graphsRaw : Object.values(graphsRaw as Record<string, unknown>)) as GraphDocument[];
  const alloc = allocateOutputDir({ root: path.join(WORK, 'fault-builds'), sourceProjectDir: process.cwd() }, label);
  return buildProject(
    { name: 'Ember Vale', scenes: [scene], graphs: graphs.map((g) => ({ graphId: g.graphId, document: g })), assets: collectAssets(), playerBundleDir: 'apps/player/dist', commitSha: 'exam', engineVersion: '0.1.0' },
    { target: 'web', commercial: true, outputDir: alloc.dir, cacheDir: path.join(WORK, 'fault-cache'), stateDir: path.join(WORK, 'fault-states') },
  );
}

const faults: Record<string, unknown> = {};

// ---- F1: missing asset reference ---------------------------------------------
await submitTx(ex, [
  { type: 'component.set', params: { entityId: ids.prop, componentType: 'MeshRenderer', fields: { mesh: { assetId: 'missing-asset-xyz' } } } },
], 'f1-inject');
const f1Before = diagSummary();
const f1Issue = f1Before.qa.issues.find((i) => i.type === 'ASSET_REF_MISSING' && i.objectId === ids.prop);
checks.check('F1 detected: ASSET_REF_MISSING', f1Issue !== undefined, f1Issue?.evidence ?? '');
const f1Build = tryBuild('f1');
checks.check('F1 detected: build preflight fails', !f1Build.ok && f1Build.stage === 'preflight', f1Build.errors.join('; ').slice(0, 200));
await submitTx(ex, [
  { type: 'asset.place', params: { entityId: ids.prop, assetId: ids.propAssetId, contentHash: ids.propHash } },
], 'f1-repair');
const f1After = diagSummary();
checks.check('F1 repaired: asset detector clean', !f1After.qa.issues.some((i) => i.type === 'ASSET_REF_MISSING' && i.severity === 'error'));
const f1BuildAfter = tryBuild('f1-fixed');
checks.check('F1 repaired: build passes', f1BuildAfter.ok, f1BuildAfter.errors.join('; '));
faults['F1'] = {
  fault: 'missing asset reference (component.set MeshRenderer.mesh.assetId = missing-asset-xyz)',
  detection: ['diagnoseQa ASSET_REF_MISSING', 'buildProject preflight failure'],
  repair: 'authorized asset.place rebind to the original published asset (asset detector fix is noFix by design; rebind is the documented manual repair)',
  before: summarize(f1Before), after: summarize(f1After),
  buildBefore: { ok: f1Build.ok, stage: f1Build.stage, errors: f1Build.errors },
  buildAfter: { ok: f1BuildAfter.ok },
};

// ---- F2: floating + interpenetrating colliders --------------------------------
const propPos = entityPos(ex.getState(), ids.prop);
const crate = (id: string, x: number) => ({ type: 'entity.create', params: { entityId: id, name: id, tags: ['exam'], components: {
  Transform: { position: { x, y: 0, z: propPos.z } },
  MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
  Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, offset: { x: 0, y: 0.5, z: 0 }, isTrigger: false },
} } });
await submitTx(ex, [
  { type: 'component.set', params: { entityId: ids.prop, componentType: 'Transform', fields: { position: { x: propPos.x, y: propPos.y + 5, z: propPos.z } } } },
  crate('exam-crate-a', propPos.x + 3),
  { type: 'entity.placeOnTerrain', params: { entityId: 'exam-crate-a', x: propPos.x + 3, z: propPos.z } },
  crate('exam-crate-b', propPos.x + 6),
  { type: 'entity.placeOnTerrain', params: { entityId: 'exam-crate-b', x: propPos.x + 6, z: propPos.z } },
], 'f2-setup');
const crateAPos = entityPos(ex.getState(), 'exam-crate-a');
await submitTx(ex, [
  // 0.7m penetration: error severity (> 0.5), not a cosmetic warning.
  { type: 'component.set', params: { entityId: 'exam-crate-b', componentType: 'Transform', fields: { position: { x: crateAPos.x + 0.3, y: crateAPos.y, z: crateAPos.z } } } },
], 'f2-inject');
const f2Before = diagSummary();
checks.check('F2 detected: FLOATING (error)', f2Before.geo.issues.some((i) => i.type === 'FLOATING' && i.objectId === ids.prop && i.severity === 'error'));
checks.check('F2 detected: COLLISION_INTERPENETRATION (error)', f2Before.qa.issues.some((i) => i.type === 'COLLISION_INTERPENETRATION' && i.severity === 'error'));
const f2GeoPlan = planBatchFix(f2Before.geo, f2Before.geo.issues.filter((i) => i.severity === 'error').map((i) => i.issueId), ex.getState(), ex.currentRevision);
const f2QaPlan = planBatchFix(qaReportAsDiagnosticReport(f2Before.qa), f2Before.qa.issues.filter((i) => i.severity === 'error').map((i) => i.issueId), ex.getState(), ex.currentRevision);
checks.check('F2 repair planned', f2GeoPlan.ok && f2QaPlan.ok, JSON.stringify([...f2GeoPlan.rejected, ...f2QaPlan.rejected]));
await submitTx(ex, [...f2GeoPlan.commands, ...f2QaPlan.commands], 'f2-repair');
const f2After = diagSummary();
checks.check('F2 repaired: both detectors error-clean',
  f2After.geo.issues.every((i) => i.severity !== 'error') && f2After.qa.issues.every((i) => i.severity !== 'error'));
faults['F2'] = {
  fault: 'prop lifted +5m (FLOATING) and crate-b moved 0.7m into crate-a (COLLISION_INTERPENETRATION)',
  detection: ['diagnoseScene FLOATING', 'diagnoseQa COLLISION_INTERPENETRATION'],
  repair: 'planBatchFix (geometry + QA) executed as one authorized M0 transaction',
  before: summarize(f2Before), after: summarize(f2After),
};

// ---- F3: disconnected script node ----------------------------------------------
const graphsNow = ex.getState().settings['graphs'] as Record<string, GraphDocument>;
const goodGraph = structuredClone(graphsNow['exam-gameplay']!) as GraphDocument;
const brokenGraph = structuredClone(goodGraph) as GraphDocument;
const winFlagNode = brokenGraph.nodes.find((n) => n.type === 'game.setFlag' && n.params['flag'] === 'gameWon')!;
const edgeIdx = brokenGraph.edges.findIndex((e) => e.to.node === winFlagNode.id && e.to.port === 'value');
checks.check('F3 setup: win setFlag value edge found', edgeIdx >= 0);
brokenGraph.edges.splice(edgeIdx, 1);
await submitTx(ex, [{ type: 'graph.save', params: { graphId: 'exam-gameplay', graph: brokenGraph } }], 'f3-inject');
const brokenCompile = compileGraph(brokenGraph);
checks.check('F3 detected: compiler MISSING_INPUT', brokenCompile.plan === null && brokenCompile.diagnostics.some((d) => d.code === 'MISSING_INPUT'),
  brokenCompile.diagnostics.map((d) => d.code).join(','));
async function winAttempt(scene: SceneData): Promise<{ won: boolean; objective: string; scriptDiagnostics: number }> {
  const rt = await loadRuntime(scene);
  const diagCount = rt.scriptDiagnostics.length;
  rt.state.addItem('crystal', 3);
  rt.state.refreshQuests();
  const bp = entityPos(scene, ids.beacon);
  rt.player!.teleport({ x: bp.x, y: rt.player!.position.y + 2, z: bp.z }, 0);
  settle(rt, 20);
  await rt.flushScripts();
  const out = { won: rt.state.flags.get('gameWon') === true, objective: rt.objective, scriptDiagnostics: diagCount };
  rt.dispose();
  return out;
}
const f3Broken = await winAttempt(ex.getState());
checks.check('F3 detected: runtime disables graph, win fails', f3Broken.scriptDiagnostics > 0 && !f3Broken.won, JSON.stringify(f3Broken));
await submitTx(ex, [{ type: 'graph.save', params: { graphId: 'exam-gameplay', graph: goodGraph } }], 'f3-repair');
const goodCompile = compileGraph(goodGraph);
checks.check('F3 repaired: graph compiles clean', goodCompile.plan !== null && goodCompile.diagnostics.every((d) => d.severity !== 'error'));
const f3Fixed = await winAttempt(ex.getState());
checks.check('F3 repaired: win succeeds', f3Fixed.won && f3Fixed.objective === OBJECTIVES.win, JSON.stringify(f3Fixed));
faults['F3'] = {
  fault: 'edge constBool -> game.setFlag(gameWon).value removed from exam-gameplay',
  detection: ['compileGraph MISSING_INPUT', 'runtime scriptDiagnostics (graph disabled)'],
  detectionBoundary: 'script-graph faults are owned by the scripting compiler/runtime, not by M13 geometry or QA detectors; recorded honestly per guide ch.06',
  repair: 'graph.save of the corrected graph (authorized M0 command)',
  brokenAttempt: f3Broken, fixedAttempt: f3Fixed,
  compileDiagnostics: brokenCompile.diagnostics,
};

// ---- F4: unreachable quest objective --------------------------------------------
// Seal crystal-3 inside a village building footprint (7.5x6m collider):
// nav-blocked, and the nearest reachable cell is genuinely walkable
// (a steep-slope relocation can be nav-reachable yet defeat the
// character controller — see guide ch.06).
const crystal3 = ids.crystals[2]!;
const buildingId = Object.keys(ex.getState().entities).find((k) => k.endsWith('-bld-village-2'))!;
const buildingPos = entityPos(ex.getState(), buildingId);
await submitTx(ex, [
  { type: 'entity.placeOnTerrain', params: { entityId: crystal3, x: buildingPos.x, z: buildingPos.z } },
], 'f4-inject');
const f4Before = diagSummary();
const f4Issue = f4Before.qa.issues.find((i) => i.type === 'NAV_UNREACHABLE' && i.objectId === crystal3);
checks.check('F4 detected: NAV_UNREACHABLE', f4Issue !== undefined, f4Issue?.evidence ?? '');
const f4Plan = planBatchFix(qaReportAsDiagnosticReport(f4Before.qa), [f4Issue!.issueId], ex.getState(), ex.currentRevision);
checks.check('F4 repair planned', f4Plan.ok, JSON.stringify(f4Plan.rejected));
await submitTx(ex, f4Plan.commands, 'f4-repair');
const f4After = diagSummary();
checks.check('F4 repaired: nav clean', !f4After.qa.issues.some((i) => i.type === 'NAV_UNREACHABLE' && i.severity === 'error'));
const c3NewPos = entityPos(ex.getState(), crystal3);
faults['F4'] = {
  fault: `crystal-3 sealed inside building ${buildingId} footprint via entity.placeOnTerrain`,
  detection: ['diagnoseQa NAV_UNREACHABLE'],
  repair: 'planBatchFix relocation to nearest reachable cell, one authorized transaction',
  relocatedTo: c3NewPos,
  before: summarize(f4Before), after: summarize(f4After),
};

// ---- final retest: full win playthrough on the repaired scene -------------------
const finalScene = ex.getState();
const rt = await loadRuntime(finalScene);
const elderPos = entityPos(finalScene, ids.elder);
const leverPos = entityPos(finalScene, ids.lever);
checks.check('final: walk to elder', walkTo(rt, elderPos.x, elderPos.z));
await interact(rt);
checks.check('final: walk to lever', walkTo(rt, leverPos.x, leverPos.z));
await interact(rt);
checks.check('final: cross bridge', walkTo(rt, 34, -1));
for (const cid of ids.crystals) {
  const p = entityPos(finalScene, cid);
  checks.check(`final: walk to ${cid.split('-').pop()}`, walkTo(rt, p.x, p.z));
  await interact(rt);
}
checks.check('final: all crystals collected', rt.state.itemCount('crystal') === 3);
const bp2 = entityPos(finalScene, ids.beacon);
checks.check('final: walk to beacon', walkTo(rt, bp2.x, bp2.z));
settle(rt, 20);
await rt.flushScripts();
checks.check('final: win after all repairs', rt.state.flags.get('gameWon') === true && rt.objective === OBJECTIVES.win);
rt.dispose();

const finalDiag = diagSummary();
checks.check('final: diagnostics error-clean',
  finalDiag.geo.issues.every((i) => i.severity !== 'error') && finalDiag.qa.issues.every((i) => i.severity !== 'error'));
store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
fs.writeFileSync(path.join(WORK, 'exam-scene-stagec.json'), JSON.stringify(ex.getState(), null, 2));
store.close();

writeEvidence('stage-c.json', {
  stage: 'C-fault-repair',
  faults,
  final: { revision: ex.currentRevision, stateHash: ex.getStateHash(), diagnostics: summarize(finalDiag) },
  checks: checks.results,
});
console.log(`PASS faults-exam: ${checks.passed} checks, final revision=${ex.currentRevision} hash=${ex.getStateHash().slice(0, 12)}`);
