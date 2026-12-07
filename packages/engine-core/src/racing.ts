// G5 Racing framework core (2.3.0): serializable track/vehicle
// definitions, bounded vehicle tuning, and a deterministic
// fixed-step race state machine (countdown, ordered checkpoints,
// lap timing, pause, respawn, settlement). Zero DOM/Three/Rapier
// deps — physics lives in later units and feeds this core through
// advanceRace/recordCheckpointPass only.
//
// Authority model (mirrors G4 cards):
// - Authoritative race state lives in settings.racing (scene
//   settings, M0-governed). Operations validate fully before
//   mutating; a rejected operation leaves the state byte-identical
//   (raceHash unchanged), so WAL replay converges exactly.
// - Checkpoint order is a hard-failure defense: a racer must pass
//   checkpoints 1..n-1 in order and then checkpoint 0 (start/finish
//   line) to complete a lap. Passing a future checkpoint is
//   rejected with CHECKPOINT_OUT_OF_ORDER and no state change;
//   re-triggering the most recently passed checkpoint is an
//   idempotent duplicate (trigger volumes re-fire while a car sits
//   inside them), also with no state change.
// - Lap times are append-only: lapTimesSteps only ever gains a new
//   entry at a start-line crossing; earlier entries are never
//   rewritten. All timing is integer fixed steps — the core never
//   reads a wall clock or RNG (no Date.now/Math.random), so the
//   same operation sequence always produces the same raceHash.
// - eventLog is a capped race-event journal (MAX_RACE_EVENTS,
//   oldest pruned with prunedEvents counting the loss). It is NOT
//   the audit chain: M0 WAL records are the audit authority, and
//   validateRaceState deliberately does not derive progress from
//   the prunable log.
import { sha256Hex } from './hash.js';

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface CheckpointDef {
  id: string;
  position: Vec3Like;
  /** Trigger radius in metres; must be finite and > 0. */
  radius: number;
  name?: string;
}

export interface TrackDef {
  id: string;
  name: string;
  /**
   * Ordered checkpoints. checkpoints[0] is the start/finish line:
   * a racer must pass 1..n-1 in order, then 0, to complete a lap.
   */
  checkpoints: CheckpointDef[];
  defaultLaps: number;
}

export interface VehicleTuning {
  mass: number;
  engineForce: number;
  brakeForce: number;
  reverseForce: number;
  maxSteerAngleDeg: number;
  suspensionStiffness: number;
  suspensionDampingRelaxation: number;
  suspensionDampingCompression: number;
  suspensionRestLength: number;
  wheelRadius: number;
  wheelBase: number;
  trackWidth: number;
  frictionSlip: number;
  centerOfMassY: number;
}

export interface VehicleDef {
  id: string;
  name: string;
  tuning: VehicleTuning;
}

export interface RacingRules {
  defaultLaps: number;
  /** Fixed steps of countdown before the green light (0 = immediate). */
  countdownSteps: number;
  maxRacers: number;
}

export interface RacingDatabase {
  tracks: TrackDef[];
  vehicles: VehicleDef[];
  rules: RacingRules;
}

/**
 * Finite sanity bounds per tuning field. Units follow the
 * Rapier-style raycast vehicle controller the physics unit will
 * drive (mass kg, forces N at the contact patch, lengths m,
 * steer degrees, suspension stiffness/damping in controller
 * units). Bounds span karts to heavy SUVs and deliberately allow
 * degenerate-but-finite setups (0 engine force for coast tests,
 * 0 friction slip for ice tests); playability is a content
 * concern, finiteness and gross-range sanity are enforced here.
 */
export const TUNING_BOUNDS: Record<keyof VehicleTuning, { min: number; max: number }> = {
  mass: { min: 200, max: 3000 },
  engineForce: { min: 0, max: 20000 },
  brakeForce: { min: 0, max: 20000 },
  reverseForce: { min: 0, max: 10000 },
  maxSteerAngleDeg: { min: 5, max: 60 },
  suspensionStiffness: { min: 1, max: 200 },
  suspensionDampingRelaxation: { min: 0, max: 20 },
  suspensionDampingCompression: { min: 0, max: 20 },
  suspensionRestLength: { min: 0.05, max: 2 },
  wheelRadius: { min: 0.1, max: 1.5 },
  wheelBase: { min: 1, max: 6 },
  trackWidth: { min: 0.8, max: 3 },
  frictionSlip: { min: 0, max: 10 },
  centerOfMassY: { min: -1, max: 1 },
};

export const TUNING_FIELDS = Object.keys(TUNING_BOUNDS) as (keyof VehicleTuning)[];

export type RacePhase = 'countdown' | 'running' | 'paused' | 'finished';

export interface RacerState {
  racerId: string;
  vehicleId: string;
  isAi: boolean;
  /** Current lap, 1-based. A finished racer sits at lapsRequired+1. */
  lap: number;
  /** Index into the track checkpoints expected next. */
  nextCheckpoint: number;
  /** Completed lap durations in steps. Append-only, never rewritten. */
  lapTimesSteps: number[];
  /** Race step at which the current lap started. */
  lapStartStep: number;
  bestLapSteps: number | null;
  /** Race step at which the racer finished, or null while racing. */
  totalSteps: number | null;
  finished: boolean;
  finishPosition: number | null;
  respawnCount: number;
  /** Race step of the most recent accepted checkpoint pass. */
  lastCheckpointStep: number;
}

export type RaceEventKind =
  | 'checkpoint' | 'lap' | 'finish' | 'respawn' | 'start' | 'pause' | 'resume' | 'settle';

export const RACE_EVENT_KINDS: RaceEventKind[] = [
  'checkpoint', 'lap', 'finish', 'respawn', 'start', 'pause', 'resume', 'settle',
];

export interface RaceEvent {
  /** Race step at which the event occurred (0 before the green light). */
  step: number;
  kind: RaceEventKind;
  racerId?: string;
  checkpointId?: string;
  /** Lap the event belongs to (lap/finish: the completed lap). */
  lap?: number;
  lapTimeSteps?: number;
}

export interface RaceResult {
  position: number;
  racerId: string;
  finished: boolean;
  totalSteps: number | null;
  bestLapSteps: number | null;
  lapTimesSteps: number[];
  respawnCount: number;
}

export interface RaceState {
  raceSeq: number;
  trackId: string;
  lapsRequired: number;
  phase: RacePhase;
  /** Fixed steps elapsed since the green light (integer). */
  step: number;
  countdownLeft: number;
  /** Phase to return to on resume; non-null exactly while paused. */
  pausedFrom: 'countdown' | 'running' | null;
  /** Checkpoint ids snapshot from the track at race creation, in order. */
  checkpointIds: string[];
  racers: RacerState[];
  results: RaceResult[] | null;
  eventLog: RaceEvent[];
  prunedEvents: number;
}

export interface RacingWorldState {
  enabled: boolean;
  database: RacingDatabase | null;
  race: RaceState | null;
  raceSeq: number;
}

export const RACING_ERR = {
  NOT_INITIALIZED: 'RACING_NOT_INITIALIZED',
  NO_RACE: 'RACING_NO_RACE',
  TRACK_NOT_FOUND: 'RACING_TRACK_NOT_FOUND',
  VEHICLE_NOT_FOUND: 'RACING_VEHICLE_NOT_FOUND',
  RACER_NOT_FOUND: 'RACING_RACER_NOT_FOUND',
  CHECKPOINT_NOT_FOUND: 'RACING_CHECKPOINT_NOT_FOUND',
  CHECKPOINT_OUT_OF_ORDER: 'RACING_CHECKPOINT_OUT_OF_ORDER',
  RACE_NOT_RUNNING: 'RACING_RACE_NOT_RUNNING',
  RACE_FINISHED: 'RACING_RACE_FINISHED',
  RACER_FINISHED: 'RACING_RACER_FINISHED',
  INVALID_TUNING: 'RACING_INVALID_TUNING',
  INVALID_DATABASE: 'RACING_INVALID_DATABASE',
  DUPLICATE_RACER: 'RACING_DUPLICATE_RACER',
  TOO_MANY_RACERS: 'RACING_TOO_MANY_RACERS',
  INVALID_LAPS: 'RACING_INVALID_LAPS',
  INVALID_PHASE: 'RACING_INVALID_PHASE',
  // Step-addressed operations (*At, U2) refuse to move the race
  // clock backwards; a race in progress also blocks database
  // replacement at the command layer.
  STEP_REGRESSION: 'RACING_STEP_REGRESSION',
  RACE_ACTIVE: 'RACING_RACE_ACTIVE',
  // Argument-shape failures the brief requires to error without
  // naming a code (non-integer steps, empty racerId, ...).
  INVALID_ARGUMENT: 'RACING_INVALID_ARGUMENT',
} as const;

export type RacingResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string };

function ok<T>(value: T): RacingResult<T> { return { ok: true, value }; }
function err<T>(code: string, message: string): RacingResult<T> { return { ok: false, code, message }; }

/** Race-event journal cap; older events are pruned (see header). */
export const MAX_RACE_EVENTS = 512;

// ---- Lookups -----------------------------------------------------------------

export function trackDef(db: RacingDatabase, id: string): TrackDef | undefined {
  return db.tracks.find((t) => t.id === id);
}
export function vehicleDef(db: RacingDatabase, id: string): VehicleDef | undefined {
  return db.vehicles.find((v) => v.id === id);
}
export function racerOf(state: RaceState, racerId: string): RacerState | undefined {
  return state.racers.find((r) => r.racerId === racerId);
}
export function emptyRacingWorld(): RacingWorldState {
  return { enabled: true, database: null, race: null, raceSeq: 0 };
}

/** Public scene accessor: the racing world in settings.racing, or null. */
export function racingWorldOfScene(scene: { settings: Record<string, unknown> }): RacingWorldState | null {
  const w = scene.settings['racing'] as RacingWorldState | undefined;
  return w && typeof w === 'object' ? w : null;
}

/** Write a racing world into scene settings (deep-cloned, like cards). */
export function writeRacingWorld(scene: { settings: Record<string, unknown> }, world: RacingWorldState): void {
  scene.settings['racing'] = structuredClone(world) as unknown as Record<string, unknown>;
}

export interface RacingEntryInfo {
  entityId: string;
  racerId: string;
  vehicleId: string;
  isAi: boolean;
  displayName: string;
}

/** Public entry accessor: RacingEntry components, sorted by racerId
 *  (the grid order the command layer uses). Malformed entries
 *  (missing racerId/vehicleId) are skipped here; the command layer
 *  rejects them by name at race start. */
export function racingEntryList(scene: { entities: Record<string, { id: string; components: Record<string, Record<string, unknown>> }> }): RacingEntryInfo[] {
  const entries: RacingEntryInfo[] = [];
  for (const e of Object.values(scene.entities)) {
    const s = e.components['RacingEntry'];
    if (!s) continue;
    const racerId = s['racerId'];
    const vehicleId = s['vehicleId'];
    if (typeof racerId !== 'string' || racerId.length === 0 || typeof vehicleId !== 'string' || vehicleId.length === 0) continue;
    entries.push({
      entityId: e.id, racerId, vehicleId,
      isAi: s['isAi'] === true,
      displayName: typeof s['displayName'] === 'string' && s['displayName'].length > 0 ? s['displayName'] : racerId,
    });
  }
  entries.sort((a, b) => (a.racerId < b.racerId ? -1 : a.racerId > b.racerId ? 1 : 0));
  return entries;
}

// ---- Validation --------------------------------------------------------------

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function validateVehicleTuning(raw: unknown): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['tuning must be an object'];
  const t = raw as Record<string, unknown>;
  for (const field of TUNING_FIELDS) {
    const v = t[field];
    const { min, max } = TUNING_BOUNDS[field];
    if (typeof v !== 'number') {
      errors.push(`tuning.${field} must be a number`);
    } else if (Number.isNaN(v)) {
      errors.push(`tuning.${field} must not be NaN`);
    } else if (!Number.isFinite(v)) {
      errors.push(`tuning.${field} must be finite`);
    } else if (v < min || v > max) {
      errors.push(`tuning.${field} ${v} outside ${min}..${max}`);
    }
  }
  return errors;
}

export function validateTrackDef(raw: unknown): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['track def must be an object'];
  const t = raw as TrackDef;
  if (typeof t.id !== 'string' || t.id.length === 0) errors.push('track def missing id');
  const label = typeof t.id === 'string' && t.id.length > 0 ? `track '${t.id}'` : 'track';
  if (typeof t.name !== 'string' || t.name.length === 0) errors.push(`${label} missing name`);
  if (!isInt(t.defaultLaps) || t.defaultLaps < 1 || t.defaultLaps > 99) {
    errors.push(`${label} defaultLaps must be an integer 1..99`);
  }
  if (!Array.isArray(t.checkpoints)) {
    errors.push(`${label} checkpoints must be an array`);
    return errors;
  }
  if (t.checkpoints.length < 2 || t.checkpoints.length > 64) {
    errors.push(`${label} checkpoints count ${t.checkpoints.length} outside 2..64`);
  }
  const cpIds = new Set<string>();
  for (const [i, cp] of t.checkpoints.entries()) {
    if (!cp || typeof cp.id !== 'string' || cp.id.length === 0) {
      errors.push(`${label} checkpoint ${i} missing id`);
      continue;
    }
    if (cpIds.has(cp.id)) errors.push(`${label} duplicate checkpoint id '${cp.id}'`);
    cpIds.add(cp.id);
    const p = cp.position;
    if (!p || typeof p !== 'object' || !isFiniteNumber(p.x) || !isFiniteNumber(p.y) || !isFiniteNumber(p.z)) {
      errors.push(`${label} checkpoint '${cp.id}' position must have finite x/y/z`);
    }
    if (!isFiniteNumber(cp.radius) || cp.radius <= 0) {
      errors.push(`${label} checkpoint '${cp.id}' radius must be finite and > 0`);
    }
    if (cp.name !== undefined && typeof cp.name !== 'string') {
      errors.push(`${label} checkpoint '${cp.id}' name must be a string`);
    }
  }
  return errors;
}

export function validateRacingDatabase(raw: unknown): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['racing database must be an object'];
  const db = raw as RacingDatabase;
  if (!Array.isArray(db.tracks)) errors.push('database.tracks must be an array');
  if (!Array.isArray(db.vehicles)) errors.push('database.vehicles must be an array');
  if (!db.rules || typeof db.rules !== 'object') errors.push('database.rules must be an object');
  if (errors.length > 0) return errors;

  const trackIds = new Set<string>();
  for (const t of db.tracks) {
    if (t && typeof t.id === 'string' && t.id.length > 0) {
      if (trackIds.has(t.id)) errors.push(`duplicate track id '${t.id}'`);
      trackIds.add(t.id);
    }
    errors.push(...validateTrackDef(t));
  }
  const vehicleIds = new Set<string>();
  for (const v of db.vehicles) {
    if (!v || typeof v.id !== 'string' || v.id.length === 0) { errors.push('vehicle def missing id'); continue; }
    if (vehicleIds.has(v.id)) errors.push(`duplicate vehicle id '${v.id}'`);
    vehicleIds.add(v.id);
    if (typeof v.name !== 'string' || v.name.length === 0) errors.push(`vehicle '${v.id}' missing name`);
    for (const e of validateVehicleTuning(v.tuning)) errors.push(`vehicle '${v.id}' ${e}`);
  }
  const r = db.rules;
  if (!isInt(r.defaultLaps) || r.defaultLaps < 1 || r.defaultLaps > 99) errors.push('rules.defaultLaps must be an integer 1..99');
  if (!isInt(r.countdownSteps) || r.countdownSteps < 0 || r.countdownSteps > 3600) errors.push('rules.countdownSteps must be an integer 0..3600');
  if (!isInt(r.maxRacers) || r.maxRacers < 1 || r.maxRacers > 16) errors.push('rules.maxRacers must be an integer 1..16');
  return errors;
}

export function validateRacingEntry(raw: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (typeof raw['racerId'] !== 'string' || (raw['racerId'] as string).length === 0) errors.push('RacingEntry.racerId must be a non-empty string');
  if (typeof raw['vehicleId'] !== 'string' || (raw['vehicleId'] as string).length === 0) errors.push('RacingEntry.vehicleId must be a non-empty string');
  if (typeof raw['isAi'] !== 'boolean') errors.push('RacingEntry.isAi must be boolean');
  return errors;
}

// ---- Progress & settlement ordering -------------------------------------------

/** Checkpoints already passed within the current lap (0..n-1). */
function passedInLap(racer: RacerState, checkpointCount: number): number {
  return racer.nextCheckpoint === 0 ? checkpointCount - 1 : racer.nextCheckpoint - 1;
}

/** Total checkpoints passed across all laps (settle ordering key). */
function totalPassed(racer: RacerState, checkpointCount: number): number {
  return (racer.lap - 1) * checkpointCount + passedInLap(racer, checkpointCount);
}

/**
 * Comparable progress key: higher is further along the race.
 * Encodes (lap, within-lap checkpoint position) as lap*128 + slot,
 * where slot is nextCheckpoint with 0 (heading for the start line,
 * furthest within the lap) mapped to 127. Monotonic with
 * (lap, passedInLap) because checkpoint counts are <= 64.
 * Finished racers (lap = lapsRequired+1) outrank everyone.
 */
export function progressKey(racer: RacerState): number {
  return racer.lap * 128 + (racer.nextCheckpoint === 0 ? 127 : racer.nextCheckpoint);
}

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Pure settlement ordering. Finishers rank above non-finishers;
 * finishers by totalSteps asc, then bestLapSteps asc, then
 * racerId; non-finishers by progress (lap desc, checkpoints
 * passed desc), then lastCheckpointStep asc, then racerId.
 */
function computeResults(state: RaceState): RaceResult[] {
  const n = state.checkpointIds.length;
  const finishers = state.racers.filter((r) => r.finished).sort((a, b) =>
    ((a.totalSteps ?? Number.POSITIVE_INFINITY) - (b.totalSteps ?? Number.POSITIVE_INFINITY)) ||
    ((a.bestLapSteps ?? Number.POSITIVE_INFINITY) - (b.bestLapSteps ?? Number.POSITIVE_INFINITY)) ||
    cmpStr(a.racerId, b.racerId));
  const unfinished = state.racers.filter((r) => !r.finished).sort((a, b) =>
    (totalPassed(b, n) - totalPassed(a, n)) ||
    (a.lastCheckpointStep - b.lastCheckpointStep) ||
    cmpStr(a.racerId, b.racerId));
  return [...finishers, ...unfinished].map((r, i) => ({
    position: i + 1,
    racerId: r.racerId,
    finished: r.finished,
    totalSteps: r.totalSteps,
    bestLapSteps: r.bestLapSteps,
    lapTimesSteps: [...r.lapTimesSteps],
    respawnCount: r.respawnCount,
  }));
}

// ---- Race-state deep validation ------------------------------------------------

/**
 * Deep validation: a forged state must be rejected. Checks lap /
 * lapTimes / best-lap / total-step arithmetic, checkpoint bounds,
 * finish-position contiguity and ordering, phase/countdown
 * coherence, event-log shape, and (when settled) that results
 * exactly match the settlement ordering recomputed from racers.
 */
export function validateRaceState(state: RaceState, db: RacingDatabase): string[] {
  const errors: string[] = [];
  if (!state || typeof state !== 'object') return ['race state must be an object'];
  if (!isInt(state.raceSeq) || state.raceSeq < 0) errors.push('raceSeq must be a non-negative integer');
  if (!isInt(state.lapsRequired) || state.lapsRequired < 1 || state.lapsRequired > 99) {
    errors.push('lapsRequired must be an integer 1..99');
  }
  if (!isInt(state.step) || state.step < 0) errors.push('step must be a non-negative integer');
  if (!isInt(state.countdownLeft) || state.countdownLeft < 0) errors.push('countdownLeft must be a non-negative integer');
  if (!isInt(state.prunedEvents) || state.prunedEvents < 0) errors.push('prunedEvents must be a non-negative integer');

  const tracks = db && Array.isArray(db.tracks) ? db.tracks : [];
  const vehicles = db && Array.isArray(db.vehicles) ? db.vehicles : [];
  const track = tracks.find((t) => t.id === state.trackId);
  if (!track) errors.push(`track '${state.trackId}' not in database`);
  const checkpointIds = Array.isArray(state.checkpointIds) ? state.checkpointIds : [];
  if (track) {
    const expected = track.checkpoints.map((c) => c.id);
    if (checkpointIds.length !== expected.length || checkpointIds.some((id, i) => id !== expected[i])) {
      errors.push('checkpointIds do not match the track checkpoints');
    }
  }
  const n = checkpointIds.length;
  if (n < 2 || n > 64) errors.push(`checkpointIds count ${n} outside 2..64`);
  if (new Set(checkpointIds).size !== n) errors.push('checkpointIds contain duplicates');
  const maxRacers = db?.rules && isInt(db.rules.maxRacers) ? db.rules.maxRacers : 16;
  const countdownSteps = db?.rules && isInt(db.rules.countdownSteps) ? db.rules.countdownSteps : 3600;

  // Phase / countdown coherence.
  if (!['countdown', 'running', 'paused', 'finished'].includes(state.phase)) {
    errors.push(`phase '${state.phase}' is not a race phase`);
  }
  if (state.phase === 'countdown') {
    if (state.step !== 0) errors.push('countdown phase must have step 0');
    if (state.countdownLeft < 1) errors.push('countdown phase must have countdownLeft >= 1');
    if (state.countdownLeft > countdownSteps) errors.push('countdownLeft exceeds rules.countdownSteps');
    if (state.pausedFrom !== null) errors.push('pausedFrom must be null outside paused phase');
  }
  if (state.phase === 'running') {
    if (state.countdownLeft !== 0) errors.push('running phase must have countdownLeft 0');
    if (state.pausedFrom !== null) errors.push('pausedFrom must be null outside paused phase');
  }
  if (state.phase === 'paused') {
    if (state.pausedFrom !== 'countdown' && state.pausedFrom !== 'running') {
      errors.push('paused phase must record pausedFrom countdown|running');
    } else if (state.pausedFrom === 'countdown') {
      if (state.step !== 0) errors.push('paused-from-countdown must have step 0');
      if (state.countdownLeft < 1) errors.push('paused-from-countdown must have countdownLeft >= 1');
      if (state.countdownLeft > countdownSteps) errors.push('countdownLeft exceeds rules.countdownSteps');
    } else if (state.countdownLeft !== 0) {
      errors.push('paused-from-running must have countdownLeft 0');
    }
  }
  if (state.phase === 'finished') {
    if (state.pausedFrom !== null) errors.push('pausedFrom must be null outside paused phase');
    if (state.countdownLeft !== 0) errors.push('finished phase must have countdownLeft 0');
    if (!Array.isArray(state.results)) errors.push('finished phase must carry results');
  }
  if (state.results !== null && state.phase !== 'finished') {
    errors.push('results present but phase is not finished');
  }

  // Racers.
  if (!Array.isArray(state.racers) || state.racers.length < 1 || state.racers.length > maxRacers) {
    errors.push(`racers count must be 1..${maxRacers}`);
    return errors;
  }
  const racerIds = new Set<string>();
  const finishPositions: number[] = [];
  for (const r of state.racers) {
    if (!r || typeof r.racerId !== 'string' || r.racerId.length === 0) { errors.push('racer missing racerId'); continue; }
    if (racerIds.has(r.racerId)) errors.push(`duplicate racer '${r.racerId}'`);
    racerIds.add(r.racerId);
    if (!vehicles.some((v) => v.id === r.vehicleId)) errors.push(`racer '${r.racerId}' vehicle '${r.vehicleId}' not in database`);
    if (typeof r.isAi !== 'boolean') errors.push(`racer '${r.racerId}' isAi must be boolean`);
    if (!isInt(r.lap) || r.lap < 1) errors.push(`racer '${r.racerId}' lap must be an integer >= 1`);
    if (!isInt(r.nextCheckpoint) || r.nextCheckpoint < 0 || r.nextCheckpoint >= Math.max(n, 1)) {
      errors.push(`racer '${r.racerId}' nextCheckpoint ${r.nextCheckpoint} outside 0..${n - 1}`);
    }
    if (!Array.isArray(r.lapTimesSteps) || r.lapTimesSteps.some((v) => !isInt(v) || v < 0)) {
      errors.push(`racer '${r.racerId}' lapTimesSteps must be non-negative integers`);
      continue;
    }
    if (isInt(r.lap) && r.lap - 1 !== r.lapTimesSteps.length) {
      errors.push(`racer '${r.racerId}' lap ${r.lap} inconsistent with ${r.lapTimesSteps.length} lap times`);
    }
    const lapSum = r.lapTimesSteps.reduce((a, b) => a + b, 0);
    if (!isInt(r.lapStartStep) || r.lapStartStep < 0) {
      errors.push(`racer '${r.racerId}' lapStartStep must be a non-negative integer`);
    } else if (r.lapStartStep !== lapSum) {
      errors.push(`racer '${r.racerId}' lapStartStep ${r.lapStartStep} != sum of lap times ${lapSum}`);
    }
    if (!isInt(r.lastCheckpointStep) || r.lastCheckpointStep < 0) {
      errors.push(`racer '${r.racerId}' lastCheckpointStep must be a non-negative integer`);
    } else {
      if (isInt(state.step) && r.lastCheckpointStep > state.step) {
        errors.push(`racer '${r.racerId}' lastCheckpointStep ${r.lastCheckpointStep} exceeds race step ${state.step}`);
      }
      if (isInt(r.lapStartStep) && r.lastCheckpointStep < r.lapStartStep) {
        errors.push(`racer '${r.racerId}' lastCheckpointStep precedes lapStartStep`);
      }
    }
    if (isInt(r.lapStartStep) && isInt(state.step) && r.lapStartStep > state.step) {
      errors.push(`racer '${r.racerId}' lapStartStep exceeds race step`);
    }
    const expectedBest = r.lapTimesSteps.length === 0 ? null : Math.min(...r.lapTimesSteps);
    if (r.bestLapSteps !== expectedBest) {
      errors.push(`racer '${r.racerId}' bestLapSteps ${r.bestLapSteps} != min lap time ${expectedBest}`);
    }
    if (!isInt(r.respawnCount) || r.respawnCount < 0) errors.push(`racer '${r.racerId}' respawnCount must be a non-negative integer`);
    if (typeof r.finished !== 'boolean') {
      errors.push(`racer '${r.racerId}' finished must be boolean`);
      continue;
    }
    if (r.finished) {
      if (r.lapTimesSteps.length !== state.lapsRequired) {
        errors.push(`finished racer '${r.racerId}' must have exactly lapsRequired lap times`);
      }
      if (r.lap !== state.lapsRequired + 1) errors.push(`finished racer '${r.racerId}' lap must be lapsRequired+1`);
      if (!isInt(r.totalSteps) || r.totalSteps < 0) {
        errors.push(`finished racer '${r.racerId}' totalSteps must be a non-negative integer`);
      } else if (r.totalSteps !== r.lapStartStep) {
        errors.push(`finished racer '${r.racerId}' totalSteps ${r.totalSteps} != lapStartStep ${r.lapStartStep}`);
      }
      if (!isInt(r.finishPosition) || r.finishPosition < 1) {
        errors.push(`finished racer '${r.racerId}' finishPosition must be a positive integer`);
      } else {
        finishPositions.push(r.finishPosition);
      }
      if (r.nextCheckpoint !== 1) errors.push(`finished racer '${r.racerId}' nextCheckpoint must be 1 (just crossed the start line)`);
      if (r.lastCheckpointStep !== r.totalSteps) errors.push(`finished racer '${r.racerId}' lastCheckpointStep must equal totalSteps`);
    } else {
      if (r.totalSteps !== null) errors.push(`unfinished racer '${r.racerId}' totalSteps must be null`);
      if (r.finishPosition !== null) errors.push(`unfinished racer '${r.racerId}' finishPosition must be null`);
      if (r.lapTimesSteps.length >= state.lapsRequired) {
        errors.push(`unfinished racer '${r.racerId}' has lapsRequired lap times but is not finished`);
      }
    }
  }
  // Finish positions: unique, contiguous 1..F, ordered by totalSteps.
  const sortedPositions = [...finishPositions].sort((a, b) => a - b);
  if (sortedPositions.some((p, i) => p !== i + 1)) {
    errors.push(`finishPositions must be unique and contiguous 1..${finishPositions.length}`);
  }
  const byPosition = state.racers.filter((r) => r.finished && isInt(r.finishPosition))
    .sort((a, b) => (a.finishPosition ?? 0) - (b.finishPosition ?? 0));
  for (let i = 1; i < byPosition.length; i++) {
    if ((byPosition[i]!.totalSteps ?? 0) < (byPosition[i - 1]!.totalSteps ?? 0)) {
      errors.push('finishPosition order contradicts totalSteps order');
      break;
    }
  }

  // Event log shape (progress is never derived from the prunable log).
  if (!Array.isArray(state.eventLog)) {
    errors.push('eventLog must be an array');
  } else {
    if (state.eventLog.length > MAX_RACE_EVENTS) errors.push(`eventLog exceeds ${MAX_RACE_EVENTS} entries`);
    let prevStep = 0;
    for (const [i, e] of state.eventLog.entries()) {
      if (!e || !RACE_EVENT_KINDS.includes(e.kind)) { errors.push(`event ${i} has unknown kind`); continue; }
      if (!isInt(e.step) || e.step < 0) errors.push(`event ${i} step must be a non-negative integer`);
      else {
        if (isInt(state.step) && e.step > state.step) errors.push(`event ${i} step exceeds race step`);
        if (e.step < prevStep) errors.push(`event ${i} step goes backwards`);
        prevStep = e.step;
      }
      if (e.racerId !== undefined && !racerIds.has(e.racerId)) errors.push(`event ${i} references unknown racer '${e.racerId}'`);
      if (e.checkpointId !== undefined && !checkpointIds.includes(e.checkpointId)) {
        errors.push(`event ${i} references unknown checkpoint '${e.checkpointId}'`);
      }
      if (e.lap !== undefined && (!isInt(e.lap) || e.lap < 1)) errors.push(`event ${i} lap must be a positive integer`);
      if (e.lapTimeSteps !== undefined && (!isInt(e.lapTimeSteps) || e.lapTimeSteps < 0)) {
        errors.push(`event ${i} lapTimeSteps must be a non-negative integer`);
      }
    }
  }

  // Settled results must exactly match the recomputed ordering.
  if (Array.isArray(state.results)) {
    if (state.results.length !== state.racers.length) {
      errors.push('results length must equal racers length');
    } else {
      const expected = computeResults(state);
      for (const [i, res] of state.results.entries()) {
        const exp = expected[i]!;
        if (!res || res.position !== i + 1) { errors.push(`result ${i} position must be ${i + 1}`); continue; }
        if (res.racerId !== exp.racerId) {
          errors.push(`result ${i} racer '${res.racerId}' contradicts settlement ordering (expected '${exp.racerId}')`);
          continue;
        }
        if (res.finished !== exp.finished || res.totalSteps !== exp.totalSteps ||
            res.bestLapSteps !== exp.bestLapSteps || res.respawnCount !== exp.respawnCount ||
            !Array.isArray(res.lapTimesSteps) || res.lapTimesSteps.length !== exp.lapTimesSteps.length ||
            res.lapTimesSteps.some((v, j) => v !== exp.lapTimesSteps[j])) {
          errors.push(`result ${i} for '${res.racerId}' does not match racer state`);
        }
        const racer = state.racers.find((r) => r.racerId === res.racerId);
        if (racer?.finished && racer.finishPosition !== res.position) {
          errors.push(`finished racer '${res.racerId}' finishPosition contradicts settled position`);
        }
      }
    }
  }
  return errors;
}

export function validateRacingWorld(world: RacingWorldState): string[] {
  const errors: string[] = [];
  if (!world || typeof world !== 'object') return ['racing world must be an object'];
  if (typeof world.enabled !== 'boolean') errors.push('enabled must be boolean');
  if (world.database) errors.push(...validateRacingDatabase(world.database));
  if (world.race) {
    if (!world.database) errors.push('race present without database');
    else errors.push(...validateRaceState(world.race, world.database));
  }
  if (!isInt(world.raceSeq) || world.raceSeq < 0) errors.push('raceSeq invalid');
  return errors;
}

// ---- Race operations -------------------------------------------------------------

function pushEvent(state: RaceState, event: RaceEvent): void {
  state.eventLog.push(event);
  if (state.eventLog.length > MAX_RACE_EVENTS) {
    const drop = state.eventLog.length - MAX_RACE_EVENTS;
    state.eventLog.splice(0, drop);
    state.prunedEvents += drop;
  }
}

function guardState(state: RaceState): RacingResult<never> | null {
  if (!state || typeof state !== 'object') return err(RACING_ERR.NO_RACE, 'no race state');
  return null;
}

export interface RacingEntryConfig { racerId: string; vehicleId: string; isAi: boolean }

/**
 * Create a race on a track. Laps default to the track's
 * defaultLaps. With countdownSteps > 0 the race starts in
 * countdown; with 0 it starts running and records the start event.
 */
export function createRace(
  db: RacingDatabase, raceSeq: number, trackId: string,
  entries: RacingEntryConfig[], laps?: number,
): RacingResult<RaceState> {
  const dbErrors = validateRacingDatabase(db);
  if (dbErrors.length > 0) return err(RACING_ERR.INVALID_DATABASE, `invalid racing database: ${dbErrors.join('; ')}`);
  if (!isInt(raceSeq) || raceSeq < 0) return err(RACING_ERR.INVALID_ARGUMENT, 'raceSeq must be a non-negative integer');
  const track = trackDef(db, trackId);
  if (!track) return err(RACING_ERR.TRACK_NOT_FOUND, `unknown track '${trackId}'`);
  const lapsRequired = laps ?? track.defaultLaps;
  if (!isInt(lapsRequired) || lapsRequired < 1 || lapsRequired > 99) {
    return err(RACING_ERR.INVALID_LAPS, `laps must be an integer 1..99, got ${lapsRequired}`);
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    return err(RACING_ERR.INVALID_ARGUMENT, 'at least one racer entry is required');
  }
  if (entries.length > db.rules.maxRacers) {
    return err(RACING_ERR.TOO_MANY_RACERS, `${entries.length} entries exceed maxRacers ${db.rules.maxRacers}`);
  }
  const seen = new Set<string>();
  for (const e of entries) {
    if (!e || typeof e.racerId !== 'string' || e.racerId.length === 0) {
      return err(RACING_ERR.INVALID_ARGUMENT, 'entry racerId must be a non-empty string');
    }
    if (seen.has(e.racerId)) return err(RACING_ERR.DUPLICATE_RACER, `duplicate racer '${e.racerId}'`);
    seen.add(e.racerId);
    if (typeof e.vehicleId !== 'string' || !vehicleDef(db, e.vehicleId)) {
      return err(RACING_ERR.VEHICLE_NOT_FOUND, `unknown vehicle '${e.vehicleId}'`);
    }
    if (typeof e.isAi !== 'boolean') return err(RACING_ERR.INVALID_ARGUMENT, `entry '${e.racerId}' isAi must be boolean`);
  }
  const countdown = db.rules.countdownSteps;
  const state: RaceState = {
    raceSeq,
    trackId,
    lapsRequired,
    phase: countdown > 0 ? 'countdown' : 'running',
    step: 0,
    countdownLeft: countdown,
    pausedFrom: null,
    checkpointIds: track.checkpoints.map((c) => c.id),
    racers: entries.map((e) => ({
      racerId: e.racerId,
      vehicleId: e.vehicleId,
      isAi: e.isAi,
      lap: 1,
      nextCheckpoint: 1,
      lapTimesSteps: [],
      lapStartStep: 0,
      bestLapSteps: null,
      totalSteps: null,
      finished: false,
      finishPosition: null,
      respawnCount: 0,
      lastCheckpointStep: 0,
    })),
    results: null,
    eventLog: [],
    prunedEvents: 0,
  };
  if (state.phase === 'running') pushEvent(state, { step: 0, kind: 'start' });
  return ok(state);
}

/**
 * Advance the race clock by fixed steps. In countdown the steps
 * first consume countdownLeft; steps beyond the green light count
 * into the race step (the clock starts at 0 exactly at the green
 * light). In paused/finished phases this is a no-op success.
 */
export function advanceRace(state: RaceState, steps: number): RacingResult<void> {
  const g = guardState(state);
  if (g) return g;
  if (!isInt(steps) || steps < 0) return err(RACING_ERR.INVALID_ARGUMENT, `steps must be a non-negative integer, got ${steps}`);
  if (state.phase === 'countdown') {
    if (steps < state.countdownLeft) {
      state.countdownLeft -= steps;
    } else {
      const leftover = steps - state.countdownLeft;
      state.countdownLeft = 0;
      state.phase = 'running';
      pushEvent(state, { step: 0, kind: 'start' });
      state.step += leftover;
    }
  } else if (state.phase === 'running') {
    state.step += steps;
  }
  return ok(undefined);
}

export interface CheckpointPassOutcome {
  /** True when the trigger re-fired the just-passed checkpoint. */
  duplicate: boolean;
  lapCompleted: boolean;
  lapTimeSteps: number | null;
  /** True when this pass finished the racer's race. */
  finished: boolean;
}

/**
 * Record a checkpoint trigger at the current race step. The
 * expected checkpoint is accepted (start-line passes complete a
 * lap and may finish the racer); the just-passed checkpoint is an
 * idempotent duplicate; any future checkpoint is rejected with
 * CHECKPOINT_OUT_OF_ORDER and no state change.
 */
export function recordCheckpointPass(
  state: RaceState, racerId: string, checkpointId: string,
): RacingResult<CheckpointPassOutcome> {
  const g = guardState(state);
  if (g) return g;
  if (state.phase === 'finished') return err(RACING_ERR.RACE_FINISHED, 'race is finished');
  if (state.phase !== 'running') return err(RACING_ERR.RACE_NOT_RUNNING, `race is not running (phase ${state.phase})`);
  const racer = racerOf(state, racerId);
  if (!racer) return err(RACING_ERR.RACER_NOT_FOUND, `unknown racer '${racerId}'`);
  if (racer.finished) return err(RACING_ERR.RACER_FINISHED, `racer '${racerId}' has already finished`);
  const idx = state.checkpointIds.indexOf(checkpointId);
  if (idx < 0) return err(RACING_ERR.CHECKPOINT_NOT_FOUND, `unknown checkpoint '${checkpointId}'`);
  const n = state.checkpointIds.length;
  if (idx !== racer.nextCheckpoint) {
    if (idx === (racer.nextCheckpoint - 1 + n) % n) {
      return ok({ duplicate: true, lapCompleted: false, lapTimeSteps: null, finished: false });
    }
    return err(RACING_ERR.CHECKPOINT_OUT_OF_ORDER,
      `racer '${racerId}' must pass '${state.checkpointIds[racer.nextCheckpoint]}' next, got '${checkpointId}'`);
  }
  const step = state.step;
  racer.lastCheckpointStep = step;
  pushEvent(state, { step, kind: 'checkpoint', racerId, checkpointId, lap: racer.lap });
  let lapCompleted = false;
  let lapTimeSteps: number | null = null;
  let finishedNow = false;
  if (idx === 0) {
    lapTimeSteps = step - racer.lapStartStep;
    racer.lapTimesSteps.push(lapTimeSteps);
    racer.bestLapSteps = racer.bestLapSteps === null ? lapTimeSteps : Math.min(racer.bestLapSteps, lapTimeSteps);
    const completedLap = racer.lap;
    pushEvent(state, { step, kind: 'lap', racerId, checkpointId, lap: completedLap, lapTimeSteps });
    racer.lap += 1;
    racer.lapStartStep = step;
    lapCompleted = true;
    if (racer.lap > state.lapsRequired) {
      const finishedBefore = state.racers.filter((r) => r.finished).length;
      racer.finished = true;
      racer.totalSteps = step;
      racer.finishPosition = finishedBefore + 1;
      pushEvent(state, { step, kind: 'finish', racerId, checkpointId, lap: completedLap });
      finishedNow = true;
    }
  }
  racer.nextCheckpoint = (idx + 1) % n;
  return ok({ duplicate: false, lapCompleted, lapTimeSteps, finished: finishedNow });
}

/** Pause from countdown or running; the race clock freezes. */
export function pauseRace(state: RaceState): RacingResult<void> {
  const g = guardState(state);
  if (g) return g;
  if (state.phase !== 'countdown' && state.phase !== 'running') {
    return err(RACING_ERR.INVALID_PHASE, `cannot pause from phase ${state.phase}`);
  }
  state.pausedFrom = state.phase;
  state.phase = 'paused';
  pushEvent(state, { step: state.step, kind: 'pause' });
  return ok(undefined);
}

/** Resume to the phase the race was paused from. */
export function resumeRace(state: RaceState): RacingResult<void> {
  const g = guardState(state);
  if (g) return g;
  if (state.phase !== 'paused' || state.pausedFrom === null) {
    return err(RACING_ERR.INVALID_PHASE, `cannot resume from phase ${state.phase}`);
  }
  state.phase = state.pausedFrom;
  state.pausedFrom = null;
  pushEvent(state, { step: state.step, kind: 'resume' });
  return ok(undefined);
}

/**
 * Record a respawn: returns the target checkpoint id (the most
 * recently passed checkpoint, or the start line before any pass).
 * Progress and the lap clock are untouched — the penalty is the
 * time lost, which keeps counting.
 */
export function recordRespawn(state: RaceState, racerId: string): RacingResult<string> {
  const g = guardState(state);
  if (g) return g;
  if (state.phase === 'finished') return err(RACING_ERR.RACE_FINISHED, 'race is finished');
  if (state.phase !== 'running') return err(RACING_ERR.RACE_NOT_RUNNING, `race is not running (phase ${state.phase})`);
  const racer = racerOf(state, racerId);
  if (!racer) return err(RACING_ERR.RACER_NOT_FOUND, `unknown racer '${racerId}'`);
  if (racer.finished) return err(RACING_ERR.RACER_FINISHED, `racer '${racerId}' has already finished`);
  const n = state.checkpointIds.length;
  const targetId = state.checkpointIds[(racer.nextCheckpoint - 1 + n) % n]!;
  racer.respawnCount += 1;
  pushEvent(state, { step: state.step, kind: 'respawn', racerId, checkpointId: targetId });
  return ok(targetId);
}

/**
 * Settle the race: compute final results and finish the phase.
 * Idempotent — once settled, later calls return the stored
 * results without touching state. Settlement also writes each
 * finisher's finishPosition back to the settled position, so a
 * same-step photo-finish decided by the best-lap tie-break agrees
 * with the live finish order shown after settlement.
 */
export function settleRace(state: RaceState): RacingResult<RaceResult[]> {
  const g = guardState(state);
  if (g) return g;
  if (state.results !== null) return ok(state.results);
  const results = computeResults(state);
  state.results = results;
  for (const res of results) {
    if (!res.finished) continue;
    const racer = racerOf(state, res.racerId);
    if (racer) racer.finishPosition = res.position;
  }
  state.phase = 'finished';
  state.pausedFrom = null;
  state.countdownLeft = 0;
  pushEvent(state, { step: state.step, kind: 'settle' });
  return ok(results);
}

// ---- Step-addressed operations (U2) ----------------------------------------------
// The runtime session drives physics in fixed steps and reports
// events by absolute race step (steps since the green light). The
// *At operations advance the race clock to that step and then run
// the plain operation, so the core clock is driven entirely by
// event commands and never free-runs. atStep is always a race
// step: during countdown, advancing to atStep first burns the
// remaining countdown (the green light lands exactly at step 0)
// and then counts atStep steps into the race. While paused the
// clock is frozen, so advancing to a different step is refused.
// A rejected *At operation leaves the state byte-identical (the
// advance is rehearsed on a clone and only committed on success),
// preserving the U1 rejection invariant; the next accepted event
// at a later step simply advances the clock further.

function advanceToStep(state: RaceState, atStep: number): RacingResult<void> {
  if (!isInt(atStep) || atStep < 0) {
    return err(RACING_ERR.INVALID_ARGUMENT, `atStep must be a non-negative integer, got ${atStep}`);
  }
  if (atStep < state.step) {
    return err(RACING_ERR.STEP_REGRESSION, `atStep ${atStep} precedes current race step ${state.step}`);
  }
  if (state.phase === 'countdown') return advanceRace(state, state.countdownLeft + atStep);
  if (state.phase === 'running') return advanceRace(state, atStep - state.step);
  if (state.phase === 'paused') {
    if (atStep !== state.step) {
      return err(RACING_ERR.INVALID_PHASE, `cannot advance to step ${atStep} while paused at step ${state.step}`);
    }
    return ok(undefined);
  }
  // finished: the clock is closed; settleRaceAt stays idempotent
  // and the other operations reject on phase as usual.
  return ok(undefined);
}

function atStepOp<T>(state: RaceState, atStep: number, op: (trial: RaceState) => RacingResult<T>): RacingResult<T> {
  const g = guardState(state);
  if (g) return g;
  const trial = structuredClone(state);
  const adv = advanceToStep(trial, atStep);
  if (!adv.ok) return adv;
  const r = op(trial);
  if (!r.ok) return r;
  Object.assign(state, trial);
  return r;
}

/** Advance to atStep, then record a checkpoint pass there. */
export function recordCheckpointPassAt(
  state: RaceState, racerId: string, checkpointId: string, atStep: number,
): RacingResult<CheckpointPassOutcome> {
  return atStepOp(state, atStep, (trial) => recordCheckpointPass(trial, racerId, checkpointId));
}

/** Advance to atStep, then pause. Pausing at step 0 during the
 *  countdown lands paused exactly at the green light. */
export function pauseRaceAt(state: RaceState, atStep: number): RacingResult<void> {
  return atStepOp(state, atStep, (trial) => pauseRace(trial));
}

/** Advance to atStep, then resume. While paused atStep must equal
 *  the frozen race step. */
export function resumeRaceAt(state: RaceState, atStep: number): RacingResult<void> {
  return atStepOp(state, atStep, (trial) => resumeRace(trial));
}

/** Advance to atStep, then settle. Idempotent once settled. */
export function settleRaceAt(state: RaceState, atStep: number): RacingResult<RaceResult[]> {
  return atStepOp(state, atStep, (trial) => settleRace(trial));
}

// ---- Hashing ---------------------------------------------------------------------

// Mirrors cards' matchHash canonical form, with serialize.ts's
// undefined-skipping so hashes survive JSON round-trips.
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}';
}

export function raceHash(state: RaceState): string {
  return sha256Hex(canonical(state));
}
