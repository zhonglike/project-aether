// M34 Core Host embedding: the multiplayer server lives in the Core
// Host process (the single-writer authority). This module implements
// the AuthorityAdapter over the CommandExecutor — the only path from
// network intents to scene state is an M0 command submission — and
// manages TCP/WebSocket listeners plus restart autostart.
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CommandExecutor } from '@aether/engine-core';
import {
  MultiplayerServer, listenTcp, listenWs,
  type AuthorityAdapter, type MpRole, type TransportListener,
} from '@aether/multiplayer';

export interface MultiplayerStartOptions {
  tcpPort?: number;
  wsPort?: number;
  /** Bind host; loopback by default, '0.0.0.0' for LAN (explicit). */
  host?: string;
  maxPlayers?: number;
  hostPlayerName?: string;
  transports?: ('tcp' | 'ws')[];
  /** G13 anti-cheat (enabled by default; competitive/viewRadius opt-in). */
  anticheat?: { competitive?: boolean; viewRadius?: number; rules?: unknown };
}

interface MultiplayerConfig {
  enabled: boolean;
  tcpPort?: number;
  wsPort?: number;
  host?: string;
  maxPlayers?: number;
  hostPlayerName?: string;
  transports?: ('tcp' | 'ws')[];
}

export interface MultiplayerHostDeps {
  executor: CommandExecutor;
  sceneDir: string;
  sceneId: string;
  fencingEpoch: () => number;
  assertOwned: () => void;
  /** Called with every M0 submit result (checkpoint counting, authority-loss exit). */
  onSubmitResult: (result: { status?: string; code?: string }) => void;
  audit: (entry: Record<string, unknown>) => void;
}

export class MultiplayerHost {
  private server: MultiplayerServer | null = null;
  private listeners: TransportListener[] = [];
  private bound: { tcp?: { host: string; port: number }; ws?: { host: string; port: number } } = {};
  private configPath: string;

  constructor(private deps: MultiplayerHostDeps) {
    this.configPath = path.join(deps.sceneDir, 'multiplayer-config.json');
  }

  private authority(): AuthorityAdapter {
    const { executor } = this.deps;
    return {
      submitCommand: async (actor, type, params, commandId) => {
        this.deps.assertOwned();
        const r = await executor.submit({
          commandId, actor, baseRevision: executor.currentRevision, type, params,
        });
        this.deps.onSubmitResult(r);
        return r.status === 'committed'
          ? { status: 'committed', revision: r.revision }
          : { status: 'rejected', code: r.code, message: r.message };
      },
      getState: () => executor.getState(),
      getRevision: () => executor.currentRevision,
      getChangesSince: (rev) => executor.getChangesSince(rev),
      grant: async (actor, capability) => { await executor.grantPermission(actor, capability); },
      revoke: async (actor, capability) => { await executor.revokePermission(actor, capability); },
      fencingEpoch: () => this.deps.fencingEpoch(),
      stateHash: () => executor.getStateHash(),
      sceneId: () => this.deps.sceneId,
    };
  }

  async start(opts: MultiplayerStartOptions = {}): Promise<Record<string, unknown>> {
    if (this.server) return this.status();
    const host = opts.host ?? '127.0.0.1';
    const transports: ('tcp' | 'ws')[] = opts.transports?.length ? opts.transports : ['tcp', 'ws'];
    const server = new MultiplayerServer({
      authority: this.authority(),
      persistDir: this.deps.sceneDir,
      ...(opts.hostPlayerName ? { hostPlayerName: opts.hostPlayerName } : {}),
      ...(opts.maxPlayers ? { maxPlayers: opts.maxPlayers } : {}),
      anticheat: {
        competitive: opts.anticheat?.competitive === true,
        viewRadius: opts.anticheat?.viewRadius ?? 0,
        ...(opts.anticheat?.rules !== undefined ? { rules: opts.anticheat.rules } : {}),
      },
    });
    const listeners: TransportListener[] = [];
    const bound: MultiplayerHost['bound'] = {};
    try {
      if (transports.includes('tcp')) {
        const l = await listenTcp(opts.tcpPort ?? 0, host);
        l.onConnection((c) => server.attach(c));
        listeners.push(l);
        bound.tcp = { host, port: l.port! };
      }
      if (transports.includes('ws')) {
        const l = await listenWs(opts.wsPort ?? 0, host);
        l.onConnection((c) => server.attach(c));
        listeners.push(l);
        bound.ws = { host, port: l.port! };
      }
    } catch (e) {
      for (const l of listeners) await l.close().catch(() => undefined);
      throw e;
    }
    server.start();
    this.server = server;
    this.listeners = listeners;
    this.bound = bound;
    this.writeConfig({
      enabled: true,
      ...(bound.tcp ? { tcpPort: bound.tcp.port } : {}),
      ...(bound.ws ? { wsPort: bound.ws.port } : {}),
      host,
      ...(opts.maxPlayers ? { maxPlayers: opts.maxPlayers } : {}),
      ...(opts.hostPlayerName ? { hostPlayerName: opts.hostPlayerName } : {}),
      transports,
    });
    this.deps.audit({ event: 'multiplayer.start', tcp: bound.tcp, ws: bound.ws, epoch: this.deps.fencingEpoch() });
    return this.status();
  }

  async stop(): Promise<Record<string, unknown>> {
    await this.shutdownListeners();
    this.writeConfig({ enabled: false });
    this.deps.audit({ event: 'multiplayer.stop' });
    return this.status();
  }

  /** Process shutdown: stop serving but keep the enabled config so a restarted Host re-listens. */
  async shutdown(): Promise<void> {
    await this.shutdownListeners();
  }

  private async shutdownListeners(): Promise<void> {
    if (this.server) this.server.stop();
    this.server = null;
    for (const l of this.listeners) await l.close().catch(() => undefined);
    this.listeners = [];
    this.bound = {};
  }

  status(): Record<string, unknown> {
    if (!this.server) return { running: false, sceneId: this.deps.sceneId, revision: this.deps.executor.currentRevision, fencingEpoch: this.deps.fencingEpoch() };
    return {
      ...this.server.status(),
      tcp: this.bound.tcp ?? null,
      ws: this.bound.ws ?? null,
      addresses: {
        ...(this.bound.tcp ? { tcp: `${this.bound.tcp.host}:${this.bound.tcp.port}` } : {}),
        ...(this.bound.ws ? { ws: `ws://${this.bound.ws.host}:${this.bound.ws.port}/` } : {}),
      },
    };
  }

  async kick(sessionId: string, reason: string): Promise<boolean> {
    if (!this.server) return false;
    const ok = await this.server.kick(sessionId, reason);
    if (ok) this.deps.audit({ event: 'multiplayer.kick', sessionId, reason });
    return ok;
  }

  async setRole(sessionId: string, role: MpRole): Promise<boolean> {
    if (!this.server) return false;
    const ok = await this.server.setRole(sessionId, role);
    if (ok) this.deps.audit({ event: 'multiplayer.role', sessionId, role });
    return ok;
  }

  async revoke(sessionId: string): Promise<boolean> {
    if (!this.server) return false;
    const ok = await this.server.revoke(sessionId);
    if (ok) this.deps.audit({ event: 'multiplayer.revoke', sessionId });
    return ok;
  }

  log(limit = 100): unknown[] {
    return this.server ? this.server.auditLog(limit) : [];
  }

  anticheatStatus(): Record<string, unknown> {
    return this.server ? this.server.anticheatStatus() : { enabled: false };
  }

  anticheatEvidence(limit = 100): unknown[] {
    return this.server ? this.server.anticheatEvidence(limit) : [];
  }

  anticheatExportEvidence(playerId: string): unknown {
    return this.server ? this.server.anticheatExportEvidence(playerId) : null;
  }

  anticheatConfirmBan(playerId: string, adminActor: string): unknown {
    const r = this.server ? this.server.anticheatConfirmBan(playerId, adminActor) : null;
    if (r) this.deps.audit({ event: 'anticheat.ban-confirmed', playerId, adminActor });
    return r;
  }

  anticheatOverturn(playerId: string, adminActor: string, note: string): unknown {
    const r = this.server ? this.server.anticheatOverturn(playerId, adminActor, note) : null;
    if (r) this.deps.audit({ event: 'anticheat.overturn', playerId, adminActor, note });
    return r;
  }

  /**
   * Restart autostart: env AETHER_MP_AUTOSTART=1 (dedicated server)
   * wins; otherwise an enabled multiplayer-config.json from a previous
   * mpStart re-listens on the same ports. Failures are audited, never
   * fatal to the Host.
   */
  async autostart(): Promise<void> {
    try {
      if (process.env['AETHER_MP_AUTOSTART'] === '1') {
        await this.start({
          tcpPort: Number(process.env['AETHER_MP_TCP_PORT'] ?? 0) || 0,
          wsPort: Number(process.env['AETHER_MP_WS_PORT'] ?? 0) || 0,
          host: process.env['AETHER_MP_HOST'] ?? '127.0.0.1',
          ...(process.env['AETHER_MP_HOST_PLAYER'] ? { hostPlayerName: process.env['AETHER_MP_HOST_PLAYER'] } : {}),
        });
        return;
      }
      if (fs.existsSync(this.configPath)) {
        const cfg = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as MultiplayerConfig;
        if (cfg.enabled) {
          await this.start({
            ...(cfg.tcpPort !== undefined ? { tcpPort: cfg.tcpPort } : {}),
            ...(cfg.wsPort !== undefined ? { wsPort: cfg.wsPort } : {}),
            ...(cfg.host ? { host: cfg.host } : {}),
            ...(cfg.maxPlayers ? { maxPlayers: cfg.maxPlayers } : {}),
            ...(cfg.hostPlayerName ? { hostPlayerName: cfg.hostPlayerName } : {}),
            ...(cfg.transports ? { transports: cfg.transports } : {}),
          });
        }
      }
    } catch (e) {
      this.deps.audit({ event: 'multiplayer.autostart-failed', error: e instanceof Error ? e.message : String(e) });
      console.error(`multiplayer autostart failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private writeConfig(cfg: MultiplayerConfig): void {
    try {
      const tmp = this.configPath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
      fs.renameSync(tmp, this.configPath);
    } catch { /* config persistence best-effort */ }
  }
}
