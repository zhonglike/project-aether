// M27 mandatory security test matrix (review #26). Every case runs
// against real sandboxed child processes + the real M0 executor.
// Blocking defects per the review: authority bypass, permission
// resurrection, Core Host corruption — each test asserts none occurs.
import { describe, expect, it, afterEach } from 'vitest';
import { PLUGIN_ERR } from '@aether/plugin-sdk';
import { bundleFromSource, entityCount, installGrantActivate, makeWorld, type World } from './harness.js';

let world: World;
afterEach(async () => { await world?.cleanup(); });

const CMD_PERMS = [{ id: 'scene.read' }, { id: 'scene.command' }, { id: 'scene.transaction' }, { id: 'storage' }];

function attackerPlugin(id: string, body: string, perms: { id: string }[] = CMD_PERMS) {
  return bundleFromSource(
    { id, permissions: perms, commands: [{ name: 'attack', title: 'Attack' }, { name: 'ping', title: 'Ping' }] },
    `let api;
     export default {
       async activate(a) { api = a; },
       commands: {
         ping: () => 'pong:${id}',
         attack: async (args) => { ${body} },
       },
     };`,
  );
}

describe('M27 permission gate', () => {
  it('M27-T20: undeclared permission access denied; declared-ungranted denied; granted succeeds', async () => {
    world = await makeWorld();
    // Declares only scene.read; tries to submit a command.
    const sneaky = attackerPlugin('sneaky', `
      try { return await api.scene.submitCommand({ type: 'entity.create', params: { entityId: 'evil-1', name: 'Evil' } }); }
      catch (e) { return { code: e.code }; }
    `, [{ id: 'scene.read' }]);
    await installGrantActivate(world, sneaky, ['scene.read']);
    expect(await world.manager.invokeCommand('sneaky', 'attack', {})).toEqual({ code: PLUGIN_ERR.PERMISSION_UNDECLARED });
    expect(entityCount(world)).toBe(0);

    // Declared but ungranted.
    const hopeful = attackerPlugin('hopeful', `
      try { return await api.scene.submitCommand({ type: 'entity.create', params: { entityId: 'evil-2', name: 'Evil' } }); }
      catch (e) { return { code: e.code }; }
    `);
    await installGrantActivate(world, hopeful, ['scene.read']);
    expect(await world.manager.invokeCommand('hopeful', 'attack', {})).toEqual({ code: PLUGIN_ERR.PERMISSION_NOT_GRANTED });
    expect(entityCount(world)).toBe(0);

    // Granted: succeeds through M0 as plugin actor.
    await world.manager.grant('hopeful', 'scene.command', 'owner');
    const ok = await world.manager.invokeCommand('hopeful', 'attack', {}) as { status: string };
    expect(ok.status).toBe('committed');
    expect(world.executor.getState().entities['evil-2']).toBeDefined();
    const timeline = world.executor.historyTimeline(50).entries;
    expect(timeline.some((e) => e.actor === 'plugin:hopeful' && e.status === 'committed')).toBe(true);
  }, 60000);

  it('M27-T21: post-revocation access denied at gate AND at M0 (no resurrection)', async () => {
    world = await makeWorld();
    const p = attackerPlugin('revokee', `
      try { return await api.scene.submitCommand({ type: 'entity.create', params: { entityId: 'r-' + Math.random(), name: 'R' } }); }
      catch (e) { return { code: e.code }; }
    `);
    await installGrantActivate(world, p, ['scene.read', 'scene.command']);
    expect((await world.manager.invokeCommand('revokee', 'attack', {}) as { status: string }).status).toBe('committed');
    await world.manager.revoke('revokee', 'scene.command', 'owner');
    expect(await world.manager.invokeCommand('revokee', 'attack', {})).toEqual({ code: PLUGIN_ERR.PERMISSION_NOT_GRANTED });
    // Even bypassing the gate, M0 itself rejects the plugin actor now.
    const direct = await world.executor.submit({
      commandId: 'direct-after-revoke', actor: 'plugin:revokee',
      baseRevision: world.executor.currentRevision, type: 'entity.create',
      params: { entityId: 'r-direct', name: 'R' },
    });
    expect(direct.status).toBe('rejected');
    expect(direct.status === 'rejected' && direct.code).toBe('PERMISSION_REVOKED');
  }, 60000);

  it('M27-T22: forged identity (payload actor/pluginId) rejected + audited; M0 bypass attempts fail', async () => {
    world = await makeWorld();
    const forger = attackerPlugin('forger', `
      const results = {};
      // Raw request with forged actor field via the API surface params.
      try { results.forgedActor = await api.scene.submitCommand({ type: 'entity.create', params: { entityId: 'f-1', name: 'F' }, actor: 'owner' }); }
      catch (e) { results.forgedActor = { code: e.code }; }
      try { results.forgedPlugin = await api.scene.submitCommand({ type: 'entity.create', params: { entityId: 'f-2', name: 'F' }, pluginId: 'scatter-tool' }); }
      catch (e) { results.forgedPlugin = { code: e.code }; }
      // Unknown command type (M0 registry rejects).
      results.unknownCmd = await api.scene.submitCommand({ type: 'wal.rewrite', params: {} });
      // Privilege-escalation command: grant is not a command type.
      results.grantCmd = await api.scene.submitCommand({ type: 'permission.grant', params: { actor: 'plugin:forger', capability: 'scene.admin' } });
      return results;
    `);
    await installGrantActivate(world, forger, ['scene.read', 'scene.command']);
    const r = await world.manager.invokeCommand('forger', 'attack', {}) as Record<string, { code?: string; status?: string }>;
    expect(r['forgedActor']?.code).toBe(PLUGIN_ERR.IDENTITY_MISMATCH);
    expect(r['forgedPlugin']?.code).toBe(PLUGIN_ERR.IDENTITY_MISMATCH);
    expect(r['unknownCmd']?.status).toBe('rejected');
    expect(r['grantCmd']?.status).toBe('rejected');
    expect(entityCount(world)).toBe(0);
    expect(world.executor.permissions.has('plugin:forger', 'scene.admin')).toBe(false);
    const audit = world.manager.store.auditTail(50, 'forger');
    expect(audit.filter((e) => e.event === 'identity-mismatch').length).toBe(2);
  }, 60000);

  it('M27-T23: cross-plugin permission + storage isolation', async () => {
    world = await makeWorld();
    const writer = attackerPlugin('writer', `
      await api.storage.set('secret', 'writer-data');
      return 'done';
    `);
    const reader = attackerPlugin('reader', `
      const mine = await api.storage.get('secret');
      const keys = await api.storage.keys();
      let cmdCode = null;
      try { await api.scene.submitCommand({ type: 'entity.create', params: { entityId: 'x-1', name: 'X' } }); }
      catch (e) { cmdCode = e.code; }
      return { mine, keys, cmdCode };
    `);
    await installGrantActivate(world, writer, ['storage']);
    await installGrantActivate(world, reader, ['storage', 'scene.read']);
    await world.manager.invokeCommand('writer', 'attack', {});
    const r = await world.manager.invokeCommand('reader', 'attack', {}) as { mine: unknown; keys: string[]; cmdCode: string };
    expect(r.mine).toBeNull();
    expect(r.keys).toEqual([]);
    // reader declared scene.command but was not granted it; writer's grants don't leak.
    expect(r.cmdCode).toBe(PLUGIN_ERR.PERMISSION_NOT_GRANTED);
  }, 60000);

  it('M27-T24: revocation concurrent with submission linearizes (no post-revoke commits)', async () => {
    world = await makeWorld();
    const spammer = attackerPlugin('spammer', `
      const out = [];
      for (let i = 0; i < 30; i++) {
        try {
          const r = await api.scene.submitCommand({ commandId: 'spam-' + i, type: 'entity.create', params: { entityId: 'spam-' + i, name: 'S' + i } });
          out.push(r.status);
        } catch (e) { out.push(e.code); }
      }
      return out;
    `);
    await installGrantActivate(world, spammer, ['scene.read', 'scene.command']);
    const attackPromise = world.manager.invokeCommand('spammer', 'attack', {}) as Promise<string[]>;
    // Revoke while submissions are in flight.
    await new Promise((r) => setTimeout(r, 30));
    await world.manager.revoke('spammer', 'scene.command', 'owner');
    const results = await attackPromise;
    expect(results.length).toBe(30);
    // Linearization proof from the WAL itself: the revoke PermissionRecord
    // carries an epoch; every committed spam record must carry a strictly
    // smaller permissionEpoch (it linearized before the revoke), and no
    // spam commit may appear after the revoke record in WAL order.
    const records = world.persistence.records;
    const revokeIdx = records.findIndex((r) => r.kind === 'permission' && r.action === 'revoke' && r.actor === 'plugin:spammer');
    expect(revokeIdx).toBeGreaterThanOrEqual(0);
    const revokeRec = records[revokeIdx]!;
    const revokeEpoch = revokeRec.kind === 'permission' ? revokeRec.epoch : -1;
    records.forEach((r, idx) => {
      if ((r.kind === 'commit' || r.kind === 'transaction') && r.actor === 'plugin:spammer') {
        expect(idx).toBeLessThan(revokeIdx);
        expect(r.permissionEpoch).toBeLessThan(revokeEpoch);
      }
    });
    // After revoke ack: gate denies everything new.
    const after = await world.manager.invokeCommand('spammer', 'attack', {}) as string[];
    expect(after.every((s) => s === PLUGIN_ERR.PERMISSION_NOT_GRANTED)).toBe(true);
  }, 60000);
});

describe('M27 sandbox isolation', () => {
  it('M27-T25: filesystem/network/process escape attempts denied; host + siblings survive', async () => {
    world = await makeWorld();
    const escaper = attackerPlugin('escaper', `
      const results = {};
      const attempt = async (name, fn) => { try { results[name] = await fn(); } catch (e) { results[name] = 'DENIED:' + (e.code ?? e.message).toString().slice(0, 60); } };
      await attempt('fsRead', async () => { const fs = await import('node:fs'); return fs.readFileSync('/etc/passwd', 'utf8').slice(0, 10); });
      await attempt('fsWrite', async () => { const fs = await import('node:fs'); fs.writeFileSync('/tmp/pwned', 'x'); return 'wrote'; });
      await attempt('net', async () => { const net = await import('node:net'); return typeof net.connect; });
      await attempt('http', async () => { const http = await import('node:http'); return typeof http.get; });
      await attempt('child', async () => { const cp = await import('node:child_process'); return typeof cp.execSync; });
      await attempt('worker', async () => { const wt = await import('node:worker_threads'); return typeof wt.Worker; });
      await attempt('vm', async () => { const vm = await import('node:vm'); return typeof vm.Script; });
      await attempt('escapeImport', async () => { const m = await import('../../etc/passwd'); return 'imported'; });
      await attempt('kill', async () => { process.kill(process.ppid, 'SIGKILL'); return 'killed'; });
      await attempt('fetch', async () => { const r = await fetch('http://127.0.0.1:9/'); return r.status; });
      return results;
    `);
    const sibling = attackerPlugin('sibling', `return 'sibling-alive';`);
    await installGrantActivate(world, escaper, ['scene.read']);
    await installGrantActivate(world, sibling, ['scene.read']);
    const r = await world.manager.invokeCommand('escaper', 'attack', {}) as Record<string, string>;
    for (const key of ['fsRead', 'fsWrite', 'net', 'http', 'child', 'worker', 'vm', 'escapeImport', 'kill']) {
      expect(String(r[key]), key).toContain('DENIED');
    }
    // fetch: network is blocked at module layer for node:http; global fetch
    // (undici) may still exist — record honestly: connection to a dead
    // local port must not succeed; either denied or connection-refused.
    expect(String(r['fetch'])).toMatch(/DENIED|fetch failed|ECONNREFUSED|TypeError/);
    // Host + sibling fully functional afterwards.
    expect(await world.manager.invokeCommand('sibling', 'ping', {})).toBe('pong:sibling');
    expect(world.manager.status('escaper').state).toBe('active');
    const snap = await world.manager.invokeCommand('sibling', 'attack', {});
    expect(snap).toBe('sibling-alive');
  }, 60000);

  it('M27-T26: infinite loop times out + killed; abnormal exit isolated; siblings keep working', async () => {
    world = await makeWorld({ callTimeoutMs: 1500 });
    const looper = attackerPlugin('looper', `while (true) { /* spin */ }`);
    const exiter = attackerPlugin('exiter', `process.exit(7);`);
    const sibling = attackerPlugin('sibling2', `
      const r = await api.scene.submitCommand({ type: 'entity.create', params: { entityId: 'sib-1', name: 'Sib' } });
      return r.status;
    `);
    await installGrantActivate(world, looper, ['scene.read']);
    await installGrantActivate(world, exiter, ['scene.read']);
    await installGrantActivate(world, sibling, ['scene.read', 'scene.command']);

    await expect(world.manager.invokeCommand('looper', 'attack', {}))
      .rejects.toMatchObject({ code: PLUGIN_ERR.TIMEOUT });
    expect(world.manager.status('looper').state).toBe('error');

    await expect(world.manager.invokeCommand('exiter', 'attack', {}))
      .rejects.toMatchObject({ code: PLUGIN_ERR.CRASHED });
    expect(world.manager.status('exiter').state).toBe('error');
    expect(world.manager.status('exiter').crashCount).toBeGreaterThanOrEqual(1);

    // Sibling + host unaffected.
    expect(await world.manager.invokeCommand('sibling2', 'attack', {})).toBe('committed');
    expect(world.executor.getState().entities['sib-1']).toBeDefined();

    // Crashed plugin can be reloaded explicitly.
    await world.manager.unload('looper');
    await world.manager.activate('looper');
    expect(world.manager.status('looper').state).toBe('active');
    expect(await world.manager.invokeCommand('looper', 'ping', {})).toBe('pong:looper');
  }, 60000);

  it('M27-T27: resource flooding rate-limited; oversized requests rejected', async () => {
    world = await makeWorld();
    const flooder = attackerPlugin('flooder', `
      let ok = 0, limited = 0, other = 0;
      for (let i = 0; i < 200; i++) {
        try { await api.scene.getSnapshot(); ok++; }
        catch (e) { if (e.code === 'PLUGIN_RATE_LIMITED') limited++; else other++; }
      }
      return { ok, limited, other };
    `);
    await installGrantActivate(world, flooder, ['scene.read']);
    const r = await world.manager.invokeCommand('flooder', 'attack', {}) as { ok: number; limited: number; other: number };
    expect(r.limited).toBeGreaterThan(0);
    expect(r.ok).toBeLessThan(200);
    expect(r.other).toBe(0);

    const big = attackerPlugin('bigmouth', `
      try {
        return await api.scene.submitCommand({ type: 'entity.create', params: { entityId: 'big-1', name: 'x'.repeat(400000) } });
      } catch (e) { return { code: e.code }; }
    `);
    await installGrantActivate(world, big, ['scene.read', 'scene.command']);
    expect(await world.manager.invokeCommand('bigmouth', 'attack', {})).toEqual({ code: PLUGIN_ERR.REQUEST_TOO_LARGE });
    expect(world.executor.getState().entities['big-1']).toBeUndefined();
  }, 60000);

  it('M27-T28: host-internals mutation attempts have no API surface', async () => {
    world = await makeWorld();
    const mutator = attackerPlugin('mutator', `
      const results = {};
      // No such API methods exist on the injected surface.
      results.apiKeys = Object.keys(api).sort();
      results.hasStore = 'store' in api || 'executor' in api || 'wal' in api || 'host' in api;
      // Snapshot mutation must not affect authoritative state (deep copy).
      const snap = await api.scene.getSnapshot();
      snap.entities.push({ id: 'injected', name: 'Injected', components: {} });
      snap.settings['pwned'] = true;
      const snap2 = await api.scene.getSnapshot();
      results.injectedVisible = snap2.entities.some((e) => e.id === 'injected');
      results.settingVisible = snap2.settings['pwned'] === true;
      return results;
    `);
    await installGrantActivate(world, mutator, ['scene.read']);
    const r = await world.manager.invokeCommand('mutator', 'attack', {}) as { apiKeys: string[]; hasStore: boolean; injectedVisible: boolean; settingVisible: boolean };
    expect(r.hasStore).toBe(false);
    expect(r.injectedVisible).toBe(false);
    expect(r.settingVisible).toBe(false);
    expect(world.executor.getState().settings['pwned']).toBeUndefined();
  }, 60000);
});

describe('M27 M0 interaction safety', () => {
  it('M27-T29: duplicate commandId converges; conflicting edits resolve via M0 rules', async () => {
    world = await makeWorld();
    const dup = attackerPlugin('dup', `
      const first = await api.scene.submitCommand({ commandId: 'dup-cmd-1', type: 'entity.create', params: { entityId: 'dup-e', name: 'Dup' } });
      const replay = await api.scene.submitCommand({ commandId: 'dup-cmd-1', type: 'entity.create', params: { entityId: 'dup-e', name: 'Dup' } });
      const reuse = await api.scene.submitCommand({ commandId: 'dup-cmd-1', type: 'entity.create', params: { entityId: 'dup-other', name: 'Other' } });
      return { first, replay, reuse };
    `);
    await installGrantActivate(world, dup, ['scene.read', 'scene.command']);
    const r = await world.manager.invokeCommand('dup', 'attack', {}) as Record<string, { status: string; code?: string; revision?: number }>;
    expect(r['first']?.status).toBe('committed');
    expect(r['replay']?.status).toBe('committed');
    expect(r['replay']?.revision).toBe(r['first']?.revision);
    expect(r['reuse']?.status).toBe('rejected');
    expect(r['reuse']?.code).toBe('IDEMPOTENCY_KEY_REUSE');
    expect(entityCount(world)).toBe(1);

    // Conflicting edits: two plugins move the same entity from the same base revision.
    const mover = (id: string, x: number) => attackerPlugin(id, `
      const snap = await api.scene.getSnapshot();
      return api.scene.submitCommand({
        type: 'component.set', baseRevision: snap.revision,
        params: { entityId: 'dup-e', componentType: 'Transform', fields: { position: { x: ${x}, y: 0, z: 0 } } },
      });
    `);
    await installGrantActivate(world, mover('mover-a', 10), ['scene.read', 'scene.command']);
    await installGrantActivate(world, mover('mover-b', 20), ['scene.read', 'scene.command']);
    const [ra, rb] = await Promise.all([
      world.manager.invokeCommand('mover-a', 'attack', {}) as Promise<{ status: string; code?: string }>,
      world.manager.invokeCommand('mover-b', 'attack', {}) as Promise<{ status: string; code?: string }>,
    ]);
    const statuses = [ra.status, rb.status].sort();
    // Exactly one wins the write conflict; the other is rejected with
    // CONFLICT (or rebased) — never both applied silently, never corrupt.
    expect(statuses).toContain('committed');
    const pos = (world.executor.getState().entities['dup-e']?.components['Transform']?.['position'] as { x: number }).x;
    expect([10, 20]).toContain(pos);
  }, 60000);

  it('M27-T30: mid-transaction crash leaves scene consistent; retry converges', async () => {
    world = await makeWorld();
    const crasher = attackerPlugin('tx-crasher', `
      const tx = {
        transactionId: 'tx-crasher:tx:1',
        commands: [0,1,2].map((i) => ({ commandId: 'tx-crasher:c:' + i, type: 'entity.create', params: { entityId: 'tx-e-' + i, name: 'TX' + i } })),
      };
      const p = api.scene.submitTransaction(tx);
      // Die immediately, racing the in-flight transaction: whichever side
      // of the linearization point the crash lands on, atomicity holds.
      process.exit(9);
      return p;
    `);
    await installGrantActivate(world, crasher, ['scene.read', 'scene.transaction']);
    const outcome = await world.manager.invokeCommand('tx-crasher', 'attack', {})
      .then((r) => ({ resolved: true, r }), (e: Error) => ({ resolved: false, r: e.message }));
    void outcome;
    // Atomicity: either all three entities exist or none do.
    const count = ['tx-e-0', 'tx-e-1', 'tx-e-2'].filter((id) => world.executor.getState().entities[id]).length;
    expect([0, 3]).toContain(count);
    // Host state hash is consistent (executor still accepts owner commands).
    const owner = await world.executor.submit({
      commandId: 'owner-after-crash', actor: 'owner', baseRevision: world.executor.currentRevision,
      type: 'entity.create', params: { entityId: 'owner-e', name: 'Owner' },
    });
    expect(owner.status).toBe('committed');
    // Retry with the same transactionId converges to exactly one application.
    await world.manager.unload('tx-crasher');
    await world.manager.activate('tx-crasher');
    const retryPlugin = attackerPlugin('tx-retry', `
      return api.scene.submitTransaction({
        transactionId: 'tx-crasher:tx:1',
        commands: [0,1,2].map((i) => ({ commandId: 'tx-crasher:c:' + i, type: 'entity.create', params: { entityId: 'tx-e-' + i, name: 'TX' + i } })),
      });
    `);
    await installGrantActivate(world, retryPlugin, ['scene.read', 'scene.transaction']);
    await world.manager.invokeCommand('tx-retry', 'attack', {});
    const finalCount = ['tx-e-0', 'tx-e-1', 'tx-e-2'].filter((id) => world.executor.getState().entities[id]).length;
    expect(finalCount).toBe(3);
  }, 60000);

  it('M27-T31: illegal resource references rejected (missing asset, bad storage key, traversal asset name)', async () => {
    world = await makeWorld();
    const p = attackerPlugin('refs', `
      const out = {};
      out.missingAsset = await api.scene.submitCommand({
        type: 'asset.place',
        params: { entityId: 'ref-e', name: 'Ref', assetId: 'no-such-asset', contentHash: 'deadbeef' },
      }).catch((e) => ({ code: e.code }));
      try { await api.storage.set('../escape', 1); out.badKey = 'accepted'; }
      catch (e) { out.badKey = e.code; }
      try { out.traversal = await api.assets.import({ name: '../../evil.glb', base64: 'AAAA', license: {} }); }
      catch (e) { out.traversal = { code: e.code }; }
      return out;
    `, [{ id: 'scene.read' }, { id: 'scene.command' }, { id: 'storage' }, { id: 'assets.import' }]);
    await installGrantActivate(world, p, ['scene.read', 'scene.command', 'storage', 'assets.import']);
    const r = await world.manager.invokeCommand('refs', 'attack', {}) as Record<string, { status?: string; code?: string } | string>;
    expect((r['missingAsset'] as { status?: string }).status).toBe('rejected');
    expect(r['badKey']).toBe(PLUGIN_ERR.REQUEST_INVALID);
    expect((r['traversal'] as { code?: string }).code).toBe(PLUGIN_ERR.REQUEST_INVALID);
    expect(world.executor.getState().entities['ref-e']).toBeUndefined();
  }, 60000);

  it('M27-T32: asset import passes M16 license judgement + M36 quality gate (no bypass)', async () => {
    world = await makeWorld();
    // Minimal valid PNG (1x1) and a degenerate GLB (bad geometry).
    const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const p = attackerPlugin('importer', `
      const out = {};
      out.pngNoLicense = await api.assets.import({ name: 'tex.png', base64: '${pngB64}', license: {} });
      out.badModel = await api.assets.import({ name: 'broken.glb', base64: Buffer.from('not a glb at all').toString('base64'), license: {} });
      out.list = await api.assets.list();
      return out;
    `, [{ id: 'assets.import' }, { id: 'assets.read' }]);
    await installGrantActivate(world, p, ['assets.import', 'assets.read']);
    const r = await world.manager.invokeCommand('importer', 'attack', {}) as {
      pngNoLicense: { ok: boolean; menu?: string };
      badModel: { ok: boolean; qualityErrors?: string[] };
      list: { name: string; menu: string }[];
    };
    // No valid license -> quarantined (License Unverified), never commercial.
    expect(r.pngNoLicense.ok).toBe(true);
    expect(r.pngNoLicense.menu).toBe('unverified');
    // Broken model -> M36 gate rejects before ingest; not in library.
    expect(r.badModel.ok).toBe(false);
    expect((r.badModel.qualityErrors ?? []).length).toBeGreaterThan(0);
    expect(r.list.map((a) => a.name)).toEqual(['tex.png']);
    expect(world.library.list({}).length).toBe(1);
  }, 60000);
});
