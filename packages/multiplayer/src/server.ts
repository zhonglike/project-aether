// M34 authoritative multiplayer server.
//
// One server instance per scene, embedded in the Core Host process
// (the single-writer authority). Scene mutations happen ONLY as M0
// commands through the AuthorityAdapter; gameplay state (avatars, NPCs,
// quests) lives in the AuthoritativeSim and is broadcast as
// snapshot+delta frames.
//
// Crash semantics: the Host's authority lock (ADR-013) guarantees a
// single server; on restart the fencing epoch increments, sessions are
// restored from the persisted registry, clients resume with their
// resume tokens, and unacked M0 intents resubmitted with the same
// idempotency key resolve to their original durable outcome.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SceneData } from '@aether/engine-core';
import { mpActor, ROLE_CAPABILITIES, type AuthorityAdapter } from './authority.js';
import {
  MP_ERR, MP_PROTOCOL_VERSION, parseClientMessage,
  type FrameMessage, type IntentMessage, type MpRole, type PlayerInfo,
  type ServerMessage, type SessionEvent, type SessionSnapshot,
} from './protocol.js';
import { SessionManager, type IntentOutcome, type PersistedSession, type Session } from './session.js';
import { AuthoritativeSim, SIM_TICK_RATE } from './sim.js';

export interface ServerConnection {
  id: string;
  send(data: string): void;
  close(): void;
  onMessage(cb: (data: string) => void): void;
  onClose(cb: () => void): void;
}

export interface MultiplayerServerOptions {
  authority: AuthorityAdapter;
  hostPlayerName?: string;
  maxPlayers?: number;
  tickRate?: number;
  /** Directory for session registry + audit persistence (optional). */
  persistDir?: string;
  now?: () => number;
}

export interface AuditEntry {
  at: string;
  sessionId?: string;
  playerId?: string;
  actor?: string;
  kind: string;
  detail: string;
  result: string;
  revision?: number;
}

interface ConnState {
  conn: ServerConnection;
  session: Session | null;
  malformedCount: number;
  clientRevision: number;
  lastInventoryJson: string;
  lastQuestsJson: string;
  lastPlayersJson: string;
  lastWin: boolean;
}

const EDIT_WHITELIST = new Set(['component.set', 'scene.incrementCounter']);

export class MultiplayerServer {
  private authority: AuthorityAdapter;
  private sessions: SessionManager;
  private sim: AuthoritativeSim;
  private conns = new Map<string, ConnState>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private tickMs: number;
  private lastRevision: number;
  private pendingEvents: SessionEvent[] = [];
  private audit: AuditEntry[] = [];
  private persistDir?: string;
  private hostPlayerName?: string;
  private now: () => number;
  private tickDurations: number[] = [];
  private intentsApplied = 0;
  private intentsRejected = 0;
  /** Serializes M0-affecting intents (interact/edit/rpc) across connections. */
  private intentQueue: Promise<void> = Promise.resolve();

  constructor(opts: MultiplayerServerOptions) {
    this.authority = opts.authority;
    this.sessions = new SessionManager({ maxPlayers: opts.maxPlayers ?? 16, ...(opts.now ? { now: opts.now } : {}) });
    this.sim = new AuthoritativeSim(opts.authority.getState());
    this.tickMs = Math.round(1000 / (opts.tickRate ?? SIM_TICK_RATE));
    this.lastRevision = opts.authority.getRevision();
    if (opts.persistDir !== undefined) this.persistDir = opts.persistDir;
    if (opts.hostPlayerName !== undefined) this.hostPlayerName = opts.hostPlayerName;
    this.now = opts.now ?? (() => Date.now());
    if (this.persistDir) {
      mkdirSync(this.persistDir, { recursive: true });
      const regPath = join(this.persistDir, 'multiplayer-sessions.json');
      if (existsSync(regPath)) {
        try {
          const parsed = JSON.parse(readFileSync(regPath, 'utf8')) as { sessions?: PersistedSession[] };
          if (Array.isArray(parsed.sessions)) this.sessions.restore(parsed.sessions);
        } catch { /* corrupted registry: start empty, sessions re-join fresh */ }
      }
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.tickMs);
    if (typeof this.timer === 'object' && 'unref' in this.timer) (this.timer as { unref: () => void }).unref();
    this.logAudit('server.start', `tickRate=${Math.round(1000 / this.tickMs)} epoch=${this.authority.fencingEpoch()}`, 'ok');
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const cs of this.conns.values()) { try { cs.conn.close(); } catch { /* gone */ } }
    this.conns.clear();
    this.logAudit('server.stop', '', 'ok');
  }

  attach(conn: ServerConnection): void {
    const cs: ConnState = {
      conn, session: null, malformedCount: 0, clientRevision: -1,
      lastInventoryJson: '', lastQuestsJson: '', lastPlayersJson: '', lastWin: false,
    };
    this.conns.set(conn.id, cs);
    conn.onMessage((data) => { void this.onMessage(cs, data); });
    conn.onClose(() => {
      if (cs.session) {
        this.sessions.disconnect(cs.session.sessionId);
        this.sim.removePlayer(cs.session.playerId);
        this.pendingEvents.push({ kind: 'leave', playerId: cs.session.playerId });
        this.logAudit('session.disconnect', cs.session.name, 'ok', cs.session);
      }
      this.conns.delete(conn.id);
    });
  }

  status(): Record<string, unknown> {
    return {
      running: this.timer !== null,
      sceneId: this.authority.sceneId(),
      revision: this.authority.getRevision(),
      fencingEpoch: this.authority.fencingEpoch(),
      tick: this.sim.tickCount,
      win: this.sim.win,
      players: this.playerInfos(),
      intentsApplied: this.intentsApplied,
      intentsRejected: this.intentsRejected,
      tickMsP95: percentile(this.tickDurations, 95),
      simHash: this.sim.stateHash(),
    };
  }

  playerInfos(): PlayerInfo[] {
    return this.sessions.all().map((s) => ({
      playerId: s.playerId, name: s.name, role: s.role, connected: s.connected,
    }));
  }

  auditLog(limit = 100): AuditEntry[] { return this.audit.slice(-limit); }

  async kick(sessionId: string, reason: string): Promise<boolean> {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    for (const cs of this.conns.values()) {
      if (cs.session?.sessionId === sessionId) {
        this.send(cs, { type: 'kicked', reason });
        cs.conn.close();
      }
    }
    this.sessions.remove(sessionId);
    this.sim.removePlayer(s.playerId);
    await this.revokeCapabilities(s);
    this.pendingEvents.push({ kind: 'kick', playerId: s.playerId, detail: reason });
    this.logAudit('session.kick', reason, 'ok', s);
    this.persistSessions();
    return true;
  }

  async setRole(sessionId: string, role: MpRole): Promise<boolean> {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    const old = s.role;
    this.sessions.setRole(sessionId, role);
    await this.revokeCapabilities(s, old);
    await this.grantCapabilities(s);
    if (role === 'spectator') this.sim.removePlayer(s.playerId);
    else if (!this.sim.hasPlayer(s.playerId)) this.sim.addPlayer(s.playerId);
    this.pendingEvents.push({ kind: 'roleChanged', playerId: s.playerId, detail: `${old}->${role}` });
    this.logAudit('session.role', `${old}->${role}`, 'ok', s);
    this.persistSessions();
    return true;
  }

  /** Revoke write permission immediately (session role + M0 capability). */
  async revoke(sessionId: string): Promise<boolean> {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    const oldRole = s.role;
    this.sessions.revoke(sessionId);
    await this.revokeCapabilities(s, oldRole);
    this.pendingEvents.push({ kind: 'roleChanged', playerId: s.playerId, detail: 'revoked' });
    this.logAudit('session.revoke', 'write permission revoked', 'ok', s);
    this.persistSessions();
    return true;
  }

  // ---- internals -------------------------------------------------------------

  private async grantCapabilities(s: Session): Promise<void> {
    for (const cap of ROLE_CAPABILITIES[s.role]) await this.authority.grant(mpActor(s.playerId), cap);
  }
  private async revokeCapabilities(s: Session, role: MpRole = s.role): Promise<void> {
    for (const cap of ROLE_CAPABILITIES[role]) await this.authority.revoke(mpActor(s.playerId), cap);
  }

  private send(cs: ConnState, msg: ServerMessage): void {
    try { cs.conn.send(JSON.stringify(msg)); } catch { /* connection dead; close handler cleans up */ }
  }

  private snapshot(): SessionSnapshot {
    return {
      tick: this.sim.tickCount,
      avatars: this.sim.avatarStates(),
      npcs: this.sim.npcStates(),
      inventory: this.sim.inventoryState(),
      quests: this.sim.questStates(),
      win: this.sim.win,
      players: this.playerInfos(),
    };
  }

  private sendSnapshot(cs: ConnState): void {
    const revision = this.authority.getRevision();
    cs.clientRevision = revision;
    this.send(cs, { type: 'snapshot', revision, scene: this.authority.getState(), session: this.snapshot() });
    cs.lastInventoryJson = JSON.stringify(this.sim.inventoryState());
    cs.lastQuestsJson = JSON.stringify(this.sim.questStates());
    cs.lastPlayersJson = JSON.stringify(this.playerInfos());
    cs.lastWin = this.sim.win;
  }

  private async onMessage(cs: ConnState, data: string): Promise<void> {
    const parsed = parseClientMessage(data);
    if (!parsed.ok) {
      cs.malformedCount++;
      if (cs.session) cs.session.malformedCount++;
      this.logAudit('message.malformed', parsed.message, 'rejected', cs.session ?? undefined);
      this.send(cs, { type: 'error', code: parsed.code, message: parsed.message });
      if (cs.malformedCount > 50) cs.conn.close();
      return;
    }
    const msg = parsed.msg;
    if (!cs.session) {
      if (msg.type !== 'hello') {
        this.send(cs, { type: 'error', code: MP_ERR.UNAUTHENTICATED, message: 'first message must be hello' });
        return;
      }
      await this.onHello(cs, msg.name, msg.role, msg.resumeToken, msg.freshSeq === true);
      return;
    }
    const session = cs.session;
    session.lastSeenMs = this.now();
    switch (msg.type) {
      case 'hello':
        this.send(cs, { type: 'error', code: MP_ERR.VALIDATION, message: 'already joined' });
        return;
      case 'ping':
        this.send(cs, { type: 'pong', t: msg.t, serverTimeMs: this.now() });
        return;
      case 'leave':
        cs.conn.close();
        return;
      case 'resync': {
        const changes = this.authority.getChangesSince(msg.haveRevision);
        if (changes.resyncRequired) this.sendSnapshot(cs);
        else {
          cs.clientRevision = changes.revision;
          this.send(cs, this.buildFrame(cs, changes.changes, []));
        }
        return;
      }
      case 'intent':
        await this.onIntent(cs, session, msg);
        return;
    }
  }

  private async onHello(cs: ConnState, name: string, role: MpRole | undefined, resumeToken: string | undefined, freshSeq: boolean): Promise<void> {
    const joined = this.sessions.join(name, role, resumeToken, this.hostPlayerName, freshSeq);
    if (!joined.ok) {
      this.send(cs, { type: 'error', code: joined.code, message: joined.message });
      cs.conn.close();
      return;
    }
    const { session, token, resumeToken: newResume, resumed } = joined;
    // A resumed session may still have a stale connection: kick it.
    for (const other of this.conns.values()) {
      if (other !== cs && other.session?.sessionId === session.sessionId) {
        this.send(other, { type: 'kicked', reason: 'session resumed on another connection' });
        other.conn.close();
      }
    }
    cs.session = session;
    await this.grantCapabilities(session);
    if (session.role !== 'spectator' && !this.sim.hasPlayer(session.playerId)) this.sim.addPlayer(session.playerId);
    this.send(cs, {
      type: 'welcome', v: MP_PROTOCOL_VERSION,
      sessionId: session.sessionId, playerId: session.playerId, role: session.role,
      token, resumeToken: newResume,
      sceneId: this.authority.sceneId(), revision: this.authority.getRevision(),
      fencingEpoch: this.authority.fencingEpoch(),
      tickRate: Math.round(1000 / this.tickMs), resumed,
    });
    this.sendSnapshot(cs);
    this.pendingEvents.push({ kind: 'join', playerId: session.playerId, detail: resumed ? 'resumed' : 'joined' });
    this.logAudit(resumed ? 'session.resume' : 'session.join', `${name} role=${session.role}`, 'ok', session);
    this.persistSessions();
  }

  private async onIntent(cs: ConnState, session: Session, msg: IntentMessage): Promise<void> {
    const verdict = this.sessions.acceptSeq(session, msg);
    if (verdict.kind === 'duplicate') {
      const outcome = verdict.outcome;
      this.send(cs, {
        type: 'intentResult', seq: msg.seq, idemKey: msg.idemKey, status: 'duplicate',
        ...(outcome?.revision !== undefined ? { revision: outcome.revision } : {}),
        ...(outcome?.code ? { code: outcome.code } : {}),
        message: 'duplicate intent: original outcome stands',
      });
      return;
    }
    if (verdict.kind === 'gap-too-large') {
      this.logAudit('intent.seq-gap', `gap too large (expected ${session.expectedSeq}, got ${msg.seq}); snapshot resync + sequence reset`, 'resynced', session);
      this.send(cs, { type: 'error', code: MP_ERR.SEQ_GAP, message: `sequence gap too large (expected ${session.expectedSeq}); resync required` });
      this.sendSnapshot(cs);
      this.sessions.resyncSequence(session, msg.seq);
      const retry = this.sessions.acceptSeq(session, msg);
      if (retry.kind === 'apply') {
        for (const intent of retry.intents) await this.applyIntentQueued(cs, session, intent);
      }
      return;
    }
    if (verdict.kind === 'buffered') return; // applied when the gap fills
    for (const intent of verdict.intents) {
      await this.applyIntentQueued(cs, session, intent);
    }
  }

  /**
   * Moves apply immediately (latest input wins per tick). Every other
   * kind is serialized server-wide so check -> M0 commit -> sim rebuild
   * is atomic with respect to other clients' M0 intents: concurrent
   * edits resolve in M0 order and a pickup can never double-apply.
   */
  private async applyIntentQueued(cs: ConnState, session: Session, msg: IntentMessage): Promise<void> {
    if (msg.kind === 'move') return this.applyIntent(cs, session, msg);
    const run = (): Promise<void> => this.applyIntent(cs, session, msg);
    const p = this.intentQueue.then(run, run);
    this.intentQueue = p.then(() => undefined, () => undefined);
    return p;
  }

  /** Re-derive sim statics/economy after an authoritative revision change. */
  private refreshSimFromScene(): void {
    const revision = this.authority.getRevision();
    if (revision === this.lastRevision) return;
    this.lastRevision = revision;
    this.pendingEvents.push(...this.sim.rebuildFromScene(this.authority.getState()));
  }

  private async applyIntent(cs: ConnState, session: Session, msg: IntentMessage): Promise<void> {
    const finish = (outcome: IntentOutcome, silent = false): void => {
      this.sessions.recordOutcome(session, msg.idemKey, outcome);
      if (outcome.status === 'committed') this.intentsApplied++; else this.intentsRejected++;
      if (!silent) {
        this.send(cs, {
          type: 'intentResult', seq: msg.seq, idemKey: msg.idemKey,
          status: outcome.status,
          ...(outcome.revision !== undefined ? { revision: outcome.revision } : {}),
          ...(outcome.code ? { code: outcome.code } : {}),
          ...(outcome.message ? { message: outcome.message } : {}),
          ...(outcome.data ? { data: outcome.data } : {}),
        });
      }
    };
    if (session.revoked) return finish({ status: 'rejected', code: MP_ERR.PERMISSION_REVOKED, message: 'write permission revoked' });
    if (!this.sessions.allowRate(session)) {
      if (this.sessions.isFlooding(session)) {
        this.logAudit('session.flood', 'rate-limit flood: disconnecting', 'kicked', session);
        this.send(cs, { type: 'kicked', reason: 'rate limit flood' });
        cs.conn.close();
        return;
      }
      return finish({ status: 'rejected', code: MP_ERR.RATE_LIMITED, message: 'rate limit exceeded' }, msg.kind === 'move');
    }
    if (!SessionManager.roleAllows(session.role, msg.kind)) {
      return finish({ status: 'rejected', code: MP_ERR.PERMISSION_DENIED, message: `role ${session.role} cannot ${msg.kind}` });
    }
    try {
      switch (msg.kind) {
        case 'move': {
          const p = msg.payload as { dirX: number; dirZ: number; sprint?: boolean; yaw?: number };
          this.sim.setInput(session.playerId, p, msg.seq);
          return finish({ status: 'committed' }, true);
        }
        case 'interact': {
          const p = msg.payload as { entityId: string };
          const check = this.sim.checkInteract(session.playerId, p.entityId);
          if (!check.ok) return finish({ status: 'rejected', code: check.code ?? MP_ERR.VALIDATION, message: check.message ?? 'interact rejected' });
          let revision: number | undefined;
          if (check.m0) {
            const r = await this.authority.submitCommand(
              mpActor(session.playerId), check.m0.type, check.m0.params,
              SessionManager.commandIdFor(session.sessionId, msg.idemKey),
            );
            if (r.status === 'rejected') {
              return finish({ status: 'rejected', code: r.code ?? MP_ERR.VALIDATION, message: r.message ?? 'M0 rejected interact mutation' });
            }
            revision = r.revision;
          }
          const events = this.sim.applyInteractEffect(session.playerId, check);
          this.pendingEvents.push(...events);
          this.refreshSimFromScene();
          this.logAudit('intent.interact', `${p.entityId} effect=${check.effect ?? ''}`, 'committed', session, revision);
          return finish({ status: 'committed', ...(revision !== undefined ? { revision } : {}) });
        }
        case 'edit': {
          const p = msg.payload as { commandType: string; params: Record<string, unknown> };
          const gate = this.editGate(session, p.commandType, p.params);
          if (gate) return finish({ status: 'rejected', code: MP_ERR.PERMISSION_DENIED, message: gate });
          const r = await this.authority.submitCommand(
            mpActor(session.playerId), p.commandType, p.params,
            SessionManager.commandIdFor(session.sessionId, msg.idemKey),
          );
          if (r.status === 'committed') this.refreshSimFromScene();
          this.logAudit('intent.edit', p.commandType, r.status, session, r.revision);
          return finish(r.status === 'committed'
            ? { status: 'committed', ...(r.revision !== undefined ? { revision: r.revision } : {}) }
            : { status: 'rejected', code: r.code ?? MP_ERR.VALIDATION, message: r.message ?? 'M0 rejected edit' });
        }
        case 'rpc': {
          const p = msg.payload as { name: string };
          if (p.name === 'session.info') {
            return finish({ status: 'committed', data: { players: this.playerInfos(), quests: this.sim.questStates(), win: this.sim.win, revision: this.authority.getRevision() } });
          }
          if (p.name === 'quest.query') {
            return finish({ status: 'committed', data: { quests: this.sim.questStates(), inventory: this.sim.inventoryState() } });
          }
          return finish({ status: 'rejected', code: MP_ERR.VALIDATION, message: `unknown rpc ${p.name}` });
        }
      }
    } catch (e) {
      return finish({ status: 'rejected', code: MP_ERR.INTERNAL, message: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Edit whitelist: players may only touch mp-editable/interactable entities; host is unrestricted within the whitelist. */
  private editGate(session: Session, commandType: string, params: Record<string, unknown>): string | null {
    if (!EDIT_WHITELIST.has(commandType)) return `command ${commandType} is not in the multiplayer edit whitelist`;
    if (commandType === 'component.set' && session.role !== 'host') {
      const entityId = typeof params['entityId'] === 'string' ? params['entityId'] : '';
      const e = this.authority.getState().entities[entityId];
      if (!e) return `entity ${entityId} not found`;
      if (!e.tags.includes('mp-editable') && !e.components['Interactable']) {
        return `entity ${entityId} is not mp-editable`;
      }
    }
    return null;
  }

  private buildFrame(cs: ConnState, sceneChanges: { revision: number; delta: import('@aether/engine-core').Delta }[], events: SessionEvent[]): FrameMessage {
    const inventoryJson = JSON.stringify(this.sim.inventoryState());
    const questsJson = JSON.stringify(this.sim.questStates());
    const playersJson = JSON.stringify(this.playerInfos());
    const ackSeq: Record<string, number> = {};
    for (const s of this.sessions.all()) ackSeq[s.playerId] = s.expectedSeq - 1;
    const frame: FrameMessage = {
      type: 'frame',
      tick: this.sim.tickCount,
      serverTimeMs: this.now(),
      revision: this.authority.getRevision(),
      sceneChanges,
      avatars: this.sim.avatarStates(),
      npcs: this.sim.npcStates(),
      events,
      ackSeq,
    };
    if (inventoryJson !== cs.lastInventoryJson) { frame.inventory = this.sim.inventoryState(); cs.lastInventoryJson = inventoryJson; }
    if (questsJson !== cs.lastQuestsJson) { frame.quests = this.sim.questStates(); cs.lastQuestsJson = questsJson; }
    if (playersJson !== cs.lastPlayersJson) { frame.players = this.playerInfos(); cs.lastPlayersJson = playersJson; }
    if (this.sim.win !== cs.lastWin) { frame.win = this.sim.win; cs.lastWin = this.sim.win; }
    return frame;
  }

  private async tick(): Promise<void> {
    const t0 = this.now();
    const revision = this.authority.getRevision();
    this.refreshSimFromScene();
    const events = [...this.sim.step(), ...this.pendingEvents.splice(0)];
    for (const cs of this.conns.values()) {
      if (!cs.session) continue;
      let changes: { revision: number; delta: import('@aether/engine-core').Delta }[] = [];
      if (cs.clientRevision !== revision) {
        const r = this.authority.getChangesSince(cs.clientRevision);
        if (r.resyncRequired) {
          const frame = this.buildFrame(cs, [], events);
          frame.snapshotRequired = true;
          this.send(cs, frame);
          this.sendSnapshot(cs);
          continue;
        }
        changes = r.changes;
        cs.clientRevision = r.revision;
      }
      this.send(cs, this.buildFrame(cs, changes, events));
    }
    const dur = this.now() - t0;
    this.tickDurations.push(dur);
    if (this.tickDurations.length > 600) this.tickDurations.shift();
  }

  private logAudit(kind: string, detail: string, result: string, session?: Session, revision?: number): void {
    const entry: AuditEntry = {
      at: new Date(this.now()).toISOString(),
      ...(session ? { sessionId: session.sessionId, playerId: session.playerId, actor: mpActor(session.playerId) } : {}),
      kind, detail, result,
      ...(revision !== undefined ? { revision } : {}),
    };
    this.audit.push(entry);
    if (this.audit.length > 2000) this.audit.shift();
    if (this.persistDir) {
      try { appendFileSync(join(this.persistDir, 'multiplayer-audit.jsonl'), JSON.stringify(entry) + '\n'); } catch { /* audit file best-effort */ }
    }
  }

  private persistSessions(): void {
    if (!this.persistDir) return;
    const path = join(this.persistDir, 'multiplayer-sessions.json');
    const tmp = path + '.tmp';
    try {
      writeFileSync(tmp, JSON.stringify({ sessions: this.sessions.persist() }, null, 2));
      renameSync(tmp, path);
    } catch { /* registry persistence best-effort; sessions re-join fresh */ }
  }
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

export type { SceneData };
