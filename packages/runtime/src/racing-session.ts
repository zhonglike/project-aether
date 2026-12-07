// G5 racing session (2.3.0 U2): authoritative race state lives in
// the session's in-process M0 executor (settings.racing), exactly
// like the cards session. Physics (Rapier raycast vehicles) runs
// in fixed 1/60 steps; the session reports checkpoint triggers
// as step-addressed M0 commands (racing.checkpointPass with
// atStep = physics steps since the green light), so the core
// clock is driven by events and WAL replay reproduces lap timing
// exactly. Core rejections (out-of-order triggers etc.) are
// recorded in rejections[] — never swallowed.
//
// Track geometry convention (U3 sample tracks follow this):
// - Ground/walls/props are scene entities with static Collider
//   components (no Rigidbody) and/or a terrain grid; the session
//   builds them via PhysicsWorld.buildFromScene.
// - Checkpoints come from the racing database track def
//   (position + radius); checkpoint 0 is the start/finish line.
// - Racers are RacingEntry entities; the grid spawns at
//   checkpoint 0, laterally offset in rows of 4, facing
//   checkpoint 1. Entry entity Transforms are render targets
//   (syncRenderScene writes vehicle transforms into them).
//
// Determinism contract: same scene + same input log (including
// recorded controls: pause/resume/manual respawn/settle) =>
// same raceHash and vehicle hashes. Snapshot restore installs
// the Rapier world snapshot captured with the snapshot (bodies,
// colliders, contact graph, solver state) and rebinds fresh
// vehicle controllers to the restored bodies, so a restored run
// continues bit-identically to an uninterrupted run with the
// same subsequent inputs (TD-044(4), verified by
// tests/e2e-g5-continuity.mts). Legacy snapshots without physics
// bytes restore via rebuild+teleport (named legacy-rebuild mode)
// and carry no continuity guarantee.
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, racingWorldOfScene,
  racingEntryList, raceHash, validateSceneData, trackDef, vehicleDef,
  type RacingDatabase, type RaceState, type RacingEntryInfo, type RacingWorldState,
  type SceneData, type TrackDef,
} from '@aether/engine-core';
import {
  PhysicsWorld, RaycastVehicle, ZERO_INPUT, headingDegFromQuaternion,
  quaternionForYawDeg, quatToEuler, vehicleSpawnY, yawDegForDirection,
  type DriverInput, type VehicleState,
} from '@aether/physics';
import {
  base64ToBytes, bytesToBase64, decodeRacingSaveSlice, encodeRacingSaveSlice,
  RACING_RESTORE_ERR,
  type AiView, type RacingPhysicsMeta, type RacingSaveSlice,
} from '@aether/racing';

export interface RacingRejection {
  step: number;
  racerId: string;
  checkpointId: string;
  code: string;
  message: string;
}

export interface RacingSessionEvent {
  step: number;
  kind: 'raceStarted' | 'checkpoint' | 'lap' | 'finish' | 'respawn' | 'autoRespawn'
    | 'paused' | 'resumed' | 'settled' | 'commandRejected';
  racerId?: string;
  checkpointId?: string;
  message?: string;
}

export interface RacingInputLogEntry {
  /** Physics step count after this step (includes countdown steps). */
  step: number;
  inputs: Record<string, DriverInput>;
  /** Controls applied just before this step (pause/resume/respawn:<id>/settle). */
  controls?: string[];
}

export interface RacingSnapshot {
  world: RacingWorldState;
  vehicles: Record<string, VehicleState>;
  physStep: number;
  mirrorStep: number;
  inputsLogLength: number;
  rejectionsLength: number;
  eventsLength: number;
  paused: boolean;
  settled: boolean;
  trackId: string | null;
  /**
   * Base64 Rapier world snapshot captured with this snapshot
   * (TD-044(4)); null when no physics world existed at capture
   * or on legacy snapshots. Restore verifies the restored body
   * states against `vehicles` bitwise (=== per component) and
   * refuses on mismatch, so editing `vehicles` after capture
   * requires clearing these fields (legacy-rebuild placement).
   */
  physicsSnapshot: string | null;
  physicsMeta: RacingPhysicsMeta | null;
  inside: Record<string, string[]> | null;
  strandedSteps: Record<string, number> | null;
  cmdSeq: number | null;
  pendingControls: string[] | null;
}

const FIXED_DT = 1 / 60;
const FALL_Y = -5;
/** Sustained inverted/beached steps before auto-respawn (1.5 s). */
const STRANDED_RESPAWN_STEPS = 90;
const GRID_ROW_SIZE = 4;
const GRID_LATERAL_SPACING = 3;
const GRID_ROW_SPACING = 5;

export function isRacingScene(scene: SceneData): boolean {
  const w = racingWorldOfScene(scene);
  return !!w && w.enabled && w.database !== null;
}

/**
 * Component-wise body-state equality (=== per component; ===
 * equates -0/0, which JSON round-trips may flip — the physics
 * bytes, not this check, carry the exact f32 state).
 */
function vehicleBodyStatesEqual(
  a: Pick<VehicleState, 'position' | 'quaternion' | 'linvel' | 'angvel'>,
  b: Pick<VehicleState, 'position' | 'quaternion' | 'linvel' | 'angvel'>,
): boolean {
  return a.position.x === b.position.x && a.position.y === b.position.y && a.position.z === b.position.z
    && a.quaternion.x === b.quaternion.x && a.quaternion.y === b.quaternion.y
    && a.quaternion.z === b.quaternion.z && a.quaternion.w === b.quaternion.w
    && a.linvel.x === b.linvel.x && a.linvel.y === b.linvel.y && a.linvel.z === b.linvel.z
    && a.angvel.x === b.angvel.x && a.angvel.y === b.angvel.y && a.angvel.z === b.angvel.z;
}

type SubmitOutcome = { ok: true } | { ok: false; code: string; message: string };

export class RacingSession {
  private executor: CommandExecutor;
  private scene: SceneData;
  private db: RacingDatabase;
  private entries: RacingEntryInfo[];
  private humanEntry: RacingEntryInfo;
  private physics: PhysicsWorld | null = null;
  private vehicles = new Map<string, RaycastVehicle>();
  private track: TrackDef | null = null;
  private cmdSeq = 0;
  private physStep = 0;
  private paused = false;
  private settled = false;
  private started = false;
  private inside = new Map<string, Set<string>>();
  private strandedSteps = new Map<string, number>();
  private pendingControls: string[] = [];
  private eventCursor = 0;
  /**
   * How the last successful restore installed physics:
   * 'world-snapshot' (bit-exact continuity) or 'legacy-rebuild'
   * (fresh world + teleports; no continuity guarantee). Null
   * before any restore. Explicit so degraded restores are never
   * mistaken for continuity-preserving ones.
   */
  lastRestoreMode: 'world-snapshot' | 'legacy-rebuild' | null = null;
  readonly rejections: RacingRejection[] = [];
  readonly events: RacingSessionEvent[] = [];
  readonly inputsLog: RacingInputLogEntry[] = [];
  private errors: { message: string }[] = [];

  constructor(scene: SceneData) {
    this.scene = structuredClone(scene);
    const world = racingWorldOfScene(this.scene);
    if (!world || !world.database) throw new Error('RacingSession requires a scene with settings.racing.database');
    this.db = world.database;
    this.entries = racingEntryList(this.scene);
    if (this.entries.length < 1) throw new Error('RacingSession requires at least one valid RacingEntry entity');
    this.humanEntry = this.entries.find((e) => !e.isAi) ?? this.entries[0]!;
    const execScene = structuredClone(this.scene);
    this.executor = new CommandExecutor({
      initialScene: execScene, registry: builtinRegistry(), persistence: new MemoryPersistence(execScene),
      initialGrants: { player: ['scene.edit'] },
    });
  }

  // ---- lifecycle --------------------------------------------------------------

  /**
   * Initialize physics and either adopt an in-progress race from
   * the scene or start a fresh one (default: first track).
   */
  async init(trackId?: string, laps?: number): Promise<void> {
    this.physics = new PhysicsWorld();
    await this.physics.init();
    this.physics.buildFromScene(this.scene);
    const world = racingWorldOfScene(this.execState());
    if (world?.race && world.race.phase !== 'finished') {
      const track = trackDef(this.db, world.race.trackId);
      if (!track) throw new Error(`scene race references unknown track '${world.race.trackId}'`);
      this.track = track;
      this.buildVehicles();
      this.started = true;
      this.paused = world.race.phase === 'paused';
      const inCountdown = world.race.phase === 'countdown'
        || (world.race.phase === 'paused' && world.race.pausedFrom === 'countdown');
      this.physStep = inCountdown
        ? this.countdownTotal - world.race.countdownLeft
        : this.countdownTotal + world.race.step;
      this.events.push({ step: this.mirrorStep, kind: 'raceStarted', message: `adopted race ${world.race.raceSeq}` });
      return;
    }
    const err = await this.startRace(trackId ?? this.db.tracks[0]!.id, laps);
    if (err) throw new Error(`racing init failed: ${err}`);
  }

  async startRace(trackId: string, laps?: number): Promise<string | null> {
    if (!this.physics) return 'RacingSession not initialized (call init first)';
    const outcome = await this.submitRacing('racing.startRace', laps !== undefined ? { trackId, laps } : { trackId });
    if (!outcome.ok) return outcome.message;
    const race = this.race()!;
    this.track = trackDef(this.db, race.trackId) ?? null;
    if (!this.track) return `unknown track '${race.trackId}'`;
    this.buildVehicles();
    this.physStep = 0;
    this.paused = false;
    this.settled = false;
    this.started = true;
    this.pendingControls = [];
    this.events.push({ step: 0, kind: 'raceStarted', message: `race ${race.raceSeq} on ${race.trackId}` });
    return null;
  }

  private buildVehicles(): void {
    if (!this.physics || !this.track) return;
    for (const v of this.vehicles.values()) v.dispose(this.physics);
    this.vehicles.clear();
    const cp0 = this.track.checkpoints[0]!;
    const cp1 = this.track.checkpoints[1]!;
    const dx = cp1.position.x - cp0.position.x;
    const dz = cp1.position.z - cp0.position.z;
    const len = Math.hypot(dx, dz) || 1;
    const dir = { x: dx / len, z: dz / len };
    const lateral = { x: -dir.z, z: dir.x };
    const yawDeg = yawDegForDirection(dir.x, dir.z);
    this.entries.forEach((entry, i) => {
      const tuning = vehicleDef(this.db, entry.vehicleId)!.tuning;
      const row = Math.floor(i / GRID_ROW_SIZE);
      const col = i % GRID_ROW_SIZE;
      const rowCount = Math.min(GRID_ROW_SIZE, this.entries.length - row * GRID_ROW_SIZE);
      const lateralOffset = (col - (rowCount - 1) / 2) * GRID_LATERAL_SPACING;
      const backOffset = row * GRID_ROW_SPACING;
      const position = {
        x: cp0.position.x + lateral.x * lateralOffset - dir.x * backOffset,
        y: vehicleSpawnY(tuning, cp0.position.y),
        z: cp0.position.z + lateral.z * lateralOffset - dir.z * backOffset,
      };
      const vehicle = new RaycastVehicle(this.physics!, tuning, { position, yawDeg });
      this.vehicles.set(entry.racerId, vehicle);
    });
    this.recomputeInside();
  }

  private recomputeInside(): void {
    this.inside.clear();
    this.strandedSteps.clear();
    if (!this.track) return;
    for (const entry of this.entries) {
      const vehicle = this.vehicles.get(entry.racerId);
      const set = new Set<string>();
      if (vehicle) {
        const pos = vehicle.getState().position;
        for (const cp of this.track.checkpoints) {
          if (this.withinRadius(pos, cp.position, cp.radius)) set.add(cp.id);
        }
      }
      this.inside.set(entry.racerId, set);
    }
  }

  private withinRadius(pos: { x: number; y: number; z: number }, center: { x: number; y: number; z: number }, radius: number): boolean {
    const dx = pos.x - center.x;
    const dy = pos.y - center.y;
    const dz = pos.z - center.z;
    return dx * dx + dy * dy + dz * dz <= radius * radius;
  }

  // ---- accessors ----------------------------------------------------------------

  private execState(): SceneData { return this.executor.getState(); }

  // Race-state read cache: executor.getState() deep-clones the
  // whole scene (hundreds of entities on sample tracks), and
  // race() is called several times per fixed step. The cache is
  // keyed by executor revision (every committed command bumps
  // it), so it can never serve stale race state. race() returns
  // the cached object directly — treat it as READ-ONLY (all
  // internal callers only read; state() clones for external
  // consumers).
  private raceCacheRevision = -1;
  private raceCache: RaceState | null = null;

  race(): RaceState | null {
    const revision = this.executor.currentRevision;
    if (revision !== this.raceCacheRevision) {
      const world = racingWorldOfScene(this.execState());
      this.raceCache = world?.race ? structuredClone(world.race) : null;
      this.raceCacheRevision = revision;
    }
    return this.raceCache;
  }

  get database(): RacingDatabase { return this.db; }
  get entryList(): RacingEntryInfo[] { return [...this.entries]; }
  get humanRacerId(): string { return this.humanEntry.racerId; }
  get revision(): number { return this.executor.currentRevision; }
  get isPaused(): boolean { return this.paused; }
  get isSettled(): boolean { return this.settled; }
  get isStarted(): boolean { return this.started; }
  get countdownTotal(): number { return this.db.rules.countdownSteps; }
  /** Live countdown steps remaining (core countdownLeft is event-frozen). */
  get countdownLeftLive(): number { return Math.max(0, this.countdownTotal - this.physStep); }
  /** Race steps since the green light (the core clock mirror). */
  get mirrorStep(): number { return Math.max(0, this.physStep - this.countdownTotal); }
  get physicsStep(): number { return this.physStep; }
  get currentTrack(): TrackDef | null { return this.track; }

  raceHashNow(): string | null {
    const r = this.race();
    return r ? raceHash(r) : null;
  }

  vehicleState(racerId: string): VehicleState | null {
    return this.vehicles.get(racerId)?.getState() ?? null;
  }

  vehicleHash(racerId: string): string | null {
    return this.vehicles.get(racerId)?.stateHash() ?? null;
  }

  vehicleHashes(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [id, v] of this.vehicles) out[id] = v.stateHash();
    return out;
  }

  drainEvents(): RacingSessionEvent[] {
    const out = this.events.slice(this.eventCursor);
    this.eventCursor = this.events.length;
    return out;
  }

  /**
   * Build the AI driver's view for one racer: own vehicle state +
   * own race progress + (via the driver constructor) the public
   * track. No other racer's data is included (U3 isolation).
   */
  buildAiView(racerId: string): AiView | null {
    const vehicle = this.vehicles.get(racerId);
    const race = this.race();
    if (!vehicle || !race) return null;
    const racer = race.racers.find((r) => r.racerId === racerId);
    if (!racer) return null;
    const s = vehicle.getState();
    return {
      position: { ...s.position },
      headingDeg: headingDegFromQuaternion(s.quaternion),
      velocity: { ...s.linvel },
      nextCheckpointIndex: racer.nextCheckpoint,
      lap: racer.lap,
      finished: racer.finished,
      step: this.mirrorStep,
    };
  }

  // ---- M0 submission --------------------------------------------------------------

  private async submitRacing(type: string, params: Record<string, unknown>): Promise<SubmitOutcome> {
    const r = await this.executor.submit({
      commandId: `racing-${++this.cmdSeq}`,
      actor: 'player',
      baseRevision: this.executor.currentRevision,
      type,
      params,
    });
    if (r.status === 'rejected') {
      // The executor surfaces the domain code as the message
      // prefix ("RACING_...: ..."), same as cards.
      const m = /^([A-Z][A-Z0-9_]+):/.exec(r.message);
      return { ok: false, code: m?.[1] ?? r.code, message: r.message };
    }
    return { ok: true };
  }

  // ---- fixed step -------------------------------------------------------------------

  /**
   * One fixed step: apply inputs, step physics, detect checkpoint
   * entries (edge-triggered) and falls, and report events to the
   * core at the current mirror step. During countdown inputs are
   * zeroed (cars settle on the grid) and detection is off. While
   * paused or settled this is a no-op (physics frozen).
   */
  async step(inputs: Map<string, DriverInput> | Record<string, DriverInput>): Promise<void> {
    if (!this.started || !this.physics || !this.track || this.paused || this.settled) return;
    const getInput = (racerId: string): DriverInput =>
      inputs instanceof Map ? (inputs.get(racerId) ?? ZERO_INPUT) : (inputs[racerId] ?? ZERO_INPUT);
    const inCountdown = this.physStep < this.countdownTotal;
    const applied: Record<string, DriverInput> = {};
    for (const entry of this.entries) {
      const input = inCountdown ? ZERO_INPUT : getInput(entry.racerId);
      applied[entry.racerId] = { ...input };
      this.vehicles.get(entry.racerId)?.applyInput(input);
    }
    for (const entry of this.entries) this.vehicles.get(entry.racerId)?.update(FIXED_DT);
    this.physics.stepFixed();
    this.physStep++;
    const controls = this.pendingControls;
    this.pendingControls = [];
    this.inputsLog.push({
      step: this.physStep,
      inputs: applied,
      ...(controls.length > 0 ? { controls } : {}),
    });
    if (this.physStep <= this.countdownTotal) return; // countdown / green moment
    const mirror = this.mirrorStep;
    for (const entry of this.entries) {
      await this.detectRacer(entry.racerId, mirror);
    }
    const race = this.race();
    if (race && race.racers.every((r) => r.finished)) {
      await this.endRace();
    }
  }

  private async detectRacer(racerId: string, mirror: number): Promise<void> {
    const vehicle = this.vehicles.get(racerId);
    const race = this.race();
    if (!vehicle || !race || !this.track) return;
    const racer = race.racers.find((r) => r.racerId === racerId);
    if (!racer || racer.finished) return;
    const state = vehicle.getState();
    const pos = state.position;
    if (pos.y < FALL_Y) {
      await this.doRespawn(racerId, true);
      return;
    }
    // Flip / beached recovery (U3): an inverted raycast vehicle
    // (up vector below horizontal) or one resting with no wheel
    // contact cannot drive itself free; after a sustained period
    // (step-counted, deterministic) it auto-respawns at the last
    // checkpoint, same as a fall.
    const upY = 1 - 2 * (state.quaternion.x ** 2 + state.quaternion.z ** 2);
    const speed = Math.hypot(state.linvel.x, state.linvel.z);
    const stranded = upY < 0.1 || (state.groundedWheels === 0 && speed < 0.5);
    if (stranded) {
      const n = (this.strandedSteps.get(racerId) ?? 0) + 1;
      this.strandedSteps.set(racerId, n);
      if (n >= STRANDED_RESPAWN_STEPS) {
        this.strandedSteps.set(racerId, 0);
        await this.doRespawn(racerId, true);
        return;
      }
    } else {
      this.strandedSteps.set(racerId, 0);
    }
    const insideSet = this.inside.get(racerId) ?? new Set<string>();
    for (const cp of this.track.checkpoints) {
      const insideNow = this.withinRadius(pos, cp.position, cp.radius);
      const wasInside = insideSet.has(cp.id);
      if (insideNow && !wasInside) {
        const before = this.race()!.racers.find((r) => r.racerId === racerId)!;
        const beforeNext = before.nextCheckpoint;
        const beforeLast = before.lastCheckpointStep;
        const beforeLap = before.lap;
        const outcome = await this.submitRacing('racing.checkpointPass', {
          racerId, checkpointId: cp.id, atStep: mirror,
        });
        if (!outcome.ok) {
          this.rejections.push({ step: mirror, racerId, checkpointId: cp.id, code: outcome.code, message: outcome.message });
          this.events.push({ step: mirror, kind: 'commandRejected', racerId, checkpointId: cp.id, message: outcome.message });
        } else {
          const after = this.race()!.racers.find((r) => r.racerId === racerId)!;
          const duplicate = after.nextCheckpoint === beforeNext && after.lastCheckpointStep === beforeLast;
          if (!duplicate) {
            this.events.push({ step: mirror, kind: 'checkpoint', racerId, checkpointId: cp.id });
            if (after.finished) {
              this.events.push({ step: mirror, kind: 'finish', racerId, checkpointId: cp.id });
            } else if (after.lap > beforeLap) {
              this.events.push({ step: mirror, kind: 'lap', racerId, checkpointId: cp.id });
            }
          }
        }
      }
      if (insideNow) insideSet.add(cp.id); else insideSet.delete(cp.id);
    }
    this.inside.set(racerId, insideSet);
  }

  // ---- controls -----------------------------------------------------------------------

  async pause(): Promise<string | null> {
    if (!this.started || this.settled || this.paused) return null;
    const outcome = await this.submitRacing('racing.pause', { atStep: this.mirrorStep });
    if (!outcome.ok) return outcome.message;
    this.paused = true;
    // Core pause at step 0 during countdown lands at the green
    // light; mirror that by completing the session countdown.
    if (this.physStep < this.countdownTotal) this.physStep = this.countdownTotal;
    this.pendingControls.push('pause');
    this.events.push({ step: this.mirrorStep, kind: 'paused' });
    return null;
  }

  async resume(): Promise<string | null> {
    if (!this.started || !this.paused) return null;
    const outcome = await this.submitRacing('racing.resume', { atStep: this.mirrorStep });
    if (!outcome.ok) return outcome.message;
    this.paused = false;
    this.pendingControls.push('resume');
    this.events.push({ step: this.mirrorStep, kind: 'resumed' });
    return null;
  }

  /** Manual respawn: core records it, the vehicle teleports to the target checkpoint. */
  async respawn(racerId: string): Promise<string | null> {
    const err = await this.doRespawn(racerId, false);
    if (!err) this.pendingControls.push(`respawn:${racerId}`);
    return err;
  }

  private async doRespawn(racerId: string, auto: boolean): Promise<string | null> {
    if (!this.track) return 'no active track';
    const outcome = await this.submitRacing('racing.respawn', { racerId });
    if (!outcome.ok) {
      this.rejections.push({ step: this.mirrorStep, racerId, checkpointId: '', code: outcome.code, message: outcome.message });
      this.errors.push({ message: `respawn for '${racerId}' rejected: ${outcome.message}` });
      return outcome.message;
    }
    const race = this.race()!;
    const racer = race.racers.find((r) => r.racerId === racerId)!;
    const n = race.checkpointIds.length;
    const targetId = race.checkpointIds[(racer.nextCheckpoint - 1 + n) % n]!;
    const target = this.track.checkpoints.find((c) => c.id === targetId)!;
    const next = this.track.checkpoints[racer.nextCheckpoint]!;
    const vehicle = this.vehicles.get(racerId);
    if (vehicle) {
      const tuning = vehicleDef(this.db, racer.vehicleId)!.tuning;
      const yawDeg = yawDegForDirection(next.position.x - target.position.x, next.position.z - target.position.z);
      vehicle.setState({
        position: { x: target.position.x, y: vehicleSpawnY(tuning, target.position.y), z: target.position.z },
        quaternion: quaternionForYawDeg(yawDeg),
        linvel: { x: 0, y: 0, z: 0 },
        angvel: { x: 0, y: 0, z: 0 },
      });
      this.recomputeInside();
    }
    this.events.push({ step: this.mirrorStep, kind: auto ? 'autoRespawn' : 'respawn', racerId, checkpointId: targetId });
    return null;
  }

  /** Settle the race now (also called automatically when every racer finished). */
  async endRace(): Promise<string | null> {
    if (!this.started || this.settled) return null;
    const outcome = await this.submitRacing('racing.settle', { atStep: this.mirrorStep });
    if (!outcome.ok) return outcome.message;
    this.settled = true;
    this.pendingControls.push('settle');
    this.events.push({ step: this.mirrorStep, kind: 'settled' });
    return null;
  }

  // ---- snapshot / restore / replay -----------------------------------------------------

  snapshot(): RacingSnapshot {
    const world = racingWorldOfScene(this.execState())!;
    const vehicles: Record<string, VehicleState> = {};
    for (const [id, v] of this.vehicles) vehicles[id] = v.getState();
    let physicsSnapshot: string | null = null;
    let physicsMeta: RacingPhysicsMeta | null = null;
    if (this.physics) {
      const ps = this.physics.takePhysicsSnapshot();
      physicsSnapshot = bytesToBase64(ps.data);
      const vehicleBodies: Record<string, number> = {};
      for (const [id, v] of this.vehicles) vehicleBodies[id] = v.bodyHandle;
      physicsMeta = {
        entityBodies: ps.entityBodies,
        terrainCollider: ps.terrainCollider,
        groundBody: ps.groundBody,
        vehicleBodies,
      };
    }
    const inside: Record<string, string[]> = {};
    for (const [id, set] of this.inside) inside[id] = [...set];
    const strandedSteps: Record<string, number> = {};
    for (const [id, n] of this.strandedSteps) strandedSteps[id] = n;
    return {
      world: structuredClone(world),
      vehicles,
      physStep: this.physStep,
      mirrorStep: this.mirrorStep,
      inputsLogLength: this.inputsLog.length,
      rejectionsLength: this.rejections.length,
      eventsLength: this.events.length,
      paused: this.paused,
      settled: this.settled,
      trackId: this.track?.id ?? null,
      physicsSnapshot,
      physicsMeta,
      inside,
      strandedSteps,
      cmdSeq: this.cmdSeq,
      pendingControls: [...this.pendingControls],
    };
  }

  /**
   * Restore a snapshot through the authoritative path (mirrors
   * CardsSession.importSaveSlice): build the replacement scene,
   * deep-validate it (validateSceneData re-validates the racing
   * world), then install physics, then swap the executor.
   * All-or-nothing: every validation runs before any live state
   * changes.
   *
   * Physics install has two named modes (lastRestoreMode):
   * - 'world-snapshot' (snapshot carries Rapier world bytes):
   *   the world is restored from bytes into a fresh PhysicsWorld
   *   and vehicle controllers are rebound to the restored
   *   bodies. The restored body states must equal the snapshot's
   *   declared vehicle states component-wise (===); a mismatch
   *   (snapshot edited after capture, bytes from another world)
   *   is a named refusal. On success the restored run continues
   *   bit-identically to an uninterrupted run (TD-044(4)).
   * - 'legacy-rebuild' (no physics bytes: legacy snapshots, or
   *   snapshots deliberately edited for fault injection): fresh
   *   world from the scene + vehicle teleports, the pre-fix
   *   behavior. No continuity guarantee.
   */
  async restore(snap: RacingSnapshot): Promise<string | null> {
    const next = structuredClone(this.execState());
    next.settings['racing'] = structuredClone(snap.world) as unknown as Record<string, unknown>;
    try {
      validateSceneData(next);
    } catch (err) {
      return `restore refused: ${(err as Error).message}`;
    }
    const newDb = snap.world.database ?? this.db;
    const newTrack = snap.trackId ? (trackDef(newDb, snap.trackId) ?? null) : null;
    let mode: 'world-snapshot' | 'legacy-rebuild' = 'legacy-rebuild';
    if (snap.physicsSnapshot != null && snap.physicsMeta != null) {
      const err = await this.restorePhysicsFromSnapshot(snap, newDb);
      if (err) return err;
      mode = 'world-snapshot';
    }
    this.executor = new CommandExecutor({
      initialScene: next, registry: builtinRegistry(), persistence: new MemoryPersistence(next),
      initialGrants: { player: ['scene.edit'] },
    });
    this.raceCacheRevision = -1; // new executor: revision numbers restart
    this.raceCache = null;
    this.db = newDb;
    this.track = newTrack;
    if (mode === 'legacy-rebuild') {
      await this.rebuildPhysics(snap.vehicles);
    }
    this.physStep = snap.physStep;
    this.paused = snap.paused;
    this.settled = snap.settled;
    this.started = snap.world.race !== null;
    if (snap.inside) {
      this.inside = new Map(Object.entries(snap.inside).map(([k, v]) => [k, new Set(v)]));
      this.strandedSteps = snap.strandedSteps ? new Map(Object.entries(snap.strandedSteps)) : new Map();
    } else if (mode === 'world-snapshot') {
      this.recomputeInside();
    }
    if (snap.cmdSeq != null) this.cmdSeq = snap.cmdSeq;
    this.pendingControls = snap.pendingControls ? [...snap.pendingControls] : [];
    this.lastRestoreMode = mode;
    this.inputsLog.length = Math.min(this.inputsLog.length, snap.inputsLogLength);
    this.rejections.length = Math.min(this.rejections.length, snap.rejectionsLength);
    this.events.length = Math.min(this.events.length, snap.eventsLength);
    this.eventCursor = this.events.length;
    return null;
  }

  /**
   * Install physics from a snapshot's Rapier world bytes.
   * Builds the replacement world and vehicles fully on the side;
   * the live physics/vehicles swap only after every check
   * passes, so a refusal leaves the session untouched. The swap
   * itself is synchronous (no await between clearing vehicles
   * and assigning the replacements), so render sync can never
   * observe a disposed body.
   */
  private async restorePhysicsFromSnapshot(snap: RacingSnapshot, db: RacingDatabase): Promise<string | null> {
    const meta = snap.physicsMeta!;
    // Scene coherence: the snapshot's static-body set must be
    // this scene's collider/bridge entity set (bytes from
    // another scene would install foreign geometry).
    const sceneBodyIds = Object.values(this.scene.entities)
      .filter((e) => e.components['Collider'] || e.components['Bridge'])
      .map((e) => e.id)
      .sort();
    const metaBodyIds = Object.keys(meta.entityBodies).sort();
    if (JSON.stringify(sceneBodyIds) !== JSON.stringify(metaBodyIds)) {
      return `restore refused: ${RACING_RESTORE_ERR.PHYSICS_INVALID}: physics snapshot entity set [${metaBodyIds.join(', ')}] does not match scene collider entities [${sceneBodyIds.join(', ')}]`;
    }
    const hasTerrain = !!this.scene.terrain?.grid;
    if (hasTerrain !== (meta.terrainCollider !== null)) {
      return `restore refused: ${RACING_RESTORE_ERR.PHYSICS_INVALID}: physics snapshot terrain presence contradicts scene`;
    }
    let bytes: Uint8Array;
    try {
      bytes = base64ToBytes(snap.physicsSnapshot!);
    } catch (err) {
      return `restore refused: ${RACING_RESTORE_ERR.PHYSICS_INVALID}: physicsSnapshot is not decodable base64 (${(err as Error).message})`;
    }
    const physics = new PhysicsWorld();
    try {
      await physics.restorePhysicsSnapshot({
        data: bytes,
        entityBodies: meta.entityBodies,
        terrainCollider: meta.terrainCollider,
        groundBody: meta.groundBody,
      });
    } catch (err) {
      return `restore refused: ${RACING_RESTORE_ERR.PHYSICS_INVALID}: ${(err as Error).message}`;
    }
    const vehicles = new Map<string, RaycastVehicle>();
    if (snap.world.race !== null) {
      const entryIds = this.entries.map((e) => e.racerId).sort();
      const metaVehicleIds = Object.keys(meta.vehicleBodies).sort();
      if (JSON.stringify(entryIds) !== JSON.stringify(metaVehicleIds)) {
        physics.dispose();
        return `restore refused: ${RACING_RESTORE_ERR.PHYSICS_INVALID}: physics snapshot vehicle bodies [${metaVehicleIds.join(', ')}] do not match scene entries [${entryIds.join(', ')}]`;
      }
      for (const entry of this.entries) {
        const tuning = vehicleDef(db, entry.vehicleId)!.tuning;
        let vehicle: RaycastVehicle;
        try {
          vehicle = RaycastVehicle.rebind(physics, tuning, meta.vehicleBodies[entry.racerId]!);
        } catch (err) {
          physics.dispose();
          return `restore refused: ${RACING_RESTORE_ERR.PHYSICS_INVALID}: ${(err as Error).message}`;
        }
        const expected = snap.vehicles[entry.racerId];
        if (!expected || !vehicleBodyStatesEqual(vehicle.getState(), expected)) {
          physics.dispose();
          return `restore refused: ${RACING_RESTORE_ERR.VEHICLE_STATE_MISMATCH}: restored body state for '${entry.racerId}' disagrees with snapshot vehicle state (snapshot edited after capture, or physics bytes from another world)`;
        }
        vehicles.set(entry.racerId, vehicle);
      }
    }
    this.vehicles.clear();
    this.physics?.dispose();
    this.physics = physics;
    this.vehicles = vehicles;
    return null;
  }

  private async rebuildPhysics(vehicleStates: Record<string, VehicleState>): Promise<void> {
    // Clear vehicles BEFORE disposing the world: render sync can
    // run while the rebuild is in flight (GameRuntime.loadSave
    // syncs synchronously), and reading a vehicle whose Rapier
    // body was freed throws inside the wasm bindings.
    this.vehicles.clear();
    this.physics?.dispose();
    this.physics = new PhysicsWorld();
    await this.physics.init();
    this.physics.buildFromScene(this.scene);
    if (this.track) {
      for (const entry of this.entries) {
        const tuning = vehicleDef(this.db, entry.vehicleId)!.tuning;
        const state = vehicleStates[entry.racerId];
        const spawn = state
          ? { position: state.position, yawDeg: headingDegFromQuaternion(state.quaternion) }
          : { position: { x: this.track.checkpoints[0]!.position.x, y: vehicleSpawnY(tuning, 0), z: this.track.checkpoints[0]!.position.z }, yawDeg: 0 };
        const vehicle = new RaycastVehicle(this.physics, tuning, spawn);
        if (state) vehicle.setState(state);
        this.vehicles.set(entry.racerId, vehicle);
      }
    }
    this.recomputeInside();
  }

  /**
   * Replay an input log on a fresh session: controls recorded in
   * the log are applied at the same inter-step points, then each
   * entry's inputs are fed verbatim. Returns the terminal hashes
   * (plus the session for inspection).
   */
  static async replay(
    scene: SceneData,
    inputsLog: RacingInputLogEntry[],
    opts?: { trackId?: string; laps?: number },
  ): Promise<{ raceHash: string | null; vehicleHashes: Record<string, string>; session: RacingSession }> {
    const session = new RacingSession(scene);
    await session.init(opts?.trackId, opts?.laps);
    for (const entry of inputsLog) {
      for (const control of entry.controls ?? []) {
        if (control === 'pause') await session.pause();
        else if (control === 'resume') await session.resume();
        else if (control === 'settle') await session.endRace();
        else if (control.startsWith('respawn:')) await session.respawn(control.slice('respawn:'.length));
      }
      await session.step(entry.inputs);
    }
    return { raceHash: session.raceHashNow(), vehicleHashes: session.vehicleHashes(), session };
  }

  // ---- save slice (U3) ------------------------------------------------------------------

  /** Export the integrity-hashed save slice (snapshot + full input log). */
  exportSaveSlice(): RacingSaveSlice {
    return encodeRacingSaveSlice(this.snapshot(), this.inputsLog);
  }

  private decodeSlice(raw: unknown): { ok: true; slice: RacingSaveSlice } | { ok: false; error: string } {
    const decoded = decodeRacingSaveSlice(raw, this.db);
    if (!decoded.ok) return decoded;
    const race = decoded.slice.snapshot.world.race;
    if (race) {
      const entryIds = this.entries.map((e) => e.racerId).sort();
      const raceIds = race.racers.map((r) => r.racerId).sort();
      if (JSON.stringify(entryIds) !== JSON.stringify(raceIds)) {
        return { ok: false, error: `RACING_SAVE_INCOHERENT: save racers [${raceIds.join(', ')}] do not match scene entries [${entryIds.join(', ')}]` };
      }
    }
    return decoded;
  }

  /** Synchronous slice validation (decode + deep validation +
   *  scene-entry coherence). Returns a named error or null; live
   *  state is untouched. GameRuntime.loadSave runs this before
   *  starting the async install so a corrupt slice is refused on
   *  the existing synchronous error path. */
  validateSaveSlice(raw: unknown): string | null {
    const decoded = this.decodeSlice(raw);
    return decoded.ok ? null : decoded.error;
  }

  /**
   * Install a save slice: decode (named refusal on any defect,
   * live state untouched), then restore through the authoritative
   * validated path and adopt the slice's input log so replay
   * continues from the saved history. Async because physics
   * restore awaits Rapier init; callers await racingPump().
   */
  async importSaveSlice(raw: unknown): Promise<string | null> {
    const decoded = this.decodeSlice(raw);
    if (!decoded.ok) return decoded.error;
    const err = await this.restore(decoded.slice.snapshot as RacingSnapshot);
    if (err) return err;
    this.inputsLog.length = 0;
    for (const entry of decoded.slice.inputsLog) this.inputsLog.push(structuredClone(entry));
    return null;
  }

  // ---- render sync + state --------------------------------------------------------------

  /** Write vehicle transforms into the render scene; chase camera behind the human car. */
  syncRenderScene(renderScene: SceneData, cameraEntityId: string): void {
    for (const entry of this.entries) {
      const vehicle = this.vehicles.get(entry.racerId);
      const entity = renderScene.entities[entry.entityId];
      if (!vehicle || !entity) continue;
      const s = vehicle.getState();
      const t = entity.components['Transform'] ?? (entity.components['Transform'] = {});
      t['position'] = { ...s.position };
      t['rotation'] = quatToEuler(s.quaternion);
    }
    const cam = renderScene.entities[cameraEntityId];
    const human = this.vehicles.get(this.humanEntry.racerId);
    if (cam && human) {
      const s = human.getState();
      const heading = (headingDegFromQuaternion(s.quaternion) * Math.PI) / 180;
      const t = cam.components['Transform'] ?? (cam.components['Transform'] = {});
      t['position'] = {
        x: s.position.x - Math.sin(heading) * 9,
        y: s.position.y + 3.5,
        z: s.position.z - Math.cos(heading) * 9,
      };
      // Renderer camera yaw 0 faces -Z (Three convention), while
      // vehicle heading 0 faces +Z: offset by 180 so the chase
      // camera looks along the car's forward, not backwards.
      t['rotation'] = { x: -12, y: headingDegFromQuaternion(s.quaternion) + 180, z: 0 };
    }
  }

  onLifecycle(): void { /* no input latches to reset */ }

  state(): {
    race: RaceState | null;
    vehicles: Record<string, VehicleState>;
    rejections: RacingRejection[];
    events: RacingSessionEvent[];
    mirrorStep: number;
    physicsStep: number;
    paused: boolean;
    settled: boolean;
    raceHash: string | null;
    vehicleHashes: Record<string, string>;
    inputsLogLength: number;
    humanRacerId: string;
    revision: number;
    lastRestoreMode: 'world-snapshot' | 'legacy-rebuild' | null;
    errors: { message: string }[];
  } {
    const vehicles: Record<string, VehicleState> = {};
    for (const [id, v] of this.vehicles) vehicles[id] = v.getState();
    return {
      race: this.race() ? structuredClone(this.race()) : null,
      vehicles,
      rejections: [...this.rejections],
      events: [...this.events],
      mirrorStep: this.mirrorStep,
      physicsStep: this.physStep,
      paused: this.paused,
      settled: this.settled,
      raceHash: this.raceHashNow(),
      vehicleHashes: this.vehicleHashes(),
      inputsLogLength: this.inputsLog.length,
      humanRacerId: this.humanRacerId,
      revision: this.revision,
      lastRestoreMode: this.lastRestoreMode,
      errors: [...this.errors],
    };
  }
}
