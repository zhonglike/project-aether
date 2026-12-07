// G5 continuity determinism (TD-044(4) pre-G8 verification,
// bridge #40): does snapshot/restore change the authoritative
// race outcome versus an uninterrupted run?
//
// Method (per track):
//   Path A: AI-driven uninterrupted race; record the verbatim
//     input log, per-step vehicle trajectories, per-step raceHash,
//     and the final authoritative summary (checkpoint event
//     sequence, lap times, positions, winner, raceHash).
//   Path B (open-loop, primary): fresh session fed the recorded
//     inputs verbatim; at a chosen snapshot step, snapshot and
//     restore into a fresh session, then keep feeding the same
//     recorded inputs to the end of the log.
//   Path B (closed-loop, supplementary): same restore point, but
//     AI drivers drive the remainder — the realistic save/load
//     gameplay shape. Driver state must match path A at the
//     snapshot step exactly, so during the feed phase the
//     drivers are advanced in lockstep (called with the feed
//     session's views each step, outputs discarded in favor of
//     the recorded inputs); feed views are identical to path A
//     by open-loop determinism, so driver state at the snapshot
//     step is identical too.
//
// Authoritative comparison is zero-tolerance: checkpoint events
// (id+step), lap counts, lap times, finishing positions, winner
// and raceHash must match verbatim. Vehicle position/velocity
// float deviation is measured per step after the restore point
// and reported against an explicit tolerance band (position
// 0.10 m, velocity 0.25 m/s: two-plus orders of magnitude below
// checkpoint radii / one step of travel at race speed; anything
// larger is trajectory divergence, not float noise).
//
//   ./node_modules/.bin/tsx tests/e2e-g5-continuity.mts
import * as fs from 'node:fs';
import {
  raceHash, validateRaceState,
  type RaceState, type SceneData,
} from '../packages/engine-core/src/index.js';
import { RacingSession } from '../packages/runtime/src/index.js';
import { createAiDriver, type AiDriver } from '../packages/racing/src/index.js';
import type { DriverInput } from '../packages/physics/src/index.js';
import {
  buildHarborScene, buildDuneScene, HARBOR_DB, DUNE_DB,
} from '../tools/build-g5-sample.mts';

let failures = 0;
function assert(cond: boolean, label: string): void {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.error(`  ✗ FAIL: ${label}`); }
}

function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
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

interface TrajPoint { px: number; py: number; pz: number; vx: number; vy: number; vz: number }
type Trajectory = Map<number, Record<string, TrajPoint>>;

function recordTraj(session: RacingSession, traj: Trajectory): void {
  const rec: Record<string, TrajPoint> = {};
  for (const e of session.entryList) {
    const s = session.vehicleState(e.racerId)!;
    rec[e.racerId] = {
      px: s.position.x, py: s.position.y, pz: s.position.z,
      vx: s.linvel.x, vy: s.linvel.y, vz: s.linvel.z,
    };
  }
  traj.set(session.physicsStep, rec);
}

interface AuthoritativeSummary {
  settled: boolean;
  raceHash: string | null;
  winner: string | null;
  raceStep: number;
  totalPhysSteps: number;
  checkpointEvents: { step: number; kind: string; racerId?: string; checkpointId?: string; lap?: number; lapTimeSteps?: number }[];
  results: { position: number; racerId: string; totalSteps: number | null; bestLapSteps: number | null; lapTimesSteps: number[]; respawnCount: number }[] | null;
  racers: { racerId: string; lap: number; lapTimesSteps: number[]; totalSteps: number | null; finishPosition: number | null; respawnCount: number; lastCheckpointStep: number; nextCheckpoint: number }[];
}

function summarize(session: RacingSession): AuthoritativeSummary {
  const race = session.race()!;
  return {
    settled: session.isSettled && race.phase === 'finished',
    raceHash: session.raceHashNow(),
    winner: race.results?.[0]?.racerId ?? null,
    raceStep: race.step,
    totalPhysSteps: session.physicsStep,
    checkpointEvents: race.eventLog
      .filter((e) => e.kind === 'checkpoint' || e.kind === 'lap' || e.kind === 'finish' || e.kind === 'respawn')
      .map((e) => ({ step: e.step, kind: e.kind, racerId: e.racerId, checkpointId: e.checkpointId, lap: e.lap, lapTimeSteps: e.lapTimeSteps })),
    results: race.results?.map((r) => ({
      position: r.position, racerId: r.racerId, totalSteps: r.totalSteps,
      bestLapSteps: r.bestLapSteps, lapTimesSteps: [...r.lapTimesSteps], respawnCount: r.respawnCount,
    })) ?? null,
    racers: race.racers.map((r) => ({
      racerId: r.racerId, lap: r.lap, lapTimesSteps: [...r.lapTimesSteps], totalSteps: r.totalSteps,
      finishPosition: r.finishPosition, respawnCount: r.respawnCount,
      lastCheckpointStep: r.lastCheckpointStep, nextCheckpoint: r.nextCheckpoint,
    })),
  };
}

/** Field-by-field authoritative diff; returns human-readable mismatches. */
function diffAuthoritative(a: AuthoritativeSummary, b: AuthoritativeSummary): string[] {
  const diffs: string[] = [];
  if (a.settled !== b.settled) diffs.push(`settled: A=${a.settled} B=${b.settled}`);
  if (a.winner !== b.winner) diffs.push(`winner: A=${a.winner} B=${b.winner}`);
  if (a.raceHash !== b.raceHash) diffs.push(`raceHash: A=${a.raceHash} B=${b.raceHash}`);
  if (a.raceStep !== b.raceStep) diffs.push(`raceStep: A=${a.raceStep} B=${b.raceStep}`);
  const ea = a.checkpointEvents; const eb = b.checkpointEvents;
  if (ea.length !== eb.length) diffs.push(`checkpointEvents length: A=${ea.length} B=${eb.length}`);
  for (let i = 0; i < Math.min(ea.length, eb.length); i++) {
    if (JSON.stringify(ea[i]) !== JSON.stringify(eb[i])) {
      diffs.push(`checkpointEvents[${i}]: A=${JSON.stringify(ea[i])} B=${JSON.stringify(eb[i])}`);
      if (diffs.length > 12) break;
    }
  }
  for (const ra of a.racers) {
    const rb = b.racers.find((r) => r.racerId === ra.racerId);
    if (!rb) { diffs.push(`racer ${ra.racerId} missing in B`); continue; }
    if (JSON.stringify(ra.lapTimesSteps) !== JSON.stringify(rb.lapTimesSteps)) {
      diffs.push(`${ra.racerId}.lapTimesSteps: A=[${ra.lapTimesSteps.join(',')}] B=[${rb.lapTimesSteps.join(',')}]`);
    }
    if (ra.totalSteps !== rb.totalSteps) diffs.push(`${ra.racerId}.totalSteps: A=${ra.totalSteps} B=${rb.totalSteps}`);
    if (ra.finishPosition !== rb.finishPosition) diffs.push(`${ra.racerId}.finishPosition: A=${ra.finishPosition} B=${rb.finishPosition}`);
    if (ra.respawnCount !== rb.respawnCount) diffs.push(`${ra.racerId}.respawnCount: A=${ra.respawnCount} B=${rb.respawnCount}`);
    if (ra.lap !== rb.lap) diffs.push(`${ra.racerId}.lap: A=${ra.lap} B=${rb.lap}`);
    if (ra.nextCheckpoint !== rb.nextCheckpoint) diffs.push(`${ra.racerId}.nextCheckpoint: A=${ra.nextCheckpoint} B=${rb.nextCheckpoint}`);
  }
  const orderA = a.results?.map((r) => r.racerId).join(',') ?? 'null';
  const orderB = b.results?.map((r) => r.racerId).join(',') ?? 'null';
  if (orderA !== orderB) diffs.push(`results order: A=${orderA} B=${orderB}`);
  return diffs;
}

function compareTrajectories(
  a: Trajectory, b: Trajectory, fromStep: number,
): { comparedSteps: number; maxPosDevM: number; maxPosDevAt: { step: number; racerId: string } | null; maxVelDevMps: number; maxVelDevAt: { step: number; racerId: string } | null; perRacerMaxPosM: Record<string, number> } {
  let comparedSteps = 0;
  let maxPosDevM = 0; let maxPosDevAt: { step: number; racerId: string } | null = null;
  let maxVelDevMps = 0; let maxVelDevAt: { step: number; racerId: string } | null = null;
  const perRacerMaxPosM: Record<string, number> = {};
  for (const [step, recA] of a) {
    if (step < fromStep) continue;
    const recB = b.get(step);
    if (!recB) continue;
    comparedSteps++;
    for (const racerId of Object.keys(recA)) {
      const pa = recA[racerId]!; const pb = recB[racerId]!;
      const posDev = Math.hypot(pa.px - pb.px, pa.py - pb.py, pa.pz - pb.pz);
      const velDev = Math.hypot(pa.vx - pb.vx, pa.vy - pb.vy, pa.vz - pb.vz);
      if (posDev > (perRacerMaxPosM[racerId] ?? 0)) perRacerMaxPosM[racerId] = posDev;
      if (posDev > maxPosDevM) { maxPosDevM = posDev; maxPosDevAt = { step, racerId }; }
      if (velDev > maxVelDevMps) { maxVelDevMps = velDev; maxVelDevAt = { step, racerId }; }
    }
  }
  return { comparedSteps, maxPosDevM, maxPosDevAt, maxVelDevMps, maxVelDevAt, perRacerMaxPosM };
}

const POS_TOLERANCE_M = 0.10;
const VEL_TOLERANCE_MPS = 0.25;
const TOLERANCE_RATIONALE = 'Authoritative fields are zero-tolerance. Float band: position 0.10 m / velocity 0.25 m/s — checkpoint radii are several metres and one fixed step at race speed (~30 m/s) travels ~0.5 m, so deviations inside the band cannot flip a checkpoint step by themselves except within 0.1 m of a radius boundary; deviations beyond the band are trajectory-level divergence, not float noise.';

interface PathAResult {
  summary: AuthoritativeSummary;
  inputsLog: RacingSession['inputsLog'];
  trajectory: Trajectory;
  raceHashAtStep: Map<number, string | null>;
  progressAtStep: Map<number, { lap: number; nextCheckpoint: number }[]>;
  countdownTotal: number;
  finalRace: RaceState;
}

async function runPathA(scene: SceneData, laps: number): Promise<PathAResult> {
  const session = new RacingSession(scene);
  await session.init(undefined, laps);
  const drivers = makeDrivers(session);
  const trajectory: Trajectory = new Map();
  const raceHashAtStep = new Map<number, string | null>();
  const progressAtStep = new Map<number, { lap: number; nextCheckpoint: number }[]>();
  recordTraj(session, trajectory);
  raceHashAtStep.set(session.physicsStep, session.raceHashNow());
  let guard = 0;
  while (!session.isSettled && guard < 30000) {
    await session.step(aiInputs(session, drivers));
    guard++;
    recordTraj(session, trajectory);
    raceHashAtStep.set(session.physicsStep, session.raceHashNow());
    const race = session.race()!;
    progressAtStep.set(session.physicsStep, race.racers.map((r) => ({ lap: r.lap, nextCheckpoint: r.nextCheckpoint })));
  }
  return {
    summary: summarize(session),
    inputsLog: structuredClone(session.inputsLog),
    trajectory, raceHashAtStep, progressAtStep,
    countdownTotal: session.countdownTotal,
    finalRace: structuredClone(session.race()!),
  };
}

function chooseSnapshotSteps(a: PathAResult): { id: string; physStep: number; description: string }[] {
  const total = a.summary.totalPhysSteps;
  // S1: mid lap 1 — first step any racer is in lap 1 at nextCheckpoint>=4, +3 steps.
  let s1 = Math.floor(total * 0.25);
  for (const [step, prog] of a.progressAtStep) {
    if (prog.some((p) => p.lap === 1 && p.nextCheckpoint >= 4)) { s1 = step + 3; break; }
  }
  // S2: 5 steps after the checkpoint event nearest 65% of the race.
  const events = a.finalRace.eventLog.filter((e) => e.kind === 'checkpoint' || e.kind === 'lap' || e.kind === 'finish');
  const target = Math.floor(events.length * 0.65);
  const ev = events[Math.min(target, events.length - 1)]!;
  let s2 = ev.step + a.countdownTotal + 5;
  if (s2 <= s1 + 100) s2 = Math.floor(total * 0.7);
  if (s2 > total - 60) s2 = total - 60;
  return [
    { id: 'S1-lap1-mid', physStep: s1, description: 'lap 1 mid-race (leader past checkpoint index 3, +3 steps)' },
    { id: 'S2-post-checkpoint', physStep: s2, description: `5 steps after checkpoint event #${target + 1} (${ev.racerId} ${ev.checkpointId} @raceStep ${ev.step})` },
  ];
}

async function applyControls(session: RacingSession, controls: string[] | undefined): Promise<void> {
  for (const control of controls ?? []) {
    if (control === 'pause') await session.pause();
    else if (control === 'resume') await session.resume();
    else if (control === 'settle') await session.endRace();
    else if (control.startsWith('respawn:')) await session.respawn(control.slice('respawn:'.length));
  }
}

interface PathBResult {
  summary: AuthoritativeSummary;
  trajectory: Trajectory;
  preRestoreRaceHash: string | null;
  postRestoreRaceHash: string | null;
  settledWithinLog: boolean;
  stepsFed: number;
  physicsSnapshotBytes: number | null;
}

async function runPathBOpenLoop(
  scene: SceneData, laps: number, inputsLog: RacingSession['inputsLog'], snapPhysStep: number,
): Promise<PathBResult> {
  const feed = new RacingSession(scene);
  await feed.init(undefined, laps);
  const trajectory: Trajectory = new Map();
  recordTraj(feed, trajectory);
  let idx = 0;
  while (feed.physicsStep < snapPhysStep && idx < inputsLog.length) {
    const entry = inputsLog[idx++]!;
    await applyControls(feed, entry.controls);
    await feed.step(entry.inputs);
    recordTraj(feed, trajectory);
  }
  const preRestoreRaceHash = feed.raceHashNow();
  const snap = feed.snapshot();
  const session = new RacingSession(scene);
  await session.init(undefined, laps);
  const restoreErr = await session.restore(structuredClone(snap));
  if (restoreErr !== null) throw new Error(`restore refused: ${restoreErr}`);
  const postRestoreRaceHash = session.raceHashNow();
  recordTraj(session, trajectory);
  while (idx < inputsLog.length && !session.isSettled) {
    const entry = inputsLog[idx++]!;
    await applyControls(session, entry.controls);
    await session.step(entry.inputs);
    recordTraj(session, trajectory);
  }
  return {
    summary: summarize(session), trajectory,
    preRestoreRaceHash, postRestoreRaceHash,
    settledWithinLog: session.isSettled, stepsFed: idx,
    physicsSnapshotBytes: snap.physicsSnapshot ? Math.floor(snap.physicsSnapshot.length / 4) * 3 : null,
  };
}

async function runPathBClosedLoop(
  scene: SceneData, laps: number, inputsLog: RacingSession['inputsLog'], snapPhysStep: number,
): Promise<PathBResult> {
  const feed = new RacingSession(scene);
  await feed.init(undefined, laps);
  // Drivers advance in lockstep with path A during the feed
  // phase: called with the feed session's views each step
  // (outputs discarded; recorded inputs drive the session), so
  // driver state at the snapshot step equals path A's exactly.
  const drivers = makeDrivers(feed);
  const trajectory: Trajectory = new Map();
  recordTraj(feed, trajectory);
  let idx = 0;
  while (feed.physicsStep < snapPhysStep && idx < inputsLog.length) {
    const entry = inputsLog[idx++]!;
    await applyControls(feed, entry.controls);
    aiInputs(feed, drivers);
    await feed.step(entry.inputs);
    recordTraj(feed, trajectory);
  }
  const preRestoreRaceHash = feed.raceHashNow();
  const snap = feed.snapshot();
  const session = new RacingSession(scene);
  await session.init(undefined, laps);
  const restoreErr = await session.restore(structuredClone(snap));
  if (restoreErr !== null) throw new Error(`restore refused: ${restoreErr}`);
  const postRestoreRaceHash = session.raceHashNow();
  recordTraj(session, trajectory);
  let guard = 0;
  while (!session.isSettled && guard < 30000) {
    await session.step(aiInputs(session, drivers));
    guard++;
    recordTraj(session, trajectory);
  }
  return {
    summary: summarize(session), trajectory,
    preRestoreRaceHash, postRestoreRaceHash,
    settledWithinLog: session.isSettled, stepsFed: idx + guard,
    physicsSnapshotBytes: snap.physicsSnapshot ? Math.floor(snap.physicsSnapshot.length / 4) * 3 : null,
  };
}

async function runTrack(label: string, scene: SceneData, db: typeof HARBOR_DB, laps: number): Promise<Record<string, unknown>> {
  console.log(`\n== ${label} (laps=${laps}) ==`);
  const a = await runPathA(scene, laps);
  assert(a.summary.settled, `${label} path A: uninterrupted race settled`);
  assert(validateRaceState(a.finalRace, db).length === 0, `${label} path A: final state validates`);
  console.log(`  path A: ${a.summary.totalPhysSteps} phys steps, winner ${a.summary.winner}, raceHash ${a.summary.raceHash}`);

  const snapshots = chooseSnapshotSteps(a);
  const snapshotResults: Record<string, unknown>[] = [];
  let allAuthoritativeMatch = true;

  for (const snapPoint of snapshots) {
    console.log(`\n  -- snapshot ${snapPoint.id} @physStep ${snapPoint.physStep} (${snapPoint.description}) --`);
    const hashAAtSnap = a.raceHashAtStep.get(snapPoint.physStep) ?? null;

    // Open-loop primary.
    const bOpen = await runPathBOpenLoop(scene, laps, a.inputsLog, snapPoint.physStep);
    assert(bOpen.preRestoreRaceHash === hashAAtSnap, `${label} ${snapPoint.id} open-loop: pre-restore raceHash equals path A at snapshot step`);
    assert(bOpen.postRestoreRaceHash === hashAAtSnap, `${label} ${snapPoint.id} open-loop: post-restore raceHash equals snapshot hash`);
    const diffsOpen = diffAuthoritative(a.summary, bOpen.summary);
    const trajOpen = compareTrajectories(a.trajectory, bOpen.trajectory, snapPoint.physStep);
    const openMatch = diffsOpen.length === 0;
    if (!openMatch) allAuthoritativeMatch = false;
    assert(openMatch, `${label} ${snapPoint.id} open-loop: authoritative outcome verbatim identical (checkpoint events/laps/positions/winner/raceHash)`);
    if (!openMatch) for (const d of diffsOpen) console.error(`    DIFF: ${d}`);
    assert(bOpen.settledWithinLog, `${label} ${snapPoint.id} open-loop: restored race settles within the recorded input log`);
    console.log(`    open-loop float deviation: maxPos ${trajOpen.maxPosDevM.toFixed(4)} m @step ${trajOpen.maxPosDevAt?.step} (${trajOpen.maxPosDevAt?.racerId}), maxVel ${trajOpen.maxVelDevMps.toFixed(4)} m/s, compared ${trajOpen.comparedSteps} steps`);

    // Closed-loop supplementary (drivers advanced in lockstep
    // during the feed phase; state exact at the snapshot step).
    const bClosed = await runPathBClosedLoop(scene, laps, a.inputsLog, snapPoint.physStep);
    assert(bClosed.preRestoreRaceHash === hashAAtSnap, `${label} ${snapPoint.id} closed-loop: pre-restore raceHash equals path A at snapshot step`);
    assert(bClosed.postRestoreRaceHash === hashAAtSnap, `${label} ${snapPoint.id} closed-loop: post-restore raceHash equals snapshot hash`);
    const diffsClosed = diffAuthoritative(a.summary, bClosed.summary);
    const trajClosed = compareTrajectories(a.trajectory, bClosed.trajectory, snapPoint.physStep);
    const closedMatch = diffsClosed.length === 0;
    if (!closedMatch) allAuthoritativeMatch = false;
    assert(closedMatch, `${label} ${snapPoint.id} closed-loop: authoritative outcome verbatim identical`);
    if (!closedMatch) for (const d of diffsClosed) console.error(`    DIFF: ${d}`);
    console.log(`    closed-loop float deviation: maxPos ${trajClosed.maxPosDevM.toFixed(4)} m @step ${trajClosed.maxPosDevAt?.step} (${trajClosed.maxPosDevAt?.racerId}), maxVel ${trajClosed.maxVelDevMps.toFixed(4)} m/s, compared ${trajClosed.comparedSteps} steps`);

    snapshotResults.push({
      id: snapPoint.id,
      description: snapPoint.description,
      snapshotPhysStep: snapPoint.physStep,
      snapshotRaceStep: snapPoint.physStep - a.countdownTotal,
      raceHashAtSnapshot: hashAAtSnap,
      physicsSnapshotBytes: bOpen.physicsSnapshotBytes,
      driverAdvance: 'lockstep during feed phase (driver state exact at snapshot step)',
      openLoop: {
        authoritativeMatch: openMatch,
        diffs: diffsOpen,
        settledWithinLog: bOpen.settledWithinLog,
        stepsFed: bOpen.stepsFed,
        summary: bOpen.summary,
        floatDeviation: trajOpen,
      },
      closedLoop: {
        authoritativeMatch: closedMatch,
        diffs: diffsClosed,
        settled: bClosed.summary.settled,
        stepsFed: bClosed.stepsFed,
        summary: bClosed.summary,
        floatDeviation: trajClosed,
      },
    });
  }

  return {
    track: label,
    laps,
    pathA: {
      totalPhysSteps: a.summary.totalPhysSteps,
      raceStep: a.summary.raceStep,
      inputsLogEntries: a.inputsLog.length,
      summary: a.summary,
    },
    snapshots: snapshotResults,
    authoritativeConsistent: allAuthoritativeMatch,
  };
}

const harborScene = await buildHarborScene();
const duneScene = await buildDuneScene();

const results: Record<string, unknown>[] = [];
results.push(await runTrack('Harbor Loop', harborScene, HARBOR_DB, 2));
results.push(await runTrack('Dune Sprint', duneScene, DUNE_DB, 2));

const consistent = results.every((r) => r['authoritativeConsistent'] === true);
const maxPosOverall = Math.max(...results.flatMap((r) => (r['snapshots'] as Record<string, unknown>[]).flatMap((s) => [
  ((s['openLoop'] as Record<string, unknown>)['floatDeviation'] as { maxPosDevM: number }).maxPosDevM,
  ((s['closedLoop'] as Record<string, unknown>)['floatDeviation'] as { maxPosDevM: number }).maxPosDevM,
])));
const maxVelOverall = Math.max(...results.flatMap((r) => (r['snapshots'] as Record<string, unknown>[]).flatMap((s) => [
  ((s['openLoop'] as Record<string, unknown>)['floatDeviation'] as { maxVelDevMps: number }).maxVelDevMps,
  ((s['closedLoop'] as Record<string, unknown>)['floatDeviation'] as { maxVelDevMps: number }).maxVelDevMps,
])));

const evidence = {
  test: 'TD-044(4) continuity determinism: snapshot/restore vs uninterrupted run (bridge #40 pre-G8 verification)',
  history: {
    preFixResult: 'docs/evidence/g5/continuity-prefix.json — pre-fix run 2026-12-08: INCONSISTENT (8/8 restore paths diverged; maxPosDev 168.18 m; Dune Sprint S2 open-loop winner flipped). Preserved verbatim; not overwritten by this file.',
    fix: 'Rapier world-snapshot restore (PhysicsWorld.takePhysicsSnapshot/restorePhysicsSnapshot) + RaycastVehicle.rebind + session edge-detection state in the snapshot; legacy snapshots restore via the named legacy-rebuild mode. TD-044(4) in TECHNICAL_DEBT.md.',
  },
  date: new Date().toISOString(),
  method: 'Path A: AI-driven uninterrupted race with verbatim input recording. Path B open-loop: recorded inputs replayed verbatim, snapshot+restore at chosen steps, same inputs continued. Path B closed-loop (supplementary): same restore points; AI drivers advanced in lockstep during the feed phase so driver state is exact at the snapshot step, then drive the remainder. Authoritative comparison zero-tolerance (checkpoint events id+step, lap counts/times, positions, winner, raceHash).',
  tolerance: { positionM: POS_TOLERANCE_M, velocityMps: VEL_TOLERANCE_MPS, rationale: TOLERANCE_RATIONALE },
  conclusion: consistent
    ? 'CONSISTENT: authoritative race outcomes are verbatim identical between uninterrupted and snapshot/restore runs at every tested snapshot point on both tracks; float deviation is confined to physics-internal state (see max deviations).'
    : 'INCONSISTENT: authoritative race outcomes diverge between uninterrupted and snapshot/restore runs — see per-snapshot diffs. HF-03/HF-05 re-evaluation required; no tolerance was adjusted to mask this.',
  maxPositionDeviationM: maxPosOverall,
  maxVelocityDeviationMps: maxVelOverall,
  withinFloatBand: maxPosOverall <= POS_TOLERANCE_M && maxVelOverall <= VEL_TOLERANCE_MPS,
  tracks: results,
};

fs.mkdirSync('docs/evidence/g5', { recursive: true });
fs.writeFileSync('docs/evidence/g5/continuity.json', JSON.stringify(evidence, null, 2));
console.log(`\nCONCLUSION: ${consistent ? 'CONSISTENT' : 'INCONSISTENT'} — maxPosDev ${maxPosOverall.toFixed(4)} m, maxVelDev ${maxVelOverall.toFixed(4)} m/s (band ${POS_TOLERANCE_M} m / ${VEL_TOLERANCE_MPS} m/s)`);
console.log(failures === 0 ? 'ALL CONTINUITY CHECKS PASSED' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
