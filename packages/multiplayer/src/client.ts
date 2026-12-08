// M34 client SDK: authoritative-state mirror, remote-avatar
// interpolation, local movement prediction with server reconciliation,
// and session resume.
//
// Browser-safe: imports only the protocol and pure engine-core helpers.
// Socket creation is injected (native WebSocket in browsers, TCP/WS
// transports in Node via the package's Node entry).
import { applyDelta, canonicalStringify, sha256Hex, type SceneData, type Vec3 } from '@aether/engine-core';
import {
  MP_PROTOCOL_VERSION, parseServerMessage,
  type AvatarState, type FrameMessage, type IntentResultMessage, type MpRole,
  type NpcState, type PlayerInfo, type QuestProgress, type SessionEvent,
  type SessionSnapshot, type WelcomeMessage,
} from './protocol.js';
import type { ClientSocket } from './transport.js';

export interface JoinOptions {
  name: string;
  role?: MpRole;
  resumeToken?: string;
  /** Fresh sequence space on resume (default true for a new client instance). */
  freshSeq?: boolean;
}

export interface IntentResult {
  status: 'committed' | 'rejected' | 'duplicate';
  revision?: number;
  code?: string;
  message?: string;
  data?: Record<string, unknown>;
}

interface AvatarSample { atMs: number; pos: Vec3; vel: Vec3 }
interface SentIntent { seq: number; idemKey: string; wire: string; sentAtMs: number }

const INTERP_DELAY_MS = 100;
const WALK_SPEED = 4.5;
const SPRINT_MULT = 1.8;

export class MultiplayerClient {
  scene: SceneData | null = null;
  revision = -1;
  session: SessionSnapshot | null = null;
  welcome: WelcomeMessage | null = null;
  events: SessionEvent[] = [];
  private seq = 0;
  private pending = new Map<string, { resolve: (r: IntentResult) => void; reject: (e: Error) => void }>();
  private sentIntents = new Map<number, SentIntent>();
  private ackedSeq = 0;
  private idemSeq = 0;
  private clientNonce = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  private joinName = '';
  private socket: ClientSocket;
  private avatarBuffers = new Map<string, AvatarSample[]>();
  private predicted: { pos: Vec3; input: { dirX: number; dirZ: number; sprint?: boolean }; atMs: number } | null = null;
  private eventCbs: ((e: SessionEvent) => void)[] = [];
  private errorCbs: ((e: { code: string; message: string }) => void)[] = [];
  private kickedCbs: ((reason: string) => void)[] = [];
  private frameCbs: ((f: FrameMessage) => void)[] = [];
  private closeCbs: (() => void)[] = [];
  private closed = false;
  private now: () => number;
  lastError: string | null = null;
  kickedReason: string | null = null;

  private constructor(socket: ClientSocket, now?: () => number) {
    this.now = now ?? (() => Date.now());
    this.socket = socket;
    this.bindSocket(socket);
  }

  private bindSocket(socket: ClientSocket): void {
    socket.onMessage((data) => { if (this.socket === socket) this.onMessage(data); });
    socket.onClose(() => {
      if (this.socket !== socket) return;
      this.closed = true;
      for (const cb of this.closeCbs) cb();
    });
  }

  static async join(socket: ClientSocket, opts: JoinOptions, now?: () => number): Promise<MultiplayerClient> {
    const client = new MultiplayerClient(socket, now);
    client.joinName = opts.name;
    const welcomed = new Promise<WelcomeMessage>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('join timeout')), 15000);
      client.welcomeWaiter = (w) => { clearTimeout(timer); resolve(w); };
      client.joinRejecter = (e) => { clearTimeout(timer); reject(e); };
    });
    // Join resolves only once the initial snapshot is applied, so
    // callers can rely on scene/revision being current.
    const snapped = new Promise<void>((resolve) => { client.snapshotWaiter = resolve; });
    socket.send(JSON.stringify({
      type: 'hello', v: MP_PROTOCOL_VERSION, name: opts.name,
      ...(opts.role ? { role: opts.role } : {}),
      ...(opts.resumeToken ? { resumeToken: opts.resumeToken } : {}),
      ...(opts.resumeToken ? { freshSeq: opts.freshSeq ?? true } : {}),
    }));
    await welcomed;
    await snapped;
    return client;
  }

  /**
   * Reconnect this client instance over a new socket, resuming the
   * session with the same sequence space and resending every unacked
   * intent with its original seq/idempotency key (exactly-once).
   */
  async reconnect(socket: ClientSocket): Promise<void> {
    if (!this.welcome) throw new Error('cannot reconnect before first join');
    this.socket = socket;
    this.closed = false;
    this.bindSocket(socket);
    const welcomed = new Promise<WelcomeMessage>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('reconnect timeout')), 15000);
      this.welcomeWaiter = (w) => { clearTimeout(timer); resolve(w); };
      this.joinRejecter = (e) => { clearTimeout(timer); reject(e); };
    });
    const snapped = new Promise<void>((resolve) => { this.snapshotWaiter = resolve; });
    socket.send(JSON.stringify({
      type: 'hello', v: MP_PROTOCOL_VERSION, name: this.joinName,
      resumeToken: this.welcome.resumeToken, freshSeq: false,
    }));
    await welcomed;
    await snapped;
    const unacked = [...this.sentIntents.values()].sort((a, b) => a.seq - b.seq);
    for (const s of unacked) {
      s.sentAtMs = this.now();
      socket.send(s.wire);
    }
  }

  private welcomeWaiter: ((w: WelcomeMessage) => void) | null = null;
  private joinRejecter: ((e: Error) => void) | null = null;
  private snapshotWaiter: (() => void) | null = null;

  get playerId(): string { return this.welcome?.playerId ?? ''; }
  get role(): MpRole { return this.welcome?.role ?? 'spectator'; }
  get resumeToken(): string { return this.welcome?.resumeToken ?? ''; }
  get players(): PlayerInfo[] { return this.session?.players ?? []; }
  get quests(): QuestProgress[] { return this.session?.quests ?? []; }
  get win(): boolean { return this.session?.win ?? false; }

  onEvent(cb: (e: SessionEvent) => void): void { this.eventCbs.push(cb); }

  /** Server error notices (incl. anti-cheat AC_* codes). Messages are
   *  deliberately generic — detection details never reach clients. */
  onError(cb: (e: { code: string; message: string }) => void): void { this.errorCbs.push(cb); }

  onKicked(cb: (reason: string) => void): void { this.kickedCbs.push(cb); }
  onFrame(cb: (f: FrameMessage) => void): void { this.frameCbs.push(cb); }
  onClose(cb: () => void): void { this.closeCbs.push(cb); }

  /** Scene mirror hash (convergence checks vs server stateHash). */
  sceneHash(): string {
    return this.scene ? sha256Hex(canonicalStringify(this.scene)).slice(0, 32) : '';
  }

  private nextIdem(): string { return `c${++this.idemSeq}-${this.clientNonce}`; }

  private transmit(seq: number, idemKey: string, wire: string): void {
    this.sentIntents.set(seq, { seq, idemKey, wire, sentAtMs: this.now() });
    this.socket.send(wire);
  }

  /** Resend the oldest unacked intent when it looks lost (gap filler). */
  private maybeResend(): void {
    if (this.closed || !this.sentIntents.size) return;
    let oldest: SentIntent | null = null;
    for (const s of this.sentIntents.values()) if (!oldest || s.seq < oldest.seq) oldest = s;
    if (oldest && this.now() - oldest.sentAtMs > 250) {
      oldest.sentAtMs = this.now();
      this.socket.send(oldest.wire);
    }
  }

  private sendIntent(kind: string, payload: Record<string, unknown>): Promise<IntentResult> {
    const idemKey = this.nextIdem();
    const seq = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(idemKey, { resolve, reject });
      this.transmit(seq, idemKey, JSON.stringify({ type: 'intent', seq, idemKey, kind, payload, clientTimeMs: this.now() }));
      setTimeout(() => {
        if (this.pending.delete(idemKey)) reject(new Error(`intent ${kind} timeout`));
      }, 15000);
    });
  }

  /**
   * Movement input (fire-and-forget; confirmation arrives via frame
   * ackSeq). The direction is normalized to unit length here: the wire
   * protocol bounds components to +-1.5 and the server speed-caps, so
   * callers may pass raw target deltas safely.
   */
  move(dirX: number, dirZ: number, sprint = false, yaw?: number): void {
    const len = Math.hypot(dirX, dirZ);
    const nx = len > 1 ? dirX / len : dirX;
    const nz = len > 1 ? dirZ / len : dirZ;
    const idemKey = this.nextIdem();
    const seq = ++this.seq;
    this.transmit(seq, idemKey, JSON.stringify({
      type: 'intent', seq, idemKey, kind: 'move', clientTimeMs: this.now(),
      payload: { dirX: nx, dirZ: nz, ...(sprint ? { sprint } : {}), ...(yaw !== undefined ? { yaw } : {}) },
    }));
    // Local prediction: integrate own avatar immediately; reconciled on frames.
    const serverPos = this.session?.avatars.find((a) => a.playerId === this.playerId)?.pos;
    if (serverPos) {
      this.predicted = { pos: { ...(this.predicted?.pos ?? serverPos) }, input: { dirX: nx, dirZ: nz, sprint }, atMs: this.now() };
    }
  }

  interact(entityId: string): Promise<IntentResult> {
    return this.sendIntent('interact', { entityId });
  }

  edit(commandType: string, params: Record<string, unknown>): Promise<IntentResult> {
    return this.sendIntent('edit', { commandType, params });
  }

  rpc(name: string, args?: Record<string, unknown>): Promise<IntentResult> {
    return this.sendIntent('rpc', { name, ...(args ? { args } : {}) });
  }

  requestResync(): void {
    this.socket.send(JSON.stringify({ type: 'resync', haveRevision: this.revision }));
  }

  ping(): Promise<number> {
    const t = this.now();
    return new Promise((resolve) => {
      this.pongWaiter = () => resolve(this.now() - t);
      this.socket.send(JSON.stringify({ type: 'ping', t }));
      setTimeout(() => resolve(-1), 5000);
    });
  }
  private pongWaiter: (() => void) | null = null;

  close(): void {
    try { this.socket.send(JSON.stringify({ type: 'leave' })); } catch { /* dead */ }
    this.socket.close();
  }

  /** Remote avatar positions interpolated to (now - INTERP_DELAY_MS). */
  interpolatedAvatars(nowMs: number = this.now()): { playerId: string; pos: Vec3 }[] {
    const renderAt = nowMs - INTERP_DELAY_MS;
    const out: { playerId: string; pos: Vec3 }[] = [];
    for (const [playerId, buf] of this.avatarBuffers) {
      if (!buf.length) continue;
      let pos: Vec3;
      if (renderAt <= buf[0]!.atMs) pos = buf[0]!.pos;
      else if (renderAt >= buf[buf.length - 1]!.atMs) {
        const last = buf[buf.length - 1]!;
        const ahead = Math.min(0.1, (renderAt - last.atMs) / 1000);
        pos = { x: last.pos.x + last.vel.x * ahead, y: last.pos.y, z: last.pos.z + last.vel.z * ahead };
      } else {
        let i = 0;
        while (i < buf.length - 1 && buf[i + 1]!.atMs < renderAt) i++;
        const a = buf[i]!, b = buf[i + 1]!;
        const t = (renderAt - a.atMs) / Math.max(1, b.atMs - a.atMs);
        pos = { x: a.pos.x + (b.pos.x - a.pos.x) * t, y: a.pos.y + (b.pos.y - a.pos.y) * t, z: a.pos.z + (b.pos.z - a.pos.z) * t };
      }
      out.push({ playerId, pos });
    }
    return out;
  }

  /** Own avatar: predicted position (server position when prediction is off/stale). */
  predictedSelfPos(nowMs: number = this.now()): Vec3 | null {
    const serverPos = this.session?.avatars.find((a) => a.playerId === this.playerId)?.pos ?? null;
    if (!this.predicted || !serverPos) return serverPos;
    const dt = Math.min(0.25, Math.max(0, (nowMs - this.predicted.atMs) / 1000));
    const { dirX, dirZ, sprint } = this.predicted.input;
    const len = Math.hypot(dirX, dirZ);
    const speed = WALK_SPEED * (sprint ? SPRINT_MULT : 1);
    const nx = len > 1e-6 ? dirX / Math.max(1, len) : 0;
    const nz = len > 1e-6 ? dirZ / Math.max(1, len) : 0;
    const predicted = {
      x: this.predicted.pos.x + nx * speed * dt,
      y: serverPos.y,
      z: this.predicted.pos.z + nz * speed * dt,
    };
    // Reconcile: large divergence (collision/teleport) snaps to server.
    if (Math.hypot(predicted.x - serverPos.x, predicted.z - serverPos.z) > 1.5) return serverPos;
    return predicted;
  }

  private onMessage(data: string): void {
    const parsed = parseServerMessage(data);
    if (!parsed.ok) { this.lastError = parsed.message; return; }
    const msg = parsed.msg;
    switch (msg.type) {
      case 'welcome': {
        this.welcome = msg;
        const waiter = this.welcomeWaiter;
        this.welcomeWaiter = null;
        this.joinRejecter = null;
        waiter?.(msg);
        return;
      }
      case 'snapshot': {
        this.scene = msg.scene;
        this.revision = msg.revision;
        this.session = msg.session;
        this.recordAvatars(msg.session.avatars, msg.session.tick);
        const waiter = this.snapshotWaiter;
        this.snapshotWaiter = null;
        waiter?.();
        this.maybeResend();
        return;
      }
      case 'frame':
        this.onFrameMsg(msg);
        return;
      case 'intentResult': {
        const r = msg as IntentResultMessage;
        this.sentIntents.delete(r.seq);
        this.ackedSeq = Math.max(this.ackedSeq, r.seq);
        const p = this.pending.get(r.idemKey);
        if (p) {
          this.pending.delete(r.idemKey);
          // A duplicate carries the original outcome: resolve with it.
          const status = r.status === 'duplicate'
            ? (r.revision !== undefined ? 'committed' : 'rejected')
            : r.status;
          p.resolve({
            status,
            ...(r.revision !== undefined ? { revision: r.revision } : {}),
            ...(r.code ? { code: r.code } : (r.status === 'duplicate' && r.revision === undefined ? { code: 'MP_SEQ_GAP' } : {})),
            ...(r.message ? { message: r.message } : {}),
            ...(r.data ? { data: r.data } : {}),
          });
        }
        return;
      }
      case 'pong':
        this.pongWaiter?.();
        this.pongWaiter = null;
        return;
      case 'error': {
        this.lastError = `${msg.code}: ${msg.message}`;
        for (const cb of this.errorCbs) cb({ code: msg.code, message: msg.message });
        const rejecter = this.joinRejecter;
        if (rejecter) { this.joinRejecter = null; this.welcomeWaiter = null; rejecter(new Error(this.lastError)); }
        return;
      }
      case 'kicked':
        this.kickedReason = msg.reason;
        for (const cb of this.kickedCbs) cb(msg.reason);
        return;
    }
  }

  private onFrameMsg(frame: FrameMessage): void {
    const ack = frame.ackSeq[this.playerId];
    if (typeof ack === 'number' && ack > this.ackedSeq) {
      this.ackedSeq = ack;
      for (const seq of [...this.sentIntents.keys()]) if (seq <= ack) this.sentIntents.delete(seq);
    }
    this.maybeResend();
    if (frame.snapshotRequired) { this.requestResync(); return; }
    if (this.scene && frame.sceneChanges.length) {
      let scene = this.scene;
      for (const change of frame.sceneChanges) {
        if (change.revision === this.revision + 1) {
          scene = applyDelta(scene, change.delta);
          this.revision = change.revision;
        } else if (change.revision > this.revision + 1) {
          this.requestResync();
          return;
        }
      }
      this.scene = scene;
    }
    if (!this.session) return;
    this.session.tick = frame.tick;
    this.session.avatars = frame.avatars;
    this.session.npcs = frame.npcs;
    if (frame.inventory) this.session.inventory = frame.inventory;
    if (frame.quests) this.session.quests = frame.quests;
    if (frame.players) this.session.players = frame.players;
    if (frame.win !== undefined) this.session.win = frame.win;
    this.recordAvatars(frame.avatars, frame.tick);
    // Prediction reconciliation anchor.
    const self = frame.avatars.find((a) => a.playerId === this.playerId);
    if (self && this.predicted) {
      this.predicted.pos = { ...self.pos };
      this.predicted.atMs = this.now();
    }
    for (const e of frame.events) {
      this.events.push(e);
      for (const cb of this.eventCbs) cb(e);
    }
    for (const cb of this.frameCbs) cb(frame);
  }

  private recordAvatars(avatars: AvatarState[], tick: number): void {
    const atMs = this.now();
    for (const a of avatars) {
      const buf = this.avatarBuffers.get(a.playerId) ?? [];
      buf.push({ atMs, pos: a.pos, vel: a.vel });
      while (buf.length > 40) buf.shift();
      this.avatarBuffers.set(a.playerId, buf);
    }
    void tick;
  }

  get isClosed(): boolean { return this.closed; }
  get npcs(): NpcState[] { return this.session?.npcs ?? []; }
}

/** Adapt a native WebSocket (browser) to ClientSocket. */
export function nativeWebSocketAdapter(ws: WebSocket): ClientSocket {
  const msgCbs: ((d: string) => void)[] = [];
  const closeCbs: (() => void)[] = [];
  ws.addEventListener('message', (ev) => { for (const cb of msgCbs) cb(String(ev.data)); });
  ws.addEventListener('close', () => { for (const cb of closeCbs) cb(); });
  return {
    send: (d) => { if (ws.readyState === WebSocket.OPEN) ws.send(d); },
    close: () => ws.close(),
    onMessage: (cb) => { msgCbs.push(cb); },
    onClose: (cb) => { closeCbs.push(cb); },
  };
}
