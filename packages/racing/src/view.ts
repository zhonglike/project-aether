// G5 racing HUD view model (2.3.0 U3): pure RaceState + vehicle
// states -> UI-ready structure. The player HUD renders exclusively
// from this view. Live positions sort by the core progressKey
// (finished racers rank by finish order); gapSteps is an ESTIMATE
// (see gapEstimate) — the authoritative gap only exists at
// checkpoint crossings, so the HUD labels it approximate.
import {
  progressKey,
  type RacePhase, type RaceResult, type RaceState, type RacerState,
} from '@aether/engine-core';

/** Minimal vehicle slice the view needs (physics VehicleState fits;
 *  position/headingDeg feed the next-checkpoint direction hint). */
export interface RacingVehicleView {
  speedKmh: number;
  position?: { x: number; z: number };
  /** Heading in degrees: 0 = +Z, +90 = +X (physics convention). */
  headingDeg?: number;
}

export interface RacingStanding {
  racerId: string;
  displayName: string;
  position: number;
  lap: number;
  finished: boolean;
  isAi: boolean;
  /** Estimated steps behind the leader (0 for the leader). See
   *  gapEstimate: derived from checkpoint progress + last-crossing
   *  steps at the leader's segment pace; exact only at crossings. */
  gapSteps: number;
}

export interface RacingView {
  speedKmh: number;
  lap: number;
  lapsRequired: number;
  /** Live position of the human racer (1-based). */
  position: number;
  totalRacers: number;
  /** Steps elapsed in the human racer's current lap. */
  lapTimeSteps: number;
  lastLapSteps: number | null;
  bestLapSteps: number | null;
  /** Human racer's completed lap durations (append-only copy). */
  lapTimesSteps: number[];
  countdownLeft: number;
  phase: RacePhase;
  nextCheckpointId: string | null;
  /** Relative bearing to the next checkpoint: 0 = straight ahead,
   *  +90 = to the driver's right (chase-camera screen right, the
   *  same side a +1 steer input turns toward), -90 = left,
   *  ±180 = behind. Null when pose/checkpoint data is unavailable
   *  or the human racer has finished. */
  nextCheckpointBearingDeg: number | null;
  /** Straight-line XZ distance to the next checkpoint (metres). */
  nextCheckpointDistanceM: number | null;
  /** Race step the view was built at (live mirror step). */
  raceStep: number;
  /** Fixed steps per second (60); the HUD converts steps to time. */
  stepsPerSecond: number;
  humanRacerId: string;
  displayNames: Record<string, string>;
  standings: RacingStanding[];
  /** Present once the race is settled (phase finished). */
  results?: RaceResult[];
}

export interface RacingViewOptions {
  displayNames?: Record<string, string>;
  /** Current race step override. The core clock is event-driven
   *  (race.step only advances at checkpoint events), so the
   *  runtime passes the session mirror step for a live lap timer. */
  nowStep?: number;
  /** Live countdown override (session physics steps remaining);
   *  race.countdownLeft is frozen between core events. */
  countdownLeft?: number;
  /** Checkpoint XZ positions by id (track def), for the
   *  next-checkpoint direction hint. */
  checkpointPositions?: Record<string, { x: number; z: number }>;
  /** Fixed steps per second; defaults to the session's 60. */
  stepsPerSecond?: number;
}

function wrapDeg180(deg: number): number {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d === 0 ? 0 : d;
}

/**
 * Bearing/distance from the human vehicle to its next checkpoint.
 * Heading convention (physics): heading = atan2(f.x, f.z), so the
 * heading that faces a target is atan2(dx, dz). A positive
 * (targetHeading - heading) diff needs a LEFT steer (AI driver:
 * steerRaw = clamp(-diff/...), steer +1 = right turn), so the
 * driver-relative bearing (positive = right) is the negated diff.
 */
function checkpointHint(
  vehicle: RacingVehicleView | undefined,
  target: { x: number; z: number } | undefined,
): { bearingDeg: number | null; distanceM: number | null } {
  if (!vehicle?.position || vehicle.headingDeg === undefined || !target) {
    return { bearingDeg: null, distanceM: null };
  }
  const dx = target.x - vehicle.position.x;
  const dz = target.z - vehicle.position.z;
  const distanceM = Math.hypot(dx, dz);
  const targetHeadingDeg = (Math.atan2(dx, dz) * 180) / Math.PI;
  const bearingDeg = wrapDeg180(-(targetHeadingDeg - vehicle.headingDeg));
  return { bearingDeg, distanceM };
}

function totalPassed(racer: RacerState, checkpointCount: number): number {
  const inLap = racer.nextCheckpoint === 0 ? checkpointCount - 1 : racer.nextCheckpoint - 1;
  return (racer.lap - 1) * checkpointCount + inLap;
}

/** Live ordering: finishers by totalSteps, then best lap; the
 *  rest by progressKey desc, lastCheckpointStep asc, racerId. */
function liveOrder(racers: RacerState[]): RacerState[] {
  return [...racers].sort((a, b) => {
    if (a.finished && b.finished) {
      return ((a.totalSteps ?? Number.POSITIVE_INFINITY) - (b.totalSteps ?? Number.POSITIVE_INFINITY))
        || ((a.bestLapSteps ?? Number.POSITIVE_INFINITY) - (b.bestLapSteps ?? Number.POSITIVE_INFINITY))
        || (a.racerId < b.racerId ? -1 : 1);
    }
    if (a.finished) return -1;
    if (b.finished) return 1;
    return (progressKey(b) - progressKey(a))
      || (a.lastCheckpointStep - b.lastCheckpointStep)
      || (a.racerId < b.racerId ? -1 : 1);
  });
}

/**
 * Estimated gap behind the leader in steps. Finished racers: exact
 * totalSteps difference. Unfinished: checkpoint-progress difference
 * at the leader's average steps-per-checkpoint pace, plus the
 * last-crossing step difference (both racers' most recent crossing
 * times are exact, so the estimate is exact at a crossing and
 * drifts between crossings). Clamped to >= 0.
 */
function gapEstimate(leader: RacerState, racer: RacerState, checkpointCount: number, nowStep: number): number {
  if (racer.racerId === leader.racerId) return 0;
  if (racer.finished && leader.finished && racer.totalSteps !== null && leader.totalSteps !== null) {
    return Math.max(0, racer.totalSteps - leader.totalSteps);
  }
  const leaderPassed = totalPassed(leader, checkpointCount);
  const racerPassed = totalPassed(racer, checkpointCount);
  // Leader pace: steps per checkpoint over completed laps, else
  // over the current lap so far.
  let pace: number;
  if (leader.lapTimesSteps.length > 0) {
    pace = leader.lapTimesSteps.reduce((a, b) => a + b, 0) / (leader.lapTimesSteps.length * checkpointCount);
  } else {
    const inLapPassed = leader.nextCheckpoint === 0 ? checkpointCount - 1 : leader.nextCheckpoint - 1;
    pace = inLapPassed > 0 ? Math.max(1, (nowStep - leader.lapStartStep) / inLapPassed) : 120;
  }
  // Continuous progress: checkpoints passed + estimated fraction
  // of the current segment (elapsed since the last crossing at
  // leader pace). Exact at crossings, approximate between them.
  const frac = (r: RacerState): number => (r.finished ? 0 : Math.min(1, Math.max(0, (nowStep - r.lastCheckpointStep) / pace)));
  const gap = ((leaderPassed + frac(leader)) - (racerPassed + frac(racer))) * pace;
  return Math.max(0, Math.round(gap));
}

export function buildRacingView(
  race: RaceState,
  vehicles: Record<string, RacingVehicleView>,
  humanRacerId: string,
  opts?: RacingViewOptions,
): RacingView {
  const nowStep = opts?.nowStep ?? race.step;
  const ordered = liveOrder(race.racers);
  const leader = ordered[0]!;
  const human = race.racers.find((r) => r.racerId === humanRacerId) ?? leader;
  const n = race.checkpointIds.length;
  const standings: RacingStanding[] = ordered.map((r, i) => ({
    racerId: r.racerId,
    displayName: opts?.displayNames?.[r.racerId] ?? r.racerId,
    position: i + 1,
    lap: Math.min(r.lap, race.lapsRequired),
    finished: r.finished,
    isAi: r.isAi,
    gapSteps: gapEstimate(leader, r, n, nowStep),
  }));
  const position = standings.find((s) => s.racerId === human.racerId)?.position ?? 1;
  const nextCheckpointId = human.finished ? null : (race.checkpointIds[human.nextCheckpoint] ?? null);
  const hint = nextCheckpointId
    ? checkpointHint(vehicles[human.racerId], opts?.checkpointPositions?.[nextCheckpointId])
    : { bearingDeg: null, distanceM: null };
  return {
    speedKmh: vehicles[human.racerId]?.speedKmh ?? 0,
    lap: Math.min(human.lap, race.lapsRequired),
    lapsRequired: race.lapsRequired,
    position,
    totalRacers: race.racers.length,
    lapTimeSteps: human.finished ? 0 : Math.max(0, nowStep - human.lapStartStep),
    lastLapSteps: human.lapTimesSteps.length > 0 ? human.lapTimesSteps[human.lapTimesSteps.length - 1]! : null,
    bestLapSteps: human.bestLapSteps,
    lapTimesSteps: [...human.lapTimesSteps],
    countdownLeft: opts?.countdownLeft ?? race.countdownLeft,
    phase: race.phase,
    nextCheckpointId,
    nextCheckpointBearingDeg: hint.bearingDeg,
    nextCheckpointDistanceM: hint.distanceM,
    raceStep: nowStep,
    stepsPerSecond: opts?.stepsPerSecond ?? 60,
    humanRacerId: human.racerId,
    displayNames: { ...(opts?.displayNames ?? {}) },
    standings,
    ...(race.results ? { results: race.results } : {}),
  };
}
