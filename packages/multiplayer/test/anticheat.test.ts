// G13 M34 integration: anti-cheat gate on the real server pipeline.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.setConfig({ testTimeout: 30000 });
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene, createGrid,
  type SceneData, type EntityData,
} from '@aether/engine-core';
import {
  MultiplayerServer, MultiplayerClient, createInProcessPair,
  type AuthorityAdapter,
} from '../src/index.js';
import { scanForLeaks } from '@aether/anticheat';

const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });
function entity(id: string, components: EntityData['components'], tags: string[] = []): EntityData {
  return { id, name: id, parentId: null, tags, components } as EntityData;
}
function scene(): SceneData {
  const s = emptyScene('ac', 'AC');
  s.terrain.grid = createGrid(65, 65, 2, -64, -64, 0);
  s.entities['spawn1'] = entity('spawn1', { Transform: T(-40, 0, 0), PlayerStart: { yaw: 0 } });
  s.entities['spawn2'] = entity('spawn2', { Transform: T(40, 0, 0), PlayerStart: { yaw: 0 } });
  s.entities['secret-vault'] = entity('secret-vault', { Transform: T(30, 0, 30) }, ['hidden']);
  return s;
}
async function makeAuthority(sc: SceneData): Promise<AuthorityAdapter> {
  const executor = new CommandExecutor({
    initialScene: sc, persistence: new MemoryPersistence(sc),
    registry: builtinRegistry(), initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await executor.recover();
  return {
    submitCommand: async (actor, type, params, commandId) => {
      const r = await executor.submit({ commandId, actor, baseRevision: executor.currentRevision, type, params });
      return r.status === 'committed' ? { status: 'committed', revision: r.revision } : { status: 'rejected', code: r.code, message: r.message };
    },
    getState: () => executor.getState(),
    getRevision: () => executor.currentRevision,
    getChangesSince: (rev) => executor.getChangesSince(rev),
    grant: async (actor, cap) => { executor.grantPermission(actor, cap); },
    revoke: async (actor, cap) => { executor.revokePermission(actor, cap); },
    fencingEpoch: () => 1,
    stateHash: () => executor.getStateHash(),
    sceneId: () => sc.sceneId,
  };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, timeoutMs = 8000, what = 'condition'): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`waitFor timeout: ${what}`);
    await sleep(25);
  }
}

const servers: MultiplayerServer[] = [];
const clients: MultiplayerClient[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) { try { c.close(); } catch { /* dead */ } }
  for (const s of servers.splice(0)) s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  await sleep(30);
});

async function startAcServer(opts: { competitive?: boolean; viewRadius?: number; rules?: unknown; persist?: boolean } = {}): Promise<{ server: MultiplayerServer; dir?: string }> {
  const authority = await makeAuthority(scene());
  const dir = opts.persist ? mkdtempSync(join(tmpdir(), 'aether-ac-')) : undefined;
  if (dir) dirs.push(dir);
  const server = new MultiplayerServer({
    authority, hostPlayerName: 'Host',
    ...(dir ? { persistDir: dir } : {}),
    anticheat: {
      competitive: opts.competitive === true,
      viewRadius: opts.viewRadius ?? 0,
      ...(opts.rules !== undefined ? { rules: opts.rules } : {}),
      entityVisibilityOf: (_viewer, entityId) => (entityId === 'secret-vault' ? 'hidden' : 'visible'),
    },
  });
  server.start();
  servers.push(server);
  return { server, ...(dir ? { dir } : {}) };
}

/** Raw protocol client for cheat injection (bypasses SDK normalization). */
class RawClient {
  msgs: Record<string, unknown>[] = [];
  private seq = 0;
  constructor(private sendRaw: (s: string) => void) {}
  static async join(server: MultiplayerServer, name: string): Promise<RawClient> {
    const pair = createInProcessPair();
    server.attach(pair.server);
    const rc = new RawClient((s) => pair.client.send(s));
    pair.client.onMessage((data) => { try { rc.msgs.push(JSON.parse(data) as Record<string, unknown>); } catch { /* ignore */ } });
    rc.sendRaw(JSON.stringify({ type: 'hello', v: 1, name }));
    await waitFor(() => rc.msgs.some((m) => m['type'] === 'welcome'), 8000, 'welcome');
    return rc;
  }
  intent(kind: string, payload: Record<string, unknown>, opts: { seq?: number; idemKey?: string; clientTimeMs?: number } = {}): number {
    const seq = opts.seq ?? ++this.seq;
    if (opts.seq === undefined) this.seq = seq;
    this.sendRaw(JSON.stringify({ type: 'intent', seq, idemKey: opts.idemKey ?? `raw-${seq}`, kind, payload, ...(opts.clientTimeMs !== undefined ? { clientTimeMs: opts.clientTimeMs } : {}) }));
    return seq;
  }
  results(): Record<string, unknown>[] { return this.msgs.filter((m) => m['type'] === 'intentResult'); }
  frames(): Record<string, unknown>[] { return this.msgs.filter((m) => m['type'] === 'frame'); }
  kicked(): boolean { return this.msgs.some((m) => m['type'] === 'kicked'); }
}

describe('G13 M34 integration', () => {
  it('AC-T01: amplified movement input is deterministically rejected with evidence', async () => {
    const { server } = await startAcServer();
    const cheat = await RawClient.join(server, 'Cheater');
    for (let i = 0; i < 3; i++) cheat.intent('move', { dirX: 1.5, dirZ: 1.5 });
    await waitFor(() => server.anticheatEvidence().some((e) => (e as { verdict: string }).verdict === 'AC_SPEED'), 8000, 'AC_SPEED evidence');
    const status = server.anticheatStatus();
    expect(status['evidenceChainOk']).toBe(true);
    // 3 deterministic violations => kick disposition executed.
    await waitFor(() => cheat.kicked(), 8000, 'cheater kicked');
    expect(server.auditLog().some((a) => a.kind === 'anticheat.disposition')).toBe(true);
  });

  it('M34 revocation precedence: revoked edit surfaces MP_PERMISSION_REVOKED, not AC_UNAUTHORIZED', async () => {
    const { server } = await startAcServer();
    const c = await RawClient.join(server, 'Revokee');
    const sessionId = (server.status().players as { sessionId: string; name: string }[]).find((p) => p.name === 'Revokee')!.sessionId;
    await server.revoke(sessionId);
    c.intent('edit', { commandType: 'component.set', params: {} });
    await waitFor(() => c.results().length > 0, 8000, 'edit result');
    expect(c.results().at(-1)!['code']).toBe('MP_PERMISSION_REVOKED');
  });

  it('AC-T05: replayed seq with forged idemKey records AC_REPLAY', async () => {
    const { server } = await startAcServer();
    const c = await RawClient.join(server, 'Replayer');
    c.intent('rpc', { name: 'session.info' }, { seq: 1, idemKey: 'orig' });
    await waitFor(() => c.results().length >= 1, 8000, 'first result');
    c.intent('rpc', { name: 'session.info' }, { seq: 1, idemKey: 'forged' });
    await waitFor(() => server.anticheatEvidence().some((e) => (e as { verdict: string }).verdict === 'AC_REPLAY'), 8000, 'AC_REPLAY evidence');
  });

  it('AC-T07: expired client timestamps are rejected at the gate', async () => {
    const { server } = await startAcServer();
    const c = await RawClient.join(server, 'Stale');
    c.intent('rpc', { name: 'session.info' }, { clientTimeMs: Date.now() - 60000 });
    await waitFor(() => c.results().some((r) => r['code'] === 'AC_EXPIRED'), 8000, 'AC_EXPIRED result');
  });

  it('AC-T11: hidden scene entity and far players never reach the wire', async () => {
    const { server } = await startAcServer({ viewRadius: 10 });
    const pair = createInProcessPair();
    server.attach(pair.server);
    const me = await MultiplayerClient.join(pair.client, { name: 'Viewer' });
    clients.push(me);
    const other = await RawClient.join(server, 'FarAway');
    await sleep(300);
    const wire = JSON.stringify(other.msgs);
    expect(scanForLeaks(JSON.parse(wire), { forbiddenIds: ['secret-vault'] })).toEqual([]);
    // Viewer frames must not contain the far player's avatar (spawn distance 80 > radius 10).
    const myFrames = (me as unknown as { session?: { avatars: { playerId: string }[] } }).session;
    expect(myFrames).toBeDefined();
    const farId = server.playerInfos().find((p) => p.name === 'FarAway')!.playerId;
    expect(myFrames!.avatars.some((a) => a.playerId === farId)).toBe(false);
  });

  it('AC-T19: degraded rules block competitive joins, status reports DEGRADED', async () => {
    const { server } = await startAcServer({ competitive: true, rules: { version: '' } });
    expect(server.anticheatStatus()['health']).toBe('DEGRADED');
    const pair = createInProcessPair();
    server.attach(pair.server);
    const msgs: Record<string, unknown>[] = [];
    pair.client.onMessage((d) => { try { msgs.push(JSON.parse(d) as Record<string, unknown>); } catch { /* ignore */ } });
    pair.client.send(JSON.stringify({ type: 'hello', v: 1, name: 'Hopeful' }));
    await waitFor(() => msgs.some((m) => m['code'] === 'AC_DEGRADED'), 8000, 'AC_DEGRADED');
    expect(server.playerInfos().some((p) => p.name === 'Hopeful')).toBe(false);
  });

  it('AC-T09/T24: ban persists across restart; evidence chain restores and verifies', async () => {
    const first = await startAcServer({ persist: true });
    const cheat = await RawClient.join(first.server, 'PersistentCheat');
    for (let i = 0; i < 3; i++) cheat.intent('move', { dirX: 1.5, dirZ: 1.5 });
    await waitFor(() => cheat.kicked(), 8000, 'kicked at 3 violations');
    // Reconnect under the same identity: disposition state must not whitewash.
    const cheat2 = await RawClient.join(first.server, 'PersistentCheat');
    for (let i = 0; i < 3; i++) cheat2.intent('move', { dirX: 1.5, dirZ: 1.5 });
    await waitFor(() => (first.server.anticheatStatus()['bannedNames'] as string[]).includes('PersistentCheat'), 8000, 'banned');
    first.server.stop();
    servers.splice(servers.indexOf(first.server), 1);
    expect(existsSync(join(first.dir!, 'anticheat-evidence.jsonl'))).toBe(true);
    expect(readFileSync(join(first.dir!, 'anticheat-evidence.jsonl'), 'utf8').trim().split('\n').length).toBeGreaterThan(0);

    const authority = await makeAuthority(scene());
    const server2 = new MultiplayerServer({ authority, hostPlayerName: 'Host', persistDir: first.dir!, anticheat: { competitive: true, viewRadius: 0 } });
    server2.start();
    servers.push(server2);
    expect(server2.anticheatStatus()['evidenceChainOk']).toBe(true);
    expect((server2.anticheatStatus()['bannedNames'] as string[])).toContain('PersistentCheat');
    const pair = createInProcessPair();
    server2.attach(pair.server);
    const msgs: Record<string, unknown>[] = [];
    pair.client.onMessage((d) => { try { msgs.push(JSON.parse(d) as Record<string, unknown>); } catch { /* ignore */ } });
    pair.client.send(JSON.stringify({ type: 'hello', v: 1, name: 'PersistentCheat' }));
    await waitFor(() => msgs.some((m) => m['code'] === 'AC_BANNED'), 8000, 'AC_BANNED on rejoin');
  });

  it('normal co-op play is unaffected by the gate', async () => {
    const { server } = await startAcServer();
    const pair = createInProcessPair();
    server.attach(pair.server);
    const c = await MultiplayerClient.join(pair.client, { name: 'Honest' });
    clients.push(c);
    c.move(1, 0);
    await sleep(250);
    c.move(0, 0);
    const r = await c.rpc('session.info');
    expect(r.status).toBe('committed');
    expect(server.anticheatEvidence().length).toBe(0);
    expect(server.anticheatStatus()['health']).toBe('HEALTHY');
  });
});
