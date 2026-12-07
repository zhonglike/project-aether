// G5 racing session tests (U2): procedural rectangular ring track
// (ground + inner block + outer walls, 5 checkpoints, 2 laps)
// driven by a scripted pure-pursuit controller. Covers ordered
// lap counting, shortcut rejection, duplicate-trigger idempotence,
// pause freeze, snapshot/restore determinism, input-log replay,
// fall auto-respawn, settle order, and GameRuntime integration.
import { describe, expect, it } from 'vitest';
import {
  emptyScene, validateRaceState, racingWorldOfScene,
  type RacingDatabase, type SceneData, type VehicleTuning,
} from '@aether/engine-core';
import {
  headingDegFromQuaternion, yawDegForDirection, type DriverInput,
} from '@aether/physics';
import { GameRuntime, RacingSession, type InputFrame } from '../src/index.js';

const TUNING: VehicleTuning = {
  mass: 1200, engineForce: 2600, brakeForce: 6000, reverseForce: 2000,
  maxSteerAngleDeg: 35, suspensionStiffness: 30,
  suspensionDampingRelaxation: 2.3, suspensionDampingCompression: 4.4,
  suspensionRestLength: 0.3, wheelRadius: 0.35, wheelBase: 2.7,
  trackWidth: 1.6, frictionSlip: 1.4, centerOfMassY: -0.2,
};

const DB: RacingDatabase = {
  tracks: [{
    id: 'ring', name: 'Ring', defaultLaps: 2,
    checkpoints: [
      { id: 'cp0', position: { x: 0, y: 0, z: -40 }, radius: 7, name: 'Start' },
      { id: 'cp1', position: { x: 40, y: 0, z: -40 }, radius: 7 },
      { id: 'cp2', position: { x: 40, y: 0, z: 40 }, radius: 7 },
      { id: 'cp3', position: { x: -40, y: 0, z: 40 }, radius: 7 },
      { id: 'cp4', position: { x: -40, y: 0, z: -40 }, radius: 7 },
    ],
  }],
  vehicles: [
    { id: 'car-a', name: 'Car A', tuning: TUNING },
    { id: 'car-b', name: 'Car B', tuning: TUNING },
  ],
  rules: { defaultLaps: 2, countdownSteps: 60, maxRacers: 4 },
};

function boxEntity(id: string, pos: [number, number, number], size: [number, number, number]) {
  return {
    id, name: id, parentId: null, tags: [],
    components: {
      Transform: { position: { x: pos[0], y: pos[1], z: pos[2] }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      Collider: { shape: 'box', size: { x: size[0], y: size[1], z: size[2] }, isTrigger: false },
    },
  };
}

function buildRacingScene(opts?: { racers?: number; walls?: boolean }): SceneData {
  const scene = emptyScene('racing-test', 'Racing Test');
  scene.settings['racing'] = { enabled: true, database: DB, race: null, raceSeq: 0 } as unknown as Record<string, unknown>;
  scene.entities['ground'] = boxEntity('ground', [0, -0.5, 0], [124, 1, 124]);
  scene.entities['inner-block'] = boxEntity('inner-block', [0, 1, 0], [56, 2, 56]);
  if (opts?.walls !== false) {
    scene.entities['wall-n'] = boxEntity('wall-n', [0, 1.5, 54], [112, 3, 4]);
    scene.entities['wall-s'] = boxEntity('wall-s', [0, 1.5, -54], [112, 3, 4]);
    scene.entities['wall-e'] = boxEntity('wall-e', [54, 1.5, 0], [4, 3, 112]);
    scene.entities['wall-w'] = boxEntity('wall-w', [-54, 1.5, 0], [4, 3, 112]);
  }
  scene.entities['entry-r1'] = {
    id: 'entry-r1', name: 'R1', parentId: null, tags: [],
    components: {
      Transform: { position: { x: 0, y: 0, z: -40 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      RacingEntry: { racerId: 'r1', vehicleId: 'car-a', isAi: false, displayName: 'One' },
    },
  };
  if ((opts?.racers ?? 2) >= 2) {
    scene.entities['entry-r2'] = {
      id: 'entry-r2', name: 'R2', parentId: null, tags: [],
      components: {
        Transform: { position: { x: 0, y: 0, z: -37 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        RacingEntry: { racerId: 'r2', vehicleId: 'car-b', isAi: true, displayName: 'Two' },
      },
    };
  }
  return scene;
}

// ---- scripted driving controller (test-only; formal AI is U3) -------------------

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

const driverStates = new WeakMap<RacingSession, Map<string, { stuck: number; reverseLeft: number }>>();

function controllerInput(session: RacingSession, racerId: string, target: { x: number; z: number }, targetSpeed: number): DriverInput {
  const vs = session.vehicleState(racerId)!;
  const heading = headingDegFromQuaternion(vs.quaternion);
  const desired = yawDegForDirection(target.x - vs.position.x, target.z - vs.position.z);
  const diff = ((desired - heading + 540) % 360) - 180;
  const steer = clamp(-diff / 30, -1, 1);
  const speed = Math.hypot(vs.linvel.x, vs.linvel.z);
  // Stuck recovery: a raycast vehicle cannot turn in place, so a
  // nose-on-wall U-turn needs a reverse-out maneuver.
  let perSession = driverStates.get(session);
  if (!perSession) { perSession = new Map(); driverStates.set(session, perSession); }
  let st = perSession.get(racerId);
  if (!st) { st = { stuck: 0, reverseLeft: 0 }; perSession.set(racerId, st); }
  if (st.reverseLeft > 0) {
    st.reverseLeft--;
    return { steer: -steer, throttle: -0.85, brake: 0 };
  }
  if (speed < 0.4) {
    st.stuck++;
    if (st.stuck > 75) { st.stuck = 0; st.reverseLeft = 50; }
  } else {
    st.stuck = 0;
  }
  const capped = Math.abs(diff) > 50 ? 6 : Math.abs(diff) > 25 ? targetSpeed * 0.55 : targetSpeed;
  return {
    steer,
    throttle: speed < capped ? 0.9 : 0,
    brake: speed > capped + 3 ? 0.7 : 0,
  };
}

function nextCheckpointTarget(session: RacingSession, racerId: string): { x: number; z: number } {
  const race = session.race()!;
  const racer = race.racers.find((r) => r.racerId === racerId)!;
  const cp = session.currentTrack!.checkpoints[racer.nextCheckpoint]!;
  return { x: cp.position.x, z: cp.position.z };
}

function raceInputs(session: RacingSession, speeds: Record<string, number>): Map<string, DriverInput> {
  const inputs = new Map<string, DriverInput>();
  for (const entry of session.entryList) {
    inputs.set(entry.racerId, controllerInput(session, entry.racerId, nextCheckpointTarget(session, entry.racerId), speeds[entry.racerId] ?? 16));
  }
  return inputs;
}

async function drive(session: RacingSession, steps: number, speeds: Record<string, number>): Promise<void> {
  for (let i = 0; i < steps; i++) {
    await session.step(raceInputs(session, speeds));
  }
}

async function driveUntil(session: RacingSession, pred: () => boolean, maxSteps: number, speeds: Record<string, number>): Promise<number> {
  let steps = 0;
  while (!pred() && steps < maxSteps) {
    await session.step(raceInputs(session, speeds));
    steps++;
  }
  return steps;
}

async function makeSession(scene: SceneData): Promise<RacingSession> {
  const session = new RacingSession(scene);
  await session.init();
  return session;
}

function racer(session: RacingSession, racerId: string) {
  return session.race()!.racers.find((r) => r.racerId === racerId)!;
}

describe('G5 racing session', () => {
  it('countdown: inputs ignored until the green light, then racing starts', async () => {
    const session = await makeSession(buildRacingScene({ racers: 1 }));
    const spawn = session.vehicleState('r1')!.position;
    const full: DriverInput = { steer: 0, throttle: 1, brake: 0 };
    for (let i = 0; i < 59; i++) await session.step(new Map([['r1', full]]));
    expect(session.race()!.phase).toBe('countdown');
    expect(session.mirrorStep).toBe(0);
    const during = session.vehicleState('r1')!.position;
    expect(Math.hypot(during.x - spawn.x, during.z - spawn.z)).toBeLessThan(1.5);
    for (let i = 0; i < 70; i++) await session.step(new Map([['r1', full]]));
    // The core clock is event-driven: it still reads countdown
    // until the first event command advances it (by design).
    expect(session.mirrorStep).toBe(69);
    const after = session.vehicleState('r1')!.position;
    expect(after.x - spawn.x).toBeGreaterThan(5);
    await driveUntil(session, () => racer(session, 'r1').nextCheckpoint === 2, 2000, { r1: 18 });
    expect(session.race()!.phase).toBe('running');
    expect(session.race()!.step).toBe(racer(session, 'r1').lastCheckpointStep);
  });

  it('full race: ordered checkpoints count laps, settle ranks the faster driver first', async () => {
    const session = await makeSession(buildRacingScene());
    const steps = await driveUntil(session, () => session.isSettled, 9000, { r1: 21, r2: 15 });
    expect(session.isSettled).toBe(true);
    expect(steps).toBeLessThan(9000);
    const race = session.race()!;
    expect(race.phase).toBe('finished');
    expect(race.results!.map((r) => r.racerId)).toEqual(['r1', 'r2']);
    for (const r of race.racers) {
      expect(r.finished).toBe(true);
      expect(r.lapTimesSteps).toHaveLength(2);
      expect(r.lapTimesSteps.every((t) => t > 0)).toBe(true);
      expect(r.totalSteps).toBe(r.lapTimesSteps[0]! + r.lapTimesSteps[1]!);
    }
    expect(racer(session, 'r1').totalSteps!).toBeLessThan(racer(session, 'r2').totalSteps!);
    expect(session.rejections).toEqual([]);
    expect(validateRaceState(race, DB)).toEqual([]);
    const kinds = session.events.map((e) => e.kind);
    expect(kinds).toContain('lap');
    expect(kinds).toContain('finish');
    expect(kinds).toContain('settled');
  }, 60_000);

  it('shortcut: cutting to a future checkpoint is rejected and gains no lap', async () => {
    const session = await makeSession(buildRacingScene({ racers: 1 }));
    // Route skips cp1's radius entirely, then drives straight
    // into cp2 (a future checkpoint) — the core must refuse it.
    const waypoints = [
      { x: 48, z: -10 }, { x: 40, z: 40 },
    ];
    let wp = 0;
    for (let i = 0; i < 3000 && session.rejections.length === 0; i++) {
      const pos = session.vehicleState('r1')!.position;
      const target = waypoints[wp]!;
      if (Math.hypot(target.x - pos.x, target.z - pos.z) < 5 && wp < waypoints.length - 1) wp++;
      await session.step(new Map([['r1', controllerInput(session, 'r1', waypoints[wp]!, 16)]]));
    }
    expect(session.rejections.length).toBeGreaterThan(0);
    expect(session.rejections[0]).toMatchObject({ racerId: 'r1', checkpointId: 'cp2', code: 'RACING_CHECKPOINT_OUT_OF_ORDER' });
    const r = racer(session, 'r1');
    expect(r.lap).toBe(1);
    expect(r.nextCheckpoint).toBe(1);
    expect(r.lapTimesSteps).toEqual([]);
    // Recovery: drive the legal order and the lap counts normally.
    await driveUntil(session, () => racer(session, 'r1').lap >= 2, 6000, { r1: 18 });
    expect(racer(session, 'r1').lap).toBe(2);
    expect(racer(session, 'r1').lapTimesSteps).toHaveLength(1);
  }, 60_000);

  it('re-entering the just-passed checkpoint does not double-count', async () => {
    const session = await makeSession(buildRacingScene({ racers: 1 }));
    await driveUntil(session, () => racer(session, 'r1').nextCheckpoint === 2, 2000, { r1: 18 });
    await drive(session, 60, { r1: 18 });
    const before = racer(session, 'r1');
    const lastStep = before.lastCheckpointStep;
    const cp1Events = session.race()!.eventLog.filter((e) => e.kind === 'checkpoint' && e.checkpointId === 'cp1').length;
    expect(cp1Events).toBe(1);
    // Drive back into cp1's radius.
    for (let i = 0; i < 1500; i++) {
      const pos = session.vehicleState('r1')!.position;
      if (Math.hypot(pos.x - 40, pos.z + 40) < 6) break;
      await session.step(new Map([['r1', controllerInput(session, 'r1', { x: 40, z: -40 }, 12)]]));
    }
    await drive(session, 30, { r1: 12 });
    const after = racer(session, 'r1');
    expect(after.nextCheckpoint).toBe(2);
    expect(after.lastCheckpointStep).toBe(lastStep);
    expect(session.race()!.eventLog.filter((e) => e.kind === 'checkpoint' && e.checkpointId === 'cp1')).toHaveLength(1);
    expect(session.rejections).toEqual([]);
  });

  it('pause freezes physics and the core clock; resume continues', async () => {
    const session = await makeSession(buildRacingScene({ racers: 1 }));
    await drive(session, 360, { r1: 18 });
    const frozenPos = session.vehicleState('r1')!.position;
    const frozenStep = session.mirrorStep;
    const frozenLog = session.inputsLog.length;
    expect(await session.pause()).toBeNull();
    expect(session.race()!.phase).toBe('paused');
    for (let i = 0; i < 300; i++) {
      await session.step(new Map([['r1', { steer: 0, throttle: 1, brake: 0 }]]));
    }
    expect(session.vehicleState('r1')!.position).toEqual(frozenPos);
    expect(session.mirrorStep).toBe(frozenStep);
    expect(session.inputsLog.length).toBe(frozenLog);
    expect(await session.resume()).toBeNull();
    await drive(session, 120, { r1: 18 });
    const moved = session.vehicleState('r1')!.position;
    expect(Math.hypot(moved.x - frozenPos.x, moved.z - frozenPos.z)).toBeGreaterThan(2);
    expect(session.mirrorStep).toBeGreaterThan(frozenStep);
  });

  it('pause during countdown lands at the green light and resumes cleanly', async () => {
    const session = await makeSession(buildRacingScene({ racers: 1 }));
    for (let i = 0; i < 10; i++) await session.step(new Map([['r1', { steer: 0, throttle: 1, brake: 0 }]]));
    expect(session.race()!.phase).toBe('countdown');
    expect(await session.pause()).toBeNull();
    expect(session.race()!.phase).toBe('paused');
    expect(session.race()!.step).toBe(0);
    expect(await session.resume()).toBeNull();
    await drive(session, 120, { r1: 18 });
    expect(session.mirrorStep).toBeGreaterThan(0);
    expect(session.vehicleState('r1')!.position.x).toBeGreaterThan(3);
  });

  it('snapshot/restore: raceHash restored, two restores + same inputs agree', async () => {
    const session = await makeSession(buildRacingScene({ racers: 1 }));
    await driveUntil(session, () => racer(session, 'r1').nextCheckpoint === 3, 3000, { r1: 18 });
    const snap = session.snapshot();
    const hashAtSnap = session.raceHashNow();
    expect(snap.mirrorStep).toBe(session.mirrorStep);
    await drive(session, 400, { r1: 18 });
    const futureInputs = session.inputsLog.slice(snap.inputsLogLength).map((e) => e.inputs);
    expect(futureInputs).toHaveLength(400);

    expect(await session.restore(snap)).toBeNull();
    expect(session.raceHashNow()).toBe(hashAtSnap);
    expect(session.vehicleState('r1')!.position).toEqual(snap.vehicles['r1']!.position);
    for (const inputs of futureInputs) await session.step(inputs);
    const future1 = { race: session.raceHashNow(), vehicle: session.vehicleHash('r1') };

    expect(await session.restore(snap)).toBeNull();
    expect(session.raceHashNow()).toBe(hashAtSnap);
    for (const inputs of futureInputs) await session.step(inputs);
    const future2 = { race: session.raceHashNow(), vehicle: session.vehicleHash('r1') };
    expect(future2).toEqual(future1);
  }, 60_000);

  it('restore continuity: restored run matches the uninterrupted run exactly (TD-044(4))', async () => {
    const scene = buildRacingScene();
    // Path A: uninterrupted run; snapshot mid-race, keep driving
    // and record the future inputs + terminal authoritative state.
    const a = await makeSession(scene);
    await driveUntil(a, () => racer(a, 'r1').nextCheckpoint === 3, 3000, { r1: 18, r2: 15 });
    const snap = a.snapshot();
    expect(snap.physicsSnapshot).not.toBeNull();
    expect(snap.physicsMeta).not.toBeNull();
    const hashAtSnap = a.raceHashNow();
    await drive(a, 500, { r1: 18, r2: 15 });
    const futureInputs = a.inputsLog.slice(snap.inputsLogLength).map((e) => e.inputs);
    expect(futureInputs).toHaveLength(500);

    // Path B: fresh session restored from the snapshot, fed the
    // recorded inputs verbatim. Authoritative state and vehicle
    // hashes must equal path A exactly.
    const b = await makeSession(scene);
    expect(await b.restore(structuredClone(snap))).toBeNull();
    expect(b.lastRestoreMode).toBe('world-snapshot');
    expect(b.raceHashNow()).toBe(hashAtSnap);
    for (const inputs of futureInputs) await b.step(inputs);
    expect(b.raceHashNow()).toBe(a.raceHashNow());
    expect(b.vehicleHashes()).toEqual(a.vehicleHashes());
    expect(b.race()).toEqual(a.race());

    // A snapshot edited after capture (vehicle moved, physics
    // bytes intact) is refused by name; live state untouched.
    const edited = structuredClone(snap);
    edited.vehicles['r1']!.position.x += 1;
    const hashBefore = b.raceHashNow();
    const err = await b.restore(edited);
    expect(err).toContain('RACING_RESTORE_VEHICLE_STATE_MISMATCH');
    expect(b.raceHashNow()).toBe(hashBefore);

    // The same edit with physics bytes cleared is the explicit
    // legacy-rebuild placement path (fault injection / old saves).
    const legacy = structuredClone(snap);
    legacy.vehicles['r1']!.position.x += 1;
    legacy.physicsSnapshot = null;
    legacy.physicsMeta = null;
    expect(await b.restore(legacy)).toBeNull();
    expect(b.lastRestoreMode).toBe('legacy-rebuild');
    expect(b.raceHashNow()).toBe(hashAtSnap);
  }, 120_000);

  it('replay: the recorded input log reproduces race and vehicle hashes', async () => {
    const scene = buildRacingScene();
    const session = await makeSession(scene);
    await driveUntil(session, () => session.isSettled, 9000, { r1: 21, r2: 15 });
    expect(session.isSettled).toBe(true);
    const replayed = await RacingSession.replay(scene, session.inputsLog);
    expect(replayed.raceHash).toBe(session.raceHashNow());
    expect(replayed.vehicleHashes).toEqual(session.vehicleHashes());
  }, 120_000);

  it('replay reproduces pause + manual respawn controls', async () => {
    const scene = buildRacingScene({ racers: 1 });
    const session = await makeSession(scene);
    await drive(session, 260, { r1: 18 });
    expect(await session.pause()).toBeNull();
    for (let i = 0; i < 50; i++) await session.step(new Map([['r1', { steer: 0, throttle: 1, brake: 0 }]]));
    expect(await session.resume()).toBeNull();
    await drive(session, 120, { r1: 18 });
    expect(await session.respawn('r1')).toBeNull();
    await drive(session, 300, { r1: 18 });
    const replayed = await RacingSession.replay(scene, session.inputsLog);
    expect(replayed.raceHash).toBe(session.raceHashNow());
    expect(replayed.vehicleHashes).toEqual(session.vehicleHashes());
    expect(replayed.session.race()!.racers[0]!.respawnCount).toBe(1);
  }, 60_000);

  it('falling off the track auto-respawns at the last checkpoint', async () => {
    const session = await makeSession(buildRacingScene({ racers: 1, walls: false }));
    const straight: DriverInput = { steer: 0, throttle: 1, brake: 0 };
    for (let i = 0; i < 1500 && !session.events.some((e) => e.kind === 'autoRespawn'); i++) {
      await session.step(new Map([['r1', straight]]));
    }
    expect(session.events.some((e) => e.kind === 'autoRespawn' && e.checkpointId === 'cp1')).toBe(true);
    expect(racer(session, 'r1').respawnCount).toBe(1);
    const pos = session.vehicleState('r1')!.position;
    expect(Math.hypot(pos.x - 40, pos.z + 40)).toBeLessThan(3);
    expect(session.race()!.phase).toBe('running');
    // Recovery: legal driving progresses past cp2.
    await driveUntil(session, () => racer(session, 'r1').nextCheckpoint === 3, 3000, { r1: 18 });
    expect(racer(session, 'r1').nextCheckpoint).toBe(3);
  }, 60_000);

  it('GameRuntime integration: load, drive with held input, pause toggle, render sync', async () => {
    const runtime = new GameRuntime();
    await runtime.load(buildRacingScene());
    expect(runtime.racingState()).not.toBeNull();
    expect(runtime.racingState()!.race!.phase).toBe('countdown');
    const frame = (held: string[], pressed: string[] = []): InputFrame => ({
      held: new Set(held as InputFrame['held'] extends ReadonlySet<infer T> ? T[] : never),
      pressed: new Set(pressed as InputFrame['pressed'] extends ReadonlySet<infer T> ? T[] : never),
      lookYaw: 0, lookPitch: 0,
    });
    for (let i = 0; i < 240; i++) {
      runtime.step(1 / 60, frame(['moveForward']));
      await runtime.racingPump();
    }
    const state = runtime.racingState()!;
    expect(state.race!.phase).toBe('running');
    expect(state.vehicles['r1']!.position.x).toBeGreaterThan(5);
    // Render scene entry transform follows the vehicle.
    const entryPos = runtime.renderScene!.entities['entry-r1']!.components['Transform']!['position'] as { x: number; z: number };
    expect(Math.abs(entryPos.x - state.vehicles['r1']!.position.x)).toBeLessThan(0.01);
    // Pause action toggles the authoritative session pause.
    runtime.step(1 / 60, frame([], ['pause']));
    await new Promise((r) => setTimeout(r, 0));
    expect(runtime.racing!.isPaused).toBe(true);
    const frozen = runtime.racingState()!.vehicles['r1']!.position;
    for (let i = 0; i < 60; i++) {
      runtime.step(1 / 60, frame(['moveForward']));
      await runtime.racingPump();
    }
    expect(runtime.racingState()!.vehicles['r1']!.position).toEqual(frozen);
    runtime.step(1 / 60, frame([], ['pause']));
    await new Promise((r) => setTimeout(r, 0));
    expect(runtime.racing!.isPaused).toBe(false);
    expect(runtime.events.some((e) => e.type === 'racing' && e.kind === 'raceStarted')).toBe(true);
    void racingWorldOfScene;
  });
});
