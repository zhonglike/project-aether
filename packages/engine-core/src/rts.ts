// G8 RTS / tower-defense core (2.3.0): grid map, deterministic
// 4-direction A* pathfinding, definition/instance separation for
// towers and enemies, an exactly-once gold settlement ledger, a
// build/wave/won/lost match state machine, and deep validation of
// databases and match states. Zero DOM/Three/Rapier deps — the
// runtime session (U2) drives movement/combat in fixed steps and
// submits authoritative lifecycle events (spawn, damage, kill,
// leak, wave clear) to this core; the core registry is the single
// authority for unit lifecycles and gold (mirrors G4 cards / G5
// racing authority models).
//
// Authority & purity model:
// - Every operation is pure: it clones the input state, validates
//   fully, mutates the clone, and returns it. The input state is
//   never mutated, on success or on rejection, so a rejected
//   operation leaves the caller's state byte-identical
//   (hashRtsMatch unchanged) and WAL replay converges exactly.
// - Gold changes ONLY through appended settlements. Every gold
//   movement carries a caller-supplied settlementId; resubmitting
//   the same settlementId for the same operation returns
//   { ok: true, duplicate: true } with no state change
//   (exactly-once). Reusing a settlementId for a different
//   operation is rejected RTS_SETTLEMENT_ID_REUSE. Leak records
//   share the settlementId namespace but move no gold; they are
//   the recomputable audit trail for baseHp.
// - The core clock is event-driven: operations carry an absolute
//   step, steps never move backwards (RTS_STEP_REGRESSION), and
//   the clock is frozen while paused. No wall clock, no RNG:
//   the same operation sequence always yields the same hash.
// - Pathfinding is deterministic: A* with tie-break
//   (f -> h -> cell index) and a Manhattan heuristic. Building a
//   tower that would cut every spawn (or any living enemy) off
//   from the base is rejected RTS_PATH_WOULD_BLOCK; pathVersion
//   increments on every build/sell so sessions re-path living
//   enemies from their current cell.
import { AetherError } from './errors.js';
import { sha256Hex } from './hash.js';

// ---- Definitions --------------------------------------------------------------

export interface RtsMapDef {
  /** Grid width in cells, integer 1..128. */
  width: number;
  /** Grid height in cells, integer 1..128. */
  height: number;
  /** Statically blocked cells (index = y * width + x). */
  blockedCells: number[];
  /** Enemy spawn cells (>= 1). */
  spawnCells: number[];
  /** Base cells enemies march to (>= 1). */
  baseCells: number[];
}

/**
 * One upgrade step of a tower. levels[i] describes the upgrade
 * TO level i + 1: `cost` is the gold charged for that upgrade;
 * damage/range/fireIntervalSteps override the base stats at
 * that level; projectileSpeed overrides only when present.
 * Level 0 is the tower's base fields (cost = build cost).
 */
export interface TowerLevelDef {
  cost: number;
  damage: number;
  range: number;
  fireIntervalSteps: number;
  projectileSpeed?: number;
}

export interface TowerDef {
  id: string;
  name: string;
  /** Build cost in gold (integer > 0). */
  cost: number;
  /** Attack range in cell units (finite > 0). */
  range: number;
  /** Damage per hit (finite > 0). */
  damage: number;
  /** Steps between shots (integer >= 1). */
  fireIntervalSteps: number;
  /** Projectile speed in cells per step (finite > 0). */
  projectileSpeed: number;
  /** Upgrade table; max level = levels.length (0 when absent). */
  levels?: TowerLevelDef[];
  /** Fraction of invested gold refunded on sell, 0..1. */
  sellRefundRatio: number;
}

export interface EnemyDef {
  id: string;
  /** Hit points (finite > 0). */
  hp: number;
  /** March speed in cells per step (finite > 0). */
  speed: number;
  /** Gold reward on kill (integer >= 0). */
  reward: number;
  /** Base hit points removed on leak (integer >= 1). */
  baseDamage: number;
}

export interface WaveGroupDef {
  enemyId: string;
  /** Enemies in this group (integer >= 1). */
  count: number;
  /** Steps between consecutive spawns of this group (>= 0). */
  intervalSteps: number;
  /** Index into map.spawnCells. */
  spawnIndex: number;
  /** Extra idle steps before this group starts (default 0). */
  delaySteps?: number;
}

export interface WaveDef {
  id?: string;
  groups: WaveGroupDef[];
}

export interface RtsEconomyDef {
  startGold: number;
  waveClearBonus: number;
  baseHp: number;
}

export interface RtsDatabase {
  map: RtsMapDef;
  towers: TowerDef[];
  enemies: EnemyDef[];
  waves: WaveDef[];
  economy: RtsEconomyDef;
}

/** Effective combat stats of a tower at a given level. */
export interface TowerStats {
  damage: number;
  range: number;
  fireIntervalSteps: number;
  projectileSpeed: number;
}

// ---- Instances & match state ----------------------------------------------------

export interface TowerInstance {
  instanceId: string;
  defId: string;
  cell: number;
  level: number;
  /** Steps until the tower may fire again (session-ticked). */
  cooldownSteps: number;
  /** Build cost + all upgrade costs paid for this tower. */
  investedGold: number;
}

export type EnemyLifecycle = 'alive' | 'killed' | 'leaked';

export interface EnemyInstance {
  instanceId: string;
  defId: string;
  hp: number;
  maxHp: number;
  state: EnemyLifecycle;
  /** Wave this enemy belongs to. */
  waveIndex: number;
  /** Index into map.spawnCells it entered from. */
  spawnIndex: number;
  spawnCell: number;
  spawnStep: number;
  /**
   * Current route: cells from spawnCell (or the cell of the last
   * re-path) to a base cell, inclusive, stepwise adjacent.
   */
  path: number[];
  /** pathVersion at which `path` was computed. */
  pathVersion: number;
  /** Index of the path cell the enemy currently occupies. */
  pathIndex: number;
  /**
   * Continuous progress along `path` in cell units,
   * 0..path.length-1. pathIndex = min(floor(pathProgress),
   * path.length-1); cell = path[pathIndex].
   */
  pathProgress: number;
  cell: number;
}

export type SettlementKind = 'build' | 'sell' | 'upgrade' | 'kill-reward' | 'wave-bonus';

/**
 * One gold-ledger entry. `amount` is signed (spend < 0, gain
 * > 0; a zero-amount entry is still recorded so the operation
 * stays exactly-once). refId: tower instanceId for
 * build/sell/upgrade, enemy instanceId for kill-reward,
 * `wave:<index>` for wave-bonus.
 */
export interface Settlement {
  settlementId: string;
  kind: SettlementKind;
  amount: number;
  step: number;
  refId: string;
}

/**
 * Audit record for one leaked enemy: baseHp is exactly
 * economy.baseHp - sum(leakRecords.baseDamage), recomputed by
 * validateRtsMatchState. Shares the settlementId namespace.
 */
export interface LeakRecord {
  settlementId: string;
  instanceId: string;
  baseDamage: number;
  step: number;
}

export interface SpawnPlanEntry {
  atStep: number;
  enemyDefId: string;
  spawnIndex: number;
  /** Pre-allocated enemy instanceId. */
  instanceId: string;
}

export type RtsPhase = 'build' | 'wave' | 'paused' | 'won' | 'lost';

export interface RtsMatchState {
  /** sha256 of the canonical database this match was created with. */
  databaseHash: string;
  phase: RtsPhase;
  /** Phase to return to on resume; non-null exactly while paused. */
  pausedFrom: 'build' | 'wave' | null;
  gold: number;
  /** May go <= 0 exactly when the match is lost (never clamped). */
  baseHp: number;
  /**
   * Index of the wave to start next while in build phase; the
   * active wave's index while in wave phase. clearWave increments.
   */
  waveIndex: number;
  /** Core clock in fixed steps; monotone non-decreasing. */
  step: number;
  /** 1 + number of build/sell settlements; increments on build/sell. */
  pathVersion: number;
  towers: TowerInstance[];
  enemies: EnemyInstance[];
  settlements: Settlement[];
  leakRecords: LeakRecord[];
  /** Next instance sequence number (ids are tower-<seq>/enemy-<seq>). */
  nextInstanceSeq: number;
  /** Spawn plan of the active (or lost-during) wave; null in build. */
  spawnPlan: SpawnPlanEntry[] | null;
  /** How many spawnPlan entries have been registered as enemies. */
  spawnPlanExecuted: number;
  /** Step at which the active wave started; null outside a wave. */
  waveStartStep: number | null;
  /** Unspawned plan entries + non-terminal enemies of the active wave. */
  waveEnemiesRemaining: number;
}

// ---- Events & results -------------------------------------------------------------

export type RtsEventKind =
  | 'tower-built' | 'tower-sold' | 'tower-upgraded'
  | 'wave-started' | 'enemy-spawned' | 'enemy-damaged' | 'enemy-progress'
  | 'enemy-killed' | 'enemy-leaked' | 'wave-cleared'
  | 'match-won' | 'match-lost' | 'paused' | 'resumed' | 'clock-advanced';

export interface RtsEvent {
  kind: RtsEventKind;
  step: number;
  instanceId?: string;
  settlementId?: string;
  amount?: number;
  cell?: number;
  waveIndex?: number;
  level?: number;
  lethal?: boolean;
  hpAfter?: number;
  baseHpAfter?: number;
}

export interface RtsFailure {
  ok: false;
  code: string;
  message: string;
}

export type RtsResult<T = void> =
  | { ok: true; state: RtsMatchState; events: RtsEvent[]; duplicate?: boolean; value?: T }
  | RtsFailure;

function ok<T>(state: RtsMatchState, events: RtsEvent[], value?: T, duplicate?: boolean): RtsResult<T> {
  const r: { ok: true; state: RtsMatchState; events: RtsEvent[]; duplicate?: boolean; value?: T } =
    { ok: true, state, events };
  if (value !== undefined) r.value = value;
  if (duplicate !== undefined) r.duplicate = duplicate;
  return r;
}
function err(code: string, message: string): RtsFailure {
  return { ok: false, code, message };
}

// ---- Errors -----------------------------------------------------------------------

export const RTS_ERR = {
  INVALID_DATABASE: 'RTS_INVALID_DATABASE',
  NON_FINITE_VALUE: 'RTS_NON_FINITE_VALUE',
  OUT_OF_RANGE: 'RTS_OUT_OF_RANGE',
  EMPTY_COLLECTION: 'RTS_EMPTY_COLLECTION',
  DUPLICATE_ID: 'RTS_DUPLICATE_ID',
  DUPLICATE_CELL: 'RTS_DUPLICATE_CELL',
  CELL_OUT_OF_BOUNDS: 'RTS_CELL_OUT_OF_BOUNDS',
  SPAWN_ON_BLOCKED: 'RTS_SPAWN_ON_BLOCKED',
  BASE_ON_BLOCKED: 'RTS_BASE_ON_BLOCKED',
  SPAWN_EQUALS_BASE: 'RTS_SPAWN_EQUALS_BASE',
  UNKNOWN_ENEMY_REF: 'RTS_UNKNOWN_ENEMY_REF',
  UNKNOWN_TOWER_DEF: 'RTS_UNKNOWN_TOWER_DEF',
  UNKNOWN_ENEMY_DEF: 'RTS_UNKNOWN_ENEMY_DEF',
  EMPTY_WAVE: 'RTS_EMPTY_WAVE',
  NO_PATH: 'RTS_NO_PATH',
  PATH_WOULD_BLOCK: 'RTS_PATH_WOULD_BLOCK',
  DATABASE_MISMATCH: 'RTS_DATABASE_MISMATCH',
  INVALID_ARGUMENT: 'RTS_INVALID_ARGUMENT',
  STEP_REGRESSION: 'RTS_STEP_REGRESSION',
  WRONG_PHASE: 'RTS_WRONG_PHASE',
  MATCH_PAUSED: 'RTS_MATCH_PAUSED',
  MATCH_FINISHED: 'RTS_MATCH_FINISHED',
  INSUFFICIENT_GOLD: 'RTS_INSUFFICIENT_GOLD',
  CELL_NOT_BUILDABLE: 'RTS_CELL_NOT_BUILDABLE',
  CELL_OCCUPIED: 'RTS_CELL_OCCUPIED',
  TOWER_NOT_FOUND: 'RTS_TOWER_NOT_FOUND',
  ENEMY_NOT_FOUND: 'RTS_ENEMY_NOT_FOUND',
  MAX_LEVEL: 'RTS_MAX_LEVEL',
  SETTLEMENT_ID_REUSE: 'RTS_SETTLEMENT_ID_REUSE',
  WAVE_ALREADY_ACTIVE: 'RTS_WAVE_ALREADY_ACTIVE',
  NO_ACTIVE_WAVE: 'RTS_NO_ACTIVE_WAVE',
  NO_MORE_WAVES: 'RTS_NO_MORE_WAVES',
  WAVE_NOT_CLEARED: 'RTS_WAVE_NOT_CLEARED',
  SPAWN_NOT_PLANNED: 'RTS_SPAWN_NOT_PLANNED',
  SPAWN_DUPLICATE: 'RTS_SPAWN_DUPLICATE',
  SPAWN_TOO_EARLY: 'RTS_SPAWN_TOO_EARLY',
  ENEMY_TERMINAL: 'RTS_ENEMY_TERMINAL',
  ENEMY_NOT_DEAD: 'RTS_ENEMY_NOT_DEAD',
  ENEMY_ALREADY_DEAD: 'RTS_ENEMY_ALREADY_DEAD',
  INVALID_DAMAGE: 'RTS_INVALID_DAMAGE',
  PROGRESS_REGRESSION: 'RTS_PROGRESS_REGRESSION',
  PROGRESS_OUT_OF_RANGE: 'RTS_PROGRESS_OUT_OF_RANGE',
  // Command-layer / scene-component codes (U2): the M0 command
  // layer and the RtsMatch scene component surface these by name
  // (message prefix + details.rtsCode, mirroring racing).
  NOT_INITIALIZED: 'RTS_NOT_INITIALIZED',
  NO_MATCH: 'RTS_NO_MATCH',
  MATCH_ACTIVE: 'RTS_MATCH_ACTIVE',
  MATCH_NOT_SETTLED: 'RTS_MATCH_NOT_SETTLED',
  DUPLICATE_MATCH: 'RTS_DUPLICATE_MATCH',
  // Deep state-validation codes (validateRtsMatchState).
  INVALID_STATE: 'RTS_INVALID_STATE',
  DUPLICATE_INSTANCE: 'RTS_DUPLICATE_INSTANCE',
  LEDGER_MISMATCH: 'RTS_LEDGER_MISMATCH',
  BASE_HP_MISMATCH: 'RTS_BASE_HP_MISMATCH',
  TERMINAL_INCONSISTENT: 'RTS_TERMINAL_INCONSISTENT',
  PATH_INVALID: 'RTS_PATH_INVALID',
  STATE_INCONSISTENT: 'RTS_STATE_INCONSISTENT',
} as const;

export class RtsError extends AetherError {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(code, message, details);
    this.name = 'RtsError';
  }
}

export interface RtsValidationIssue {
  code: string;
  message: string;
}

function issue(code: string, message: string): RtsValidationIssue {
  return { code, message };
}

// Validation caps (bounded input, mirrors racing's bounded defs).
export const MAX_RTS_MAP_DIM = 128;
export const MAX_RTS_TOWER_DEFS = 128;
export const MAX_RTS_ENEMY_DEFS = 128;
export const MAX_RTS_WAVES = 256;
export const MAX_RTS_GROUPS_PER_WAVE = 64;
export const MAX_RTS_COUNT_PER_GROUP = 1000;
export const MAX_RTS_TOWER_LEVELS = 16;
const MAX_GOLD = 1_000_000_000;

// ---- Small helpers ------------------------------------------------------------------

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}
function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function rtsCellIndex(map: RtsMapDef, x: number, y: number): number {
  return y * map.width + x;
}
export function rtsCellCoords(map: RtsMapDef, cell: number): { x: number; y: number } {
  return { x: cell % map.width, y: Math.floor(cell / map.width) };
}

export function towerDefOf(db: RtsDatabase, id: string): TowerDef | undefined {
  return db.towers.find((t) => t.id === id);
}
export function enemyDefOf(db: RtsDatabase, id: string): EnemyDef | undefined {
  return db.enemies.find((e) => e.id === id);
}
export function maxTowerLevel(def: TowerDef): number {
  return def.levels ? def.levels.length : 0;
}
export function towerStatsAtLevel(def: TowerDef, level: number): TowerStats {
  if (level <= 0 || !def.levels) {
    return {
      damage: def.damage, range: def.range,
      fireIntervalSteps: def.fireIntervalSteps, projectileSpeed: def.projectileSpeed,
    };
  }
  const lv = def.levels[Math.min(level, def.levels.length) - 1]!;
  return {
    damage: lv.damage, range: lv.range,
    fireIntervalSteps: lv.fireIntervalSteps,
    projectileSpeed: lv.projectileSpeed ?? def.projectileSpeed,
  };
}
/** Gold invested in a tower that has reached `level` (build + upgrades). */
export function towerInvestedAtLevel(def: TowerDef, level: number): number {
  let total = def.cost;
  if (def.levels) {
    for (let i = 0; i < Math.min(level, def.levels.length); i++) total += def.levels[i]!.cost;
  }
  return total;
}

function instanceSeqOf(instanceId: string): number | null {
  const m = /^(?:tower|enemy)-(\d+)$/.exec(instanceId);
  return m ? Number(m[1]) : null;
}

// ---- Database validation --------------------------------------------------------------

function checkFinite(issues: RtsValidationIssue[], label: string, v: unknown): v is number {
  if (typeof v !== 'number') {
    issues.push(issue(RTS_ERR.INVALID_DATABASE, `${label} must be a number`));
    return false;
  }
  if (Number.isNaN(v)) {
    issues.push(issue(RTS_ERR.NON_FINITE_VALUE, `${label} must not be NaN`));
    return false;
  }
  if (!Number.isFinite(v)) {
    issues.push(issue(RTS_ERR.NON_FINITE_VALUE, `${label} must be finite`));
    return false;
  }
  return true;
}

function checkIntRange(
  issues: RtsValidationIssue[], label: string, v: unknown, min: number, max: number,
): v is number {
  if (!checkFinite(issues, label, v)) return false;
  if (!Number.isInteger(v) || v < min || v > max) {
    issues.push(issue(RTS_ERR.OUT_OF_RANGE, `${label} must be an integer ${min}..${max}, got ${v}`));
    return false;
  }
  return true;
}

function checkPositive(
  issues: RtsValidationIssue[], label: string, v: unknown, max = Number.POSITIVE_INFINITY,
): v is number {
  if (!checkFinite(issues, label, v)) return false;
  if (v <= 0 || v > max) {
    issues.push(issue(RTS_ERR.OUT_OF_RANGE, `${label} must be > 0${Number.isFinite(max) ? ` and <= ${max}` : ''}, got ${v}`));
    return false;
  }
  return true;
}

function validateCellList(
  issues: RtsValidationIssue[], label: string, raw: unknown, cellCount: number, minCount: number,
): number[] {
  if (!Array.isArray(raw)) {
    issues.push(issue(RTS_ERR.INVALID_DATABASE, `${label} must be an array`));
    return [];
  }
  if (raw.length < minCount) {
    issues.push(issue(RTS_ERR.EMPTY_COLLECTION, `${label} must contain at least ${minCount} cell(s)`));
  }
  const seen = new Set<number>();
  const cells: number[] = [];
  for (const [i, c] of raw.entries()) {
    if (!checkFinite(issues, `${label}[${i}]`, c)) continue;
    if (!Number.isInteger(c)) {
      issues.push(issue(RTS_ERR.OUT_OF_RANGE, `${label}[${i}] must be an integer cell index, got ${c}`));
      continue;
    }
    if (c < 0 || c >= cellCount) {
      issues.push(issue(RTS_ERR.CELL_OUT_OF_BOUNDS, `${label}[${i}] cell ${c} outside 0..${cellCount - 1}`));
      continue;
    }
    if (seen.has(c)) {
      issues.push(issue(RTS_ERR.DUPLICATE_CELL, `${label} contains duplicate cell ${c}`));
      continue;
    }
    seen.add(c);
    cells.push(c);
  }
  return cells;
}

/**
 * Deep-validate an RTS database. Returns one named issue per
 * problem found (empty array = valid): non-finite values,
 * out-of-range fields, duplicate ids/cells, unknown enemy
 * references, spawn/base on blocked cells, spawn==base, empty
 * waves, and statically unreachable spawn->base routes are all
 * rejected by name.
 */
export function validateRtsDatabase(raw: unknown): RtsValidationIssue[] {
  const issues: RtsValidationIssue[] = [];
  if (!isRecord(raw)) return [issue(RTS_ERR.INVALID_DATABASE, 'rts database must be an object')];
  const db = raw as unknown as RtsDatabase;

  // Map.
  let width = 0;
  let height = 0;
  let blocked: number[] = [];
  let spawns: number[] = [];
  let bases: number[] = [];
  if (!isRecord(db.map)) {
    issues.push(issue(RTS_ERR.INVALID_DATABASE, 'database.map must be an object'));
  } else {
    if (checkIntRange(issues, 'map.width', db.map.width, 1, MAX_RTS_MAP_DIM)) width = db.map.width;
    if (checkIntRange(issues, 'map.height', db.map.height, 1, MAX_RTS_MAP_DIM)) height = db.map.height;
    if (width > 0 && height > 0) {
      const cellCount = width * height;
      blocked = validateCellList(issues, 'map.blockedCells', db.map.blockedCells, cellCount, 0);
      spawns = validateCellList(issues, 'map.spawnCells', db.map.spawnCells, cellCount, 1);
      bases = validateCellList(issues, 'map.baseCells', db.map.baseCells, cellCount, 1);
      const blockedSet = new Set(blocked);
      for (const s of spawns) {
        if (blockedSet.has(s)) issues.push(issue(RTS_ERR.SPAWN_ON_BLOCKED, `spawn cell ${s} is on a blocked cell`));
      }
      for (const b of bases) {
        if (blockedSet.has(b)) issues.push(issue(RTS_ERR.BASE_ON_BLOCKED, `base cell ${b} is on a blocked cell`));
      }
      const baseSet = new Set(bases);
      for (const s of spawns) {
        if (baseSet.has(s)) issues.push(issue(RTS_ERR.SPAWN_EQUALS_BASE, `cell ${s} is both a spawn cell and a base cell`));
      }
    }
  }

  // Towers.
  const towerIds = new Set<string>();
  if (!Array.isArray(db.towers)) {
    issues.push(issue(RTS_ERR.INVALID_DATABASE, 'database.towers must be an array'));
  } else {
    if (db.towers.length === 0) issues.push(issue(RTS_ERR.EMPTY_COLLECTION, 'database.towers must define at least one tower'));
    if (db.towers.length > MAX_RTS_TOWER_DEFS) {
      issues.push(issue(RTS_ERR.OUT_OF_RANGE, `database.towers count ${db.towers.length} exceeds ${MAX_RTS_TOWER_DEFS}`));
    }
    for (const [i, t] of db.towers.entries()) {
      if (!isRecord(t) || typeof t.id !== 'string' || t.id.length === 0) {
        issues.push(issue(RTS_ERR.INVALID_DATABASE, `towers[${i}] missing id`));
        continue;
      }
      const label = `tower '${t.id}'`;
      if (towerIds.has(t.id)) issues.push(issue(RTS_ERR.DUPLICATE_ID, `duplicate tower id '${t.id}'`));
      towerIds.add(t.id);
      if (typeof t.name !== 'string' || t.name.length === 0) {
        issues.push(issue(RTS_ERR.INVALID_DATABASE, `${label} missing name`));
      }
      checkIntRange(issues, `${label} cost`, t.cost, 1, MAX_GOLD);
      checkPositive(issues, `${label} range`, t.range, 512);
      checkPositive(issues, `${label} damage`, t.damage);
      checkIntRange(issues, `${label} fireIntervalSteps`, t.fireIntervalSteps, 1, 1_000_000);
      checkPositive(issues, `${label} projectileSpeed`, t.projectileSpeed);
      if (checkFinite(issues, `${label} sellRefundRatio`, t.sellRefundRatio)) {
        if (t.sellRefundRatio < 0 || t.sellRefundRatio > 1) {
          issues.push(issue(RTS_ERR.OUT_OF_RANGE, `${label} sellRefundRatio must be 0..1, got ${t.sellRefundRatio}`));
        }
      }
      if (t.levels !== undefined) {
        if (!Array.isArray(t.levels)) {
          issues.push(issue(RTS_ERR.INVALID_DATABASE, `${label} levels must be an array`));
        } else {
          if (t.levels.length > MAX_RTS_TOWER_LEVELS) {
            issues.push(issue(RTS_ERR.OUT_OF_RANGE, `${label} levels count ${t.levels.length} exceeds ${MAX_RTS_TOWER_LEVELS}`));
          }
          for (const [li, lv] of t.levels.entries()) {
            const ll = `${label} levels[${li}]`;
            if (!isRecord(lv)) {
              issues.push(issue(RTS_ERR.INVALID_DATABASE, `${ll} must be an object`));
              continue;
            }
            checkIntRange(issues, `${ll} cost`, lv.cost, 1, MAX_GOLD);
            checkPositive(issues, `${ll} damage`, lv.damage);
            checkPositive(issues, `${ll} range`, lv.range, 512);
            checkIntRange(issues, `${ll} fireIntervalSteps`, lv.fireIntervalSteps, 1, 1_000_000);
            if (lv.projectileSpeed !== undefined) checkPositive(issues, `${ll} projectileSpeed`, lv.projectileSpeed);
          }
        }
      }
    }
  }

  // Enemies.
  const enemyIds = new Set<string>();
  if (!Array.isArray(db.enemies)) {
    issues.push(issue(RTS_ERR.INVALID_DATABASE, 'database.enemies must be an array'));
  } else {
    if (db.enemies.length === 0) issues.push(issue(RTS_ERR.EMPTY_COLLECTION, 'database.enemies must define at least one enemy'));
    if (db.enemies.length > MAX_RTS_ENEMY_DEFS) {
      issues.push(issue(RTS_ERR.OUT_OF_RANGE, `database.enemies count ${db.enemies.length} exceeds ${MAX_RTS_ENEMY_DEFS}`));
    }
    for (const [i, e] of db.enemies.entries()) {
      if (!isRecord(e) || typeof e.id !== 'string' || e.id.length === 0) {
        issues.push(issue(RTS_ERR.INVALID_DATABASE, `enemies[${i}] missing id`));
        continue;
      }
      const label = `enemy '${e.id}'`;
      if (enemyIds.has(e.id)) issues.push(issue(RTS_ERR.DUPLICATE_ID, `duplicate enemy id '${e.id}'`));
      enemyIds.add(e.id);
      checkPositive(issues, `${label} hp`, e.hp);
      checkPositive(issues, `${label} speed`, e.speed);
      checkIntRange(issues, `${label} reward`, e.reward, 0, MAX_GOLD);
      checkIntRange(issues, `${label} baseDamage`, e.baseDamage, 1, MAX_GOLD);
    }
  }

  // Waves.
  if (!Array.isArray(db.waves)) {
    issues.push(issue(RTS_ERR.INVALID_DATABASE, 'database.waves must be an array'));
  } else {
    if (db.waves.length === 0) issues.push(issue(RTS_ERR.EMPTY_COLLECTION, 'database.waves must define at least one wave'));
    if (db.waves.length > MAX_RTS_WAVES) {
      issues.push(issue(RTS_ERR.OUT_OF_RANGE, `database.waves count ${db.waves.length} exceeds ${MAX_RTS_WAVES}`));
    }
    const waveIds = new Set<string>();
    for (const [wi, w] of db.waves.entries()) {
      const label = `waves[${wi}]`;
      if (!isRecord(w)) {
        issues.push(issue(RTS_ERR.INVALID_DATABASE, `${label} must be an object`));
        continue;
      }
      if (w.id !== undefined) {
        if (typeof w.id !== 'string' || w.id.length === 0) {
          issues.push(issue(RTS_ERR.INVALID_DATABASE, `${label} id must be a non-empty string`));
        } else if (waveIds.has(w.id)) {
          issues.push(issue(RTS_ERR.DUPLICATE_ID, `duplicate wave id '${w.id}'`));
        } else {
          waveIds.add(w.id);
        }
      }
      if (!Array.isArray(w.groups)) {
        issues.push(issue(RTS_ERR.INVALID_DATABASE, `${label} groups must be an array`));
        continue;
      }
      if (w.groups.length === 0) {
        issues.push(issue(RTS_ERR.EMPTY_WAVE, `${label} has no groups (empty wave)`));
        continue;
      }
      if (w.groups.length > MAX_RTS_GROUPS_PER_WAVE) {
        issues.push(issue(RTS_ERR.OUT_OF_RANGE, `${label} groups count ${w.groups.length} exceeds ${MAX_RTS_GROUPS_PER_WAVE}`));
      }
      for (const [gi, g] of w.groups.entries()) {
        const gl = `${label} groups[${gi}]`;
        if (!isRecord(g)) {
          issues.push(issue(RTS_ERR.INVALID_DATABASE, `${gl} must be an object`));
          continue;
        }
        if (typeof g.enemyId !== 'string' || g.enemyId.length === 0) {
          issues.push(issue(RTS_ERR.INVALID_DATABASE, `${gl} missing enemyId`));
        } else if (!enemyIds.has(g.enemyId)) {
          issues.push(issue(RTS_ERR.UNKNOWN_ENEMY_REF, `${gl} references unknown enemy '${g.enemyId}'`));
        }
        checkIntRange(issues, `${gl} count`, g.count, 1, MAX_RTS_COUNT_PER_GROUP);
        checkIntRange(issues, `${gl} intervalSteps`, g.intervalSteps, 0, 1_000_000);
        // Bound spawnIndex by the declared spawn list even when
        // map dimensions failed validation and the cell list
        // could not be fully checked.
        const spawnBound = spawns.length > 0 ? spawns.length
          : isRecord(db.map) && Array.isArray(db.map.spawnCells) ? db.map.spawnCells.length : 0;
        if (spawnBound > 0) {
          checkIntRange(issues, `${gl} spawnIndex`, g.spawnIndex, 0, spawnBound - 1);
        } else {
          checkIntRange(issues, `${gl} spawnIndex`, g.spawnIndex, 0, Number.MAX_SAFE_INTEGER);
        }
        if (g.delaySteps !== undefined) checkIntRange(issues, `${gl} delaySteps`, g.delaySteps, 0, 1_000_000);
      }
    }
  }

  // Economy.
  if (!isRecord(db.economy)) {
    issues.push(issue(RTS_ERR.INVALID_DATABASE, 'database.economy must be an object'));
  } else {
    checkIntRange(issues, 'economy.startGold', db.economy.startGold, 0, MAX_GOLD);
    checkIntRange(issues, 'economy.waveClearBonus', db.economy.waveClearBonus, 0, MAX_GOLD);
    checkIntRange(issues, 'economy.baseHp', db.economy.baseHp, 1, MAX_GOLD);
  }

  // Static reachability: every spawn must reach some base on the
  // bare map, otherwise the match could never be played.
  if (width > 0 && height > 0 && spawns.length > 0 && bases.length > 0 &&
      !issues.some((i) => i.code === RTS_ERR.SPAWN_ON_BLOCKED || i.code === RTS_ERR.BASE_ON_BLOCKED)) {
    const probe: RtsDatabase = {
      map: { width, height, blockedCells: blocked, spawnCells: spawns, baseCells: bases },
      towers: [], enemies: [], waves: [],
      economy: { startGold: 0, waveClearBonus: 0, baseHp: 1 },
    };
    for (const s of spawns) {
      if (!findPathToBase(probe, s).ok) {
        issues.push(issue(RTS_ERR.NO_PATH, `spawn cell ${s} cannot reach any base cell on the static map`));
      }
    }
  }
  return issues;
}

/** Throwing form of validateRtsDatabase (RtsError with the first issue's code). */
export function assertRtsDatabase(raw: unknown): asserts raw is RtsDatabase {
  const issues = validateRtsDatabase(raw);
  if (issues.length > 0) {
    throw new RtsError(issues[0]!.code, `invalid rts database: ${issues.map((i) => i.message).join('; ')}`);
  }
}

// ---- Pathfinding (deterministic 4-direction A*) ---------------------------------------

export type FindPathResult =
  | { ok: true; cells: number[] }
  | { ok: false; code: string; message: string };

const NEIGHBOR_DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1], [1, 0], [0, 1], [-1, 0],
];

function manhattan(map: RtsMapDef, a: number, b: number): number {
  const ax = a % map.width;
  const ay = Math.floor(a / map.width);
  const bx = b % map.width;
  const by = Math.floor(b / map.width);
  return Math.abs(ax - bx) + Math.abs(ay - by);
}

/**
 * Shortest 4-direction path from `fromCell` to `toCell` avoiding
 * static blocked cells plus `extraBlocked` (e.g. tower cells).
 * Deterministic: the open heap is ordered by (f, h, cell index)
 * and equal-g parents are never replaced, so identical inputs
 * always yield the identical path. Returns RTS_NO_PATH when no
 * route exists (never a false success).
 */
export function findPath(
  db: RtsDatabase, fromCell: number, toCell: number, extraBlocked?: ReadonlySet<number>,
): FindPathResult {
  const map = db.map;
  const cellCount = map.width * map.height;
  for (const [label, c] of [['fromCell', fromCell], ['toCell', toCell]] as const) {
    if (!isInt(c) || c < 0 || c >= cellCount) {
      return { ok: false, code: RTS_ERR.CELL_OUT_OF_BOUNDS, message: `${label} ${c} outside 0..${cellCount - 1}` };
    }
  }
  const blocked = new Set<number>(map.blockedCells);
  if (extraBlocked) for (const c of extraBlocked) blocked.add(c);
  if (blocked.has(fromCell) || blocked.has(toCell)) {
    return { ok: false, code: RTS_ERR.NO_PATH, message: `no path from ${fromCell} to ${toCell}: endpoint is blocked` };
  }
  if (fromCell === toCell) return { ok: true, cells: [fromCell] };

  const gScore = new Int32Array(cellCount).fill(-1);
  const cameFrom = new Int32Array(cellCount).fill(-1);
  const closed = new Uint8Array(cellCount);
  // Binary heap of cell indices ordered by (f, h, cell).
  const heap: number[] = [];
  const fOf = new Int32Array(cellCount);
  const hOf = new Int32Array(cellCount);
  const less = (a: number, b: number): boolean =>
    fOf[a]! !== fOf[b]! ? fOf[a]! < fOf[b]! : hOf[a]! !== hOf[b]! ? hOf[a]! < hOf[b]! : a < b;
  const push = (cell: number): void => {
    heap.push(cell);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!less(heap[i]!, heap[parent]!)) break;
      [heap[i], heap[parent]] = [heap[parent]!, heap[i]!];
      i = parent;
    }
  };
  const pop = (): number => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const left = i * 2 + 1;
        const right = left + 1;
        let smallest = i;
        if (left < heap.length && less(heap[left]!, heap[smallest]!)) smallest = left;
        if (right < heap.length && less(heap[right]!, heap[smallest]!)) smallest = right;
        if (smallest === i) break;
        [heap[i], heap[smallest]] = [heap[smallest]!, heap[i]!];
        i = smallest;
      }
    }
    return top;
  };

  gScore[fromCell] = 0;
  hOf[fromCell] = manhattan(map, fromCell, toCell);
  fOf[fromCell] = hOf[fromCell]!;
  push(fromCell);
  while (heap.length > 0) {
    const current = pop();
    if (closed[current]) continue;
    closed[current] = 1;
    if (current === toCell) {
      const cells: number[] = [];
      let c = current;
      while (c !== -1) {
        cells.push(c);
        c = cameFrom[c]!;
      }
      cells.reverse();
      return { ok: true, cells };
    }
    const cx = current % map.width;
    const cy = Math.floor(current / map.width);
    for (const [dx, dy] of NEIGHBOR_DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= map.width || ny >= map.height) continue;
      const neighbor = ny * map.width + nx;
      if (blocked.has(neighbor) || closed[neighbor]) continue;
      const tentativeG = gScore[current]! + 1;
      if (gScore[neighbor] === -1 || tentativeG < gScore[neighbor]!) {
        gScore[neighbor] = tentativeG;
        cameFrom[neighbor] = current;
        hOf[neighbor] = manhattan(map, neighbor, toCell);
        fOf[neighbor] = tentativeG + hOf[neighbor]!;
        push(neighbor);
      }
    }
  }
  return { ok: false, code: RTS_ERR.NO_PATH, message: `no path from ${fromCell} to ${toCell}` };
}

export type FindPathToBaseResult =
  | { ok: true; baseCell: number; cells: number[] }
  | { ok: false; code: string; message: string };

function compareCellPaths(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

/**
 * Best route from a cell to any base cell: shortest path wins,
 * ties break by smaller base cell, then lexicographic path.
 * Used for enemy routing and re-pathing after tower changes.
 */
export function findPathToBase(
  db: RtsDatabase, fromCell: number, extraBlocked?: ReadonlySet<number>,
): FindPathToBaseResult {
  let best: { baseCell: number; cells: number[] } | null = null;
  for (const baseCell of db.map.baseCells) {
    const r = findPath(db, fromCell, baseCell, extraBlocked);
    if (!r.ok) continue;
    if (!best ||
        r.cells.length < best.cells.length ||
        (r.cells.length === best.cells.length &&
          (baseCell < best.baseCell ||
            (baseCell === best.baseCell && compareCellPaths(r.cells, best.cells) < 0)))) {
      best = { baseCell, cells: r.cells };
    }
  }
  if (!best) {
    return { ok: false, code: RTS_ERR.NO_PATH, message: `no path from ${fromCell} to any base cell` };
  }
  return { ok: true, baseCell: best.baseCell, cells: best.cells };
}

export type ComputeAllPathsResult =
  | { ok: true; paths: Array<{ spawnCell: number; baseCell: number; cells: number[] }> }
  | { ok: false; code: string; message: string; spawnCell: number };

/**
 * Verify every spawn cell can still reach a base with the given
 * towers standing, returning each spawn's route. Fails with
 * RTS_NO_PATH naming the first unreachable spawn.
 */
export function computeAllPaths(db: RtsDatabase, towers: ReadonlyArray<TowerInstance>): ComputeAllPathsResult {
  const extraBlocked = new Set<number>(towers.map((t) => t.cell));
  const paths: Array<{ spawnCell: number; baseCell: number; cells: number[] }> = [];
  for (const spawnCell of db.map.spawnCells) {
    const r = findPathToBase(db, spawnCell, extraBlocked);
    if (!r.ok) {
      return { ok: false, code: RTS_ERR.NO_PATH, message: `spawn cell ${spawnCell} cannot reach any base cell`, spawnCell };
    }
    paths.push({ spawnCell, baseCell: r.baseCell, cells: r.cells });
  }
  return { ok: true, paths };
}

// ---- Hashing --------------------------------------------------------------------------

// Mirrors racing's canonical form (undefined-skipping so hashes
// survive JSON round-trips), duplicated locally like racing does
// to keep this module free of serialize.ts import cycles.
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}';
}

export function hashRtsDatabase(db: RtsDatabase): string {
  return sha256Hex(canonical(db));
}

export function hashRtsMatch(state: RtsMatchState): string {
  return sha256Hex(canonical(state));
}

// ---- Spawn plan & match creation ---------------------------------------------------------

/**
 * Expand a wave definition into a concrete spawn plan. Groups
 * run sequentially: a group starts at the cursor (plus its
 * delaySteps), spawns at cursor + i*intervalSteps, and advances
 * the cursor by count*intervalSteps. Instance ids are
 * pre-allocated from seqStart (`enemy-<seq>`).
 */
export function buildSpawnPlan(
  db: RtsDatabase, waveIndex: number, startStep: number, seqStart: number,
): { entries: SpawnPlanEntry[]; nextSeq: number } {
  const wave = db.waves[waveIndex]!;
  const entries: SpawnPlanEntry[] = [];
  let cursor = startStep;
  let seq = seqStart;
  for (const group of wave.groups) {
    cursor += group.delaySteps ?? 0;
    for (let i = 0; i < group.count; i++) {
      entries.push({
        atStep: cursor + i * group.intervalSteps,
        enemyDefId: group.enemyId,
        spawnIndex: group.spawnIndex,
        instanceId: `enemy-${seq++}`,
      });
    }
    cursor += group.count * group.intervalSteps;
  }
  return { entries, nextSeq: seq };
}

export function createRtsMatch(db: RtsDatabase): RtsResult {
  const issues = validateRtsDatabase(db);
  if (issues.length > 0) {
    return err(issues[0]!.code, `invalid rts database: ${issues.map((i) => i.message).join('; ')}`);
  }
  const state: RtsMatchState = {
    databaseHash: hashRtsDatabase(db),
    phase: 'build',
    pausedFrom: null,
    gold: db.economy.startGold,
    baseHp: db.economy.baseHp,
    waveIndex: 0,
    step: 0,
    pathVersion: 1,
    towers: [],
    enemies: [],
    settlements: [],
    leakRecords: [],
    nextInstanceSeq: 1,
    spawnPlan: null,
    spawnPlanExecuted: 0,
    waveStartStep: null,
    waveEnemiesRemaining: 0,
  };
  return ok(state, []);
}

// ---- Operation infrastructure -----------------------------------------------------------

function checkStateAndDb(state: RtsMatchState, db: RtsDatabase): RtsFailure | null {
  if (!state || typeof state !== 'object') return err(RTS_ERR.INVALID_STATE, 'no rts match state');
  if (!db || typeof db !== 'object' || hashRtsDatabase(db) !== state.databaseHash) {
    return err(RTS_ERR.DATABASE_MISMATCH, 'database does not match the match databaseHash');
  }
  return null;
}

function checkStepArg(state: RtsMatchState, step: unknown): RtsFailure | null {
  if (!isInt(step) || step < 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, `step must be a non-negative integer, got ${step}`);
  }
  if (step < state.step) {
    return err(RTS_ERR.STEP_REGRESSION, `step ${step} precedes current match step ${state.step}`);
  }
  return null;
}

function checkSettlementIdArg(settlementId: unknown): RtsFailure | null {
  if (typeof settlementId !== 'string' || settlementId.length === 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, 'settlementId must be a non-empty string');
  }
  return null;
}

/** Phase gate for operations that run during play (build/wave). */
function checkPlayPhase(state: RtsMatchState, allowed: ReadonlyArray<RtsPhase>): RtsFailure | null {
  if (state.phase === 'won' || state.phase === 'lost') {
    return err(RTS_ERR.MATCH_FINISHED, `match is finished (phase ${state.phase})`);
  }
  if (state.phase === 'paused') {
    return err(RTS_ERR.MATCH_PAUSED, 'match is paused');
  }
  if (!allowed.includes(state.phase)) {
    return err(RTS_ERR.WRONG_PHASE, `operation not allowed in phase ${state.phase}`);
  }
  return null;
}

type DuplicateCheck =
  | { kind: 'none' }
  | { kind: 'duplicate' }
  | { kind: 'reuse'; message: string };

/**
 * Exactly-once gate shared by all settlement-carrying ops. A
 * settlementId already recorded for the same kind (and, when
 * refId is known to the caller, the same refId) is a duplicate
 * retry; any other reuse is an error. For builds the refId is
 * the created tower, so the caller matches by defId/cell
 * instead (see buildTower).
 */
function checkDuplicateSettlement(
  state: RtsMatchState, settlementId: string, kind: SettlementKind, refId?: string,
): DuplicateCheck {
  const existing = state.settlements.find((s) => s.settlementId === settlementId);
  if (existing) {
    if (existing.kind !== kind) {
      return { kind: 'reuse', message: `settlementId '${settlementId}' already used for a ${existing.kind} settlement` };
    }
    if (refId !== undefined && existing.refId !== refId) {
      return { kind: 'reuse', message: `settlementId '${settlementId}' already used for '${existing.refId}'` };
    }
    return { kind: 'duplicate' };
  }
  if (state.leakRecords.some((l) => l.settlementId === settlementId)) {
    return { kind: 'reuse', message: `settlementId '${settlementId}' already used for a leak record` };
  }
  return { kind: 'none' };
}

function duplicateResult<T>(state: RtsMatchState): RtsResult<T> {
  return ok<T>(structuredClone(state), [], undefined, true);
}

function towerCellsOf(state: RtsMatchState): Set<number> {
  return new Set(state.towers.map((t) => t.cell));
}

function appendSettlement(
  state: RtsMatchState, settlementId: string, kind: SettlementKind,
  amount: number, step: number, refId: string,
): void {
  state.settlements.push({ settlementId, kind, amount, step, refId });
  state.gold += amount;
}

// ---- Tower operations ---------------------------------------------------------------------

export interface BuildTowerArgs {
  defId: string;
  cell: number;
  settlementId: string;
  step: number;
}

/**
 * Build a tower. Allowed in build and wave phases. Rejects by
 * name: unknown def, out-of-bounds/blocked/spawn/base cell,
 * occupied cell (tower or living enemy), insufficient gold,
 * and any placement that would cut a spawn or a living enemy
 * off from the base (RTS_PATH_WOULD_BLOCK). On success the cost
 * is settled exactly once and pathVersion increments.
 */
export function buildTower(state: RtsMatchState, db: RtsDatabase, args: BuildTowerArgs): RtsResult<{ instanceId: string }> {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  if (!args || typeof args.defId !== 'string' || args.defId.length === 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, 'defId must be a non-empty string');
  }
  const badId = checkSettlementIdArg(args.settlementId);
  if (badId) return badId;
  if (!isInt(args.step) || args.step < 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, `step must be a non-negative integer, got ${args.step}`);
  }
  // Exactly-once: a retry of an applied build returns the
  // existing outcome even after the clock has advanced.
  const existing = state.settlements.find((s) => s.settlementId === args.settlementId);
  if (existing) {
    if (existing.kind !== 'build') {
      return err(RTS_ERR.SETTLEMENT_ID_REUSE, `settlementId '${args.settlementId}' already used for a ${existing.kind} settlement`);
    }
    const built = state.towers.find((t) => t.instanceId === existing.refId);
    if (built && (built.defId !== args.defId || built.cell !== args.cell)) {
      return err(RTS_ERR.SETTLEMENT_ID_REUSE, `settlementId '${args.settlementId}' already built '${built.defId}' at cell ${built.cell}`);
    }
    return duplicateResult(state);
  }
  if (state.leakRecords.some((l) => l.settlementId === args.settlementId)) {
    return err(RTS_ERR.SETTLEMENT_ID_REUSE, `settlementId '${args.settlementId}' already used for a leak record`);
  }
  const badStep = checkStepArg(state, args.step);
  if (badStep) return badStep;
  const badPhase = checkPlayPhase(state, ['build', 'wave']);
  if (badPhase) return badPhase;

  const def = towerDefOf(db, args.defId);
  if (!def) return err(RTS_ERR.UNKNOWN_TOWER_DEF, `unknown tower def '${args.defId}'`);
  const cellCount = db.map.width * db.map.height;
  if (!isInt(args.cell) || args.cell < 0 || args.cell >= cellCount) {
    return err(RTS_ERR.CELL_OUT_OF_BOUNDS, `cell ${args.cell} outside 0..${cellCount - 1}`);
  }
  if (db.map.blockedCells.includes(args.cell)) {
    return err(RTS_ERR.CELL_NOT_BUILDABLE, `cell ${args.cell} is blocked terrain`);
  }
  if (db.map.spawnCells.includes(args.cell)) {
    return err(RTS_ERR.CELL_NOT_BUILDABLE, `cell ${args.cell} is a spawn cell`);
  }
  if (db.map.baseCells.includes(args.cell)) {
    return err(RTS_ERR.CELL_NOT_BUILDABLE, `cell ${args.cell} is a base cell`);
  }
  if (state.towers.some((t) => t.cell === args.cell)) {
    return err(RTS_ERR.CELL_OCCUPIED, `cell ${args.cell} already holds a tower`);
  }
  if (state.enemies.some((e) => e.state === 'alive' && e.cell === args.cell)) {
    return err(RTS_ERR.CELL_OCCUPIED, `cell ${args.cell} is occupied by a living enemy`);
  }
  if (state.gold < def.cost) {
    return err(RTS_ERR.INSUFFICIENT_GOLD, `tower '${def.id}' costs ${def.cost}, gold is ${state.gold}`);
  }
  // Blocking rule: after placement every spawn AND every living
  // enemy must still reach a base.
  const extraBlocked = towerCellsOf(state);
  extraBlocked.add(args.cell);
  for (const spawnCell of db.map.spawnCells) {
    if (!findPathToBase(db, spawnCell, extraBlocked).ok) {
      return err(RTS_ERR.PATH_WOULD_BLOCK, `building at cell ${args.cell} would cut spawn cell ${spawnCell} off from the base`);
    }
  }
  for (const enemy of state.enemies) {
    if (enemy.state !== 'alive') continue;
    if (!findPathToBase(db, enemy.cell, extraBlocked).ok) {
      return err(RTS_ERR.PATH_WOULD_BLOCK, `building at cell ${args.cell} would strand enemy '${enemy.instanceId}' at cell ${enemy.cell}`);
    }
  }

  const next = structuredClone(state);
  const instanceId = `tower-${next.nextInstanceSeq++}`;
  next.towers.push({
    instanceId, defId: def.id, cell: args.cell, level: 0,
    cooldownSteps: 0, investedGold: def.cost,
  });
  appendSettlement(next, args.settlementId, 'build', -def.cost, args.step, instanceId);
  next.pathVersion += 1;
  next.step = args.step;
  return ok(next, [{
    kind: 'tower-built', step: args.step, instanceId,
    settlementId: args.settlementId, amount: -def.cost, cell: args.cell, level: 0,
  }], { instanceId });
}

export interface SellTowerArgs {
  instanceId: string;
  settlementId: string;
  step: number;
}

/**
 * Sell a tower for floor(investedGold * sellRefundRatio) gold.
 * Allowed in build and wave phases; pathVersion increments so
 * living enemies re-path through the freed cell.
 */
export function sellTower(state: RtsMatchState, db: RtsDatabase, args: SellTowerArgs): RtsResult<{ refund: number }> {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  if (!args || typeof args.instanceId !== 'string' || args.instanceId.length === 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, 'instanceId must be a non-empty string');
  }
  const badId = checkSettlementIdArg(args.settlementId);
  if (badId) return badId;
  if (!isInt(args.step) || args.step < 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, `step must be a non-negative integer, got ${args.step}`);
  }
  const dup = checkDuplicateSettlement(state, args.settlementId, 'sell', args.instanceId);
  if (dup.kind === 'reuse') return err(RTS_ERR.SETTLEMENT_ID_REUSE, dup.message);
  if (dup.kind === 'duplicate') return duplicateResult(state);
  const badStep = checkStepArg(state, args.step);
  if (badStep) return badStep;
  const badPhase = checkPlayPhase(state, ['build', 'wave']);
  if (badPhase) return badPhase;

  const tower = state.towers.find((t) => t.instanceId === args.instanceId);
  if (!tower) return err(RTS_ERR.TOWER_NOT_FOUND, `unknown tower instance '${args.instanceId}'`);
  const def = towerDefOf(db, tower.defId);
  if (!def) return err(RTS_ERR.UNKNOWN_TOWER_DEF, `unknown tower def '${tower.defId}'`);
  // +1e-9 guards IEEE representation error (170 * 0.7 evaluates
  // to 118.999... and must refund 119, not 118).
  const refund = Math.floor(tower.investedGold * def.sellRefundRatio + 1e-9);

  const next = structuredClone(state);
  next.towers = next.towers.filter((t) => t.instanceId !== args.instanceId);
  appendSettlement(next, args.settlementId, 'sell', refund, args.step, args.instanceId);
  next.pathVersion += 1;
  next.step = args.step;
  return ok(next, [{
    kind: 'tower-sold', step: args.step, instanceId: args.instanceId,
    settlementId: args.settlementId, amount: refund, cell: tower.cell,
  }], { refund });
}

export interface UpgradeTowerArgs {
  instanceId: string;
  settlementId: string;
  step: number;
}

/** Upgrade a tower one level (cost from its levels table). */
export function upgradeTower(state: RtsMatchState, db: RtsDatabase, args: UpgradeTowerArgs): RtsResult<{ level: number }> {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  if (!args || typeof args.instanceId !== 'string' || args.instanceId.length === 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, 'instanceId must be a non-empty string');
  }
  const badId = checkSettlementIdArg(args.settlementId);
  if (badId) return badId;
  if (!isInt(args.step) || args.step < 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, `step must be a non-negative integer, got ${args.step}`);
  }
  const dup = checkDuplicateSettlement(state, args.settlementId, 'upgrade', args.instanceId);
  if (dup.kind === 'reuse') return err(RTS_ERR.SETTLEMENT_ID_REUSE, dup.message);
  if (dup.kind === 'duplicate') return duplicateResult(state);
  const badStep = checkStepArg(state, args.step);
  if (badStep) return badStep;
  const badPhase = checkPlayPhase(state, ['build', 'wave']);
  if (badPhase) return badPhase;

  const tower = state.towers.find((t) => t.instanceId === args.instanceId);
  if (!tower) return err(RTS_ERR.TOWER_NOT_FOUND, `unknown tower instance '${args.instanceId}'`);
  const def = towerDefOf(db, tower.defId);
  if (!def) return err(RTS_ERR.UNKNOWN_TOWER_DEF, `unknown tower def '${tower.defId}'`);
  if (tower.level >= maxTowerLevel(def)) {
    return err(RTS_ERR.MAX_LEVEL, `tower '${args.instanceId}' is already at max level ${maxTowerLevel(def)}`);
  }
  const cost = def.levels![tower.level]!.cost;
  if (state.gold < cost) {
    return err(RTS_ERR.INSUFFICIENT_GOLD, `upgrade to level ${tower.level + 1} costs ${cost}, gold is ${state.gold}`);
  }

  const next = structuredClone(state);
  const upgraded = next.towers.find((t) => t.instanceId === args.instanceId)!;
  upgraded.level += 1;
  upgraded.investedGold += cost;
  appendSettlement(next, args.settlementId, 'upgrade', -cost, args.step, args.instanceId);
  next.step = args.step;
  return ok(next, [{
    kind: 'tower-upgraded', step: args.step, instanceId: args.instanceId,
    settlementId: args.settlementId, amount: -cost, level: upgraded.level,
  }], { level: upgraded.level });
}

/**
 * Session-facing cooldown write (the session ticks cooldowns
 * each fixed step; the core stores the value so snapshots stay
 * coherent). No gold moves.
 */
export function updateTowerCooldown(
  state: RtsMatchState, db: RtsDatabase,
  args: { instanceId: string; cooldownSteps: number; step: number },
): RtsResult {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  if (!args || typeof args.instanceId !== 'string' || args.instanceId.length === 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, 'instanceId must be a non-empty string');
  }
  if (!isInt(args.cooldownSteps) || args.cooldownSteps < 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, `cooldownSteps must be a non-negative integer, got ${args.cooldownSteps}`);
  }
  const badStep = checkStepArg(state, args.step);
  if (badStep) return badStep;
  const badPhase = checkPlayPhase(state, ['build', 'wave']);
  if (badPhase) return badPhase;
  if (!state.towers.some((t) => t.instanceId === args.instanceId)) {
    return err(RTS_ERR.TOWER_NOT_FOUND, `unknown tower instance '${args.instanceId}'`);
  }
  const next = structuredClone(state);
  next.towers.find((t) => t.instanceId === args.instanceId)!.cooldownSteps = args.cooldownSteps;
  next.step = args.step;
  return ok(next, []);
}

// ---- Wave & enemy operations ----------------------------------------------------------------

/**
 * Start the next wave: build phase only. Generates the spawn
 * plan (instance ids pre-allocated) and enters wave phase. A
 * second startWave during a wave is RTS_WAVE_ALREADY_ACTIVE.
 */
export function startWave(
  state: RtsMatchState, db: RtsDatabase, args: { step: number },
): RtsResult<{ spawnPlan: SpawnPlanEntry[] }> {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  const badStep = checkStepArg(state, args?.step);
  if (badStep) return badStep;
  if (state.phase === 'won' || state.phase === 'lost') {
    return err(RTS_ERR.MATCH_FINISHED, `match is finished (phase ${state.phase})`);
  }
  if (state.phase === 'paused') return err(RTS_ERR.MATCH_PAUSED, 'match is paused');
  if (state.phase === 'wave') {
    return err(RTS_ERR.WAVE_ALREADY_ACTIVE, `wave ${state.waveIndex} is already active`);
  }
  if (state.waveIndex >= db.waves.length) {
    return err(RTS_ERR.NO_MORE_WAVES, `all ${db.waves.length} waves have been cleared`);
  }
  const next = structuredClone(state);
  const { entries, nextSeq } = buildSpawnPlan(db, next.waveIndex, args.step, next.nextInstanceSeq);
  next.spawnPlan = entries;
  next.spawnPlanExecuted = 0;
  next.waveStartStep = args.step;
  next.waveEnemiesRemaining = entries.length;
  next.nextInstanceSeq = nextSeq;
  next.phase = 'wave';
  next.step = args.step;
  return ok(next, [{ kind: 'wave-started', step: args.step, waveIndex: next.waveIndex }],
    { spawnPlan: structuredClone(entries) });
}

/**
 * Register one planned spawn as a living enemy. The instanceId
 * must come from the active spawn plan and the step must not
 * precede the planned atStep. Registering the same instance
 * twice is RTS_SPAWN_DUPLICATE. The enemy's route is computed
 * from its spawn cell against the current towers.
 */
export function registerSpawn(
  state: RtsMatchState, db: RtsDatabase, args: { instanceId: string; step: number },
): RtsResult<{ instanceId: string }> {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  if (!args || typeof args.instanceId !== 'string' || args.instanceId.length === 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, 'instanceId must be a non-empty string');
  }
  const badStep = checkStepArg(state, args.step);
  if (badStep) return badStep;
  const badPhase = checkPlayPhase(state, ['wave']);
  if (badPhase) return badPhase;
  if (!state.spawnPlan) return err(RTS_ERR.NO_ACTIVE_WAVE, 'no spawn plan is active');
  const entry = state.spawnPlan.find((e) => e.instanceId === args.instanceId);
  if (!entry) {
    return err(RTS_ERR.SPAWN_NOT_PLANNED, `instance '${args.instanceId}' is not in the active spawn plan`);
  }
  if (state.enemies.some((e) => e.instanceId === args.instanceId)) {
    return err(RTS_ERR.SPAWN_DUPLICATE, `instance '${args.instanceId}' has already spawned`);
  }
  if (args.step < entry.atStep) {
    return err(RTS_ERR.SPAWN_TOO_EARLY, `instance '${args.instanceId}' is planned at step ${entry.atStep}, got ${args.step}`);
  }
  const def = enemyDefOf(db, entry.enemyDefId);
  if (!def) return err(RTS_ERR.UNKNOWN_ENEMY_DEF, `unknown enemy def '${entry.enemyDefId}'`);
  const spawnCell = db.map.spawnCells[entry.spawnIndex]!;
  const route = findPathToBase(db, spawnCell, towerCellsOf(state));
  if (!route.ok) {
    return err(RTS_ERR.NO_PATH, `spawn cell ${spawnCell} cannot reach any base cell`);
  }
  const next = structuredClone(state);
  next.enemies.push({
    instanceId: entry.instanceId,
    defId: def.id,
    hp: def.hp,
    maxHp: def.hp,
    state: 'alive',
    waveIndex: next.waveIndex,
    spawnIndex: entry.spawnIndex,
    spawnCell,
    spawnStep: args.step,
    path: route.cells,
    pathVersion: next.pathVersion,
    pathIndex: 0,
    pathProgress: 0,
    cell: spawnCell,
  });
  next.spawnPlanExecuted += 1;
  next.step = args.step;
  return ok(next, [{
    kind: 'enemy-spawned', step: args.step, instanceId: entry.instanceId, cell: spawnCell,
  }], { instanceId: entry.instanceId });
}

/**
 * Session-facing movement write: set an enemy's progress along
 * its route. Progress is monotone within one pathVersion; when
 * towers have changed the pathVersion since the enemy's route
 * was computed, the route is first recomputed from the enemy's
 * current cell and the supplied progress applies to the new
 * route. Reaching progress == path.length - 1 means the enemy
 * stands on the base cell (the session then submits a leak).
 */
export function updateEnemyProgress(
  state: RtsMatchState, db: RtsDatabase,
  args: { instanceId: string; pathProgress: number; step: number },
): RtsResult {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  if (!args || typeof args.instanceId !== 'string' || args.instanceId.length === 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, 'instanceId must be a non-empty string');
  }
  if (!isFiniteNumber(args.pathProgress) || args.pathProgress < 0) {
    return err(RTS_ERR.PROGRESS_OUT_OF_RANGE, `pathProgress must be finite and >= 0, got ${args.pathProgress}`);
  }
  const badStep = checkStepArg(state, args.step);
  if (badStep) return badStep;
  const badPhase = checkPlayPhase(state, ['wave']);
  if (badPhase) return badPhase;
  const enemy = state.enemies.find((e) => e.instanceId === args.instanceId);
  if (!enemy) return err(RTS_ERR.ENEMY_NOT_FOUND, `unknown enemy instance '${args.instanceId}'`);
  if (enemy.state !== 'alive') {
    return err(RTS_ERR.ENEMY_TERMINAL, `enemy '${args.instanceId}' is already ${enemy.state}`);
  }
  const next = structuredClone(state);
  const moved = next.enemies.find((e) => e.instanceId === args.instanceId)!;
  if (moved.pathVersion !== next.pathVersion) {
    const route = findPathToBase(db, moved.cell, towerCellsOf(next));
    if (!route.ok) {
      return err(RTS_ERR.NO_PATH, `enemy '${args.instanceId}' at cell ${moved.cell} cannot reach any base cell`);
    }
    moved.path = route.cells;
    moved.pathVersion = next.pathVersion;
  } else if (args.pathProgress < moved.pathProgress) {
    return err(RTS_ERR.PROGRESS_REGRESSION,
      `pathProgress ${args.pathProgress} precedes current progress ${moved.pathProgress}`);
  }
  const maxProgress = moved.path.length - 1;
  if (args.pathProgress > maxProgress) {
    return err(RTS_ERR.PROGRESS_OUT_OF_RANGE,
      `pathProgress ${args.pathProgress} exceeds route length ${maxProgress}`);
  }
  moved.pathProgress = args.pathProgress;
  moved.pathIndex = Math.min(Math.floor(args.pathProgress), maxProgress);
  moved.cell = moved.path[moved.pathIndex]!;
  next.step = args.step;
  return ok(next, [{ kind: 'enemy-progress', step: args.step, instanceId: args.instanceId, cell: moved.cell }]);
}

/**
 * Apply damage to a living enemy (hp floors at 0). Damage
 * alone settles nothing: a lethal result must be followed by
 * settleKill for the reward and the terminal transition.
 */
export function applyEnemyDamage(
  state: RtsMatchState, db: RtsDatabase,
  args: { instanceId: string; damage: number; step: number },
): RtsResult<{ lethal: boolean; hpAfter: number }> {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  if (!args || typeof args.instanceId !== 'string' || args.instanceId.length === 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, 'instanceId must be a non-empty string');
  }
  if (!isFiniteNumber(args.damage) || args.damage <= 0) {
    return err(RTS_ERR.INVALID_DAMAGE, `damage must be finite and > 0, got ${args.damage}`);
  }
  const badStep = checkStepArg(state, args.step);
  if (badStep) return badStep;
  const badPhase = checkPlayPhase(state, ['wave']);
  if (badPhase) return badPhase;
  const enemy = state.enemies.find((e) => e.instanceId === args.instanceId);
  if (!enemy) return err(RTS_ERR.ENEMY_NOT_FOUND, `unknown enemy instance '${args.instanceId}'`);
  if (enemy.state !== 'alive') {
    return err(RTS_ERR.ENEMY_TERMINAL, `enemy '${args.instanceId}' is already ${enemy.state}`);
  }
  const next = structuredClone(state);
  const hurt = next.enemies.find((e) => e.instanceId === args.instanceId)!;
  hurt.hp = Math.max(0, hurt.hp - args.damage);
  next.step = args.step;
  const lethal = hurt.hp <= 0;
  return ok(next, [{
    kind: 'enemy-damaged', step: args.step, instanceId: args.instanceId,
    lethal, hpAfter: hurt.hp,
  }], { lethal, hpAfter: hurt.hp });
}

/**
 * Settle a kill: the enemy must be alive with hp <= 0. Moves
 * it to the terminal 'killed' state and pays the kill reward
 * exactly once. A repeat with the same settlementId is a
 * duplicate success; a repeat under a new settlementId after
 * the enemy is terminal is RTS_ENEMY_TERMINAL.
 */
export function settleKill(
  state: RtsMatchState, db: RtsDatabase,
  args: { instanceId: string; settlementId: string; step: number },
): RtsResult<{ reward: number }> {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  if (!args || typeof args.instanceId !== 'string' || args.instanceId.length === 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, 'instanceId must be a non-empty string');
  }
  const badId = checkSettlementIdArg(args.settlementId);
  if (badId) return badId;
  if (!isInt(args.step) || args.step < 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, `step must be a non-negative integer, got ${args.step}`);
  }
  const dup = checkDuplicateSettlement(state, args.settlementId, 'kill-reward', args.instanceId);
  if (dup.kind === 'reuse') return err(RTS_ERR.SETTLEMENT_ID_REUSE, dup.message);
  if (dup.kind === 'duplicate') return duplicateResult(state);
  const badStep = checkStepArg(state, args.step);
  if (badStep) return badStep;
  const badPhase = checkPlayPhase(state, ['wave']);
  if (badPhase) return badPhase;
  const enemy = state.enemies.find((e) => e.instanceId === args.instanceId);
  if (!enemy) return err(RTS_ERR.ENEMY_NOT_FOUND, `unknown enemy instance '${args.instanceId}'`);
  if (enemy.state !== 'alive') {
    return err(RTS_ERR.ENEMY_TERMINAL, `enemy '${args.instanceId}' is already ${enemy.state}`);
  }
  if (enemy.hp > 0) {
    return err(RTS_ERR.ENEMY_NOT_DEAD, `enemy '${args.instanceId}' still has ${enemy.hp} hp`);
  }
  const def = enemyDefOf(db, enemy.defId);
  if (!def) return err(RTS_ERR.UNKNOWN_ENEMY_DEF, `unknown enemy def '${enemy.defId}'`);

  const next = structuredClone(state);
  next.enemies.find((e) => e.instanceId === args.instanceId)!.state = 'killed';
  appendSettlement(next, args.settlementId, 'kill-reward', def.reward, args.step, args.instanceId);
  next.waveEnemiesRemaining -= 1;
  next.step = args.step;
  return ok(next, [{
    kind: 'enemy-killed', step: args.step, instanceId: args.instanceId,
    settlementId: args.settlementId, amount: def.reward,
  }], { reward: def.reward });
}

/**
 * Settle a leak: the enemy reached the base alive (hp > 0;
 * a dead enemy must be settled as a kill). Moves it to the
 * terminal 'leaked' state, records the base damage exactly
 * once, and loses the match when baseHp drops to <= 0.
 */
export function settleLeak(
  state: RtsMatchState, db: RtsDatabase,
  args: { instanceId: string; settlementId: string; step: number },
): RtsResult<{ baseHpAfter: number; lost: boolean }> {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  if (!args || typeof args.instanceId !== 'string' || args.instanceId.length === 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, 'instanceId must be a non-empty string');
  }
  const badId = checkSettlementIdArg(args.settlementId);
  if (badId) return badId;
  if (!isInt(args.step) || args.step < 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, `step must be a non-negative integer, got ${args.step}`);
  }
  const existingLeak = state.leakRecords.find((l) => l.settlementId === args.settlementId);
  if (existingLeak) {
    if (existingLeak.instanceId !== args.instanceId) {
      return err(RTS_ERR.SETTLEMENT_ID_REUSE, `settlementId '${args.settlementId}' already used for leak of '${existingLeak.instanceId}'`);
    }
    return duplicateResult(state);
  }
  if (state.settlements.some((s) => s.settlementId === args.settlementId)) {
    return err(RTS_ERR.SETTLEMENT_ID_REUSE, `settlementId '${args.settlementId}' already used for a gold settlement`);
  }
  const badStep = checkStepArg(state, args.step);
  if (badStep) return badStep;
  const badPhase = checkPlayPhase(state, ['wave']);
  if (badPhase) return badPhase;
  const enemy = state.enemies.find((e) => e.instanceId === args.instanceId);
  if (!enemy) return err(RTS_ERR.ENEMY_NOT_FOUND, `unknown enemy instance '${args.instanceId}'`);
  if (enemy.state !== 'alive') {
    return err(RTS_ERR.ENEMY_TERMINAL, `enemy '${args.instanceId}' is already ${enemy.state}`);
  }
  if (enemy.hp <= 0) {
    return err(RTS_ERR.ENEMY_ALREADY_DEAD, `enemy '${args.instanceId}' is dead and must be settled as a kill`);
  }
  const def = enemyDefOf(db, enemy.defId);
  if (!def) return err(RTS_ERR.UNKNOWN_ENEMY_DEF, `unknown enemy def '${enemy.defId}'`);

  const next = structuredClone(state);
  next.enemies.find((e) => e.instanceId === args.instanceId)!.state = 'leaked';
  next.leakRecords.push({
    settlementId: args.settlementId, instanceId: args.instanceId,
    baseDamage: def.baseDamage, step: args.step,
  });
  next.baseHp -= def.baseDamage;
  next.waveEnemiesRemaining -= 1;
  next.step = args.step;
  const events: RtsEvent[] = [{
    kind: 'enemy-leaked', step: args.step, instanceId: args.instanceId,
    settlementId: args.settlementId, baseHpAfter: next.baseHp,
  }];
  const lost = next.baseHp <= 0;
  if (lost) {
    next.phase = 'lost';
    events.push({ kind: 'match-lost', step: args.step, baseHpAfter: next.baseHp });
  }
  return ok(next, events, { baseHpAfter: next.baseHp, lost });
}

/**
 * Clear the active wave: the spawn plan must be fully executed
 * and every enemy of the wave terminal. Pays the wave-clear
 * bonus exactly once, advances waveIndex, and wins the match
 * when the cleared wave was the last one.
 */
export function clearWave(
  state: RtsMatchState, db: RtsDatabase, args: { settlementId: string; step: number },
): RtsResult<{ won: boolean }> {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  const badId = checkSettlementIdArg(args?.settlementId);
  if (badId) return badId;
  if (!isInt(args.step) || args.step < 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, `step must be a non-negative integer, got ${args.step}`);
  }
  const dup = checkDuplicateSettlement(state, args.settlementId, 'wave-bonus');
  if (dup.kind === 'reuse') return err(RTS_ERR.SETTLEMENT_ID_REUSE, dup.message);
  if (dup.kind === 'duplicate') return duplicateResult(state);
  const badStep = checkStepArg(state, args.step);
  if (badStep) return badStep;
  if (state.phase === 'won' || state.phase === 'lost') {
    return err(RTS_ERR.MATCH_FINISHED, `match is finished (phase ${state.phase})`);
  }
  if (state.phase === 'paused') return err(RTS_ERR.MATCH_PAUSED, 'match is paused');
  if (state.phase !== 'wave' || !state.spawnPlan) {
    return err(RTS_ERR.NO_ACTIVE_WAVE, 'no wave is active to clear');
  }
  if (state.spawnPlanExecuted < state.spawnPlan.length) {
    return err(RTS_ERR.WAVE_NOT_CLEARED,
      `spawn plan not fully executed (${state.spawnPlanExecuted}/${state.spawnPlan.length})`);
  }
  const alive = state.enemies.filter((e) => e.waveIndex === state.waveIndex && e.state === 'alive');
  if (alive.length > 0) {
    return err(RTS_ERR.WAVE_NOT_CLEARED, `${alive.length} enemies of wave ${state.waveIndex} are not terminal`);
  }

  const next = structuredClone(state);
  const clearedIndex = next.waveIndex;
  appendSettlement(next, args.settlementId, 'wave-bonus', db.economy.waveClearBonus, args.step, `wave:${clearedIndex}`);
  next.waveIndex += 1;
  next.spawnPlan = null;
  next.spawnPlanExecuted = 0;
  next.waveStartStep = null;
  next.waveEnemiesRemaining = 0;
  next.step = args.step;
  const won = next.waveIndex >= db.waves.length;
  next.phase = won ? 'won' : 'build';
  const events: RtsEvent[] = [{
    kind: 'wave-cleared', step: args.step, settlementId: args.settlementId,
    amount: db.economy.waveClearBonus, waveIndex: clearedIndex,
  }];
  if (won) events.push({ kind: 'match-won', step: args.step });
  return ok(next, events, { won });
}

// ---- Pause / clock -----------------------------------------------------------------------------

/** Pause from build or wave phase; the clock freezes. Terminal matches cannot pause. */
export function pauseMatch(state: RtsMatchState, db: RtsDatabase, args: { step: number }): RtsResult {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  const badStep = checkStepArg(state, args?.step);
  if (badStep) return badStep;
  if (state.phase === 'won' || state.phase === 'lost') {
    return err(RTS_ERR.MATCH_FINISHED, `match is finished (phase ${state.phase})`);
  }
  if (state.phase === 'paused') return err(RTS_ERR.WRONG_PHASE, 'match is already paused');
  const next = structuredClone(state);
  next.pausedFrom = state.phase;
  next.phase = 'paused';
  next.step = args.step;
  return ok(next, [{ kind: 'paused', step: args.step }]);
}

/**
 * Resume to the paused-from phase. The clock is frozen while
 * paused, so the resume step must equal the current step.
 */
export function resumeMatch(state: RtsMatchState, db: RtsDatabase, args: { step: number }): RtsResult {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  if (!isInt(args?.step) || args.step < 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, `step must be a non-negative integer, got ${args?.step}`);
  }
  if (args.step < state.step) {
    return err(RTS_ERR.STEP_REGRESSION, `step ${args.step} precedes current match step ${state.step}`);
  }
  if (state.phase !== 'paused' || state.pausedFrom === null) {
    return err(RTS_ERR.WRONG_PHASE, `cannot resume from phase ${state.phase}`);
  }
  if (args.step !== state.step) {
    return err(RTS_ERR.MATCH_PAUSED, `clock is frozen at step ${state.step} while paused`);
  }
  const next = structuredClone(state);
  next.phase = state.pausedFrom;
  next.pausedFrom = null;
  return ok(next, [{ kind: 'resumed', step: args.step }]);
}

/**
 * Advance the core clock to an absolute step. Steps never move
 * backwards; while paused or finished the clock is closed and
 * only the current step is accepted.
 */
export function advanceClock(state: RtsMatchState, db: RtsDatabase, args: { step: number }): RtsResult {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  if (!isInt(args?.step) || args.step < 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, `step must be a non-negative integer, got ${args?.step}`);
  }
  if (args.step < state.step) {
    return err(RTS_ERR.STEP_REGRESSION, `step ${args.step} precedes current match step ${state.step}`);
  }
  if (state.phase === 'paused' && args.step !== state.step) {
    return err(RTS_ERR.MATCH_PAUSED, `clock is frozen at step ${state.step} while paused`);
  }
  if ((state.phase === 'won' || state.phase === 'lost') && args.step !== state.step) {
    return err(RTS_ERR.MATCH_FINISHED, `match is finished (phase ${state.phase})`);
  }
  const next = structuredClone(state);
  const advanced = args.step !== next.step;
  next.step = args.step;
  return ok(next, advanced ? [{ kind: 'clock-advanced', step: args.step }] : []);
}

// ---- Targeting helpers (session-facing, pure) -----------------------------------------------------

/**
 * Continuous enemy position in cell coordinates (cell centers
 * at integer coordinates), interpolated along its route.
 */
export function enemyPosition(db: RtsDatabase, enemy: EnemyInstance): { x: number; y: number } {
  const path = enemy.path;
  const i = Math.min(enemy.pathIndex, path.length - 1);
  const from = rtsCellCoords(db.map, path[i]!);
  if (i >= path.length - 1) return from;
  const to = rtsCellCoords(db.map, path[i + 1]!);
  const frac = Math.min(1, Math.max(0, enemy.pathProgress - i));
  return { x: from.x + (to.x - from.x) * frac, y: from.y + (to.y - from.y) * frac };
}

/**
 * Core targeting rule: among living enemies within the tower's
 * range (Euclidean, cell units), pick the one with the largest
 * path progress; ties break by instance sequence (earlier
 * first). Returns the target instanceId or null.
 */
export function selectTowerTarget(
  state: RtsMatchState, db: RtsDatabase, towerInstanceId: string,
): string | null {
  const tower = state.towers.find((t) => t.instanceId === towerInstanceId);
  if (!tower) return null;
  const def = towerDefOf(db, tower.defId);
  if (!def) return null;
  const stats = towerStatsAtLevel(def, tower.level);
  const origin = rtsCellCoords(db.map, tower.cell);
  let best: EnemyInstance | null = null;
  for (const enemy of state.enemies) {
    if (enemy.state !== 'alive') continue;
    const pos = enemyPosition(db, enemy);
    const dist = Math.hypot(pos.x - origin.x, pos.y - origin.y);
    if (dist > stats.range + 1e-9) continue;
    if (!best ||
        enemy.pathProgress > best.pathProgress ||
        (enemy.pathProgress === best.pathProgress &&
          (instanceSeqOf(enemy.instanceId) ?? 0) < (instanceSeqOf(best.instanceId) ?? 0))) {
      best = enemy;
    }
  }
  return best ? best.instanceId : null;
}

// ---- Match-state deep validation -----------------------------------------------------------

const SETTLEMENT_KINDS: SettlementKind[] = ['build', 'sell', 'upgrade', 'kill-reward', 'wave-bonus'];

/**
 * Deep-validate a match state against its database. A forged
 * state must be rejected: registry uniqueness (instance ids,
 * tower cells), terminal-state irreversibility (killed enemies
 * have hp 0 and exactly one kill settlement, leaked enemies
 * exactly one leak record, living enemies neither), ledger
 * conservation (gold == startGold + sum of settlements, running
 * balance never negative, per-kind amounts recomputed from
 * defs), baseHp recomputed from leak records, pathVersion
 * recomputed from build/sell settlements, spawn-plan coherence
 * recomputed from the wave definition, and enemy route validity
 * (adjacency, passability, base arrival, progress coherence).
 */
export function validateRtsMatchState(state: RtsMatchState, db: RtsDatabase): RtsValidationIssue[] {
  const issues: RtsValidationIssue[] = [];
  const dbIssues = validateRtsDatabase(db);
  if (dbIssues.length > 0) return dbIssues;
  if (!isRecord(state)) return [issue(RTS_ERR.INVALID_STATE, 'rts match state must be an object')];
  if (state.databaseHash !== hashRtsDatabase(db)) {
    issues.push(issue(RTS_ERR.DATABASE_MISMATCH, 'state.databaseHash does not match the database'));
  }
  const cellCount = db.map.width * db.map.height;
  const blockedSet = new Set(db.map.blockedCells);
  const spawnSet = new Set(db.map.spawnCells);
  const baseSet = new Set(db.map.baseCells);

  // Scalars.
  if (!isInt(state.step) || state.step < 0) issues.push(issue(RTS_ERR.INVALID_STATE, 'step must be a non-negative integer'));
  if (!isInt(state.pathVersion) || state.pathVersion < 1) issues.push(issue(RTS_ERR.INVALID_STATE, 'pathVersion must be an integer >= 1'));
  if (!isInt(state.nextInstanceSeq) || state.nextInstanceSeq < 1) issues.push(issue(RTS_ERR.INVALID_STATE, 'nextInstanceSeq must be an integer >= 1'));
  if (!isInt(state.gold) || state.gold < 0) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, 'gold must be a non-negative integer'));
  if (!isInt(state.baseHp)) issues.push(issue(RTS_ERR.BASE_HP_MISMATCH, 'baseHp must be an integer'));
  if (!isInt(state.waveIndex) || state.waveIndex < 0 || state.waveIndex > db.waves.length) {
    issues.push(issue(RTS_ERR.STATE_INCONSISTENT, `waveIndex ${state.waveIndex} outside 0..${db.waves.length}`));
  }
  if (!isInt(state.spawnPlanExecuted) || state.spawnPlanExecuted < 0) {
    issues.push(issue(RTS_ERR.INVALID_STATE, 'spawnPlanExecuted must be a non-negative integer'));
  }
  if (!isInt(state.waveEnemiesRemaining) || state.waveEnemiesRemaining < 0) {
    issues.push(issue(RTS_ERR.INVALID_STATE, 'waveEnemiesRemaining must be a non-negative integer'));
  }
  if (!Array.isArray(state.towers) || !Array.isArray(state.enemies) ||
      !Array.isArray(state.settlements) || !Array.isArray(state.leakRecords)) {
    issues.push(issue(RTS_ERR.INVALID_STATE, 'towers/enemies/settlements/leakRecords must be arrays'));
    return issues;
  }

  // Phase coherence.
  const phases: RtsPhase[] = ['build', 'wave', 'paused', 'won', 'lost'];
  if (!phases.includes(state.phase)) {
    issues.push(issue(RTS_ERR.STATE_INCONSISTENT, `phase '${state.phase}' is not an rts phase`));
  }
  if (state.phase === 'paused') {
    if (state.pausedFrom !== 'build' && state.pausedFrom !== 'wave') {
      issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'paused phase must record pausedFrom build|wave'));
    }
  } else if (state.pausedFrom !== null) {
    issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'pausedFrom must be null outside paused phase'));
  }
  const waveActive = state.phase === 'wave' || (state.phase === 'paused' && state.pausedFrom === 'wave');
  if (waveActive || state.phase === 'lost') {
    if (!Array.isArray(state.spawnPlan)) issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'active wave must carry a spawnPlan'));
    if (!isInt(state.waveStartStep) || state.waveStartStep < 0 || (isInt(state.step) && state.waveStartStep > state.step)) {
      issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'waveStartStep must be an integer 0..step during a wave'));
    }
    if (isInt(state.waveIndex) && state.waveIndex >= db.waves.length) {
      issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'waveIndex must be < waves.length during a wave'));
    }
  } else {
    if (state.spawnPlan !== null) issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'spawnPlan must be null outside a wave'));
    if (state.waveStartStep !== null) issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'waveStartStep must be null outside a wave'));
    if (state.spawnPlanExecuted !== 0) issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'spawnPlanExecuted must be 0 outside a wave'));
    if (state.waveEnemiesRemaining !== 0) issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'waveEnemiesRemaining must be 0 outside a wave'));
  }
  if (state.phase === 'build' && isInt(state.waveIndex) && state.waveIndex >= db.waves.length) {
    issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'build phase with all waves cleared must be won'));
  }
  if (state.phase === 'won') {
    if (state.waveIndex !== db.waves.length) issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'won phase requires waveIndex == waves.length'));
    if (state.enemies.some((e) => e.state === 'alive')) issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'won phase cannot have living enemies'));
    if (isInt(state.baseHp) && state.baseHp <= 0) issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'won phase requires baseHp > 0'));
  }
  if (state.phase === 'lost' && isInt(state.baseHp) && state.baseHp > 0) {
    issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'lost phase requires baseHp <= 0'));
  }
  if (state.phase !== 'lost' && isInt(state.baseHp) && state.baseHp <= 0) {
    issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'baseHp <= 0 requires lost phase'));
  }

  // Settlements & ledger conservation.
  const settlementIds = new Set<string>();
  let runningGold = db.economy.startGold;
  let prevSettlementStep = 0;
  let buildCount = 0;
  let sellCount = 0;
  const buildByRef = new Map<string, Settlement>();
  const sellByRef = new Map<string, Settlement>();
  const upgradesByRef = new Map<string, Settlement[]>();
  const killsByRef = new Map<string, Settlement[]>();
  const waveBonuses: Settlement[] = [];
  for (const [i, s] of state.settlements.entries()) {
    if (!isRecord(s) || typeof s.settlementId !== 'string' || s.settlementId.length === 0) {
      issues.push(issue(RTS_ERR.INVALID_STATE, `settlements[${i}] missing settlementId`));
      continue;
    }
    if (settlementIds.has(s.settlementId)) {
      issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `duplicate settlementId '${s.settlementId}'`));
    }
    settlementIds.add(s.settlementId);
    if (!SETTLEMENT_KINDS.includes(s.kind)) {
      issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `settlement '${s.settlementId}' has unknown kind '${s.kind}'`));
      continue;
    }
    if (!isInt(s.amount)) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `settlement '${s.settlementId}' amount must be an integer`));
    if (typeof s.refId !== 'string' || s.refId.length === 0) {
      issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `settlement '${s.settlementId}' missing refId`));
    }
    if (!isInt(s.step) || s.step < 0) {
      issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `settlement '${s.settlementId}' step must be a non-negative integer`));
    } else {
      if (isInt(state.step) && s.step > state.step) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `settlement '${s.settlementId}' step exceeds match step`));
      if (s.step < prevSettlementStep) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `settlement '${s.settlementId}' step goes backwards`));
      prevSettlementStep = s.step;
    }
    if (isInt(s.amount)) {
      runningGold += s.amount;
      if (runningGold < 0) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `gold balance goes negative at settlement '${s.settlementId}'`));
    }
    if (s.kind === 'build') {
      buildCount += 1;
      if (isInt(s.amount) && s.amount >= 0) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `build settlement '${s.settlementId}' amount must be < 0`));
      if (buildByRef.has(s.refId)) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `multiple build settlements for '${s.refId}'`));
      buildByRef.set(s.refId, s);
    } else if (s.kind === 'sell') {
      sellCount += 1;
      if (isInt(s.amount) && s.amount < 0) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `sell settlement '${s.settlementId}' amount must be >= 0`));
      if (sellByRef.has(s.refId)) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `multiple sell settlements for '${s.refId}'`));
      sellByRef.set(s.refId, s);
    } else if (s.kind === 'upgrade') {
      if (isInt(s.amount) && s.amount >= 0) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `upgrade settlement '${s.settlementId}' amount must be < 0`));
      const list = upgradesByRef.get(s.refId) ?? [];
      list.push(s);
      upgradesByRef.set(s.refId, list);
    } else if (s.kind === 'kill-reward') {
      const list = killsByRef.get(s.refId) ?? [];
      list.push(s);
      killsByRef.set(s.refId, list);
    } else {
      waveBonuses.push(s);
    }
  }
  if (isInt(state.gold) && runningGold !== state.gold) {
    issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `gold ${state.gold} != startGold + settlements ${runningGold}`));
  }
  if (isInt(state.pathVersion) && state.pathVersion !== 1 + buildCount + sellCount) {
    issues.push(issue(RTS_ERR.STATE_INCONSISTENT,
      `pathVersion ${state.pathVersion} != 1 + builds ${buildCount} + sells ${sellCount}`));
  }
  // Wave bonuses: exactly the cleared waves 0..waveIndex-1, in order.
  if (isInt(state.waveIndex) && waveBonuses.length !== state.waveIndex) {
    issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `wave-bonus count ${waveBonuses.length} != cleared waves ${state.waveIndex}`));
  }
  waveBonuses.forEach((s, i) => {
    if (s.refId !== `wave:${i}`) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `wave-bonus ${i} refId '${s.refId}' != 'wave:${i}'`));
    if (s.amount !== db.economy.waveClearBonus) {
      issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `wave-bonus '${s.settlementId}' amount ${s.amount} != waveClearBonus ${db.economy.waveClearBonus}`));
    }
  });
  for (const [refId, s] of sellByRef) {
    if (!buildByRef.has(refId)) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `sell settlement '${s.settlementId}' has no build for '${refId}'`));
  }
  for (const refId of upgradesByRef.keys()) {
    if (!buildByRef.has(refId)) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `upgrade settlements reference unbuilt tower '${refId}'`));
  }

  // Leak records & baseHp conservation.
  const leaksByRef = new Map<string, LeakRecord[]>();
  let leakDamageSum = 0;
  let prevLeakStep = 0;
  for (const [i, l] of state.leakRecords.entries()) {
    if (!isRecord(l) || typeof l.settlementId !== 'string' || l.settlementId.length === 0) {
      issues.push(issue(RTS_ERR.INVALID_STATE, `leakRecords[${i}] missing settlementId`));
      continue;
    }
    if (settlementIds.has(l.settlementId)) {
      issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `settlementId '${l.settlementId}' reused across ledger and leak records`));
    }
    settlementIds.add(l.settlementId);
    if (!isInt(l.baseDamage) || l.baseDamage < 1) {
      issues.push(issue(RTS_ERR.BASE_HP_MISMATCH, `leak record '${l.settlementId}' baseDamage must be an integer >= 1`));
    } else {
      leakDamageSum += l.baseDamage;
    }
    if (!isInt(l.step) || l.step < 0) {
      issues.push(issue(RTS_ERR.BASE_HP_MISMATCH, `leak record '${l.settlementId}' step must be a non-negative integer`));
    } else {
      if (isInt(state.step) && l.step > state.step) issues.push(issue(RTS_ERR.BASE_HP_MISMATCH, `leak record '${l.settlementId}' step exceeds match step`));
      if (l.step < prevLeakStep) issues.push(issue(RTS_ERR.BASE_HP_MISMATCH, `leak record '${l.settlementId}' step goes backwards`));
      prevLeakStep = l.step;
    }
    const list = leaksByRef.get(l.instanceId) ?? [];
    list.push(l);
    leaksByRef.set(l.instanceId, list);
  }
  if (isInt(state.baseHp) && state.baseHp !== db.economy.baseHp - leakDamageSum) {
    issues.push(issue(RTS_ERR.BASE_HP_MISMATCH,
      `baseHp ${state.baseHp} != economy.baseHp ${db.economy.baseHp} - leak damage ${leakDamageSum}`));
  }

  // Instance registry uniqueness.
  const instanceIds = new Set<string>();
  const usedSeqs = new Set<number>();
  let maxSeqUsed = 0;
  const registerInstanceId = (id: unknown, kind: 'tower' | 'enemy'): void => {
    if (typeof id !== 'string' || !id.startsWith(`${kind}-`)) {
      issues.push(issue(RTS_ERR.DUPLICATE_INSTANCE, `instanceId '${id}' must have the ${kind}-<seq> form`));
      return;
    }
    const seq = instanceSeqOf(id);
    if (seq === null || seq < 1) {
      issues.push(issue(RTS_ERR.DUPLICATE_INSTANCE, `instanceId '${id}' has an invalid sequence`));
      return;
    }
    if (instanceIds.has(id)) issues.push(issue(RTS_ERR.DUPLICATE_INSTANCE, `duplicate instanceId '${id}'`));
    instanceIds.add(id);
    // Sequences come from one shared counter: tower-<n> and
    // enemy-<n> must never coexist.
    if (usedSeqs.has(seq)) issues.push(issue(RTS_ERR.DUPLICATE_INSTANCE, `instance sequence ${seq} is used more than once`));
    usedSeqs.add(seq);
    if (seq > maxSeqUsed) maxSeqUsed = seq;
    if (isInt(state.nextInstanceSeq) && seq >= state.nextInstanceSeq) {
      issues.push(issue(RTS_ERR.DUPLICATE_INSTANCE, `instanceId '${id}' seq is not below nextInstanceSeq`));
    }
  };

  // Towers.
  const towerCellSet = new Set<number>();
  const towerById = new Map<string, TowerInstance>();
  for (const t of state.towers) {
    if (!isRecord(t)) {
      issues.push(issue(RTS_ERR.INVALID_STATE, 'tower instance must be an object'));
      continue;
    }
    registerInstanceId(t.instanceId, 'tower');
    if (typeof t.instanceId === 'string') towerById.set(t.instanceId, t as TowerInstance);
    const def = typeof t.defId === 'string' ? towerDefOf(db, t.defId) : undefined;
    if (!def) {
      issues.push(issue(RTS_ERR.UNKNOWN_TOWER_DEF, `tower '${t.instanceId}' references unknown def '${t.defId}'`));
      continue;
    }
    if (!isInt(t.cell) || t.cell < 0 || t.cell >= cellCount) {
      issues.push(issue(RTS_ERR.CELL_OUT_OF_BOUNDS, `tower '${t.instanceId}' cell ${t.cell} outside the map`));
    } else {
      if (blockedSet.has(t.cell)) issues.push(issue(RTS_ERR.CELL_NOT_BUILDABLE, `tower '${t.instanceId}' stands on blocked cell ${t.cell}`));
      if (spawnSet.has(t.cell)) issues.push(issue(RTS_ERR.CELL_NOT_BUILDABLE, `tower '${t.instanceId}' stands on spawn cell ${t.cell}`));
      if (baseSet.has(t.cell)) issues.push(issue(RTS_ERR.CELL_NOT_BUILDABLE, `tower '${t.instanceId}' stands on base cell ${t.cell}`));
      if (towerCellSet.has(t.cell)) issues.push(issue(RTS_ERR.CELL_OCCUPIED, `two towers share cell ${t.cell}`));
      towerCellSet.add(t.cell);
    }
    if (!isInt(t.level) || t.level < 0 || t.level > maxTowerLevel(def)) {
      issues.push(issue(RTS_ERR.OUT_OF_RANGE, `tower '${t.instanceId}' level ${t.level} outside 0..${maxTowerLevel(def)}`));
    } else if (t.investedGold !== towerInvestedAtLevel(def, t.level)) {
      issues.push(issue(RTS_ERR.LEDGER_MISMATCH,
        `tower '${t.instanceId}' investedGold ${t.investedGold} != recomputed ${towerInvestedAtLevel(def, t.level)}`));
    }
    if (!isInt(t.cooldownSteps) || t.cooldownSteps < 0) {
      issues.push(issue(RTS_ERR.INVALID_STATE, `tower '${t.instanceId}' cooldownSteps must be a non-negative integer`));
    }
    const build = buildByRef.get(t.instanceId);
    if (!build) {
      issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `tower '${t.instanceId}' has no build settlement`));
    } else if (build.amount !== -def.cost) {
      issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `tower '${t.instanceId}' build amount ${build.amount} != -cost ${-def.cost}`));
    }
    if (sellByRef.has(t.instanceId)) {
      issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `tower '${t.instanceId}' has a sell settlement but still stands`));
    }
    const upgrades = upgradesByRef.get(t.instanceId) ?? [];
    if (isInt(t.level) && upgrades.length !== t.level) {
      issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `tower '${t.instanceId}' level ${t.level} != upgrade settlements ${upgrades.length}`));
    }
    upgrades.forEach((s, i) => {
      const expected = def.levels?.[i]?.cost;
      if (expected !== undefined && s.amount !== -expected) {
        issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `tower '${t.instanceId}' upgrade ${i} amount ${s.amount} != ${-expected}`));
      }
    });
  }
  for (const [refId, build] of buildByRef) {
    if (!towerById.has(refId) && !sellByRef.has(refId)) {
      issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `build settlement '${build.settlementId}' tower '${refId}' neither stands nor was sold`));
    }
  }

  // Enemies.
  const enemyById = new Map<string, EnemyInstance>();
  for (const e of state.enemies) {
    if (!isRecord(e)) {
      issues.push(issue(RTS_ERR.INVALID_STATE, 'enemy instance must be an object'));
      continue;
    }
    registerInstanceId(e.instanceId, 'enemy');
    if (typeof e.instanceId === 'string') enemyById.set(e.instanceId, e as EnemyInstance);
    const def = typeof e.defId === 'string' ? enemyDefOf(db, e.defId) : undefined;
    if (!def) {
      issues.push(issue(RTS_ERR.UNKNOWN_ENEMY_DEF, `enemy '${e.instanceId}' references unknown def '${e.defId}'`));
      continue;
    }
    if (e.maxHp !== def.hp) issues.push(issue(RTS_ERR.TERMINAL_INCONSISTENT, `enemy '${e.instanceId}' maxHp ${e.maxHp} != def hp ${def.hp}`));
    if (!isFiniteNumber(e.hp) || e.hp < 0 || (isFiniteNumber(e.maxHp) && e.hp > e.maxHp)) {
      issues.push(issue(RTS_ERR.TERMINAL_INCONSISTENT, `enemy '${e.instanceId}' hp ${e.hp} outside 0..maxHp`));
    }
    if (!['alive', 'killed', 'leaked'].includes(e.state as string)) {
      issues.push(issue(RTS_ERR.TERMINAL_INCONSISTENT, `enemy '${e.instanceId}' state '${e.state}' is not a lifecycle state`));
      continue;
    }
    const kills = killsByRef.get(e.instanceId) ?? [];
    const leaks = leaksByRef.get(e.instanceId) ?? [];
    if (e.state === 'killed') {
      if (e.hp !== 0) issues.push(issue(RTS_ERR.TERMINAL_INCONSISTENT, `killed enemy '${e.instanceId}' must have hp 0`));
      if (kills.length !== 1) issues.push(issue(RTS_ERR.TERMINAL_INCONSISTENT, `killed enemy '${e.instanceId}' must have exactly one kill settlement`));
      if (leaks.length !== 0) issues.push(issue(RTS_ERR.TERMINAL_INCONSISTENT, `killed enemy '${e.instanceId}' must not have a leak record`));
      if (kills.length === 1 && kills[0]!.amount !== def.reward) {
        issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `kill reward for '${e.instanceId}' ${kills[0]!.amount} != def reward ${def.reward}`));
      }
    } else if (e.state === 'leaked') {
      if (isFiniteNumber(e.hp) && e.hp <= 0) issues.push(issue(RTS_ERR.TERMINAL_INCONSISTENT, `leaked enemy '${e.instanceId}' must have hp > 0`));
      if (leaks.length !== 1) issues.push(issue(RTS_ERR.TERMINAL_INCONSISTENT, `leaked enemy '${e.instanceId}' must have exactly one leak record`));
      if (kills.length !== 0) issues.push(issue(RTS_ERR.TERMINAL_INCONSISTENT, `leaked enemy '${e.instanceId}' must not have a kill settlement`));
      if (leaks.length === 1 && leaks[0]!.baseDamage !== def.baseDamage) {
        issues.push(issue(RTS_ERR.BASE_HP_MISMATCH, `leak damage for '${e.instanceId}' ${leaks[0]!.baseDamage} != def baseDamage ${def.baseDamage}`));
      }
    } else {
      if (kills.length !== 0 || leaks.length !== 0) {
        issues.push(issue(RTS_ERR.TERMINAL_INCONSISTENT, `living enemy '${e.instanceId}' must not have terminal settlements`));
      }
    }
    if (!isInt(e.waveIndex) || e.waveIndex < 0 || (isInt(state.waveIndex) && e.waveIndex > state.waveIndex)) {
      issues.push(issue(RTS_ERR.STATE_INCONSISTENT, `enemy '${e.instanceId}' waveIndex ${e.waveIndex} outside 0..${state.waveIndex}`));
    } else if (isInt(state.waveIndex) && e.waveIndex < state.waveIndex && e.state === 'alive') {
      issues.push(issue(RTS_ERR.STATE_INCONSISTENT, `enemy '${e.instanceId}' of cleared wave ${e.waveIndex} is still alive`));
    }
    if (!isInt(e.spawnIndex) || e.spawnIndex < 0 || e.spawnIndex >= db.map.spawnCells.length) {
      issues.push(issue(RTS_ERR.OUT_OF_RANGE, `enemy '${e.instanceId}' spawnIndex ${e.spawnIndex} outside the spawn list`));
    } else if (e.spawnCell !== db.map.spawnCells[e.spawnIndex]) {
      issues.push(issue(RTS_ERR.STATE_INCONSISTENT, `enemy '${e.instanceId}' spawnCell does not match spawnIndex`));
    }
    if (!isInt(e.spawnStep) || e.spawnStep < 0 || (isInt(state.step) && e.spawnStep > state.step)) {
      issues.push(issue(RTS_ERR.STATE_INCONSISTENT, `enemy '${e.instanceId}' spawnStep must be an integer 0..step`));
    }
    // Route validity.
    if (!Array.isArray(e.path) || e.path.length === 0) {
      issues.push(issue(RTS_ERR.PATH_INVALID, `enemy '${e.instanceId}' path must be a non-empty array`));
      continue;
    }
    let pathOk = true;
    for (const [pi, cell] of e.path.entries()) {
      if (!isInt(cell) || cell < 0 || cell >= cellCount) {
        issues.push(issue(RTS_ERR.PATH_INVALID, `enemy '${e.instanceId}' path[${pi}] ${cell} outside the map`));
        pathOk = false;
        break;
      }
      if (blockedSet.has(cell)) {
        issues.push(issue(RTS_ERR.PATH_INVALID, `enemy '${e.instanceId}' path crosses blocked cell ${cell}`));
        pathOk = false;
        break;
      }
      if (pi > 0 && manhattan(db.map, e.path[pi - 1]!, cell) !== 1) {
        issues.push(issue(RTS_ERR.PATH_INVALID, `enemy '${e.instanceId}' path step ${pi} is not adjacent`));
        pathOk = false;
        break;
      }
    }
    if (pathOk && !baseSet.has(e.path[e.path.length - 1]!)) {
      issues.push(issue(RTS_ERR.PATH_INVALID, `enemy '${e.instanceId}' path does not end on a base cell`));
    }
    if (!isInt(e.pathVersion) || e.pathVersion < 1 || (isInt(state.pathVersion) && e.pathVersion > state.pathVersion)) {
      issues.push(issue(RTS_ERR.PATH_INVALID, `enemy '${e.instanceId}' pathVersion ${e.pathVersion} outside 1..${state.pathVersion}`));
    } else if (e.pathVersion === state.pathVersion && e.path.some((c) => towerCellSet.has(c))) {
      issues.push(issue(RTS_ERR.PATH_INVALID, `enemy '${e.instanceId}' current-version path crosses a tower cell`));
    }
    if (!isFiniteNumber(e.pathProgress) || e.pathProgress < 0 || e.pathProgress > e.path.length - 1) {
      issues.push(issue(RTS_ERR.PATH_INVALID, `enemy '${e.instanceId}' pathProgress ${e.pathProgress} outside 0..${e.path.length - 1}`));
    } else {
      const expectedIndex = Math.min(Math.floor(e.pathProgress), e.path.length - 1);
      if (e.pathIndex !== expectedIndex) {
        issues.push(issue(RTS_ERR.PATH_INVALID, `enemy '${e.instanceId}' pathIndex ${e.pathIndex} != ${expectedIndex}`));
      } else if (e.cell !== e.path[expectedIndex]) {
        issues.push(issue(RTS_ERR.PATH_INVALID, `enemy '${e.instanceId}' cell ${e.cell} != path cell ${e.path[expectedIndex]}`));
      }
    }
    if (e.state === 'alive' && isInt(e.cell) && towerCellSet.has(e.cell)) {
      issues.push(issue(RTS_ERR.PATH_INVALID, `living enemy '${e.instanceId}' stands on a tower cell`));
    }
  }
  for (const refId of killsByRef.keys()) {
    if (!enemyById.has(refId)) issues.push(issue(RTS_ERR.LEDGER_MISMATCH, `kill settlement references unknown enemy '${refId}'`));
  }
  for (const refId of leaksByRef.keys()) {
    if (!enemyById.has(refId)) issues.push(issue(RTS_ERR.BASE_HP_MISMATCH, `leak record references unknown enemy '${refId}'`));
  }

  // Spawn-plan coherence (recomputed from the wave definition).
  if (Array.isArray(state.spawnPlan) && isInt(state.waveIndex) && state.waveIndex < db.waves.length &&
      isInt(state.waveStartStep)) {
    const expected = buildSpawnPlan(db, state.waveIndex, state.waveStartStep, 1).entries;
    if (state.spawnPlan.length !== expected.length) {
      issues.push(issue(RTS_ERR.STATE_INCONSISTENT,
        `spawnPlan length ${state.spawnPlan.length} != wave ${state.waveIndex} expansion ${expected.length}`));
    } else {
      let prevSeq = 0;
      let executed = 0;
      state.spawnPlan.forEach((entry, i) => {
        const exp = expected[i]!;
        if (!isRecord(entry)) {
          issues.push(issue(RTS_ERR.INVALID_STATE, `spawnPlan[${i}] must be an object`));
          return;
        }
        if (entry.atStep !== exp.atStep || entry.enemyDefId !== exp.enemyDefId || entry.spawnIndex !== exp.spawnIndex) {
          issues.push(issue(RTS_ERR.STATE_INCONSISTENT, `spawnPlan[${i}] does not match the wave expansion`));
        }
        // Entries already registered as enemies were counted in
        // the enemy pass; only unexecuted entries register here.
        const alreadySpawned = typeof entry.instanceId === 'string' && enemyById.has(entry.instanceId);
        if (!alreadySpawned) registerInstanceId(entry.instanceId, 'enemy');
        const seq = typeof entry.instanceId === 'string' ? instanceSeqOf(entry.instanceId) : null;
        if (seq !== null) {
          if (seq <= prevSeq) issues.push(issue(RTS_ERR.STATE_INCONSISTENT, 'spawnPlan instance sequences must strictly increase'));
          prevSeq = seq;
        }
        const enemy = typeof entry.instanceId === 'string' ? enemyById.get(entry.instanceId) : undefined;
        if (enemy) {
          executed += 1;
          if (enemy.defId !== entry.enemyDefId || enemy.spawnIndex !== entry.spawnIndex ||
              enemy.waveIndex !== state.waveIndex || enemy.spawnStep < entry.atStep) {
            issues.push(issue(RTS_ERR.STATE_INCONSISTENT, `enemy '${entry.instanceId}' does not match its spawn-plan entry`));
          }
        }
      });
      if (state.spawnPlanExecuted !== executed) {
        issues.push(issue(RTS_ERR.STATE_INCONSISTENT,
          `spawnPlanExecuted ${state.spawnPlanExecuted} != registered spawns ${executed}`));
      }
      const aliveThisWave = state.enemies.filter((e) => e.waveIndex === state.waveIndex && e.state === 'alive').length;
      const expectedRemaining = state.spawnPlan.length - executed + aliveThisWave;
      if (state.waveEnemiesRemaining !== expectedRemaining) {
        issues.push(issue(RTS_ERR.STATE_INCONSISTENT,
          `waveEnemiesRemaining ${state.waveEnemiesRemaining} != recomputed ${expectedRemaining}`));
      }
      for (const e of state.enemies) {
        if (e.waveIndex === state.waveIndex && !state.spawnPlan.some((p) => p.instanceId === e.instanceId)) {
          issues.push(issue(RTS_ERR.STATE_INCONSISTENT, `enemy '${e.instanceId}' is not in the active spawn plan`));
        }
      }
    }
  }
  if (isInt(state.nextInstanceSeq) && state.nextInstanceSeq <= maxSeqUsed) {
    issues.push(issue(RTS_ERR.DUPLICATE_INSTANCE, 'nextInstanceSeq must exceed every used instance sequence'));
  }
  return issues;
}

// ---- Match settlement confirmation (U2) ------------------------------------------------------

/**
 * Confirm match settlement. Terminal transitions are automatic:
 * settleLeak loses the match the moment baseHp reaches <= 0 and
 * clearWave wins it when the last wave clears, so this operation
 * never *causes* a win/loss — it is the idempotent confirmation
 * the rts.settleMatch command exposes. On a won/lost match it
 * succeeds as a duplicate (state unchanged, byte-identical); on
 * a live match it rejects RTS_MATCH_NOT_SETTLED.
 */
export function settleMatch(
  state: RtsMatchState, db: RtsDatabase, args: { step: number },
): RtsResult<{ outcome: 'won' | 'lost' }> {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  const badStep = checkStepArg(state, args?.step);
  if (badStep) return badStep;
  if (state.phase === 'won' || state.phase === 'lost') {
    return ok(structuredClone(state), [], { outcome: state.phase }, true);
  }
  return err(RTS_ERR.MATCH_NOT_SETTLED,
    `match is not settled (phase ${state.phase}, wave ${state.waveIndex}/${db.waves.length}, baseHp ${state.baseHp})`);
}

// ---- Session step batch (U2) -------------------------------------------------------------------

export interface RtsSessionStepArgs {
  /** Absolute step this batch lands on (the core clock target). */
  step: number;
  /** Spawn-plan instanceIds to register this step, in plan order. */
  spawns?: string[];
  /** Enemy progress writes (movement phase), applied in array order. */
  progresses?: Array<{ instanceId: string; pathProgress: number }>;
  /** Projectile-hit damage writes (combat phase), applied in array order. */
  damages?: Array<{ instanceId: string; damage: number }>;
  /** Tower cooldown writes, applied in array order. */
  cooldowns?: Array<{ instanceId: string; cooldownSteps: number }>;
}

/** Bounded batch sizes (one fixed step of a 300-enemy wave fits comfortably). */
export const MAX_RTS_STEP_SPAWNS = 1024;
export const MAX_RTS_STEP_WRITES = 8192;

/**
 * Apply one fixed step of session-facing core writes as a single
 * atomic batch: spawns -> progresses -> damages -> cooldowns ->
 * clock. This is the pure core behind the rts.sessionStep M0
 * command, so per-step simulation writes travel the same
 * Command Pipeline (WAL/undo/permissions) as lifecycle commands
 * instead of bypassing it, at one command per fixed step. Any
 * rejected write rejects the whole batch with that write's named
 * code and leaves the input state untouched (every underlying op
 * is pure). Lifecycle settlements (kill/leak/wave clear) are NOT
 * part of the batch: the session submits them as their own M0
 * commands after the batch lands.
 */
export function applyRtsSessionStep(
  state: RtsMatchState, db: RtsDatabase, args: RtsSessionStepArgs,
): RtsResult<{ spawned: string[] }> {
  const bad = checkStateAndDb(state, db);
  if (bad) return bad;
  if (!args || !isInt(args.step) || args.step < 0) {
    return err(RTS_ERR.INVALID_ARGUMENT, `step must be a non-negative integer, got ${args?.step}`);
  }
  const spawns = args.spawns ?? [];
  const progresses = args.progresses ?? [];
  const damages = args.damages ?? [];
  const cooldowns = args.cooldowns ?? [];
  if (!Array.isArray(spawns) || spawns.some((s) => typeof s !== 'string' || s.length === 0)) {
    return err(RTS_ERR.INVALID_ARGUMENT, 'spawns must be an array of non-empty instanceId strings');
  }
  if (spawns.length > MAX_RTS_STEP_SPAWNS) {
    return err(RTS_ERR.INVALID_ARGUMENT, `spawns count ${spawns.length} exceeds ${MAX_RTS_STEP_SPAWNS}`);
  }
  for (const [label, list] of [['progresses', progresses], ['damages', damages], ['cooldowns', cooldowns]] as const) {
    if (!Array.isArray(list)) return err(RTS_ERR.INVALID_ARGUMENT, `${label} must be an array`);
    if (list.length > MAX_RTS_STEP_WRITES) {
      return err(RTS_ERR.INVALID_ARGUMENT, `${label} count ${list.length} exceeds ${MAX_RTS_STEP_WRITES}`);
    }
    for (const [i, w] of list.entries()) {
      if (!isRecord(w) || typeof w['instanceId'] !== 'string' || (w['instanceId'] as string).length === 0) {
        return err(RTS_ERR.INVALID_ARGUMENT, `${label}[${i}] needs a non-empty instanceId`);
      }
    }
  }
  const badStep = checkStepArg(state, args.step);
  if (badStep) return badStep;

  // Fast path: copy-on-write direct writes with O(1) instance
  // lookups. Semantically identical to chaining registerSpawn ->
  // updateEnemyProgress -> applyEnemyDamage ->
  // updateTowerCooldown -> advanceClock (same phase gates, same
  // per-write named errors in the same order, same events); the
  // equivalence is pinned by test. Chaining the pure ops would
  // structuredClone the whole match per write (300 clones per
  // step at the 300-enemy scale, ~1s/step measured), and even a
  // single structuredClone per batch measured ~10ms at that
  // scale, so the batch copies only the match shell, the
  // enemies/towers arrays on first write, and each mutated
  // instance. Untouched sub-objects (settlements, leak records,
  // spawn plan, unmutated instances, path arrays) are shared
  // with the input: no core writer ever mutates them in place
  // (every other op clones before writing, path arrays are
  // replaced, never edited), so input purity is preserved.
  const next: RtsMatchState = { ...state };
  const events: RtsEvent[] = [];
  const spawned: string[] = [];
  const enemyIndexById = new Map<string, number>();
  state.enemies.forEach((e, i) => enemyIndexById.set(e.instanceId, i));
  const copiedEnemies = new Map<string, EnemyInstance>();
  const readEnemy = (instanceId: string): EnemyInstance | undefined => {
    const copied = copiedEnemies.get(instanceId);
    if (copied) return copied;
    const idx = enemyIndexById.get(instanceId);
    return idx === undefined ? undefined : state.enemies[idx];
  };
  const mutableEnemy = (instanceId: string): EnemyInstance => {
    let copy = copiedEnemies.get(instanceId);
    if (copy) return copy;
    const idx = enemyIndexById.get(instanceId)!;
    if (next.enemies === state.enemies) next.enemies = [...state.enemies];
    copy = { ...state.enemies[idx]! };
    next.enemies[idx] = copy;
    copiedEnemies.set(instanceId, copy);
    return copy;
  };

  if (spawns.length > 0) {
    const badPhase = checkPlayPhase(next, ['wave']);
    if (badPhase) return badPhase;
    if (!next.spawnPlan) return err(RTS_ERR.NO_ACTIVE_WAVE, 'no spawn plan is active');
    const planById = new Map<string, SpawnPlanEntry>();
    for (const entry of next.spawnPlan) planById.set(entry.instanceId, entry);
    const towerCells = towerCellsOf(next);
    for (const instanceId of spawns) {
      const entry = planById.get(instanceId);
      if (!entry) {
        return err(RTS_ERR.SPAWN_NOT_PLANNED, `instance '${instanceId}' is not in the active spawn plan`);
      }
      if (enemyIndexById.has(instanceId)) {
        return err(RTS_ERR.SPAWN_DUPLICATE, `instance '${instanceId}' has already spawned`);
      }
      if (args.step < entry.atStep) {
        return err(RTS_ERR.SPAWN_TOO_EARLY, `instance '${instanceId}' is planned at step ${entry.atStep}, got ${args.step}`);
      }
      const def = enemyDefOf(db, entry.enemyDefId);
      if (!def) return err(RTS_ERR.UNKNOWN_ENEMY_DEF, `unknown enemy def '${entry.enemyDefId}'`);
      const spawnCell = db.map.spawnCells[entry.spawnIndex]!;
      const route = findPathToBase(db, spawnCell, towerCells);
      if (!route.ok) {
        return err(RTS_ERR.NO_PATH, `spawn cell ${spawnCell} cannot reach any base cell`);
      }
      const enemy: EnemyInstance = {
        instanceId: entry.instanceId,
        defId: def.id,
        hp: def.hp,
        maxHp: def.hp,
        state: 'alive',
        waveIndex: next.waveIndex,
        spawnIndex: entry.spawnIndex,
        spawnCell,
        spawnStep: args.step,
        path: route.cells,
        pathVersion: next.pathVersion,
        pathIndex: 0,
        pathProgress: 0,
        cell: spawnCell,
      };
      if (next.enemies === state.enemies) next.enemies = [...state.enemies];
      enemyIndexById.set(instanceId, next.enemies.length);
      next.enemies.push(enemy);
      copiedEnemies.set(instanceId, enemy);
      next.spawnPlanExecuted += 1;
      events.push({ kind: 'enemy-spawned', step: args.step, instanceId, cell: spawnCell });
      spawned.push(instanceId);
    }
  }

  if (progresses.length > 0) {
    // Scalar validity of the first write precedes the phase gate,
    // mirroring updateEnemyProgress's check order.
    const first = progresses[0]!;
    if (!isFiniteNumber(first.pathProgress) || first.pathProgress < 0) {
      return err(RTS_ERR.PROGRESS_OUT_OF_RANGE, `pathProgress must be finite and >= 0, got ${first.pathProgress}`);
    }
    const badPhase = checkPlayPhase(next, ['wave']);
    if (badPhase) return badPhase;
    let towerCells: Set<number> | null = null;
    for (const p of progresses) {
      if (!isFiniteNumber(p.pathProgress) || p.pathProgress < 0) {
        return err(RTS_ERR.PROGRESS_OUT_OF_RANGE, `pathProgress must be finite and >= 0, got ${p.pathProgress}`);
      }
      const current = readEnemy(p.instanceId);
      if (!current) return err(RTS_ERR.ENEMY_NOT_FOUND, `unknown enemy instance '${p.instanceId}'`);
      if (current.state !== 'alive') {
        return err(RTS_ERR.ENEMY_TERMINAL, `enemy '${p.instanceId}' is already ${current.state}`);
      }
      let path = current.path;
      let repathed = false;
      if (current.pathVersion !== next.pathVersion) {
        towerCells ??= towerCellsOf(next);
        const route = findPathToBase(db, current.cell, towerCells);
        if (!route.ok) {
          return err(RTS_ERR.NO_PATH, `enemy '${p.instanceId}' at cell ${current.cell} cannot reach any base cell`);
        }
        path = route.cells;
        repathed = true;
      } else if (p.pathProgress < current.pathProgress) {
        return err(RTS_ERR.PROGRESS_REGRESSION,
          `pathProgress ${p.pathProgress} precedes current progress ${current.pathProgress}`);
      }
      const maxProgress = path.length - 1;
      if (p.pathProgress > maxProgress) {
        return err(RTS_ERR.PROGRESS_OUT_OF_RANGE,
          `pathProgress ${p.pathProgress} exceeds route length ${maxProgress}`);
      }
      const moved = mutableEnemy(p.instanceId);
      if (repathed) {
        moved.path = path;
        moved.pathVersion = next.pathVersion;
      }
      moved.pathProgress = p.pathProgress;
      moved.pathIndex = Math.min(Math.floor(p.pathProgress), maxProgress);
      moved.cell = path[moved.pathIndex]!;
      events.push({ kind: 'enemy-progress', step: args.step, instanceId: p.instanceId, cell: moved.cell });
    }
  }

  if (damages.length > 0) {
    const first = damages[0]!;
    if (!isFiniteNumber(first.damage) || first.damage <= 0) {
      return err(RTS_ERR.INVALID_DAMAGE, `damage must be finite and > 0, got ${first.damage}`);
    }
    const badPhase = checkPlayPhase(next, ['wave']);
    if (badPhase) return badPhase;
    for (const d of damages) {
      if (!isFiniteNumber(d.damage) || d.damage <= 0) {
        return err(RTS_ERR.INVALID_DAMAGE, `damage must be finite and > 0, got ${d.damage}`);
      }
      const current = readEnemy(d.instanceId);
      if (!current) return err(RTS_ERR.ENEMY_NOT_FOUND, `unknown enemy instance '${d.instanceId}'`);
      if (current.state !== 'alive') {
        return err(RTS_ERR.ENEMY_TERMINAL, `enemy '${d.instanceId}' is already ${current.state}`);
      }
      const hurt = mutableEnemy(d.instanceId);
      hurt.hp = Math.max(0, hurt.hp - d.damage);
      events.push({
        kind: 'enemy-damaged', step: args.step, instanceId: d.instanceId,
        lethal: hurt.hp <= 0, hpAfter: hurt.hp,
      });
    }
  }

  if (cooldowns.length > 0) {
    const first = cooldowns[0]!;
    if (!isInt(first.cooldownSteps) || first.cooldownSteps < 0) {
      return err(RTS_ERR.INVALID_ARGUMENT, `cooldownSteps must be a non-negative integer, got ${first.cooldownSteps}`);
    }
    const badPhase = checkPlayPhase(next, ['build', 'wave']);
    if (badPhase) return badPhase;
    const towerIndexById = new Map<string, number>();
    state.towers.forEach((t, i) => towerIndexById.set(t.instanceId, i));
    const copiedTowers = new Map<string, TowerInstance>();
    for (const c of cooldowns) {
      if (!isInt(c.cooldownSteps) || c.cooldownSteps < 0) {
        return err(RTS_ERR.INVALID_ARGUMENT, `cooldownSteps must be a non-negative integer, got ${c.cooldownSteps}`);
      }
      const idx = towerIndexById.get(c.instanceId);
      if (idx === undefined) return err(RTS_ERR.TOWER_NOT_FOUND, `unknown tower instance '${c.instanceId}'`);
      let tower = copiedTowers.get(c.instanceId);
      if (!tower) {
        if (next.towers === state.towers) next.towers = [...state.towers];
        tower = { ...state.towers[idx]! };
        next.towers[idx] = tower;
        copiedTowers.set(c.instanceId, tower);
      }
      tower.cooldownSteps = c.cooldownSteps;
    }
  }

  if (next.phase === 'paused' && args.step !== state.step) {
    return err(RTS_ERR.MATCH_PAUSED, `clock is frozen at step ${state.step} while paused`);
  }
  if ((next.phase === 'won' || next.phase === 'lost') && args.step !== state.step) {
    return err(RTS_ERR.MATCH_FINISHED, `match is finished (phase ${next.phase})`);
  }
  const advanced = args.step !== next.step;
  next.step = args.step;
  if (advanced) events.push({ kind: 'clock-advanced', step: args.step });
  return ok(next, events, { spawned });
}

// ---- RtsMatch scene component (U2) ---------------------------------------------------------------
//
// Scene storage follows the racing pattern's discipline (single
// authority, deep validation on load, command-layer dry-run
// validation) with the RTS-specific carrier the G8 task names:
// the RtsMatch component on one anchor entity carries the
// database and the authoritative match state. Exactly one
// RtsMatch component may exist per scene; a second one is a
// forged/ambiguous scene and is refused by name. Unknown fields
// on the component are preserved verbatim across writes.

export interface RtsMatchComponentData {
  database: RtsDatabase | null;
  match: RtsMatchState | null;
  enabled: boolean;
  [key: string]: unknown;
}

export interface RtsAnchor {
  entityId: string;
  component: RtsMatchComponentData;
}

type SceneLike = {
  entities: Record<string, { id: string; components: Record<string, Record<string, unknown>> }>;
};

/** Every entity carrying an RtsMatch component, sorted by entity id. */
export function rtsAnchorsOfScene(scene: SceneLike): RtsAnchor[] {
  const anchors: RtsAnchor[] = [];
  for (const e of Object.values(scene.entities)) {
    const comp = e.components['RtsMatch'];
    if (!comp) continue;
    anchors.push({ entityId: e.id, component: comp as unknown as RtsMatchComponentData });
  }
  anchors.sort((a, b) => (a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0));
  return anchors;
}

/**
 * The scene's single RtsMatch anchor, or null when the scene has
 * none. Throws RtsError(RTS_DUPLICATE_MATCH) when more than one
 * anchor exists (ambiguous authority is never guessed).
 */
export function rtsAnchorOfScene(scene: SceneLike): RtsAnchor | null {
  const anchors = rtsAnchorsOfScene(scene);
  if (anchors.length === 0) return null;
  if (anchors.length > 1) {
    throw new RtsError(RTS_ERR.DUPLICATE_MATCH,
      `scene carries ${anchors.length} RtsMatch components (${anchors.map((a) => a.entityId).join(', ')}); exactly one match authority is allowed`);
  }
  return anchors[0]!;
}

/**
 * Deep-validate one RtsMatch component payload: shape, database
 * (validateRtsDatabase) and match state (validateRtsMatchState)
 * are all checked with their named codes. A fresh anchor
 * (database null, match null) is valid; a match without a
 * database is not.
 */
export function validateRtsMatchComponent(raw: unknown): RtsValidationIssue[] {
  if (!isRecord(raw)) return [issue(RTS_ERR.INVALID_STATE, 'RtsMatch component must be an object')];
  const issues: RtsValidationIssue[] = [];
  if (raw['enabled'] !== undefined && typeof raw['enabled'] !== 'boolean') {
    issues.push(issue(RTS_ERR.INVALID_STATE, 'RtsMatch.enabled must be a boolean'));
  }
  const database = raw['database'] ?? null;
  const match = raw['match'] ?? null;
  if (database !== null) issues.push(...validateRtsDatabase(database));
  if (match !== null) {
    if (database === null) {
      issues.push(issue(RTS_ERR.DATABASE_MISMATCH, 'RtsMatch carries a match state without a database'));
    } else if (validateRtsDatabase(database).length === 0) {
      issues.push(...validateRtsMatchState(match as RtsMatchState, database as RtsDatabase));
    }
  }
  return issues;
}

/**
 * Write database + match into an anchor entity's RtsMatch
 * component (unknown component fields preserved). The entity
 * must already exist; anchor creation is the command layer's
 * job (it owns entity creation + footprints). Ownership: the
 * passed database/match are adopted by reference, not cloned —
 * callers pass freshly produced core states (every core op
 * returns a new state) into an executor draft they already own,
 * so an extra deep clone would only duplicate the draft clone
 * the executor made (measured ~12ms/step at 300 enemies).
 * Callers must not retain or mutate the passed objects after
 * the write.
 */
export function writeRtsMatch(
  scene: SceneLike, entityId: string, database: RtsDatabase | null, match: RtsMatchState | null,
): void {
  const entity = scene.entities[entityId];
  if (!entity) throw new RtsError(RTS_ERR.NOT_INITIALIZED, `RtsMatch anchor entity '${entityId}' does not exist`);
  const prev = (entity.components['RtsMatch'] ?? {}) as Record<string, unknown>;
  entity.components['RtsMatch'] = {
    ...prev,
    database,
    match,
    enabled: prev['enabled'] !== false,
  } as Record<string, unknown>;
}
