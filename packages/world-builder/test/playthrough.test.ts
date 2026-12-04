import { describe, expect, it, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence,
  builtinRegistry, emptyScene,
} from '@aether/engine-core';
import { AssetRegistry } from '@aether/engine-core/node';
import { LibraryStore } from '@aether/asset-library';
import { FIXED_DT, GameRuntime, type InputFrame } from '@aether/runtime';
import { demoBlueprint, generateWorld, planFromRequirement } from '../src/index.js';

// Evidence category: REAL playthrough — the generated world is loaded into
// the real GameRuntime (Rapier physics + M14 script graph) and played with
// simulated input frames: walk the road, pull the lever, cross the bridge,
// collect the crystals, complete the quest.

let dir: string;
let library: LibraryStore;
let registry: AssetRegistry;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m5play-'));
  registry = new AssetRegistry(path.join(dir, 'scene'));
  library = new LibraryStore(path.join(dir, 'scene'), registry);
});

function makeExecutor(): CommandExecutor {
  const scene = emptyScene('m5-play', 'M5 Play');
  return new CommandExecutor({
    initialScene: scene,
    registry: builtinRegistry(),
    commands: new CommandRegistry(BUILTIN_COMMANDS),
    persistence: new MemoryPersistence(scene),
    assets: registry,
  });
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

describe('M5-T07 demo world playthrough (GameRuntime)', () => {
  it('lever opens gate, bridge crossed, 3 crystals complete quest, reward once', async () => {
    const ex = makeExecutor();
    const report = await generateWorld(
      { executor: ex, library, readAssetBytes: (id) => registry.read(id), actor: 'owner' },
      demoBlueprint(),
    );
    expect(report.counts.pois).toBe(9);

    const rt = new GameRuntime();
    await rt.load(structuredClone(ex.getState()));
    expect(rt.scriptInstanceIds.some((id) => id.endsWith('-gameplay'))).toBe(true);
    settle(rt);
    expect(rt.player).not.toBeNull();

    // Gate blocks the bridge east end before the lever is pulled.
    expect(walkTo(rt, 9, -3)).toBe(true);
    expect(walkTo(rt, 40, -2, 60 * 12)).toBe(false);

    // Pull the lever: the M14 graph raises the gate.
    expect(walkTo(rt, 9, -3)).toBe(true);
    await interact(rt);
    const gateId = Object.keys(rt.renderScene!.entities).find((id) => id.endsWith('-poi-gate-bridge'))!;
    const gateY = (rt.renderScene!.entities[gateId]!.components['Transform']!['position'] as { y: number }).y;
    const gateSceneY = (ex.getState().entities[gateId]!.components['Transform']!['position'] as { y: number }).y;
    expect(gateY).toBeGreaterThan(gateSceneY + 3);

    // Cross the bridge via waypoints and collect the crystals.
    expect(walkTo(rt, 20, -0.5)).toBe(true);
    expect(walkTo(rt, 34, -1)).toBe(true);
    for (const [cx, cz] of [[64, -10], [74, 2], [60, 8]] as const) {
      expect(walkTo(rt, cx, cz)).toBe(true);
      await interact(rt);
    }
    expect(rt.state.quests.get('crystal-quest')!.status).toBe('complete');
    expect(rt.state.itemCount('crystal')).toBe(3);
    expect(rt.state.itemCount('star')).toBe(1);

    // TD-015: duplicate quest-complete delivery must not double the reward.
    rt.dispatchScriptEvent({ eventId: 'm5-redeliver', type: 'questComplete', payload: { questId: 'crystal-quest', title: 'Gather the east crystals' } });
    rt.dispatchScriptEvent({ eventId: 'm5-redeliver', type: 'questComplete', payload: { questId: 'crystal-quest', title: 'Gather the east crystals' } });
    await rt.flushScripts();
    expect(rt.state.itemCount('star')).toBe(2);
    expect(rt.scriptReports.some((r) => r.status === 'duplicate')).toBe(true);
    rt.dispose();
  }, 180_000);

  it('rule-planned world also generates and plays (planner -> executor -> runtime)', async () => {
    const ex = makeExecutor();
    const plan = planFromRequirement('村庄 河流 桥 森林 收集水晶任务 拉杆机关', { seed: 3 });
    const report = await generateWorld(
      { executor: ex, library, readAssetBytes: (id) => registry.read(id), actor: 'owner' },
      plan.blueprint,
    );
    expect(report.counts.buildings).toBeGreaterThan(0);
    const rt = new GameRuntime();
    await rt.load(structuredClone(ex.getState()));
    settle(rt);
    expect(rt.player).not.toBeNull();
    const start = plan.blueprint.pois.find((p) => p.kind === 'playerStart')!;
    expect(Math.hypot(rt.player!.position.x - start.position.x, rt.player!.position.z - start.position.z)).toBeLessThan(3);
    rt.dispose();
  }, 180_000);
});
