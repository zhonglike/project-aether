// IT-03 (M3+M6): player spawns in the M3-built world, walks the road,
// crosses the bridge on its deck collider, interacts, completes the quest.
// IT-04 (vertical slice): full loop — generate terrain (M1) -> build world
// (M3) -> play (M6) -> save -> restart runtime -> load -> state verified,
// then scene-switch to the far shore with inventory intact.
import { GameRuntime, MemorySaveStorage, FIXED_DT, type InputFrame } from '../packages/runtime/src/index.js';
import { buildDemoScene1, buildDemoScene2 } from './game-demo-builder.mts';

function frame(held: string[] = [], pressed: string[] = [], lookYaw = 0): InputFrame {
  return { held: new Set(held as never[]), pressed: new Set(pressed as never[]), lookYaw, lookPitch: 0 };
}
function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`ok - ${msg}`);
}
function walkTo(rt: GameRuntime, x: number, z: number, maxFrames = 60 * 45, tol = 1.2): boolean {
  const player = rt.player!;
  let stuck = 0;
  let last = { ...player.position };
  for (let i = 0; i < maxFrames; i++) {
    const p = player.position;
    if (Math.hypot(x - p.x, z - p.z) <= tol) return true;
    const desired = Math.atan2(-(x - p.x), -(z - p.z));
    rt.step(FIXED_DT, frame(stuck > 30 ? ['moveForward', 'moveRight'] : ['moveForward'], [], wrapAngle(player.yaw - desired)));
    if (Math.hypot(p.x - last.x, p.z - last.z) < 0.02) stuck++; else stuck = 0;
    last = { ...player.position };
  }
  return false;
}

async function main(): Promise<void> {
  const scene1 = buildDemoScene1();
  const scene2 = buildDemoScene2();
  const storage = new MemorySaveStorage();

  // ---- IT-03: play in the generated world --------------------------------
  const rt = new GameRuntime();
  await rt.load(structuredClone(scene1));
  for (let i = 0; i < 30; i++) rt.step(FIXED_DT, frame());
  assert(rt.player!.grounded, 'player spawns grounded on terrain');
  assert(walkTo(rt, -20, -8), 'walked to crystal-1 (town edge)');
  rt.step(FIXED_DT, frame(['interact'], ['interact']));
  assert(rt.state.itemCount('crystal') === 1, 'picked up crystal-1');
  assert(walkTo(rt, 10, 5), 'walked the road to crystal-2');
  rt.step(FIXED_DT, frame(['interact'], ['interact']));
  assert(rt.state.itemCount('crystal') === 2, 'picked up crystal-2');
  // Bridge crossing with deck-height tracking.
  const deckY = scene1.entities['bridge-main']!.components['Bridge']!['deckHeight'] as number;
  assert(walkTo(rt, 28, 0), 'reached bridge approach');
  let minY = Infinity;
  let crossed = false;
  for (let i = 0; i < 60 * 30; i++) {
    const p = rt.player!.position;
    if (Math.hypot(76 - p.x, -p.z) <= 1.2) { crossed = true; break; }
    const desired = Math.atan2(-(76 - p.x), p.z);
    rt.step(FIXED_DT, frame(['moveForward'], [], wrapAngle(rt.player!.yaw - desired)));
    if (p.x > 34 && p.x < 72) minY = Math.min(minY, rt.player!.position.y);
  }
  assert(crossed, 'crossed the bridge to the far side');
  assert(minY > deckY + 0.4, `stayed on deck over the river (minY ${minY.toFixed(2)} > deck ${deckY.toFixed(2)})`);
  assert(walkTo(rt, 84, 4), 'walked to crystal-3');
  rt.step(FIXED_DT, frame(['interact'], ['interact']));
  assert(rt.state.quests.get('crystals')!.status === 'complete', 'collect quest complete');
  assert(rt.state.itemCount('medal') === 1, 'quest reward granted');
  assert(rt.pendingSceneSwitch === 'scene2', 'bridge-exit trigger fired during crossing (scene switch pending)');
  console.log('IT03_PASS');

  // ---- IT-04: save -> restart -> load -> scene switch ---------------------
  const saved = rt.save(storage);
  const savedPos = { ...rt.player!.position };
  rt.dispose();

  const rt2 = new GameRuntime();
  await rt2.load(structuredClone(scene1));
  for (let i = 0; i < 30; i++) rt2.step(FIXED_DT, frame());
  const loaded = rt2.loadSave(storage);
  assert(loaded !== null && loaded.sceneId === 'scene1', 'save loaded after runtime restart');
  assert(Math.hypot(rt2.player!.position.x - savedPos.x, rt2.player!.position.z - savedPos.z) < 0.5, 'player position restored');
  assert(rt2.state.itemCount('crystal') === 3 && rt2.state.itemCount('medal') === 1, 'inventory restored');
  assert(rt2.state.quests.get('crystals')!.status === 'complete', 'quest state restored');
  assert(rt2.state.consumedInteractables.size === 3, 'consumed pickups restored');
  // The bridge-exit trigger fired before the save; its fired state must be
  // restored (once-triggers do not refire), and the shell performs the
  // pending switch by loading scene2 with state kept.
  assert(rt2.state.firedTriggers.has('bridge-exit'), 'fired trigger state restored (no refire)');
  await rt2.load(structuredClone(scene2), { keepState: true });
  for (let i = 0; i < 30; i++) rt2.step(FIXED_DT, frame());
  assert(rt2.sceneId === 'scene2' && rt2.player!.grounded, 'far-shore scene loaded, player grounded');
  assert(rt2.state.itemCount('crystal') === 3, 'inventory carried across scene switch');
  assert(walkTo(rt2, 6, -6), 'walked to far-shore crystal');
  rt2.step(FIXED_DT, frame(['interact'], ['interact']));
  assert(rt2.state.itemCount('crystal') === 4, 'far-shore crystal collected');
  console.log('IT04_PASS');
  rt2.dispose();
}

main().catch((err) => {
  console.error('IT03/IT04 FAIL:', err);
  process.exit(1);
});
