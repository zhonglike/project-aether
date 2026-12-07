// Material definitions (M33): scene-level PBR materials with optional shader
// graph, stored in scene.settings.materials (undoable via scene.setSetting).
import * as THREE from 'three';
import type { AssetResolver } from './backend.js';
import { MATERIAL_PRESETS } from './materials.js';
import { compileShaderGraph, parseShaderLog, type ShaderDiagnostic, type ShaderGraph } from './shader-graph.js';

export interface MaterialDef {
  name: string;
  baseColor: string;
  metalness: number;
  roughness: number;
  emissive: string;
  emissiveIntensity: number;
  opacity: number;
  mapAssetId?: string;
  normalMapAssetId?: string;
  roughnessMapAssetId?: string;
  graph?: ShaderGraph;
}

export function defaultMaterialDef(name: string): MaterialDef {
  const p = MATERIAL_PRESETS[name];
  return {
    name,
    baseColor: p?.color ?? '#b8b8b8',
    metalness: p?.metalness ?? 0,
    roughness: p?.roughness ?? 0.85,
    emissive: p?.emissive ?? '#000000',
    emissiveIntensity: p?.emissiveIntensity ?? 0,
    opacity: name === 'glass' ? 0.35 : 1,
  };
}

export function sceneMaterials(settings: Record<string, unknown>): Record<string, MaterialDef> {
  const raw = settings['materials'];
  if (!raw || typeof raw !== 'object') return {};
  return raw as Record<string, MaterialDef>;
}

export function resolveMaterialDef(settings: Record<string, unknown>, name: string): MaterialDef {
  const raw = sceneMaterials(settings)[name] as (Partial<MaterialDef> & { color?: string }) | undefined;
  if (!raw) return defaultMaterialDef(name);
  // Tolerate partial scene defs (missing fields fall back to the
  // preset/default values instead of rendering white/NaN; a
  // legacy `color` field is honored as baseColor).
  const d = defaultMaterialDef(name);
  return {
    ...d,
    ...raw,
    name: raw.name ?? name,
    baseColor: raw.baseColor ?? raw.color ?? d.baseColor,
  };
}

const textureCache = new Map<string, THREE.Texture>();

async function loadTexture(assetId: string, resolve: AssetResolver, srgb: boolean): Promise<THREE.Texture | null> {
  const key = `${assetId}:${srgb ? 's' : 'l'}`;
  const cached = textureCache.get(key);
  if (cached) return cached;
  const bytes = await resolve(assetId);
  if (!bytes) return null;
  const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer]);
  const url = URL.createObjectURL(blob);
  try {
    const tex = await new THREE.TextureLoader().loadAsync(url);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    textureCache.set(key, tex);
    return tex;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export interface BuiltMaterial {
  material: THREE.MeshStandardMaterial;
  diagnostics: ShaderDiagnostic[];
  graphErrors: { nodeId: string; message: string }[];
  /** Call each frame to advance uTime. */
  tick: (timeSec: number) => void;
}

const NOISE_GLSL = `
float aetherHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float aetherNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(aetherHash(i), aetherHash(i + vec2(1.0, 0.0)), u.x),
             mix(aetherHash(i + vec2(0.0, 1.0)), aetherHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
`;

export async function buildMaterial(
  def: MaterialDef,
  resolve: AssetResolver,
  onDiagnostics?: (d: ShaderDiagnostic[]) => void,
): Promise<BuiltMaterial> {
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(def.baseColor),
    metalness: def.metalness,
    roughness: def.roughness,
    emissive: new THREE.Color(def.emissive),
    emissiveIntensity: def.emissiveIntensity,
    transparent: def.opacity < 1,
    opacity: def.opacity,
  });
  if (def.mapAssetId) {
    const tex = await loadTexture(def.mapAssetId, resolve, true);
    if (tex) mat.map = tex;
  }
  if (def.normalMapAssetId) {
    const tex = await loadTexture(def.normalMapAssetId, resolve, false);
    if (tex) mat.normalMap = tex;
  }
  if (def.roughnessMapAssetId) {
    const tex = await loadTexture(def.roughnessMapAssetId, resolve, false);
    if (tex) mat.roughnessMap = tex;
  }

  const diagnostics: ShaderDiagnostic[] = [];
  let graphErrors: { nodeId: string; message: string }[] = [];
  let timeUniform: { value: number } | null = null;

  if (def.graph) {
    const compiled = compileShaderGraph(def.graph);
    graphErrors = compiled.errors;
    const graphTextures = new Map<string, THREE.Texture>();
    for (const t of compiled.textures) {
      const tex = await loadTexture(t.assetId, resolve, true);
      if (tex) graphTextures.set(t.uniform, tex);
    }
    timeUniform = { value: 0 };
    const tu = timeUniform;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms['uTime'] = tu;
      for (const [uniform, tex] of graphTextures) shader.uniforms[uniform] = { value: tex };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vAetherUv;\nvarying vec3 vAetherNormal;\nvarying vec3 vAetherViewDir;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvAetherUv = uv;')
        .replace('#include <defaultnormal_vertex>', '#include <defaultnormal_vertex>\nvAetherNormal = normalize(transformedNormal);')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvAetherViewDir = normalize(-mvPosition.xyz);');
      const texDecls = compiled.textures.map((t) => `uniform sampler2D ${t.uniform};`).join('\n');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\nvarying vec2 vAetherUv;\nvarying vec3 vAetherNormal;\nvarying vec3 vAetherViewDir;\nuniform float uTime;\n${texDecls}\n${NOISE_GLSL}`)
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>\n${compiled.body}\n${compiled.colorExpr ? `diffuseColor.rgb = ${compiled.colorExpr};` : ''}`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>\n${compiled.roughnessExpr ? `roughnessFactor = clamp(${compiled.roughnessExpr}, 0.0, 1.0);` : ''}`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>\n${compiled.emissiveExpr ? `totalEmissiveRadiance = ${compiled.emissiveExpr};` : ''}`,
        );
      mat.userData['fragmentSource'] = shader.fragmentShader;
    };
    mat.customProgramCacheKey = () => `aether-graph-${JSON.stringify(def.graph)}`;
  }

  return {
    material: mat,
    diagnostics,
    graphErrors,
    tick: (t) => { if (timeUniform) timeUniform.value = t; },
  };
}

/** Attach shader-error capture to a renderer; returns diagnostics via callback. */
export function captureShaderDiagnostics(
  renderer: THREE.WebGLRenderer,
  onDiagnostics: (d: ShaderDiagnostic[]) => void,
): void {
  renderer.debug.onShaderError = (gl, _program, _vs, fs) => {
    const log = gl.getShaderInfoLog(fs) ?? '';
    const source = gl.getShaderSource(fs) ?? '';
    onDiagnostics(parseShaderLog(log, source));
  };
}

// ---- Procedural AI material generation (keyword -> params + graph) -------------

const KEYWORD_RULES: { keywords: string[]; apply: (d: MaterialDef) => void }[] = [
  {
    keywords: ['锈', 'rust', '腐蚀', 'corrod'],
    apply: (d) => {
      d.baseColor = '#7a4a2b'; d.metalness = 0.6; d.roughness = 0.85;
      d.graph = {
        nodes: [
          { id: 'noise', type: 'uvNoise', params: { scale: 14 }, inputs: {} },
          { id: 'rustColor', type: 'constColor', params: { value: '#8a4b24' }, inputs: {} },
          { id: 'metalColor', type: 'constColor', params: { value: '#5a5f66' }, inputs: {} },
          { id: 'blend', type: 'mix', params: {}, inputs: { a: 'metalColor', b: 'rustColor', t: 'noise' } },
          { id: 'out', type: 'output', params: {}, inputs: { color: 'blend', roughness: 'noise' } },
        ],
      };
    },
  },
  {
    keywords: ['金', 'gold'],
    apply: (d) => { d.baseColor = '#e8b64c'; d.metalness = 1; d.roughness = 0.28; },
  },
  {
    keywords: ['霓虹', 'neon', '发光', 'glow'],
    apply: (d) => {
      d.baseColor = '#101018'; d.metalness = 0.2; d.roughness = 0.5;
      d.graph = {
        nodes: [
          { id: 'fres', type: 'fresnel', params: { power: 2.2 }, inputs: {} },
          { id: 'glowColor', type: 'constColor', params: { value: '#22d3ee' }, inputs: {} },
          { id: 'glow', type: 'multiply', params: {}, inputs: { a: 'glowColor', b: 'fres' } },
          { id: 'out', type: 'output', params: {}, inputs: { emissive: 'glow' } },
        ],
      };
    },
  },
  {
    keywords: ['木', 'wood'],
    apply: (d) => { d.baseColor = '#8a5a33'; d.metalness = 0; d.roughness = 0.9; },
  },
  {
    keywords: ['石', 'stone', '岩'],
    apply: (d) => {
      d.baseColor = '#7a7a7a'; d.metalness = 0; d.roughness = 0.95;
      d.graph = {
        nodes: [
          { id: 'noise', type: 'uvNoise', params: { scale: 6 }, inputs: {} },
          { id: 'dark', type: 'constColor', params: { value: '#555555' }, inputs: {} },
          { id: 'light', type: 'constColor', params: { value: '#9a9a9a' }, inputs: {} },
          { id: 'blend', type: 'mix', params: {}, inputs: { a: 'dark', b: 'light', t: 'noise' } },
          { id: 'out', type: 'output', params: {}, inputs: { color: 'blend' } },
        ],
      };
    },
  },
  {
    keywords: ['玻璃', 'glass'],
    apply: (d) => { d.baseColor = '#cfe8ff'; d.metalness = 0; d.roughness = 0.05; d.opacity = 0.35; },
  },
  {
    keywords: ['熔岩', 'lava'],
    apply: (d) => {
      d.baseColor = '#1a0d08'; d.metalness = 0.1; d.roughness = 0.8;
      d.graph = {
        nodes: [
          { id: 'noise', type: 'uvNoise', params: { scale: 5 }, inputs: {} },
          { id: 't', type: 'time', params: {}, inputs: {} },
          { id: 'pulse', type: 'sin', params: {}, inputs: { in: 't' } },
          { id: 'lava', type: 'constColor', params: { value: '#ff5a1f' }, inputs: {} },
          { id: 'glow', type: 'multiply', params: {}, inputs: { a: 'lava', b: 'noise' } },
          { id: 'out', type: 'output', params: {}, inputs: { emissive: 'glow' } },
        ],
      };
    },
  },
];

export function generateMaterialFromDescription(description: string, name: string): MaterialDef {
  const def = defaultMaterialDef(name);
  const lower = description.toLowerCase();
  for (const rule of KEYWORD_RULES) {
    if (rule.keywords.some((k) => lower.includes(k.toLowerCase()))) {
      rule.apply(def);
      return def;
    }
  }
  // Fallback: derive a color from the text hash (deterministic, honest procedural).
  let hash = 0;
  for (const ch of description) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  def.baseColor = `#${new THREE.Color().setHSL(hue / 360, 0.45, 0.55).getHexString()}`;
  def.metalness = (hash % 5) / 5;
  def.roughness = 0.3 + ((hash >> 3) % 6) / 10;
  return def;
}

// ---- Import / export ------------------------------------------------------------

export function exportMaterial(def: MaterialDef): string {
  return JSON.stringify({ aetherMaterial: 1, material: def }, null, 2);
}

export function importMaterial(json: string): MaterialDef {
  const parsed = JSON.parse(json) as { aetherMaterial?: number; material?: MaterialDef };
  if (parsed.aetherMaterial !== 1 || !parsed.material) throw new Error('not an Aether material file');
  const m = parsed.material;
  if (typeof m.name !== 'string' || typeof m.baseColor !== 'string') throw new Error('material file missing required fields');
  return { ...defaultMaterialDef(m.name), ...m };
}
