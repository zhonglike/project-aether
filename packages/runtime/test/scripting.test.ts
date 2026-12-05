// M14 runtime integration tests: script graphs drive real gameplay in
// GameRuntime (door/quest chain), TD-015 idempotency at runtime level,
// save/load of script state, transaction rollback, error isolation.

import { describe, expect, it } from 'vitest';
import { FIXED_DT, GameRuntime, MemorySaveStorage, type InputFrame } from '../src/index.js';
import type { EntityData, SceneData } from '@aether/engine-core';
import type { GraphDocument } from '@aether/scripting';

function frame(held: string[] = [], pressed: string[] = [], lookYaw = 0): InputFrame {
  return { held: new Set(held as never[]), pressed: new Set(pressed as never[]), lookYaw, lookPitch: 0 };
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function walkTo(rt: GameRuntime, x: number, z: number, maxFrames = 60 * 20, tol = 1.2): boolean {
  const player = rt.player!;
  let stuck = 0;
  let last = { ...player.position };
  for (let i = 0; i < maxFrames; i++) {
    const p = player.position;
    const dx = x - p.x, dz = z - p.z;
    if (Math.hypot(dx, dz) <= tol) return true;
    const lookYaw = wrapAngle(player.yaw - Math.atan2(-dx, -dz));
    rt.step(FIXED_DT, frame(stuck > 30 ? ['moveForward', 'moveRight'] : ['moveForward'], [], lookYaw));
    if (Math.hypot(p.x - last.x, p.z - last.z) < 0.02) stuck++; else stuck = 0;
    last = { ...player.position };
  }
  const p = player.position;
  return Math.hypot(x - p.x, z - p.z) <= tol + 1;
}

function settle(rt: GameRuntime, frames = 30): void {
  for (let i = 0; i < frames; i++) rt.step(FIXED_DT, frame());
}

function entity(id: string, name: string, pos: [number, number, number], components: EntityData['components']): EntityData {
  return {
    id, name, parentId: null, children: [], locked: false, visible: true, tags: [],
    components: {
      Transform: { position: { x: pos[0], y: pos[1], z: pos[2] }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      ...components,
    },
  } as EntityData;
}

function doorGraph(): GraphDocument {
  return {
    format: 'aether-graph', formatVersion: 1, graphId: 'door-quest', name: 'Door & Quest', version: 1,
    permissions: ['scene.transform', 'ui.message', 'game.inventory', 'game.flags'],
    variables: [],
    nodes: [
      { id: 'onLever', type: 'event.onInteract', x: 0, y: 0, params: { entityId: 'lever' } },
      { id: 'up', type: 'math.vec3', x: 0, y: 0, params: { x: 0, y: 4.5, z: 0 } },
      { id: 'open', type: 'scene.setTransform', x: 0, y: 0, params: { entityId: 'door' } },
      { id: 'msg', type: 'ui.showMessage', x: 0, y: 0, params: { text: 'The door opens.' } },
      { id: 'onQuest', type: 'event.onQuestComplete', x: 0, y: 0, params: { questId: 'q1' } },
      { id: 'star', type: 'game.giveItem', x: 0, y: 0, params: { itemId: 'star' } },
      { id: 'yes', type: 'math.constBool', x: 0, y: 0, params: { value: true } },
      { id: 'flag', type: 'game.setFlag', x: 0, y: 0, params: { flag: 'quest-done' } },
      { id: 'onPickup', type: 'event.onPickup', x: 0, y: 0, params: { itemId: 'crystal' } },
      { id: 'coin', type: 'game.giveItem', x: 0, y: 0, params: { itemId: 'coin' } },
    ],
    edges: [
      { id: 'e1', from: { node: 'onLever', port: 'out' }, to: { node: 'open', port: 'in' } },
      { id: 'e2', from: { node: 'up', port: 'value' }, to: { node: 'open', port: 'position' } },
      { id: 'e3', from: { node: 'open', port: 'out' }, to: { node: 'msg', port: 'in' } },
      { id: 'e4', from: { node: 'onQuest', port: 'out' }, to: { node: 'star', port: 'in' } },
      { id: 'e5', from: { node: 'star', port: 'out' }, to: { node: 'flag', port: 'in' } },
      { id: 'e6', from: { node: 'yes', port: 'value' }, to: { node: 'flag', port: 'value' } },
      { id: 'e7', from: { node: 'onPickup', port: 'out' }, to: { node: 'coin', port: 'in' } },
    ],
    groups: [],
  };
}

function buildScene(graphs: Record<string, unknown>): SceneData {
  const entities: Record<string, EntityData> = {
    ground: entity('ground', 'Ground', [0, -0.5, 0], {
      Collider: { shape: 'box', size: { x: 60, y: 1, z: 60 }, isTrigger: false },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
    }),
    start: entity('start', 'Start', [0, 0, 8], { PlayerStart: { yaw: 0 } }),
    lever: entity('lever', 'Lever', [0, 0, 4], {
      Interactable: { kind: 'lever', prompt: 'Pull lever', range: 2.5, once: false },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
    }),
    door: entity('door', 'Door', [0, 1.5, 0], {
      Collider: { shape: 'box', size: { x: 2, y: 3, z: 0.5 }, isTrigger: false },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
    }),
    crystal: entity('crystal', 'Crystal', [0, 0, -4], {
      Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Take crystal', range: 2.5, once: true },
      Item: { itemId: 'crystal' },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
    }),
    quest: entity('quest', 'Quest', [0, 0, 0], {
      Quest: { questId: 'q1', title: 'Fetch the crystal', objectiveKind: 'collect', targetId: 'crystal', count: 1, rewardItemId: 'gem' },
    }),
  };
  return {
    format: 'aether-scene', version: 1, sceneId: 'script-scene', name: 'Script Scene',
    entities, roots: Object.keys(entities), terrain: { heights: {} },
    settings: { graphs }, assets: {},
  } as SceneData;
}

describe('M14 runtime scripting', () => {
  it('M14-T38: valid graph compiles at load; invalid graph is disabled with diagnostics', async () => {
    const bad = { ...doorGraph(), graphId: 'bad', nodes: [{ id: 'x', type: 'nope.nope', x: 0, y: 0, params: {} }], edges: [] };
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph(), bad }));
    expect(rt.scriptInstanceIds).toEqual(['door-quest']);
    expect(rt.scriptDiagnostics).toHaveLength(1);
    expect(rt.scriptDiagnostics[0]!.graphId).toBe('bad');
    expect(rt.scriptDiagnostics[0]!.diagnostics.some((d) => d.code === 'UNSUPPORTED_NODE')).toBe(true);
    settle(rt, 10);
    expect(rt.phase).toBe('running');
    rt.dispose();
  });

  it('M14-T39: lever -> script opens door -> player passes -> pickup completes quest -> script reward', async () => {
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph() }));
    settle(rt);
    // Door blocks the direct path.
    expect(walkTo(rt, 0, -4, 60 * 6)).toBe(false);
    expect(rt.player!.position.z).toBeGreaterThan(0);
    // Pull the lever.
    expect(walkTo(rt, 0, 4)).toBe(true);
    rt.step(FIXED_DT, frame([], ['interact']));
    await rt.flushScripts();
    const doorT = rt.renderScene!.entities['door']!.components['Transform']!['position'] as { y: number };
    expect(doorT.y).toBe(4.5);
    expect(rt.events.some((e) => e.type === 'message' && e.text === 'The door opens.')).toBe(true);
    // Walk through and take the crystal.
    expect(walkTo(rt, 0, -4)).toBe(true);
    rt.step(FIXED_DT, frame([], ['interact']));
    await rt.flushScripts();
    settle(rt, 5);
    await rt.flushScripts();
    expect(rt.state.itemCount('crystal')).toBe(1);
    expect(rt.state.quests.get('q1')!.status).toBe('complete');
    expect(rt.state.itemCount('gem')).toBe(1); // M6 quest reward
    expect(rt.state.itemCount('star')).toBe(1); // script reward
    expect(rt.state.itemCount('coin')).toBe(1); // script pickup bonus
    expect(rt.state.flags.get('quest-done')).toBe(true);
    rt.dispose();
  });

  it('M14-T40 (TD-015): duplicate event delivery never double-grants script rewards', async () => {
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph() }));
    settle(rt, 5);
    const ev = { eventId: 'dup-1', type: 'questComplete', payload: { questId: 'q1', title: 'Q' } };
    rt.dispatchScriptEvent(ev);
    rt.dispatchScriptEvent(ev); // redelivery, same id
    rt.dispatchScriptEvent({ eventId: 'dup-2', type: 'pickup', payload: { entityId: 'crystal', entity: 'crystal', itemId: 'crystal', count: 1 } });
    rt.dispatchScriptEvent({ eventId: 'dup-2', type: 'pickup', payload: { entityId: 'crystal', entity: 'crystal', itemId: 'crystal', count: 1 } });
    await rt.flushScripts();
    expect(rt.state.itemCount('star')).toBe(1);
    expect(rt.state.itemCount('coin')).toBe(1);
    expect(rt.scriptReports.filter((r) => r.status === 'duplicate').length).toBeGreaterThanOrEqual(2);
    rt.dispose();
  });

  it('M14-T41: save/load restores script state (vars, seen events, door override)', async () => {
    const storage = new MemorySaveStorage();
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph() }));
    settle(rt);
    expect(walkTo(rt, 0, 4)).toBe(true);
    rt.step(FIXED_DT, frame([], ['interact']));
    await rt.flushScripts();
    rt.dispatchScriptEvent({ eventId: 'pre-save-1', type: 'questComplete', payload: { questId: 'q1', title: 'Q' } });
    await rt.flushScripts();
    expect(rt.state.itemCount('star')).toBe(1);
    const data = rt.save(storage);
    expect(data.scriptState?.transforms['door']?.position?.y).toBe(4.5);
    rt.dispose();

    const rt2 = new GameRuntime();
    await rt2.load(buildScene({ 'door-quest': doorGraph() }));
    settle(rt2, 5);
    expect((rt2.renderScene!.entities['door']!.components['Transform']!['position'] as { y: number }).y).toBe(1.5);
    rt2.loadSave(storage);
    expect((rt2.renderScene!.entities['door']!.components['Transform']!['position'] as { y: number }).y).toBe(4.5);
    expect(rt2.state.itemCount('star')).toBe(1);
    // The pre-save event id is still a duplicate after load (no double reward).
    rt2.dispatchScriptEvent({ eventId: 'pre-save-1', type: 'questComplete', payload: { questId: 'q1', title: 'Q' } });
    await rt2.flushScripts();
    expect(rt2.state.itemCount('star')).toBe(1);
    rt2.dispose();
  });

  it('M14-T45: runtime atomic block rolls back all effects on failure', async () => {
    const g: GraphDocument = {
      format: 'aether-graph', formatVersion: 1, graphId: 'atomic-g', name: 'Atomic', version: 1,
      permissions: ['game.flags', 'scene.transform'],
      variables: [],
      nodes: [
        { id: 'ev', type: 'event.onStart', x: 0, y: 0, params: {} },
        { id: 'at', type: 'flow.atomic', x: 0, y: 0, params: {} },
        { id: 'yes', type: 'math.constBool', x: 0, y: 0, params: { value: true } },
        { id: 'flag', type: 'game.setFlag', x: 0, y: 0, params: { flag: 'in-atomic' } },
        { id: 'pos', type: 'math.vec3', x: 0, y: 0, params: { x: 0, y: 9, z: 0 } },
        { id: 'mv', type: 'scene.setTransform', x: 0, y: 0, params: { entityId: 'ghost' } },
      ],
      edges: [
        { id: 'e1', from: { node: 'ev', port: 'out' }, to: { node: 'at', port: 'in' } },
        { id: 'e2', from: { node: 'at', port: 'body' }, to: { node: 'flag', port: 'in' } },
        { id: 'e3', from: { node: 'yes', port: 'value' }, to: { node: 'flag', port: 'value' } },
        { id: 'e4', from: { node: 'flag', port: 'out' }, to: { node: 'mv', port: 'in' } },
        { id: 'e5', from: { node: 'pos', port: 'value' }, to: { node: 'mv', port: 'position' } },
      ],
      groups: [],
    };
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'atomic-g': g }));
    await rt.flushScripts();
    expect(rt.state.flags.get('in-atomic')).toBeUndefined();
    expect(rt.scriptReports.some((r) => r.trace.some((t) => t.status === 'rolledBack'))).toBe(true);
    rt.dispose();
  });

  it('M14-T42: durable quest event survives >10000 transient events and save/load without re-granting', async () => {
    const storage = new MemorySaveStorage();
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph() }));
    settle(rt, 5);
    const questEv = { eventId: 't42-quest', type: 'questComplete', durability: 'durable' as const, payload: { questId: 'q1', title: 'Q' } };
    rt.dispatchScriptEvent(questEv);
    await rt.flushScripts();
    expect(rt.state.itemCount('star')).toBe(1);
    // Flood transient seen-cache past 10000 via no-entry tick events.
    for (let i = 0; i < 10001; i++) rt.dispatchScriptEvent({ eventId: `t42-flood-${i}`, type: 'tick' });
    await rt.flushScripts();
    rt.dispatchScriptEvent(questEv);
    await rt.flushScripts();
    expect(rt.state.itemCount('star')).toBe(1);
    expect(rt.scriptReports.some((r) => r.eventId === 't42-quest' && r.status === 'duplicate')).toBe(true);
    const data = rt.save(storage);
    expect(data.scriptState?.instances['door-quest']?.durableSeenEvents).toContain('t42-quest');
    expect((data.scriptState?.instances['door-quest']?.durableEffectKeys ?? []).length).toBeGreaterThan(0);
    rt.dispose();

    const rt2 = new GameRuntime();
    await rt2.load(buildScene({ 'door-quest': doorGraph() }));
    settle(rt2, 5);
    rt2.loadSave(storage);
    expect(rt2.state.itemCount('star')).toBe(1);
    rt2.dispatchScriptEvent(questEv);
    await rt2.flushScripts();
    expect(rt2.state.itemCount('star')).toBe(1);
    rt2.dispose();
  });

  it('M14-ACTION-03: persistent field survives save/load; temporary field does not; atomic rollback covers persistent fields', async () => {
    const g: GraphDocument = {
      format: 'aether-graph', formatVersion: 1, graphId: 'persist-g', name: 'Persist', version: 1,
      permissions: ['scene.persistent', 'scene.component'],
      variables: [],
      nodes: [
        { id: 'ev', type: 'event.onStart', x: 0, y: 0, params: {} },
        { id: 'pf', type: 'scene.setPersistentField', x: 0, y: 0, params: { entityId: 'door', componentType: 'MeshRenderer', field: 'material' } },
        { id: 'gold', type: 'math.constString', x: 0, y: 0, params: { value: 'gold' } },
        { id: 'tf', type: 'scene.setComponentField', x: 0, y: 0, params: { entityId: 'lever', componentType: 'MeshRenderer', field: 'material' } },
        { id: 'temp', type: 'math.constString', x: 0, y: 0, params: { value: 'temp-mat' } },
        { id: 'at', type: 'flow.atomic', x: 0, y: 0, params: {} },
        { id: 'pf2', type: 'scene.setPersistentField', x: 0, y: 0, params: { entityId: 'crystal', componentType: 'MeshRenderer', field: 'material' } },
        { id: 'silver', type: 'math.constString', x: 0, y: 0, params: { value: 'silver' } },
        { id: 'boom', type: 'debug.fail', x: 0, y: 0, params: { message: 'rollback' } },
      ],
      edges: [
        { id: 'e1', from: { node: 'ev', port: 'out' }, to: { node: 'pf', port: 'in' } },
        { id: 'e2', from: { node: 'gold', port: 'value' }, to: { node: 'pf', port: 'value' } },
        { id: 'e3', from: { node: 'pf', port: 'out' }, to: { node: 'tf', port: 'in' } },
        { id: 'e4', from: { node: 'temp', port: 'value' }, to: { node: 'tf', port: 'value' } },
        { id: 'e5', from: { node: 'tf', port: 'out' }, to: { node: 'at', port: 'in' } },
        { id: 'e6', from: { node: 'at', port: 'body' }, to: { node: 'pf2', port: 'in' } },
        { id: 'e7', from: { node: 'silver', port: 'value' }, to: { node: 'pf2', port: 'value' } },
        { id: 'e8', from: { node: 'pf2', port: 'out' }, to: { node: 'boom', port: 'in' } },
      ],
      groups: [],
    };
    const storage = new MemorySaveStorage();
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'persist-g': g }));
    await rt.flushScripts();
    const mat = (r: GameRuntime, id: string) => r.renderScene!.entities[id]!.components['MeshRenderer']!['material'];
    expect(mat(rt, 'door')).toBe('gold');
    expect(mat(rt, 'lever')).toBe('temp-mat');
    // Atomic block rolled back: crystal persistent field never applied.
    expect(mat(rt, 'crystal')).toBe('default');
    const data = rt.save(storage);
    expect(data.scriptState?.persistentFields?.['door|MeshRenderer|material']).toBe('gold');
    expect(data.scriptState?.persistentFields?.['crystal|MeshRenderer|material']).toBeUndefined();
    expect(data.scriptState?.persistentFields?.['lever|MeshRenderer|material']).toBeUndefined();
    rt.dispose();

    const rt3 = new GameRuntime();
    await rt3.load(buildScene({}));
    rt3.loadSave(storage);
    expect(mat(rt3, 'door')).toBe('gold'); // persistent replay
    expect(mat(rt3, 'lever')).toBe('default'); // temporary gone
    expect(mat(rt3, 'crystal')).toBe('default');
    rt3.dispose();
  });

  it('M14-T49: graph with external node inside atomic is disabled at load with EXTERNAL_IN_ATOMIC diagnostic', async () => {
    const g: GraphDocument = {
      format: 'aether-graph', formatVersion: 1, graphId: 'ext-g', name: 'Ext', version: 1,
      permissions: ['ui.message'],
      variables: [],
      nodes: [
        { id: 'ev', type: 'event.onStart', x: 0, y: 0, params: {} },
        { id: 'at', type: 'flow.atomic', x: 0, y: 0, params: {} },
        { id: 'msg', type: 'ui.showMessage', x: 0, y: 0, params: { text: 'hi' } },
      ],
      edges: [
        { id: 'e1', from: { node: 'ev', port: 'out' }, to: { node: 'at', port: 'in' } },
        { id: 'e2', from: { node: 'at', port: 'body' }, to: { node: 'msg', port: 'in' } },
      ],
      groups: [],
    };
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'ext-g': g, 'door-quest': doorGraph() }));
    expect(rt.scriptInstanceIds).toEqual(['door-quest']);
    expect(rt.scriptDiagnostics[0]!.diagnostics.some((d) => d.code === 'EXTERNAL_IN_ATOMIC' && d.nodeId === 'msg')).toBe(true);
    await rt.flushScripts();
    expect(rt.events.some((e) => e.type === 'message')).toBe(false);
    rt.dispose();
  });

  it('M14-T43: a failing script halts only its instance; runtime and other graphs continue', async () => {
    const failGraph: GraphDocument = {
      format: 'aether-graph', formatVersion: 1, graphId: 'fail-g', name: 'Fail', version: 1,
      permissions: [], variables: [],
      nodes: [
        { id: 'ev', type: 'event.onStart', x: 0, y: 0, params: {} },
        { id: 'boom', type: 'debug.fail', x: 0, y: 0, params: { message: 'boom' } },
      ],
      edges: [{ id: 'e1', from: { node: 'ev', port: 'out' }, to: { node: 'boom', port: 'in' } }],
      groups: [],
    };
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph(), 'fail-g': failGraph }));
    await rt.flushScripts();
    expect(rt.scriptReports.some((r) => r.graphId === 'fail-g' && r.status === 'error')).toBe(true);
    settle(rt, 5);
    expect(walkTo(rt, 0, 4)).toBe(true);
    rt.step(FIXED_DT, frame([], ['interact']));
    await rt.flushScripts();
    expect((rt.renderScene!.entities['door']!.components['Transform']!['position'] as { y: number }).y).toBe(4.5);
    rt.dispose();
  });

  it('M14-T44: tick-driven graph with variable counter reaches its threshold', async () => {
    const g: GraphDocument = {
      format: 'aether-graph', formatVersion: 1, graphId: 'tick-g', name: 'Tick', version: 1,
      permissions: ['game.flags'],
      variables: [{ id: 'v-n', name: 'n', type: 'number', initial: 0 }],
      nodes: [
        { id: 'ev', type: 'event.onTick', x: 0, y: 0, params: {} },
        { id: 'inc', type: 'var.increment', x: 0, y: 0, params: { variableId: 'v-n' } },
        { id: 'get', type: 'var.get', x: 0, y: 0, params: { variableId: 'v-n' } },
        { id: 'ten', type: 'math.constNumber', x: 0, y: 0, params: { value: 10 } },
        { id: 'cmp', type: 'math.compare', x: 0, y: 0, params: { op: '>=' } },
        { id: 'br', type: 'flow.branch', x: 0, y: 0, params: {} },
        { id: 'yes', type: 'math.constBool', x: 0, y: 0, params: { value: true } },
        { id: 'flag', type: 'game.setFlag', x: 0, y: 0, params: { flag: 'ticked' } },
      ],
      edges: [
        { id: 'e1', from: { node: 'ev', port: 'out' }, to: { node: 'inc', port: 'in' } },
        { id: 'e2', from: { node: 'inc', port: 'out' }, to: { node: 'br', port: 'in' } },
        { id: 'e3', from: { node: 'get', port: 'value' }, to: { node: 'cmp', port: 'a' } },
        { id: 'e4', from: { node: 'ten', port: 'value' }, to: { node: 'cmp', port: 'b' } },
        { id: 'e5', from: { node: 'cmp', port: 'result' }, to: { node: 'br', port: 'condition' } },
        { id: 'e6', from: { node: 'br', port: 'true' }, to: { node: 'flag', port: 'in' } },
        { id: 'e7', from: { node: 'yes', port: 'value' }, to: { node: 'flag', port: 'value' } },
      ],
      groups: [],
    };
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'tick-g': g }));
    settle(rt, 30);
    await rt.flushScripts();
    expect(rt.state.flags.get('ticked')).toBe(true);
    rt.dispose();
  });

  it('GUIDE-FIX-01: game.getQuestStatus reports real status/progress to scripts', async () => {
    // Regression: the runtime bridge used to return a bare status string
    // while the script executor expects {status, progress}, so every
    // getQuestStatus query read 'unknown'/0 and progress branches never fired.
    const g: GraphDocument = {
      format: 'aether-graph', formatVersion: 1, graphId: 'qs-g', name: 'Quest Status', version: 1,
      permissions: ['game.flags'],
      variables: [],
      nodes: [
        { id: 'ev', type: 'event.onQuestComplete', x: 0, y: 0, params: { questId: 'q1' } },
        { id: 'qs', type: 'game.getQuestStatus', x: 0, y: 0, params: { questId: 'q1' } },
        { id: 'one', type: 'math.constNumber', x: 0, y: 0, params: { value: 1 } },
        { id: 'cmp', type: 'math.compare', x: 0, y: 0, params: { op: '>=' } },
        { id: 'br', type: 'flow.branch', x: 0, y: 0, params: {} },
        { id: 'yes', type: 'math.constBool', x: 0, y: 0, params: { value: true } },
        { id: 'flag', type: 'game.setFlag', x: 0, y: 0, params: { flag: 'saw-complete' } },
      ],
      edges: [
        { id: 'e1', from: { node: 'ev', port: 'out' }, to: { node: 'br', port: 'in' } },
        { id: 'e2', from: { node: 'qs', port: 'progress' }, to: { node: 'cmp', port: 'a' } },
        { id: 'e3', from: { node: 'one', port: 'value' }, to: { node: 'cmp', port: 'b' } },
        { id: 'e4', from: { node: 'cmp', port: 'result' }, to: { node: 'br', port: 'condition' } },
        { id: 'e5', from: { node: 'br', port: 'true' }, to: { node: 'flag', port: 'in' } },
        { id: 'e6', from: { node: 'yes', port: 'value' }, to: { node: 'flag', port: 'value' } },
      ],
      groups: [],
    };
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'qs-g': g }));
    settle(rt);
    expect(walkTo(rt, 0, -4, 60 * 6)).toBe(false); // door still blocks; open via lever first
    expect(walkTo(rt, 0, 4)).toBe(true);
    rt.step(FIXED_DT, frame([], ['interact'])); // no door graph loaded: door stays shut
    await rt.flushScripts();
    // Reach the crystal around the door (door is 2m wide at x=0; go via x=4).
    expect(walkTo(rt, 4, -4)).toBe(true);
    expect(walkTo(rt, 0, -4)).toBe(true);
    rt.step(FIXED_DT, frame([], ['interact']));
    await rt.flushScripts();
    expect(rt.state.quests.get('q1')!.status).toBe('complete');
    expect(rt.state.flags.get('saw-complete')).toBe(true);
    rt.dispose();
  });
});
