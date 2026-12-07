// G6 voxel GameRuntime integration tests (U3): objective
// judging + exactly-once settlement through the runtime,
// autoBot='voxel' clearing both samples, the player
// mine/place input path (raycast target + HUD commands),
// deterministic solid-aware raycasting, and save/load with
// objective-state consistency (tampered saves refused, a
// restored settlement never re-fires).
import { describe, expect, it } from 'vitest';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  type SceneData, type VoxelWorldDatabase,
} from '@aether/engine-core';
import {
  GameRuntime, FIXED_DT, EMPTY_INPUT, MemorySaveStorage, VoxelSession,
  type InputFrame,
} from '../src/index.js';
import {
  EMBER_OBJECTIVES, FROST_OBJECTIVES,
  buildEmberIslesScene, buildFrostHollowScene,
} from '../../../tools/build-g6-sample.mts';

function frame(held: string[] = [], pressed: string[] = []): InputFrame {
  return { held: new Set(held as never[]), pressed: new Set(pressed as never[]), lookYaw: 0, lookPitch: 0 };
}

async function loadManual(build: () => Promise<SceneData>): Promise<{ rt: GameRuntime; scene: SceneData }> {
  const scene = await build();
  delete (scene.settings as Record<string, unknown>)['autoBot'];
  const rt = new GameRuntime();
  await rt.load(scene);
  return { rt, scene };
}

describe('voxel GameRuntime objectives (U3)', () => {
  it('autoBot=voxel clears Ember Isles and settles exactly once', async () => {
    const scene = await buildEmberIslesScene();
    const rt = new GameRuntime();
    await rt.load(scene);
    rt.step(FIXED_DT, EMPTY_INPUT);
    await rt.voxelPump();
    const state = rt.voxelState()!;
    expect(state.objectiveBot).not.toBeNull();
    expect(state.objectiveBot!.ok).toBe(true);
    expect(state.objectiveBot!.mined).toBe(3);
    expect(state.objectiveBot!.placed).toBe(5);
    expect(state.settled).toBe(true);
    expect(state.objectives!.settledStep).toBe(state.objectiveBot!.objectives.settledStep);
    expect(state.objectives).toEqual(state.objectiveBot!.objectives);
    expect(rt.events.filter((e) => e.type === 'voxel' && e.kind === 'objectivesSettled')).toHaveLength(1);
    expect(rt.events.filter((e) => e.type === 'voxel' && e.kind === 'objectiveComplete')).toHaveLength(3);
    const hud = rt.voxelHudView()!;
    expect(hud.settled).toBe(true);
    expect(hud.objectivesComplete).toBe(3);
    expect(hud.objectives.every((o) => o.done)).toBe(true);
    rt.dispose();
  }, 60_000);

  it('autoBot=voxel clears Frost Hollow', async () => {
    const scene = await buildFrostHollowScene();
    const rt = new GameRuntime();
    await rt.load(scene);
    rt.step(FIXED_DT, EMPTY_INPUT);
    await rt.voxelPump();
    const state = rt.voxelState()!;
    expect(state.objectiveBot!.ok).toBe(true);
    expect(state.settled).toBe(true);
    for (const def of FROST_OBJECTIVES) {
      expect(state.objectives!.progress[def.id]!.completedStep).not.toBeNull();
    }
    rt.dispose();
  }, 60_000);

  it('player input path: raycast mine/place advance objectives', async () => {
    const { rt, scene } = await loadManual(buildEmberIslesScene);
    const session = rt.voxel!;
    // Aim at the first authored crystal and mine via the HUD path.
    const sample = scene.settings['voxelSample'] as { authoredBlocks: Array<{ x: number; y: number; z: number }> };
    const cell = sample.authoredBlocks[0]!;
    session.setObserver({ x: cell.x + 0.5, y: cell.y + 2, z: cell.z - 1.5 });
    session.setLookToward(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5);
    expect(session.targetBlock()).toMatchObject({ x: cell.x, y: cell.y, z: cell.z, block: 7 });
    const err = await rt.voxelMineTarget();
    expect(err).toBeNull();
    expect(session.blockAt(cell.x, cell.y, cell.z)).toBe(0);
    expect(rt.voxelObjectives()!.progress['ember-mine-crystals']!.progress).toBe(1);

    // Keyboard path: interact press mines the targeted surface block.
    const obs = session.observer;
    session.setLookToward(obs.x, obs.y - 5, obs.z);
    const target = session.targetBlock()!;
    expect(target).not.toBeNull();
    rt.step(FIXED_DT, frame([], ['interact']));
    await rt.voxelPump();
    expect(session.blockAt(target.x, target.y, target.z)).toBe(0);

    // Place path: cameraToggle press places the selected block.
    const placeTarget = session.targetBlock()!;
    rt.step(FIXED_DT, frame([], ['cameraToggle']));
    await rt.voxelPump();
    expect(session.blockAt(
      placeTarget.x + placeTarget.nx, placeTarget.y + placeTarget.ny, placeTarget.z + placeTarget.nz,
    )).toBe(session.selectedBlock);
    expect(rt.voxelObjectives()!.progress['ember-place-blocks']!.progress).toBe(1);
    rt.dispose();
  }, 60_000);

  it('save/load preserves objective progress; tampered saves are refused', async () => {
    const { rt, scene } = await loadManual(buildEmberIslesScene);
    const session = rt.voxel!;
    const sample = scene.settings['voxelSample'] as { authoredBlocks: Array<{ x: number; y: number; z: number }> };
    session.queueMine(sample.authoredBlocks[0]!.x, sample.authoredBlocks[0]!.y, sample.authoredBlocks[0]!.z);
    rt.step(FIXED_DT, EMPTY_INPUT);
    await rt.voxelPump();
    expect(rt.voxelObjectives()!.progress['ember-mine-crystals']!.progress).toBe(1);
    const hashAtSave = session.worldHashNow();
    const objectivesAtSave = rt.voxelObjectives()!;

    const storage = new MemorySaveStorage();
    rt.save(storage);
    rt.dispose();

    const rt2 = new GameRuntime();
    await rt2.load(await buildEmberIslesScene().then((s) => {
      delete (s.settings as Record<string, unknown>)['autoBot'];
      return s;
    }));
    const loaded = rt2.loadSave(storage);
    expect(loaded).not.toBeNull();
    expect(rt2.voxel!.worldHashNow()).toBe(hashAtSave);
    expect(rt2.voxelObjectives()).toEqual(objectivesAtSave);

    // Finish the game on the restored runtime: settlement
    // fires once, from the restored progress.
    const s2 = rt2.voxel!;
    for (const cell of sample.authoredBlocks.slice(1)) s2.queueMine(cell.x, cell.y, cell.z);
    for (let i = 0; i < 5; i++) s2.queuePlace(Math.floor(s2.observer.x) + i, Math.floor(s2.observer.y) + 3, Math.floor(s2.observer.z) + 3, 4);
    rt2.step(FIXED_DT, EMPTY_INPUT);
    await rt2.voxelPump();
    const beacon = (scene.settings['voxelSample'] as { beacon: { x: number; y: number; z: number } }).beacon;
    s2.setObserver({ x: beacon.x + 0.5, y: beacon.y + 0.5, z: beacon.z + 0.5 });
    rt2.step(FIXED_DT, EMPTY_INPUT);
    await rt2.voxelPump();
    expect(rt2.voxelState()!.settled).toBe(true);
    expect(rt2.events.filter((e) => e.type === 'voxel' && e.kind === 'objectivesSettled')).toHaveLength(1);

    // A save taken after settlement restores settled without re-firing.
    const storage2 = new MemorySaveStorage();
    rt2.save(storage2);
    rt2.dispose();
    const rt3 = new GameRuntime();
    const scene3 = await buildEmberIslesScene();
    delete (scene3.settings as Record<string, unknown>)['autoBot'];
    await rt3.load(scene3);
    rt3.loadSave(storage2);
    expect(rt3.voxelState()!.settled).toBe(true);
    rt3.step(FIXED_DT, EMPTY_INPUT);
    await rt3.voxelPump();
    expect(rt3.events.filter((e) => e.type === 'voxel' && e.kind === 'objectivesSettled')).toHaveLength(0);
    rt3.dispose();

    // Tampered save: forged objective progress is refused.
    const raw = JSON.parse(storage.read('slot1')!) as { voxel: { objectives: { settled: boolean } } };
    raw.voxel.objectives.settled = true;
    const tampered = new MemorySaveStorage();
    tampered.write('slot1', JSON.stringify(raw));
    const rt4 = new GameRuntime();
    const scene4 = await buildEmberIslesScene();
    delete (scene4.settings as Record<string, unknown>)['autoBot'];
    await rt4.load(scene4);
    expect(() => rt4.loadSave(tampered)).toThrow(/voxel save load refused/);
    expect(rt4.voxelObjectives()!.progress['ember-mine-crystals']!.progress).toBe(0); // live state untouched
    rt4.dispose();
  }, 60_000);
});

describe('voxel raycast (U3)', () => {
  const WATER_DB: VoxelWorldDatabase = {
    seed: 7, generatorVersion: 1, baseHeight: 4, amplitude: 0, seaLevel: 8, biomeScale: 8,
    blocks: [
      { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
      { id: 1, name: 'grass', solid: true, color: '#5fae3f' },
      { id: 2, name: 'dirt', solid: true, color: '#8a5a33' },
      { id: 3, name: 'stone', solid: true, color: '#7d7d7d' },
      { id: 4, name: 'sand', solid: true, color: '#e3d18b' },
      { id: 5, name: 'water', solid: false, transparent: true, color: '#3366cc' },
    ],
  };

  async function waterSession(): Promise<VoxelSession> {
    const s0 = emptyScene('vox-ray', 'Vox Ray');
    const ex = new CommandExecutor({
      initialScene: s0, registry: builtinRegistry(), persistence: new MemoryPersistence(s0),
      initialGrants: { owner: ['scene.edit', 'scene.admin'] },
    });
    const r = await ex.submit({
      commandId: 'vox-ray-1', actor: 'owner', baseRevision: ex.currentRevision,
      type: 'voxel.setWorld', params: { database: WATER_DB },
    });
    if (r.status !== 'committed') throw new Error(`setWorld rejected: ${r.code} ${r.message}`);
    return new VoxelSession(ex.getState());
  }

  it('skips water and hits the first solid block; distance cap and determinism hold', async () => {
    const session = await waterSession();
    // Flat world: surface (lakebed) y=4 sand, water y=5..8, air above.
    expect(session.blockAt(0, 6, 0)).toBe(5);
    const hit = session.raycastFrom({ x: 0.5, y: 12.5, z: 0.5 }, { x: 0, y: -1, z: 0 }, 20);
    expect(hit).toMatchObject({ x: 0, y: 4, z: 0, block: 4, nx: 0, ny: 1, nz: 0 });
    // Distance cap: the lakebed is 7.5 away; cap 5 misses.
    expect(session.raycastFrom({ x: 0.5, y: 12.5, z: 0.5 }, { x: 0, y: -1, z: 0 }, 5)).toBeNull();
    // Determinism: identical inputs, identical hit.
    expect(session.raycastFrom({ x: 0.5, y: 12.5, z: 0.5 }, { x: 0, y: -1, z: 0 }, 20)).toEqual(hit);
    // Horizontal ray above the surface hits nothing.
    expect(session.raycastFrom({ x: 0.5, y: 12.5, z: 0.5 }, { x: 1, y: 0, z: 0 }, 20)).toBeNull();
    // Zero direction is a miss, not a crash.
    expect(session.raycastFrom({ x: 0.5, y: 12.5, z: 0.5 }, { x: 0, y: 0, z: 0 })).toBeNull();
  });
});
