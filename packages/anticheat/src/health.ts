// G13 health self-check: invalid rules or a stalled detector report
// DEGRADED — never HEALTHY (AC-10). Competitive mode fails closed.
import { validateRuleSet, type RuleSet } from './rules.js';

export type HealthState = 'HEALTHY' | 'DEGRADED' | 'DISABLED';

export interface HealthStatus {
  state: HealthState;
  errors: string[];
  competitiveAllowed: boolean;
  ruleSetVersion: string | null;
}

const HEARTBEAT_STALE_MS = 5000;

export class AntiCheatHealth {
  private ruleSet: RuleSet | null = null;
  private errors: string[] = [];
  private lastHeartbeatMs: number | null = null;
  private startedAtMs: number;

  constructor(rawRules: unknown, private now: () => number = () => Date.now()) {
    this.startedAtMs = this.now();
    this.setRules(rawRules);
  }

  setRules(raw: unknown): void {
    const v = validateRuleSet(raw);
    if (v.ok && v.ruleSet) {
      this.ruleSet = v.ruleSet;
      this.errors = [];
    } else {
      this.ruleSet = null;
      this.errors = v.errors;
    }
  }

  heartbeat(): void { this.lastHeartbeatMs = this.now(); }

  get rules(): RuleSet | null { return this.ruleSet; }

  status(): HealthStatus {
    const errors = [...this.errors];
    if (this.ruleSet === null) {
      return { state: 'DEGRADED', errors, competitiveAllowed: false, ruleSetVersion: null };
    }
    const ref = this.lastHeartbeatMs ?? this.startedAtMs;
    if (this.now() - ref > HEARTBEAT_STALE_MS) {
      errors.push('detector:heartbeat-stale');
      return { state: 'DEGRADED', errors, competitiveAllowed: false, ruleSetVersion: this.ruleSet.version };
    }
    return { state: 'HEALTHY', errors: [], competitiveAllowed: true, ruleSetVersion: this.ruleSet.version };
  }
}
