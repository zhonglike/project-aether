// G5 racing AI driver (2.3.0 U3). Information isolation mirrors
// the G4 cards AI: the driver's ONLY inputs are its own vehicle
// state (position/heading/velocity), its own race progress, and
// the public track definition (checkpoint list). It never reads
// other racers' physics or core internals — the runtime builds an
// AiView per racer per step and the driver is structurally unable
// to see more.
//
// Algorithm: pure pursuit on a waypoint polyline interpolated
// from the track checkpoints (closed loop, ~9 m spacing). The
// pursuit target sits at a speed-scaled lookahead arc distance
// ahead of the car's closest point on the polyline. Corner speed
// comes from precomputed per-waypoint turn angles scanned over a
// braking lookahead; overspeed brakes, underspeed throttles.
// Stuck recovery: sustained near-zero speed (or no arc progress)
// triggers a timed reverse-out maneuver (a raycast vehicle cannot
// turn in place, so a nose-on-wall U-turn needs reverse steering).
//
// Determinism: fixed skill + seed => identical input sequence for
// identical views. The seed drives a mulberry32 RNG (same step
// function as cards' cardsRngNext) producing a small lateral
// target offset re-rolled every 25 steps; amplitude grows as skill
// drops. All driver state is serializable via snapshot()/restore().
import type { TrackDef, Vec3Like } from '@aether/engine-core';

/** Structurally identical to @aether/physics DriverInput (kept
 *  local so this package stays free of the Rapier dependency). */
export interface RacingDriverInput {
  /** -1 (full left) .. 1 (full right). */
  steer: number;
  /** -1 (full reverse) .. 1 (full throttle). */
  throttle: number;
  /** 0 .. 1. */
  brake: number;
}

export const ZERO_DRIVER_INPUT: RacingDriverInput = { steer: 0, throttle: 0, brake: 0 };

/**
 * Everything one AI racer may legitimately see. Built by the
 * runtime from the racer's own vehicle state + its own core
 * progress + the public track. No other racer's data is present.
 */
export interface AiView {
  /** Own vehicle position (metres). */
  position: Vec3Like;
  /** Own heading in degrees: 0 = +Z, +90 = +X (physics convention). */
  headingDeg: number;
  /** Own linear velocity (m/s). */
  velocity: Vec3Like;
  /** Own next checkpoint index into the track checkpoint list. */
  nextCheckpointIndex: number;
  /** Own current lap (1-based). */
  lap: number;
  /** Own finished flag. */
  finished: boolean;
  /** Race step (steps since the green light). */
  step: number;
}

export interface AiDriverOptions {
  /** 0..1 driving skill (default 0.8): scales target speeds,
   *  steering sharpness/smoothing, and noise amplitude. */
  skill?: number;
  /** uint32 seed for the deterministic micro-perturbation RNG. */
  seed?: number;
}

export interface AiDriverState {
  rngState: number;
  segIdx: number;
  stuckSteps: number;
  reverseLeft: number;
  steer: number;
  noiseOffset: number;
  noiseCountdown: number;
  stepCount: number;
  arcSamples: number[];
  /** Consecutive stuck episodes without healthy progress (0..3). */
  stuckEscalation: number;
  /** Arc position when the current reverse maneuver started. */
  reverseStartArc: number;
}

export type AiDriver = ((view: AiView) => RacingDriverInput) & {
  snapshot(): AiDriverState;
  restore(state: AiDriverState): void;
  readonly skill: number;
  readonly seed: number;
};

const DEG = Math.PI / 180;

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function wrapDeg(d: number): number {
  return ((d + 540) % 360) - 180;
}

/** mulberry32 step (identical recurrence to cards' cardsRngNext). */
function rngNext(state: number): { state: number; value: number } {
  const s = (state + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { state: s, value: ((t ^ (t >>> 14)) >>> 0) / 4294967296 };
}

interface Waypoint {
  x: number;
  z: number;
  /** Cumulative arc length at this waypoint. */
  arc: number;
  /** Corner speed limit (m/s) from the local turn angle. */
  cornerSpeed: number;
}

function buildWaypoints(track: TrackDef): { points: Waypoint[]; totalLength: number } {
  const cps = track.checkpoints;
  const raw: { x: number; z: number }[] = [];
  for (let i = 0; i < cps.length; i++) {
    const a = cps[i]!.position;
    const b = cps[(i + 1) % cps.length]!.position;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const k = Math.max(1, Math.round(len / 9));
    for (let j = 0; j < k; j++) {
      raw.push({ x: a.x + ((b.x - a.x) * j) / k, z: a.z + ((b.z - a.z) * j) / k });
    }
  }
  const m = raw.length;
  const points: Waypoint[] = [];
  let arc = 0;
  for (let i = 0; i < m; i++) {
    const p = raw[i]!;
    if (i > 0) arc += Math.hypot(p.x - raw[i - 1]!.x, p.z - raw[i - 1]!.z);
    points.push({ x: p.x, z: p.z, arc, cornerSpeed: 30 });
  }
  const totalLength = arc + Math.hypot(raw[0]!.x - raw[m - 1]!.x, raw[0]!.z - raw[m - 1]!.z);
  // Turn angle at each waypoint from the polyline directions a few
  // points either side (smoothed so one vertex spreads its braking
  // zone over its neighbours instead of a single spike).
  for (let i = 0; i < m; i++) {
    const prev = raw[(i - 2 + m) % m]!;
    const cur = raw[i]!;
    const next = raw[(i + 2) % m]!;
    const a1 = Math.atan2(cur.x - prev.x, cur.z - prev.z);
    const a2 = Math.atan2(next.x - cur.x, next.z - cur.z);
    const turnDeg = Math.abs(wrapDeg((a2 - a1) / DEG));
    points[i]!.cornerSpeed = clamp(36 - turnDeg * 0.27, 7, 30);
  }
  return { points, totalLength };
}

export function createAiDriver(track: TrackDef, opts?: AiDriverOptions): AiDriver {
  const skill = clamp(opts?.skill ?? 0.8, 0, 1);
  const seed = (opts?.seed ?? 1) >>> 0;
  const { points, totalLength } = buildWaypoints(track);
  const m = points.length;
  const speedFactor = 0.72 + 0.33 * skill;
  const maxSpeed = 27 * (0.68 + 0.42 * skill);
  const steerDivisor = 34 - 10 * skill;
  const steerRate = 0.25 + 0.35 * skill;
  const noiseAmp = 0.2 + (1 - skill) * 1.6;

  const state: AiDriverState = {
    rngState: seed,
    segIdx: 0,
    stuckSteps: 0,
    reverseLeft: 0,
    steer: 0,
    noiseOffset: 0,
    noiseCountdown: 0,
    stepCount: 0,
    arcSamples: [],
    stuckEscalation: 0,
    reverseStartArc: 0,
  };

  function pointAtArc(arcPos: number): { x: number; z: number; idx: number } {
    const a = ((arcPos % totalLength) + totalLength) % totalLength;
    // Binary search the waypoint at or before arc a.
    let lo = 0;
    let hi = m - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (points[mid]!.arc <= a) lo = mid; else hi = mid - 1;
    }
    const p0 = points[lo]!;
    const p1 = points[(lo + 1) % m]!;
    const segLen = (lo + 1 < m ? p1.arc : totalLength) - p0.arc || 1;
    const t = clamp((a - p0.arc) / segLen, 0, 1);
    return { x: p0.x + (p1.x - p0.x) * t, z: p0.z + (p1.z - p0.z) * t, idx: lo };
  }

  function closestOnPolyline(px: number, pz: number): { arc: number; dist: number; seg: number } {
    const search = (from: number, count: number) => {
      let best = { arc: 0, dist: Number.POSITIVE_INFINITY, seg: 0 };
      for (let s = 0; s < count; s++) {
        const i = (((from + s) % m) + m) % m;
        const p0 = points[i]!;
        const p1 = points[(i + 1) % m]!;
        const dx = p1.x - p0.x;
        const dz = p1.z - p0.z;
        const segLen2 = dx * dx + dz * dz || 1;
        const t = clamp(((px - p0.x) * dx + (pz - p0.z) * dz) / segLen2, 0, 1);
        const cx = p0.x + dx * t;
        const cz = p0.z + dz * t;
        const dist = Math.hypot(px - cx, pz - cz);
        if (dist < best.dist) {
          const segLen = Math.sqrt(segLen2);
          best = { arc: p0.arc + segLen * t, dist, seg: i };
        }
      }
      return best;
    };
    // Windowed search around the last segment (progress is
    // monotonic); fall back to a full search after teleports
    // (respawn) or large excursions.
    let best = search(state.segIdx - 3, 16);
    if (best.dist > 25) best = search(0, m);
    return best;
  }

  const driver = ((view: AiView): RacingDriverInput => {
    if (view.finished) return { ...ZERO_DRIVER_INPUT };
    state.stepCount++;
    const px = view.position.x;
    const pz = view.position.z;
    const headingRad = view.headingDeg * DEG;
    const fx = Math.sin(headingRad);
    const fz = Math.cos(headingRad);
    const forwardSpeed = view.velocity.x * fx + view.velocity.z * fz;
    const speed = Math.abs(forwardSpeed);

    const closest = closestOnPolyline(px, pz);
    state.segIdx = closest.seg;
    const arcPos = closest.arc;

    // Deterministic lateral micro-perturbation of the target.
    if (state.noiseCountdown <= 0) {
      const r = rngNext(state.rngState);
      state.rngState = r.state;
      state.noiseOffset = (r.value * 2 - 1) * noiseAmp;
      state.noiseCountdown = 25;
    }
    state.noiseCountdown--;

    // Pure-pursuit target at a speed-scaled lookahead.
    const lookahead = clamp(5 + speed * 0.5, 6, 30) * (0.85 + 0.3 * skill);
    const target = pointAtArc(arcPos + lookahead);
    const tp0 = points[target.idx]!;
    const tp1 = points[(target.idx + 1) % m]!;
    const tdx = tp1.x - tp0.x;
    const tdz = tp1.z - tp0.z;
    const tLen = Math.hypot(tdx, tdz) || 1;
    const tx = target.x + (-tdz / tLen) * state.noiseOffset;
    const tz = target.z + (tdx / tLen) * state.noiseOffset;
    const desired = Math.atan2(tx - px, tz - pz) / DEG;
    const diff = wrapDeg(desired - view.headingDeg);

    // Stuck detection: sustained near-zero speed, or no arc
    // progress over a ~3 s window (sliding along a wall).
    // Recovery escalates: each failed episode lengthens the
    // reverse and steers the reverse toward the closest point on
    // the racing line (frees nose-on-wall corner wedges where
    // reversing along the pursuit heading just re-pins the car).
    // Healthy arc progress resets the escalation.
    const arcAdvance = (from: number, to: number): number => {
      const d = to - from;
      return ((d % totalLength) + totalLength * 1.5) % totalLength - totalLength / 2;
    };
    if (state.stepCount % 30 === 0) {
      state.arcSamples.push(arcPos);
      if (state.arcSamples.length > 6) state.arcSamples.shift();
      if (state.arcSamples.length === 6 && arcAdvance(state.arcSamples[0]!, arcPos) > 25) {
        state.stuckEscalation = 0;
      }
    }
    if (state.reverseLeft > 0) {
      state.reverseLeft--;
      // Reverse toward the racing line when far from it; toward
      // the pursuit target when close.
      const linePoint = pointAtArc(arcPos);
      const useLine = closest.dist > 3;
      const revTarget = useLine ? linePoint : { x: tx, z: tz };
      const revDiff = wrapDeg(Math.atan2(revTarget.x - px, revTarget.z - pz) / DEG - view.headingDeg);
      const revSteer = clamp(revDiff / steerDivisor, -1, 1);
      state.steer = revSteer;
      if (state.reverseLeft === 0) {
        // Episode over: if the maneuver gained no arc progress,
        // escalate the next one.
        if (arcAdvance(state.reverseStartArc, arcPos) < 4) {
          state.stuckEscalation = Math.min(3, state.stuckEscalation + 1);
        }
        state.arcSamples = [];
      }
      return { steer: revSteer, throttle: -0.9, brake: 0 };
    }
    let arcStuck = false;
    if (state.arcSamples.length === 6) {
      arcStuck = arcAdvance(state.arcSamples[0]!, arcPos) < 3;
    }
    if (speed < 0.6) state.stuckSteps++; else state.stuckSteps = 0;
    const stuckLimit = Math.abs(diff) > 110 ? 30 : 65;
    if (state.stuckSteps > stuckLimit || arcStuck) {
      state.stuckSteps = 0;
      state.reverseStartArc = arcPos;
      state.reverseLeft = 42 + state.stuckEscalation * 36;
      const revSteer = clamp(diff / steerDivisor, -1, 1);
      state.steer = revSteer;
      return { steer: revSteer, throttle: -0.9, brake: 0 };
    }

    // Corner speed: distance-aware braking curve. A waypoint at
    // distance d with corner limit L allows sqrt(L^2 + 2*a*d)
    // now (a = assumed braking decel), so the car runs the
    // straight fast and brakes along the curve into the corner.
    // Heading error also caps speed (a car pointing away from its
    // target must slow down to turn).
    const brakeDecel = 6.5;
    const brakeLookahead = 10 + (speed * speed) / (2 * brakeDecel);
    let vTarget = maxSpeed;
    const scan = pointAtArc(arcPos);
    for (let s = 0; s < m; s++) {
      const i = (scan.idx + s) % m;
      const p = points[i]!;
      let ahead = p.arc - arcPos;
      ahead = ((ahead % totalLength) + totalLength) % totalLength;
      if (ahead > brakeLookahead && s > 2) break;
      const limit = p.cornerSpeed * speedFactor;
      const allowed = Math.sqrt(limit * limit + 2 * brakeDecel * ahead);
      if (allowed < vTarget) vTarget = allowed;
    }
    if (Math.abs(diff) > 55) vTarget = Math.min(vTarget, 6.5);
    else if (Math.abs(diff) > 30) vTarget = Math.min(vTarget, 12);

    const steerRaw = clamp(-diff / steerDivisor, -1, 1);
    state.steer += clamp(steerRaw - state.steer, -steerRate, steerRate);

    let throttle = 0;
    let brake = 0;
    if (forwardSpeed < vTarget - 0.4) {
      throttle = forwardSpeed < vTarget - 2 ? 1 : clamp((vTarget - forwardSpeed) / 2, 0.3, 1);
    } else if (forwardSpeed > vTarget + 2.2) {
      brake = 0.85;
    } else if (forwardSpeed > vTarget + 0.4) {
      brake = 0.25;
    } else {
      throttle = 0.15;
    }
    return { steer: state.steer, throttle, brake };
  }) as AiDriver;

  driver.snapshot = (): AiDriverState => structuredClone(state);
  driver.restore = (s: AiDriverState): void => {
    state.rngState = s.rngState >>> 0;
    state.segIdx = s.segIdx;
    state.stuckSteps = s.stuckSteps;
    state.reverseLeft = s.reverseLeft;
    state.steer = s.steer;
    state.noiseOffset = s.noiseOffset;
    state.noiseCountdown = s.noiseCountdown;
    state.stepCount = s.stepCount;
    state.arcSamples = [...s.arcSamples];
    state.stuckEscalation = s.stuckEscalation ?? 0;
    state.reverseStartArc = s.reverseStartArc ?? 0;
  };
  Object.defineProperty(driver, 'skill', { value: skill });
  Object.defineProperty(driver, 'seed', { value: seed });
  return driver;
}
