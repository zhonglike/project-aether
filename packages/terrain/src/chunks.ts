// Terrain chunk geometry (M1): chunked meshes with distance LOD and skirts.
// Pure data builders — the renderer turns these into GPU buffers.
import type { TerrainGrid } from '@aether/engine-core';
import { getVertex, getSplat, sampleNormal, vertexToWorld } from '@aether/engine-core';

export interface ChunkGeometry {
  chunkX: number;
  chunkZ: number;
  lod: number;            // 0 = full detail
  stride: number;
  positions: Float32Array; // xyz per vertex (world space)
  normals: Float32Array;
  uvs: Float32Array;
  splat: Float32Array;     // 4 weights per vertex
  indices: Uint32Array;
  vertexCount: number;
  triangleCount: number;
}

export const CHUNK_CELLS = 32;

export function chunkCount(grid: TerrainGrid): { cx: number; cz: number } {
  return {
    cx: Math.ceil((grid.width - 1) / CHUNK_CELLS),
    cz: Math.ceil((grid.depth - 1) / CHUNK_CELLS),
  };
}

/** LOD from camera distance: 0 full, then stride doubles per level. */
export function lodForDistance(distance: number, cellSize: number): number {
  const base = 60 * cellSize;
  if (distance < base) return 0;
  if (distance < base * 2.2) return 1;
  if (distance < base * 4.5) return 2;
  return 3;
}

export function strideForLod(lod: number): number {
  return 1 << Math.min(3, Math.max(0, lod));
}

/**
 * Build one chunk's geometry. Chunk covers CHUNK_CELLS x CHUNK_CELLS cells
 * starting at vertex (chunkX*32, chunkZ*32); border vertices are shared with
 * neighbors (sampled from the grid, so seams match heights exactly). A skirt
 * of dropped edge vertices hides LOD cracks between chunks.
 */
export function buildChunkGeometry(grid: TerrainGrid, chunkX: number, chunkZ: number, lod = 0): ChunkGeometry {
  const stride = strideForLod(lod);
  const xStart = chunkX * CHUNK_CELLS;
  const zStart = chunkZ * CHUNK_CELLS;
  const xEnd = Math.min(grid.width - 1, xStart + CHUNK_CELLS);
  const zEnd = Math.min(grid.depth - 1, zStart + CHUNK_CELLS);
  const cols = Math.floor((xEnd - xStart) / stride) + 1;
  const rows = Math.floor((zEnd - zStart) / stride) + 1;
  const skirtDepth = grid.cellSize * stride * 1.5;

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const splat: number[] = [];
  const indices: number[] = [];

  const pushVertex = (vx: number, vz: number, drop = 0): number => {
    const w = vertexToWorld(grid, vx, vz);
    const h = getVertex(grid, vx, vz);
    positions.push(w.x, h - drop, w.z);
    const n = sampleNormal(grid, w.x, w.z);
    normals.push(n.x, n.y, n.z);
    uvs.push(vx / Math.max(1, grid.width - 1), vz / Math.max(1, grid.depth - 1));
    const s = getSplat(grid, Math.round(vx), Math.round(vz));
    splat.push(s[0], s[1], s[2], s[3]);
    return positions.length / 3 - 1;
  };

  const gridIdx: number[][] = [];
  for (let r = 0; r < rows; r++) {
    gridIdx.push([]);
    for (let c = 0; c < cols; c++) {
      const vx = Math.min(xEnd, xStart + c * stride);
      const vz = Math.min(zEnd, zStart + r * stride);
      gridIdx[r]!.push(pushVertex(vx, vz));
    }
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = gridIdx[r]![c]!, b = gridIdx[r]![c + 1]!, d = gridIdx[r + 1]![c]!, e = gridIdx[r + 1]![c + 1]!;
      indices.push(a, d, b, b, d, e);
    }
  }
  // Skirts: duplicate border vertices dropped by skirtDepth, stitch quads.
  const skirtEdge = (verts: { vx: number; vz: number; idx: number }[]) => {
    const dropped = verts.map((v) => pushVertex(v.vx, v.vz, skirtDepth));
    for (let i = 0; i < verts.length - 1; i++) {
      indices.push(verts[i]!.idx, dropped[i]!, verts[i + 1]!.idx, verts[i + 1]!.idx, dropped[i]!, dropped[i + 1]!);
    }
  };
  const top: { vx: number; vz: number; idx: number }[] = [];
  const bottom: { vx: number; vz: number; idx: number }[] = [];
  const left: { vx: number; vz: number; idx: number }[] = [];
  const right: { vx: number; vz: number; idx: number }[] = [];
  for (let c = 0; c < cols; c++) {
    top.push({ vx: Math.min(xEnd, xStart + c * stride), vz: zStart, idx: gridIdx[0]![c]! });
    bottom.push({ vx: Math.min(xEnd, xStart + c * stride), vz: zEnd, idx: gridIdx[rows - 1]![c]! });
  }
  for (let r = 0; r < rows; r++) {
    left.push({ vx: xStart, vz: Math.min(zEnd, zStart + r * stride), idx: gridIdx[r]![0]! });
    right.push({ vx: xEnd, vz: Math.min(zEnd, zStart + r * stride), idx: gridIdx[r]![cols - 1]! });
  }
  skirtEdge(top); skirtEdge(bottom); skirtEdge(left); skirtEdge(right);

  return {
    chunkX, chunkZ, lod, stride,
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    splat: new Float32Array(splat),
    indices: new Uint32Array(indices),
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  };
}

/** Build all chunks at per-chunk LODs chosen by camera position. */
export function buildAllChunks(grid: TerrainGrid, camera: { x: number; z: number }): ChunkGeometry[] {
  const { cx, cz } = chunkCount(grid);
  const out: ChunkGeometry[] = [];
  for (let z = 0; z < cz; z++) {
    for (let x = 0; x < cx; x++) {
      const center = vertexToWorld(grid, x * CHUNK_CELLS + CHUNK_CELLS / 2, z * CHUNK_CELLS + CHUNK_CELLS / 2);
      const dist = Math.hypot(center.x - camera.x, center.z - camera.z);
      out.push(buildChunkGeometry(grid, x, z, lodForDistance(dist, grid.cellSize)));
    }
  }
  return out;
}
