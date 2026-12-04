// M14 unit 4 integration: script graph effects flow through the adapter
// into the real M0 CommandExecutor — revisioned, undoable, transactional.

import { describe, expect, it } from 'vitest';
import {
  CommandExecutor, CommandRegistry, ComponentRegistry, MemoryPersistence, defaultCommands,
} from '@aether/engine-core';
import type { SceneData } from '@aether/engine-core';
import { CommandAdapter, compileGraph, createEngineCoreSink, ScriptExecutor } from '../src/index.js';
import type { ScriptHost } from '../src/index.js';
import type { GraphDocument } from '../src/index.js';

function makeScene(): SceneData {
  return {
    format: 'aether-scene', version: 1, id: 'sc1', name: 'S',
    entities: {
      door: {
        id: 'door', name: 'Door', parentId: null, children: [], locked: false, visible: true, tags: [],
        components: { Transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
      },
      rock: {
        id: 'rock', name: 'Rock', parentId: null, children: [], locked: true, visible: true, tags: [],
        components: { Transform: { position: [5, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
      },
    },
    roots: ['door', 'rock'], terrain: { heights: {} }, settings: {}, assets: {},
  } as SceneData;
}

function makeExecutor(): CommandExecutor {
  const ex = new CommandExecutor({
    initialScene: makeScene(),
    registry: new ComponentRegistry(),
    commands: new CommandRegistry(defaultCommands),
    persistence: new MemoryPersistence(),
  });
  ex.permissions.grant('script', 'scene.edit');
  return ex;
}

function doorGraph(perms: string[], atomic = false): GraphDocument {
  const nodes: GraphDocument['nodes'] = [
    { id: 'ev', type: 'event.onStart', x: 0, y: 0, params: {} },
    { id: 'pos', type: 'math.vec3', x: 0, y: 0, params: { x: 0, y: 3, z: 0 } },
    { id: 'move', type: 'scene.setTransform', x: 0, y: 0, params: { entityId: 'door' } },
  ];
  const edges: GraphDocument['edges'] = [
    { id: 'e1', from: { node: 'pos', port: 'value' }, to: { node: 'move', port: 'position' } },
  ];
  if (atomic) {
    nodes.push(
      { id: 'at', type: 'flow.atomic', x: 0, y: 0, params: {} },
      { id: 'mvrock', type: 'scene.setTransform', x: 0, y: 0, params: { entityId: 'rock' } },
    );
    edges.push(
      { id: 'e2', from: { node: 'ev', port: 'out' }, to: { node: 'at', port: 'in' } },
      { id: 'e3', from: { node: 'at', port: 'body' }, to: { node: 'move', port: 'in' } },
      { id: 'e4', from: { node: 'move', port: 'out' }, to: { node: 'mvrock', port: 'in' } },
      { id: 'e5', from: { node: 'pos', port: 'value' }, to: { node: 'mvrock', port: 'position' } },
    );
  } else {
    edges.push({ id: 'e2', from: { node: 'ev', port: 'out' }, to: { node: 'move', port: 'in' } });
  }
  return {
    format: 'aether-graph', formatVersion: 1, graphId: 'g-door', name: 'Door', version: 1,
    permissions: perms as GraphDocument['permissions'], variables: [], nodes, edges, groups: [],
  };
}

// M32 M14-T35 isolation ruling: the executor time budget reads
// host.now(); a wall-clock host makes the 50ms budget load-sensitive
// (parallel-suite flake: TIMEOUT under CPU contention, pass in
// isolation). Production runtime uses the deterministic sim clock
// (playTimeSec), so tests must too: virtual clock advancing 1ms per
// now() call. Budget semantics are unchanged and remain covered by
// the deterministic TIMEOUT test in executor.test.ts (M32-T35a).
let virtualT = 0;
const host: ScriptHost = { now: () => virtualT++, query: () => undefined };

describe('M14 unit 4 integration: graph -> M0 pipeline', () => {
  it('M14-T35: script effect commits as an M0 command; Undo restores', async () => {
    const m0 = makeExecutor();
    const { plan, diagnostics } = compileGraph(doorGraph(['scene.transform']));
    expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const ex = new ScriptExecutor(plan!, new CommandAdapter(createEngineCoreSink(m0, 'script'), new Set(plan!.permissions)), host);
    const rev0 = m0.currentRevision;
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('completed');
    expect(m0.currentRevision).toBe(rev0 + 1);
    const door = m0.getState().entities['door']!;
    expect((door.components['Transform'] as { position: number[] }).position).toEqual([0, 3, 0]);
    const u = await m0.undo('script');
    expect(u.status).toBe('committed');
    expect((m0.getState().entities['door']!.components['Transform'] as { position: number[] }).position).toEqual([0, 0, 0]);
  });

  it('M14-T36: graph without the capability cannot move the door (zero M0 change)', async () => {
    const m0 = makeExecutor();
    // Compile with permission granted, then run with a restricted executor grant set:
    const { plan } = compileGraph(doorGraph(['scene.transform']));
    const restricted = { ...plan!, permissions: [] as never[] };
    const ex = new ScriptExecutor(restricted, new CommandAdapter(createEngineCoreSink(m0, 'script'), new Set(restricted.permissions)), host);
    const rev0 = m0.currentRevision;
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('error');
    expect(r.errors[0]?.code).toBe('PERMISSION_DENIED');
    expect(m0.currentRevision).toBe(rev0);
    expect((m0.getState().entities['door']!.components['Transform'] as { position: number[] }).position).toEqual([0, 0, 0]);
  });

  it('M14-T37: atomic group with a locked target rolls back the whole M0 transaction', async () => {
    const m0 = makeExecutor();
    const { plan, diagnostics } = compileGraph(doorGraph(['scene.transform'], true));
    expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const ex = new ScriptExecutor(plan!, new CommandAdapter(createEngineCoreSink(m0, 'script'), new Set(plan!.permissions)), host);
    const rev0 = m0.currentRevision;
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('completed'); // rolledBack path, instance continues
    expect(r.trace.some((t) => t.status === 'rolledBack')).toBe(true);
    expect(m0.currentRevision).toBe(rev0); // transaction rejected as a whole
    expect((m0.getState().entities['door']!.components['Transform'] as { position: number[] }).position).toEqual([0, 0, 0]);
  });
});
