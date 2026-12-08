// G6 voxel meshing tests (U2): face culling (incl. cross-
// chunk borders and transparent rules), greedy merging vs
// unit-face reference, winding/normal agreement, atlas
// determinism, and streamed-vs-reference mesh equality at
// the pure-function level.
import { describe, expect, it } from 'vitest';
import {
  CHUNK_VOLUME, createVoxelWorld, setBlockInWorld, localIndex, getChunkBlocks,
  type VoxelWorld, type VoxelWorldDatabase,
} from '@aether/engine-core';
import {
  buildVoxelAtlas, buildChunkMesh, meshChunkBlocks, makeWorldSampler,
  meshHash, expandUnitFaces, atlasTileFor, VOXEL_FACE_DIRS,
  type ChunkMeshData,
} from '../src/voxel-mesh.js';

const BLOCKS = [
  { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
  { id: 1, name: 'grass', solid: true, color: '#5fae3f' },
  { id: 2, name: 'dirt', solid: true, color: '#8a5a33' },
  { id: 3, name: 'stone', solid: true, color: '#7d7d7d' },
  { id: 4, name: 'sand', solid: true, color: '#e3d18b' },
  { id: 5, name: 'water', solid: false, transparent: true, color: '#3366cc' },
  { id: 7, name: 'ore', solid: true, color: '#c9a227' },
  { id: 8, name: 'wood', solid: true, color: '#7a4a21' },
  { id: 10, name: 'glass', solid: true, transparent: true, color: '#cfe8ef' },
];

const DB: VoxelWorldDatabase = {
  seed: 7, generatorVersion: 1, baseHeight: 10, amplitude: 0, seaLevel: 5, biomeScale: 8,
  blocks: BLOCKS,
};

const atlas = buildVoxelAtlas(DB);

function worldWith(edits: Array<[number, number, number, number]>): VoxelWorld {
  const r = createVoxelWorld(DB);
  if (!r.ok) throw new Error(r.message);
  let world = r.value;
  for (const [x, y, z, block] of edits) {
    const s = setBlockInWorld(world, x, y, z, block);
    if (!s.ok) throw new Error(s.message);
    world = s.value.world;
  }
  return world;
}

function blocksWith(cells: Array<[number, number, number, number]>): Uint16Array {
  const blocks = new Uint16Array(CHUNK_VOLUME);
  for (const [x, y, z, id] of cells) blocks[localIndex(x, y, z)] = id;
  return blocks;
}

const airSampler = (): number => 0;

function expectWindingMatchesNormals(mesh: ChunkMeshData): void {
  for (let q = 0; q < mesh.stats.quads; q++) {
    const base = q * 4;
    const a = mesh.positions.slice(base * 3, base * 3 + 3);
    const b = mesh.positions.slice((base + 1) * 3, (base + 1) * 3 + 3);
    const c = mesh.positions.slice((base + 2) * 3, (base + 2) * 3 + 3);
    const ab = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const ac = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    const cross = [
      ab[1]! * ac[2]! - ab[2]! * ac[1]!,
      ab[2]! * ac[0]! - ab[0]! * ac[2]!,
      ab[0]! * ac[1]! - ab[1]! * ac[0]!,
    ];
    const n = mesh.normals.slice(base * 3, base * 3 + 3);
    const sign = (v: number): number => (v === 0 ? 0 : Math.sign(v));
    expect(sign(cross[0]!)).toBe(sign(n[0]!));
    expect(sign(cross[1]!)).toBe(sign(n[1]!));
    expect(sign(cross[2]!)).toBe(sign(n[2]!));
    expect(Math.abs(cross[0]!) + Math.abs(cross[1]!) + Math.abs(cross[2]!)).toBeGreaterThan(0);
  }
}

describe('voxel meshing (U2)', () => {
  it('single block in air emits 6 unit faces; two adjacent blocks share-culled to 10', () => {
    const single = meshChunkBlocks(blocksWith([[8, 8, 8, 3]]), 0, 0, 0, airSampler, DB, atlas, { greedy: false });
    expect(single.stats.unitFaces).toBe(6);
    expect(single.stats.quads).toBe(6);
    expect(single.stats.vertices).toBe(24);
    expect(single.stats.triangles).toBe(12);
    expectWindingMatchesNormals(single);

    const pair = meshChunkBlocks(blocksWith([[8, 8, 8, 3], [9, 8, 8, 3]]), 0, 0, 0, airSampler, DB, atlas, { greedy: false });
    expect(pair.stats.unitFaces).toBe(10);
  });

  it('transparent rules: glass-glass internal faces culled; stone face shows through glass', () => {
    const glassPair = meshChunkBlocks(blocksWith([[8, 8, 8, 10], [9, 8, 8, 10]]), 0, 0, 0, airSampler, DB, atlas, { greedy: false });
    expect(glassPair.stats.unitFaces).toBe(10);

    const stoneGlass = meshChunkBlocks(blocksWith([[8, 8, 8, 3], [9, 8, 8, 10]]), 0, 0, 0, airSampler, DB, atlas, { greedy: false });
    // Stone: 6 faces (incl. toward glass). Glass: 5 (toward stone culled).
    expect(stoneGlass.stats.unitFaces).toBe(11);
    const faces = expandUnitFaces(stoneGlass);
    expect(faces).toContain('+x,8,8,8,3');
    expect(faces).not.toContain('-x,9,8,8,10');
  });

  it('full chunk: air neighbors give 6 merged planes; opaque neighbors give an empty mesh', () => {
    const full = new Uint16Array(CHUNK_VOLUME).fill(3);
    const open = meshChunkBlocks(full, 0, 0, 0, airSampler, DB, atlas);
    expect(open.stats.unitFaces).toBe(6 * 256);
    expect(open.stats.quads).toBe(6);
    expectWindingMatchesNormals(open);

    const buried = meshChunkBlocks(full, 0, 0, 0, () => 3, DB, atlas);
    expect(buried.stats.unitFaces).toBe(0);
    expect(buried.positions).toEqual([]);
  });

  it('greedy merging preserves the unit-face surface exactly (flat terrain chunk)', () => {
    const world = worldWith([]);
    const greedyMesh = buildChunkMesh(world, 0, 0, 0, atlas, { greedy: true });
    const unitMesh = buildChunkMesh(world, 0, 0, 0, atlas, { greedy: false });
    expect(greedyMesh.stats.unitFaces).toBe(unitMesh.stats.unitFaces);
    expect(greedyMesh.stats.quads).toBeLessThan(unitMesh.stats.quads);
    expect(expandUnitFaces(greedyMesh)).toEqual(expandUnitFaces(unitMesh));
    expectWindingMatchesNormals(greedyMesh);
    // Flat surface: the top plane is one 16x16 grass quad.
    const topQuad = greedyMesh.quads.find((q) => VOXEL_FACE_DIRS[q.dir]!.name === '+y' && q.block === 1);
    expect(topQuad).toMatchObject({ w: 16, h: 16 });
  });

  it('UVs stay inside the block tile; positions stay inside the chunk', () => {
    const world = worldWith([[0, 11, 0, 8], [3, 12, 5, 10]]);
    const mesh = buildChunkMesh(world, 0, 0, 0, atlas);
    for (const p of mesh.positions) {
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(16);
    }
    for (const [qi, quad] of mesh.quads.entries()) {
      const dir = VOXEL_FACE_DIRS[quad.dir]!;
      const tile = atlasTileFor(atlas, quad.block, dir.kind);
      for (let v = 0; v < 4; v++) {
        const u = mesh.uvs[(qi * 4 + v) * 2]!;
        const vv = mesh.uvs[(qi * 4 + v) * 2 + 1]!;
        expect(u).toBeGreaterThanOrEqual(tile.u0);
        expect(u).toBeLessThanOrEqual(tile.u1);
        expect(vv).toBeGreaterThanOrEqual(tile.v0);
        expect(vv).toBeLessThanOrEqual(tile.v1);
      }
    }
  });

  it('cross-border culling: a neighbor-chunk block hides the border face on both sides', () => {
    const solo = worldWith([[15, 11, 0, 3]]);
    const soloMesh = buildChunkMesh(solo, 0, 0, 0, atlas, { greedy: false });
    expect(expandUnitFaces(soloMesh)).toContain('+x,15,11,0,3');

    const joined = worldWith([[15, 11, 0, 3], [16, 11, 0, 3]]);
    const left = buildChunkMesh(joined, 0, 0, 0, atlas, { greedy: false });
    const right = buildChunkMesh(joined, 1, 0, 0, atlas, { greedy: false });
    expect(expandUnitFaces(left)).not.toContain('+x,15,11,0,3');
    expect(expandUnitFaces(right)).not.toContain('-x,16,11,0,3');
    // Removing the neighbor restores the face (mesh is a pure function of the world).
    const removed = worldWith([[15, 11, 0, 3], [16, 11, 0, 3], [16, 11, 0, 0]]);
    expect(expandUnitFaces(buildChunkMesh(removed, 0, 0, 0, atlas, { greedy: false }))).toContain('+x,15,11,0,3');
  });

  it('buildChunkMesh is deterministic and equals the sampler-driven path', () => {
    const world = worldWith([[1, 11, 1, 7], [-5, 9, -5, 8]]);
    const a = buildChunkMesh(world, 0, 0, 0, atlas);
    const b = buildChunkMesh(world, 0, 0, 0, atlas);
    expect(meshHash(a)).toBe(meshHash(b));
    const blocksR = getChunkBlocks(world, 0, 0, 0);
    if (!blocksR.ok) throw new Error(blocksR.message);
    const c = meshChunkBlocks(blocksR.value, 0, 0, 0, makeWorldSampler(world), DB, atlas);
    expect(meshHash(c)).toBe(meshHash(a));
  });

  it('atlas is deterministic, covers every non-air block x 3 kinds, and reacts to color changes', () => {
    const again = buildVoxelAtlas(DB);
    expect(again.hash).toBe(atlas.hash);
    expect(again.pixels).toEqual(atlas.pixels);
    expect(atlas.pixels.length).toBe(atlas.width * atlas.height * 4);
    for (const block of BLOCKS.filter((b) => b.id !== 0)) {
      for (const kind of ['top', 'side', 'bottom'] as const) {
        const tile = atlasTileFor(atlas, block.id, kind);
        expect(tile.u0).toBeGreaterThanOrEqual(0);
        expect(tile.u1).toBeLessThanOrEqual(1);
        expect(tile.v0).toBeGreaterThanOrEqual(0);
        expect(tile.v1).toBeLessThanOrEqual(1);
        expect(tile.u1).toBeGreaterThan(tile.u0);
      }
    }
    const recolored: VoxelWorldDatabase = {
      ...DB,
      blocks: BLOCKS.map((b) => (b.id === 1 ? { ...b, color: '#ff0000' } : b)),
    };
    expect(buildVoxelAtlas(recolored).hash).not.toBe(atlas.hash);
    // Top tiles are brighter than bottom tiles for the same block.
    const brightness = (kind: 'top' | 'bottom'): number => {
      const tile = atlasTileFor(atlas, 3, kind);
      const px = Math.floor(tile.u0 * atlas.width) + 8;
      const py = Math.floor(tile.v0 * atlas.height) + 8;
      const o = (py * atlas.width + px) * 4;
      return atlas.pixels[o]! + atlas.pixels[o + 1]! + atlas.pixels[o + 2]!;
    };
    expect(brightness('top')).toBeGreaterThan(brightness('bottom'));
  });
});
