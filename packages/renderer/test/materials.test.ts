// M33 tests: shader graph codegen, diagnostics mapping, material round-trip,
// procedural generation.
import { describe, it, expect } from 'vitest';
import {
  compileShaderGraph, parseShaderLog, mapErrorLineToNode,
  defaultMaterialDef, exportMaterial, importMaterial,
  generateMaterialFromDescription, resolveMaterialDef,
} from '../src/index.js';

describe('M33 shader graph codegen', () => {
  it('compiles color mix graph to GLSL with node tags', () => {
    const c = compileShaderGraph({
      nodes: [
        { id: 'noise', type: 'uvNoise', params: { scale: 10 }, inputs: {} },
        { id: 'a', type: 'constColor', params: { value: '#ff0000' }, inputs: {} },
        { id: 'b', type: 'constColor', params: { value: '#0000ff' }, inputs: {} },
        { id: 'mixer', type: 'mix', params: {}, inputs: { a: 'a', b: 'b', t: 'noise' } },
        { id: 'out', type: 'output', params: {}, inputs: { color: 'mixer', roughness: 'noise' } },
      ],
    });
    expect(c.errors).toEqual([]);
    expect(c.body).toContain('// node:mixer');
    expect(c.body).toContain('mix(n_a, n_b, clamp(n_noise');
    expect(c.colorExpr).toBe('n_mixer');
    expect(c.roughnessExpr).toBe('n_noise');
  });

  it('detects cycles with node-localized error', () => {
    const c = compileShaderGraph({
      nodes: [
        { id: 'x', type: 'multiply', params: {}, inputs: { a: 'y', b: 'y' } },
        { id: 'y', type: 'multiply', params: {}, inputs: { a: 'x', b: 'x' } },
        { id: 'out', type: 'output', params: {}, inputs: { color: 'x' } },
      ],
    });
    expect(c.errors.some((e) => /cycle/.test(e.message))).toBe(true);
  });

  it('missing input and missing output are specific errors', () => {
    const noOut = compileShaderGraph({ nodes: [{ id: 'a', type: 'constColor', params: { value: '#fff' }, inputs: {} }] });
    expect(noOut.errors[0]!.message).toMatch(/no output/);
    const missing = compileShaderGraph({
      nodes: [
        { id: 'm', type: 'multiply', params: {}, inputs: { a: 'ghost' } },
        { id: 'out', type: 'output', params: {}, inputs: { color: 'm' } },
      ],
    });
    expect(missing.errors.some((e) => /missing node "ghost"/.test(e.message))).toBe(true);
  });

  it('texture sample registers uniform + asset', () => {
    const c = compileShaderGraph({
      nodes: [
        { id: 'tex', type: 'textureSample', params: { assetId: 'abc-123' }, inputs: {} },
        { id: 'out', type: 'output', params: {}, inputs: { color: 'tex' } },
      ],
    });
    expect(c.textures).toEqual([{ uniform: 'uTex_n_tex', assetId: 'abc-123', nodeId: 'tex' }]);
    expect(c.colorExpr).toBe('n_tex.rgb');
  });

  it('GLSL log lines map back to nodes', () => {
    const source = [
      'void main() {',
      '// node:noise',
      'float n_noise = aetherNoise(vAetherUv * 10.0);',
      '// node:mixer',
      'vec3 n_mixer = mix(n_a, n_b, n_noise);',
      '}',
    ].join('\n');
    expect(mapErrorLineToNode(source, 5)).toBe('mixer');
    expect(mapErrorLineToNode(source, 3)).toBe('noise');
    const diags = parseShaderLog("ERROR: 0:5: 'n_b' : undeclared identifier", source);
    expect(diags).toEqual([{ nodeId: 'mixer', line: 5, message: "'n_b' : undeclared identifier" }]);
  });
});

describe('M33 material defs', () => {
  it('export/import round-trips exactly', () => {
    const def = defaultMaterialDef('hero');
    def.baseColor = '#3366cc';
    def.metalness = 0.7;
    def.graph = {
      nodes: [
        { id: 'f', type: 'fresnel', params: { power: 2 }, inputs: {} },
        { id: 'out', type: 'output', params: {}, inputs: { emissive: 'f' } },
      ],
    };
    const back = importMaterial(exportMaterial(def));
    expect(back).toEqual(def);
  });

  it('import rejects non-material JSON', () => {
    expect(() => importMaterial('{"hello":1}')).toThrow(/not an Aether material/);
  });

  it('scene material overrides preset; preset fallback works', () => {
    const settings = { materials: { metal: { ...defaultMaterialDef('metal'), roughness: 0.11 } } };
    expect(resolveMaterialDef(settings, 'metal').roughness).toBe(0.11);
    expect(resolveMaterialDef(settings, 'gold').metalness).toBe(1);
  });

  it('procedural generation: rust and neon produce graphs, unknown is deterministic', () => {
    const rust = generateMaterialFromDescription('锈蚀金属', 'm1');
    expect(rust.graph).toBeDefined();
    expect(rust.metalness).toBeGreaterThan(0);
    const neon = generateMaterialFromDescription('neon glow', 'm2');
    expect(neon.graph?.nodes.some((n) => n.type === 'fresnel')).toBe(true);
    const a = generateMaterialFromDescription('mysterious material xyz', 'm3');
    const b = generateMaterialFromDescription('mysterious material xyz', 'm3');
    expect(a.baseColor).toBe(b.baseColor);
  });
});
