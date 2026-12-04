// Terrain rendering (M1): chunked meshes with LOD, 4-layer splat material
// with procedural detail, water plane. Consumes @aether/terrain geometry.
import * as THREE from 'three';
import type { TerrainGrid } from '@aether/engine-core';
import { gridWorldRect } from '@aether/engine-core';
import { buildChunkGeometry, chunkCount, lodForDistance } from '@aether/terrain/browser';

const LAYER_COLORS = ['#4a7c3a', '#6e6259', '#c2b280', '#eef2f5']; // grass, rock, sand, snow

export function terrainSignature(grid: TerrainGrid): string {
  let hash = 2166136261 >>> 0;
  const mix = (n: number) => { hash ^= (n * 1000) | 0; hash = Math.imul(hash, 16777619); };
  mix(grid.width); mix(grid.depth); mix(grid.cellSize * 100);
  for (const key of Object.keys(grid.tiles).sort()) {
    const tile = grid.tiles[key]!;
    for (let i = 0; i < tile.length; i += 7) mix(tile[i]!);
    mix(tile.length);
  }
  mix(grid.waterLevel ?? -9999);
  mix(grid.splatTiles ? Object.keys(grid.splatTiles).length : 0);
  return `${grid.width}x${grid.depth}:${(hash >>> 0).toString(16)}`;
}

function splatMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 splat;
        varying vec4 vSplat;
        varying vec3 vWorldPos;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vSplat = splat;
        vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec4 vSplat;
        varying vec3 vWorldPos;
        float aetherHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float aetherNoise(vec2 p){
          vec2 i = floor(p), f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(aetherHash(i), aetherHash(i + vec2(1,0)), u.x),
                     mix(aetherHash(i + vec2(0,1)), aetherHash(i + vec2(1,1)), u.x), u.y);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec3 grass = vec3(0.29, 0.49, 0.23);
          vec3 rock  = vec3(0.43, 0.38, 0.35);
          vec3 sand  = vec3(0.76, 0.70, 0.50);
          vec3 snow  = vec3(0.93, 0.95, 0.96);
          float detail = aetherNoise(vWorldPos.xz * 1.7) * 0.6 + aetherNoise(vWorldPos.xz * 6.0) * 0.4;
          float detail2 = aetherNoise(vWorldPos.xz * 0.35);
          grass *= 0.82 + detail * 0.36;
          rock *= 0.78 + detail * 0.44;
          sand *= 0.9 + detail * 0.2;
          snow *= 0.96 + detail2 * 0.06;
          vec4 w = vSplat / max(0.0001, dot(vSplat, vec4(1.0)));
          vec3 col = grass * w.x + rock * w.y + sand * w.z + snow * w.w;
          diffuseColor.rgb = col;
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(0.95, 0.55, vSplat.w);`);
  };
  mat.customProgramCacheKey = () => 'aether-terrain-splat';
  return mat;
}

function waterMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: '#2e6f8e', transparent: true, opacity: 0.78, roughness: 0.12, metalness: 0.05,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms['uTime'] = { value: 0 };
    mat.userData['shader'] = shader;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed.y += sin(position.x * 0.35 + uTime * 1.3) * 0.05 + cos(position.z * 0.3 + uTime) * 0.05;`);
  };
  mat.customProgramCacheKey = () => 'aether-water';
  return mat;
}

export class TerrainRenderer {
  /** M26: quality-preset multiplier on LOD switch distances. */
  lodDistanceScale = 1;
  readonly group = new THREE.Group();
  private chunks = new Map<string, { mesh: THREE.Mesh; lod: number }>();
  private material = splatMaterial();
  private water: THREE.Mesh | null = null;
  private waterMat = waterMaterial();
  private signature = '';
  private grid: TerrainGrid | null = null;
  private lastCamera = { x: Infinity, z: Infinity };

  constructor() {
    this.group.userData['terrain'] = true;
  }

  /** Sync to a grid (null removes terrain). Rebuilds only changed chunks/LODs. */
  sync(grid: TerrainGrid | null, camera: { x: number; z: number }): void {
    this.grid = grid;
    if (!grid) {
      this.clear();
      return;
    }
    const sig = terrainSignature(grid);
    const sigChanged = sig !== this.signature;
    this.signature = sig;
    this.rebuildLods(camera, sigChanged);
    this.syncWater(grid);
    this.lastCamera = { ...camera };
  }

  /** Call per frame: updates water animation + LOD when the camera moved. */
  update(camera: { x: number; z: number }, elapsed: number): void {
    const shader = this.waterMat.userData['shader'] as { uniforms: Record<string, { value: number }> } | undefined;
    if (shader?.uniforms['uTime']) shader.uniforms['uTime'].value = elapsed;
    if (!this.grid) return;
    if (Math.hypot(camera.x - this.lastCamera.x, camera.z - this.lastCamera.z) > this.grid.cellSize * 8) {
      this.rebuildLods(camera, false);
      this.lastCamera = { ...camera };
    }
  }

  private rebuildLods(camera: { x: number; z: number }, forceAll: boolean): void {
    const grid = this.grid!;
    const { cx, cz } = chunkCount(grid);
    const seen = new Set<string>();
    for (let z = 0; z < cz; z++) {
      for (let x = 0; x < cx; x++) {
        const key = `${x},${z}`;
        seen.add(key);
        const centerX = grid.originX + (x * 32 + 16) * grid.cellSize;
        const centerZ = grid.originZ + (z * 32 + 16) * grid.cellSize;
        const dist = Math.hypot(centerX - camera.x, centerZ - camera.z);
        const lod = lodForDistance(dist / Math.max(0.05, this.lodDistanceScale), grid.cellSize);
        const existing = this.chunks.get(key);
        if (existing && existing.lod === lod && !forceAll) continue;
        const geo = buildChunkGeometry(grid, x, z, lod);
        const buffer = new THREE.BufferGeometry();
        buffer.setAttribute('position', new THREE.BufferAttribute(geo.positions, 3));
        buffer.setAttribute('normal', new THREE.BufferAttribute(geo.normals, 3));
        buffer.setAttribute('uv', new THREE.BufferAttribute(geo.uvs, 2));
        buffer.setAttribute('splat', new THREE.BufferAttribute(geo.splat, 4));
        buffer.setIndex(new THREE.BufferAttribute(geo.indices, 1));
        buffer.computeBoundingSphere();
        if (existing) {
          existing.mesh.geometry.dispose();
          existing.mesh.geometry = buffer;
          existing.lod = lod;
        } else {
          const mesh = new THREE.Mesh(buffer, this.material);
          mesh.receiveShadow = true;
          mesh.castShadow = false;
          mesh.userData['terrain'] = true;
          mesh.userData['chunk'] = key;
          this.group.add(mesh);
          this.chunks.set(key, { mesh, lod });
        }
      }
    }
    for (const [key, entry] of this.chunks) {
      if (!seen.has(key)) {
        this.group.remove(entry.mesh);
        entry.mesh.geometry.dispose();
        this.chunks.delete(key);
      }
    }
  }

  private syncWater(grid: TerrainGrid): void {
    if (grid.waterLevel === undefined) {
      if (this.water) { this.group.remove(this.water); this.water.geometry.dispose(); this.water = null; }
      return;
    }
    const rect = gridWorldRect(grid);
    const w = rect.x1 - rect.x0, d = rect.z1 - rect.z0;
    if (!this.water) {
      const geo = new THREE.PlaneGeometry(w, d, 24, 24);
      geo.rotateX(-Math.PI / 2);
      this.water = new THREE.Mesh(geo, this.waterMat);
      this.water.userData['water'] = true;
      this.group.add(this.water);
    }
    this.water.position.set((rect.x0 + rect.x1) / 2, grid.waterLevel, (rect.z0 + rect.z1) / 2);
    this.water.scale.set(1, 1, 1);
  }

  private clear(): void {
    for (const entry of this.chunks.values()) {
      this.group.remove(entry.mesh);
      entry.mesh.geometry.dispose();
    }
    this.chunks.clear();
    if (this.water) { this.group.remove(this.water); this.water.geometry.dispose(); this.water = null; }
    this.signature = '';
  }

  stats(): { chunks: number; triangles: number } {
    let triangles = 0;
    for (const entry of this.chunks.values()) {
      const idx = entry.mesh.geometry.getIndex();
      triangles += idx ? idx.count / 3 : 0;
    }
    return { chunks: this.chunks.size, triangles };
  }
}

export { LAYER_COLORS };
