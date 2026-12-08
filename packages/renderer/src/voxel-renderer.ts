// G6 voxel chunk renderer (2.3.0 U2): uploads the derived
// chunk meshes the runtime session writes into the render
// scene (`VoxelChunkMesh` components on `__voxel-chunk-*`
// entities) plus the procedural atlas from
// settings.voxelAtlas. Mirrors WorldRenderer's role: this
// class owns only GPU-side geometry/texture lifetime, keyed
// by chunk key + mesh version — a version bump rebuilds one
// chunk's geometry, an unloaded chunk's mesh is removed and
// disposed, and an atlas hash change rebuilds the texture.
// Mesh data is derived (recomputed from authoritative state
// by the session); nothing here feeds back into authority.
import * as THREE from 'three';
import type { SceneData } from '@aether/engine-core';

interface VoxelChunkMeshComponent {
  key: string;
  cx: number;
  cy: number;
  cz: number;
  version: number;
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
  stats?: { quads: number; unitFaces: number; vertices: number; triangles: number };
}

interface VoxelAtlasSetting {
  width: number;
  height: number;
  tileSize: number;
  hash: string;
  pixels: number[];
}

export interface VoxelRenderStats {
  chunks: number;
  quads: number;
  vertices: number;
  triangles: number;
  atlasHash: string | null;
}

interface ChunkEntry {
  version: number;
  mesh: THREE.Mesh;
  quads: number;
  vertices: number;
  triangles: number;
}

export class VoxelRenderer {
  readonly group = new THREE.Group();
  private chunks = new Map<string, ChunkEntry>();
  private texture: THREE.DataTexture | null = null;
  private material: THREE.MeshStandardMaterial | null = null;
  private atlasHash: string | null = null;

  constructor() {
    this.group.name = 'aether-voxel';
  }

  private ensureMaterial(scene: SceneData): THREE.MeshStandardMaterial | null {
    const atlas = scene.settings?.['voxelAtlas'] as VoxelAtlasSetting | undefined;
    if (!atlas || !Array.isArray(atlas.pixels)) return this.material;
    if (atlas.hash !== this.atlasHash) {
      const data = new Uint8Array(atlas.pixels);
      const texture = new THREE.DataTexture(data, atlas.width, atlas.height, THREE.RGBAFormat);
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      texture.generateMipmaps = false;
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.needsUpdate = true;
      this.texture?.dispose();
      this.texture = texture;
      this.atlasHash = atlas.hash;
      if (this.material) {
        this.material.map = texture;
        this.material.needsUpdate = true;
      } else {
        this.material = new THREE.MeshStandardMaterial({
          map: texture, roughness: 0.92, metalness: 0.0,
        });
      }
    }
    return this.material;
  }

  sync(scene: SceneData): void {
    const material = this.ensureMaterial(scene);
    const live = new Set<string>();
    for (const entity of Object.values(scene.entities)) {
      const comp = entity.components['VoxelChunkMesh'] as unknown as VoxelChunkMeshComponent | undefined;
      if (!comp || typeof comp.key !== 'string') continue;
      if (!material) continue; // atlas not published yet; retry next sync
      live.add(comp.key);
      const existing = this.chunks.get(comp.key);
      if (existing && existing.version === comp.version) continue;
      if (existing) {
        this.group.remove(existing.mesh);
        existing.mesh.geometry.dispose();
        this.chunks.delete(comp.key);
      }
      if (!comp.positions || comp.positions.length === 0) continue; // empty chunk: no mesh
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(comp.positions, 3));
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(comp.normals, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(comp.uvs, 2));
      geometry.setIndex(comp.indices);
      geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(comp.cx * 16, comp.cy * 16, comp.cz * 16);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData['entityId'] = entity.id;
      mesh.userData['chunkKey'] = comp.key;
      this.group.add(mesh);
      this.chunks.set(comp.key, {
        version: comp.version,
        mesh,
        quads: comp.stats?.quads ?? comp.indices.length / 6,
        vertices: comp.stats?.vertices ?? comp.positions.length / 3,
        triangles: comp.stats?.triangles ?? comp.indices.length / 3,
      });
    }
    for (const [key, entry] of [...this.chunks]) {
      if (!live.has(key)) {
        this.group.remove(entry.mesh);
        entry.mesh.geometry.dispose();
        this.chunks.delete(key);
      }
    }
  }

  stats(): VoxelRenderStats {
    let quads = 0, vertices = 0, triangles = 0;
    for (const entry of this.chunks.values()) {
      quads += entry.quads;
      vertices += entry.vertices;
      triangles += entry.triangles;
    }
    return { chunks: this.chunks.size, quads, vertices, triangles, atlasHash: this.atlasHash };
  }

  dispose(): void {
    for (const entry of this.chunks.values()) entry.mesh.geometry.dispose();
    this.chunks.clear();
    this.texture?.dispose();
    this.texture = null;
    this.material?.dispose();
    this.material = null;
    this.atlasHash = null;
  }
}
