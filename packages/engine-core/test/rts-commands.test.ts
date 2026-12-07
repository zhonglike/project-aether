// G8 RTS M0 command tests (U2): command registration + permission
// gate, setDatabase lifecycle (anchor creation, active-match
// refusal), build/sell/upgrade/startWave through the pipeline,
// blocking-rule rejection at the command layer, session-step
// batches, kill/leak/wave-clear settlements, settleMatch
// idempotence, forged scene-load rejection, undo/redo and WAL
// replay consistency. Style mirrors racing.test.ts (U2 section).
import { describe, expect, it } from 'vitest';
import {
  CommandExecutor, CommandRegistry, MemoryPersistence, builtinRegistry, emptyScene,
  validateSceneData, serializeScene, stateHash,
  rtsAnchorOfScene, validateRtsMatchState, hashRtsMatch, RTS_ERR,
  createRtsMatch, buildTower, startWave, registerSpawn, updateEnemyProgress,
  applyEnemyDamage, updateTowerCooldown, advanceClock, applyRtsSessionStep,
  type SceneData, type CommandEnvelope, type RtsDatabase, type RtsMatchState, type RtsResult,
} from '../src/index.js';

// 7x5, vertical wall at x=3 with a single gap at (3,2)=17.
// Spawn (0,2)=14, base (6,2)=20. Building on 17 seals the map.
const DB: RtsDatabase = {
  map: { width: 7, height: 5, blockedCells: [3, 10, 24, 31], spawnCells: [14], baseCells: [20] },
  towers: [{
    id: 'arrow', name: 'Arrow Tower', cost: 50, range: 2.5, damage: 10,
    fireIntervalSteps: 5, projectileSpeed: 1, sellRefundRatio: 0.7,
    levels: [{ cost: 40, damage: 16, range: 3, fireIntervalSteps: 4 }],
  }],
  enemies: [{ id: 'grunt', hp: 30, speed: 0.05, reward: 8, baseDamage: 1 }],
  waves: [
    { id: 'w1', groups: [{ enemyId: 'grunt', count: 2, intervalSteps: 10, spawnIndex: 0 }] },
    { id: 'w2', groups: [{ enemyId: 'grunt', count: 1, intervalSteps: 0, spawnIndex: 0 }] },
  ],
  economy: { startGold: 200, waveClearBonus: 25, baseHp: 5 },
};

function makeExecutor(scene: SceneData, grants: Record<string, string[]> = { player: ['scene.edit'] }): CommandExecutor {
  return new CommandExecutor({
    initialScene: structuredClone(scene), registry: builtinRegistry(),
    persistence: new MemoryPersistence(scene), initialGrants: grants,
  });
}

let cmdSeq = 0;
async function submit(ex: CommandExecutor, type: string, params: Record<string, unknown>, actor = 'player') {
  const env: CommandEnvelope = {
    commandId: `rts-test-${++cmdSeq}`, actor,
    baseRevision: ex.currentRevision, type, params,
  };
  return ex.submit(env);
}

function matchOf(ex: CommandExecutor): RtsMatchState {
  const anchor = rtsAnchorOfScene(ex.getState());
  if (!anchor?.component.match) throw new Error('no rts match in executor state');
  return anchor.component.match;
}

async function seededExecutor(): Promise<CommandExecutor> {
  const ex = makeExecutor(emptyScene('rts-cmd', 'RTS Cmd'));
  expect((await submit(ex, 'rts.setDatabase', { database: DB })).status).toBe('committed');
  return ex;
}

describe('rts.* M0 commands (U2)', () => {
  it('registers every rts.* command type', () => {
    const types = builtinRegistryTypes();
    for (const t of [
      'rts.setDatabase', 'rts.buildTower', 'rts.sellTower', 'rts.upgradeTower',
      'rts.startWave', 'rts.enemyKilled', 'rts.enemyLeaked', 'rts.waveCleared',
      'rts.pause', 'rts.resume', 'rts.settleMatch', 'rts.sessionStep',
    ]) {
      expect(types).toContain(t);
    }
  });

  it('permission gate: actors without scene.edit are refused, state untouched', async () => {
    const ex = makeExecutor(emptyScene('rts-perm', 'RTS Perm'), { player: [] });
    const before = ex.getStateHash();
    const r = await submit(ex, 'rts.setDatabase', { database: DB });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.code).toBe('PERMISSION_DENIED');
    expect(ex.getStateHash()).toBe(before);
    // Same command with the grant commits.
    const ok = makeExecutor(emptyScene('rts-perm2', 'RTS Perm2'));
    expect((await submit(ok, 'rts.setDatabase', { database: DB })).status).toBe('committed');
  });

  it('setDatabase creates the RtsMatch anchor with a fresh match; invalid database rejected by name', async () => {
    const ex = makeExecutor(emptyScene('rts-setdb', 'RTS SetDb'));
    const badDb = structuredClone(DB);
    badDb.towers[0]!.cost = Number.NaN;
    let r = await submit(ex, 'rts.setDatabase', { database: badDb });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.NON_FINITE_VALUE);
    r = await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b0', step: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.NOT_INITIALIZED);

    expect((await submit(ex, 'rts.setDatabase', { database: DB })).status).toBe('committed');
    const anchor = rtsAnchorOfScene(ex.getState())!;
    expect(anchor.entityId).toBe('rts-match');
    expect(anchor.component.database).toEqual(DB);
    const match = matchOf(ex);
    expect(match).toMatchObject({ phase: 'build', gold: 200, baseHp: 5, waveIndex: 0, step: 0 });
    expect(validateRtsMatchState(match, DB)).toEqual([]);
    // Scene round-trips through serialization + deep validation.
    expect(() => validateSceneData(JSON.parse(serializeScene(ex.getState())) as unknown)).not.toThrow();
  });

  it('build/sell/upgrade settle gold exactly once through commands', async () => {
    const ex = await seededExecutor();
    expect((await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 })).status).toBe('committed');
    let match = matchOf(ex);
    expect(match.gold).toBe(150);
    expect(match.towers).toHaveLength(1);
    expect(match.pathVersion).toBe(2);
    const towerId = match.towers[0]!.instanceId;
    // Exact-once: resubmitting the same settlementId commits as a
    // duplicate without charging again.
    expect((await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 })).status).toBe('committed');
    match = matchOf(ex);
    expect(match.gold).toBe(150);
    expect(match.towers).toHaveLength(1);
    // Reusing the settlementId for a different cell is refused by name.
    let r = await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 16, settlementId: 'b1', step: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.SETTLEMENT_ID_REUSE);

    expect((await submit(ex, 'rts.upgradeTower', { instanceId: towerId, settlementId: 'u1', step: 1 })).status).toBe('committed');
    match = matchOf(ex);
    expect(match.gold).toBe(110);
    expect(match.towers[0]).toMatchObject({ level: 1, investedGold: 90 });
    r = await submit(ex, 'rts.upgradeTower', { instanceId: towerId, settlementId: 'u2', step: 2 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.MAX_LEVEL);

    expect((await submit(ex, 'rts.sellTower', { instanceId: towerId, settlementId: 's1', step: 3 })).status).toBe('committed');
    match = matchOf(ex);
    expect(match.gold).toBe(110 + 63); // floor(90 * 0.7) = 63
    expect(match.towers).toHaveLength(0);
    expect(match.pathVersion).toBe(3);
    expect(validateRtsMatchState(match, DB)).toEqual([]);
  });

  it('illegal builds reject by name with the state hash untouched (blocking, occupied, gold, params)', async () => {
    const ex = await seededExecutor();
    const hashBefore = ex.getStateHash();
    // Cell 17 is the only gap in the wall: building there seals the map.
    let r = await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 17, settlementId: 'block', step: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.PATH_WOULD_BLOCK);
    expect(ex.getStateHash()).toBe(hashBefore);
    // Blocked terrain / spawn / base cells.
    r = await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 10, settlementId: 'bt', step: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.CELL_NOT_BUILDABLE);
    r = await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 14, settlementId: 'sp', step: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.CELL_NOT_BUILDABLE);
    // Malformed params carry the named argument code.
    r = await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 1.5, settlementId: 'frac', step: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.INVALID_ARGUMENT);
    r = await submit(ex, 'rts.buildTower', { defId: 'ghost', cell: 15, settlementId: 'gh', step: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.UNKNOWN_TOWER_DEF);
    expect(ex.getStateHash()).toBe(hashBefore);
    // Occupied cell.
    expect((await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 })).status).toBe('committed');
    r = await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b2', step: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.CELL_OCCUPIED);
    // Insufficient gold after spending down (cells chosen so the
    // route through the gap at 17 stays open).
    expect((await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 8, settlementId: 'b3', step: 0 })).status).toBe('committed');
    expect((await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 22, settlementId: 'b4', step: 0 })).status).toBe('committed');
    expect((await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 29, settlementId: 'b5', step: 0 })).status).toBe('committed');
    expect(matchOf(ex).gold).toBe(0);
    r = await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 30, settlementId: 'b6', step: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.INSUFFICIENT_GOLD);
    expect(validateRtsMatchState(matchOf(ex), DB)).toEqual([]);
  });

  it('setDatabase is refused while a match is in wave or paused (RTS_MATCH_ACTIVE)', async () => {
    const ex = await seededExecutor();
    expect((await submit(ex, 'rts.startWave', { step: 0 })).status).toBe('committed');
    expect(matchOf(ex).phase).toBe('wave');
    let r = await submit(ex, 'rts.setDatabase', { database: DB });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.MATCH_ACTIVE);
    expect((await submit(ex, 'rts.pause', { step: 0 })).status).toBe('committed');
    expect(matchOf(ex).phase).toBe('paused');
    r = await submit(ex, 'rts.setDatabase', { database: DB });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.MATCH_ACTIVE);
    // Build-phase replacement resets to a fresh match.
    expect((await submit(ex, 'rts.resume', { step: 0 })).status).toBe('committed');
    await submit(ex, 'rts.sessionStep', { step: 1, spawns: ['enemy-1'] });
    await submit(ex, 'rts.sessionStep', { step: 2, damages: [{ instanceId: 'enemy-1', damage: 30 }] });
    await submit(ex, 'rts.enemyKilled', { instanceId: 'enemy-1', settlementId: 'k1', step: 2 });
    await submit(ex, 'rts.sessionStep', { step: 11, spawns: ['enemy-2'] });
    await submit(ex, 'rts.sessionStep', { step: 12, damages: [{ instanceId: 'enemy-2', damage: 30 }] });
    await submit(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'k2', step: 12 });
    expect((await submit(ex, 'rts.waveCleared', { settlementId: 'wc1', step: 12 })).status).toBe('committed');
    expect(matchOf(ex).phase).toBe('build');
    expect((await submit(ex, 'rts.setDatabase', { database: DB })).status).toBe('committed');
    expect(matchOf(ex)).toMatchObject({ phase: 'build', gold: 200, waveIndex: 0, step: 0 });
  });

  it('full wave through commands: session steps, kills, leak, wave clear, win + settleMatch', async () => {
    const ex = await seededExecutor();
    expect((await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 })).status).toBe('committed');
    // settleMatch before any terminal state rejects by name.
    let r = await submit(ex, 'rts.settleMatch', { step: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.MATCH_NOT_SETTLED);

    expect((await submit(ex, 'rts.startWave', { step: 0 })).status).toBe('committed');
    // Duplicate startWave is refused by the core state machine.
    r = await submit(ex, 'rts.startWave', { step: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.WAVE_ALREADY_ACTIVE);
    // waveCleared too early refuses.
    r = await submit(ex, 'rts.waveCleared', { settlementId: 'wc-early', step: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.WAVE_NOT_CLEARED);

    // Enemy 1: spawn, move, take lethal damage, settle kill.
    expect((await submit(ex, 'rts.sessionStep', { step: 1, spawns: ['enemy-2'] })).status).toBe('committed');
    expect((await submit(ex, 'rts.sessionStep', {
      step: 2,
      progresses: [{ instanceId: 'enemy-2', pathProgress: 0.5 }],
      cooldowns: [{ instanceId: 'tower-1', cooldownSteps: 3 }],
    })).status).toBe('committed');
    r = await submit(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'k-early', step: 2 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.ENEMY_NOT_DEAD);
    expect((await submit(ex, 'rts.sessionStep', { step: 3, damages: [{ instanceId: 'enemy-2', damage: 30 }] })).status).toBe('committed');
    expect((await submit(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'k1', step: 3 })).status).toBe('committed');
    expect(matchOf(ex).gold).toBe(158); // 200 - 50 + 8
    // Kill settlement is exactly-once; a fresh settlementId on the
    // terminal enemy rejects.
    expect((await submit(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'k1', step: 3 })).status).toBe('committed');
    expect(matchOf(ex).gold).toBe(158);
    r = await submit(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'k1b', step: 3 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.ENEMY_TERMINAL);

    // Enemy 2: spawn at step 10, walk to the base, leak.
    expect((await submit(ex, 'rts.sessionStep', { step: 10, spawns: ['enemy-3'] })).status).toBe('committed');
    const pathLen = matchOf(ex).enemies.find((e) => e.instanceId === 'enemy-3')!.path.length - 1;
    expect((await submit(ex, 'rts.sessionStep', {
      step: 11, progresses: [{ instanceId: 'enemy-3', pathProgress: pathLen }],
    })).status).toBe('committed');
    expect((await submit(ex, 'rts.enemyLeaked', { instanceId: 'enemy-3', settlementId: 'l2', step: 11 })).status).toBe('committed');
    expect(matchOf(ex).baseHp).toBe(4);
    expect((await submit(ex, 'rts.waveCleared', { settlementId: 'wc1', step: 11 })).status).toBe('committed');
    expect(matchOf(ex)).toMatchObject({ phase: 'build', waveIndex: 1, gold: 183 });

    // Wave 2: single enemy killed -> last wave cleared -> won.
    expect((await submit(ex, 'rts.startWave', { step: 11 })).status).toBe('committed');
    const plan = matchOf(ex).spawnPlan!;
    expect(plan).toHaveLength(1);
    const lastId = plan[0]!.instanceId;
    expect((await submit(ex, 'rts.sessionStep', { step: 12, spawns: [lastId] })).status).toBe('committed');
    expect((await submit(ex, 'rts.sessionStep', { step: 13, damages: [{ instanceId: lastId, damage: 99 }] })).status).toBe('committed');
    expect((await submit(ex, 'rts.enemyKilled', { instanceId: lastId, settlementId: 'k3', step: 13 })).status).toBe('committed');
    expect((await submit(ex, 'rts.waveCleared', { settlementId: 'wc2', step: 13 })).status).toBe('committed');
    const final = matchOf(ex);
    expect(final.phase).toBe('won');
    expect(final.gold).toBe(183 + 8 + 25);
    expect(validateRtsMatchState(final, DB)).toEqual([]);
    // settleMatch confirms idempotently; play commands now refuse.
    expect((await submit(ex, 'rts.settleMatch', { step: 13 })).status).toBe('committed');
    expect(hashRtsMatch(matchOf(ex))).toBe(hashRtsMatch(final));
    r = await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 16, settlementId: 'late', step: 13 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.MATCH_FINISHED);
  });

  it('sessionStep batches are atomic: one bad write rejects the whole step', async () => {
    const ex = await seededExecutor();
    await submit(ex, 'rts.startWave', { step: 0 });
    await submit(ex, 'rts.sessionStep', { step: 1, spawns: ['enemy-1'] });
    const hashBefore = ex.getStateHash();
    const r = await submit(ex, 'rts.sessionStep', {
      step: 2,
      progresses: [{ instanceId: 'enemy-1', pathProgress: 0.5 }],
      damages: [{ instanceId: 'enemy-404', damage: 5 }],
    });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.ENEMY_NOT_FOUND);
    expect(ex.getStateHash()).toBe(hashBefore);
    expect(matchOf(ex).enemies[0]!.pathProgress).toBe(0);
    // Step regression through the batch is named too.
    const r2 = await submit(ex, 'rts.sessionStep', { step: 0 });
    expect(r2.status).toBe('rejected');
    if (r2.status === 'rejected') expect(r2.message).toContain(RTS_ERR.STEP_REGRESSION);
  });

  it('sessionStep fast batch is equivalent to chaining the pure core ops', () => {
    const must = <T,>(r: RtsResult<T>): RtsMatchState => {
      if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
      return r.state;
    };
    let s = must(createRtsMatch(DB));
    s = must(buildTower(s, DB, { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 }));
    s = must(startWave(s, DB, { step: 0 }));
    // Batch 1: spawn + progress + damage + cooldown at step 3.
    const batch1 = { step: 3, spawns: ['enemy-2'], progresses: [{ instanceId: 'enemy-2', pathProgress: 1.5 }], damages: [{ instanceId: 'enemy-2', damage: 12 }], cooldowns: [{ instanceId: 'tower-1', cooldownSteps: 4 }] };
    const fast1 = applyRtsSessionStep(s, DB, batch1);
    let chained = must(registerSpawn(s, DB, { instanceId: 'enemy-2', step: 3 }));
    chained = must(updateEnemyProgress(chained, DB, { instanceId: 'enemy-2', pathProgress: 1.5, step: 3 }));
    chained = must(applyEnemyDamage(chained, DB, { instanceId: 'enemy-2', damage: 12, step: 3 }));
    chained = must(updateTowerCooldown(chained, DB, { instanceId: 'tower-1', cooldownSteps: 4, step: 3 }));
    chained = must(advanceClock(chained, DB, { step: 3 }));
    expect(fast1.ok).toBe(true);
    if (fast1.ok) {
      expect(hashRtsMatch(fast1.state)).toBe(hashRtsMatch(chained));
      expect(fast1.events.map((e) => e.kind)).toEqual(['enemy-spawned', 'enemy-progress', 'enemy-damaged', 'clock-advanced']);
    }
    // Batch 2 after a mid-wave build (re-path branch): sell+rebuild
    // bumps pathVersion, then a progress write re-paths the enemy.
    const s2 = must(buildTower(must(fast1), DB, { defId: 'arrow', cell: 22, settlementId: 'b2', step: 3 }));
    const batch2 = { step: 4, progresses: [{ instanceId: 'enemy-2', pathProgress: 0.25 }] };
    const fast2 = applyRtsSessionStep(s2, DB, batch2);
    const chained2 = must(advanceClock(must(updateEnemyProgress(s2, DB, { instanceId: 'enemy-2', pathProgress: 0.25, step: 4 })), DB, { step: 4 }));
    expect(fast2.ok).toBe(true);
    if (fast2.ok) expect(hashRtsMatch(fast2.state)).toBe(hashRtsMatch(chained2));
    // Failure equivalence: same named code, input untouched.
    const bad = { step: 4, progresses: [{ instanceId: 'enemy-2', pathProgress: 99 }] };
    const fastBad = applyRtsSessionStep(s2, DB, bad);
    const chainedBad = updateEnemyProgress(s2, DB, { instanceId: 'enemy-2', pathProgress: 99, step: 4 });
    expect(fastBad.ok).toBe(false);
    expect(chainedBad.ok).toBe(false);
    if (!fastBad.ok && !chainedBad.ok) expect(fastBad.code).toBe(chainedBad.code);
    expect(validateRtsMatchState(s2, DB)).toEqual([]);
  });

  it('pause freezes the command clock; resume continues at the frozen step', async () => {
    const ex = await seededExecutor();
    await submit(ex, 'rts.startWave', { step: 0 });
    await submit(ex, 'rts.sessionStep', { step: 5, spawns: ['enemy-1'] });
    expect((await submit(ex, 'rts.pause', { step: 5 })).status).toBe('committed');
    let r = await submit(ex, 'rts.sessionStep', { step: 6 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.MATCH_PAUSED);
    r = await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'bp', step: 5 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.MATCH_PAUSED);
    r = await submit(ex, 'rts.resume', { step: 6 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RTS_ERR.MATCH_PAUSED);
    expect((await submit(ex, 'rts.resume', { step: 5 })).status).toBe('committed');
    expect(matchOf(ex).phase).toBe('wave');
    expect((await submit(ex, 'rts.sessionStep', { step: 6 })).status).toBe('committed');
    expect(matchOf(ex).step).toBe(6);
  });

  it('undo/redo restore gold and towers exactly; WAL replay reproduces the match', async () => {
    const ex = await seededExecutor();
    await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 });
    await submit(ex, 'rts.startWave', { step: 0 });
    await submit(ex, 'rts.sessionStep', { step: 1, spawns: ['enemy-2'] });
    const hashAfterSpawn = hashRtsMatch(matchOf(ex));
    const stateAfterSpawn = ex.getStateHash();

    const u = await ex.undo('player');
    expect(u.status).toBe('committed');
    expect(matchOf(ex).enemies).toHaveLength(0);
    expect(matchOf(ex).step).toBe(0);
    const rd = await ex.redo('player');
    expect(rd.status).toBe('committed');
    expect(hashRtsMatch(matchOf(ex))).toBe(hashAfterSpawn);
    expect(ex.getStateHash()).toBe(stateAfterSpawn);

    // WAL replay: the same command stream on a fresh executor
    // reproduces state and match hashes byte-identically.
    const script: Array<[string, Record<string, unknown>]> = [
      ['rts.setDatabase', { database: DB }],
      ['rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 }],
      ['rts.buildTower', { defId: 'arrow', cell: 22, settlementId: 'b2', step: 0 }],
      ['rts.startWave', { step: 0 }],
      ['rts.sessionStep', { step: 1, spawns: ['enemy-3'] }],
      ['rts.sessionStep', { step: 2, progresses: [{ instanceId: 'enemy-3', pathProgress: 1.25 }] }],
      ['rts.pause', { step: 2 }],
      ['rts.resume', { step: 2 }],
      ['rts.sessionStep', { step: 3, damages: [{ instanceId: 'enemy-3', damage: 30 }] }],
      ['rts.enemyKilled', { instanceId: 'enemy-3', settlementId: 'k1', step: 3 }],
      ['rts.sessionStep', { step: 10, spawns: ['enemy-4'] }],
      ['rts.sessionStep', { step: 11, damages: [{ instanceId: 'enemy-4', damage: 30 }] }],
      ['rts.enemyKilled', { instanceId: 'enemy-4', settlementId: 'k2', step: 11 }],
      ['rts.waveCleared', { settlementId: 'wc1', step: 11 }],
      ['rts.sellTower', { instanceId: 'tower-1', settlementId: 's1', step: 11 }],
    ];
    const run = async (): Promise<{ state: string; match: string }> => {
      const e2 = makeExecutor(emptyScene('rts-wal', 'RTS WAL'));
      for (const [type, params] of script) {
        expect((await submit(e2, type, params)).status).toBe('committed');
      }
      return { state: e2.getStateHash(), match: hashRtsMatch(matchOf(e2)) };
    };
    const a = await run();
    const b = await run();
    expect(b).toEqual(a);
  });

  it('scene load deep-validates rts state (forged gold / duplicate anchor refused)', async () => {
    const ex = await seededExecutor();
    await submit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 });
    const scene = ex.getState();
    expect(() => validateSceneData(JSON.parse(serializeScene(scene)) as unknown)).not.toThrow();

    const forgedGold = JSON.parse(serializeScene(scene)) as SceneData;
    rtsAnchorOfScene(forgedGold)!.component.match!.gold = 9999;
    expect(() => validateSceneData(forgedGold)).toThrow(/invalid rts state/);
    expect(() => validateSceneData(forgedGold)).toThrow(new RegExp(RTS_ERR.LEDGER_MISMATCH));

    const forgedDb = JSON.parse(serializeScene(scene)) as SceneData;
    rtsAnchorOfScene(forgedDb)!.component.database!.economy.startGold = 1;
    expect(() => validateSceneData(forgedDb)).toThrow(/invalid rts state/);

    const duplicate = JSON.parse(serializeScene(scene)) as SceneData;
    duplicate.entities['rts-match-2'] = structuredClone(duplicate.entities['rts-match']!);
    duplicate.entities['rts-match-2']!.id = 'rts-match-2';
    expect(() => validateSceneData(duplicate)).toThrow(new RegExp(RTS_ERR.DUPLICATE_MATCH));

    const resurrected = JSON.parse(serializeScene(scene)) as SceneData;
    const m = rtsAnchorOfScene(resurrected)!.component.match!;
    m.enemies.push({
      instanceId: 'enemy-99', defId: 'grunt', hp: 30, maxHp: 30, state: 'alive',
      waveIndex: 0, spawnIndex: 0, spawnCell: 14, spawnStep: 0,
      path: [14, 15, 16, 17, 18, 19, 20], pathVersion: m.pathVersion, pathIndex: 0, pathProgress: 0, cell: 14,
    });
    expect(() => validateSceneData(resurrected)).toThrow(/invalid rts state/);
    expect(stateHash(scene)).toBe(ex.getStateHash());
  });
});

function builtinRegistryTypes(): string[] {
  // CommandRegistry over the builtins (same set the executor uses).
  return new CommandRegistry().types();
}
