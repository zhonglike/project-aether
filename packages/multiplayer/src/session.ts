// M34 session management: auth tokens, sequence/reorder handling,
// idempotency outcomes, anti-replay, rate limiting, roles, and durable
// session registry (resume across server restarts).
//
// Security invariants:
// - Connection tokens and resume tokens are random; only sha256 hashes
//   are stored (memory + disk). Resume rotates both tokens.
// - A replayed intent (old seq or reused idempotency key) never applies
//   twice: the original outcome is returned as `duplicate`.
// - M0-affecting intents derive their M0 commandId from the idempotency
//   key, so the executor's durable idempotency store makes outcomes
//   exactly-once even across a server crash (see server.ts).
// - Permission revocation is immediate: role drops to spectator and the
//   M0 capability is revoked through the authority adapter.
import { createHash, randomBytes } from 'node:crypto';
import { MP_ERR, type IntentMessage, type MpRole } from './protocol.js';

export interface IntentOutcome {
  status: 'committed' | 'rejected';
  revision?: number;
  code?: string;
  message?: string;
  data?: Record<string, unknown>;
}

export interface Session {
  sessionId: string;
  playerId: string;
  name: string;
  role: MpRole;
  /** sha256 of the current connection token. */
  tokenHash: string;
  /** sha256 of the resume token. */
  resumeTokenHash: string;
  connected: boolean;
  /** Next expected client seq (1-based). */
  expectedSeq: number;
  /** Out-of-order intents waiting for gaps to fill. */
  reorderBuffer: Map<number, IntentMessage>;
  /** idemKey -> terminal outcome (bounded FIFO). */
  outcomes: Map<string, IntentOutcome>;
  /** Token bucket state. */
  bucket: { tokens: number; updatedAtMs: number };
  rateRejects: { count: number; windowStartMs: number };
  malformedCount: number;
  createdAt: string;
  lastSeenMs: number;
  revoked: boolean;
}

export interface PersistedSession {
  sessionId: string;
  playerId: string;
  name: string;
  role: MpRole;
  resumeTokenHash: string;
  createdAt: string;
  revoked: boolean;
}

export interface SessionManagerOptions {
  maxPlayers?: number;
  /** Sustained intents per second per session. */
  ratePerSec?: number;
  rateBurst?: number;
  reorderWindow?: number;
  outcomeCacheSize?: number;
  now?: () => number;
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const newToken = (): string => randomBytes(32).toString('hex');
const newId = (prefix: string): string => `${prefix}-${randomBytes(8).toString('hex')}`;

export type SeqVerdict =
  | { kind: 'apply'; intents: IntentMessage[] }
  | { kind: 'buffered' }
  | { kind: 'duplicate'; outcome?: IntentOutcome }
  | { kind: 'gap-too-large' };

export class SessionManager {
  private sessions = new Map<string, Session>(); // sessionId -> session
  private byResumeHash = new Map<string, string>(); // resumeTokenHash -> sessionId
  private maxPlayers: number;
  private ratePerSec: number;
  private rateBurst: number;
  private reorderWindow: number;
  private outcomeCacheSize: number;
  private now: () => number;

  constructor(opts: SessionManagerOptions = {}) {
    this.maxPlayers = opts.maxPlayers ?? 16;
    this.ratePerSec = opts.ratePerSec ?? 30;
    this.rateBurst = opts.rateBurst ?? 60;
    this.reorderWindow = opts.reorderWindow ?? 32;
    this.outcomeCacheSize = opts.outcomeCacheSize ?? 4096;
    this.now = opts.now ?? (() => Date.now());
  }

  get size(): number { return this.sessions.size; }
  get(sessionId: string): Session | undefined { return this.sessions.get(sessionId); }
  all(): Session[] { return [...this.sessions.values()]; }
  connectedCount(): number { return this.all().filter((s) => s.connected).length; }

  /**
   * Join or resume. Returns the session plus fresh plaintext tokens
   * (only hashes are retained). A resumed session keeps playerId/role;
   * its previous connection token is invalidated.
   */
  join(name: string, requestedRole: MpRole | undefined, resumeToken: string | undefined, hostPlayerName: string | undefined, freshSeq = false):
    | { ok: true; session: Session; token: string; resumeToken: string; resumed: boolean }
    | { ok: false; code: string; message: string } {
    if (resumeToken) {
      const sid = this.byResumeHash.get(sha256(resumeToken));
      const existing = sid ? this.sessions.get(sid) : undefined;
      if (!existing) return { ok: false, code: MP_ERR.BAD_TOKEN, message: 'resume token not recognized' };
      if (existing.revoked) return { ok: false, code: MP_ERR.PERMISSION_REVOKED, message: 'session was revoked' };
      // Rotate tokens; invalidate the old connection binding.
      this.byResumeHash.delete(existing.resumeTokenHash);
      const token = newToken();
      const resume = newToken();
      existing.tokenHash = sha256(token);
      existing.resumeTokenHash = sha256(resume);
      this.byResumeHash.set(existing.resumeTokenHash, existing.sessionId);
      existing.connected = true;
      existing.lastSeenMs = this.now();
      existing.reorderBuffer.clear();
      if (freshSeq) existing.expectedSeq = 1;
      return { ok: true, session: existing, token, resumeToken: resume, resumed: true };
    }
    if (this.connectedCount() >= this.maxPlayers) {
      return { ok: false, code: MP_ERR.SESSION_FULL, message: `session full (${this.maxPlayers} players)` };
    }
    const role: MpRole = requestedRole === 'spectator' ? 'spectator'
      : (hostPlayerName !== undefined && name === hostPlayerName ? 'host' : 'player');
    const token = newToken();
    const resume = newToken();
    const session: Session = {
      sessionId: newId('sess'),
      playerId: newId('player'),
      name, role,
      tokenHash: sha256(token),
      resumeTokenHash: sha256(resume),
      connected: true,
      expectedSeq: 1,
      reorderBuffer: new Map(),
      outcomes: new Map(),
      bucket: { tokens: this.rateBurst, updatedAtMs: this.now() },
      rateRejects: { count: 0, windowStartMs: this.now() },
      malformedCount: 0,
      createdAt: new Date(this.now()).toISOString(),
      lastSeenMs: this.now(),
      revoked: false,
    };
    this.sessions.set(session.sessionId, session);
    this.byResumeHash.set(session.resumeTokenHash, session.sessionId);
    return { ok: true, session, token, resumeToken: resume, resumed: false };
  }

  /** Restore persisted sessions after a server restart (disconnected). */
  restore(persisted: PersistedSession[]): void {
    for (const p of persisted) {
      if (this.sessions.has(p.sessionId)) continue;
      const session: Session = {
        sessionId: p.sessionId, playerId: p.playerId, name: p.name, role: p.role,
        tokenHash: '', resumeTokenHash: p.resumeTokenHash,
        connected: false, expectedSeq: 1, reorderBuffer: new Map(), outcomes: new Map(),
        bucket: { tokens: this.rateBurst, updatedAtMs: this.now() },
        rateRejects: { count: 0, windowStartMs: this.now() },
        malformedCount: 0, createdAt: p.createdAt, lastSeenMs: this.now(), revoked: p.revoked,
      };
      this.sessions.set(p.sessionId, session);
      this.byResumeHash.set(p.resumeTokenHash, p.sessionId);
    }
  }

  persist(): PersistedSession[] {
    return this.all().map((s) => ({
      sessionId: s.sessionId, playerId: s.playerId, name: s.name, role: s.role,
      resumeTokenHash: s.resumeTokenHash, createdAt: s.createdAt, revoked: s.revoked,
    }));
  }

  disconnect(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (s) { s.connected = false; s.reorderBuffer.clear(); }
  }

  remove(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (s) this.byResumeHash.delete(s.resumeTokenHash);
    this.sessions.delete(sessionId);
  }

  setRole(sessionId: string, role: MpRole): Session | undefined {
    const s = this.sessions.get(sessionId);
    if (s) s.role = role;
    return s;
  }

  /** Revoke: role -> spectator, revoked flag set; resume is refused. */
  revoke(sessionId: string): Session | undefined {
    const s = this.sessions.get(sessionId);
    if (s) { s.role = 'spectator'; s.revoked = true; }
    return s;
  }

  /** Token-bucket rate limit. Returns true when the intent may proceed. */
  allowRate(session: Session): boolean {
    const nowMs = this.now();
    const elapsed = (nowMs - session.bucket.updatedAtMs) / 1000;
    session.bucket.tokens = Math.min(this.rateBurst, session.bucket.tokens + elapsed * this.ratePerSec);
    session.bucket.updatedAtMs = nowMs;
    if (session.bucket.tokens >= 1) { session.bucket.tokens -= 1; return true; }
    if (nowMs - session.rateRejects.windowStartMs > 10_000) session.rateRejects = { count: 0, windowStartMs: nowMs };
    session.rateRejects.count++;
    return false;
  }

  /** True when the session is flooding (sustained rate rejections). */
  isFlooding(session: Session): boolean {
    return session.rateRejects.count > 300 && this.now() - session.rateRejects.windowStartMs <= 10_000;
  }

  /**
   * Sequence gate. Applies intents in order; buffers out-of-order ones
   * within the window; duplicates (old seq or known idemKey) return the
   * recorded outcome without re-applying.
   */
  acceptSeq(session: Session, msg: IntentMessage): SeqVerdict {
    const known = session.outcomes.get(msg.idemKey);
    if (known) return { kind: 'duplicate', outcome: known };
    if (msg.seq < session.expectedSeq) return { kind: 'duplicate' };
    if (msg.seq === session.expectedSeq) {
      const intents = [msg];
      session.expectedSeq++;
      while (session.reorderBuffer.has(session.expectedSeq)) {
        intents.push(session.reorderBuffer.get(session.expectedSeq)!);
        session.reorderBuffer.delete(session.expectedSeq);
        session.expectedSeq++;
      }
      return { kind: 'apply', intents };
    }
    if (msg.seq - session.expectedSeq > this.reorderWindow) return { kind: 'gap-too-large' };
    if (!session.reorderBuffer.has(msg.seq)) session.reorderBuffer.set(msg.seq, msg);
    return { kind: 'buffered' };
  }

  /** Reset the sequence expectation after a gap-too-large resync. */
  resyncSequence(session: Session, seq: number): void {
    session.expectedSeq = seq;
    session.reorderBuffer.clear();
  }

  recordOutcome(session: Session, idemKey: string, outcome: IntentOutcome): void {
    session.outcomes.set(idemKey, outcome);
    if (session.outcomes.size > this.outcomeCacheSize) {
      const oldest = session.outcomes.keys().next().value;
      if (oldest !== undefined) session.outcomes.delete(oldest);
    }
  }

  /** M0 commandId derived from the idempotency key (durable exactly-once). */
  static commandIdFor(sessionId: string, idemKey: string): string {
    return `mp-${sha256(`${sessionId}:${idemKey}`).slice(0, 32)}`;
  }

  /** Role gate per intent kind. */
  static roleAllows(role: MpRole, kind: IntentMessage['kind']): boolean {
    if (role === 'spectator') return false;
    return true; // player and host may move/interact/edit/rpc (edit whitelist enforced in server)
  }
}
