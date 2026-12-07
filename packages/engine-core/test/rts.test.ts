// G8 RTS/TD core unit tests: database deep validation with
// named errors, deterministic A*, blocking rule, settlement
// ledger exactly-once + conservation, wave lifecycle, kill/leak
// settlement, win/lose, pause/clock, re-pathing, forged-state
// rejection, and a dual-dataset playthrough. Style mirrors
// racing.test.ts.
import { describe, expect, it } from 'vitest';
import {
  createRtsMatch, buildTower, sellTower, upgradeTower, startWave,
  registerSpawn, applyEnemyDamage, settleKill, settleLeak, clearWave,
  pauseMatch, resumeMatch, advanceClock, updateEnemyProgress,
  updateTowerCooldown, findPath, findPathToBase, computeAllPaths,
  buildSpawnPlan, validateRtsDatabase, validateRtsMatchState,
  assertRtsDatabase, hashRtsMatch, hashRtsDatabase, towerStatsAtLevel,
  towerInvestedAtLevel, maxTowerLevel, enemyPosition, selectTowerTarget,
  rtsCellIndex, RtsError, RTS_ERR,
  type RtsDatabase, type RtsMatchState, type RtsResult,
} from '../src/rts.js';

// Dataset A: 7x5, vertical wall at x=3 with a single gap at
// (3,2)=17. Spawn (0,2)=14, base (6,2)=20.
const DB_A: RtsDatabase = {
  map: {
    width: 7, height: 5,
    blockedCells: [3, 10, 24, 31],
    spawnCells: [14],
    baseCells: [20],
  },
  towers: [
    {
      id: 'arrow', name: 'Arrow Tower', cost: 50, range: 2.5, damage: 10,
      fireIntervalSteps: 5, projectileSpeed: 1, sellRefundRatio: 0.7,
      levels: [
        { cost: 40, damage: 16, range: 3, fireIntervalSteps: 4 },
        { cost: 80, damage: 26, range: 3.5, fireIntervalSteps: 3, projectileSpeed: 1.5 },
      ],
    },
    {
      id: 'cannon', name: 'Cannon', cost: 120, range: 3, damage: 40,
      fireIntervalSteps: 20, projectileSpeed: 0.5, sellRefundRatio: 0.5,
    },
  ],
  enemies: [
    { id: 'grunt', hp: 30, speed: 0.05, reward: 8, baseDamage: 1 },
    { id: 'runner', hp: 15, speed: 0.12, reward: 12, baseDamage: 2 },
  ],
  waves: [
    { id: 'a1', groups: [{ enemyId: 'grunt', count: 3, intervalSteps: 10, spawnIndex: 0 }] },
    {
      id: 'a2',
      groups: [
        { enemyId: 'runner', count: 2, intervalSteps: 5, spawnIndex: 0 },
        { enemyId: 'grunt', count: 2, intervalSteps: 8, spawnIndex: 0, delaySteps: 4 },
      ],
    },
  ],
  economy: { startGold: 200, waveClearBonus: 25, baseHp: 5 },
};

// Dataset B: 9x7, wall at x=4 with gap at (4,3)=31, two spawns
// (0,1)=9 and (0,5)=45 converging on base (8,3)=35.
const DB_B: RtsDatabase = {
  map: {
    width: 9, height: 7,
    blockedCells: [4, 13, 22, 40, 49, 58],
    spawnCells: [9, 45],
    baseCells: [35],
  },
  towers: [
    {
      id: 'frost', name: 'Frost Spire', cost: 60, range: 3, damage: 12,
      fireIntervalSteps: 6, projectileSpeed: 2, sellRefundRatio: 0.5,
      levels: [{ cost: 50, damage: 20, range: 3.5, fireIntervalSteps: 5 }],
    },
  ],
  enemies: [
    { id: 'imp', hp: 20, speed: 0.08, reward: 6, baseDamage: 1 },
    { id: 'brute', hp: 60, speed: 0.03, reward: 15, baseDamage: 3 },
  ],
  waves: [
    {
      groups: [
        { enemyId: 'imp', count: 2, intervalSteps: 6, spawnIndex: 0 },
        { enemyId: 'imp', count: 2, intervalSteps: 6, spawnIndex: 1 },
      ],
    },
    {
      groups: [
        { enemyId: 'brute', count: 1, intervalSteps: 0, spawnIndex: 0 },
        { enemyId: 'imp', count: 3, intervalSteps: 4, spawnIndex: 1, delaySteps: 10 },
      ],
    },
  ],
  economy: { startGold: 150, waveClearBonus: 20, baseHp: 3 },
};

function must<T>(r: RtsResult<T>): RtsMatchState {
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.state;
}
function mustVal<T>(r: RtsResult<T>): T {
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.value as T;
}
function expectFail<T>(r: RtsResult<T>, code: string, before: RtsMatchState): void {
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.code).toBe(code);
  // Rejection purity: the input state is untouched.
  expect(validateRtsMatchState(before, currentDb)).toEqual([]);
}
let currentDb: RtsDatabase = DB_A;
function newMatch(db: RtsDatabase = DB_A): RtsMatchState {
  currentDb = db;
  return must(createRtsMatch(db));
}
function expectValid(state: RtsMatchState, db: RtsDatabase = currentDb): void {
  expect(validateRtsMatchState(state, db)).toEqual([]);
}

/** Start the next wave and kill every enemy; returns cleared state. */
function playWaveKillAll(state: RtsMatchState, db: RtsDatabase, startStep: number): RtsMatchState {
  let s = must(startWave(state, db, { step: startStep }));
  const plan = [...s.spawnPlan!];
  let seq = 0;
  for (const entry of plan) {
    s = must(registerSpawn(s, db, { instanceId: entry.instanceId, step: entry.atStep }));
    const def = db.enemies.find((e) => e.id === entry.enemyDefId)!;
    const dmg = applyEnemyDamage(s, db, { instanceId: entry.instanceId, damage: def.hp, step: entry.atStep });
    expect(mustVal(dmg).lethal).toBe(true);
    s = must(dmg);
    s = must(settleKill(s, db, { instanceId: entry.instanceId, settlementId: `kill-${startStep}-${seq++}`, step: entry.atStep }));
  }
  const endStep = plan[plan.length - 1]!.atStep;
  s = must(clearWave(s, db, { settlementId: `clear-${startStep}`, step: endStep }));
  return s;
}

describe('database validation', () => {
  it('accepts both datasets', () => {
    expect(validateRtsDatabase(DB_A)).toEqual([]);
    expect(validateRtsDatabase(DB_B)).toEqual([]);
    expect(() => assertRtsDatabase(DB_A)).not.toThrow();
  });

  it('names NaN and Infinity values', () => {
    const db = structuredClone(DB_A);
    db.towers[0]!.cost = Number.NaN;
    db.towers[0]!.range = Number.POSITIVE_INFINITY;
    const issues = validateRtsDatabase(db);
    expect(issues.some((i) => i.code === RTS_ERR.NON_FINITE_VALUE && i.message.includes('cost'))).toBe(true);
    expect(issues.some((i) => i.code === RTS_ERR.NON_FINITE_VALUE && i.message.includes('range'))).toBe(true);
  });

  it('rejects out-of-range fields by name', () => {
    const db = structuredClone(DB_A);
    db.map.width = 129;
    db.towers[0]!.sellRefundRatio = 1.5;
    db.towers[0]!.fireIntervalSteps = 0;
    db.enemies[0]!.reward = -1;
    db.waves[0]!.groups[0]!.count = 0;
    db.waves[0]!.groups[0]!.spawnIndex = 3;
    const issues = validateRtsDatabase(db);
    const ranges = issues.filter((i) => i.code === RTS_ERR.OUT_OF_RANGE);
    expect(ranges.length).toBeGreaterThanOrEqual(6);
    expect(issues.some((i) => i.message.includes('spawnIndex'))).toBe(true);
  });

  it('rejects duplicate ids, duplicate cells and out-of-bounds cells', () => {
    const db = structuredClone(DB_A);
    db.towers.push({ ...db.towers[0]! });
    db.enemies.push({ ...db.enemies[0]! });
    db.map.blockedCells.push(3);
    db.map.spawnCells.push(999);
    const issues = validateRtsDatabase(db);
    expect(issues.filter((i) => i.code === RTS_ERR.DUPLICATE_ID)).toHaveLength(2);
    expect(issues.some((i) => i.code === RTS_ERR.DUPLICATE_CELL)).toBe(true);
    expect(issues.some((i) => i.code === RTS_ERR.CELL_OUT_OF_BOUNDS)).toBe(true);
  });

  it('rejects spawn/base on blocked cells and spawn==base', () => {
    const onBlocked = structuredClone(DB_A);
    onBlocked.map.spawnCells = [3];
    expect(validateRtsDatabase(onBlocked).some((i) => i.code === RTS_ERR.SPAWN_ON_BLOCKED)).toBe(true);
    const baseBlocked = structuredClone(DB_A);
    baseBlocked.map.baseCells = [10];
    expect(validateRtsDatabase(baseBlocked).some((i) => i.code === RTS_ERR.BASE_ON_BLOCKED)).toBe(true);
    const overlap = structuredClone(DB_A);
    overlap.map.baseCells = [14];
    expect(validateRtsDatabase(overlap).some((i) => i.code === RTS_ERR.SPAWN_EQUALS_BASE)).toBe(true);
  });

  it('rejects unknown enemy references and empty waves', () => {
    const db = structuredClone(DB_A);
    db.waves[0]!.groups[0]!.enemyId = 'ghost';
    db.waves.push({ groups: [] });
    const issues = validateRtsDatabase(db);
    expect(issues.some((i) => i.code === RTS_ERR.UNKNOWN_ENEMY_REF)).toBe(true);
    expect(issues.some((i) => i.code === RTS_ERR.EMPTY_WAVE)).toBe(true);
  });

  it('rejects a statically sealed map with RTS_NO_PATH', () => {
    const db = structuredClone(DB_A);
    db.map.blockedCells.push(17);
    expect(validateRtsDatabase(db).some((i) => i.code === RTS_ERR.NO_PATH)).toBe(true);
  });

  it('assertRtsDatabase throws RtsError carrying the named code', () => {
    const db = structuredClone(DB_A);
    db.waves[0]!.groups[0]!.enemyId = 'ghost';
    try {
      assertRtsDatabase(db);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(RtsError);
      expect((e as RtsError).code).toBe(RTS_ERR.UNKNOWN_ENEMY_REF);
    }
  });

  it('createRtsMatch refuses an invalid database', () => {
    const db = structuredClone(DB_A);
    db.map.spawnCells = [];
    const r = createRtsMatch(db);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RTS_ERR.EMPTY_COLLECTION);
  });
});

describe('pathfinding', () => {
  it('finds a stepwise-adjacent path that never crosses blocked cells', () => {
    const r = findPath(DB_A, 14, 20);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.cells[0]).toBe(14);
    expect(r.cells[r.cells.length - 1]).toBe(20);
    const blocked = new Set(DB_A.map.blockedCells);
    for (const [i, cell] of r.cells.entries()) {
      expect(blocked.has(cell)).toBe(false);
      if (i > 0) {
        const a = r.cells[i - 1]!;
        const dist = Math.abs((a % 7) - (cell % 7)) + Math.abs(Math.floor(a / 7) - Math.floor(cell / 7));
        expect(dist).toBe(1);
      }
    }
    expect(r.cells).toContain(17); // must pass the only gap
  });

  it('fails by name when no path exists', () => {
    const r = findPath(DB_A, 14, 20, new Set([17]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RTS_ERR.NO_PATH);
    const oob = findPath(DB_A, -1, 20);
    expect(oob.ok).toBe(false);
    if (!oob.ok) expect(oob.code).toBe(RTS_ERR.CELL_OUT_OF_BOUNDS);
  });

  it('breaks ties deterministically by (f, h, cell index)', () => {
    const open: RtsDatabase = {
      ...DB_A,
      map: { width: 3, height: 3, blockedCells: [], spawnCells: [0], baseCells: [8] },
    };
    const r = findPath(open, 0, 8);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.cells).toEqual([0, 1, 2, 5, 8]);
    const again = findPath(open, 0, 8);
    expect(again).toEqual(r);
  });

  it('findPathToBase picks the shortest route and computeAllPaths verifies spawns', () => {
    const r = findPathToBase(DB_B, 45);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.baseCell).toBe(35);
      expect(r.cells).toContain(31);
    }
    const all = computeAllPaths(DB_B, []);
    expect(all.ok).toBe(true);
    if (all.ok) expect(all.paths).toHaveLength(2);
    const sealed = computeAllPaths(DB_B, [{
      instanceId: 'tower-1', defId: 'frost', cell: 31, level: 0, cooldownSteps: 0, investedGold: 60,
    }]);
    expect(sealed.ok).toBe(false);
    if (!sealed.ok) expect(sealed.code).toBe(RTS_ERR.NO_PATH);
  });
});

describe('match creation and hashing', () => {
  it('creates the documented initial state', () => {
    const s = newMatch();
    expect(s.phase).toBe('build');
    expect(s.gold).toBe(200);
    expect(s.baseHp).toBe(5);
    expect(s.waveIndex).toBe(0);
    expect(s.step).toBe(0);
    expect(s.pathVersion).toBe(1);
    expect(s.databaseHash).toBe(hashRtsDatabase(DB_A));
    expectValid(s);
  });

  it('hash is stable across JSON round-trips', () => {
    let s = newMatch();
    s = must(buildTower(s, DB_A, { defId: 'arrow', cell: 6, settlementId: 'b1', step: 0 }));
    const roundTripped = JSON.parse(JSON.stringify(s)) as RtsMatchState;
    expect(hashRtsMatch(roundTripped)).toBe(hashRtsMatch(s));
    expectValid(roundTripped);
  });

  it('rejects operations against a different database', () => {
    const s = newMatch();
    const r = buildTower(s, DB_B, { defId: 'frost', cell: 23, settlementId: 'x', step: 0 });
    expectFail(r, RTS_ERR.DATABASE_MISMATCH, s);
  });
});

describe('tower build / sell / upgrade', () => {
  it('builds with settlement, pathVersion bump and input purity', () => {
    const s0 = newMatch();
    const before = hashRtsMatch(s0);
    const r = buildTower(s0, DB_A, { defId: 'arrow', cell: 6, settlementId: 'b1', step: 3 });
    const s = must(r);
    expect(mustVal(r).instanceId).toBe('tower-1');
    expect(s.gold).toBe(150);
    expect(s.pathVersion).toBe(2);
    expect(s.step).toBe(3);
    expect(s.towers[0]).toMatchObject({ defId: 'arrow', cell: 6, level: 0, investedGold: 50 });
    expect(s.settlements).toEqual([{ settlementId: 'b1', kind: 'build', amount: -50, step: 3, refId: 'tower-1' }]);
    expect(hashRtsMatch(s0)).toBe(before); // pure: input untouched
    expectValid(s);
  });

  it('duplicate build settlement is exactly-once', () => {
    let s = newMatch();
    s = must(buildTower(s, DB_A, { defId: 'arrow', cell: 6, settlementId: 'b1', step: 0 }));
    const hashAfter = hashRtsMatch(s);
    const dup = buildTower(s, DB_A, { defId: 'arrow', cell: 6, settlementId: 'b1', step: 0 });
    expect(dup.ok).toBe(true);
    if (dup.ok) {
      expect(dup.duplicate).toBe(true);
      expect(hashRtsMatch(dup.state)).toBe(hashAfter);
      expect(dup.state.gold).toBe(150);
    }
    const reuse = buildTower(s, DB_A, { defId: 'arrow', cell: 7, settlementId: 'b1', step: 0 });
    expectFail(reuse, RTS_ERR.SETTLEMENT_ID_REUSE, s);
    const crossKind = sellTower(s, DB_A, { instanceId: 'tower-1', settlementId: 'b1', step: 0 });
    expectFail(crossKind, RTS_ERR.SETTLEMENT_ID_REUSE, s);
  });

  it('rejects illegal builds by name with zero state change', () => {
    const s = newMatch();
    const hash = hashRtsMatch(s);
    const cases: Array<[ReturnType<typeof buildTower>, string]> = [
      [buildTower(s, DB_A, { defId: 'ghost', cell: 6, settlementId: 'e1', step: 0 }), RTS_ERR.UNKNOWN_TOWER_DEF],
      [buildTower(s, DB_A, { defId: 'arrow', cell: 999, settlementId: 'e2', step: 0 }), RTS_ERR.CELL_OUT_OF_BOUNDS],
      [buildTower(s, DB_A, { defId: 'arrow', cell: 3, settlementId: 'e3', step: 0 }), RTS_ERR.CELL_NOT_BUILDABLE],
      [buildTower(s, DB_A, { defId: 'arrow', cell: 14, settlementId: 'e4', step: 0 }), RTS_ERR.CELL_NOT_BUILDABLE],
      [buildTower(s, DB_A, { defId: 'arrow', cell: 20, settlementId: 'e5', step: 0 }), RTS_ERR.CELL_NOT_BUILDABLE],
      [buildTower(s, DB_A, { defId: 'arrow', cell: 17, settlementId: 'e6', step: 0 }), RTS_ERR.PATH_WOULD_BLOCK],
    ];
    for (const [r, code] of cases) {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe(code);
    }
    expect(hashRtsMatch(s)).toBe(hash);
    const s2 = must(buildTower(s, DB_A, { defId: 'arrow', cell: 6, settlementId: 'b1', step: 0 }));
    expectFail(buildTower(s2, DB_A, { defId: 'arrow', cell: 6, settlementId: 'b2', step: 0 }), RTS_ERR.CELL_OCCUPIED, s2);
    // Gold: 150 left; cannon 120 ok, then arrow 50 unaffordable.
    const s3 = must(buildTower(s2, DB_A, { defId: 'cannon', cell: 7, settlementId: 'b3', step: 0 }));
    expect(s3.gold).toBe(30);
    expectFail(buildTower(s3, DB_A, { defId: 'arrow', cell: 8, settlementId: 'b4', step: 0 }), RTS_ERR.INSUFFICIENT_GOLD, s3);
  });

  it('upgrades through the levels table and sells at the refund ratio', () => {
    let s = newMatch();
    s = must(buildTower(s, DB_A, { defId: 'arrow', cell: 6, settlementId: 'b1', step: 0 }));
    const def = DB_A.towers[0]!;
    expect(maxTowerLevel(def)).toBe(2);
    expect(towerStatsAtLevel(def, 0)).toMatchObject({ damage: 10, range: 2.5, fireIntervalSteps: 5 });
    s = must(upgradeTower(s, DB_A, { instanceId: 'tower-1', settlementId: 'u1', step: 1 }));
    expect(s.towers[0]!.level).toBe(1);
    expect(s.towers[0]!.investedGold).toBe(90);
    expect(towerStatsAtLevel(def, 1)).toMatchObject({ damage: 16, range: 3, fireIntervalSteps: 4, projectileSpeed: 1 });
    const dupUp = upgradeTower(s, DB_A, { instanceId: 'tower-1', settlementId: 'u1', step: 1 });
    expect(dupUp.ok && dupUp.duplicate).toBe(true);
    s = must(upgradeTower(s, DB_A, { instanceId: 'tower-1', settlementId: 'u2', step: 2 }));
    expect(s.towers[0]!.investedGold).toBe(towerInvestedAtLevel(def, 2));
    expect(towerStatsAtLevel(def, 2).projectileSpeed).toBe(1.5);
    expectFail(upgradeTower(s, DB_A, { instanceId: 'tower-1', settlementId: 'u3', step: 3 }), RTS_ERR.MAX_LEVEL, s);
    expect(s.gold).toBe(200 - 50 - 40 - 80);
    const pvBefore = s.pathVersion;
    const sold = sellTower(s, DB_A, { instanceId: 'tower-1', settlementId: 's1', step: 4 });
    expect(mustVal(sold).refund).toBe(119); // floor(170 * 0.7), IEEE-safe
    s = must(sold);
    expect(s.gold).toBe(30 + 119);
    expect(s.towers).toHaveLength(0);
    expect(s.pathVersion).toBe(pvBefore + 1);
    const dupSell = sellTower(s, DB_A, { instanceId: 'tower-1', settlementId: 's1', step: 4 });
    expect(dupSell.ok && dupSell.duplicate).toBe(true);
    expectFail(sellTower(s, DB_A, { instanceId: 'tower-1', settlementId: 's2', step: 5 }), RTS_ERR.TOWER_NOT_FOUND, s);
    expectValid(s);
  });

  it('updateTowerCooldown writes session cooldowns', () => {
    let s = newMatch();
    s = must(buildTower(s, DB_A, { defId: 'arrow', cell: 6, settlementId: 'b1', step: 0 }));
    s = must(updateTowerCooldown(s, DB_A, { instanceId: 'tower-1', cooldownSteps: 4, step: 1 }));
    expect(s.towers[0]!.cooldownSteps).toBe(4);
    expectFail(updateTowerCooldown(s, DB_A, { instanceId: 'tower-9', cooldownSteps: 1, step: 1 }), RTS_ERR.TOWER_NOT_FOUND, s);
    expectValid(s);
  });
});

describe('wave lifecycle', () => {
  it('generates the spawn plan with sequential groups, delays and pre-allocated ids', () => {
    const { entries, nextSeq } = buildSpawnPlan(DB_A, 1, 100, 5);
    // runner x2 @100,105; cursor 110 + delay 4 = 114; grunt @114,122.
    expect(entries.map((e) => e.atStep)).toEqual([100, 105, 114, 122]);
    expect(entries.map((e) => e.enemyDefId)).toEqual(['runner', 'runner', 'grunt', 'grunt']);
    expect(entries.map((e) => e.instanceId)).toEqual(['enemy-5', 'enemy-6', 'enemy-7', 'enemy-8']);
    expect(nextSeq).toBe(9);
  });

  it('runs spawn -> damage -> kill -> clear with exactly-once settlements', () => {
    let s = newMatch();
    s = must(buildTower(s, DB_A, { defId: 'arrow', cell: 11, settlementId: 'b1', step: 0 }));
    s = must(startWave(s, DB_A, { step: 10 }));
    expect(s.phase).toBe('wave');
    expect(s.spawnPlan!.map((e) => e.atStep)).toEqual([10, 20, 30]);
    expect(s.spawnPlan![0]!.instanceId).toBe('enemy-2'); // tower-1 consumed seq 1
    expect(s.waveEnemiesRemaining).toBe(3);
    expectFail(startWave(s, DB_A, { step: 10 }), RTS_ERR.WAVE_ALREADY_ACTIVE, s);

    const first = s.spawnPlan![0]!.instanceId;
    expectFail(registerSpawn(s, DB_A, { instanceId: first, step: 9 }), RTS_ERR.STEP_REGRESSION, s);
    expectFail(registerSpawn(s, DB_A, { instanceId: 'enemy-99', step: 10 }), RTS_ERR.SPAWN_NOT_PLANNED, s);
    expectFail(registerSpawn(s, DB_A, { instanceId: s.spawnPlan![1]!.instanceId, step: 10 }), RTS_ERR.SPAWN_TOO_EARLY, s);
    s = must(registerSpawn(s, DB_A, { instanceId: first, step: 10 }));
    expect(s.enemies[0]).toMatchObject({ defId: 'grunt', hp: 30, state: 'alive', cell: 14, spawnStep: 10 });
    expect(s.enemies[0]!.path).toEqual([14, 15, 16, 17, 18, 19, 20]);
    expectFail(registerSpawn(s, DB_A, { instanceId: first, step: 10 }), RTS_ERR.SPAWN_DUPLICATE, s);
    expectValid(s);

    expectFail(settleKill(s, DB_A, { instanceId: first, settlementId: 'k0', step: 10 }), RTS_ERR.ENEMY_NOT_DEAD, s);
    expectFail(applyEnemyDamage(s, DB_A, { instanceId: first, damage: 0, step: 10 }), RTS_ERR.INVALID_DAMAGE, s);
    expectFail(applyEnemyDamage(s, DB_A, { instanceId: first, damage: Number.NaN, step: 10 }), RTS_ERR.INVALID_DAMAGE, s);
    const hurt = applyEnemyDamage(s, DB_A, { instanceId: first, damage: 12, step: 11 });
    expect(mustVal(hurt)).toEqual({ lethal: false, hpAfter: 18 });
    s = must(hurt);
    const killShot = applyEnemyDamage(s, DB_A, { instanceId: first, damage: 100, step: 12 });
    expect(mustVal(killShot)).toEqual({ lethal: true, hpAfter: 0 });
    s = must(killShot);
    expectFail(settleLeak(s, DB_A, { instanceId: first, settlementId: 'l0', step: 12 }), RTS_ERR.ENEMY_ALREADY_DEAD, s);
    const goldBefore = s.gold;
    s = must(settleKill(s, DB_A, { instanceId: first, settlementId: 'k1', step: 12 }));
    expect(s.gold).toBe(goldBefore + 8);
    expect(s.enemies[0]!.state).toBe('killed');
    expect(s.waveEnemiesRemaining).toBe(2);
    const dupKill = settleKill(s, DB_A, { instanceId: first, settlementId: 'k1', step: 12 });
    expect(dupKill.ok && dupKill.duplicate).toBe(true);
    expectFail(settleKill(s, DB_A, { instanceId: first, settlementId: 'k2', step: 12 }), RTS_ERR.ENEMY_TERMINAL, s);
    expectFail(applyEnemyDamage(s, DB_A, { instanceId: first, damage: 1, step: 12 }), RTS_ERR.ENEMY_TERMINAL, s);
    expectFail(clearWave(s, DB_A, { settlementId: 'c0', step: 12 }), RTS_ERR.WAVE_NOT_CLEARED, s);
    expectValid(s);

    // Finish the wave.
    for (const entry of s.spawnPlan!.slice(1)) {
      s = must(registerSpawn(s, DB_A, { instanceId: entry.instanceId, step: entry.atStep }));
      s = must(applyEnemyDamage(s, DB_A, { instanceId: entry.instanceId, damage: 30, step: entry.atStep }));
      s = must(settleKill(s, DB_A, { instanceId: entry.instanceId, settlementId: `k-${entry.instanceId}`, step: entry.atStep }));
    }
    const goldPreClear = s.gold;
    const cleared = clearWave(s, DB_A, { settlementId: 'c1', step: 30 });
    expect(mustVal(cleared).won).toBe(false);
    s = must(cleared);
    expect(s.phase).toBe('build');
    expect(s.waveIndex).toBe(1);
    expect(s.gold).toBe(goldPreClear + 25);
    expect(s.spawnPlan).toBeNull();
    const dupClear = clearWave(s, DB_A, { settlementId: 'c1', step: 30 });
    expect(dupClear.ok && dupClear.duplicate).toBe(true);
    expectFail(clearWave(s, DB_A, { settlementId: 'c2', step: 30 }), RTS_ERR.NO_ACTIVE_WAVE, s);
    expectValid(s);
  });

  it('allows building during a wave and re-paths living enemies', () => {
    let s = newMatch();
    s = must(startWave(s, DB_A, { step: 0 }));
    const id = s.spawnPlan![0]!.instanceId;
    s = must(registerSpawn(s, DB_A, { instanceId: id, step: 0 }));
    s = must(updateEnemyProgress(s, DB_A, { instanceId: id, pathProgress: 2.5, step: 5 }));
    expect(s.enemies[0]!.cell).toBe(16);
    expect(enemyPosition(DB_A, s.enemies[0]!)).toEqual({ x: 2.5, y: 2 });
    expectFail(updateEnemyProgress(s, DB_A, { instanceId: id, pathProgress: 2, step: 6 }), RTS_ERR.PROGRESS_REGRESSION, s);
    expectFail(updateEnemyProgress(s, DB_A, { instanceId: id, pathProgress: 99, step: 6 }), RTS_ERR.PROGRESS_OUT_OF_RANGE, s);
    // Tower on the enemy's cell is occupied; tower ahead on the
    // route at (5,1)=12 forces a re-path through (5,2) still.
    expectFail(buildTower(s, DB_A, { defId: 'arrow', cell: 16, settlementId: 'bx', step: 6 }), RTS_ERR.CELL_OCCUPIED, s);
    s = must(buildTower(s, DB_A, { defId: 'arrow', cell: 12, settlementId: 'b1', step: 6 }));
    expect(s.pathVersion).toBe(2);
    s = must(updateEnemyProgress(s, DB_A, { instanceId: id, pathProgress: 0.5, step: 7 }));
    expect(s.enemies[0]!.pathVersion).toBe(2);
    expect(s.enemies[0]!.path[0]).toBe(16); // re-pathed from current cell
    expect(s.enemies[0]!.path).not.toContain(12);
    expectValid(s);
  });

  it('rejects a build that strands a living enemy even when spawns keep a route', () => {
    // 9x5 twin-corridor map: north row y=1, south row y=3,
    // connectors at x=0 and x=8 on y=2. Spawn (0,2)=18, base (8,2)=26.
    const blocked: number[] = [];
    for (let x = 0; x < 9; x++) blocked.push(x, 36 + x);
    for (let x = 1; x < 8; x++) blocked.push(18 + x);
    const db: RtsDatabase = {
      map: { width: 9, height: 5, blockedCells: blocked, spawnCells: [18], baseCells: [26] },
      towers: DB_A.towers, enemies: DB_A.enemies,
      waves: [{ groups: [{ enemyId: 'grunt', count: 1, intervalSteps: 0, spawnIndex: 0 }] }],
      economy: { startGold: 500, waveClearBonus: 0, baseHp: 5 },
    };
    let s = newMatch(db);
    s = must(startWave(s, db, { step: 0 }));
    const id = s.spawnPlan![0]!.instanceId;
    s = must(registerSpawn(s, db, { instanceId: id, step: 0 }));
    expect(s.enemies[0]!.path).toEqual([18, 9, 10, 11, 12, 13, 14, 15, 16, 17, 26]);
    s = must(updateEnemyProgress(s, db, { instanceId: id, pathProgress: 5, step: 5 }));
    expect(s.enemies[0]!.cell).toBe(13);
    // Tower ahead at (6,1)=15: enemy can still backtrack south.
    s = must(buildTower(s, db, { defId: 'arrow', cell: 15, settlementId: 'b1', step: 6 }));
    // Tower behind at (2,1)=11 would seal the enemy in the
    // north corridor segment: spawn keeps the south route, but
    // the enemy is stranded.
    expectFail(buildTower(s, db, { defId: 'arrow', cell: 11, settlementId: 'b2', step: 7 }), RTS_ERR.PATH_WOULD_BLOCK, s);
    expectValid(s, db);
  });

  it('selectTowerTarget picks the furthest-progressed enemy in range', () => {
    let s = newMatch();
    s = must(buildTower(s, DB_A, { defId: 'arrow', cell: 11, settlementId: 'b1', step: 0 }));
    s = must(startWave(s, DB_A, { step: 0 }));
    const [a, b] = s.spawnPlan!.map((e) => e.instanceId);
    s = must(registerSpawn(s, DB_A, { instanceId: a!, step: 0 }));
    s = must(registerSpawn(s, DB_A, { instanceId: b!, step: 10 }));
    s = must(updateEnemyProgress(s, DB_A, { instanceId: a!, pathProgress: 3, step: 10 }));
    s = must(updateEnemyProgress(s, DB_A, { instanceId: b!, pathProgress: 4, step: 10 }));
    expect(selectTowerTarget(s, DB_A, 'tower-1')).toBe(b);
    s = must(updateEnemyProgress(s, DB_A, { instanceId: a!, pathProgress: 5, step: 11 }));
    expect(selectTowerTarget(s, DB_A, 'tower-1')).toBe(a);
    expect(selectTowerTarget(s, DB_A, 'tower-99')).toBeNull();
    expectValid(s);
  });
});

describe('leaks, loss and victory', () => {
  it('settles a leak exactly once and loses at baseHp <= 0', () => {
    let s = newMatch();
    s = must(startWave(s, DB_A, { step: 0 }));
    const id = s.spawnPlan![0]!.instanceId;
    s = must(registerSpawn(s, DB_A, { instanceId: id, step: 0 }));
    s = must(updateEnemyProgress(s, DB_A, { instanceId: id, pathProgress: 6, step: 20 }));
    expect(s.enemies[0]!.cell).toBe(20);
    const leak = settleLeak(s, DB_A, { instanceId: id, settlementId: 'l1', step: 20 });
    expect(mustVal(leak)).toEqual({ baseHpAfter: 4, lost: false });
    s = must(leak);
    expect(s.enemies[0]!.state).toBe('leaked');
    expect(s.baseHp).toBe(4);
    const dup = settleLeak(s, DB_A, { instanceId: id, settlementId: 'l1', step: 20 });
    expect(dup.ok && dup.duplicate).toBe(true);
    expectFail(settleLeak(s, DB_A, { instanceId: id, settlementId: 'l2', step: 20 }), RTS_ERR.ENEMY_TERMINAL, s);
    expectFail(settleKill(s, DB_A, { instanceId: id, settlementId: 'l1', step: 20 }), RTS_ERR.SETTLEMENT_ID_REUSE, s);
    expectValid(s);
  });

  it('loses the match when leaks drain the base', () => {
    const db = structuredClone(DB_A);
    db.economy.baseHp = 2;
    let s = newMatch(db);
    s = must(startWave(s, db, { step: 0 }));
    for (const entry of s.spawnPlan!.slice(0, 2)) {
      s = must(registerSpawn(s, db, { instanceId: entry.instanceId, step: entry.atStep }));
      s = must(settleLeak(s, db, { instanceId: entry.instanceId, settlementId: `l-${entry.instanceId}`, step: entry.atStep }));
    }
    expect(s.phase).toBe('lost');
    expect(s.baseHp).toBe(0);
    expectFail(buildTower(s, db, { defId: 'arrow', cell: 6, settlementId: 'b9', step: 20 }), RTS_ERR.MATCH_FINISHED, s);
    expectFail(pauseMatch(s, db, { step: 20 }), RTS_ERR.MATCH_FINISHED, s);
    expectValid(s, db);
  });

  it('wins after clearing the final wave (dataset A full playthrough)', () => {
    let s = newMatch();
    s = must(buildTower(s, DB_A, { defId: 'arrow', cell: 11, settlementId: 'b1', step: 0 }));
    s = playWaveKillAll(s, DB_A, 10);
    expect(s.phase).toBe('build');
    expect(s.waveIndex).toBe(1);
    s = playWaveKillAll(s, DB_A, 100);
    expect(s.phase).toBe('won');
    expect(s.waveIndex).toBe(2);
    // Ledger: 200 - 50 build + 3*8 kills + 25 bonus + 2*12 + 2*8 kills + 25 bonus.
    expect(s.gold).toBe(200 - 50 + 24 + 25 + 24 + 16 + 25);
    expect(s.gold).toBe(DB_A.economy.startGold + s.settlements.reduce((a, x) => a + x.amount, 0));
    expectFail(startWave(s, DB_A, { step: 200 }), RTS_ERR.MATCH_FINISHED, s);
    expectValid(s);
  });

  it('dual dataset: dataset B playthrough reaches won', () => {
    let s = newMatch(DB_B);
    s = must(buildTower(s, DB_B, { defId: 'frost', cell: 23, settlementId: 'b1', step: 0 }));
    s = must(upgradeTower(s, DB_B, { instanceId: 'tower-1', settlementId: 'u1', step: 0 }));
    s = playWaveKillAll(s, DB_B, 10);
    expect(s.phase).toBe('build');
    // Wave 1 spawns came from both spawn points.
    expect(new Set(s.enemies.map((e) => e.spawnIndex))).toEqual(new Set([0, 1]));
    s = playWaveKillAll(s, DB_B, 200);
    expect(s.phase).toBe('won');
    expect(s.baseHp).toBe(3);
    expectValid(s, DB_B);
  });
});

describe('pause and clock', () => {
  it('freezes the clock while paused and resumes to the prior phase', () => {
    let s = newMatch();
    s = must(startWave(s, DB_A, { step: 5 }));
    s = must(pauseMatch(s, DB_A, { step: 7 }));
    expect(s.phase).toBe('paused');
    expect(s.pausedFrom).toBe('wave');
    expectFail(buildTower(s, DB_A, { defId: 'arrow', cell: 6, settlementId: 'b1', step: 7 }), RTS_ERR.MATCH_PAUSED, s);
    expectFail(advanceClock(s, DB_A, { step: 8 }), RTS_ERR.MATCH_PAUSED, s);
    expectFail(resumeMatch(s, DB_A, { step: 8 }), RTS_ERR.MATCH_PAUSED, s);
    expectFail(pauseMatch(s, DB_A, { step: 7 }), RTS_ERR.WRONG_PHASE, s);
    s = must(resumeMatch(s, DB_A, { step: 7 }));
    expect(s.phase).toBe('wave');
    expect(s.pausedFrom).toBeNull();
    s = must(advanceClock(s, DB_A, { step: 9 }));
    expect(s.step).toBe(9);
    expectFail(advanceClock(s, DB_A, { step: 8 }), RTS_ERR.STEP_REGRESSION, s);
    expectFail(buildTower(s, DB_A, { defId: 'arrow', cell: 6, settlementId: 'b2', step: 8 }), RTS_ERR.STEP_REGRESSION, s);
    expectValid(s);
  });

  it('same operation sequence replays to the identical hash', () => {
    const run = (): RtsMatchState => {
      let s = newMatch();
      s = must(buildTower(s, DB_A, { defId: 'arrow', cell: 11, settlementId: 'b1', step: 0 }));
      s = playWaveKillAll(s, DB_A, 10);
      return s;
    };
    expect(hashRtsMatch(run())).toBe(hashRtsMatch(run()));
  });
});

describe('forged-state rejection', () => {
  function midGame(): RtsMatchState {
    let s = newMatch();
    s = must(buildTower(s, DB_A, { defId: 'arrow', cell: 11, settlementId: 'b1', step: 0 }));
    s = must(startWave(s, DB_A, { step: 10 }));
    const id = s.spawnPlan![0]!.instanceId;
    s = must(registerSpawn(s, DB_A, { instanceId: id, step: 10 }));
    s = must(applyEnemyDamage(s, DB_A, { instanceId: id, damage: 30, step: 11 }));
    s = must(settleKill(s, DB_A, { instanceId: id, settlementId: 'k1', step: 11 }));
    expectValid(s);
    return s;
  }
  const codes = (s: RtsMatchState): string[] => validateRtsMatchState(s, DB_A).map((i) => i.code);

  it('rejects ledger tampering', () => {
    const s = midGame();
    const goldUp = structuredClone(s);
    goldUp.gold += 1;
    expect(codes(goldUp)).toContain(RTS_ERR.LEDGER_MISMATCH);
    const amountUp = structuredClone(s);
    amountUp.settlements[0]!.amount = -1;
    expect(codes(amountUp)).toContain(RTS_ERR.LEDGER_MISMATCH);
    const dupSettlement = structuredClone(s);
    dupSettlement.settlements.push({ ...dupSettlement.settlements[0]! });
    expect(codes(dupSettlement)).toContain(RTS_ERR.LEDGER_MISMATCH);
  });

  it('rejects baseHp and pathVersion forgery', () => {
    const s = midGame();
    const hp = structuredClone(s);
    hp.baseHp += 1;
    expect(codes(hp)).toContain(RTS_ERR.BASE_HP_MISMATCH);
    const pv = structuredClone(s);
    pv.pathVersion += 1;
    expect(codes(pv)).toContain(RTS_ERR.STATE_INCONSISTENT);
  });

  it('rejects resurrected and double-terminal enemies', () => {
    const s = midGame();
    const revived = structuredClone(s);
    revived.enemies[0]!.state = 'alive';
    revived.enemies[0]!.hp = 30;
    expect(codes(revived)).toContain(RTS_ERR.TERMINAL_INCONSISTENT);
    const hpForged = structuredClone(s);
    hpForged.enemies[0]!.hp = 5;
    expect(codes(hpForged)).toContain(RTS_ERR.TERMINAL_INCONSISTENT);
    const leakedToo = structuredClone(s);
    leakedToo.leakRecords.push({ settlementId: 'fake', instanceId: leakedToo.enemies[0]!.instanceId, baseDamage: 1, step: 11 });
    expect(codes(leakedToo)).toContain(RTS_ERR.TERMINAL_INCONSISTENT);
  });

  it('rejects registry forgery: duplicate ids, shared cells, seq reuse', () => {
    const s = midGame();
    const dupId = structuredClone(s);
    dupId.towers.push({ ...dupId.towers[0]!, cell: 6 });
    expect(codes(dupId)).toContain(RTS_ERR.DUPLICATE_INSTANCE);
    const sharedCell = structuredClone(s);
    sharedCell.towers.push({ ...sharedCell.towers[0]!, instanceId: 'tower-99' });
    sharedCell.nextInstanceSeq = 100;
    expect(codes(sharedCell)).toContain(RTS_ERR.CELL_OCCUPIED);
    const seqReuse = structuredClone(s);
    seqReuse.nextInstanceSeq = 1;
    expect(codes(seqReuse)).toContain(RTS_ERR.DUPLICATE_INSTANCE);
  });

  it('rejects route and spawn-plan forgery', () => {
    const s = midGame();
    const badPath = structuredClone(s);
    badPath.enemies[0]!.path = [14, 3, 20];
    badPath.enemies[0]!.pathIndex = 0;
    badPath.enemies[0]!.pathProgress = 0;
    badPath.enemies[0]!.cell = 14;
    expect(codes(badPath)).toContain(RTS_ERR.PATH_INVALID);
    const badPlan = structuredClone(s);
    badPlan.spawnPlan![1]!.atStep += 1;
    expect(codes(badPlan)).toContain(RTS_ERR.STATE_INCONSISTENT);
    const badRemaining = structuredClone(s);
    badRemaining.waveEnemiesRemaining = 0;
    expect(codes(badRemaining)).toContain(RTS_ERR.STATE_INCONSISTENT);
    const badHash = structuredClone(s);
    badHash.databaseHash = 'deadbeef';
    expect(codes(badHash)).toContain(RTS_ERR.DATABASE_MISMATCH);
  });

  it('rejects a forged won phase', () => {
    const s = midGame();
    const forged = structuredClone(s);
    forged.phase = 'won';
    expect(codes(forged)).toContain(RTS_ERR.STATE_INCONSISTENT);
  });
});

describe('cell helpers', () => {
  it('rtsCellIndex matches y*width+x', () => {
    expect(rtsCellIndex(DB_A.map, 3, 2)).toBe(17);
    expect(rtsCellIndex(DB_B.map, 4, 3)).toBe(31);
  });
});
