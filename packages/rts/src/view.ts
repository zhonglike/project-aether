// G8 RTS HUD view model (2.3.0 U3): derived from the runtime
// session's rtsView (render-ready positions, routes, projectiles)
// enriched with the database (tower menu, wave composition) and,
// when supplied, the authoritative core match state (wave
// progress counters, settlement-screen accounting). The player
// HUD renders exclusively from this structure; it never reads
// core internals directly.
//
// Enemy AI intent isolation (package contract, mirrored in
// README.md): enemies only ever advance along their core-computed
// route toward the base (intent 'advance-to-base'); tower
// targeting follows the core rule (in-range enemy with maximum
// path progress, instanceSeq tie-break). This package never
// writes gold, settlements or lifecycles — the autoBot proposes
// player inputs through the session's M0 commands only, and every
// rejection is recorded by name.
import {
  enemyDefOf, findPathToBase, maxTowerLevel, rtsCellCoords,
  towerDefOf, towerInvestedAtLevel, towerStatsAtLevel,
  type RtsDatabase, type RtsMatchState, type RtsPhase,
} from '@aether/engine-core';

/** Enemy AI intent isolation statement (package-level contract). */
export const RTS_AI_ISOLATION_STATEMENT =
  'enemy AI only advances along its core route to the base; tower targeting follows the core rule (max path progress, instanceSeq tie-break); gold and lifecycles change only through M0 settlement commands';

/**
 * Structural mirror of the runtime session's RtsView (the fields
 * the HUD derivation reads). The runtime's RtsView is assignable
 * to this shape; declaring it locally keeps @aether/rts free of a
 * runtime dependency (mirrors cards/racing layering).
 */
export interface RtsViewLike {
  phase: RtsPhase;
  gold: number;
  baseHp: number;
  waveIndex: number;
  totalWaves: number;
  step: number;
  pathVersion: number;
  matchHash: string;
  map: { width: number; height: number; blockedCells: number[]; spawnCells: number[]; baseCells: number[] };
  paths: Array<{ spawnCell: number; cells: number[] }>;
  towers: Array<{
    instanceId: string; defId: string; cell: number; x: number; y: number;
    level: number; cooldownSteps: number; range: number;
  }>;
  enemies: Array<{
    instanceId: string; defId: string; hp: number; maxHp: number;
    cell: number; x: number; y: number; pathProgress: number;
    state: 'alive' | 'killed' | 'leaked'; intent: 'advance-to-base';
  }>;
  projectiles: Array<{ towerId: string; targetId: string; damage: number; fireStep: number; hitStep: number }>;
  events: Array<{ step: number; kind: string; instanceId?: string; towerId?: string; cell?: number; message?: string }>;
  aiIsolation: string;
}

export interface RtsHudTowerMenuEntry {
  defId: string;
  name: string;
  cost: number;
  /** gold >= cost right now. */
  affordable: boolean;
  range: number;
  damage: number;
  fireIntervalSteps: number;
  projectileSpeed: number;
  /** Damage per second at 60 fixed steps/s (display value). */
  dps: number;
  maxLevel: number;
  sellRefundRatio: number;
}

export interface RtsHudTower {
  instanceId: string;
  defId: string;
  cell: number;
  x: number;
  y: number;
  level: number;
  maxLevel: number;
  range: number;
  damage: number;
  cooldownSteps: number;
  /** Cost of the next upgrade; null at max level. */
  upgradeCost: number | null;
  upgradeAffordable: boolean;
  /** Gold refunded if sold now (floor of invested * ratio). */
  sellRefund: number;
  /** Cells inside this tower's range disc (range preview data). */
  rangeCells: number[];
}

export interface RtsHudEnemy {
  instanceId: string;
  defId: string;
  hp: number;
  maxHp: number;
  /** hp / maxHp clamped to 0..1 (health-bar fraction). */
  hpFraction: number;
  cell: number;
  x: number;
  y: number;
  pathProgress: number;
  state: 'alive' | 'killed' | 'leaked';
  intent: 'advance-to-base';
}

export interface RtsHudWaveProgress {
  /** 1-based display number of the active/next wave (clamped). */
  waveNumber: number;
  totalWaves: number;
  clearedWaves: number;
  alive: number;
  killedThisWave: number;
  leakedThisWave: number;
  /** Enemies of the active wave already spawned; null without match state. */
  spawnedThisWave: number | null;
  /** Enemies in the active (or next, in build phase) wave; null without match state during a wave. */
  totalThisWave: number | null;
  /** Unspawned + alive of the active wave; null without match state. */
  remaining: number | null;
}

export interface RtsHudWavePreviewGroup {
  enemyId: string;
  count: number;
  spawnIndex: number;
  hp: number;
  speed: number;
  reward: number;
  baseDamage: number;
}

export interface RtsHudWavePreview {
  waveIndex: number;
  waveId: string | null;
  totalEnemies: number;
  groups: RtsHudWavePreviewGroup[];
}

export interface RtsHudRangePreview {
  defId: string;
  cell: number;
  x: number;
  y: number;
  range: number;
  /** Cells inside the range disc at this cell (preview shading). */
  cells: number[];
  affordable: boolean;
  /** Statically buildable: in bounds, not blocked/spawn/base/occupied. */
  buildable: boolean;
  /** Named reason when not buildable (core code), else null. */
  blockedReason: string | null;
  /** True when placing here would cut a spawn off from the base. */
  wouldBlockPath: boolean;
}

export interface RtsHudSettlement {
  outcome: 'won' | 'lost';
  wavesCleared: number;
  totalWaves: number;
  kills: number;
  leaks: number;
  /** Gold accounting from the settlement ledger; null without match state. */
  killRewards: number | null;
  waveBonuses: number | null;
  buildSpend: number | null;
  upgradeSpend: number | null;
  sellRefunds: number | null;
  finalGold: number;
  baseHp: number;
  baseHpMax: number;
  stepsElapsed: number;
  towersStanding: number;
}

export interface RtsHudView {
  phase: RtsPhase;
  gold: number;
  baseHp: number;
  baseHpMax: number;
  step: number;
  pathVersion: number;
  matchHash: string;
  /** Build/sell/upgrade inputs are accepted in this phase. */
  canBuild: boolean;
  canStartWave: boolean;
  wave: RtsHudWaveProgress;
  /** Composition of the next wave to face; null when none remain. */
  nextWave: RtsHudWavePreview | null;
  towerMenu: RtsHudTowerMenuEntry[];
  towers: RtsHudTower[];
  enemies: RtsHudEnemy[];
  projectiles: RtsViewLike['projectiles'];
  map: RtsViewLike['map'];
  paths: RtsViewLike['paths'];
  /** Union of all current route cells, sorted (path shading). */
  pathCells: number[];
  /** Placement preview for opts.preview, else null. */
  rangePreview: RtsHudRangePreview | null;
  /** Settlement-screen data once the match is won/lost, else null. */
  settlement: RtsHudSettlement | null;
  events: RtsViewLike['events'];
  aiIsolation: string;
}

export interface RtsHudOptions {
  /** Authoritative match state (session.match()) for exact wave
   *  progress + settlement accounting. Without it, counters that
   *  only the core knows are null instead of guessed. */
  match?: RtsMatchState;
  /** Candidate placement to preview (tower menu hover/selection). */
  preview?: { defId: string; cell: number };
}

/**
 * Cells whose centers lie within `range` (Euclidean, cell units)
 * of `cell`'s center — the same disc the core targeting rule
 * uses. Sorted ascending; out-of-bounds cells excluded.
 */
export function rangeCellsFor(db: RtsDatabase, cell: number, range: number): number[] {
  const origin = rtsCellCoords(db.map, cell);
  const reach = Math.ceil(range);
  const cells: number[] = [];
  for (let y = origin.y - reach; y <= origin.y + reach; y++) {
    if (y < 0 || y >= db.map.height) continue;
    for (let x = origin.x - reach; x <= origin.x + reach; x++) {
      if (x < 0 || x >= db.map.width) continue;
      if (Math.hypot(x - origin.x, y - origin.y) <= range + 1e-9) {
        cells.push(y * db.map.width + x);
      }
    }
  }
  return cells.sort((a, b) => a - b);
}

/**
 * Placement preview for one candidate tower: range disc,
 * affordability, static buildability (named core reason when
 * refused) and the would-block-path verdict, all computed with
 * the core's own pathfinding so the preview cannot promise a
 * placement the core would reject for blocking.
 */
export function previewTowerPlacement(
  db: RtsDatabase, match: RtsMatchState, defId: string, cell: number,
): RtsHudRangePreview {
  return placementPreview(
    db, match.gold,
    new Set(match.towers.map((t) => t.cell)),
    match.enemies.filter((e) => e.state === 'alive'),
    defId, cell,
  );
}

function placementPreview(
  db: RtsDatabase, gold: number, towerCells: ReadonlySet<number>,
  aliveEnemies: ReadonlyArray<{ cell: number }>, defId: string, cell: number,
): RtsHudRangePreview {
  const def = towerDefOf(db, defId);
  const cellCount = db.map.width * db.map.height;
  const inBounds = Number.isInteger(cell) && cell >= 0 && cell < cellCount;
  const coords = inBounds ? rtsCellCoords(db.map, cell) : { x: -1, y: -1 };
  const range = def ? def.range : 0;
  let blockedReason: string | null = null;
  if (!def) blockedReason = `RTS_UNKNOWN_TOWER_DEF: unknown tower def '${defId}'`;
  else if (!inBounds) blockedReason = `RTS_CELL_OUT_OF_BOUNDS: cell ${cell} outside 0..${cellCount - 1}`;
  else if (db.map.blockedCells.includes(cell)) blockedReason = `RTS_CELL_NOT_BUILDABLE: cell ${cell} is blocked terrain`;
  else if (db.map.spawnCells.includes(cell)) blockedReason = `RTS_CELL_NOT_BUILDABLE: cell ${cell} is a spawn cell`;
  else if (db.map.baseCells.includes(cell)) blockedReason = `RTS_CELL_NOT_BUILDABLE: cell ${cell} is a base cell`;
  else if (towerCells.has(cell)) blockedReason = `RTS_CELL_OCCUPIED: cell ${cell} already holds a tower`;
  else if (aliveEnemies.some((e) => e.cell === cell)) {
    blockedReason = `RTS_CELL_OCCUPIED: cell ${cell} is occupied by a living enemy`;
  }
  let wouldBlockPath = false;
  if (blockedReason === null) {
    const extraBlocked = new Set(towerCells);
    extraBlocked.add(cell);
    wouldBlockPath = db.map.spawnCells.some((s) => !findPathToBase(db, s, extraBlocked).ok)
      || aliveEnemies.some((e) => !findPathToBase(db, e.cell, extraBlocked).ok);
    if (wouldBlockPath) {
      blockedReason = `RTS_PATH_WOULD_BLOCK: building at cell ${cell} would cut a spawn or living enemy off from the base`;
    }
  }
  return {
    defId, cell, x: coords.x, y: coords.y, range,
    cells: def && inBounds ? rangeCellsFor(db, cell, range) : [],
    affordable: def ? gold >= def.cost : false,
    buildable: blockedReason === null,
    blockedReason,
    wouldBlockPath,
  };
}

function wavePreview(db: RtsDatabase, waveIndex: number): RtsHudWavePreview | null {
  const wave = db.waves[waveIndex];
  if (!wave) return null;
  const groups: RtsHudWavePreviewGroup[] = wave.groups.map((g) => {
    const def = enemyDefOf(db, g.enemyId);
    return {
      enemyId: g.enemyId, count: g.count, spawnIndex: g.spawnIndex,
      hp: def?.hp ?? 0, speed: def?.speed ?? 0,
      reward: def?.reward ?? 0, baseDamage: def?.baseDamage ?? 0,
    };
  });
  return {
    waveIndex,
    waveId: wave.id ?? null,
    totalEnemies: groups.reduce((n, g) => n + g.count, 0),
    groups,
  };
}

function buildSettlement(
  view: RtsViewLike, db: RtsDatabase, match: RtsMatchState | undefined,
): RtsHudSettlement | null {
  if (view.phase !== 'won' && view.phase !== 'lost') return null;
  const kills = match
    ? match.enemies.filter((e) => e.state === 'killed').length
    : view.enemies.filter((e) => e.state === 'killed').length;
  const leaks = match
    ? match.enemies.filter((e) => e.state === 'leaked').length
    : view.enemies.filter((e) => e.state === 'leaked').length;
  const sumKind = (kind: string): number | null => match
    ? match.settlements.filter((s) => s.kind === kind).reduce((n, s) => n + s.amount, 0)
    : null;
  const buildSpend = sumKind('build');
  const upgradeSpend = sumKind('upgrade');
  const neg = (n: number | null): number | null => (n === null || n === 0 ? n : -n);
  return {
    outcome: view.phase,
    wavesCleared: view.waveIndex,
    totalWaves: view.totalWaves,
    kills,
    leaks,
    killRewards: sumKind('kill-reward'),
    waveBonuses: sumKind('wave-bonus'),
    buildSpend: neg(buildSpend),
    upgradeSpend: neg(upgradeSpend),
    sellRefunds: sumKind('sell'),
    finalGold: view.gold,
    baseHp: view.baseHp,
    baseHpMax: db.economy.baseHp,
    stepsElapsed: view.step,
    towersStanding: view.towers.length,
  };
}

/**
 * Build the HUD view model from the session rtsView + database.
 * Pure: inputs are never mutated and every returned object is
 * fresh. Wave-progress counters and settlement accounting are
 * exact when opts.match is supplied; without it they degrade to
 * view-derivable counts with core-only fields null (never
 * guessed).
 */
export function buildRtsHudView(
  view: RtsViewLike, db: RtsDatabase, opts?: RtsHudOptions,
): RtsHudView {
  const match = opts?.match;
  const canBuild = view.phase === 'build' || view.phase === 'wave';
  const towerMenu: RtsHudTowerMenuEntry[] = db.towers.map((def) => ({
    defId: def.id,
    name: def.name,
    cost: def.cost,
    affordable: view.gold >= def.cost,
    range: def.range,
    damage: def.damage,
    fireIntervalSteps: def.fireIntervalSteps,
    projectileSpeed: def.projectileSpeed,
    dps: (def.damage * 60) / def.fireIntervalSteps,
    maxLevel: maxTowerLevel(def),
    sellRefundRatio: def.sellRefundRatio,
  }));
  const towers: RtsHudTower[] = view.towers.map((t) => {
    const def = towerDefOf(db, t.defId);
    const stats = def ? towerStatsAtLevel(def, t.level) : null;
    const maxLevel = def ? maxTowerLevel(def) : 0;
    const upgradeCost = def && t.level < maxLevel ? def.levels![t.level]!.cost : null;
    const invested = def ? towerInvestedAtLevel(def, t.level) : 0;
    return {
      instanceId: t.instanceId, defId: t.defId, cell: t.cell, x: t.x, y: t.y,
      level: t.level, maxLevel,
      range: stats?.range ?? t.range,
      damage: stats?.damage ?? 0,
      cooldownSteps: t.cooldownSteps,
      upgradeCost,
      upgradeAffordable: upgradeCost !== null && view.gold >= upgradeCost,
      sellRefund: def ? Math.floor(invested * def.sellRefundRatio + 1e-9) : 0,
      rangeCells: rangeCellsFor(db, t.cell, stats?.range ?? t.range),
    };
  });
  const enemies: RtsHudEnemy[] = view.enemies.map((e) => ({
    instanceId: e.instanceId, defId: e.defId, hp: e.hp, maxHp: e.maxHp,
    hpFraction: e.maxHp > 0 ? Math.min(1, Math.max(0, e.hp / e.maxHp)) : 0,
    cell: e.cell, x: e.x, y: e.y, pathProgress: e.pathProgress,
    state: e.state, intent: e.intent,
  }));
  const activeWaveIndex = match ? match.waveIndex : view.waveIndex;
  const waveEnemies = match
    ? match.enemies.filter((e) => e.waveIndex === activeWaveIndex)
    : null;
  const nextWaveIndex = view.phase === 'wave' ? view.waveIndex + 1 : view.waveIndex;
  const nextWaveTotal = db.waves[view.waveIndex]
    ? db.waves[view.waveIndex]!.groups.reduce((n, g) => n + g.count, 0)
    : null;
  const wave: RtsHudWaveProgress = {
    waveNumber: Math.min(view.waveIndex + 1, Math.max(view.totalWaves, 1)),
    totalWaves: view.totalWaves,
    clearedWaves: view.waveIndex,
    alive: enemies.filter((e) => e.state === 'alive').length,
    killedThisWave: waveEnemies
      ? waveEnemies.filter((e) => e.state === 'killed').length
      : enemies.filter((e) => e.state === 'killed').length,
    leakedThisWave: waveEnemies
      ? waveEnemies.filter((e) => e.state === 'leaked').length
      : enemies.filter((e) => e.state === 'leaked').length,
    spawnedThisWave: match ? match.spawnPlanExecuted : null,
    totalThisWave: match
      ? (match.spawnPlan ? match.spawnPlan.length : nextWaveTotal)
      : (view.phase === 'wave' ? null : nextWaveTotal),
    remaining: match ? match.waveEnemiesRemaining : null,
  };
  const pathCells = [...new Set(view.paths.flatMap((p) => p.cells))].sort((a, b) => a - b);
  return {
    phase: view.phase,
    gold: view.gold,
    baseHp: view.baseHp,
    baseHpMax: db.economy.baseHp,
    step: view.step,
    pathVersion: view.pathVersion,
    matchHash: view.matchHash,
    canBuild,
    canStartWave: view.phase === 'build',
    wave,
    nextWave: wavePreview(db, nextWaveIndex),
    towerMenu,
    towers,
    enemies,
    projectiles: structuredClone(view.projectiles),
    map: structuredClone(view.map),
    paths: structuredClone(view.paths),
    pathCells,
    rangePreview: opts?.preview
      ? (match
        ? previewTowerPlacement(db, match, opts.preview.defId, opts.preview.cell)
        : placementPreview(
          db, view.gold,
          new Set(view.towers.map((t) => t.cell)),
          view.enemies.filter((e) => e.state === 'alive'),
          opts.preview.defId, opts.preview.cell,
        ))
      : null,
    settlement: buildSettlement(view, db, match),
    events: structuredClone(view.events),
    aiIsolation: view.aiIsolation,
  };
}
