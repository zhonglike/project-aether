// G4 card-match session: authoritative match state lives in the
// session's in-process M0 executor (settings.cards), exactly like
// the RPG session. Human and AI both submit intent commands
// (cards.*); the core validates and settles. The player UI reads
// only the human seat's projection; the AI reads only its own
// seat's projection (bridge #36 requirements 1 and 5). AI pacing
// is tick-based (one action per AI_TICK_INTERVAL fixed steps) so
// matches are watchable; tests drive aiStepNow() directly.
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, cardsSeatList, cardsWorldOfScene,
  projectForViewer, matchHash, validateSceneData,
  type CardsDatabase, type CardsMatchState, type CardsProjection,
  type PlayTarget, type SceneData,
} from '@aether/engine-core';
import {
  buildCardsView, chooseCardsAction, decodeCardsSaveSlice, encodeCardsSaveSlice,
  type CardsMatchView, type CardsSaveSlice,
} from '@aether/cards';

export type CardsEvent =
  | { type: 'matchStarted'; matchSeq: number }
  | { type: 'matchFinished'; winner: string | null }
  | { type: 'aiAction'; playerId: string; actionKind: string }
  | { type: 'commandRejected'; commandType: string; message: string };

export interface CardsSeatInfo {
  entityId: string;
  playerId: string;
  deckId: string;
  isAi: boolean;
  displayName: string;
}
const AI_TICK_INTERVAL = 30; // 0.5s at 60Hz

/** The M0 command layer takes flat target params. */
function targetParams(target?: PlayTarget): Record<string, string> {
  if (!target) return {};
  const out: Record<string, string> = {};
  if (target.instanceId) out['targetInstanceId'] = target.instanceId;
  if (target.heroId) out['targetHeroId'] = target.heroId;
  return out;
}

export function isCardsScene(scene: SceneData): boolean {
  const w = cardsWorldOfScene(scene);
  return !!w && w.enabled && w.database !== null;
}

export class CardsSession {
  private executor: CommandExecutor;
  private scene: SceneData;
  private db: CardsDatabase;
  private seats: CardsSeatInfo[];
  private humanSeat: CardsSeatInfo;
  private queue: (() => Promise<void>)[] = [];
  private pumping: Promise<void> | null = null;
  private cmdSeq = 0;
  private pendingEvents: CardsEvent[] = [];
  private errors: { message: string }[] = [];
  private tick = 0;
  private aiCooldown = 0;
  private lastFinished = false;
  private hashCache: { revision: number; hash: string } | null = null;

  constructor(scene: SceneData) {
    this.scene = structuredClone(scene);
    const world = cardsWorldOfScene(this.scene);
    if (!world || !world.database) throw new Error('CardsSession requires a scene with settings.cards.database');
    this.db = world.database;
    this.seats = cardsSeatList(this.scene);
    if (this.seats.length < 2) throw new Error('CardsSession requires at least two valid CardsSeat entities');
    this.humanSeat = this.seats.find((s) => !s.isAi) ?? this.seats[0]!;
    const execScene = structuredClone(this.scene);
    this.executor = new CommandExecutor({
      initialScene: execScene, registry: builtinRegistry(), persistence: new MemoryPersistence(execScene),
      initialGrants: { player: ['scene.edit'] },
    });
  }

  // ---- authoritative accessors (session-internal; UI uses projections) -------

  private execState(): SceneData { return this.executor.getState(); }

  get database(): CardsDatabase { return this.db; }
  get seatList(): CardsSeatInfo[] { return [...this.seats]; }
  get humanPlayerId(): string { return this.humanSeat.playerId; }
  get revision(): number { return this.executor.currentRevision; }

  // Match-state read cache keyed by executor revision (mirrors
  // RtsSession.match / RhythmSession.world): execState()
  // deep-clones the whole scene (card database included), and
  // match() is read several times per state()/projection/AI
  // step. Every committed command bumps the revision, so the
  // cache can never serve stale state; the returned object is
  // READ-ONLY for callers. importSaveSlice swaps the executor
  // (revision may collide), so it invalidates explicitly.
  private matchCacheRevision = -1;
  private matchCache: CardsMatchState | null = null;

  match(): CardsMatchState | null {
    const revision = this.executor.currentRevision;
    if (revision !== this.matchCacheRevision) {
      // execState() already returns a fresh deep clone owned by
      // this call, so the cached match needs no second clone.
      this.matchCache = cardsWorldOfScene(this.execState())?.match ?? null;
      this.matchCacheRevision = revision;
    }
    return this.matchCache;
  }

  matchHashNow(): string | null {
    const m = this.match();
    return m ? matchHash(m) : null;
  }

  stateHash(): string {
    const rev = this.executor.currentRevision;
    if (!this.hashCache || this.hashCache.revision !== rev) {
      this.hashCache = { revision: rev, hash: this.executor.getStateHash() };
    }
    return this.hashCache.hash;
  }

  projection(playerId: string): CardsProjection | null {
    const m = this.match();
    if (!m) return null;
    return projectForViewer(this.db, m, { kind: 'player', playerId });
  }

  spectatorProjection(): CardsProjection | null {
    const m = this.match();
    if (!m) return null;
    return projectForViewer(this.db, m, { kind: 'spectator' });
  }

  view(): CardsMatchView | null {
    const proj = this.projection(this.humanPlayerId);
    return proj ? buildCardsView(this.db, proj, this.humanPlayerId) : null;
  }

  // ---- command submission -------------------------------------------------------

  async command(type: string, params: Record<string, unknown>): Promise<string | null> {
    const r = await this.executor.submit({
      commandId: `cards-${++this.cmdSeq}`,
      actor: 'player',
      baseRevision: this.executor.currentRevision,
      type,
      params,
    });
    if (r.status === 'rejected') {
      this.pendingEvents.push({ type: 'commandRejected', commandType: type, message: r.message });
      return r.message;
    }
    const m = this.match();
    if (m && m.finished && !this.lastFinished) {
      this.pendingEvents.push({ type: 'matchFinished', winner: m.winner });
    }
    this.lastFinished = m?.finished ?? false;
    return null;
  }

  private enqueue(fn: () => Promise<void>): void { this.queue.push(fn); }

  pump(): Promise<void> {
    if (this.pumping) return this.pumping;
    const run = (async () => {
      while (this.queue.length > 0) {
        const fn = this.queue.shift()!;
        try { await fn(); } catch (err) {
          this.pendingEvents.push({
            type: 'commandRejected', commandType: 'session',
            message: `queued command threw: ${(err as Error).message}`,
          });
          this.errors.push({ message: `queued command threw: ${(err as Error).message}` });
        }
      }
    })();
    this.pumping = run;
    void run.finally(() => { if (this.pumping === run) this.pumping = null; });
    return run;
  }

  get pumpInFlight(): boolean { return this.pumping !== null; }

  // ---- human intents ------------------------------------------------------------

  async startMatch(seed?: number): Promise<string | null> {
    const err = await this.command('cards.startMatch', seed !== undefined ? { seed } : {});
    if (!err) {
      const m = this.match();
      this.pendingEvents.push({ type: 'matchStarted', matchSeq: m?.matchSeq ?? 0 });
    }
    return err;
  }

  async mulligan(instanceIds: string[]): Promise<string | null> {
    return this.command('cards.mulligan', { playerId: this.humanPlayerId, instanceIds });
  }

  async playCard(instanceId: string, target?: PlayTarget): Promise<string | null> {
    return this.command('cards.playCard', {
      playerId: this.humanPlayerId, instanceId, ...targetParams(target),
    });
  }

  async attack(attackerInstanceId: string, target: PlayTarget): Promise<string | null> {
    return this.command('cards.attack', { playerId: this.humanPlayerId, attackerInstanceId, ...targetParams(target) });
  }

  async endTurn(): Promise<string | null> {
    return this.command('cards.endTurn', { playerId: this.humanPlayerId });
  }

  async concede(): Promise<string | null> {
    return this.command('cards.concede', { playerId: this.humanPlayerId });
  }

  // ---- AI driver ------------------------------------------------------------------

  /** The AI seat that must act now (mulligan or main phase), if any. */
  private aiSeatToAct(): CardsSeatInfo | null {
    const m = this.match();
    if (!m || m.finished) return null;
    if (m.phase === 'mulligan') {
      return this.seats.find((s) => s.isAi && !m.mulliganDone[s.playerId]) ?? null;
    }
    return this.seats.find((s) => s.isAi && s.playerId === m.activePlayer) ?? null;
  }

  /**
   * Perform one AI action now (tests + pacing driver). The AI
   * sees only its own projection; the action goes through the
   * same M0 command path as human actions. If the core rejects
   * the AI's choice (defense in depth — enumeration should be
   * exact), the fallback is a deterministic endTurn so the match
   * can never wedge (bridge #36 requirement 5).
   */
  async aiStepNow(): Promise<boolean> {
    const seat = this.aiSeatToAct();
    if (!seat) return false;
    const proj = this.projection(seat.playerId);
    if (!proj) return false;
    const action = chooseCardsAction(this.db, proj, seat.playerId);
    let err: string | null;
    switch (action.kind) {
      case 'mulligan': err = await this.command('cards.mulligan', { playerId: seat.playerId, instanceIds: action.instanceIds }); break;
      case 'play': err = await this.command('cards.playCard', { playerId: seat.playerId, instanceId: action.instanceId, ...targetParams(action.target) }); break;
      case 'attack': err = await this.command('cards.attack', { playerId: seat.playerId, attackerInstanceId: action.attackerInstanceId, ...targetParams(action.target) }); break;
      case 'concede': err = await this.command('cards.concede', { playerId: seat.playerId }); break;
      default: err = await this.command('cards.endTurn', { playerId: seat.playerId });
    }
    this.pendingEvents.push({ type: 'aiAction', playerId: seat.playerId, actionKind: action.kind });
    if (err) {
      this.errors.push({ message: `AI action ${action.kind} rejected (${err}); falling back to endTurn` });
      if (action.kind !== 'endTurn' && action.kind !== 'mulligan') {
        await this.command('cards.endTurn', { playerId: seat.playerId });
      } else if (action.kind === 'mulligan') {
        await this.command('cards.mulligan', { playerId: seat.playerId, instanceIds: [] });
      }
    }
    return true;
  }

  /** Fixed-step: pace AI actions; returns nothing (events via drainEvents). */
  step(): void {
    this.tick++;
    if (this.aiCooldown > 0) { this.aiCooldown--; return; }
    if (this.aiSeatToAct()) {
      this.aiCooldown = AI_TICK_INTERVAL;
      this.enqueue(async () => { await this.aiStepNow(); });
    }
  }

  drainEvents(): CardsEvent[] {
    const out = this.pendingEvents;
    this.pendingEvents = [];
    return out;
  }

  onLifecycle(): void { /* no input latches to reset */ }

  // ---- render sync ------------------------------------------------------------------

  /** Cards scenes are static backdrops; only the camera is placed. */
  syncRenderScene(renderScene: SceneData, cameraEntityId: string): void {
    const cam = renderScene.entities[cameraEntityId];
    if (!cam) return;
    const t = cam.components['Transform'] as Record<string, unknown> | undefined;
    if (t) t['position'] = { x: 0, y: 0, z: 10 };
  }

  // ---- save / load --------------------------------------------------------------------

  exportSaveSlice(): CardsSaveSlice {
    const w = cardsWorldOfScene(this.execState())!;
    return encodeCardsSaveSlice(w.match, w.matchSeq);
  }

  /**
   * Install a validated save slice. The replacement scene is
   * built and fully validated first (validateSceneData deep-
   * validates the cards world); only then is the executor
   * swapped. All-or-nothing: on any defect the live match is
   * untouched. Synchronous so GameRuntime.loadSave stays sync.
   */
  importSaveSlice(raw: unknown): string | null {
    const decoded = decodeCardsSaveSlice(raw, this.db);
    if (!decoded.ok) return decoded.error;
    const slice = decoded.slice;
    if (slice.match) {
      const seatIds = this.seats.map((s) => s.playerId).sort();
      const matchIds = slice.match.players.map((p) => p.playerId).sort();
      if (JSON.stringify(seatIds) !== JSON.stringify(matchIds)) {
        return `save match players [${matchIds.join(', ')}] do not match scene seats [${seatIds.join(', ')}]`;
      }
    }
    const next = structuredClone(this.execState());
    const world = cardsWorldOfScene(next)!;
    world.match = slice.match ? structuredClone(slice.match) : null;
    world.matchSeq = slice.matchSeq;
    try {
      validateSceneData(next);
    } catch (err) {
      return `save install refused: ${(err as Error).message}`;
    }
    this.executor = new CommandExecutor({
      initialScene: next, registry: builtinRegistry(), persistence: new MemoryPersistence(next),
      initialGrants: { player: ['scene.edit'] },
    });
    this.queue = [];
    this.hashCache = null;
    this.matchCache = null;
    this.matchCacheRevision = -1;
    this.lastFinished = this.match()?.finished ?? false;
    return null;
  }

  state(): {
    matchActive: boolean;
    finished: boolean;
    winner: string | null;
    view: CardsMatchView | null;
    seats: CardsSeatInfo[];
    humanPlayerId: string;
    revision: number;
    stateHash: string;
    matchHash: string | null;
    errors: { message: string }[];
  } {
    const m = this.match();
    return {
      matchActive: !!m && !m.finished,
      finished: m?.finished ?? false,
      winner: m?.winner ?? null,
      view: this.view(),
      seats: this.seatList,
      humanPlayerId: this.humanPlayerId,
      revision: this.revision,
      stateHash: this.stateHash(),
      matchHash: this.matchHashNow(),
      errors: [...this.errors],
    };
  }
}
