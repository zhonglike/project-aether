// Produce a diagnostics sample for the M14 report: compile diagnostics for
// a broken graph + execution trace for a fault-injected graph.
import { writeFileSync } from 'node:fs';
import { CommandAdapter, ScriptExecutor, compileGraph, type GraphDocument } from '../packages/scripting/src/index.js';

const broken: GraphDocument = {
  format: 'aether-graph', formatVersion: 1, graphId: 'broken', name: 'Broken', version: 1,
  permissions: [], variables: [],
  nodes: [
    { id: 'ev', type: 'event.onStart', x: 0, y: 0, params: {} },
    { id: 'give', type: 'game.giveItem', x: 0, y: 0, params: { itemId: 'gem' } },
    { id: 'num', type: 'math.constNumber', x: 0, y: 0, params: { value: 3 } },
    { id: 'flag', type: 'game.setFlag', x: 0, y: 0, params: { flag: 'x' } },
  ],
  edges: [
    { id: 'e1', from: { node: 'ev', port: 'out' }, to: { node: 'give', port: 'in' } },
    { id: 'e2', from: { node: 'num', port: 'value' }, to: { node: 'flag', port: 'value' } },
  ],
  groups: [],
};

const faultGraph: GraphDocument = {
  format: 'aether-graph', formatVersion: 1, graphId: 'fault', name: 'Fault', version: 1,
  permissions: ['game.inventory', 'game.flags'], variables: [],
  nodes: [
    { id: 'ev', type: 'event.onQuestComplete', x: 0, y: 0, params: { questId: 'q1' } },
    { id: 'give', type: 'game.giveItem', x: 0, y: 0, params: { itemId: 'gem' } },
    { id: 'boom', type: 'debug.fail', x: 0, y: 0, params: { message: 'injected fault' } },
    { id: 'flag', type: 'game.setFlag', x: 0, y: 0, params: { flag: 'after' } },
    { id: 'yes', type: 'math.constBool', x: 0, y: 0, params: { value: true } },
  ],
  edges: [
    { id: 'e1', from: { node: 'ev', port: 'out' }, to: { node: 'give', port: 'in' } },
    { id: 'e2', from: { node: 'give', port: 'out' }, to: { node: 'boom', port: 'in' } },
    { id: 'e3', from: { node: 'boom', port: 'out' }, to: { node: 'flag', port: 'in' } },
    { id: 'e4', from: { node: 'yes', port: 'value' }, to: { node: 'flag', port: 'value' } },
  ],
  groups: [],
};

const brokenResult = compileGraph(broken);
const { plan } = compileGraph(faultGraph);
const items = new Map<string, number>();
const sink = {
  execute(intent: { type: string; params: Record<string, unknown> }) {
    if (intent.type === 'game.giveItem') items.set(String(intent.params['itemId']), (items.get(String(intent.params['itemId'])) ?? 0) + 1);
    return { ok: true };
  },
};
const ex = new ScriptExecutor(plan!, new CommandAdapter(sink, new Set(plan!.permissions)), {
  now: () => performance.now(), query: () => undefined,
});
const report = await ex.dispatch({ eventId: 'ev-1', type: 'questComplete', payload: { questId: 'q1', title: 'Q' } });
const dup = await ex.dispatch({ eventId: 'ev-1', type: 'questComplete', payload: { questId: 'q1', title: 'Q' } });

const sample = {
  compileDiagnostics: brokenResult.diagnostics,
  faultReport: {
    status: report.status,
    errors: report.errors,
    effects: report.effects,
    trace: report.trace,
    traceHash: report.traceHash,
    budgetUsed: report.budgetUsed,
    budgetMax: report.budgetMax,
  },
  duplicateReport: { status: dup.status, effects: dup.effects },
  sinkItems: Object.fromEntries(items),
};
writeFileSync('docs/evidence/m14/trace-sample.json', JSON.stringify(sample, null, 2));
console.log(JSON.stringify(sample, null, 2));
