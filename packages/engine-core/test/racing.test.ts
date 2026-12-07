// G5 racing core unit tests: tuning/database validation, race
// lifecycle, ordered-checkpoint hard-failure defense, lap timing,
// pause/respawn/settle semantics, forged-state rejection, hashing,
// event-log pruning. Style mirrors cards.test.ts.
import { describe, expect, it } from 'vitest';
import {
  createRace, advanceRace, recordCheckpointPass, pauseRace, resumeRace,
  recordRespawn, settleRace, progressKey, raceHash, racerOf,
  recordCheckpointPassAt, pauseRaceAt, resumeRaceAt, settleRaceAt,
  validateVehicleTuning, validateTrackDef, validateRacingDatabase,
  validateRaceState, validateRacingWorld, validateRacingEntry,
  emptyRacingWorld, racingWorldOfScene, writeRacingWorld, racingEntryList,
  RACING_ERR, MAX_RACE_EVENTS, TUNING_BOUNDS,
  type RacingDatabase, type RaceState, type VehicleTuning,
} from '../src/racing.js';
import { builtinRegistry, emptyScene, type SceneData } from '../src/scene.js';
import { CommandExecutor, type CommandEnvelope } from '../src/executor.js';
import { MemoryPersistence } from '../src/memory-persistence.js';
import { validateSceneData, serializeScene } from '../src/serialize.js';

const TUNING: VehicleTuning = {
  mass: 1200, engineForce: 8000, brakeForce: 6000, reverseForce: 3000,
  maxSteerAngleDeg: 35, suspensionStiffness: 30,
  suspensionDampingRelaxation: 2.3, suspensionDampingCompression: 4.4,
  suspensionRestLength: 0.3, wheelRadius: 0.35, wheelBase: 2.7,
  trackWidth: 1.6, frictionSlip: 1.4, centerOfMassY: -0.2,
};

export const TEST_DB: RacingDatabase = {
  tracks: [
    {
      id: 'oval', name: 'Oval', defaultLaps: 3,
      checkpoints: [
        { id: 'cp0', position: { x: 0, y: 0, z: 0 }, radius: 6, name: 'Start' },
        { id: 'cp1', position: { x: 100, y: 0, z: 0 }, radius: 8 },
        { id: 'cp2', position: { x: 100, y: 0, z: 100 }, radius: 8 },
        { id: 'cp3', position: { x: 0, y: 0, z: 100 }, radius: 8 },
      ],
    },
    {
      id: 'sprint', name: 'Sprint', defaultLaps: 1,
      checkpoints: [
        { id: 's0', position: { x: 0, y: 0, z: 0 }, radius: 5 },
        { id: 's1', position: { x: 50, y: 0, z: 0 }, radius: 5 },
      ],
    },
  ],
  vehicles: [
    { id: 'car-a', name: 'Car A', tuning: TUNING },
    { id: 'car-b', name: 'Car B', tuning: { ...TUNING, mass: 900, engineForce: 10000 } },
  ],
  rules: { defaultLaps: 3, countdownSteps: 180, maxRacers: 4 },
};

const ENTRIES = [
  { racerId: 'r1', vehicleId: 'car-a', isAi: false },
  { racerId: 'r2', vehicleId: 'car-b', isAi: true },
];

function newRace(laps?: number, entries = ENTRIES, db: RacingDatabase = TEST_DB, trackId = 'oval'): RaceState {
  const r = createRace(db, 1, trackId, entries, laps);
  if (!r.ok) throw new Error(r.message);
  return r.value;
}

/** Race already past the countdown, clock at step 0. */
function runningRace(laps?: number, entries = ENTRIES, db: RacingDatabase = TEST_DB, trackId = 'oval'): RaceState {
  const s = newRace(laps, entries, db, trackId);
  if (s.phase === 'countdown') {
    const r = advanceRace(s, s.countdownLeft);
    if (!r.ok) throw new Error(r.message);
  }
  expect(s.phase).toBe('running');
  expect(s.step).toBe(0);
  return s;
}

function advanceTo(s: RaceState, step: number): void {
  const r = advanceRace(s, step - s.step);
  if (!r.ok) throw new Error(r.message);
  expect(s.step).toBe(step);
}

function pass(s: RaceState, racerId: string, cp: string, atStep: number): void {
  advanceTo(s, atStep);
  const r = recordCheckpointPass(s, racerId, cp);
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  expect(r.value.duplicate).toBe(false);
}

/** Drive one racer through a full oval lap ending at endStep. */
function driveLap(s: RaceState, racerId: string, endStep: number): void {
  const start = s.step;
  const quarter = Math.max(1, Math.floor((endStep - start) / 4));
  pass(s, racerId, 'cp1', start + quarter);
  pass(s, racerId, 'cp2', start + quarter * 2);
  pass(s, racerId, 'cp3', start + quarter * 3);
  pass(s, racerId, 'cp0', endStep);
}

describe('vehicle tuning validation', () => {
  it('accepts a valid tuning', () => {
    expect(validateVehicleTuning(TUNING)).toEqual([]);
  });
  it('names NaN, Infinity, out-of-bounds and missing fields individually', () => {
    const bad: Record<string, unknown> = { ...TUNING };
    bad['mass'] = Number.NaN;
    bad['engineForce'] = Number.POSITIVE_INFINITY;
    bad['maxSteerAngleDeg'] = 90;
    bad['wheelRadius'] = 0.01;
    delete bad['frictionSlip'];
    bad['centerOfMassY'] = 'low';
    const errors = validateVehicleTuning(bad);
    expect(errors.some((e) => e.includes('tuning.mass') && e.includes('NaN'))).toBe(true);
    expect(errors.some((e) => e.includes('tuning.engineForce') && e.includes('finite'))).toBe(true);
    expect(errors.some((e) => e.includes('tuning.maxSteerAngleDeg') && e.includes('outside'))).toBe(true);
    expect(errors.some((e) => e.includes('tuning.wheelRadius') && e.includes('outside'))).toBe(true);
    expect(errors.some((e) => e.includes('tuning.frictionSlip'))).toBe(true);
    expect(errors.some((e) => e.includes('tuning.centerOfMassY'))).toBe(true);
    expect(errors).toHaveLength(6);
  });
  it('every bound is finite and ordered; boundary values pass', () => {
    for (const [field, b] of Object.entries(TUNING_BOUNDS)) {
      expect(Number.isFinite(b.min), field).toBe(true);
      expect(Number.isFinite(b.max), field).toBe(true);
      expect(b.min, field).toBeLessThan(b.max);
      const atMin = { ...TUNING, [field]: b.min };
      const atMax = { ...TUNING, [field]: b.max };
      expect(validateVehicleTuning(atMin), field).toEqual([]);
      expect(validateVehicleTuning(atMax), field).toEqual([]);
    }
  });
  it('rejects non-object tuning', () => {
    expect(validateVehicleTuning(null)).toHaveLength(1);
    expect(validateVehicleTuning(42)).toHaveLength(1);
  });
});

describe('track + database validation', () => {
  it('accepts the test database', () => {
    expect(validateRacingDatabase(TEST_DB)).toEqual([]);
    expect(validateTrackDef(TEST_DB.tracks[0])).toEqual([]);
  });
  it('rejects duplicate ids at every level', () => {
    const bad = structuredClone(TEST_DB);
    bad.tracks.push(structuredClone(bad.tracks[0]!));
    bad.vehicles.push(structuredClone(bad.vehicles[0]!));
    bad.tracks[1]!.checkpoints.push({ id: 's1', position: { x: 1, y: 0, z: 0 }, radius: 3 });
    const errors = validateRacingDatabase(bad);
    expect(errors.some((e) => e.includes("duplicate track id 'oval'"))).toBe(true);
    expect(errors.some((e) => e.includes("duplicate vehicle id 'car-a'"))).toBe(true);
    expect(errors.some((e) => e.includes("duplicate checkpoint id 's1'"))).toBe(true);
  });
  it('rejects too few / too many checkpoints and illegal radius/position', () => {
    const few = structuredClone(TEST_DB.tracks[0]!);
    few.checkpoints = few.checkpoints.slice(0, 1);
    expect(validateTrackDef(few).some((e) => e.includes('outside 2..64'))).toBe(true);
    const many = structuredClone(TEST_DB.tracks[0]!);
    many.checkpoints = Array.from({ length: 65 }, (_, i) => ({
      id: `c${i}`, position: { x: i, y: 0, z: 0 }, radius: 3,
    }));
    expect(validateTrackDef(many).some((e) => e.includes('outside 2..64'))).toBe(true);
    const badRadius = structuredClone(TEST_DB.tracks[0]!);
    badRadius.checkpoints[1]!.radius = 0;
    badRadius.checkpoints[2]!.radius = -2;
    badRadius.checkpoints[3]!.radius = Number.NaN;
    const radiusErrors = validateTrackDef(badRadius);
    expect(radiusErrors.filter((e) => e.includes('radius'))).toHaveLength(3);
    const badPos = structuredClone(TEST_DB.tracks[0]!);
    badPos.checkpoints[1]!.position.x = Number.POSITIVE_INFINITY;
    expect(validateTrackDef(badPos).some((e) => e.includes('position'))).toBe(true);
  });
  it('rejects illegal laps / racers / countdown rules and bad vehicle tuning', () => {
    const bad = structuredClone(TEST_DB);
    bad.tracks[0]!.defaultLaps = 0;
    bad.rules.defaultLaps = 100;
    bad.rules.maxRacers = 17;
    bad.rules.countdownSteps = 3601;
    bad.vehicles[0]!.tuning.mass = 50;
    const errors = validateRacingDatabase(bad);
    expect(errors.some((e) => e.includes("track 'oval' defaultLaps"))).toBe(true);
    expect(errors.some((e) => e.includes('rules.defaultLaps'))).toBe(true);
    expect(errors.some((e) => e.includes('rules.maxRacers'))).toBe(true);
    expect(errors.some((e) => e.includes('rules.countdownSteps'))).toBe(true);
    expect(errors.some((e) => e.includes("vehicle 'car-a' tuning.mass"))).toBe(true);
  });
});

describe('createRace validation', () => {
  it('creates a countdown race with initialized racers; laps default to the track', () => {
    const s = newRace();
    expect(s.phase).toBe('countdown');
    expect(s.countdownLeft).toBe(180);
    expect(s.step).toBe(0);
    expect(s.lapsRequired).toBe(3);
    expect(s.checkpointIds).toEqual(['cp0', 'cp1', 'cp2', 'cp3']);
    expect(s.results).toBeNull();
    for (const r of s.racers) {
      expect(r.lap).toBe(1);
      expect(r.nextCheckpoint).toBe(1);
      expect(r.lapTimesSteps).toEqual([]);
      expect(r.bestLapSteps).toBeNull();
      expect(r.finished).toBe(false);
    }
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
    expect(newRace(5).lapsRequired).toBe(5);
  });
  it('rejects unknown track/vehicle, duplicate racer, overflow, bad laps, bad db', () => {
    let r = createRace(TEST_DB, 1, 'nope', ENTRIES);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.TRACK_NOT_FOUND);
    r = createRace(TEST_DB, 1, 'oval', [{ racerId: 'x', vehicleId: 'nope', isAi: false }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.VEHICLE_NOT_FOUND);
    r = createRace(TEST_DB, 1, 'oval', [
      { racerId: 'x', vehicleId: 'car-a', isAi: false },
      { racerId: 'x', vehicleId: 'car-b', isAi: true },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.DUPLICATE_RACER);
    r = createRace(TEST_DB, 1, 'oval', Array.from({ length: 5 }, (_, i) => ({
      racerId: `r${i}`, vehicleId: 'car-a', isAi: true,
    })));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.TOO_MANY_RACERS);
    r = createRace(TEST_DB, 1, 'oval', []);
    expect(r.ok).toBe(false);
    for (const laps of [0, 100, 2.5, Number.NaN]) {
      r = createRace(TEST_DB, 1, 'oval', ENTRIES, laps);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe(RACING_ERR.INVALID_LAPS);
    }
    const badDb = structuredClone(TEST_DB);
    badDb.vehicles[0]!.tuning.mass = Number.NaN;
    r = createRace(badDb, 1, 'oval', ENTRIES);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.INVALID_DATABASE);
  });
  it('countdownSteps 0 starts running immediately with a start event', () => {
    const db = structuredClone(TEST_DB);
    db.rules.countdownSteps = 0;
    const s = newRace(undefined, ENTRIES, db);
    expect(s.phase).toBe('running');
    expect(s.eventLog).toEqual([{ step: 0, kind: 'start' }]);
    expect(validateRaceState(s, db)).toEqual([]);
  });
});

describe('countdown + clock', () => {
  it('countdown drains, then running starts at step 0 with a start event', () => {
    const s = newRace();
    expect(advanceRace(s, 100).ok).toBe(true);
    expect(s.phase).toBe('countdown');
    expect(s.countdownLeft).toBe(80);
    expect(s.step).toBe(0);
    expect(advanceRace(s, 80).ok).toBe(true);
    expect(s.phase).toBe('running');
    expect(s.step).toBe(0);
    expect(s.eventLog).toEqual([{ step: 0, kind: 'start' }]);
    expect(advanceRace(s, 30).ok).toBe(true);
    expect(s.step).toBe(30);
  });
  it('steps beyond the green light count into the race step', () => {
    const s = newRace();
    expect(advanceRace(s, 200).ok).toBe(true);
    expect(s.phase).toBe('running');
    expect(s.step).toBe(20);
  });
  it('rejects negative / fractional / NaN steps with state unchanged', () => {
    const s = runningRace();
    advanceTo(s, 10);
    const hash = raceHash(s);
    for (const steps of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = advanceRace(s, steps);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe(RACING_ERR.INVALID_ARGUMENT);
    }
    expect(raceHash(s)).toBe(hash);
  });
  it('checkpoint passes during countdown are rejected', () => {
    const s = newRace();
    const hash = raceHash(s);
    const r = recordCheckpointPass(s, 'r1', 'cp1');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.RACE_NOT_RUNNING);
    expect(raceHash(s)).toBe(hash);
  });
});

describe('checkpoint order + lap timing', () => {
  it('ordered passes complete a lap; lap times append and never rewrite', () => {
    const s = runningRace(3);
    driveLap(s, 'r1', 100);
    const r1 = racerOf(s, 'r1')!;
    expect(r1.lapTimesSteps).toEqual([100]);
    expect(r1.lap).toBe(2);
    expect(r1.nextCheckpoint).toBe(1);
    expect(r1.bestLapSteps).toBe(100);
    expect(r1.lapStartStep).toBe(100);
    driveLap(s, 'r1', 180);
    expect(r1.lapTimesSteps).toEqual([100, 80]);
    expect(r1.lapTimesSteps[0]).toBe(100);
    expect(r1.bestLapSteps).toBe(80);
    driveLap(s, 'r1', 270);
    expect(r1.lapTimesSteps).toEqual([100, 80, 90]);
    expect(r1.bestLapSteps).toBe(80);
    expect(r1.finished).toBe(true);
    expect(r1.totalSteps).toBe(270);
    expect(r1.finishPosition).toBe(1);
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
    const kinds = s.eventLog.map((e) => e.kind);
    expect(kinds.filter((k) => k === 'lap')).toHaveLength(3);
    expect(kinds.filter((k) => k === 'finish')).toHaveLength(1);
    expect(s.eventLog.find((e) => e.kind === 'lap')!.lapTimeSteps).toBe(100);
  });
  it('skipping a checkpoint is rejected with state byte-identical', () => {
    const s = runningRace();
    advanceTo(s, 10);
    const hash = raceHash(s);
    const r = recordCheckpointPass(s, 'r1', 'cp2');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.CHECKPOINT_OUT_OF_ORDER);
    expect(raceHash(s)).toBe(hash);
    expect(racerOf(s, 'r1')!.nextCheckpoint).toBe(1);
  });
  it('reverse-order and early start-line crossings are rejected', () => {
    const s = runningRace();
    const hash = raceHash(s);
    // Last checkpoint first (reverse order).
    let r = recordCheckpointPass(s, 'r1', 'cp3');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.CHECKPOINT_OUT_OF_ORDER);
    expect(raceHash(s)).toBe(hash);
    // Cross the start line early after only cp1.
    pass(s, 'r1', 'cp1', 10);
    const hash2 = raceHash(s);
    r = recordCheckpointPass(s, 'r1', 'cp0');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.CHECKPOINT_OUT_OF_ORDER);
    expect(raceHash(s)).toBe(hash2);
    expect(racerOf(s, 'r1')!.lap).toBe(1);
    expect(racerOf(s, 'r1')!.lapTimesSteps).toEqual([]);
  });
  it('re-triggering the just-passed checkpoint is an idempotent duplicate', () => {
    const s = runningRace();
    // Start-line trigger while still on the grid.
    let r = recordCheckpointPass(s, 'r1', 'cp0');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.duplicate).toBe(true);
    pass(s, 'r1', 'cp1', 10);
    const hash = raceHash(s);
    r = recordCheckpointPass(s, 'r1', 'cp1');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.duplicate).toBe(true);
      expect(r.value.lapCompleted).toBe(false);
    }
    expect(raceHash(s)).toBe(hash);
    // Duplicate start-line trigger right after completing a lap.
    pass(s, 'r1', 'cp2', 20);
    pass(s, 'r1', 'cp3', 30);
    pass(s, 'r1', 'cp0', 40);
    const hash2 = raceHash(s);
    r = recordCheckpointPass(s, 'r1', 'cp0');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.duplicate).toBe(true);
    expect(raceHash(s)).toBe(hash2);
    expect(racerOf(s, 'r1')!.lapTimesSteps).toEqual([40]);
  });
  it('unknown racer / checkpoint / finished racer are rejected distinctly', () => {
    const s = runningRace(1);
    const hash = raceHash(s);
    let r = recordCheckpointPass(s, 'ghost', 'cp1');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.RACER_NOT_FOUND);
    r = recordCheckpointPass(s, 'r1', 'nope');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.CHECKPOINT_NOT_FOUND);
    expect(raceHash(s)).toBe(hash);
    driveLap(s, 'r1', 100);
    expect(racerOf(s, 'r1')!.finished).toBe(true);
    const hash2 = raceHash(s);
    r = recordCheckpointPass(s, 'r1', 'cp1');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.RACER_FINISHED);
    expect(raceHash(s)).toBe(hash2);
  });
  it('two-checkpoint tracks lap correctly', () => {
    const s = runningRace(2, ENTRIES, TEST_DB, 'sprint');
    pass(s, 'r1', 's1', 10);
    pass(s, 'r1', 's0', 25);
    const r1 = racerOf(s, 'r1')!;
    expect(r1.lapTimesSteps).toEqual([25]);
    expect(r1.nextCheckpoint).toBe(1);
    // Duplicate of s1 while heading for s0.
    const dup = recordCheckpointPass(s, 'r1', 's1');
    // s1 was passed, then s0: just-passed is s0, so s1 is expected now.
    expect(dup.ok).toBe(true);
    if (dup.ok) expect(dup.value.duplicate).toBe(false);
    pass(s, 'r1', 's0', 40);
    expect(r1.lapTimesSteps).toEqual([25, 15]);
    expect(r1.finished).toBe(true);
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
  });
  it('progressKey orders by lap then within-lap position', () => {
    const s = runningRace(3);
    const r1 = racerOf(s, 'r1')!;
    const atStart = progressKey(r1);
    pass(s, 'r1', 'cp1', 10);
    const afterCp1 = progressKey(r1);
    pass(s, 'r1', 'cp2', 20);
    pass(s, 'r1', 'cp3', 30);
    const headingHome = progressKey(r1);
    expect(afterCp1).toBeGreaterThan(atStart);
    expect(headingHome).toBeGreaterThan(afterCp1);
    pass(s, 'r1', 'cp0', 40);
    expect(progressKey(r1)).toBeGreaterThan(headingHome);
    expect(progressKey(r1)).toBeGreaterThan(progressKey(racerOf(s, 'r2')!));
  });
});

describe('finish order + settle', () => {
  it('finish positions follow finish order; settle is idempotent byte-for-byte', () => {
    const s = runningRace(1);
    driveLap(s, 'r2', 100);
    driveLap(s, 'r1', 120);
    expect(racerOf(s, 'r2')!.finishPosition).toBe(1);
    expect(racerOf(s, 'r1')!.finishPosition).toBe(2);
    expect(s.phase).toBe('running');
    const settled = settleRace(s);
    expect(settled.ok).toBe(true);
    if (!settled.ok) return;
    expect(s.phase).toBe('finished');
    expect(settled.value.map((r) => r.racerId)).toEqual(['r2', 'r1']);
    expect(settled.value[0]).toMatchObject({ position: 1, finished: true, totalSteps: 100, lapTimesSteps: [100] });
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
    const hash = raceHash(s);
    const again = settleRace(s);
    expect(again.ok).toBe(true);
    if (again.ok) expect(JSON.stringify(again.value)).toBe(JSON.stringify(settled.value));
    expect(raceHash(s)).toBe(hash);
    // After settlement the clock and triggers are closed.
    expect(advanceRace(s, 10).ok).toBe(true);
    expect(s.step).toBe(120);
    const r = recordCheckpointPass(s, 'r1', 'cp1');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.RACE_FINISHED);
  });
  it('same-step photo finish is decided by best lap, positions written back', () => {
    const s = runningRace(2);
    // r2: laps 50+50 (best 50). r1: laps 60+40 (best 40). Both end at 100.
    driveLap(s, 'r2', 50);
    driveLap(s, 'r1', 60);
    // Interleave the second laps so both cross at step 100, r2 first.
    pass(s, 'r1', 'cp1', 70);
    pass(s, 'r2', 'cp1', 75);
    pass(s, 'r1', 'cp2', 80);
    pass(s, 'r2', 'cp2', 85);
    pass(s, 'r1', 'cp3', 90);
    pass(s, 'r2', 'cp3', 95);
    pass(s, 'r2', 'cp0', 100);
    pass(s, 'r1', 'cp0', 100);
    expect(racerOf(s, 'r2')!.lapTimesSteps).toEqual([50, 50]);
    expect(racerOf(s, 'r1')!.lapTimesSteps).toEqual([60, 40]);
    expect(racerOf(s, 'r2')!.finishPosition).toBe(1);
    expect(racerOf(s, 'r1')!.finishPosition).toBe(2);
    const settled = settleRace(s);
    expect(settled.ok).toBe(true);
    if (!settled.ok) return;
    expect(settled.value.map((r) => r.racerId)).toEqual(['r1', 'r2']);
    expect(racerOf(s, 'r1')!.finishPosition).toBe(1);
    expect(racerOf(s, 'r2')!.finishPosition).toBe(2);
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
  });
  it('mid-race settle ranks unfinished racers by progress, then last pass step', () => {
    const entries = [
      { racerId: 'a', vehicleId: 'car-a', isAi: false },
      { racerId: 'b', vehicleId: 'car-a', isAi: true },
      { racerId: 'c', vehicleId: 'car-b', isAi: true },
      { racerId: 'd', vehicleId: 'car-b', isAi: true },
    ];
    const s = runningRace(3, entries);
    driveLap(s, 'a', 100); // a on lap 2
    pass(s, 'b', 'cp1', 110);
    pass(s, 'b', 'cp2', 120); // b lap 1, 2 checkpoints, last pass 120
    pass(s, 'c', 'cp1', 130);
    pass(s, 'c', 'cp2', 140); // c same progress as b but later last pass
    pass(s, 'd', 'cp1', 150); // d behind
    const settled = settleRace(s);
    expect(settled.ok).toBe(true);
    if (!settled.ok) return;
    expect(settled.value.map((r) => r.racerId)).toEqual(['a', 'b', 'c', 'd']);
    expect(settled.value.every((r) => !r.finished && r.totalSteps === null)).toBe(true);
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
  });
  it('results lap times are copies, not aliases of racer state', () => {
    const s = runningRace(1);
    driveLap(s, 'r1', 100);
    const settled = settleRace(s);
    expect(settled.ok).toBe(true);
    if (!settled.ok) return;
    settled.value[0]!.lapTimesSteps.push(999);
    expect(racerOf(s, 'r1')!.lapTimesSteps).toEqual([100]);
  });
});

describe('pause / resume', () => {
  it('pause freezes the lap clock; resume continues seamlessly', () => {
    const s = runningRace(1);
    pass(s, 'r1', 'cp1', 40);
    expect(pauseRace(s).ok).toBe(true);
    expect(s.phase).toBe('paused');
    expect(s.pausedFrom).toBe('running');
    expect(advanceRace(s, 500).ok).toBe(true);
    expect(s.step).toBe(40);
    const blocked = recordCheckpointPass(s, 'r1', 'cp2');
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe(RACING_ERR.RACE_NOT_RUNNING);
    expect(resumeRace(s).ok).toBe(true);
    expect(s.phase).toBe('running');
    expect(s.pausedFrom).toBeNull();
    pass(s, 'r1', 'cp2', 60);
    pass(s, 'r1', 'cp3', 80);
    pass(s, 'r1', 'cp0', 100);
    // Paused wall-time never entered the lap clock: lap is 100 steps.
    expect(racerOf(s, 'r1')!.lapTimesSteps).toEqual([100]);
    expect(s.eventLog.map((e) => e.kind)).toContain('pause');
    expect(s.eventLog.map((e) => e.kind)).toContain('resume');
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
  });
  it('pause during countdown resumes into countdown', () => {
    const s = newRace();
    advanceRace(s, 50);
    expect(pauseRace(s).ok).toBe(true);
    expect(s.pausedFrom).toBe('countdown');
    expect(advanceRace(s, 1000).ok).toBe(true);
    expect(s.countdownLeft).toBe(130);
    expect(resumeRace(s).ok).toBe(true);
    expect(s.phase).toBe('countdown');
    expect(advanceRace(s, 130).ok).toBe(true);
    expect(s.phase).toBe('running');
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
  });
  it('illegal phase transitions are rejected with state unchanged', () => {
    const s = runningRace(1);
    const hash = raceHash(s);
    let r = resumeRace(s);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.INVALID_PHASE);
    expect(raceHash(s)).toBe(hash);
    expect(pauseRace(s).ok).toBe(true);
    const hash2 = raceHash(s);
    r = pauseRace(s);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.INVALID_PHASE);
    expect(raceHash(s)).toBe(hash2);
    expect(resumeRace(s).ok).toBe(true);
    driveLap(s, 'r1', 100);
    expect(settleRace(s).ok).toBe(true);
    const hash3 = raceHash(s);
    r = pauseRace(s);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.INVALID_PHASE);
    expect(raceHash(s)).toBe(hash3);
  });
});

describe('respawn', () => {
  it('targets the last passed checkpoint and never resets progress', () => {
    const s = runningRace(2);
    // Before any pass: start line.
    let r = recordRespawn(s, 'r1');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBe('cp0');
    pass(s, 'r1', 'cp1', 10);
    pass(s, 'r1', 'cp2', 20);
    const before = structuredClone(racerOf(s, 'r1')!);
    advanceTo(s, 35);
    r = recordRespawn(s, 'r1');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBe('cp2');
    const after = racerOf(s, 'r1')!;
    expect(after.respawnCount).toBe(before.respawnCount + 1);
    expect(after.lap).toBe(before.lap);
    expect(after.nextCheckpoint).toBe(before.nextCheckpoint);
    expect(after.lapStartStep).toBe(before.lapStartStep);
    expect(after.lastCheckpointStep).toBe(before.lastCheckpointStep);
    // Lap clock kept running through the respawn.
    pass(s, 'r1', 'cp3', 50);
    pass(s, 'r1', 'cp0', 70);
    expect(after.lapTimesSteps).toEqual([70]);
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
  });
  it('respawn rejects unknown/finished racers and non-running phases', () => {
    const s = runningRace(1);
    let r = recordRespawn(s, 'ghost');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.RACER_NOT_FOUND);
    driveLap(s, 'r1', 100);
    r = recordRespawn(s, 'r1');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.RACER_FINISHED);
    expect(settleRace(s).ok).toBe(true);
    r = recordRespawn(s, 'r2');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.RACE_FINISHED);
    const cd = newRace();
    r = recordRespawn(cd, 'r1');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.RACE_NOT_RUNNING);
  });
});

describe('forged-state rejection (validateRaceState)', () => {
  function midRace(): RaceState {
    const s = runningRace(2);
    driveLap(s, 'r1', 100);
    pass(s, 'r2', 'cp1', 110);
    return s;
  }
  it('accepts every state the operations produce', () => {
    expect(validateRaceState(midRace(), TEST_DB)).toEqual([]);
    expect(validateRaceState(newRace(), TEST_DB)).toEqual([]);
    const s = midRace();
    pauseRace(s);
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
    resumeRace(s);
    driveLap(s, 'r1', 200);
    settleRace(s);
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
  });
  it('rejects tampered lap times / best lap / lap counters', () => {
    const a = midRace();
    racerOf(a, 'r1')!.lapTimesSteps[0] = 1;
    expect(validateRaceState(a, TEST_DB).length).toBeGreaterThan(0);
    const b = midRace();
    racerOf(b, 'r1')!.lapTimesSteps.push(50);
    expect(validateRaceState(b, TEST_DB).some((e) => e.includes('inconsistent'))).toBe(true);
    const c = midRace();
    racerOf(c, 'r1')!.bestLapSteps = 1;
    expect(validateRaceState(c, TEST_DB).some((e) => e.includes('bestLapSteps'))).toBe(true);
    const d = midRace();
    racerOf(d, 'r1')!.lap = 5;
    expect(validateRaceState(d, TEST_DB).length).toBeGreaterThan(0);
  });
  it('rejects duplicate finish positions and inconsistent totals', () => {
    const s = runningRace(1);
    driveLap(s, 'r1', 100);
    driveLap(s, 'r2', 120);
    const dup = structuredClone(s);
    racerOf(dup, 'r2')!.finishPosition = 1;
    expect(validateRaceState(dup, TEST_DB).some((e) => e.includes('finishPositions'))).toBe(true);
    const swapped = structuredClone(s);
    racerOf(swapped, 'r1')!.finishPosition = 2;
    racerOf(swapped, 'r2')!.finishPosition = 1;
    expect(validateRaceState(swapped, TEST_DB).some((e) => e.includes('contradicts totalSteps'))).toBe(true);
    const total = structuredClone(s);
    racerOf(total, 'r1')!.totalSteps = 42;
    expect(validateRaceState(total, TEST_DB).length).toBeGreaterThan(0);
  });
  it('rejects out-of-range nextCheckpoint, unknown vehicle, clock lies', () => {
    const a = midRace();
    racerOf(a, 'r1')!.nextCheckpoint = 99;
    expect(validateRaceState(a, TEST_DB).some((e) => e.includes('nextCheckpoint'))).toBe(true);
    const b = midRace();
    racerOf(b, 'r1')!.vehicleId = 'hovercraft';
    expect(validateRaceState(b, TEST_DB).some((e) => e.includes('not in database'))).toBe(true);
    const c = midRace();
    racerOf(c, 'r2')!.lastCheckpointStep = c.step + 10;
    expect(validateRaceState(c, TEST_DB).some((e) => e.includes('exceeds race step'))).toBe(true);
    const d = midRace();
    racerOf(d, 'r2')!.racerId = 'r1';
    expect(validateRaceState(d, TEST_DB).some((e) => e.includes('duplicate racer'))).toBe(true);
  });
  it('rejects forged settled results', () => {
    const s = runningRace(1);
    driveLap(s, 'r2', 100);
    driveLap(s, 'r1', 120);
    settleRace(s);
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
    const forged = structuredClone(s);
    const tmp = forged.results![0]!;
    forged.results![0] = { ...forged.results![1]!, position: 1 };
    forged.results![1] = { ...tmp, position: 2 };
    expect(validateRaceState(forged, TEST_DB).some((e) => e.includes('settlement ordering'))).toBe(true);
    const edited = structuredClone(s);
    edited.results![0]!.totalSteps = 1;
    expect(validateRaceState(edited, TEST_DB).length).toBeGreaterThan(0);
  });
  it('rejects phase/countdown incoherence', () => {
    const a = newRace();
    a.step = 5;
    expect(validateRaceState(a, TEST_DB).some((e) => e.includes('countdown phase must have step 0'))).toBe(true);
    const b = runningRace();
    b.phase = 'paused';
    expect(validateRaceState(b, TEST_DB).some((e) => e.includes('pausedFrom'))).toBe(true);
    const c = runningRace();
    c.checkpointIds = ['cp0', 'cp2', 'cp1', 'cp3'];
    expect(validateRaceState(c, TEST_DB).some((e) => e.includes('checkpointIds do not match'))).toBe(true);
  });
});

describe('hashing + determinism', () => {
  it('identical operation sequences produce identical hashes', () => {
    const run = (): RaceState => {
      const s = runningRace(2);
      driveLap(s, 'r1', 100);
      pass(s, 'r2', 'cp1', 110);
      recordRespawn(s, 'r2');
      pauseRace(s);
      resumeRace(s);
      driveLap(s, 'r1', 210);
      settleRace(s);
      return s;
    };
    expect(raceHash(run())).toBe(raceHash(run()));
  });
  it('hash survives JSON round-trip and clone; any field change flips it', () => {
    const s = runningRace(2);
    driveLap(s, 'r1', 100);
    const hash = raceHash(s);
    expect(raceHash(structuredClone(s))).toBe(hash);
    expect(raceHash(JSON.parse(JSON.stringify(s)) as RaceState)).toBe(hash);
    const tweaked = structuredClone(s);
    racerOf(tweaked, 'r2')!.respawnCount += 1;
    expect(raceHash(tweaked)).not.toBe(hash);
    const tweaked2 = structuredClone(s);
    tweaked2.step += 1;
    expect(raceHash(tweaked2)).not.toBe(hash);
  });
  it('failed operations never change the hash (all op kinds)', () => {
    const s = runningRace(2);
    pass(s, 'r1', 'cp1', 10);
    const hash = raceHash(s);
    recordCheckpointPass(s, 'r1', 'cp3');
    recordCheckpointPass(s, 'ghost', 'cp2');
    recordCheckpointPass(s, 'r1', 'nope');
    recordRespawn(s, 'ghost');
    resumeRace(s);
    advanceRace(s, -5);
    expect(raceHash(s)).toBe(hash);
  });
});

describe('event log pruning', () => {
  it('caps at MAX_RACE_EVENTS and counts pruned events', () => {
    const db = structuredClone(TEST_DB);
    db.rules.countdownSteps = 0;
    const s = newRace(1, ENTRIES, db);
    expect(s.eventLog).toHaveLength(1); // start
    for (let i = 0; i < 600; i++) {
      const r = recordRespawn(s, 'r1');
      expect(r.ok).toBe(true);
    }
    expect(s.eventLog).toHaveLength(MAX_RACE_EVENTS);
    expect(s.prunedEvents).toBe(601 - MAX_RACE_EVENTS);
    expect(s.eventLog[s.eventLog.length - 1]!.kind).toBe('respawn');
    expect(racerOf(s, 'r1')!.respawnCount).toBe(600);
    expect(validateRaceState(s, db)).toEqual([]);
  });
});

describe('world state + scene entry', () => {
  it('empty world, scene round-trip with clone isolation', () => {
    const world = emptyRacingWorld();
    expect(world).toEqual({ enabled: true, database: null, race: null, raceSeq: 0 });
    expect(validateRacingWorld(world)).toEqual([]);
    world.database = TEST_DB;
    world.race = runningRace(1);
    world.raceSeq = 1;
    expect(validateRacingWorld(world)).toEqual([]);
    const scene = emptyScene('s1', 'Race');
    writeRacingWorld(scene, world);
    const back = racingWorldOfScene(scene);
    expect(back).toEqual(world);
    expect(back).not.toBe(world);
    racerOf(back!.race!, 'r1')!.respawnCount = 99;
    expect(racerOf(world.race!, 'r1')!.respawnCount).toBe(0);
    expect(racingWorldOfScene(emptyScene('s2', 'Empty'))).toBeNull();
    const badWorld = emptyRacingWorld();
    badWorld.race = runningRace(1);
    expect(validateRacingWorld(badWorld).some((e) => e.includes('without database'))).toBe(true);
  });
  it('RacingEntry is registered with cards-style defaults', () => {
    const r = builtinRegistry();
    const entry = r.create('RacingEntry');
    expect(entry).toEqual({ racerId: '', vehicleId: '', isAi: false, displayName: 'Racer' });
    expect(r.validate('RacingEntry', { racerId: 'r1', vehicleId: 'car-a', isAi: true, displayName: 'One' })).toEqual([]);
    expect(r.validate('RacingEntry', { isAi: 'yes' }).length).toBeGreaterThan(0);
  });
  it('validateRacingEntry + racingEntryList mirror the cards seat pattern', () => {
    expect(validateRacingEntry({ racerId: 'r1', vehicleId: 'car-a', isAi: false })).toEqual([]);
    expect(validateRacingEntry({ racerId: '', vehicleId: 'car-a', isAi: false })).toHaveLength(1);
    expect(validateRacingEntry({ racerId: 'r1', isAi: false })).toHaveLength(1);
    const scene = emptyScene('s1', 'Race');
    scene.entities['e2'] = {
      id: 'e2', name: 'B', parentId: null, tags: [],
      components: { RacingEntry: { racerId: 'r2', vehicleId: 'car-b', isAi: true, displayName: 'Two' } },
    };
    scene.entities['e1'] = {
      id: 'e1', name: 'A', parentId: null, tags: [],
      components: { RacingEntry: { racerId: 'r1', vehicleId: 'car-a', isAi: false, displayName: '' } },
    };
    scene.entities['e3'] = {
      id: 'e3', name: 'Bad', parentId: null, tags: [],
      components: { RacingEntry: { racerId: '', vehicleId: 'car-a', isAi: false } },
    };
    const list = racingEntryList(scene);
    expect(list.map((e) => e.racerId)).toEqual(['r1', 'r2']);
    expect(list[0]!.displayName).toBe('r1');
    expect(list[1]).toMatchObject({ entityId: 'e2', vehicleId: 'car-b', isAi: true, displayName: 'Two' });
  });
});

describe('step-addressed operations (*At, U2)', () => {
  it('checkpointPassAt advances the clock and stamps the pass at atStep', () => {
    const s = runningRace(2);
    const r = recordCheckpointPassAt(s, 'r1', 'cp1', 40);
    expect(r.ok).toBe(true);
    expect(s.step).toBe(40);
    expect(racerOf(s, 'r1')!.lastCheckpointStep).toBe(40);
    expect(s.eventLog[s.eventLog.length - 1]).toMatchObject({ step: 40, kind: 'checkpoint', checkpointId: 'cp1' });
    // Lap time is measured to the atStep of the start-line pass.
    expect(recordCheckpointPassAt(s, 'r1', 'cp2', 55).ok).toBe(true);
    expect(recordCheckpointPassAt(s, 'r1', 'cp3', 70).ok).toBe(true);
    const lap = recordCheckpointPassAt(s, 'r1', 'cp0', 90);
    expect(lap.ok).toBe(true);
    if (lap.ok) expect(lap.value.lapTimeSteps).toBe(90);
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
  });
  it('atStep before the current step is STEP_REGRESSION with state unchanged', () => {
    const s = runningRace(2);
    expect(recordCheckpointPassAt(s, 'r1', 'cp1', 40).ok).toBe(true);
    const hash = raceHash(s);
    for (const op of [
      () => recordCheckpointPassAt(s, 'r1', 'cp2', 39),
      () => pauseRaceAt(s, 0),
      () => settleRaceAt(s, 12),
    ]) {
      const r = op();
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe(RACING_ERR.STEP_REGRESSION);
    }
    expect(raceHash(s)).toBe(hash);
    expect(s.step).toBe(40);
  });
  it('a rejected pass at a future step does not advance the clock (atomic)', () => {
    const s = runningRace(2);
    const hash = raceHash(s);
    const r = recordCheckpointPassAt(s, 'r1', 'cp3', 500);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.CHECKPOINT_OUT_OF_ORDER);
    expect(s.step).toBe(0);
    expect(raceHash(s)).toBe(hash);
    // The next accepted event at a later step catches the clock up.
    expect(recordCheckpointPassAt(s, 'r1', 'cp1', 520).ok).toBe(true);
    expect(s.step).toBe(520);
    expect(racerOf(s, 'r1')!.lastCheckpointStep).toBe(520);
  });
  it('during countdown, *At burns the countdown and lands on the race step', () => {
    const s = newRace(2);
    expect(s.phase).toBe('countdown');
    const r = recordCheckpointPassAt(s, 'r1', 'cp1', 50);
    expect(r.ok).toBe(true);
    expect(s.phase).toBe('running');
    expect(s.step).toBe(50);
    expect(s.countdownLeft).toBe(0);
    expect(s.eventLog[0]).toEqual({ step: 0, kind: 'start' });
    expect(racerOf(s, 'r1')!.lastCheckpointStep).toBe(50);
    expect(validateRaceState(s, TEST_DB)).toEqual([]);
  });
  it('pauseRaceAt advances then pauses; pause at step 0 in countdown lands at the green light', () => {
    const s = runningRace(2);
    expect(pauseRaceAt(s, 30).ok).toBe(true);
    expect(s.phase).toBe('paused');
    expect(s.pausedFrom).toBe('running');
    expect(s.step).toBe(30);
    const cd = newRace(2);
    expect(pauseRaceAt(cd, 0).ok).toBe(true);
    expect(cd.phase).toBe('paused');
    expect(cd.pausedFrom).toBe('running');
    expect(cd.step).toBe(0);
    expect(cd.countdownLeft).toBe(0);
    expect(cd.eventLog.map((e) => e.kind)).toEqual(['start', 'pause']);
    expect(validateRaceState(cd, TEST_DB)).toEqual([]);
  });
  it('while paused, advancing to another step is refused; resume at the frozen step works', () => {
    const s = runningRace(2);
    expect(pauseRaceAt(s, 30).ok).toBe(true);
    const hash = raceHash(s);
    let r = resumeRaceAt(s, 31);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.INVALID_PHASE);
    r = recordCheckpointPassAt(s, 'r1', 'cp1', 45);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(RACING_ERR.INVALID_PHASE);
    expect(raceHash(s)).toBe(hash);
    expect(resumeRaceAt(s, 30).ok).toBe(true);
    expect(s.phase).toBe('running');
    expect(recordCheckpointPassAt(s, 'r1', 'cp1', 45).ok).toBe(true);
    expect(racerOf(s, 'r1')!.lastCheckpointStep).toBe(45);
  });
  it('settleRaceAt advances then settles and stays idempotent', () => {
    const s = runningRace(1);
    expect(recordCheckpointPassAt(s, 'r2', 'cp1', 25).ok).toBe(true);
    expect(recordCheckpointPassAt(s, 'r2', 'cp2', 50).ok).toBe(true);
    expect(recordCheckpointPassAt(s, 'r2', 'cp3', 75).ok).toBe(true);
    expect(recordCheckpointPassAt(s, 'r2', 'cp0', 100).ok).toBe(true);
    const settled = settleRaceAt(s, 140);
    expect(settled.ok).toBe(true);
    expect(s.step).toBe(140);
    expect(s.phase).toBe('finished');
    if (settled.ok) expect(settled.value.map((r) => r.racerId)).toEqual(['r2', 'r1']);
    const hash = raceHash(s);
    expect(settleRaceAt(s, 999).ok).toBe(true);
    expect(raceHash(s)).toBe(hash);
    expect(s.step).toBe(140);
    const reg = settleRaceAt(s, 100);
    expect(reg.ok).toBe(false);
    if (!reg.ok) expect(reg.code).toBe(RACING_ERR.STEP_REGRESSION);
    expect(raceHash(s)).toBe(hash);
  });
  it('invalid atStep values are INVALID_ARGUMENT', () => {
    const s = runningRace(2);
    const hash = raceHash(s);
    for (const atStep of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = recordCheckpointPassAt(s, 'r1', 'cp1', atStep);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe(RACING_ERR.INVALID_ARGUMENT);
    }
    expect(raceHash(s)).toBe(hash);
  });
  it('*At sequences hash-identically to manual advance+operate sequences', () => {
    const manual = runningRace(2);
    pass(manual, 'r1', 'cp1', 40);
    pass(manual, 'r1', 'cp2', 70);
    expect(pauseRace(manual).ok).toBe(true);
    expect(resumeRace(manual).ok).toBe(true);
    pass(manual, 'r1', 'cp3', 90);
    pass(manual, 'r1', 'cp0', 120);
    advanceTo(manual, 150);
    expect(settleRace(manual).ok).toBe(true);

    const addressed = runningRace(2);
    expect(recordCheckpointPassAt(addressed, 'r1', 'cp1', 40).ok).toBe(true);
    expect(recordCheckpointPassAt(addressed, 'r1', 'cp2', 70).ok).toBe(true);
    expect(pauseRaceAt(addressed, 70).ok).toBe(true);
    expect(resumeRaceAt(addressed, 70).ok).toBe(true);
    expect(recordCheckpointPassAt(addressed, 'r1', 'cp3', 90).ok).toBe(true);
    expect(recordCheckpointPassAt(addressed, 'r1', 'cp0', 120).ok).toBe(true);
    expect(settleRaceAt(addressed, 150).ok).toBe(true);
    expect(raceHash(addressed)).toBe(raceHash(manual));
  });
});

describe('racing.* M0 commands (U2)', () => {
  function racingScene(): SceneData {
    const scene = emptyScene('race-cmd', 'Race Cmd');
    scene.entities['entry-r1'] = {
      id: 'entry-r1', name: 'R1', parentId: null, tags: [],
      components: {
        Transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        RacingEntry: { racerId: 'r1', vehicleId: 'car-a', isAi: false, displayName: 'One' },
      },
    };
    scene.entities['entry-r2'] = {
      id: 'entry-r2', name: 'R2', parentId: null, tags: [],
      components: {
        Transform: { position: { x: 3, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        RacingEntry: { racerId: 'r2', vehicleId: 'car-b', isAi: true, displayName: 'Two' },
      },
    };
    return scene;
  }
  function makeExecutor(scene: SceneData): CommandExecutor {
    return new CommandExecutor({
      initialScene: structuredClone(scene), registry: builtinRegistry(),
      persistence: new MemoryPersistence(scene), initialGrants: { player: ['scene.edit'] },
    });
  }
  let cmdSeq = 0;
  async function submit(ex: CommandExecutor, type: string, params: Record<string, unknown>) {
    const env: CommandEnvelope = {
      commandId: `racing-test-${++cmdSeq}`, actor: 'player',
      baseRevision: ex.currentRevision, type, params,
    };
    return ex.submit(env);
  }
  function raceOf(ex: CommandExecutor): RaceState {
    const race = racingWorldOfScene(ex.getState())?.race;
    if (!race) throw new Error('no race in executor state');
    return race;
  }
  async function startedExecutor(laps = 1): Promise<CommandExecutor> {
    const ex = makeExecutor(racingScene());
    expect((await submit(ex, 'racing.setDatabase', { database: TEST_DB })).status).toBe('committed');
    expect((await submit(ex, 'racing.startRace', { trackId: 'oval', laps })).status).toBe('committed');
    return ex;
  }

  it('setDatabase + startRace build a countdown race from RacingEntry components', async () => {
    const ex = await startedExecutor(2);
    const race = raceOf(ex);
    expect(race.phase).toBe('countdown');
    expect(race.lapsRequired).toBe(2);
    expect(race.racers.map((r) => r.racerId)).toEqual(['r1', 'r2']);
    expect(race.racers[0]).toMatchObject({ vehicleId: 'car-a', isAi: false });
    expect(racingWorldOfScene(ex.getState())!.raceSeq).toBe(1);
    expect(validateRaceState(race, TEST_DB)).toEqual([]);
  });
  it('commands before setDatabase reject NOT_INITIALIZED; invalid database rejected with errors', async () => {
    const ex = makeExecutor(racingScene());
    let r = await submit(ex, 'racing.startRace', { trackId: 'oval' });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RACING_ERR.NOT_INITIALIZED);
    const badDb = structuredClone(TEST_DB);
    badDb.vehicles[0]!.tuning.mass = 10;
    r = await submit(ex, 'racing.setDatabase', { database: badDb });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain('tuning.mass');
    r = await submit(ex, 'racing.checkpointPass', { racerId: 'r1', checkpointId: 'cp1', atStep: 0 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RACING_ERR.NOT_INITIALIZED);
  });
  it('setDatabase is refused during an active race and when entries reference missing vehicles', async () => {
    const ex = await startedExecutor(1);
    let r = await submit(ex, 'racing.setDatabase', { database: TEST_DB });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RACING_ERR.RACE_ACTIVE);
    // After settlement the database may be replaced.
    expect((await submit(ex, 'racing.settle', { atStep: 10 })).status).toBe('committed');
    const shrunk = structuredClone(TEST_DB);
    shrunk.vehicles = shrunk.vehicles.filter((v) => v.id !== 'car-b');
    r = await submit(ex, 'racing.setDatabase', { database: shrunk });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain("vehicle 'car-b'");
    expect((await submit(ex, 'racing.setDatabase', { database: TEST_DB })).status).toBe('committed');
    expect(racingWorldOfScene(ex.getState())!.race).toBeNull();
  });
  it('startRace names malformed RacingEntry entities', async () => {
    const scene = racingScene();
    scene.entities['entry-r2']!.components['RacingEntry'] = { racerId: 'r2', vehicleId: '', isAi: true };
    const ex = makeExecutor(scene);
    expect((await submit(ex, 'racing.setDatabase', { database: TEST_DB })).status).toBe('committed');
    const r = await submit(ex, 'racing.startRace', { trackId: 'oval' });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain("'entry-r2'");
    const unknownTrack = await submit(ex, 'racing.startRace', { trackId: 'nope' });
    expect(unknownTrack.status).toBe('rejected');
  });
  it('checkpoint order is enforced through commands; rejection leaves the state hash untouched', async () => {
    const ex = await startedExecutor(1);
    const hashBefore = ex.getStateHash();
    let r = await submit(ex, 'racing.checkpointPass', { racerId: 'r1', checkpointId: 'cp2', atStep: 30 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RACING_ERR.CHECKPOINT_OUT_OF_ORDER);
    expect(ex.getStateHash()).toBe(hashBefore);
    // Regression is also refused without touching state.
    expect((await submit(ex, 'racing.checkpointPass', { racerId: 'r1', checkpointId: 'cp1', atStep: 30 })).status).toBe('committed');
    const hash2 = ex.getStateHash();
    r = await submit(ex, 'racing.checkpointPass', { racerId: 'r1', checkpointId: 'cp2', atStep: 29 });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.message).toContain(RACING_ERR.STEP_REGRESSION);
    expect(ex.getStateHash()).toBe(hash2);
    expect(raceOf(ex).step).toBe(30);
  });
  it('full race through commands: laps, pause/resume, respawn, settle', async () => {
    const ex = await startedExecutor(1);
    const pass = async (racerId: string, cp: string, atStep: number) =>
      expect((await submit(ex, 'racing.checkpointPass', { racerId, checkpointId: cp, atStep })).status).toBe('committed');
    await pass('r1', 'cp1', 20);
    expect((await submit(ex, 'racing.pause', { atStep: 25 })).status).toBe('committed');
    expect(raceOf(ex).phase).toBe('paused');
    const blocked = await submit(ex, 'racing.checkpointPass', { racerId: 'r1', checkpointId: 'cp2', atStep: 26 });
    expect(blocked.status).toBe('rejected');
    expect((await submit(ex, 'racing.resume', { atStep: 25 })).status).toBe('committed');
    expect((await submit(ex, 'racing.respawn', { racerId: 'r1' })).status).toBe('committed');
    expect(racerOf(raceOf(ex), 'r1')!.respawnCount).toBe(1);
    await pass('r1', 'cp2', 40);
    await pass('r1', 'cp3', 60);
    await pass('r1', 'cp0', 80);
    expect(racerOf(raceOf(ex), 'r1')).toMatchObject({ finished: true, totalSteps: 80, lapTimesSteps: [80] });
    await pass('r2', 'cp1', 90);
    await pass('r2', 'cp2', 100);
    await pass('r2', 'cp3', 110);
    await pass('r2', 'cp0', 120);
    expect((await submit(ex, 'racing.settle', { atStep: 120 })).status).toBe('committed');
    const race = raceOf(ex);
    expect(race.phase).toBe('finished');
    expect(race.results!.map((r) => r.racerId)).toEqual(['r1', 'r2']);
    expect(validateRaceState(race, TEST_DB)).toEqual([]);
  });
  it('WAL replay: the same command stream reproduces the same state and race hash', async () => {
    const script: [string, Record<string, unknown>][] = [
      ['racing.setDatabase', { database: TEST_DB }],
      ['racing.startRace', { trackId: 'oval', laps: 2 }],
      ['racing.checkpointPass', { racerId: 'r1', checkpointId: 'cp1', atStep: 30 }],
      ['racing.checkpointPass', { racerId: 'r2', checkpointId: 'cp1', atStep: 35 }],
      ['racing.respawn', { racerId: 'r2' }],
      ['racing.pause', { atStep: 40 }],
      ['racing.resume', { atStep: 40 }],
      ['racing.checkpointPass', { racerId: 'r1', checkpointId: 'cp2', atStep: 60 }],
      ['racing.settle', { atStep: 70 }],
    ];
    const run = async (): Promise<{ stateHash: string; raceHash: string }> => {
      const ex = makeExecutor(racingScene());
      for (const [type, params] of script) {
        expect((await submit(ex, type, params)).status).toBe('committed');
      }
      return { stateHash: ex.getStateHash(), raceHash: raceHash(raceOf(ex)) };
    };
    const a = await run();
    const b = await run();
    expect(b).toEqual(a);
  });
  it('scene load deep-validates racing state (forged lap times refused)', async () => {
    const ex = await startedExecutor(1);
    await submit(ex, 'racing.checkpointPass', { racerId: 'r1', checkpointId: 'cp1', atStep: 20 });
    await submit(ex, 'racing.checkpointPass', { racerId: 'r1', checkpointId: 'cp2', atStep: 40 });
    await submit(ex, 'racing.checkpointPass', { racerId: 'r1', checkpointId: 'cp3', atStep: 60 });
    await submit(ex, 'racing.checkpointPass', { racerId: 'r1', checkpointId: 'cp0', atStep: 80 });
    const scene = ex.getState();
    expect(() => validateSceneData(JSON.parse(serializeScene(scene)) as unknown)).not.toThrow();
    const forged = JSON.parse(serializeScene(scene)) as SceneData;
    const world = racingWorldOfScene(forged)!;
    world.race!.racers[0]!.lapTimesSteps[0] = 1;
    expect(() => validateSceneData(forged)).toThrow(/invalid racing state/);
    const badEntry = JSON.parse(serializeScene(scene)) as SceneData;
    badEntry.entities['entry-r1']!.components['RacingEntry']!['vehicleId'] = 'hovercraft';
    expect(() => validateSceneData(badEntry)).toThrow(/not in racing database/);
  });
});
