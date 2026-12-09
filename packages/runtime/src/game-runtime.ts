// Game runtime (M6): assembles physics (M31 Rapier), player controller,
// interaction, NPC agents, quests, triggers, game state and save/load into
// a playable loop. Fixed-step simulation; rendering is the caller's job
// (the runtime writes transforms into a render scene copy each frame).
//
// Scene contract:
// - One entity with PlayerStart (spawn). The runtime creates the player
//   avatar entity ("__player") + camera entity ("__camera") in the render
//   scene; they never enter editor scene state.
// - Entities with Interactable (+ optional Item) are interaction targets.
// - Entities with Npc become NPC agents; Quest components define quests.
// - Entities with Trigger (+ optional Collider isTrigger) fire on proximity
//   or physics sensor contact.
// - Entities with Collider/Rigidbody get physics bodies (M31 buildFromScene).

import type { EntityData, SceneData } from '@aether/engine-core';
import { chartEndUs, sampleHeight, type AnimClipInfo, type AnimStateMachineDef } from '@aether/engine-core';
import { AnimatorRuntime } from '@aether/animation';
import { PhysicsWorld, headingDegFromQuaternion } from '@aether/physics';
import { PlayerController, playerConfigFromScene } from './player.js';
import { GameState, parseSave, type QuestDef, type SaveData, type SaveStorage } from './game-state.js';
import { NpcAgent, buildNavGrid, type NpcConfig } from './npc-agent.js';
import type { InputFrame } from './input.js';
import { AudioEngine } from './audio.js';
import {
  CommandAdapter, ScriptExecutor, compileGraph, parseGraph,
  type ExecutionReport, type GraphDiagnostic, type GraphDocument, type ScriptEvent,
} from '@aether/scripting';
import { RuntimeCommandSink, createRuntimeHost, type RuntimeScriptBridge, type Vec3Like } from './scripting.js';
import type { ScriptSaveState } from './game-state.js';
import { TwoDSession, isTwoDScene } from './twod-session.js';
import { RpgSession, isRpgScene, rpgWorldOf, type RpgEvent } from './rpg-session.js';
import { CardsSession, isCardsScene, type CardsEvent } from './cards-session.js';
import { RacingSession, isRacingScene, type RacingSessionEvent } from './racing-session.js';
import { RtsSession, isRtsScene, type RtsSessionEvent } from './rts-session.js';
import {
  VoxelSession, isVoxelScene, runVoxelAutoBot, defaultVoxelBotPlan,
  type VoxelSessionEvent, type VoxelBotPlan, type VoxelBotResult, type VoxelView,
} from './voxel-session.js';
import type { DriverInput } from '@aether/physics';
import { buildRacingView, createAiDriver, type AiDriver, type RacingView } from '@aether/racing';
import {
  buildRtsHudView, runRtsAutoBot,
  type RtsBotPlan, type RtsBotResult, type RtsHudView,
} from '@aether/rts';
import {
  VoxelObjectiveTracker, buildVoxelHudView, decodeVoxelSaveSlice,
  encodeVoxelSaveSlice, freshVoxelObjectiveState, runVoxelObjectiveBot,
  validateVoxelObjectives,
  type VoxelHudView, type VoxelObjectiveBotResult, type VoxelObjectiveDef,
  type VoxelObjectiveState,
} from '@aether/voxel';
import {
  RhythmSession, isRhythmScene, runRhythmBot,
  type RhythmBotResult,
} from './rhythm-session.js';
import {
  buildRhythmView, botInputs, decodeRhythmSaveSlice, encodeRhythmSaveSlice, musicSchedule,
  type RhythmHudView,
} from '@aether/rhythm';

export const CAMERA2D_ENTITY_ID = '__camera2d';

export const PLAYER_ENTITY_ID = '__player';
export const CAMERA_ENTITY_ID = '__camera';
export const FIXED_DT = 1 / 60;

export type GameEvent =
  | { type: 'pickup'; entityId: string; itemId: string; count: number }
  | { type: 'interact'; entityId: string; kind: string }
  | { type: 'questComplete'; questId: string; title: string }
  | { type: 'trigger'; entityId: string; action: string; message: string }
  | { type: 'sceneSwitch'; targetScene: string }
  | { type: 'npcTalk'; entityId: string; displayName: string }
  | { type: 'message'; text: string }
  | { type: 'playerRespawn'; reason: 'fall' | 'enemy'; deaths: number }
  | { type: 'rpg'; kind: string; message?: string }
  | { type: 'cards'; kind: string; message?: string }
  | { type: 'racing'; kind: string; message?: string }
  | { type: 'rts'; kind: string; message?: string }
  | { type: 'voxel'; kind: string; message?: string };

export interface InteractTarget {
  entityId: string;
  kind: string;
  prompt: string;
  distance: number;
}

interface InteractableEntry {
  entityId: string;
  kind: string;
  itemId: string;
  prompt: string;
  range: number;
  once: boolean;
  position: { x: number; y: number; z: number };
}

interface TriggerEntry {
  entityId: string;
  action: string;
  message: string;
  questId: string;
  targetScene: string;
  radius: number;
  once: boolean;
  position: { x: number; y: number; z: number };
  inside: boolean;
}

export type RuntimePhase = 'running' | 'paused' | 'stopped';

/** M15: one graph's variable migration outcome during a script swap. */
export interface ScriptMigrationEntry {
  graphId: string;
  migratedVars: string[];
  droppedVars: string[];
  addedVars: string[];
  /** Old instance was halted; the new instance starts unhalted. */
  haltedReset: boolean;
}

/** M15-T01: hot-reload swap report (prepare -> quiesce -> swap -> dispose). */
export interface ScriptSwapReport {
  ok: boolean;
  swapId: number;
  /** Monotonic script plan version after the swap (unchanged on rejection). */
  planVersion: number;
  diagnostics: { graphId: string; diagnostics: GraphDiagnostic[] }[];
  rejected: { graphId: string; code: string; message: string }[];
  migrations: ScriptMigrationEntry[];
  disposedGraphIds: string[];
  addedGraphIds: string[];
  pendingEventsFlushed: number;
  disposeErrors: { graphId: string; message: string }[];
  planHashes: Record<string, string>;
  /** The single linearization point of the swap. */
  linearizationPoint: 'instances-map-swap';
}

/** Prepared (compiled + migration-validated) swap, not yet installed. */
export interface PreparedScriptSwap {
  ok: boolean;
  instances: Map<string, ScriptExecutor>;
  diagnostics: { graphId: string; diagnostics: GraphDiagnostic[] }[];
  rejected: { graphId: string; code: string; message: string }[];
  migrations: ScriptMigrationEntry[];
  planHashes: Record<string, string>;
}

export class GameRuntime {
  /**
   * M27: externally-registered (plugin) script nodes. When set, graphs
   * compile with the extra defs and executors route evaluations to the
   * handler (capability-gated plugin processes in Core Host). Runtimes
   * without extensions (exported player, preview worker) reject plugin
   * node types at compile time with UNSUPPORTED_NODE diagnostics —
   * explicit, never silent.
   */
  scriptExtensions: {
    nodeDefs: import('@aether/scripting').NodeDef[];
    handler: (req: import('@aether/scripting').ExternalNodeRequest) => Promise<import('@aether/scripting').ExternalNodeResult>;
  } | null = null;
  readonly state = new GameState();
  readonly events: GameEvent[] = [];
  phase: RuntimePhase = 'stopped';
  sceneId = '';
  player: PlayerController | null = null;
  npcs = new Map<string, NpcAgent>();
  /** Render scene: deep copy of the source scene + runtime entities. */
  renderScene: SceneData | null = null;
  /** Set when a sceneSwitch trigger fires; caller loads the target scene. */
  pendingSceneSwitch: string | null = null;
  audio: AudioEngine | null = null;
  /** Current objective text set by scripts (ui.setObjective). */
  objective = '';
  /** M14: graphs that failed to compile at load (disabled, never executed). */
  readonly scriptDiagnostics: { graphId: string; diagnostics: GraphDiagnostic[] }[] = [];
  /** M14: recent script execution reports (bounded, newest last). */
  readonly scriptReports: ExecutionReport[] = [];

  private world: PhysicsWorld | null = null;
  private interactables: InteractableEntry[] = [];
  private triggers: TriggerEntry[] = [];
  private accumulator = 0;
  private sourceScene: SceneData | null = null;
  private sfxLog: string[] = [];
  // M14 scripting
  private scriptInstances = new Map<string, ScriptExecutor>();
  private scriptChain: Promise<void> = Promise.resolve();
  // M15 hot reload
  private scriptPlanVersion = 0;
  private scriptSwapSeq = 0;
  private scriptSwapping = false;
  private pendingScriptEvents: ScriptEvent[] = [];
  private scriptCreatedCount = 0;
  private scriptDisposedCount = 0;
  private scriptOverrides = new Map<string, NonNullable<ScriptSaveState['transforms'][string]>>();
  /** M14-ACTION-03: persistent component-field overrides (entity|component|field -> value). */
  private scriptPersistentFields = new Map<string, unknown>();
  private eventSeq = 0;
  private stepCount = 0;
  private drainedEvents = 0;
  private loadCount = 0;
  private lastInput: InputFrame | null = null;
  // G3 skeletal animation: deterministic animator runtimes per entity.
  private animators = new Map<string, AnimatorRuntime>();
  // G2 2D pipeline: platformer session when the scene is 2D.
  twoD: TwoDSession | null = null;
  // G1 RPG: RPG session when the scene is an RPG scene (checked
  // before 2D — RPG scenes also carry Tilemap/Camera2D content).
  rpg: RpgSession | null = null;
  // G4 cards: card-match session when the scene is a cards scene
  // (checked first — cards scenes are standalone table scenes).
  cards: CardsSession | null = null;
  // G5 racing: race session when the scene is a racing scene
  // (3D track scene with settings.racing + RacingEntry entities).
  racing: RacingSession | null = null;
  private racingStepPromise: Promise<void> | null = null;
  // G5 U3: per-racer AI drivers (rebuilt when raceSeq/track change)
  // and the in-flight save-slice install (physics rebuild is async).
  private racingDrivers = new Map<string, AiDriver>();
  private racingDriverKey = '';
  private racingRestorePromise: Promise<string | null> | null = null;
  // G8 RTS: tower-defense session when the scene carries an
  // RtsMatch anchor component. The session owns the fixed-step
  // simulation; settings.autoBot='rts' hands stepping to the
  // deterministic @aether/rts autoBot (it drives stepOnce itself,
  // so the runtime fixed step only syncs rendering while the bot
  // runs — the command/step sequence is then identical in Node
  // and the browser, matchHash included).
  rts: RtsSession | null = null;
  private rtsStepPromise: Promise<void> | null = null;
  private rtsBotPromise: Promise<RtsBotResult> | null = null;
  private rtsBotResult: RtsBotResult | null = null;
  private rtsPreview: { defId: string; cell: number } | null = null;
  private rtsRangeRing: { cell: number; range: number; ok: boolean | null } | null = null;
  // G6 voxel streaming: session when the scene carries a
  // VoxelWorld anchor component. The session owns streaming +
  // meshing budgets; settings.autoBot='voxel' hands stepping
  // to the deterministic voxel autoBot (it drives stepOnce
  // itself, so the runtime fixed step only syncs rendering
  // while the bot runs — the command/step sequence is then
  // identical in Node and the browser, worldHash included).
  voxel: VoxelSession | null = null;
  private voxelStepPromise: Promise<void> | null = null;
  private voxelBotPromise: Promise<VoxelBotResult | VoxelObjectiveBotResult> | null = null;
  private voxelBotResult: VoxelBotResult | null = null;
  // G6 U3: objective tracker fed from committed session events
  // (exactly-once settlement); defs come from
  // settings.voxelSample.objectives at scene load.
  private voxelTracker: VoxelObjectiveTracker | null = null;
  private voxelObjectiveDefs: VoxelObjectiveDef[] = [];
  private voxelObjectiveBotResult: VoxelObjectiveBotResult | null = null;
  // G10 rhythm: session when the scene carries settings.rhythm
  // with a database. The session owns the logical song clock
  // (fixed 5000us ticks through M0 sessionStep batches);
  // settings.autoBot='rhythm' runs the deterministic bot clear.
  rhythm: RhythmSession | null = null;
  private rhythmStepPromise: Promise<void> | null = null;
  // Wall-clock anchor for manual input stamping: the session
  // clock advances in frame-sized chunks, so stamping inputs
  // at the last advanced timeUs quantizes them to frame
  // boundaries (a 200ms error at 5fps). Inputs are stamped at
  // anchorTimeUs + wall elapsed since the anchor, which keeps
  // manual timing accurate at any frame rate. The stamped
  // tUs enters the input log verbatim, so judgement/replay
  // determinism is unchanged (bot/replay use explicit tUs).
  private rhythmAnchorWallMs = 0;
  private rhythmAnchorTimeUs = 0;
  private rhythmBotPromise: Promise<RhythmBotResult> | null = null;
  private rhythmBotResult: RhythmBotResult | null = null;
  private animationClipMap = new Map<string, AnimClipInfo[]>();
  /** Explicit animation setup failures (never silent). */
  readonly animationErrors: { entityId: string; message: string }[] = [];
  private npcPrevPos = new Map<string, { x: number; z: number }>();
  /** Root-motion delta consumed by the player animator last fixed step. */
  lastRootDelta = { x: 0, y: 0, z: 0 };

  /** Register clip metadata for an asset (from glTF inspection). */
  registerAnimationClips(assetId: string, clips: AnimClipInfo[]): void {
    this.animationClipMap.set(assetId, clips);
  }

  animatorState(entityId: string): { state: string; stateTime: number; params: Record<string, number | boolean>; history: string[] } | null {
    if (this.rpg && entityId === PLAYER_ENTITY_ID) {
      const s = this.rpg.animatorState();
      return s ? { state: s.state, stateTime: 0, params: s.params, history: s.history } : null;
    }
    if (this.twoD && entityId === PLAYER_ENTITY_ID) {
      const s = this.twoD.animatorState();
      return s ? { state: s.state, stateTime: 0, params: s.params, history: s.history } : null;
    }
    const rt = this.animators.get(entityId);
    if (!rt) return null;
    return { state: rt.state, stateTime: rt.time, params: rt.paramsSnapshot(), history: rt.history.map((h) => h.state) };
  }

  /** G2: public 2D session state (null for 3D scenes). */
  twoDState(): ReturnType<TwoDSession['state']> | null {
    return this.twoD ? this.twoD.state() : null;
  }

  /** G1: public RPG session state (null for non-RPG scenes). */
  rpgState(): ReturnType<RpgSession['state']> | null {
    return this.rpg ? this.rpg.state() : null;
  }

  /** G1: drain queued RPG commands (tests/UI await this). */
  async rpgPump(): Promise<void> {
    if (this.rpg) await this.rpg.pump();
  }

  /** G4: public cards session state (null for non-cards scenes). */
  cardsState(): ReturnType<CardsSession['state']> | null {
    return this.cards ? this.cards.state() : null;
  }

  /** G4: drain queued cards commands (tests/UI await this). */
  async cardsPump(): Promise<void> {
    if (this.cards) await this.cards.pump();
  }

  /** G5: public racing session state (null for non-racing scenes). */
  racingState(): ReturnType<RacingSession['state']> | null {
    return this.racing ? this.racing.state() : null;
  }

  /** G5: await the in-flight racing fixed step (tests/UI await this). */
  async racingPump(): Promise<void> {
    if (this.racingRestorePromise) await this.racingRestorePromise;
    if (this.racingStepPromise) await this.racingStepPromise;
  }

  /** G5: HUD view model for the human racer (null for non-racing scenes). */
  racingView(): RacingView | null {
    if (!this.racing) return null;
    const race = this.racing.race();
    if (!race) return null;
    const displayNames: Record<string, string> = {};
    for (const e of this.racing.entryList) displayNames[e.racerId] = e.displayName;
    const vehicles: Record<string, { speedKmh: number; position: { x: number; z: number }; headingDeg: number }> = {};
    for (const [id, v] of Object.entries(this.racing.state().vehicles)) {
      vehicles[id] = {
        speedKmh: v.speedKmh,
        position: { x: v.position.x, z: v.position.z },
        headingDeg: headingDegFromQuaternion(v.quaternion),
      };
    }
    const checkpointPositions: Record<string, { x: number; z: number }> = {};
    for (const cp of this.racing.currentTrack?.checkpoints ?? []) {
      checkpointPositions[cp.id] = { x: cp.position.x, z: cp.position.z };
    }
    return buildRacingView(race, vehicles, this.racing.humanRacerId, {
      displayNames,
      nowStep: this.racing.mirrorStep,
      countdownLeft: this.racing.countdownLeftLive,
      checkpointPositions,
    });
  }

  /**
   * G5 U5: HUD pause button path. Toggles the authoritative race
   * pause through the same session calls the keyboard 'pause'
   * action uses in step() (racing.pause / racing.resume M0
   * commands); returns the core rejection message or null.
   */
  async racingTogglePause(): Promise<string | null> {
    if (!this.racing) return 'no racing session';
    return this.racing.isPaused ? this.racing.resume() : this.racing.pause();
  }

  /**
   * G5 U5: HUD respawn button path. Manual respawn of the human
   * racer via the session API (racing.respawn M0 command +
   * teleport to the last passed checkpoint); returns the core
   * rejection message or null.
   */
  async racingRespawnHuman(): Promise<string | null> {
    if (!this.racing) return 'no racing session';
    return this.racing.respawn(this.racing.humanRacerId);
  }

  /** G8: public RTS session state (null for non-RTS scenes). */
  rtsState(): (ReturnType<RtsSession['state']> & { bot: RtsBotResult | null; botRunning: boolean }) | null {
    if (!this.rts) return null;
    return {
      ...this.rts.state(),
      bot: this.rtsBotResult ? structuredClone(this.rtsBotResult) : null,
      botRunning: this.rtsBotPromise !== null && this.rtsBotResult === null,
    };
  }

  /** G8: await the in-flight RTS fixed step (tests/UI await this). */
  async rtsPump(): Promise<void> {
    if (this.rtsStepPromise) await this.rtsStepPromise;
  }

  /** G8: HUD view model (buildRtsHudView; null for non-RTS scenes). */
  rtsHudView(): RtsHudView | null {
    if (!this.rts) return null;
    return buildRtsHudView(this.rts.rtsView(), this.rts.database, {
      match: this.rts.match(),
      ...(this.rtsPreview ? { preview: this.rtsPreview } : {}),
    });
  }

  /** G8: placement preview candidate (HUD hover/selection). */
  rtsSetPreview(defId: string | null, cell: number): void {
    this.rtsPreview = defId ? { defId, cell } : null;
    this.syncRenderScene();
  }

  /** G8: 3D range ring (placement preview or selected tower). */
  rtsSetRangeRing(ring: { cell: number; range: number; ok: boolean | null } | null): void {
    this.rtsRangeRing = ring;
    this.syncRenderScene();
  }

  private async rtsPlayerCommand(
    run: (session: RtsSession) => Promise<{ ok: boolean; code?: string; message?: string }>,
  ): Promise<string | null> {
    if (!this.rts) return 'no rts session';
    await this.rtsPump();
    const r = await run(this.rts);
    this.translateRtsEvents(this.rts.drainEvents());
    this.syncRenderScene();
    return r.ok ? null : (r.message ?? r.code ?? 'rts command rejected');
  }

  /** G8 U5: HUD build button path (rts.buildTower M0 command). */
  async rtsBuild(defId: string, cell: number): Promise<string | null> {
    return this.rtsPlayerCommand((s) => s.buildTower(defId, cell));
  }

  /** G8 U5: HUD sell button path (rts.sellTower M0 command). */
  async rtsSell(instanceId: string): Promise<string | null> {
    return this.rtsPlayerCommand((s) => s.sellTower(instanceId));
  }

  /** G8 U5: HUD upgrade button path (rts.upgradeTower M0 command). */
  async rtsUpgrade(instanceId: string): Promise<string | null> {
    return this.rtsPlayerCommand((s) => s.upgradeTower(instanceId));
  }

  /** G8 U5: HUD start-wave button path (rts.startWave M0 command). */
  async rtsStartWave(): Promise<string | null> {
    return this.rtsPlayerCommand((s) => s.startWave());
  }

  /** G8 U5: HUD pause button path (rts.pause / rts.resume M0). */
  async rtsTogglePause(): Promise<string | null> {
    if (!this.rts) return 'no rts session';
    return this.rtsPlayerCommand((s) => (s.phase === 'paused' ? s.resume() : s.pause()));
  }

  /** G6: public voxel session state (null for non-voxel scenes). */
  voxelState(): (ReturnType<VoxelSession['state']> & {
    bot: VoxelBotResult | null;
    objectiveBot: VoxelObjectiveBotResult | null;
    botRunning: boolean;
    objectives: VoxelObjectiveState | null;
    settled: boolean;
  }) | null {
    if (!this.voxel) return null;
    return {
      ...this.voxel.state(),
      bot: this.voxelBotResult ? structuredClone(this.voxelBotResult) : null,
      objectiveBot: this.voxelObjectiveBotResult ? structuredClone(this.voxelObjectiveBotResult) : null,
      botRunning: this.voxelBotPromise !== null
        && this.voxelBotResult === null && this.voxelObjectiveBotResult === null,
      objectives: this.voxelTracker ? this.voxelTracker.state() : null,
      settled: this.voxelTracker?.settled ?? false,
    };
  }

  /** G6: HUD view model (null for non-voxel scenes). */
  voxelView(): VoxelView | null {
    return this.voxel ? this.voxel.voxelView() : null;
  }

  /** G6 U3: player HUD view model (buildVoxelHudView). */
  voxelHudView(): VoxelHudView | null {
    if (!this.voxel) return null;
    return buildVoxelHudView(this.voxel.voxelView(), this.voxel.database, {
      ...(this.voxelTracker
        ? { objectives: { defs: this.voxelObjectiveDefs, state: this.voxelTracker.state() } }
        : {}),
    });
  }

  /** G6 U3: objective state snapshot (null without objectives). */
  voxelObjectives(): VoxelObjectiveState | null {
    return this.voxelTracker ? this.voxelTracker.state() : null;
  }

  /** G10: public rhythm session state (null for non-rhythm scenes). */
  rhythmState(): (ReturnType<RhythmSession['state']> & {
    bot: RhythmBotResult | null;
    botRunning: boolean;
    anchorTimeUs: number;
    anchorAgeMs: number;
  }) | null {
    if (!this.rhythm) return null;
    return {
      ...this.rhythm.state(),
      bot: this.rhythmBotResult ? structuredClone(this.rhythmBotResult) : null,
      botRunning: this.rhythmBotPromise !== null && this.rhythmBotResult === null,
      anchorTimeUs: this.rhythmAnchorTimeUs,
      anchorAgeMs: Math.round(performance.now() - this.rhythmAnchorWallMs),
    };
  }

  /** G10: player HUD view model (buildRhythmView). */
  rhythmHudView(): RhythmHudView | null {
    if (!this.rhythm) return null;
    const session = this.rhythm;
    const play = session.play();
    const chartId = play?.chartId ?? session.database.charts[0]?.id;
    const chart = session.database.charts.find((c) => c.id === chartId);
    if (!chart) return null;
    return buildRhythmView(chart, play, session.currentTimeUs, session.database.rules.health.max);
  }

  /** G10: await in-flight rhythm work (tests/UI await this). */
  async rhythmPump(): Promise<void> {
    if (this.rhythmStepPromise) await this.rhythmStepPromise;
    if (this.rhythmBotPromise) await this.rhythmBotPromise;
  }

  /** G10: HUD start path (rhythm.startPlay M0). */
  async rhythmStart(chartId: string, calibrationUs = 0): Promise<string | null> {
    if (!this.rhythm) return 'no rhythm session';
    await this.rhythmPump();
    const err = await this.rhythm.startPlay(chartId, calibrationUs);
    if (!err) {
      this.rhythmAnchorWallMs = performance.now();
      this.rhythmAnchorTimeUs = this.rhythm.currentTimeUs;
    }
    return err;
  }

  /**
   * G10: advance the rhythm session to its wall-anchored
   * target. Called from step() per frame and from
   * rhythmTimerTick() on a host timer, so the song clock
   * keeps real-time pace even when the host frame loop
   * stalls (headless compositor, background tab throttling
   * rAF). Catch-up is capped at 2s per advance; beyond that
   * the anchor resets so the song effectively pauses
   * instead of spiralling. Advancing by frameDt alone would
   * let the song fall behind wall time (slow-motion) and
   * stamp manual inputs late against a lagging timeline.
   */
  rhythmAdvanceStep(frameDt: number): void {
    if (!this.rhythm || this.rhythmStepPromise) return;
    const session = this.rhythm;
    const nowMs = performance.now();
    let targetUs = this.rhythmAnchorTimeUs + Math.round((nowMs - this.rhythmAnchorWallMs) * 1000);
    if (targetUs - session.currentTimeUs > 2000000 || targetUs < session.currentTimeUs) {
      this.rhythmAnchorWallMs = nowMs;
      this.rhythmAnchorTimeUs = session.currentTimeUs;
      targetUs = session.currentTimeUs + Math.round(Math.min(frameDt, 0.25) * 1000000);
    }
    const run = session.advanceTo(targetUs).then(() => {
      this.rhythmAnchorWallMs = performance.now();
      this.rhythmAnchorTimeUs = session.currentTimeUs;
      this.syncRenderScene();
    });
    this.rhythmStepPromise = run;
    void run.finally(() => {
      if (this.rhythmStepPromise === run) this.rhythmStepPromise = null;
    });
  }

  /** G10: host-timer entry (see rhythmAdvanceStep). */
  rhythmTimerTick(): void {
    if (this.phase !== 'running') return;
    if (this.sourceScene?.settings?.['autoBot'] === 'rhythm') return;
    this.rhythmAdvanceStep(0.05);
  }

  /**
   * G10: HUD key input. Stamped on the logical song clock via
   * the wall anchor (see rhythmAnchorWallMs): tUs = session
   * time at the last completed advance + wall time elapsed
   * since, clamped to never precede the session clock.
   */
  rhythmInput(lane: number, kind: 'down' | 'up'): void {
    if (!this.rhythm) return;
    const elapsedUs = Math.round((performance.now() - this.rhythmAnchorWallMs) * 1000);
    const tUs = Math.max(this.rhythm.currentTimeUs, this.rhythmAnchorTimeUs + elapsedUs);
    this.rhythm.scheduleInput({ tUs, lane, kind });
  }

  /**
   * G10: procedural music schedule for presentation-layer audio.
   * The player schedules WebAudio from these logical times;
   * judgement never reads the audio clock.
   */
  rhythmMusic(chartId: string): { events: ReturnType<typeof musicSchedule>; endUs: number } | null {
    if (!this.rhythm) return null;
    const chart = this.rhythm.database.charts.find((c) => c.id === chartId);
    if (!chart) return null;
    return { events: musicSchedule(chart), endUs: chartEndUs(chart) };
  }

  private ensureRhythmBot(): void {
    if (this.rhythmBotPromise || !this.rhythm) return;
    const session = this.rhythm;
    const chartId = (this.sourceScene?.settings?.['rhythmChart'] as string | undefined)
      ?? session.database.charts[0]?.id;
    if (!chartId) return;
    const chart = session.database.charts.find((c) => c.id === chartId);
    if (!chart) return;
    this.rhythmBotPromise = runRhythmBot(session, chartId, botInputs(chart, { seed: 7, jitterUs: 20000 }))
      .then((result) => {
        this.rhythmBotResult = result;
        this.syncRenderScene();
        return result;
      });
  }

  /** G6: await the in-flight voxel fixed step (tests/UI await this). */
  async voxelPump(): Promise<void> {
    if (this.voxelStepPromise) await this.voxelStepPromise;
    if (this.voxelBotPromise) await this.voxelBotPromise;
  }

  private async voxelIntentCommand(queue: (session: VoxelSession) => string | null): Promise<string | null> {
    if (!this.voxel) return 'no voxel session';
    await this.voxelPump();
    const editId = queue(this.voxel);
    if (!editId) return 'no targeted block';
    await this.voxel.stepOnce();
    this.translateVoxelEvents(this.voxel.drainEvents());
    this.syncRenderScene();
    const rej = this.voxel.rejections.find((r) => r.editId === editId);
    return rej ? `${rej.code}: ${rej.message}` : null;
  }

  /** G6: HUD mine button path (voxel.sessionStep M0 batch). */
  async voxelMineTarget(): Promise<string | null> {
    return this.voxelIntentCommand((s) => s.queueMineTarget());
  }

  /** G6: HUD place button path (voxel.sessionStep M0 batch). */
  async voxelPlaceTarget(block?: number): Promise<string | null> {
    return this.voxelIntentCommand((s) => s.queuePlaceTarget(block));
  }

  /** G6: select the block placed by the place action. */
  voxelSetSelectedBlock(blockId: number): void {
    this.voxel?.setSelectedBlock(blockId);
  }

  private buildAnimator(entityId: string, animator: Record<string, unknown> | undefined, assetId: string): void {
    if (!animator) return;
    const clips = this.animationClipMap.get(assetId);
    const sm = animator['stateMachine'] as AnimStateMachineDef | null;
    const directClip = typeof animator['clip'] === 'string' ? animator['clip'] : '';
    if (!sm && !directClip) return;
    if (!clips) {
      this.animationErrors.push({ entityId, message: `no clip metadata registered for asset '${assetId}' (animation disabled for this entity)` });
      return;
    }
    try {
      const def: AnimStateMachineDef = sm ?? {
        initialState: 'play',
        parameters: [],
        states: [{ name: 'play', clip: directClip, loop: true }],
        transitions: [],
      };
      const rt = new AnimatorRuntime(def, clips);
      rt.playing = animator['playing'] !== false;
      rt.speed = typeof animator['speed'] === 'number' ? animator['speed'] : 1;
      rt.rootMotion = animator['rootMotion'] === true;
      const params = (animator['parameters'] ?? {}) as Record<string, number | boolean>;
      for (const [k, v] of Object.entries(params)) {
        try { rt.setParam(k, v); } catch (e) { this.animationErrors.push({ entityId, message: (e as Error).message }); }
      }
      const cs = animator['currentState'];
      if (typeof cs === 'string' && cs !== '' && cs !== rt.state) rt.play(cs, 0);
      this.animators.set(entityId, rt);
    } catch (e) {
      this.animationErrors.push({ entityId, message: (e as Error).message });
    }
  }

  private updateAnimators(dt: number): void {
    const player = this.player!;
    const driveRoot = this.sourceScene?.settings?.['rootMotionDrive'] === true;
    for (const [entityId, rt] of this.animators) {
      if (entityId === PLAYER_ENTITY_ID) {
        try { rt.setParam('speed', player.speed); } catch { /* param absent */ }
        try { rt.setParam('grounded', player.grounded); } catch { /* param absent */ }
        try { rt.setParam('verticalVelocity', player.verticalVelocity); } catch { /* param absent */ }
        if (player.justJumped) {
          try { rt.setTrigger('jump'); } catch { /* no jump trigger */ }
        }
      } else if (this.npcs.has(entityId)) {
        const npc = this.npcs.get(entityId)!;
        const prev = this.npcPrevPos.get(entityId) ?? { x: npc.position.x, z: npc.position.z };
        const moved = Math.hypot(npc.position.x - prev.x, npc.position.z - prev.z);
        this.npcPrevPos.set(entityId, { x: npc.position.x, z: npc.position.z });
        try { rt.setParam('speed', dt > 0 ? moved / dt : 0); } catch { /* param absent */ }
        try { rt.setParam('grounded', true); } catch { /* param absent */ }
      }
      const tick = rt.update(dt);
      const ent = this.renderScene?.entities[entityId];
      if (ent) {
        const anim = ent.components['Animator'] ?? (ent.components['Animator'] = {});
        anim['currentState'] = tick.state;
        anim['animStateTime'] = tick.stateTime;
        anim['animBlends'] = tick.blends.map((b) => ({ clip: b.clip, weight: b.weight, time: b.time }));
        anim['parameters'] = rt.paramsSnapshot();
      }
      if (entityId === PLAYER_ENTITY_ID) {
        this.lastRootDelta = rt.consumeRootDelta();
        if (driveRoot && rt.rootMotion && player.grounded && player.speed > 0 && dt > 0) {
          // Root-motion drive: commanded speed follows the clip's root
          // speed so feet and displacement agree (clamped for safety).
          const rootSpeed = Math.hypot(this.lastRootDelta.x, this.lastRootDelta.z) / dt;
          const base = player.speed / Math.max(player.speedScale, 1e-6);
          player.speedScale = Math.min(3, Math.max(0.25, rootSpeed / base));
        } else if (!driveRoot) {
          player.speedScale = 1;
        }
      } else {
        rt.consumeRootDelta();
      }
    }
  }

  async load(scene: SceneData, opts?: { keepState?: boolean; animationClips?: Map<string, AnimClipInfo[]> }): Promise<void> {
    // G1: scene-switch carry is validated BEFORE the old session is
    // disposed — an incompatible carry (items/quests referencing
    // definitions the target scene lacks) refuses the switch with
    // the old scene still playable, never a silent state loss.
    let rpgCarry: ReturnType<RpgSession['exportCarry']> | null = null;
    if (this.rpg && opts?.keepState && isRpgScene(scene)) {
      if (this.rpg.battle) throw new Error('scene switch refused: RPG battle in progress');
      rpgCarry = this.rpg.exportCarry();
      const carryError = RpgSession.validateCarry(rpgCarry, rpgWorldOf(scene)!.database!);
      if (carryError) throw new Error(`scene switch refused: RPG carry incompatible: ${carryError}`);
    }
    this.disposeWorld();
    if (opts?.animationClips) {
      for (const [k, v] of opts.animationClips) this.animationClipMap.set(k, v);
    }
    this.animators.clear();
    this.animationErrors.length = 0;
    this.npcPrevPos.clear();
    this.sourceScene = structuredClone(scene);
    this.sceneId = scene.sceneId;
    this.renderScene = structuredClone(scene);
    this.pendingSceneSwitch = null;
    this.accumulator = 0;
    if (!opts?.keepState) {
      this.state.inventory.clear();
      this.state.quests.clear();
      this.state.flags.clear();
      this.state.consumedInteractables.clear();
      this.state.firedTriggers.clear();
      this.state.playTimeSec = 0;
    }

    // Quests from scene components.
    for (const e of Object.values(scene.entities)) {
      const q = e.components['Quest'];
      if (q) {
        const def: QuestDef = {
          questId: String(q['questId'] ?? e.id),
          title: String(q['title'] ?? 'Quest'),
          objectiveKind: (q['objectiveKind'] as QuestDef['objectiveKind']) ?? 'collect',
          targetId: String(q['targetId'] ?? ''),
          count: typeof q['count'] === 'number' ? q['count'] : 1,
          rewardItemId: String(q['rewardItemId'] ?? ''),
        };
        this.state.registerQuest(def);
      }
    }

    // G4 cards: standalone table scene — session + static backdrop
    // render; a fresh match auto-starts when the scene carries none.
    this.cards = null;
    if (isCardsScene(scene)) {
      this.renderScene = structuredClone(scene);
      this.renderScene.entities[CAMERA2D_ENTITY_ID] = {
        id: CAMERA2D_ENTITY_ID, name: 'Camera2D', parentId: null, tags: [],
        components: {
          Transform: { position: { x: 0, y: 0, z: 10 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          Camera2D: { zoom: 1, viewHeight: 12, followEntityId: '', smoothing: 0, bounds: null, offsetX: 0, offsetY: 0 },
        },
      };
      const session = new CardsSession(scene);
      this.cards = session;
      this.phase = 'running';
      this.syncRenderScene();
      if (!session.match() || session.match()?.finished) {
        void session.startMatch().then(() => session.pump());
      }
      return;
    }

    // G5 racing: 3D track scene — session owns physics vehicles +
    // M0 race state; a fresh race auto-starts on the first track
    // when the scene carries no in-progress race.
    this.racing = null;
    this.racingDrivers.clear();
    this.racingDriverKey = '';
    this.racingRestorePromise = null;
    if (isRacingScene(scene)) {
      this.renderScene = structuredClone(scene);
      this.renderScene.entities[CAMERA_ENTITY_ID] = {
        id: CAMERA_ENTITY_ID, name: 'Game Camera', parentId: null, tags: [],
        components: {
          Transform: { position: { x: 0, y: 4, z: -10 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          // The renderer drives its camera from the first entity
          // carrying a Camera component (same as the player
          // branch below); without it the chase-camera Transform
          // written by RacingSession.syncRenderScene is ignored.
          Camera: { fov: 62, near: 0.1, far: 800 },
        },
      };
      const session = new RacingSession(scene);
      this.racing = session;
      this.phase = 'running';
      await session.init();
      this.syncRenderScene();
      this.loadCount++;
      this.dispatchScriptEvent({ eventId: `start:${this.sceneId}:${this.loadCount}`, type: 'start', payload: {} });
      return;
    }

    // G8 RTS: tower-defense scene (RtsMatch anchor component with
    // database + match). The session simulates in fixed steps and
    // writes every authoritative change through M0 commands; the
    // render scene gets a top-down camera the session positions.
    this.rts = null;
    this.rtsStepPromise = null;
    this.rtsBotPromise = null;
    this.rtsBotResult = null;
    this.rtsPreview = null;
    this.rtsRangeRing = null;
    // Voxel session reset lives here (before the RTS branch
    // returns) so a voxel -> rts scene switch can never leave
    // a stale voxel session driving step().
    this.voxel = null;
    this.voxelStepPromise = null;
    this.voxelBotPromise = null;
    this.voxelBotResult = null;
    this.voxelTracker = null;
    this.voxelObjectiveDefs = [];
    this.voxelObjectiveBotResult = null;
    this.rhythm = null;
    this.rhythmStepPromise = null;
    this.rhythmBotPromise = null;
    this.rhythmBotResult = null;
    if (isRtsScene(scene)) {
      this.renderScene = structuredClone(scene);
      this.renderScene.entities[CAMERA_ENTITY_ID] = {
        id: CAMERA_ENTITY_ID, name: 'Game Camera', parentId: null, tags: [],
        components: {
          Transform: { position: { x: 0, y: 30, z: 20 }, rotation: { x: -57, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          Camera: { fov: 55, near: 0.1, far: 400 },
        },
      };
      const session = new RtsSession(scene);
      this.rts = session;
      this.phase = 'running';
      this.syncRenderScene();
      this.loadCount++;
      this.dispatchScriptEvent({ eventId: `start:${this.sceneId}:${this.loadCount}`, type: 'start', payload: {} });
      return;
    }

    // G6 voxel streaming: voxel scene (VoxelWorld anchor
    // component with a world database). The session streams
    // chunks around the observer and writes edits through M0
    // commands; the render scene gets chunk mesh entities +
    // a first-person camera the session positions.
    if (isVoxelScene(scene)) {
      this.renderScene = structuredClone(scene);
      this.renderScene.entities[CAMERA_ENTITY_ID] = {
        id: CAMERA_ENTITY_ID, name: 'Game Camera', parentId: null, tags: [],
        components: {
          Transform: { position: { x: 0.5, y: 14, z: 0.5 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          Camera: { fov: 70, near: 0.1, far: 600 },
        },
      };
      const session = new VoxelSession(scene);
      this.voxel = session;
      // G6 U3: objective definitions ride in the sample
      // settings; invalid definitions fail the load closed
      // (named VOX_OBJ_* problems), mirroring the session's
      // refusal of an invalid world.
      const sampleSettings = scene.settings?.['voxelSample'] as { objectives?: unknown } | undefined;
      if (sampleSettings?.objectives !== undefined) {
        const problems = validateVoxelObjectives(sampleSettings.objectives, session.database);
        if (problems.length > 0) {
          throw new Error(`voxel objectives invalid: ${problems.join('; ')}`);
        }
        this.voxelObjectiveDefs = structuredClone(sampleSettings.objectives) as VoxelObjectiveDef[];
        this.voxelTracker = new VoxelObjectiveTracker(this.voxelObjectiveDefs, session.database);
      }
      this.phase = 'running';
      this.syncRenderScene();
      this.loadCount++;
      this.dispatchScriptEvent({ eventId: `start:${this.sceneId}:${this.loadCount}`, type: 'start', payload: {} });
      return;
    }

    // G10 rhythm: rhythm scene (settings.rhythm with a
    // database). The session owns the logical song clock and
    // writes every play change through M0 commands; the HUD
    // renders from buildRhythmView.
    if (isRhythmScene(scene)) {
      this.renderScene = structuredClone(scene);
      this.renderScene.entities[CAMERA_ENTITY_ID] = {
        id: CAMERA_ENTITY_ID, name: 'Game Camera', parentId: null, tags: [],
        components: {
          Transform: { position: { x: 0, y: 2, z: 6 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          Camera: { fov: 55, near: 0.1, far: 100 },
        },
      };
      this.rhythm = new RhythmSession(scene);
      this.phase = 'running';
      this.syncRenderScene();
      this.loadCount++;
      this.dispatchScriptEvent({ eventId: `start:${this.sceneId}:${this.loadCount}`, type: 'start', payload: {} });
      return;
    }

    // G1: RPG scenes run the RPG session (M0-backed authoritative
    // state + top-down overworld). Checked before 2D because RPG
    // scenes also carry Tilemap/Camera2D content.
    this.rpg = null;
    if (isRpgScene(scene)) {
      this.rpg = new RpgSession(scene);
      if (rpgCarry) {
        const carryError = this.rpg.applyCarry(rpgCarry);
        if (carryError) throw new Error(`RPG carry install failed: ${carryError}`);
      }
      const leader = Object.values(scene.entities).find((e) => e.components['RpgActor'])!;
      const startEntity = Object.values(scene.entities).find((e) => e.components['PlayerStart']) ?? leader;
      const spawnPos = this.rpg.position;
      const avatar: EntityData = {
        id: PLAYER_ENTITY_ID, name: 'Player', parentId: null, tags: ['player'],
        components: {
          Transform: { position: { x: spawnPos.x, y: spawnPos.y, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          ...(startEntity?.components['SpriteRenderer'] ? { SpriteRenderer: structuredClone(startEntity.components['SpriteRenderer']) } : {}),
          ...(startEntity?.components['Animator'] ? { Animator: structuredClone(startEntity.components['Animator']) } : {}),
          ...(startEntity?.components['Collider2D'] ? { Collider2D: structuredClone(startEntity.components['Collider2D']) } : {}),
        },
      };
      this.renderScene.entities[PLAYER_ENTITY_ID] = avatar;
      if (this.renderScene.entities[leader.id]) this.renderScene.entities[leader.id]!.visible = false;
      if (startEntity.id !== leader.id && this.renderScene.entities[startEntity.id]) {
        this.renderScene.entities[startEntity.id]!.visible = false;
      }
      const camEntity = Object.values(scene.entities).find((e) => e.components['Camera2D']);
      this.renderScene.entities[CAMERA2D_ENTITY_ID] = {
        id: CAMERA2D_ENTITY_ID, name: 'Game Camera 2D', parentId: null, tags: [],
        components: {
          Transform: { position: { x: spawnPos.x, y: spawnPos.y, z: 10 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          Camera2D: camEntity ? structuredClone(camEntity.components['Camera2D']!) : { zoom: 1, viewHeight: 12, followEntityId: '__player', smoothing: 0.12, bounds: null, offsetX: 0, offsetY: 0 },
        },
      };
      this.interactables = [];
      this.triggers = [];
      this.initScripts(scene);
      this.phase = 'running';
      this.syncRenderScene();
      this.loadCount++;
      this.dispatchScriptEvent({ eventId: `start:${this.sceneId}:${this.loadCount}`, type: 'start', payload: {} });
      return;
    }

    // G2: 2D scenes run the platformer session instead of the Rapier
    // world. Quests (above), scripts, save/load and events stay shared.
    this.twoD = null;
    if (isTwoDScene(scene)) {
      this.twoD = new TwoDSession(scene);
      const startEntity = Object.values(scene.entities).find((e) => e.components['PlayerStart']);
      const spawnPos = this.twoD.playerPos;
      const avatar: EntityData = {
        id: PLAYER_ENTITY_ID, name: 'Player', parentId: null, tags: ['player'],
        components: {
          Transform: { position: { x: spawnPos.x, y: spawnPos.y, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          ...(startEntity?.components['SpriteRenderer'] ? { SpriteRenderer: structuredClone(startEntity.components['SpriteRenderer']) } : {}),
          ...(startEntity?.components['Animator'] ? { Animator: structuredClone(startEntity.components['Animator']) } : {}),
          ...(startEntity?.components['Collider2D'] ? { Collider2D: structuredClone(startEntity.components['Collider2D']) } : {}),
        },
      };
      this.renderScene.entities[PLAYER_ENTITY_ID] = avatar;
      if (startEntity && this.renderScene.entities[startEntity.id]) {
        this.renderScene.entities[startEntity.id]!.visible = false;
      }
      const camEntity = Object.values(scene.entities).find((e) => e.components['Camera2D']);
      this.renderScene.entities[CAMERA2D_ENTITY_ID] = {
        id: CAMERA2D_ENTITY_ID, name: 'Game Camera 2D', parentId: null, tags: [],
        components: {
          Transform: { position: { x: spawnPos.x, y: spawnPos.y, z: 10 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          Camera2D: camEntity ? structuredClone(camEntity.components['Camera2D']!) : { zoom: 1, viewHeight: 12, followEntityId: '__player', smoothing: 0.12, bounds: null, offsetX: 0, offsetY: 0 },
        },
      };
      // Interactables/triggers lists (save consistency + hideConsumed).
      this.interactables = [];
      this.triggers = [];
      for (const e of Object.values(scene.entities)) {
        const inter = deriveInteractable(e);
        if (inter) this.interactables.push(inter);
        const trig = deriveTrigger(e);
        if (trig) this.triggers.push(trig);
      }
      this.hideConsumed();
      this.initScripts(scene);
      this.phase = 'running';
      this.syncRenderScene();
      this.loadCount++;
      this.dispatchScriptEvent({ eventId: `start:${this.sceneId}:${this.loadCount}`, type: 'start', payload: {} });
      return;
    }

    // Physics world + player body.
    this.world = new PhysicsWorld();
    await this.world.init();
    this.world.buildFromScene(scene);

    const spawn = findPlayerStart(scene);
    // G3: the PlayerStart entity may carry the avatar model + Animator;
    // otherwise the capsule stand-in is used (pre-G3 behavior).
    const startEntity = Object.values(scene.entities).find((e) => e.components['PlayerStart']);
    const avatarMesh = startEntity?.components['MeshRenderer'];
    const avatarAssetId = (avatarMesh?.['mesh'] as { assetId?: string } | undefined)?.assetId ?? '';
    const avatar: EntityData = {
      id: PLAYER_ENTITY_ID, name: 'Player', parentId: null, tags: ['player'],
      components: {
        Transform: { position: { ...spawn.position }, rotation: { x: 0, y: spawn.yawDeg, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        MeshRenderer: avatarAssetId
          ? structuredClone(avatarMesh!)
          : { mesh: { assetId: '' }, primitive: 'capsule', material: 'default', castShadow: true, receiveShadow: false },
        Collider: { shape: 'capsule', size: { x: 0.7, y: 1.8, z: 0.7 }, isTrigger: false },
        Rigidbody: { mass: 70, kinematic: true },
        ...(startEntity?.components['Animator'] ? { Animator: structuredClone(startEntity.components['Animator']) } : {}),
      },
    };
    this.world.addEntity(avatar);
    this.renderScene.entities[PLAYER_ENTITY_ID] = structuredClone(avatar);
    // The PlayerStart marker's own model is replaced by the avatar;
    // hide the marker in the render scene so it never renders twice.
    if (startEntity && this.renderScene.entities[startEntity.id]) {
      this.renderScene.entities[startEntity.id]!.visible = false;
    }
    if (avatarAssetId) this.buildAnimator(PLAYER_ENTITY_ID, avatar.components['Animator'], avatarAssetId);
    // G3: animators for authored entities (NPCs and animated props).
    for (const e of Object.values(scene.entities)) {
      const anim = e.components['Animator'];
      if (!anim || e.id === startEntity?.id) continue;
      const assetId = (e.components['MeshRenderer']?.['mesh'] as { assetId?: string } | undefined)?.assetId ?? '';
      if (assetId) this.buildAnimator(e.id, anim, assetId);
    }
    const camera: EntityData = {
      id: CAMERA_ENTITY_ID, name: 'Game Camera', parentId: null, tags: [],
      components: {
        Transform: { position: { ...spawn.position }, rotation: { x: 0, y: spawn.yawDeg, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        Camera: { fov: 62, near: 0.1, far: 800 },
      },
    };
    this.renderScene.entities[CAMERA_ENTITY_ID] = camera;

    this.player = new PlayerController(this.world, PLAYER_ENTITY_ID, spawn.position, playerConfigFromScene(scene.settings));
    this.player.yaw = (spawn.yawDeg * Math.PI) / 180;

    // Interactables + triggers.
    this.interactables = [];
    this.triggers = [];
    for (const e of Object.values(scene.entities)) {
      const inter = deriveInteractable(e);
      if (inter) this.interactables.push(inter);
      const trig = deriveTrigger(e);
      if (trig) this.triggers.push(trig);
    }
    this.hideConsumed();

    // NPCs.
    const nav = buildNavGrid(scene);
    this.npcs.clear();
    for (const e of Object.values(scene.entities)) {
      const npc = e.components['Npc'];
      if (!npc) continue;
      const pos = entityPosition(e);
      const config: NpcConfig = {
        behavior: (npc['behavior'] as NpcConfig['behavior']) ?? 'patrol',
        speed: typeof npc['speed'] === 'number' ? npc['speed'] : 2,
        senseRange: typeof npc['senseRange'] === 'number' ? npc['senseRange'] : 12,
        patrolPoints: Array.isArray(npc['patrolPoints']) ? (npc['patrolPoints'] as { x: number; z: number }[]) : [],
        displayName: String(npc['displayName'] ?? e.name),
      };
      this.npcs.set(e.id, new NpcAgent(e.id, pos, config, nav, scene));
    }

    this.initScripts(scene);

    this.phase = 'running';
    this.syncRenderScene();
    this.loadCount++;
    this.dispatchScriptEvent({ eventId: `start:${this.sceneId}:${this.loadCount}`, type: 'start', payload: {} });
  }

  // ---- M14 scripting ---------------------------------------------------------

  private createScriptExecutor(plan: import('@aether/scripting').ExecutionPlan, graphId: string): ScriptExecutor {
    const sink = new RuntimeCommandSink(this.scriptBridge());
    const host = createRuntimeHost(this.scriptBridge());
    const adapter = new CommandAdapter(sink, new Set(plan.permissions));
    this.scriptCreatedCount++;
    return new ScriptExecutor(plan, adapter, host, {
      instanceId: graphId,
      onDispose: () => { this.scriptDisposedCount++; },
      ...(this.scriptExtensions
        ? {
            externalNodes: {
              defs: new Map(this.scriptExtensions.nodeDefs.map((d) => [d.type, d])),
              handler: this.scriptExtensions.handler,
            },
          }
        : {}),
    });
  }

  /**
   * Parse + compile a graph set. Returns plans for compilable graphs and
   * located diagnostics for the rest. Pure: creates no instances.
   */
  private compileScriptSet(rawGraphs: Record<string, unknown>): {
    plans: Map<string, import('@aether/scripting').ExecutionPlan>;
    diagnostics: { graphId: string; diagnostics: GraphDiagnostic[] }[];
  } {
    const parsed = new Map<string, GraphDocument>();
    const diagnostics: { graphId: string; diagnostics: GraphDiagnostic[] }[] = [];
    for (const [graphId, raw] of Object.entries(rawGraphs)) {
      const { graph, diagnostics: diags } = parseGraph(raw);
      if (!graph) {
        diagnostics.push({ graphId, diagnostics: diags });
        continue;
      }
      parsed.set(graphId, graph);
    }
    const plans = new Map<string, import('@aether/scripting').ExecutionPlan>();
    for (const [graphId, graph] of parsed) {
      const { plan, diagnostics: diags } = compileGraph(graph, {
        graphs: Object.fromEntries(parsed),
        ...(this.scriptExtensions ? { extraNodeDefs: this.scriptExtensions.nodeDefs } : {}),
      });
      if (!plan) {
        diagnostics.push({ graphId, diagnostics: diags });
        continue;
      }
      plans.set(graphId, plan);
    }
    return { plans, diagnostics };
  }

  private initScripts(scene: SceneData): void {
    for (const ex of this.scriptInstances.values()) ex.dispose();
    this.scriptInstances.clear();
    this.scriptDiagnostics.length = 0;
    this.scriptOverrides.clear();
    this.scriptPersistentFields.clear();
    this.pendingScriptEvents = [];
    this.scriptSwapping = false;
    this.eventSeq = 0;
    this.stepCount = 0;
    this.drainedEvents = this.events.length;
    const rawGraphs = (scene.settings['graphs'] ?? {}) as Record<string, unknown>;
    const { plans, diagnostics } = this.compileScriptSet(rawGraphs);
    // Illegal graphs are disabled with located diagnostics, never executed.
    this.scriptDiagnostics.push(...diagnostics);
    for (const [graphId, plan] of plans) {
      this.scriptInstances.set(graphId, this.createScriptExecutor(plan, graphId));
    }
    this.scriptPlanVersion = Object.keys(rawGraphs).length > 0 ? 1 : 0;
  }

  // ---- M15 script hot reload (M15-T01) -------------------------------------

  get currentScriptPlanVersion(): number { return this.scriptPlanVersion; }

  get scriptLifecycleCounts(): { created: number; disposed: number; active: number } {
    return { created: this.scriptCreatedCount, disposed: this.scriptDisposedCount, active: this.scriptInstances.size };
  }

  get scriptInstanceStates(): { graphId: string; planHash: string; graphVersion: number; halted: boolean; disposed: boolean; durableSeen: number; transientSeen: number }[] {
    return [...this.scriptInstances.values()].map((ex) => ({
      graphId: ex.graphId, planHash: ex.planHash, graphVersion: ex.graphVersion,
      halted: ex.halted, disposed: ex.disposed,
      durableSeen: ex.durableSeenCount, transientSeen: ex.transientSeenCount,
    }));
  }

  get pendingScriptEventCount(): number { return this.pendingScriptEvents.length; }

  /**
   * Prepare a script swap: compile + validate migration WITHOUT touching
   * the running instances. Any compile error or migration incompatibility
   * rejects the whole swap (old set keeps running untouched).
   */
  prepareScriptSwap(rawGraphs: Record<string, unknown>): PreparedScriptSwap {
    const { plans, diagnostics } = this.compileScriptSet(rawGraphs);
    const rejected: PreparedScriptSwap['rejected'] = [];
    const migrations: ScriptMigrationEntry[] = [];
    const instances = new Map<string, ScriptExecutor>();
    const planHashes: Record<string, string> = {};
    for (const [graphId, plan] of plans) planHashes[graphId] = plan.planHash;
    if (diagnostics.length > 0) {
      return { ok: false, instances, diagnostics, rejected, migrations, planHashes };
    }
    for (const [graphId, plan] of plans) {
      const old = this.scriptInstances.get(graphId);
      const entry: ScriptMigrationEntry = { graphId, migratedVars: [], droppedVars: [], addedVars: [], haltedReset: false };
      const ex = this.createScriptExecutor(plan, graphId);
      if (old) {
        const oldState = old.snapshotState();
        const oldVars = new Map(old.executionPlan.variables.map((v) => [v.id, v]));
        const migratedVars: Record<string, unknown> = {};
        let reject: { code: string; message: string } | null = null;
        for (const nv of plan.variables) {
          const ov = oldVars.get(nv.id);
          if (!ov) { entry.addedVars.push(nv.id); continue; }
          if (ov.type !== nv.type) {
            reject = { code: 'MIGRATION_TYPE_MISMATCH', message: `variable ${nv.id} (${nv.name}) changed type ${ov.type} -> ${nv.type}; swap rejected, old instance keeps running` };
            break;
          }
          const value = oldState.vars[nv.id];
          if (!scriptValueMatchesType(value, nv.type)) {
            reject = { code: 'MIGRATION_VALUE_INVALID', message: `variable ${nv.id} (${nv.name}) value does not match type ${nv.type}; swap rejected` };
            break;
          }
          migratedVars[nv.id] = value;
          entry.migratedVars.push(nv.id);
        }
        if (!reject) {
          for (const ov of old.executionPlan.variables) {
            if (!plan.variables.some((v) => v.id === ov.id)) entry.droppedVars.push(ov.id);
          }
          entry.haltedReset = old.halted;
          ex.restoreState({
            vars: migratedVars,
            seenEvents: oldState.seenEvents,
            durableSeenEvents: oldState.durableSeenEvents,
            durableEffectKeys: oldState.durableEffectKeys,
            rngStates: oldState.rngStates,
            halted: false,
          });
        } else {
          rejected.push({ graphId, ...reject });
          ex.dispose();
          continue;
        }
      } else {
        entry.addedVars = plan.variables.map((v) => v.id);
      }
      migrations.push(entry);
      instances.set(graphId, ex);
    }
    if (rejected.length > 0) {
      for (const ex of instances.values()) ex.dispose();
      instances.clear();
      return { ok: false, instances, diagnostics, rejected, migrations, planHashes };
    }
    return { ok: true, instances, diagnostics, rejected, migrations, planHashes };
  }

  /** Dispose a prepared swap that will not be committed. */
  discardPreparedSwap(prepared: PreparedScriptSwap): void {
    for (const ex of prepared.instances.values()) ex.dispose();
    prepared.instances.clear();
  }

  /**
   * Quiesce phase of a swap (M15-T50): mark swapping so new dispatches
   * queue, wait for in-flight dispatches to finish on the OLD instances,
   * and snapshot the queued window events. The host persists a commit
   * record carrying these events BEFORE executeScriptSwap runs, so a
   * crash after the atomic replace is judged by the record, not by ACK
   * delivery. Returns null when a swap is already in progress.
   */
  async quiesceScriptSwap(prepared: PreparedScriptSwap): Promise<{ pendingEvents: ScriptEvent[] } | null> {
    if (!prepared.ok || this.scriptSwapping) return null;
    this.scriptSwapping = true;
    await this.scriptChain;
    return { pendingEvents: [...this.pendingScriptEvents] };
  }

  /**
   * Abort a quiesced swap (commit record rejected): queued window events
   * flush to the OLD instances, prepared instances are disposed, the old
   * set keeps running untouched.
   */
  async abortScriptSwap(prepared: PreparedScriptSwap): Promise<void> {
    this.discardPreparedSwap(prepared);
    this.scriptSwapping = false;
    const pending = this.pendingScriptEvents.splice(0);
    for (const ev of pending) this.dispatchScriptEvent(ev);
    await this.flushScripts();
  }

  /**
   * Execute phase of a swap (M15-T01): atomically replace the instance
   * map (linearization point), fence + dispose the old set, then flush
   * queued events to the new set. Requires a prior quiesceScriptSwap.
   */
  async executeScriptSwap(prepared: PreparedScriptSwap): Promise<ScriptSwapReport> {
    const swapId = ++this.scriptSwapSeq;
    const base: ScriptSwapReport = {
      ok: false, swapId, planVersion: this.scriptPlanVersion,
      diagnostics: prepared.diagnostics, rejected: prepared.rejected,
      migrations: prepared.migrations, disposedGraphIds: [], addedGraphIds: [],
      pendingEventsFlushed: 0, disposeErrors: [], planHashes: prepared.planHashes,
      linearizationPoint: 'instances-map-swap',
    };
    if (!prepared.ok) { this.scriptSwapping = false; return base; }
    try {
      const old = this.scriptInstances;
      // Atomic swap: this single assignment is the linearization point.
      // Before it, only old instances can execute; after it, only new ones.
      this.scriptInstances = prepared.instances;
      this.scriptPlanVersion++;
      const disposedGraphIds: string[] = [];
      const disposeErrors: { graphId: string; message: string }[] = [];
      for (const [graphId, ex] of old) {
        ex.fence();
        try {
          ex.dispose();
        } catch (e) {
          // Fenced already: a failed dispose can never resurrect execution.
          disposeErrors.push({ graphId, message: e instanceof Error ? e.message : String(e) });
        }
        disposedGraphIds.push(graphId);
      }
      const addedGraphIds = [...prepared.instances.keys()].filter((id) => !old.has(id));
      this.scriptSwapping = false;
      const pending = this.pendingScriptEvents.splice(0);
      for (const ev of pending) this.dispatchScriptEvent(ev);
      await this.flushScripts();
      return {
        ...base, ok: true, planVersion: this.scriptPlanVersion,
        disposedGraphIds, addedGraphIds,
        pendingEventsFlushed: pending.length, disposeErrors,
      };
    } finally {
      this.scriptSwapping = false;
    }
  }

  /**
   * Commit a prepared swap (M15-T01): quiesce + execute in one call.
   * The preview host uses the split phases to persist a commit record
   * between them (M15-T50); direct runtime callers keep this shortcut.
   */
  async commitScriptSwap(prepared: PreparedScriptSwap): Promise<ScriptSwapReport> {
    const swapId = ++this.scriptSwapSeq;
    const base: ScriptSwapReport = {
      ok: false, swapId, planVersion: this.scriptPlanVersion,
      diagnostics: prepared.diagnostics, rejected: prepared.rejected,
      migrations: prepared.migrations, disposedGraphIds: [], addedGraphIds: [],
      pendingEventsFlushed: 0, disposeErrors: [], planHashes: prepared.planHashes,
      linearizationPoint: 'instances-map-swap',
    };
    if (!prepared.ok) return base;
    if (this.scriptSwapping) {
      return { ...base, rejected: [{ graphId: '', code: 'SWAP_IN_PROGRESS', message: 'a script swap is already in progress' }] };
    }
    const quiesced = await this.quiesceScriptSwap(prepared);
    if (!quiesced) {
      return { ...base, rejected: [{ graphId: '', code: 'SWAP_IN_PROGRESS', message: 'a script swap is already in progress' }] };
    }
    // executeScriptSwap assigns its own swapId; keep report ids monotonic.
    const report = await this.executeScriptSwap(prepared);
    return { ...report, swapId };
  }

  /** Convenience: prepare + commit in one call. */
  async swapScripts(rawGraphs: Record<string, unknown>): Promise<ScriptSwapReport> {
    const prepared = this.prepareScriptSwap(rawGraphs);
    if (!prepared.ok) {
      return {
        ok: false, swapId: ++this.scriptSwapSeq, planVersion: this.scriptPlanVersion,
        diagnostics: prepared.diagnostics, rejected: prepared.rejected,
        migrations: prepared.migrations, disposedGraphIds: [], addedGraphIds: [],
        pendingEventsFlushed: 0, disposeErrors: [], planHashes: prepared.planHashes,
        linearizationPoint: 'instances-map-swap',
      };
    }
    return this.commitScriptSwap(prepared);
  }

  // ---- M15 scene patch (live preview incremental update) ---------------------

  /**
   * Apply an editor scene patch to the running preview sandbox: replace
   * changed entities, remove deleted ones, rebuild physics bodies and
   * derived entries, reapply script overrides. Player position, game
   * state and script instances are preserved. Terrain changes report
   * fullReload (caller does a state-preserving reload).
   */
  patchScene(scene: SceneData, changedIds: string[], removedIds: string[]): { applied: string[]; removed: string[]; fullReload: boolean; terrainPatched: boolean } {
    if (!this.sourceScene || !this.renderScene || !this.world || !this.player) {
      return { applied: [], removed: [], fullReload: true, terrainPatched: false };
    }
    // M26/TD-021: terrain changes patch incrementally when the grid
    // topology is unchanged (same dimensions/cellSize/origin): replace
    // the heightfield collider in place and keep all runtime state.
    // Topology changes (grid added/removed/resized) still fullReload —
    // the heightfield shape itself changed.
    let terrainPatched = false;
    if (terrainChangeHash(scene.terrain) !== terrainChangeHash(this.sourceScene.terrain)) {
      const oldGrid = this.sourceScene.terrain?.grid;
      const newGrid = scene.terrain?.grid;
      const sameTopology = !!oldGrid && !!newGrid
        && oldGrid.width === newGrid.width && oldGrid.depth === newGrid.depth
        && oldGrid.cellSize === newGrid.cellSize
        && oldGrid.originX === newGrid.originX && oldGrid.originZ === newGrid.originZ;
      if (!sameTopology) {
        return { applied: [], removed: [], fullReload: true, terrainPatched: false };
      }
      this.sourceScene.terrain = structuredClone(scene.terrain);
      this.renderScene.terrain = structuredClone(scene.terrain);
      this.world.addHeightfield(newGrid!);
      // Lift the player out of the raised terrain: a heightfield swap
      // that buries the capsule defeats character depenetration (the
      // capsule tunnels through). NPCs re-ground via sampleHeight.
      const pp = this.player.position;
      const groundY = sampleHeight(newGrid!, pp.x, pp.z);
      const minCenterY = groundY + 0.9; // capsule half-height (1.8m body)
      if (pp.y < minCenterY) {
        this.player.teleport({ x: pp.x, y: minCenterY + 0.05, z: pp.z }, this.player.yaw, this.player.pitch);
      }
      terrainPatched = true;
    }
    const applied: string[] = [];
    const removed: string[] = [];
    const oldRuntimeCfg = JSON.stringify(this.sourceScene.settings['runtime'] ?? null);
    const preservedGraphs = this.sourceScene.settings['graphs'];
    this.sourceScene.settings = { ...structuredClone(scene.settings), graphs: preservedGraphs };
    this.renderScene.settings = { ...structuredClone(scene.settings), graphs: preservedGraphs };
    if (JSON.stringify(scene.settings['runtime'] ?? null) !== oldRuntimeCfg) {
      const pos = { ...this.player.position };
      const { yaw, pitch, cameraMode } = this.player;
      this.player = new PlayerController(this.world, PLAYER_ENTITY_ID, pos, playerConfigFromScene(this.sourceScene.settings));
      this.player.yaw = yaw;
      this.player.pitch = pitch;
      this.player.cameraMode = cameraMode;
    }
    let navDirty = false;
    for (const id of removedIds) {
      const existing = this.sourceScene.entities[id];
      if (!existing) continue;
      if (existing.components['Collider'] || existing.components['Building'] || existing.components['Npc']) navDirty = true;
      delete this.sourceScene.entities[id];
      delete this.renderScene.entities[id];
      if (this.world.hasBody(id)) this.world.removeEntity(id);
      this.npcs.delete(id);
      this.interactables = this.interactables.filter((i) => i.entityId !== id);
      this.triggers = this.triggers.filter((t) => t.entityId !== id);
      this.scriptOverrides.delete(id);
      for (const key of [...this.scriptPersistentFields.keys()]) {
        if (key.startsWith(`${id}|`)) this.scriptPersistentFields.delete(key);
      }
      removed.push(id);
    }
    for (const id of changedIds) {
      const fresh = scene.entities[id];
      if (!fresh) continue;
      const hadNpc = this.npcs.has(id);
      const npcSnap = hadNpc ? this.npcs.get(id)!.snapshotState() : null;
      const npcPos = hadNpc ? { ...this.npcs.get(id)!.position } : null;
      this.sourceScene.entities[id] = structuredClone(fresh);
      this.renderScene.entities[id] = structuredClone(fresh);
      const bridge = this.scriptBridge();
      const ov = this.scriptOverrides.get(id);
      if (ov) {
        const fields: { position?: Vec3Like; rotation?: Vec3Like; scale?: Vec3Like } = {};
        if (ov.position) fields.position = ov.position;
        if (ov.rotation) fields.rotation = ov.rotation;
        if (ov.scale) fields.scale = ov.scale;
        bridge.setEntityTransform(id, fields);
        if (ov.visible !== undefined) bridge.setEntityVisible(id, ov.visible);
      }
      for (const [key, value] of this.scriptPersistentFields) {
        const [eid, comp, field] = key.split('|');
        if (eid === id && comp && field) bridge.setPersistentField(id, comp, field, value);
      }
      if (this.world.hasBody(id)) this.world.removeEntity(id);
      if (fresh.components['Collider']) this.world.addEntity(this.renderScene.entities[id]!);
      // M32 TD-017: nav-relevant geometry changes (colliders/buildings
      // added, moved or removed) must rebuild the NPC nav grid —
      // otherwise agents keep paths through new obstacles.
      if (fresh.components['Collider'] || fresh.components['Building']) navDirty = true;
      this.interactables = this.interactables.filter((i) => i.entityId !== id);
      this.triggers = this.triggers.filter((t) => t.entityId !== id);
      const inter = deriveInteractable(fresh);
      if (inter) this.interactables.push(inter);
      const trig = deriveTrigger(fresh);
      if (trig) this.triggers.push(trig);
      const npcComp = fresh.components['Npc'];
      if (npcComp) {
        navDirty = true;
        const pos = npcPos ?? entityPosition(fresh);
        const agent = new NpcAgent(id, pos, npcConfigFromEntity(fresh), buildNavGrid(this.sourceScene), this.sourceScene);
        if (npcSnap) agent.restoreState(npcSnap);
        this.npcs.set(id, agent);
      } else if (hadNpc) {
        this.npcs.delete(id);
        navDirty = true;
      }
      applied.push(id);
    }
    if (navDirty) {
      const nav = buildNavGrid(this.sourceScene);
      for (const [id, agent] of this.npcs) {
        const snap = agent.snapshotState();
        const pos = { ...agent.position };
        const e = this.sourceScene.entities[id]!;
        const rebuilt = new NpcAgent(id, pos, npcConfigFromEntity(e), nav, this.sourceScene);
        rebuilt.restoreState(snap);
        this.npcs.set(id, rebuilt);
      }
    }
    this.hideConsumed();
    this.syncRenderScene();
    return { applied, removed, fullReload: false, terrainPatched };
  }

  /** Queue a script event for all instances (ordered, async-safe). */
  dispatchScriptEvent(event: ScriptEvent): void {
    if (this.scriptSwapping) {
      // Swap window: queue for the NEW instances (flushed after the swap).
      this.pendingScriptEvents.push(event);
      return;
    }
    if (this.scriptInstances.size === 0) return;
    this.scriptChain = this.scriptChain.then(async () => {
      for (const ex of this.scriptInstances.values()) {
        const report = await ex.dispatch(event);
        if (report.status !== 'no-entry') {
          this.scriptReports.push(report);
          if (this.scriptReports.length > 100) this.scriptReports.splice(0, this.scriptReports.length - 100);
        }
      }
    });
  }

  /** Await all queued script dispatches (tests, save points, scene switches). */
  async flushScripts(): Promise<void> {
    await this.scriptChain;
  }

  get scriptInstanceIds(): string[] { return [...this.scriptInstances.keys()]; }

  private drainEventsToScripts(): void {
    while (this.drainedEvents < this.events.length) {
      const ev = this.events[this.drainedEvents++]!;
      const id = `ev-${++this.eventSeq}`;
      switch (ev.type) {
        case 'pickup':
          // Progress facts are durable events (M14-T42): never evicted.
          this.dispatchScriptEvent({ eventId: id, type: 'pickup', durability: 'durable', payload: { entityId: ev.entityId, entity: ev.entityId, itemId: ev.itemId, count: ev.count } });
          break;
        case 'interact':
          this.dispatchScriptEvent({ eventId: id, type: 'interact', payload: { entityId: ev.entityId, entity: ev.entityId, kind: ev.kind } });
          break;
        case 'questComplete':
          this.dispatchScriptEvent({ eventId: id, type: 'questComplete', durability: 'durable', payload: { questId: ev.questId, title: ev.title } });
          break;
        case 'trigger':
          this.dispatchScriptEvent({ eventId: id, type: 'trigger', payload: { entityId: ev.entityId, entity: ev.entityId, action: ev.action, message: ev.message } });
          break;
        case 'npcTalk':
          this.dispatchScriptEvent({ eventId: id, type: 'npcTalk', payload: { entityId: ev.entityId, entity: ev.entityId, displayName: ev.displayName } });
          break;
        case 'sceneSwitch':
          this.dispatchScriptEvent({ eventId: id, type: 'sceneSwitch', payload: { targetScene: ev.targetScene } });
          break;
        case 'message':
          break; // UI-only event; no script entry type
      }
    }
  }

  private scriptBridge(): RuntimeScriptBridge {
    const rt = this;
    return {
      setEntityTransform(entityId, fields) {
        const e = rt.renderScene?.entities[entityId];
        if (!e) return false;
        const t = (e.components['Transform'] ??= {});
        const override = rt.scriptOverrides.get(entityId) ?? {};
        for (const k of ['position', 'rotation', 'scale'] as const) {
          if (fields[k]) { t[k] = { ...fields[k] }; override[k] = { ...fields[k] }; }
        }
        rt.scriptOverrides.set(entityId, override);
        rt.rebuildBody(entityId);
        rt.refreshEntryPositions(entityId);
        return true;
      },
      setEntityVisible(entityId, visible) {
        const e = rt.renderScene?.entities[entityId];
        if (!e) return false;
        e.visible = visible;
        const override = rt.scriptOverrides.get(entityId) ?? {};
        override.visible = visible;
        rt.scriptOverrides.set(entityId, override);
        return true;
      },
      setComponentField(entityId, componentType, field, value) {
        // Temporary runtime override (M14-ACTION-03): renderScene only,
        // never recorded into the save.
        const e = rt.renderScene?.entities[entityId];
        if (!e) return false;
        const comp = (e.components[componentType] ??= {});
        comp[field] = structuredClone(value);
        return true;
      },
      setPersistentField(entityId, componentType, field, value) {
        // Persistent progress override: recorded and reapplied on load.
        const e = rt.renderScene?.entities[entityId];
        if (!e) return false;
        const comp = (e.components[componentType] ??= {});
        comp[field] = structuredClone(value);
        rt.scriptPersistentFields.set(`${entityId}|${componentType}|${field}`, structuredClone(value));
        return true;
      },
      giveItem(itemId, count) {
        rt.state.addItem(itemId, count);
        rt.emitQuestCompletions(rt.state.refreshQuests());
      },
      setFlag(flag, value) { rt.state.flags.set(flag, value); },
      completeQuest(questId) { rt.emitQuestCompletions(rt.state.forceCompleteQuest(questId)); },
      switchScene(sceneId) {
        rt.pendingSceneSwitch = sceneId;
        rt.events.push({ type: 'sceneSwitch', targetScene: sceneId });
      },
      applyImpulse(entityId, impulse) { return rt.world?.applyImpulse(entityId, impulse) ?? false; },
      setAnimation(entityId, patch) {
        const e = rt.renderScene?.entities[entityId];
        if (!e) return false;
        const anim = (e.components['Animation'] ??= {});
        if (patch.clip !== undefined) anim['clip'] = patch.clip;
        if (patch.speed !== undefined) anim['speed'] = patch.speed;
        if (patch.playing !== undefined) anim['playing'] = patch.playing;
        return true;
      },
      npcTalk(entityId) {
        const npc = rt.npcs.get(entityId);
        if (!npc) return false;
        npc.startTalk();
        rt.events.push({ type: 'npcTalk', entityId, displayName: npcDisplayName(rt.sourceScene, entityId) });
        rt.emitQuestCompletions(rt.state.advanceObjective('talk', entityId));
        rt.playSfx('talk');
        return true;
      },
      npcSetBehavior(entityId, behavior) {
        const npc = rt.npcs.get(entityId);
        if (!npc) return false;
        if (behavior !== 'patrol' && behavior !== 'wander' && behavior !== 'idle') return false;
        npc.setBehavior(behavior);
        return true;
      },
      npcMoveTo(entityId, target) {
        const npc = rt.npcs.get(entityId);
        if (!npc) return false;
        npc.moveToPoint(target.x, target.z);
        return true;
      },
      showMessage(text) { rt.events.push({ type: 'message', text }); },
      setObjective(text) { rt.objective = text; },
      playSfx(name) { rt.playSfx(name); },
      sendLocal(channel, payload) {
        rt.dispatchScriptEvent({ eventId: `local-${++rt.eventSeq}`, type: 'localMessage', payload: { channel, payload } });
      },
      nowMs() { return rt.state.playTimeSec * 1000; },
      getPosition(entityId) {
        if (entityId === PLAYER_ENTITY_ID && rt.player) return { ...rt.player.position };
        const npc = rt.npcs.get(entityId);
        if (npc) return { ...npc.position };
        const e = rt.renderScene?.entities[entityId];
        if (!e) return null;
        return entityPosition(e);
      },
      itemCount(itemId) { return rt.state.itemCount(itemId); },
      getFlag(flag) { return rt.state.flags.get(flag) ?? false; },
      questStatus(questId) {
        const q = rt.state.quests.get(questId);
        return { status: q?.status ?? 'unknown', progress: q?.progress ?? 0 };
      },
      isPressed(action) { return rt.lastInput?.pressed.has(action as never) ?? false; },
      raycast(origin, direction, maxDistance) {
        const hit = rt.world?.raycast(origin, direction, maxDistance, PLAYER_ENTITY_ID);
        return hit ? { hit: true, entity: hit.entityId, distance: hit.distance } : { hit: false, entity: '', distance: 0 };
      },
      snapshot() {
        return {
          renderScene: rt.renderScene ? structuredClone(rt.renderScene) : null,
          inventory: new Map(rt.state.inventory),
          flags: new Map(rt.state.flags),
          quests: new Map([...rt.state.quests].map(([k, q]) => [k, { status: q.status, progress: q.progress }])),
          consumed: new Set(rt.state.consumedInteractables),
          fired: new Set(rt.state.firedTriggers),
          eventsLen: rt.events.length,
          sfxLen: rt.sfxLog.length,
          pendingSceneSwitch: rt.pendingSceneSwitch,
          objective: rt.objective,
          overrides: structuredClone(rt.scriptOverrides),
          persistentFields: structuredClone(rt.scriptPersistentFields),
          npcs: new Map([...rt.npcs].map(([k, n]) => [k, n.snapshotState()])),
        };
      },
      restore(snap) {
        const s = snap as ReturnType<RuntimeScriptBridge['snapshot']> & Record<string, never>;
        const d = s as unknown as {
          renderScene: SceneData | null; inventory: Map<string, number>; flags: Map<string, boolean>;
          quests: Map<string, { status: 'active' | 'complete'; progress: number }>;
          consumed: Set<string>; fired: Set<string>; eventsLen: number; sfxLen: number;
          pendingSceneSwitch: string | null; objective: string;
          overrides: Map<string, NonNullable<ScriptSaveState['transforms'][string]>>;
          persistentFields: Map<string, unknown>;
          npcs: Map<string, ReturnType<NpcAgent['snapshotState']>>;
        };
        if (d.renderScene) rt.renderScene = d.renderScene;
        rt.state.inventory = d.inventory;
        rt.state.flags = d.flags;
        for (const [k, q] of d.quests) {
          const cur = rt.state.quests.get(k);
          if (cur) { cur.status = q.status; cur.progress = q.progress; }
        }
        rt.state.consumedInteractables = d.consumed;
        rt.state.firedTriggers = d.fired;
        rt.events.length = d.eventsLen;
        rt.drainedEvents = Math.min(rt.drainedEvents, d.eventsLen);
        rt.sfxLog.length = d.sfxLen;
        rt.pendingSceneSwitch = d.pendingSceneSwitch;
        rt.objective = d.objective;
        rt.scriptOverrides = d.overrides;
        rt.scriptPersistentFields = d.persistentFields ?? new Map();
        for (const [k, ns] of d.npcs) rt.npcs.get(k)?.restoreState(ns);
        // Physics bodies follow the restored transforms.
        if (rt.renderScene) {
          for (const e of Object.values(rt.renderScene.entities)) {
            if (e.id !== PLAYER_ENTITY_ID && e.id !== CAMERA_ENTITY_ID && e.components['Collider']) rt.rebuildBody(e.id);
          }
        }
        for (const entry of rt.interactables) rt.refreshEntryPositions(entry.entityId);
        for (const trig of rt.triggers) rt.refreshEntryPositions(trig.entityId);
      },
    };
  }

  private rebuildBody(entityId: string): void {
    if (!this.world || !this.renderScene) return;
    const e = this.renderScene.entities[entityId];
    if (!e) return;
    if (this.world.hasBody(entityId)) this.world.removeEntity(entityId);
    if (e.components['Collider']) this.world.addEntity(e);
  }

  private refreshEntryPositions(entityId: string): void {
    const e = this.renderScene?.entities[entityId];
    if (!e) return;
    const pos = entityPosition(e);
    for (const entry of this.interactables) if (entry.entityId === entityId) entry.position = pos;
    for (const trig of this.triggers) if (trig.entityId === entityId) trig.position = pos;
  }

  private collectScriptState(): ScriptSaveState {
    const instances: ScriptSaveState['instances'] = {};
    for (const [graphId, ex] of this.scriptInstances) instances[graphId] = ex.snapshotState();
    return {
      instances,
      transforms: Object.fromEntries(structuredClone(this.scriptOverrides)),
      persistentFields: Object.fromEntries(structuredClone(this.scriptPersistentFields)),
      eventSeq: this.eventSeq,
      stepCount: this.stepCount,
    };
  }

  private restoreScriptState(ss: ScriptSaveState): void {
    for (const [graphId, state] of Object.entries(ss.instances)) {
      this.scriptInstances.get(graphId)?.restoreState(state);
    }
    this.scriptOverrides = new Map(Object.entries(structuredClone(ss.transforms)));
    const bridge = this.scriptBridge();
    for (const [entityId, o] of this.scriptOverrides) {
      const fields: { position?: Vec3Like; rotation?: Vec3Like; scale?: Vec3Like } = {};
      if (o.position) fields.position = o.position;
      if (o.rotation) fields.rotation = o.rotation;
      if (o.scale) fields.scale = o.scale;
      bridge.setEntityTransform(entityId, fields);
      if (o.visible !== undefined) bridge.setEntityVisible(entityId, o.visible);
    }
    // Persistent component fields replay after transform overrides.
    this.scriptPersistentFields = new Map(Object.entries(structuredClone(ss.persistentFields ?? {})));
    for (const [key, value] of this.scriptPersistentFields) {
      const [entityId, componentType, field] = key.split('|');
      if (entityId && componentType && field) bridge.setPersistentField(entityId, componentType, field, value);
    }
    this.eventSeq = Math.max(this.eventSeq, ss.eventSeq);
    this.stepCount = Math.max(this.stepCount, ss.stepCount);
  }

  /** Advance the simulation by frame dt (fixed-step internally). */
  step(frameDt: number, input: InputFrame): void {
    if (this.rhythm) {
      if (this.phase !== 'running') return;
      if (input.pressed.has('pause')) {
        this.phase = 'paused';
        return;
      }
      this.state.playTimeSec += Math.min(frameDt, 0.25);
      this.lastInput = input;
      this.stepCount++;
      if (this.sourceScene?.settings?.['autoBot'] === 'rhythm') {
        this.ensureRhythmBot();
        return;
      }
      this.rhythmAdvanceStep(frameDt);
      return;
    }
    if (this.voxel) {
      if (this.phase !== 'running') return;
      if (input.pressed.has('pause')) {
        this.phase = 'paused';
        return;
      }
      this.accumulator += Math.min(frameDt, 0.25);
      let first = true;
      while (this.accumulator >= FIXED_DT) {
        this.fixedStepVoxel(first ? input : { ...input, pressed: new Set(), lookYaw: 0, lookPitch: 0 });
        first = false;
        this.accumulator -= FIXED_DT;
      }
      this.translateVoxelEvents(this.voxel.drainEvents());
      this.syncRenderScene();
      return;
    }
    if (this.rts) {
      if (this.phase !== 'running') return;
      const botMode = this.sourceScene?.settings?.['autoBot'] === 'rts';
      if (input.pressed.has('pause') && !botMode) {
        void this.rtsTogglePause();
        return;
      }
      this.accumulator += Math.min(frameDt, 0.25);
      while (this.accumulator >= FIXED_DT) {
        this.fixedStepRts();
        this.accumulator -= FIXED_DT;
      }
      this.translateRtsEvents(this.rts.drainEvents());
      this.syncRenderScene();
      return;
    }
    if (this.racing) {
      if (this.phase !== 'running') return;
      if (input.pressed.has('pause')) {
        // Racing pause is authoritative (core clock freezes), so
        // toggle the session instead of the runtime phase.
        void (this.racing.isPaused ? this.racing.resume() : this.racing.pause());
        return;
      }
      this.accumulator += Math.min(frameDt, 0.25);
      let first = true;
      while (this.accumulator >= FIXED_DT) {
        this.fixedStepRacing(first ? input : { ...input, pressed: new Set(), lookYaw: 0, lookPitch: 0 });
        first = false;
        this.accumulator -= FIXED_DT;
      }
      this.translateRacingEvents(this.racing.drainEvents());
      this.syncRenderScene();
      return;
    }
    if (this.cards) {
      if (this.phase !== 'running') return;
      if (input.pressed.has('pause')) {
        this.phase = 'paused';
        this.cards.onLifecycle();
        return;
      }
      this.accumulator += Math.min(frameDt, 0.25);
      while (this.accumulator >= FIXED_DT) {
        this.fixedStepCards(FIXED_DT);
        this.accumulator -= FIXED_DT;
      }
      void this.cards.pump();
      this.translateCardsEvents(this.cards.drainEvents());
      this.syncRenderScene();
      return;
    }
    if (this.rpg) {
      if (this.phase !== 'running') return;
      if (input.pressed.has('pause')) {
        this.phase = 'paused';
        this.rpg.onLifecycle();
        return;
      }
      this.accumulator += Math.min(frameDt, 0.25);
      let first = true;
      while (this.accumulator >= FIXED_DT) {
        this.fixedStepRpg(FIXED_DT, first ? input : { ...input, pressed: new Set(), lookYaw: 0, lookPitch: 0 });
        first = false;
        this.accumulator -= FIXED_DT;
      }
      // Drain authoritative commands behind the in-flight guard:
      // pump() is re-entrant-safe, so overlapping frames never
      // double-apply (the #33 A04 guard pattern applied to saves +
      // scene switches + command bursts).
      void this.rpg.pump();
      this.translateRpgEvents(this.rpg.drainEvents());
      this.syncRenderScene();
      return;
    }
    if (this.twoD) {
      if (this.phase !== 'running') return;
      if (input.pressed.has('pause')) {
        this.phase = 'paused';
        this.twoD.onLifecycle();
        return;
      }
      this.accumulator += Math.min(frameDt, 0.25);
      let first = true;
      while (this.accumulator >= FIXED_DT) {
        this.fixedStep2D(FIXED_DT, first ? input : { ...input, pressed: new Set(), lookYaw: 0, lookPitch: 0 });
        first = false;
        this.accumulator -= FIXED_DT;
      }
      this.syncRenderScene();
      return;
    }
    if (this.phase !== 'running' || !this.player || !this.world) return;
    if (input.pressed.has('pause')) {
      this.phase = 'paused';
      return;
    }
    this.accumulator += Math.min(frameDt, 0.25);
    let first = true;
    while (this.accumulator >= FIXED_DT) {
      this.fixedStep(FIXED_DT, first ? input : { ...input, pressed: new Set(), lookYaw: 0, lookPitch: 0 });
      first = false;
      this.accumulator -= FIXED_DT;
    }
    this.syncRenderScene();
  }

  private fixedStep(dt: number, input: InputFrame): void {
    const player = this.player!;
    const world = this.world!;
    this.state.playTimeSec += dt;
    this.lastInput = input;
    this.stepCount++;

    player.update(dt, input);
    world.step(dt);

    // Interaction.
    const target = this.currentInteractTarget();
    if (target && input.pressed.has('interact')) this.performInteract(target);

    // NPCs.
    const p = player.position;
    for (const npc of this.npcs.values()) {
      npc.observePlayer({ x: p.x, z: p.z });
      npc.update(dt);
    }

    // G3: skeletal animation (parameters from physics truth).
    this.updateAnimators(dt);

    // Triggers (proximity; physics sensors also arrive via collisions).
    for (const trig of this.triggers) {
      const dist = Math.hypot(p.x - trig.position.x, p.z - trig.position.z);
      const insideNow = dist <= trig.radius;
      if (insideNow && !trig.inside) this.fireTrigger(trig);
      trig.inside = insideNow;
    }
    // Reach quests.
    for (const q of this.state.activeQuests()) {
      if (q.def.objectiveKind === 'reach') {
        const targetPos = this.entityPos(q.def.targetId);
        if (targetPos && Math.hypot(p.x - targetPos.x, p.z - targetPos.z) <= 3) {
          this.emitQuestCompletions(this.state.advanceObjective('reach', q.def.targetId));
        }
      }
    }

    // M14: game events -> script dispatches, then input + tick.
    this.drainEventsToScripts();
    if (this.scriptInstances.size > 0) {
      for (const action of input.pressed) {
        this.dispatchScriptEvent({ eventId: `input-${this.stepCount}-${action}`, type: 'input', payload: { action } });
      }
      this.dispatchScriptEvent({
        eventId: `tick-${this.stepCount}`, type: 'tick',
        payload: { dt, time: this.state.playTimeSec },
      });
    }
  }

  private translateRpgEvents(events: RpgEvent[]): void {
    for (const ev of events) {
      switch (ev.type) {
        case 'sceneSwitch':
          this.pendingSceneSwitch = ev.targetScene;
          this.events.push({ type: 'sceneSwitch', targetScene: ev.targetScene });
          break;
        case 'pickup':
          this.events.push({ type: 'pickup', entityId: ev.instanceId, itemId: ev.itemId, count: 1 });
          this.playSfx('pickup');
          break;
        case 'questUpdated':
          this.events.push({ type: 'rpg', kind: 'questUpdated', message: `${ev.questId}:${ev.status}` });
          if (ev.status === 'readyToTurnIn' || ev.status === 'turnedIn') this.playSfx('questComplete');
          break;
        case 'levelUp':
          this.events.push({ type: 'rpg', kind: 'levelUp', message: String(ev.level) });
          this.playSfx('questComplete');
          break;
        case 'battleStarted':
          this.events.push({ type: 'rpg', kind: 'battleStarted', message: ev.encounterId });
          this.playSfx('trigger');
          break;
        case 'battleEnded':
          this.events.push({ type: 'rpg', kind: 'battleEnded', message: ev.phase });
          break;
        case 'battleSettled':
          this.events.push({ type: 'rpg', kind: 'battleSettled', message: ev.phase });
          this.playSfx(ev.phase === 'victory' ? 'questComplete' : 'respawn');
          break;
        case 'dialogueOpened':
          this.events.push({ type: 'npcTalk', entityId: ev.npcId, displayName: ev.dialogueId });
          this.playSfx('talk');
          break;
        case 'commandRejected':
          this.events.push({ type: 'rpg', kind: 'commandRejected', message: `${ev.commandType}: ${ev.message}` });
          break;
        case 'message':
          this.events.push({ type: 'message', text: ev.text });
          break;
        default:
          this.events.push({ type: 'rpg', kind: ev.type });
      }
    }
  }

  /**
   * G5 human input mapping (minimal, reuses existing actions):
   * moveForward/moveBack = throttle/reverse, moveLeft/moveRight
   * = steer, jump (Space) = brake. No dedicated brake action
   * exists in InputFrame; adding one is a U3 input decision.
   */
  private driverInputFromFrame(input: InputFrame): DriverInput {
    return {
      steer: (input.held.has('moveRight') ? 1 : 0) - (input.held.has('moveLeft') ? 1 : 0),
      throttle: input.held.has('moveForward') ? 1 : input.held.has('moveBack') ? -1 : 0,
      brake: input.held.has('jump') ? 1 : 0,
    };
  }

  /**
   * G5 U3 AI driver provisioning. Drivers are rebuilt whenever the
   * race identity (raceSeq + trackId) changes, so a restarted race
   * gets fresh drivers. Seed derivation: FNV-1a over
   * `raceSeq:racerId` — deterministic per race+racer, so replays
   * and tests reproduce exactly, while different races perturb
   * differently. Skill derivation: stable per racerId (FNV-1a over
   * `skill:racerId` mapped to 0.62..0.98) so a named AI rival
   * keeps its character across races; the autoBot human driver
   * uses a fixed 0.9. Vehicle tuning differences come from each
   * entry's vehicleId in the scene database.
   */
  private ensureRacingDrivers(): void {
    const session = this.racing!;
    const race = session.race();
    const track = session.currentTrack;
    if (!race || !track) return;
    const key = `${race.raceSeq}:${race.trackId}`;
    if (key === this.racingDriverKey) return;
    this.racingDriverKey = key;
    this.racingDrivers.clear();
    const fnv = (s: string): number => {
      let h = 0x811c9dc5;
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
      return h >>> 0;
    };
    for (const entry of session.entryList) {
      const seed = fnv(`${race.raceSeq}:${entry.racerId}`);
      const skill = entry.isAi ? 0.62 + (fnv(`skill:${entry.racerId}`) % 1000) / 1000 * 0.36 : 0.9;
      this.racingDrivers.set(entry.racerId, createAiDriver(track, { skill, seed }));
    }
  }

  private fixedStepRacing(input: InputFrame): void {
    const session = this.racing!;
    this.state.playTimeSec += FIXED_DT;
    this.lastInput = input;
    this.stepCount++;
    if (this.racingRestorePromise) return; // save install rebuilding physics; drop this tick
    if (this.racingStepPromise) return; // previous step still reporting events; drop this tick
    this.ensureRacingDrivers();
    // settings.autoBot='racing': the human racer is driven by its
    // AI driver too (browser E2E auto-completion, mirroring the
    // cards autoBot convention).
    const autoBot = this.sourceScene?.settings?.['autoBot'] === 'racing';
    const inputs = new Map<string, DriverInput>();
    for (const entry of session.entryList) {
      if (entry.isAi || autoBot) {
        const driver = this.racingDrivers.get(entry.racerId);
        const view = session.buildAiView(entry.racerId);
        inputs.set(entry.racerId, driver && view ? driver(view) : { steer: 0, throttle: 0, brake: 0 });
      } else {
        inputs.set(entry.racerId, this.driverInputFromFrame(input));
      }
    }
    const run = session.step(inputs);
    this.racingStepPromise = run;
    void run.finally(() => {
      if (this.racingStepPromise === run) this.racingStepPromise = null;
      this.translateRacingEvents(session.drainEvents());
      this.syncRenderScene();
    });
  }

  private translateRacingEvents(events: RacingSessionEvent[]): void {
    for (const ev of events) {
      switch (ev.kind) {
        case 'raceStarted':
          this.events.push({ type: 'racing', kind: 'raceStarted', message: ev.message ?? 'race started' });
          this.playSfx('raceStart');
          break;
        case 'lap':
          this.events.push({ type: 'racing', kind: 'lap', message: `${ev.racerId} lap` });
          this.playSfx('lap');
          break;
        case 'finish':
          this.events.push({ type: 'racing', kind: 'finish', message: `${ev.racerId} finished` });
          this.playSfx('finish');
          break;
        case 'settled':
          this.events.push({ type: 'racing', kind: 'settled', message: 'race settled' });
          break;
        case 'commandRejected':
          this.events.push({ type: 'racing', kind: 'commandRejected', message: ev.message ?? 'command rejected' });
          break;
        default:
          this.events.push({ type: 'racing', kind: ev.kind, message: ev.racerId ? `${ev.racerId} ${ev.kind}` : ev.kind });
      }
    }
  }

  private fixedStepRts(): void {
    const session = this.rts!;
    this.state.playTimeSec += FIXED_DT;
    this.stepCount++;
    // settings.autoBot='rts': the deterministic autoBot drives
    // stepOnce itself (player commands interleaved with steps);
    // the runtime only starts it once and syncs rendering, so
    // frame timing can never perturb the command/step sequence.
    if (this.sourceScene?.settings?.['autoBot'] === 'rts') {
      this.ensureRtsBot();
      return;
    }
    if (this.rtsStepPromise) return; // previous step still reporting; drop this tick
    const run = session.stepOnce().then(() => {
      this.translateRtsEvents(session.drainEvents());
      this.syncRenderScene();
    });
    this.rtsStepPromise = run;
    void run.finally(() => {
      if (this.rtsStepPromise === run) this.rtsStepPromise = null;
    });
  }

  private ensureRtsBot(): void {
    if (this.rtsBotPromise || !this.rts) return;
    const sample = this.sourceScene?.settings?.['rtsSample'] as { botPlan?: RtsBotPlan } | undefined;
    const plan = sample?.botPlan;
    if (!plan) return;
    const session = this.rts;
    this.rtsBotPromise = runRtsAutoBot(session, session.database, plan).then((result) => {
      this.rtsBotResult = result;
      this.translateRtsEvents(session.drainEvents());
      this.syncRenderScene();
      return result;
    });
  }

  private translateRtsEvents(events: RtsSessionEvent[]): void {
    for (const ev of events) {
      this.events.push({ type: 'rts', kind: ev.kind, message: ev.message ?? ev.kind });
      if (ev.kind === 'towerBuilt') this.playSfx('rtsBuild');
      else if (ev.kind === 'enemyKilled') this.playSfx('rtsKill');
      else if (ev.kind === 'enemyLeaked') this.playSfx('rtsLeak');
      else if (ev.kind === 'waveCleared') this.playSfx('rtsWaveCleared');
      else if (ev.kind === 'matchWon') this.playSfx('rtsWin');
      else if (ev.kind === 'matchLost') this.playSfx('rtsLose');
    }
  }

  private fixedStepVoxel(input: InputFrame): void {
    const session = this.voxel!;
    this.state.playTimeSec += FIXED_DT;
    this.lastInput = input;
    this.stepCount++;
    // settings.autoBot='voxel': the deterministic autoBot
    // drives stepOnce itself (steering + intents interleaved
    // with steps); the runtime only starts it once and syncs
    // rendering, so frame timing can never perturb the
    // command/step sequence.
    if (this.sourceScene?.settings?.['autoBot'] === 'voxel') {
      this.ensureVoxelBot();
      return;
    }
    if (this.voxelStepPromise) return; // previous step still reporting; drop this tick
    const run = session.stepOnce(input).then(() => {
      this.translateVoxelEvents(session.drainEvents());
      this.syncRenderScene();
    });
    this.voxelStepPromise = run;
    void run.finally(() => {
      if (this.voxelStepPromise === run) this.voxelStepPromise = null;
    });
  }

  private ensureVoxelBot(): void {
    if (this.voxelBotPromise || !this.voxel) return;
    const session = this.voxel;
    // G6 U3: scenes with objectives run the objective-driven
    // bot (mine/place/reach to settlement); scenes without
    // keep the U2 target-list bot.
    if (this.voxelTracker) {
      const defs = this.voxelObjectiveDefs;
      this.voxelBotPromise = runVoxelObjectiveBot(session, defs, {
        // Pump committed events into the runtime tracker per
        // step so both trackers judge identical batches.
        onStep: () => this.translateVoxelEvents(session.drainEvents()),
      }).then((result) => {
        this.voxelObjectiveBotResult = result;
        this.translateVoxelEvents(session.drainEvents());
        this.syncRenderScene();
        return result;
      });
      return;
    }
    const sample = this.sourceScene?.settings?.['voxelSample'] as { botPlan?: VoxelBotPlan } | undefined;
    const plan = sample?.botPlan ?? defaultVoxelBotPlan(session);
    this.voxelBotPromise = runVoxelAutoBot(session, plan).then((result) => {
      this.voxelBotResult = result;
      this.translateVoxelEvents(session.drainEvents());
      this.syncRenderScene();
      return result;
    });
  }

  private translateVoxelEvents(events: VoxelSessionEvent[]): void {
    for (const ev of events) {
      this.events.push({ type: 'voxel', kind: ev.kind, message: ev.message ?? ev.kind });
      if (ev.kind === 'blockMined') this.playSfx('voxelMine');
      else if (ev.kind === 'blockPlaced') this.playSfx('voxelPlace');
      else if (ev.kind === 'editRejected' || ev.kind === 'commandRejected') this.playSfx('voxelReject');
    }
    // G6 U3: objective judging reads committed events +
    // observer; settlement fires exactly once (tracker latch).
    if (this.voxelTracker && this.voxel) {
      const result = this.voxelTracker.applyEvents(events, this.voxel.observer, this.voxel.stepCount);
      for (const id of result.newlyCompleted) {
        const def = this.voxelObjectiveDefs.find((d) => d.id === id);
        this.events.push({
          type: 'voxel', kind: 'objectiveComplete',
          message: def ? `${def.label} complete` : `objective ${id} complete`,
        });
        this.playSfx('voxelObjective');
      }
      if (result.settledNow) {
        this.events.push({ type: 'voxel', kind: 'objectivesSettled', message: 'all objectives complete' });
        this.events.push({ type: 'message', text: 'All objectives complete!' });
        this.playSfx('voxelWin');
      }
    }
  }

  private fixedStepCards(dt: number): void {
    const session = this.cards!;
    this.state.playTimeSec += dt;
    this.stepCount++;
    session.step();
  }

  private translateCardsEvents(events: CardsEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'matchStarted') {
        this.events.push({ type: 'cards', kind: 'matchStarted', message: `match ${ev.matchSeq} started` });
        this.playSfx('cardsStart');
      } else if (ev.type === 'matchFinished') {
        this.events.push({ type: 'cards', kind: 'matchFinished', message: ev.winner ? `${ev.winner} wins` : 'draw' });
        this.events.push({ type: 'message', text: ev.winner ? `${ev.winner} wins the match` : 'The match is a draw' });
        this.playSfx('cardsWin');
      } else if (ev.type === 'aiAction') {
        this.events.push({ type: 'cards', kind: 'aiAction', message: `${ev.playerId}: ${ev.actionKind}` });
      } else if (ev.type === 'commandRejected') {
        this.events.push({ type: 'cards', kind: 'commandRejected', message: ev.message });
      }
    }
  }

  private fixedStepRpg(dt: number, input: InputFrame): void {
    const session = this.rpg!;
    this.state.playTimeSec += dt;
    this.lastInput = input;
    this.stepCount++;
    this.translateRpgEvents(session.step(dt, input));
    this.drainEventsToScripts();
    if (this.scriptInstances.size > 0) {
      for (const action of input.pressed) {
        this.dispatchScriptEvent({ eventId: `input-${this.stepCount}-${action}`, type: 'input', payload: { action } });
      }
      this.dispatchScriptEvent({
        eventId: `tick-${this.stepCount}`, type: 'tick',
        payload: { dt, time: this.state.playTimeSec },
      });
    }
  }

  private fixedStep2D(dt: number, input: InputFrame): void {
    const session = this.twoD!;
    this.state.playTimeSec += dt;
    this.lastInput = input;
    this.stepCount++;
    for (const ev of session.step(dt, input)) {
      if (ev.type === 'pickup') {
        const count = ev.itemId ? this.state.addItem(ev.itemId) : 0;
        if (ev.itemId) this.events.push({ type: 'pickup', entityId: ev.entityId, itemId: ev.itemId, count });
        const entry = this.interactables.find((i) => i.entityId === ev.entityId);
        if (entry?.once) {
          this.state.consumedInteractables.add(ev.entityId);
          this.hideConsumed();
        }
        this.emitQuestCompletions(this.state.refreshQuests());
        this.playSfx('pickup');
      } else if (ev.type === 'trigger') {
        this.events.push({ type: 'trigger', entityId: ev.entityId, action: ev.action, message: ev.message });
        if (ev.message) this.events.push({ type: 'message', text: ev.message });
        if (ev.action === 'questComplete' && ev.questId) {
          this.emitQuestCompletions(this.state.forceCompleteQuest(ev.questId));
        } else if (ev.action === 'sceneSwitch' && ev.targetScene) {
          this.pendingSceneSwitch = ev.targetScene;
          this.events.push({ type: 'sceneSwitch', targetScene: ev.targetScene });
        }
        this.playSfx('trigger');
      } else if (ev.type === 'playerRespawn') {
        this.events.push({ type: 'playerRespawn', reason: ev.reason, deaths: ev.deaths });
        this.playSfx('respawn');
      }
    }
    // Reach quests (2D distance; target Y from its Transform).
    const p = session.playerPos;
    for (const q of this.state.activeQuests()) {
      if (q.def.objectiveKind === 'reach') {
        const target = this.renderScene?.entities[q.def.targetId];
        const tp = target?.components['Transform']?.['position'] as { x?: number; y?: number } | undefined;
        if (tp && Math.hypot(p.x - (tp.x ?? 0), p.y - (tp.y ?? 0)) <= 1.5) {
          this.emitQuestCompletions(this.state.advanceObjective('reach', q.def.targetId));
        }
      }
    }
    this.drainEventsToScripts();
    if (this.scriptInstances.size > 0) {
      for (const action of input.pressed) {
        this.dispatchScriptEvent({ eventId: `input-${this.stepCount}-${action}`, type: 'input', payload: { action } });
      }
      this.dispatchScriptEvent({
        eventId: `tick-${this.stepCount}`, type: 'tick',
        payload: { dt, time: this.state.playTimeSec },
      });
    }
  }

  currentInteractTarget(): InteractTarget | null {
    if (this.rpg) {
      const t = this.rpg.interactTarget();
      return t ? { entityId: t.entityId, kind: 'talk', prompt: `与 ${t.displayName} 对话`, distance: t.distance } : null;
    }
    if (this.twoD) return null; // 2D pickups collect on touch
    if (!this.player) return null;
    const p = this.player.position;
    let best: InteractTarget | null = null;
    for (const entry of this.interactables) {
      if (entry.once && this.state.consumedInteractables.has(entry.entityId)) continue;
      const dist = Math.hypot(p.x - entry.position.x, p.y - entry.position.y, p.z - entry.position.z);
      if (dist <= entry.range && (!best || dist < best.distance)) {
        best = { entityId: entry.entityId, kind: entry.kind, prompt: entry.prompt, distance: dist };
      }
    }
    // NPC talk targets.
    for (const [id, npc] of this.npcs) {
      const dist = Math.hypot(p.x - npc.position.x, p.z - npc.position.z);
      if (dist <= 2.5 && (!best || dist < best.distance)) {
        best = { entityId: id, kind: 'talk', prompt: `与 ${npcDisplayName(this.sourceScene, id)} 对话`, distance: dist };
      }
    }
    return best;
  }

  private performInteract(target: InteractTarget): void {
    const entry = this.interactables.find((i) => i.entityId === target.entityId);
    if (target.kind === 'talk' || this.npcs.has(target.entityId)) {
      const npc = this.npcs.get(target.entityId);
      npc?.startTalk();
      this.events.push({ type: 'npcTalk', entityId: target.entityId, displayName: npcDisplayName(this.sourceScene, target.entityId) });
      this.emitQuestCompletions(this.state.advanceObjective('talk', target.entityId));
      this.playSfx('talk');
      return;
    }
    if (!entry) return;
    if (entry.kind === 'pickup' && entry.itemId) {
      const count = this.state.addItem(entry.itemId);
      this.events.push({ type: 'pickup', entityId: entry.entityId, itemId: entry.itemId, count });
      this.playSfx('pickup');
    } else {
      this.events.push({ type: 'interact', entityId: entry.entityId, kind: entry.kind });
      this.playSfx('interact');
    }
    if (entry.once) {
      this.state.consumedInteractables.add(entry.entityId);
      this.hideConsumed();
    }
    this.emitQuestCompletions(this.state.refreshQuests());
  }

  private fireTrigger(trig: TriggerEntry): void {
    if (trig.once && this.state.firedTriggers.has(trig.entityId)) return;
    if (trig.once) this.state.firedTriggers.add(trig.entityId);
    this.events.push({ type: 'trigger', entityId: trig.entityId, action: trig.action, message: trig.message });
    if (trig.message) this.events.push({ type: 'message', text: trig.message });
    if (trig.action === 'questComplete' && trig.questId) {
      this.emitQuestCompletions(this.state.forceCompleteQuest(trig.questId));
    } else if (trig.action === 'sceneSwitch' && trig.targetScene) {
      this.pendingSceneSwitch = trig.targetScene;
      this.events.push({ type: 'sceneSwitch', targetScene: trig.targetScene });
    }
    this.playSfx('trigger');
  }

  private emitQuestCompletions(completed: { def: QuestDef }[]): void {
    for (const q of completed) {
      this.events.push({ type: 'questComplete', questId: q.def.questId, title: q.def.title });
      this.playSfx('questComplete');
    }
  }

  pause(): void {
    if (this.phase === 'running') {
      this.phase = 'paused';
      this.twoD?.onLifecycle();
      this.rpg?.onLifecycle();
    }
  }
  resume(): void {
    if (this.phase === 'paused') {
      this.phase = 'running';
      this.twoD?.onLifecycle();
      this.rpg?.onLifecycle();
    }
  }
  stop(): void { this.phase = 'stopped'; }

  /** Restart the current scene from scratch (fresh state). */
  async restart(): Promise<void> {
    if (this.sourceScene) await this.load(structuredClone(this.sourceScene));
  }

  // ---- Save / load ---------------------------------------------------------

  save(storage: SaveStorage, slot = 'slot1'): SaveData {
    if (!this.player && !this.twoD && !this.rpg && !this.cards && !this.racing && !this.voxel && !this.rhythm) throw new Error('runtime not loaded');
    const data = this.state.serialize(this.sceneId, this.rpg
      ? {
        position: { x: this.rpg.position.x, y: this.rpg.position.y, z: 0 },
        yaw: 0, pitch: 0, cameraMode: 'third' as const,
      }
      : this.twoD
        ? {
          position: { x: this.twoD.playerPos.x, y: this.twoD.playerPos.y, z: 0 },
          yaw: 0, pitch: 0, cameraMode: 'third' as const,
        }
        : this.cards
          ? {
            position: { x: 0, y: 0, z: 0 },
            yaw: 0, pitch: 0, cameraMode: 'third' as const,
          }
          : this.racing
            ? {
              // G5: race progress persists via the racing save
              // slice below; the player transform is the human car.
              position: { ...(this.racing.vehicleState(this.racing.humanRacerId)?.position ?? { x: 0, y: 0, z: 0 }) },
              yaw: 0, pitch: 0, cameraMode: 'third' as const,
            }
          : this.voxel
            ? {
              // G6: voxel progress persists via the voxel save
              // slice below; the player transform is the observer.
              position: this.voxel.observer,
              yaw: this.voxel.lookYaw, pitch: this.voxel.lookPitch, cameraMode: 'first' as const,
            }
          : {
            position: { ...this.player!.position },
            yaw: this.player!.yaw,
            pitch: this.player!.pitch,
            cameraMode: this.player!.cameraMode,
          });
    // G1: the RPG slice is the authoritative RPG state; it is
    // integrity-hashed and deep-validated on load.
    if (this.rpg) data.rpg = this.rpg.exportSaveSlice();
    // G4: the cards slice carries the full authoritative match
    // (hidden zones + RNG), integrity-hashed, deep-validated.
    if (this.cards) data.cards = this.cards.exportSaveSlice();
    // G5: the racing slice carries the authoritative race world +
    // vehicle states + full input log, integrity-hashed.
    if (this.racing) data.racing = this.racing.exportSaveSlice();
    // G6: the voxel slice carries the authoritative world +
    // session state + objective progress, integrity-hashed.
    if (this.voxel) {
      data.voxel = encodeVoxelSaveSlice(
        this.voxel.snapshot(),
        this.voxelTracker ? this.voxelTracker.state() : freshVoxelObjectiveState([]),
      );
    }
    // G10: the rhythm slice carries the authoritative world +
    // session counters + input log, integrity-hashed.
    if (this.rhythm) {
      data.rhythm = encodeRhythmSaveSlice(this.rhythm.snapshot());
    }
    if (this.scriptInstances.size > 0 || this.scriptOverrides.size > 0 || this.scriptPersistentFields.size > 0) {
      data.scriptState = this.collectScriptState();
    }
    // FID-02: persist the current HUD objective text so a loaded save
    // shows the mid-quest objective, not the scene's initial one.
    data.objective = this.objective;
    // Two-phase write (P2 M6 action): stage to a temp slot, verify it
    // round-trips through parseSave, then publish to the main slot. A
    // failure at any point leaves the previous save readable: storage
    // writes are single-value atomic (localStorage setItem / Map set),
    // so the main slot always holds either the old or the new complete
    // save, never a torn one.
    const json = JSON.stringify(data);
    const tmpSlot = `${slot}.tmp`;
    storage.write(tmpSlot, json);
    const staged = storage.read(tmpSlot);
    if (staged === null) throw new Error('save staging failed: temp slot unreadable');
    parseSave(staged);
    storage.write(slot, json);
    storage.remove(tmpSlot);
    return data;
  }

  /** Load a save; scene must already be loaded (caller loads data.sceneId first). */
  loadSave(storage: SaveStorage, slot = 'slot1'): SaveData | null {
    // Main slot is canonical; the temp slot is only a fallback for a
    // save interrupted before its first publish completed.
    const json = storage.read(slot) ?? storage.read(`${slot}.tmp`);
    if (!json) return null;
    const data = parseSave(json);
    if (data.sceneId !== this.sceneId) {
      throw new Error(`save scene ${data.sceneId} != loaded scene ${this.sceneId}`);
    }
    this.state.restore(data);
    if (data.scriptState) this.restoreScriptState(data.scriptState);
    // G1: RPG slice install is all-or-nothing — a corrupt or
    // incompatible slice throws with live state untouched.
    if (this.rpg) {
      if (!data.rpg) throw new Error('save has no RPG slice but the loaded scene is an RPG scene (incompatible save)');
      const rpgError = this.rpg.importSaveSlice(data.rpg);
      if (rpgError) throw new Error(`RPG save load refused: ${rpgError}`);
    } else if (data.rpg) {
      throw new Error('save carries an RPG slice but the loaded scene is not an RPG scene (incompatible save)');
    }
    // G4: cards slice install is all-or-nothing (RNG + hidden
    // zones restore exactly; no settlement re-executes).
    if (this.cards) {
      if (!data.cards) throw new Error('save has no cards slice but the loaded scene is a cards scene (incompatible save)');
      const cardsError = this.cards.importSaveSlice(data.cards);
      if (cardsError) throw new Error(`cards save load refused: ${cardsError}`);
    } else if (data.cards) {
      throw new Error('save carries a cards slice but the loaded scene is not a cards scene (incompatible save)');
    }
    // G5: racing slice install is all-or-nothing. Validation
    // (integrity + validateRaceState deep check + entry coherence)
    // runs synchronously here so a corrupt slice is refused on the
    // existing error path with live state untouched; the physics
    // rebuild then completes asynchronously (await racingPump()).
    if (this.racing) {
      if (!data.racing) throw new Error('save has no racing slice but the loaded scene is a racing scene (incompatible save)');
      const racingError = this.racing.validateSaveSlice(data.racing);
      if (racingError) throw new Error(`racing save load refused: ${racingError}`);
      const session = this.racing;
      this.racingRestorePromise = session.importSaveSlice(data.racing).then((err) => {
        this.racingRestorePromise = null;
        if (err) throw new Error(`racing save load refused: ${err}`);
        this.racingDriverKey = ''; // force driver rebuild for the restored race
        this.syncRenderScene();
        return null;
      });
      // The rejection surfaces through racingPump(); swallow here
      // only to avoid an unhandled rejection before anyone awaits.
      void this.racingRestorePromise.catch(() => undefined);
    } else if (data.racing) {
      throw new Error('save carries a racing slice but the loaded scene is not a racing scene (incompatible save)');
    }
    // G6: voxel slice install is all-or-nothing — decode
    // (integrity + world deep-validation + objective ledger
    // coherence) and tracker pre-validation run before the
    // session swap, so a corrupt slice throws with live state
    // untouched and a completed settlement never re-fires.
    if (this.voxel) {
      if (!data.voxel) throw new Error('save has no voxel slice but the loaded scene is a voxel scene (incompatible save)');
      const decoded = decodeVoxelSaveSlice(data.voxel, this.voxel.database, this.voxelObjectiveDefs);
      if (!decoded.ok) throw new Error(`voxel save load refused: ${decoded.error}`);
      if (this.voxelTracker) {
        const problems = this.voxelTracker.validateState(
          decoded.slice.objectives, decoded.slice.snapshot.session.step,
        );
        if (problems.length > 0) throw new Error(`voxel save load refused: ${problems.join('; ')}`);
      }
      const restoreError = this.voxel.restore(decoded.slice.snapshot);
      if (restoreError) throw new Error(`voxel save load refused: ${restoreError}`);
      if (this.voxelTracker) {
        const installError = this.voxelTracker.restoreState(
          decoded.slice.objectives, decoded.slice.snapshot.session.step,
        );
        if (installError) throw new Error(`voxel save load refused: ${installError}`);
      }
      // Restored events are history, not new input: drain the
      // restore marker without re-judging objectives.
      this.voxel.drainEvents();
      this.syncRenderScene();
    } else if (data.voxel) {
      throw new Error('save carries a voxel slice but the loaded scene is not a voxel scene (incompatible save)');
    }
    // G10: rhythm slice install is all-or-nothing — decode
    // (integrity + world deep-validation + database
    // fingerprint) runs before the session swap.
    if (this.rhythm) {
      if (!data.rhythm) throw new Error('save has no rhythm slice but the loaded scene is a rhythm scene (incompatible save)');
      const decoded = decodeRhythmSaveSlice(data.rhythm, this.rhythm.database);
      if (!decoded.ok) throw new Error(`rhythm save load refused: ${decoded.error}`);
      const restoreError = this.rhythm.restore(decoded.slice.snapshot);
      if (restoreError) throw new Error(`rhythm save load refused: ${restoreError}`);
      this.syncRenderScene();
    } else if (data.rhythm) {
      throw new Error('save carries a rhythm slice but the loaded scene is not a rhythm scene (incompatible save)');
    }
    // FID-02: restore persisted objective; older saves without the
    // field keep the scene's initial objective (set by start scripts).
    if (data.objective !== undefined) this.objective = data.objective;
    this.player?.teleport(data.player.position, data.player.yaw, data.player.pitch);
    if (this.player) this.player.cameraMode = data.player.cameraMode;
    if (this.rpg) this.rpg.onLifecycle();
    if (this.cards) this.cards.onLifecycle();
    if (this.racing) this.racing.onLifecycle();
    if (this.twoD) {
      this.twoD.teleportPlayer({ x: data.player.position.x, y: data.player.position.y });
      this.twoD.onLifecycle();
    }
    this.hideConsumed();
    this.syncRenderScene();
    return data;
  }

  // ---- Rendering sync --------------------------------------------------------

  private syncRenderScene(): void {
    if (this.voxel) {
      if (this.renderScene) this.voxel.syncRenderScene(this.renderScene, CAMERA_ENTITY_ID);
      return;
    }
    if (this.rts) {
      if (this.renderScene) this.rts.syncRenderScene(this.renderScene, CAMERA_ENTITY_ID, this.rtsRangeRing);
      return;
    }
    if (this.racing) {
      if (this.renderScene) this.racing.syncRenderScene(this.renderScene, CAMERA_ENTITY_ID);
      return;
    }
    if (this.cards) {
      if (this.renderScene) this.cards.syncRenderScene(this.renderScene, CAMERA2D_ENTITY_ID);
      return;
    }
    if (this.rpg) {
      if (this.renderScene) this.rpg.syncRenderScene(this.renderScene, PLAYER_ENTITY_ID, CAMERA2D_ENTITY_ID);
      return;
    }
    if (this.twoD) {
      if (this.renderScene) this.twoD.syncRenderScene(this.renderScene, PLAYER_ENTITY_ID, CAMERA2D_ENTITY_ID);
      return;
    }
    if (!this.renderScene || !this.player || !this.world) return;
    // Dynamic rigidbodies.
    this.world.syncToScene(this.renderScene);
    // Player avatar (bob for procedural animation).
    const avatar = this.renderScene.entities[PLAYER_ENTITY_ID];
    if (avatar) {
      const p = this.player.position;
      const t = avatar.components['Transform']!;
      const skeletal = this.animators.has(PLAYER_ENTITY_ID);
      const bob = skeletal ? 0 : this.player.avatarBob();
      // Skinned models use feet origin; the capsule primitive is centered.
      t['position'] = { x: p.x, y: p.y + (skeletal ? -0.9 : -0.2 + bob), z: p.z };
      t['rotation'] = { x: 0, y: (this.player.yaw * 180) / Math.PI + 180, z: 0 };
      // G3: keep the authored avatar model when one is set.
      const mr = avatar.components['MeshRenderer']!;
      if (!(mr['mesh'] as { assetId?: string } | undefined)?.assetId) mr['primitive'] = 'capsule';
    }
    // NPC transforms.
    for (const [id, npc] of this.npcs) {
      const e = this.renderScene.entities[id];
      if (!e) continue;
      const t = e.components['Transform'] ?? (e.components['Transform'] = {});
      t['position'] = { x: npc.position.x, y: npc.position.y, z: npc.position.z };
      t['rotation'] = { x: 0, y: (npc.facing * 180) / Math.PI, z: 0 };
    }
    // Camera.
    const cam = this.renderScene.entities[CAMERA_ENTITY_ID];
    if (cam) {
      const ct = this.player.cameraTransform(this.world);
      cam.components['Transform'] = {
        position: ct.position,
        rotation: ct.rotationDeg,
        scale: { x: 1, y: 1, z: 1 },
      };
    }
    // Spin pickup crystals for visibility.
    const time = this.state.playTimeSec;
    for (const entry of this.interactables) {
      const e = this.renderScene.entities[entry.entityId];
      if (!e || this.state.consumedInteractables.has(entry.entityId)) continue;
      const t = e.components['Transform'];
      if (t) t['rotation'] = { x: 0, y: (time * 60) % 360, z: 0 };
    }
  }

  private hideConsumed(): void {
    if (!this.renderScene) return;
    for (const id of this.state.consumedInteractables) {
      const e = this.renderScene.entities[id];
      if (e) {
        const t = e.components['Transform'] ?? (e.components['Transform'] = {});
        t['scale'] = { x: 0.0001, y: 0.0001, z: 0.0001 };
      }
    }
  }

  private entityPos(entityId: string): { x: number; z: number } | null {
    const npc = this.npcs.get(entityId);
    if (npc) return { x: npc.position.x, z: npc.position.z };
    const e = this.sourceScene?.entities[entityId];
    if (!e) return null;
    const p = entityPosition(e);
    return { x: p.x, z: p.z };
  }

  private playSfx(name: string): void {
    this.sfxLog.push(name);
    // Real playback: short procedural blip through the sfx bus when an
    // AudioEngine with a live context is attached (browser player).
    this.audio?.playBlip?.(name);
  }

  /** SFX names requested so far (test evidence for audio routing). */
  get sfxRequests(): string[] { return [...this.sfxLog]; }

  private disposeWorld(): void {
    this.world?.dispose();
    this.world = null;
  }

  dispose(): void {
    for (const ex of this.scriptInstances.values()) ex.dispose();
    this.scriptInstances.clear();
    this.disposeWorld();
    this.phase = 'stopped';
  }
}

/** M26: numeric change hash for terrain data (FNV-1a over topology +
 * exact float bits of every tile value + legacy heights). Replaces a
 * JSON.stringify comparison that built multi-MB strings per patch on
 * large grids. Unknown extra terrain keys fall back to a JSON digest
 * of the non-grid remainder (small). */
const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);
function terrainChangeHash(terrain: SceneData['terrain'] | undefined): number {
  if (!terrain) return 0;
  let h = 0x811c9dc5;
  const mix = (n: number) => { h ^= n & 0xffffffff; h = Math.imul(h, 0x01000193); };
  const mixFloat = (v: number) => { _f32[0] = v; mix(_u32[0]!); };
  const grid = terrain.grid;
  if (grid) {
    mix(grid.width); mix(grid.depth); mix(grid.tileSize);
    mixFloat(grid.cellSize); mixFloat(grid.originX); mixFloat(grid.originZ);
    const keys = Object.keys(grid.tiles).sort();
    mix(keys.length);
    for (const k of keys) {
      for (let i = 0; i < k.length; i++) mix(k.charCodeAt(i));
      const tile = grid.tiles[k]!;
      mix(tile.length);
      for (let i = 0; i < tile.length; i++) mixFloat(tile[i]!);
    }
  }
  const heights = terrain.heights ?? {};
  const hKeys = Object.keys(heights).sort();
  mix(hKeys.length);
  for (const k of hKeys) {
    for (let i = 0; i < k.length; i++) mix(k.charCodeAt(i));
    mixFloat(heights[k]!);
  }
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(terrain)) {
    if (k !== 'grid' && k !== 'heights') rest[k] = v;
  }
  const restJson = JSON.stringify(rest);
  for (let i = 0; i < restJson.length; i++) mix(restJson.charCodeAt(i));
  return h >>> 0;
}

function entityPosition(e: EntityData): { x: number; y: number; z: number } {  const p = (e.components['Transform']?.['position'] ?? { x: 0, y: 0, z: 0 }) as { x: number; y: number; z: number };
  return { x: p.x ?? 0, y: p.y ?? 0, z: p.z ?? 0 };
}

function deriveInteractable(e: EntityData): InteractableEntry | null {
  const inter = e.components['Interactable'];
  if (!inter) return null;
  const item = e.components['Item'];
  return {
    entityId: e.id,
    kind: String(inter['kind'] ?? 'pickup'),
    itemId: String(inter['itemId'] ?? item?.['itemId'] ?? ''),
    prompt: String(inter['prompt'] ?? 'Interact'),
    range: typeof inter['range'] === 'number' ? inter['range'] : 2.5,
    once: inter['once'] !== false,
    position: entityPosition(e),
  };
}

function deriveTrigger(e: EntityData): TriggerEntry | null {
  const trig = e.components['Trigger'];
  if (!trig) return null;
  return {
    entityId: e.id,
    action: String(trig['action'] ?? 'message'),
    message: String(trig['message'] ?? ''),
    questId: String(trig['questId'] ?? ''),
    targetScene: String(trig['targetScene'] ?? ''),
    radius: typeof trig['radius'] === 'number' ? trig['radius'] : 3,
    once: trig['once'] !== false,
    position: entityPosition(e),
    inside: false,
  };
}

function findPlayerStart(scene: SceneData): { position: { x: number; y: number; z: number }; yawDeg: number } {
  const start = Object.values(scene.entities).find((e) => e.components['PlayerStart']);
  const grid = scene.terrain?.grid;
  if (start) {
    const p = entityPosition(start);
    const yawDeg = typeof start.components['PlayerStart']!['yaw'] === 'number' ? (start.components['PlayerStart']!['yaw'] as number) : 0;
    const groundY = grid ? sampleHeight(grid, p.x, p.z) : p.y;
    return { position: { x: p.x, y: Math.max(p.y, groundY + 1.2), z: p.z }, yawDeg };
  }
  const groundY = grid ? sampleHeight(grid, 0, 0) : 0;
  return { position: { x: 0, y: groundY + 1.2, z: 0 }, yawDeg: 0 };
}

function npcDisplayName(scene: SceneData | null, entityId: string): string {
  const e = scene?.entities[entityId];
  const name = e?.components['Npc']?.['displayName'];
  return typeof name === 'string' ? name : (e?.name ?? entityId);
}

function npcConfigFromEntity(e: EntityData): NpcConfig {
  const npcComp = e.components['Npc'] ?? {};
  return {
    behavior: (npcComp['behavior'] as NpcConfig['behavior']) ?? 'patrol',
    speed: typeof npcComp['speed'] === 'number' ? npcComp['speed'] : 2,
    senseRange: typeof npcComp['senseRange'] === 'number' ? npcComp['senseRange'] : 12,
    patrolPoints: Array.isArray(npcComp['patrolPoints']) ? (npcComp['patrolPoints'] as { x: number; z: number }[]) : [],
    displayName: String(npcComp['displayName'] ?? e.name),
  };
}

function scriptValueMatchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'number': return typeof value === 'number';
    case 'bool': return typeof value === 'boolean';
    case 'string': return typeof value === 'string';
    case 'vec3': return typeof value === 'object' && value !== null && typeof (value as { x?: unknown }).x === 'number';
    case 'entity': return typeof value === 'string';
    default: return true;
  }
}
