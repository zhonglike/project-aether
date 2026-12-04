// M14 script-graph editor helper checks: draft editing operations stay
// pure, connection type rules hold, compile summary gates saving.
// Run: npx tsx tests/unit-script-graph.mts
import {
  addNode, addVariable, compileSummary, connectPorts, createDraftGraph,
  moveNode, removeEdge, removeNode, requiredCapabilities, setNodeParam,
  togglePermission,
} from '../apps/editor/src/scriptGraph.js';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ok: ${name}`);
  else { failures++; console.error(`  FAIL: ${name} ${detail}`); }
}

let g = createDraftGraph([]);
check('draft graph has onStart entry', g.nodes.length === 1 && g.nodes[0]!.type === 'event.onStart');
g = addNode(g, 'game.giveItem');
g = addNode(g, 'math.constNumber');
check('addNode appends with defaults', g.nodes.length === 3);
const give = g.nodes.find((n) => n.type === 'game.giveItem')!;
const num = g.nodes.find((n) => n.type === 'math.constNumber')!;
g = setNodeParam(g, give.id, 'itemId', 'gem');
g = setNodeParam(g, num.id, 'value', 3);

let r = connectPorts(g, { node: 'onStart', port: 'out' }, { node: give.id, port: 'in' });
check('exec connect ok', !r.error, r.error);
g = r.graph;
r = connectPorts(g, { node: num.id, port: 'value' }, { node: give.id, port: 'count' });
check('number->number connect ok', !r.error, r.error);
g = r.graph;
r = connectPorts(g, { node: num.id, port: 'value' }, { node: give.id, port: 'in' });
check('number->exec rejected', !!r.error);
r = connectPorts(g, { node: give.id, port: 'out' }, { node: give.id, port: 'in' });
check('self connect rejected', !!r.error);

// Reconnect replaces the edge into an input (single-input rule).
const before = g.edges.length;
r = connectPorts(g, { node: num.id, port: 'value' }, { node: give.id, port: 'count' });
check('reconnect replaces edge', r.graph.edges.length === before);

check('required capabilities derived from nodes', requiredCapabilities(g).join() === 'game.inventory');
let s = compileSummary(g, { [g.graphId]: g });
check('compile blocked without permission', !s.ok && s.errors.some((d) => d.code === 'PERMISSION_NOT_GRANTED'));
g = togglePermission(g, 'game.inventory', true);
s = compileSummary(g, { [g.graphId]: g });
check('compile passes after granting permission', s.ok && !!s.planHash, JSON.stringify(s.errors));

g = addVariable(g, 'counter', 'number');
check('variable added with typed initial', g.variables[0]!.initial === 0);
g = moveNode(g, give.id, 120.4, 88.6);
check('moveNode rounds position', g.nodes.find((n) => n.id === give.id)!.x === 120);
const edgeId = g.edges[0]!.id;
g = removeEdge(g, edgeId);
check('removeEdge drops the edge', !g.edges.some((e) => e.id === edgeId));
g = removeNode(g, give.id);
check('removeNode drops incident edges', g.edges.every((e) => e.from.node !== give.id && e.to.node !== give.id));

if (failures > 0) { console.error(`UNIT SCRIPT GRAPH: ${failures} FAILURES`); process.exit(1); }
console.log('UNIT SCRIPT GRAPH PASS');
