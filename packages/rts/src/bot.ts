// G8 RTS autoBot (2.3.0 U3): a deterministic, data-driven build
// strategy that plays a full match through the session's M0
// player inputs (build/upgrade/startWave) and fixed steps. The
// bot is a *player*: it only reads the authoritative match state
// the session exposes and proposes commands; the core validates
// every placement (gold, occupancy, would-block-path) and every
// rejection is recorded by name in the result. It never writes
// gold, settlements or lifecycles directly.
//
// Strategy (strictly ordered, no RNG, no wall clock):
// - Build phase: execute the plan's build order head-first while
//   affordable (an unaffordable head defers the whole queue to
//   the next build phase — the sequence is never reordered),
//   then the upgrade order (towers addressed by cell, upgraded
//   repeatedly until their target level), then start the wave.
// - Wave phase: step the simulation; after each step, when gold
//   reaches waveBuildThreshold + the next pending action's cost,
//   execute exactly one pending build/upgrade. A build refused
//   because a living enemy stands on the cell is deferred and
//   retried on later steps; any other refusal drops the entry
//   and is recorded as a plan failure.
// Identical plan + identical database => identical matchHash.
import {
  findPathToBase, hashRtsMatch, maxTowerLevel, towerDefOf,
  type RtsDatabase, type RtsMatchState,
} from '@aether/engine-core';

export interface RtsBotBuildEntry {
  defId: string;
  cell: number;
}

export interface RtsBotUpgradeEntry {
  /** Cell of the tower to upgrade (must appear in buildOrder). */
  cell: number;
  /** Level to reach (1..maxLevel of that tower def). */
  targetLevel: number;
}

export interface RtsBotPlan {
  buildOrder: RtsBotBuildEntry[];
  upgrades?: RtsBotUpgradeEntry[];
  /**
   * During a wave, execute the next pending build/upgrade once
   * gold >= waveBuildThreshold + its cost. Default 0 (build as
   * soon as affordable).
   */
  waveBuildThreshold?: number;
  /** Hard cap on stepOnce calls (default 60000). */
  maxSteps?: number;
}

/** Structural session surface the bot drives (RtsSession fits). */
export interface RtsBotSessionLike {
  match(): RtsMatchState;
  buildTower(defId: string, cell: number): Promise<{ ok: boolean; code?: string; message?: string }>;
  upgradeTower(instanceId: string): Promise<{ ok: boolean; code?: string; message?: string }>;
  startWave(): Promise<{ ok: boolean; code?: string; message?: string }>;
  stepOnce(): Promise<unknown>;
}

export interface RtsBotActionFailure {
  action: 'build' | 'upgrade' | 'startWave';
  defId?: string;
  cell?: number;
  code: string;
  message: string;
  step: number;
  phase: string;
}

export interface RtsBotResult {
  outcome: 'won' | 'lost' | 'step-limit';
  /** stepOnce calls executed. */
  steps: number;
  gold: number;
  baseHp: number;
  kills: number;
  leaks: number;
  wavesCleared: number;
  towersBuilt: number;
  upgradesApplied: number;
  /** Wave-phase builds deferred by a living enemy on the cell. */
  deferredBuilds: number;
  failures: RtsBotActionFailure[];
  matchHash: string;
}

export const RTS_BOT_DEFAULT_MAX_STEPS = 60_000;

/**
 * Statically validate a bot plan against a database: known defs,
 * legal distinct cells, cumulative would-block-path simulation
 * in build order, upgrade targets reachable, and total plan cost
 * within the maximum earnable gold (start + all kill rewards +
 * all wave bonuses). Returns named problems; empty = valid.
 */
export function validateRtsBotPlan(db: RtsDatabase, plan: RtsBotPlan): string[] {
  const problems: string[] = [];
  if (!plan || !Array.isArray(plan.buildOrder)) {
    return ['RTS_BOT_PLAN_INVALID: plan.buildOrder must be an array'];
  }
  const cellCount = db.map.width * db.map.height;
  const blocked = new Set(db.map.blockedCells);
  const spawns = new Set(db.map.spawnCells);
  const bases = new Set(db.map.baseCells);
  const seenCells = new Set<number>();
  const towerCells = new Set<number>();
  let planCost = 0;
  for (const [i, entry] of plan.buildOrder.entries()) {
    const label = `buildOrder[${i}]`;
    if (!entry || typeof entry.defId !== 'string') {
      problems.push(`RTS_BOT_PLAN_INVALID: ${label} missing defId`);
      continue;
    }
    const def = towerDefOf(db, entry.defId);
    if (!def) {
      problems.push(`RTS_UNKNOWN_TOWER_DEF: ${label} references unknown tower def '${entry.defId}'`);
      continue;
    }
    planCost += def.cost;
    if (!Number.isInteger(entry.cell) || entry.cell < 0 || entry.cell >= cellCount) {
      problems.push(`RTS_CELL_OUT_OF_BOUNDS: ${label} cell ${entry.cell} outside 0..${cellCount - 1}`);
      continue;
    }
    if (blocked.has(entry.cell)) problems.push(`RTS_CELL_NOT_BUILDABLE: ${label} cell ${entry.cell} is blocked terrain`);
    if (spawns.has(entry.cell)) problems.push(`RTS_CELL_NOT_BUILDABLE: ${label} cell ${entry.cell} is a spawn cell`);
    if (bases.has(entry.cell)) problems.push(`RTS_CELL_NOT_BUILDABLE: ${label} cell ${entry.cell} is a base cell`);
    if (seenCells.has(entry.cell)) problems.push(`RTS_CELL_OCCUPIED: ${label} cell ${entry.cell} appears twice in buildOrder`);
    seenCells.add(entry.cell);
    towerCells.add(entry.cell);
    for (const spawnCell of db.map.spawnCells) {
      if (!findPathToBase(db, spawnCell, towerCells).ok) {
        problems.push(`RTS_PATH_WOULD_BLOCK: ${label} building at cell ${entry.cell} would cut spawn cell ${spawnCell} off from the base`);
        break;
      }
    }
  }
  const buildDefByCell = new Map(plan.buildOrder.map((e) => [e.cell, e.defId]));
  for (const [i, up] of (plan.upgrades ?? []).entries()) {
    const label = `upgrades[${i}]`;
    const defId = buildDefByCell.get(up?.cell);
    if (defId === undefined) {
      problems.push(`RTS_BOT_PLAN_INVALID: ${label} cell ${up?.cell} has no tower in buildOrder`);
      continue;
    }
    const def = towerDefOf(db, defId)!;
    if (!Number.isInteger(up.targetLevel) || up.targetLevel < 1 || up.targetLevel > maxTowerLevel(def)) {
      problems.push(`RTS_MAX_LEVEL: ${label} targetLevel ${up.targetLevel} outside 1..${maxTowerLevel(def)} for '${defId}'`);
      continue;
    }
    for (let lv = 0; lv < up.targetLevel; lv++) planCost += def.levels![lv]!.cost;
  }
  if (plan.waveBuildThreshold !== undefined
    && (!Number.isInteger(plan.waveBuildThreshold) || plan.waveBuildThreshold < 0)) {
    problems.push(`RTS_BOT_PLAN_INVALID: waveBuildThreshold must be a non-negative integer, got ${plan.waveBuildThreshold}`);
  }
  if (plan.maxSteps !== undefined
    && (!Number.isInteger(plan.maxSteps) || plan.maxSteps < 1)) {
    problems.push(`RTS_BOT_PLAN_INVALID: maxSteps must be a positive integer, got ${plan.maxSteps}`);
  }
  const maxIncome = db.economy.startGold
    + db.waves.reduce((n, w) => n + db.economy.waveClearBonus
      + w.groups.reduce((m, g) => m + g.count * (db.enemies.find((e) => e.id === g.enemyId)?.reward ?? 0), 0), 0);
  if (planCost > maxIncome) {
    problems.push(`RTS_BOT_PLAN_UNAFFORDABLE: plan cost ${planCost} exceeds maximum earnable gold ${maxIncome}`);
  }
  return problems;
}

interface PendingUpgrade {
  cell: number;
  targetLevel: number;
}

/**
 * Play a full match with the given plan. Deterministic: every
 * decision reads only the match state and the plan queues.
 * Yields to the macrotask queue every 100 steps so long matches
 * do not starve host timers (does not affect the simulation).
 */
export async function runRtsAutoBot(
  session: RtsBotSessionLike, db: RtsDatabase, plan: RtsBotPlan,
): Promise<RtsBotResult> {
  const maxSteps = plan.maxSteps ?? RTS_BOT_DEFAULT_MAX_STEPS;
  const threshold = plan.waveBuildThreshold ?? 0;
  const pendingBuilds: RtsBotBuildEntry[] = [...plan.buildOrder];
  const pendingUpgrades: PendingUpgrade[] = (plan.upgrades ?? []).map((u) => ({ ...u }));
  const failures: RtsBotActionFailure[] = [];
  let steps = 0;
  let towersBuilt = 0;
  let upgradesApplied = 0;
  let deferredBuilds = 0;

  const recordFailure = (
    action: RtsBotActionFailure['action'],
    outcome: { code?: string; message?: string },
    extra: { defId?: string; cell?: number },
  ): void => {
    const match = session.match();
    failures.push({
      action, ...extra,
      code: outcome.code ?? 'RTS_BOT_COMMAND_FAILED',
      message: outcome.message ?? 'command failed without a message',
      step: match.step, phase: match.phase,
    });
  };

  /** Attempt the head build. Returns 'built' | 'deferred' | 'dropped'. */
  const attemptHeadBuild = async (duringWave: boolean): Promise<'built' | 'deferred' | 'dropped'> => {
    const entry = pendingBuilds[0]!;
    const def = towerDefOf(db, entry.defId);
    if (!def) {
      recordFailure('build', { code: 'RTS_UNKNOWN_TOWER_DEF', message: `unknown tower def '${entry.defId}'` }, entry);
      pendingBuilds.shift();
      return 'dropped';
    }
    const match = session.match();
    const goldNeeded = duringWave ? threshold + def.cost : def.cost;
    if (match.gold < goldNeeded) return 'deferred';
    const outcome = await session.buildTower(entry.defId, entry.cell);
    if (outcome.ok) {
      pendingBuilds.shift();
      towersBuilt++;
      return 'built';
    }
    if (duringWave && outcome.code === 'RTS_CELL_OCCUPIED') {
      deferredBuilds++;
      return 'deferred';
    }
    if (outcome.code === 'RTS_INSUFFICIENT_GOLD') return 'deferred';
    recordFailure('build', outcome, entry);
    pendingBuilds.shift();
    return 'dropped';
  };

  /** Attempt the head upgrade (one level). Returns 'upgraded' | 'deferred' | 'dropped' | 'done'. */
  const attemptHeadUpgrade = async (duringWave: boolean): Promise<'upgraded' | 'deferred' | 'dropped' | 'done'> => {
    const entry = pendingUpgrades[0]!;
    const match = session.match();
    const tower = match.towers.find((t) => t.cell === entry.cell);
    if (!tower) return 'deferred'; // its build is still pending
    if (tower.level >= entry.targetLevel) {
      pendingUpgrades.shift();
      return 'done';
    }
    const def = towerDefOf(db, tower.defId);
    const cost = def?.levels?.[tower.level]?.cost;
    if (cost === undefined) {
      recordFailure('upgrade', { code: 'RTS_MAX_LEVEL', message: `tower at cell ${entry.cell} cannot reach level ${entry.targetLevel}` }, { cell: entry.cell });
      pendingUpgrades.shift();
      return 'dropped';
    }
    const goldNeeded = duringWave ? threshold + cost : cost;
    if (match.gold < goldNeeded) return 'deferred';
    const outcome = await session.upgradeTower(tower.instanceId);
    if (outcome.ok) {
      upgradesApplied++;
      if (tower.level + 1 >= entry.targetLevel) pendingUpgrades.shift();
      return 'upgraded';
    }
    if (outcome.code === 'RTS_INSUFFICIENT_GOLD') return 'deferred';
    recordFailure('upgrade', outcome, { cell: entry.cell });
    pendingUpgrades.shift();
    return 'dropped';
  };

  /** One wave-phase action: head build first, else head upgrade. */
  const wavePhaseAction = async (): Promise<void> => {
    if (pendingBuilds.length > 0) {
      const r = await attemptHeadBuild(true);
      if (r !== 'deferred') return;
      // A deferred head build (unaffordable or enemy-occupied)
      // does not block upgrades the gold already covers... except
      // when the deferral is purely affordability: gold is then
      // below the build cost and an upgrade attempt would spend
      // the savings. Only fall through on enemy-occupied deferral,
      // which attemptHeadBuild counts separately.
      const match = session.match();
      const headDef = towerDefOf(db, pendingBuilds[0]!.defId);
      if (!headDef || match.gold < threshold + headDef.cost) return;
    }
    if (pendingUpgrades.length > 0) await attemptHeadUpgrade(true);
  };

  let outcome: RtsBotResult['outcome'] = 'step-limit';
  while (steps < maxSteps) {
    const match = session.match();
    if (match.phase === 'won' || match.phase === 'lost') {
      outcome = match.phase;
      break;
    }
    if (match.phase === 'build') {
      // Build phase: drain builds, then upgrades, in strict order.
      while (pendingBuilds.length > 0) {
        const r = await attemptHeadBuild(false);
        if (r === 'deferred') break;
      }
      while (pendingUpgrades.length > 0) {
        const r = await attemptHeadUpgrade(false);
        if (r === 'deferred') break;
      }
      const started = await session.startWave();
      if (!started.ok) {
        recordFailure('startWave', started, {});
        break;
      }
      continue;
    }
    if (match.phase === 'paused') {
      recordFailure('startWave', { code: 'RTS_MATCH_PAUSED', message: 'bot does not resume paused matches' }, {});
      break;
    }
    // Wave phase.
    await session.stepOnce();
    steps++;
    if (steps % 100 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (session.match().phase === 'wave') await wavePhaseAction();
  }
  const final = session.match();
  if (final.phase === 'won' || final.phase === 'lost') outcome = final.phase;
  return {
    outcome,
    steps,
    gold: final.gold,
    baseHp: final.baseHp,
    kills: final.enemies.filter((e) => e.state === 'killed').length,
    leaks: final.enemies.filter((e) => e.state === 'leaked').length,
    wavesCleared: final.settlements.filter((s) => s.kind === 'wave-bonus').length,
    towersBuilt,
    upgradesApplied,
    deferredBuilds,
    failures,
    matchHash: hashRtsMatch(final),
  };
}
