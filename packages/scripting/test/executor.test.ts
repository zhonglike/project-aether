import { describe, it, expect } from 'vitest';
import { emptyGraph, type GraphDocument, type GraphNode } from '../src/graph.js';
import { compileGraph } from '../src/compiler.js';
import { CommandAdapter, type CommandIntent, type CommandSink, type SinkResult } from '../src/adapter.js';
import { ScriptExecutor, type ScriptHost } from '../src/executor.js';

function node(id: string, type: string, params: Record<string, unknown> = {}): GraphNode {
  return { id, type, x: 0, y: 0, params };
}
function edge(id: string, fn: string, fp: string, tn: string, tp: string) {
  return { id, from: { node: fn, port: fp }, to: { node: tn, port: tp } };
}

class RecordingSink implements CommandSink {
  intents: CommandIntent[] = [];
  flags = new Map<string, boolean>();
  items = new Map<string, number>();
  failTypes = new Set<string>();
  execute(intent: CommandIntent): SinkResult {
    if (this.failTypes.has(intent.type)) return { ok: false, code: 'SINK_FAIL', message: `sink rejects ${intent.type}` };
    this.intents.push(intent);
    if (intent.type === 'game.setFlag') this.flags.set(String(intent.params['flag']), intent.params['value'] === true);
    if (intent.type === 'game.giveItem') {
      const id = String(intent.params['itemId']);
      const total = (this.items.get(id) ?? 0) + Number(intent.params['count'] ?? 1);
      this.items.set(id, total);
      return { ok: true, outputs: { total } };
    }
    if (intent.type === 'game.completeQuest') return { ok: true, outputs: { completed: true } };
    return { ok: true, outputs: {} };
  }
  executeTransaction(intents: CommandIntent[]): SinkResult {
    // Atomic: validate all first, then apply.
    for (const i of intents) if (this.failTypes.has(i.type)) return { ok: false, code: 'SINK_FAIL', message: `sink rejects ${i.type}`, applied: 0 };
    for (const i of intents) this.execute(i);
    return { ok: true, applied: intents.length };
  }
}

function makeHost(sink: RecordingSink): ScriptHost {
  let t = 0;
  return {
    now: () => t++,
    query: (kind, params) => {
      if (kind === 'game.getFlag') return sink.flags.get(String(params['flag'])) === true;
      if (kind === 'game.getItemCount') return sink.items.get(String(params['itemId'])) ?? 0;
      if (kind === 'scene.getPosition') return { x: 1, y: 2, z: 3 };
      if (kind === 'input.isPressed') return false;
      return null;
    },
  };
}

function buildExecutor(g: GraphDocument, sink = new RecordingSink(), opts = {}) {
  const compiled = compileGraph(g);
  if (!compiled.plan) throw new Error(`compile failed: ${JSON.stringify(compiled.diagnostics)}`);
  const adapter = new CommandAdapter(sink, new Set(g.permissions));
  return { ex: new ScriptExecutor(compiled.plan, adapter, makeHost(sink), opts), sink, adapter };
}

function rewardGraph(): GraphDocument {
  const g = emptyGraph('reward', 'Reward');
  g.permissions = ['game.inventory', 'ui.message'];
  g.nodes = [
    node('ev', 'event.onQuestComplete', { questId: 'q1' }),
    node('give', 'game.giveItem', { itemId: 'gem' }),
    node('msg', 'ui.showMessage', { text: 'Quest done!' }),
  ];
  g.edges = [edge('e1', 'ev', 'out', 'give', 'in'), edge('e2', 'give', 'out', 'msg', 'in')];
  return g;
}

describe('M14 unit 3: runtime executor', async () => {
  it('M14-T16: event dispatch executes effects in order with trace', async () => {
    const { ex, sink } = buildExecutor(rewardGraph());
    const r = await ex.dispatch({ eventId: 'ev-1', type: 'questComplete', payload: { questId: 'q1', title: 'Q' } });
    expect(r.status).toBe('completed');
    expect(sink.items.get('gem')).toBe(1);
    expect(r.effects.map((e) => e.type)).toEqual(['game.giveItem', 'ui.showMessage']);
    expect(r.trace.length).toBeGreaterThan(0);
    expect(r.traceHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('M14-T17 (TD-015): redelivered eventId is dropped — reward granted exactly once', async () => {
    const { ex, sink } = buildExecutor(rewardGraph());
    const ev = { eventId: 'ev-1', type: 'questComplete', payload: { questId: 'q1', title: 'Q' } };
    expect((await ex.dispatch(ev)).status).toBe('completed');
    const dup = await ex.dispatch(ev);
    expect(dup.status).toBe('duplicate');
    expect(dup.effects).toEqual([]);
    expect(sink.items.get('gem')).toBe(1);
    // A genuinely new event still runs.
    expect((await ex.dispatch({ ...ev, eventId: 'ev-2' })).status).toBe('completed');
    expect(sink.items.get('gem')).toBe(2);
  });

  it('M14-T18: event filter mismatch yields no-entry and zero effects', async () => {
    const { ex, sink } = buildExecutor(rewardGraph());
    const r = await ex.dispatch({ eventId: 'ev-9', type: 'questComplete', payload: { questId: 'other' } });
    expect(r.status).toBe('no-entry');
    expect(sink.intents).toEqual([]);
  });

  it('M14-T19: branch + loop execution with variable state across dispatches', async () => {
    const g = emptyGraph('counter', 'Counter');
    g.permissions = ['game.flags'];
    g.variables = [{ id: 'v-n', name: 'n', type: 'number', initial: 0 }];
    g.nodes = [
      node('ev', 'event.onStart'),
      node('lp', 'flow.forLoop'),
      node('inc', 'var.increment', { variableId: 'v-n' }),
      node('end', 'math.constNumber', { value: 5 }),
      node('get', 'var.get', { variableId: 'v-n' }),
      node('five', 'math.constNumber', { value: 5 }),
      node('cmp', 'math.compare', { op: '==' }),
      node('br', 'flow.branch'),
      node('flag', 'game.setFlag', { flag: 'done' }),
      node('yes', 'math.constBool', { value: true }),
    ];
    g.edges = [
      edge('e1', 'ev', 'out', 'lp', 'in'),
      edge('e2', 'lp', 'body', 'inc', 'in'),
      edge('e3', 'end', 'value', 'lp', 'end'),
      edge('e4', 'lp', 'completed', 'br', 'in'),
      edge('e5', 'get', 'value', 'cmp', 'a'),
      edge('e6', 'five', 'value', 'cmp', 'b'),
      edge('e7', 'cmp', 'result', 'br', 'condition'),
      edge('e8', 'br', 'true', 'flag', 'in'),
      edge('e9', 'yes', 'value', 'flag', 'value'),
    ];
    const { ex, sink } = buildExecutor(g);
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('completed');
    expect(sink.flags.get('done')).toBe(true);
    expect(ex.snapshotState().vars['v-n']).toBe(5);
  });

  it('M14-T20: while loop exceeding maxIterations errors and halts instance', async () => {
    const g = emptyGraph('spin', 'Spin');
    g.variables = [{ id: 'v-n', name: 'n', type: 'number', initial: 0 }];
    g.nodes = [
      node('ev', 'event.onStart'),
      node('lp', 'flow.whileLoop', { maxIterations: 3 }),
      node('yes', 'math.constBool', { value: true }),
      node('inc', 'var.increment', { variableId: 'v-n' }),
    ];
    g.edges = [edge('e1', 'ev', 'out', 'lp', 'in'), edge('e2', 'yes', 'value', 'lp', 'condition'), edge('e3', 'lp', 'body', 'inc', 'in')];
    const { ex } = buildExecutor(g);
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('error');
    expect(r.errors[0]!.code).toBe('LOOP_BUDGET');
    expect(r.errors[0]!.nodeId).toBe('lp');
    expect(ex.halted).toBe(true);
    expect((await ex.dispatch({ eventId: 's2', type: 'start' })).status).toBe('halted');
  });

  it('M14-T21: node execution budget aborts dispatch deterministically', async () => {
    const g = emptyGraph('budget', 'Budget');
    g.variables = [{ id: 'v-n', name: 'n', type: 'number', initial: 0 }];
    g.nodes = [
      node('ev', 'event.onStart'), node('lp', 'flow.forLoop', { maxIterations: 10000 }),
      node('inc', 'var.increment', { variableId: 'v-n' }), node('end', 'math.constNumber', { value: 5000 }),
    ];
    g.edges = [edge('e1', 'ev', 'out', 'lp', 'in'), edge('e2', 'lp', 'body', 'inc', 'in'), edge('e3', 'end', 'value', 'lp', 'end')];
    const { ex } = buildExecutor(g, new RecordingSink(), { maxNodeExecutions: 50 });
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('budget-exceeded');
    expect(r.budgetUsed).toBeGreaterThan(50);
    expect(ex.halted).toBe(false); // budget abort does not halt the instance
  });

  it('M32-T35a: time budget aborts deterministically under a virtual clock (M14-T35 ruling)', async () => {
    // Virtual clock advances 1ms per now() call; with maxTimeMs=10 the
    // dispatch must time out after ~10 node executions regardless of
    // wall-clock load. This is the deterministic counterpart of the
    // M14-T35 wall-clock flake (see m0-sink.test.ts host ruling).
    const g = emptyGraph('time-budget', 'TimeBudget');
    g.variables = [{ id: 'v-n', name: 'n', type: 'number', initial: 0 }];
    g.nodes = [
      node('ev', 'event.onStart'), node('lp', 'flow.forLoop', { maxIterations: 10000 }),
      node('inc', 'var.increment', { variableId: 'v-n' }), node('end', 'math.constNumber', { value: 5000 }),
    ];
    g.edges = [edge('e1', 'ev', 'out', 'lp', 'in'), edge('e2', 'lp', 'body', 'inc', 'in'), edge('e3', 'end', 'value', 'lp', 'end')];
    const { ex } = buildExecutor(g, new RecordingSink(), { maxTimeMs: 10, maxNodeExecutions: 100000 });
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('timeout');
    expect(r.errors.some((e) => e.code === 'TIMEOUT' && e.stage === 'budget')).toBe(true);
    expect(ex.halted).toBe(false);
  });

  it('M14-T22: node error halts instance; other instances unaffected (error isolation)', async () => {
    const g = emptyGraph('failer', 'Failer');
    g.permissions = ['game.flags'];
    g.nodes = [
      node('ev', 'event.onStart'), node('boom', 'debug.fail', { message: 'kaboom' }),
      node('flag', 'game.setFlag', { flag: 'after' }), node('yes', 'math.constBool', { value: true }),
    ];
    g.edges = [edge('e1', 'ev', 'out', 'boom', 'in'), edge('e2', 'boom', 'out', 'flag', 'in'), edge('e3', 'yes', 'value', 'flag', 'value')];
    const sink = new RecordingSink();
    const { ex } = buildExecutor(g, sink);
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('error');
    expect(r.errors[0]).toMatchObject({ nodeId: 'boom', code: 'INJECTED_FAILURE' });
    expect(sink.flags.has('after')).toBe(false);
    expect((await ex.dispatch({ eventId: 's2', type: 'start' })).status).toBe('halted');
    // A second instance on the same sink still runs.
    const other = buildExecutor(rewardGraph(), sink);
    expect((await other.ex.dispatch({ eventId: 'q1', type: 'questComplete', payload: { questId: 'q1' } })).status).toBe('completed');
  });

  it('M14-T23: trace hash is reproducible for same plan + events', async () => {
    const run = async () => buildExecutor(rewardGraph()).ex.dispatch({ eventId: 'ev-1', type: 'questComplete', payload: { questId: 'q1', title: 'Q' } });
    const a = await run();
    const b = await run();
    expect(a.traceHash).toBe(b.traceHash);
    expect(a.trace.map((t) => t.nodeId)).toEqual(b.trace.map((t) => t.nodeId));
  });

  it('M14-T24: atomic block rolls back all effects on inner failure, instance continues', async () => {
    const g = emptyGraph('atomic', 'Atomic');
    g.permissions = ['game.inventory', 'game.flags'];
    g.nodes = [
      node('ev', 'event.onStart'), node('at', 'flow.atomic'),
      node('give', 'game.giveItem', { itemId: 'gem' }),
      node('boom', 'debug.fail', { message: 'mid-atomic failure' }),
      node('flag', 'game.setFlag', { flag: 'rolled-back' }),
      node('yes', 'math.constBool', { value: true }),
    ];
    g.edges = [
      edge('e1', 'ev', 'out', 'at', 'in'),
      edge('e2', 'at', 'body', 'give', 'in'),
      edge('e3', 'give', 'out', 'boom', 'in'),
      edge('e4', 'at', 'rolledBack', 'flag', 'in'),
      edge('e5', 'yes', 'value', 'flag', 'value'),
    ];
    const { ex, sink } = buildExecutor(g);
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('completed');
    expect(sink.items.get('gem') ?? 0).toBe(0); // buffered effect discarded
    expect(sink.flags.get('rolled-back')).toBe(true); // rolledBack path ran
    expect(r.errors.some((e) => e.code === 'INJECTED_FAILURE')).toBe(true);
    expect(ex.halted).toBe(false);
  });

  it('M14-T25: atomic block commits as one transaction on success', async () => {
    const g = emptyGraph('atomic2', 'Atomic2');
    g.permissions = ['game.inventory', 'game.flags'];
    g.nodes = [
      node('ev', 'event.onStart'), node('at', 'flow.atomic'),
      node('give', 'game.giveItem', { itemId: 'gem' }),
      node('flag', 'game.setFlag', { flag: 'in-atomic' }),
      node('yes', 'math.constBool', { value: true }),
      node('done', 'game.setFlag', { flag: 'committed' }),
    ];
    g.edges = [
      edge('e1', 'ev', 'out', 'at', 'in'), edge('e2', 'at', 'body', 'give', 'in'),
      edge('e3', 'give', 'out', 'flag', 'in'), edge('e4', 'yes', 'value', 'flag', 'value'),
      edge('e5', 'at', 'committed', 'done', 'in'), edge('e6', 'yes', 'value', 'done', 'value'),
    ];
    const { ex, sink } = buildExecutor(g);
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('completed');
    expect(sink.items.get('gem')).toBe(1);
    expect(sink.flags.get('in-atomic')).toBe(true);
    expect(sink.flags.get('committed')).toBe(true);
  });

  it('M14-T26: function graph call passes args and returns value', async () => {
    const fn = emptyGraph('fn-double', 'Double');
    fn.nodes = [
      node('entry', 'event.funcEntry'),
      node('mul', 'math.multiply'),
      node('two', 'math.constNumber', { value: 2 }),
      node('ret', 'func.return'),
    ];
    fn.edges = [
      edge('e1', 'entry', 'out', 'ret', 'in'),
      edge('e2', 'entry', 'arg0', 'mul', 'a'),
      edge('e3', 'two', 'value', 'mul', 'b'),
      edge('e4', 'mul', 'value', 'ret', 'value'),
    ];
    const main = emptyGraph('main', 'Main');
    main.variables = [{ id: 'v-out', name: 'out', type: 'number', initial: 0 }];
    main.nodes = [
      node('ev', 'event.onStart'),
      node('call', 'func.call', { graphId: 'fn-double' }),
      node('seven', 'math.constNumber', { value: 7 }),
      node('set', 'var.set', { variableId: 'v-out' }),
    ];
    main.edges = [
      edge('e1', 'ev', 'out', 'call', 'in'),
      edge('e2', 'seven', 'value', 'call', 'arg0'),
      edge('e3', 'call', 'out', 'set', 'in'),
      edge('e4', 'call', 'result', 'set', 'value'),
    ];
    const compiled = compileGraph(main, { graphs: { 'fn-double': fn } });
    expect(compiled.plan).not.toBeNull();
    const ex = new ScriptExecutor(compiled.plan!, new CommandAdapter(new RecordingSink(), new Set()), makeHost(new RecordingSink()));
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('completed');
    expect(ex.snapshotState().vars['v-out']).toBe(14);
  });

  it('M14-T27: dispose releases instance; snapshot/restore preserves vars + seen events', async () => {
    const { ex } = buildExecutor(rewardGraph());
    await ex.dispatch({ eventId: 'ev-1', type: 'questComplete', payload: { questId: 'q1' } });
    const snap = ex.snapshotState();
    const fresh = buildExecutor(rewardGraph());
    fresh.ex.restoreState(snap);
    expect((await fresh.ex.dispatch({ eventId: 'ev-1', type: 'questComplete', payload: { questId: 'q1' } })).status).toBe('duplicate');
    ex.dispose();
    expect((await ex.dispatch({ eventId: 'ev-2', type: 'questComplete', payload: { questId: 'q1' } })).status).toBe('disposed');
  });

  it('M14-T42: durable quest event survives >10000 transient evictions and save/restore; transient event replays', async () => {
    const g = emptyGraph('t42', 'T42');
    g.permissions = ['game.inventory', 'ui.message'];
    g.nodes = [
      node('evQ', 'event.onQuestComplete', { questId: 'q1' }),
      node('give', 'game.giveItem', { itemId: 'gem' }),
      node('evC', 'event.onCustom', { name: 'ping' }),
      node('msg', 'ui.showMessage', { text: 'ping' }),
    ];
    g.edges = [edge('e1', 'evQ', 'out', 'give', 'in'), edge('e2', 'evC', 'out', 'msg', 'in')];
    const { ex, sink } = buildExecutor(g);
    const questEv = { eventId: 'quest-1', type: 'questComplete', payload: { questId: 'q1', title: 'Q' } };
    expect((await ex.dispatch(questEv)).status).toBe('completed');
    expect(sink.items.get('gem')).toBe(1);
    const customEv = { eventId: 'custom-1', type: 'custom', payload: { name: 'ping' } };
    expect((await ex.dispatch(customEv)).status).toBe('completed');
    // Flood transient cache past 10000 (no-entry tick events are remembered).
    for (let i = 0; i < 10001; i++) {
      await ex.dispatch({ eventId: `flood-${i}`, type: 'tick' });
    }
    expect(ex.transientSeenCount).toBeLessThanOrEqual(10000);
    expect(ex.durableSeenCount).toBe(1);
    // Old durable event: still duplicate, reward not re-granted.
    const dup = await ex.dispatch(questEv);
    expect(dup.status).toBe('duplicate');
    expect(sink.items.get('gem')).toBe(1);
    // Evicted transient event: the graph re-executes (executor layer replayed),
    // while the adapter's own key cache still dedupes the identical intent —
    // transient effects repeat only after BOTH layers evict (adapter layer
    // replay is covered by the M14-T42 adapter test).
    const replay = await ex.dispatch(customEv);
    expect(replay.status).toBe('completed');
    expect(replay.effects).toHaveLength(1);
    expect(replay.effects[0]!.deduped).toBe(true);
    expect(sink.intents.filter((i) => i.type === 'ui.showMessage')).toHaveLength(1);
    // Save/restore into a fresh executor+adapter: durable event stays duplicate.
    const snap = ex.snapshotState();
    expect(snap.durableSeenEvents).toEqual(['quest-1']);
    expect(snap.durableEffectKeys.length).toBeGreaterThan(0);
    const fresh = buildExecutor(g);
    fresh.ex.restoreState(snap);
    expect((await fresh.ex.dispatch(questEv)).status).toBe('duplicate');
    expect(fresh.sink.items.get('gem') ?? 0).toBe(0);
  }, 30_000);

  it('M14-T42b: an event committing a durable effect is promoted (interact -> reward cannot re-grant after eviction)', async () => {
    const g = emptyGraph('t42b', 'T42b');
    g.permissions = ['game.inventory'];
    g.nodes = [
      node('ev', 'event.onInteract', { entityId: 'lever' }),
      node('give', 'game.giveItem', { itemId: 'coin' }),
    ];
    g.edges = [edge('e1', 'ev', 'out', 'give', 'in')];
    const { ex, sink } = buildExecutor(g);
    const ev = { eventId: 'lever-1', type: 'interact', payload: { entityId: 'lever', entity: 'lever', kind: 'lever' } };
    expect((await ex.dispatch(ev)).status).toBe('completed');
    expect(sink.items.get('coin')).toBe(1);
    expect(ex.durableSeenCount).toBe(1); // promoted by the committed durable effect
    for (let i = 0; i < 10001; i++) await ex.dispatch({ eventId: `flood-${i}`, type: 'tick' });
    expect((await ex.dispatch(ev)).status).toBe('duplicate');
    expect(sink.items.get('coin')).toBe(1);
  }, 30_000);

  it('M14-ACTION-03: setPersistentField emits a durable scene.persistent intent; setComponentField stays transient', async () => {
    const g = emptyGraph('persist', 'Persist');
    g.permissions = ['scene.persistent', 'scene.component'];
    g.nodes = [
      node('ev', 'event.onStart'),
      node('pf', 'scene.setPersistentField', { entityId: 'door', componentType: 'MeshRenderer', field: 'material' }),
      node('mat', 'math.constString', { value: 'gold' }),
      node('tf', 'scene.setComponentField', { entityId: 'lever', componentType: 'MeshRenderer', field: 'material' }),
      node('mat2', 'math.constString', { value: 'temp' }),
    ];
    g.edges = [
      edge('e1', 'ev', 'out', 'pf', 'in'), edge('e2', 'mat', 'value', 'pf', 'value'),
      edge('e3', 'pf', 'out', 'tf', 'in'), edge('e4', 'mat2', 'value', 'tf', 'value'),
    ];
    const { ex, sink, adapter } = buildExecutor(g);
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('completed');
    expect(sink.intents.map((i) => i.type)).toEqual(['scene.setPersistentField', 'scene.setComponentField']);
    expect(sink.intents[0]).toMatchObject({ capability: 'scene.persistent', params: { entityId: 'door', field: 'material', value: 'gold' } });
    // Persistent intent key is durable; temporary intent key is not.
    expect(adapter.isDurableCommitted(sink.intents[0]!.idempotencyKey)).toBe(true);
    expect(adapter.isDurableCommitted(sink.intents[1]!.idempotencyKey)).toBe(false);
    expect(ex.snapshotState().durableEffectKeys).toContain(sink.intents[0]!.idempotencyKey);
  });

  it('M14-T47: atomic rollback discards custom events queued inside the body', async () => {
    const g = emptyGraph('atomic-custom', 'AtomicCustom');
    g.permissions = ['game.flags'];
    g.nodes = [
      node('ev', 'event.onStart'), node('at', 'flow.atomic'),
      node('emit', 'flow.emitCustom', { name: 'ping' }),
      node('boom', 'debug.fail', { message: 'rollback' }),
      node('on', 'event.onCustom', { name: 'ping' }),
      node('flag', 'game.setFlag', { flag: 'pong' }),
      node('yes', 'math.constBool', { value: true }),
    ];
    g.edges = [
      edge('e1', 'ev', 'out', 'at', 'in'),
      edge('e2', 'at', 'body', 'emit', 'in'),
      edge('e3', 'emit', 'out', 'boom', 'in'),
      edge('e4', 'on', 'out', 'flag', 'in'),
      edge('e5', 'yes', 'value', 'flag', 'value'),
    ];
    const { ex, sink } = buildExecutor(g);
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('completed'); // rolledBack path (no continuation) completes dispatch
    expect(sink.flags.get('pong')).toBeUndefined(); // queued custom event never dispatched
    expect(r.trace.some((t) => t.status === 'rolledBack')).toBe(true);
  });

  it('M14-T28: custom events chain within one dispatch tree, bounded', async () => {
    const g = emptyGraph('custom', 'Custom');
    g.permissions = ['game.flags'];
    g.nodes = [
      node('ev', 'event.onStart'),
      node('emit', 'flow.emitCustom', { name: 'ping' }),
      node('on', 'event.onCustom', { name: 'ping' }),
      node('flag', 'game.setFlag', { flag: 'pong' }),
      node('yes', 'math.constBool', { value: true }),
    ];
    g.edges = [
      edge('e1', 'ev', 'out', 'emit', 'in'),
      edge('e2', 'on', 'out', 'flag', 'in'),
      edge('e3', 'yes', 'value', 'flag', 'value'),
    ];
    const { ex, sink } = buildExecutor(g);
    const r = await ex.dispatch({ eventId: 's1', type: 'start' });
    expect(r.status).toBe('completed');
    expect(sink.flags.get('pong')).toBe(true);
  });
});
