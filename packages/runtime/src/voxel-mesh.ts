// G6 voxel meshing (2.3.0 U2): face-culled chunk meshing with
// cross-chunk neighbor lookup, greedy quad merging, and a
// deterministic procedural texture atlas. Everything here is
// derived data: meshes and atlases are recomputed from the
// authoritative VoxelWorld (seed + edited records) and never
// written back (G6_PLAN §7). Pure functions of (world, chunk
// coordinate, atlas) — identical inputs produce byte-identical
// mesh arrays in Node and the browser, which the streaming
// tests exploit (streamed mesh vs non-streamed reference).
//
// Face rule: a block face is emitted iff the neighboring
// block (possibly in an adjacent chunk) does not hide it —
// neighbor air always shows the face; an opaque neighbor
// hides it; a same-type transparent neighbor hides it (glass
// volumes have no internal faces); any other transparent
// neighbor shows it. Greedy merging combines coplanar
// same-block unit faces into rectangles; UVs span the merged
// rectangle's atlas tile (stretch, not repeat — the atlas
// tiles are low-contrast noise, and repeat-within-tile would
// need a custom shader; recorded as a known visual tradeoff).
import {
  CHUNK_SIZE, chunkKey, getChunkBlocks, isValidWorldCoord, localIndex,
  sha256Hex, canonicalStringify, blockDefOf, VoxelError,
  type VoxelWorld, type VoxelWorldDatabase,
} from '@aether/engine-core';

export type VoxelFaceKind = 'top' | 'side' | 'bottom';

export interface VoxelFaceDir {
  name: string;
  dx: number;
  dy: number;
  dz: number;
  kind: VoxelFaceKind;
  /** Slice axis: 0=x, 1=y, 2=z. */
  axis: 0 | 1 | 2;
  /** Plane offset from the cell coordinate along the axis (0 or 1). */
  plane: 0 | 1;
  uAxis: 0 | 1 | 2;
  vAxis: 0 | 1 | 2;
  /** Corner order as (u,v) selector pairs: 0 = rect min, 1 = rect max. */
  corners: ReadonlyArray<readonly [0 | 1, 0 | 1]>;
}

/** The 6 face directions, +x,-x,+y,-y,+z,-z. Corner orders are CCW from outside. */
export const VOXEL_FACE_DIRS: readonly VoxelFaceDir[] = [
  { name: '+x', dx: 1, dy: 0, dz: 0, kind: 'side', axis: 0, plane: 1, uAxis: 2, vAxis: 1, corners: [[0, 0], [0, 1], [1, 1], [1, 0]] },
  { name: '-x', dx: -1, dy: 0, dz: 0, kind: 'side', axis: 0, plane: 0, uAxis: 2, vAxis: 1, corners: [[1, 0], [1, 1], [0, 1], [0, 0]] },
  { name: '+y', dx: 0, dy: 1, dz: 0, kind: 'top', axis: 1, plane: 1, uAxis: 0, vAxis: 2, corners: [[0, 1], [1, 1], [1, 0], [0, 0]] },
  { name: '-y', dx: 0, dy: -1, dz: 0, kind: 'bottom', axis: 1, plane: 0, uAxis: 0, vAxis: 2, corners: [[0, 0], [1, 0], [1, 1], [0, 1]] },
  { name: '+z', dx: 0, dy: 0, dz: 1, kind: 'side', axis: 2, plane: 1, uAxis: 0, vAxis: 1, corners: [[0, 0], [1, 0], [1, 1], [0, 1]] },
  { name: '-z', dx: 0, dy: 0, dz: -1, kind: 'side', axis: 2, plane: 0, uAxis: 0, vAxis: 1, corners: [[1, 0], [0, 0], [0, 1], [1, 1]] },
];

export interface VoxelQuad {
  /** Index into VOXEL_FACE_DIRS. */
  dir: number;
  /** Chunk-local cell coordinates of the quad's min-(u,v) cell. */
  x: number;
  y: number;
  z: number;
  /** Extents along the face's u/v axes (unit faces). */
  w: number;
  h: number;
  block: number;
}

export interface ChunkMeshStats {
  /** Emitted quads (after greedy merging). */
  quads: number;
  /** Unit faces covered by the quads (pre-merge face count). */
  unitFaces: number;
  vertices: number;
  triangles: number;
}

export interface ChunkMeshData {
  key: string;
  cx: number;
  cy: number;
  cz: number;
  /** Chunk-local positions (0..16), 3 per vertex. */
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
  quads: VoxelQuad[];
  stats: ChunkMeshStats;
}

/** Block lookup by world coordinate (meshing neighbor source). */
export type BlockSampler = (x: number, y: number, z: number) => number;

export interface VoxelMeshOptions {
  /** Greedy rectangle merging (default true); false emits unit quads. */
  greedy?: boolean;
}

// ---- Procedural atlas ------------------------------------------------------------------

export interface VoxelAtlasTile {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

export interface VoxelAtlas {
  width: number;
  height: number;
  tileSize: number;
  /** RGBA pixels, row-major; row 0 is v=0 (DataTexture flipY=false convention). */
  pixels: Uint8Array;
  /** Keyed `${blockId}:${kind}` for every non-air block. */
  tiles: Record<string, VoxelAtlasTile>;
  /** Change-detection hash over layout + pixels (renderer cache key). */
  hash: string;
}

export const VOXEL_TILE_SIZE = 16;
const FACE_KINDS: readonly VoxelFaceKind[] = ['top', 'side', 'bottom'];
const KIND_SHADE_PCT: Record<VoxelFaceKind, number> = { top: 108, side: 100, bottom: 82 };

function parseColor(color: string): [number, number, number] {
  const n = parseInt(color.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function tileNoise(blockId: number, kindIndex: number, px: number, py: number): number {
  let h = Math.imul(blockId + 1, 0x9e3779b1)
    ^ Math.imul(kindIndex + 1, 0x85ebca6b)
    ^ Math.imul(px + 1, 0xc2b2ae35)
    ^ Math.imul(py + 1, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h ^= h >>> 15;
  return (h >>> 0) % 25; // 0..24 -> brightness 88%..112%
}

function fnv1aHex(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Build the procedural atlas for a world database: one
 * 16x16 tile per (non-air block, face kind), laid out in
 * ascending block-id order (top, side, bottom per block).
 * Pixels are the block's color shaded per face kind with
 * deterministic per-pixel noise (integer math only), so the
 * same database yields the same atlas hash everywhere.
 */
export function buildVoxelAtlas(db: VoxelWorldDatabase): VoxelAtlas {
  const blocks = [...db.blocks].filter((b) => b.id !== 0).sort((a, b) => a.id - b.id);
  const tileCount = Math.max(1, blocks.length * FACE_KINDS.length);
  const cols = Math.max(1, Math.ceil(Math.sqrt(tileCount)));
  const rows = Math.ceil(tileCount / cols);
  const width = cols * VOXEL_TILE_SIZE;
  const height = rows * VOXEL_TILE_SIZE;
  const pixels = new Uint8Array(width * height * 4);
  const tiles: Record<string, VoxelAtlasTile> = {};
  let tileIndex = 0;
  for (const block of blocks) {
    const [r, g, b] = parseColor(block.color);
    for (const [kindIndex, kind] of FACE_KINDS.entries()) {
      const col = tileIndex % cols;
      const row = Math.floor(tileIndex / cols);
      tiles[`${block.id}:${kind}`] = {
        u0: (col * VOXEL_TILE_SIZE) / width,
        v0: (row * VOXEL_TILE_SIZE) / height,
        u1: ((col + 1) * VOXEL_TILE_SIZE) / width,
        v1: ((row + 1) * VOXEL_TILE_SIZE) / height,
      };
      const shade = KIND_SHADE_PCT[kind];
      for (let py = 0; py < VOXEL_TILE_SIZE; py++) {
        for (let px = 0; px < VOXEL_TILE_SIZE; px++) {
          const edge = px === 0 || py === 0 || px === VOXEL_TILE_SIZE - 1 || py === VOXEL_TILE_SIZE - 1;
          const pct = Math.floor((shade * (88 + tileNoise(block.id, kindIndex, px, py)) * (edge ? 92 : 100)) / 10000);
          const o = ((row * VOXEL_TILE_SIZE + py) * width + col * VOXEL_TILE_SIZE + px) * 4;
          pixels[o] = Math.min(255, Math.floor((r * pct) / 100));
          pixels[o + 1] = Math.min(255, Math.floor((g * pct) / 100));
          pixels[o + 2] = Math.min(255, Math.floor((b * pct) / 100));
          pixels[o + 3] = 255;
        }
      }
      tileIndex++;
    }
  }
  const hash = sha256Hex(`${canonicalStringify({ width, height, tileSize: VOXEL_TILE_SIZE, tiles })}|${fnv1aHex(pixels)}`);
  return { width, height, tileSize: VOXEL_TILE_SIZE, pixels, tiles, hash };
}

export function atlasTileFor(atlas: VoxelAtlas, blockId: number, kind: VoxelFaceKind): VoxelAtlasTile {
  const tile = atlas.tiles[`${blockId}:${kind}`];
  if (!tile) throw new VoxelError('VOX_BLOCK_NOT_IN_PALETTE', `no atlas tile for block ${blockId} (${kind})`);
  return tile;
}

// ---- Samplers ----------------------------------------------------------------------------

/**
 * Authoritative-world sampler with a per-call chunk cache:
 * neighbor chunks decode (or regenerate) once per sampler.
 * Coordinates outside the supported world range read as air
 * (the world edge is open). Throws VoxelError when a needed
 * edited record fails validation — meshing never guesses
 * over forged state.
 */
export function makeWorldSampler(world: VoxelWorld): BlockSampler {
  const cache = new Map<string, Uint16Array>();
  return (x, y, z) => {
    if (!isValidWorldCoord(x, y, z)) return 0;
    const cx = Math.floor(x / CHUNK_SIZE), cy = Math.floor(y / CHUNK_SIZE), cz = Math.floor(z / CHUNK_SIZE);
    const key = chunkKey(cx, cy, cz);
    let blocks = cache.get(key);
    if (!blocks) {
      const r = getChunkBlocks(world, cx, cy, cz);
      if (!r.ok) throw new VoxelError(r.code, r.message);
      blocks = r.value;
      cache.set(key, blocks);
    }
    return blocks[localIndex(x - cx * CHUNK_SIZE, y - cy * CHUNK_SIZE, z - cz * CHUNK_SIZE)]!;
  };
}

// ---- Meshing -----------------------------------------------------------------------------

function isOpaque(db: VoxelWorldDatabase, blockId: number): boolean {
  if (blockId === 0) return false;
  const def = blockDefOf(db, blockId);
  return !!def && def.transparent !== true;
}

function faceVisible(db: VoxelWorldDatabase, block: number, neighbor: number): boolean {
  if (neighbor === 0) return true;
  if (isOpaque(db, neighbor)) return false;
  if (neighbor === block) return false;
  return true;
}

function cellFromSlice(dir: VoxelFaceDir, slice: number, u: number, v: number): [number, number, number] {
  const c: [number, number, number] = [0, 0, 0];
  c[dir.axis] = slice;
  c[dir.uAxis] = u;
  c[dir.vAxis] = v;
  return c;
}

/**
 * Mesh one chunk from its decoded blocks. `neighborAt` is
 * consulted only for cells outside the chunk (cross-border
 * culling); in-chunk neighbors read `blocks` directly.
 * Positions are chunk-local; the renderer offsets by the
 * chunk origin. The mesh is derived data — building it
 * never mutates the world.
 */
export function meshChunkBlocks(
  blocks: Uint16Array,
  cx: number, cy: number, cz: number,
  neighborAt: BlockSampler,
  db: VoxelWorldDatabase,
  atlas: VoxelAtlas,
  options: VoxelMeshOptions = {},
): ChunkMeshData {
  const greedy = options.greedy !== false;
  const ox = cx * CHUNK_SIZE, oy = cy * CHUNK_SIZE, oz = cz * CHUNK_SIZE;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const quads: VoxelQuad[] = [];
  let unitFaces = 0;

  const blockAtLocal = (lx: number, ly: number, lz: number): number => {
    if (lx >= 0 && lx < CHUNK_SIZE && ly >= 0 && ly < CHUNK_SIZE && lz >= 0 && lz < CHUNK_SIZE) {
      return blocks[localIndex(lx, ly, lz)]!;
    }
    return neighborAt(ox + lx, oy + ly, oz + lz);
  };

  const emitQuad = (dir: VoxelFaceDir, dirIndex: number, slice: number, u0: number, v0: number, w: number, h: number, block: number): void => {
    const [qx, qy, qz] = cellFromSlice(dir, slice, u0, v0);
    quads.push({ dir: dirIndex, x: qx, y: qy, z: qz, w, h, block });
    unitFaces += w * h;
    const tile = atlasTileFor(atlas, block, dir.kind);
    const base = positions.length / 3;
    for (const [cu, cv] of dir.corners) {
      const p: [number, number, number] = [0, 0, 0];
      p[dir.axis] = slice + dir.plane;
      p[dir.uAxis] = cu === 0 ? u0 : u0 + w;
      p[dir.vAxis] = cv === 0 ? v0 : v0 + h;
      positions.push(p[0], p[1], p[2]);
      normals.push(dir.dx, dir.dy, dir.dz);
      uvs.push(
        tile.u0 + cu * (tile.u1 - tile.u0),
        tile.v0 + cv * (tile.v1 - tile.v0),
      );
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  for (const [dirIndex, dir] of VOXEL_FACE_DIRS.entries()) {
    for (let slice = 0; slice < CHUNK_SIZE; slice++) {
      // Mask of visible faces on this slice: block id or 0.
      const mask = new Int32Array(CHUNK_SIZE * CHUNK_SIZE);
      for (let v = 0; v < CHUNK_SIZE; v++) {
        for (let u = 0; u < CHUNK_SIZE; u++) {
          const [lx, ly, lz] = cellFromSlice(dir, slice, u, v);
          const block = blocks[localIndex(lx, ly, lz)]!;
          if (block === 0) continue;
          const neighbor = blockAtLocal(lx + dir.dx, ly + dir.dy, lz + dir.dz);
          if (faceVisible(db, block, neighbor)) mask[v * CHUNK_SIZE + u] = block;
        }
      }
      if (!greedy) {
        for (let v = 0; v < CHUNK_SIZE; v++) {
          for (let u = 0; u < CHUNK_SIZE; u++) {
            const block = mask[v * CHUNK_SIZE + u]!;
            if (block !== 0) emitQuad(dir, dirIndex, slice, u, v, 1, 1, block);
          }
        }
        continue;
      }
      const visited = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
      for (let v = 0; v < CHUNK_SIZE; v++) {
        for (let u = 0; u < CHUNK_SIZE; u++) {
          const block = mask[v * CHUNK_SIZE + u]!;
          if (block === 0 || visited[v * CHUNK_SIZE + u]) continue;
          let w = 1;
          while (u + w < CHUNK_SIZE && mask[v * CHUNK_SIZE + u + w] === block && !visited[v * CHUNK_SIZE + u + w]) w++;
          let h = 1;
          outer: while (v + h < CHUNK_SIZE) {
            for (let du = 0; du < w; du++) {
              if (mask[(v + h) * CHUNK_SIZE + u + du] !== block || visited[(v + h) * CHUNK_SIZE + u + du]) break outer;
            }
            h++;
          }
          for (let dv = 0; dv < h; dv++) {
            for (let du = 0; du < w; du++) visited[(v + dv) * CHUNK_SIZE + u + du] = 1;
          }
          emitQuad(dir, dirIndex, slice, u, v, w, h, block);
        }
      }
    }
  }

  return {
    key: chunkKey(cx, cy, cz),
    cx, cy, cz,
    positions, normals, uvs, indices, quads,
    stats: {
      quads: quads.length,
      unitFaces,
      vertices: positions.length / 3,
      triangles: indices.length / 3,
    },
  };
}

/**
 * Mesh chunk (cx, cy, cz) of a world: decodes the chunk and
 * its border neighbors from authoritative state (edited
 * records or seed regeneration). Derived data only.
 */
export function buildChunkMesh(
  world: VoxelWorld, cx: number, cy: number, cz: number,
  atlas: VoxelAtlas, options: VoxelMeshOptions = {},
): ChunkMeshData {
  if (!world.database) throw new VoxelError('VOX_NOT_INITIALIZED', 'voxel world has no database; set one before meshing');
  const blocksR = getChunkBlocks(world, cx, cy, cz);
  if (!blocksR.ok) throw new VoxelError(blocksR.code, blocksR.message);
  return meshChunkBlocks(blocksR.value, cx, cy, cz, makeWorldSampler(world), world.database, atlas, options);
}

/** Canonical mesh hash over geometry arrays (streamed vs reference comparison). */
export function meshHash(mesh: ChunkMeshData): string {
  return sha256Hex(canonicalStringify({
    positions: mesh.positions, normals: mesh.normals, uvs: mesh.uvs, indices: mesh.indices,
  }));
}

/**
 * Expand a mesh's quads to sorted unit-face keys in world
 * coordinates (`dirName,x,y,z,block`). Two meshes cover the
 * same surface iff their unit-face sets are equal, regardless
 * of greedy merging — the border-seamlessness comparison.
 */
export function expandUnitFaces(mesh: ChunkMeshData): string[] {
  const out: string[] = [];
  const ox = mesh.cx * CHUNK_SIZE, oy = mesh.cy * CHUNK_SIZE, oz = mesh.cz * CHUNK_SIZE;
  for (const q of mesh.quads) {
    const dir = VOXEL_FACE_DIRS[q.dir]!;
    for (let dv = 0; dv < q.h; dv++) {
      for (let du = 0; du < q.w; du++) {
        const c: [number, number, number] = [q.x, q.y, q.z];
        c[dir.uAxis] += du;
        c[dir.vAxis] += dv;
        out.push(`${dir.name},${ox + c[0]},${oy + c[1]},${oz + c[2]},${q.block}`);
      }
    }
  }
  return out.sort();
}
