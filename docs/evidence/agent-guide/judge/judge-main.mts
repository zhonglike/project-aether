// JUDGE script (independent): inventory, license audit, judge-chosen
// fault injection (script exec-edge disconnect) + detection + repair,
// runtime save/close/reopen consistency, 3-minute scripted session,
// two-build reproducibility + manual manifest verification, standalone
// serve of the export. Run after build-exam.mts.
// Evidence: judge/judge-main.json
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, builtinRegistry,
  diagnoseQa, diagnoseScene, emptyScene, judgeLicense, layerFromCatalog, type SceneData,
} from '../../../../packages/engine-core/src/index.js';
import { SceneStore } from '../../../../packages/engine-core/src/node.js';
import { LibraryStore } from '../../../../packages/asset-library/src/index.js';
import { allocateOutputDir, buildProject, verifyManifest, type BuildAsset } from '../../../../packages/build-export/src/index.js';
import { compileGraph, type GraphDocument } from '../../../../packages/scripting/src/index.js';
import { FIXED_DT, MemorySaveStorage } from '../../../../packages/runtime/src/index.js';
import {
  Checks, OBJECTIVES, SCENE_ID, WORK, assetIndexOf, entityPos, frame,
  gateYOf, interact, loadRuntime, messageTexts, settle, submitTx, walkTo,
} from '../../../ai-authoring/examples/exam-adventure/exam-lib.mts';

const checks = new Checks();
const ev: Record<string, unknown> = { stage: 'JUDGE-main' };
const scene = JSON.parse(fs.readFileSync(path.join(WORK, 'exam-scene.json'), 'utf8')) as SceneData;
const ids = JSON.parse(fs.readFileSync(path.join(WORK, 'exam-ids.json'), 'utf8')) as {
  elder: string; lever: string; gate: string; signpost: string; beacon: string; warden: string;
  crystals: string[]; prop: string; propAssetId: string; propHash: string; stageBHash: string;
};

// ---------- A. Scene inventory ----------
const compCounts: Record<string, number> = {};
let interactables = 0; let npcs = 0; let quests = 0; let triggers = 0; let items = 0;
for (const e of Object.values(scene.entities)) {
  for (const c of Object.keys(e.components)) compCounts[c] = (compCounts[c] ?? 0) + 1;
  if (e.components['Interactable']) interactables++;
  if (e.components['Npc']) npcs++;
  if (e.components['Quest']) quests++;
  if (e.components['Trigger']) triggers++;
  if (e.components['Item']) items++;
}
ev['inventory'] = {
  entities: Object.keys(scene.entities).length, componentCounts: compCounts,
  interactables, npcs, quests, triggers, items,
  terrain: { grid: (scene.terrain as { grid?: unknown })?.grid ? 'present' : 'missing' },
  graphs: Object.keys((scene.settings['graphs'] as Record<string, unknown>) ?? {}),
};
checks.check('inventory: >=140 entities', Object.keys(scene.entities).length >= 140, `${Object.keys(scene.entities).length}`);
checks.check('inventory: >=3 interactables', interactables >= 3, `${interactables}`);
checks.check('inventory: >=1 NPC', npcs >= 1, `${npcs}`);
checks.check('inventory: >=3 quests', quests >= 3, `${quests}`);

// ---------- B. License audit ----------
const store = new SceneStore(path.join(WORK, 'scene-store'));
const library = new LibraryStore(path.join(WORK, 'scene-store'), store.assets);
const entries = library.list({});
const licenseAudit = entries.map((e) => {
  const j = judgeLicense(e.license);
  return {
    assetId: e.assetId, name: e.name, format: e.format, menu: j.menu,
    license: e.license, reasons: j.reasons ?? [],
    bytesPresent: store.assets.read(e.assetId) !== null,
  };
});
ev['licenseAudit'] = licenseAudit;
checks.check('license: library non-empty', entries.length >= 7, `${entries.length} entries`);
checks.check('license: every asset bytes present', licenseAudit.every((a) => a.bytesPresent));
checks.check('license: every asset commercial-menu legal', licenseAudit.every((a) => a.menu === 'commercial'),
  licenseAudit.map((a) => `${a.name}:${a.menu}`).join(', '));

// Negative gate test: a quarantined (unverified-license) asset must block
// a commercial build at the license stage.
const graphsRaw = scene.settings['graphs'] ?? {};
const graphs = (Array.isArray(graphsRaw) ? graphsRaw : Object.values(graphsRaw as Record<string, unknown>)) as GraphDocument[];
const assets: BuildAsset[] = [];
for (const e of entries) {
  const bytes = store.assets.read(e.assetId);
  if (bytes) assets.push({ assetId: e.assetId, name: e.name, bytes, ext: e.format, license: e.license });
}
store.close();
function buildWeb(label: string, assetList: BuildAsset[], commercial = true) {
  const alloc = allocateOutputDir({ root: path.join(WORK, 'judge-builds'), sourceProjectDir: process.cwd() }, label);
  return buildProject(
    { name: 'Ember Vale', scenes: [scene], graphs: graphs.map((g) => ({ graphId: g.graphId, document: g })), assets: assetList, playerBundleDir: 'apps/player/dist', commitSha: 'judge', engineVersion: '0.1.0' },
    { target: 'web', commercial, outputDir: alloc.dir, cacheDir: path.join(WORK, `judge-cache-${label}`), stateDir: path.join(WORK, `judge-states-${label}`) },
  );
}
// The license gate judges the dependency closure, so the NC probe must
// sit on a REFERENCED asset (the placed prop), not an unused extra.
const ncAssets = assets.map((a) => (a.assetId === ids.propAssetId
  ? { ...a, license: { ...a.license, asset: layerFromCatalog('CC-BY-NC-4.0') } }
  : a));
// Observation probe (not a gate check): a layer whose licenseId says NC
// but whose recorded terms allow commercial use. judgeLicense trusts
// recorded terms; construction paths use layerFromCatalog and library
// entries carry integrity hashes, so this tests data-consistency depth.
const mismatchMenu = judgeLicense({
  ...assets[0]!.license,
  asset: { ...layerFromCatalog('CC-BY-NC-4.0'), terms: { ...layerFromCatalog('CC0-1.0').terms } },
}).menu;
ev['licenseMismatchProbe'] = { menu: mismatchMenu, note: 'licenseId=CC-BY-NC-4.0 with CC0 terms recorded' };
const ncBuild = buildWeb('nc-probe', ncAssets, true);
ev['licenseNegativeTest'] = { ok: ncBuild.ok, stage: ncBuild.stage, errors: ncBuild.errors.slice(0, 3) };
checks.check('license gate: NC asset blocks commercial build', !ncBuild.ok, `stage=${ncBuild.stage} ${ncBuild.errors.join('; ').slice(0, 160)}`);

// ---------- C. Judge fault: disconnect lever->gate exec edge ----------
const faultDir = '/tmp/judge-fault-store';
fs.rmSync(faultDir, { recursive: true, force: true });
fs.cpSync(path.join(WORK, 'scene-store'), faultDir, { recursive: true });
const fstore = new SceneStore(faultDir);
const fex = new CommandExecutor({
  initialScene: emptyScene(SCENE_ID, 'Ember Vale'), registry: builtinRegistry(),
  commands: new CommandRegistry(BUILTIN_COMMANDS), persistence: fstore, assets: fstore.assets,
});
await fex.recover();
const flib = new LibraryStore(faultDir, fstore.assets);
checks.check('fault store recovered at Stage B hash', fex.getStateHash() === ids.stageBHash, fex.getStateHash().slice(0, 12));

const examGraph = graphs.find((g) => g.graphId === 'exam-gameplay')!;
const gateNode = examGraph.nodes.find((n) => n.type === 'scene.setTransform')!;
const cutEdge = examGraph.edges.find((e) => e.to.node === gateNode.id && e.to.port === 'in')!;
const brokenGraph = structuredClone(examGraph);
brokenGraph.edges = brokenGraph.edges.filter((e) => e.id !== cutEdge.id);
const brokenCompile = compileGraph(brokenGraph);
const compileErrors = brokenCompile.diagnostics.filter((d) => d.severity === 'error');
ev['fault'] = {
  fault: `removed exec edge ${cutEdge.id} (${cutEdge.from.node}.${cutEdge.from.port} -> ${gateNode.id}.in) disconnecting lever branch from scene.setTransform(gate)`,
  compileDiagnostics: brokenCompile.diagnostics,
  compilePlanNull: brokenCompile.plan === null,
};
await submitTx(fex, [{ type: 'graph.save', params: { graphId: 'exam-gameplay', graph: brokenGraph } }], 'judge-fault-inject');
const faultScene = fex.getState();
const qaFault = diagnoseQa(faultScene, fex.currentRevision, { assetIndex: assetIndexOf(flib), knownSceneIds: [SCENE_ID], commercialMode: true });
const geoFault = diagnoseScene(faultScene, fex.currentRevision);
(ev['fault'] as Record<string, unknown>)['qaIssues'] = qaFault.issues.map((i) => ({ type: i.type, severity: i.severity, objectId: i.objectId, evidence: i.evidence }));
(ev['fault'] as Record<string, unknown>)['geoIssues'] = geoFault.issues.filter((i) => i.severity === 'error').map((i) => ({ type: i.type, objectId: i.objectId, evidence: i.evidence }));
const navDetected = qaFault.issues.some((i) => i.severity === 'error' && /NAV|REACH|FLOW|QUEST/i.test(i.type));

// Behavioral detection: blessing + lever no longer opens the gate.
const rtF = await loadRuntime(faultScene);
(ev['fault'] as Record<string, unknown>)['runtimeScriptDiagnostics'] = rtF.scriptDiagnostics;
const elderPos = entityPos(scene, ids.elder);
const leverPos = entityPos(scene, ids.lever);
const gateSceneY = entityPos(scene, ids.gate).y;
checks.check('fault: walk to elder', walkTo(rtF, elderPos.x, elderPos.z));
await interact(rtF);
checks.check('fault: blessing obtained', rtF.state.flags.get('elderBlessing') === true);
checks.check('fault: walk to lever', walkTo(rtF, leverPos.x, leverPos.z));
await interact(rtF);
settle(rtF, 30); await rtF.flushScripts();
const gateStuck = Math.abs(gateYOf(rtF, ids.gate) - gateSceneY) < 0.01 && rtF.state.flags.get('gateOpen') !== true;
checks.check('fault EFFECT: gate stays closed despite blessing+lever', gateStuck, `gateY=${gateYOf(rtF, ids.gate).toFixed(2)} sceneY=${gateSceneY.toFixed(2)}`);
const bridgeBlocked = walkTo(rtF, 40, -2, 60 * 12) === false;
checks.check('fault EFFECT: bridge impassable (win unreachable)', bridgeBlocked);
rtF.dispose();
(ev['fault'] as Record<string, unknown>)['detection'] = {
  compilerErrors: compileErrors.length, compilerPlanNull: brokenCompile.plan === null,
  compilerUnreachableWarnings: brokenCompile.diagnostics.filter((d) => d.code === 'UNREACHABLE').length,
  m32NavOrFlowError: navDetected, behavioralGateStuck: gateStuck, behavioralBridgeBlocked: bridgeBlocked,
};
checks.check('fault DETECTED by compiler UNREACHABLE warnings', brokenCompile.diagnostics.some((d) => d.code === 'UNREACHABLE'),
  `${brokenCompile.diagnostics.filter((d) => d.code === 'UNREACHABLE').length} unreachable warnings; errors=${compileErrors.length} m32=${navDetected} behavioral=${gateStuck}`);

// Repair: restore the edge via authorized graph.save, retest.
await submitTx(fex, [{ type: 'graph.save', params: { graphId: 'exam-gameplay', graph: examGraph } }], 'judge-fault-repair');
const repairedScene = fex.getState();
const qaFixed = diagnoseQa(repairedScene, fex.currentRevision, { assetIndex: assetIndexOf(flib), knownSceneIds: [SCENE_ID], commercialMode: true });
checks.check('repair: QA error-clean', qaFixed.issues.filter((i) => i.severity === 'error').length === 0,
  qaFixed.issues.filter((i) => i.severity === 'error').map((i) => i.type).join(','));
const rtR = await loadRuntime(repairedScene);
checks.check('repair: walk to elder', walkTo(rtR, elderPos.x, elderPos.z));
await interact(rtR);
checks.check('repair: walk to lever', walkTo(rtR, leverPos.x, leverPos.z));
await interact(rtR);
settle(rtR, 30); await rtR.flushScripts();
checks.check('repair: gate opens again', gateYOf(rtR, ids.gate) > gateSceneY + 3 && rtR.state.flags.get('gateOpen') === true,
  `gateY=${gateYOf(rtR, ids.gate).toFixed(2)}`);
rtR.dispose();
fstore.close();

// ---------- D. Runtime save -> close -> reopen consistency ----------
const rt1 = await loadRuntime(scene);
checks.check('save: walk to elder', walkTo(rt1, elderPos.x, elderPos.z));
await interact(rt1);
checks.check('save: walk to lever', walkTo(rt1, leverPos.x, leverPos.z));
await interact(rt1);
const crystalPos = ids.crystals.map((id) => entityPos(scene, id));
checks.check('save: cross bridge', walkTo(rt1, 34, -1));
checks.check('save: walk to crystal 1', walkTo(rt1, crystalPos[0]!.x, crystalPos[0]!.z));
await interact(rt1);
checks.check('save: crystal 1 collected', rt1.state.itemCount('crystal') === 1);
const beforeSave = {
  flags: Object.fromEntries(rt1.state.flags), crystal: rt1.state.itemCount('crystal'),
  objective: rt1.objective,
  quests: [...rt1.state.quests.entries()].map(([k, v]) => [k, v.status, v.progress]),
  player: { ...rt1.player!.position },
};
const storage = new MemorySaveStorage();
rt1.save(storage, 'judge-slot');
rt1.dispose();
const rt2 = await loadRuntime(scene);
const loaded = rt2.loadSave(storage, 'judge-slot');
checks.check('save: load returns save data', loaded !== null);
settle(rt2, 10); await rt2.flushScripts();
const afterLoad = {
  flags: Object.fromEntries(rt2.state.flags), crystal: rt2.state.itemCount('crystal'),
  objective: rt2.objective,
  quests: [...rt2.state.quests.entries()].map(([k, v]) => [k, v.status, v.progress]),
  player: { ...rt2.player!.position },
};
ev['saveReopen'] = { beforeSave, afterLoad };
checks.check('save: flags consistent after reopen', JSON.stringify(afterLoad.flags) === JSON.stringify(beforeSave.flags),
  JSON.stringify(afterLoad.flags));
checks.check('save: inventory consistent', afterLoad.crystal === 1);
// FINDING (recorded, not a hard check): SaveData has no objective field,
// so the script-set objective text resets to the onStart text on reopen
// until the next script event rewrites it.
ev['saveObjectiveFinding'] = {
  objectiveBeforeSave: beforeSave.objective, objectiveAfterLoad: afterLoad.objective,
  consistent: afterLoad.objective === beforeSave.objective,
};
checks.check('save: player position restored (<=2m)', Math.hypot(afterLoad.player.x - beforeSave.player.x, afterLoad.player.z - beforeSave.player.z) <= 2,
  `dx=${(afterLoad.player.x - beforeSave.player.x).toFixed(2)} dz=${(afterLoad.player.z - beforeSave.player.z).toFixed(2)}`);
// Continue to win on the reopened runtime.
checks.check('save: continue crystal 2', walkTo(rt2, crystalPos[1]!.x, crystalPos[1]!.z));
await interact(rt2);
checks.check('save: objective rewritten by next script event', rt2.objective === OBJECTIVES.collect || rt2.objective === OBJECTIVES.beacon, rt2.objective);
checks.check('save: continue crystal 3', walkTo(rt2, crystalPos[2]!.x, crystalPos[2]!.z));
await interact(rt2);
const beaconPos = entityPos(scene, ids.beacon);
checks.check('save: reach beacon', walkTo(rt2, beaconPos.x, beaconPos.z));
settle(rt2, 20); await rt2.flushScripts();
checks.check('save: win after reopen', rt2.state.flags.get('gameWon') === true && rt2.objective === OBJECTIVES.win);
rt2.dispose();

// ---------- E. 3-minute scripted session (10800 steps @60Hz) ----------
const rt3 = await loadRuntime(scene);
let seed = 123456789;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const stepMs: number[] = [];
let nanSeen = false; let interactCount = 0;
const warden0 = { ...rt3.npcs.get(ids.warden)!.position };
const t3 = Date.now();
for (let i = 0; i < 10800; i++) {
  const held: string[] = [];
  const r = rnd();
  if (r < 0.55) held.push('moveForward'); else if (r < 0.65) held.push('moveBack');
  if (rnd() < 0.2) held.push(rnd() < 0.5 ? 'moveLeft' : 'moveRight');
  if (rnd() < 0.15) held.push('sprint');
  const pressed = i % 300 === 299 ? ['interact'] : [];
  if (pressed.length) interactCount++;
  const s0 = performance.now();
  rt3.step(FIXED_DT, frame(held, pressed, (rnd() - 0.5) * 0.6));
  stepMs.push(performance.now() - s0);
  const p = rt3.player!.position;
  if (!Number.isFinite(p.x + p.y + p.z)) nanSeen = true;
  if (i % 600 === 599) await rt3.flushScripts();
}
await rt3.flushScripts();
const wallMs = Date.now() - t3;
stepMs.sort((a, b) => a - b);
const pct = (q: number) => stepMs[Math.min(stepMs.length - 1, Math.floor(q * stepMs.length))]!;
const warden1 = { ...rt3.npcs.get(ids.warden)!.position };
ev['session3min'] = {
  steps: 10800, wallMs, stepsPerSecond: Math.round(10800 / (wallMs / 1000)),
  stepMs: { p50: +pct(0.5).toFixed(3), p95: +pct(0.95).toFixed(3), p99: +pct(0.99).toFixed(3), max: +stepMs[stepMs.length - 1]!.toFixed(3) },
  interactCount, nanSeen,
  playerFinal: { ...rt3.player!.position },
  wardenMovedM: +Math.hypot(warden1.x - warden0.x, warden1.z - warden0.z).toFixed(2),
  messages: messageTexts(rt3).length, sfx: rt3.sfxRequests.length,
  wonOrLost: { won: rt3.state.flags.get('gameWon') === true, lost: rt3.state.flags.get('gameLost') === true },
};
checks.check('3min: no NaN player position', !nanSeen);
checks.check('3min: player stayed in world bounds', Math.abs(rt3.player!.position.x) < 200 && Math.abs(rt3.player!.position.z) < 200,
  JSON.stringify(rt3.player!.position));
checks.check('3min: warden alive (moved or chased)', (ev['session3min'] as { wardenMovedM: number }).wardenMovedM > 0.5,
  `${(ev['session3min'] as { wardenMovedM: number }).wardenMovedM}m`);
checks.check('3min: step p99 < 16.7ms (60fps budget, headless CPU)', pct(0.99) < 16.7, `p99=${pct(0.99).toFixed(3)}ms`);
rt3.dispose();

// ---------- F. Two-build reproducibility + manual manifest verify ----------
const b1 = buildWeb('judge-b1', assets);
const b2 = buildWeb('judge-b2', assets);
checks.check('build1 ok', b1.ok, b1.errors.join('; '));
checks.check('build2 ok', b2.ok, b2.errors.join('; '));
checks.check('reproducibility hash stable across two builds', b1.manifest!.reproducibilityHash === b2.manifest!.reproducibilityHash,
  `${b1.manifest!.reproducibilityHash.slice(0, 12)} vs ${b2.manifest!.reproducibilityHash.slice(0, 12)}`);
checks.check('verifyManifest b1', verifyManifest(b1.manifest!).ok);
checks.check('verifyManifest b2', verifyManifest(b2.manifest!).ok);
const outDir = b1.manifest!.outputDir ?? path.join(WORK, 'judge-builds', 'game1');
const fileChecks: { path: string; ok: boolean }[] = [];
for (const f of b1.manifest!.files) {
  const fp = path.join(outDir, f.path);
  const ok = fs.existsSync(fp) && crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex') === f.sha256;
  fileChecks.push({ path: f.path, ok });
}
ev['builds'] = {
  b1: { buildId: b1.manifest!.buildId, reproducibilityHash: b1.manifest!.reproducibilityHash, files: b1.manifest!.files.length, outputDir: outDir },
  b2: { buildId: b2.manifest!.buildId, reproducibilityHash: b2.manifest!.reproducibilityHash },
  manualFileHashChecks: fileChecks,
  licensesTxt: fs.existsSync(path.join(outDir, 'LICENSES.txt')) ? fs.readFileSync(path.join(outDir, 'LICENSES.txt'), 'utf8').slice(0, 600) : 'MISSING',
};
checks.check('manual sha256: every manifest file verifies', fileChecks.every((c) => c.ok), `${fileChecks.filter((c) => c.ok).length}/${fileChecks.length}`);
checks.check('LICENSES.txt present in export', fs.existsSync(path.join(outDir, 'LICENSES.txt')));

// ---------- G. Serve export standalone ----------
const server = http.createServer((reqRes, res) => {
  const urlPath = decodeURIComponent((reqRes.url ?? '/').split('?')[0]!);
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\//, '');
  const fp = path.join(outDir, rel);
  if (!fp.startsWith(outDir) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200); res.end(fs.readFileSync(fp));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as { port: number }).port;
async function get(p: string): Promise<{ status: number; body: string }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`);
  return { status: res.status, body: await res.text() };
}
const idx = await get('/');
const sceneJson = await get('/scenes/scene1.json');
const traversal = await get('/../judge-secret');
server.close();
ev['serve'] = { port, indexStatus: idx.status, sceneStatus: sceneJson.status, sceneHasBeacon: sceneJson.body.includes('beacon'), traversalStatus: traversal.status };
checks.check('serve: index 200', idx.status === 200);
checks.check('serve: exported scene 200 with beacon', sceneJson.status === 200 && sceneJson.body.includes('beacon'));
checks.check('serve: path traversal blocked', traversal.status === 404);

ev['checks'] = checks.results;
fs.mkdirSync('docs/evidence/agent-guide/judge', { recursive: true });
fs.writeFileSync('docs/evidence/agent-guide/judge/judge-main.json', `${JSON.stringify(ev, null, 2)}\n`);
console.log(`PASS judge-main: ${checks.passed} checks`);
