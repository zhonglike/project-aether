// Shader graph (M33): node graph -> GLSL injection into MeshStandardMaterial.
// Codegen is pure and testable; compile diagnostics map GLSL lines back to nodes.
export type ShaderNodeType =
  | 'constColor' | 'constFloat' | 'textureSample' | 'time' | 'sin'
  | 'multiply' | 'add' | 'mix' | 'fresnel' | 'uvNoise' | 'output';

export interface ShaderNode {
  id: string;
  type: ShaderNodeType;
  /** Constant params (color hex, float value, texture assetId, scale...). */
  params: Record<string, unknown>;
  /** Input wiring: port name -> source node id. */
  inputs: Record<string, string>;
}

export interface ShaderGraph {
  nodes: ShaderNode[];
}

export interface GraphError {
  nodeId: string;
  message: string;
}

export interface CompiledGraph {
  /** GLSL statements to run before output assignment. */
  body: string;
  colorExpr: string | null;
  roughnessExpr: string | null;
  emissiveExpr: string | null;
  /** Texture uniforms needed: uniform name -> assetId. */
  textures: { uniform: string; assetId: string; nodeId: string }[];
  usesTime: boolean;
  errors: GraphError[];
}

type GlslType = 'float' | 'vec3' | 'vec4';

const NODE_OUTPUT: Record<ShaderNodeType, GlslType | null> = {
  constColor: 'vec3',
  constFloat: 'float',
  textureSample: 'vec4',
  time: 'float',
  sin: 'float',
  multiply: 'vec3',
  add: 'vec3',
  mix: 'vec3',
  fresnel: 'float',
  uvNoise: 'float',
  output: null,
};

function varName(id: string): string {
  return `n_${id.replace(/[^a-zA-Z0-9_]/g, '_')}`;
}

function hexToVec3(hex: unknown): string {
  const s = typeof hex === 'string' ? hex : '#ffffff';
  const m = /^#([0-9a-fA-F]{6})$/.exec(s);
  if (!m) return 'vec3(1.0)';
  const n = parseInt(m[1]!, 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return `vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)})`;
}

function asVec3(expr: string, type: GlslType): string {
  if (type === 'vec3') return expr;
  if (type === 'vec4') return `${expr}.rgb`;
  return `vec3(${expr})`;
}

function asFloat(expr: string, type: GlslType): string {
  if (type === 'float') return expr;
  if (type === 'vec4') return `${expr}.r`;
  return `${expr}.r`;
}

export function compileShaderGraph(graph: ShaderGraph): CompiledGraph {
  const errors: GraphError[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const output = graph.nodes.find((n) => n.type === 'output');
  if (!output) {
    return { body: '', colorExpr: null, roughnessExpr: null, emissiveExpr: null, textures: [], usesTime: false, errors: [{ nodeId: '', message: 'graph has no output node' }] };
  }

  // Topological order with cycle detection (DFS from output inputs)
  const order: ShaderNode[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string, fromNode: string): void => {
    const node = byId.get(id);
    if (!node) {
      errors.push({ nodeId: fromNode, message: `input references missing node "${id}"` });
      return;
    }
    if (visiting.has(id)) {
      errors.push({ nodeId: id, message: `cycle detected involving node "${id}"` });
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const src of Object.values(node.inputs)) visit(src, id);
    visiting.delete(id);
    visited.add(id);
    order.push(node);
  };
  for (const src of Object.values(output.inputs)) visit(src, output.id);

  const textures: CompiledGraph['textures'] = [];
  let usesTime = false;
  const lines: string[] = [];
  const exprOf = new Map<string, { expr: string; type: GlslType }>();

  const inputExpr = (node: ShaderNode, port: string, want: 'vec3' | 'float'): string | null => {
    const srcId = node.inputs[port];
    if (!srcId) return null;
    const src = exprOf.get(srcId);
    if (!src) return null;
    return want === 'vec3' ? asVec3(src.expr, src.type) : asFloat(src.expr, src.type);
  };

  for (const node of order) {
    const v = varName(node.id);
    const outType = NODE_OUTPUT[node.type];
    let expr: string | null = null;
    switch (node.type) {
      case 'constColor':
        expr = hexToVec3(node.params['value']);
        break;
      case 'constFloat': {
        const val = typeof node.params['value'] === 'number' ? node.params['value'] : 0;
        expr = val.toFixed(5);
        break;
      }
      case 'time':
        usesTime = true;
        expr = 'uTime';
        break;
      case 'textureSample': {
        const assetId = typeof node.params['assetId'] === 'string' ? node.params['assetId'] : '';
        if (!assetId) { errors.push({ nodeId: node.id, message: 'textureSample node has no assetId' }); break; }
        const uniform = `uTex_${v}`;
        textures.push({ uniform, assetId, nodeId: node.id });
        expr = `texture2D(${uniform}, vAetherUv)`;
        break;
      }
      case 'sin': {
        const a = inputExpr(node, 'in', 'float');
        if (a === null) { errors.push({ nodeId: node.id, message: 'sin node missing input "in"' }); break; }
        expr = `sin(${a})`;
        break;
      }
      case 'multiply': {
        const a = inputExpr(node, 'a', 'vec3');
        const b = inputExpr(node, 'b', 'vec3');
        if (a === null || b === null) { errors.push({ nodeId: node.id, message: 'multiply node needs inputs a and b' }); break; }
        expr = `(${a} * ${b})`;
        break;
      }
      case 'add': {
        const a = inputExpr(node, 'a', 'vec3');
        const b = inputExpr(node, 'b', 'vec3');
        if (a === null || b === null) { errors.push({ nodeId: node.id, message: 'add node needs inputs a and b' }); break; }
        expr = `(${a} + ${b})`;
        break;
      }
      case 'mix': {
        const a = inputExpr(node, 'a', 'vec3');
        const b = inputExpr(node, 'b', 'vec3');
        const t = inputExpr(node, 't', 'float') ?? '0.5';
        if (a === null || b === null) { errors.push({ nodeId: node.id, message: 'mix node needs inputs a and b' }); break; }
        expr = `mix(${a}, ${b}, clamp(${t}, 0.0, 1.0))`;
        break;
      }
      case 'fresnel': {
        const power = typeof node.params['power'] === 'number' ? node.params['power'] : 3;
        expr = `pow(1.0 - saturate(dot(normalize(vAetherNormal), normalize(vAetherViewDir))), ${power.toFixed(3)})`;
        break;
      }
      case 'uvNoise': {
        const scale = typeof node.params['scale'] === 'number' ? node.params['scale'] : 8;
        expr = `aetherNoise(vAetherUv * ${scale.toFixed(3)})`;
        break;
      }
      case 'output':
        break;
    }
    if (expr !== null && outType) {
      lines.push(`// node:${node.id}`);
      lines.push(`${outType} ${v} = ${expr};`);
      exprOf.set(node.id, { expr: v, type: outType });
    }
  }

  const outExpr = (port: string, want: 'vec3' | 'float'): string | null => {
    const srcId = output.inputs[port];
    if (!srcId) return null;
    const src = exprOf.get(srcId);
    if (!src) return null;
    return want === 'vec3' ? asVec3(src.expr, src.type) : asFloat(src.expr, src.type);
  };

  return {
    body: lines.join('\n'),
    colorExpr: outExpr('color', 'vec3'),
    roughnessExpr: outExpr('roughness', 'float'),
    emissiveExpr: outExpr('emissive', 'vec3'),
    textures,
    usesTime,
    errors,
  };
}

/** Map a GLSL error line number to the nearest preceding `// node:` tag. */
export function mapErrorLineToNode(fragmentSource: string, line: number): string | null {
  const lines = fragmentSource.split('\n');
  for (let i = Math.min(line - 1, lines.length - 1); i >= 0; i--) {
    const m = /\/\/ node:(\S+)/.exec(lines[i]!);
    if (m) return m[1]!;
  }
  return null;
}

export interface ShaderDiagnostic {
  nodeId: string | null;
  line: number;
  message: string;
}

/** Parse a WebGL shader info log into node-mapped diagnostics. */
export function parseShaderLog(infoLog: string, fragmentSource: string): ShaderDiagnostic[] {
  const out: ShaderDiagnostic[] = [];
  for (const raw of infoLog.split('\n')) {
    const m = /ERROR:\s*\d+:(\d+):\s*(.*)/.exec(raw);
    if (m) {
      const line = Number(m[1]);
      out.push({ nodeId: mapErrorLineToNode(fragmentSource, line), line, message: m[2]!.trim() });
    }
  }
  return out;
}
