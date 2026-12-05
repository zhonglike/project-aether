// M14 visual scripting — graph document model, node registry, serialization.
//
// A GraphDocument is a versioned, JSON-serializable node graph. It is stored
// inside the scene (settings.graphs) and edited through M0 commands; the
// runtime compiles it to an ExecutionPlan before anything can run. Graphs
// never hold credentials and never write scene state directly — effects go
// through the M0 Command Adapter (adapter.ts).
//
// Unknown fields on the document, nodes, edges and variables are preserved
// across save/load round-trips (project rule: never silently drop data).

export type ValueType = 'exec' | 'bool' | 'number' | 'string' | 'vec3' | 'entity' | 'any';

export type NodeCategory =
  | 'event' | 'condition' | 'variable' | 'function' | 'loop' | 'math'
  | 'physics' | 'animation' | 'npc' | 'ui' | 'input' | 'audio' | 'network'
  | 'debug' | 'game' | 'scene';

export interface PortDef {
  name: string;
  type: ValueType;
  /** Data input required unless a param/default supplies it. */
  required?: boolean;
  /** Value used when the input is unconnected (defaults to the type zero). */
  default?: unknown;
}

export interface ParamDef {
  name: string;
  type: 'number' | 'string' | 'bool' | 'vec3' | 'entity' | 'enum';
  options?: string[];
  default?: unknown;
  required?: boolean;
}

export type NodeKind = 'event' | 'pure' | 'flow' | 'effect';

export interface NodeDef {
  type: string;
  category: NodeCategory;
  title: string;
  kind: NodeKind;
  inputs: PortDef[];
  outputs: PortDef[];
  params: ParamDef[];
  /** Capability the graph must declare in permissions to use this node. */
  capability?: string;
  /** For event nodes: runtime event type this node subscribes to. */
  eventType?: string;
  /**
   * Persistence semantics of this node's effect (M14-ACTION-03):
   * 'persistent' survives save/load; 'transient' is a runtime-only
   * override that vanishes on reload. Absent = no persistent effect.
   */
  persistence?: 'transient' | 'persistent';
  /** True when the effect leaves the rollback domain (audio/network/UI/...). */
  external?: boolean;
  /** Author-facing semantics note (shown in the editor node panel). */
  description?: string;
}

/** Editor label for a node's persistence semantics (M14-ACTION-03). */
export function persistenceLabel(def: NodeDef | undefined): string {
  if (!def?.persistence) return '';
  return def.persistence === 'persistent' ? '持久化 · 随存档保留' : '临时 · 不入存档';
}

export interface GraphNode {
  id: string;
  type: string;
  x: number;
  y: number;
  params: Record<string, unknown>;
  groupId?: string;
  comment?: string;
  [key: string]: unknown;
}

export interface GraphEdge {
  id: string;
  from: { node: string; port: string };
  to: { node: string; port: string };
  [key: string]: unknown;
}

export interface GraphVariable {
  id: string;
  name: string;
  type: Exclude<ValueType, 'exec'>;
  initial: unknown;
  [key: string]: unknown;
}

export interface GraphGroup {
  id: string;
  title: string;
  [key: string]: unknown;
}

export const GRAPH_FORMAT = 'aether-graph';
export const GRAPH_FORMAT_VERSION = 1;

export interface GraphDocument {
  format: typeof GRAPH_FORMAT;
  formatVersion: number;
  graphId: string;
  name: string;
  /** Author-facing document version, bumped by the editor on save. */
  version: number;
  /** Capabilities this graph is allowed to exercise (adapter-enforced). */
  permissions: string[];
  variables: GraphVariable[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  groups: GraphGroup[];
  [key: string]: unknown;
}

export interface GraphDiagnostic {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  nodeId?: string;
  edgeId?: string;
  port?: string;
}

export function emptyGraph(graphId: string, name: string): GraphDocument {
  return {
    format: GRAPH_FORMAT, formatVersion: GRAPH_FORMAT_VERSION,
    graphId, name, version: 1, permissions: [], variables: [], nodes: [], edges: [], groups: [],
  };
}

// ---------------------------------------------------------------------------
// Node registry. Registration in this table does NOT grant scene-modification
// permission: effect nodes additionally require their capability to be listed
// in graph.permissions (validator) and granted by the adapter at runtime.
// ---------------------------------------------------------------------------

const execIn: PortDef = { name: 'in', type: 'exec' };
const execOut: PortDef = { name: 'out', type: 'exec' };

function def(d: NodeDef): NodeDef { return d; }

export const NODE_DEFS: NodeDef[] = [
  // --- events -------------------------------------------------------------
  def({ type: 'event.onStart', category: 'event', title: 'On Start', kind: 'event', eventType: 'start', inputs: [], outputs: [execOut], params: [] }),
  def({ type: 'event.onInteract', category: 'event', title: 'On Interact', kind: 'event', eventType: 'interact', inputs: [], outputs: [execOut, { name: 'entity', type: 'entity' }, { name: 'kind', type: 'string' }], params: [{ name: 'entityId', type: 'entity', default: '' }] }),
  def({ type: 'event.onPickup', category: 'event', title: 'On Pickup', kind: 'event', eventType: 'pickup', inputs: [], outputs: [execOut, { name: 'entity', type: 'entity' }, { name: 'itemId', type: 'string' }, { name: 'count', type: 'number', default: 1 }], params: [{ name: 'itemId', type: 'string', default: '' }] }),
  def({ type: 'event.onQuestComplete', category: 'event', title: 'On Quest Complete', kind: 'event', eventType: 'questComplete', inputs: [], outputs: [execOut, { name: 'questId', type: 'string' }, { name: 'title', type: 'string' }], params: [{ name: 'questId', type: 'string', default: '' }] }),
  def({ type: 'event.onTrigger', category: 'event', title: 'On Trigger', kind: 'event', eventType: 'trigger', inputs: [], outputs: [execOut, { name: 'entity', type: 'entity' }, { name: 'action', type: 'string' }], params: [{ name: 'entityId', type: 'entity', default: '' }] }),
  def({ type: 'event.onNpcTalk', category: 'event', title: 'On NPC Talk', kind: 'event', eventType: 'npcTalk', inputs: [], outputs: [execOut, { name: 'entity', type: 'entity' }], params: [{ name: 'entityId', type: 'entity', default: '' }] }),
  def({ type: 'event.onInput', category: 'event', title: 'On Input', kind: 'event', eventType: 'input', inputs: [], outputs: [execOut, { name: 'action', type: 'string' }], params: [{ name: 'action', type: 'string', required: true, default: 'interact' }] }),
  def({ type: 'event.onCustom', category: 'event', title: 'On Custom Event', kind: 'event', eventType: 'custom', inputs: [], outputs: [execOut, { name: 'payload', type: 'any' }], params: [{ name: 'name', type: 'string', required: true, default: 'event' }] }),
  def({ type: 'event.onTick', category: 'event', title: 'On Tick', kind: 'event', eventType: 'tick', inputs: [], outputs: [execOut, { name: 'dt', type: 'number' }, { name: 'time', type: 'number' }], params: [] }),
  def({ type: 'event.funcEntry', category: 'event', title: 'Function Entry', kind: 'event', eventType: 'funcEntry', inputs: [], outputs: [execOut, { name: 'arg0', type: 'any' }, { name: 'arg1', type: 'any' }], params: [] }),

  // --- flow / condition -----------------------------------------------------
  def({ type: 'flow.branch', category: 'condition', title: 'Branch', kind: 'flow', inputs: [execIn, { name: 'condition', type: 'bool', required: true }], outputs: [{ name: 'true', type: 'exec' }, { name: 'false', type: 'exec' }], params: [] }),
  def({ type: 'flow.sequence', category: 'condition', title: 'Sequence', kind: 'flow', inputs: [execIn], outputs: [{ name: 'then0', type: 'exec' }, { name: 'then1', type: 'exec' }, { name: 'then2', type: 'exec' }], params: [] }),
  def({ type: 'flow.forLoop', category: 'loop', title: 'For Loop', kind: 'flow', inputs: [execIn, { name: 'start', type: 'number', default: 0 }, { name: 'end', type: 'number', required: true }, { name: 'step', type: 'number', default: 1 }], outputs: [{ name: 'body', type: 'exec' }, { name: 'completed', type: 'exec' }, { name: 'index', type: 'number' }], params: [{ name: 'maxIterations', type: 'number', default: 100 }] }),
  def({ type: 'flow.whileLoop', category: 'loop', title: 'While Loop', kind: 'flow', inputs: [execIn, { name: 'condition', type: 'bool', required: true }], outputs: [{ name: 'body', type: 'exec' }, { name: 'completed', type: 'exec' }, { name: 'iterations', type: 'number' }], params: [{ name: 'maxIterations', type: 'number', default: 100 }] }),
  def({ type: 'flow.atomic', category: 'condition', title: 'Atomic Block', kind: 'flow', inputs: [execIn], outputs: [{ name: 'body', type: 'exec' }, { name: 'committed', type: 'exec' }, { name: 'rolledBack', type: 'exec' }], params: [] }),
  def({ type: 'flow.emitCustom', category: 'condition', title: 'Emit Custom Event', kind: 'effect', inputs: [execIn, { name: 'payload', type: 'any' }], outputs: [execOut], params: [{ name: 'name', type: 'string', required: true, default: 'event' }] }),

  // --- variables --------------------------------------------------------------
  def({ type: 'var.get', category: 'variable', title: 'Get Variable', kind: 'pure', inputs: [], outputs: [{ name: 'value', type: 'any' }], params: [{ name: 'variableId', type: 'string', required: true }] }),
  def({ type: 'var.set', category: 'variable', title: 'Set Variable', kind: 'effect', persistence: 'persistent', description: '脚本变量随存档保存。', inputs: [execIn, { name: 'value', type: 'any', required: true }], outputs: [execOut], params: [{ name: 'variableId', type: 'string', required: true }] }),
  def({ type: 'var.increment', category: 'variable', title: 'Increment Variable', kind: 'effect', persistence: 'persistent', description: '脚本变量随存档保存。', inputs: [execIn, { name: 'by', type: 'number', default: 1 }], outputs: [execOut, { name: 'value', type: 'number' }], params: [{ name: 'variableId', type: 'string', required: true }] }),

  // --- functions ----------------------------------------------------------------
  def({ type: 'func.call', category: 'function', title: 'Call Function Graph', kind: 'flow', inputs: [execIn, { name: 'arg0', type: 'any' }, { name: 'arg1', type: 'any' }], outputs: [execOut, { name: 'result', type: 'any' }], params: [{ name: 'graphId', type: 'string', required: true }] }),
  def({ type: 'func.return', category: 'function', title: 'Return', kind: 'flow', inputs: [execIn, { name: 'value', type: 'any' }], outputs: [], params: [] }),

  // --- math / logic ---------------------------------------------------------------
  def({ type: 'math.add', category: 'math', title: 'Add', kind: 'pure', inputs: [{ name: 'a', type: 'number', required: true }, { name: 'b', type: 'number', required: true }], outputs: [{ name: 'value', type: 'number' }], params: [] }),
  def({ type: 'math.subtract', category: 'math', title: 'Subtract', kind: 'pure', inputs: [{ name: 'a', type: 'number', required: true }, { name: 'b', type: 'number', required: true }], outputs: [{ name: 'value', type: 'number' }], params: [] }),
  def({ type: 'math.multiply', category: 'math', title: 'Multiply', kind: 'pure', inputs: [{ name: 'a', type: 'number', required: true }, { name: 'b', type: 'number', required: true }], outputs: [{ name: 'value', type: 'number' }], params: [] }),
  def({ type: 'math.divide', category: 'math', title: 'Divide', kind: 'pure', inputs: [{ name: 'a', type: 'number', required: true }, { name: 'b', type: 'number', required: true }], outputs: [{ name: 'value', type: 'number' }], params: [] }),
  def({ type: 'math.compare', category: 'math', title: 'Compare', kind: 'pure', inputs: [{ name: 'a', type: 'number', required: true }, { name: 'b', type: 'number', required: true }], outputs: [{ name: 'result', type: 'bool' }], params: [{ name: 'op', type: 'enum', options: ['<', '<=', '==', '!=', '>=', '>'], default: '==' }] }),
  def({ type: 'math.clamp', category: 'math', title: 'Clamp', kind: 'pure', inputs: [{ name: 'value', type: 'number', required: true }, { name: 'min', type: 'number', default: 0 }, { name: 'max', type: 'number', default: 1000000000 }], outputs: [{ name: 'value', type: 'number' }], params: [] }),
  def({ type: 'math.random', category: 'math', title: 'Random (seeded)', kind: 'pure', inputs: [{ name: 'min', type: 'number', default: 0 }, { name: 'max', type: 'number', default: 1000000000 }], outputs: [{ name: 'value', type: 'number' }], params: [{ name: 'seed', type: 'number', default: 1 }] }),
  def({ type: 'logic.and', category: 'math', title: 'AND', kind: 'pure', inputs: [{ name: 'a', type: 'bool', required: true }, { name: 'b', type: 'bool', required: true }], outputs: [{ name: 'result', type: 'bool' }], params: [] }),
  def({ type: 'logic.or', category: 'math', title: 'OR', kind: 'pure', inputs: [{ name: 'a', type: 'bool', required: true }, { name: 'b', type: 'bool', required: true }], outputs: [{ name: 'result', type: 'bool' }], params: [] }),
  def({ type: 'logic.not', category: 'math', title: 'NOT', kind: 'pure', inputs: [{ name: 'a', type: 'bool', required: true }], outputs: [{ name: 'result', type: 'bool' }], params: [] }),
  def({ type: 'math.vec3', category: 'math', title: 'Make Vec3', kind: 'pure', inputs: [{ name: 'x', type: 'number' }, { name: 'y', type: 'number' }, { name: 'z', type: 'number' }], outputs: [{ name: 'value', type: 'vec3' }], params: [] }),
  def({ type: 'math.distance', category: 'math', title: 'Distance', kind: 'pure', inputs: [{ name: 'a', type: 'vec3', required: true }, { name: 'b', type: 'vec3', required: true }], outputs: [{ name: 'value', type: 'number' }], params: [] }),
  def({ type: 'math.constNumber', category: 'math', title: 'Number Constant', kind: 'pure', inputs: [], outputs: [{ name: 'value', type: 'number' }], params: [{ name: 'value', type: 'number', default: 0 }] }),
  def({ type: 'math.constBool', category: 'math', title: 'Bool Constant', kind: 'pure', inputs: [], outputs: [{ name: 'value', type: 'bool' }], params: [{ name: 'value', type: 'bool', default: false }] }),
  def({ type: 'math.constString', category: 'math', title: 'String Constant', kind: 'pure', inputs: [], outputs: [{ name: 'value', type: 'string' }], params: [{ name: 'value', type: 'string', default: '' }] }),

  // --- scene effects (via M0 Command Adapter) --------------------------------------
  def({ type: 'scene.setTransform', category: 'scene', title: 'Set Transform', kind: 'effect', capability: 'scene.transform', persistence: 'persistent', description: '变换覆写随存档保存并在读档时重放。', inputs: [execIn, { name: 'position', type: 'vec3', default: null }, { name: 'rotation', type: 'vec3', default: null }, { name: 'scale', type: 'vec3', default: null }], outputs: [execOut], params: [{ name: 'entityId', type: 'entity', required: true }] }),
  def({ type: 'scene.setVisible', category: 'scene', title: 'Set Visible', kind: 'effect', capability: 'scene.visibility', persistence: 'persistent', description: '可见性覆写随存档保存并在读档时重放。', inputs: [execIn, { name: 'visible', type: 'bool', required: true }], outputs: [execOut], params: [{ name: 'entityId', type: 'entity', required: true }] }),
  def({ type: 'scene.setComponentField', category: 'scene', title: 'Set Component Field (Temporary)', kind: 'effect', capability: 'scene.component', persistence: 'transient', description: '临时运行时覆写，不入存档；需跨重启保留的进度请用 Set Persistent Field。', inputs: [execIn, { name: 'value', type: 'any', required: true }], outputs: [execOut], params: [{ name: 'entityId', type: 'entity', required: true }, { name: 'componentType', type: 'string', required: true }, { name: 'field', type: 'string', required: true }] }),
  def({ type: 'scene.setPersistentField', category: 'scene', title: 'Set Persistent Field', kind: 'effect', capability: 'scene.persistent', persistence: 'persistent', description: '持久化组件字段覆写，随存档保存并在读档时重放；任务进度/物品状态等应走此路径。', inputs: [execIn, { name: 'value', type: 'any', required: true }], outputs: [execOut], params: [{ name: 'entityId', type: 'entity', required: true }, { name: 'componentType', type: 'string', required: true }, { name: 'field', type: 'string', required: true }] }),
  def({ type: 'scene.getPosition', category: 'scene', title: 'Get Position', kind: 'pure', inputs: [], outputs: [{ name: 'position', type: 'vec3' }], params: [{ name: 'entityId', type: 'entity', required: true }] }),

  // --- game effects ------------------------------------------------------------------
  def({ type: 'game.giveItem', category: 'game', title: 'Give Item', kind: 'effect', capability: 'game.inventory', persistence: 'persistent', inputs: [execIn, { name: 'count', type: 'number', default: 1 }], outputs: [execOut, { name: 'total', type: 'number' }], params: [{ name: 'itemId', type: 'string', required: true }] }),
  def({ type: 'game.getItemCount', category: 'game', title: 'Get Item Count', kind: 'pure', inputs: [], outputs: [{ name: 'count', type: 'number', default: 1 }], params: [{ name: 'itemId', type: 'string', required: true }] }),
  def({ type: 'game.setFlag', category: 'game', title: 'Set Flag', kind: 'effect', capability: 'game.flags', persistence: 'persistent', inputs: [execIn, { name: 'value', type: 'bool', required: true }], outputs: [execOut], params: [{ name: 'flag', type: 'string', required: true }] }),
  def({ type: 'game.getFlag', category: 'game', title: 'Get Flag', kind: 'pure', inputs: [], outputs: [{ name: 'value', type: 'bool' }], params: [{ name: 'flag', type: 'string', required: true }] }),
  def({ type: 'game.completeQuest', category: 'game', title: 'Complete Quest', kind: 'effect', capability: 'game.quests', persistence: 'persistent', inputs: [execIn], outputs: [execOut, { name: 'completed', type: 'bool' }], params: [{ name: 'questId', type: 'string', required: true }] }),
  def({ type: 'game.getQuestStatus', category: 'game', title: 'Get Quest Status', kind: 'pure', inputs: [], outputs: [{ name: 'status', type: 'string' }, { name: 'progress', type: 'number' }], params: [{ name: 'questId', type: 'string', required: true }] }),
  def({ type: 'game.switchScene', category: 'game', title: 'Switch Scene', kind: 'effect', capability: 'game.sceneSwitch', persistence: 'persistent', external: true, inputs: [execIn], outputs: [execOut], params: [{ name: 'sceneId', type: 'string', required: true }] }),

  // --- physics --------------------------------------------------------------------------
  def({ type: 'physics.applyImpulse', category: 'physics', title: 'Apply Impulse', kind: 'effect', capability: 'physics.apply', persistence: 'transient', external: true, inputs: [execIn, { name: 'impulse', type: 'vec3', required: true }], outputs: [execOut], params: [{ name: 'entityId', type: 'entity', required: true }] }),
  def({ type: 'physics.raycast', category: 'physics', title: 'Raycast', kind: 'pure', inputs: [{ name: 'origin', type: 'vec3', required: true }, { name: 'direction', type: 'vec3', required: true }, { name: 'maxDistance', type: 'number', default: 100 }], outputs: [{ name: 'hit', type: 'bool' }, { name: 'entity', type: 'entity' }, { name: 'distance', type: 'number' }], params: [] }),

  // --- animation ---------------------------------------------------------------------------
  def({ type: 'anim.play', category: 'animation', title: 'Play Animation State', kind: 'effect', capability: 'anim.control', persistence: 'transient', inputs: [execIn], outputs: [execOut], params: [{ name: 'entityId', type: 'entity', required: true }, { name: 'clip', type: 'string', required: true }] }),
  def({ type: 'anim.setSpeed', category: 'animation', title: 'Set Animation Speed', kind: 'effect', capability: 'anim.control', persistence: 'transient', inputs: [execIn, { name: 'speed', type: 'number', required: true }], outputs: [execOut], params: [{ name: 'entityId', type: 'entity', required: true }] }),

  // --- NPC -------------------------------------------------------------------------------------
  def({ type: 'npc.talk', category: 'npc', title: 'NPC Talk', kind: 'effect', capability: 'npc.control', persistence: 'persistent', external: true, inputs: [execIn], outputs: [execOut], params: [{ name: 'entityId', type: 'entity', required: true }] }),
  def({ type: 'npc.setBehavior', category: 'npc', title: 'NPC Set Behavior', kind: 'effect', capability: 'npc.control', persistence: 'transient', inputs: [execIn], outputs: [execOut], params: [{ name: 'entityId', type: 'entity', required: true }, { name: 'behavior', type: 'enum', options: ['patrol', 'idle', 'chase', 'flee'], default: 'patrol' }] }),
  def({ type: 'npc.moveTo', category: 'npc', title: 'NPC Move To', kind: 'effect', capability: 'npc.control', persistence: 'transient', inputs: [execIn, { name: 'target', type: 'vec3', required: true }], outputs: [execOut], params: [{ name: 'entityId', type: 'entity', required: true }] }),

  // --- UI ----------------------------------------------------------------------------------------
  def({ type: 'ui.showMessage', category: 'ui', title: 'Show Message', kind: 'effect', capability: 'ui.message', persistence: 'transient', external: true, inputs: [execIn, { name: 'text', type: 'string' }], outputs: [execOut], params: [{ name: 'text', type: 'string', default: '' }, { name: 'textKey', type: 'string', default: '' }] }),
  def({ type: 'ui.setObjective', category: 'ui', title: 'Set Objective Text', kind: 'effect', capability: 'ui.message', persistence: 'transient', inputs: [execIn, { name: 'text', type: 'string', required: true }], outputs: [execOut], params: [{ name: 'textKey', type: 'string', default: '' }] }),

  // --- input ----------------------------------------------------------------------------------------
  def({ type: 'input.isPressed', category: 'input', title: 'Is Input Pressed', kind: 'pure', inputs: [], outputs: [{ name: 'pressed', type: 'bool' }], params: [{ name: 'action', type: 'string', required: true, default: 'interact' }] }),

  // --- audio -------------------------------------------------------------------------------------------
  def({ type: 'audio.playSfx', category: 'audio', title: 'Play SFX', kind: 'effect', capability: 'audio.play', persistence: 'transient', external: true, inputs: [execIn], outputs: [execOut], params: [{ name: 'name', type: 'string', required: true, default: 'interact' }] }),

  // --- network (local loopback only; no real networking in this phase) -----------------------------------
  def({ type: 'net.sendLocal', category: 'network', title: 'Send Local Message (loopback)', kind: 'effect', capability: 'net.local', persistence: 'transient', external: true, inputs: [execIn, { name: 'payload', type: 'any' }], outputs: [execOut], params: [{ name: 'channel', type: 'string', required: true, default: 'default' }] }),
  def({ type: 'event.onLocalMessage', category: 'network', title: 'On Local Message (loopback)', kind: 'event', eventType: 'localMessage', inputs: [], outputs: [execOut, { name: 'payload', type: 'any' }], params: [{ name: 'channel', type: 'string', required: true, default: 'default' }] }),

  // --- debug -----------------------------------------------------------------------------------------------
  def({ type: 'debug.log', category: 'debug', title: 'Log', kind: 'effect', inputs: [execIn, { name: 'value', type: 'any' }], outputs: [execOut], params: [{ name: 'message', type: 'string', default: '' }] }),
  def({ type: 'debug.assert', category: 'debug', title: 'Assert', kind: 'effect', inputs: [execIn, { name: 'condition', type: 'bool', required: true }], outputs: [execOut], params: [{ name: 'message', type: 'string', default: 'assertion failed' }] }),
  def({ type: 'debug.fail', category: 'debug', title: 'Fail (diagnostics test)', kind: 'effect', inputs: [execIn], outputs: [execOut], params: [{ name: 'message', type: 'string', default: 'injected failure' }] }),
];

export const NODE_DEF_BY_TYPE = new Map(NODE_DEFS.map((d) => [d.type, d]));

export const ALL_CAPABILITIES = [...new Set(NODE_DEFS.map((d) => d.capability).filter((c): c is string => !!c))].sort();

// ---------------------------------------------------------------------------
// Structural validation + (de)serialization.
// ---------------------------------------------------------------------------

const MAX_GRAPH_NODES = 2000;
const MAX_GRAPH_EDGES = 8000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export interface ParseGraphResult {
  graph: GraphDocument | null;
  diagnostics: GraphDiagnostic[];
}

/** Parse + structurally validate untrusted graph JSON. Never throws. */
export function parseGraph(input: unknown): ParseGraphResult {
  const diagnostics: GraphDiagnostic[] = [];
  const err = (code: string, message: string, nodeId?: string, edgeId?: string): void => {
    diagnostics.push({ code, severity: 'error', message, ...(nodeId ? { nodeId } : {}), ...(edgeId ? { edgeId } : {}) });
  };
  if (!isRecord(input)) {
    err('GRAPH_NOT_OBJECT', 'graph document must be an object');
    return { graph: null, diagnostics };
  }
  if (input['format'] !== GRAPH_FORMAT) err('GRAPH_FORMAT', `format must be "${GRAPH_FORMAT}"`);
  const fv = input['formatVersion'];
  if (typeof fv !== 'number' || fv < 0 || fv > GRAPH_FORMAT_VERSION) {
    err('GRAPH_FORMAT_VERSION', `unsupported formatVersion ${String(fv)} (supported <= ${GRAPH_FORMAT_VERSION})`);
  }
  if (typeof input['graphId'] !== 'string' || input['graphId'].length === 0) err('GRAPH_ID', 'graphId missing');
  if (typeof input['name'] !== 'string') err('GRAPH_NAME', 'name missing');
  const nodes = Array.isArray(input['nodes']) ? input['nodes'] : null;
  const edges = Array.isArray(input['edges']) ? input['edges'] : null;
  const variables = Array.isArray(input['variables']) ? input['variables'] : null;
  if (!nodes) err('GRAPH_NODES', 'nodes must be an array');
  if (!edges) err('GRAPH_EDGES', 'edges must be an array');
  if (!variables) err('GRAPH_VARIABLES', 'variables must be an array');
  if (nodes && nodes.length > MAX_GRAPH_NODES) err('GRAPH_TOO_LARGE', `nodes exceed ${MAX_GRAPH_NODES}`);
  if (edges && edges.length > MAX_GRAPH_EDGES) err('GRAPH_TOO_LARGE', `edges exceed ${MAX_GRAPH_EDGES}`);

  const nodeIds = new Set<string>();
  if (nodes) {
    for (const n of nodes) {
      if (!isRecord(n) || typeof n['id'] !== 'string' || typeof n['type'] !== 'string') {
        err('NODE_SHAPE', 'node must have string id and type');
        continue;
      }
      if (nodeIds.has(n['id'])) err('NODE_DUPLICATE_ID', `duplicate node id ${n['id']}`, n['id']);
      nodeIds.add(n['id']);
      if (!isRecord(n['params'] ?? {})) err('NODE_PARAMS', `node ${n['id']} params must be an object`, n['id']);
    }
  }
  const varIds = new Set<string>();
  if (variables) {
    for (const v of variables) {
      if (!isRecord(v) || typeof v['id'] !== 'string' || typeof v['name'] !== 'string') {
        err('VARIABLE_SHAPE', 'variable must have string id and name');
        continue;
      }
      if (varIds.has(v['id'])) err('VARIABLE_DUPLICATE_ID', `duplicate variable id ${v['id']}`);
      varIds.add(v['id']);
    }
  }
  if (edges) {
    const edgeIds = new Set<string>();
    for (const e of edges) {
      if (!isRecord(e) || typeof e['id'] !== 'string' || !isRecord(e['from']) || !isRecord(e['to'])) {
        err('EDGE_SHAPE', 'edge must have id, from{node,port}, to{node,port}');
        continue;
      }
      if (edgeIds.has(e['id'])) err('EDGE_DUPLICATE_ID', `duplicate edge id ${e['id']}`, undefined, e['id']);
      edgeIds.add(e['id']);
      const from = e['from'] as Record<string, unknown>;
      const to = e['to'] as Record<string, unknown>;
      if (typeof from['node'] !== 'string' || !nodeIds.has(from['node'])) err('EDGE_FROM_NODE', `edge ${e['id']} from-node missing`, undefined, e['id']);
      if (typeof to['node'] !== 'string' || !nodeIds.has(to['node'])) err('EDGE_TO_NODE', `edge ${e['id']} to-node missing`, undefined, e['id']);
      if (typeof from['port'] !== 'string' || typeof to['port'] !== 'string') err('EDGE_PORT', `edge ${e['id']} ports must be strings`, undefined, e['id']);
    }
  }
  if (diagnostics.some((d) => d.severity === 'error')) return { graph: null, diagnostics };

  // Normalize with defaults while preserving unknown fields verbatim.
  const graph: GraphDocument = {
    ...(input as Record<string, unknown>),
    format: GRAPH_FORMAT,
    formatVersion: typeof fv === 'number' ? fv : GRAPH_FORMAT_VERSION,
    graphId: input['graphId'] as string,
    name: input['name'] as string,
    version: typeof input['version'] === 'number' ? input['version'] : 1,
    permissions: Array.isArray(input['permissions']) ? (input['permissions'] as unknown[]).filter((p): p is string => typeof p === 'string') : [],
    variables: (variables as GraphVariable[]).map((v) => {
      const type = (v.type ?? 'any') as GraphVariable['type'];
      // Missing initial value falls back to the type zero (never null for typed vars).
      const zero: Record<string, unknown> = { number: 0, bool: false, string: '', entity: '', vec3: { x: 0, y: 0, z: 0 }, any: null };
      return { ...v, type, initial: v.initial ?? zero[type] ?? null };
    }),
    nodes: (nodes as GraphNode[]).map((n) => ({ ...n, x: typeof n.x === 'number' ? n.x : 0, y: typeof n.y === 'number' ? n.y : 0, params: isRecord(n.params) ? n.params : {} })),
    edges: edges as GraphEdge[],
    groups: Array.isArray(input['groups']) ? (input['groups'] as GraphGroup[]) : [],
  };
  return { graph, diagnostics };
}

/** Serialize preserving unknown fields (document is already JSON-shaped). */
export function serializeGraph(graph: GraphDocument): string {
  return JSON.stringify(graph);
}

export function parseGraphJson(json: string): ParseGraphResult {
  try {
    return parseGraph(JSON.parse(json));
  } catch {
    return { graph: null, diagnostics: [{ code: 'GRAPH_JSON', severity: 'error', message: 'invalid JSON' }] };
  }
}

/** Type compatibility for a data edge from output type -> input type. */
export function typesCompatible(from: ValueType, to: ValueType): boolean {
  if (from === 'exec' || to === 'exec') return from === to;
  if (from === 'any' || to === 'any') return true;
  return from === to;
}
