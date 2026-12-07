// G5 racing package tests (U3): AI driver behavior on a kinematic
// bicycle-model harness (straight accel, corner slowdown, stuck
// reverse-out, seed determinism, skill ordering), HUD view model
// (live positions, gap estimate), save slice codec (round-trip,
// tamper rejection, forged-state rejection).
import { describe, expect, it } from 'vitest';
import {
  canonicalStringify, createRace, recordCheckpointPassAt, sha256Hex,
  type RacingDatabase, type TrackDef,
} from '@aether/engine-core';
import { createAiDriver, type AiView } from '../src/ai.js';
import { buildRacingView } from '../src/view.js';
import {
  bytesToBase64, decodeRacingSaveSlice, encodeRacingSaveSlice, MAX_PHYSICS_SNAPSHOT_BYTES,
  type RacingSnapshotData,
} from '../src/save.js';

const TRACK: TrackDef = {
  id: 'test-ring', name: 'Test Ring', defaultLaps: 2,
  checkpoints: [
    { id: 'cp0', position: { x: 0, y: 0, z: -40 }, radius: 7 },
    { id: 'cp1', position: { x: 40, y: 0, z: -40 }, radius: 7 },
    { id: 'cp2', position: { x: 40, y: 0, z: 40 }, radius: 7 },
    { id: 'cp3', position: { x: -40, y: 0, z: 40 }, radius: 7 },
    { id: 'cp4', position: { x: -40, y: 0, z: -40 }, radius: 7 },
  ],
};

const TUNING = {
  mass: 1200, engineForce: 3000, brakeForce: 6000, reverseForce: 2000,
  maxSteerAngleDeg: 35, suspensionStiffness: 30,
  suspensionDampingRelaxation: 2.3, suspensionDampingCompression: 4.4,
  suspensionRestLength: 0.3, wheelRadius: 0.35, wheelBase: 2.7,
  trackWidth: 1.6, frictionSlip: 1.4, centerOfMassY: -0.2,
};

const DB: RacingDatabase = {
  tracks: [TRACK],
  vehicles: [{ id: 'car-a', name: 'Car A', tuning: TUNING }],
  rules: { defaultLaps: 2, countdownSteps: 60, maxRacers: 4 },
};

// ---- kinematic harness ---------------------------------------------------------

interface SimCar { x: number; z: number; headingDeg: number; v: number }

function stepCar(car: SimCar, input: { steer: number; throttle: number; brake: number }): void {
  const dt = 1 / 60;
  const accel = input.throttle * 7 - Math.sign(car.v) * input.brake * 9 - 0.22 * car.v;
  car.v = Math.max(-8, Math.min(32, car.v + accel * dt));
  if (Math.abs(car.v) < 0.05 && input.throttle === 0) car.v = 0;
  const delta = -input.steer * 35 * (Math.PI / 180);
  car.headingDeg += (car.v / 2.7) * Math.tan(delta) * dt * (180 / Math.PI);
  const h = car.headingDeg * (Math.PI / 180);
  car.x += Math.sin(h) * car.v * dt;
  car.z += Math.cos(h) * car.v * dt;
}

function viewOf(car: SimCar, nextCp: number, step: number): AiView {
  const h = car.headingDeg * (Math.PI / 180);
  return {
    position: { x: car.x, y: 0, z: car.z },
    headingDeg: car.headingDeg,
    velocity: { x: Math.sin(h) * car.v, y: 0, z: Math.cos(h) * car.v },
    nextCheckpointIndex: nextCp,
    lap: 1,
    finished: false,
    step,
  };
}

/** Run the kinematic sim; returns steps to complete `laps` laps and the trajectory. */
function runSim(skill: number, seed: number, laps: number, maxSteps = 20000): { steps: number; traj: [number, number][]; minCornerSpeed: number; maxStraightSpeed: number } {
  const driver = createAiDriver(TRACK, { skill, seed });
  const car: SimCar = { x: 0, z: -40, headingDeg: 90, v: 0 };
  let nextCp = 1;
  let lapsDone = 0;
  const traj: [number, number][] = [];
  let minCornerSpeed = Number.POSITIVE_INFINITY;
  let maxStraightSpeed = 0;
  for (let step = 0; step < maxSteps; step++) {
    const input = driver(viewOf(car, nextCp, step));
    stepCar(car, input);
    traj.push([car.x, car.z]);
    const cp = TRACK.checkpoints[nextCp]!;
    if (Math.hypot(car.x - cp.position.x, car.z - cp.position.z) <= cp.radius) {
      if (nextCp === 0) lapsDone++;
      nextCp = (nextCp + 1) % TRACK.checkpoints.length;
      if (lapsDone >= laps) return { steps: step + 1, traj, minCornerSpeed, maxStraightSpeed };
    }
    // Corner zone: near a checkpoint vertex; straight: mid-segment.
    const nearVertex = TRACK.checkpoints.some((c) => Math.hypot(car.x - c.position.x, car.z - c.position.z) < 12);
    if (nearVertex && step > 300) minCornerSpeed = Math.min(minCornerSpeed, Math.abs(car.v));
    if (!nearVertex) maxStraightSpeed = Math.max(maxStraightSpeed, Math.abs(car.v));
  }
  return { steps: -1, traj, minCornerSpeed, maxStraightSpeed };
}

describe('G5 AI driver', () => {
  it('accelerates on a straight from standstill', () => {
    const driver = createAiDriver(TRACK, { skill: 0.85, seed: 7 });
    const car: SimCar = { x: 0, z: -40, headingDeg: 90, v: 0 };
    let sawThrottle = false;
    let maxV = 0;
    for (let step = 0; step < 240; step++) {
      const input = driver(viewOf(car, 1, step));
      if (input.throttle > 0.5) sawThrottle = true;
      stepCar(car, input);
      maxV = Math.max(maxV, car.v);
    }
    expect(sawThrottle).toBe(true);
    // Peak speed on the straight (by step 240 the car is already
    // braking for cp1's corner, so assert the peak, not the tail).
    expect(maxV).toBeGreaterThan(14);
    expect(car.x).toBeGreaterThan(20);
  });

  it('brakes for corners: corner speed well below straight speed, lap completes', () => {
    const r = runSim(0.85, 7, 1);
    expect(r.steps).toBeGreaterThan(0);
    expect(r.maxStraightSpeed).toBeGreaterThan(18);
    expect(r.minCornerSpeed).toBeLessThan(r.maxStraightSpeed - 5);
  });

  it('single-step: overspeed approaching a corner produces brake', () => {
    const driver = createAiDriver(TRACK, { skill: 0.85, seed: 3 });
    // 18 m before cp1's 90-degree corner at 26 m/s.
    const car: SimCar = { x: 22, z: -40, headingDeg: 90, v: 26 };
    const input = driver(viewOf(car, 1, 0));
    expect(input.brake).toBeGreaterThan(0);
    expect(input.throttle).toBe(0);
  });

  it('stuck recovery: sustained zero speed triggers reverse, then recovers', () => {
    const driver = createAiDriver(TRACK, { skill: 0.8, seed: 5 });
    const stuckView: AiView = {
      position: { x: 10, y: 0, z: -40 }, headingDeg: 90,
      velocity: { x: 0, y: 0, z: 0 }, nextCheckpointIndex: 1, lap: 1, finished: false, step: 0,
    };
    let sawReverse = false;
    let reverseAt = -1;
    for (let i = 0; i < 200; i++) {
      const input = driver({ ...stuckView, step: i });
      if (input.throttle < 0) { sawReverse = true; reverseAt = i; break; }
    }
    expect(sawReverse).toBe(true);
    expect(reverseAt).toBeGreaterThan(30);
    expect(reverseAt).toBeLessThan(120);
    // Once moving again the driver returns to forward throttle.
    const moving: AiView = { ...stuckView, velocity: { x: 6, y: 0, z: 0 } };
    let recovered = false;
    for (let i = 0; i < 120; i++) {
      const input = driver({ ...moving, step: 300 + i });
      if (input.throttle > 0) { recovered = true; break; }
    }
    expect(recovered).toBe(true);
  });

  it('determinism: same seed + skill reproduces the identical trajectory', () => {
    const a = runSim(0.8, 42, 1);
    const b = runSim(0.8, 42, 1);
    expect(a.steps).toBe(b.steps);
    expect(a.traj).toEqual(b.traj);
    const c = runSim(0.8, 43, 1);
    expect(c.steps).toBeGreaterThan(0);
    expect(c.traj).not.toEqual(a.traj);
  });

  it('driver state snapshot/restore reproduces the continuation', () => {
    const d1 = createAiDriver(TRACK, { skill: 0.8, seed: 9 });
    const car: SimCar = { x: 0, z: -40, headingDeg: 90, v: 0 };
    for (let i = 0; i < 300; i++) stepCar(car, d1(viewOf(car, 1, i)));
    const snap = d1.snapshot();
    const carAtSnap = { ...car };
    const out1: string[] = [];
    for (let i = 0; i < 120; i++) {
      const input = d1(viewOf(car, 1, 300 + i));
      out1.push(JSON.stringify(input));
      stepCar(car, input);
    }
    const d2 = createAiDriver(TRACK, { skill: 0.8, seed: 999 });
    d2.restore(snap);
    const car2 = { ...carAtSnap };
    const out2: string[] = [];
    for (let i = 0; i < 120; i++) {
      const input = d2(viewOf(car2, 1, 300 + i));
      out2.push(JSON.stringify(input));
      stepCar(car2, input);
    }
    expect(out2).toEqual(out1);
  });

  it('higher skill laps faster than lower skill', () => {
    const fast = runSim(0.95, 11, 1);
    const slow = runSim(0.55, 11, 1);
    expect(fast.steps).toBeGreaterThan(0);
    expect(slow.steps).toBeGreaterThan(fast.steps);
  });

  it('finished view yields zero input', () => {
    const driver = createAiDriver(TRACK, { skill: 0.8, seed: 1 });
    const v = viewOf({ x: 0, z: -40, headingDeg: 90, v: 10 }, 1, 0);
    expect(driver({ ...v, finished: true })).toEqual({ steer: 0, throttle: 0, brake: 0 });
  });
});

describe('G5 racing view', () => {
  function raceWithProgress() {
    const created = createRace(DB, 1, 'test-ring', [
      { racerId: 'r1', vehicleId: 'car-a', isAi: false },
      { racerId: 'r2', vehicleId: 'car-a', isAi: true },
      { racerId: 'r3', vehicleId: 'car-a', isAi: true },
    ]);
    if (!created.ok) throw new Error(created.message);
    const race = created.value;
    // r2 leads (cp1+cp2), r1 next (cp1), r3 last (nothing).
    recordCheckpointPassAt(race, 'r2', 'cp1', 100);
    recordCheckpointPassAt(race, 'r1', 'cp1', 130);
    recordCheckpointPassAt(race, 'r2', 'cp2', 210);
    return race;
  }

  it('live positions sort by progress; human fields derive from own racer', () => {
    const race = raceWithProgress();
    const view = buildRacingView(race, { r1: { speedKmh: 72 } }, 'r1', { nowStep: 260 });
    expect(view.standings.map((s) => s.racerId)).toEqual(['r2', 'r1', 'r3']);
    expect(view.position).toBe(2);
    expect(view.totalRacers).toBe(3);
    expect(view.speedKmh).toBe(72);
    expect(view.lap).toBe(1);
    expect(view.lapsRequired).toBe(2);
    expect(view.lapTimeSteps).toBe(260);
    expect(view.nextCheckpointId).toBe('cp2');
    expect(view.standings[0]!.gapSteps).toBe(0);
    expect(view.standings[1]!.gapSteps).toBeGreaterThan(0);
    expect(view.standings[2]!.gapSteps).toBeGreaterThan(view.standings[1]!.gapSteps);
    expect(view.results).toBeUndefined();
  });

  it('lap times surface after a completed lap', () => {
    const race = raceWithProgress();
    recordCheckpointPassAt(race, 'r1', 'cp2', 300);
    recordCheckpointPassAt(race, 'r1', 'cp3', 470);
    recordCheckpointPassAt(race, 'r1', 'cp4', 640);
    recordCheckpointPassAt(race, 'r1', 'cp0', 810);
    const view = buildRacingView(race, {}, 'r1', { nowStep: 900 });
    expect(view.lap).toBe(2);
    expect(view.lastLapSteps).toBe(810);
    expect(view.bestLapSteps).toBe(810);
    expect(view.lapTimeSteps).toBe(90);
    expect(view.nextCheckpointId).toBe('cp1');
  });

  it('next-checkpoint hint: bearing is driver-relative (+90 = right), distance is XZ metres', () => {
    const race = raceWithProgress(); // r1 next owes cp2 at (40, 40)
    const checkpointPositions = Object.fromEntries(TRACK.checkpoints.map((c) => [c.id, { x: c.position.x, z: c.position.z }]));
    // Facing +Z (heading 0) from (40,-40): cp2 straight ahead.
    const ahead = buildRacingView(race, { r1: { speedKmh: 0, position: { x: 40, z: -40 }, headingDeg: 0 } }, 'r1', { nowStep: 260, checkpointPositions });
    expect(ahead.nextCheckpointBearingDeg).toBeCloseTo(0, 6);
    expect(ahead.nextCheckpointDistanceM).toBeCloseTo(80, 6);
    // Facing +X (heading 90) from (40,-40): cp2 (+Z) is to the
    // driver's right — chase-camera screen right is +Z when
    // facing +X, and the AI steer for this geometry is +1 (right).
    const right = buildRacingView(race, { r1: { speedKmh: 0, position: { x: 40, z: -40 }, headingDeg: 90 } }, 'r1', { nowStep: 260, checkpointPositions });
    expect(right.nextCheckpointBearingDeg).toBeCloseTo(90, 6);
    // Facing -X (heading -90): cp2 to the driver's left — -90.
    const left = buildRacingView(race, { r1: { speedKmh: 0, position: { x: 40, z: -40 }, headingDeg: -90 } }, 'r1', { nowStep: 260, checkpointPositions });
    expect(left.nextCheckpointBearingDeg).toBeCloseTo(-90, 6);
    // Facing -Z (heading 180): cp2 behind.
    const behind = buildRacingView(race, { r1: { speedKmh: 0, position: { x: 40, z: -40 }, headingDeg: 180 } }, 'r1', { nowStep: 260, checkpointPositions });
    expect(Math.abs(behind.nextCheckpointBearingDeg!)).toBeCloseTo(180, 6);
    // No pose data: hint is null, never fabricated.
    const noPose = buildRacingView(race, { r1: { speedKmh: 10 } }, 'r1', { nowStep: 260, checkpointPositions });
    expect(noPose.nextCheckpointBearingDeg).toBeNull();
    expect(noPose.nextCheckpointDistanceM).toBeNull();
    expect(noPose.stepsPerSecond).toBe(60);
    expect(noPose.raceStep).toBe(260);
    expect(noPose.humanRacerId).toBe('r1');
    expect(noPose.lapTimesSteps).toEqual([]);
  });
});

describe('G5 racing save slice', () => {
  function makeSnapshot(): RacingSnapshotData {
    const created = createRace(DB, 1, 'test-ring', [
      { racerId: 'r1', vehicleId: 'car-a', isAi: false },
      { racerId: 'r2', vehicleId: 'car-a', isAi: true },
    ]);
    if (!created.ok) throw new Error(created.message);
    const race = created.value;
    recordCheckpointPassAt(race, 'r1', 'cp1', 100);
    const veh = {
      position: { x: 40, y: 0.6, z: -40 }, quaternion: { x: 0, y: 0.7071, z: 0, w: 0.7071 },
      linvel: { x: 10, y: 0, z: 0 }, angvel: { x: 0, y: 0, z: 0 }, speedKmh: 36, groundedWheels: 4,
    };
    return {
      world: { enabled: true, database: DB, race, raceSeq: 1 },
      vehicles: { r1: veh, r2: { ...veh, position: { x: 0, y: 0.6, z: -40 } } },
      physStep: 160, mirrorStep: 100, inputsLogLength: 2, rejectionsLength: 0, eventsLength: 3,
      paused: false, settled: false, trackId: 'test-ring',
      physicsSnapshot: null, physicsMeta: null,
      inside: { r1: ['cp1'], r2: [] }, strandedSteps: { r1: 0, r2: 0 },
      cmdSeq: 7, pendingControls: [],
    };
  }
  const LOG = [
    { step: 159, inputs: { r1: { steer: 0, throttle: 1, brake: 0 }, r2: { steer: 0.1, throttle: 0.9, brake: 0 } } },
    { step: 160, inputs: { r1: { steer: -0.2, throttle: 1, brake: 0 }, r2: { steer: 0, throttle: 1, brake: 0 } } },
  ];

  it('round-trips through object, JSON string, and bytes', () => {
    const slice = encodeRacingSaveSlice(makeSnapshot(), LOG);
    const byObject = decodeRacingSaveSlice(slice, DB);
    expect(byObject.ok).toBe(true);
    const json = JSON.stringify(slice);
    expect(decodeRacingSaveSlice(json, DB).ok).toBe(true);
    expect(decodeRacingSaveSlice(new TextEncoder().encode(json), DB).ok).toBe(true);
    if (byObject.ok) {
      expect(byObject.slice.snapshot.mirrorStep).toBe(100);
      expect(byObject.slice.inputsLog).toHaveLength(2);
    }
  });

  it('a single tampered byte is rejected by the integrity hash', () => {
    const json = JSON.stringify(encodeRacingSaveSlice(makeSnapshot(), LOG));
    const idx = json.indexOf('"mirrorStep":100');
    const tampered = json.slice(0, idx) + '"mirrorStep":101' + json.slice(idx + '"mirrorStep":100'.length);
    const r = decodeRacingSaveSlice(tampered, DB);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('RACING_SAVE_INTEGRITY_MISMATCH');
  });

  it('a forged race state is rejected even with a recomputed hash', () => {
    const snap = makeSnapshot();
    // Forge: pretend r1 completed a lap in 5 steps (lap arithmetic
    // and lapStartStep coherence break under validateRaceState).
    const r1 = snap.world.race!.racers.find((r) => r.racerId === 'r1')!;
    r1.lap = 2;
    r1.lapTimesSteps = [5];
    r1.bestLapSteps = 5;
    const forged = encodeRacingSaveSlice(snap, LOG);
    const r = decodeRacingSaveSlice(forged, DB);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('RACING_SAVE_RACE_INVALID');
  });

  it('incoherent counters are rejected', () => {
    const snap = makeSnapshot();
    snap.inputsLogLength = 99;
    const r = decodeRacingSaveSlice(encodeRacingSaveSlice(snap, LOG), DB);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('RACING_SAVE_INCOHERENT');
  });

  it('malformed input returns named errors, never throws', () => {
    expect(decodeRacingSaveSlice('not json', DB).ok).toBe(false);
    expect(decodeRacingSaveSlice(42, DB).ok).toBe(false);
    expect(decodeRacingSaveSlice({ format: 2 }, DB).ok).toBe(false);
    expect(decodeRacingSaveSlice({ format: 1 }, DB).ok).toBe(false);
  });

  it('legacy slices without physics fields decode with nulls (TD-044(4))', () => {
    const slice = encodeRacingSaveSlice(makeSnapshot(), LOG);
    const legacy = structuredClone(slice) as unknown as Record<string, unknown>;
    const snap = legacy['snapshot'] as Record<string, unknown>;
    for (const k of ['physicsSnapshot', 'physicsMeta', 'inside', 'strandedSteps', 'cmdSeq', 'pendingControls']) {
      delete snap[k];
    }
    // Recompute integrity the way a pre-fix encoder would have.
    const { integrity: _drop, ...rest } = legacy;
    legacy['integrity'] = sha256Hex(canonicalStringify(rest));
    const r = decodeRacingSaveSlice(legacy, DB);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.slice.snapshot.physicsSnapshot).toBeNull();
      expect(r.slice.snapshot.physicsMeta).toBeNull();
      expect(r.slice.snapshot.inside).toBeNull();
      expect(r.slice.snapshot.cmdSeq).toBeNull();
    }
  });

  it('physics snapshot fields round-trip; malformed physics data is refused', () => {
    const withPhysics = makeSnapshot();
    withPhysics.physicsSnapshot = bytesToBase64(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    withPhysics.physicsMeta = {
      entityBodies: { ground: { body: 1.5e-323, collider: 2e-323, kinematic: false } },
      terrainCollider: null,
      groundBody: null,
      vehicleBodies: { r1: 3e-323, r2: 4e-323 },
    };
    const ok = decodeRacingSaveSlice(encodeRacingSaveSlice(withPhysics, LOG), DB);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.slice.snapshot.physicsSnapshot).toBe(withPhysics.physicsSnapshot);
      expect(ok.slice.snapshot.physicsMeta?.vehicleBodies).toEqual({ r1: 3e-323, r2: 4e-323 });
    }

    const badB64 = makeSnapshot();
    badB64.physicsSnapshot = 'not!base64';
    badB64.physicsMeta = withPhysics.physicsMeta;
    const r1 = decodeRacingSaveSlice(encodeRacingSaveSlice(badB64, LOG), DB);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error).toContain('RACING_SAVE_SNAPSHOT_INVALID');

    const noMeta = makeSnapshot();
    noMeta.physicsSnapshot = bytesToBase64(new Uint8Array([9, 9, 9, 9]));
    const r2 = decodeRacingSaveSlice(encodeRacingSaveSlice(noMeta, LOG), DB);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error).toContain('RACING_SAVE_SNAPSHOT_INVALID');

    const mismatched = makeSnapshot();
    mismatched.physicsSnapshot = bytesToBase64(new Uint8Array([9, 9, 9, 9]));
    mismatched.physicsMeta = {
      entityBodies: {}, terrainCollider: null, groundBody: null,
      vehicleBodies: { r1: 3e-323 }, // r2 missing
    };
    const r3 = decodeRacingSaveSlice(encodeRacingSaveSlice(mismatched, LOG), DB);
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.error).toContain('RACING_SAVE_INCOHERENT');

    // Oversized physics payload: refused by the pre-integrity
    // size guard (constructed manually; no 44 MB hash needed).
    const oversizedSnap = makeSnapshot();
    oversizedSnap.physicsSnapshot = 'A'.repeat(4 * (MAX_PHYSICS_SNAPSHOT_BYTES / 3 + 4));
    oversizedSnap.physicsMeta = withPhysics.physicsMeta;
    const r4 = decodeRacingSaveSlice(
      { format: 1, snapshot: oversizedSnap, inputsLog: LOG, integrity: 'deadbeef' }, DB,
    );
    expect(r4.ok).toBe(false);
    if (!r4.ok) expect(r4.error).toContain('RACING_SAVE_SNAPSHOT_INVALID');
    if (!r4.ok) expect(r4.error).toContain('exceeds');
  }, 30_000);
});
