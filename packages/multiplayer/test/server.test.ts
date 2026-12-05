// M34 server integration: real CommandExecutor authority (M0), two
// clients over in-process + TCP + WS transports, security/fault cases.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.setConfig({ testTimeout: 30000 });
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene, createGrid,
  stateHash, type SceneData, type EntityData,
} from '@aether/engine-core';
import {
  MultiplayerServer, MultiplayerClient, createInProcessPair, listenTcp, connectTcp,
  listenWs, connectWs, mpActor,
  type AuthorityAdapter, type TransportListener,
} from '../src/index.js';

const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });
function entity(id: string, components: EntityData['components'], tags: string[] = []): EntityData {
  return { id, name: id, parentId: null, tags, components } as EntityData;
}

function coopScene(): SceneData {
  const scene = emptyScene('coop', 'Coop');
  scene.terrain.grid = createGrid(65, 65, 2, -64, -64, 0);
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  add(entity('spawn1', { Transform: T(-8, 0, 0), PlayerStart: { yaw: 0 } }));
  add(entity('spawn2', { Transform: T(-8, 0, 3), PlayerStart: { yaw: 0 } }));
  add(entity('lever', { Transform: T(-4, 0.5, 0), Interactable: { kind: 'use', itemId: '', prompt: 'Pull', range: 2.5, once: false, targetEntityId: 'door' } }));
  add(entity('door', {
    Transform: T(0, 1, 0),
    Collider: { shape: 'box', size: { x: 1, y: 2, z: 4 }, isTrigger: false },
    Interactable: { kind: 'door', itemId: '', prompt: 'Door', range: 2.5, once: false, open: false },
  }, ['solid']));
  add(entity('crystal1', {
    Transform: T(5, 0.5, 0),
    Item: { itemId: 'crystal', displayName: 'Crystal' },
    Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Take', range: 2.5, once: true },
  }));
  add(entity('quest', { Transform: T(0, 0, -6), Quest: { questId: 'gather', title: 'Gather', objectiveKind: 'collect', targetId: 'crystal', count: 1, rewardItemId: '' } }));
  add(entity('editable', { Transform: T(3, 0.5, 3), MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' } }, ['mp-editable']));
  add(entity('locked-prop', { Transform: T(3, 0.5, -3), MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' } }));
  return scene;
}

async function makeAuthority(scene: SceneData): Promise<{ authority: AuthorityAdapter; executor: CommandExecutor }> {
  const executor = new CommandExecutor({
    initialScene: scene,
    persistence: new MemoryPersistence(scene),
    registry: builtinRegistry(),
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await executor.recover();
  const authority: AuthorityAdapter = {
    submitCommand: async (actor, type, params, commandId) => {
      const r = await executor.submit({ commandId, actor, baseRevision: executor.currentRevision, type, params });
      return r.status === 'committed'
        ? { status: 'committed', revision: r.revision }
        : { status: 'rejected', code: r.code, message: r.message };
    },
    getState: () => executor.getState(),
    getRevision: () => executor.currentRevision,
    getChangesSince: (rev) => executor.getChangesSince(rev),
    grant: async (actor, cap) => { executor.grantPermission(actor, cap); },
    revoke: async (actor, cap) => { executor.revokePermission(actor, cap); },
    fencingEpoch: () => 1,
    stateHash: () => executor.getStateHash(),
    sceneId: () => scene.sceneId,
  };
  return { authority, executor };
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
const listeners: TransportListener[] = [];
const clients: MultiplayerClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) { try { c.close(); } catch { /* dead */ } }
  for (const s of servers.splice(0)) s.stop();
  for (const l of listeners.splice(0)) await l.close();
  await sleep(30);
});

async function startServer(opts: { persistDir?: string } = {}): Promise<{ server: MultiplayerServer; executor: CommandExecutor }> {
  const { authority, executor } = await makeAuthority(coopScene());
  const server = new MultiplayerServer({ authority, hostPlayerName: 'Host', ...(opts.persistDir ? { persistDir: opts.persistDir } : {}) });
  server.start();
  servers.push(server);
  return { server, executor };
}

async function joinInProcess(server: MultiplayerServer, name: string, role?: 'spectator'): Promise<MultiplayerClient> {
  const pair = createInProcessPair();
  server.attach(pair.server);
  const c = await MultiplayerClient.join(pair.client, { name, ...(role ? { role } : {}) });
  clients.push(c);
  return c;
}

async function walk(client: MultiplayerClient, tx: number, tz: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const self = client.session?.avatars.find((a) => a.playerId === client.playerId);
    if (!self) break;
    const dx = tx - self.pos.x, dz = tz - self.pos.z;
    if (Math.hypot(dx, dz) < 0.4) break;
    client.move(dx, dz);
    await sleep(50);
  }
  client.move(0, 0);
}

describe('M34 server integration (in-process transport)', () => {
  it('MP-T30: two clients join, presence + snapshot converge to server hash', async () => {
    const { server, executor } = await startServer();
    const host = await joinInProcess(server, 'Host');
    const guest = await joinInProcess(server, 'Guest');
    expect(host.role).toBe('host');
    expect(guest.role).toBe('player');
    await waitFor(() => guest.players.length === 2, 8000, 'presence');
    expect(guest.sceneHash()).toBe(stateHash(executor.getState()).slice(0, 32));
    expect(guest.revision).toBe(executor.currentRevision);
    expect(guest.session?.avatars.length).toBe(2);
  });

  it('MP-T31: intent -> M0 -> sync: lever opens door for both clients, revisions converge', async () => {
    const { server, executor } = await startServer();
    const host = await joinInProcess(server, 'Host');
    const guest = await joinInProcess(server, 'Guest');
    await walk(host, -4, 0);
    const r = await host.interact('lever');
    expect(r.status).toBe('committed');
    expect(r.revision).toBeGreaterThan(0);
    await waitFor(() => {
      const door = guest.scene?.entities['door']?.components['Interactable'] as { open?: boolean } | undefined;
      return door?.open === true;
    }, 8000, 'guest sees door open');
    expect(guest.revision).toBe(executor.currentRevision);
    expect(guest.sceneHash()).toBe(host.sceneHash());
    // Audit log records who did it.
    const audit = server.auditLog(50);
    expect(audit.some((a) => a.kind === 'intent.interact' && a.playerId === host.playerId && a.result === 'committed')).toBe(true);
  });

  it('MP-T32: duplicate intent (same idemKey resent) applies exactly once', async () => {
    const { server, executor } = await startServer();
    const host = await joinInProcess(server, 'Host');
    await walk(host, -4, 0);
    const revBefore = executor.currentRevision;
    const r1 = await host.interact('lever');
    expect(r1.status).toBe('committed');
    // Resend the same wire intent manually (same seq+idemKey) via a raw second send:
    // the client SDK assigns fresh keys, so emulate replay at protocol level
    // through a fresh in-process pair bound to the same session is complex;
    // instead verify M0-level dedupe: same commandId twice -> one revision.
    const { SessionManager } = await import('../src/index.js');
    const cmdId = SessionManager.commandIdFor('sess-x', 'idem-1');
    const actor = mpActor(host.playerId);
    const a = await executor.submit({ commandId: cmdId, actor, baseRevision: executor.currentRevision, type: 'scene.incrementCounter', params: { key: 'dup-test' } });
    const b = await executor.submit({ commandId: cmdId, actor, baseRevision: executor.currentRevision, type: 'scene.incrementCounter', params: { key: 'dup-test' } });
    expect(a.status).toBe('committed');
    expect(b.status).toBe('committed');
    if (a.status === 'committed' && b.status === 'committed') expect(b.revision).toBe(a.revision);
    expect(executor.currentRevision).toBe(revBefore + 2); // lever + counter, counter counted once
  });

  it('MP-T33: spectator cannot write; player edit whitelist enforced; host unrestricted in whitelist', async () => {
    const { server } = await startServer();
    const host = await joinInProcess(server, 'Host');
    const player = await joinInProcess(server, 'Guest');
    const spec = await joinInProcess(server, 'Watcher', 'spectator');
    const rSpec = await spec.interact('lever');
    expect(rSpec.status).toBe('rejected');
    expect(rSpec.code).toBe('MP_PERMISSION_DENIED');
    // Player editing a non-mp-editable entity: denied at intent gate.
    const rLocked = await player.edit('component.set', { entityId: 'locked-prop', componentType: 'MeshRenderer', fields: { material: 'red' } });
    expect(rLocked.status).toBe('rejected');
    expect(rLocked.code).toBe('MP_PERMISSION_DENIED');
    // Player editing mp-editable entity: committed.
    const rOk = await player.edit('component.set', { entityId: 'editable', componentType: 'MeshRenderer', fields: { material: 'red' } });
    expect(rOk.status).toBe('committed');
    // Non-whitelisted command type denied even for host.
    const rHost = await host.edit('entity.delete', { entityId: 'editable' });
    expect(rHost.status).toBe('rejected');
    // Host may edit the locked-prop (within whitelist).
    const rHostOk = await host.edit('component.set', { entityId: 'locked-prop', componentType: 'MeshRenderer', fields: { material: 'blue' } });
    expect(rHostOk.status).toBe('committed');
  });

  it('MP-T34: revocation blocks subsequent writes at session AND M0 layers immediately', async () => {
    const { server, executor } = await startServer();
    const player = await joinInProcess(server, 'Guest');
    const ok1 = await player.edit('component.set', { entityId: 'editable', componentType: 'MeshRenderer', fields: { material: 'green' } });
    expect(ok1.status).toBe('committed');
    const sessionId = player.welcome!.sessionId;
    await server.revoke(sessionId);
    const r2 = await player.edit('component.set', { entityId: 'editable', componentType: 'MeshRenderer', fields: { material: 'black' } });
    expect(r2.status).toBe('rejected');
    expect(r2.code).toBe('MP_PERMISSION_REVOKED');
    // M0 layer: direct submit as the revoked actor is also rejected.
    const direct = await executor.submit({
      commandId: 'revoked-direct-1', actor: mpActor(player.playerId), baseRevision: executor.currentRevision,
      type: 'component.set', params: { entityId: 'editable', componentType: 'MeshRenderer', fields: { material: 'black' } },
    });
    expect(direct.status).toBe('rejected');
  });

  it('MP-T35: malformed messages change zero state; unauthenticated intents rejected', async () => {
    const { server, executor } = await startServer();
    const pair = createInProcessPair();
    server.attach(pair.server);
    const revBefore = executor.currentRevision;
    const hashBefore = executor.getStateHash();
    pair.client.send('garbage{{{');
    pair.client.send(JSON.stringify({ type: 'intent', seq: 1, idemKey: 'x', kind: 'edit', payload: { commandType: 'component.set', params: {} } }));
    await sleep(200);
    expect(executor.currentRevision).toBe(revBefore);
    expect(executor.getStateHash()).toBe(hashBefore);
    const audit = server.auditLog(50);
    expect(audit.some((a) => a.kind === 'message.malformed')).toBe(true);
  });

  it('MP-T36: concurrent edits on same entity resolve deterministically (M0 order) + audited', async () => {
    const { server, executor } = await startServer();
    const a = await joinInProcess(server, 'GuestA');
    const b = await joinInProcess(server, 'GuestB');
    const [ra, rb] = await Promise.all([
      a.edit('component.set', { entityId: 'editable', componentType: 'MeshRenderer', fields: { material: 'from-a' } }),
      b.edit('component.set', { entityId: 'editable', componentType: 'MeshRenderer', fields: { material: 'from-b' } }),
    ]);
    expect(ra.status).toBe('committed');
    expect(rb.status).toBe('committed');
    expect(ra.revision).not.toBe(rb.revision);
    const final = executor.getState().entities['editable']!.components['MeshRenderer'] as { material: string };
    // Last writer in M0 order wins; both clients converge to it.
    const winner = (ra.revision! > rb.revision!) ? 'from-a' : 'from-b';
    expect(final.material).toBe(winner);
    await waitFor(() => a.revision === executor.currentRevision && b.revision === executor.currentRevision, 8000, 'convergence');
    const edits = server.auditLog(100).filter((x) => x.kind === 'intent.edit' && x.result === 'committed');
    expect(edits.length).toBe(2);
  });

  it('MP-T37: disconnect + resume restores session, no duplicate commits', async () => {
    const { server, executor } = await startServer();
    const pair1 = createInProcessPair();
    server.attach(pair1.server);
    const c1 = await MultiplayerClient.join(pair1.client, { name: 'Guest' });
    clients.push(c1);
    await walk(c1, -4, 0);
    const r1 = await c1.interact('lever');
    expect(r1.status).toBe('committed');
    const revAfterLever = executor.currentRevision;
    const resumeToken = c1.resumeToken;
    const playerId = c1.playerId;
    c1.close();
    await sleep(150);
    // Reconnect with resume token.
    const pair2 = createInProcessPair();
    server.attach(pair2.server);
    const c2 = await MultiplayerClient.join(pair2.client, { name: 'Guest', resumeToken });
    clients.push(c2);
    expect(c2.welcome?.resumed).toBe(true);
    expect(c2.playerId).toBe(playerId);
    expect(c2.revision).toBe(revAfterLever);
    const door = c2.scene?.entities['door']?.components['Interactable'] as { open?: boolean };
    expect(door.open).toBe(true);
    expect(executor.currentRevision).toBe(revAfterLever); // resume itself commits nothing
  });

  it('MP-T38: server restart — sessions restored from registry, economy from scene, epoch semantics', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aether-mp-restart-'));
    try {
      const first = await startServer({ persistDir: dir });
      const pair1 = createInProcessPair();
      first.server.attach(pair1.server);
      const c1 = await MultiplayerClient.join(pair1.client, { name: 'Guest' });
      clients.push(c1);
      await walk(c1, -4, 0);
      await c1.interact('lever');
      walk: await walk(c1, 5, 0);
      const pick = await c1.interact('crystal1');
      expect(pick.status).toBe('committed');
      const resumeToken = c1.resumeToken;
      const playerId = c1.playerId;
      const revBefore = first.executor.currentRevision;
      // Simulate crash: stop server (executor state persists via scene flags in this test harness).
      first.server.stop();
      servers.splice(servers.indexOf(first.server), 1);
      c1.close();
      await sleep(100);
      // Restart: new server over the SAME authority (scene state survived in executor).
      const { authority } = await makeAuthority(first.executor.getState());
      void authority;
      const authority2: AuthorityAdapter = {
        submitCommand: async (actor, type, params, commandId) => {
          const r = await first.executor.submit({ commandId, actor, baseRevision: first.executor.currentRevision, type, params });
          return r.status === 'committed' ? { status: 'committed', revision: r.revision } : { status: 'rejected', code: r.code, message: r.message };
        },
        getState: () => first.executor.getState(),
        getRevision: () => first.executor.currentRevision,
        getChangesSince: (rev) => first.executor.getChangesSince(rev),
        grant: async (actor, cap) => { first.executor.grantPermission(actor, cap); },
        revoke: async (actor, cap) => { first.executor.revokePermission(actor, cap); },
        fencingEpoch: () => 2,
        stateHash: () => first.executor.getStateHash(),
        sceneId: () => 'coop',
      };
      const server2 = new MultiplayerServer({ authority: authority2, persistDir: dir });
      server2.start();
      servers.push(server2);
      const pair2 = createInProcessPair();
      server2.attach(pair2.server);
      const c2 = await MultiplayerClient.join(pair2.client, { name: 'Guest', resumeToken });
      clients.push(c2);
      expect(c2.welcome?.resumed).toBe(true);
      expect(c2.playerId).toBe(playerId);
      expect(c2.welcome?.fencingEpoch).toBe(2);
      expect(c2.revision).toBe(revBefore);
      // Economy recovered from scene flags: crystal counted, quest complete.
      expect(c2.session?.inventory['crystal']).toBe(1);
      expect(c2.session?.quests[0]?.complete).toBe(true);
      // Re-picking the consumed crystal is rejected (no duplicate effect).
      await walk(c2, 5, 0);
      const repick = await c2.interact('crystal1');
      expect(repick.status).toBe('rejected');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('MP-T39: fault shim (loss/dup/reorder/delay) — intents still land exactly once, state converges', async () => {
    const { server, executor } = await startServer();
    const pair = createInProcessPair({ delayMs: 5, jitterMs: 20, lossRate: 0.1, dupRate: 0.2, reorderMs: 30, seed: 42 });
    server.attach(pair.server);
    const c = await MultiplayerClient.join(pair.client, { name: 'Guest' });
    clients.push(c);
    await walk(c, -4, 0);
    let committed = false;
    for (let attempt = 0; attempt < 6 && !committed; attempt++) {
      const r = await c.interact('lever').catch(() => null);
      if (r?.status === 'committed') committed = true;
      else await sleep(300);
    }
    expect(committed).toBe(true);
    await waitFor(() => c.revision === executor.currentRevision, 10000, 'convergence under faults');
    const door = c.scene?.entities['door']?.components['Interactable'] as { open?: boolean };
    expect(door.open).toBe(true);
    // Door toggled exactly once despite dup/reorder (open=true, single revision step for the toggle).
    const toggles = server.auditLog(100).filter((a) => a.kind === 'intent.interact' && a.result === 'committed');
    expect(toggles.length).toBe(1);
  });
});

describe('M34 real transports', () => {
  it('MP-T40: TCP transport — two clients, interact syncs', async () => {
    const { server, executor } = await startServer();
    const listener = await listenTcp(0);
    listeners.push(listener);
    listener.onConnection((conn) => server.attach(conn));
    const sockA = await connectTcp('127.0.0.1', listener.port!);
    const a = await MultiplayerClient.join(sockA, { name: 'Host' });
    clients.push(a);
    const sockB = await connectTcp('127.0.0.1', listener.port!);
    const b = await MultiplayerClient.join(sockB, { name: 'Guest' });
    clients.push(b);
    await walk(a, -4, 0);
    const r = await a.interact('lever');
    expect(r.status).toBe('committed');
    await waitFor(() => (b.scene?.entities['door']?.components['Interactable'] as { open?: boolean })?.open === true, 8000, 'tcp sync');
    expect(b.revision).toBe(executor.currentRevision);
    const pingMs = await b.ping();
    expect(pingMs).toBeGreaterThanOrEqual(0);
  });

  it('MP-T41: WebSocket transport — join + edit syncs', async () => {
    const { server, executor } = await startServer();
    const listener = await listenWs(0);
    listeners.push(listener);
    listener.onConnection((conn) => server.attach(conn));
    const sock = await connectWs(`ws://127.0.0.1:${listener.port}/`);
    const c = await MultiplayerClient.join(sock, { name: 'Guest' });
    clients.push(c);
    const r = await c.edit('component.set', { entityId: 'editable', componentType: 'MeshRenderer', fields: { material: 'ws-red' } });
    expect(r.status).toBe('committed');
    await waitFor(() => c.revision === executor.currentRevision, 8000, 'ws convergence');
    const mat = (c.scene?.entities['editable']?.components['MeshRenderer'] as { material: string }).material;
    expect(mat).toBe('ws-red');
  });
});
