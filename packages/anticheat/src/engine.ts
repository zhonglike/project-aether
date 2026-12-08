// G13 engine facade: wires integrity, authority checks, detection,
// disposition, evidence and health into one server-side gate. The M34
// server calls this; it never writes scene state itself.
import { DEFAULT_RULESET, type RuleSet } from './rules.js';
import { validateMovement, validateShot, PositionHistory, type ShotClaim, type Vec3 } from './authority-check.js';
import { InputIntegrityTracker, type IntentInput, type IntegrityVerdict } from './input-integrity.js';
import { cullEntities, type CullableEntity, type Visibility } from './culling.js';
import { EvidenceChain, replayEvidencePackage, type EvidencePackage } from './evidence.js';
import { DetectionTracker } from './detection.js';
import { DispositionEngine, type DispositionDecision } from './disposition.js';
import { AntiCheatHealth, type HealthStatus } from './health.js';

export interface AntiCheatEngineOptions {
  rules?: unknown;
  allowedKinds?: Record<string, ReadonlySet<string>>;
  now?: () => number;
  persistEvidenceLine?: (line: string) => void;
  authoritativeStateHash?: () => string;
}

const DEFAULT_ALLOWED: Record<string, ReadonlySet<string>> = {
  host: new Set(['move', 'interact', 'edit', 'rpc', 'shoot', 'aim', 'play']),
  player: new Set(['move', 'interact', 'edit', 'rpc', 'shoot', 'aim', 'play']),
  spectator: new Set<string>(),
};

export class AntiCheatEngine {
  evidence: EvidenceChain;
  readonly detection: DetectionTracker;
  readonly disposition: DispositionEngine;
  readonly health: AntiCheatHealth;
  readonly history = new PositionHistory(256);
  private trackers = new Map<string, InputIntegrityTracker>();
  private pendingActions: DispositionDecision[] = [];
  private lastShotAt = new Map<string, number>();
  private lastPositions = new Map<string, { pos: Vec3; speed: number; atMs: number }>();
  private now: () => number;
  private allowedKinds: Record<string, ReadonlySet<string>>;

  constructor(opts: AntiCheatEngineOptions = {}) {
    this.now = opts.now ?? (() => Date.now());
    this.allowedKinds = opts.allowedKinds ?? DEFAULT_ALLOWED;
    this.health = new AntiCheatHealth(opts.rules ?? DEFAULT_RULESET, this.now);
    const rules = this.health.rules ?? DEFAULT_RULESET;
    this.evidence = new EvidenceChain({ now: this.now, ...(opts.persistEvidenceLine ? { persistLine: opts.persistEvidenceLine } : {}) });
    this.detection = new DetectionTracker(rules);
    this.disposition = new DispositionEngine(rules, this.evidence, {
      now: this.now,
      ...(opts.authoritativeStateHash ? { authoritativeStateHash: opts.authoritativeStateHash } : {}),
    });
    this.health.heartbeat();
  }

  get rules(): RuleSet { return this.health.rules ?? DEFAULT_RULESET; }
  healthStatus(): HealthStatus { return this.health.status(); }
  setRules(raw: unknown): void { this.health.setRules(raw); }
  tick(): void { this.health.heartbeat(); }

  /** Replace the evidence chain with a restored one (server restart path). */
  restoreEvidence(chain: EvidenceChain): void {
    this.evidence = chain;
    chain.registerRuleSet(this.rules);
    this.disposition.rebindEvidence(chain);
  }

  private tracker(playerId: string): InputIntegrityTracker {
    let t = this.trackers.get(playerId);
    if (t === undefined) {
      t = new InputIntegrityTracker(this.rules, this.allowedKinds);
      this.trackers.set(playerId, t);
    }
    return t;
  }

  /**
   * Pre-check used when the transport owns sequencing (M34): banned,
   * authorization and expiry only — no seq consumption.
   */
  preCheckIntent(sessionId: string, playerId: string, input: { kind: string; role: string; clientTimeMs?: number; seq: number }): { ok: true } | { ok: false; code: string; detail: string } {
    this.health.heartbeat();
    if (this.disposition.isBanned(playerId)) return { ok: false, code: 'AC_BANNED', detail: 'player banned' };
    const allowed = this.allowedKinds[input.role];
    if (allowed === undefined || !allowed.has(input.kind)) {
      this.recordIntegrityViolation(sessionId, playerId, 'AC_UNAUTHORIZED', input.seq, `role=${input.role} kind=${input.kind}`);
      return { ok: false, code: 'AC_UNAUTHORIZED', detail: `role=${input.role} kind=${input.kind}` };
    }
    if (input.clientTimeMs !== undefined) {
      const skew = Math.abs(this.now() - input.clientTimeMs);
      if (skew > this.rules.input.maxClockSkewMs) {
        this.recordIntegrityViolation(sessionId, playerId, 'AC_EXPIRED', input.seq, `skew=${skew}ms`);
        return { ok: false, code: 'AC_EXPIRED', detail: `skew=${skew}ms` };
      }
    }
    return { ok: true };
  }

  recordIntegrityViolation(sessionId: string, playerId: string, code: string, seq: number, detail: string): void {
    this.detection.recordIntegrity(playerId);
    this.evidence.append({
      sessionId, playerId, actor: 'anticheat', kind: 'integrity', ruleSet: this.rules,
      inputSeqRange: [seq, seq], authoritativeStateHash: 'n/a',
      metrics: { code, detail }, verdict: code,
    });
    this.maybeDispose(sessionId, playerId);
  }

  recordDeterministicViolation(sessionId: string, playerId: string, code: string, seq: number, detail: string, replay?: Record<string, unknown>): void {
    this.detection.recordDeterministic(playerId);
    this.evidence.append({
      sessionId, playerId, actor: 'anticheat', kind: 'movement', ruleSet: this.rules,
      inputSeqRange: [seq, seq], authoritativeStateHash: 'n/a',
      metrics: { code, detail }, verdict: code,
      ...(replay !== undefined ? { replay } : {}),
    });
    this.maybeDispose(sessionId, playerId);
  }

  /** Input integrity gate. Rejections are evidence-bound. */
  checkIntent(sessionId: string, playerId: string, input: IntentInput): IntegrityVerdict {
    this.health.heartbeat();
    if (this.disposition.isBanned(playerId)) {
      return { verdict: 'reject', code: 'AC_BANNED', detail: 'player banned' };
    }
    const v = this.tracker(playerId).check(input);
    if (v.verdict === 'reject') {
      this.detection.recordIntegrity(playerId);
      this.evidence.append({
        sessionId, playerId, actor: 'anticheat', kind: 'integrity', ruleSet: this.rules,
        inputSeqRange: [input.seq, input.seq],
        authoritativeStateHash: 'n/a',
        metrics: { code: v.code, detail: v.detail }, verdict: v.code,
      });
      this.maybeDispose(sessionId, playerId);
    }
    return v;
  }

  /** Movement authority gate; returns the server-applied position. */
  checkMovement(sessionId: string, playerId: string, claimPos: Vec3, seq: number, fixedDtMs?: number): { accepted: boolean; applied: Vec3 | null; code?: string } {
    this.health.heartbeat();
    const nowMs = this.now();
    const prev = this.lastPositions.get(playerId);
    if (prev === undefined) {
      this.lastPositions.set(playerId, { pos: claimPos, speed: 0, atMs: nowMs });
      return { accepted: true, applied: claimPos };
    }
    const dtMs = fixedDtMs !== undefined ? Math.max(1, fixedDtMs) : Math.max(1, nowMs - prev.atMs);
    const v = validateMovement(prev.pos, prev.speed, claimPos, dtMs, this.rules);
    if (v.verdict === 'reject') {
      this.detection.recordDeterministic(playerId);
      this.evidence.append({
        sessionId, playerId, actor: 'anticheat', kind: 'movement', ruleSet: this.rules,
        inputSeqRange: [seq, seq], authoritativeStateHash: 'n/a',
        metrics: { code: v.code, detail: v.detail }, verdict: v.code,
        replay: { prevPos: prev.pos, prevSpeed: prev.speed, claimPos, dtMs },
      });
      this.maybeDispose(sessionId, playerId);
      return { accepted: false, applied: null, code: v.code };
    }
    const dx = v.applied.x - prev.pos.x, dy = v.applied.y - prev.pos.y, dz = v.applied.z - prev.pos.z;
    const speed = Math.sqrt(dx * dx + dy * dy + dz * dz) / (dtMs / 1000);
    this.lastPositions.set(playerId, { pos: v.applied, speed, atMs: nowMs });
    this.detection.recordMove(playerId, v.verdict === 'flag');
    if (v.verdict === 'flag') {
      this.evidence.append({
        sessionId, playerId, actor: 'anticheat', kind: 'movement', ruleSet: this.rules,
        inputSeqRange: [seq, seq], authoritativeStateHash: 'n/a',
        metrics: { code: v.code, detail: v.detail }, verdict: v.code,
        replay: { prevPos: prev.pos, prevSpeed: prev.speed, claimPos, dtMs },
      });
    }
    return { accepted: true, applied: v.applied, ...(v.verdict === 'flag' ? { code: v.code } : {}) };
  }

  /** Seed/refresh the authoritative position baseline (spawn, respawn, server teleport). */
  setAuthoritativePosition(playerId: string, pos: Vec3): void {
    this.lastPositions.set(playerId, { pos, speed: 0, atMs: this.now() });
  }

  recordAim(playerId: string, angleDeg: number): void {
    this.detection.recordAim(playerId, this.now(), angleDeg);
  }

  /** Shot authority gate with bounded rewind. */
  checkShot(sessionId: string, claim: ShotClaim, seq: number): { accepted: boolean; damage: number; code?: string } {
    this.health.heartbeat();
    const nowMs = this.now();
    const historySnapshot = this.history.snapshot();
    const v = validateShot(claim, nowMs, this.lastShotAt.get(claim.shooterId) ?? null, this.history, this.rules);
    if (v.verdict === 'reject') {
      const deterministic = v.code === 'AC_FORGED_HIT' || v.code === 'AC_FIRE_RATE' || v.code === 'AC_REWIND';
      if (deterministic) this.detection.recordDeterministic(claim.shooterId);
      this.evidence.append({
        sessionId, playerId: claim.shooterId, actor: 'anticheat', kind: 'shot', ruleSet: this.rules,
        inputSeqRange: [seq, seq], authoritativeStateHash: 'n/a',
        metrics: { code: v.code, detail: v.detail }, verdict: v.code,
        replay: { claim, serverNowMs: nowMs, lastShotAtMs: this.lastShotAt.get(claim.shooterId) ?? null, history: historySnapshot },
      });
      this.detection.recordShot(claim.shooterId, nowMs, false);
      this.maybeDispose(sessionId, claim.shooterId);
      return { accepted: false, damage: 0, code: v.code };
    }
    this.lastShotAt.set(claim.shooterId, nowMs);
    this.detection.recordShot(claim.shooterId, nowMs, true);
    if (v.verdict === 'flag') {
      this.evidence.append({
        sessionId, playerId: claim.shooterId, actor: 'anticheat', kind: 'shot', ruleSet: this.rules,
        inputSeqRange: [seq, seq], authoritativeStateHash: 'n/a',
        metrics: { code: v.code, detail: v.detail }, verdict: v.code,
        replay: { claim, serverNowMs: nowMs, lastShotAtMs: null, history: historySnapshot },
      });
    }
    return { accepted: true, damage: v.damage, ...(v.verdict === 'flag' ? { code: v.code } : {}) };
  }

  /** Honeypot interaction: auxiliary signal only (never a sole ban basis). */
  recordHoneypot(sessionId: string, playerId: string, honeypotId: string): void {
    if (!this.rules.honeypot.enabled) return;
    this.detection.recordHoneypot(playerId);
    this.evidence.append({
      sessionId, playerId, actor: 'anticheat', kind: 'honeypot', ruleSet: this.rules,
      inputSeqRange: null, authoritativeStateHash: 'n/a',
      metrics: { honeypotId }, verdict: 'AC_HONEYPOT_AUX',
    });
  }

  cullForViewer<T extends CullableEntity>(
    entities: readonly T[],
    viewerId: string,
    visibilityOf: (viewerId: string, entity: T) => Visibility,
    partialFields?: (entity: T) => readonly string[],
  ): T[] {
    return cullEntities(entities, viewerId, visibilityOf, partialFields);
  }

  private decisionWatermarks = new Map<string, string>();

  private maybeDispose(sessionId: string, playerId: string): void {
    // No findings => no evidence spam: only decide when something was detected.
    const { score, findings } = this.detection.riskScore(playerId);
    const det = this.detection.deterministicCount(playerId);
    if (score === 0 && findings.length === 0 && det === 0) return;
    // Decide only when the detection signature changed since the last
    // decision. Without this, the periodic sweep re-decides (and
    // re-executes) the same disposition every tick: warn-level players
    // get warning/evidence spam, and a kicked identity rejoining is
    // re-kicked by the sweep before it can commit a new violation, so
    // cumulative escalation to the ban threshold could never happen.
    const signature = `${det}|${score}|${findings.map((f) => `${f.metric}=${f.value}`).join(';')}`;
    if (this.decisionWatermarks.get(playerId) === signature) return;
    this.decisionWatermarks.set(playerId, signature);
    const decision = this.disposition.decide(sessionId, playerId, this.detection);
    if (decision.action !== 'observe') this.pendingActions.push(decision);
  }

  /** Periodic detection sweep (called by server tick). */
  sweep(sessionId: string, playerIds: readonly string[]): void {
    this.health.heartbeat();
    for (const pid of playerIds) this.maybeDispose(sessionId, pid);
  }

  drainActions(): DispositionDecision[] {
    const out = this.pendingActions;
    this.pendingActions = [];
    return out;
  }

  exportEvidence(playerId: string): EvidencePackage { return this.evidence.exportPackage(playerId); }
  replayEvidence(pkg: EvidencePackage): ReturnType<typeof replayEvidencePackage> { return replayEvidencePackage(pkg); }
  confirmBan(sessionId: string, playerId: string, adminActor: string): DispositionDecision {
    return this.disposition.confirmBan(sessionId, playerId, adminActor);
  }
  overturn(sessionId: string, playerId: string, adminActor: string, note: string): DispositionDecision {
    return this.disposition.overturn(sessionId, playerId, adminActor, note);
  }
}
