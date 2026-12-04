// Vegetation / rock scatter (M1): seeded placement honoring slope, height,
// biome (dominant splat layer) and spacing rules. Deterministic per seed.
import type { TerrainGrid } from '@aether/engine-core';
import { mulberry32, sampleHeight, sampleSlope, getSplat, gridWorldRect } from '@aether/engine-core';

export type ScatterKind = 'tree' | 'rock' | 'bush';

export interface ScatterRule {
  kind: ScatterKind;
  density: number;        // candidates per 100 m² before filtering
  minSlope?: number;      // radians
  maxSlope?: number;
  minHeight?: number;     // meters above water (or absolute when no water)
  maxHeight?: number;
  layers?: number[];      // allowed dominant splat layers (0 grass 1 rock 2 sand 3 snow)
  minScale: number;
  maxScale: number;
  minSpacing: number;     // meters
}

export interface Placement {
  kind: ScatterKind;
  x: number; y: number; z: number;
  scale: number;
  rotationY: number;
}

export const DEFAULT_SCATTER_RULES: ScatterRule[] = [
  { kind: 'tree', density: 1.6, maxSlope: 0.5, layers: [0], minScale: 0.8, maxScale: 1.5, minSpacing: 3.5 },
  { kind: 'rock', density: 0.9, minScale: 0.5, maxScale: 2.2, minSpacing: 4 },
  { kind: 'bush', density: 2.4, maxSlope: 0.65, layers: [0], minScale: 0.6, maxScale: 1.2, minSpacing: 2 },
];

function dominantLayer(grid: TerrainGrid, wx: number, wz: number): number {
  const vx = Math.round((wx - grid.originX) / grid.cellSize);
  const vz = Math.round((wz - grid.originZ) / grid.cellSize);
  const s = getSplat(grid, vx, vz);
  let best = 0;
  for (let i = 1; i < 4; i++) if (s[i]! > s[best]!) best = i;
  return best;
}

export function scatter(grid: TerrainGrid, seed: number, rules: ScatterRule[] = DEFAULT_SCATTER_RULES, maxTotal = 4000): Placement[] {
  const rand = mulberry32(seed);
  const rect = gridWorldRect(grid);
  const area = (rect.x1 - rect.x0) * (rect.z1 - rect.z0);
  const placed: Placement[] = [];
  const water = grid.waterLevel ?? -Infinity;
  for (const rule of rules) {
    const candidates = Math.floor((area / 100) * rule.density);
    const mine: Placement[] = [];
    for (let i = 0; i < candidates && placed.length + mine.length < maxTotal; i++) {
      const x = rect.x0 + rand() * (rect.x1 - rect.x0);
      const z = rect.z0 + rand() * (rect.z1 - rect.z0);
      const y = sampleHeight(grid, x, z);
      if (y <= water + 0.15) continue;
      const slope = sampleSlope(grid, x, z);
      if (rule.minSlope !== undefined && slope < rule.minSlope) continue;
      if (rule.maxSlope !== undefined && slope > rule.maxSlope) continue;
      if (rule.minHeight !== undefined && y < rule.minHeight) continue;
      if (rule.maxHeight !== undefined && y > rule.maxHeight) continue;
      if (rule.layers && !rule.layers.includes(dominantLayer(grid, x, z))) continue;
      let ok = true;
      for (const p of mine) {
        if (Math.hypot(p.x - x, p.z - z) < rule.minSpacing) { ok = false; break; }
      }
      if (!ok) continue;
      mine.push({
        kind: rule.kind, x, y, z,
        scale: rule.minScale + rand() * (rule.maxScale - rule.minScale),
        rotationY: rand() * Math.PI * 2,
      });
    }
    placed.push(...mine);
  }
  return placed;
}
