// G3 skeletal-animation E2E (2.3.0): M0 authoring → deterministic
// runtime playthrough (idle/walk/run/jump/fall, root-motion drive,
// quest completion) → reuse hierarchy → fault injection → M18
// restore + M28 backup consistency → renderer clone/disposal checks.
//
//   ./node_modules/.bin/tsx tests/e2e-g3-animation.mts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence,
  serializeScene, deserializeScene, stateHash,
  type CommandEnvelope, type SceneData,
} from '../packages/engine-core/src/index.js';
import { inspectGltfAnimation } from '../packages/animation/src/index.js';
import { GameRuntime, PLAYER_ENTITY_ID, type InputFrame } from '../packages/runtime/src/index.js';
import { SkeletalAnimator } from '../packages/renderer/src/skeletal-animation.js';
import { BackupStore } from '../packages/versioning/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';
import { buildSampleScene, buildReuseScene, HERO_STATE_MACHINE } from '../tools/build-g3-sample.mts';

const evidence: Record<string, unknown> = {};
let failures = 0;
function assert(cond: boolean, label: string): void {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.error(`  ✗ FAIL: ${label}`); }
}

const heroBytes = new Uint8Array(fs.readFileSync('samples/g3-animation/assets/hero.glb'));
const robotBytes = new Uint8Array(fs.readFileSync('samples/g3-animation/assets/robot.glb'));
const clipMap = new Map([
  ['hero', inspectGltfAnimation(heroBytes).clips],
  ['robot', inspectGltfAnimation(robotBytes).clips],
]);

let seq = 0;
function cmd(ex: CommandExecutor, type: string, params: Record<string, unknown>): CommandEnvelope {
  return { commandId: `g3-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision, type, params };
}

console.log('== M0 authoring path ==');
{
  const scene = emptyScene('g3-m0', 'G3 M0');
  const ex = new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene),
    initialGrants: { owner: ['scene.edit', 'scene.admin', 'scene.force-undo'] },
  });
  await ex.submit(cmd(ex, 'entity.create', { entityId: 'hero', name: 'Hero' }));
  let r = await ex.submit(cmd(ex, 'animation.setStateMachine', { entityId: 'hero', stateMachine: HERO_STATE_MACHINE }));
  assert(r.status === 'committed', 'animation.setStateMachine committed');
  r = await ex.submit(cmd(ex, 'animation.setPlayback', { entityId: 'hero', rootMotion: true }));
  assert(r.status === 'committed', 'animation.setPlayback rootMotion committed');
  r = await ex.submit(cmd(ex, 'animation.setState', { entityId: 'hero', state: 'walk' }));
  assert(r.status === 'committed', 'animation.setState walk committed');
  const anim = ex.getState().entities['hero']!.components['Animator']!;
  assert(anim['currentState'] === 'walk' && anim['rootMotion'] === true, 'Animator component holds commanded state');

  // Fault: illegal machine + unknown state/param rejected explicitly.
  const bad = structuredClone(HERO_STATE_MACHINE) as { transitions: { from: string; to: string }[] };
  bad.transitions.push({ from: 'idle', to: 'fly' });
  r = await ex.submit(cmd(ex, 'animation.setStateMachine', { entityId: 'hero', stateMachine: bad }));
  assert(r.status === 'rejected' && r.message.includes('fly'), 'illegal state machine rejected with defect named');
  r = await ex.submit(cmd(ex, 'animation.setState', { entityId: 'hero', state: 'swim' }));
  assert(r.status === 'rejected', 'unknown state rejected');

  // M18 restore path: snapshot → mutate → scene.restoreVersion.
  const snapshot = deserializeScene(serializeScene(ex.getState()), builtinRegistry());
  const hashAtSnapshot = ex.getStateHash();
  await ex.submit(cmd(ex, 'animation.setState', { entityId: 'hero', state: 'run' }));
  await ex.submit(cmd(ex, 'animation.setParameter', { entityId: 'hero', name: 'speed', value: 9 }));
  assert(ex.getState().entities['hero']!.components['Animator']!['currentState'] === 'run', 'mutated to run before restore');
  r = await ex.submit(cmd(ex, 'scene.restoreVersion', { scene: snapshot, expectedCurrentHash: ex.getStateHash() }));
  assert(r.status === 'committed', 'scene.restoreVersion committed');
  const restored = ex.getState().entities['hero']!.components['Animator']!;
  assert(restored['currentState'] === 'walk', 'M18 restore brings back snapshot Animator state (walk)');
  assert((restored['parameters'] as Record<string, unknown>)['speed'] === 0, 'M18 restore brings back snapshot parameters');
  assert(ex.getStateHash() === hashAtSnapshot, 'restored state hash equals snapshot hash');
  evidence['m18RestoreHash'] = hashAtSnapshot;
}

console.log('== M28 backup consistency with animated scene ==');
{
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g3-m28-'));
  const sceneDir = path.join(projectDir, 'scenes', 'main');
  fs.mkdirSync(sceneDir, { recursive: true });
  const store = new SceneStore(sceneDir);
  // Publish the sample GLBs through the asset store and point the scene
  // at the store-issued ids (backup refuses scenes with missing assets).
  const heroStaged = store.assets.stage(heroBytes, 'hero.glb');
  store.assets.publish(heroStaged.assetId);
  const robotStaged = store.assets.stage(robotBytes, 'robot.glb');
  store.assets.publish(robotStaged.assetId);
  const sampleScene = buildSampleScene();
  for (const e of Object.values(sampleScene.entities)) {
    const mesh = e.components['MeshRenderer']?.['mesh'] as { assetId?: string } | undefined;
    if (mesh?.assetId === 'hero') mesh.assetId = heroStaged.assetId;
    if (mesh?.assetId === 'robot') mesh.assetId = robotStaged.assetId;
  }
  store.create(sampleScene);
  const ex = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store, assets: store.assets,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex.recover();
  await ex.submit(cmd(ex, 'animation.setState', { entityId: 'start', state: 'run' }));
  const cutHash = ex.getStateHash();
  store.close();
  const backups = new BackupStore(projectDir, 'g3-demo');
  const manifest = await backups.createBackup({ actor: 'owner', label: 'g3-animated' });
  assert(manifest.scenes[0]!.stateHash === cutHash, 'backup cut hash matches animated scene hash');
  // Mutate after backup, then restore.
  const store2 = new SceneStore(sceneDir);
  const ex2 = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store2, assets: store2.assets,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex2.recover();
  await ex2.submit(cmd(ex2, 'animation.setState', { entityId: 'start', state: 'idle' }));
  store2.close();
  const result = await backups.restoreBackup(manifest.backupId, { actor: 'owner' });
  assert(result.ok, 'M28 restore ok');
  const store3 = new SceneStore(sceneDir);
  const ex3 = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store3, assets: store3.assets,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex3.recover();
  const restoredScene = ex3.getState();
  store3.close();
  assert(stateHash(restoredScene) === cutHash, 'restored scene hash equals backup cut hash');
  assert(restoredScene.entities['start']!.components['Animator']!['currentState'] === 'run', 'Animator state survives M28 backup/restore');
  evidence['m28BackupId'] = manifest.backupId;
}

function steerInput(runtime: GameRuntime, target: { x: number; z: number }, opts?: { sprint?: boolean; jump?: boolean; interact?: boolean }): InputFrame {
  const p = runtime.player!.position;
  const desired = Math.atan2(-(target.x - p.x), -(target.z - p.z));
  let diff = runtime.player!.yaw - desired;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const held = new Set<string>(['moveForward']);
  if (opts?.sprint) held.add('sprint');
  const pressed = new Set<string>();
  if (opts?.jump) { held.add('jump'); pressed.add('jump'); }
  if (opts?.interact) { held.add('interact'); pressed.add('interact'); }
  return { held, pressed, lookYaw: diff, lookPitch: 0 };
}

console.log('== runtime playthrough (sample scene) ==');
{
  const runtime = new GameRuntime();
  await runtime.load(buildSampleScene(), { animationClips: clipMap });
  assert(runtime.animationErrors.length === 0, `no animation setup errors (${JSON.stringify(runtime.animationErrors)})`);
  const visited = new Set<string>();
  const track = () => {
    const s = runtime.animatorState(PLAYER_ENTITY_ID);
    if (s) visited.add(s.state);
  };
  track();
  assert(visited.has('idle'), 'starts in idle');

  // Walk straight: root-motion drive should keep displacement ≈ root delta.
  const startPos = { ...runtime.player!.position };
  let rootSum = 0;
  for (let i = 0; i < 120; i++) {
    runtime.step(1 / 60, steerInput(runtime, { x: 0, z: 40 }));
    rootSum += Math.hypot(runtime.lastRootDelta.x, runtime.lastRootDelta.z);
    track();
  }
  const walked = Math.hypot(runtime.player!.position.x - startPos.x, runtime.player!.position.z - startPos.z);
  assert(visited.has('walk'), 'walk state reached');
  assert(Math.abs(walked - rootSum) / Math.max(rootSum, 1e-6) < 0.25, `root-motion drive: displacement ${walked.toFixed(2)}m ≈ root delta ${rootSum.toFixed(2)}m`);
  evidence['rootMotion'] = { walked, rootSum };

  // Sprint → run.
  for (let i = 0; i < 90; i++) {
    runtime.step(1 / 60, steerInput(runtime, { x: 0, z: 60 }, { sprint: true }));
    track();
  }
  assert(visited.has('run'), 'run state reached on sprint');

  // Jump → jump/fall → land.
  runtime.step(1 / 60, steerInput(runtime, { x: 0, z: 60 }, { jump: true }));
  for (let i = 0; i < 120; i++) {
    runtime.step(1 / 60, { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 });
    track();
  }
  assert(visited.has('jump'), 'jump state reached');
  assert(visited.has('fall'), 'fall state reached');
  assert(runtime.animatorState(PLAYER_ENTITY_ID)!.state === 'idle', 'lands back to idle');

  // Collect crystals + goal (quest completion).
  const targets = [{ x: 6, z: 4 }, { x: -8, z: -6 }, { x: 14, z: -10 }, { x: 18, z: 8 }];
  for (const target of targets) {
    const progressBefore = [...runtime.state.quests.values()][0]!.progress;
    for (let i = 0; i < 60 * 15; i++) {
      const p = runtime.player!.position;
      const dist = Math.hypot(target.x - p.x, target.z - p.z);
      if (dist <= 1.8) {
        runtime.step(1 / 60, steerInput(runtime, target, { interact: true }));
        if ([...runtime.state.quests.values()][0]!.progress > progressBefore) break;
        continue;
      }
      runtime.step(1 / 60, steerInput(runtime, target, { sprint: true }));
    }
  }
  const quest = [...runtime.state.quests.values()][0]!;
  assert(quest.status === 'complete' && quest.progress === 3, `quest complete (${quest.progress}/3)`);
  assert(runtime.events.some((e) => e.type === 'trigger'), 'goal trigger fired');
  evidence['visitedStates'] = [...visited];
  const robotState = runtime.animatorState('robot');
  assert(robotState !== null, 'robot NPC animator exists');
  evidence['robotState'] = robotState;
}

console.log('== reuse scene (robot avatar, hero NPC) ==');
{
  const runtime = new GameRuntime();
  await runtime.load(buildReuseScene(), { animationClips: clipMap });
  assert(runtime.animationErrors.length === 0, 'reuse scene: no animation setup errors');
  const heroVisited = new Set<string>();
  for (let i = 0; i < 600; i++) {
    runtime.step(1 / 60, steerInput(runtime, { x: 5, z: 0 }));
    const hs = runtime.animatorState('hero-npc');
    if (hs) heroVisited.add(hs.state);
  }
  assert(runtime.animatorState(PLAYER_ENTITY_ID)!.state === 'walk', 'robot avatar walks with same framework');
  assert(heroVisited.has('walk'), `hero NPC patrols in walk state (visited: ${[...heroVisited].join(',')})`);
  const quest = [...runtime.state.quests.values()][0]!;
  assert(quest.status === 'complete', 'reuse quest completes at goal');
}

console.log('== fault injection ==');
{
  // Corrupt GLB → named inspection errors, no crash.
  const corrupt = heroBytes.slice();
  corrupt[100] = 0xff; corrupt[101] = 0xff; corrupt[102] = 0xff; corrupt[103] = 0xff;
  const info = inspectGltfAnimation(corrupt);
  assert(info.errors.length > 0 || info.clips.length === 5, `corrupt bytes handled explicitly (errors: ${info.errors.slice(0, 2).join('; ') || 'none — JSON region intact'})`);
  const truncated = inspectGltfAnimation(heroBytes.subarray(0, 64));
  assert(truncated.errors.length > 0, 'truncated GLB rejected with errors');

  // Missing clip in state machine → runtime records explicit error.
  const scene = buildSampleScene();
  const anim = scene.entities['start']!.components['Animator']!;
  (anim['stateMachine'] as { states: { clip: string }[] }).states[0]!.clip = 'moonwalk';
  const runtime = new GameRuntime();
  await runtime.load(scene, { animationClips: clipMap });
  assert(runtime.animationErrors.some((e) => e.message.includes('moonwalk')), 'missing clip surfaced as explicit animation error');
  runtime.step(1 / 60, { held: new Set(['moveForward']), pressed: new Set(), lookYaw: 0, lookPitch: 0 });
  assert(runtime.phase === 'running', 'runtime keeps running with broken animator (no crash)');
}

console.log('== renderer clone independence + disposal ==');
{
  const animator = new SkeletalAnimator();
  await animator.loadAsset('hero', heroBytes);
  const heroAnim = {
    stateMachine: HERO_STATE_MACHINE, clip: '', currentState: 'idle',
    parameters: { speed: 0, grounded: true, verticalVelocity: 0, jump: false },
    playing: true, speed: 1, rootMotion: true,
  };
  const rootA = animator.attach('a', 'hero', heroAnim);
  const rootB = animator.attach('b', 'hero', heroAnim);
  assert(rootA !== null && rootB !== null && rootA !== rootB, 'two entities get distinct clones');
  animator.setRuntimeParams('a', { speed: 5 });
  for (let i = 0; i < 30; i++) animator.update(1 / 60);
  const infoA = animator.info('a')!;
  const infoB = animator.info('b')!;
  assert(infoA.state === 'run', `entity A runs (state=${infoA.state})`);
  assert(infoB.state === 'idle', `entity B stays idle (state=${infoB.state}) — clones independent`);
  assert(infoA.skinned && infoA.skins[0]!.joints === 16, 'skinned with 16 joints');
  assert(infoA.clips.length === 5 && infoA.clips.some((c) => c.hasRootMotion), 'clip metadata incl. root motion');
  // Bone matrices actually move: compare a bone world position over time.
  const bonePos = (root: typeof rootA) => {
    let pos: number[] = [];
    root!.traverse((o) => { if (o.name === 'footL') pos = [o.matrixWorld.elements[12]!, o.matrixWorld.elements[13]!, o.matrixWorld.elements[14]!]; });
    return pos;
  };
  rootA!.updateMatrixWorld(true);
  const before = bonePos(rootA);
  for (let i = 0; i < 20; i++) animator.update(1 / 60);
  rootA!.updateMatrixWorld(true);
  const after = bonePos(rootA);
  const moved = Math.hypot(after[0]! - before[0]!, after[1]! - before[1]!, after[2]! - before[2]!);
  assert(moved > 0.05, `footL bone moves under animation (${moved.toFixed(3)}m)`);
  evidence['boneMovementM'] = moved;

  animator.detach('a');
  assert(animator.info('a') === null && animator.mixerCount === 1, 'detach removes mixer + instance');
  animator.unloadAsset('hero');
  assert(animator.animatedEntityCount === 0 && animator.mixerCount === 0 && animator.loadedAssetCount === 0, 'unload leaves zero dangling animation references');
  // Reload after unload works (no stale resurrection).
  await animator.loadAsset('hero', heroBytes);
  const rootC = animator.attach('c', 'hero', heroAnim);
  assert(rootC !== null && animator.info('c')!.state === 'idle', 'reload after unload attaches fresh');
  animator.dispose();
}

console.log(failures === 0 ? '\nG3 E2E: ALL PASS' : `\nG3 E2E: ${failures} FAILURES`);
fs.mkdirSync('docs/evidence/g3', { recursive: true });
fs.writeFileSync('docs/evidence/g3/e2e-g3-animation.json', JSON.stringify({ failures, evidence }, null, 2));
process.exit(failures === 0 ? 0 : 1);
