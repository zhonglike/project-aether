// G13-Detection disposition: detection/punishment separation with an
// evidence-bound ladder. No action executes without an evidence record;
// no single statistical signal can produce a permanent ban.
import type { RuleSet } from './rules.js';
import type { DetectionTracker, SignalClass } from './detection.js';
import type { EvidenceChain } from './evidence.js';

export type DispositionAction = 'observe' | 'warn' | 'rate-limit' | 'kick' | 'ban-pending-review' | 'ban';

export interface DispositionDecision {
  playerId: string;
  action: DispositionAction;
  reasonCode: string;
  evidenceId: string;
  riskScore: number;
  classes: SignalClass[];
}

export interface PlayerDispositionState {
  level: DispositionAction;
  banned: boolean;
  pendingReview: boolean;
  history: { atMs: number; action: DispositionAction | 'overturn' | 'confirm-ban'; evidenceId: string; actor: string }[];
}

export class DispositionEngine {
  private states = new Map<string, PlayerDispositionState>();

  constructor(
    private rules: RuleSet,
    private evidence: EvidenceChain,
    private opts: { now?: () => number; authoritativeStateHash?: () => string } = {},
  ) {}

  private state(playerId: string): PlayerDispositionState {
    let s = this.states.get(playerId);
    if (s === undefined) {
      s = { level: 'observe', banned: false, pendingReview: false, history: [] };
      this.states.set(playerId, s);
    }
    return s;
  }

  stateOf(playerId: string): PlayerDispositionState { return this.state(playerId); }
  isBanned(playerId: string): boolean { return this.state(playerId).banned; }
  /** Rebind to a restored evidence chain (server restart). */
  rebindEvidence(chain: EvidenceChain): void { this.evidence = chain; }

  /**
   * Decide from current detection state. Always appends an evidence
   * record first; the action is bound to it. Statistical risk alone caps
   * at kick; ban requires the deterministic path or admin confirmation
   * of a pending-review ban (multi-class gate).
   */
  decide(sessionId: string, playerId: string, tracker: DetectionTracker): DispositionDecision {
    const { score, classes, findings } = tracker.riskScore(playerId);
    const det = tracker.deterministicCount(playerId);
    const d = this.rules.disposition;
    let action: DispositionAction = 'observe';
    let reasonCode = 'AC_OBSERVE';
    if (det >= d.deterministicBanAt) { action = 'ban'; reasonCode = 'AC_DETERMINISTIC_BAN'; }
    else if (score >= d.riskBanReviewAt && classes.length >= 2) { action = 'ban-pending-review'; reasonCode = 'AC_RISK_BAN_REVIEW'; }
    else if (det >= d.deterministicKickAt || score >= d.riskKickAt) { action = 'kick'; reasonCode = det >= d.deterministicKickAt ? 'AC_DETERMINISTIC_KICK' : 'AC_RISK_KICK'; }
    else if (score >= d.riskWarnAt) { action = 'warn'; reasonCode = 'AC_RISK_WARN'; }
    else if (classes.includes('integrity')) { action = 'rate-limit'; reasonCode = 'AC_INTEGRITY_RATE_LIMIT'; }

    const record = this.evidence.append({
      sessionId,
      playerId,
      actor: 'anticheat',
      kind: 'disposition',
      ruleSet: this.rules,
      inputSeqRange: null,
      authoritativeStateHash: this.opts.authoritativeStateHash ? this.opts.authoritativeStateHash() : 'n/a',
      metrics: { riskScore: score, deterministicCount: det, classes: classes.join(','), findings: findings.map((f) => `${f.metric}=${f.value}`).join(';') },
      verdict: reasonCode,
    });
    const st = this.state(playerId);
    st.level = action;
    if (action === 'ban') st.banned = true;
    if (action === 'ban-pending-review') st.pendingReview = true;
    st.history.push({ atMs: this.opts.now ? this.opts.now() : Date.now(), action, evidenceId: record.id, actor: 'anticheat' });
    return { playerId, action, reasonCode, evidenceId: record.id, riskScore: score, classes };
  }

  /** Admin confirms a pending-review ban. Requires the pending state + evidence. */
  confirmBan(sessionId: string, playerId: string, adminActor: string): DispositionDecision {
    const st = this.state(playerId);
    if (!st.pendingReview) throw new Error('AC_NO_PENDING_BAN');
    const record = this.evidence.append({
      sessionId, playerId, actor: adminActor, kind: 'disposition-confirm', ruleSet: this.rules,
      inputSeqRange: null,
      authoritativeStateHash: this.opts.authoritativeStateHash ? this.opts.authoritativeStateHash() : 'n/a',
      metrics: {}, verdict: 'AC_BAN_CONFIRMED',
    });
    st.banned = true;
    st.pendingReview = false;
    st.level = 'ban';
    st.history.push({ atMs: this.opts.now ? this.opts.now() : Date.now(), action: 'confirm-ban', evidenceId: record.id, actor: adminActor });
    return { playerId, action: 'ban', reasonCode: 'AC_BAN_CONFIRMED', evidenceId: record.id, riskScore: 0, classes: [] };
  }

  /** Appeal overturn: lifts ban/pending state, recorded in the chain. */
  overturn(sessionId: string, playerId: string, adminActor: string, note: string): DispositionDecision {
    const st = this.state(playerId);
    const record = this.evidence.append({
      sessionId, playerId, actor: adminActor, kind: 'appeal-overturn', ruleSet: this.rules,
      inputSeqRange: null,
      authoritativeStateHash: this.opts.authoritativeStateHash ? this.opts.authoritativeStateHash() : 'n/a',
      metrics: { note }, verdict: 'AC_OVERTURNED',
    });
    st.banned = false;
    st.pendingReview = false;
    st.level = 'observe';
    st.history.push({ atMs: this.opts.now ? this.opts.now() : Date.now(), action: 'overturn', evidenceId: record.id, actor: adminActor });
    return { playerId, action: 'observe', reasonCode: 'AC_OVERTURNED', evidenceId: record.id, riskScore: 0, classes: [] };
  }
}
