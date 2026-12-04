// M14 editor e2e: script graph authoring through the real editor store +
// backend (graph.save/graph.delete M0 commands, undo, persistence across
// scene reopen, compile gate).
// Run: AETHER_E2E_BASE=http://127.0.0.1:8000 npx tsx tests/e2e-editor-m14.mts
const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';
const origFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' && input.startsWith('/') ? BASE + input : input;
  return origFetch(url as never, init);
}) as typeof fetch;

const { initSession } = await import('../apps/editor/src/api.js');
const { useEditor } = await import('../apps/editor/src/store.js');
const sg = await import('../apps/editor/src/scriptGraph.js');

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
}
const st = () => useEditor.getState();
const graphs = () => (st().mirror!.settings['graphs'] ?? {}) as Record<string, { version: number; nodes: unknown[]; name: string }>;

await initSession();
await st().init();
await st().createProject('M14 E2E Project');
await st().createScene('M14 E2E Scene');
assert(st().sceneId !== null, 'scene opened');
const sceneId = st().sceneId!;

// Build a graph with the panel helpers.
let g = sg.createDraftGraph([]);
g = sg.addNode(g, 'game.giveItem');
const give = g.nodes.find((n) => n.type === 'game.giveItem')!;
g = sg.setNodeParam(g, give.id, 'itemId', 'gem');
g = sg.connectPorts(g, { node: 'onStart', port: 'out' }, { node: give.id, port: 'in' }).graph;
g = sg.togglePermission(g, 'game.inventory', true);
const summary = sg.compileSummary(g, { [g.graphId]: g });
assert(summary.ok, 'graph compiles before save');

// Compile gate: an unsupported node must not reach graph.save.
const bad = { ...g, nodes: [...g.nodes, { id: 'bad1', type: 'nope.nope', x: 0, y: 0, params: {} }] };
assert(!sg.compileSummary(bad, { [g.graphId]: bad }).ok, 'compile gate blocks unsupported node graph');

// Save via M0 command.
const rev0 = st().revision;
const r1 = await st().submit('graph.save', { graphId: g.graphId, graph: g });
assert(r1.status === 'committed', 'graph.save committed');
assert(st().revision === rev0 + 1, 'graph.save is one revision');
assert(graphs()[g.graphId]?.version === 1, 'stored graph version 1');
assert(graphs()[g.graphId]?.nodes.length === 2, 'stored graph has 2 nodes');

// Edit + save again -> version 2.
g = sg.addNode(g, 'ui.showMessage');
const msg = g.nodes.find((n) => n.type === 'ui.showMessage')!;
g = sg.setNodeParam(g, msg.id, 'text', 'hello');
g = sg.connectPorts(g, { node: give.id, port: 'out' }, { node: msg.id, port: 'in' }).graph;
g = sg.togglePermission(g, 'ui.message', true);
assert(sg.compileSummary(g, { [g.graphId]: g }).ok, 'edited graph compiles');
const r2 = await st().submit('graph.save', { graphId: g.graphId, graph: g });
assert(r2.status === 'committed', 'second graph.save committed');
assert(graphs()[g.graphId]?.version === 2, 'stored graph version 2');
assert(graphs()[g.graphId]?.nodes.length === 3, 'stored graph has 3 nodes');

// Undo restores the previous graph document exactly.
await st().undo();
assert(graphs()[g.graphId]?.nodes.length === 2, 'undo restores previous graph (2 nodes)');
await st().redo();
assert(graphs()[g.graphId]?.nodes.length === 3, 'redo reapplies graph edit (3 nodes)');

// Malformed graph is rejected by core with zero change.
const revBad = st().revision;
const rb = await st().submit('graph.save', { graphId: 'x', graph: { format: 'nope', graphId: 'x', nodes: [], edges: [], variables: [] } });
assert(rb.status === 'rejected', 'malformed graph.save rejected');
assert(st().revision === revBad, 'rejected save leaves revision unchanged');

// Persistence: close + reopen the scene; the graph survives.
await st().closeScene();
await st().openScene(sceneId);
assert(graphs()[g.graphId]?.nodes.length === 3, 'graph persists across scene reopen');
assert(graphs()[g.graphId]?.version === 2, 'persisted graph version 2');

// Delete via M0 command; second delete rejected.
const rd = await st().submit('graph.delete', { graphId: g.graphId });
assert(rd.status === 'committed', 'graph.delete committed');
assert(!(g.graphId in graphs()), 'graph removed from settings');
const rd2 = await st().submit('graph.delete', { graphId: g.graphId });
assert(rd2.status === 'rejected', 'second graph.delete rejected');

console.log('E2E EDITOR M14 PASS');
