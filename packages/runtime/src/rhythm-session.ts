// G10 rhythm session (2.3.0 U3): the authoritative rhythm
// world lives in the session's in-process M0 executor
// (settings.rhythm), exactly like the voxel session. The
// session owns the logical song clock: fixed 5000us ticks,
// inputs stamped with logical time. M0 sessionStep batches
// are submitted at a bounded cadence (every 10 ticks, when
// inputs fall due, or at song end) so a full-song bot run
// does not pay one WAL commit per 5ms tick; batching never
// changes judgements because judgeChart recomputes from the
// full input log at each horizon. Audio playback is a presentation layer
// driven from the same logical clock; it never feeds
// judgement (bridge #29 clock separation), so a bot run in
// Node and in the browser produces identical judgement
// hashes.
//
// Snapshot/restore mirrors the voxel session: payload hash +
// playHash verification, deep validation of the rebuilt
// scene, then executor swap; a restored run continues with
// identical future judgements.
import {
  CommandExecutor, builtinRegistry, validateSceneData,
  canonicalStringify, sha256Hex,
  rhythmWorldOfScene, validateRhythmWorld, rhythmPlayHash, chartOf,
  chartEndUs, judgeChart, RHY_ERR,
  type SceneData, type RhythmWorldState, type RhythmDatabase,
  type RhythmInput, type RhythmPlayState,
} from '@aether/engine-core';
import { RtsSessionPersistence } from './rts-session.js';

export const RHYTHM_STEP_US = 5000;

export const RHYTHM_SESSION_ERR = {
  SNAPSHOT_INVALID: 'RHY_SNAPSHOT_INVALID',
  SNAPSHOT_TAMPERED: 'RHY_SNAPSHOT_TAMPERED',
  COMMAND_REJECTED: 'RHY_COMMAND_REJECTED',
} as const;

export interface RhythmSnapshot {
  version: 1;
  world: RhythmWorldState;
  playHash: string | null;
  session: {
    step: number;
    cmdSeq: number;
    timeUs: number;
    inputLog: Array<{ step: number; horizonUs: number; inputs: RhythmInput[] }>;
    pending?: RhythmInput[];
  };
  hash: string;
}

export interface RhythmStepReport {
  step: number;
  timeUs: number;
  status: RhythmPlayState['status'] | 'idle';
  newJudgements: number;
  score: number;
  combo: number;
  health: number;
}

export interface RhythmBotResult {
  chartId: string;
  cleared: boolean;
  grade: string | null;
  score: number;
  maxCombo: number;
  judgementHash: string | null;
  steps: number;
}

interface SubmitOutcome { status: string; error?: string }

export class RhythmSession {
  readonly database: RhythmDatabase;
  private executor: CommandExecutor;
  private step = 0;
  private cmdSeq = 0;
  private timeUs = 0;
  private pending: RhythmInput[] = [];
  private ticksSinceSubmit = 0;
  private submitCadenceTicks = 10;
  lastAdvanceMs = 0;
  lastAdvanceSongUs = 0;
  private inputLog: Array<{ step: number; horizonUs: number; inputs: RhythmInput[] }> = [];
  readonly rejections: Array<{ step: number; command: string; code: string; message: string }> = [];
  lastStepMs = 0;

  constructor(scene: SceneData) {
    const world = rhythmWorldOfScene(scene);
    if (!world?.database) {
      throw new Error(`${RHY_ERR.NOT_INITIALIZED}: RhythmSession requires a scene with settings.rhythm carrying a database (run rhythm.setDatabase first)`);
    }
    const issues = validateRhythmWorld(world);
    if (issues.length > 0) {
      throw new Error(`${RHY_ERR.STATE_FORGED}: RhythmSession refuses an invalid rhythm world: ${issues.join('; ')}`);
    }
    this.database = structuredClone(world.database);
    const execScene = structuredClone(scene);
    this.executor = new CommandExecutor({
      initialScene: execScene, registry: builtinRegistry(),
      persistence: new RtsSessionPersistence(execScene),
      initialGrants: { player: ['scene.edit'] },
    });
  }

  // World read cache: executor.getState() deep-clones the whole
  // scene (chart database + growing judgement log), and tick()
  // reads play() several times per 5ms tick, so an uncached read
  // made a full-song advance pay thousands of whole-scene clones
  // (TD-051: rhythm-session tests timed out under parallel load).
  // The cache is keyed by executor revision (every committed
  // command bumps it), so it can never serve stale state; the
  // returned object is the cached clone — treat it as READ-ONLY
  // (snapshot() clones before handing anything out). Same pattern
  // as RacingSession.race() / RpgSession.execState().
  private worldCacheRevision = -1;
  private worldCache: RhythmWorldState | null = null;

  world(): RhythmWorldState {
    const revision = this.executor.currentRevision;
    if (revision !== this.worldCacheRevision || !this.worldCache) {
      const w = rhythmWorldOfScene(this.executor.getState());
      if (!w) throw new Error('rhythm world missing from executor state');
      this.worldCache = w;
      this.worldCacheRevision = revision;
    }
    return this.worldCache;
  }

  play(): RhythmPlayState | null { return this.world().play; }
  get currentTimeUs(): number { return this.timeUs; }
  get currentStep(): number { return this.step; }

  private async submit(type: string, params: Record<string, unknown>): Promise<SubmitOutcome> {
    const env = {
      commandId: `rhy-session-${++this.cmdSeq}`,
      actor: 'player',
      baseRevision: this.executor.currentRevision,
      type, params,
    };
    const r = await this.executor.submit(env) as SubmitOutcome;
    if (r.status !== 'committed') {
      this.rejections.push({
        step: this.step, command: type,
        code: RHYTHM_SESSION_ERR.COMMAND_REJECTED,
        message: r.error ?? `command ${type} rejected (${r.status})`,
      });
    }
    return r;
  }

  async startPlay(chartId: string, calibrationUs = 0): Promise<string | null> {
    const r = await this.submit('rhythm.startPlay', { chartId, calibrationUs });
    if (r.status !== 'committed') return r.error ?? 'startPlay rejected';
    this.timeUs = 0;
    this.pending = [];
    this.ticksSinceSubmit = 0;
    return null;
  }

  async abandonPlay(): Promise<string | null> {
    const r = await this.submit('rhythm.abandonPlay', {});
    return r.status === 'committed' ? null : (r.error ?? 'abandonPlay rejected');
  }

  /** Queue a player input stamped at the current logical time. */
  input(lane: number, kind: 'down' | 'up'): void {
    this.pending.push({ tUs: this.timeUs, lane, kind });
  }

  /** Queue an input with an explicit logical timestamp (bot/replay). */
  scheduleInput(input: RhythmInput): void {
    this.pending.push({ ...input });
  }

  /**
   * Advance one fixed tick. Submits a sessionStep batch when
   * inputs fall due, every 10 ticks (50ms cadence), or once
   * the logical clock passes the chart end + judgement window
   * (final settlement submit). Between submits the play state
   * is the last committed M0 state; judgements only ever move
   * through M0.
   */
  async tick(): Promise<RhythmStepReport> {
    const t0 = performance.now();
    this.step += 1;
    this.timeUs += RHYTHM_STEP_US;
    this.ticksSinceSubmit += 1;
    const before = this.play()?.judgements.length ?? 0;
    const play = this.play();
    if (play && play.status === 'playing') {
      const chart = chartOf(this.database, play.chartId);
      const atEnd = chart !== undefined
        && this.timeUs >= chartEndUs(chart) + this.database.rules.goodUs;
      const hasDue = this.pending.some((i) => i.tUs <= this.timeUs);
      if (hasDue || this.ticksSinceSubmit >= this.submitCadenceTicks || atEnd) {
        const due = this.pending.filter((i) => i.tUs <= this.timeUs);
        this.pending = this.pending.filter((i) => i.tUs > this.timeUs);
        due.sort((a, b) => a.tUs - b.tUs || a.lane - b.lane);
        await this.submit('rhythm.sessionStep', { step: this.step, horizonUs: this.timeUs, inputs: due });
        this.inputLog.push({ step: this.step, horizonUs: this.timeUs, inputs: due });
        this.ticksSinceSubmit = 0;
      }
    }
    const after = this.play();
    this.lastStepMs = performance.now() - t0;
    return {
      step: this.step,
      timeUs: this.timeUs,
      status: after?.status ?? 'idle',
      newJudgements: (after?.judgements.length ?? 0) - before,
      score: after?.score ?? 0,
      combo: after?.combo ?? 0,
      health: after?.health ?? this.database.rules.health.start,
    };
  }

  /**
   * Advance the logical clock to targetUs in fixed ticks.
   * The submit cadence adapts to the advance length: one
   * cadence submit per advance (plus due-input and song-end
   * submits), so a long catch-up advance does not pay an M0
   * submit every 10 ticks. Judgement outcomes are cadence
   * independent (judgeChart recomputes wholesale per batch;
   * horizons stay monotonic), which RHY-06 replay equality
   * covers. Without this, slow submits make the song fall
   * behind wall time under load and manual inputs stamp
   * ahead of the committed horizon.
   */
  async advanceTo(targetUs: number): Promise<void> {
    const t0 = performance.now();
    const startUs = this.timeUs;
    const ticksThisAdvance = Math.max(0, Math.ceil((targetUs - this.timeUs) / RHYTHM_STEP_US));
    this.submitCadenceTicks = Math.max(10, ticksThisAdvance);
    try {
      while (this.timeUs < targetUs) {
        await this.tick();
        const play = this.play();
        if (!play || play.status !== 'playing') break;
      }
    } finally {
      this.submitCadenceTicks = 10;
      this.lastAdvanceMs = performance.now() - t0;
      this.lastAdvanceSongUs = this.timeUs - startUs;
    }
  }

  state(): {
    step: number; timeUs: number; status: string; chartId: string | null;
    score: number; combo: number; maxCombo: number; health: number;
    counts: { perfect: number; great: number; good: number; miss: number } | null;
    settlement: RhythmPlayState['settlement'];
    playHash: string | null;
    charts: Array<{ id: string; title: string; difficulty: string; lanes: number; notes: number }>;
    recentInputs: Array<{ tUs: number; lane: number; kind: string }>;
    recentDeltas: Array<{ noteId: string; grade: string; deltaUs: number | null }>;
    pendingInputs: number;
    pendingTUs: number[];
    lastAdvanceMs: number;
    lastAdvanceSongUs: number;
  } {
    const play = this.play();
    return {
      step: this.step,
      timeUs: this.timeUs,
      status: play?.status ?? 'idle',
      chartId: play?.chartId ?? null,
      score: play?.score ?? 0,
      combo: play?.combo ?? 0,
      maxCombo: play?.maxCombo ?? 0,
      health: play?.health ?? this.database.rules.health.start,
      counts: play ? { ...play.counts } : null,
      settlement: play?.settlement ?? null,
      playHash: play ? rhythmPlayHash(play) : null,
      charts: this.database.charts.map((c) => ({
        id: c.id, title: c.title, difficulty: c.difficulty, lanes: c.lanes, notes: c.notes.length,
      })),
      recentInputs: (play?.inputs ?? []).slice(-12).map((i) => ({ tUs: i.tUs, lane: i.lane, kind: i.kind })),
      recentDeltas: (play?.judgements ?? []).slice(-12).map((j) => ({ noteId: j.noteId, grade: j.grade, deltaUs: j.deltaUs ?? null })),
      pendingInputs: this.pending.length,
      pendingTUs: this.pending.slice(0, 12).map((i) => i.tUs),
      lastAdvanceMs: this.lastAdvanceMs,
      lastAdvanceSongUs: this.lastAdvanceSongUs,
    };
  }

  snapshot(): RhythmSnapshot {
    const world = structuredClone(this.world());
    const payload = {
      version: 1 as const,
      world,
      playHash: world.play ? rhythmPlayHash(world.play) : null,
      session: {
        step: this.step,
        cmdSeq: this.cmdSeq,
        timeUs: this.timeUs,
        inputLog: structuredClone(this.inputLog),
        pending: structuredClone(this.pending),
      },
    };
    return { ...payload, hash: sha256Hex(canonicalStringify(payload)) };
  }

  /** Restore through the authoritative path. Returns null on success. */
  restore(snap: RhythmSnapshot): string | null {
    if (!snap || typeof snap !== 'object' || snap.version !== 1
      || typeof snap.hash !== 'string' || !snap.world || !snap.session) {
      return `restore refused: ${RHYTHM_SESSION_ERR.SNAPSHOT_INVALID}: snapshot shape is not a v1 rhythm snapshot`;
    }
    const { hash, ...payload } = snap;
    if (sha256Hex(canonicalStringify(payload)) !== hash) {
      return `restore refused: ${RHYTHM_SESSION_ERR.SNAPSHOT_TAMPERED}: snapshot payload hash mismatch (edited after capture)`;
    }
    const issues = validateRhythmWorld(snap.world);
    if (issues.length > 0) {
      return `restore refused: ${RHYTHM_SESSION_ERR.SNAPSHOT_INVALID}: ${issues[0]}`;
    }
    const expectedPlayHash = snap.world.play ? rhythmPlayHash(snap.world.play) : null;
    if (snap.playHash !== expectedPlayHash) {
      return `restore refused: ${RHYTHM_SESSION_ERR.SNAPSHOT_TAMPERED}: playHash does not match the snapshot play state`;
    }
    const next = structuredClone(this.executor.getState());
    next.settings['rhythm'] = structuredClone(snap.world) as unknown as Record<string, unknown>;
    try {
      validateSceneData(next);
    } catch (err) {
      return `restore refused: ${RHYTHM_SESSION_ERR.SNAPSHOT_INVALID}: rebuilt scene invalid: ${(err as Error).message}`;
    }
    this.executor = new CommandExecutor({
      initialScene: next, registry: builtinRegistry(),
      persistence: new RtsSessionPersistence(next),
      initialGrants: { player: ['scene.edit'] },
    });
    // The new executor restarts at revision 0, which can collide
    // with the cached revision of the swapped-out executor.
    this.worldCache = null;
    this.worldCacheRevision = -1;
    this.step = snap.session.step;
    this.cmdSeq = snap.session.cmdSeq;
    this.timeUs = snap.session.timeUs;
    this.inputLog = structuredClone(snap.session.inputLog);
    this.pending = structuredClone(snap.session.pending ?? []);
    this.ticksSinceSubmit = 0;
    return null;
  }

  /** Replay an input log on a fresh session; returns the final play hash. */
  static async replay(scene: SceneData, chartId: string, calibrationUs: number, inputs: RhythmInput[]): Promise<string> {
    const session = new RhythmSession(scene);
    const err = await session.startPlay(chartId, calibrationUs);
    if (err) throw new Error(`replay startPlay failed: ${err}`);
    for (const inp of inputs) session.scheduleInput(inp);
    const chart = chartOf(session.database, chartId)!;
    await session.advanceTo(chartEndUs(chart) + session.database.rules.goodUs + RHYTHM_STEP_US);
    const play = session.play();
    if (!play) throw new Error('replay produced no play state');
    return rhythmPlayHash(play);
  }

  /** Offline judgement cross-check (pure core, no M0). */
  offlineOutcome(chartId: string, calibrationUs: number, inputs: RhythmInput[]) {
    const chart = chartOf(this.database, chartId);
    if (!chart) throw new Error(`chart '${chartId}' not found`);
    return judgeChart(chart, this.database.rules, inputs, calibrationUs, chartEndUs(chart) + this.database.rules.goodUs + 1);
  }
}

export function isRhythmScene(scene: SceneData): boolean {
  try {
    const world = rhythmWorldOfScene(scene);
    return !!world && world.enabled !== false && !!world.database;
  } catch {
    return false;
  }
}

/** Drive a full bot play: schedule inputs, tick to chart end. */
export async function runRhythmBot(
  session: RhythmSession,
  chartId: string,
  inputs: RhythmInput[],
  calibrationUs = 0,
): Promise<RhythmBotResult> {
  const err = await session.startPlay(chartId, calibrationUs);
  if (err) throw new Error(`bot startPlay failed: ${err}`);
  for (const inp of inputs) session.scheduleInput(inp);
  const chart = chartOf(session.database, chartId)!;
  const endUs = chartEndUs(chart) + session.database.rules.goodUs + RHYTHM_STEP_US;
  let guard = 0;
  while (session.currentTimeUs < endUs && guard < 200000) {
    await session.tick();
    guard += 1;
    const play = session.play();
    if (!play || play.status !== 'playing') break;
  }
  const play = session.play();
  return {
    chartId,
    cleared: play?.settlement?.cleared ?? false,
    grade: play?.settlement?.grade ?? null,
    score: play?.score ?? 0,
    maxCombo: play?.maxCombo ?? 0,
    judgementHash: play?.settlement?.judgementHash ?? null,
    steps: session.currentStep,
  };
}
