// Terrain heightfield model (M1). Pure functions over plain-JSON grid data.
//
// Storage: heights are tiled (tileSize x tileSize vertices per tile, keyed
// "tx,tz") so WAL deltas stay granular — a brush stroke only rewrites the
// tiles it touched. Vertex (x,z) is in vertex space; world position is
// origin + vertex * cellSize. Heights are meters.
import type { TerrainData, TerrainGrid } from './scene.js';

export const DEFAULT_TILE_SIZE = 32;

export function tileKey(tx: number, tz: number): string { return `${tx},${tz}`; }

export function tileDims(grid: TerrainGrid, tx: number, tz: number): { w: number; d: number } {
  return {
    w: Math.min(grid.tileSize, grid.width - tx * grid.tileSize),
    d: Math.min(grid.tileSize, grid.depth - tz * grid.tileSize),
  };
}

export function createGrid(width: number, depth: number, cellSize: number, originX = 0, originZ = 0, fill = 0): TerrainGrid {
  const grid: TerrainGrid = {
    width, depth, cellSize, originX, originZ,
    tileSize: DEFAULT_TILE_SIZE,
    tiles: {},
  };
  const txCount = Math.ceil(width / grid.tileSize);
  const tzCount = Math.ceil(depth / grid.tileSize);
  for (let tz = 0; tz < tzCount; tz++) {
    for (let tx = 0; tx < txCount; tx++) {
      const { w, d } = tileDims(grid, tx, tz);
      grid.tiles[tileKey(tx, tz)] = new Array(w * d).fill(fill);
    }
  }
  return grid;
}

export function getVertex(grid: TerrainGrid, x: number, z: number): number {
  const cx = Math.max(0, Math.min(grid.width - 1, Math.round(x)));
  const cz = Math.max(0, Math.min(grid.depth - 1, Math.round(z)));
  const tx = Math.floor(cx / grid.tileSize), tz = Math.floor(cz / grid.tileSize);
  const tile = grid.tiles[tileKey(tx, tz)];
  if (!tile) return 0;
  const { w } = tileDims(grid, tx, tz);
  return tile[(cz - tz * grid.tileSize) * w + (cx - tx * grid.tileSize)] ?? 0;
}

export function setVertex(grid: TerrainGrid, x: number, z: number, h: number): void {
  if (x < 0 || z < 0 || x >= grid.width || z >= grid.depth) return;
  const tx = Math.floor(x / grid.tileSize), tz = Math.floor(z / grid.tileSize);
  const tile = grid.tiles[tileKey(tx, tz)];
  if (!tile) return;
  const { w } = tileDims(grid, tx, tz);
  tile[(z - tz * grid.tileSize) * w + (x - tx * grid.tileSize)] = h;
}

/** World -> vertex-space coordinates (float). */
export function worldToVertex(grid: TerrainGrid, wx: number, wz: number): { x: number; z: number } {
  return { x: (wx - grid.originX) / grid.cellSize, z: (wz - grid.originZ) / grid.cellSize };
}

export function vertexToWorld(grid: TerrainGrid, vx: number, vz: number): { x: number; z: number } {
  return { x: grid.originX + vx * grid.cellSize, z: grid.originZ + vz * grid.cellSize };
}

/** Bilinear height sample at world coordinates. Outside the grid: edge-clamped. */
export function sampleHeight(grid: TerrainGrid, wx: number, wz: number): number {
  const { x, z } = worldToVertex(grid, wx, wz);
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const fx = x - x0, fz = z - z0;
  const h00 = getVertex(grid, x0, z0), h10 = getVertex(grid, x0 + 1, z0);
  const h01 = getVertex(grid, x0, z0 + 1), h11 = getVertex(grid, x0 + 1, z0 + 1);
  return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}

/** Surface normal at world coordinates (unit vector, y-up). */
export function sampleNormal(grid: TerrainGrid, wx: number, wz: number): { x: number; y: number; z: number } {
  const e = grid.cellSize;
  const hl = sampleHeight(grid, wx - e, wz), hr = sampleHeight(grid, wx + e, wz);
  const hd = sampleHeight(grid, wx, wz - e), hu = sampleHeight(grid, wx, wz + e);
  const nx = hl - hr, nz = hd - hu, ny = 2 * e;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

/** Slope in radians from horizontal (0 = flat). */
export function sampleSlope(grid: TerrainGrid, wx: number, wz: number): number {
  const n = sampleNormal(grid, wx, wz);
  return Math.acos(Math.max(-1, Math.min(1, n.y)));
}

export type BrushMode = 'raise' | 'lower' | 'smooth' | 'flatten' | 'cut';

export interface BrushParams {
  mode: BrushMode;
  cx: number; cz: number;      // world center
  radius: number;              // meters
  strength: number;            // meters per application (raise/lower/cut) or 0..1 blend (smooth/flatten)
  targetHeight?: number;       // flatten target (defaults to center height)
}

/** Apply a sculpting brush in place. Returns the affected vertex-space rect. */
export function applyBrush(grid: TerrainGrid, brush: BrushParams): { x0: number; z0: number; x1: number; z1: number } {
  const c = worldToVertex(grid, brush.cx, brush.cz);
  const rV = Math.max(0.5, brush.radius / grid.cellSize);
  const x0 = Math.max(0, Math.floor(c.x - rV)), x1 = Math.min(grid.width - 1, Math.ceil(c.x + rV));
  const z0 = Math.max(0, Math.floor(c.z - rV)), z1 = Math.min(grid.depth - 1, Math.ceil(c.z + rV));
  const target = brush.targetHeight ?? sampleHeight(grid, brush.cx, brush.cz);
  // Snapshot for smooth (reads neighbors).
  const snap: number[] = [];
  if (brush.mode === 'smooth') {
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) snap.push(getVertex(grid, x, z));
  }
  const sw = x1 - x0 + 1;
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const dist = Math.hypot(x - c.x, z - c.z) / rV;
      if (dist > 1) continue;
      const falloff = 0.5 + 0.5 * Math.cos(Math.PI * dist); // smooth 1 -> 0
      const h = getVertex(grid, x, z);
      let nh = h;
      switch (brush.mode) {
        case 'raise': nh = h + brush.strength * falloff; break;
        case 'lower': nh = h - brush.strength * falloff; break;
        case 'cut': nh = Math.min(h, target) + (h - Math.min(h, target)) * (1 - falloff * Math.min(1, brush.strength)); break;
        case 'flatten': nh = h + (target - h) * falloff * Math.min(1, brush.strength); break;
        case 'smooth': {
          let sum = 0, n = 0;
          for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
            const sx = x + dx - x0, sz = z + dz - z0;
            if (sx >= 0 && sz >= 0 && sx < sw && sz < (z1 - z0 + 1)) { sum += snap[sz * sw + sx]!; n++; }
          }
          const avg = n > 0 ? sum / n : h;
          nh = h + (avg - h) * falloff * Math.min(1, brush.strength);
          break;
        }
      }
      setVertex(grid, x, z, nh);
    }
  }
  return { x0, z0, x1, z1 };
}

// ---- Splat (4-layer material weights) --------------------------------------
// Layer order: 0 grass, 1 rock, 2 sand, 3 snow. Weights per vertex sum to 1.

export function getSplat(grid: TerrainGrid, x: number, z: number): [number, number, number, number] {
  const tile = grid.splatTiles?.[tileKey(Math.floor(x / grid.tileSize), Math.floor(z / grid.tileSize))];
  if (!tile) return [1, 0, 0, 0];
  const { w } = tileDims(grid, Math.floor(x / grid.tileSize), Math.floor(z / grid.tileSize));
  const i = ((z % grid.tileSize) * w + (x % grid.tileSize)) * 4;
  return [tile[i] ?? 1, tile[i + 1] ?? 0, tile[i + 2] ?? 0, tile[i + 3] ?? 0];
}

export function ensureSplatTiles(grid: TerrainGrid): void {
  if (grid.splatTiles) return;
  grid.splatTiles = {};
  const txCount = Math.ceil(grid.width / grid.tileSize);
  const tzCount = Math.ceil(grid.depth / grid.tileSize);
  for (let tz = 0; tz < tzCount; tz++) {
    for (let tx = 0; tx < txCount; tx++) {
      const { w, d } = tileDims(grid, tx, tz);
      const arr = new Array(w * d * 4).fill(0);
      for (let i = 0; i < w * d; i++) arr[i * 4] = 1;
      grid.splatTiles[tileKey(tx, tz)] = arr;
    }
  }
}

export function setSplatVertex(grid: TerrainGrid, x: number, z: number, weights: [number, number, number, number]): void {
  ensureSplatTiles(grid);
  if (x < 0 || z < 0 || x >= grid.width || z >= grid.depth) return;
  const tx = Math.floor(x / grid.tileSize), tz = Math.floor(z / grid.tileSize);
  const tile = grid.splatTiles![tileKey(tx, tz)]!;
  const { w } = tileDims(grid, tx, tz);
  const i = ((z - tz * grid.tileSize) * w + (x - tx * grid.tileSize)) * 4;
  const sum = weights[0] + weights[1] + weights[2] + weights[3] || 1;
  tile[i] = weights[0] / sum; tile[i + 1] = weights[1] / sum; tile[i + 2] = weights[2] / sum; tile[i + 3] = weights[3] / sum;
}

/** Paint splat layer weights with a brush (world coords). */
export function paintSplat(grid: TerrainGrid, layer: number, cx: number, cz: number, radius: number, strength: number): void {
  ensureSplatTiles(grid);
  const c = worldToVertex(grid, cx, cz);
  const rV = Math.max(0.5, radius / grid.cellSize);
  const x0 = Math.max(0, Math.floor(c.x - rV)), x1 = Math.min(grid.width - 1, Math.ceil(c.x + rV));
  const z0 = Math.max(0, Math.floor(c.z - rV)), z1 = Math.min(grid.depth - 1, Math.ceil(c.z + rV));
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const dist = Math.hypot(x - c.x, z - c.z) / rV;
      if (dist > 1) continue;
      const falloff = (0.5 + 0.5 * Math.cos(Math.PI * dist)) * Math.min(1, strength);
      const cur = getSplat(grid, x, z);
      const next: [number, number, number, number] = [
        cur[0] * (1 - falloff), cur[1] * (1 - falloff), cur[2] * (1 - falloff), cur[3] * (1 - falloff),
      ];
      next[layer] = (next[layer] ?? 0) + falloff;
      setSplatVertex(grid, x, z, next);
    }
  }
}

// ---- Path operations (M3 primitives) ----------------------------------------

export interface PathPoint { x: number; z: number }

function distToSegment(px: number, pz: number, a: PathPoint, b: PathPoint): number {
  const dx = b.x - a.x, dz = b.z - a.z;
  const lenSq = dx * dx + dz * dz || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / lenSq));
  return Math.hypot(px - (a.x + dx * t), pz - (a.z + dz * t));
}

function pathBounds(grid: TerrainGrid, points: PathPoint[], margin: number): { x0: number; z0: number; x1: number; z1: number } {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const p of points) {
    const v = worldToVertex(grid, p.x, p.z);
    minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
    minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z);
  }
  const m = margin / grid.cellSize;
  return {
    x0: Math.max(0, Math.floor(minX - m)), x1: Math.min(grid.width - 1, Math.ceil(maxX + m)),
    z0: Math.max(0, Math.floor(minZ - m)), z1: Math.min(grid.depth - 1, Math.ceil(maxZ + m)),
  };
}

/** Carve a channel along a polyline (rivers): depth at center, smooth banks. */
export function carveChannel(grid: TerrainGrid, points: PathPoint[], width: number, depth: number): void {
  if (points.length < 2) return;
  const b = pathBounds(grid, points, width * 1.6);
  for (let z = b.z0; z <= b.z1; z++) {
    for (let x = b.x0; x <= b.x1; x++) {
      const w = vertexToWorld(grid, x, z);
      let d = Infinity;
      for (let i = 0; i < points.length - 1; i++) d = Math.min(d, distToSegment(w.x, w.z, points[i]!, points[i + 1]!));
      if (d > width * 1.6) continue;
      const t = Math.max(0, 1 - d / (width * 1.6));
      const profile = t * t * (3 - 2 * t);
      setVertex(grid, x, z, getVertex(grid, x, z) - depth * profile);
    }
  }
}

/** Flatten terrain along a polyline toward the path's smoothed height profile (roads). */
export function flattenPath(grid: TerrainGrid, points: PathPoint[], width: number, blend = 1): void {
  if (points.length < 2) return;
  // Height profile: sample along path, then smooth (roads should not jump).
  const profile: number[] = points.map((p) => sampleHeight(grid, p.x, p.z));
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 1; i < profile.length - 1; i++) {
      profile[i] = (profile[i - 1]! + profile[i]! * 2 + profile[i + 1]!) / 4;
    }
  }
  const b = pathBounds(grid, points, width * 1.8);
  for (let z = b.z0; z <= b.z1; z++) {
    for (let x = b.x0; x <= b.x1; x++) {
      const w = vertexToWorld(grid, x, z);
      let bestD = Infinity, bestH = 0;
      for (let i = 0; i < points.length - 1; i++) {
        const a = points[i]!, c = points[i + 1]!;
        const dx = c.x - a.x, dz = c.z - a.z;
        const lenSq = dx * dx + dz * dz || 1e-9;
        const t = Math.max(0, Math.min(1, ((w.x - a.x) * dx + (w.z - a.z) * dz) / lenSq));
        const d = Math.hypot(w.x - (a.x + dx * t), w.z - (a.z + dz * t));
        if (d < bestD) { bestD = d; bestH = profile[i]! * (1 - t) + profile[i + 1]! * t; }
      }
      if (bestD > width * 1.8) continue;
      const t = Math.max(0, 1 - bestD / (width * 1.8));
      const k = t * t * (3 - 2 * t) * Math.min(1, blend);
      const h = getVertex(grid, x, z);
      setVertex(grid, x, z, h + (bestH - h) * k);
    }
  }
}

/** Flatten a circular basin to a target height (lakes, building pads). */
export function flattenBasin(grid: TerrainGrid, cx: number, cz: number, radius: number, targetHeight: number, blend = 1): void {
  applyBrush(grid, { mode: 'flatten', cx, cz, radius, strength: blend, targetHeight });
}

/** Terrain height from scene data: grid bilinear when present, else legacy sparse. */
export function terrainHeightAt(terrain: TerrainData, wx: number, wz: number): number {
  if (terrain.grid) return sampleHeight(terrain.grid, wx, wz);
  return terrain.heights[`${Math.floor(wx)},${Math.floor(wz)}`] ?? 0;
}

/** World-space bounds rect of the whole grid (for footprints). */
export function gridWorldRect(grid: TerrainGrid): { x0: number; z0: number; x1: number; z1: number } {
  return {
    x0: grid.originX, z0: grid.originZ,
    x1: grid.originX + (grid.width - 1) * grid.cellSize,
    z1: grid.originZ + (grid.depth - 1) * grid.cellSize,
  };
}

/** Flatten grid heights to a row-major array (mesh building, export). */
export function gridToArray(grid: TerrainGrid): number[] {
  const out = new Array(grid.width * grid.depth);
  for (let z = 0; z < grid.depth; z++) {
    for (let x = 0; x < grid.width; x++) out[z * grid.width + x] = getVertex(grid, x, z);
  }
  return out;
}

export function gridFromArray(width: number, depth: number, cellSize: number, originX: number, originZ: number, heights: number[]): TerrainGrid {
  const grid = createGrid(width, depth, cellSize, originX, originZ);
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) setVertex(grid, x, z, heights[z * width + x] ?? 0);
  }
  return grid;
}
