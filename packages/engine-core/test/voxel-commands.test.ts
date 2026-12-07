// G6 voxel M0 command tests (U2): command registration +
// permission gates (setWorld scene.admin, edits scene.edit),
// setWorld lifecycle (anchor creation, VOX_WORLD_ACTIVE guard,
// reset), setBlock/setBlocks/clearChunkEdits through the
// pipeline with named zero-change rejections, sessionStep
// per-item validation + rejection records + editId
// exactly-once, undo/redo + WAL replay, and forged scene-load
// rejection. Style mirrors rts-commands.test.ts.
import { describe, expect, it } from 'vitest';
import {
  CommandExecutor, CommandRegistry, MemoryPersistence, builtinRegistry, emptyScene,
  validateSceneData, serializeScene,
  voxelAnchorOfScene, validateVoxelWorld, worldHash, getBlock, generateBlockAt,
  hasChunkEdits, applyVoxelSessionStep, VOX_ERR, MAX_WORLD_COORD,
  type SceneData, type CommandEnvelope, type VoxelWorldDatabase, type VoxelWorld,
} from '../src/index.js';

const BLOCKS = [
  { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
  { id: 1, name: 'grass', solid: true, color: '#5fae3f' },
  { id: 2, name: 'dirt', solid: true, color: '#8a5a33' },
  { id: 3, name: 'stone', solid: true, color: '#7d7d7d' },
  { id: 4, name: 'sand', solid: true, color: '#e3d18b' },
  { id: 5, name: 'water', solid: false, transparent: true, color: '#3366cc' },
  { id: 7, name: 'ore', solid: true, color: '#c9a227' },
  { id: 8, name: 'wood', solid: true, color: '#7a4a21' },
];

// Flat world: surface y=10 (grass) everywhere, sea level 5.
const DB: VoxelWorldDatabase = {
  seed: 7, generatorVersion: 1, baseHeight: 10, amplitude: 0, seaLevel: 5, biomeScale: 8,
  blocks: BLOCKS,
};
const DB2: VoxelWorldDatabase = { ...DB, seed: 99, baseHeight: 12 };

function makeExecutor(
  scene: SceneData,
  grants: Record<string, string[]> = { owner: ['scene.edit', 'scene.admin'], player: ['scene.edit'] },
): CommandExecutor {
  return new CommandExecutor({
    initialScene: structuredClone(scene), registry: builtinRegistry(),
    persistence: new MemoryPersistence(scene), initialGrants: grants,
  });
}

let cmdSeq = 0;
async function submit(ex: CommandExecutor, type: string, params: Record<string, unknown>, actor = 'owner') {
  const env: CommandEnvelope = {
    commandId: `vox-test-${++cmdSeq}`, actor,
    baseRevision: ex.currentRevision, type, params,
  };
  return ex.submit(env);
}

function worldOf(ex: CommandExecutor): VoxelWorld {
  const anchor = voxelAnchorOfScene(ex.getState());
  if (!anchor?.component.world) throw new Error('no voxel world in executor state');
  return anchor.component.world;
}

async function seededExecutor(): Promise<CommandExecutor> {
  const ex = makeExecutor(emptyScene('vox-cmd', 'Vox Cmd'));
  expect((await submit(ex, 'voxel.setWorld', { database: DB })).status).toBe('committed');
  return ex;
}

describe('voxel.* M0 commands (U2)', () => {
  it('registers every voxel.* command type with the planned capabilities', () => {
    const registry = new CommandRegistry();
    const types = registry.types();
    for (const t of ['voxel.setWorld', 'voxel.setBlock', 'voxel.setBlocks', 'voxel.clearChunkEdits', 'voxel.sessionStep']) {
      expect(types).toContain(t);
    }
    expect(registry.get('voxel.setWorld')!.capability).toBe('scene.admin');
    for (const t of ['voxel.setBlock', 'voxel.setBlocks', 'voxel.clearChunkEdits', 'voxel.sessionStep']) {
      expect(registry.get(t)!.capability).toBe('scene.edit');
    }
  });

  it('permission gates: setWorld needs scene.admin, edits need scene.edit, state untouched on denial', async () => {
    const ex = makeExecutor(emptyScene('vox-perm', 'Vox Perm'));
    const before = ex.getStateHash();
    let r = await submit(ex, 'voxel.setWorld', { database: DB }, 'player');
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.code).toBe('PERMISSION_DENIED');
    expect(ex.getStateHash()).toBe(before);

    expect((await submit(ex, 'voxel.setWorld', { database: DB }, 'owner')).status).toBe('committed');
    const afterWorld = ex.getStateHash();
    r = await submit(ex, 'voxel.setBlock', { x: 0, y: 11, z: 0, block: 8 }, 'nobody');
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.code).toBe('PERMISSION_DENIED');
    expect(ex.getStateHash()).toBe(afterWorld);
    // The scene.edit actor can edit but still cannot reset the world.
    expect((await submit(ex, 'voxel.setBlock', { x: 0, y: 11, z: 0, block: 8 }, 'player')).status).toBe('committed');
    r = await submit(ex, 'voxel.setWorld', { database: DB2, reset: true }, 'player');
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.code).toBe('PERMISSION_DENIED');
  });

  it('setWorld creates the VoxelWorld anchor; invalid databases rejected by name with zero change', async () => {
    const ex = makeExecutor(emptyScene('vox-setworld', 'Vox SetWorld'));
    const before = ex.getStateHash();
    const badDb = structuredClone(DB);
    badDb.seed = Number.NaN;
    let r = await submit(ex, 'voxel.setWorld', { database: badDb });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(VOX_ERR.INVALID_DATABASE);
    expect(ex.getStateHash()).toBe(before);

    const noAir = structuredClone(DB);
    noAir.blocks = noAir.blocks.filter((b) => b.id !== 0);
    r = await submit(ex, 'voxel.setWorld', { database: noAir });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(VOX_ERR.INVALID_DATABASE);
    expect(ex.getStateHash()).toBe(before);

    // Editing before setWorld is a named NOT_INITIALIZED rejection.
    r = await submit(ex, 'voxel.setBlock', { x: 0, y: 10, z: 0, block: 3 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(VOX_ERR.NOT_INITIALIZED);

    expect((await submit(ex, 'voxel.setWorld', { database: DB })).status).toBe('committed');
    const anchor = voxelAnchorOfScene(ex.getState())!;
    expect(anchor.entityId).toBe('voxel-world');
    expect(anchor.component.world!.database).toEqual(DB);
    expect(anchor.component.world!.chunks).toEqual({});
    expect(validateVoxelWorld(anchor.component.world)).toEqual([]);
    expect(ex.getState().entities['voxel-world']!.components['Transform']).toBeDefined();
    expect(() => validateSceneData(JSON.parse(serializeScene(ex.getState())) as unknown)).not.toThrow();
  });

  it('setBlock commits through M0; undo/redo and WAL replay reproduce the world exactly', async () => {
    const ex = await seededExecutor();
    const freshHash = worldHash(worldOf(ex));
    expect(getBlock(worldOf(ex), 0, 10, 0)).toBe(1); // generated grass surface
    expect((await submit(ex, 'voxel.setBlock', { x: 0, y: 11, z: 0, block: 8 })).status).toBe('committed');
    expect(getBlock(worldOf(ex), 0, 11, 0)).toBe(8);
    expect(hasChunkEdits(worldOf(ex), 0, 0, 0)).toBe(true);
    const editedHash = worldHash(worldOf(ex));
    expect(editedHash).not.toBe(freshHash);

    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    expect(worldHash(worldOf(ex))).toBe(freshHash);
    expect(getBlock(worldOf(ex), 0, 11, 0)).toBe(0);
    const rd = await ex.redo('owner');
    expect(rd.status).toBe('committed');
    expect(worldHash(worldOf(ex))).toBe(editedHash);

    const script: Array<[string, Record<string, unknown>]> = [
      ['voxel.setWorld', { database: DB }],
      ['voxel.setBlock', { x: 0, y: 11, z: 0, block: 8 }],
      ['voxel.setBlocks', { edits: [{ x: 1, y: 11, z: 0, block: 8 }, { x: 2, y: 11, z: 0, block: 3 }, { x: -3, y: 9, z: -3, block: 7 }] }],
      ['voxel.sessionStep', { step: 1, edits: [{ editId: 'e1', kind: 'mine', x: 0, y: 10, z: 0 }] }],
      ['voxel.clearChunkEdits', { cx: -1, cy: 0, cz: -1 }],
    ];
    const run = async (): Promise<{ state: string; world: string }> => {
      const e2 = makeExecutor(emptyScene('vox-wal', 'Vox WAL'));
      for (const [type, params] of script) {
        expect((await submit(e2, type, params)).status).toBe('committed');
      }
      return { state: e2.getStateHash(), world: worldHash(worldOf(e2)) };
    };
    const a = await run();
    const b = await run();
    expect(b).toEqual(a);
  });

  it('setBlock rejections are named and leave zero state change', async () => {
    const ex = await seededExecutor();
    const before = ex.getStateHash();
    let r = await submit(ex, 'voxel.setBlock', { x: 0, y: 11, z: 0, block: 999 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(VOX_ERR.BLOCK_NOT_IN_PALETTE);
    r = await submit(ex, 'voxel.setBlock', { x: MAX_WORLD_COORD + 16, y: 0, z: 0, block: 3 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(VOX_ERR.COORDINATE_OUT_OF_RANGE);
    r = await submit(ex, 'voxel.setBlock', { x: 0.5, y: 0, z: 0, block: 3 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(VOX_ERR.INVALID_ARGUMENT);
    expect(ex.getStateHash()).toBe(before);
    expect(worldOf(ex).chunks).toEqual({});
  });

  it('setBlocks is atomic: one bad edit rejects the batch, duplicates rejected by name', async () => {
    const ex = await seededExecutor();
    const before = ex.getStateHash();
    let r = await submit(ex, 'voxel.setBlocks', {
      edits: [{ x: 0, y: 11, z: 0, block: 8 }, { x: 1, y: 11, z: 0, block: 999 }],
    });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(VOX_ERR.BLOCK_NOT_IN_PALETTE);
    expect(ex.getStateHash()).toBe(before);
    expect(getBlock(worldOf(ex), 0, 11, 0)).toBe(0);

    r = await submit(ex, 'voxel.setBlocks', {
      edits: [{ x: 0, y: 11, z: 0, block: 8 }, { x: 0, y: 11, z: 0, block: 3 }],
    });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(VOX_ERR.DUPLICATE_COORDINATE);
    expect(ex.getStateHash()).toBe(before);

    expect((await submit(ex, 'voxel.setBlocks', {
      edits: [{ x: 0, y: 11, z: 0, block: 8 }, { x: 17, y: 11, z: 0, block: 3 }],
    })).status).toBe('committed');
    expect(Object.keys(worldOf(ex).chunks).sort()).toEqual(['0,0,0', '1,0,0']);
  });

  it('clearChunkEdits reverts a chunk to seed generation; clearing an unedited chunk is a committed no-op', async () => {
    const ex = await seededExecutor();
    const freshHash = worldHash(worldOf(ex));
    await submit(ex, 'voxel.setBlock', { x: 3, y: 10, z: 3, block: 7 });
    expect(getBlock(worldOf(ex), 3, 10, 3)).toBe(7);
    expect((await submit(ex, 'voxel.clearChunkEdits', { cx: 0, cy: 0, cz: 0 })).status).toBe('committed');
    expect(getBlock(worldOf(ex), 3, 10, 3)).toBe(generateBlockAt(DB, 3, 10, 3));
    expect(hasChunkEdits(worldOf(ex), 0, 0, 0)).toBe(false);
    expect(worldHash(worldOf(ex))).toBe(freshHash);
    expect((await submit(ex, 'voxel.clearChunkEdits', { cx: 5, cy: 0, cz: 5 })).status).toBe('committed');
    const r = await submit(ex, 'voxel.clearChunkEdits', { cx: 2_000_000, cy: 0, cz: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(VOX_ERR.COORDINATE_OUT_OF_RANGE);
  });

  it('setWorld guards edited worlds: fingerprint change needs reset (VOX_WORLD_ACTIVE), same fingerprint keeps edits', async () => {
    const ex = await seededExecutor();
    await submit(ex, 'voxel.setBlock', { x: 0, y: 11, z: 0, block: 8 });
    const before = ex.getStateHash();
    let r = await submit(ex, 'voxel.setWorld', { database: DB2 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(VOX_ERR.WORLD_ACTIVE);
    expect(ex.getStateHash()).toBe(before);
    expect(getBlock(worldOf(ex), 0, 11, 0)).toBe(8);

    // Same fingerprint (block array reordered): edits survive.
    const reordered: VoxelWorldDatabase = { ...DB, blocks: [...BLOCKS].reverse() };
    expect((await submit(ex, 'voxel.setWorld', { database: reordered })).status).toBe('committed');
    expect(getBlock(worldOf(ex), 0, 11, 0)).toBe(8);
    expect(hasChunkEdits(worldOf(ex), 0, 0, 0)).toBe(true);

    // Explicit reset clears records and the session ledger.
    await submit(ex, 'voxel.sessionStep', { step: 3, edits: [{ editId: 'keep-me-not', kind: 'mine', x: 1, y: 10, z: 0 }] });
    expect(worldOf(ex).appliedEdits).toEqual({ 'keep-me-not': 3 });
    expect((await submit(ex, 'voxel.setWorld', { database: DB2, reset: true })).status).toBe('committed');
    const w = worldOf(ex);
    expect(w.chunks).toEqual({});
    expect(w.appliedEdits).toBeUndefined();
    expect(w.lastSessionStep).toBeUndefined();
    expect(getBlock(w, 0, 12, 0)).toBe(generateBlockAt(DB2, 0, 12, 0));
  });

  it('sessionStep validates per item, records rejections, and matches the pure core outcome', async () => {
    const ex = await seededExecutor();
    const preWorld = structuredClone(worldOf(ex));
    const edits = [
      { editId: 'm1', kind: 'mine', x: 0, y: 10, z: 0 },
      { editId: 'p1', kind: 'place', x: 0, y: 11, z: 0, block: 8 },
      { editId: 'm2', kind: 'mine', x: 5, y: 20, z: 5 },
      { editId: 'p2', kind: 'place', x: 1, y: 10, z: 0, block: 8 },
      { editId: 'p3', kind: 'place', x: 2, y: 11, z: 0, block: 999 },
      { editId: 'm1', kind: 'mine', x: 3, y: 10, z: 3 },
    ];
    const core = applyVoxelSessionStep(preWorld, { step: 1, edits: structuredClone(edits) as never });
    expect(core.ok).toBe(true);
    if (!core.ok) throw new Error('core session step failed');
    expect(core.value.applied).toEqual(['m1', 'p1']);
    expect(core.value.duplicates).toEqual(['m1']);
    expect(core.value.rejections.map((r) => r.code)).toEqual([
      VOX_ERR.NOTHING_TO_MINE, VOX_ERR.CELL_OCCUPIED, VOX_ERR.BLOCK_NOT_IN_PALETTE,
    ]);
    expect(core.value.rejections.map((r) => r.editId)).toEqual(['m2', 'p2', 'p3']);

    expect((await submit(ex, 'voxel.sessionStep', { step: 1, edits }, 'player')).status).toBe('committed');
    const w = worldOf(ex);
    expect(worldHash(w)).toBe(worldHash(core.value.world));
    expect(getBlock(w, 0, 10, 0)).toBe(0);
    expect(getBlock(w, 0, 11, 0)).toBe(8);
    expect(getBlock(w, 1, 10, 0)).toBe(1);
    expect(w.appliedEdits).toEqual({ m1: 1, p1: 1 });
    expect(w.lastSessionStep).toBe(1);
  });

  it('sessionStep exactly-once: a receipted editId never re-applies; stale steps rejected wholesale', async () => {
    const ex = await seededExecutor();
    await submit(ex, 'voxel.sessionStep', { step: 1, edits: [{ editId: 'm1', kind: 'mine', x: 0, y: 10, z: 0 }] }, 'player');
    expect(getBlock(worldOf(ex), 0, 10, 0)).toBe(0);
    // Editor puts stone back; resubmitting editId m1 must not mine it again.
    await submit(ex, 'voxel.setBlock', { x: 0, y: 10, z: 0, block: 3 });
    expect((await submit(ex, 'voxel.sessionStep', { step: 2, edits: [{ editId: 'm1', kind: 'mine', x: 0, y: 10, z: 0 }] }, 'player')).status).toBe('committed');
    expect(getBlock(worldOf(ex), 0, 10, 0)).toBe(3);
    // A fresh editId mines it.
    await submit(ex, 'voxel.sessionStep', { step: 3, edits: [{ editId: 'm2', kind: 'mine', x: 0, y: 10, z: 0 }] }, 'player');
    expect(getBlock(worldOf(ex), 0, 10, 0)).toBe(0);

    const before = ex.getStateHash();
    const r = await submit(ex, 'voxel.sessionStep', { step: 2, edits: [{ editId: 'm3', kind: 'mine', x: 1, y: 10, z: 0 }] }, 'player');
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(VOX_ERR.STALE_STEP);
    expect(ex.getStateHash()).toBe(before);
  });

  it('anchor resolution: named entityId works; duplicate anchors rejected by name at the command layer', async () => {
    const ex = makeExecutor(emptyScene('vox-anchor', 'Vox Anchor'));
    expect((await submit(ex, 'voxel.setWorld', { database: DB, entityId: 'world-a' })).status).toBe('committed');
    expect(voxelAnchorOfScene(ex.getState())!.entityId).toBe('world-a');
    expect((await submit(ex, 'voxel.setBlock', { x: 0, y: 11, z: 0, block: 8, entityId: 'world-a' })).status).toBe('committed');

    await submit(ex, 'entity.create', { entityId: 'world-b', name: 'Second World' });
    await submit(ex, 'component.set', { entityId: 'world-b', componentType: 'VoxelWorld', fields: { world: null, enabled: true } });
    const r = await submit(ex, 'voxel.setBlock', { x: 1, y: 11, z: 0, block: 8 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(VOX_ERR.DUPLICATE_WORLD);
    // Naming the anchor disambiguates.
    expect((await submit(ex, 'voxel.setBlock', { x: 1, y: 11, z: 0, block: 8, entityId: 'world-a' })).status).toBe('committed');
  });

  it('scene load deep-validates voxel state (forged records / duplicate anchor refused, fail-closed)', async () => {
    const ex = await seededExecutor();
    await submit(ex, 'voxel.setBlock', { x: 0, y: 11, z: 0, block: 8 });
    await submit(ex, 'voxel.sessionStep', { step: 1, edits: [{ editId: 'e1', kind: 'mine', x: 1, y: 10, z: 0 }] }, 'player');
    const scene = ex.getState();
    expect(() => validateSceneData(JSON.parse(serializeScene(scene)) as unknown)).not.toThrow();

    const forgedChecksum = JSON.parse(serializeScene(scene)) as SceneData;
    const rec = voxelAnchorOfScene(forgedChecksum)!.component.world!.chunks['0,0,0']!;
    rec.checksum = (rec.checksum[0] === 'a' ? 'b' : 'a') + rec.checksum.slice(1);
    expect(() => validateSceneData(forgedChecksum)).toThrow(/invalid voxel state/);
    expect(() => validateSceneData(forgedChecksum)).toThrow(new RegExp(VOX_ERR.CHECKSUM_MISMATCH));

    const forgedSeed = JSON.parse(serializeScene(scene)) as SceneData;
    voxelAnchorOfScene(forgedSeed)!.component.world!.database!.seed = 4242;
    expect(() => validateSceneData(forgedSeed)).toThrow(new RegExp(VOX_ERR.SEED_MISMATCH));

    const forgedVersion = JSON.parse(serializeScene(scene)) as SceneData;
    voxelAnchorOfScene(forgedVersion)!.component.world!.chunks['0,0,0']!.version = 99;
    expect(() => validateSceneData(forgedVersion)).toThrow(new RegExp(VOX_ERR.VERSION_UNSUPPORTED));

    const forgedPalette = JSON.parse(serializeScene(scene)) as SceneData;
    const pal = voxelAnchorOfScene(forgedPalette)!.component.world!.chunks['0,0,0']!.palette;
    pal[pal.length - 1] = 999;
    expect(() => validateSceneData(forgedPalette)).toThrow(new RegExp(VOX_ERR.BLOCK_NOT_IN_PALETTE));

    const forgedLedger = JSON.parse(serializeScene(scene)) as SceneData;
    voxelAnchorOfScene(forgedLedger)!.component.world!.appliedEdits!['e1'] = 99;
    expect(() => validateSceneData(forgedLedger)).toThrow(new RegExp(VOX_ERR.INVALID_STATE));

    const noDatabase = JSON.parse(serializeScene(scene)) as SceneData;
    voxelAnchorOfScene(noDatabase)!.component.world!.database = null;
    expect(() => validateSceneData(noDatabase)).toThrow(/invalid voxel state/);

    const duplicate = JSON.parse(serializeScene(scene)) as SceneData;
    duplicate.entities['voxel-world-2'] = structuredClone(duplicate.entities['voxel-world']!);
    duplicate.entities['voxel-world-2']!.id = 'voxel-world-2';
    expect(() => validateSceneData(duplicate)).toThrow(new RegExp(VOX_ERR.DUPLICATE_WORLD));
  });
});
