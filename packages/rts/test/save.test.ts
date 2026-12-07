// G8 RTS save-slice tests (U3): SHA-256 integrity round-trip
// through JSON/bytes, restore continuity with the live session,
// and named refusals for tampered/forged/wrong-dataset slices
// (including forgeries with recomputed hashes).
import { describe, expect, it } from 'vitest';
import {
  canonicalStringify, createRtsMatch, emptyScene, hashRtsMatch, sha256Hex,
  type RtsDatabase, type SceneData,
} from '@aether/engine-core';
import { RtsSession } from '@aether/runtime';
import {
  decodeRtsSaveSlice, encodeRtsSaveSlice, RTS_SAVE_ERR,
  type RtsSaveSlice,
} from '../src/save.js';

const DB: RtsDatabase = {
  map: { width: 12, height: 7, blockedCells: [], spawnCells: [36], baseCells: [47] },
  towers: [{
    id: 'arrow', name: 'Arrow Tower', cost: 50, range: 3, damage: 12,
    fireIntervalSteps: 6, projectileSpeed: 1.5, sellRefundRatio: 0.7,
    levels: [{ cost: 40, damage: 20, range: 3.5, fireIntervalSteps: 5 }],
  }],
  enemies: [{ id: 'grunt', hp: 36, speed: 0.06, reward: 8, baseDamage: 1 }],
  waves: [
    { id: 'w1', groups: [{ enemyId: 'grunt', count: 3, intervalSteps: 25, spawnIndex: 0 }] },
    { id: 'w2', groups: [{ enemyId: 'grunt', count: 2, intervalSteps: 20, spawnIndex: 0 }] },
  ],
  economy: { startGold: 200, waveClearBonus: 25, baseHp: 5 },
};

function buildScene(db: RtsDatabase): SceneData {
  const created = createRtsMatch(db);
  if (!created.ok) throw new Error(created.message);
  const scene = emptyScene('rts-save-test', 'RTS Save Test');
  scene.entities['rts-match'] = {
    id: 'rts-match', name: 'RTS Match', parentId: null, tags: [],
    components: {
      Transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      RtsMatch: { database: structuredClone(db), match: created.state, enabled: true },
    },
  };
  return scene;
}

async function midWaveSession(): Promise<RtsSession> {
  const session = new RtsSession(buildScene(DB));
  await session.buildTower('arrow', 29);
  await session.buildTower('arrow', 53);
  await session.startWave();
  for (let i = 0; i < 90; i++) await session.stepOnce();
  return session;
}

/** Recompute snapshot + slice hashes after an edit (forgery helper). */
function rehash(slice: RtsSaveSlice): RtsSaveSlice {
  const snap = slice.snapshot;
  snap.matchHash = hashRtsMatch(snap.match);
  const { hash: _oldHash, ...snapPayload } = snap;
  snap.hash = sha256Hex(canonicalStringify(snapPayload));
  const { integrity: _oldIntegrity, ...rest } = slice;
  slice.integrity = sha256Hex(canonicalStringify(rest));
  return slice;
}

describe('G8 rts save slice', () => {
  it('round-trips through JSON and bytes; restore continues bit-identically', async () => {
    const live = await midWaveSession();
    const slice = encodeRtsSaveSlice(live.snapshot());
    const json = JSON.stringify(slice);
    const fromJson = decodeRtsSaveSlice(json, DB);
    expect(fromJson.ok).toBe(true);
    const fromBytes = decodeRtsSaveSlice(new TextEncoder().encode(json), DB);
    expect(fromBytes.ok).toBe(true);
    const fromObject = decodeRtsSaveSlice(structuredClone(slice), DB);
    expect(fromObject.ok).toBe(true);
    if (!fromJson.ok) throw new Error(fromJson.error);

    // Continue the live run, then restore the slice into a fresh
    // session and continue: terminal hashes must match exactly.
    for (let i = 0; i < 200; i++) await live.stepOnce();
    const restored = new RtsSession(buildScene(DB));
    expect(restored.restore(fromJson.slice.snapshot)).toBeNull();
    expect(restored.matchHashNow()).toBe(slice.snapshot.matchHash);
    for (let i = 0; i < 200; i++) await restored.stepOnce();
    expect(restored.matchHashNow()).toBe(live.matchHashNow());
    expect(restored.match()).toEqual(live.match());
  });

  it('refuses edited slices by name at each integrity layer', async () => {
    const live = await midWaveSession();
    const slice = encodeRtsSaveSlice(live.snapshot());

    // Layer 1: raw edit -> slice integrity mismatch.
    const edited = structuredClone(slice);
    edited.snapshot.match.gold += 100;
    const r1 = decodeRtsSaveSlice(edited, DB);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error).toContain(RTS_SAVE_ERR.INTEGRITY_MISMATCH);

    // Layer 2: slice integrity recomputed, snapshot hash stale.
    const edited2 = structuredClone(slice);
    edited2.snapshot.match.gold += 100;
    const { integrity: _i, ...rest2 } = edited2;
    edited2.integrity = sha256Hex(canonicalStringify(rest2));
    const r2 = decodeRtsSaveSlice(edited2, DB);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error).toContain(RTS_SAVE_ERR.SNAPSHOT_TAMPERED);

    // Layer 3: every hash recomputed -> deep validation refuses
    // the forged ledger by name.
    const forged = structuredClone(slice);
    forged.snapshot.match.gold += 100;
    rehash(forged);
    const r3 = decodeRtsSaveSlice(forged, DB);
    expect(r3.ok).toBe(false);
    if (!r3.ok) {
      expect(r3.error).toContain(RTS_SAVE_ERR.MATCH_INVALID);
      expect(r3.error).toContain('RTS_LEDGER_MISMATCH');
    }

    // Forged terminal state (killed enemy revived) with all
    // hashes recomputed -> terminal-consistency refusal.
    const revived = structuredClone(slice);
    const dead = revived.snapshot.match.enemies.find((e) => e.state === 'killed');
    if (dead) {
      dead.state = 'alive';
      dead.hp = dead.maxHp;
      rehash(revived);
      const r4 = decodeRtsSaveSlice(revived, DB);
      expect(r4.ok).toBe(false);
      if (!r4.ok) expect(r4.error).toContain(RTS_SAVE_ERR.MATCH_INVALID);
    }
  });

  it('refuses incoherent session bookkeeping with recomputed hashes', async () => {
    const live = await midWaveSession();
    const slice = encodeRtsSaveSlice(live.snapshot());
    const incoherent = structuredClone(slice);
    incoherent.snapshot.session.callCount += 5; // inputLog.totalCalls now disagrees
    rehash(incoherent);
    const r = decodeRtsSaveSlice(incoherent, DB);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(RTS_SAVE_ERR.INCOHERENT);

    const badProjectile = structuredClone(slice);
    badProjectile.snapshot.session.projectiles.push({
      towerId: 'tower-999', targetId: 'enemy-999', damage: 5, fireStep: 1, hitStep: 9999,
    });
    rehash(badProjectile);
    const r2 = decodeRtsSaveSlice(badProjectile, DB);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error).toContain(RTS_SAVE_ERR.INCOHERENT);
  });

  it('refuses wrong-dataset slices and malformed inputs by name', async () => {
    const live = await midWaveSession();
    const slice = encodeRtsSaveSlice(live.snapshot());
    const otherDb = structuredClone(DB);
    otherDb.towers[0]!.cost = 60;
    const wrong = decodeRtsSaveSlice(structuredClone(slice), otherDb);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error).toContain(RTS_SAVE_ERR.DATABASE_MISMATCH);

    expect(decodeRtsSaveSlice(null, DB)).toMatchObject({ ok: false });
    const notObject = decodeRtsSaveSlice(42, DB);
    if (!notObject.ok) expect(notObject.error).toContain(RTS_SAVE_ERR.NOT_OBJECT);
    const badJson = decodeRtsSaveSlice('{not json', DB);
    if (!badJson.ok) expect(badJson.error).toContain(RTS_SAVE_ERR.BAD_JSON);
    const badFormat = decodeRtsSaveSlice({ format: 2, snapshot: {}, integrity: 'x' }, DB);
    if (!badFormat.ok) expect(badFormat.error).toContain(RTS_SAVE_ERR.BAD_FORMAT);
    const noIntegrity = decodeRtsSaveSlice({ format: 1, snapshot: slice.snapshot }, DB);
    if (!noIntegrity.ok) expect(noIntegrity.error).toContain(RTS_SAVE_ERR.INTEGRITY_MISSING);
  });

  it('decode does not mutate its input and failures leave live state untouched', async () => {
    const live = await midWaveSession();
    const slice = encodeRtsSaveSlice(live.snapshot());
    const before = structuredClone(slice);
    const hashBefore = live.matchHashNow();
    expect(decodeRtsSaveSlice(slice, DB).ok).toBe(true);
    expect(slice).toEqual(before);
    const tampered = structuredClone(slice);
    tampered.snapshot.match.baseHp = 99;
    expect(decodeRtsSaveSlice(tampered, DB).ok).toBe(false);
    expect(live.matchHashNow()).toBe(hashBefore);
  });
});
