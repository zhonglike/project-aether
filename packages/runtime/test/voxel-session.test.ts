// G6 voxel session tests (U2): streaming load/unload with
// hysteresis, load + mesh budget slicing (exhaustion defers,
// never destroys), edit commit + rejection records through
// voxel.sessionStep, cross-border mesh updates, streamed vs
// non-streamed reference mesh equality, snapshot/restore
// hash consistency (incl. double restore), derived-cache
// non-authority (VOX-10), deterministic autoBot + replay,
// and GameRuntime integration (scene recognition, render
// sync, autoBot='voxel' routing).
import { describe, expect, it } from 'vitest';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  worldHash, VOX_ERR,
  type SceneData, type VoxelWorldDatabase,
} from '@aether/engine-core';
import {
  VoxelSession, isVoxelScene, runVoxelAutoBot, defaultVoxelBotPlan,
  GameRuntime, FIXED_DT, EMPTY_INPUT,
  type InputFrame,
} from '../src/index.js';
import { buildChunkMesh, meshHash, expandUnitFaces } from '../src/voxel-mesh.js';

const BLOCKS = [
  { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
  { id: 1, name: 'grass', solid: true, color: '#5fae3f' },
  { id: 2, name: 'dirt', solid: true, color: '#8a5a33' },
  { id: 3, name: 'stone', solid: true, color: '#7d7d7d' },
  { id: 4, name: 'sand', solid: true, color: '#e3d18b' },
  { id: 5, name: 'water', solid: false, transparent: true, color: '#3366cc' },
  { id: 7, name: 'ore', solid: true, color: '#c9a227' },
  { id: 8, name: 'wood', solid: true, color: '#7a4a21' },
  { id: 10, name: 'glass', solid: true, transparent: true, color: '#cfe8ef' },
];

const DB: VoxelWorldDatabase = {
  seed: 7, generatorVersion: 1, baseHeight: 10, amplitude: 0, seaLevel: 5, biomeScale: 8,
  blocks: BLOCKS,
};

async function buildVoxelScene(settings?: Record<string, unknown>): Promise<SceneData> {
  const s0 = emptyScene('vox-session', 'Vox Session');
  const ex = new CommandExecutor({
    initialScene: s0, registry: builtinRegistry(), persistence: new MemoryPersistence(s0),
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  const r = await ex.submit({
    commandId: 'vox-scene-1', actor: 'owner', baseRevision: ex.currentRevision,
    type: 'voxel.setWorld', params: { database: DB },
  });
  if (r.status !== 'committed') throw new Error(`setWorld rejected: ${r.code} ${r.message}`);
  const scene = ex.getState();
  if (settings) scene.settings = { ...scene.settings, ...settings };
  return scene;
}

function frame(held: string[] = [], pressed: string[] = [], lookYaw = 0, lookPitch = 0): InputFrame {
  return { held: new Set(held as never[]), pressed: new Set(pressed as never[]), lookYaw, lookPitch };
}

async function settle(session: VoxelSession, steps: number): Promise<void> {
  for (let i = 0; i < steps; i++) await session.stepOnce();
}

describe('voxel session streaming (U2)', () => {
  it('loads the radius neighborhood nearest-first and unloads beyond radius + hysteresis', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, { loadRadius: 1, hysteresis: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000 });
    await session.stepOnce();
    expect(session.residentKeys).toHaveLength(27);
    expect(session.isResident('0,0,0')).toBe(true);
    expect(session.isResident('-1,-1,-1')).toBe(true);
    const view = session.voxelView();
    expect(view.stats.residentCount).toBe(27);
    expect(view.stats.meshedCount).toBe(27);

    // Move one chunk +x: cx=-1 is now at distance 2 = radius+hysteresis -> kept.
    session.setObserver({ x: 16.5, y: 11, z: 0.5 });
    await session.stepOnce();
    expect(session.isResident('-1,0,0')).toBe(true);
    expect(session.isResident('2,0,0')).toBe(true);
    expect(session.residentKeys).toHaveLength(36); // 4 x 3 x 3 (kept column + new column)

    // Move to chunk 3: cx=-1 at distance 4 > 2 -> unloaded; cx=0 at 3 > 2 -> unloaded.
    session.setObserver({ x: 48.5, y: 11, z: 0.5 });
    await session.stepOnce();
    expect(session.isResident('-1,0,0')).toBe(false);
    expect(session.isResident('0,0,0')).toBe(false);
    expect(session.isResident('1,0,0')).toBe(true); // distance 2, kept by hysteresis
    expect(session.isResident('3,0,0')).toBe(true);
    const unloads = session.events.filter((e) => e.kind === 'chunkUnloaded');
    expect(unloads.length).toBeGreaterThan(0);
  }, 30_000);

  it('loadPerStep slices loads across steps with deferred accounting', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, { loadRadius: 1, loadPerStep: 5, meshBudgetMsPerStep: 60_000 });
    const r1 = await session.stepOnce();
    expect(r1.loaded).toBe(5);
    expect(r1.deferred).toBe(22);
    expect(r1.resident).toBe(5);
    await settle(session, 5);
    expect(session.residentKeys).toHaveLength(27);
    expect(session.lastStepReport!.deferred).toBe(0);
  });

  it('budget exhaustion defers meshing but preserves resident chunks and edits still commit (VOX-06)', async () => {
    const scene = await buildVoxelScene();
    // Zero mesh budget: loads proceed, nothing meshes, edits commit.
    const starved = new VoxelSession(scene, { loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 0 });
    await starved.stepOnce();
    expect(starved.residentKeys).toHaveLength(27);
    expect(starved.voxelView().stats.meshedCount).toBe(0);
    expect(starved.meshOf('0,0,0')).toBeNull();
    const hashBefore = starved.worldHashNow();
    starved.queueMine(0, 10, 0);
    const report = await starved.stepOnce();
    expect(report.appliedEdits).toBe(1);
    expect(starved.worldHashNow()).not.toBe(hashBefore);
    expect(starved.blockAt(0, 10, 0)).toBe(0);

    // Fake-clock exhaustion after meshes exist: stale chunks keep
    // their previous mesh (never destroyed), versions frozen.
    let t = 0;
    let jump = 0;
    const session = new VoxelSession(scene, {
      loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 8,
      now: () => { t += jump; return t; },
    });
    await session.stepOnce();
    const meshBefore = session.meshOf('0,0,0')!;
    expect(meshBefore).not.toBeNull();
    const hashMeshed = meshHash(meshBefore);
    jump = 100; // every clock read now blows the 8ms budget
    session.queueMine(0, 10, 0);
    const r2 = await session.stepOnce();
    expect(r2.appliedEdits).toBe(1);
    expect(r2.meshed).toBe(0);
    expect(session.meshOf('0,0,0')).toBe(meshBefore); // same derived mesh, untouched
    expect(meshHash(session.meshOf('0,0,0')!)).toBe(hashMeshed);
    expect(session.voxelView().residentChunks.find((c) => c.key === '0,0,0')!.meshStale).toBe(true);
    // Budget restored: the stale chunk remeshes and reflects the edit.
    jump = 0;
    await session.stepOnce();
    expect(session.voxelView().residentChunks.find((c) => c.key === '0,0,0')!.meshStale).toBe(false);
    expect(meshHash(session.meshOf('0,0,0')!)).not.toBe(hashMeshed);
  }, 30_000);

  it('maxResidentChunks cap defers loads instead of evicting resident chunks', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, {
      loadRadius: 2, loadPerStep: 64, maxResidentChunks: 10, meshBudgetMsPerStep: 60_000,
    });
    const r = await session.stepOnce();
    expect(r.resident).toBe(10);
    expect(r.deferred).toBe(125 - 10);
    expect(session.isResident('0,0,0')).toBe(true); // nearest-first
    const r2 = await session.stepOnce();
    expect(r2.loaded).toBe(0);
    expect(r2.resident).toBe(10);
  });
});

describe('voxel session edits (U2)', () => {
  it('mine/place intents commit through voxel.sessionStep with rejection records', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, { loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000 });
    await session.stepOnce();
    const hash0 = session.worldHashNow();

    const mineId = session.queueMine(0, 10, 0);
    const badMineId = session.queueMine(0, 20, 0);
    const placeId = session.queuePlace(0, 11, 0, 8);
    const occupiedId = session.queuePlace(1, 10, 0, 8);
    const report = await session.stepOnce();
    expect(report.appliedEdits).toBe(2);
    expect(report.rejectedEdits).toBe(2);
    expect(session.blockAt(0, 10, 0)).toBe(0);
    expect(session.blockAt(0, 11, 0)).toBe(8);
    expect(session.worldHashNow()).not.toBe(hash0);

    const rej = session.rejections.filter((r) => r.command === 'voxel.sessionStep');
    expect(rej.map((r) => [r.editId, r.code])).toEqual([
      [badMineId, VOX_ERR.NOTHING_TO_MINE],
      [occupiedId, VOX_ERR.CELL_OCCUPIED],
    ]);
    const kinds = session.events.map((e) => e.kind);
    expect(kinds).toContain('blockMined');
    expect(kinds).toContain('blockPlaced');
    expect(kinds).toContain('editRejected');
    expect(session.events.find((e) => e.editId === mineId)!.kind).toBe('blockMined');
    expect(session.events.find((e) => e.editId === placeId)!.kind).toBe('blockPlaced');
    // No hash-mismatch internal errors.
    expect(session.rejections.some((r) => r.code === 'VOX_HASH_MISMATCH')).toBe(false);
  }, 30_000);

  it('cross-border edit updates both chunks meshes (VOX-04 data side)', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, { loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000 });
    await session.stepOnce();
    session.queuePlace(15, 11, 0, 3);
    await session.stepOnce();
    expect(expandUnitFaces(session.meshOf('0,0,0')!)).toContain('+x,15,11,0,3');

    session.queuePlace(16, 11, 0, 3);
    await session.stepOnce();
    // Both sides reflect the border edit in the same step's remesh.
    expect(expandUnitFaces(session.meshOf('0,0,0')!)).not.toContain('+x,15,11,0,3');
    expect(expandUnitFaces(session.meshOf('1,0,0')!)).not.toContain('-x,16,11,0,3');
    expect(session.blockAt(15, 11, 0)).toBe(3);
    expect(session.blockAt(16, 11, 0)).toBe(3);
  }, 30_000);

  it('streamed meshes equal the non-streamed reference for every resident chunk', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, { loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000 });
    await session.stepOnce();
    session.queuePlace(3, 12, -4, 10);
    session.queueMine(-2, 10, 3);
    session.queuePlace(17, 11, 17, 7);
    await session.stepOnce();
    const world = session.world();
    for (const key of session.residentKeys) {
      const [cx, cy, cz] = key.split(',').map(Number) as [number, number, number];
      const reference = buildChunkMesh(world, cx, cy, cz, session.atlas);
      const streamed = session.meshOf(key)!;
      expect(meshHash(streamed)).toBe(meshHash(reference));
      expect(expandUnitFaces(streamed)).toEqual(expandUnitFaces(reference));
    }
  }, 30_000);

  it('unload/reload of an edited chunk is byte-identical; unedited chunks regenerate (VOX-05)', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, { loadRadius: 1, hysteresis: 0, loadPerStep: 64, meshBudgetMsPerStep: 60_000 });
    await session.stepOnce();
    session.queuePlace(2, 11, 2, 7);
    await session.stepOnce();
    const editedHash = session.worldHashNow();
    const meshBefore = meshHash(session.meshOf('0,0,0')!);

    session.setObserver({ x: 200.5, y: 11, z: 200.5 });
    await session.stepOnce();
    expect(session.isResident('0,0,0')).toBe(false);
    expect(session.worldHashNow()).toBe(editedHash); // unload never touches authority

    session.setObserver({ x: 0.5, y: 11, z: 0.5 });
    await session.stepOnce();
    expect(session.isResident('0,0,0')).toBe(true);
    expect(session.blockAt(2, 11, 2)).toBe(7);
    expect(meshHash(session.meshOf('0,0,0')!)).toBe(meshBefore);
  }, 30_000);

  it('derived caches never become authority: hash ignores resident set and cache eviction (VOX-10)', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, {
      loadRadius: 1, hysteresis: 0, loadPerStep: 64, meshBudgetMsPerStep: 60_000, maxDecodedChunks: 4,
    });
    const hashFresh = session.worldHashNow();
    await session.stepOnce();
    expect(session.worldHashNow()).toBe(hashFresh); // streaming alone changes nothing authoritative
    session.setObserver({ x: 200.5, y: 11, z: 200.5 });
    await session.stepOnce();
    expect(session.worldHashNow()).toBe(hashFresh);
    // Non-resident decoded entries are evicted to the cap; reads still derive correctly.
    expect(session.voxelView().stats.decodedCached).toBeLessThanOrEqual(session.residentKeys.length + 4);
    expect(session.blockAt(0, 10, 0)).toBe(1);
    expect(session.worldHashNow()).toBe(hashFresh);
    expect(worldHash(session.world())).toBe(hashFresh);
  }, 30_000);
});

describe('voxel session snapshot/restore + replay (U2)', () => {
  it('restore reproduces worldHash and identical future hashes; double restore agrees', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, { loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000 });
    await settle(session, 2);
    session.queueMine(0, 10, 0);
    await session.stepOnce();
    const snap = session.snapshot();
    expect(snap.worldHash).toBe(session.worldHashNow());

    const runFuture = async (): Promise<string[]> => {
      const hashes: string[] = [];
      session.queuePlace(1, 11, 1, 8);
      hashes.push((await session.stepOnce(frame(['moveForward']))).worldHash);
      session.queueMine(2, 10, 2);
      hashes.push((await session.stepOnce(frame([], [], 0.3))).worldHash);
      session.queuePlace(3, 11, 3, 3);
      hashes.push((await session.stepOnce()).worldHash);
      return hashes;
    };
    const futureA = await runFuture();

    expect(session.restore(snap)).toBeNull();
    expect(session.worldHashNow()).toBe(snap.worldHash);
    const futureB = await runFuture();
    expect(futureB).toEqual(futureA);

    expect(session.restore(snap)).toBeNull();
    const futureC = await runFuture();
    expect(futureC).toEqual(futureA);
  }, 30_000);

  it('tampered snapshots are refused by name with live state untouched', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, { loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000 });
    await session.stepOnce();
    session.queueMine(0, 10, 0);
    await session.stepOnce();
    const snap = session.snapshot();
    const liveHash = session.worldHashNow();

    const tampered = structuredClone(snap);
    tampered.world.chunks['0,0,0']!.palette = [0, 3];
    expect(session.restore(tampered)).toContain('VOX_SNAPSHOT_TAMPERED');
    expect(session.worldHashNow()).toBe(liveHash);

    const forged = structuredClone(snap);
    forged.world.chunks['0,0,0']!.checksum = 'f'.repeat(64);
    // Re-sign the payload so only the world validation can catch it.
    const { hash: _drop, ...payload } = forged;
    const { sha256Hex, canonicalStringify } = await import('@aether/engine-core');
    forged.hash = sha256Hex(canonicalStringify(payload));
    forged.worldHash = worldHash(forged.world);
    const { hash: _drop2, ...payload2 } = forged;
    forged.hash = sha256Hex(canonicalStringify(payload2));
    expect(session.restore(forged)).toContain('VOX_SNAPSHOT_INVALID');
    expect(session.restore(forged)).toContain(VOX_ERR.CHECKSUM_MISMATCH);
    expect(session.worldHashNow()).toBe(liveHash);
  });

  it('input-log replay reproduces the terminal worldHash', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, { loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000 });
    await session.stepOnce(frame(['moveForward'], [], 0.2));
    session.queueMine(1, 10, 0);
    await session.stepOnce(frame([], ['interact']));
    session.queuePlace(2, 11, 2, 8);
    await session.stepOnce(frame(['moveRight'], [], -0.1, 0.05));
    await session.stepOnce();
    const expected = session.worldHashNow();
    const { worldHash: replayed } = await VoxelSession.replay(scene, session.inputLog, {
      loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000,
    });
    expect(replayed).toBe(expected);
  }, 30_000);
});

describe('voxel autoBot (U2)', () => {
  it('completes a mine/place plan deterministically (two runs, same hash)', async () => {
    const scene = await buildVoxelScene();
    const plan = {
      targets: [
        { x: 2, y: 10, z: 0, action: 'mine' as const },
        { x: 0, y: 11, z: 2, action: 'place' as const, block: 8 },
        { x: 1, y: 11, z: 2, action: 'place' as const, block: 8 },
        { x: 2, y: 11, z: 2, action: 'place' as const, block: 8 },
        { x: -2, y: 10, z: 0, action: 'mine' as const },
      ],
    };
    const run = async (): Promise<{ hash: string; steps: number }> => {
      const session = new VoxelSession(scene, { loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000 });
      const result = await runVoxelAutoBot(session, plan);
      expect(result.ok).toBe(true);
      expect(result.mined).toBe(2);
      expect(result.placed).toBe(3);
      expect(session.blockAt(2, 10, 0)).toBe(0);
      expect(session.blockAt(1, 11, 2)).toBe(8);
      return { hash: result.worldHash, steps: result.steps };
    };
    const a = await run();
    const b = await run();
    expect(b).toEqual(a);
  }, 30_000);

  it('defaultVoxelBotPlan completes on the flat world (ore scan + build row)', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, { loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000 });
    await session.stepOnce();
    const plan = defaultVoxelBotPlan(session);
    expect(plan.targets.length).toBeGreaterThanOrEqual(4);
    const result = await runVoxelAutoBot(session, plan);
    expect(result.ok).toBe(true);
    expect(result.placed).toBe(3);
    expect(result.mined).toBe(2);
  }, 30_000);

  it('bot fails honestly on an impossible target', async () => {
    const scene = await buildVoxelScene();
    const session = new VoxelSession(scene, { loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000 });
    const result = await runVoxelAutoBot(session, {
      targets: [{ x: 0, y: 30, z: 0, action: 'mine' }],
    }, 600);
    expect(result.ok).toBe(false);
    expect(result.message).toContain(VOX_ERR.NOTHING_TO_MINE);
  });
});

describe('voxel GameRuntime integration (U2)', () => {
  it('recognizes voxel scenes, streams into the render scene, and mines via the runtime API', async () => {
    const scene = await buildVoxelScene();
    expect(isVoxelScene(scene)).toBe(true);
    expect(isVoxelScene(emptyScene('plain', 'Plain'))).toBe(false);
    expect(() => new VoxelSession(emptyScene('plain', 'Plain'))).toThrow(VOX_ERR.NOT_INITIALIZED);

    // Duplicate VoxelWorld anchors: the constructor refusal must carry
    // the named VOX_DUPLICATE_WORLD code (regression: the anchor
    // catch used to rethrow message-only, dropping the code — found
    // by the G6 U4 VOX-09 E2E).
    const dup = structuredClone(scene);
    const anchorId = Object.values(dup.entities).find((e) => e.components['VoxelWorld'])!.id;
    dup.entities['dup-world'] = structuredClone(dup.entities[anchorId]!);
    dup.entities['dup-world']!.id = 'dup-world';
    expect(isVoxelScene(dup)).toBe(false);
    expect(() => new VoxelSession(dup)).toThrow(VOX_ERR.DUPLICATE_WORLD);

    const rt = new GameRuntime();
    await rt.load(scene);
    expect(rt.voxel).not.toBeNull();
    expect(rt.phase).toBe('running');
    for (let i = 0; i < 5; i++) rt.step(FIXED_DT, EMPTY_INPUT);
    await rt.voxelPump();
    const chunkEntities = Object.keys(rt.renderScene!.entities).filter((id) => id.startsWith('__voxel-chunk-'));
    expect(chunkEntities.length).toBeGreaterThan(0);
    const atlasSetting = rt.renderScene!.settings['voxelAtlas'] as { hash: string } | undefined;
    expect(atlasSetting?.hash).toBe(rt.voxel!.atlas.hash);
    const chunkComp = rt.renderScene!.entities[chunkEntities[0]!]!.components['VoxelChunkMesh'] as { version: number; positions: number[] };
    expect(chunkComp.positions.length).toBeGreaterThan(0);

    const state = rt.voxelState()!;
    expect(state.residentCount).toBeGreaterThan(0);
    expect(state.worldHash).toBe(rt.voxel!.worldHashNow());

    rt.voxel!.setLookToward(0.5, 10.5, -3.5);
    expect(rt.voxelView()!.target).not.toBeNull();
    const err = await rt.voxelMineTarget();
    expect(err).toBeNull();
    expect(rt.voxel!.blockAt(0, 10, -3)).toBe(0);
    expect(rt.events.some((e) => e.type === 'voxel' && e.kind === 'blockMined')).toBe(true);

    const placeErr = await rt.voxelPlaceTarget(8);
    expect(placeErr).toBeNull();
    rt.dispose();
  });

  it('scene switch away from voxel clears the session (no stale driver)', async () => {
    const scene = await buildVoxelScene();
    const rt = new GameRuntime();
    await rt.load(scene);
    expect(rt.voxel).not.toBeNull();
    rt.step(FIXED_DT, EMPTY_INPUT);
    await rt.voxelPump();

    await rt.load(emptyScene('plain-after-voxel', 'Plain After Voxel'));
    expect(rt.voxel).toBeNull();
    expect(rt.voxelState()).toBeNull();
    expect(rt.voxelView()).toBeNull();
    expect(Object.keys(rt.renderScene!.entities).some((id) => id.startsWith('__voxel-'))).toBe(false);
    rt.dispose();
  }, 30_000);

  it('settings.autoBot=voxel routes stepping to the deterministic bot', async () => {
    const scene = await buildVoxelScene({
      autoBot: 'voxel',
      voxel: { loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000 },
    });
    const rt = new GameRuntime();
    await rt.load(scene);
    for (let i = 0; i < 10; i++) rt.step(FIXED_DT, EMPTY_INPUT);
    await rt.voxelPump();
    const state = rt.voxelState()!;
    expect(state.bot).not.toBeNull();
    expect(state.bot!.ok).toBe(true);
    expect(state.bot!.placed).toBe(3);
    expect(state.bot!.mined).toBe(2);
    rt.dispose();
  }, 30_000);
});
