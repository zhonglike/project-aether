// M31 renderer unit tests (GPU rendering evidence is the screenshot set).
import { describe, it, expect } from 'vitest';
import { MATERIAL_PRESETS, makeMaterial } from '../src/materials.js';
import { ThreeBackend } from '../src/three-backend.js';

describe('M31 renderer', () => {
  it('material presets produce PBR materials with correct params', () => {
    const metal = makeMaterial('metal');
    expect(metal.metalness).toBe(1);
    expect(metal.roughness).toBeCloseTo(0.25);
    const glow = makeMaterial('emissive');
    expect(glow.emissiveIntensity).toBeGreaterThan(1);
    const fallback = makeMaterial('nonexistent-preset');
    expect(fallback.roughness).toBe(MATERIAL_PRESETS['default']!.roughness);
  });

  it('capabilities are honest: no ray tracing / upscaling claimed on WebGL2', () => {
    const backend = new ThreeBackend();
    const caps = backend.capabilities();
    expect(caps.api).toBe('WebGL2');
    expect(caps.pbr).toBe(true);
    expect(caps.shadows).toBe(true);
    expect(caps.rayTracing).toBe('unsupported');
    expect(caps.upscaling).toBe('unsupported');
    expect(caps.notes.join(' ')).toMatch(/DLSS/);
  });

  it('stats start at zero entities before sync', () => {
    const backend = new ThreeBackend();
    expect(backend.stats().entities).toBe(0);
    expect(backend.screenshot()).toBe('');
  });
});
