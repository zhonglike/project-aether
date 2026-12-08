// G6 voxel save-slice tests (U3): round-trip through a real
// VoxelSession, tamper/forgery refusals by name (including
// recomputed-hash forgeries), dataset mismatch, old-slice
// field normalization, and objective-state consistency across
// save/restore (no double counting, no settlement re-fire).
import { describe, expect, it } from 'vitest';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, canonicalStringify,
  emptyScene, sha256Hex,
  type SceneData, type VoxelWorldDatabase,
} from '@aether/engine-core';
import { VoxelSession } from '@aether/runtime';
import {
  VoxelObjectiveTracker, type VoxelObjectiveDef,
} from '../src/objectives.js';
import {
  decodeVoxelSaveSlice, encodeVoxelSaveSlice, VOXEL_SAVE_ERR,
  type VoxelSaveSlice,
} from '../src/save.js';

const DB: VoxelWorldDatabase = {
  seed: 7, generatorVersion: 1, baseHeight: 10, amplitude: 0, seaLevel: 5, biomeScale: 8,
  blocks: [
    { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
    { id: 1, name: 'grass', solid: true, color: '#5fae3f' },
    { id: 2, name: 'dirt', solid: true, color: '#8a5a33' },
    { id: 3, name: 'stone', solid: true, color: '#7d7d7d' },
    { id: 7, name: 'ore', solid: true, color: '#c9a227' },
    { id: 8, name: 'wood', solid: true, color: '#7a4a21' },
  ],
};

const DEFS: VoxelObjectiveDef[] = [
  { id: 'mine-ore', kind: 'mine', block: 7, count: 1, label: 'Mine 1 ore' },
  { id: 'place-wood', kind: 'place', block: 8, count: 1, label: 'Place 1 wood' },
  { id: 'reach-beacon', kind: 'reach', x: 4, y: 11, z: 4, radius: 2, label: 'Reach beacon' },
];

async function buildScene(): Promise<SceneData> {
  const s0 = emptyScene('vox-save-test', 'Vox Save Test');
  const ex = new CommandExecutor({
    initialScene: s0, registry: builtinRegistry(), persistence: new MemoryPersistence(s0),
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  const r = await ex.submit({
    commandId: 'vox-save-1', actor: 'owner', baseRevision: ex.currentRevision,
    type: 'voxel.setWorld', params: { database: DB },
  });
  if (r.status !== 'committed') throw new Error(`setWorld rejected: ${r.code} ${r.message}`);
  // Author one surface ore block to mine (flat world: surface y=10).
  const r2 = await ex.submit({
    commandId: 'vox-save-2', actor: 'owner', baseRevision: ex.currentRevision,
    type: 'voxel.setBlock', params: { x: 2, y: 11, z: 0, block: 7 },
  });
  if (r2.status !== 'committed') throw new Error(`setBlock rejected: ${r2.code} ${r2.message}`);
  return ex.getState();
}

/** Play: mine the authored ore, place one wood. Tracker fed per step. */
async function playPartial(session: VoxelSession, tracker: VoxelObjectiveTracker): Promise<void> {
  const feed = () => tracker.applyEvents(session.drainEvents(), session.observer, session.stepCount);
  session.queueMine(2, 11, 0);
  await session.stepOnce();
  feed();
  session.queuePlace(0, 11, 2, 8);
  await session.stepOnce();
  feed();
}

function rehash(slice: VoxelSaveSlice): VoxelSaveSlice {
  const { integrity: _old, ...rest } = slice;
  return { ...rest, integrity: sha256Hex(canonicalStringify(rest)) } as VoxelSaveSlice;
}

describe('voxel save slice (U3)', () => {
  it('round-trips a played session + objectives and restores identical futures', async () => {
    const scene = await buildScene();
    const session = new VoxelSession(scene);
    const tracker = new VoxelObjectiveTracker(DEFS, DB);
    await playPartial(session, tracker);
    expect(tracker.progressOf('mine-ore').progress).toBe(1);
    expect(tracker.progressOf('place-wood').progress).toBe(1);
    expect(tracker.settled).toBe(false);

    const slice = encodeVoxelSaveSlice(session.snapshot(), tracker.state());
    const decoded = decodeVoxelSaveSlice(JSON.stringify(slice), DB, DEFS);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.slice.objectives).toEqual(tracker.state());
    expect(decoded.slice.snapshot.worldHash).toBe(session.worldHashNow());

    const restoredSession = new VoxelSession(scene);
    expect(restoredSession.restore(decoded.slice.snapshot)).toBeNull();
    const restoredTracker = new VoxelObjectiveTracker(DEFS, DB);
    expect(restoredTracker.restoreState(decoded.slice.objectives, decoded.slice.snapshot.session.step)).toBeNull();
    expect(restoredSession.worldHashNow()).toBe(session.worldHashNow());
    expect(restoredTracker.state()).toEqual(tracker.state());

    // Identical futures: same next edit on both -> same hash,
    // and the restored tracker settles exactly once at reach.
    for (const [s, t] of [[session, tracker], [restoredSession, restoredTracker]] as const) {
      s.queueMine(0, 10, 0);
      await s.stepOnce();
      t.applyEvents(s.drainEvents(), s.observer, s.stepCount);
      s.setObserver({ x: 4.5, y: 11.5, z: 4.5 });
      await s.stepOnce();
      const r = t.applyEvents(s.drainEvents(), s.observer, s.stepCount);
      expect(r.settledNow).toBe(true);
      const r2 = t.applyEvents(s.events, s.observer, s.stepCount); // full replay: no re-fire
      expect(r2.settledNow).toBe(false);
      expect(r2.newlyCompleted).toEqual([]);
    }
    expect(restoredSession.worldHashNow()).toBe(session.worldHashNow());
    expect(restoredTracker.state()).toEqual(tracker.state());
  });

  it('refuses tampered and forged slices by name', async () => {
    const scene = await buildScene();
    const session = new VoxelSession(scene);
    const tracker = new VoxelObjectiveTracker(DEFS, DB);
    await playPartial(session, tracker);
    const good = encodeVoxelSaveSlice(session.snapshot(), tracker.state());
    const errOf = (raw: unknown, db: VoxelWorldDatabase = DB): string => {
      const r = decodeVoxelSaveSlice(raw, db, DEFS);
      return r.ok ? '' : r.error;
    };

    expect(errOf('not json')).toContain(VOXEL_SAVE_ERR.BAD_JSON);
    expect(errOf(42)).toContain(VOXEL_SAVE_ERR.NOT_OBJECT);
    expect(errOf({ ...good, format: 2 })).toContain(VOXEL_SAVE_ERR.BAD_FORMAT);
    const noIntegrity = structuredClone(good) as unknown as Record<string, unknown>;
    delete noIntegrity['integrity'];
    expect(errOf(noIntegrity)).toContain(VOXEL_SAVE_ERR.INTEGRITY_MISSING);

    // Plain tamper: integrity catches it.
    const tampered = structuredClone(good);
    tampered.objectives.progress['mine-ore'] = { progress: 1, completedStep: 1 };
    tampered.objectives.settled = true;
    tampered.objectives.settledStep = 1;
    expect(errOf(tampered)).toContain(VOXEL_SAVE_ERR.INTEGRITY_MISMATCH);

    // Forged objectives with recomputed integrity: the ledger
    // recomputation refuses (settled while reach incomplete).
    expect(errOf(rehash(tampered))).toContain(VOXEL_SAVE_ERR.OBJECTIVES_INVALID);

    // Forged progress with a consistent ledger entry the world
    // never applied: session/world coherence refuses.
    const forgedLedger = structuredClone(good);
    forgedLedger.objectives.countedEdits['vox-999'] = { kind: 'mine', block: 7, step: 1 };
    expect(errOf(rehash(forgedLedger))).toContain(VOXEL_SAVE_ERR.INCOHERENT);

    // Snapshot edited + integrity recomputed, snapshot hash stale.
    const snapTampered = structuredClone(good);
    snapTampered.snapshot.session.selectedBlock = 3;
    expect(errOf(rehash(snapTampered))).toContain(VOXEL_SAVE_ERR.SNAPSHOT_TAMPERED);

    // Chunk payload forged + both hashes recomputed: deep
    // world validation (chunk checksum) refuses.
    const worldForged = structuredClone(good);
    const chunkKey0 = Object.keys(worldForged.snapshot.world.chunks)[0]!;
    const record = worldForged.snapshot.world.chunks[chunkKey0]!;
    record.data = (record.data.startsWith('A') ? 'B' : 'A') + record.data.slice(1);
    const { hash: _h, ...payload } = worldForged.snapshot;
    worldForged.snapshot.hash = sha256Hex(canonicalStringify(payload));
    expect(errOf(rehash(worldForged))).toContain(VOXEL_SAVE_ERR.WORLD_INVALID);

    // Slice from another dataset.
    const otherDb: VoxelWorldDatabase = { ...DB, seed: 99 };
    expect(errOf(good, otherDb)).toContain(VOXEL_SAVE_ERR.DATABASE_MISMATCH);
  });

  it('normalizes absent optional fields of older slices', async () => {
    const scene = await buildScene();
    const session = new VoxelSession(scene);
    const tracker = new VoxelObjectiveTracker(DEFS, DB);
    await playPartial(session, tracker);
    const good = encodeVoxelSaveSlice(session.snapshot(), tracker.state());

    const old = structuredClone(good) as unknown as Record<string, unknown>;
    delete old['objectives'];
    const snap = old['snapshot'] as Record<string, unknown>;
    const sess = snap['session'] as Record<string, unknown>;
    delete sess['stepStats'];
    // Snapshot hash must be recomputed for the edited payload
    // (as an older writer would have produced it).
    const { hash: _h, ...payload } = snap;
    snap['hash'] = sha256Hex(canonicalStringify(payload));
    const oldSlice = rehash(old as unknown as VoxelSaveSlice);

    const decoded = decodeVoxelSaveSlice(oldSlice, DB, DEFS);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.slice.objectives.settled).toBe(false);
    expect(decoded.slice.objectives.progress['mine-ore']!.progress).toBe(0);
    expect(decoded.slice.snapshot.session.stepStats).toEqual([]);
    // The normalized snapshot installs through the session gate.
    const restored = new VoxelSession(scene);
    expect(restored.restore(decoded.slice.snapshot)).toBeNull();
    expect(restored.worldHashNow()).toBe(session.worldHashNow());
  });
});
