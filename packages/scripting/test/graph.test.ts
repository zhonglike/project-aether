import { describe, it, expect } from 'vitest';
import {
  emptyGraph, parseGraph, parseGraphJson, serializeGraph,
  NODE_DEF_BY_TYPE, persistenceLabel,
  type GraphDocument, type GraphNode,
} from '../src/graph.js';

function node(id: string, type: string, params: Record<string, unknown> = {}): GraphNode {
  return { id, type, x: 0, y: 0, params };
}

function sampleGraph(): GraphDocument {
  const g = emptyGraph('g1', 'Sample');
  g.permissions = ['ui.message'];
  g.variables = [{ id: 'v1', name: 'count', type: 'number', initial: 0, futureVarField: 'kept' }];
  g.nodes = [
    { ...node('n1', 'event.onStart'), futureNodeField: { a: 1 } },
    node('n2', 'ui.showMessage', { text: 'hi' }),
  ];
  g.edges = [{ id: 'e1', from: { node: 'n1', port: 'out' }, to: { node: 'n2', port: 'in' }, futureEdgeField: true }];
  g.groups = [{ id: 'grp1', title: 'Intro' }];
  g['futureDocField'] = { nested: [1, 2, 3] };
  return g;
}

describe('M14 unit 1: graph model + serialization', () => {
  it('M14-T01: serialize/parse round-trip preserves unknown fields', () => {
    const g = sampleGraph();
    const parsed = parseGraphJson(serializeGraph(g));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.graph).not.toBeNull();
    expect(parsed.graph!['futureDocField']).toEqual({ nested: [1, 2, 3] });
    expect(parsed.graph!.nodes[0]!['futureNodeField']).toEqual({ a: 1 });
    expect(parsed.graph!.edges[0]!['futureEdgeField']).toBe(true);
    expect(parsed.graph!.variables[0]!['futureVarField']).toBe('kept');
    expect(serializeGraph(parsed.graph!)).toBe(serializeGraph(g));
  });

  it('M14-T02: structural validation rejects bad documents with located diagnostics', () => {
    const bad = parseGraph({ format: 'nope', formatVersion: 99, graphId: '', nodes: 'x' });
    expect(bad.graph).toBeNull();
    expect(bad.diagnostics.map((d) => d.code)).toContain('GRAPH_FORMAT');
    expect(bad.diagnostics.map((d) => d.code)).toContain('GRAPH_FORMAT_VERSION');
    expect(bad.diagnostics.map((d) => d.code)).toContain('GRAPH_NODES');
  });

  it('M14-T03: duplicate ids and dangling edges are errors', () => {
    const g = sampleGraph();
    g.nodes.push(node('n1', 'debug.log'));
    g.edges.push({ id: 'e2', from: { node: 'ghost', port: 'out' }, to: { node: 'n2', port: 'in' } });
    const parsed = parseGraph(g);
    expect(parsed.graph).toBeNull();
    expect(parsed.diagnostics.map((d) => d.code)).toContain('NODE_DUPLICATE_ID');
    expect(parsed.diagnostics.map((d) => d.code)).toContain('EDGE_FROM_NODE');
  });

  it('M14-T04: invalid JSON yields diagnostic, not a throw', () => {
    const parsed = parseGraphJson('{not json');
    expect(parsed.graph).toBeNull();
    expect(parsed.diagnostics[0]!.code).toBe('GRAPH_JSON');
  });

  it('M14-T05: oversized graphs are rejected (hostile input guard)', () => {
    const g = emptyGraph('big', 'Big');
    g.nodes = Array.from({ length: 2001 }, (_, i) => node(`n${i}`, 'debug.log'));
    const parsed = parseGraph(g);
    expect(parsed.graph).toBeNull();
    expect(parsed.diagnostics.map((d) => d.code)).toContain('GRAPH_TOO_LARGE');
  });

  it('M14-ACTION-03: persistence semantics are explicit in the node registry + UI labels', () => {
    const temp = NODE_DEF_BY_TYPE.get('scene.setComponentField')!;
    expect(temp.persistence).toBe('transient');
    expect(temp.title).toContain('Temporary');
    expect(persistenceLabel(temp)).toContain('临时');
    const persistent = NODE_DEF_BY_TYPE.get('scene.setPersistentField')!;
    expect(persistent.persistence).toBe('persistent');
    expect(persistent.capability).toBe('scene.persistent');
    expect(persistenceLabel(persistent)).toContain('持久化');
    // Progress channels are persistent; presentation channels are transient.
    expect(NODE_DEF_BY_TYPE.get('game.giveItem')!.persistence).toBe('persistent');
    expect(NODE_DEF_BY_TYPE.get('var.set')!.persistence).toBe('persistent');
    expect(NODE_DEF_BY_TYPE.get('ui.showMessage')!.persistence).toBe('transient');
    // Every effect node declares its persistence semantics (no silent default).
    for (const d of NODE_DEF_BY_TYPE.values()) {
      if (d.kind === 'effect' && d.type !== 'debug.log' && d.type !== 'debug.assert' && d.type !== 'debug.fail' && d.type !== 'flow.emitCustom') {
        expect(d.persistence, `${d.type} must declare persistence`).toBeDefined();
      }
    }
  });
});
