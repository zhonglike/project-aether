// G13 anti-cheat rule sets: data-driven, versioned, fingerprinted.
// Every evidence record binds ruleSetVersion + ruleSetHash (AC-13).
import { sha256Hex } from '@aether/engine-core';

export interface RuleSet {
  version: string;
  movement: {
    /** Max authoritative speed, units/sec. */
    maxSpeed: number;
    /** Max authoritative acceleration, units/sec^2. */
    maxAccel: number;
    /** Absolute distance slack added to the reachable radius (units). */
    teleportTolerance: number;
    /** Fraction of the reachable radius above which a move is flagged borderline (0..1). */
    borderlineRatio: number;
  };
  fire: {
    minShotIntervalMs: number;
    /** Bounded lag-compensation rewind window. */
    maxRewindMs: number;
    /** Server-side hit radius around the rewound target position. */
    hitRadius: number;
    /** Server-derived damage per weapon id. Client damage claims are never used. */
    damageTable: Record<string, number>;
  };
  input: {
    maxReorder: number;
    maxClockSkewMs: number;
    maxIntentsPerSec: number;
    maxBytesPerSec: number;
  };
  aim: {
    snapAngleDeg: number;
    snapWindowMs: number;
    angularVelocityP95DegPerSec: number;
    minAimSamples: number;
  };
  hitRate: {
    minSamples: number;
    zThreshold: number;
    /** Population baseline hit rate (0..1). */
    baseline: number;
  };
  disposition: {
    deterministicKickAt: number;
    deterministicBanAt: number;
    riskWarnAt: number;
    riskKickAt: number;
    riskBanReviewAt: number;
  };
  honeypot: { enabled: boolean };
}

export const DEFAULT_RULESET: RuleSet = {
  version: 'g13-rules-1.0.0',
  movement: { maxSpeed: 12, maxAccel: 60, teleportTolerance: 0.5, borderlineRatio: 0.92 },
  fire: { minShotIntervalMs: 120, maxRewindMs: 250, hitRadius: 0.9, damageTable: { rifle: 34, pistol: 18, smg: 12 } },
  input: { maxReorder: 8, maxClockSkewMs: 2000, maxIntentsPerSec: 60, maxBytesPerSec: 262144 },
  aim: { snapAngleDeg: 25, snapWindowMs: 120, angularVelocityP95DegPerSec: 720, minAimSamples: 20 },
  hitRate: { minSamples: 30, zThreshold: 3.5, baseline: 0.35 },
  disposition: { deterministicKickAt: 3, deterministicBanAt: 6, riskWarnAt: 30, riskKickAt: 60, riskBanReviewAt: 90 },
  honeypot: { enabled: true },
};

/** Canonical JSON with sorted object keys (stable across runtimes). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function ruleSetHash(rs: RuleSet): string {
  return sha256Hex(canonicalJson(rs));
}

function isPos(n: unknown): n is number { return typeof n === 'number' && Number.isFinite(n) && n > 0; }
function isNonNeg(n: unknown): n is number { return typeof n === 'number' && Number.isFinite(n) && n >= 0; }

/** Structural + domain validation. Any failure => DEGRADED health, never silently healthy. */
export function validateRuleSet(raw: unknown): { ok: boolean; errors: string[]; ruleSet?: RuleSet } {
  const errors: string[] = [];
  if (raw === null || typeof raw !== 'object') return { ok: false, errors: ['ruleset:not-object'] };
  const rs = raw as Partial<RuleSet>;
  if (typeof rs.version !== 'string' || rs.version.length === 0) errors.push('version:missing');
  const m = rs.movement;
  if (!m || !isPos(m.maxSpeed)) errors.push('movement.maxSpeed');
  if (!m || !isPos(m.maxAccel)) errors.push('movement.maxAccel');
  if (!m || !isNonNeg(m.teleportTolerance)) errors.push('movement.teleportTolerance');
  if (!m || typeof m.borderlineRatio !== 'number' || !(m.borderlineRatio > 0 && m.borderlineRatio <= 1)) errors.push('movement.borderlineRatio');
  const f = rs.fire;
  if (!f || !isPos(f.minShotIntervalMs)) errors.push('fire.minShotIntervalMs');
  if (!f || !isNonNeg(f.maxRewindMs) || (f.maxRewindMs as number) > 1000) errors.push('fire.maxRewindMs');
  if (!f || !isPos(f.hitRadius)) errors.push('fire.hitRadius');
  if (!f || f.damageTable === null || typeof f.damageTable !== 'object' || Object.keys(f.damageTable).length === 0) errors.push('fire.damageTable');
  else for (const [k, v] of Object.entries(f.damageTable)) if (!isPos(v)) errors.push(`fire.damageTable.${k}`);
  const i = rs.input;
  if (!i || !isNonNeg(i.maxReorder)) errors.push('input.maxReorder');
  if (!i || !isPos(i.maxClockSkewMs)) errors.push('input.maxClockSkewMs');
  if (!i || !isPos(i.maxIntentsPerSec)) errors.push('input.maxIntentsPerSec');
  if (!i || !isPos(i.maxBytesPerSec)) errors.push('input.maxBytesPerSec');
  const a = rs.aim;
  if (!a || !isPos(a.snapAngleDeg)) errors.push('aim.snapAngleDeg');
  if (!a || !isPos(a.snapWindowMs)) errors.push('aim.snapWindowMs');
  if (!a || !isPos(a.angularVelocityP95DegPerSec)) errors.push('aim.angularVelocityP95DegPerSec');
  if (!a || !isPos(a.minAimSamples)) errors.push('aim.minAimSamples');
  const h = rs.hitRate;
  if (!h || !isPos(h.minSamples)) errors.push('hitRate.minSamples');
  if (!h || typeof h.zThreshold !== 'number' || !(h.zThreshold >= 2)) errors.push('hitRate.zThreshold');
  if (!h || typeof h.baseline !== 'number' || !(h.baseline > 0 && h.baseline < 1)) errors.push('hitRate.baseline');
  const d = rs.disposition;
  if (!d || !isPos(d.deterministicKickAt) || !isPos(d.deterministicBanAt) || d.deterministicBanAt <= d.deterministicKickAt) errors.push('disposition.deterministic');
  if (!d || !isPos(d.riskWarnAt) || !isPos(d.riskKickAt) || !isPos(d.riskBanReviewAt) || !(d.riskWarnAt < d.riskKickAt && d.riskKickAt < d.riskBanReviewAt)) errors.push('disposition.risk');
  if (!rs.honeypot || typeof rs.honeypot.enabled !== 'boolean') errors.push('honeypot.enabled');
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, errors: [], ruleSet: rs as RuleSet };
}

/**
 * Competitive match seed from server entropy (G13 scope per the
 * G4 core note: competitive seed generation is never
 * client-supplied and never a weak PRNG). Fails closed when no
 * cryptographic source exists — a competitive match must not
 * start on a predictable seed.
 */
export function generateCompetitiveSeed(): number {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint32Array) => Uint32Array } }).crypto;
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new Error('AC_SEED_ENTROPY_UNAVAILABLE: no cryptographic RNG for competitive seed');
  }
  const buf = new Uint32Array(1);
  c.getRandomValues(buf);
  return buf[0]! >>> 0;
}
