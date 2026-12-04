import { describe, expect, it } from 'vitest';
import { meshHash } from '../src/mesh.js';
import { analyzeMesh, qualityGate } from '../src/quality.js';
import { GENERATORS, coerceParams, generatorById } from '../src/generators.js';
import { proceduralTexture, validateMaterials } from '../src/materials.js';

// Evidence category: REAL GENERATION (local parametric generators) checked
// by the M36 quality suite. No provider calls, no fixtures.

const CASES: { gen: string; params: Record<string, string | number | boolean> }[] = [
  { gen: 'house', params: {} },
  { gen: 'house', params: { width: 10, depth: 7, wallHeight: 5.4, roofHeight: 2.6, windows: 3, seed: 7 } },
  { gen: 'house', params: { roofStyle: 'flat', windows: 0, seed: 3 } },
  { gen: 'furniture', params: { variant: 'table' } },
  { gen: 'furniture', params: { variant: 'chair', scale: 1.4, seed: 2 } },
  { gen: 'furniture', params: { variant: 'crate' } },
  { gen: 'prop', params: { variant: 'barrel' } },
  { gen: 'prop', params: { variant: 'lantern', size: 0.5 } },
  { gen: 'prop', params: { variant: 'fence', size: 1.6 } },
  { gen: 'vegetation', params: { variant: 'tree', height: 5 } },
  { gen: 'vegetation', params: { variant: 'bush', height: 1.1, seed: 5 } },
  { gen: 'rock', params: { size: 2 } },
  { gen: 'rock', params: { size: 0.6, roughness: 0.4, seed: 9 } },
];

describe('M36 generators: production-spec output', () => {
  it('M36-T20: every generator case passes the quality gate with zero errors', () => {
    for (const c of CASES) {
      const def = generatorById(c.gen)!;
      const { ok, coerced, errors } = coerceParams(def, c.params);
      expect(ok, `${c.gen} params: ${errors.join('; ')}`).toBe(true);
      const mesh = def.generate(coerced);
      const report = analyzeMesh(mesh);
      const errs = report.issues.filter((i) => i.severity === 'error');
      expect(errs, `${c.gen} ${JSON.stringify(c.params)} errors: ${errs.map((e) => `${e.type}: ${e.message}`).join(' | ')}`).toEqual([]);
      expect(qualityGate(mesh).ok).toBe(true);
    }
  }, 60000);

  it('M36-T21: generation is deterministic (same params -> same hash)', () => {
    for (const def of GENERATORS) {
      const { coerced } = coerceParams(def, { seed: 42 });
      const h1 = meshHash(def.generate(coerced));
      const h2 = meshHash(def.generate(coerced));
      expect(h1, def.id).toBe(h2);
      const other = meshHash(def.generate({ ...coerced, seed: 43 }));
      expect(other, `${def.id} seed sensitivity`).not.toBe(h1);
    }
  }, 60000);

  it('M36-T22: at least 4 generator categories exist', () => {
    const cats = new Set(GENERATORS.map((g) => g.category));
    expect(cats.size).toBeGreaterThanOrEqual(4);
    expect(GENERATORS.length).toBeGreaterThanOrEqual(4);
  });

  it('M36-T23: param schema validation rejects unknown/out-of-range params', () => {
    const def = generatorById('house')!;
    expect(coerceParams(def, { bogus: 1 }).ok).toBe(false);
    expect(coerceParams(def, { width: 100 }).ok).toBe(false);
    expect(coerceParams(def, { roofStyle: 'dome' }).ok).toBe(false);
    expect(coerceParams(def, { width: 8 }).ok).toBe(true);
  });

  it('M36-T24: generated meshes carry PBR slots and textures within budget', () => {
    const def = generatorById('house')!;
    const mesh = def.generate(coerceParams(def, {}).coerced);
    expect(mesh.materials.length).toBeGreaterThanOrEqual(3);
    expect(mesh.textures.length).toBeGreaterThanOrEqual(2);
    const issues = validateMaterials(mesh.materials, mesh.textures);
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    for (const t of mesh.textures) {
      expect(t.bytes[0]).toBe(0x89); // PNG magic
    }
  });
});

describe('M36 procedural textures', () => {
  it('M36-T25: procedural textures are deterministic PNGs', () => {
    const a = proceduralTexture('wood', { seed: 'x' });
    const b = proceduralTexture('wood', { seed: 'x' });
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
    const c = proceduralTexture('wood', { seed: 'y' });
    expect(Buffer.from(a.bytes).equals(Buffer.from(c.bytes))).toBe(false);
    expect(a.bytes[0]).toBe(0x89);
    expect(a.width).toBe(256);
  });

  it('M36-T26: material validation catches out-of-range PBR and missing textures', () => {
    const issues = validateMaterials(
      [{ name: 'bad', baseColor: [2, 0, 0, 1], metallic: 1.5, roughness: -0.2, textures: { baseColor: 'nope' } }],
      [],
    );
    const types = issues.map((i) => i.type);
    expect(types).toContain('base-color-range');
    expect(types).toContain('metallic-range');
    expect(types).toContain('roughness-range');
    expect(types).toContain('texture-missing');
  });
});
