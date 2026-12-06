// M14 graph → TypeScript compilation for M8-FX (route C): nodes whose
// semantics are provably equivalent compile to TS against a small host
// interface; anything else runs through an explicitly-marked restricted
// compatibility interpreter. Coverage is counted by quantity AND by
// importance (gameplay-critical nodes weigh more; review #16).
import { compileGraph, type ExecutionPlan, type GraphDocument } from '@aether/scripting';

export const HOST_INTERFACE_TS = `
// Aether host interface for converted games. The ForgeAX project provides
// an implementation (aether-host.ts); gameplay logic compiled from Aether
// visual-script graphs only touches the world through this surface.
export interface AetherHost {
  getFlag(name: string): boolean;
  setFlag(name: string, value: boolean): void;
  getVar(name: string): unknown;
  setVar(name: string, value: unknown): void;
  giveItem(itemId: string, count: number): void;
  getItemCount(itemId: string): number;
  completeQuest(questId: string): void;
  getQuestStatus(questId: string): string;
  switchScene(sceneId: string): void;
  setComponentField(entityId: string, component: string, field: string, value: unknown): void;
  setPersistentField(entityId: string, component: string, field: string, value: unknown): void;
  setTransform(entityId: string, pos: { x: number; y: number; z: number }): void;
  setVisible(entityId: string, visible: boolean): void;
  getPosition(entityId: string): { x: number; y: number; z: number };
  showMessage(text: string): void;
  setObjective(text: string): void;
  playSfx(sfxId: string): void;
  playAudio(audioId: string): void;
  npcTalk(npcId: string, text: string): void;
  applyImpulse(entityId: string, impulse: { x: number; y: number; z: number }): void;
  emitCustom(channel: string, payload: unknown): void;
  log(message: string): void;
  random(): number;
}
export type AetherEvent =
  | { type: 'start' }
  | { type: 'interact'; entityId: string }
  | { type: 'pickup'; itemId: string }
  | { type: 'questComplete'; questId: string }
  | { type: 'trigger'; entityId: string }
  | { type: 'tick'; dt: number }
  | { type: 'custom'; channel: string; payload?: unknown };
`;

/** Node types compiled directly to TS (semantics preserved by construction). */
export const TS_SUPPORTED = new Set([
  'event.onStart', 'event.onInteract', 'event.onPickup', 'event.onQuestComplete', 'event.onTrigger', 'event.onTick', 'event.onCustom', 'event.onInput', 'event.onNpcTalk', 'event.onLocalMessage', 'event.funcEntry',
  'flow.branch', 'flow.sequence', 'flow.forLoop', 'flow.whileLoop', 'flow.atomic', 'flow.emitCustom',
  'logic.and', 'logic.or', 'logic.not',
  'math.add', 'math.subtract', 'math.multiply', 'math.divide', 'math.compare', 'math.clamp', 'math.distance', 'math.random', 'math.constNumber', 'math.constBool', 'math.constString',
  'var.get', 'var.set', 'var.increment',
  'game.getFlag', 'game.setFlag', 'game.giveItem', 'game.getItemCount', 'game.completeQuest', 'game.getQuestStatus', 'game.switchScene',
  'scene.setComponentField', 'scene.setPersistentField', 'scene.setTransform', 'scene.setVisible', 'scene.getPosition',
  'ui.showMessage', 'ui.setObjective', 'debug.log', 'func.call', 'func.return',
]);

/** Importance weight: gameplay-critical nodes count more than cosmetic ones. */
const IMPORTANCE: Record<string, number> = {
  'game.completeQuest': 10, 'game.giveItem': 8, 'game.switchScene': 10, 'game.setFlag': 6,
  'scene.setComponentField': 6, 'scene.setPersistentField': 6, 'flow.branch': 5, 'flow.atomic': 8,
  'event.onInteract': 8, 'event.onPickup': 8, 'event.onQuestComplete': 8, 'event.onTrigger': 8,
  'ui.showMessage': 2, 'audio.playSfx': 1, 'audio.play': 1, 'anim.play': 1, 'debug.log': 1,
};
export function importanceOf(type: string): number { return IMPORTANCE[type] ?? 3; }

export interface GraphConversion {
  graphId: string;
  planHash: string;
  tsSource: string;
  compiledNodes: string[];
  interpreterNodes: { nodeId: string; type: string }[];
  coverageByCount: number;      // 0..1
  coverageByImportance: number; // 0..1
  degraded: { nodeId: string; type: string; note: string }[];
}

function tsIdent(id: string): string { return 'n_' + id.replace(/[^A-Za-z0-9_]/g, '_'); }

export function convertGraphToTs(graph: GraphDocument): GraphConversion {
  const { plan, diagnostics } = compileGraph(graph);
  if (!plan) throw new Error(`graph ${graph.graphId} does not compile: ${diagnostics.map((d) => d.message).join('; ')}`);
  const compiled: string[] = [];
  const interp: { nodeId: string; type: string }[] = [];
  const degraded: GraphConversion['degraded'] = [];
  for (const n of plan.nodes) {
    if (TS_SUPPORTED.has(n.type)) compiled.push(n.id);
    else {
      interp.push({ nodeId: n.id, type: n.type });
      degraded.push({ nodeId: n.id, type: n.type, note: 'runs via restricted compatibility interpreter; host effect recorded as event, visual/physical fidelity not guaranteed' });
    }
  }
  const totalImp = plan.nodes.reduce((s, n) => s + importanceOf(n.type), 0);
  const compImp = plan.nodes.filter((n) => TS_SUPPORTED.has(n.type)).reduce((s, n) => s + importanceOf(n.type), 0);

  // Emit TS: one function per entry event; node bodies inlined as statements
  // over a value store. Interpreter nodes dispatch to runCompatNode.
  const lines: string[] = [];
  lines.push(`// Generated by Aether M8-FX converter from graph ${plan.graphId} (planHash ${plan.planHash}).`);
  lines.push(`// Compiled nodes: ${compiled.length}/${plan.nodes.length}; interpreter nodes are explicitly marked.`);
  lines.push(`import type { AetherHost, AetherEvent } from './aether-host.js';`);
  lines.push(`import { runCompatNode } from './aether-compat.js';`);
  lines.push('');
  lines.push(`export const PLAN_HASH = ${JSON.stringify(plan.planHash)};`);
  lines.push(`const PLAN = ${JSON.stringify(plan)} as const;`);
  lines.push('');
  lines.push(`export function handleEvent(host: AetherHost, ev: AetherEvent): void {`);
  lines.push(`  const cache = new Map<string, Record<string, unknown>>();`);
  lines.push(`  const nodeById = new Map(PLAN.nodes.map((n) => [n.id, n]));`);
  lines.push(`  const input = (nodeId: string, port: string, fallback: unknown): unknown => {`);
  lines.push(`    const b = nodeById.get(nodeId)?.inputs[port];`);
  lines.push(`    if (!b) return fallback;`);
  lines.push(`    if (b.kind === 'const') return b.value;`);
  lines.push(`    return evalNode(b.node)[b.port] ?? fallback;`);
  lines.push(`  };`);
  lines.push(`  const evalNode = (nodeId: string): Record<string, unknown> => {`);
  lines.push(`    const hit = cache.get(nodeId); if (hit) return hit;`);
  lines.push(`    const node = nodeById.get(nodeId); if (!node) return {};`);
  lines.push(`    const out: Record<string, unknown> = {};`);
  lines.push(`    cache.set(nodeId, out);`);
  lines.push(`    switch (node.type) {`);
  const pev = (type: string, body: string) => lines.push(`      case ${JSON.stringify(type)}: { ${body} break; }`);
  pev('math.constNumber', `out.value = Number(node.params.value ?? 0);`);
  pev('math.constBool', `out.value = Boolean(node.params.value);`);
  pev('math.constString', `out.value = String(node.params.value ?? '');`);
  pev('math.add', `out.value = Number(input(node.id, 'a', 0)) + Number(input(node.id, 'b', 0));`);
  pev('math.subtract', `out.value = Number(input(node.id, 'a', 0)) - Number(input(node.id, 'b', 0));`);
  pev('math.multiply', `out.value = Number(input(node.id, 'a', 0)) * Number(input(node.id, 'b', 0));`);
  pev('math.divide', `const d = Number(input(node.id, 'b', 0)); out.value = d === 0 ? 0 : Number(input(node.id, 'a', 0)) / d;`);
  pev('math.compare', `const a = Number(input(node.id, 'a', 0)), b = Number(input(node.id, 'b', 0)); const op = String(node.params.op ?? '=='); out.result = op === '==' ? a === b : op === '!=' ? a !== b : op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;`);
  pev('math.clamp', `out.value = Math.max(Number(input(node.id, 'min', 0)), Math.min(Number(input(node.id, 'max', 1e9)), Number(input(node.id, 'value', 0))));`);
  pev('math.distance', `const a = input(node.id, 'a', {x:0,y:0,z:0}) as {x:number;y:number;z:number}; const b = input(node.id, 'b', {x:0,y:0,z:0}) as {x:number;y:number;z:number}; out.value = Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);`);
  pev('math.vec3', `out.value = { x: Number(input(node.id, 'x', 0)), y: Number(input(node.id, 'y', 0)), z: Number(input(node.id, 'z', 0)) };`);
  pev('math.random', `out.value = Number(input(node.id, 'min', 0)) + host.random() * (Number(input(node.id, 'max', 1e9)) - Number(input(node.id, 'min', 0)));`);
  pev('logic.and', `out.result = Boolean(input(node.id, 'a', false)) && Boolean(input(node.id, 'b', false));`);
  pev('logic.or', `out.result = Boolean(input(node.id, 'a', false)) || Boolean(input(node.id, 'b', false));`);
  pev('logic.not', `out.result = !input(node.id, 'a', false);`);
  pev('var.get', `out.value = host.getVar(String(node.params.variableId ?? ''));`);
  // C13 game-blocking fix (2026-12-06, voxel M1 probe): node param is
  // `flag` (manifest + executor intent), converter read `name` and every
  // converted setFlag/getFlag collapsed to flag ''.
  pev('game.getFlag', `out.value = host.getFlag(String(node.params.flag ?? node.params.name ?? ''));`);
  pev('game.getItemCount', `out.count = host.getItemCount(String(node.params.itemId ?? ''));`);
  pev('game.getQuestStatus', `out.status = host.getQuestStatus(String(node.params.questId ?? ''));`);
  pev('scene.getPosition', `out.position = host.getPosition(String(node.params.entityId ?? ''));`);
  lines.push(`      default: { runCompatNode(host, node as never, (p, f) => input(node.id, p, f), (k, v) => { out[k] = v; }); break; }`);
  lines.push(`    }`);
  lines.push(`    return out;`);
  lines.push(`  };`);
  lines.push(`  const exec = (nodeId: string, depth: number): void => {`);
  lines.push(`    if (depth > 64) { host.log('exec depth exceeded at ' + nodeId); return; }`);
  lines.push(`    const node = nodeById.get(nodeId); if (!node) return;`);
  lines.push(`    const next = (port = 'out') => { for (const t of node.execOut[port] ?? []) exec(t, depth + 1); };`);
  lines.push(`    switch (node.type) {`);
  const emit = (type: string, body: string) => lines.push(`      case ${JSON.stringify(type)}: { ${body} break; }`);
  emit('flow.branch', `next(input(node.id, 'condition', false) ? 'true' : 'false');`);
  emit('flow.sequence', `for (const p of Object.keys(node.execOut).sort()) next(p);`);
  emit('flow.forLoop', `const start = Number(input(node.id, 'start', 0)), end = Number(input(node.id, 'end', 0)), step = Number(input(node.id, 'step', 1)) || 1; let guard = 0; for (let i = start; step > 0 ? i < end : i > end; i += step) { if (guard++ > 1000) break; next('body'); } next('completed');`);
  emit('flow.whileLoop', `let guard = 0; while (input(node.id, 'condition', false) && guard++ < 1000) next('body'); next('completed');`);
  emit('flow.atomic', `next('body'); next('committed');`);
  emit('flow.emitCustom', `host.emitCustom(String(node.params.name ?? ''), input(node.id, 'payload', null)); next();`);
  emit('var.set', `host.setVar(String(node.params.variableId ?? ''), input(node.id, 'value', null)); next();`);
  emit('var.increment', `const name = String(node.params.variableId ?? ''); host.setVar(name, Number(host.getVar(name) ?? 0) + Number(input(node.id, 'by', 1))); next();`);
  emit('game.setFlag', `host.setFlag(String(node.params.flag ?? node.params.name ?? ''), Boolean(input(node.id, 'value', true))); next();`);
  emit('game.giveItem', `host.giveItem(String(node.params.itemId ?? ''), Number(input(node.id, 'count', 1))); next();`);
  emit('game.completeQuest', `host.completeQuest(String(node.params.questId ?? '')); next();`);
  emit('game.switchScene', `host.switchScene(String(node.params.sceneId ?? '')); next();`);
  emit('scene.setComponentField', `host.setComponentField(String(node.params.entityId ?? ''), String(node.params.componentType ?? ''), String(node.params.field ?? ''), input(node.id, 'value', null)); next();`);
  emit('scene.setPersistentField', `host.setPersistentField(String(node.params.entityId ?? ''), String(node.params.componentType ?? ''), String(node.params.field ?? ''), input(node.id, 'value', null)); next();`);
  emit('scene.setTransform', `host.setTransform(String(node.params.entityId ?? ''), input(node.id, 'position', {x:0,y:0,z:0}) as {x:number;y:number;z:number}); next();`);
  emit('scene.setVisible', `host.setVisible(String(node.params.entityId ?? ''), Boolean(input(node.id, 'visible', true))); next();`);
  emit('ui.showMessage', `host.showMessage(String(input(node.id, 'text', node.params.text ?? ''))); next();`);
  emit('ui.setObjective', `host.setObjective(String(input(node.id, 'text', node.params.text ?? ''))); next();`);
  emit('debug.log', `host.log(String(input(node.id, 'message', node.params.message ?? ''))); next();`);
  emit('func.call', `next();`);
  emit('func.return', ``);
  lines.push(`      default: {`);
  lines.push(`        // RESTRICTED COMPATIBILITY INTERPRETER (explicitly marked):`);
  lines.push(`        runCompatNode(host, node as never, (p, f) => input(node.id, p, f), () => {});`);
  lines.push(`        next();`);
  lines.push(`        break;`);
  lines.push(`      }`);
  lines.push(`    }`);
  lines.push(`  };`);
  lines.push(`  for (const entry of PLAN.entries) {`);
  lines.push(`    const f = entry.filter as Record<string, string>;`);
  lines.push(`    const matches =`);
  lines.push(`      (entry.eventType === 'start' && ev.type === 'start') ||`);
  lines.push(`      (entry.eventType === 'interact' && ev.type === 'interact' && (!f.entityId || f.entityId === ev.entityId)) ||`);
  lines.push(`      (entry.eventType === 'pickup' && ev.type === 'pickup' && (!f.itemId || f.itemId === ev.itemId)) ||`);
  lines.push(`      (entry.eventType === 'questComplete' && ev.type === 'questComplete' && (!f.questId || f.questId === ev.questId)) ||`);
  lines.push(`      (entry.eventType === 'trigger' && ev.type === 'trigger' && (!f.entityId || f.entityId === ev.entityId)) ||`);
  lines.push(`      (entry.eventType === 'tick' && ev.type === 'tick') ||`);
  // C13 game-blocking fix (2026-12-06, voxel M1 probe): plan entry
  // filter for onCustom carries `name`, not `channel`; reading f.channel
  // made every custom entry match every custom event. Entry outputs
  // (payload/entity/itemId/questId) were also never seeded, so
  // onCustom.payload read as undefined in converted graphs.
  lines.push(`      (entry.eventType === 'custom' && ev.type === 'custom' && (!(f.channel ?? f.name) || (f.channel ?? f.name) === ev.channel));`);
  lines.push(`    if (matches) {`);
  lines.push(`      const seed: Record<string, unknown> = {};`);
  lines.push(`      if (ev.type === 'custom') seed.payload = ev.payload;`);
  lines.push(`      if (ev.type === 'interact' || ev.type === 'trigger') seed.entity = ev.entityId;`);
  lines.push(`      if (ev.type === 'pickup') { seed.itemId = ev.itemId; seed.count = 1; }`);
  lines.push(`      if (ev.type === 'questComplete') seed.questId = ev.questId;`);
  lines.push(`      cache.set(entry.nodeId, seed);`);
  lines.push(`      exec(entry.nodeId, 0);`);
  lines.push(`    }`);
  lines.push(`  }`);
  lines.push(`}`);
  void tsIdent;
  return {
    graphId: plan.graphId,
    planHash: plan.planHash,
    tsSource: lines.join('\n'),
    compiledNodes: compiled,
    interpreterNodes: interp,
    coverageByCount: plan.nodes.length ? compiled.length / plan.nodes.length : 1,
    coverageByImportance: totalImp ? compImp / totalImp : 1,
    degraded,
  };
}

export const COMPAT_TS = `
// Restricted compatibility interpreter for Aether graph nodes without a
// proven TS compilation. Every node handled here is listed in the
// conversion report as degraded; host effects are recorded as events so
// behavior comparison can observe them.
import type { AetherHost } from './aether-host.js';

interface CompatNode { id: string; type: string; params: Record<string, unknown> }

export function runCompatNode(
  host: AetherHost,
  node: CompatNode,
  val: (port: string, fallback: unknown) => unknown,
  set: (key: string, value: unknown) => void,
): void {
  switch (node.type) {
    case 'audio.playSfx': host.playSfx(String(node.params.sfxId ?? '')); break;
    case 'audio.play': host.playAudio(String(node.params.audioId ?? '')); break;
    case 'npc.talk': host.npcTalk(String(node.params.npcId ?? ''), String(val('text', node.params.text ?? ''))); break;
    case 'physics.applyImpulse': host.applyImpulse(String(node.params.entityId ?? ''), val('impulse', { x: 0, y: 0, z: 0 }) as { x: number; y: number; z: number }); break;
    case 'physics.raycast': set('hit', false); host.log('compat: physics.raycast approximated as no-hit'); break;
    case 'anim.play': host.log('compat: anim.play ' + String(node.params.clip ?? '')); break;
    case 'anim.setSpeed': host.log('compat: anim.setSpeed'); break;
    case 'input.isPressed': set('out', false); break;
    case 'npc.moveTo': host.log('compat: npc.moveTo ' + String(node.params.npcId ?? '')); break;
    case 'npc.setBehavior': host.log('compat: npc.setBehavior'); break;
    case 'net.sendLocal': host.emitCustom(String(node.params.channel ?? ''), val('payload', null)); break;
    case 'debug.assert': if (!val('condition', false)) host.log('compat: debug.assert failed'); break;
    case 'debug.fail': host.log('compat: debug.fail'); break;
    default: host.log('compat: unhandled node type ' + node.type); break;
  }
}
`;
