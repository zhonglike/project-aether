// G13-Core input integrity: replay / reorder / expiry / authorization / rate.
// Complements M34 session sequencing with anti-cheat verdicts + evidence hooks.
import type { RuleSet } from './rules.js';

export interface IntentInput {
  seq: number;
  idemKey: string;
  kind: string;
  role: string;
  clientTimeMs: number;
  serverNowMs: number;
  bytes: number;
}

export type IntegrityVerdict =
  | { verdict: 'accept'; readySeqs: number[] }
  | { verdict: 'duplicate'; originalSeq: number }
  | { verdict: 'buffered'; waitingFor: number }
  | { verdict: 'reject'; code: string; detail: string };

const MAX_IDEM_REMEMBERED = 1024;

export class InputIntegrityTracker {
  private expectedSeq = 1;
  private idemSeen = new Map<string, number>();
  private reorder = new Map<number, IntentInput>();
  private appliedSeqs = new Set<number>();
  private tokens: number;
  private byteTokens: number;
  private lastRefillMs: number | null = null;

  constructor(
    private rules: RuleSet,
    /** kind whitelist per role; roles absent here may send nothing. */
    private allowedKinds: Record<string, ReadonlySet<string>>,
  ) {
    this.tokens = rules.input.maxIntentsPerSec;
    this.byteTokens = rules.input.maxBytesPerSec;
  }

  private refill(nowMs: number): void {
    if (this.lastRefillMs === null) { this.lastRefillMs = nowMs; return; }
    const dt = Math.max(0, nowMs - this.lastRefillMs) / 1000;
    this.tokens = Math.min(this.rules.input.maxIntentsPerSec, this.tokens + dt * this.rules.input.maxIntentsPerSec);
    this.byteTokens = Math.min(this.rules.input.maxBytesPerSec, this.byteTokens + dt * this.rules.input.maxBytesPerSec);
    this.lastRefillMs = nowMs;
  }

  check(input: IntentInput): IntegrityVerdict {
    // Authorization first: unauthorized kinds never enter the pipeline.
    const allowed = this.allowedKinds[input.role];
    if (allowed === undefined || !allowed.has(input.kind)) {
      return { verdict: 'reject', code: 'AC_UNAUTHORIZED', detail: `role=${input.role} kind=${input.kind}` };
    }
    // Expiry: server clock is authoritative.
    const skew = Math.abs(input.serverNowMs - input.clientTimeMs);
    if (skew > this.rules.input.maxClockSkewMs) {
      return { verdict: 'reject', code: 'AC_EXPIRED', detail: `skew=${skew}ms max=${this.rules.input.maxClockSkewMs}ms` };
    }
    // Idempotent duplicate: same idemKey returns the original outcome slot.
    const dupSeq = this.idemSeen.get(input.idemKey);
    if (dupSeq !== undefined) return { verdict: 'duplicate', originalSeq: dupSeq };
    // Replay: old seq with a fresh idemKey is a forgery attempt.
    if (input.seq < this.expectedSeq || this.appliedSeqs.has(input.seq)) {
      return { verdict: 'reject', code: 'AC_REPLAY', detail: `seq=${input.seq} expected=${this.expectedSeq}` };
    }
    // Rate limiting (token buckets; reconnect does not reset because the
    // tracker is bound to the player identity by the engine).
    this.refill(input.serverNowMs);
    if (this.tokens < 1 || this.byteTokens < input.bytes) {
      return { verdict: 'reject', code: 'AC_RATE_LIMITED', detail: `tokens=${this.tokens.toFixed(1)} byteTokens=${this.byteTokens.toFixed(0)}` };
    }
    if (input.seq > this.expectedSeq) {
      if (input.seq - this.expectedSeq > this.rules.input.maxReorder) {
        return { verdict: 'reject', code: 'AC_SEQ_GAP', detail: `seq=${input.seq} expected=${this.expectedSeq} maxReorder=${this.rules.input.maxReorder}` };
      }
      this.reorder.set(input.seq, input);
      this.remember(input);
      return { verdict: 'buffered', waitingFor: this.expectedSeq };
    }
    // In-order: consume, then drain any buffered successors.
    this.tokens -= 1;
    this.byteTokens -= input.bytes;
    this.remember(input);
    const ready: number[] = [input.seq];
    this.appliedSeqs.add(input.seq);
    this.expectedSeq += 1;
    while (this.reorder.has(this.expectedSeq)) {
      const next = this.reorder.get(this.expectedSeq)!;
      this.reorder.delete(this.expectedSeq);
      this.tokens = Math.max(0, this.tokens - 1);
      this.byteTokens = Math.max(0, this.byteTokens - next.bytes);
      ready.push(next.seq);
      this.appliedSeqs.add(next.seq);
      this.expectedSeq += 1;
    }
    return { verdict: 'accept', readySeqs: ready };
  }

  private remember(input: IntentInput): void {
    this.idemSeen.set(input.idemKey, input.seq);
    if (this.idemSeen.size > MAX_IDEM_REMEMBERED) {
      const first = this.idemSeen.keys().next().value as string;
      this.idemSeen.delete(first);
    }
  }

  get nextExpectedSeq(): number { return this.expectedSeq; }
}
