// M26 Perf Lab — reference scenes for benchmarks.
// - Scale scenes: deterministic, parameterized by entity count + terrain
//   grid size (scaling curves, TD-007/020/021 measurements).
// - Template scenes come from @aether/runtime templates; the demo world
//   comes from @aether/world-builder (generated in benchmark.ts).
import {
  emptyScene, generateTerrain, mulberry32, sampleHeight,
  type EntityData, type SceneData,
} from '@aether/engine-core';

export interface ScaleSceneSpec {
  /** Target prop entity count (colliders included). */
  entities: number;
  /** Terrain grid vertices per side (e.g. 65, 129, 257). */
  terrainCells: number;
  cellSize?: number;
  seed?: number;
  npcs?: number;
}

export const SCALE_TIERS: { id: string; spec: ScaleSceneSpec }[] = [
  { id: 'scale-small', spec: { entities: 50, terrainCells: 65, seed: 7, npcs: 2 } },
  { id: 'scale-medium', spec: { entities: 250, terrainCells: 129, seed: 7, npcs: 4 } },
  { id: 'scale-large', spec: { entities: 800, terrainCells: 257, seed: 7, npcs: 6 } },
  { id: 'scale-xl', spec: { entities: 2000, terrainCells: 257, seed: 7, npcs: 8 } },
];

/** Deterministic scale scene: rolling terrain + a jittered grid of box
 * props with colliders, a player start, NPCs and collectibles. Same spec
 * -> identical scene (hash-stable). */
export function buildScaleScene(spec: ScaleSceneSpec): SceneData {
  const seed = spec.seed ?? 7;
  const cellSize = spec.cellSize ?? 2;
  const cells = spec.terrainCells;
  const extent = (cells - 1) * cellSize;
  const scene = emptyScene(`perf-scale-${spec.entities}-${cells}`, `Perf Scale ${spec.entities}e/${cells}c`);
  const grid = generateTerrain({
    seed, preset: 'hills', width: cells, depth: cells, cellSize,
    amplitude: 6, originX: -extent / 2, originZ: -extent / 2, erosionIterations: 4,
  });
  scene.terrain = { heights: {}, grid };
  const rng = mulberry32(seed * 7919 + spec.entities);
  const add = (e: EntityData) => { scene.entities[e.id] = e; };

  add({
    id: 'perf-player-start', name: 'PlayerStart', parentId: null, tags: ['perf'],
    components: {
      Transform: { position: { x: 0, y: sampleHeight(grid, 0, 0) + 1, z: extent * 0.35 }, rotation: { x: 0, y: 180, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      PlayerStart: { yaw: 180 },
    },
  });
  add({
    id: 'perf-sun', name: 'Sun', parentId: null, tags: ['perf'],
    components: {
      Transform: { position: { x: 40, y: 60, z: 20 }, rotation: { x: -50, y: 30, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      Light: { type: 'directional', intensity: 2.2, castShadow: true },
    },
  });

  const perRow = Math.max(2, Math.ceil(Math.sqrt(spec.entities)));
  const spacing = (extent * 0.8) / perRow;
  let placed = 0;
  for (let i = 0; placed < spec.entities; i++) {
    const gx = i % perRow;
    const gz = Math.floor(i / perRow);
    const x = -extent * 0.4 + gx * spacing + (rng() - 0.5) * spacing * 0.4;
    const z = -extent * 0.4 + gz * spacing + (rng() - 0.5) * spacing * 0.4;
    const h = 0.8 + rng() * 2.4;
    const w = 0.8 + rng() * 1.6;
    const y = sampleHeight(grid, x, z);
    add({
      id: `perf-prop-${placed}`, name: `Prop ${placed}`, parentId: null, tags: ['perf', 'prop'],
      components: {
        Transform: { position: { x, y: y + h / 2, z }, rotation: { x: 0, y: rng() * 360, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        MeshRenderer: { mesh: { assetId: '' }, primitive: placed % 5 === 0 ? 'cylinder' : 'box', material: placed % 3 === 0 ? 'wood' : 'default', castShadow: true, receiveShadow: true },
        Collider: { shape: 'box', size: { x: w, y: h, z: w }, isTrigger: false },
      },
    });
    placed++;
  }

  const npcCount = spec.npcs ?? 0;
  for (let i = 0; i < npcCount; i++) {
    const x = -extent * 0.25 + i * (extent * 0.5 / Math.max(1, npcCount));
    const z = extent * 0.1;
    add({
      id: `perf-npc-${i}`, name: `NPC ${i}`, parentId: null, tags: ['perf', 'npc'],
      components: {
        Transform: { position: { x, y: sampleHeight(grid, x, z) + 0.9, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        MeshRenderer: { mesh: { assetId: '' }, primitive: 'capsule', material: 'default', castShadow: true, receiveShadow: false },
        Collider: { shape: 'capsule', size: { x: 0.7, y: 1.8, z: 0.7 }, isTrigger: false },
        Npc: { displayName: `Villager ${i}`, behavior: 'patrol', patrolRadius: 12 },
      },
    });
  }
  for (let i = 0; i < 5; i++) {
    const x = (rng() - 0.5) * extent * 0.6;
    const z = (rng() - 0.5) * extent * 0.6;
    add({
      id: `perf-item-${i}`, name: `Crystal ${i}`, parentId: null, tags: ['perf', 'item'],
      components: {
        Transform: { position: { x, y: sampleHeight(grid, x, z) + 0.6, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        MeshRenderer: { mesh: { assetId: '' }, primitive: 'cone', material: 'default', castShadow: false, receiveShadow: false },
        Item: { itemId: 'crystal' },
        Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Collect', range: 3.2, once: true },
      },
    });
  }
  return scene;
}

/** Terrain-only scene at a given grid size (TD-007 memory/build curve). */
export function buildTerrainScene(cells: number, cellSize = 2, seed = 11): SceneData {
  const scene = emptyScene(`perf-terrain-${cells}`, `Perf Terrain ${cells}`);
  const extent = (cells - 1) * cellSize;
  const grid = generateTerrain({
    seed, preset: 'mountains', width: cells, depth: cells, cellSize,
    amplitude: 18, originX: -extent / 2, originZ: -extent / 2, erosionIterations: 6,
  });
  scene.terrain = { heights: {}, grid };
  scene.entities['perf-player-start'] = {
    id: 'perf-player-start', name: 'PlayerStart', parentId: null, tags: ['perf'],
    components: {
      Transform: { position: { x: 0, y: sampleHeight(grid, 0, 0) + 1, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      PlayerStart: { yaw: 0 },
    },
  };
  return scene;
}
