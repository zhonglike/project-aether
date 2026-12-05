// M27 lifecycle tests: sample plugin (a) clean-environment lifecycle
// install -> grant -> run -> revoke -> disable -> uninstall -> upgrade,
// dependency resolution, transactional upgrade/rollback, restart
// persistence of grants/revocations.
import { describe, expect, it, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PLUGIN_ERR, PluginError } from '@aether/plugin-sdk';
import { PluginManager } from '../src/index.js';
import { SAMPLES_DIR, bundleFromDir, bundleFromSource, entityCount, makeWorld, type World } from './harness.js';

let world: World;
afterEach(async () => { await world?.cleanup(); });

describe('M27 sample plugin lifecycle (scatter-tool)', () => {
  it('M27-T10: install->grant->run->undo->revoke->disable->uninstall', async () => {
    world = await makeWorld();
    const bundle = bundleFromDir(path.join(SAMPLES_DIR, 'scatter-tool'));
    const status = world.manager.install(bundle);
    expect(status.state).toBe('installed');
    expect(status.grantedPermissions).toEqual([]);

    // Default-deny: activation works but commands needing grants fail at the gate.
    await world.manager.activate('scatter-tool');
    await expect(world.manager.invokeCommand('scatter-tool', 'scatter', { count: 4 }))
      .rejects.toMatchObject({ code: PLUGIN_ERR.PERMISSION_NOT_GRANTED });
    expect(entityCount(world)).toBe(0);

    for (const g of ['scene.read', 'scene.transaction', 'scene.undo-own', 'storage', 'ui.panel']) {
      await world.manager.grant('scatter-tool', g, 'owner');
    }
    const run = await world.manager.invokeCommand('scatter-tool', 'scatter', { count: 6, radius: 3 }) as { result: { status: string } };
    expect(run.result.status).toBe('committed');
    expect(entityCount(world)).toBe(6);
    const state = world.executor.getState();
    expect(state.entities['scatter-1-0']?.components['Transform']).toBeDefined();

    // Undo own: one M0 undo removes the whole ring (single transaction).
    const undo = await world.manager.invokeCommand('scatter-tool', 'undo-last', {}) as { status: string };
    expect(undo.status).toBe('committed');
    expect(entityCount(world)).toBe(0);

    // Re-run, then revoke: subsequent runs are denied at the gate.
    await world.manager.invokeCommand('scatter-tool', 'scatter', { count: 3 });
    expect(entityCount(world)).toBe(3);
    await world.manager.revoke('scatter-tool', 'scene.transaction', 'owner');
    await expect(world.manager.invokeCommand('scatter-tool', 'scatter', { count: 3 }))
      .rejects.toMatchObject({ code: PLUGIN_ERR.PERMISSION_NOT_GRANTED });
    expect(entityCount(world)).toBe(3);
    // M0 grant mirrored: scene.edit revoked for the plugin actor.
    expect(world.executor.permissions.has('plugin:scatter-tool', 'scene.edit')).toBe(true); // undo-own still granted
    await world.manager.revoke('scatter-tool', 'scene.undo-own', 'owner');
    expect(world.executor.permissions.has('plugin:scatter-tool', 'scene.edit')).toBe(false);

    // Disable (deactivate) then uninstall.
    const deactivated = await world.manager.deactivate('scatter-tool');
    expect(deactivated.state).toBe('inactive');
    await expect(world.manager.invokeCommand('scatter-tool', 'scatter', {}))
      .rejects.toMatchObject({ code: PLUGIN_ERR.NOT_ACTIVE });
    await world.manager.uninstall('scatter-tool');
    expect(world.manager.listStatuses()).toEqual([]);
    expect(fs.existsSync(path.join(world.sceneDir, 'plugins', 'scatter-tool'))).toBe(false);
    // Scene data survives uninstall (plugin edits are ordinary M0 commits).
    expect(entityCount(world)).toBe(3);
    // Audit chain intact and records the lifecycle.
    const chain = world.manager.store.verifyAuditChain();
    expect(chain.ok).toBe(true);
    const events = world.manager.store.auditTail(50, 'scatter-tool').map((e) => e.event);
    expect(events).toContain('install');
    expect(events).toContain('grant');
    expect(events).toContain('revoke');
    expect(events).toContain('uninstall');
  }, 60000);

  it('M27-T11: upgrade is transactional; rollback restores v1; grants pruned to declarations', async () => {
    world = await makeWorld();
    world.manager.install(bundleFromDir(path.join(SAMPLES_DIR, 'scatter-tool')));
    for (const g of ['scene.read', 'scene.transaction', 'storage']) await world.manager.grant('scatter-tool', g, 'owner');
    await world.manager.activate('scatter-tool');
    await world.manager.invokeCommand('scatter-tool', 'scatter', { count: 2 });
    expect(entityCount(world)).toBe(2);

    const upgraded = await world.manager.upgrade(bundleFromDir(path.join(SAMPLES_DIR, 'scatter-tool-v2')));
    expect(upgraded.version).toBe('2.0.0');
    expect(upgraded.state).toBe('installed');
    await world.manager.activate('scatter-tool');
    const run2 = await world.manager.invokeCommand('scatter-tool', 'scatter', { count: 2, rings: 2 }) as { count: number; version: string };
    expect(run2.version).toBe('2.0.0');
    expect(run2.count).toBe(4);
    expect(entityCount(world)).toBe(6);

    const rolled = await world.manager.rollback('scatter-tool');
    expect(rolled.version).toBe('1.0.0');
    expect(rolled.crashCount).toBe(0); // intentional unload during upgrade is not a crash
    await world.manager.activate('scatter-tool');
    const run1 = await world.manager.invokeCommand('scatter-tool', 'scatter', { count: 1 }) as { count: number };
    expect(run1.count).toBe(1);

    // Failed upgrade (broken bundle) leaves current version intact.
    const broken = bundleFromSource(
      { id: 'scatter-tool', version: '3.0.0', permissions: [{ id: 'scene.read' }] },
      'export default { activate() {} }',
    );
    broken.files = {}; // no entry file -> validation failure
    await expect(world.manager.upgrade(broken)).rejects.toBeInstanceOf(PluginError);
    expect(world.manager.status('scatter-tool').version).toBe('1.0.0');
  }, 60000);

  it('M27-T12: grants and revocations persist across manager restart', async () => {
    world = await makeWorld();
    world.manager.install(bundleFromDir(path.join(SAMPLES_DIR, 'scatter-tool')));
    await world.manager.grant('scatter-tool', 'scene.read', 'owner');
    await world.manager.grant('scatter-tool', 'scene.transaction', 'owner');
    await world.manager.revoke('scatter-tool', 'scene.transaction', 'owner');
    await world.manager.shutdown();

    // Fresh manager over the same scene dir + same executor (WAL replay
    // would also restore M0 grants; init() reconciles from the store).
    const manager2 = new PluginManager(world.sceneDir, { authority: world.executor, library: world.library });
    await manager2.init();
    const status = manager2.status('scatter-tool');
    expect(status.grantedPermissions).toEqual(['scene.read']);
    expect(world.executor.permissions.has('plugin:scatter-tool', 'scene.edit')).toBe(false);
    await manager2.activate('scatter-tool');
    await expect(manager2.invokeCommand('scatter-tool', 'scatter', { count: 1 }))
      .rejects.toMatchObject({ code: PLUGIN_ERR.PERMISSION_NOT_GRANTED });
    await manager2.shutdown();
    world.manager = manager2;
  }, 60000);

  it('M27-T13: dependency order, missing dep blocks, cycle detected, version conflict blocks', async () => {
    world = await makeWorld();
    const mk = (id: string, deps?: Record<string, string>, version = '1.0.0') => bundleFromSource(
      { id, version, ...(deps ? { dependencies: deps } : {}), commands: [{ name: 'ping', title: 'Ping' }] },
      `export default { activate(api) { api.log('info', '${id} up'); }, commands: { ping: () => '${id}' } };`,
    );
    world.manager.install(mk('dep-base'));
    world.manager.install(mk('dep-mid', { 'dep-base': '^1.0.0' }));
    world.manager.install(mk('dep-top', { 'dep-mid': '^1.0.0' }));
    await world.manager.activate('dep-top');
    expect(world.manager.status('dep-base').state).toBe('active');
    expect(world.manager.status('dep-mid').state).toBe('active');
    expect(await world.manager.invokeCommand('dep-top', 'ping', {})).toBe('dep-top');

    world.manager.install(mk('dep-needy', { 'dep-ghost': '^1.0.0' }));
    await expect(world.manager.activate('dep-needy')).rejects.toMatchObject({ code: PLUGIN_ERR.DEPENDENCY_MISSING });
    expect(world.manager.status('dep-needy').state).toBe('blocked');

    world.manager.install(mk('dep-a', { 'dep-b': '^1.0.0' }));
    world.manager.install(mk('dep-b', { 'dep-a': '^1.0.0' }));
    await expect(world.manager.activate('dep-a')).rejects.toMatchObject({ code: PLUGIN_ERR.DEPENDENCY_CYCLE });

    world.manager.install(mk('dep-picky', { 'dep-base': '^2.0.0' }));
    await expect(world.manager.activate('dep-picky')).rejects.toMatchObject({ code: PLUGIN_ERR.DEPENDENCY_CONFLICT });
    expect(world.manager.status('dep-picky').blockedReason).toContain('conflict');
  }, 60000);

  it('M27-T14: incompatible SDK range rejected at install; tampered registry fails closed', async () => {
    world = await makeWorld();
    const future = bundleFromSource({ id: 'future-plugin', sdk: '^9.0.0' }, 'export default { activate() {} };');
    expect(() => world.manager.install(future)).toThrowError(PluginError);
    try {
      world.manager.install(future);
      expect.unreachable();
    } catch (e) {
      expect((e as PluginError).code).toBe(PLUGIN_ERR.INCOMPATIBLE);
    }
    // Tamper: hand-edit grants in registry.json -> integrity mismatch -> grants dropped.
    world.manager.install(bundleFromDir(path.join(SAMPLES_DIR, 'scatter-tool')));
    await world.manager.grant('scatter-tool', 'scene.transaction', 'owner');
    await world.manager.shutdown();
    const regPath = path.join(world.sceneDir, 'plugins', 'registry.json');
    const reg = JSON.parse(fs.readFileSync(regPath, 'utf8')) as { grants: Record<string, string[]> };
    reg.grants['scatter-tool'] = ['scene.command', 'scene.transaction', 'assets.import'];
    fs.writeFileSync(regPath, JSON.stringify(reg));
    const manager2 = new PluginManager(world.sceneDir, { authority: world.executor, library: world.library });
    expect(manager2.store.integrityError).toContain('integrity');
    expect(manager2.status('scatter-tool').grantedPermissions).toEqual([]);
    await manager2.init();
    expect(world.executor.permissions.has('plugin:scatter-tool', 'scene.edit')).toBe(false);
    await manager2.shutdown();
    world.manager = manager2;
  }, 60000);
});
