// M3 world geometry: roads, rivers, bridges, buildings, lakes rendered from
// scene components + the M1 terrain interface (single sampling truth).
import * as THREE from 'three';
import {
  sampleHeight, samplePath, bridgePiers,
  type SceneData, type TerrainGrid, type PathPoint,
} from '@aether/engine-core';

const ROAD_COLORS: Record<string, string> = { dirt: '#8a6f4d', stone: '#7d7d84', asphalt: '#3c3f45' };

function ribbonGeometry(
  grid: TerrainGrid,
  points: PathPoint[],
  width: number,
  yAt: (x: number, z: number) => number,
  uvScale = 0.25,
): THREE.BufferGeometry {
  const samples = samplePath(points, 2);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  samples.forEach((s, i) => {
    const px = -s.dirZ, pz = s.dirX;
    const lx = s.x + px * (width / 2), lz = s.z + pz * (width / 2);
    const rx = s.x - px * (width / 2), rz = s.z - pz * (width / 2);
    positions.push(lx, yAt(lx, lz), lz, rx, yAt(rx, rz), rz);
    normals.push(0, 1, 0, 0, 1, 0);
    uvs.push(0, s.dist * uvScale, 1, s.dist * uvScale);
    if (i > 0) {
      const a = (i - 1) * 2, b = a + 1, c = i * 2, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function gableRoof(width: number, depth: number, height: number, material: THREE.Material): THREE.Mesh {
  // Triangular prism along X.
  const hw = width / 2, hd = depth / 2;
  const verts = new Float32Array([
    -hw, 0, -hd, hw, 0, -hd, hw, 0, hd, -hw, 0, hd, // base quad corners
    -hw, height, 0, hw, height, 0, // ridge
  ]);
  const idx = [
    0, 4, 1, 1, 4, 5, // back slope
    3, 2, 4, 2, 5, 4, // front slope
    0, 3, 4, // left gable
    1, 5, 2, // right gable
    0, 1, 2, 0, 2, 3, // underside
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, material);
}

export class WorldRenderer {
  readonly group = new THREE.Group();
  private signature = '';
  private waterMaterials: THREE.MeshStandardMaterial[] = [];

  constructor() {
    this.group.name = 'aether-world';
  }

  private computeSignature(scene: SceneData): string {
    const parts: string[] = [];
    for (const e of Object.values(scene.entities)) {
      const w = e.components['Road'] ?? e.components['River'] ?? e.components['Bridge'] ?? e.components['Building'] ?? e.components['WaterBody'];
      if (w) parts.push(`${e.id}:${JSON.stringify(w)}:${JSON.stringify(e.components['Transform']?.['position'])}:${JSON.stringify(e.components['Transform']?.['rotation'])}`);
    }
    const grid = scene.terrain.grid;
    if (grid) {
      // Terrain edits change road conformance; sample heights into signature.
      let h = 2166136261;
      for (const tile of Object.values(grid.tiles)) {
        for (let i = 0; i < tile.length; i += 7) {
          h ^= Math.round((tile[i] ?? 0) * 100) & 0xffff;
          h = Math.imul(h, 16777619);
        }
      }
      parts.push(`terrain:${h}`);
    }
    return parts.join('|');
  }

  sync(scene: SceneData): void {
    const sig = this.computeSignature(scene);
    if (sig === this.signature) return;
    this.signature = sig;
    // Rebuild all world meshes (counts are modest; correctness first).
    for (const child of [...this.group.children]) {
      this.group.remove(child);
      child.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
    }
    this.waterMaterials = [];
    const grid = scene.terrain.grid;
    if (!grid) return;

    const waterMat = () => {
      const m = new THREE.MeshStandardMaterial({
        color: '#2e6f9e', transparent: true, opacity: 0.82, roughness: 0.15, metalness: 0.05,
      });
      this.waterMaterials.push(m);
      return m;
    };

    for (const e of Object.values(scene.entities)) {
      const pos = (e.components['Transform']?.['position'] ?? { x: 0, y: 0, z: 0 }) as { x: number; y: number; z: number };
      const rotY = (((e.components['Transform']?.['rotation'] as { y: number } | undefined)?.y ?? 0) * Math.PI) / 180;

      const road = e.components['Road'];
      if (road) {
        const geo = ribbonGeometry(grid, road['points'] as PathPoint[], road['width'] as number,
          (x, z) => sampleHeight(grid, x, z) + 0.07);
        const mat = new THREE.MeshStandardMaterial({
          color: ROAD_COLORS[(road['surface'] as string) ?? 'dirt'] ?? '#8a6f4d',
          roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -1,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.receiveShadow = true;
        mesh.userData['entityId'] = e.id;
        this.group.add(mesh);
        continue;
      }

      const river = e.components['River'];
      if (river) {
        const wl = river['waterLevel'] as number;
        const geo = ribbonGeometry(grid, river['points'] as PathPoint[], (river['width'] as number) * 0.92, () => wl);
        const mesh = new THREE.Mesh(geo, waterMat());
        mesh.userData['entityId'] = e.id;
        this.group.add(mesh);
        continue;
      }

      const lake = e.components['WaterBody'];
      if (lake) {
        const geo = new THREE.CircleGeometry((lake['radius'] as number) * 0.98, 40);
        geo.rotateX(-Math.PI / 2);
        const mesh = new THREE.Mesh(geo, waterMat());
        mesh.position.set(pos.x, lake['waterLevel'] as number, pos.z);
        mesh.userData['entityId'] = e.id;
        this.group.add(mesh);
        continue;
      }

      const bridge = e.components['Bridge'];
      if (bridge) {
        const from = bridge['from'] as PathPoint;
        const to = bridge['to'] as PathPoint;
        const deck = bridge['deckHeight'] as number;
        const width = bridge['width'] as number;
        const len = Math.hypot(to.x - from.x, to.z - from.z);
        const angle = Math.atan2(to.x - from.x, to.z - from.z);
        const g = new THREE.Group();
        const deckMat = new THREE.MeshStandardMaterial({ color: '#8d8578', roughness: 0.9 });
        const deckMesh = new THREE.Mesh(new THREE.BoxGeometry(width, 0.4, len), deckMat);
        deckMesh.position.set((from.x + to.x) / 2, deck - 0.2, (from.z + to.z) / 2);
        deckMesh.rotation.y = angle;
        deckMesh.castShadow = true;
        deckMesh.receiveShadow = true;
        g.add(deckMesh);
        for (const side of [-1, 1]) {
          const rail = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.7, len), deckMat);
          const px = Math.cos(angle) * side * (width / 2 - 0.1);
          const pz = -Math.sin(angle) * side * (width / 2 - 0.1);
          rail.position.set((from.x + to.x) / 2 + px, deck + 0.35, (from.z + to.z) / 2 + pz);
          rail.rotation.y = angle;
          rail.castShadow = true;
          g.add(rail);
        }
        const pierMat = new THREE.MeshStandardMaterial({ color: '#6f6a60', roughness: 0.95 });
        for (const pier of bridgePiers(grid, from, to, bridge['pierSpacing'] as number)) {
          const h = Math.max(0.1, deck - 0.4 - pier.groundY);
          const pierMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, h, 10), pierMat);
          pierMesh.position.set(pier.x, pier.groundY + h / 2, pier.z);
          pierMesh.castShadow = true;
          g.add(pierMesh);
        }
        g.traverse((o) => { o.userData['entityId'] = e.id; });
        this.group.add(g);
        continue;
      }

      const building = e.components['Building'];
      if (building) {
        const w = building['width'] as number;
        const d = building['depth'] as number;
        const h = building['height'] as number;
        const foundation = building['foundationDepth'] as number;
        const g = new THREE.Group();
        g.position.set(pos.x, pos.y, pos.z);
        g.rotation.y = rotY;
        const foundMesh = new THREE.Mesh(
          new THREE.BoxGeometry(w + 0.3, foundation, d + 0.3),
          new THREE.MeshStandardMaterial({ color: '#777068', roughness: 1 }),
        );
        foundMesh.position.y = -foundation / 2;
        foundMesh.receiveShadow = true;
        g.add(foundMesh);
        const wallMesh = new THREE.Mesh(
          new THREE.BoxGeometry(w, h, d),
          new THREE.MeshStandardMaterial({ color: building['wallColor'] as string, roughness: 0.9 }),
        );
        wallMesh.position.y = h / 2;
        wallMesh.castShadow = true;
        wallMesh.receiveShadow = true;
        g.add(wallMesh);
        const roofMat = new THREE.MeshStandardMaterial({ color: building['roofColor'] as string, roughness: 0.85 });
        if ((building['roofStyle'] as string) === 'flat') {
          const slab = new THREE.Mesh(new THREE.BoxGeometry(w + 0.4, 0.25, d + 0.4), roofMat);
          slab.position.y = h + 0.12;
          slab.castShadow = true;
          g.add(slab);
        } else {
          const roof = gableRoof(w + 0.5, d + 0.5, Math.min(w, d) * 0.42, roofMat);
          roof.position.y = h;
          roof.castShadow = true;
          g.add(roof);
        }
        const door = new THREE.Mesh(
          new THREE.BoxGeometry(0.95, 2.05, 0.08),
          new THREE.MeshStandardMaterial({ color: '#3a2c20', roughness: 0.9 }),
        );
        door.position.set(0, 1.02, d / 2 + 0.02);
        g.add(door);
        for (const wx of [-w / 4, w / 4]) {
          const win = new THREE.Mesh(
            new THREE.BoxGeometry(0.8, 0.9, 0.06),
            new THREE.MeshStandardMaterial({ color: '#9fc4d8', roughness: 0.2, metalness: 0.3 }),
          );
          win.position.set(wx, h * 0.58, d / 2 + 0.02);
          g.add(win);
        }
        g.traverse((o) => { o.userData['entityId'] = e.id; });
        this.group.add(g);
      }
    }
  }

  update(timeSec: number): void {
    for (const m of this.waterMaterials) {
      m.opacity = 0.8 + Math.sin(timeSec * 1.3) * 0.04;
    }
  }
}
