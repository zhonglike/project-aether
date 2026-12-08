// G6 voxel renderer tests (U2): VoxelRenderer uploads chunk
// mesh entities + the procedural atlas from the render scene,
// rebuilds geometry on mesh-version bumps, removes unloaded
// chunks, skips empty meshes, and rebuilds the texture on
// atlas-hash changes. ThreeBackend wiring is smoke-tested
// headlessly (geometry/texture objects need no GL context).
import { describe, expect, it } from 'vitest';
import { emptyScene, type SceneData } from '@aether/engine-core';
import { VoxelRenderer } from '../src/voxel-renderer.js';
import { ThreeBackend } from '../src/three-backend.js';

function quadMesh(version: number, scale = 1): Record<string, unknown> {
  return {
    key: '0,0,0', cx: 0, cy: 0, cz: 0, version,
    positions: [0, 0, 0, scale, 0, 0, scale, scale, 0, 0, scale, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    uvs: [0, 0, 1, 0, 1, 1, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    stats: { quads: 1, unitFaces: 1, vertices: 4, triangles: 2 },
  };
}

function voxelScene(): SceneData {
  const scene = emptyScene('vox-render', 'Vox Render');
  scene.settings['voxelAtlas'] = {
    width: 2, height: 2, tileSize: 16, hash: 'atlas-a',
    pixels: Array.from({ length: 16 }, (_, i) => (i * 37) % 256),
    tiles: {},
  };
  scene.entities['__voxel-chunk-0_0_0'] = {
    id: '__voxel-chunk-0_0_0', name: 'Voxel Chunk 0,0,0', parentId: null, tags: [],
    components: {
      Transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      VoxelChunkMesh: quadMesh(1),
    },
  };
  return scene;
}

describe('VoxelRenderer (U2)', () => {
  it('builds chunk meshes + atlas texture from the render scene', () => {
    const renderer = new VoxelRenderer();
    renderer.sync(voxelScene());
    const stats = renderer.stats();
    expect(stats.chunks).toBe(1);
    expect(stats.quads).toBe(1);
    expect(stats.vertices).toBe(4);
    expect(stats.triangles).toBe(2);
    expect(stats.atlasHash).toBe('atlas-a');
    expect(renderer.group.children).toHaveLength(1);
    const mesh = renderer.group.children[0] as { position: { x: number; y: number; z: number } };
    expect(mesh.position).toMatchObject({ x: 0, y: 0, z: 0 });
  });

  it('rebuilds geometry on version bump, keeps it on same version, removes unloaded chunks', () => {
    const renderer = new VoxelRenderer();
    const scene = voxelScene();
    renderer.sync(scene);
    const first = renderer.group.children[0];
    renderer.sync(scene);
    expect(renderer.group.children[0]).toBe(first); // same version: untouched

    scene.entities['__voxel-chunk-0_0_0']!.components['VoxelChunkMesh'] = quadMesh(2, 2);
    renderer.sync(scene);
    expect(renderer.group.children).toHaveLength(1);
    expect(renderer.group.children[0]).not.toBe(first);
    expect(renderer.stats().chunks).toBe(1);

    delete scene.entities['__voxel-chunk-0_0_0'];
    renderer.sync(scene);
    expect(renderer.stats().chunks).toBe(0);
    expect(renderer.group.children).toHaveLength(0);
  });

  it('skips empty meshes and rebuilds the texture when the atlas hash changes', () => {
    const renderer = new VoxelRenderer();
    const scene = voxelScene();
    scene.entities['__voxel-chunk-1_0_0'] = {
      id: '__voxel-chunk-1_0_0', name: 'Voxel Chunk 1,0,0', parentId: null, tags: [],
      components: {
        Transform: { position: { x: 16, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        VoxelChunkMesh: {
          key: '1,0,0', cx: 1, cy: 0, cz: 0, version: 1,
          positions: [], normals: [], uvs: [], indices: [],
          stats: { quads: 0, unitFaces: 0, vertices: 0, triangles: 0 },
        },
      },
    };
    renderer.sync(scene);
    expect(renderer.stats().chunks).toBe(1); // empty chunk contributes no mesh

    (scene.settings['voxelAtlas'] as { hash: string }).hash = 'atlas-b';
    renderer.sync(scene);
    expect(renderer.stats().atlasHash).toBe('atlas-b');
    expect(renderer.stats().chunks).toBe(1);
  });

  it('ThreeBackend syncs voxel chunks headlessly and reports voxelStats', async () => {
    const backend = new ThreeBackend();
    await backend.syncScene(voxelScene(), async () => null);
    const stats = backend.voxelStats();
    expect(stats.chunks).toBe(1);
    expect(stats.vertices).toBe(4);
    expect(stats.atlasHash).toBe('atlas-a');
    backend.dispose();
  });
});
