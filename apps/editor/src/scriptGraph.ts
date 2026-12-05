// M14 script-graph editing helpers (pure, unit-testable): every operation
// returns a new GraphDocument draft; persistence happens only through the
// graph.save M0 command (undoable). Compile checks run before save.

import {
  NODE_DEFS, NODE_DEF_BY_TYPE, compileGraph, emptyGraph, typesCompatible,
  type GraphDiagnostic, type GraphDocument, type GraphNode, type NodeDef,
} from '@aether/scripting';
import { getGameLocaleKeyIndex, t, useI18n } from '@aether/editor-ui';

// M27: plugin-provided node defs, fetched from the host (active + granted
// owners only). Builtin types always win; plugin defs extend the palette
// and compile checks but never shadow builtins.
let pluginNodeDefs: NodeDef[] = [];
export function setPluginNodeDefs(defs: NodeDef[]): void {
  pluginNodeDefs = defs.filter((d) => !NODE_DEF_BY_TYPE.has(d.type));
}
export function getPluginNodeDefs(): NodeDef[] {
  return pluginNodeDefs;
}
export function nodeDefOf(type: string): NodeDef | undefined {
  return NODE_DEF_BY_TYPE.get(type) ?? pluginNodeDefs.find((d) => d.type === type);
}
export function allNodeDefs(): NodeDef[] {
  return [...NODE_DEFS, ...pluginNodeDefs];
}

let idSeq = 0;
export function newGraphId(existing: string[]): string {
  let n = existing.length + 1;
  while (existing.includes(`graph-${n}`)) n++;
  return `graph-${n}`;
}

function nextId(prefix: string, taken: Set<string>): string {
  let id = `${prefix}-${++idSeq}`;
  while (taken.has(id)) id = `${prefix}-${++idSeq}`;
  return id;
}

export function createDraftGraph(existingIds: string[]): GraphDocument {
  const id = newGraphId(existingIds);
  const g = emptyGraph(id, 'New Graph');
  g.nodes.push({ id: 'onStart', type: 'event.onStart', x: 40, y: 40, params: {} });
  return g;
}

export function addNode(g: GraphDocument, type: string): GraphDocument {
  const def = nodeDefOf(type);
  if (!def) return g;
  const taken = new Set(g.nodes.map((n) => n.id));
  const params: Record<string, unknown> = {};
  for (const p of def.params) if (p.default !== undefined) params[p.name] = p.default;
  const offset = (g.nodes.length % 6) * 36;
  const node: GraphNode = {
    id: nextId(type.split('.').pop() ?? 'node', taken),
    type, x: 60 + offset, y: 60 + offset, params,
  };
  return { ...g, nodes: [...g.nodes, node] };
}

export function removeNode(g: GraphDocument, nodeId: string): GraphDocument {
  return {
    ...g,
    nodes: g.nodes.filter((n) => n.id !== nodeId),
    edges: g.edges.filter((e) => e.from.node !== nodeId && e.to.node !== nodeId),
    groups: g.groups.map((gr) => ({
      ...gr,
      nodeIds: ((gr['nodeIds'] as string[] | undefined) ?? []).filter((id) => id !== nodeId),
    })),
  };
}

export function moveNode(g: GraphDocument, nodeId: string, x: number, y: number): GraphDocument {
  return { ...g, nodes: g.nodes.map((n) => (n.id === nodeId ? { ...n, x: Math.round(x), y: Math.round(y) } : n)) };
}

export function setNodeParam(g: GraphDocument, nodeId: string, name: string, value: unknown): GraphDocument {
  return {
    ...g,
    nodes: g.nodes.map((n) => (n.id === nodeId ? { ...n, params: { ...n.params, [name]: value } } : n)),
  };
}

export interface ConnectResult { graph: GraphDocument; error?: string }

/** Connect an output port to an input port (replaces any existing edge into that input). */
export function connectPorts(
  g: GraphDocument,
  from: { node: string; port: string },
  to: { node: string; port: string },
): ConnectResult {
  const fromNode = g.nodes.find((n) => n.id === from.node);
  const toNode = g.nodes.find((n) => n.id === to.node);
  if (!fromNode || !toNode) return { graph: g, error: t('ed.scriptgraphts.881d75') };
  const fromDef = nodeDefOf(fromNode.type);
  const toDef = nodeDefOf(toNode.type);
  const outPort = fromDef?.outputs.find((p) => p.name === from.port);
  const inPort = toDef?.inputs.find((p) => p.name === to.port);
  if (!outPort) return { graph: g, error: t('ed.scriptgraphts.dc8ae5', { a0: from.port }) };
  if (!inPort) return { graph: g, error: t('ed.scriptgraphts.e63cd4', { a0: to.port }) };
  if (!typesCompatible(outPort.type, inPort.type)) {
    return { graph: g, error: t('ed.scriptgraphts.a74314', { a0: outPort.type, a1: inPort.type }) };
  }
  if (from.node === to.node) return { graph: g, error: t('ed.scriptgraphts.d77ea6') };
  const taken = new Set(g.edges.map((e) => e.id));
  const edges = g.edges.filter((e) => !(e.to.node === to.node && e.to.port === to.port));
  edges.push({ id: nextId('edge', taken), from, to });
  return { graph: { ...g, edges } };
}

export function removeEdge(g: GraphDocument, edgeId: string): GraphDocument {
  return { ...g, edges: g.edges.filter((e) => e.id !== edgeId) };
}

export function addVariable(g: GraphDocument, name: string, type: GraphDocument['variables'][number]['type']): GraphDocument {
  const taken = new Set(g.variables.map((v) => v.id));
  const zero: Record<string, unknown> = { number: 0, bool: false, string: '', entity: '', vec3: { x: 0, y: 0, z: 0 }, any: null };
  const id = nextId('var', taken);
  return { ...g, variables: [...g.variables, { id, name: name || id, type, initial: zero[type] ?? null }] };
}

export function removeVariable(g: GraphDocument, variableId: string): GraphDocument {
  return { ...g, variables: g.variables.filter((v) => v.id !== variableId) };
}

export function setVariableInitial(g: GraphDocument, variableId: string, initial: unknown): GraphDocument {
  return { ...g, variables: g.variables.map((v) => (v.id === variableId ? { ...v, initial } : v)) };
}

export function togglePermission(g: GraphDocument, capability: string, granted: boolean): GraphDocument {
  const perms = granted
    ? [...new Set([...g.permissions, capability])]
    : g.permissions.filter((p) => p !== capability);
  return { ...g, permissions: perms.sort() };
}

/** Capabilities used by the graph's nodes (what permissions must cover). */
export function requiredCapabilities(g: GraphDocument): string[] {
  const caps = new Set<string>();
  for (const n of g.nodes) {
    const cap = nodeDefOf(n.type)?.capability;
    if (cap) caps.add(cap);
  }
  return [...caps].sort();
}

export function addGroup(g: GraphDocument, title: string, nodeIds: string[]): GraphDocument {
  const taken = new Set(g.groups.map((gr) => gr.id));
  return { ...g, groups: [...g.groups, { id: nextId('group', taken), title, nodeIds: [...nodeIds] }] };
}

export function setNodeGroup(g: GraphDocument, nodeId: string, groupId: string | null): GraphDocument {
  return {
    ...g,
    groups: g.groups.map((gr) => {
      const ids = ((gr['nodeIds'] as string[] | undefined) ?? []).filter((id) => id !== nodeId);
      return { ...gr, nodeIds: gr.id === groupId ? [...ids, nodeId] : ids };
    }),
  };
}

export interface CompileSummary {
  ok: boolean;
  errors: GraphDiagnostic[];
  warnings: GraphDiagnostic[];
  planHash?: string;
  nodeCount: number;
}

export function compileSummary(g: GraphDocument, all: Record<string, GraphDocument>): CompileSummary {
  const { plan, diagnostics } = compileGraph(g, { graphs: all, localeKeys: getGameLocaleKeyIndex(), extraNodeDefs: pluginNodeDefs });
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const warnings = diagnostics.filter((d) => d.severity === 'warning');
  return {
    ok: !!plan && errors.length === 0,
    errors, warnings,
    ...(plan ? { planHash: plan.planHash } : {}),
    nodeCount: g.nodes.length,
  };
}
