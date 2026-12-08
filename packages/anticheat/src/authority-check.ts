// G13-Core server-authoritative recomputation. Client values are claims;
// the server recomputes reachability, hits and damage from its own state.
import type { RuleSet } from './rules.js';

export interface Vec3 { x: number; y: number; z: number }

export type CheckVerdict =
  | { verdict: 'accept'; applied: Vec3 }
  | { verdict: 'flag'; code: string; detail: string; applied: Vec3 }
  | { verdict: 'reject'; code: string; detail: string };

function dist(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Validate a movement claim against the previous authoritative position.
 * Deterministic violations (speed/teleport/accel) are rejected; the
 * authoritative position only ever moves by the server-clamped amount.
 */
export function validateMovement(
  prevPos: Vec3,
  prevSpeed: number,
  claimPos: Vec3,
  dtMs: number,
  rules: RuleSet,
): CheckVerdict {
  const dt = Math.max(dtMs, 1) / 1000;
  const d = dist(prevPos, claimPos);
  const allowed = rules.movement.maxSpeed * dt + rules.movement.teleportTolerance;
  if (d > allowed * 2) {
    return { verdict: 'reject', code: 'AC_TELEPORT', detail: `dist=${d.toFixed(2)} allowed=${allowed.toFixed(2)}` };
  }
  if (d > allowed) {
    return { verdict: 'reject', code: 'AC_SPEED', detail: `dist=${d.toFixed(2)} allowed=${allowed.toFixed(2)}` };
  }
  const impliedSpeed = d / dt;
  const accel = Math.abs(impliedSpeed - prevSpeed) / dt;
  if (accel > rules.movement.maxAccel * 2) {
    return { verdict: 'reject', code: 'AC_ACCEL', detail: `accel=${accel.toFixed(1)} max=${rules.movement.maxAccel}` };
  }
  if (d > allowed * rules.movement.borderlineRatio && d > rules.movement.teleportTolerance) {
    return { verdict: 'flag', code: 'AC_BORDERLINE_SPEED', detail: `ratio=${(d / allowed).toFixed(3)}`, applied: claimPos };
  }
  return { verdict: 'accept', applied: claimPos };
}

export interface HistoryFrame { atMs: number; positions: Record<string, Vec3> }

/** Bounded server position history for lag-compensation rewind. */
export class PositionHistory {
  private frames: HistoryFrame[] = [];
  constructor(private capacity = 128) {}
  push(atMs: number, positions: Record<string, Vec3>): void {
    this.frames.push({ atMs, positions: { ...positions } });
    if (this.frames.length > this.capacity) this.frames.splice(0, this.frames.length - this.capacity);
  }
  /** Latest frame at or before atMs; null when history does not reach that far. */
  at(atMs: number): HistoryFrame | null {
    let best: HistoryFrame | null = null;
    for (const f of this.frames) {
      if (f.atMs <= atMs && (best === null || f.atMs > best.atMs)) best = f;
    }
    return best;
  }
  get size(): number { return this.frames.length; }
  /** Deep-enough copy for evidence replay payloads. */
  snapshot(): HistoryFrame[] { return this.frames.map((f) => ({ atMs: f.atMs, positions: { ...f.positions } })); }
}

export interface ShotClaim {
  shooterId: string;
  targetId: string;
  weaponId: string;
  /** Client-aimed point in world space. */
  aimPoint: Vec3;
  clientTimeMs: number;
  claimedHit: boolean;
  claimedDamage?: number;
}

export type ShotVerdict =
  | { verdict: 'accept'; damage: number; rewoundToMs: number }
  | { verdict: 'flag'; code: string; detail: string; damage: number; rewoundToMs: number }
  | { verdict: 'reject'; code: string; detail: string };

/**
 * Recompute a shot server-side: fire-rate gate, bounded rewind to the
 * client's timestamp, geometric hit test against the rewound target
 * position, damage from the server table only.
 */
export function validateShot(
  claim: ShotClaim,
  serverNowMs: number,
  lastShotAtMs: number | null,
  history: PositionHistory,
  rules: RuleSet,
): ShotVerdict {
  if (lastShotAtMs !== null && serverNowMs - lastShotAtMs < rules.fire.minShotIntervalMs) {
    return { verdict: 'reject', code: 'AC_FIRE_RATE', detail: `interval=${serverNowMs - lastShotAtMs}ms min=${rules.fire.minShotIntervalMs}ms` };
  }
  const lag = serverNowMs - claim.clientTimeMs;
  if (lag < 0 || lag > rules.fire.maxRewindMs) {
    return { verdict: 'reject', code: 'AC_REWIND', detail: `lag=${lag}ms max=${rules.fire.maxRewindMs}ms` };
  }
  const frame = history.at(claim.clientTimeMs);
  if (frame === null) {
    return { verdict: 'reject', code: 'AC_REWIND', detail: 'no-history' };
  }
  const targetPos = frame.positions[claim.targetId];
  if (targetPos === undefined) {
    return { verdict: 'reject', code: 'AC_REWIND', detail: 'target-not-in-history' };
  }
  const damage = rules.fire.damageTable[claim.weaponId];
  if (damage === undefined) {
    return { verdict: 'reject', code: 'AC_UNKNOWN_WEAPON', detail: claim.weaponId };
  }
  const miss = dist(claim.aimPoint, targetPos);
  const hit = miss <= rules.fire.hitRadius;
  if (!hit) {
    if (claim.claimedHit) {
      return { verdict: 'reject', code: 'AC_FORGED_HIT', detail: `miss=${miss.toFixed(2)} radius=${rules.fire.hitRadius}` };
    }
    return { verdict: 'reject', code: 'AC_HIT_MISS', detail: `miss=${miss.toFixed(2)}` };
  }
  if (claim.claimedDamage !== undefined && claim.claimedDamage !== damage) {
    return { verdict: 'flag', code: 'AC_DAMAGE_CLAIM', detail: `claimed=${claim.claimedDamage} server=${damage}`, damage, rewoundToMs: frame.atMs };
  }
  return { verdict: 'accept', damage, rewoundToMs: frame.atMs };
}

/** Deterministic server-side spread in [-1,1]; client spread input is never consulted (AC-24). */
export function serverSpread(seed: number, shotIndex: number): number {
  let a = (seed ^ Math.imul(shotIndex + 1, 0x9e3779b9)) >>> 0;
  a = Math.imul(a ^ (a >>> 15), 0x2c1b3c6d) >>> 0;
  a = Math.imul(a ^ (a >>> 12), 0x297a2d39) >>> 0;
  a = (a ^ (a >>> 15)) >>> 0;
  return (a / 0xffffffff) * 2 - 1;
}
