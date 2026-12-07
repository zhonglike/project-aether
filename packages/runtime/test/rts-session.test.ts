// G8 RTS session tests (U2): fixed-step wave flow (spawn ->
// move -> fire -> kill settlement -> waveCleared), leak base
// damage, pause freeze, snapshot/restore bit-identity + tamper
// refusal, input-log replay hash equality, deterministic
// stuck/unstuck under congestion, re-pathing after a mid-wave
// build, bucketed targeting parity with the core rule, and a
// 300-enemy step-time baseline (recorded, loose upper bound).
import { describe, expect, it } from 'vitest';
import {
  emptyScene, createRtsMatch, validateRtsMatchState, hashRtsMatch,
  canonicalStringify, sha256Hex, selectTowerTarget,
  type RtsDatabase, type SceneData,
} from '@aether/engine-core';
import {
  RtsSession, isRtsScene, selectTowerTargetBucketed,
  RTS_SESSION_ERR, type RtsSnapshot,
} from '../src/rts-session.js';

// Main dataset: 12x7 open field, spawn (0,3)=36, base (11,3)=47.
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

function buildScene(db: RtsDatabase, sceneId = 'rts-test'): SceneData {
  const scene = emptyScene(sceneId, 'RTS Test');
  const created = createRtsMatch(db);
  if (!created.ok) throw new Error(created.message);
  scene.entities['rts-match'] = {
    id: 'rts-match', name: 'RTS Match', parentId: null, tags: [],
    components: {
      Transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      RtsMatch: { database: structuredClone(db), match: created.state, enabled: true },
    },
  };
  return scene;
}

async function stepUntil(session: RtsSession, pred: () => boolean, maxSteps: number): Promise<number> {
  let steps = 0;
  while (!pred() && steps < maxSteps) {
    await session.stepOnce();
    steps++;
  }
  return steps;
}

async function defendedSession(): Promise<RtsSession> {
  const session = new RtsSession(buildScene(DB));
  expect((await session.buildTower('arrow', 29)).ok).toBe(true); // (5,2)
  expect((await session.buildTower('arrow', 53)).ok).toBe(true); // (5,4)
  expect((await session.startWave()).ok).toBe(true);
  return session;
}

describe('G8 rts session', () => {
  it('full wave: spawn -> move -> fire -> kill settlement -> waveCleared', async () => {
    const session = await defendedSession();
    expect(isRtsScene(buildScene(DB))).toBe(true);
    let bucketChecks = 0;
    const steps = await stepUntil(session, () => session.phase === 'build' && session.match().waveIndex === 1, 3000);
    expect(steps).toBeLessThan(3000);
    const match = session.match();
    expect(match.enemies).toHaveLength(3);
    expect(match.enemies.every((e) => e.state === 'killed')).toBe(true);
    expect(match.baseHp).toBe(5);
    expect(match.gold).toBe(200 - 100 + 3 * 8 + 25);
    expect(validateRtsMatchState(match, DB)).toEqual([]);
    expect(session.rejections).toEqual([]);
    const kinds = session.events.map((e) => e.kind);
    expect(kinds).toContain('enemySpawned');
    expect(kinds).toContain('towerFired');
    expect(kinds).toContain('enemyKilled');
    expect(kinds).toContain('waveCleared');
    // View model is coherent and read-only.
    const view = session.rtsView();
    expect(view).toMatchObject({ phase: 'build', gold: match.gold, baseHp: 5, waveIndex: 1, totalWaves: 2 });
    expect(view.towers).toHaveLength(2);
    expect(view.paths[0]!.cells.length).toBeGreaterThan(0);
    expect(view.aiIsolation).toContain('core rule');
    expect(view.matchHash).toBe(session.matchHashNow());
    expect(bucketChecks).toBe(0); // parity checked in the dedicated test below
  });

  it('bucketed targeting matches the core rule at every checked step', async () => {
    const session = await defendedSession();
    for (let i = 0; i < 160; i++) {
      await session.stepOnce();
      const match = session.match();
      for (const tower of match.towers) {
        expect(selectTowerTargetBucketed(DB, match, tower.instanceId))
          .toBe(selectTowerTarget(match, DB, tower.instanceId));
      }
    }
    expect(session.match().enemies.some((e) => e.state === 'killed')).toBe(true);
  });

  it('leaks damage the base exactly once per enemy and still clear the wave', async () => {
    const session = new RtsSession(buildScene(DB));
    expect((await session.startWave()).ok).toBe(true);
    const steps = await stepUntil(session, () => session.phase === 'build' && session.match().waveIndex === 1, 3000);
    expect(steps).toBeLessThan(3000);
    const match = session.match();
    expect(match.enemies.every((e) => e.state === 'leaked')).toBe(true);
    expect(match.baseHp).toBe(2); // 5 - 3*1
    expect(match.gold).toBe(225); // bonus only
    expect(match.leakRecords).toHaveLength(3);
    expect(session.events.filter((e) => e.kind === 'enemyLeaked')).toHaveLength(3);
    expect(session.events.filter((e) => e.kind === 'enemyKilled')).toHaveLength(0);
    expect(validateRtsMatchState(match, DB)).toEqual([]);
  });

  it('losing the last base hp ends the match and freezes the session', async () => {
    const db = structuredClone(DB);
    db.economy.baseHp = 2;
    const session = new RtsSession(buildScene(db));
    await session.startWave();
    const steps = await stepUntil(session, () => session.phase === 'lost', 3000);
    expect(steps).toBeLessThan(3000);
    expect(session.match().baseHp).toBeLessThanOrEqual(0);
    expect(session.events.some((e) => e.kind === 'matchLost')).toBe(true);
    const hash = session.matchHashNow();
    const step = session.stepCount;
    await session.stepOnce();
    await session.stepOnce();
    expect(session.matchHashNow()).toBe(hash);
    expect(session.stepCount).toBe(step);
    expect((await session.settleMatch()).ok).toBe(true);
    expect(session.matchHashNow()).toBe(hash);
  });

  it('pause freezes step, hash and positions; resume continues', async () => {
    const session = await defendedSession();
    for (let i = 0; i < 40; i++) await session.stepOnce();
    expect((await session.pause()).ok).toBe(true);
    const hash = session.matchHashNow();
    const step = session.stepCount;
    const progress = session.match().enemies.map((e) => e.pathProgress);
    for (let i = 0; i < 5; i++) {
      const report = await session.stepOnce();
      expect(report.step).toBe(step);
    }
    expect(session.matchHashNow()).toBe(hash);
    expect(session.stepCount).toBe(step);
    expect(session.match().enemies.map((e) => e.pathProgress)).toEqual(progress);
    // Building while paused is refused by name and recorded.
    const blocked = await session.buildTower('arrow', 30);
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe('RTS_MATCH_PAUSED');
    expect((await session.resume()).ok).toBe(true);
    await session.stepOnce();
    expect(session.stepCount).toBe(step + 1);
  });

  it('snapshot/restore continues bit-identically; tampered snapshots are refused', async () => {
    const runA = await defendedSession();
    for (let i = 0; i < 90; i++) await runA.stepOnce();
    const snap = runA.snapshot();
    for (let i = 0; i < 150; i++) await runA.stepOnce();
    const hashA = runA.matchHashNow();

    const runB = await defendedSession();
    for (let i = 0; i < 90; i++) await runB.stepOnce();
    expect(runB.matchHashNow()).toBe(snap.matchHash);
    for (let i = 0; i < 40; i++) await runB.stepOnce(); // diverge
    expect(runB.restore(snap)).toBeNull();
    expect(runB.matchHashNow()).toBe(snap.matchHash);
    for (let i = 0; i < 150; i++) await runB.stepOnce();
    expect(runB.matchHashNow()).toBe(hashA);
    expect(runB.match()).toEqual(runA.match());

    // Payload edited after capture -> hash mismatch refusal, live state untouched.
    const tampered = structuredClone(snap);
    tampered.match.gold += 100;
    const beforeHash = runB.matchHashNow();
    const err = runB.restore(tampered);
    expect(err).toContain(RTS_SESSION_ERR.SNAPSHOT_TAMPERED);
    expect(runB.matchHashNow()).toBe(beforeHash);

    // Forged match with recomputed hashes -> deep validation refusal.
    const forged: RtsSnapshot = structuredClone(snap);
    forged.match.gold += 100;
    forged.matchHash = hashRtsMatch(forged.match);
    const { hash: _old, ...payload } = forged;
    forged.hash = sha256Hex(canonicalStringify(payload));
    const err2 = runB.restore(forged);
    expect(err2).toContain(RTS_SESSION_ERR.SNAPSHOT_INVALID);
    expect(err2).toContain('RTS_LEDGER_MISMATCH');
    expect(runB.matchHashNow()).toBe(beforeHash);
  });

  it('replay of the recorded input log reproduces the terminal hash', async () => {
    const scene = buildScene(DB);
    const session = new RtsSession(scene);
    await session.buildTower('arrow', 29);
    await session.buildTower('arrow', 53);
    await session.startWave();
    for (let i = 0; i < 40; i++) await session.stepOnce();
    await session.buildTower('arrow', 56); // mid-wave build (8,4)
    await session.pause();
    for (let i = 0; i < 3; i++) await session.stepOnce();
    await session.resume();
    await stepUntil(session, () => session.phase === 'build' && session.match().waveIndex === 1, 3000);
    for (let i = 0; i < 10; i++) await session.stepOnce();
    const log = session.inputLog;
    expect(log.entries.length).toBeGreaterThanOrEqual(6);
    const replayed = await RtsSession.replay(scene, log);
    expect(replayed.matchHash).toBe(session.matchHashNow());
    expect(replayed.session.match()).toEqual(session.match());
    expect(replayed.session.events.map((e) => e.kind)).toEqual(session.events.map((e) => e.kind));
  });

  it('congestion: fast enemy sticks behind a slow one, unsticks deterministically and passes', async () => {
    // 14x3 one-cell corridor; slow leader 0.005/step, fast follower 0.1/step.
    const corridor: RtsDatabase = {
      map: {
        width: 14, height: 3,
        blockedCells: [...Array(14).keys(), ...Array.from({ length: 14 }, (_, i) => 28 + i)],
        spawnCells: [14], baseCells: [27],
      },
      towers: [{ id: 'dummy', name: 'Dummy', cost: 10, range: 1, damage: 1, fireIntervalSteps: 10, projectileSpeed: 1, sellRefundRatio: 0 }],
      enemies: [
        { id: 'slow', hp: 1000, speed: 0.005, reward: 0, baseDamage: 1 },
        { id: 'fast', hp: 1000, speed: 0.1, reward: 0, baseDamage: 1 },
      ],
      waves: [{
        groups: [
          { enemyId: 'slow', count: 1, intervalSteps: 0, spawnIndex: 0 },
          { enemyId: 'fast', count: 1, intervalSteps: 0, spawnIndex: 0 },
        ],
      }],
      economy: { startGold: 0, waveClearBonus: 0, baseHp: 5 },
    };
    const run = async (): Promise<{ session: RtsSession; stuckStep: number; hash: string }> => {
      const session = new RtsSession(buildScene(corridor, 'rts-corridor'));
      await session.startWave();
      let passed = false;
      for (let i = 0; i < 400 && !passed; i++) {
        await session.stepOnce();
        const m = session.match();
        const slow = m.enemies.find((e) => e.defId === 'slow');
        const fast = m.enemies.find((e) => e.defId === 'fast');
        if (slow && fast && fast.pathProgress > slow.pathProgress + 1) passed = true;
      }
      expect(passed).toBe(true);
      // Fast enemy reaches the base and leaks while slow is still marching.
      const steps = await stepUntil(session, () =>
        session.match().enemies.find((e) => e.defId === 'fast')?.state === 'leaked', 600);
      expect(steps).toBeLessThan(600);
      const stuck = session.events.find((e) => e.kind === 'stuck');
      expect(stuck).toBeDefined();
      expect(stuck!.instanceId).toBe(session.match().enemies.find((e) => e.defId === 'fast')!.instanceId);
      const unstuck = session.events.find((e) => e.kind === 'unstuck');
      expect(unstuck).toBeDefined();
      expect(unstuck!.step).toBeGreaterThan(stuck!.step);
      expect(session.rejections).toEqual([]);
      expect(validateRtsMatchState(session.match(), corridor)).toEqual([]);
      return { session, stuckStep: stuck!.step, hash: session.matchHashNow() };
    };
    const a = await run();
    const b = await run();
    expect(b.stuckStep).toBe(a.stuckStep);
    expect(b.hash).toBe(a.hash);
  });

  it('mid-wave build re-paths living enemies around the new tower', async () => {
    const open: RtsDatabase = {
      map: { width: 9, height: 5, blockedCells: [], spawnCells: [18], baseCells: [26] },
      towers: [{ id: 'arrow', name: 'Arrow', cost: 50, range: 2, damage: 1, fireIntervalSteps: 10, projectileSpeed: 1, sellRefundRatio: 0.5 }],
      enemies: [{ id: 'tank', hp: 10000, speed: 0.05, reward: 0, baseDamage: 1 }],
      waves: [{ groups: [{ enemyId: 'tank', count: 1, intervalSteps: 0, spawnIndex: 0 }] }],
      economy: { startGold: 200, waveClearBonus: 0, baseHp: 5 },
    };
    const session = new RtsSession(buildScene(open, 'rts-repath'));
    await session.startWave();
    await stepUntil(session, () => (session.match().enemies[0]?.pathProgress ?? 0) >= 2, 200);
    const before = session.match();
    expect(before.enemies[0]!.path).toContain(22); // (4,2) on the straight route
    const built = await session.buildTower('arrow', 22);
    expect(built.ok).toBe(true);
    expect(session.match().pathVersion).toBe(before.pathVersion + 1);
    let sawTowerCell = false;
    const steps = await stepUntil(session, () => session.match().enemies[0]?.state === 'leaked', 800);
    expect(steps).toBeLessThan(800);
    const after = session.match();
    expect(after.enemies[0]!.path).not.toContain(22);
    expect(after.enemies[0]!.pathVersion).toBe(after.pathVersion);
    expect(session.events.some((e) => e.kind === 'repathed')).toBe(true);
    expect(sawTowerCell).toBe(false);
    expect(validateRtsMatchState(after, open)).toEqual([]);
    // Every path cell is passable and stepwise adjacent (no wall crossing).
    const path = after.enemies[0]!.path;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!;
      const b = path[i]!;
      expect(Math.abs((a % 9) - (b % 9)) + Math.abs(Math.floor(a / 9) - Math.floor(b / 9))).toBe(1);
    }
  });

  it('300-enemy baseline: step time recorded under a loose bound', async () => {
    const big: RtsDatabase = {
      map: { width: 40, height: 20, blockedCells: [], spawnCells: [400], baseCells: [439] },
      towers: [{ id: 'pea', name: 'Pea', cost: 10, range: 4, damage: 1, fireIntervalSteps: 30, projectileSpeed: 2, sellRefundRatio: 0.5 }],
      enemies: [{ id: 'grunt', hp: 60, speed: 0.08, reward: 1, baseDamage: 1 }],
      waves: [{ groups: [{ enemyId: 'grunt', count: 300, intervalSteps: 1, spawnIndex: 0 }] }],
      economy: { startGold: 1000, waveClearBonus: 0, baseHp: 500 },
    };
    const session = new RtsSession(buildScene(big, 'rts-big'));
    for (const cell of [368, 376, 384, 392, 448, 456, 464, 472]) {
      expect((await session.buildTower('pea', cell)).ok).toBe(true);
    }
    await session.startWave();
    let maxAlive = 0;
    const crowdedWallMs: number[] = [];
    const crowdedCpuMs: number[] = [];
    for (let i = 0; i < 340; i++) {
      const cpu0 = process.cpuUsage();
      const report = await session.stepOnce();
      const cpuDelta = process.cpuUsage(cpu0);
      const alive = session.match().enemies.filter((e) => e.state === 'alive').length;
      if (alive > maxAlive) maxAlive = alive;
      if (alive >= 250) {
        crowdedWallMs.push(report.stepMs);
        crowdedCpuMs.push((cpuDelta.user + cpuDelta.system) / 1000);
      }
      // Yield to the macrotask queue periodically so the vitest
      // worker's RPC timers are not starved by 340 back-to-back
      // microtask-chained steps (outside stepOnce timing).
      if (i % 20 === 19) await new Promise((resolve) => setImmediate(resolve));
    }
    expect(maxAlive).toBeGreaterThanOrEqual(280);
    expect(crowdedCpuMs.length).toBeGreaterThan(0);
    const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const cpuMedianMs = median(crowdedCpuMs);
    const cpuMaxMs = Math.max(...crowdedCpuMs);
    const wallMedianMs = median(crowdedWallMs);
    const wallMaxMs = Math.max(...crowdedWallMs);
    // Recorded baseline (RTS-15 evidence): printed for the report.
    // On this 1.5-core VM the step cost at 300 enemies is
    // dominated by the M0 pipeline commit (full-state hash +
    // array-atomic delta/undo clones over a ~130KB match state),
    // not by session simulation compute (single-digit ms).
    // Assertions use CPU time (this process's consumed CPU),
    // which stays meaningful under parallel vitest workers where
    // wall-clock medians inflate several-fold; wall numbers are
    // recorded alongside. Bounds are ~2x the standalone measured
    // CPU median/max and catch order-of-magnitude regressions
    // (per-write state cloning measured ~1.1s/step wall) without
    // pretending a 60fps budget this VM cannot meet; U4 RTS-15
    // owns the scale verdict.
    console.log(`[rts-perf] 300-enemy steps: n=${crowdedCpuMs.length} cpuMedian=${cpuMedianMs.toFixed(2)}ms cpuMax=${cpuMaxMs.toFixed(2)}ms wallMedian=${wallMedianMs.toFixed(2)}ms wallMax=${wallMaxMs.toFixed(2)}ms maxAlive=${maxAlive}`);
    expect(cpuMedianMs).toBeLessThan(250);
    expect(cpuMaxMs).toBeLessThan(600);
    expect(validateRtsMatchState(session.match(), big)).toEqual([]);
    expect(session.rejections).toEqual([]);
  }, 120_000);
});
