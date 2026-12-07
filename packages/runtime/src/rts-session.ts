// G8 RTS / tower-defense session (2.3.0 U2): the authoritative
// match state lives in the session's in-process M0 executor (the
// scene's RtsMatch anchor component), exactly like the racing
// session. The session simulates in fixed 1/60 steps and writes
// every authoritative change through M0 commands:
//
// - Per-step simulation writes (spawn registration, enemy
//   progress, projectile-hit damage, tower cooldowns, clock)
//   travel as ONE rts.sessionStep batch per fixed step.
// - Lifecycle settlements are their own commands:
//   rts.enemyKilled / rts.enemyLeaked / rts.waveCleared.
// - Player inputs (build/sell/upgrade/startWave/pause/resume/
//   settleMatch) are M0 commands recorded in the input log with
//   the stepOnce call index + core step, so replay reproduces
//   the terminal matchHash exactly.
//
// Enemy AI intent isolation: enemies only ever advance along
// their core-computed route toward the base (intent
// 'advance-to-base'); tower targeting follows the core rule
// (in-range enemy with maximum path progress, tie-break by
// instance sequence — selectTowerTarget). The session never
// writes gold, settlements or lifecycles directly: it proposes
// movement/damage through the core ops and settles outcomes
// through M0 commands, recording every rejection.
//
// Movement model (deterministic, instanceSeq order):
// - Each alive enemy advances pathProgress by its def speed,
//   subject to longitudinal separation: an enemy may not close
//   to within MIN_GAP of a priority/ahead neighbor inside
//   SEP_RADIUS (spatial buckets by cell), so queues form behind
//   slower enemies instead of stacking.
// - Lateral separation steering maintains a bounded render
//   offset per enemy (pairwise pushes inside SEP_RADIUS,
//   processed in instanceSeq order, magnitude capped). The
//   offset affects only the view position, never core progress
//   or targeting, so targeting stays bit-identical to the core
//   rule.
// - Stuck detection: progress delta < 1e-6 for STUCK_STEPS
//   consecutive steps triggers a deterministic unstuck window
//   (UNSTUCK_STEPS steps ignoring separation) with stuck /
//   unstuck events.
// - Tower changes bump core pathVersion; the next movement
//   phase re-paths each affected enemy from its current cell
//   (core findPathToBase) and maps its progress onto the new
//   route. If no route exists (the build rule normally forbids
//   this), the enemy stops and a named noPath event is recorded
//   — it never crosses an obstacle.
//
// Snapshot/restore: the snapshot carries the core database +
// match state (with matchHash) plus full session state (step
// counters, separation offsets, stuck counters, projectile
// queue, input log, events, rejections) under a SHA-256 hash of
// the canonical payload. Restore verifies the hash and the
// matchHash, deep-validates the rebuilt scene
// (validateSceneData re-runs the RTS deep validation), and only
// then swaps the executor — a tampered snapshot is refused by
// name with live state untouched. A restored run continues
// bit-identically to an uninterrupted run (verified by
// test/rts-session.test.ts).
import {
  CommandExecutor, builtinRegistry, validateSceneData,
  canonicalStringify, sha256Hex, applyDelta,
  rtsAnchorOfScene, hashRtsMatch, validateRtsMatchState,
  enemyPosition, enemyDefOf, towerDefOf, towerStatsAtLevel, findPathToBase,
  rtsCellCoords, selectTowerTarget,
  RTS_ERR,
  type RtsDatabase, type RtsMatchState, type EnemyInstance, type SceneData,
  type RtsSessionStepArgs, type PersistenceAdapter, type WalRecord,
} from '@aether/engine-core';

/**
 * In-process WAL persistence for the session executor. Mirrors
 * MemoryPersistence semantics (append + load-by-delta-replay)
 * but stores committed records by reference instead of
 * deep-cloning each one: at the 300-enemy scale a record's
 * delta+inverse carry the full enemies array, and cloning every
 * record measured ~16ms/step. Records are immutable after the
 * executor commits them (it only reads them back), so reference
 * storage is safe; load() still returns deep clones on the rare
 * recovery path.
 */
export class RtsSessionPersistence implements PersistenceAdapter {
  readonly records: WalRecord[] = [];
  readonly recordTimestamps: (number | null)[] = [];
  private initialScene: SceneData;

  constructor(initialScene: SceneData) {
    this.initialScene = structuredClone(initialScene);
  }

  async append(record: WalRecord): Promise<void> {
    this.records.push(record);
    this.recordTimestamps.push(Date.now());
  }

  async load(): Promise<{ state: SceneData; revision: number; records: WalRecord[]; recordTimestamps: (number | null)[] } | null> {
    if (this.records.length === 0) return null;
    let state = structuredClone(this.initialScene);
    let revision = 0;
    for (const rec of this.records) {
      if (rec.kind === 'commit' || rec.kind === 'transaction') {
        state = applyDelta(state, rec.delta);
        revision = rec.revision;
      }
    }
    return { state, revision, records: structuredClone(this.records), recordTimestamps: [...this.recordTimestamps] };
  }
}

export const RTS_FIXED_DT = 1 / 60;
/** Separation interaction radius in cell units. */
export const RTS_SEP_RADIUS = 0.6;
/** Minimum longitudinal gap kept behind a priority neighbor. */
export const RTS_MIN_GAP = 0.45;
/** Consecutive near-zero-progress steps that count as stuck. */
export const RTS_STUCK_STEPS = 90;
/** Steps of separation-free movement granted to a stuck enemy. */
export const RTS_UNSTUCK_STEPS = 30;
/** Progress delta below this counts as "no progress". */
export const RTS_STUCK_EPSILON = 1e-6;
/** Lateral separation offset magnitude cap (cell units). */
export const RTS_MAX_OFFSET = 0.3;

export const RTS_SESSION_ERR = {
  SNAPSHOT_TAMPERED: 'RTS_SNAPSHOT_TAMPERED',
  SNAPSHOT_INVALID: 'RTS_SNAPSHOT_INVALID',
} as const;

/** AI intent isolation statement surfaced in the view model. */
export const RTS_AI_ISOLATION =
  'enemy AI only advances along its core route to the base; tower targeting follows the core rule (max path progress, instanceSeq tie-break); the session never writes gold or lifecycles except through M0 settlement commands';

export interface RtsRejection {
  step: number;
  command: string;
  code: string;
  message: string;
  instanceId?: string;
}

export type RtsSessionEventKind =
  | 'waveStarted' | 'enemySpawned' | 'towerFired' | 'enemyKilled' | 'enemyLeaked'
  | 'waveCleared' | 'matchWon' | 'matchLost' | 'paused' | 'resumed'
  | 'towerBuilt' | 'towerSold' | 'towerUpgraded' | 'stuck' | 'unstuck'
  | 'noPath' | 'repathed' | 'commandRejected' | 'settled';

export interface RtsSessionEvent {
  step: number;
  kind: RtsSessionEventKind;
  instanceId?: string;
  towerId?: string;
  cell?: number;
  message?: string;
}

export interface RtsInputEntry {
  /** stepOnce call index this input precedes (replay key). */
  call: number;
  /** Core step at submission time. */
  step: number;
  type: string;
  params: Record<string, unknown>;
  /** Player-sequence number used to mint settlementIds. */
  playerSeq: number;
}

export interface RtsInputLog {
  totalCalls: number;
  entries: RtsInputEntry[];
}

export interface RtsProjectile {
  towerId: string;
  targetId: string;
  damage: number;
  fireStep: number;
  hitStep: number;
}

export interface RtsSnapshot {
  version: 1;
  entityId: string;
  database: RtsDatabase;
  match: RtsMatchState;
  matchHash: string;
  session: {
    callCount: number;
    playerSeq: number;
    cmdSeq: number;
    offsets: Record<string, { x: number; y: number }>;
    stuckCounts: Record<string, number>;
    unstuckTimers: Record<string, number>;
    projectiles: RtsProjectile[];
    noPathSeen: string[];
    inputLog: RtsInputLog;
    events: RtsSessionEvent[];
    rejections: RtsRejection[];
  };
  /** SHA-256 of the canonical payload (everything above). */
  hash: string;
}

export interface RtsCommandOutcome {
  ok: boolean;
  code?: string;
  message?: string;
}

export interface RtsStepReport {
  step: number;
  stepMs: number;
  spawned: string[];
  kills: string[];
  leaks: string[];
  waveCleared: boolean;
  phase: RtsMatchState['phase'];
}

export interface RtsView {
  phase: RtsMatchState['phase'];
  gold: number;
  baseHp: number;
  waveIndex: number;
  totalWaves: number;
  step: number;
  pathVersion: number;
  matchHash: string;
  map: { width: number; height: number; blockedCells: number[]; spawnCells: number[]; baseCells: number[] };
  /** Current spawn->base routes (per spawn cell) with towers standing. */
  paths: Array<{ spawnCell: number; cells: number[] }>;
  towers: Array<{
    instanceId: string; defId: string; cell: number; x: number; y: number;
    level: number; cooldownSteps: number; range: number;
  }>;
  enemies: Array<{
    instanceId: string; defId: string; hp: number; maxHp: number;
    cell: number; x: number; y: number; pathProgress: number;
    state: EnemyInstance['state']; intent: 'advance-to-base';
  }>;
  projectiles: RtsProjectile[];
  events: RtsSessionEvent[];
  aiIsolation: string;
}

export function isRtsScene(scene: SceneData): boolean {
  try {
    const anchor = rtsAnchorOfScene(scene);
    return !!anchor && anchor.component.enabled !== false
      && !!anchor.component.database && !!anchor.component.match;
  } catch {
    return false;
  }
}

function instanceSeqOf(instanceId: string): number {
  const m = /^(?:tower|enemy)-(\d+)$/.exec(instanceId);
  return m ? Number(m[1]) : 0;
}

function bySeq<T extends { instanceId: string }>(a: T, b: T): number {
  return instanceSeqOf(a.instanceId) - instanceSeqOf(b.instanceId);
}

/** Spatial buckets: cell -> alive enemies standing on it. */
function bucketize(enemies: EnemyInstance[]): Map<number, EnemyInstance[]> {
  const buckets = new Map<number, EnemyInstance[]>();
  for (const e of enemies) {
    if (e.state !== 'alive') continue;
    const list = buckets.get(e.cell) ?? [];
    list.push(e);
    buckets.set(e.cell, list);
  }
  return buckets;
}

/**
 * Bucketed tower targeting: candidates come from the spatial
 * buckets covering the tower's range disc, then the core rule
 * decides (max pathProgress, instanceSeq tie-break, Euclidean
 * range on core enemyPosition). The result is identical to
 * selectTowerTarget; buckets only prune the candidate set.
 */
export function selectTowerTargetBucketed(
  db: RtsDatabase, match: RtsMatchState, towerInstanceId: string,
  buckets?: Map<number, EnemyInstance[]>,
): string | null {
  const tower = match.towers.find((t) => t.instanceId === towerInstanceId);
  if (!tower) return null;
  const def = towerDefOf(db, tower.defId);
  if (!def) return null;
  const stats = towerStatsAtLevel(def, tower.level);
  const origin = rtsCellCoords(db.map, tower.cell);
  const grid = buckets ?? bucketize(match.enemies);
  const reach = Math.ceil(stats.range) + 1;
  let best: EnemyInstance | null = null;
  for (let cy = origin.y - reach; cy <= origin.y + reach; cy++) {
    if (cy < 0 || cy >= db.map.height) continue;
    for (let cx = origin.x - reach; cx <= origin.x + reach; cx++) {
      if (cx < 0 || cx >= db.map.width) continue;
      const cellEnemies = grid.get(cy * db.map.width + cx);
      if (!cellEnemies) continue;
      for (const enemy of cellEnemies) {
        const pos = enemyPosition(db, enemy);
        const dist = Math.hypot(pos.x - origin.x, pos.y - origin.y);
        if (dist > stats.range + 1e-9) continue;
        if (!best ||
            enemy.pathProgress > best.pathProgress ||
            (enemy.pathProgress === best.pathProgress && instanceSeqOf(enemy.instanceId) < instanceSeqOf(best.instanceId))) {
          best = enemy;
        }
      }
    }
  }
  return best ? best.instanceId : null;
}

type SubmitOutcome = { ok: true } | { ok: false; code: string; message: string };

interface EnemySim {
  enemy: EnemyInstance;
  /** Effective route (re-pathed when pathVersion moved). */
  path: number[];
  /** Progress on the effective route before this step. */
  base: number;
  repathed: boolean;
  noPath: boolean;
}

export class RtsSession {
  private executor: CommandExecutor;
  private scene: SceneData;
  private db: RtsDatabase;
  readonly entityId: string;
  private cmdSeq = 0;
  private playerSeq = 0;
  private callCount = 0;
  private offsets = new Map<string, { x: number; y: number }>();
  private stuckCounts = new Map<string, number>();
  private unstuckTimers = new Map<string, number>();
  private projectiles: RtsProjectile[] = [];
  private noPathSeen = new Set<string>();
  private inputEntries: RtsInputEntry[] = [];
  private eventCursor = 0;
  readonly events: RtsSessionEvent[] = [];
  readonly rejections: RtsRejection[] = [];
  /** Wall time of the most recent stepOnce (perf probe). */
  lastStepMs = 0;
  readonly stepMsHistory: number[] = [];

  constructor(scene: SceneData) {
    this.scene = structuredClone(scene);
    let anchor;
    try {
      anchor = rtsAnchorOfScene(this.scene);
    } catch (err) {
      throw new Error((err as Error).message);
    }
    if (!anchor || !anchor.component.database || !anchor.component.match) {
      throw new Error(`${RTS_ERR.NOT_INITIALIZED}: RtsSession requires a scene with an RtsMatch component carrying database + match (run rts.setDatabase first)`);
    }
    this.entityId = anchor.entityId;
    this.db = anchor.component.database;
    const execScene = structuredClone(this.scene);
    this.executor = new CommandExecutor({
      initialScene: execScene, registry: builtinRegistry(), persistence: new RtsSessionPersistence(execScene),
      initialGrants: { player: ['scene.edit'] },
    });
  }

  // ---- accessors --------------------------------------------------------------

  private execState(): SceneData { return this.executor.getState(); }

  // Match-state read cache keyed by executor revision (mirrors
  // RacingSession.race): every committed command bumps the
  // revision, so the cache can never serve stale state. The
  // returned object is READ-ONLY for callers.
  private matchCacheRevision = -1;
  private matchCache: RtsMatchState | null = null;

  match(): RtsMatchState {
    const revision = this.executor.currentRevision;
    if (revision !== this.matchCacheRevision) {
      // execState() already returns a fresh deep clone owned by
      // this call, so the cached match needs no second clone.
      const anchor = rtsAnchorOfScene(this.execState());
      this.matchCache = anchor?.component.match ?? null;
      this.matchCacheRevision = revision;
    }
    if (!this.matchCache) throw new Error(`${RTS_ERR.NO_MATCH}: session executor lost its RtsMatch match state`);
    return this.matchCache;
  }

  get database(): RtsDatabase { return this.db; }
  get stepCount(): number { return this.match().step; }
  get phase(): RtsMatchState['phase'] { return this.match().phase; }
  get revision(): number { return this.executor.currentRevision; }
  get calls(): number { return this.callCount; }
  get inputLog(): RtsInputLog {
    return { totalCalls: this.callCount, entries: structuredClone(this.inputEntries) };
  }

  matchHashNow(): string { return hashRtsMatch(this.match()); }

  drainEvents(): RtsSessionEvent[] {
    const out = this.events.slice(this.eventCursor);
    this.eventCursor = this.events.length;
    return out;
  }

  // ---- M0 submission ------------------------------------------------------------

  private async submitRts(type: string, params: Record<string, unknown>): Promise<SubmitOutcome> {
    const r = await this.executor.submit({
      commandId: `rts-${++this.cmdSeq}`,
      actor: 'player',
      baseRevision: this.executor.currentRevision,
      type,
      params: { entityId: this.entityId, ...params },
    });
    if (r.status === 'rejected') {
      const m = /^([A-Z][A-Z0-9_]+):/.exec(r.message);
      return { ok: false, code: m?.[1] ?? r.code, message: r.message };
    }
    return { ok: true };
  }

  private recordRejection(command: string, outcome: { code: string; message: string }, instanceId?: string): void {
    this.rejections.push({
      step: this.stepCount, command, code: outcome.code, message: outcome.message,
      ...(instanceId ? { instanceId } : {}),
    });
    this.events.push({
      step: this.stepCount, kind: 'commandRejected', ...(instanceId ? { instanceId } : {}),
      message: outcome.message,
    });
  }

  // ---- player inputs (recorded M0 commands) --------------------------------------

  private async playerCommand(type: string, params: Record<string, unknown>): Promise<RtsCommandOutcome> {
    const entry: RtsInputEntry = {
      call: this.callCount,
      step: this.stepCount,
      type,
      params: structuredClone(params),
      playerSeq: this.playerSeq,
    };
    this.inputEntries.push(entry);
    const outcome = await this.submitRts(type, params);
    if (!outcome.ok) {
      this.recordRejection(type, outcome, typeof params['instanceId'] === 'string' ? params['instanceId'] : undefined);
      return { ok: false, code: outcome.code, message: outcome.message };
    }
    return { ok: true };
  }

  async buildTower(defId: string, cell: number, settlementId?: string): Promise<RtsCommandOutcome> {
    const sid = settlementId ?? `player-build-${++this.playerSeq}`;
    const r = await this.playerCommand('rts.buildTower', {
      defId, cell, settlementId: sid, step: this.stepCount,
    });
    if (r.ok) this.events.push({ step: this.stepCount, kind: 'towerBuilt', cell });
    return r;
  }

  async sellTower(instanceId: string, settlementId?: string): Promise<RtsCommandOutcome> {
    const sid = settlementId ?? `player-sell-${++this.playerSeq}`;
    const r = await this.playerCommand('rts.sellTower', {
      instanceId, settlementId: sid, step: this.stepCount,
    });
    if (r.ok) this.events.push({ step: this.stepCount, kind: 'towerSold', towerId: instanceId });
    return r;
  }

  async upgradeTower(instanceId: string, settlementId?: string): Promise<RtsCommandOutcome> {
    const sid = settlementId ?? `player-upgrade-${++this.playerSeq}`;
    const r = await this.playerCommand('rts.upgradeTower', {
      instanceId, settlementId: sid, step: this.stepCount,
    });
    if (r.ok) this.events.push({ step: this.stepCount, kind: 'towerUpgraded', towerId: instanceId });
    return r;
  }

  async startWave(): Promise<RtsCommandOutcome> {
    const r = await this.playerCommand('rts.startWave', { step: this.stepCount });
    if (r.ok) this.events.push({ step: this.stepCount, kind: 'waveStarted', message: `wave ${this.match().waveIndex}` });
    return r;
  }

  async pause(): Promise<RtsCommandOutcome> {
    const r = await this.playerCommand('rts.pause', { step: this.stepCount });
    if (r.ok) this.events.push({ step: this.stepCount, kind: 'paused' });
    return r;
  }

  async resume(): Promise<RtsCommandOutcome> {
    const r = await this.playerCommand('rts.resume', { step: this.stepCount });
    if (r.ok) this.events.push({ step: this.stepCount, kind: 'resumed' });
    return r;
  }

  async settleMatch(): Promise<RtsCommandOutcome> {
    const r = await this.playerCommand('rts.settleMatch', { step: this.stepCount });
    if (r.ok) this.events.push({ step: this.stepCount, kind: 'settled' });
    return r;
  }

  // ---- fixed step -----------------------------------------------------------------

  /**
   * One fixed step (1/60): a single rts.sessionStep batch
   * (spawns, separation-steered progress, projectile-hit damage,
   * tower cooldowns, clock), then lifecycle settlements (kills,
   * leaks, wave clear) as M0 commands. Combat decisions are
   * computed against the session's post-movement enemy view,
   * which is exactly the state the batch's movement writes
   * produce (same routes, same progress mapping), so targeting
   * and hit outcomes are identical to a two-batch step at half
   * the pipeline cost. Paused/finished matches freeze (the call
   * is still counted for replay). Returns a step report
   * including the measured step time (perf probe).
   */
  async stepOnce(): Promise<RtsStepReport> {
    const t0 = performance.now();
    this.callCount++;
    const m0 = this.match();
    const report: RtsStepReport = {
      step: m0.step, stepMs: 0, spawned: [], kills: [], leaks: [],
      waveCleared: false, phase: m0.phase,
    };
    if (m0.phase === 'paused' || m0.phase === 'won' || m0.phase === 'lost') {
      report.stepMs = performance.now() - t0;
      this.lastStepMs = report.stepMs;
      this.stepMsHistory.push(report.stepMs);
      return report;
    }
    const step = m0.step + 1;
    report.step = step;

    // ---- movement + combat computation (one batch) ------------------------------
    const sims = this.prepareEnemySims(m0);
    const spawns = this.dueSpawns(m0, step);
    const { progresses, newProgress, nextOffsets, nextStuck, nextUnstuck, moveEvents } =
      this.computeMovement(m0, sims, step);
    const combat = m0.phase === 'wave'
      ? this.computeCombat(m0, sims, newProgress, spawns, step)
      : { damages: [] as Array<{ instanceId: string; damage: number }>, cooldowns: [] as Array<{ instanceId: string; cooldownSteps: number }>, fired: [] as RtsProjectile[] };
    if (m0.phase !== 'wave') {
      for (const tower of [...m0.towers].sort(bySeq)) {
        if (tower.cooldownSteps > 0) {
          combat.cooldowns.push({ instanceId: tower.instanceId, cooldownSteps: tower.cooldownSteps - 1 });
        }
      }
    }
    const batchArgs: RtsSessionStepArgs = {
      step, spawns, progresses, damages: combat.damages, cooldowns: combat.cooldowns,
    };
    const batchOutcome = await this.submitRts('rts.sessionStep', { ...batchArgs });
    if (!batchOutcome.ok) {
      // Nothing committed: session sim state stays at the pre-step
      // values and due projectiles are retained, so the next call
      // recomputes the identical step.
      this.recordRejection('rts.sessionStep', batchOutcome);
      report.phase = this.phase;
      report.stepMs = performance.now() - t0;
      this.lastStepMs = report.stepMs;
      this.stepMsHistory.push(report.stepMs);
      return report;
    }
    // Batch landed: commit session-side sim state.
    this.offsets = nextOffsets;
    this.stuckCounts = nextStuck;
    this.unstuckTimers = nextUnstuck;
    this.events.push(...moveEvents);
    report.spawned = spawns;
    for (const id of spawns) {
      this.events.push({ step, kind: 'enemySpawned', instanceId: id });
      this.offsets.set(id, { x: 0, y: 0 });
      this.stuckCounts.set(id, 0);
      this.unstuckTimers.set(id, 0);
    }
    this.projectiles = [...this.projectiles.filter((p) => p.hitStep > step), ...combat.fired];
    for (const p of combat.fired) {
      this.events.push({ step, kind: 'towerFired', towerId: p.towerId, instanceId: p.targetId });
    }

    // ---- settlement phase ---------------------------------------------------------
    const m2 = this.match();
    if (m2.phase === 'wave') {
      const kills = m2.enemies.filter((e) => e.state === 'alive' && e.hp <= 0).sort(bySeq);
      for (const enemy of kills) {
        if (this.phase !== 'wave') break;
        const outcome = await this.submitRts('rts.enemyKilled', {
          instanceId: enemy.instanceId,
          settlementId: `rts-kill-${enemy.instanceId}`,
          step,
        });
        if (!outcome.ok) {
          this.recordRejection('rts.enemyKilled', outcome, enemy.instanceId);
        } else {
          report.kills.push(enemy.instanceId);
          this.events.push({ step, kind: 'enemyKilled', instanceId: enemy.instanceId });
          this.forgetEnemySim(enemy.instanceId);
        }
      }
      const m3 = this.match();
      const leaks = m3.enemies
        .filter((e) => e.state === 'alive' && e.hp > 0 && e.pathProgress >= e.path.length - 1 - 1e-9)
        .sort(bySeq);
      for (const enemy of leaks) {
        if (this.phase !== 'wave') break;
        const outcome = await this.submitRts('rts.enemyLeaked', {
          instanceId: enemy.instanceId,
          settlementId: `rts-leak-${enemy.instanceId}`,
          step,
        });
        if (!outcome.ok) {
          this.recordRejection('rts.enemyLeaked', outcome, enemy.instanceId);
        } else {
          report.leaks.push(enemy.instanceId);
          this.events.push({ step, kind: 'enemyLeaked', instanceId: enemy.instanceId });
          this.forgetEnemySim(enemy.instanceId);
          const phaseNow: RtsMatchState['phase'] = this.match().phase;
          if (phaseNow === 'lost') this.events.push({ step, kind: 'matchLost' });
        }
      }
      const m4 = this.match();
      if (m4.phase === 'wave' && m4.spawnPlan &&
          m4.spawnPlanExecuted >= m4.spawnPlan.length &&
          !m4.enemies.some((e) => e.waveIndex === m4.waveIndex && e.state === 'alive')) {
        const outcome = await this.submitRts('rts.waveCleared', {
          settlementId: `rts-wave-clear-${m4.waveIndex}`,
          step,
        });
        if (!outcome.ok) {
          this.recordRejection('rts.waveCleared', outcome);
        } else {
          report.waveCleared = true;
          this.events.push({ step, kind: 'waveCleared', message: `wave ${m4.waveIndex}` });
          if (this.phase === 'won') this.events.push({ step, kind: 'matchWon' });
        }
      }
    }

    report.phase = this.phase;
    report.stepMs = performance.now() - t0;
    this.lastStepMs = report.stepMs;
    this.stepMsHistory.push(report.stepMs);
    return report;
  }

  private forgetEnemySim(instanceId: string): void {
    this.offsets.delete(instanceId);
    this.stuckCounts.delete(instanceId);
    this.unstuckTimers.delete(instanceId);
    this.projectiles = this.projectiles.filter((p) => p.targetId !== instanceId);
  }

  private dueSpawns(match: RtsMatchState, step: number): string[] {
    if (match.phase !== 'wave' || !match.spawnPlan) return [];
    const registered = new Set(match.enemies.map((e) => e.instanceId));
    return match.spawnPlan
      .filter((e) => e.atStep <= step && !registered.has(e.instanceId))
      .map((e) => e.instanceId);
  }

  /**
   * Resolve each alive enemy's effective route for this step:
   * enemies whose route predates the current pathVersion are
   * re-pathed from their current cell and their progress is
   * mapped onto the new route (intra-cell fraction preserved
   * when the next cell is unchanged, else restart at the cell).
   */
  private prepareEnemySims(match: RtsMatchState): EnemySim[] {
    const towerCells = new Set(match.towers.map((t) => t.cell));
    const sims: EnemySim[] = [];
    for (const enemy of match.enemies.filter((e) => e.state === 'alive').sort(bySeq)) {
      if (enemy.pathVersion === match.pathVersion) {
        sims.push({ enemy, path: enemy.path, base: enemy.pathProgress, repathed: false, noPath: false });
        continue;
      }
      const route = findPathToBase(this.db, enemy.cell, towerCells);
      if (!route.ok) {
        sims.push({ enemy, path: enemy.path, base: enemy.pathProgress, repathed: false, noPath: true });
        continue;
      }
      const frac = enemy.pathProgress - Math.floor(enemy.pathProgress);
      const oldNext = enemy.path[Math.min(enemy.pathIndex + 1, enemy.path.length - 1)];
      const sameNext = route.cells.length > 1 && route.cells[1] === oldNext;
      const base = Math.min(sameNext ? frac : 0, route.cells.length - 1);
      sims.push({ enemy, path: route.cells, base, repathed: true, noPath: false });
    }
    return sims;
  }

  private simPosition(sim: EnemySim, progress: number): { x: number; y: number } {
    const path = sim.path;
    const i = Math.min(Math.floor(progress), path.length - 1);
    const from = rtsCellCoords(this.db.map, path[i]!);
    if (i >= path.length - 1) return from;
    const to = rtsCellCoords(this.db.map, path[i + 1]!);
    const frac = Math.min(1, Math.max(0, progress - i));
    return { x: from.x + (to.x - from.x) * frac, y: from.y + (to.y - from.y) * frac };
  }

  private computeMovement(
    match: RtsMatchState, sims: EnemySim[], step: number,
  ): {
    progresses: Array<{ instanceId: string; pathProgress: number }>;
    newProgress: Map<string, number>;
    nextOffsets: Map<string, { x: number; y: number }>;
    nextStuck: Map<string, number>;
    nextUnstuck: Map<string, number>;
    moveEvents: RtsSessionEvent[];
  } {
    const progresses: Array<{ instanceId: string; pathProgress: number }> = [];
    const nextOffsets = new Map<string, { x: number; y: number }>();
    const nextStuck = new Map<string, number>();
    const nextUnstuck = new Map<string, number>();
    const moveEvents: RtsSessionEvent[] = [];

    // Buckets by effective cell for neighbor lookup.
    const cellOf = (sim: EnemySim): number =>
      sim.path[Math.min(Math.floor(sim.base), sim.path.length - 1)]!;
    const buckets = new Map<number, EnemySim[]>();
    for (const sim of sims) {
      const cell = cellOf(sim);
      const list = buckets.get(cell) ?? [];
      list.push(sim);
      buckets.set(cell, list);
    }
    const neighborsOf = (sim: EnemySim): EnemySim[] => {
      const c = rtsCellCoords(this.db.map, cellOf(sim));
      const out: EnemySim[] = [];
      for (let cy = c.y - 1; cy <= c.y + 1; cy++) {
        if (cy < 0 || cy >= this.db.map.height) continue;
        for (let cx = c.x - 1; cx <= c.x + 1; cx++) {
          if (cx < 0 || cx >= this.db.map.width) continue;
          for (const other of buckets.get(cy * this.db.map.width + cx) ?? []) {
            if (other.enemy.instanceId !== sim.enemy.instanceId) out.push(other);
          }
        }
      }
      out.sort((a, b) => bySeq(a.enemy, b.enemy));
      return out;
    };

    const newProgress = new Map<string, number>();
    for (const sim of sims) {
      const id = sim.enemy.instanceId;
      const offset = this.offsets.get(id) ?? { x: 0, y: 0 };
      let unstuck = this.unstuckTimers.get(id) ?? 0;
      let stuck = this.stuckCounts.get(id) ?? 0;

      if (sim.noPath) {
        const key = `${id}@${match.pathVersion}`;
        if (!this.noPathSeen.has(key)) {
          this.noPathSeen.add(key);
          moveEvents.push({
            step, kind: 'noPath', instanceId: id,
            message: `${RTS_ERR.NO_PATH}: enemy '${id}' at cell ${sim.enemy.cell} has no route to the base; holding position`,
          });
        }
        nextOffsets.set(id, { x: offset.x * 0.9, y: offset.y * 0.9 });
        nextStuck.set(id, stuck);
        nextUnstuck.set(id, unstuck);
        newProgress.set(id, sim.base);
        continue;
      }
      if (sim.repathed) {
        moveEvents.push({ step, kind: 'repathed', instanceId: id, cell: sim.enemy.cell });
      }

      const def = enemyDefOf(this.db, sim.enemy.defId)!;
      const maxProgress = sim.path.length - 1;
      let advance = def.speed;
      const pos = this.simPosition(sim, sim.base);
      const renderPos = { x: pos.x + offset.x, y: pos.y + offset.y };

      if (unstuck === 0) {
        // One neighbor pass (seq order) drives both longitudinal
        // separation (priority/ahead neighbors cap the advance so
        // queues form instead of stacking) and lateral steering
        // (bounded pairwise pushes).
        let pushX = 0;
        let pushY = 0;
        for (const other of neighborsOf(sim)) {
          const otherId = other.enemy.instanceId;
          const otherProgress = newProgress.get(otherId) ?? other.base;
          const otherPos = this.simPosition(other, otherProgress);
          const otherOffset = nextOffsets.get(otherId) ?? this.offsets.get(otherId) ?? { x: 0, y: 0 };
          const dx = renderPos.x - (otherPos.x + otherOffset.x);
          const dy = renderPos.y - (otherPos.y + otherOffset.y);
          const dist = Math.hypot(dx, dy);
          if (dist >= RTS_SEP_RADIUS) continue;
          const priority = instanceSeqOf(otherId) < instanceSeqOf(id);
          const ahead = otherProgress > sim.base + 1e-9;
          if (priority || ahead) {
            const cap = Math.max(0, otherProgress - RTS_MIN_GAP - sim.base);
            if (cap < advance) advance = cap;
          }
          if (dist < 1e-9) {
            pushX += (instanceSeqOf(id) > instanceSeqOf(otherId) ? 1 : -1) * 0.02;
            pushY += ((instanceSeqOf(id) % 2) * 2 - 1) * 0.01;
          } else {
            const w = (1 - dist / RTS_SEP_RADIUS) * 0.05;
            pushX += (dx / dist) * w;
            pushY += (dy / dist) * w;
          }
        }
        let ox = offset.x * 0.9 + pushX;
        let oy = offset.y * 0.9 + pushY;
        const mag = Math.hypot(ox, oy);
        if (mag > RTS_MAX_OFFSET) {
          ox = (ox / mag) * RTS_MAX_OFFSET;
          oy = (oy / mag) * RTS_MAX_OFFSET;
        }
        nextOffsets.set(id, { x: ox, y: oy });
      } else {
        nextOffsets.set(id, { x: offset.x * 0.9, y: offset.y * 0.9 });
      }

      const target = Math.min(sim.base + advance, maxProgress);
      const delta = target - sim.base;
      newProgress.set(id, target);
      if (sim.repathed || delta > 0) {
        progresses.push({ instanceId: id, pathProgress: target });
      }

      // Stuck / unstuck bookkeeping.
      if (unstuck > 0) {
        unstuck -= 1;
        if (unstuck === 0) moveEvents.push({ step, kind: 'unstuck', instanceId: id });
        stuck = 0;
      } else if (delta < RTS_STUCK_EPSILON && target < maxProgress) {
        stuck += 1;
        if (stuck >= RTS_STUCK_STEPS) {
          stuck = 0;
          unstuck = RTS_UNSTUCK_STEPS;
          moveEvents.push({ step, kind: 'stuck', instanceId: id });
        }
      } else {
        stuck = 0;
      }
      nextStuck.set(id, stuck);
      nextUnstuck.set(id, unstuck);
    }
    return { progresses, newProgress, nextOffsets, nextStuck, nextUnstuck, moveEvents };
  }

  /**
   * Combat decisions against the post-movement enemy view: the
   * view applies this step's progress writes (and spawn
   * registrations) to the pre-step match exactly as the core
   * batch will, so bucketed targeting, projectile delays and
   * hit outcomes match a post-movement read of core state.
   * Cooldown finals merge the per-step tick with fire resets.
   */
  private computeCombat(
    match: RtsMatchState, sims: EnemySim[], newProgress: Map<string, number>,
    spawns: string[], step: number,
  ): {
    damages: Array<{ instanceId: string; damage: number }>;
    cooldowns: Array<{ instanceId: string; cooldownSteps: number }>;
    fired: RtsProjectile[];
  } {
    const views: EnemyInstance[] = [];
    for (const sim of sims) {
      const progress = newProgress.get(sim.enemy.instanceId) ?? sim.base;
      const pathIndex = Math.min(Math.floor(progress), sim.path.length - 1);
      views.push({
        ...sim.enemy,
        path: sim.path,
        pathVersion: match.pathVersion,
        pathProgress: progress,
        pathIndex,
        cell: sim.path[pathIndex]!,
      });
    }
    if (spawns.length > 0 && match.spawnPlan) {
      const towerCells = new Set(match.towers.map((t) => t.cell));
      const planById = new Map(match.spawnPlan.map((e) => [e.instanceId, e]));
      for (const id of spawns) {
        const entry = planById.get(id);
        if (!entry) continue;
        const def = enemyDefOf(this.db, entry.enemyDefId);
        if (!def) continue;
        const spawnCell = this.db.map.spawnCells[entry.spawnIndex]!;
        const route = findPathToBase(this.db, spawnCell, towerCells);
        if (!route.ok) continue;
        views.push({
          instanceId: id, defId: def.id, hp: def.hp, maxHp: def.hp, state: 'alive',
          waveIndex: match.waveIndex, spawnIndex: entry.spawnIndex, spawnCell,
          spawnStep: step, path: route.cells, pathVersion: match.pathVersion,
          pathIndex: 0, pathProgress: 0, cell: spawnCell,
        });
      }
    }
    const viewMatch: RtsMatchState = { ...match, enemies: views };
    const buckets = bucketize(views);
    const aliveIds = new Set(views.map((e) => e.instanceId));

    // Projectiles landing this step, in deterministic order.
    const damages: Array<{ instanceId: string; damage: number }> = [];
    const due = this.projectiles
      .filter((p) => p.hitStep <= step)
      .sort((a, b) => a.fireStep - b.fireStep || instanceSeqOf(a.towerId) - instanceSeqOf(b.towerId));
    for (const p of due) {
      if (aliveIds.has(p.targetId)) damages.push({ instanceId: p.targetId, damage: p.damage });
    }

    // Fire decisions: a tower fires when its ticked cooldown
    // reaches 0 (cooldown 0 or 1 before the tick).
    const fired: RtsProjectile[] = [];
    const cooldowns: Array<{ instanceId: string; cooldownSteps: number }> = [];
    for (const tower of [...match.towers].sort(bySeq)) {
      const ticked = tower.cooldownSteps > 0 ? tower.cooldownSteps - 1 : 0;
      let finalCooldown = ticked;
      if (ticked === 0) {
        const targetId = selectTowerTargetBucketed(this.db, viewMatch, tower.instanceId, buckets);
        if (targetId) {
          const def = towerDefOf(this.db, tower.defId)!;
          const stats = towerStatsAtLevel(def, tower.level);
          const target = views.find((e) => e.instanceId === targetId)!;
          const origin = rtsCellCoords(this.db.map, tower.cell);
          const pos = enemyPosition(this.db, target);
          const dist = Math.hypot(pos.x - origin.x, pos.y - origin.y);
          const delay = Math.max(1, Math.ceil(dist / stats.projectileSpeed));
          fired.push({
            towerId: tower.instanceId, targetId, damage: stats.damage,
            fireStep: step, hitStep: step + delay,
          });
          finalCooldown = stats.fireIntervalSteps;
        }
      }
      if (finalCooldown !== tower.cooldownSteps) {
        cooldowns.push({ instanceId: tower.instanceId, cooldownSteps: finalCooldown });
      }
    }
    return { damages, cooldowns, fired };
  }

  // ---- snapshot / restore / replay --------------------------------------------------

  snapshot(): RtsSnapshot {
    const match = structuredClone(this.match());
    const payload = {
      version: 1 as const,
      entityId: this.entityId,
      database: structuredClone(this.db),
      match,
      matchHash: hashRtsMatch(match),
      session: {
        callCount: this.callCount,
        playerSeq: this.playerSeq,
        cmdSeq: this.cmdSeq,
        offsets: Object.fromEntries([...this.offsets].map(([k, v]) => [k, { ...v }])),
        stuckCounts: Object.fromEntries(this.stuckCounts),
        unstuckTimers: Object.fromEntries(this.unstuckTimers),
        projectiles: structuredClone(this.projectiles),
        noPathSeen: [...this.noPathSeen],
        inputLog: this.inputLog,
        events: structuredClone(this.events),
        rejections: structuredClone(this.rejections),
      },
    };
    return { ...payload, hash: sha256Hex(canonicalStringify(payload)) };
  }

  /**
   * Restore a snapshot through the authoritative path: verify
   * the payload hash + matchHash, rebuild the scene with the
   * snapshot's RtsMatch component, deep-validate it
   * (validateSceneData), then swap the executor and session
   * state. All-or-nothing: any refusal leaves the live session
   * untouched. Returns null on success, else a named error.
   */
  restore(snap: RtsSnapshot): string | null {
    if (!snap || typeof snap !== 'object' || snap.version !== 1 ||
        typeof snap.hash !== 'string' || typeof snap.matchHash !== 'string' ||
        !snap.database || !snap.match || !snap.session) {
      return `restore refused: ${RTS_SESSION_ERR.SNAPSHOT_INVALID}: snapshot shape is not a v1 rts snapshot`;
    }
    const { hash, ...payload } = snap;
    if (sha256Hex(canonicalStringify(payload)) !== hash) {
      return `restore refused: ${RTS_SESSION_ERR.SNAPSHOT_TAMPERED}: snapshot payload hash mismatch (edited after capture)`;
    }
    if (hashRtsMatch(snap.match) !== snap.matchHash) {
      return `restore refused: ${RTS_SESSION_ERR.SNAPSHOT_TAMPERED}: matchHash does not match the snapshot match state`;
    }
    if (snap.entityId !== this.entityId) {
      return `restore refused: ${RTS_SESSION_ERR.SNAPSHOT_INVALID}: snapshot anchor '${snap.entityId}' is not this session's anchor '${this.entityId}'`;
    }
    const issues = validateRtsMatchState(snap.match, snap.database);
    if (issues.length > 0) {
      return `restore refused: ${RTS_SESSION_ERR.SNAPSHOT_INVALID}: ${issues[0]!.code}: ${issues[0]!.message}`;
    }
    const next = structuredClone(this.execState());
    const entity = next.entities[this.entityId];
    if (!entity) {
      return `restore refused: ${RTS_SESSION_ERR.SNAPSHOT_INVALID}: anchor entity '${this.entityId}' missing from scene`;
    }
    entity.components['RtsMatch'] = {
      ...(entity.components['RtsMatch'] ?? {}),
      database: structuredClone(snap.database),
      match: structuredClone(snap.match),
      enabled: true,
    };
    try {
      validateSceneData(next);
    } catch (err) {
      return `restore refused: ${RTS_SESSION_ERR.SNAPSHOT_INVALID}: ${(err as Error).message}`;
    }
    this.executor = new CommandExecutor({
      initialScene: next, registry: builtinRegistry(), persistence: new RtsSessionPersistence(next),
      initialGrants: { player: ['scene.edit'] },
    });
    this.matchCacheRevision = -1;
    this.matchCache = null;
    this.db = structuredClone(snap.database);
    this.callCount = snap.session.callCount;
    this.playerSeq = snap.session.playerSeq;
    this.cmdSeq = snap.session.cmdSeq;
    this.offsets = new Map(Object.entries(snap.session.offsets).map(([k, v]) => [k, { ...v }]));
    this.stuckCounts = new Map(Object.entries(snap.session.stuckCounts));
    this.unstuckTimers = new Map(Object.entries(snap.session.unstuckTimers));
    this.projectiles = structuredClone(snap.session.projectiles);
    this.noPathSeen = new Set(snap.session.noPathSeen);
    this.inputEntries = structuredClone(snap.session.inputLog.entries);
    this.events.length = 0;
    this.events.push(...structuredClone(snap.session.events));
    this.rejections.length = 0;
    this.rejections.push(...structuredClone(snap.session.rejections));
    this.eventCursor = this.events.length;
    return null;
  }

  private async applyRecordedInput(entry: RtsInputEntry): Promise<void> {
    this.inputEntries.push(structuredClone(entry));
    if (entry.playerSeq > this.playerSeq) this.playerSeq = entry.playerSeq;
    const outcome = await this.submitRts(entry.type, structuredClone(entry.params));
    if (!outcome.ok) {
      this.recordRejection(entry.type, outcome,
        typeof entry.params['instanceId'] === 'string' ? entry.params['instanceId'] : undefined);
      return;
    }
    // Mirror the live session's event annotations for player inputs.
    const step = this.stepCount;
    if (entry.type === 'rts.buildTower') this.events.push({ step, kind: 'towerBuilt', cell: entry.params['cell'] as number });
    else if (entry.type === 'rts.sellTower') this.events.push({ step, kind: 'towerSold', towerId: entry.params['instanceId'] as string });
    else if (entry.type === 'rts.upgradeTower') this.events.push({ step, kind: 'towerUpgraded', towerId: entry.params['instanceId'] as string });
    else if (entry.type === 'rts.startWave') this.events.push({ step, kind: 'waveStarted', message: `wave ${this.match().waveIndex}` });
    else if (entry.type === 'rts.pause') this.events.push({ step, kind: 'paused' });
    else if (entry.type === 'rts.resume') this.events.push({ step, kind: 'resumed' });
    else if (entry.type === 'rts.settleMatch') this.events.push({ step, kind: 'settled' });
  }

  /**
   * Replay a recorded input log on a fresh session built from
   * the same initial scene: inputs are applied at the same
   * stepOnce call indices, then each call steps verbatim.
   * Returns the terminal matchHash (plus the session).
   */
  static async replay(
    scene: SceneData, inputLog: RtsInputLog,
  ): Promise<{ matchHash: string; session: RtsSession }> {
    const session = new RtsSession(scene);
    const byCall = new Map<number, RtsInputEntry[]>();
    for (const entry of inputLog.entries) {
      const list = byCall.get(entry.call) ?? [];
      list.push(entry);
      byCall.set(entry.call, list);
    }
    for (let call = 0; call < inputLog.totalCalls; call++) {
      for (const entry of byCall.get(call) ?? []) await session.applyRecordedInput(entry);
      await session.stepOnce();
    }
    for (const entry of byCall.get(inputLog.totalCalls) ?? []) await session.applyRecordedInput(entry);
    return { matchHash: session.matchHashNow(), session };
  }

  // ---- view model ---------------------------------------------------------------------

  /** Read-only HUD view model (fresh objects; safe to retain). */
  rtsView(): RtsView {
    const match = this.match();
    const towerCells = new Set(match.towers.map((t) => t.cell));
    const paths = this.db.map.spawnCells.map((spawnCell) => {
      const route = findPathToBase(this.db, spawnCell, towerCells);
      return { spawnCell, cells: route.ok ? route.cells : [] };
    });
    return {
      phase: match.phase,
      gold: match.gold,
      baseHp: match.baseHp,
      waveIndex: match.waveIndex,
      totalWaves: this.db.waves.length,
      step: match.step,
      pathVersion: match.pathVersion,
      matchHash: hashRtsMatch(match),
      map: {
        width: this.db.map.width,
        height: this.db.map.height,
        blockedCells: [...this.db.map.blockedCells],
        spawnCells: [...this.db.map.spawnCells],
        baseCells: [...this.db.map.baseCells],
      },
      paths,
      towers: [...match.towers].sort(bySeq).map((t) => {
        const c = rtsCellCoords(this.db.map, t.cell);
        const def = towerDefOf(this.db, t.defId);
        return {
          instanceId: t.instanceId, defId: t.defId, cell: t.cell, x: c.x, y: c.y,
          level: t.level, cooldownSteps: t.cooldownSteps,
          range: def ? towerStatsAtLevel(def, t.level).range : 0,
        };
      }),
      enemies: [...match.enemies].sort(bySeq).map((e) => {
        const pos = enemyPosition(this.db, e);
        const offset = e.state === 'alive' ? (this.offsets.get(e.instanceId) ?? { x: 0, y: 0 }) : { x: 0, y: 0 };
        return {
          instanceId: e.instanceId, defId: e.defId, hp: e.hp, maxHp: e.maxHp,
          cell: e.cell, x: pos.x + offset.x, y: pos.y + offset.y,
          pathProgress: e.pathProgress, state: e.state, intent: 'advance-to-base' as const,
        };
      }),
      projectiles: structuredClone(this.projectiles),
      events: structuredClone(this.events.slice(-50)),
      aiIsolation: RTS_AI_ISOLATION,
    };
  }

  // ---- render sync (G8 U5) ------------------------------------------------------
  //
  // Writes tower/enemy/projectile render entities into the
  // runtime's render-scene copy from rtsView positions (the
  // authoritative state is never touched). Visuals clone the
  // scene's per-definition template entities when present
  // (`*-template-tower-<defId>` / `*-template-enemy-<defId>`,
  // hidden in the render copy so the showcase row never reads
  // as live units); otherwise a procedural fallback box is used.
  // Enemy health bars and projectile tracers are render-only.
  // Cell -> world follows the sample convention:
  // ((x - (w-1)/2) * cellSize, 0, (y - (h-1)/2) * cellSize)
  // with cellSize from settings.rtsSample (default 2).

  private cellSize(): number {
    const sample = this.scene.settings?.['rtsSample'] as { cellSize?: unknown } | undefined;
    return typeof sample?.cellSize === 'number' && sample.cellSize > 0 ? sample.cellSize : 2;
  }

  private cellWorld(x: number, y: number): { x: number; z: number } {
    const cs = this.cellSize();
    return {
      x: (x - (this.db.map.width - 1) / 2) * cs,
      z: (y - (this.db.map.height - 1) / 2) * cs,
    };
  }

  syncRenderScene(
    renderScene: SceneData, cameraEntityId: string,
    rangeRing?: { cell: number; range: number; ok: boolean | null } | null,
  ): void {
    const view = this.rtsView();
    const cs = this.cellSize();
    const settings = renderScene.settings as Record<string, unknown>;
    const materials = (settings['materials'] ??= {}) as Record<string, Record<string, unknown>>;
    const ensureMat = (name: string, baseColor: string, opacity = 1, emissive = '#000000', emissiveIntensity = 0): void => {
      if (!materials[name]) {
        materials[name] = { name, baseColor, emissive, emissiveIntensity, metalness: 0.1, roughness: 0.6, opacity };
      }
    };
    ensureMat('__rtsRingOk', '#3fae5a', 0.45, '#1d5c2e', 0.4);
    ensureMat('__rtsRingBad', '#c23b2e', 0.45, '#5c1710', 0.4);
    ensureMat('__rtsRingInfo', '#3e7fc2', 0.4, '#173d5c', 0.4);
    ensureMat('__rtsHp', '#57d977', 1, '#1d5c2e', 0.3);
    ensureMat('__rtsHpBack', '#22242a', 1);
    ensureMat('__rtsProj', '#ffd34d', 1, '#8a6a00', 0.8);
    ensureMat('__rtsTowerFallback', '#8a6d3b', 1);
    ensureMat('__rtsEnemyFallback', '#7a3d5c', 1);

    const templateFor = (kind: 'tower' | 'enemy', defId: string) => {
      for (const e of Object.values(renderScene.entities)) {
        if (e.id.endsWith(`-template-${kind}-${defId}`)) return e;
      }
      return undefined;
    };
    // Hide the showcase template row in the render copy.
    for (const e of Object.values(renderScene.entities)) {
      if (/-template-(tower|enemy)-/.test(e.id)) e.visible = false;
    }

    const live = new Set<string>();
    const put = (
      id: string, name: string,
      pos: { x: number; y: number; z: number },
      scale: { x: number; y: number; z: number },
      primitive: string, material: string,
    ): void => {
      live.add(id);
      let e = renderScene.entities[id];
      if (!e) {
        e = { id, name, parentId: null, tags: [], components: {} };
        renderScene.entities[id] = e;
      }
      e.visible = true;
      e.components['Transform'] = { position: pos, rotation: { x: 0, y: 0, z: 0 }, scale };
      e.components['MeshRenderer'] = {
        mesh: { assetId: '' }, primitive, material, castShadow: true, receiveShadow: true,
      };
    };
    const visualOf = (kind: 'tower' | 'enemy', defId: string): { primitive: string; material: string; sx: number; sy: number; sz: number } => {
      const tpl = templateFor(kind, defId);
      const mr = tpl?.components['MeshRenderer'] as { primitive?: string; material?: string } | undefined;
      const sc = (tpl?.components['Transform']?.['scale'] ?? {}) as { x?: number; y?: number; z?: number };
      // Widened 1.35x over the template footprint so units read
      // clearly at board scale (screenshot-verified in U5).
      return {
        primitive: mr?.primitive ?? 'box',
        material: mr?.material ?? (kind === 'tower' ? '__rtsTowerFallback' : '__rtsEnemyFallback'),
        sx: (sc.x ?? 1.2) * 1.35, sy: sc.y ?? 1.4, sz: (sc.z ?? 1.2) * 1.35,
      };
    };

    for (const t of view.towers) {
      const v = visualOf('tower', t.defId);
      const w = this.cellWorld(t.x, t.y);
      const sy = v.sy * (1 + 0.18 * t.level);
      put(`__rts-tower-${t.instanceId}`, `Tower ${t.instanceId}`,
        { x: w.x, y: sy / 2, z: w.z }, { x: v.sx, y: sy, z: v.sz }, v.primitive, v.material);
      if (t.level > 0) {
        put(`__rts-tower-${t.instanceId}-pip`, `Tower ${t.instanceId} level ${t.level}`,
          { x: w.x, y: sy + 0.22, z: w.z }, { x: 0.34, y: 0.3, z: 0.34 }, 'sphere', '__rtsProj');
      }
    }

    const enemyWorld = new Map<string, { x: number; z: number; top: number }>();
    for (const e of view.enemies) {
      if (e.state !== 'alive') continue;
      const v = visualOf('enemy', e.defId);
      const w = this.cellWorld(e.x, e.y);
      enemyWorld.set(e.instanceId, { x: w.x, z: w.z, top: v.sy });
      put(`__rts-enemy-${e.instanceId}`, `Enemy ${e.instanceId}`,
        { x: w.x, y: v.sy / 2, z: w.z }, { x: v.sx, y: v.sy, z: v.sz }, v.primitive, v.material);
      const frac = e.maxHp > 0 ? Math.min(1, Math.max(0, e.hp / e.maxHp)) : 0;
      put(`__rts-hpback-${e.instanceId}`, `Enemy ${e.instanceId} hp back`,
        { x: w.x, y: v.sy + 0.32, z: w.z }, { x: 1.24, y: 0.13, z: 0.06 }, 'box', '__rtsHpBack');
      put(`__rts-hp-${e.instanceId}`, `Enemy ${e.instanceId} hp`,
        { x: w.x - (1 - frac) * 0.58, y: v.sy + 0.33, z: w.z },
        { x: Math.max(0.02, 1.16 * frac), y: 0.1, z: 0.07 }, 'box', '__rtsHp');
    }

    const towerWorld = new Map(view.towers.map((t) => [t.instanceId, this.cellWorld(t.x, t.y)]));
    view.projectiles.forEach((p, i) => {
      const from = towerWorld.get(p.towerId);
      const to = enemyWorld.get(p.targetId);
      if (!from || !to) return;
      const span = Math.max(1, p.hitStep - p.fireStep);
      const k = Math.min(1, Math.max(0, (view.step - p.fireStep) / span));
      put(`__rts-proj-${i}`, `Projectile ${p.towerId} -> ${p.targetId}`,
        {
          x: from.x + (to.x - from.x) * k,
          y: 1.3 + Math.sin(Math.PI * k) * 0.45,
          z: from.z + (to.z - from.z) * k,
        },
        { x: 0.3, y: 0.3, z: 0.3 }, 'sphere', '__rtsProj');
    });

    if (rangeRing) {
      // Segmented ring (small boxes on the range circumference)
      // instead of a solid disc: a filled cylinder read as an
      // opaque blob covering the board in U5 screenshots.
      const c = rtsCellCoords(this.db.map, rangeRing.cell);
      const w = this.cellWorld(c.x, c.y);
      const mat = rangeRing.ok === null ? '__rtsRingInfo' : rangeRing.ok ? '__rtsRingOk' : '__rtsRingBad';
      const radius = rangeRing.range * cs;
      const segments = 28;
      for (let i = 0; i < segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        put(`__rts-ring-${i}`, 'Range ring segment',
          { x: w.x + Math.cos(a) * radius, y: 0.22, z: w.z + Math.sin(a) * radius },
          { x: 0.42, y: 0.3, z: 0.42 }, 'box', mat);
      }
      put('__rts-ring-cell', 'Range ring cell',
        { x: w.x, y: 0.16, z: w.z }, { x: cs * 0.92, y: 0.08, z: cs * 0.92 }, 'box', mat);
    }

    for (const id of Object.keys(renderScene.entities)) {
      if (id.startsWith('__rts-') && !live.has(id)) delete renderScene.entities[id];
    }

    const cam = renderScene.entities[cameraEntityId];
    if (cam) {
      // Steeper pitch than a centered framing so the board sits
      // in the upper screen area, clear of the HUD panels along
      // the bottom edge (U5 screenshot-verified).
      const fit = Math.max(this.db.map.width, this.db.map.height) * cs;
      cam.components['Transform'] = {
        position: { x: 0, y: fit * 0.95, z: fit * 0.6 },
        rotation: { x: -64, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      };
    }
  }

  state(): {
    match: RtsMatchState;
    matchHash: string;
    step: number;
    calls: number;
    phase: RtsMatchState['phase'];
    gold: number;
    baseHp: number;
    waveIndex: number;
    aliveEnemies: number;
    projectiles: number;
    lastStepMs: number;
    revision: number;
    inputLogLength: number;
    rejections: RtsRejection[];
    events: RtsSessionEvent[];
  } {
    const match = this.match();
    return {
      match: structuredClone(match),
      matchHash: hashRtsMatch(match),
      step: match.step,
      calls: this.callCount,
      phase: match.phase,
      gold: match.gold,
      baseHp: match.baseHp,
      waveIndex: match.waveIndex,
      aliveEnemies: match.enemies.filter((e) => e.state === 'alive').length,
      projectiles: this.projectiles.length,
      lastStepMs: this.lastStepMs,
      revision: this.revision,
      inputLogLength: this.inputEntries.length,
      rejections: [...this.rejections],
      events: [...this.events],
    };
  }
}

// Re-exported for tests/callers that cross-check bucketed
// targeting against the core rule.
export { selectTowerTarget };
