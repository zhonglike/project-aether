// Exam Stage B (playthrough): prove Ember Vale plays end to end.
// Run after build-exam.mts: ./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/playthrough-exam.mts
// Evidence: docs/evidence/agent-guide/playthrough.json
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SceneData } from '../../../../packages/engine-core/src/index.js';
import {
  FIXED_DT, GameUi, MemorySaveStorage, createHud,
} from '../../../../packages/runtime/src/index.js';
import {
  Checks, OBJECTIVES, WORK, entityPos, frame, gateYOf, interact, loadRuntime,
  messageTexts, settle, walkTo, writeEvidence,
} from './exam-lib.mts';

const checks = new Checks();
const scene = JSON.parse(fs.readFileSync(path.join(WORK, 'exam-scene.json'), 'utf8')) as SceneData;
const ids = JSON.parse(fs.readFileSync(path.join(WORK, 'exam-ids.json'), 'utf8')) as {
  elder: string; lever: string; gate: string; signpost: string; beacon: string; warden: string; crystals: string[];
};
const elderPos = entityPos(scene, ids.elder);
const leverPos = entityPos(scene, ids.lever);
const signPos = entityPos(scene, ids.signpost);
const beaconPos = entityPos(scene, ids.beacon);
const gateSceneY = entityPos(scene, ids.gate).y;
const crystalPos = ids.crystals.map((id) => entityPos(scene, id));

// ---- win path ---------------------------------------------------------------
const t0 = Date.now();
const rt = await loadRuntime(scene);
checks.check('runtime loaded, scripts enabled', rt.scriptDiagnostics.length === 0, JSON.stringify(rt.scriptDiagnostics).slice(0, 200));
checks.check('welcome objective set by onStart', rt.objective === OBJECTIVES.talk, rt.objective);
checks.check('welcome message shown', messageTexts(rt).some((t) => t.includes('Welcome to Ember Vale')));

// Movement + animation evidence.
const p0 = { ...rt.player!.position };
let sawWalk = false;
let bobSeen = 0;
for (let i = 0; i < 90; i++) {
  rt.step(FIXED_DT, frame(['moveForward'], [], 0));
  if (rt.player!.animState === 'walk' || rt.player!.animState === 'run') sawWalk = true;
  bobSeen = Math.max(bobSeen, rt.player!.avatarBob());
}
const walkDist = Math.hypot(rt.player!.position.x - p0.x, rt.player!.position.z - p0.z);
checks.check('player moves under input', walkDist > 4, `${walkDist.toFixed(1)}m in 90 frames`);
checks.check('walk animation state + avatar bob', sawWalk && bobSeen > 0, `bob=${bobSeen.toFixed(3)}`);
// Sprint is faster than walk (teleport reset for a clean measurement).
rt.player!.teleport({ x: -41, y: rt.player!.position.y, z: 6 }, Math.PI / 2);
const s0 = { ...rt.player!.position };
for (let i = 0; i < 60; i++) rt.step(FIXED_DT, frame(['moveForward', 'sprint'], [], 0));
const sprintDist = Math.hypot(rt.player!.position.x - s0.x, rt.player!.position.z - s0.z);
checks.check('sprint faster than walk', sprintDist / 60 > walkDist / 90, `sprint ${sprintDist.toFixed(1)}m/60f vs walk ${walkDist.toFixed(1)}m/90f`);

// Crystal spin (animation) before any pickup.
const c2id = ids.crystals[1]!;
const rot0 = (rt.renderScene!.entities[c2id]!.components['Transform']!['rotation'] as { y: number }).y;
settle(rt, 30);
const rot1 = (rt.renderScene!.entities[c2id]!.components['Transform']!['rotation'] as { y: number }).y;
checks.check('interactable crystal spins', rot1 !== rot0, `${rot0.toFixed(1)} -> ${rot1.toFixed(1)}`);

// Lever before blessing: denied, gate stays down.
checks.check('walk to lever', walkTo(rt, leverPos.x, leverPos.z));
const leverTarget = rt.currentInteractTarget();
checks.check('lever interact target + prompt', leverTarget?.entityId === ids.lever && leverTarget.prompt.length > 0, leverTarget?.prompt ?? 'none');
await interact(rt);
checks.check('lever denied without blessing', Math.abs(gateYOf(rt, ids.gate) - gateSceneY) < 0.01 && messageTexts(rt).some((t) => t.includes('blessing is required')));
checks.check('gate blocks bridge before lever', walkTo(rt, 40, -2, 60 * 12) === false);

// Talk to Elder Mira.
checks.check('walk to elder', walkTo(rt, elderPos.x, elderPos.z));
await interact(rt);
checks.check('elder-talk quest complete', rt.state.quests.get('elder-talk')?.status === 'complete');
checks.check('blessing flag set', rt.state.flags.get('elderBlessing') === true);
checks.check('objective advanced to lever', rt.objective === OBJECTIVES.lever, rt.objective);
checks.check('talk sfx requested', rt.sfxRequests.includes('talk'));

// Signpost.
checks.check('walk to signpost', walkTo(rt, signPos.x, signPos.z));
await interact(rt);
checks.check('signpost warns about warden', messageTexts(rt).some((t) => t.includes('Beware the Vale Warden')));

// Lever with blessing: gate rises, beacon animates.
checks.check('walk back to lever', walkTo(rt, leverPos.x, leverPos.z));
await interact(rt);
checks.check('gate raised by script', gateYOf(rt, ids.gate) > gateSceneY + 3, `y ${gateSceneY.toFixed(1)} -> ${gateYOf(rt, ids.gate).toFixed(1)}`);
checks.check('gateOpen flag set', rt.state.flags.get('gateOpen') === true);
checks.check('objective advanced to collect', rt.objective === OBJECTIVES.collect, rt.objective);
checks.check('trigger sfx requested', rt.sfxRequests.includes('trigger'));
const beaconAnim = rt.renderScene!.entities[ids.beacon]!.components['Animation'] as { clip?: string } | undefined;
checks.check('beacon animation clip set by anim.play', beaconAnim?.clip === 'pulse', JSON.stringify(beaconAnim));

// Cross bridge, collect crystal 1, then save/load mid-game.
checks.check('cross bridge west', walkTo(rt, 20, -0.5));
checks.check('cross bridge east', walkTo(rt, 34, -1));
checks.check('walk to crystal 1', walkTo(rt, crystalPos[0]!.x, crystalPos[0]!.z));
await interact(rt);
checks.check('crystal 1 collected', rt.state.itemCount('crystal') === 1);
checks.check('pickup sfx requested', rt.sfxRequests.includes('pickup'));
checks.check('collect quest progress 1/3', rt.state.quests.get('crystal-quest')?.progress === 1);
const savedPos = { ...rt.player!.position };
const storage = new MemorySaveStorage();
rt.save(storage, 'slot1');
const rt2 = await loadRuntime(scene);
const loaded = rt2.loadSave(storage, 'slot1');
checks.check('save loads into fresh runtime', loaded !== null);
checks.check('inventory restored', rt2.state.itemCount('crystal') === 1);
checks.check('flags restored', rt2.state.flags.get('elderBlessing') === true && rt2.state.flags.get('gateOpen') === true);
checks.check('gate override restored', gateYOf(rt2, ids.gate) > gateSceneY + 3);
const restoredDist = Math.hypot(rt2.player!.position.x - savedPos.x, rt2.player!.position.z - savedPos.z);
checks.check('player position restored', restoredDist < 1.5, `${restoredDist.toFixed(2)}m`);
rt.dispose();

// Continue on the restored runtime to the win.
const rtW = rt2;
checks.check('walk to crystal 2', walkTo(rtW, crystalPos[1]!.x, crystalPos[1]!.z));
await interact(rtW);
checks.check('crystal 2 collected', rtW.state.itemCount('crystal') === 2);
checks.check('walk to crystal 3', walkTo(rtW, crystalPos[2]!.x, crystalPos[2]!.z));
await interact(rtW);
checks.check('crystal 3 collected, quest complete', rtW.state.itemCount('crystal') === 3 && rtW.state.quests.get('crystal-quest')?.status === 'complete');
checks.check('medal reward granted once', rtW.state.itemCount('medal') === 1);
// The walk from crystal 2 to crystal 3 passes within reach range of the
// beacon, so the win may already have triggered; either objective is
// correct here, the win objective is asserted after reaching the beacon.
checks.check('objective advanced past collect', rtW.objective === OBJECTIVES.beacon || rtW.objective === OBJECTIVES.win, rtW.objective);
checks.check('walk to beacon', walkTo(rtW, beaconPos.x, beaconPos.z));
settle(rtW, 20);
await rtW.flushScripts();
checks.check('beacon reach quest complete', rtW.state.quests.get('beacon-reach')?.status === 'complete');
checks.check('beacon trigger message', messageTexts(rtW).some((t) => t.includes('beacon hums')));
checks.check('gameWon flag set (win)', rtW.state.flags.get('gameWon') === true);
checks.check('win objective shown', rtW.objective === OBJECTIVES.win, rtW.objective);
checks.check('questComplete sfx requested', rtW.sfxRequests.includes('questComplete'));
checks.check('not lost on win path', rtW.state.flags.get('gameLost') !== true);
const winMs = Date.now() - t0;

// UI model mirror (GameUi HUD fed from runtime state).
const ui = new GameUi();
createHud(ui);
ui.setText('objective', rtW.objective);
checks.check('GameUi HUD mirrors objective', ui.get('objective')?.text === OBJECTIVES.win);
checks.check('active quests list readable', rtW.state.activeQuests().length >= 0 && rtW.state.quests.size === 3, `${rtW.state.quests.size} quests`);
rtW.dispose();

// ---- lose path ---------------------------------------------------------------
const rtL = await loadRuntime(scene);
checks.check('lose: walk to elder', walkTo(rtL, elderPos.x, elderPos.z));
await interact(rtL);
checks.check('lose: walk to lever', walkTo(rtL, leverPos.x, leverPos.z));
await interact(rtL);
checks.check('lose: cross bridge', walkTo(rtL, 34, -1));
// Warden patrols while the player is far: position must change.
const warden = rtL.npcs.get(ids.warden)!;
const w0 = { ...warden.position };
settle(rtL, 60 * 5);
const patrolDist = Math.hypot(warden.position.x - w0.x, warden.position.z - w0.z);
checks.check('warden patrols', patrolDist > 1, `${patrolDist.toFixed(1)}m in 5s`);
// Walk into the warden.
let lost = false;
for (let i = 0; i < 60 * 60 && !lost; i++) {
  const wp = warden.position;
  const arrived = walkTo(rtL, wp.x, wp.z, 30, 1.2);
  await rtL.flushScripts();
  if (rtL.state.flags.get('gameLost') === true) lost = true;
  if (arrived && !lost) { settle(rtL, 10); await rtL.flushScripts(); if (rtL.state.flags.get('gameLost') === true) lost = true; }
}
checks.check('gameLost flag set (lose)', lost);
checks.check('lose objective shown', rtL.objective === OBJECTIVES.lose, rtL.objective);
const chaseSeen = warden.stateHistory.includes('chase') || warden.fsmState === 'chase';
checks.check('warden entered chase mode', chaseSeen, `history: ${warden.stateHistory.join(',')}`);
checks.check('not won on lose path', rtL.state.flags.get('gameWon') !== true);
rtL.dispose();

// ---- torn-save behavior --------------------------------------------------------
const rtS = await loadRuntime(scene);
const storage2 = new MemorySaveStorage();
rtS.save(storage2, 'slot1');
const goodJson = storage2.read('slot1')!;
storage2.write('slot1.tmp', goodJson);
storage2.remove('slot1');
const rtS2 = await loadRuntime(scene);
checks.check('tmp-only save loads via fallback', rtS2.loadSave(storage2, 'slot1') !== null);
storage2.write('slot1', '{corrupt');
let threw = false;
try { rtS2.loadSave(storage2, 'slot1'); } catch { threw = true; }
checks.check('corrupt main save throws explicitly', threw);
rtS.dispose();
rtS2.dispose();

// ---- step throughput -----------------------------------------------------------
const rtP = await loadRuntime(scene);
const steps = 3600;
const tp0 = Date.now();
for (let i = 0; i < steps; i++) rtP.step(FIXED_DT, frame(['moveForward'], [], 0));
const stepMs = Date.now() - tp0;
rtP.dispose();

writeEvidence('playthrough.json', {
  stage: 'B-playthrough',
  winPathMs: winMs,
  stepThroughput: { steps, ms: stepMs, stepsPerSecond: Math.round(steps / (stepMs / 1000)) },
  checks: checks.results,
});
console.log(`PASS playthrough-exam: ${checks.passed} checks, win path ${winMs}ms, ${steps} steps in ${stepMs}ms`);
