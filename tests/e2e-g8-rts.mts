// G8 RTS/tower-defense E2E (2.3.0 U4): bridge #41 special tests
// RTS-01..17 — pathfinding legality, explicit no-path failure,
// would-block build rejection, mid-wave re-pathing, deterministic
// stuck/unstuck, exactly-once economy, illegal-build refusals,
// registry uniqueness against forged states, wave idempotence,
// deterministic replay, snapshot/restore continuity (both
// samples), M18/M28 + SIGKILL WAL recovery, corrupt-save refusal,
// dual-dataset autoBot playthroughs, 100/300-enemy scale
// baseline, concurrent-command serialization, and the competitive
// NOT VERIFIED registration boundary.
//
//   TMPDIR=$PWD/.tmp ./node_modules/.bin/tsx tests/e2e-g8-rts.mts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence,
  serializeScene, deserializeScene, validateSceneData, stateHash,
  createRtsMatch, findPath, findPathToBase, computeAllPaths,
  hashRtsMatch, hashRtsDatabase, validateRtsMatchState, validateRtsDatabase,
  rtsAnchorOfScene, canonicalStringify, sha256Hex, RTS_ERR,
  type CommandEnvelope, type RtsDatabase, type RtsMatchState, type SceneData,
  type TowerInstance,
} from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';
import { BackupStore } from '../packages/versioning/src/index.js';
import { RtsSession, RTS_SESSION_ERR, type RtsSnapshot } from '../packages/runtime/src/index.js';
import {
  runRtsAutoBot, encodeRtsSaveSlice, decodeRtsSaveSlice, RTS_SAVE_ERR,
  type RtsBotResult, type RtsBotSessionLike,
} from '../packages/rts/src/index.js';
import {
  buildEmberScene, buildFrostScene, EMBER_DB, FROST_DB,
  EMBER_BOT_PLAN, FROST_BOT_PLAN,
} from '../tools/build-g8-sample.mts';

const evidence: Record<string, Record<string, unknown>> = {};
const notes: string[] = [];
let failures = 0;
function assert(cond: boolean, label: string): void {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.error(`  ✗ FAIL: ${label}`); }
}
async function section(id: string, title: string, fn: () => Promise<void>): Promise<void> {
  console.log(`\n== ${id}: ${title} ==`);
  const before = failures;
  try {
    await fn();
  } catch (err) {
    failures++;
    console.error(`  ✗ FAIL: ${id} threw: ${(err as Error).message}`);
    evidence[id] = { ...(evidence[id] ?? {}), error: (err as Error).message };
  }
  evidence[id] = { ...(evidence[id] ?? {}), pass: failures === before };
}

// ---- shared helpers -------------------------------------------------------------

let seq = 0;
function cmd(ex: CommandExecutor, type: string, params: Record<string, unknown>, actor = 'player'): CommandEnvelope {
  return { commandId: `g8-${++seq}`, actor, baseRevision: ex.currentRevision, type, params };
}
function makeMemoryExecutor(sceneId = 'g8-m0'): CommandExecutor {
  const scene = emptyScene(sceneId, 'G8 M0');
  return new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene),
    initialGrants: { player: ['scene.edit', 'scene.admin', 'scene.force-undo'] },
  });
}
function matchOf(ex: CommandExecutor): RtsMatchState {
  const anchor = rtsAnchorOfScene(ex.getState());
  if (!anchor?.component.match) throw new Error('no rts match in executor state');
  return anchor.component.match;
}
async function mustCommit(ex: CommandExecutor, type: string, params: Record<string, unknown>, label: string): Promise<void> {
  const r = await ex.submit(cmd(ex, type, params));
  assert(r.status === 'committed', `${label} committed (${r.status === 'rejected' ? r.message : r.status})`);
}
async function mustReject(
  ex: CommandExecutor, type: string, params: Record<string, unknown>, code: string, label: string,
): Promise<string> {
  const hashBefore = ex.getStateHash();
  const matchHashBefore = hashRtsMatch(matchOf(ex));
  const r = await ex.submit(cmd(ex, type, params));
  assert(r.status === 'rejected' && r.message.includes(code), `${label} rejected ${code} (${r.status === 'rejected' ? r.message : r.status})`);
  assert(ex.getStateHash() === hashBefore && hashRtsMatch(matchOf(ex)) === matchHashBefore, `${label}: scene+match hash unchanged (zero state change)`);
  return r.status === 'rejected' ? r.message : r.status;
}
function buildSceneFromDb(db: RtsDatabase, sceneId = 'g8-test'): SceneData {
  const scene = emptyScene(sceneId, 'G8 Test');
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
function manhattan(db: RtsDatabase, a: number, b: number): number {
  return Math.abs((a % db.map.width) - (b % db.map.width)) + Math.abs(Math.floor(a / db.map.width) - Math.floor(b / db.map.width));
}
/** Assert a route is stepwise adjacent, passable, tower-free, base-ending. Returns problem count. */
function pathProblems(db: RtsDatabase, cells: number[], towerCells: ReadonlySet<number>): string[] {
  const problems: string[] = [];
  const blocked = new Set(db.map.blockedCells);
  if (cells.length === 0) return ['empty path'];
  for (const [i, c] of cells.entries()) {
    if (blocked.has(c)) problems.push(`cell ${c} is static-blocked`);
    if (towerCells.has(c)) problems.push(`cell ${c} holds a tower`);
    if (i > 0 && manhattan(db, cells[i - 1]!, c) !== 1) problems.push(`step ${i} not adjacent`);
  }
  if (!db.map.baseCells.includes(cells[cells.length - 1]!)) problems.push('path does not end on a base cell');
  return problems;
}
function ledgerCheck(match: RtsMatchState, db: RtsDatabase, label: string): void {
  const recomputed = db.economy.startGold + match.settlements.reduce((a, s) => a + s.amount, 0);
  assert(match.gold === recomputed, `${label}: ledger conservation gold ${match.gold} == start+settlements ${recomputed}`);
  const leakSum = match.leakRecords.reduce((a, l) => a + l.baseDamage, 0);
  assert(match.baseHp === db.economy.baseHp - leakSum, `${label}: baseHp ${match.baseHp} == economy.baseHp-leaks ${db.economy.baseHp - leakSum}`);
  const ids = [...match.settlements.map((s) => s.settlementId), ...match.leakRecords.map((l) => l.settlementId)];
  assert(new Set(ids).size === ids.length, `${label}: settlementIds unique across ledger+leaks (${ids.length})`);
  assert(validateRtsMatchState(match, db).length === 0, `${label}: validateRtsMatchState empty (${validateRtsMatchState(match, db).map((i) => i.code).join(';')})`);
}
async function stepUntil(session: RtsSession, pred: () => boolean, maxSteps: number): Promise<number> {
  let steps = 0;
  while (!pred() && steps < maxSteps) {
    await session.stepOnce();
    steps++;
    if (steps % 200 === 0) await new Promise<void>((r) => setImmediate(r));
  }
  return steps;
}

// Command-level dataset: 7x5, wall x=3 with single gap (3,2)=17; spawn 14, base 20.
const CMD_DB: RtsDatabase = {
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
async function seededCmdExecutor(db: RtsDatabase = CMD_DB): Promise<CommandExecutor> {
  const ex = makeMemoryExecutor();
  await mustCommit(ex, 'rts.setDatabase', { database: db }, 'seed rts.setDatabase');
  return ex;
}

const emberScene = await buildEmberScene();
const frostScene = await buildFrostScene();

// ---- RTS-01: pathfinding legality ------------------------------------------------

await section('RTS-01', '寻路不穿障：双样本 spawn→base 路径逐步相邻、全格可通行（含塔占用后）', async () => {
  const details: Record<string, unknown> = {};
  for (const [name, db, plan] of [['ember', EMBER_DB, EMBER_BOT_PLAN], ['frost', FROST_DB, FROST_BOT_PLAN]] as const) {
    // Bare map routes.
    for (const spawn of db.map.spawnCells) {
      const route = findPathToBase(db, spawn);
      assert(route.ok, `RTS-01 ${name}: spawn ${spawn} has a bare-map route`);
      if (route.ok) {
        assert(route.cells[0] === spawn, `RTS-01 ${name}: route starts at spawn ${spawn}`);
        const problems = pathProblems(db, route.cells, new Set());
        assert(problems.length === 0, `RTS-01 ${name}: bare route legal (${problems.join('; ')})`);
      }
    }
    // Routes with every bot-plan tower standing.
    const fakeTowers: TowerInstance[] = plan.buildOrder.map((b, i) => ({
      instanceId: `tower-${i + 1}`, defId: b.defId, cell: b.cell, level: 0,
      cooldownSteps: 0, investedGold: 0,
    }));
    const all = computeAllPaths(db, fakeTowers);
    assert(all.ok, `RTS-01 ${name}: computeAllPaths ok with ${fakeTowers.length} bot towers standing`);
    if (all.ok) {
      const towerCells = new Set(fakeTowers.map((t) => t.cell));
      for (const p of all.paths) {
        const problems = pathProblems(db, p.cells, towerCells);
        assert(problems.length === 0, `RTS-01 ${name}: towered route spawn ${p.spawnCell} legal (${problems.join('; ')})`);
      }
      details[name] = { bareRouteLengths: all.paths.map((p) => p.cells.length), towers: fakeTowers.length };
    }
  }
  // In-run enemy routes (Ember, towers standing, wave marching).
  const session = new RtsSession(emberScene);
  assert((await session.buildTower('ember-arrow', 105)).ok, 'RTS-01 setup: build arrow@105');
  assert((await session.buildTower('ember-arrow', 165)).ok, 'RTS-01 setup: build arrow@165');
  assert((await session.startWave()).ok, 'RTS-01 setup: startWave');
  let checked = 0;
  let problemsSeen = 0;
  for (let i = 0; i < 260; i++) {
    await session.stepOnce();
    const m = session.match();
    const towerCells = new Set(m.towers.map((t) => t.cell));
    for (const e of m.enemies) {
      if (e.state !== 'alive') continue;
      checked++;
      const problems = pathProblems(EMBER_DB, e.path, e.pathVersion === m.pathVersion ? towerCells : new Set());
      problemsSeen += problems.length;
      if (towerCells.has(e.cell)) problemsSeen++;
    }
  }
  assert(checked > 100, `RTS-01: in-run enemy routes sampled (${checked} enemy-steps)`);
  assert(problemsSeen === 0, 'RTS-01: every in-run enemy route adjacent/passable/tower-free, no enemy stands on a tower cell');
  details['inRun'] = { enemyStepsChecked: checked, problems: problemsSeen };
  evidence['RTS-01'] = details;
});

// ---- RTS-02: explicit no-path failure ----------------------------------------------

await section('RTS-02', '无路显式失败：封死地图 RTS_NO_PATH 且状态哈希不变', async () => {
  const sealed: RtsDatabase = {
    map: { width: 5, height: 3, blockedCells: [2, 7, 12], spawnCells: [5], baseCells: [9] },
    towers: CMD_DB.towers, enemies: CMD_DB.enemies,
    waves: [{ groups: [{ enemyId: 'grunt', count: 1, intervalSteps: 0, spawnIndex: 0 }] }],
    economy: { startGold: 100, waveClearBonus: 0, baseHp: 3 },
  };
  const direct = findPath(sealed, 5, 9);
  assert(!direct.ok && direct.code === RTS_ERR.NO_PATH, `RTS-02: findPath on sealed map returns RTS_NO_PATH (${direct.ok ? 'ok' : direct.code})`);
  const toBase = findPathToBase(sealed, 5);
  assert(!toBase.ok && toBase.code === RTS_ERR.NO_PATH, 'RTS-02: findPathToBase on sealed map returns RTS_NO_PATH');
  const issues = validateRtsDatabase(sealed);
  assert(issues.some((i) => i.code === RTS_ERR.NO_PATH), 'RTS-02: validateRtsDatabase names RTS_NO_PATH for the sealed map');
  // Extra-blocked sealing of a legal map (tower on the only gap).
  const gapSealed = findPathToBase(CMD_DB, 14, new Set([17]));
  assert(!gapSealed.ok && gapSealed.code === RTS_ERR.NO_PATH, 'RTS-02: gap cell extra-blocked returns RTS_NO_PATH');
  // Command layer: sealed database refused, state untouched.
  const ex = makeMemoryExecutor();
  const hashBefore = ex.getStateHash();
  const r = await ex.submit(cmd(ex, 'rts.setDatabase', { database: sealed }));
  assert(r.status === 'rejected' && r.message.includes(RTS_ERR.NO_PATH), 'RTS-02: rts.setDatabase(sealed) rejected RTS_NO_PATH');
  assert(ex.getStateHash() === hashBefore, 'RTS-02: scene hash unchanged after sealed-database refusal');
  // Pure-function purity: match hash identical before/after path queries.
  const created = createRtsMatch(CMD_DB);
  assert(created.ok, 'RTS-02 setup: corridor match created');
  if (created.ok) {
    const h = hashRtsMatch(created.state);
    findPath(CMD_DB, 14, 20, new Set([17]));
    assert(hashRtsMatch(created.state) === h, 'RTS-02: matchHash unchanged by failed path queries (pure)');
  }
  evidence['RTS-02'] = { directCode: direct.ok ? 'ok' : direct.code, hashBefore };
});

// ---- RTS-03: would-block build rejection ---------------------------------------------

await section('RTS-03', '堵路建造拒绝：唯一走廊堵路 RTS_PATH_WOULD_BLOCK 零变化；非堵路成功 pathVersion 递增', async () => {
  const ex = await seededCmdExecutor();
  const msg = await mustReject(ex, 'rts.buildTower',
    { defId: 'arrow', cell: 17, settlementId: 'block-1', step: 0 },
    RTS_ERR.PATH_WOULD_BLOCK, 'RTS-03: build on sole gap 17');
  const pvBefore = matchOf(ex).pathVersion;
  await mustCommit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'ok-1', step: 0 }, 'RTS-03: non-blocking build@15');
  const m = matchOf(ex);
  assert(m.pathVersion === pvBefore + 1, `RTS-03: pathVersion ${pvBefore} -> ${m.pathVersion} on legal build`);
  assert(m.gold === 150 && m.towers.length === 1, 'RTS-03: legal build charged once, one tower standing');
  const route = findPathToBase(CMD_DB, 14, new Set(m.towers.map((t) => t.cell)));
  assert(route.ok && pathProblems(CMD_DB, route.cells, new Set([15])).length === 0, 'RTS-03: route still legal after non-blocking build');
  // Sample gate (Frost x=8 wall, gaps 98/116): first gate build legal, second seals.
  const fx = await seededCmdExecutor(FROST_DB);
  await mustCommit(fx, 'rts.buildTower', { defId: 'frost-spike', cell: 98, settlementId: 'gate-1', step: 0 }, 'RTS-03: frost gate build@98 (one gap remains)');
  assert(matchOf(fx).pathVersion === 2, 'RTS-03: frost pathVersion incremented');
  await mustReject(fx, 'rts.buildTower',
    { defId: 'frost-spike', cell: 116, settlementId: 'gate-2', step: 0 },
    RTS_ERR.PATH_WOULD_BLOCK, 'RTS-03: frost second gate build@116 seals the map');
  evidence['RTS-03'] = { blockMessage: msg, pathVersionAfter: m.pathVersion };
});

// ---- RTS-04: re-pathing after obstacle change ------------------------------------------

await section('RTS-04', '障碍变化重寻路：波次中建塔后存活敌人新路径合法不穿障、继续推进', async () => {
  const open: RtsDatabase = {
    map: { width: 9, height: 5, blockedCells: [], spawnCells: [18], baseCells: [26] },
    towers: [{ id: 'arrow', name: 'Arrow', cost: 50, range: 2, damage: 1, fireIntervalSteps: 10, projectileSpeed: 1, sellRefundRatio: 0.5 }],
    enemies: [{ id: 'tank', hp: 10000, speed: 0.05, reward: 0, baseDamage: 1 }],
    waves: [{ groups: [{ enemyId: 'tank', count: 1, intervalSteps: 0, spawnIndex: 0 }] }],
    economy: { startGold: 200, waveClearBonus: 0, baseHp: 5 },
  };
  const session = new RtsSession(buildSceneFromDb(open, 'g8-repath'));
  assert((await session.startWave()).ok, 'RTS-04 setup: startWave');
  await stepUntil(session, () => (session.match().enemies[0]?.pathProgress ?? 0) >= 2, 200);
  const before = session.match();
  assert(before.enemies[0]!.path.includes(22), 'RTS-04 setup: straight route uses cell 22');
  const progressBefore = before.enemies[0]!.pathProgress;
  assert((await session.buildTower('arrow', 22)).ok, 'RTS-04: mid-wave build on route cell 22');
  assert(session.match().pathVersion === before.pathVersion + 1, 'RTS-04: pathVersion incremented by mid-wave build');
  let illegalSteps = 0;
  let repathStep = -1;
  let progressAtRepath = -1;
  let progressLater = -1;
  for (let i = 0; i < 900 && session.match().enemies[0]?.state === 'alive'; i++) {
    await session.stepOnce();
    const m = session.match();
    const e = m.enemies[0]!;
    if (e.cell === 22) illegalSteps++;
    if (e.pathVersion === m.pathVersion && e.path.includes(22)) illegalSteps++;
    const problems = pathProblems(open, e.path, new Set());
    illegalSteps += problems.length;
    if (repathStep < 0 && session.events.some((ev) => ev.kind === 'repathed')) {
      repathStep = session.stepCount;
      progressAtRepath = e.pathProgress;
    }
    if (repathStep > 0 && progressLater < 0 && session.stepCount >= repathStep + 60) progressLater = e.pathProgress;
  }
  const after = session.match();
  assert(repathStep > 0, 'RTS-04: repathed event emitted after obstacle change');
  assert(illegalSteps === 0, 'RTS-04: enemy never on/through tower cell 22, route legal at every sampled step');
  assert(progressLater > progressAtRepath, `RTS-04: enemy kept advancing after re-path (${progressAtRepath.toFixed(2)} -> ${progressLater.toFixed(2)})`);
  assert(after.enemies[0]!.state === 'leaked', 'RTS-04: re-pathed enemy reached the base (leaked, terminal)');
  assert(!after.enemies[0]!.path.includes(22) && after.enemies[0]!.pathVersion === after.pathVersion, 'RTS-04: final route is current-version and tower-free');
  ledgerCheck(after, open, 'RTS-04 final');
  evidence['RTS-04'] = { progressBefore, repathStep, progressAtRepath, progressLater, finalPath: after.enemies[0]!.path };
});

// ---- RTS-05: stuck/unstuck determinism --------------------------------------------------

await section('RTS-05', '卡住脱困确定性：窄走廊拥堵 stuck/unstuck 双跑逐字一致、敌人最终终局', async () => {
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
      { id: 'fast2', hp: 1000, speed: 0.12, reward: 0, baseDamage: 1 },
    ],
    waves: [{
      groups: [
        { enemyId: 'slow', count: 1, intervalSteps: 0, spawnIndex: 0 },
        { enemyId: 'fast', count: 1, intervalSteps: 0, spawnIndex: 0 },
        { enemyId: 'fast2', count: 1, intervalSteps: 0, spawnIndex: 0 },
      ],
    }],
    economy: { startGold: 0, waveClearBonus: 0, baseHp: 5 },
  };
  const run = async (): Promise<{ session: RtsSession; steps: number }> => {
    const session = new RtsSession(buildSceneFromDb(corridor, 'g8-congestion'));
    assert((await session.startWave()).ok, 'RTS-05 setup: startWave');
    const steps = await stepUntil(session, () => session.phase === 'won' || session.phase === 'lost', 20000);
    return { session, steps };
  };
  const a = await run();
  const b = await run();
  for (const [label, r] of [['run A', a], ['run B', b]] as const) {
    const m = r.session.match();
    assert(m.phase === 'won', `RTS-05 ${label}: match reached won (all leaked, baseHp ${m.baseHp})`);
    assert(m.enemies.every((e) => e.state === 'leaked'), `RTS-05 ${label}: every congested enemy terminal (leaked)`);
    assert(r.session.events.some((e) => e.kind === 'stuck'), `RTS-05 ${label}: stuck event present`);
    assert(r.session.events.some((e) => e.kind === 'unstuck'), `RTS-05 ${label}: unstuck event present`);
    assert(r.session.rejections.length === 0, `RTS-05 ${label}: zero core rejections`);
    ledgerCheck(m, corridor, `RTS-05 ${label}`);
  }
  const eventsA = JSON.stringify(a.session.events);
  const eventsB = JSON.stringify(b.session.events);
  assert(eventsA === eventsB, 'RTS-05: dual-run event streams byte-identical');
  assert(a.session.matchHashNow() === b.session.matchHashNow(), 'RTS-05: dual-run matchHash identical');
  const stuckEvents = a.session.events.filter((e) => e.kind === 'stuck' || e.kind === 'unstuck');
  evidence['RTS-05'] = {
    stepsA: a.steps, stepsB: b.steps, matchHash: a.session.matchHashNow(),
    stuckUnstuck: stuckEvents, eventCount: a.session.events.length,
  };
});

// ---- RTS-06: economy exactly-once ---------------------------------------------------------

await section('RTS-06', '经济幂等：重复击杀/建造结算恰好一次；终局账本守恒复算', async () => {
  const ex = await seededCmdExecutor();
  // Build exactly-once: same envelope (same commandId), then new commandId same settlementId.
  const buildEnv = cmd(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 });
  let r = await ex.submit(buildEnv);
  assert(r.status === 'committed', 'RTS-06: first build committed');
  r = await ex.submit(buildEnv);
  assert(r.status === 'committed', 'RTS-06: same-commandId build retry deduped (committed)');
  r = await ex.submit(cmd(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 }));
  assert(r.status === 'committed', 'RTS-06: same-settlementId build retry is duplicate success');
  let m = matchOf(ex);
  assert(m.towers.length === 1 && m.gold === 150 && m.settlements.filter((s) => s.settlementId === 'b1').length === 1,
    'RTS-06: build charged exactly once (gold 150, one tower, one settlement)');
  // Kill exactly-once.
  await mustCommit(ex, 'rts.startWave', { step: 0 }, 'RTS-06: startWave');
  await mustCommit(ex, 'rts.sessionStep', { step: 1, spawns: ['enemy-2'] }, 'RTS-06: spawn enemy-2');
  await mustCommit(ex, 'rts.sessionStep', { step: 2, damages: [{ instanceId: 'enemy-2', damage: 30 }] }, 'RTS-06: lethal damage');
  const killEnv = cmd(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'k1', step: 2 });
  r = await ex.submit(killEnv);
  assert(r.status === 'committed', 'RTS-06: kill settlement committed');
  const goldAfterKill = matchOf(ex).gold;
  assert(goldAfterKill === 158, `RTS-06: kill reward +8 exactly once (gold ${goldAfterKill})`);
  r = await ex.submit(killEnv);
  assert(r.status === 'committed' && matchOf(ex).gold === goldAfterKill, 'RTS-06: same-commandId kill retry adds no gold');
  r = await ex.submit(cmd(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'k1', step: 2 }));
  assert(r.status === 'committed' && matchOf(ex).gold === goldAfterKill, 'RTS-06: same-settlementId kill retry adds no gold');
  await mustReject(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'k1-new', step: 2 },
    RTS_ERR.ENEMY_TERMINAL, 'RTS-06: kill re-settle under new settlementId');
  m = matchOf(ex);
  assert(m.settlements.filter((s) => s.kind === 'kill-reward').length === 1, 'RTS-06: exactly one kill-reward settlement in ledger');
  // Drive to terminal (won) and recompute the ledger from scratch.
  await mustCommit(ex, 'rts.sessionStep', { step: 10, spawns: ['enemy-3'] }, 'RTS-06: spawn enemy-3');
  await mustCommit(ex, 'rts.sessionStep', { step: 11, damages: [{ instanceId: 'enemy-3', damage: 30 }] }, 'RTS-06: lethal damage 2');
  await mustCommit(ex, 'rts.enemyKilled', { instanceId: 'enemy-3', settlementId: 'k2', step: 11 }, 'RTS-06: kill 2');
  await mustCommit(ex, 'rts.waveCleared', { settlementId: 'wc1', step: 11 }, 'RTS-06: wave 1 cleared');
  await mustCommit(ex, 'rts.startWave', { step: 11 }, 'RTS-06: start wave 2');
  await mustCommit(ex, 'rts.sessionStep', { step: 12, spawns: ['enemy-4'] }, 'RTS-06: spawn enemy-4');
  await mustCommit(ex, 'rts.sessionStep', { step: 13, damages: [{ instanceId: 'enemy-4', damage: 30 }] }, 'RTS-06: lethal damage 3');
  await mustCommit(ex, 'rts.enemyKilled', { instanceId: 'enemy-4', settlementId: 'k3', step: 13 }, 'RTS-06: kill 3');
  await mustCommit(ex, 'rts.waveCleared', { settlementId: 'wc2', step: 13 }, 'RTS-06: final wave cleared');
  m = matchOf(ex);
  assert(m.phase === 'won', 'RTS-06: terminal phase won');
  ledgerCheck(m, CMD_DB, 'RTS-06 terminal');
  const expectedGold = 200 - 50 + 3 * 8 + 2 * 25;
  assert(m.gold === expectedGold, `RTS-06: terminal gold ${m.gold} == hand-recomputed ${expectedGold}`);
  evidence['RTS-06'] = { goldAfterKill, terminalGold: m.gold, settlements: m.settlements.length, matchHash: hashRtsMatch(m) };
});

// ---- RTS-07: illegal builds ------------------------------------------------------------------

await section('RTS-07', '非法建造拒绝：金币不足/格占用/障碍格/出生格/基地格/敌人占格逐项具名零变化', async () => {
  const ex = await seededCmdExecutor();
  const codes: Record<string, string> = {};
  codes['blocked'] = await mustReject(ex, 'rts.buildTower', { defId: 'arrow', cell: 10, settlementId: 'x-blocked', step: 0 }, RTS_ERR.CELL_NOT_BUILDABLE, 'RTS-07: build on blocked cell 10');
  codes['spawn'] = await mustReject(ex, 'rts.buildTower', { defId: 'arrow', cell: 14, settlementId: 'x-spawn', step: 0 }, RTS_ERR.CELL_NOT_BUILDABLE, 'RTS-07: build on spawn cell 14');
  codes['base'] = await mustReject(ex, 'rts.buildTower', { defId: 'arrow', cell: 20, settlementId: 'x-base', step: 0 }, RTS_ERR.CELL_NOT_BUILDABLE, 'RTS-07: build on base cell 20');
  await mustCommit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 }, 'RTS-07 setup: build@15');
  codes['occupied'] = await mustReject(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'x-occ', step: 0 }, RTS_ERR.CELL_OCCUPIED, 'RTS-07: build on tower-occupied cell 15');
  for (const [i, cell] of [8, 22, 29].entries()) {
    await mustCommit(ex, 'rts.buildTower', { defId: 'arrow', cell, settlementId: `b${i + 2}`, step: 0 }, `RTS-07 setup: build@${cell}`);
  }
  assert(matchOf(ex).gold === 0, 'RTS-07 setup: gold drained to 0 by four builds');
  codes['gold'] = await mustReject(ex, 'rts.buildTower', { defId: 'arrow', cell: 30, settlementId: 'x-gold', step: 0 }, RTS_ERR.INSUFFICIENT_GOLD, 'RTS-07: build with insufficient gold');
  // Enemy-occupied cell (fresh executor; enemy marched onto cell 15).
  const ex2 = await seededCmdExecutor();
  await mustCommit(ex2, 'rts.startWave', { step: 0 }, 'RTS-07 setup: startWave');
  await mustCommit(ex2, 'rts.sessionStep', { step: 1, spawns: ['enemy-1'] }, 'RTS-07 setup: spawn');
  await mustCommit(ex2, 'rts.sessionStep', { step: 2, progresses: [{ instanceId: 'enemy-1', pathProgress: 1.0 }] }, 'RTS-07 setup: enemy onto cell 15');
  assert(matchOf(ex2).enemies[0]!.cell === 15, 'RTS-07 setup: living enemy stands on cell 15');
  codes['enemyCell'] = await mustReject(ex2, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'x-enemy', step: 2 }, RTS_ERR.CELL_OCCUPIED, 'RTS-07: build on living-enemy cell 15');
  evidence['RTS-07'] = { codes };
});

// ---- RTS-08: registry uniqueness vs forged states -----------------------------------------------

await section('RTS-08', '注册表唯一性：伪造状态（双终局/复活/塔重复格/账本不守恒）经 validate 与场景加载拒绝', async () => {
  const ex = await seededCmdExecutor();
  await mustCommit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 }, 'RTS-08 setup: build');
  await mustCommit(ex, 'rts.startWave', { step: 0 }, 'RTS-08 setup: startWave');
  await mustCommit(ex, 'rts.sessionStep', { step: 1, spawns: ['enemy-2'] }, 'RTS-08 setup: spawn enemy-2');
  await mustCommit(ex, 'rts.sessionStep', { step: 2, damages: [{ instanceId: 'enemy-2', damage: 30 }] }, 'RTS-08 setup: lethal');
  await mustCommit(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'k1', step: 2 }, 'RTS-08 setup: kill');
  await mustCommit(ex, 'rts.sessionStep', { step: 10, spawns: ['enemy-3'] }, 'RTS-08 setup: spawn enemy-3');
  const genuine = structuredClone(matchOf(ex));
  assert(validateRtsMatchState(genuine, CMD_DB).length === 0, 'RTS-08 setup: genuine mid-game state validates clean');

  const expectIssue = (label: string, forged: RtsMatchState, code: string): string[] => {
    const issues = validateRtsMatchState(forged, CMD_DB);
    assert(issues.some((i) => i.code === code), `RTS-08: ${label} rejected ${code} (got ${issues.map((i) => i.code).join(',') || 'none'})`);
    return issues.map((i) => `${i.code}: ${i.message}`);
  };
  const results: Record<string, string[]> = {};
  // (a) double terminal: killed enemy also carries a leak record.
  const doubleTerminal = structuredClone(genuine);
  doubleTerminal.leakRecords.push({ settlementId: 'forge-leak', instanceId: 'enemy-2', baseDamage: 1, step: 10 });
  doubleTerminal.baseHp -= 1;
  results['doubleTerminal'] = expectIssue('enemy double-terminal (killed + leak record)', doubleTerminal, RTS_ERR.TERMINAL_INCONSISTENT);
  // (b) resurrection: killed enemy flipped back to alive.
  const revived = structuredClone(genuine);
  revived.enemies.find((e) => e.instanceId === 'enemy-2')!.state = 'alive';
  results['revived'] = expectIssue('killed enemy resurrected to alive', revived, RTS_ERR.TERMINAL_INCONSISTENT);
  // (c) two towers on one cell.
  const dupCell = structuredClone(genuine);
  dupCell.towers.push({ ...structuredClone(dupCell.towers[0]!), instanceId: 'tower-50' });
  dupCell.nextInstanceSeq = 51;
  results['dupTowerCell'] = expectIssue('second tower on occupied cell', dupCell, RTS_ERR.CELL_OCCUPIED);
  // (d) ledger not conserved.
  const ledger = structuredClone(genuine);
  ledger.gold += 50;
  results['ledger'] = expectIssue('gold inflated without settlement', ledger, RTS_ERR.LEDGER_MISMATCH);
  // (e) duplicate instanceId.
  const dupInstance = structuredClone(genuine);
  dupInstance.enemies.push(structuredClone(dupInstance.enemies.find((e) => e.instanceId === 'enemy-3')!));
  results['dupInstance'] = expectIssue('duplicated enemy instance', dupInstance, RTS_ERR.DUPLICATE_INSTANCE);
  // Scene-load path: forged match inside a serialized scene is refused by name.
  const sceneJson = serializeScene(ex.getState());
  for (const [label, forged, code] of [
    ['double-terminal', doubleTerminal, RTS_ERR.TERMINAL_INCONSISTENT],
    ['ledger', ledger, RTS_ERR.LEDGER_MISMATCH],
  ] as const) {
    const scene = JSON.parse(sceneJson) as SceneData;
    rtsAnchorOfScene(scene)!.component.match = structuredClone(forged);
    let thrown = '';
    try { validateSceneData(scene); } catch (err) { thrown = (err as Error).message; }
    assert(thrown.includes('invalid rts state') && thrown.includes(code), `RTS-08: scene load refuses ${label} forge (${code})`);
    results[`sceneLoad:${label}`] = [thrown];
  }
  evidence['RTS-08'] = { results };
});

// ---- RTS-09: wave idempotence ----------------------------------------------------------------------

await section('RTS-09', '波次幂等：重复 startWave/waveCleared 恰好一次；漏怪扣血恰好一次；settleMatch 幂等', async () => {
  const ex = await seededCmdExecutor();
  await mustCommit(ex, 'rts.startWave', { step: 0 }, 'RTS-09: startWave');
  await mustReject(ex, 'rts.startWave', { step: 0 }, RTS_ERR.WAVE_ALREADY_ACTIVE, 'RTS-09: duplicate startWave during wave');
  await mustCommit(ex, 'rts.sessionStep', { step: 1, spawns: ['enemy-1'] }, 'RTS-09: spawn enemy-1');
  await mustCommit(ex, 'rts.sessionStep', { step: 2, damages: [{ instanceId: 'enemy-1', damage: 30 }] }, 'RTS-09: lethal 1');
  await mustCommit(ex, 'rts.enemyKilled', { instanceId: 'enemy-1', settlementId: 'k1', step: 2 }, 'RTS-09: kill 1');
  await mustCommit(ex, 'rts.sessionStep', { step: 10, spawns: ['enemy-2'] }, 'RTS-09: spawn enemy-2');
  await mustCommit(ex, 'rts.sessionStep', { step: 11, damages: [{ instanceId: 'enemy-2', damage: 30 }] }, 'RTS-09: lethal 2');
  await mustCommit(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'k2', step: 11 }, 'RTS-09: kill 2');
  const goldBeforeClear = matchOf(ex).gold;
  const clearEnv = cmd(ex, 'rts.waveCleared', { settlementId: 'wc1', step: 11 });
  let r = await ex.submit(clearEnv);
  assert(r.status === 'committed' && matchOf(ex).gold === goldBeforeClear + 25, 'RTS-09: waveCleared pays bonus exactly once (+25)');
  r = await ex.submit(clearEnv);
  assert(r.status === 'committed' && matchOf(ex).gold === goldBeforeClear + 25, 'RTS-09: same-commandId waveCleared retry pays nothing');
  r = await ex.submit(cmd(ex, 'rts.waveCleared', { settlementId: 'wc1', step: 11 }));
  assert(r.status === 'committed' && matchOf(ex).gold === goldBeforeClear + 25, 'RTS-09: same-settlementId waveCleared retry pays nothing');
  await mustReject(ex, 'rts.waveCleared', { settlementId: 'wc1-new', step: 11 }, RTS_ERR.NO_ACTIVE_WAVE, 'RTS-09: waveCleared re-settle under new settlementId');
  assert(matchOf(ex).settlements.filter((s) => s.kind === 'wave-bonus').length === 1, 'RTS-09: exactly one wave-bonus settlement');
  // Leak exactly once on wave 2, then win + settleMatch idempotence.
  await mustCommit(ex, 'rts.startWave', { step: 11 }, 'RTS-09: start wave 2');
  await mustCommit(ex, 'rts.sessionStep', { step: 12, spawns: ['enemy-3'] }, 'RTS-09: spawn enemy-3');
  await mustCommit(ex, 'rts.sessionStep', { step: 13, progresses: [{ instanceId: 'enemy-3', pathProgress: 6 }] }, 'RTS-09: enemy reaches base cell');
  const leakEnv = cmd(ex, 'rts.enemyLeaked', { instanceId: 'enemy-3', settlementId: 'l1', step: 13 });
  r = await ex.submit(leakEnv);
  assert(r.status === 'committed' && matchOf(ex).baseHp === 4, 'RTS-09: leak deducts baseHp exactly once (5 -> 4)');
  r = await ex.submit(leakEnv);
  assert(r.status === 'committed' && matchOf(ex).baseHp === 4, 'RTS-09: same-commandId leak retry deducts nothing');
  r = await ex.submit(cmd(ex, 'rts.enemyLeaked', { instanceId: 'enemy-3', settlementId: 'l1', step: 13 }));
  assert(r.status === 'committed' && matchOf(ex).baseHp === 4, 'RTS-09: same-settlementId leak retry deducts nothing');
  await mustReject(ex, 'rts.enemyLeaked', { instanceId: 'enemy-3', settlementId: 'l1-new', step: 13 }, RTS_ERR.ENEMY_TERMINAL, 'RTS-09: leak re-settle under new settlementId');
  assert(matchOf(ex).leakRecords.length === 1, 'RTS-09: exactly one leak record');
  await mustCommit(ex, 'rts.waveCleared', { settlementId: 'wc2', step: 13 }, 'RTS-09: final wave cleared (won)');
  assert(matchOf(ex).phase === 'won', 'RTS-09: phase won after final clear');
  const hashWon = hashRtsMatch(matchOf(ex));
  r = await ex.submit(cmd(ex, 'rts.settleMatch', { step: 13 }));
  assert(r.status === 'committed' && hashRtsMatch(matchOf(ex)) === hashWon, 'RTS-09: settleMatch confirms won, hash unchanged');
  r = await ex.submit(cmd(ex, 'rts.settleMatch', { step: 13 }));
  assert(r.status === 'committed' && hashRtsMatch(matchOf(ex)) === hashWon, 'RTS-09: settleMatch repeat idempotent, hash unchanged');
  ledgerCheck(matchOf(ex), CMD_DB, 'RTS-09 terminal');
  evidence['RTS-09'] = { goldBeforeClear, baseHp: matchOf(ex).baseHp, matchHash: hashWon };
});

// ---- RTS-10 + RTS-14 (Ember): deterministic replay --------------------------------------------------

interface BotRun {
  session: RtsSession;
  result: RtsBotResult;
  wallMs: number;
}
let emberRun: BotRun | null = null;
let frostRun: BotRun | null = null;

await section('RTS-10', '确定性双回放：Ember Defense 输入日志回放终局 matchHash 与原跑逐字相等', async () => {
  const t0 = Date.now();
  const session = new RtsSession(emberScene);
  const result = await runRtsAutoBot(session, EMBER_DB, EMBER_BOT_PLAN);
  emberRun = { session, result, wallMs: Date.now() - t0 };
  console.log(`  ember bot: ${result.outcome} steps=${result.steps} wall=${emberRun.wallMs}ms hash=${result.matchHash.slice(0, 12)}…`);
  assert(result.outcome === 'won', 'RTS-10 setup: Ember autoBot original run won');
  const log = session.inputLog;
  const replayA = await RtsSession.replay(emberScene, log);
  const replayB = await RtsSession.replay(emberScene, log);
  assert(replayA.matchHash === result.matchHash, 'RTS-10: replay A reproduces original terminal matchHash verbatim');
  assert(replayB.matchHash === result.matchHash, 'RTS-10: replay B reproduces original terminal matchHash verbatim');
  assert(JSON.stringify(replayA.session.events) === JSON.stringify(session.events), 'RTS-10: replay event stream identical to original');
  assert(JSON.stringify(replayA.session.match()) === JSON.stringify(session.match()), 'RTS-10: replay terminal match state identical to original');
  assert(replayA.session.rejections.length === session.rejections.length, 'RTS-10: replay rejection count identical');
  evidence['RTS-10'] = {
    matchHash: result.matchHash, logEntries: log.entries.length, totalCalls: log.totalCalls,
    events: session.events.length, wallMs: emberRun.wallMs,
  };
});

// ---- RTS-11: snapshot/restore continuity (both samples) ------------------------------------------------

async function botWithMidWaveRestore(
  scene: SceneData, db: RtsDatabase, plan: typeof EMBER_BOT_PLAN,
): Promise<{ session: RtsSession; result: RtsBotResult; snapInfo: Record<string, unknown> }> {
  const session = new RtsSession(scene);
  let calls = 0;
  let snapInfo: Record<string, unknown> | null = null;
  const wrapped: RtsBotSessionLike = {
    match: () => session.match(),
    buildTower: (d, c) => session.buildTower(d, c),
    upgradeTower: (i) => session.upgradeTower(i),
    startWave: () => session.startWave(),
    stepOnce: async () => {
      const report = await session.stepOnce();
      calls++;
      if (!snapInfo && calls >= 400 && session.phase === 'wave'
        && session.match().enemies.filter((e) => e.state === 'alive').length >= 3) {
        const snap = session.snapshot();
        const hashAtSnap = session.matchHashNow();
        for (let i = 0; i < 40; i++) await session.stepOnce(); // diverge past the snapshot
        const divergedHash = session.matchHashNow();
        const err = session.restore(snap);
        snapInfo = {
          restoreError: err, hashAtSnap, divergedHash,
          hashAfterRestore: session.matchHashNow(),
          snapStep: snap.match.step, snapWave: snap.match.waveIndex,
          aliveAtSnap: snap.match.enemies.filter((e) => e.state === 'alive').length,
          projectilesAtSnap: snap.session.projectiles.length,
          goldAtSnap: snap.match.gold, baseHpAtSnap: snap.match.baseHp,
        };
      }
      return report;
    },
  };
  const result = await runRtsAutoBot(wrapped, db, plan);
  if (!snapInfo) throw new Error('continuity snapshot trigger never fired');
  return { session, result, snapInfo };
}

await section('RTS-11', '连续性：波次中途 snapshot/restore 后权威结果与不间断逐字一致（双样本）', async () => {
  const details: Record<string, unknown> = {};
  // Ember: reference = RTS-10 uninterrupted bot run.
  assert(emberRun !== null, 'RTS-11 setup: Ember uninterrupted reference available (RTS-10)');
  const emberRestored = await botWithMidWaveRestore(emberScene, EMBER_DB, EMBER_BOT_PLAN);
  const ei = emberRestored.snapInfo;
  assert(ei['restoreError'] === null, 'RTS-11 ember: mid-wave snapshot restore accepted');
  assert(ei['hashAfterRestore'] === ei['hashAtSnap'], 'RTS-11 ember: restored hash equals snapshot hash');
  assert(ei['divergedHash'] !== ei['hashAtSnap'], 'RTS-11 ember: diverged run really moved past the snapshot (restore is load-bearing)');
  assert((ei['aliveAtSnap'] as number) >= 3, `RTS-11 ember: snapshot taken mid-wave with ${ei['aliveAtSnap']} alive enemies`);
  const er = emberRestored.result;
  const ref = emberRun!.result;
  assert(er.matchHash === ref.matchHash, 'RTS-11 ember: restored-run terminal matchHash == uninterrupted verbatim');
  assert(er.kills === ref.kills && er.leaks === ref.leaks && er.gold === ref.gold && er.baseHp === ref.baseHp && er.outcome === ref.outcome,
    `RTS-11 ember: kills/leaks/gold/baseHp/outcome identical (${er.kills}/${er.leaks}/${er.gold}/${er.baseHp}/${er.outcome})`);
  assert(JSON.stringify(emberRestored.session.events) === JSON.stringify(emberRun!.session.events), 'RTS-11 ember: event streams identical');
  details['ember'] = { ...ei, terminalHash: er.matchHash };
  // Frost: run the uninterrupted reference here (reused by RTS-14), then the restored run.
  const ft0 = Date.now();
  const frostSession = new RtsSession(frostScene);
  const frostResult = await runRtsAutoBot(frostSession, FROST_DB, FROST_BOT_PLAN);
  frostRun = { session: frostSession, result: frostResult, wallMs: Date.now() - ft0 };
  console.log(`  frost bot: ${frostResult.outcome} steps=${frostResult.steps} wall=${frostRun.wallMs}ms hash=${frostResult.matchHash.slice(0, 12)}…`);
  const frostRestored = await botWithMidWaveRestore(frostScene, FROST_DB, FROST_BOT_PLAN);
  const fi = frostRestored.snapInfo;
  assert(fi['restoreError'] === null && fi['hashAfterRestore'] === fi['hashAtSnap'], 'RTS-11 frost: mid-wave snapshot restore accepted, hash preserved');
  assert(fi['divergedHash'] !== fi['hashAtSnap'], 'RTS-11 frost: diverged run really moved past the snapshot');
  const fr = frostRestored.result;
  assert(fr.matchHash === frostResult.matchHash, 'RTS-11 frost: restored-run terminal matchHash == uninterrupted verbatim');
  assert(fr.kills === frostResult.kills && fr.leaks === frostResult.leaks && fr.gold === frostResult.gold && fr.baseHp === frostResult.baseHp && fr.outcome === frostResult.outcome,
    `RTS-11 frost: kills/leaks/gold/baseHp/outcome identical (${fr.kills}/${fr.leaks}/${fr.gold}/${fr.baseHp}/${fr.outcome})`);
  assert(JSON.stringify(frostRestored.session.events) === JSON.stringify(frostSession.events), 'RTS-11 frost: event streams identical');
  details['frost'] = { ...fi, terminalHash: fr.matchHash };
  evidence['RTS-11'] = details;
});

// ---- RTS-14: dual-dataset playthroughs -------------------------------------------------------------------

await section('RTS-14', '双数据集通关：Ember/Frost autoBot won、基地血>0、零共享 id', async () => {
  assert(emberRun !== null && frostRun !== null, 'RTS-14 setup: both bot runs available (RTS-10/11)');
  const emberIds = new Set<string>([
    ...EMBER_DB.towers.map((t) => t.id), ...EMBER_DB.enemies.map((e) => e.id),
    ...EMBER_DB.waves.map((w) => w.id ?? ''),
  ]);
  const frostIds = [
    ...FROST_DB.towers.map((t) => t.id), ...FROST_DB.enemies.map((e) => e.id),
    ...FROST_DB.waves.map((w) => w.id ?? ''),
  ];
  assert(frostIds.every((id) => !emberIds.has(id)), 'RTS-14: Frost shares zero tower/enemy/wave ids with Ember');
  const details: Record<string, unknown> = {};
  for (const [name, run, db] of [['ember', emberRun!, EMBER_DB], ['frost', frostRun!, FROST_DB]] as const) {
    const { result, session } = run;
    assert(result.outcome === 'won', `RTS-14 ${name}: autoBot outcome won`);
    assert(result.baseHp > 0, `RTS-14 ${name}: baseHp ${result.baseHp} > 0`);
    assert(result.failures.length === 0, `RTS-14 ${name}: zero bot plan failures (${JSON.stringify(result.failures.slice(0, 2))})`);
    assert(session.rejections.length === 0, `RTS-14 ${name}: zero core rejections across the playthrough`);
    const m = session.match();
    assert(m.enemies.every((e) => e.state !== 'alive'), `RTS-14 ${name}: every spawned enemy terminal`);
    assert(result.kills + result.leaks === m.enemies.length, `RTS-14 ${name}: kills+leaks == spawned (${result.kills}+${result.leaks}=${m.enemies.length})`);
    assert(result.wavesCleared === db.waves.length, `RTS-14 ${name}: all ${db.waves.length} waves cleared`);
    ledgerCheck(m, db, `RTS-14 ${name} terminal`);
    details[name] = {
      outcome: result.outcome, steps: result.steps, gold: result.gold, baseHp: result.baseHp,
      kills: result.kills, leaks: result.leaks, towersBuilt: result.towersBuilt,
      upgradesApplied: result.upgradesApplied, matchHash: result.matchHash, wallMs: run.wallMs,
    };
  }
  details['sharedIds'] = 0;
  evidence['RTS-14'] = details;
});

// ---- RTS-12: M18 / M28 / SIGKILL WAL ------------------------------------------------------------------------

await section('RTS-12', 'M18/M28：restoreVersion 与 restore-new 精确恢复；SIGKILL 后 WAL 重开恢复', async () => {
  const details: Record<string, unknown> = {};
  // M18: SceneStore persistence + restoreVersion.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g8-m18-'));
  const openStore = async (): Promise<{ store: SceneStore; ex: CommandExecutor }> => {
    const store = new SceneStore(dir);
    if (!store.exists()) store.create(emptyScene('g8-m18', 'G8 M18'));
    const ex = new CommandExecutor({
      initialScene: emptyScene('g8-m18', 'G8 M18'), registry: builtinRegistry(),
      persistence: store, initialGrants: { player: ['scene.edit', 'scene.admin', 'scene.force-undo'] },
    });
    await ex.recover();
    return { store, ex };
  };
  let { store, ex } = await openStore();
  await mustCommit(ex, 'rts.setDatabase', { database: CMD_DB }, 'RTS-12 M18: setDatabase');
  await mustCommit(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 }, 'RTS-12 M18: build');
  await mustCommit(ex, 'rts.startWave', { step: 0 }, 'RTS-12 M18: startWave');
  await mustCommit(ex, 'rts.sessionStep', { step: 1, spawns: ['enemy-2'] }, 'RTS-12 M18: spawn');
  await mustCommit(ex, 'rts.sessionStep', { step: 2, damages: [{ instanceId: 'enemy-2', damage: 30 }] }, 'RTS-12 M18: lethal');
  await mustCommit(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'k1', step: 2 }, 'RTS-12 M18: kill');
  const snapshot = deserializeScene(serializeScene(ex.getState()), builtinRegistry());
  const hashAtSnapshot = ex.getStateHash();
  const matchHashAtSnapshot = hashRtsMatch(matchOf(ex));
  const matchAtSnapshot = structuredClone(matchOf(ex));
  await mustCommit(ex, 'rts.buildTower', { defId: 'arrow', cell: 22, settlementId: 'b2', step: 2 }, 'RTS-12 M18: move on (build 2)');
  const hashMovedOn = ex.getStateHash();
  assert(hashMovedOn !== hashAtSnapshot, 'RTS-12 M18 setup: state moved on after snapshot');
  store.close();
  ({ store, ex } = await openStore());
  assert(ex.getStateHash() === hashMovedOn, 'RTS-12: SceneStore reopen recovers exact hash (WAL replay)');
  const rr = await ex.submit(cmd(ex, 'scene.restoreVersion', { scene: snapshot, expectedCurrentHash: ex.getStateHash() }));
  assert(rr.status === 'committed', 'RTS-12 M18: scene.restoreVersion committed');
  assert(ex.getStateHash() === hashAtSnapshot, 'RTS-12 M18: restored scene hash equals snapshot-time hash');
  assert(hashRtsMatch(matchOf(ex)) === matchHashAtSnapshot, 'RTS-12 M18: restored matchHash equals snapshot-time matchHash');
  const restored = matchOf(ex);
  const progressOf = (m: RtsMatchState): string => [
    `gold=${m.gold}`, `baseHp=${m.baseHp}`, `wave=${m.waveIndex}`, `step=${m.step}`, `pv=${m.pathVersion}`,
    ...m.towers.map((t) => `T:${t.instanceId}@${t.cell}L${t.level}`),
    ...m.enemies.map((e) => `E:${e.instanceId}:${e.state}:${e.hp}`),
    `settlements=${m.settlements.length}`,
  ].join('|');
  assert(progressOf(restored) === progressOf(matchAtSnapshot), 'RTS-12 M18: gold/baseHp/towers/enemies/settlements restored field-exact');
  ledgerCheck(restored, CMD_DB, 'RTS-12 M18 restored');
  store.close();
  details['m18'] = { hashAtSnapshot, matchHashAtSnapshot };

  // M28: backup of a live match + restore-new.
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g8-m28-'));
  const sceneDir = path.join(projectDir, 'scenes', 'main');
  fs.mkdirSync(sceneDir, { recursive: true });
  const store28 = new SceneStore(sceneDir);
  store28.create(buildSceneFromDb(CMD_DB, 'scene1'));
  const ex28 = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store28,
    initialGrants: { player: ['scene.edit', 'scene.admin'] },
  });
  await ex28.recover();
  await mustCommit(ex28, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 }, 'RTS-12 M28: build');
  await mustCommit(ex28, 'rts.startWave', { step: 0 }, 'RTS-12 M28: startWave');
  await mustCommit(ex28, 'rts.sessionStep', { step: 1, spawns: ['enemy-2'] }, 'RTS-12 M28: spawn');
  const cutHash = ex28.getStateHash();
  const cutMatchHash = hashRtsMatch(matchOf(ex28));
  store28.close();
  const backups = new BackupStore(projectDir, 'g8-demo');
  const manifest = await backups.createBackup({ actor: 'player', label: 'g8-rts' });
  assert(manifest.scenes[0]!.stateHash === cutHash, 'RTS-12 M28: backup cut hash matches live match scene hash');
  const targetDir = path.join(projectDir, 'restored');
  const restoreResult = await backups.restoreToNewProject(manifest.backupId, targetDir, { actor: 'player' });
  assert(restoreResult.ok, 'RTS-12 M28: restore-new ok');
  const store28b = new SceneStore(path.join(targetDir, 'scenes', 'main'));
  const ex28b = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store28b,
    initialGrants: { player: ['scene.edit', 'scene.admin'] },
  });
  await ex28b.recover();
  assert(stateHash(ex28b.getState()) === cutHash, 'RTS-12 M28: restored-new scene hash equals backup cut');
  assert(hashRtsMatch(matchOf(ex28b)) === cutMatchHash, 'RTS-12 M28: restored-new matchHash equals backup-time matchHash');
  assert(matchOf(ex28b).enemies[0]?.state === 'alive' && matchOf(ex28b).gold === 150, 'RTS-12 M28: restored match progress exact (alive enemy, gold 150)');
  store28b.close();
  details['m28'] = { backupId: manifest.backupId, cutHash, cutMatchHash };

  // SIGKILL: child host commits through SceneStore WAL, parent kills -9, reopen recovers.
  const killDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g8-sigkill-'));
  const childPath = path.join(process.cwd(), '.tmp', 'g8-wal-child.mts');
  fs.mkdirSync(path.dirname(childPath), { recursive: true });
  fs.writeFileSync(childPath, `
import * as fs from 'node:fs';
import * as path from 'node:path';
import { builtinRegistry, emptyScene, CommandExecutor, hashRtsMatch, rtsAnchorOfScene, type RtsDatabase } from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';
const dir = process.argv[2]!;
const DB: RtsDatabase = {
  map: { width: 7, height: 5, blockedCells: [3, 10, 24, 31], spawnCells: [14], baseCells: [20] },
  towers: [{ id: 'arrow', name: 'Arrow Tower', cost: 50, range: 2.5, damage: 10, fireIntervalSteps: 5, projectileSpeed: 1, sellRefundRatio: 0.7, levels: [{ cost: 40, damage: 16, range: 3, fireIntervalSteps: 4 }] }],
  enemies: [{ id: 'grunt', hp: 30, speed: 0.05, reward: 8, baseDamage: 1 }],
  waves: [{ id: 'w1', groups: [{ enemyId: 'grunt', count: 2, intervalSteps: 10, spawnIndex: 0 }] }, { id: 'w2', groups: [{ enemyId: 'grunt', count: 1, intervalSteps: 0, spawnIndex: 0 }] }],
  economy: { startGold: 200, waveClearBonus: 25, baseHp: 5 },
};
const store = new SceneStore(dir);
if (!store.exists()) store.create(emptyScene('g8-sigkill', 'G8 SIGKILL'));
const ex = new CommandExecutor({ initialScene: emptyScene('g8-sigkill', 'G8 SIGKILL'), registry: builtinRegistry(), persistence: store, initialGrants: { player: ['scene.edit'] } });
await ex.recover();
let n = 0;
const sub = async (type: string, params: Record<string, unknown>): Promise<void> => {
  const r = await ex.submit({ commandId: 'child-' + (++n), actor: 'player', baseRevision: ex.currentRevision, type, params });
  if (r.status !== 'committed') throw new Error(type + ' rejected: ' + (r.status === 'rejected' ? r.message : r.status));
};
await sub('rts.setDatabase', { database: DB });
await sub('rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'b1', step: 0 });
await sub('rts.startWave', { step: 0 });
await sub('rts.sessionStep', { step: 1, spawns: ['enemy-2'] });
await sub('rts.sessionStep', { step: 2, damages: [{ instanceId: 'enemy-2', damage: 30 }] });
await sub('rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'k1', step: 2 });
const match = rtsAnchorOfScene(ex.getState())!.component.match!;
fs.writeFileSync(path.join(dir, 'ready.json'), JSON.stringify({ stateHash: ex.getStateHash(), matchHash: hashRtsMatch(match), gold: match.gold }));
setInterval(() => undefined, 1000);
`);
  const child: ChildProcess = spawn('./node_modules/.bin/tsx', [childPath, killDir], {
    cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: path.join(process.cwd(), '.tmp') },
  });
  let childStderr = '';
  child.stderr?.on('data', (d: Buffer) => { childStderr += d.toString(); });
  const readyFile = path.join(killDir, 'ready.json');
  const deadline = Date.now() + 60_000;
  while (!fs.existsSync(readyFile) && Date.now() < deadline) {
    await new Promise<void>((r) => setTimeout(r, 100));
  }
  assert(fs.existsSync(readyFile), `RTS-12 SIGKILL setup: child committed and signalled ready (stderr: ${childStderr.slice(0, 200)})`);
  const childReport = JSON.parse(fs.readFileSync(readyFile, 'utf8')) as { stateHash: string; matchHash: string; gold: number };
  child.kill('SIGKILL');
  await new Promise<void>((r) => child.once('exit', () => r()));
  const storeK = new SceneStore(killDir);
  const exK = new CommandExecutor({
    initialScene: emptyScene('g8-sigkill', 'G8 SIGKILL'), registry: builtinRegistry(),
    persistence: storeK, initialGrants: { player: ['scene.edit'] },
  });
  await exK.recover();
  assert(exK.getStateHash() === childReport.stateHash, 'RTS-12 SIGKILL: WAL reopen recovers exact pre-kill scene hash');
  assert(hashRtsMatch(matchOf(exK)) === childReport.matchHash, 'RTS-12 SIGKILL: recovered matchHash equals pre-kill matchHash');
  assert(matchOf(exK).gold === childReport.gold && matchOf(exK).enemies[0]?.state === 'killed', 'RTS-12 SIGKILL: recovered match content exact (gold, killed enemy)');
  ledgerCheck(matchOf(exK), CMD_DB, 'RTS-12 SIGKILL recovered');
  storeK.close();
  details['sigkill'] = { ...childReport };
  evidence['RTS-12'] = details;
});

// ---- RTS-13: corrupt save refusal --------------------------------------------------------------------------------

await section('RTS-13', '损坏存档拒绝：切片篡改（改金币/改敌人状态/重算哈希伪造）具名拒绝', async () => {
  const session = new RtsSession(emberScene);
  assert((await session.buildTower('ember-arrow', 105)).ok, 'RTS-13 setup: build');
  assert((await session.buildTower('ember-arrow', 165)).ok, 'RTS-13 setup: build 2');
  assert((await session.startWave()).ok, 'RTS-13 setup: startWave');
  await stepUntil(session, () => session.match().enemies.some((e) => e.state === 'alive' && e.pathProgress > 1), 600);
  const snap = session.snapshot();
  const liveHash = session.matchHashNow();
  const slice = encodeRtsSaveSlice(snap as unknown as Parameters<typeof encodeRtsSaveSlice>[0]);
  const okDecode = decodeRtsSaveSlice(JSON.stringify(slice), EMBER_DB);
  assert(okDecode.ok, 'RTS-13: genuine slice decodes (positive control)');
  const errors: Record<string, string> = {};
  // (1) gold edited, integrity stale.
  const tamperedGold = JSON.parse(JSON.stringify(slice)) as typeof slice;
  tamperedGold.snapshot.match.gold += 500;
  const d1 = decodeRtsSaveSlice(JSON.stringify(tamperedGold), EMBER_DB);
  assert(!d1.ok && d1.error.includes(RTS_SAVE_ERR.INTEGRITY_MISMATCH), `RTS-13: gold tamper refused INTEGRITY_MISMATCH (${d1.ok ? 'ok' : d1.error})`);
  errors['goldTamper'] = d1.ok ? 'ok' : d1.error;
  // (2) gold edited, slice integrity recomputed but snapshot hash stale.
  const d2 = decodeRtsSaveSlice(encodeRtsSaveSlice(tamperedGold.snapshot), EMBER_DB);
  assert(!d2.ok && d2.error.includes(RTS_SAVE_ERR.SNAPSHOT_TAMPERED), `RTS-13: integrity-recomputed tamper refused SNAPSHOT_TAMPERED (${d2.ok ? 'ok' : d2.error})`);
  errors['integrityRecomputed'] = d2.ok ? 'ok' : d2.error;
  // (3) full forgery: gold edited, matchHash + snapshot hash + integrity all recomputed.
  const forgedGold = structuredClone(snap);
  forgedGold.match.gold += 500;
  forgedGold.matchHash = hashRtsMatch(forgedGold.match);
  const { hash: _hg, ...goldPayload } = forgedGold;
  forgedGold.hash = sha256Hex(canonicalStringify(goldPayload));
  const d3 = decodeRtsSaveSlice(encodeRtsSaveSlice(forgedGold as unknown as Parameters<typeof encodeRtsSaveSlice>[0]), EMBER_DB);
  assert(!d3.ok && d3.error.includes(RTS_SAVE_ERR.MATCH_INVALID) && d3.error.includes(RTS_ERR.LEDGER_MISMATCH),
    `RTS-13: fully-rehashed gold forgery refused MATCH_INVALID/LEDGER_MISMATCH (${d3.ok ? 'ok' : d3.error})`);
  errors['goldForged'] = d3.ok ? 'ok' : d3.error;
  // (4) enemy state forged alive->killed without settlement, all hashes recomputed.
  const forgedEnemy = structuredClone(snap);
  const victim = forgedEnemy.match.enemies.find((e) => e.state === 'alive')!;
  victim.state = 'killed';
  victim.hp = 0;
  forgedEnemy.matchHash = hashRtsMatch(forgedEnemy.match);
  const { hash: _he, ...enemyPayload } = forgedEnemy;
  forgedEnemy.hash = sha256Hex(canonicalStringify(enemyPayload));
  const d4 = decodeRtsSaveSlice(encodeRtsSaveSlice(forgedEnemy as unknown as Parameters<typeof encodeRtsSaveSlice>[0]), EMBER_DB);
  assert(!d4.ok && d4.error.includes(RTS_SAVE_ERR.MATCH_INVALID) && d4.error.includes(RTS_ERR.TERMINAL_INCONSISTENT),
    `RTS-13: forged enemy kill refused MATCH_INVALID/TERMINAL_INCONSISTENT (${d4.ok ? 'ok' : d4.error})`);
  errors['enemyForged'] = d4.ok ? 'ok' : d4.error;
  // (5) wrong-dataset slice.
  const d5 = decodeRtsSaveSlice(JSON.stringify(slice), FROST_DB);
  assert(!d5.ok && d5.error.includes(RTS_SAVE_ERR.DATABASE_MISMATCH), `RTS-13: cross-dataset slice refused DATABASE_MISMATCH (${d5.ok ? 'ok' : d5.error})`);
  errors['wrongDataset'] = d5.ok ? 'ok' : d5.error;
  // Session restore path refuses the forged snapshot too; live state untouched throughout.
  const restoreErr = session.restore(forgedGold as RtsSnapshot);
  assert(restoreErr !== null && restoreErr.includes(RTS_SESSION_ERR.SNAPSHOT_INVALID), `RTS-13: session.restore refuses forged snapshot (${restoreErr})`);
  errors['sessionRestore'] = restoreErr ?? 'ok';
  assert(session.matchHashNow() === liveHash, 'RTS-13: live session hash untouched after every refusal');
  // Positive control: genuine slice restores into a fresh session exactly.
  const fresh = new RtsSession(emberScene);
  assert(fresh.restore(structuredClone(snap)) === null && fresh.matchHashNow() === liveHash, 'RTS-13: genuine snapshot restores exactly into a fresh session');
  evidence['RTS-13'] = { liveHash, snapStep: snap.match.step, errors };
});

// ---- RTS-15: scale baseline -----------------------------------------------------------------------------------------

await section('RTS-15', '规模基线：100/300 敌人档位步时（CPU 中位/max）+ 双跑哈希一致；不宣称 60fps', async () => {
  const scaleDb = (count: number): RtsDatabase => ({
    map: { width: 40, height: 20, blockedCells: [], spawnCells: [400], baseCells: [439] },
    towers: [{ id: 'pea', name: 'Pea', cost: 10, range: 4, damage: 1, fireIntervalSteps: 30, projectileSpeed: 2, sellRefundRatio: 0.5 }],
    enemies: [{ id: 'grunt', hp: 60, speed: 0.08, reward: 1, baseDamage: 1 }],
    waves: [{ groups: [{ enemyId: 'grunt', count, intervalSteps: 1, spawnIndex: 0 }] }],
    economy: { startGold: 1000, waveClearBonus: 0, baseHp: 500 },
  });
  const towerCells = [368, 376, 384, 392, 448, 456, 464, 472];
  const runTier = async (count: number, steps: number, crowdedAt: number): Promise<{
    hash: string; cpuMedian: number; cpuMax: number; wallMedian: number; wallMax: number; maxAlive: number; samples: number;
  }> => {
    const db = scaleDb(count);
    const session = new RtsSession(buildSceneFromDb(db, `g8-scale-${count}`));
    for (const cell of towerCells) assert((await session.buildTower('pea', cell)).ok, `RTS-15 setup: build pea@${cell}`);
    assert((await session.startWave()).ok, 'RTS-15 setup: startWave');
    const cpuMs: number[] = [];
    const wallMs: number[] = [];
    let maxAlive = 0;
    for (let i = 0; i < steps; i++) {
      const cpu0 = process.cpuUsage();
      const report = await session.stepOnce();
      const cpuDelta = process.cpuUsage(cpu0);
      const alive = session.match().enemies.filter((e) => e.state === 'alive').length;
      if (alive > maxAlive) maxAlive = alive;
      if (alive >= crowdedAt) {
        cpuMs.push((cpuDelta.user + cpuDelta.system) / 1000);
        wallMs.push(report.stepMs);
      }
      if (i % 20 === 19) await new Promise<void>((r) => setImmediate(r));
    }
    const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    assert(session.rejections.length === 0, `RTS-15 ${count}: zero core rejections at scale`);
    assert(validateRtsMatchState(session.match(), db).length === 0, `RTS-15 ${count}: state validates at scale`);
    return {
      hash: session.matchHashNow(),
      cpuMedian: median(cpuMs), cpuMax: Math.max(...cpuMs),
      wallMedian: median(wallMs), wallMax: Math.max(...wallMs),
      maxAlive, samples: cpuMs.length,
    };
  };
  const details: Record<string, unknown> = {};
  for (const [count, steps, crowdedAt] of [[100, 160, 80], [300, 340, 250]] as const) {
    const a = await runTier(count, steps, crowdedAt);
    const b = await runTier(count, steps, crowdedAt);
    assert(a.maxAlive >= crowdedAt, `RTS-15 ${count}: crowded tier reached (maxAlive ${a.maxAlive})`);
    assert(a.samples > 0, `RTS-15 ${count}: crowded step samples recorded (${a.samples})`);
    assert(a.cpuMedian < 250, `RTS-15 ${count}: CPU median ${a.cpuMedian.toFixed(2)}ms < 250ms loose bound`);
    assert(a.hash === b.hash, `RTS-15 ${count}: dual-run matchHash identical (${a.hash.slice(0, 12)}…)`);
    console.log(`  RTS-15 ${count}: cpuMedian=${a.cpuMedian.toFixed(2)}ms cpuMax=${a.cpuMax.toFixed(2)}ms wallMedian=${a.wallMedian.toFixed(2)}ms wallMax=${a.wallMax.toFixed(2)}ms maxAlive=${a.maxAlive} n=${a.samples}`);
    details[`tier${count}`] = {
      cpuMedianMs: Number(a.cpuMedian.toFixed(3)), cpuMaxMs: Number(a.cpuMax.toFixed(3)),
      wallMedianMs: Number(a.wallMedian.toFixed(3)), wallMaxMs: Number(a.wallMax.toFixed(3)),
      maxAlive: a.maxAlive, samples: a.samples, steps, matchHash: a.hash, dualRunHashEqual: a.hash === b.hash,
    };
  }
  details['note'] = 'VM ~1.5 shared cores, simulation-only cost (M0 pipeline commit dominated); recorded baseline only — no 60fps claim.';
  notes.push('RTS-15: step cost at 300 enemies is dominated by the M0 pipeline commit (full-state hash + delta/undo over the match state), not session simulation compute; numbers recorded as baseline, 60fps NOT claimed.');
  evidence['RTS-15'] = details;
});

// ---- RTS-16: concurrent commands ----------------------------------------------------------------------------------------

await section('RTS-16', '并发命令：同格双建造一成一拒；并发同结算 id 恰好一次', async () => {
  const ex = await seededCmdExecutor();
  // Concurrent same-cell builds (same baseRevision snapshot, submitted together).
  const envA = cmd(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'conc-a', step: 0 });
  const envB = cmd(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'conc-b', step: 0 });
  const [ra, rb] = await Promise.all([ex.submit(envA), ex.submit(envB)]);
  const committed = [ra, rb].filter((x) => x.status === 'committed').length;
  const rejected = [ra, rb].filter((x) => x.status === 'rejected');
  assert(committed === 1 && rejected.length === 1, `RTS-16: concurrent same-cell builds -> one committed, one rejected (got ${ra.status}/${rb.status})`);
  let m = matchOf(ex);
  assert(m.towers.length === 1 && m.gold === 150, 'RTS-16: exactly one tower built, gold charged once');
  const concurrentRejectCode = rejected[0]?.status === 'rejected' ? rejected[0].message : '';
  // Serial follow-up on the same cell is refused by name.
  await mustReject(ex, 'rts.buildTower', { defId: 'arrow', cell: 15, settlementId: 'conc-c', step: 0 }, RTS_ERR.CELL_OCCUPIED, 'RTS-16: serial same-cell build after concurrent winner');
  // Concurrent same-settlement kill: exactly one reward lands.
  await mustCommit(ex, 'rts.startWave', { step: 0 }, 'RTS-16 setup: startWave');
  await mustCommit(ex, 'rts.sessionStep', { step: 1, spawns: ['enemy-2'] }, 'RTS-16 setup: spawn');
  await mustCommit(ex, 'rts.sessionStep', { step: 2, damages: [{ instanceId: 'enemy-2', damage: 30 }] }, 'RTS-16 setup: lethal');
  const goldBefore = matchOf(ex).gold;
  const kA = cmd(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'conc-kill', step: 2 });
  const kB = cmd(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'conc-kill', step: 2 });
  const [ka, kb] = await Promise.all([ex.submit(kA), ex.submit(kB)]);
  m = matchOf(ex);
  assert(m.gold === goldBefore + 8, `RTS-16: concurrent same-settlement kill pays exactly once (${goldBefore} -> ${m.gold})`);
  assert(m.settlements.filter((s) => s.settlementId === 'conc-kill').length === 1, 'RTS-16: exactly one conc-kill settlement in ledger');
  assert(m.enemies[0]?.state === 'killed', 'RTS-16: enemy terminal exactly once');
  const r3 = await ex.submit(cmd(ex, 'rts.enemyKilled', { instanceId: 'enemy-2', settlementId: 'conc-kill', step: 2 }));
  assert(r3.status === 'committed' && matchOf(ex).gold === goldBefore + 8, 'RTS-16: serial same-settlement retry still pays nothing');
  ledgerCheck(matchOf(ex), CMD_DB, 'RTS-16 final');
  evidence['RTS-16'] = {
    concurrentBuild: { a: ra.status, b: rb.status, rejectedMessage: concurrentRejectCode },
    concurrentKill: { a: ka.status, b: kb.status, goldBefore, goldAfter: matchOf(ex).gold },
  };
});

// ---- RTS-17: competitive registration boundary ------------------------------------------------------------------------------

await section('RTS-17', '竞技登记：清单 rts 段与验证区显式登记单机 VERIFIED、竞技/GPU NOT VERIFIED（U6 收紧，对照 RACE-16）', async () => {
  const manifest = JSON.parse(fs.readFileSync('docs/ai-authoring/capability-manifest.json', 'utf8')) as Record<string, unknown>;
  const manifestJson = JSON.stringify(manifest);
  for (const c of ['rts.setDatabase', 'rts.buildTower', 'rts.sellTower', 'rts.upgradeTower', 'rts.startWave', 'rts.enemyKilled', 'rts.enemyLeaked', 'rts.waveCleared', 'rts.pause', 'rts.resume', 'rts.settleMatch', 'rts.sessionStep']) {
    assert(manifestJson.includes(c), `RTS-17: capability manifest registers ${c} (U2 regeneration)`);
  }
  assert(manifestJson.includes('RtsMatch'), 'RTS-17: capability manifest registers RtsMatch component');
  const verification = manifest['verification'] as { areas?: { area: string; status: string }[] } | undefined;
  const areas = verification?.areas ?? [];
  const racingCompetitive = areas.find((a) => /racing/i.test(a.area) && /public/i.test(a.area) && /competitive/i.test(a.area));
  assert(racingCompetitive !== undefined && racingCompetitive.status === 'NOT VERIFIED', 'RTS-17: manifest racing public competitive area registered NOT VERIFIED');
  assert(areas.find((a) => /racing/i.test(a.area) && /LAN/i.test(a.area))?.status === 'VERIFIED', 'RTS-17: racing LAN-host integration registered VERIFIED (AC-T26, scoped)');
  const rtsAreas = areas.filter((a) => /\brts\b|tower.?defense/i.test(a.area));
  const positiveClaims = manifestJson.replace(/NOT VERIFIED/g, '');
  const rtsClaimMatches = [...positiveClaims.matchAll(/(competitive|networked)[^\"]{0,80}VERIFIED/gi)];
  assert(rtsClaimMatches.every((m) => /LAN|AC-T2[56]/.test(m[0])), `RTS-17: every competitive VERIFIED mention in the manifest is LAN/AC-T scoped (${rtsClaimMatches.length} matches)`);
  assert(!rtsAreas.some((a) => /competitive|networked/i.test(a.area) && a.status === 'VERIFIED'), 'RTS-17: no RTS competitive VERIFIED area');
  // U6: the explicit registrations must exist — single-player RTS
  // VERIFIED areas, and competitive/networked RTS registered
  // NOT VERIFIED (pending G13). A competitive VERIFIED claim
  // anywhere would be the hard failure. (Guard wording lesson
  // from G5 U6: the positiveClaims scan above strips the literal
  // NOT VERIFIED first, so negation prose containing "verified"
  // as a substring near competitive/networked would
  // false-positive — manifest prose avoids it; the guard itself
  // is unchanged, not weakened.)
  assert('rts' in manifest, 'RTS-17: capability manifest has an rts section');
  assert(rtsAreas.length >= 4, `RTS-17: manifest verification registers rts areas explicitly (found ${rtsAreas.length})`);
  const competitiveArea = rtsAreas.find((a) => /competitive|networked/i.test(a.area));
  assert(competitiveArea !== undefined, 'RTS-17: manifest verification explicitly registers a competitive/networked rts area');
  assert(competitiveArea!.status === 'NOT VERIFIED', `RTS-17: competitive rts registered NOT VERIFIED (got ${competitiveArea!.status})`);
  const gpuArea = rtsAreas.find((a) => /GPU|real-device/i.test(a.area));
  assert(gpuArea !== undefined && gpuArea.status === 'NOT VERIFIED', 'RTS-17: rts GPU/real-device registered NOT VERIFIED');
  assert(rtsAreas.some((a) => /single-player/i.test(a.area) && a.status === 'VERIFIED'), 'RTS-17: single-player rts runtime registered VERIFIED');
  // Guide chapter 23 carries the same registration wording.
  const guide = fs.readFileSync('docs/ai-authoring/23-rts-tower-defense.md', 'utf8');
  assert(guide.includes('NOT VERIFIED — networked/competitive RTS/TD'), 'RTS-17: guide chapter 23 registers networked/competitive RTS/TD NOT VERIFIED');
  assert(guide.includes('60 fps is not'), 'RTS-17: guide chapter 23 refuses a 60fps claim at the scale tiers');
  // Plan wording (kept from U4; the registration must agree across all three).
  const plan = fs.readFileSync('docs/G8_PLAN.md', 'utf8');
  assert(plan.includes('联网竞技（待 G13）'), 'RTS-17: G8_PLAN registers networked/competitive play as pending G13');
  assert(plan.includes('RTS-17 竞技 NOT VERIFIED'), 'RTS-17: G8_PLAN carries the explicit RTS-17 NOT VERIFIED registration line');
  assert(plan.includes('100–1000 单位寻路成熟宣称（只做 100/300 规模基线）'), 'RTS-17: G8_PLAN limits scale claims to the 100/300 baseline');
  const hasRtsSection = 'rts' in manifest;
  const hasCompetitiveRegistration = competitiveArea !== undefined && competitiveArea.status === 'NOT VERIFIED';
  evidence['RTS-17'] = {
    manifestCommands: (manifest['counts'] as Record<string, unknown>)['commands'],
    hasRtsSection, rtsVerificationAreas: rtsAreas,
    racingCompetitiveStatus: racingCompetitive?.status ?? 'MISSING',
    competitiveRegistration: hasCompetitiveRegistration ? 'NOT VERIFIED (registered)' : 'MISSING',
    note: 'U6 manifest: rts section + verification areas registered explicitly; competitive/networked RTS NOT VERIFIED pending G13-Core + G13-Detection; single-player runtime/autoBot/editor/HUD VERIFIED (software path, SwiftShader).',
  };
  console.log(`  RTS-17: rts section=${hasRtsSection}, rts areas=${rtsAreas.length}, rts competitive=${competitiveArea?.status}, racing competitive=${racingCompetitive?.status}`);
});

// ---- evidence -------------------------------------------------------------------------------------------------------------

fs.mkdirSync('docs/evidence/g8', { recursive: true });
fs.writeFileSync('docs/evidence/g8/e2e-g8-rts.json', JSON.stringify({ failures, notes, evidence }, null, 2));
console.log(failures === 0 ? '\nALL G8 E2E CHECKS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
