// M14 compiler + validator: Graph -> ExecutionPlan.
//
// Validation and execution are fully separated: compileGraph either returns
// a deterministic, versioned ExecutionPlan or a list of diagnostics that
// locate the offending node/edge/port. An invalid graph never produces a
// plan, so it can never trigger scene modification. Unsupported node types
// are errors, never silently skipped.

import { sha256Hex } from '@aether/engine-core';
import {
  NODE_DEF_BY_TYPE, typesCompatible,
  type GraphDiagnostic, type GraphDocument, type GraphNode, type NodeDef,
} from './graph.js';

export type InputBinding =
  | { kind: 'const'; value: unknown }
  | { kind: 'edge'; node: string; port: string };

export interface CompiledNode {
  id: string;
  type: string;
  kind: NodeDef['kind'];
  params: Record<string, unknown>;
  inputs: Record<string, InputBinding>;
  /** exec output port -> target node ids (sorted for determinism). */
  execOut: Record<string, string[]>;
}

export interface PlanEntry {
  nodeId: string;
  eventType: string;
  /** Param-based event filter (entityId/itemId/questId/action/name/channel). */
  filter: Record<string, string>;
}

export interface ExecutionPlan {
  planVersion: 1;
  graphId: string;
  graphVersion: number;
  planHash: string;
  entries: PlanEntry[];
  nodes: CompiledNode[];
  variables: { id: string; name: string; type: string; initial: unknown }[];
  permissions: string[];
  functions: Record<string, ExecutionPlan>;
}

export interface CompileResult {
  plan: ExecutionPlan | null;
  diagnostics: GraphDiagnostic[];
}

export interface CompileOptions {
  /** All graphs in scope (for func.call resolution), keyed by graphId. */
  graphs?: Record<string, GraphDocument>;
  /**
   * M27: externally-registered node definitions (plugin nodes). Types must
   * be namespaced (`plugin.<id>.<name>`); a collision with a builtin type
   * is a compile error, never a shadow. Registration grants nothing: the
   * capability-badge check below applies to external defs identically.
   */
  extraNodeDefs?: NodeDef[];
  /** M35: localization key index. When provided, ui textKey params are
   *  validated: a key absent from the base locale or missing in any
   *  locale produces a WARNING (never an error — the runtime fallback
   *  chain still resolves, but authors should know). */
  localeKeys?: {
    base: string;
    byLocale: Record<string, ReadonlySet<string>>;
  };
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
}

const TYPE_DEFAULTS: Record<string, unknown> = {
  bool: false, number: 0, string: '', vec3: { x: 0, y: 0, z: 0 }, entity: '', any: null,
};

export function compileGraph(graph: GraphDocument, opts: CompileOptions = {}): CompileResult {
  const diagnostics: GraphDiagnostic[] = [];
  const err = (code: string, message: string, nodeId?: string, edgeId?: string, port?: string): void => {
    diagnostics.push({ code, severity: 'error', message, ...(nodeId ? { nodeId } : {}), ...(edgeId ? { edgeId } : {}), ...(port ? { port } : {}) });
  };
  const warn = (code: string, message: string, nodeId?: string): void => {
    diagnostics.push({ code, severity: 'warning', message, ...(nodeId ? { nodeId } : {}) });
  };

  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  // M27 external (plugin) node defs: builtin types always win; an external
  // def colliding with a builtin is rejected, never shadowing it.
  const extraByType = new Map<string, NodeDef>();
  for (const d of opts.extraNodeDefs ?? []) {
    if (NODE_DEF_BY_TYPE.has(d.type)) {
      err('NODE_TYPE_COLLISION', `external node type "${d.type}" collides with a builtin node type`);
      continue;
    }
    if (extraByType.has(d.type)) {
      err('NODE_TYPE_COLLISION', `duplicate external node type "${d.type}"`);
      continue;
    }
    extraByType.set(d.type, d);
  }
  const defOf = (n: GraphNode): NodeDef | undefined => NODE_DEF_BY_TYPE.get(n.type) ?? extraByType.get(n.type);

  // M35: localization key validation (warnings only).
  if (opts.localeKeys) {
    const { base, byLocale } = opts.localeKeys;
    const baseKeys = byLocale[base];
    for (const n of graph.nodes) {
      if (n.type !== 'ui.showMessage' && n.type !== 'ui.setObjective') continue;
      const key = n.params?.['textKey'];
      if (typeof key !== 'string' || key.length === 0) continue;
      if (baseKeys && !baseKeys.has(key)) {
        warn('LOCALE_KEY_MISSING_BASE', `textKey '${key}' is not defined in base locale '${base}'`, n.id);
        continue;
      }
      const missingIn = Object.entries(byLocale)
        .filter(([locale, keys]) => locale !== base && !keys.has(key))
        .map(([locale]) => locale);
      if (missingIn.length) {
        warn('LOCALE_KEY_MISSING', `textKey '${key}' is missing in locale(s): ${missingIn.join(', ')} (fallback chain will apply)`, n.id);
      }
    }
  }

  // Node types + params.
  for (const n of graph.nodes) {
    const d = defOf(n);
    if (!d) {
      err('UNSUPPORTED_NODE', `unsupported node type "${n.type}"`, n.id);
      continue;
    }
    for (const p of d.params) {
      const v = n.params[p.name];
      if (v === undefined) {
        if (p.required && p.default === undefined) err('MISSING_PARAM', `node ${n.id} (${n.type}) requires param "${p.name}"`, n.id, undefined, p.name);
        continue;
      }
      if (p.type === 'number' && (typeof v !== 'number' || !Number.isFinite(v))) err('PARAM_TYPE', `param "${p.name}" must be a finite number`, n.id, undefined, p.name);
      if (p.type === 'string' && typeof v !== 'string') err('PARAM_TYPE', `param "${p.name}" must be a string`, n.id, undefined, p.name);
      if (p.type === 'bool' && typeof v !== 'boolean') err('PARAM_TYPE', `param "${p.name}" must be a boolean`, n.id, undefined, p.name);
      if (p.type === 'entity' && typeof v !== 'string') err('PARAM_TYPE', `param "${p.name}" must be an entity id string`, n.id, undefined, p.name);
      if (p.type === 'enum' && (typeof v !== 'string' || !(p.options ?? []).includes(v))) err('PARAM_TYPE', `param "${p.name}" must be one of ${(p.options ?? []).join('/')}`, n.id, undefined, p.name);
      if (p.type === 'vec3') {
        const o = v as { x?: unknown; y?: unknown; z?: unknown } | null;
        if (!o || typeof o !== 'object' || ![o.x, o.y, o.z].every((c) => typeof c === 'number' && Number.isFinite(c))) {
          err('PARAM_TYPE', `param "${p.name}" must be a vec3`, n.id, undefined, p.name);
        }
      }
    }
    if (d.capability && !graph.permissions.includes(d.capability)) {
      err('PERMISSION_NOT_GRANTED', `node ${n.id} (${n.type}) requires capability "${d.capability}" not declared in graph permissions`, n.id);
    }
    if ((n.type === 'flow.forLoop' || n.type === 'flow.whileLoop')) {
      const m = n.params['maxIterations'];
      if (m !== undefined && (typeof m !== 'number' || m < 1 || m > 10000)) {
        err('LOOP_BUDGET', `loop maxIterations must be within 1..10000`, n.id, undefined, 'maxIterations');
      }
    }
    if (n.type === 'var.get' || n.type === 'var.set' || n.type === 'var.increment') {
      const vid = n.params['variableId'];
      if (typeof vid === 'string' && !graph.variables.some((v) => v.id === vid)) {
        err('UNKNOWN_VARIABLE', `variable "${vid}" is not declared`, n.id, undefined, 'variableId');
      }
    }
  }

  // Edges: port existence, type compatibility, single data input.
  const dataInputs = new Map<string, { node: string; port: string; edgeId: string }>();
  const execEdges: { fromNode: string; fromPort: string; toNode: string }[] = [];
  for (const e of graph.edges) {
    const fromNode = nodeById.get(e.from.node);
    const toNode = nodeById.get(e.to.node);
    if (!fromNode || !toNode) continue; // structural layer already reported
    const fromDef = defOf(fromNode);
    const toDef = defOf(toNode);
    if (!fromDef || !toDef) continue;
    const outPort = fromDef.outputs.find((p) => p.name === e.from.port);
    const inPort = toDef.inputs.find((p) => p.name === e.to.port);
    if (!outPort) { err('UNKNOWN_PORT', `node ${fromNode.id} (${fromNode.type}) has no output port "${e.from.port}"`, fromNode.id, e.id, e.from.port); continue; }
    if (!inPort) { err('UNKNOWN_PORT', `node ${toNode.id} (${toNode.type}) has no input port "${e.to.port}"`, toNode.id, e.id, e.to.port); continue; }
    if (!typesCompatible(outPort.type, inPort.type)) {
      err('TYPE_MISMATCH', `cannot connect ${outPort.type} output "${e.from.port}" to ${inPort.type} input "${e.to.port}"`, toNode.id, e.id, e.to.port);
      continue;
    }
    if (outPort.type === 'exec') {
      execEdges.push({ fromNode: fromNode.id, fromPort: e.from.port, toNode: toNode.id });
    } else {
      const key = `${toNode.id}:${e.to.port}`;
      if (dataInputs.has(key)) err('MULTIPLE_INPUT', `data input ${key} has more than one incoming edge`, toNode.id, e.id, e.to.port);
      dataInputs.set(key, { node: fromNode.id, port: e.from.port, edgeId: e.id });
    }
  }

  // Required data inputs.
  for (const n of graph.nodes) {
    const d = defOf(n);
    if (!d) continue;
    for (const p of d.inputs) {
      if (p.type === 'exec' || !p.required) continue;
      if (dataInputs.has(`${n.id}:${p.name}`)) continue;
      if (n.params[p.name] !== undefined) continue;
      err('MISSING_INPUT', `node ${n.id} (${n.type}) required input "${p.name}" is not connected`, n.id, undefined, p.name);
    }
  }

  // Exec cycles: cycles are only allowed through a loop node's body edge.
  const isLoopBody = (fromNode: string, fromPort: string): boolean => {
    const t = nodeById.get(fromNode)?.type;
    return (t === 'flow.forLoop' || t === 'flow.whileLoop') && fromPort === 'body';
  };
  const execAdj = new Map<string, string[]>();
  for (const e of execEdges) {
    if (isLoopBody(e.fromNode, e.fromPort)) continue;
    const arr = execAdj.get(e.fromNode) ?? [];
    arr.push(e.toNode);
    execAdj.set(e.fromNode, arr);
  }
  const cycleNode = findCycle(graph.nodes.map((n) => n.id), execAdj);
  if (cycleNode) err('EXEC_CYCLE', `execution cycle through node ${cycleNode} does not pass a loop body`, cycleNode);

  // Atomic-block external-side-effect rule (review #9): flow.atomic rollback
  // covers scene/physics/NPC/game state only. External effects (audio,
  // network, UI messages, impulses, NPC talk, scene switch) cannot be
  // rolled back, so they are forbidden inside an atomic body — including
  // through func.call into a function graph. Their commit point is node
  // execution; authors place them after the atomic `committed` output.
  const fullAdj = new Map<string, string[]>();
  for (const e of execEdges) {
    const arr = fullAdj.get(e.fromNode) ?? [];
    arr.push(e.toNode);
    fullAdj.set(e.fromNode, arr);
  }
  const reachableFrom = (starts: string[], stopAt?: string): Set<string> => {
    const seen = new Set<string>();
    const queue = [...starts];
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (id === stopAt || seen.has(id)) continue;
      seen.add(id);
      for (const t of fullAdj.get(id) ?? []) queue.push(t);
    }
    return seen;
  };
  const functionHasExternal = (target: GraphDocument): string | null => {
    const tAdj = new Map<string, string[]>();
    const tById = new Map(target.nodes.map((n) => [n.id, n]));
    for (const e of target.edges) {
      const fromNode = tById.get(e.from.node);
      const fd = fromNode ? defOf(fromNode) : undefined;
      const out = fd?.outputs.find((p) => p.name === e.from.port);
      if (out?.type !== 'exec') continue;
      const arr = tAdj.get(e.from.node) ?? [];
      arr.push(e.to.node);
      tAdj.set(e.from.node, arr);
    }
    const seen = new Set<string>();
    const queue = target.nodes.filter((n) => n.type === 'event.funcEntry').map((n) => n.id);
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const seenNode = tById.get(id);
      const d = seenNode ? defOf(seenNode) : undefined;
      if (d?.external) return id;
      for (const t of tAdj.get(id) ?? []) queue.push(t);
    }
    return null;
  };
  for (const n of graph.nodes) {
    if (n.type !== 'flow.atomic') continue;
    const bodyStarts = execEdges.filter((e) => e.fromNode === n.id && e.fromPort === 'body').map((e) => e.toNode);
    const body = reachableFrom(bodyStarts, n.id);
    for (const id of body) {
      const bn = nodeById.get(id)!;
      const bd = defOf(bn);
      if (bn.type === 'flow.atomic') {
        err('NESTED_ATOMIC', `atomic block ${id} is nested inside atomic block ${n.id}; nested atomic blocks are not supported`, id);
        continue;
      }
      if (bd?.external) {
        err('EXTERNAL_IN_ATOMIC', `node ${id} (${bn.type}) has an external side effect that cannot roll back; move it after the atomic block's "committed" output`, id);
        continue;
      }
      if (bn.type === 'func.call') {
        const targetId = bn.params['graphId'];
        const target = typeof targetId === 'string' ? (opts.graphs ?? {})[targetId] : undefined;
        if (target) {
          const extNode = functionHasExternal(target);
          if (extNode) {
            err('EXTERNAL_IN_ATOMIC', `function graph "${String(targetId)}" contains external node ${extNode}; the call inside atomic block ${n.id} cannot roll back`, id);
          }
        }
      }
    }
  }

  // Data cycles among pure nodes.
  const dataAdj = new Map<string, string[]>();
  for (const [key, src] of dataInputs) {
    const toNode = key.split(':')[0]!;
    const srcDef = defOf(nodeById.get(src.node)!);
    const dstDef = defOf(nodeById.get(toNode)!);
    if (srcDef?.kind === 'pure' && dstDef?.kind === 'pure') {
      const arr = dataAdj.get(src.node) ?? [];
      arr.push(toNode);
      dataAdj.set(src.node, arr);
    }
  }
  const dataCycle = findCycle(graph.nodes.map((n) => n.id), dataAdj);
  if (dataCycle) err('DATA_CYCLE', `data dependency cycle through pure node ${dataCycle}`, dataCycle);

  // Function references + call-cycle detection.
  const functions: Record<string, ExecutionPlan> = {};
  const allGraphs = opts.graphs ?? {};
  const callTargets = new Map<string, string[]>();
  for (const n of graph.nodes) {
    if (n.type !== 'func.call') continue;
    const targetId = n.params['graphId'];
    if (typeof targetId !== 'string' || targetId.length === 0) continue;
    const arr = callTargets.get(graph.graphId) ?? [];
    arr.push(targetId);
    callTargets.set(graph.graphId, arr);
    const target = allGraphs[targetId];
    if (!target) {
      err('UNKNOWN_FUNCTION_GRAPH', `function graph "${targetId}" not found`, n.id, undefined, 'graphId');
      continue;
    }
    if (!target.nodes.some((tn) => tn.type === 'event.funcEntry')) {
      err('FUNCTION_NO_ENTRY', `function graph "${targetId}" has no event.funcEntry node`, n.id, undefined, 'graphId');
    }
  }
  // Build call graph across all provided graphs for cycle detection.
  const callGraph = new Map<string, string[]>();
  const collectCalls = (g: GraphDocument): void => {
    const targets = g.nodes.filter((n) => n.type === 'func.call')
      .map((n) => n.params['graphId']).filter((v): v is string => typeof v === 'string');
    callGraph.set(g.graphId, targets);
  };
  collectCalls(graph);
  for (const g of Object.values(allGraphs)) collectCalls(g);
  const callCycle = findCycle([...callGraph.keys()], callGraph);
  if (callCycle) err('FUNCTION_CYCLE', `function call cycle involving graph ${callCycle} (recursion is not supported)`);

  if (diagnostics.some((d) => d.severity === 'error')) return { plan: null, diagnostics };

  // Compile function sub-plans (acyclic, so recursion terminates).
  for (const targetId of new Set([...callTargets.values()].flat())) {
    const target = allGraphs[targetId]!;
    const sub = compileGraph(target, opts);
    diagnostics.push(...sub.diagnostics.map((d) => ({ ...d, message: `[function ${targetId}] ${d.message}` })));
    if (!sub.plan) return { plan: null, diagnostics };
    functions[targetId] = sub.plan;
  }

  // Reachability warnings.
  const reachable = new Set<string>();
  const queue = graph.nodes.filter((n) => defOf(n)?.kind === 'event').map((n) => n.id);
  const fullExecAdj = new Map<string, string[]>();
  for (const e of execEdges) {
    const arr = fullExecAdj.get(e.fromNode) ?? [];
    arr.push(e.toNode);
    fullExecAdj.set(e.fromNode, arr);
  }
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (reachable.has(id)) continue;
    reachable.add(id);
    for (const t of fullExecAdj.get(id) ?? []) queue.push(t);
  }
  for (const n of graph.nodes) {
    const d = defOf(n);
    if (d && (d.kind === 'flow' || d.kind === 'effect') && !reachable.has(n.id)) {
      warn('UNREACHABLE', `node ${n.id} (${n.type}) is not reachable from any event entry`, n.id);
    }
  }

  // Build compiled nodes.
  const compiled: CompiledNode[] = graph.nodes.map((n) => {
    const d = defOf(n)!;
    const params: Record<string, unknown> = {};
    for (const p of d.params) params[p.name] = n.params[p.name] ?? p.default;
    const inputs: Record<string, InputBinding> = {};
    for (const p of d.inputs) {
      if (p.type === 'exec') continue;
      const edge = dataInputs.get(`${n.id}:${p.name}`);
      if (edge) inputs[p.name] = { kind: 'edge', node: edge.node, port: edge.port };
      else if (n.params[p.name] !== undefined) inputs[p.name] = { kind: 'const', value: n.params[p.name] };
      else inputs[p.name] = { kind: 'const', value: 'default' in p ? p.default : TYPE_DEFAULTS[p.type] };
    }
    const execOut: Record<string, string[]> = {};
    for (const e of execEdges) {
      if (e.fromNode !== n.id) continue;
      const arr = execOut[e.fromPort] ?? [];
      arr.push(e.toNode);
      execOut[e.fromPort] = arr;
    }
    for (const k of Object.keys(execOut)) execOut[k]!.sort();
    return { id: n.id, type: n.type, kind: d.kind, params, inputs, execOut };
  }).sort((a, b) => (a.id < b.id ? -1 : 1));

  const entries: PlanEntry[] = graph.nodes
    .filter((n) => defOf(n)?.kind === 'event')
    .map((n) => {
      const d = defOf(n)!;
      const filter: Record<string, string> = {};
      for (const key of ['entityId', 'itemId', 'questId', 'action', 'name', 'channel']) {
        const v = n.params[key];
        if (typeof v === 'string' && v.length > 0) filter[key] = v;
      }
      return { nodeId: n.id, eventType: d.eventType ?? n.type, filter };
    })
    .sort((a, b) => (a.nodeId < b.nodeId ? -1 : 1));

  const planCore = {
    planVersion: 1 as const,
    graphId: graph.graphId,
    graphVersion: graph.version,
    entries,
    nodes: compiled,
    variables: graph.variables.map((v) => ({ id: v.id, name: v.name, type: v.type, initial: v.initial })),
    permissions: [...graph.permissions].sort(),
    functions,
  };
  const planHash = sha256Hex(canonical(planCore));
  return { plan: { ...planCore, planHash }, diagnostics };
}

function findCycle(nodes: string[], adj: Map<string, string[]>): string | null {
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string): string | null => {
    const s = state.get(id);
    if (s === 'visiting') return id;
    if (s === 'done') return null;
    state.set(id, 'visiting');
    for (const t of adj.get(id) ?? []) {
      const hit = visit(t);
      if (hit) return hit;
    }
    state.set(id, 'done');
    return null;
  };
  for (const id of nodes) {
    const hit = visit(id);
    if (hit) return hit;
  }
  return null;
}
