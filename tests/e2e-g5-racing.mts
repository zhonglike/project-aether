// G5 racing E2E (2.3.0 U4): M0 authoring from an empty scene →
// bridge #29 G5 special tests RACE-01..16 (determinism, replay,
// checkpoint bypass, duplicate triggers, append-only lap times,
// pause/restart recovery, corrupt saves, M18/M28 restore, AI
// legality, competitive NOT VERIFIED registration) → fault
// injection (mid-race exit/re-enter, fall + flip auto-respawn,
// NaN input clamping) → perf sim baseline.
//
//   ./node_modules/.bin/tsx tests/e2e-g5-racing.mts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence,
  serializeScene, deserializeScene, stateHash, raceHash,
  validateRaceState, racingWorldOfScene,
  type CommandEnvelope, type RacingDatabase, type RaceState, type SceneData,
} from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';
import { BackupStore } from '../packages/versioning/src/index.js';
import {
  GameRuntime, RacingSession, type InputFrame,
} from '../packages/runtime/src/index.js';
import {
  createAiDriver, encodeRacingSaveSlice, type AiDriver,
} from '../packages/racing/src/index.js';
import {
  PhysicsWorld, RaycastVehicle, quaternionForYawDeg, vehicleSpawnY,
  yawDegForDirection, type DriverInput,
} from '../packages/physics/src/index.js';
import {
  buildHarborScene, buildDuneScene, HARBOR_DB, DUNE_DB,
} from '../tools/build-g5-sample.mts';

const evidence: Record<string, unknown> = {};
const notes: string[] = [];
let failures = 0;
function assert(cond: boolean, label: string): void {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.error(`  ✗ FAIL: ${label}`); }
}
async function section(id: string, title: string, fn: () => Promise<void>): Promise<void> {
  console.log(`\n== ${id}: ${title} ==`);
  try {
    await fn();
  } catch (err) {
    failures++;
    console.error(`  ✗ FAIL: ${id} threw: ${(err as Error).message}`);
    evidence[id] = { ...(evidence[id] as Record<string, unknown> | undefined), error: (err as Error).message };
  }
}

// ---- M0 command helpers (mirrors e2e-g4-cards) ------------------------------

let seq = 0;
function cmd(ex: CommandExecutor, type: string, params: Record<string, unknown>, actor = 'owner'): CommandEnvelope {
  return { commandId: `g5-${++seq}`, actor, baseRevision: ex.currentRevision, type, params };
}
function makeMemoryExecutor(): CommandExecutor {
  const scene = emptyScene('g5-m0', 'G5 M0');
  return new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene),
    initialGrants: { owner: ['scene.edit', 'scene.admin', 'scene.force-undo'], viewer: [] },
  });
}
function raceOf(ex: CommandExecutor): RaceState {
  return racingWorldOfScene(ex.getState())!.race!;
}

const HARBOR_ENTRIES = [
  { racerId: 'you', vehicleId: 'harbor-balanced', isAi: false, displayName: 'You' },
  { racerId: 'ai-vex', vehicleId: 'harbor-speed', isAi: true, displayName: 'Vex' },
  { racerId: 'ai-mira', vehicleId: 'harbor-balanced', isAi: true, displayName: 'Mira' },
  { racerId: 'ai-koda', vehicleId: 'harbor-speed', isAi: true, displayName: 'Koda' },
];

/** Author racing entries (no database yet) purely through M0 commands. */
async function authorEntries(ex: CommandExecutor): Promise<void> {
  for (const e of HARBOR_ENTRIES) {
    let r = await ex.submit(cmd(ex, 'entity.create', { entityId: `entry-${e.racerId}`, name: e.displayName }));
    assert(r.status === 'committed', `author entity.create ${e.racerId} committed`);
    r = await ex.submit(cmd(ex, 'component.set', {
      entityId: `entry-${e.racerId}`, componentType: 'RacingEntry',
      fields: { racerId: e.racerId, vehicleId: e.vehicleId, isAi: e.isAi, displayName: e.displayName },
    }));
    assert(r.status === 'committed', `author component.set RacingEntry ${e.racerId} committed`);
  }
}
async function startCommandRace(ex: CommandExecutor, laps?: number): Promise<void> {
  const r = await ex.submit(cmd(ex, 'racing.startRace', laps !== undefined ? { trackId: 'harbor-loop', laps } : { trackId: 'harbor-loop' }));
  assert(r.status === 'committed', 'racing.startRace committed');
}
async function pass(ex: CommandExecutor, racerId: string, checkpointId: string, atStep: number): Promise<void> {
  const r = await ex.submit(cmd(ex, 'racing.checkpointPass', { racerId, checkpointId, atStep }));
  assert(r.status === 'committed', `checkpointPass ${racerId} ${checkpointId}@${atStep} committed (${r.status === 'rejected' ? r.message : r.status})`);
}
const CP = (i: number) => `harbor-cp${i}`;

// ---- session driving helpers -------------------------------------------------

function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
/** Same driver derivation as GameRuntime.ensureRacingDrivers. */
function makeDrivers(session: RacingSession): Map<string, AiDriver> {
  const race = session.race()!;
  const track = session.currentTrack!;
  const drivers = new Map<string, AiDriver>();
  for (const entry of session.entryList) {
    const seed = fnv(`${race.raceSeq}:${entry.racerId}`);
    const skill = entry.isAi ? 0.62 + (fnv(`skill:${entry.racerId}`) % 1000) / 1000 * 0.36 : 0.9;
    drivers.set(entry.racerId, createAiDriver(track, { skill, seed }));
  }
  return drivers;
}
function aiInputs(session: RacingSession, drivers: Map<string, AiDriver>): Map<string, DriverInput> {
  const inputs = new Map<string, DriverInput>();
  for (const entry of session.entryList) {
    const view = session.buildAiView(entry.racerId);
    inputs.set(entry.racerId, view ? drivers.get(entry.racerId)!(view) : { steer: 0, throttle: 0, brake: 0 });
  }
  return inputs;
}
interface DriveOpts {
  until?: (s: RacingSession) => boolean;
  timings?: number[];
  override?: (s: RacingSession, inputs: Map<string, DriverInput>) => void;
}
async function drive(session: RacingSession, drivers: Map<string, AiDriver>, maxSteps: number, opts?: DriveOpts): Promise<number> {
  let n = 0;
  while (n < maxSteps && !session.isSettled) {
    if (opts?.until?.(session)) break;
    const inputs = aiInputs(session, drivers);
    opts?.override?.(session, inputs);
    const t0 = opts?.timings ? performance.now() : 0;
    await session.step(inputs);
    if (opts?.timings) opts.timings.push(performance.now() - t0);
    n++;
  }
  return n;
}
function assertSettledLegal(session: RacingSession, db: RacingDatabase, label: string): RaceState {
  const race = session.race()!;
  assert(session.isSettled && race.phase === 'finished', `${label}: race settled (phase finished)`);
  assert(validateRaceState(race, db).length === 0, `${label}: validateRaceState empty (${validateRaceState(race, db).join('; ')})`);
  assert(race.results !== null && race.results.length === race.racers.length, `${label}: results cover all racers`);
  assert(race.results!.map((r) => r.position).join(',') === race.racers.map((_, i) => i + 1).join(','), `${label}: positions are 1..N contiguous`);
  for (const r of race.racers) {
    assert(r.finished, `${label}: ${r.racerId} finished`);
    assert(r.lapTimesSteps.length === race.lapsRequired && r.lapTimesSteps.every((t) => t > 0), `${label}: ${r.racerId} lap times complete (${r.lapTimesSteps.join('/')})`);
    assert(r.totalSteps === r.lapTimesSteps.reduce((a, b) => a + b, 0), `${label}: ${r.racerId} totalSteps == sum of lap times`);
    assert(r.bestLapSteps === Math.min(...r.lapTimesSteps), `${label}: ${r.racerId} bestLap == min(lapTimes)`);
  }
  return race;
}

// ---- RACE-01: M0 authoring path + illegal databases --------------------------

await section('RACE-01', 'M0 creation path + illegal database rejections', async () => {
  const ex = makeMemoryExecutor();
  await authorEntries(ex);
  const hashEntries = ex.getStateHash();

  const illegal: [string, () => RacingDatabase, RegExp][] = [
    ['NaN tuning', () => { const d = structuredClone(HARBOR_DB); d.vehicles[0]!.tuning.mass = NaN; return d; }, /must not be NaN|finite/],
    ['out-of-bounds tuning', () => { const d = structuredClone(HARBOR_DB); d.vehicles[0]!.tuning.mass = 99999; return d; }, /outside/],
    ['duplicate track id', () => { const d = structuredClone(HARBOR_DB); d.tracks.push(structuredClone(d.tracks[0]!)); return d; }, /duplicate track id/],
    ['too few checkpoints', () => { const d = structuredClone(HARBOR_DB); d.tracks[0]!.checkpoints = [d.tracks[0]!.checkpoints[0]!]; return d; }, /checkpoints count/],
  ];
  const rejectionMessages: Record<string, string> = {};
  for (const [label, make, re] of illegal) {
    const r = await ex.submit(cmd(ex, 'racing.setDatabase', { database: make() }));
    assert(r.status === 'rejected' && re.test(r.message), `RACE-01: illegal database (${label}) rejected by name`);
    assert(ex.getStateHash() === hashEntries, `RACE-01: scene hash unchanged after ${label} rejection`);
    rejectionMessages[label] = r.status === 'rejected' ? r.message : r.status;
  }
  const r = await ex.submit(cmd(ex, 'racing.setDatabase', { database: HARBOR_DB }));
  assert(r.status === 'committed', 'RACE-01: valid racing.setDatabase committed');
  await startCommandRace(ex);
  const race = raceOf(ex);
  assert(race.racers.length === 4 && race.phase === 'countdown', 'RACE-01: race created via M0 (4 racers, countdown)');
  assert(validateRaceState(race, HARBOR_DB).length === 0, 'RACE-01: fresh race state validates');
  evidence['RACE-01'] = { hashEntries, hashAfterStart: ex.getStateHash(), raceHash: raceHash(race), rejectionMessages };
});

// ---- RACE-04 (command level) + RACE-05 + RACE-12 ------------------------------

await section('RACE-04/05/12', 'checkpoint bypass + duplicate trigger + active-race database swap (command level)', async () => {
  const ex = makeMemoryExecutor();
  await authorEntries(ex);
  await ex.submit(cmd(ex, 'racing.setDatabase', { database: HARBOR_DB }));
  await startCommandRace(ex, 2);
  await pass(ex, 'you', CP(1), 100);

  // RACE-04: future checkpoint (cp3 while cp2 expected) rejected, zero state change.
  const hashBefore = ex.getStateHash();
  const raceHashBefore = raceHash(raceOf(ex));
  let r = await ex.submit(cmd(ex, 'racing.checkpointPass', { racerId: 'you', checkpointId: CP(3), atStep: 200 }));
  assert(r.status === 'rejected' && /RACING_CHECKPOINT_OUT_OF_ORDER/.test(r.message), 'RACE-04: future checkpoint rejected CHECKPOINT_OUT_OF_ORDER');
  assert(ex.getStateHash() === hashBefore && raceHash(raceOf(ex)) === raceHashBefore, 'RACE-04: stateHash + raceHash unchanged after bypass attempt (zero state change)');
  const you = raceOf(ex).racers.find((x) => x.racerId === 'you')!;
  assert(you.lap === 1 && you.nextCheckpoint === 2 && raceOf(ex).step === 100, 'RACE-04: lap/nextCheckpoint/clock unmoved by rejected bypass');

  // RACE-05: duplicate trigger of the just-passed checkpoint.
  const dupSameStep = cmd(ex, 'racing.checkpointPass', { racerId: 'you', checkpointId: CP(1), atStep: 100 });
  const eventsBefore = raceOf(ex).eventLog.length;
  r = await ex.submit(dupSameStep);
  assert(r.status === 'committed', 'RACE-05: duplicate trigger accepted as idempotent no-op (committed)');
  assert(ex.getStateHash() === hashBefore, 'RACE-05: duplicate at same step leaves stateHash identical');
  assert(raceOf(ex).eventLog.length === eventsBefore, 'RACE-05: duplicate writes no event (core duplicate semantics)');
  r = await ex.submit(dupSameStep);
  assert(r.status === 'committed' && ex.getStateHash() === hashBefore, 'RACE-05: same-commandId retry deduped, hash identical');
  r = await ex.submit(cmd(ex, 'racing.checkpointPass', { racerId: 'you', checkpointId: CP(1), atStep: 150 }));
  const you2 = raceOf(ex).racers.find((x) => x.racerId === 'you')!;
  assert(r.status === 'committed' && you2.nextCheckpoint === 2 && you2.lapTimesSteps.length === 0 && raceOf(ex).eventLog.length === eventsBefore,
    'RACE-05: later duplicate appends no lap time, writes no event, progress unmoved');
  assert(raceOf(ex).step === 150, 'RACE-05: later duplicate advances only the race clock to atStep (documented *At semantics)');
  notes.push('RACE-05 semantics: core duplicate returns ok{duplicate:true} with no event; a duplicate addressed at a later atStep advances race.step only (advanceToStep commits before the duplicate check), progress/lapTimes/eventLog untouched. Same-step duplicate is byte-identical.');

  // RACE-12: database swap during an active race.
  const hashActive = ex.getStateHash();
  r = await ex.submit(cmd(ex, 'racing.setDatabase', { database: DUNE_DB }));
  assert(r.status === 'rejected' && /RACING_RACE_ACTIVE/.test(r.message), 'RACE-12: setDatabase during active race rejected RACING_RACE_ACTIVE');
  const nanDb = structuredClone(HARBOR_DB); nanDb.vehicles[1]!.tuning.engineForce = NaN;
  r = await ex.submit(cmd(ex, 'racing.setDatabase', { database: nanDb }));
  assert(r.status === 'rejected', 'RACE-12: NaN-tuning setDatabase during race rejected');
  assert(ex.getStateHash() === hashActive, 'RACE-12: stateHash unchanged after both swap attempts');
  evidence['RACE-04'] = { hashBefore, raceHashBefore, rejectedCode: 'RACING_CHECKPOINT_OUT_OF_ORDER' };
  evidence['RACE-05'] = { eventsBefore, stepAfterLaterDuplicate: raceOf(ex).step };
  evidence['RACE-12'] = { hashActive };
});

// ---- RACE-06: append-only lap times (command level, 2 laps) ------------------

await section('RACE-06', 'lap times append-only across 2 laps + settle', async () => {
  const ex = makeMemoryExecutor();
  await authorEntries(ex);
  await ex.submit(cmd(ex, 'racing.setDatabase', { database: HARBOR_DB }));
  await startCommandRace(ex, 2);
  // Lap 1: cp1..cp7 then cp0 at step 800.
  for (let i = 1; i <= 7; i++) await pass(ex, 'you', CP(i), i * 100);
  await pass(ex, 'you', CP(0), 800);
  const lap1 = raceOf(ex).racers.find((x) => x.racerId === 'you')!.lapTimesSteps[0]!;
  assert(lap1 === 800, `RACE-06: lap 1 recorded as 800 steps (got ${lap1})`);
  // Lap 2: cp1..cp7 then cp0 at step 1500 (lap time 700).
  for (let i = 1; i <= 7; i++) await pass(ex, 'you', CP(i), 800 + i * 100);
  await pass(ex, 'you', CP(0), 1500);
  const you = raceOf(ex).racers.find((x) => x.racerId === 'you')!;
  assert(you.lapTimesSteps.length === 2 && you.lapTimesSteps[0] === lap1, 'RACE-06: lapTimesSteps[0] unchanged after lap 2 (append-only)');
  assert(you.lapTimesSteps[1] === 700 && you.bestLapSteps === 700 && you.totalSteps === 1500, 'RACE-06: lap 2 appended (700), bestLap=min, totalSteps=sum');
  const r = await ex.submit(cmd(ex, 'racing.settle', { atStep: 1500 }));
  assert(r.status === 'committed', 'RACE-06: settle committed');
  const race = raceOf(ex);
  const result = race.results!.find((x) => x.racerId === 'you')!;
  assert(result.lapTimesSteps.join(',') === '800,700' && result.bestLapSteps === 700, 'RACE-06: settled results retain full lapTimesSteps, bestLap=min');
  assert(validateRaceState(race, HARBOR_DB).length === 0, 'RACE-06: settled state validates');
  evidence['RACE-06'] = { lapTimesSteps: you.lapTimesSteps, raceHash: raceHash(race) };
});

// ---- RACE-02/03/15 + perf: determinism & replay -------------------------------

const harborScene = await buildHarborScene();
let originalHash = '';
let originalVehicleHashes: Record<string, string> = {};
let originalLog: RacingSession['inputsLog'] = [];

await section('RACE-02/03/15', 'determinism (dual replay) + replay fidelity + AI legality baseline', async () => {
  const session = new RacingSession(harborScene);
  await session.init(undefined, 2);
  const drivers = makeDrivers(session);
  const timings: number[] = [];
  const steps = await drive(session, drivers, 12000, { timings });
  const race = assertSettledLegal(session, HARBOR_DB, 'RACE-03 original');
  originalHash = session.raceHashNow()!;
  originalVehicleHashes = session.vehicleHashes();
  originalLog = structuredClone(session.inputsLog);
  assert(session.rejections.length === 0, 'RACE-15: AI field produced zero core rejections in a legal race');
  assert(session.rejections.every((x) => !x.racerId.startsWith('ai-')), 'RACE-15: no rejection entries for AI racers');

  const replayA = await RacingSession.replay(harborScene, originalLog, { laps: 2 });
  const replayB = await RacingSession.replay(harborScene, originalLog, { laps: 2 });
  assert(replayA.raceHash === replayB.raceHash, 'RACE-02: two replays of the same input log produce identical raceHash');
  assert(JSON.stringify(replayA.vehicleHashes) === JSON.stringify(replayB.vehicleHashes), 'RACE-02: two replays produce identical per-vehicle hashes');
  assert(replayA.raceHash === originalHash, 'RACE-03: replay reproduces the original race final raceHash');
  assert(JSON.stringify(replayA.vehicleHashes) === JSON.stringify(originalVehicleHashes), 'RACE-03: replay reproduces original per-vehicle hashes');

  const sorted = [...timings].sort((a, b) => a - b);
  const mean = timings.reduce((a, b) => a + b, 0) / timings.length;
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
  evidence['perf'] = {
    scene: 'Harbor Loop, 4 cars, laps=2 (session.step = physics + core commands; AI driver compute excluded)',
    steps, meanMsPerStep: Number(mean.toFixed(3)), p95MsPerStep: Number(p95.toFixed(3)),
    environment: 'VM ~1.5 shared cores, pure simulation cost (no rendering)',
  };
  console.log(`  perf: ${steps} steps, mean ${mean.toFixed(3)}ms/step, p95 ${p95.toFixed(3)}ms/step`);
  evidence['RACE-02'] = { raceHash: replayA.raceHash, vehicleHashes: replayA.vehicleHashes, logEntries: originalLog.length };
  evidence['RACE-03'] = { originalHash, winner: race.results![0]!.racerId, totalSteps: race.results![0]!.totalSteps };
});

// ---- RACE-07: pause / resume ---------------------------------------------------

await section('RACE-07', 'pause freezes physics + core clock; resume completes with continuous lap times', async () => {
  const session = new RacingSession(harborScene);
  await session.init(undefined, 1);
  const drivers = makeDrivers(session);
  await drive(session, drivers, 700);
  assert(session.mirrorStep > 0, 'RACE-07 setup: race running past countdown');
  const pauseErr = await session.pause();
  assert(pauseErr === null && session.isPaused, 'RACE-07: pause accepted');
  const frozen = {
    mirrorStep: session.mirrorStep,
    raceStep: session.race()!.step,
    positions: Object.fromEntries(session.entryList.map((e) => [e.racerId, session.vehicleState(e.racerId)!.position])),
    raceHash: session.raceHashNow(),
  };
  for (let i = 0; i < 300; i++) await session.step(aiInputs(session, drivers));
  assert(session.mirrorStep === frozen.mirrorStep && session.race()!.step === frozen.raceStep, 'RACE-07: 300 paused steps advance neither mirror nor core step');
  for (const e of session.entryList) {
    const p = session.vehicleState(e.racerId)!.position;
    const f = frozen.positions[e.racerId]!;
    assert(p.x === f.x && p.y === f.y && p.z === f.z, `RACE-07: ${e.racerId} position frozen while paused`);
  }
  assert(session.raceHashNow() === frozen.raceHash, 'RACE-07: raceHash frozen while paused');
  const resumeErr = await session.resume();
  assert(resumeErr === null && !session.isPaused, 'RACE-07: resume accepted');
  await drive(session, drivers, 12000);
  const race = assertSettledLegal(session, HARBOR_DB, 'RACE-07');
  evidence['RACE-07'] = { frozenMirrorStep: frozen.mirrorStep, raceHash: session.raceHashNow(), winner: race.results![0]!.racerId };
});

// ---- RACE-08/09 + F-reenter: snapshot restore, corrupt saves -------------------

await section('RACE-08/09', 'snapshot restore determinism + corrupt/forged save refusal', async () => {
  const session = new RacingSession(harborScene);
  await session.init(undefined, 2);
  const drivers = makeDrivers(session);
  await drive(session, drivers, 6000, { until: (s) => s.race()!.racers.some((r) => r.lap >= 2) });
  assert(session.race()!.racers.some((r) => r.lap >= 2), 'RACE-08 setup: mid-race snapshot taken in lap 2');
  const snap = session.snapshot();
  const hashAtSnap = session.raceHashNow()!;
  const slice = session.exportSaveSlice();

  // RACE-09a: one-byte tamper in the serialized slice.
  const json = JSON.stringify(slice);
  const tampered = json.replace('"mirrorStep":', '"mirrorStep":9');
  assert(tampered !== json, 'RACE-09 setup: tamper changed the slice bytes');
  const liveHash = session.raceHashNow();
  const err1 = session.validateSaveSlice(tampered);
  assert(err1 !== null && /RACING_SAVE_/.test(err1), `RACE-09: tampered slice refused by name (${err1})`);
  assert(session.raceHashNow() === liveHash, 'RACE-09: live state untouched after tamper refusal');
  // RACE-09b: forged lap times with a recomputed integrity hash.
  const forgedSnap = structuredClone(snap);
  forgedSnap.world.race!.racers[0]!.lapTimesSteps[0] = (forgedSnap.world.race!.racers[0]!.lapTimesSteps[0] ?? 0) + 7;
  const forged = encodeRacingSaveSlice(forgedSnap as never, structuredClone(session.inputsLog) as never);
  const err2 = session.validateSaveSlice(forged);
  assert(err2 !== null && /RACING_SAVE_RACE_INVALID/.test(err2), `RACE-09: forged lapTimesSteps refused by validateRaceState (${err2})`);
  assert(session.raceHashNow() === liveHash, 'RACE-09: live state untouched after forged-slice refusal');
  const directErrors = validateRaceState(forgedSnap.world.race!, HARBOR_DB);
  assert(directErrors.length > 0, 'RACE-09: validateRaceState directly rejects the forged race state');

  // F-reenter: destroy the session, rebuild from the save slice, continue.
  const reentered = new RacingSession(harborScene);
  await reentered.init(undefined, 2);
  const importErr = await reentered.importSaveSlice(slice);
  assert(importErr === null, 'F-reenter: save slice imports into a fresh session');
  assert(reentered.raceHashNow() === hashAtSnap, 'F-reenter: raceHash preserved across exit/re-enter');
  const reDrivers = makeDrivers(reentered);
  const mirrorBefore = reentered.mirrorStep;
  await drive(reentered, reDrivers, 300);
  assert(reentered.mirrorStep > mirrorBefore, 'F-reenter: re-entered race continues stepping');
  assert(validateRaceState(reentered.race()!, HARBOR_DB).length === 0, 'F-reenter: continued state validates');

  // RACE-08: twin restores of one snapshot + same subsequent inputs.
  const finals: string[] = [];
  for (let k = 0; k < 2; k++) {
    const s = new RacingSession(harborScene);
    await s.init(undefined, 2);
    const restoreErr = await s.restore(structuredClone(snap));
    assert(restoreErr === null, `RACE-08: restore #${k + 1} accepted`);
    assert(s.lastRestoreMode === 'world-snapshot', `RACE-08: restore #${k + 1} used world-snapshot physics (TD-044(4))`);
    assert(s.raceHashNow() === hashAtSnap, `RACE-08: restore #${k + 1} raceHash equals snapshot hash`);
    const d = makeDrivers(s);
    await drive(s, d, 12000);
    assertSettledLegal(s, HARBOR_DB, `RACE-08 restore #${k + 1}`);
    finals.push(s.raceHashNow()!);
  }
  assert(finals[0] === finals[1], 'RACE-08: two restores + same subsequent inputs reach identical final raceHash');
  // TD-044(4) strictness: a snapshot edited after capture (vehicle
  // moved, physics bytes intact) is refused by name, live state
  // untouched; continuity vs an uninterrupted run is covered by
  // tests/e2e-g5-continuity.mts.
  const editedSnap = structuredClone(snap);
  editedSnap.vehicles['ai-mira']!.position.x += 1;
  const editTarget = new RacingSession(harborScene);
  await editTarget.init(undefined, 2);
  const editLiveHash = editTarget.raceHashNow();
  const editErr = await editTarget.restore(editedSnap);
  assert(editErr !== null && /RACING_RESTORE_VEHICLE_STATE_MISMATCH/.test(editErr), `RACE-08: edited snapshot refused by name (${editErr})`);
  assert(editTarget.raceHashNow() === editLiveHash, 'RACE-08: live state untouched after edited-snapshot refusal');
  evidence['RACE-08'] = { hashAtSnap, finalHash: finals[0], mirrorStepAtSnap: snap.mirrorStep, restoreMode: 'world-snapshot', editedSnapshotError: editErr };
  evidence['RACE-09'] = { tamperError: err1, forgedError: err2, directErrors: directErrors.slice(0, 3) };
  evidence['F-reenter'] = { hashAtSnap, mirrorBefore };
});

// ---- F-fall / F-flip / F-NaN ----------------------------------------------------

await section('F-faults', 'fall + flip auto-respawn, NaN input clamping', async () => {
  const session = new RacingSession(harborScene);
  await session.init(undefined, 2);
  const drivers = makeDrivers(session);
  await drive(session, drivers, 400);

  // Fall: drop ai-mira below the fall threshold via snapshot manipulation.
  // Editing vehicles after capture deliberately breaks physics
  // continuity, so the placement goes through the explicit
  // legacy-rebuild path (physics bytes cleared, TD-044(4)).
  const snapFall = session.snapshot();
  snapFall.vehicles['ai-mira']!.position.y = -8;
  snapFall.physicsSnapshot = null;
  snapFall.physicsMeta = null;
  assert(await session.restore(snapFall) === null, 'F-fall setup: restore with dropped vehicle accepted');
  const respawnsBefore = session.race()!.racers.find((r) => r.racerId === 'ai-mira')!.respawnCount;
  await drive(session, drivers, 60, { until: (s) => s.events.some((e) => e.kind === 'autoRespawn' && e.racerId === 'ai-mira') });
  assert(session.events.some((e) => e.kind === 'autoRespawn' && e.racerId === 'ai-mira'), 'F-fall: falling vehicle auto-respawns');
  assert(session.race()!.racers.find((r) => r.racerId === 'ai-mira')!.respawnCount === respawnsBefore + 1, 'F-fall: respawnCount incremented by core');
  const miraPos = session.vehicleState('ai-mira')!.position;
  assert(Number.isFinite(miraPos.x) && miraPos.y > -5, 'F-fall: respawned vehicle back on track, position finite');
  await drive(session, drivers, 600);
  assert(validateRaceState(session.race()!, HARBOR_DB).length === 0, 'F-fall: race continues legally after auto-respawn (lap clock kept counting)');

  // Flip: invert ai-vex (180° about X) above the track; sustained
  // inverted state must auto-respawn within the stranded window.
  const snapFlip = session.snapshot();
  const vex = snapFlip.vehicles['ai-vex']!;
  vex.quaternion = { x: 1, y: 0, z: 0, w: 0 };
  vex.position.y += 1.5;
  vex.linvel = { x: 0, y: 0, z: 0 };
  vex.angvel = { x: 0, y: 0, z: 0 };
  snapFlip.physicsSnapshot = null;
  snapFlip.physicsMeta = null;
  assert(await session.restore(snapFlip) === null, 'F-flip setup: restore with inverted vehicle accepted');
  const flipRespawnsBefore = session.race()!.racers.find((r) => r.racerId === 'ai-vex')!.respawnCount;
  await drive(session, drivers, 400, {
    until: (s) => s.race()!.racers.find((r) => r.racerId === 'ai-vex')!.respawnCount > flipRespawnsBefore,
  });
  assert(session.race()!.racers.find((r) => r.racerId === 'ai-vex')!.respawnCount > flipRespawnsBefore, 'F-flip: inverted vehicle auto-respawns');
  await drive(session, drivers, 600);
  assert(validateRaceState(session.race()!, HARBOR_DB).length === 0, 'F-flip: race continues legally after flip respawn');

  // NaN inputs at session level: vehicle stays finite and controllable.
  const nanInput: DriverInput = { steer: NaN, throttle: NaN, brake: NaN };
  for (let i = 0; i < 90; i++) {
    const inputs = aiInputs(session, drivers);
    inputs.set('you', nanInput);
    await session.step(inputs);
  }
  const youState = session.vehicleState('you')!;
  assert([youState.position.x, youState.position.y, youState.position.z, youState.speedKmh].every(Number.isFinite), 'F-NaN: vehicle state finite after 90 NaN-input steps');
  // Clamp counting at the physics layer (session vehicles are private;
  // the counter is the fault evidence the vehicle exposes).
  const world = new PhysicsWorld();
  await world.init();
  world.buildFromScene(harborScene);
  const tuning = HARBOR_DB.vehicles[0]!.tuning;
  const vehicle = new RaycastVehicle(world, tuning, { position: { x: 0, y: vehicleSpawnY(tuning, 0), z: -45 }, yawDeg: 90 });
  vehicle.applyInput(nanInput);
  assert(vehicle.inputClampCount >= 3, `F-NaN: NaN fields clamped and counted (count=${vehicle.inputClampCount})`);
  vehicle.dispose(world);
  world.dispose();
  evidence['F-faults'] = { fallRespawns: respawnsBefore + 1, flipRespawns: session.race()!.racers.find((r) => r.racerId === 'ai-vex')!.respawnCount, nanClampCount: vehicle.inputClampCount };
});

// ---- RACE-04 (session level): scripted shortcut car -----------------------------

await section('RACE-04-session', 'scripted shortcut car triggers a future checkpoint', async () => {
  const session = new RacingSession(harborScene);
  await session.init(undefined, 1);
  const drivers = makeDrivers(session);
  await drive(session, drivers, 200);
  const track = session.currentTrack!;
  const cp1 = track.checkpoints[1]!;
  const cp2 = track.checkpoints[2]!;
  const dx = cp2.position.x - cp1.position.x;
  const dz = cp2.position.z - cp1.position.z;
  const len = Math.hypot(dx, dz);
  const snap = session.snapshot();
  const you = snap.vehicles['you']!;
  you.position = { x: cp2.position.x - (dx / len) * 14, y: vehicleSpawnY(HARBOR_DB.vehicles[0]!.tuning, 0), z: cp2.position.z - (dz / len) * 14 };
  you.quaternion = quaternionForYawDeg(yawDegForDirection(dx, dz));
  you.linvel = { x: 0, y: 0, z: 0 };
  you.angvel = { x: 0, y: 0, z: 0 };
  // Deliberate placement edit: legacy-rebuild path (TD-044(4)).
  snap.physicsSnapshot = null;
  snap.physicsMeta = null;
  assert(await session.restore(snap) === null, 'RACE-04-session setup: shortcut placement restored');
  assert(session.race()!.racers.find((r) => r.racerId === 'you')!.nextCheckpoint === 1, 'RACE-04-session setup: scripted car still owes checkpoint 1');
  await drive(session, drivers, 300, {
    until: (s) => s.rejections.some((x) => x.racerId === 'you'),
    override: (_s, inputs) => inputs.set('you', { steer: 0, throttle: 1, brake: 0 }),
  });
  const rejection = session.rejections.find((x) => x.racerId === 'you');
  assert(rejection !== undefined && rejection.code === 'RACING_CHECKPOINT_OUT_OF_ORDER' && rejection.checkpointId === cp2.id,
    `RACE-04: session rejections record the shortcut trigger (${rejection?.code} ${rejection?.checkpointId})`);
  const youAfter = session.race()!.racers.find((r) => r.racerId === 'you')!;
  assert(youAfter.lap === 1 && youAfter.lapTimesSteps.length === 0, 'RACE-04: shortcut did not advance lap or record a lap time');
  evidence['RACE-04-session'] = { rejection };
});

// ---- RACE-10: M18 snapshot / restoreVersion --------------------------------------

await section('RACE-10', 'M18 SceneStore persistence + restoreVersion exactness', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g5-m18-'));
  const openStore = async () => {
    const store = new SceneStore(dir);
    if (!store.exists()) store.create(emptyScene('g5-m18', 'G5 M18'));
    const ex = new CommandExecutor({
      initialScene: emptyScene('g5-m18', 'G5 M18'), registry: builtinRegistry(),
      persistence: store, initialGrants: { owner: ['scene.edit', 'scene.admin', 'scene.force-undo'] },
    });
    await ex.recover();
    return { store, ex };
  };
  let { store, ex } = await openStore();
  await authorEntries(ex);
  await ex.submit(cmd(ex, 'racing.setDatabase', { database: HARBOR_DB }));
  await startCommandRace(ex, 2);
  await pass(ex, 'you', CP(1), 100);
  await pass(ex, 'you', CP(2), 200);
  await pass(ex, 'ai-vex', CP(1), 210);
  const snapshot = deserializeScene(serializeScene(ex.getState()), builtinRegistry());
  const hashAtSnapshot = ex.getStateHash();
  const raceHashAtSnapshot = raceHash(raceOf(ex));
  const racersAtSnapshot = structuredClone(raceOf(ex).racers);
  // Move on, persist, reopen: WAL recovery must reproduce the moved-on state.
  await pass(ex, 'you', CP(3), 300);
  const hashMovedOn = ex.getStateHash();
  assert(hashMovedOn !== hashAtSnapshot, 'RACE-10 setup: state moved on after snapshot');
  store.close();
  ({ store, ex } = await openStore());
  assert(ex.getStateHash() === hashMovedOn, 'RACE-10: SceneStore reopen recovers exact hash (WAL replay)');
  // M18 restoreVersion back to the snapshot.
  const r = await ex.submit(cmd(ex, 'scene.restoreVersion', { scene: snapshot, expectedCurrentHash: ex.getStateHash() }));
  assert(r.status === 'committed', 'RACE-10: scene.restoreVersion committed');
  assert(ex.getStateHash() === hashAtSnapshot, 'RACE-10: restored scene hash equals snapshot-time hash');
  assert(raceHash(raceOf(ex)) === raceHashAtSnapshot, 'RACE-10: restored raceHash equals snapshot-time raceHash');
  // Field-wise comparison (raw JSON.stringify is key-order sensitive
  // across the serialize/deserialize round-trip; scene + race hashes
  // above already prove content equality — first run's JSON compare
  // was a script bug, recorded in notes).
  const progressOf = (rs: RaceState['racers']) => rs.map((x) => [x.racerId, x.lap, x.nextCheckpoint, x.lapTimesSteps.join('/'), x.lastCheckpointStep, x.respawnCount].join(':')).sort().join('|');
  assert(progressOf(raceOf(ex).racers) === progressOf(racersAtSnapshot), 'RACE-10: nextCheckpoint/lapTimes per racer restored exactly');
  notes.push('Script bug (fixed): first RACE-10 run compared racers via raw JSON.stringify, which is key-order sensitive across serialize/deserialize; scene hash and raceHash both matched, proving content equality. Replaced with field-wise progress comparison. No product defect.');
  store.close();
  evidence['RACE-10'] = { hashAtSnapshot, raceHashAtSnapshot };
});

// ---- RACE-11: M28 backup / restore-new --------------------------------------------

await section('RACE-11', 'M28 backup of a live race + restore-new exactness', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g5-m28-'));
  const sceneDir = path.join(projectDir, 'scenes', 'main');
  fs.mkdirSync(sceneDir, { recursive: true });
  const store = new SceneStore(sceneDir);
  store.create(await buildHarborScene());
  const ex = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex.recover();
  await startCommandRace(ex, 2);
  await pass(ex, 'you', CP(1), 100);
  await pass(ex, 'ai-mira', CP(1), 120);
  await pass(ex, 'you', CP(2), 200);
  const cutHash = ex.getStateHash();
  const cutRaceHash = raceHash(raceOf(ex));
  store.close();

  const backups = new BackupStore(projectDir, 'g5-demo');
  const manifest = await backups.createBackup({ actor: 'owner', label: 'g5-racing' });
  assert(manifest.scenes[0]!.stateHash === cutHash, 'RACE-11: backup cut hash matches live race scene hash');
  const targetDir = path.join(projectDir, 'restored');
  const result = await backups.restoreToNewProject(manifest.backupId, targetDir, { actor: 'owner' });
  assert(result.ok, 'RACE-11: restore-new ok');
  const store2 = new SceneStore(path.join(targetDir, 'scenes', 'main'));
  const ex2 = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store2,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex2.recover();
  assert(stateHash(ex2.getState()) === cutHash, 'RACE-11: restored-new scene hash equals backup cut');
  assert(raceHash(raceOf(ex2)) === cutRaceHash, 'RACE-11: restored-new raceHash equals backup-time raceHash');
  const you = raceOf(ex2).racers.find((x) => x.racerId === 'you')!;
  assert(you.nextCheckpoint === 3, 'RACE-11: restored race progress exact (you owes cp3)');
  store2.close();
  evidence['RACE-11'] = { backupId: manifest.backupId, cutHash, cutRaceHash };
});

// ---- RACE-13/14: full autoBot playthroughs -----------------------------------------

const EMPTY_FRAME: InputFrame = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
async function runtimePlaythrough(scene: SceneData, maxSteps: number): Promise<{ session: RacingSession; steps: number }> {
  const runtime = new GameRuntime();
  await runtime.load(scene);
  let steps = 0;
  while (!runtime.racing!.isSettled && steps < maxSteps) {
    runtime.step(1 / 60, EMPTY_FRAME);
    await runtime.racingPump();
    steps++;
  }
  return { session: runtime.racing!, steps };
}

await section('RACE-13', 'Harbor Loop autoBot full playthrough (3 laps)', async () => {
  const { session, steps } = await runtimePlaythrough(await buildHarborScene(), 16000);
  const race = assertSettledLegal(session, HARBOR_DB, 'RACE-13');
  assert(race.lapsRequired === 3, 'RACE-13: Harbor ran its default 3 laps');
  assert(session.rejections.length === 0, 'RACE-13/15: zero core rejections across the full autoBot race');
  evidence['RACE-13'] = { steps, raceHash: session.raceHashNow(), winner: race.results![0]!.racerId, results: race.results };
});

await section('RACE-14', 'Dune Sprint reuse playthrough (zero shared dataset ids)', async () => {
  const harborIds = new Set<string>([
    ...HARBOR_DB.tracks.map((t) => t.id), ...HARBOR_DB.vehicles.map((v) => v.id),
    ...HARBOR_DB.tracks.flatMap((t) => t.checkpoints.map((c) => c.id)),
  ]);
  const duneIds = [
    ...DUNE_DB.tracks.map((t) => t.id), ...DUNE_DB.vehicles.map((v) => v.id),
    ...DUNE_DB.tracks.flatMap((t) => t.checkpoints.map((c) => c.id)),
  ];
  assert(duneIds.every((id) => !harborIds.has(id)), 'RACE-14: Dune dataset shares zero track/vehicle/checkpoint ids with Harbor');
  const { session, steps } = await runtimePlaythrough(await buildDuneScene(), 16000);
  const race = assertSettledLegal(session, DUNE_DB, 'RACE-14');
  assert(race.lapsRequired === 2, 'RACE-14: Dune ran its default 2 laps');
  assert(session.rejections.length === 0, 'RACE-14/15: zero core rejections across the reuse race');
  evidence['RACE-14'] = { steps, raceHash: session.raceHashNow(), winner: race.results![0]!.racerId, results: race.results };
});

// ---- RACE-15 (structural): AiView isolation -----------------------------------------

await section('RACE-15', 'AI information isolation (AiView structure + invariance)', async () => {
  const session = new RacingSession(harborScene);
  await session.init(undefined, 2);
  const drivers = makeDrivers(session);
  await drive(session, drivers, 400);
  const viewA = session.buildAiView('ai-vex')!;
  const expectedKeys = ['finished', 'headingDeg', 'lap', 'nextCheckpointIndex', 'position', 'step', 'velocity'];
  assert(JSON.stringify(Object.keys(viewA).sort()) === JSON.stringify(expectedKeys), 'RACE-15: AiView carries exactly own-vehicle + own-progress fields (no other racer physics)');
  const driver = createAiDriver(session.currentTrack!, { skill: 0.8, seed: 7 });
  assert(driver.length === 1, 'RACE-15: AI driver signature takes exactly one argument (the AiView)');
  const outA = driver(structuredClone(viewA));
  // Teleport a different racer far away; ai-vex's view must not change.
  const snap = session.snapshot();
  snap.vehicles['you']!.position = { x: -200, y: 3, z: 200 };
  // Deliberate placement edit: legacy-rebuild path (TD-044(4)).
  snap.physicsSnapshot = null;
  snap.physicsMeta = null;
  assert(await session.restore(snap) === null, 'RACE-15 setup: rival teleport restore accepted');
  const viewB = session.buildAiView('ai-vex')!;
  assert(JSON.stringify(viewB) === JSON.stringify(viewA), 'RACE-15: rival teleport leaves ai-vex AiView byte-identical');
  const driverB = createAiDriver(session.currentTrack!, { skill: 0.8, seed: 7 });
  assert(JSON.stringify(driverB(structuredClone(viewB))) === JSON.stringify(outA), 'RACE-15: AI output invariant to rival state');
  evidence['RACE-15'] = { viewKeys: expectedKeys, sampleOutput: outA };
});

// ---- RACE-16: competitive registration boundary ---------------------------------------

await section('RACE-16', 'competitive/networked racing registered NOT VERIFIED', async () => {
  const manifest = JSON.parse(fs.readFileSync('docs/ai-authoring/capability-manifest.json', 'utf8')) as Record<string, unknown>;
  const manifestJson = JSON.stringify(manifest);
  for (const c of ['racing.setDatabase', 'racing.startRace', 'racing.checkpointPass', 'racing.pause', 'racing.resume', 'racing.respawn', 'racing.settle']) {
    assert(manifestJson.includes(c), `RACE-16: capability manifest registers ${c}`);
  }
  assert(manifestJson.includes('RacingEntry'), 'RACE-16: capability manifest registers RacingEntry component');
  const verification = manifest['verification'] as { areas?: { area: string; status: string }[] } | undefined;
  const racingAreas = (verification?.areas ?? []).filter((a) => /racing/i.test(a.area));
  const positiveClaims = manifestJson.replace(/NOT VERIFIED/g, '');
  // U6: the explicit registrations must exist — single-player racing
  // VERIFIED areas, and competitive/networked racing registered
  // NOT VERIFIED (pending G13). A competitive VERIFIED claim anywhere
  // would be the hard failure.
  assert('racing' in manifest, 'RACE-16: capability manifest has a racing section');
  assert(racingAreas.length >= 4, `RACE-16: manifest verification registers racing areas explicitly (found ${racingAreas.length})`);
  const competitiveArea = racingAreas.find((a) => /public/i.test(a.area) && /competitive/i.test(a.area));
  const lanArea = racingAreas.find((a) => /LAN/i.test(a.area) && /competitive/i.test(a.area));
  assert(lanArea?.status === 'VERIFIED', 'RACE-16: racing LAN-host competitive integration registered VERIFIED (AC-T26)');
  assert(competitiveArea !== undefined, 'RACE-16: manifest verification explicitly registers a public competitive racing area');
  assert(competitiveArea!.status === 'NOT VERIFIED', `RACE-16: public competitive racing registered NOT VERIFIED (got ${competitiveArea!.status})`);
  const gpuArea = racingAreas.find((a) => /GPU|real-device/i.test(a.area));
  assert(gpuArea !== undefined && gpuArea.status === 'NOT VERIFIED', 'RACE-16: racing GPU/real-device registered NOT VERIFIED');
  assert(racingAreas.some((a) => /single-player/i.test(a.area) && a.status === 'VERIFIED'), 'RACE-16: single-player racing runtime registered VERIFIED');
  const raceClaimMatches = [...positiveClaims.matchAll(/(competitive|networked|multiplayer racing|联网竞速)[^"]{0,80}VERIFIED/gi)];
  assert(raceClaimMatches.every((m) => /LAN|AC-T2[56]/.test(m[0])), `RACE-16: every competitive VERIFIED mention is LAN/AC-T scoped (${raceClaimMatches.length} matches)`);
  const hasRacingSection = 'racing' in manifest;
  const hasCompetitiveRegistration = competitiveArea !== undefined && competitiveArea.status === 'NOT VERIFIED';
  evidence['RACE-16'] = {
    manifestCommands: (manifest['counts'] as Record<string, unknown>)['commands'],
    hasRacingSection,
    racingVerificationAreas: racingAreas,
    competitiveRegistration: hasCompetitiveRegistration ? 'NOT VERIFIED (registered)' : 'MISSING',
    note: 'U6 manifest: racing section + verification areas registered explicitly; competitive/networked racing NOT VERIFIED pending G13-Core + G13-Detection; single-player runtime/AI/editor/HUD VERIFIED (software path, SwiftShader).',
  };
  console.log(`  RACE-16: racing section=${hasRacingSection}, verification areas=${racingAreas.length}, competitive registration=${evidence['RACE-16'] && (evidence['RACE-16'] as Record<string, unknown>)['competitiveRegistration']}`);
});

// ---- evidence ---------------------------------------------------------------------------

fs.mkdirSync('docs/evidence/g5', { recursive: true });
fs.writeFileSync('docs/evidence/g5/e2e-g5-racing.json', JSON.stringify({ failures, notes, evidence }, null, 2));
console.log(failures === 0 ? '\nALL G5 E2E CHECKS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
