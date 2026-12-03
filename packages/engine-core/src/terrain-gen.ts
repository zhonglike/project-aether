// Procedural terrain generation (M1): seeded value noise, fBm, ridged
// mountains, canyon carving, thermal erosion, biome + splat computation.
// Pure and deterministic: same params -> identical grid (command replay and
// WAL recovery depend on this; deltas are recorded anyway).
import type { TerrainGrid } from './scene.js';
import { createGrid, getVertex, setVertex, ensureSplatTiles, setSplatVertex, vertexToWorld } from './terrain.js';

/** mulberry32 seeded PRNG. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix: number, iz: number, seed: number): number {
  let h = (ix * 374761393 + iz * 668265263 + seed * 974711) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in [0,1]. */
export function valueNoise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const v00 = hash2(ix, iz, seed), v10 = hash2(ix + 1, iz, seed);
  const v01 = hash2(ix, iz + 1, seed), v11 = hash2(ix + 1, iz + 1, seed);
  return (v00 * (1 - sx) + v10 * sx) * (1 - sz) + (v01 * (1 - sx) + v11 * sx) * sz;
}

/** Fractal Brownian motion in [0,1]. */
export function fbm(x: number, z: number, seed: number, octaves = 5, lacunarity = 2, gain = 0.5): number {
  let sum = 0, amp = 1, freq = 1, norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise(x * freq, z * freq, seed + o * 101);
    norm += amp;
    amp *= gain; freq *= lacunarity;
  }
  return sum / norm;
}

/** Ridged fBm in [0,1] — sharp mountain crests. */
export function ridged(x: number, z: number, seed: number, octaves = 5): number {
  let sum = 0, amp = 1, freq = 1, norm = 0;
  for (let o = 0; o < octaves; o++) {
    const n = 1 - Math.abs(2 * valueNoise(x * freq, z * freq, seed + o * 101) - 1);
    sum += amp * n * n;
    norm += amp;
    amp *= 0.5; freq *= 2;
  }
  return sum / norm;
}

export type TerrainPreset = 'plains' | 'hills' | 'mountains' | 'canyon' | 'island' | 'valley';

export interface GenerateParams {
  seed: number;
  preset: TerrainPreset;
  width: number;       // vertices
  depth: number;
  cellSize: number;
  amplitude: number;   // max height scale (meters)
  originX?: number;
  originZ?: number;
  waterLevel?: number;
  erosionIterations?: number;
}

function presetHeight(preset: TerrainPreset, u: number, v: number, seed: number): number {
  // u,v in [0,1] across the grid. Returns normalized height in [0,1]-ish.
  switch (preset) {
    case 'plains': return 0.12 + 0.1 * fbm(u * 4, v * 4, seed, 4);
    case 'hills': return 0.15 + 0.45 * fbm(u * 3, v * 3, seed, 5);
    case 'mountains': {
      const base = fbm(u * 2.5, v * 2.5, seed, 4);
      const ridge = ridged(u * 3.5, v * 3.5, seed + 7, 5);
      return Math.min(1, 0.1 + base * 0.35 + Math.pow(ridge, 1.6) * 0.75);
    }
    case 'canyon': {
      const mesa = fbm(u * 2, v * 2, seed, 3);
      const channel = Math.abs(fbm(u * 1.5 + 9, v * 1.5 + 9, seed + 31, 3) - 0.5) * 2;
      const carve = Math.pow(Math.max(0, 1 - channel * 2.2), 1.5);
      return Math.max(0.03, 0.35 + mesa * 0.3 - carve * 0.55);
    }
    case 'island': {
      const d = Math.hypot(u - 0.5, v - 0.5) * 2;
      const falloff = Math.max(0, 1 - Math.pow(d, 2.2));
      return Math.max(0, falloff * (0.25 + 0.75 * fbm(u * 3, v * 3, seed, 5)) - 0.08);
    }
    case 'valley': {
      const across = Math.abs(u - 0.5) * 2;
      const walls = Math.pow(across, 1.7) * 0.8;
      return 0.08 + walls + 0.15 * fbm(u * 4, v * 4, seed, 4) + 0.25 * ridged(u * 3, v * 3, seed + 3, 4) * across;
    }
  }
}

/** Thermal erosion: move material downhill when slope exceeds talus angle. */
export function thermalErosion(grid: TerrainGrid, iterations: number, talus = 0.6): void {
  const { width, depth } = grid;
  for (let it = 0; it < iterations; it++) {
    const delta = new Float64Array(width * depth);
    for (let z = 0; z < depth; z++) {
      for (let x = 0; x < width; x++) {
        const h = getVertex(grid, x, z);
        let lowest = h, lx = -1, lz = -1;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = x + dx, nz = z + dz;
          if (nx < 0 || nz < 0 || nx >= width || nz >= depth) continue;
          const nh = getVertex(grid, nx, nz);
          if (nh < lowest) { lowest = nh; lx = nx; lz = nz; }
        }
        const diff = h - lowest;
        if (lx >= 0 && diff > talus * grid.cellSize) {
          const move = (diff - talus * grid.cellSize) * 0.25;
          delta[z * width + x] = (delta[z * width + x] ?? 0) - move;
          delta[lz * width + lx] = (delta[lz * width + lx] ?? 0) + move;
        }
      }
    }
    for (let z = 0; z < depth; z++) {
      for (let x = 0; x < width; x++) {
        const d = delta[z * width + x]!;
        if (d !== 0) setVertex(grid, x, z, getVertex(grid, x, z) + d);
      }
    }
  }
}

/**
 * Biome + splat computation: sand near/below water, grass on gentle lowland,
 * rock on steep slopes, snow above the snowline. Moisture noise breaks up
 * grass/rock transitions. Weights normalized per vertex.
 */
export function computeSplat(grid: TerrainGrid, seed: number): void {
  ensureSplatTiles(grid);
  const water = grid.waterLevel ?? -Infinity;
  let minH = Infinity, maxH = -Infinity;
  for (let z = 0; z < grid.depth; z++) for (let x = 0; x < grid.width; x++) {
    const h = getVertex(grid, x, z);
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  const snowline = minH + (maxH - minH) * 0.72;
  for (let z = 0; z < grid.depth; z++) {
    for (let x = 0; x < grid.width; x++) {
      const h = getVertex(grid, x, z);
      const w = vertexToWorld(grid, x, z);
      const hl = getVertex(grid, x - 1, z), hr = getVertex(grid, x + 1, z);
      const hd = getVertex(grid, x, z - 1), hu = getVertex(grid, x, z + 1);
      const slope = Math.hypot(hr - hl, hu - hd) / (2 * grid.cellSize); // rise/run
      const moisture = fbm(w.x * 0.02, w.z * 0.02, seed + 555, 3);
      let grass = 1, rock = 0, sand = 0, snow = 0;
      // Sand: at/below waterline + beach band.
      if (h <= water + 0.4) { sand = 1; grass = 0; }
      else if (h <= water + 1.6) { sand = 0.7; grass = 0.3; }
      // Rock on steep slopes.
      const rockK = Math.max(0, Math.min(1, (slope - 0.55) / 0.5));
      rock = rockK * (0.75 + moisture * 0.25);
      grass *= 1 - rockK;
      sand *= 1 - rockK;
      // Snow above snowline on non-steep ground.
      if (h > snowline) {
        const snowK = Math.max(0, Math.min(1, (h - snowline) / Math.max(1, (maxH - snowline) * 0.4))) * (1 - rockK * 0.7);
        snow = snowK;
        grass *= 1 - snowK;
        rock *= 1 - snowK * 0.5;
      }
      setSplatVertex(grid, x, z, [grass, rock, sand, snow]);
    }
  }
}

/** Generate a complete terrain grid from params (deterministic). */
export function generateTerrain(params: GenerateParams): TerrainGrid {
  const { width, depth, cellSize } = params;
  const grid = createGrid(width, depth, cellSize, params.originX ?? 0, params.originZ ?? 0);
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      const u = width > 1 ? x / (width - 1) : 0;
      const v = depth > 1 ? z / (depth - 1) : 0;
      setVertex(grid, x, z, presetHeight(params.preset, u, v, params.seed) * params.amplitude);
    }
  }
  const erosion = params.erosionIterations ?? 12;
  if (erosion > 0) thermalErosion(grid, erosion);
  if (params.waterLevel !== undefined) grid.waterLevel = params.waterLevel;
  computeSplat(grid, params.seed);
  return grid;
}

export interface TerrainDescriptionResult {
  params: GenerateParams;
  features: string[];
}

/**
 * Procedural natural-language terrain generation (M1 AI interface).
 * Keyword rules map descriptions to presets/params. This is an honest
 * procedural path; a real LLM planner arrives with M5 (needs credentials).
 */
export function terrainFromDescription(description: string, base: Partial<GenerateParams> = {}): TerrainDescriptionResult {
  const text = description.toLowerCase();
  const features: string[] = [];
  let preset: TerrainPreset = 'hills';
  let amplitude = 18;
  let waterLevel: number | undefined;
  const has = (...words: string[]) => words.some((w) => text.includes(w));
  if (has('雪山', 'snow', '高山', 'mountain', '山峰')) { preset = 'mountains'; amplitude = 42; features.push('mountains'); }
  else if (has('峡谷', 'canyon', 'gorge')) { preset = 'canyon'; amplitude = 26; features.push('canyon'); }
  else if (has('岛', 'island', '海岛')) { preset = 'island'; amplitude = 20; waterLevel = 2.2; features.push('island', 'sea'); }
  else if (has('山谷', 'valley', '谷地')) { preset = 'valley'; amplitude = 30; features.push('valley'); }
  else if (has('平原', 'plains', '草原', 'plain')) { preset = 'plains'; amplitude = 6; features.push('plains'); }
  else if (has('丘陵', 'hills', 'hill')) { preset = 'hills'; amplitude = 16; features.push('hills'); }
  if (has('森林', 'forest', '树林')) features.push('forest');
  if (has('河流', 'river', '河')) features.push('river');
  if (has('湖', 'lake')) { features.push('lake'); if (waterLevel === undefined) waterLevel = amplitude * 0.16; }
  if (has('海', 'sea', 'ocean', '海岸')) { features.push('sea'); if (waterLevel === undefined) waterLevel = amplitude * 0.14; }
  if (has('雪', 'snow')) features.push('snow');
  if (has('沙漠', 'desert')) features.push('desert');
  let seed = 1;
  for (let i = 0; i < description.length; i++) seed = (Math.imul(seed, 31) + description.charCodeAt(i)) | 0;
  return {
    params: {
      seed: base.seed ?? (seed >>> 0),
      preset,
      width: base.width ?? 129,
      depth: base.depth ?? 129,
      cellSize: base.cellSize ?? 2,
      amplitude: base.amplitude ?? amplitude,
      originX: base.originX ?? -128,
      originZ: base.originZ ?? -128,
      ...((base.waterLevel ?? waterLevel) !== undefined ? { waterLevel: (base.waterLevel ?? waterLevel) as number } : {}),
      erosionIterations: base.erosionIterations ?? 12,
    },
    features,
  };
}
