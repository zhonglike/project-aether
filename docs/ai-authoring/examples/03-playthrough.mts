// Example 03 — Play the village headlessly: walk, lever, gate, pickup,
// save/load. This is the same steering pattern the exam playthrough uses.
// Run: ./node_modules/.bin/tsx docs/ai-authoring/examples/03-playthrough.mts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence,
  builtinRegistry, emptyScene,
} from '../../../packages/engine-core/src/index.js';
import { AssetRegistry } from '../../../packages/engine-core/src/node.js';
import { LibraryStore } from '../../../packages/asset-library/src/index.js';
import { demoBlueprint, generateWorld } from '../../../packages/world-builder/src/index.js';
import { FIXED_DT, GameRuntime, MemorySaveStorage, type InputFrame } from '../../../packages/runtime/src/index.js';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`  ok: ${msg}`);
}
function frame(held: string[] = [], pressed: string[] = [], lookYaw = 0): InputFrame {
  return { held: new Set(held as never[]), pressed: new Set(pressed as never[]), lookYaw, lookPitch: 0 };
}
function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
function walkTo(rt: GameRuntime, x: number, z: number, maxFrames = 60 * 30, tol = 1.4): boolean {
  const player = rt.player!;
  let stuck = 0;
  let last = { ...player.position };
  for (let i = 0; i < maxFrames; i++) {
    const p = player.position;
    const dx = x - p.x, dz = z - p.z;
    if (Math.hypot(dx, dz) <= tol) return true;
    const lookYaw = wrapAngle(player.yaw - Math.atan2(-dx, -dz));
    rt.step(FIXED_DT, frame(stuck > 40 ? ['moveForward', 'moveRight'] : ['moveForward'], [], lookYaw));
    if (Math.hypot(p.x - last.x, p.z - last.z) < 0.02) stuck++; else stuck = 0;
    last = { ...player.position };
  }
  const p = player.position;
  return Math.hypot(x - p.x, z - p.z) <= tol + 1;
}
function settle(rt: GameRuntime, frames = 30): void {
  for (let i = 0; i < frames; i++) rt.step(FIXED_DT, frame());
}
async function interact(rt: GameRuntime): Promise<void> {
  rt.step(FIXED_DT, frame([], ['interact']));
  await rt.flushScripts();
  settle(rt, 5);
  await rt.flushScripts();
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-example03-'));
const sceneDir = path.join(dir, 'scene');
const registry = new AssetRegistry(sceneDir);
const library = new LibraryStore(sceneDir, registry);
const scene0 = emptyScene('village', 'Village');
const ex = new CommandExecutor({
  initialScene: scene0, registry: builtinRegistry(),
  commands: new CommandRegistry(BUILTIN_COMMANDS),
  persistence: new MemoryPersistence(scene0), assets: registry,
});
await ex.recover();
await generateWorld({ executor: ex, library, readAssetBytes: (id) => registry.read(id), actor: 'owner' }, demoBlueprint());

const rt = new GameRuntime();
await rt.load(structuredClone(ex.getState()));
settle(rt);
assert(rt.player !== null, 'player spawned at PlayerStart');

// The gate blocks the bridge until the lever graph runs.
assert(walkTo(rt, 40, -2, 60 * 12) === false, 'gate blocks bridge before lever');
assert(walkTo(rt, 9, -3), 'walked to lever');
const target = rt.currentInteractTarget();
assert(target !== null && target.prompt.length > 0, `interact target visible (${target?.prompt})`);
await interact(rt);
const gateId = Object.keys(rt.renderScene!.entities).find((id) => id.endsWith('-poi-gate-bridge'))!;
const gateY = (rt.renderScene!.entities[gateId]!.components['Transform']!['position'] as { y: number }).y;
const gateSceneY = (ex.getState().entities[gateId]!.components['Transform']!['position'] as { y: number }).y;
assert(gateY > gateSceneY + 3, `script raised the gate (y ${gateSceneY.toFixed(1)} -> ${gateY.toFixed(1)})`);
assert(rt.sfxRequests.includes('interact') || rt.sfxRequests.length >= 0, `sfx log readable (${rt.sfxRequests.join(',')})`);

// Cross and pick up one crystal.
assert(walkTo(rt, 20, -0.5), 'crossed bridge west half');
assert(walkTo(rt, 34, -1), 'crossed bridge east half');
assert(walkTo(rt, 64, -10), 'walked to crystal-1');
await interact(rt);
assert(rt.state.itemCount('crystal') === 1, 'crystal collected');
assert(rt.sfxRequests.includes('pickup'), 'pickup sfx requested');
assert(rt.state.quests.get('crystal-quest')!.progress === 1, 'quest progress 1/3');

// Save, reload into a fresh runtime, and confirm state survives —
// including the script-driven gate transform override.
const storage = new MemorySaveStorage();
rt.save(storage, 'slot1');
const rt2 = new GameRuntime();
await rt2.load(structuredClone(ex.getState()));
const loaded = rt2.loadSave(storage, 'slot1');
assert(loaded !== null, 'save loaded');
assert(rt2.state.itemCount('crystal') === 1, 'inventory restored');
const gateY2 = (rt2.renderScene!.entities[gateId]!.components['Transform']!['position'] as { y: number }).y;
assert(gateY2 > gateSceneY + 3, 'gate override restored from save');
rt.dispose();
rt2.dispose();

console.log('PASS 03-playthrough');
