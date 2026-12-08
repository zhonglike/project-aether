// G13-Detection: explainable, reproducible anomaly statistics.
// Detection only produces findings; punishment lives in disposition.ts.
import type { RuleSet } from './rules.js';

export type SignalClass = 'deterministic' | 'aim' | 'hitrate' | 'movement' | 'integrity' | 'honeypot';

export interface Finding {
  signalClass: SignalClass;
  metric: string;
  value: number;
  threshold: number;
  severity: 'observe' | 'warn' | 'strong';
  detail: string;
}

interface PlayerStats {
  deterministicCount: number;
  integrityCount: number;
  honeypotCount: number;
  borderlineMoves: number;
  moves: number;
  shots: number;
  hits: number;
  snapHits: number;
  aimVelocities: number[];
  lastAim: { atMs: number; angleDeg: number } | null;
  pendingSnapAtMs: number | null;
}

function freshStats(): PlayerStats {
  return {
    deterministicCount: 0, integrityCount: 0, honeypotCount: 0,
    borderlineMoves: 0, moves: 0, shots: 0, hits: 0, snapHits: 0,
    aimVelocities: [], lastAim: null, pendingSnapAtMs: null,
  };
}

const WEIGHTS: Record<SignalClass, number> = {
  deterministic: 40, aim: 25, hitrate: 15, movement: 10, integrity: 20, honeypot: 5,
};

export class DetectionTracker {
  private players = new Map<string, PlayerStats>();
  constructor(private rules: RuleSet) {}

  private stats(playerId: string): PlayerStats {
    let s = this.players.get(playerId);
    if (s === undefined) { s = freshStats(); this.players.set(playerId, s); }
    return s;
  }

  recordDeterministic(playerId: string): void { this.stats(playerId).deterministicCount += 1; }
  recordIntegrity(playerId: string): void { this.stats(playerId).integrityCount += 1; }
  recordHoneypot(playerId: string): void { this.stats(playerId).honeypotCount += 1; }
  recordMove(playerId: string, borderline: boolean): void {
    const s = this.stats(playerId);
    s.moves += 1;
    if (borderline) s.borderlineMoves += 1;
  }

  /** Record an aim sample (absolute yaw degrees). Computes angular velocity + snap arming. */
  recordAim(playerId: string, atMs: number, angleDeg: number): void {
    const s = this.stats(playerId);
    if (s.lastAim !== null) {
      const dtMs = Math.max(1, atMs - s.lastAim.atMs);
      let delta = Math.abs(angleDeg - s.lastAim.angleDeg) % 360;
      if (delta > 180) delta = 360 - delta;
      s.aimVelocities.push((delta / dtMs) * 1000);
      if (s.aimVelocities.length > 512) s.aimVelocities.splice(0, s.aimVelocities.length - 512);
      if (delta >= this.rules.aim.snapAngleDeg && dtMs <= this.rules.aim.snapWindowMs) {
        s.pendingSnapAtMs = atMs;
      }
    }
    s.lastAim = { atMs, angleDeg };
  }

  recordShot(playerId: string, atMs: number, hit: boolean): void {
    const s = this.stats(playerId);
    s.shots += 1;
    if (hit) {
      s.hits += 1;
      if (s.pendingSnapAtMs !== null && atMs - s.pendingSnapAtMs <= this.rules.aim.snapWindowMs) {
        s.snapHits += 1;
      }
    }
    s.pendingSnapAtMs = null;
  }

  evaluate(playerId: string): Finding[] {
    const s = this.stats(playerId);
    const out: Finding[] = [];
    if (s.deterministicCount > 0) {
      out.push({ signalClass: 'deterministic', metric: 'deterministicViolations', value: s.deterministicCount, threshold: 1, severity: s.deterministicCount >= this.rules.disposition.deterministicKickAt ? 'strong' : 'warn', detail: `count=${s.deterministicCount}` });
    }
    if (s.integrityCount >= 3) {
      out.push({ signalClass: 'integrity', metric: 'integrityViolations', value: s.integrityCount, threshold: 3, severity: 'warn', detail: `count=${s.integrityCount}` });
    }
    if (s.moves >= 20 && s.borderlineMoves / s.moves > 0.5) {
      out.push({ signalClass: 'movement', metric: 'borderlineMoveRatio', value: s.borderlineMoves / s.moves, threshold: 0.5, severity: 'observe', detail: `${s.borderlineMoves}/${s.moves}` });
    }
    if (s.snapHits >= 3) {
      out.push({ signalClass: 'aim', metric: 'snapHits', value: s.snapHits, threshold: 3, severity: s.snapHits >= 6 ? 'strong' : 'warn', detail: `snapHits=${s.snapHits}` });
    }
    if (s.aimVelocities.length >= this.rules.aim.minAimSamples) {
      const sorted = [...s.aimVelocities].sort((a, b) => a - b);
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
      if (p95 > this.rules.aim.angularVelocityP95DegPerSec) {
        out.push({ signalClass: 'aim', metric: 'aimAngularVelocityP95', value: Math.round(p95), threshold: this.rules.aim.angularVelocityP95DegPerSec, severity: 'warn', detail: `p95=${Math.round(p95)}deg/s` });
      }
    }
    if (s.shots >= this.rules.hitRate.minSamples) {
      const p = s.hits / s.shots;
      const b = this.rules.hitRate.baseline;
      const z = (p - b) / Math.sqrt((b * (1 - b)) / s.shots);
      if (z > this.rules.hitRate.zThreshold) {
        out.push({ signalClass: 'hitrate', metric: 'hitRateZ', value: Math.round(z * 100) / 100, threshold: this.rules.hitRate.zThreshold, severity: 'observe', detail: `rate=${p.toFixed(3)} n=${s.shots} z=${z.toFixed(2)}` });
      }
    }
    if (s.honeypotCount > 0) {
      out.push({ signalClass: 'honeypot', metric: 'honeypotTriggers', value: s.honeypotCount, threshold: 1, severity: 'observe', detail: 'auxiliary-only' });
    }
    return out;
  }

  /** Weighted risk; classes list supports the multi-class ban gate. */
  riskScore(playerId: string): { score: number; classes: SignalClass[]; findings: Finding[] } {
    const findings = this.evaluate(playerId);
    const classes = [...new Set(findings.map((f) => f.signalClass))];
    let score = 0;
    for (const f of findings) {
      const mult = f.severity === 'strong' ? 1.6 : f.severity === 'warn' ? 1 : 0.5;
      score += WEIGHTS[f.signalClass] * mult;
    }
    return { score: Math.round(score), classes, findings };
  }

  deterministicCount(playerId: string): number { return this.stats(playerId).deterministicCount; }
}
