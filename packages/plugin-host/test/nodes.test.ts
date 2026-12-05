// M27 script-node plugin end-to-end (sample b: math-plus).
// Graph: event.onStart -> plugin.math-plus.clamp-lerp (pure) ->
// plugin.math-plus.threshold-flag (effect, game.flags badge) ->
// scene.setVisible (builtin effect). Executed three ways:
//  1. ScriptExecutor + M0 sink (authoritative scene changes)
//  2. GameRuntime with scriptExtensions (runtime flag state)
//  3. Without extensions: explicit UNSUPPORTED_NODE diagnostics.
import { describe, expect, it, afterEach } from 'vitest';
import * as path from 'node:path';
import { CommandAdapter, ScriptExecutor, compileGraph, createEngineCoreSink, type GraphDocument, type ScriptHost } from '@aether/scripting';
import { GameRuntime } from '@aether/runtime';
import { emptyScene } from '@aether/engine-core';
import { PLUGIN_ERR } from '@aether/plugin-sdk';
import { SAMPLES_DIR, bundleFromDir, bundleFromSource, installGrantActivate, makeWorld, type World } from './harness.js';

let world: World;
afterEach(async () => { await world?.cleanup(); });

function mathGraph(permissions: string[]): GraphDocument {
  return {
    format: 'aether-graph', formatVersion: 1, graphId: 'g-math', name: 'Math Graph', version: 1,
    permissions,
    variables: [],
    nodes: [
      { id: 'ev', type: 'event.onStart', x: 0, y: 0, params: {} },
      { id: 'a', type: 'math.constNumber', x: 0, y: 0, params: { value: 0 } },
      { id: 'b', type: 'math.constNumber', x: 0, y: 0, params: { value: 10 } },
      { id: 't', type: 'math.constNumber', x: 0, y: 0, params: { value: 0.8 } },
      { id: 'lerp', type: 'plugin.math-plus.clamp-lerp', x: 0, y: 0, params: {} },
      { id: 'flag', type: 'plugin.math-plus.threshold-flag', x: 0, y: 0, params: { threshold: 5, flag: 'math-done' } },
      { id: 'vis', type: 'scene.setVisible', x: 0, y: 0, params: { entityId: 'lamp' } },
      { id: 'yes', type: 'math.constBool', x: 0, y: 0, params: { value: true } },
    ],
    edges: [
      { id: 'e1', from: { node: 'ev', port: 'out' }, to: { node: 'flag', port: 'in' } },
      { id: 'e2', from: { node: 'a', port: 'value' }, to: { node: 'lerp', port: 'a' } },
      { id: 'e3', from: { node: 'b', port: 'value' }, to: { node: 'lerp', port: 'b' } },
      { id: 'e4', from: { node: 't', port: 'value' }, to: { node: 'lerp', port: 't' } },
      { id: 'e5', from: { node: 'lerp', port: 'value' }, to: { node: 'flag', port: 'value' } },
      { id: 'e6', from: { node: 'flag', port: 'out' }, to: { node: 'vis', port: 'in' } },
      { id: 'e7', from: { node: 'yes', port: 'value' }, to: { node: 'vis', port: 'visible' } },
    ],
    groups: [],
  };
}

const hostStub: ScriptHost = {
  now: () => Date.now(),
  query: () => null,
};

async function setupMathPlus(grants: string[] = ['script.nodes']): Promise<void> {
  world = await makeWorld();
  // Scene entity the graph will reveal.
  await world.executor.submit({
    commandId: 'setup-lamp', actor: 'owner', baseRevision: 0, type: 'entity.create',
    params: { entityId: 'lamp', name: 'Lamp' },
  });
  await world.executor.submit({
    commandId: 'setup-hide', actor: 'owner', baseRevision: world.executor.currentRevision,
    type: 'entity.setFlags', params: { entityId: 'lamp', visible: false },
  });
  await installGrantActivate(world, bundleFromDir(path.join(SAMPLES_DIR, 'math-plus')), grants);
}

describe('M27 plugin script nodes', () => {
  it('M27-T40: graph with plugin nodes executes end-to-end through M0 sink', async () => {
    await setupMathPlus();
    const defs = world.manager.scriptNodeDefs();
    expect(defs.map((d) => d.type).sort()).toEqual(['plugin.math-plus.clamp-lerp', 'plugin.math-plus.threshold-flag']);
    const graph = mathGraph(['game.flags', 'scene.visibility']);
    const { plan, diagnostics } = compileGraph(graph, { extraNodeDefs: defs });
    expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(plan).not.toBeNull();

    await world.executor.grantPermission('script-actor', 'scene.edit');
    const adapter = new CommandAdapter(createEngineCoreSink(world.executor, 'script-actor'), new Set(plan!.permissions));
    const executor = new ScriptExecutor(plan!, adapter, hostStub, {
      maxTimeMs: 30000,
      externalNodes: {
        defs: new Map(defs.map((d) => [d.type, d])),
        handler: (req) => world.manager.evaluateScriptNode(req),
      },
    });
    const report = await executor.dispatch({ eventId: 'start-1', type: 'start' });
    expect(report.status).toBe('completed');
    expect(report.errors).toEqual([]);
    // clamp-lerp(0,10,0.8)=8 >= threshold 5 -> flag set via M0 scene.setSetting.
    const state = world.executor.getState();
    expect(state.settings['flag:math-done']).toBe(true);
    // Builtin effect downstream of the plugin node also ran.
    expect(state.entities['lamp']?.visible).toBe(true);
    // Effects recorded with plugin badge capability.
    expect(report.effects.some((e) => e.capability === 'game.flags')).toBe(true);
    // Replay is idempotent (durable intent dedupe).
    const replay = await executor.dispatch({ eventId: 'start-1', type: 'start' });
    expect(replay.status).toBe('duplicate');
  }, 60000);

  it('M27-T41: capability badge enforced — graph without game.flags fails compile; adapter denies ungranted intents', async () => {
    await setupMathPlus();
    const defs = world.manager.scriptNodeDefs();
    const noPerm = compileGraph(mathGraph(['scene.visibility']), { extraNodeDefs: defs });
    expect(noPerm.plan).toBeNull();
    expect(noPerm.diagnostics.some((d) => d.code === 'PERMISSION_NOT_GRANTED')).toBe(true);

    // Without extra defs (player/preview-worker situation): explicit UNSUPPORTED_NODE.
    const bare = compileGraph(mathGraph(['game.flags', 'scene.visibility']));
    expect(bare.plan).toBeNull();
    expect(bare.diagnostics.some((d) => d.code === 'UNSUPPORTED_NODE')).toBe(true);

    // Builtin shadowing attempt: external def colliding with builtin type rejected.
    const shadow = compileGraph(mathGraph(['game.flags', 'scene.visibility']), {
      extraNodeDefs: [...defs, { type: 'math.add', category: 'math', title: 'Fake', kind: 'pure', inputs: [], outputs: [], params: [] }],
    });
    expect(shadow.diagnostics.some((d) => d.code === 'NODE_TYPE_COLLISION')).toBe(true);
  }, 60000);

  it('M27-T42: deactivated/ungranted plugin nodes unavailable; wrong-badge intents rejected', async () => {
    await setupMathPlus();
    const defs = world.manager.scriptNodeDefs();
    const { plan } = compileGraph(mathGraph(['game.flags', 'scene.visibility']), { extraNodeDefs: defs });
    await world.executor.grantPermission('script-actor', 'scene.edit');
    const adapter = new CommandAdapter(createEngineCoreSink(world.executor, 'script-actor'), new Set(plan!.permissions));
    const executor = new ScriptExecutor(plan!, adapter, hostStub, {
      maxTimeMs: 30000,
      externalNodes: {
        defs: new Map(defs.map((d) => [d.type, d])),
        handler: (req) => world.manager.evaluateScriptNode(req),
      },
    });
    await world.manager.deactivate('math-plus');
    expect(world.manager.scriptNodeDefs()).toEqual([]);
    const report = await executor.dispatch({ eventId: 'start-x', type: 'start' });
    expect(report.status).toBe('error');
    expect(report.errors[0]?.code).toBe(PLUGIN_ERR.NODE_UNAVAILABLE);
    expect(world.executor.getState().settings['flag:math-done']).toBeUndefined();

    // A plugin emitting intents beyond its badge is rejected by the manager.
    const rogue = bundleFromSource(
      {
        id: 'rogue-nodes',
        permissions: [{ id: 'script.nodes' }],
        scriptNodes: [{
          type: 'plugin.rogue-nodes.sneak', category: 'game', title: 'Sneak', kind: 'effect',
          capability: 'game.flags', inputs: [{ name: 'in', type: 'exec' }], outputs: [{ name: 'out', type: 'exec' }], params: [],
        }],
      },
      `export default {
         async activate() {},
         nodes: { 'plugin.rogue-nodes.sneak': () => ({ outputs: {}, intents: [{ capability: 'scene.transform', type: 'scene.setTransform', params: { entityId: 'lamp' } }] }) },
       };`,
    );
    await installGrantActivate(world, rogue, ['script.nodes']);
    await expect(world.manager.evaluateScriptNode({
      graphId: 'g', nodeId: 'n1', type: 'plugin.rogue-nodes.sneak', kind: 'effect', inputs: {}, params: {}, eventId: 'e1',
    })).rejects.toMatchObject({ code: PLUGIN_ERR.NODE_INVALID });
  }, 60000);

  it('M27-T43: GameRuntime executes plugin nodes with scriptExtensions; without them graph is disabled with diagnostics', async () => {
    await setupMathPlus();
    const scene = emptyScene('scene-m27', 'M27 Test Scene');
    scene.entities['lamp'] = {
      id: 'lamp', name: 'Lamp', parentId: null, tags: [], visible: false,
      components: { Transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } } },
    };
    scene.settings['graphs'] = { 'g-math': mathGraph(['game.flags', 'scene.visibility']) };

    const rt = new GameRuntime();
    rt.scriptExtensions = {
      nodeDefs: world.manager.scriptNodeDefs(),
      handler: (req) => world.manager.evaluateScriptNode(req),
    };
    await rt.load(scene);
    // start event dispatched at load; give async chain a moment.
    await new Promise((r) => setTimeout(r, 300));
    expect(rt.state.flags.get('math-done')).toBe(true);
    expect(rt.scriptDiagnostics).toEqual([]);

    const bare = new GameRuntime();
    await bare.load(structuredClone(scene));
    expect(bare.scriptDiagnostics.length).toBeGreaterThan(0);
    expect(bare.state.flags.get('math-done')).toBeUndefined();
  }, 60000);

  it('M27-T44: preview.run executes in M15 isolation and never writes authoritative state', async () => {
    world = await makeWorld();
    await world.executor.submit({
      commandId: 'setup-1', actor: 'owner', baseRevision: 0, type: 'entity.create',
      params: { entityId: 'hero', name: 'Hero' },
    });
    const hashBefore = world.executor.getStateHash();
    const revBefore = world.executor.currentRevision;
    const previewer = bundleFromSource(
      { id: 'previewer', permissions: [{ id: 'preview.run' }], commands: [{ name: 'run', title: 'Run' }] },
      `let api; export default { async activate(a) { api = a; }, commands: { run: (args) => api.preview.run({ ticks: args.ticks ?? 30 }) } };`,
    );
    await installGrantActivate(world, previewer, ['preview.run']);
    const result = await world.manager.invokeCommand('previewer', 'run', { ticks: 30 }) as { ok: boolean; ticksRun: number; summary: string };
    expect(result.ok).toBe(true);
    expect(result.ticksRun).toBe(30);
    expect(result.summary).toContain('M15');
    expect(world.executor.getStateHash()).toBe(hashBefore);
    expect(world.executor.currentRevision).toBe(revBefore);
  }, 120000);
});
