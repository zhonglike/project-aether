import { describe, it, expect } from 'vitest';
import { emptyGraph, type GraphDocument, type GraphNode } from '../src/graph.js';
import { compileGraph } from '../src/compiler.js';

function node(id: string, type: string, params: Record<string, unknown> = {}): GraphNode {
  return { id, type, x: 0, y: 0, params };
}
function edge(id: string, fn: string, fp: string, tn: string, tp: string) {
  return { id, from: { node: fn, port: fp }, to: { node: tn, port: tp } };
}

function doorGraph(): GraphDocument {
  const g = emptyGraph('door', 'Door');
  g.permissions = ['scene.transform', 'ui.message'];
  g.variables = [{ id: 'v-open', name: 'open', type: 'bool', initial: false }];
  g.nodes = [
    node('ev', 'event.onInteract', { entityId: 'lever' }),
    node('set', 'var.set', { variableId: 'v-open' }),
    node('yes', 'math.constBool', { value: true }),
    node('move', 'scene.setTransform', { entityId: 'door' }),
    node('pos', 'math.vec3'),
    node('y', 'math.constNumber', { value: 3 }),
  ];
  g.edges = [
    edge('e1', 'ev', 'out', 'set', 'in'),
    edge('e2', 'yes', 'value', 'set', 'value'),
    edge('e3', 'set', 'out', 'move', 'in'),
    edge('e4', 'pos', 'value', 'move', 'position'),
    edge('e5', 'y', 'value', 'pos', 'y'),
  ];
  return g;
}

describe('M14 unit 2: compiler + validator', () => {
  it('M14-T06: valid graph compiles to a deterministic versioned plan', () => {
    const a = compileGraph(doorGraph());
    const b = compileGraph(doorGraph());
    expect(a.plan).not.toBeNull();
    expect(a.plan!.planVersion).toBe(1);
    expect(a.plan!.planHash).toBe(b.plan!.planHash);
    expect(a.plan!.entries).toEqual([{ nodeId: 'ev', eventType: 'interact', filter: { entityId: 'lever' } }]);
    // Node order shuffled in source -> same plan hash (deterministic).
    const shuffled = doorGraph();
    shuffled.nodes.reverse();
    expect(compileGraph(shuffled).plan!.planHash).toBe(a.plan!.planHash);
  });

  it('M14-T07: type mismatch locates node, edge and port; no plan produced', () => {
    const g = doorGraph();
    g.edges.push(edge('e6', 'y', 'value', 'set', 'value')); // number -> any is fine; use bool port instead
    g.nodes.push(node('br', 'flow.branch'));
    g.edges.push(edge('e7', 'y', 'value', 'br', 'condition')); // number -> bool mismatch
    const r = compileGraph(g);
    expect(r.plan).toBeNull();
    const d = r.diagnostics.find((x) => x.code === 'TYPE_MISMATCH');
    expect(d).toBeDefined();
    expect(d!.nodeId).toBe('br');
    expect(d!.port).toBe('condition');
  });

  it('M14-T08: unsupported node type is an error, never silently skipped', () => {
    const g = doorGraph();
    g.nodes.push(node('mystery', 'vendor.magicNode'));
    const r = compileGraph(g);
    expect(r.plan).toBeNull();
    expect(r.diagnostics.some((d) => d.code === 'UNSUPPORTED_NODE' && d.nodeId === 'mystery')).toBe(true);
  });

  it('M14-T09: missing required input and unknown variable are located errors', () => {
    const g = emptyGraph('g', 'G');
    g.nodes = [node('ev', 'event.onStart'), node('br', 'flow.branch'), node('get', 'var.get', { variableId: 'nope' })];
    g.edges = [edge('e1', 'ev', 'out', 'br', 'in')];
    const r = compileGraph(g);
    expect(r.plan).toBeNull();
    expect(r.diagnostics.some((d) => d.code === 'MISSING_INPUT' && d.nodeId === 'br' && d.port === 'condition')).toBe(true);
    expect(r.diagnostics.some((d) => d.code === 'UNKNOWN_VARIABLE' && d.nodeId === 'get')).toBe(true);
  });

  it('M14-T10: capability not declared in graph permissions fails compilation', () => {
    const g = doorGraph();
    g.permissions = ['ui.message']; // scene.transform removed
    const r = compileGraph(g);
    expect(r.plan).toBeNull();
    expect(r.diagnostics.some((d) => d.code === 'PERMISSION_NOT_GRANTED' && d.nodeId === 'move')).toBe(true);
  });

  it('M14-T11: exec cycle outside a loop body is rejected; loop body cycle allowed', () => {
    const g = emptyGraph('g', 'G');
    g.nodes = [node('ev', 'event.onStart'), node('a', 'debug.log'), node('b', 'debug.log')];
    g.edges = [edge('e1', 'ev', 'out', 'a', 'in'), edge('e2', 'a', 'out', 'b', 'in'), edge('e3', 'b', 'out', 'a', 'in')];
    const r = compileGraph(g);
    expect(r.plan).toBeNull();
    expect(r.diagnostics.some((d) => d.code === 'EXEC_CYCLE')).toBe(true);

    const loop = emptyGraph('g2', 'G2');
    loop.nodes = [node('ev', 'event.onStart'), node('lp', 'flow.forLoop'), node('body', 'debug.log'), node('end', 'math.constNumber', { value: 3 })];
    loop.edges = [
      edge('e1', 'ev', 'out', 'lp', 'in'),
      edge('e2', 'lp', 'body', 'body', 'in'),
      edge('e3', 'body', 'out', 'lp', 'in'),
      edge('e4', 'end', 'value', 'lp', 'end'),
    ];
    expect(compileGraph(loop).plan).not.toBeNull();
  });

  it('M14-T12: data cycle among pure nodes is rejected', () => {
    const g = emptyGraph('g', 'G');
    g.nodes = [node('a', 'math.add'), node('b', 'math.add'), node('c', 'math.constNumber', { value: 1 })];
    g.edges = [
      edge('e1', 'a', 'value', 'b', 'a'), edge('e2', 'b', 'value', 'a', 'a'),
      edge('e3', 'c', 'value', 'a', 'b'), edge('e4', 'c', 'value', 'b', 'b'),
    ];
    const r = compileGraph(g);
    expect(r.plan).toBeNull();
    expect(r.diagnostics.some((d) => d.code === 'DATA_CYCLE')).toBe(true);
  });

  it('M14-T13: function graph resolution, missing entry, and call cycles', () => {
    const fn = emptyGraph('fn1', 'Fn');
    fn.nodes = [node('entry', 'event.funcEntry'), node('ret', 'func.return')];
    fn.edges = [edge('e1', 'entry', 'out', 'ret', 'in')];
    const main = emptyGraph('main', 'Main');
    main.nodes = [node('ev', 'event.onStart'), node('call', 'func.call', { graphId: 'fn1' })];
    main.edges = [edge('e1', 'ev', 'out', 'call', 'in')];
    const ok = compileGraph(main, { graphs: { fn1: fn } });
    expect(ok.plan).not.toBeNull();
    expect(ok.plan!.functions['fn1']).toBeDefined();

    const missing = compileGraph(main, { graphs: {} });
    expect(missing.plan).toBeNull();
    expect(missing.diagnostics.some((d) => d.code === 'UNKNOWN_FUNCTION_GRAPH')).toBe(true);

    const cyclic = emptyGraph('fn1', 'Fn');
    cyclic.nodes = [node('entry', 'event.funcEntry'), node('self', 'func.call', { graphId: 'fn1' })];
    cyclic.edges = [edge('e1', 'entry', 'out', 'self', 'in')];
    const cyc = compileGraph(main, { graphs: { fn1: cyclic } });
    expect(cyc.plan).toBeNull();
    expect(cyc.diagnostics.some((d) => d.code === 'FUNCTION_CYCLE')).toBe(true);
  });

  it('M14-T14: unreachable flow nodes warn but do not block compilation', () => {
    const g = doorGraph();
    g.nodes.push(node('orphan', 'debug.log'));
    const r = compileGraph(g);
    expect(r.plan).not.toBeNull();
    expect(r.diagnostics.some((d) => d.code === 'UNREACHABLE' && d.nodeId === 'orphan' && d.severity === 'warning')).toBe(true);
  });

  it('M14-T15: loop budget param out of range is an error', () => {
    const g = emptyGraph('g', 'G');
    g.nodes = [node('ev', 'event.onStart'), node('lp', 'flow.whileLoop', { maxIterations: 99999 }), node('c', 'math.constBool', { value: false })];
    g.edges = [edge('e1', 'ev', 'out', 'lp', 'in'), edge('e2', 'c', 'value', 'lp', 'condition')];
    const r = compileGraph(g);
    expect(r.plan).toBeNull();
    expect(r.diagnostics.some((d) => d.code === 'LOOP_BUDGET')).toBe(true);
  });

  it('M14-T46: external side effects are forbidden inside atomic blocks (incl. via function graphs); committed path is fine', () => {
    const g = emptyGraph('ext', 'Ext');
    g.permissions = ['audio.play', 'game.flags'];
    g.nodes = [
      node('ev', 'event.onStart'), node('at', 'flow.atomic'),
      node('sfx', 'audio.playSfx', { name: 'boom' }),
      node('flag', 'game.setFlag', { flag: 'ok' }), node('yes', 'math.constBool', { value: true }),
    ];
    g.edges = [
      edge('e1', 'ev', 'out', 'at', 'in'),
      edge('e2', 'at', 'body', 'sfx', 'in'),
      edge('e3', 'at', 'committed', 'flag', 'in'),
      edge('e4', 'yes', 'value', 'flag', 'value'),
    ];
    const bad = compileGraph(g);
    expect(bad.plan).toBeNull();
    const d = bad.diagnostics.find((x) => x.code === 'EXTERNAL_IN_ATOMIC');
    expect(d).toBeDefined();
    expect(d!.nodeId).toBe('sfx');

    // Same node after `committed` compiles.
    const ok = emptyGraph('ext2', 'Ext2');
    ok.permissions = ['audio.play', 'game.flags'];
    ok.nodes = [
      node('ev', 'event.onStart'), node('at', 'flow.atomic'),
      node('flag', 'game.setFlag', { flag: 'ok' }), node('yes', 'math.constBool', { value: true }),
      node('sfx', 'audio.playSfx', { name: 'boom' }),
    ];
    ok.edges = [
      edge('e1', 'ev', 'out', 'at', 'in'),
      edge('e2', 'at', 'body', 'flag', 'in'),
      edge('e3', 'yes', 'value', 'flag', 'value'),
      edge('e4', 'at', 'committed', 'sfx', 'in'),
    ];
    expect(compileGraph(ok).plan).not.toBeNull();

    // External reachable through a function call inside the body is rejected at the call.
    const fn = emptyGraph('fn-sfx', 'FnSfx');
    fn.permissions = ['audio.play'];
    fn.nodes = [node('entry', 'event.funcEntry'), node('sfx', 'audio.playSfx', { name: 'x' })];
    fn.edges = [edge('e1', 'entry', 'out', 'sfx', 'in')];
    const caller = emptyGraph('caller', 'Caller');
    caller.nodes = [node('ev', 'event.onStart'), node('at', 'flow.atomic'), node('call', 'func.call', { graphId: 'fn-sfx' })];
    caller.edges = [edge('e1', 'ev', 'out', 'at', 'in'), edge('e2', 'at', 'body', 'call', 'in')];
    const viaFn = compileGraph(caller, { graphs: { 'fn-sfx': fn } });
    expect(viaFn.plan).toBeNull();
    expect(viaFn.diagnostics.some((x) => x.code === 'EXTERNAL_IN_ATOMIC' && x.nodeId === 'call')).toBe(true);

    // Nested atomic blocks are rejected.
    const nested = emptyGraph('nested', 'Nested');
    nested.nodes = [node('ev', 'event.onStart'), node('a1', 'flow.atomic'), node('a2', 'flow.atomic')];
    nested.edges = [edge('e1', 'ev', 'out', 'a1', 'in'), edge('e2', 'a1', 'body', 'a2', 'in')];
    const nr = compileGraph(nested);
    expect(nr.plan).toBeNull();
    expect(nr.diagnostics.some((x) => x.code === 'NESTED_ATOMIC' && x.nodeId === 'a2')).toBe(true);
  });
});
