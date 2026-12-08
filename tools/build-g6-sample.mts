// G6 voxel sample builder (2.3.0 U3): "Ember Isles 余烬群岛" —
// the main dataset (archipelago: sea level high, islands rise
// from sand beaches; block set grass/sand/stone/wood/leaves/
// glass/ember crystal; objectives: mine 3 ember crystals +
// place 5 blocks + reach the beacon); "Frost Hollow 霜谷" —
// the reuse dataset (canyon/valley: different seed, large
// amplitude, low sea level; block set snow/ice/basalt/pine/
// quartz; objectives: mine 3 quartz + build a 3-block pine
// bridge + reach the beacon). Zero shared ids: non-air block
// ids (1..7 vs 101..105), entity ids (ember-* vs frost-*) and
// objective ids are all disjoint (air id 0 is the universal
// empty cell in both palettes).
//
// All geometry is original procedural content: terrain comes
// from the deterministic integer-noise generator, block
// textures from the procedural atlas (buildVoxelAtlas, hash
// recorded in assets/index.json), and the beacon/start markers
// are built-in primitive meshes with scene solid materials.
// Voxel state is authored through real M0 commands
// (voxel.setWorld deep-validates the database; the authored
// crystal/quartz outcrops go through voxel.setBlocks).
// Objectives + beacon + spawn are recorded in
// settings.voxelSample; settings.autoBot='voxel' routes the
// runtime to the objective-driven autoBot.
//
//   ./node_modules/.bin/tsx tools/build-g6-sample.mts
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  serializeScene, validateSceneData, voxelTerrainHeightAt,
  type EntityData, type SceneData, type VoxelWorldDatabase,
} from '../packages/engine-core/src/index.js';
import { buildVoxelAtlas } from '../packages/runtime/src/voxel-mesh.js';
import type { VoxelObjectiveDef } from '../packages/voxel/src/objectives.js';

// ---- scene helpers -------------------------------------------------------------

type Vec3 = { x: number; y: number; z: number };

function ent(id: string, name: string, components: EntityData['components'], tags: string[] = []): EntityData {
  return { id, name, parentId: null, tags, components };
}

function tf(position: Vec3, scale: Vec3 = { x: 1, y: 1, z: 1 }): Record<string, unknown> {
  return { position, rotation: { x: 0, y: 0, z: 0 }, scale };
}

function mesh(primitive: string, material: string): Record<string, unknown> {
  return { mesh: { assetId: '' }, primitive, material, castShadow: true, receiveShadow: true };
}

/** First column in a deterministic ring scan with surface >= seaLevel + minAbove. */
function findLandColumn(
  db: VoxelWorldDatabase, originX: number, originZ: number, minAboveSea: number, maxRing: number,
): { x: number; z: number; h: number } {
  for (let ring = 0; ring <= maxRing; ring++) {
    for (let dz = -ring; dz <= ring; dz++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
        const x = originX + dx, z = originZ + dz;
        const h = voxelTerrainHeightAt(db, x, z);
        if (h >= db.seaLevel + minAboveSea) return { x, z, h };
      }
    }
  }
  throw new Error(`no land column within ${maxRing} of (${originX}, ${originZ}) for seed ${db.seed}`);
}

interface SampleLayout {
  spawn: { x: number; y: number; z: number };
  beaconCell: { x: number; y: number; z: number };
  beaconRadius: number;
  authored: Array<{ x: number; y: number; z: number; block: number }>;
}

function layoutFor(db: VoxelWorldDatabase, oreBlock: number, beaconOffset: { dx: number; dz: number }): SampleLayout {
  const spawnCol = findLandColumn(db, 0, 0, 2, 64);
  const beaconCol = findLandColumn(db, spawnCol.x + beaconOffset.dx, spawnCol.z + beaconOffset.dz, 2, 24);
  const authoredOffsets = [
    { dx: 3, dz: 0 }, { dx: 4, dz: 1 }, { dx: 2, dz: -2 },
  ];
  return {
    spawn: { x: spawnCol.x + 0.5, y: spawnCol.h + 1, z: spawnCol.z + 0.5 },
    beaconCell: { x: beaconCol.x, y: beaconCol.h + 1, z: beaconCol.z },
    beaconRadius: 3,
    authored: authoredOffsets.map(({ dx, dz }) => {
      const x = spawnCol.x + dx, z = spawnCol.z + dz;
      return { x, y: voxelTerrainHeightAt(db, x, z) + 1, z, block: oreBlock };
    }),
  };
}

interface SampleTheme {
  sun: string;
  beaconMaterial: string;
  beaconAccent: string;
  startMaterial: string;
}

async function authorVoxel(
  scene: SceneData, anchorId: string, db: VoxelWorldDatabase,
  authored: SampleLayout['authored'],
): Promise<SceneData> {
  const ex = new CommandExecutor({
    initialScene: structuredClone(scene), registry: builtinRegistry(),
    persistence: new MemoryPersistence(structuredClone(scene)),
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  let n = 0;
  const sub = async (type: string, params: Record<string, unknown>) => {
    const r = await ex.submit({ commandId: `sample-${++n}`, actor: 'owner', baseRevision: ex.currentRevision, type, params });
    if (r.status !== 'committed') {
      const detail = 'message' in r ? r.message : 'unknown rejection';
      throw new Error(`sample author ${type} rejected: ${detail}`);
    }
  };
  await sub('voxel.setWorld', { entityId: anchorId, database: db });
  if (authored.length > 0) {
    await sub('voxel.setBlocks', { entityId: anchorId, edits: authored });
  }
  const out = ex.getState();
  validateSceneData(structuredClone(out));
  return out;
}

function buildSampleScene(
  sceneId: string, name: string, prefix: string, db: VoxelWorldDatabase,
  objectives: VoxelObjectiveDef[], layout: SampleLayout, theme: SampleTheme,
  materials: Record<string, { name: string; color: string; metalness: number; roughness: number; emissive?: string; emissiveIntensity?: number }>,
  selectedBlock: number,
): Promise<SceneData> {
  const scene = emptyScene(sceneId, name);
  const defs: Record<string, unknown> = {};
  for (const [id, m] of Object.entries(materials)) {
    defs[id] = {
      name: m.name, baseColor: m.color, metalness: m.metalness, roughness: m.roughness,
      emissive: m.emissive ?? '#000000', emissiveIntensity: m.emissiveIntensity ?? 0, opacity: 1,
    };
  }
  const atlas = buildVoxelAtlas(db);
  scene.settings = {
    autoBot: 'voxel',
    materials: defs,
    voxel: { loadRadius: 2, hysteresis: 1, loadPerStep: 32, meshBudgetMsPerStep: 25, selectedBlock },
    voxelSample: {
      procedural: true,
      generator: 'tools/build-g6-sample.mts',
      title: name,
      note: 'Terrain from the deterministic voxel generator; block textures from the procedural atlas (hash in assets/index.json); beacon/start markers are built-in primitives. No external assets.',
      objectives,
      beacon: {
        entityId: `${prefix}-beacon`,
        x: layout.beaconCell.x, y: layout.beaconCell.y, z: layout.beaconCell.z,
        radius: layout.beaconRadius,
      },
      spawn: layout.spawn,
      authoredBlocks: layout.authored,
      atlasHash: atlas.hash,
    },
  };
  scene.entities[`${prefix}-voxel-world`] = ent(`${prefix}-voxel-world`, 'Voxel World', {
    Transform: tf({ x: 0, y: 0, z: 0 }),
  });
  scene.entities[`${prefix}-sun`] = ent(`${prefix}-sun`, 'Sun', {
    Transform: tf({ x: 40, y: 70, z: -30 }),
    Light: { kind: 'directional', color: theme.sun, intensity: 1.6 },
  });
  scene.entities[`${prefix}-player-start`] = ent(`${prefix}-player-start`, 'Player Start', {
    Transform: tf(layout.spawn),
    PlayerStart: { yaw: 0 },
    MeshRenderer: mesh('box', theme.startMaterial),
  });
  // Beacon: a two-box pillar + cone marker standing on the
  // beacon cell; the reach objective measures the observer
  // against the cell center.
  const b = layout.beaconCell;
  scene.entities[`${prefix}-beacon`] = ent(`${prefix}-beacon`, 'Beacon', {
    Transform: tf({ x: b.x + 0.5, y: b.y + 1.2, z: b.z + 0.5 }, { x: 0.7, y: 2.4, z: 0.7 }),
    MeshRenderer: mesh('box', theme.beaconMaterial),
  }, ['voxel-beacon']);
  scene.entities[`${prefix}-beacon-top`] = ent(`${prefix}-beacon-top`, 'Beacon Top', {
    Transform: tf({ x: b.x + 0.5, y: b.y + 2.9, z: b.z + 0.5 }, { x: 0.9, y: 1.0, z: 0.9 }),
    MeshRenderer: mesh('cone', theme.beaconAccent),
  }, ['voxel-beacon']);
  return authorVoxel(scene, `${prefix}-voxel-world`, db, layout.authored);
}

function assetManifest(db: VoxelWorldDatabase): Record<string, unknown> {
  const atlas = buildVoxelAtlas(db);
  return {
    atlas: {
      hash: atlas.hash, width: atlas.width, height: atlas.height, tileSize: atlas.tileSize,
      tiles: atlas.tiles,
      provenance: 'procedural: packages/runtime/src/voxel-mesh.ts buildVoxelAtlas (deterministic per-pixel noise over BlockDef colors)',
    },
    blocks: [...db.blocks].sort((a, b) => a.id - b.id)
      .map((b) => ({ id: b.id, name: b.name, color: b.color, solid: b.solid, transparent: b.transparent === true })),
    terrain: {
      seed: db.seed, generatorVersion: db.generatorVersion,
      baseHeight: db.baseHeight, amplitude: db.amplitude,
      seaLevel: db.seaLevel, biomeScale: db.biomeScale,
      provenance: 'deterministic integer-noise generator (engine-core voxel.ts); no external assets',
    },
  };
}

// ---- Ember Isles (main dataset) ----------------------------------------------------
// Archipelago: baseHeight 8 + amplitude 10 against seaLevel 10
// leaves only the noise crests above water as grass islands
// with sand beaches; deep stone carries ember crystal scatter.

export const EMBER_VOXEL_DB: VoxelWorldDatabase = {
  seed: 20261208, generatorVersion: 1,
  baseHeight: 8, amplitude: 10, seaLevel: 10, biomeScale: 24,
  blocks: [
    { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
    { id: 1, name: 'grass', solid: true, color: '#58a447' },
    { id: 2, name: 'sand', solid: true, color: '#e3d18b' },
    { id: 3, name: 'stone', solid: true, color: '#7d7d7d' },
    { id: 4, name: 'wood', solid: true, color: '#7a4a21' },
    { id: 5, name: 'leaves', solid: true, transparent: true, color: '#3f7d2e' },
    { id: 6, name: 'glass', solid: true, transparent: true, color: '#cfe8ef' },
    { id: 7, name: 'ember crystal', solid: true, color: '#ff7a33' },
  ],
};

export const EMBER_LAYOUT = layoutFor(EMBER_VOXEL_DB, 7, { dx: 26, dz: 10 });

export const EMBER_OBJECTIVES: VoxelObjectiveDef[] = [
  { id: 'ember-mine-crystals', kind: 'mine', block: 7, count: 3, label: 'Mine 3 ember crystals 挖 3 颗余烬水晶' },
  { id: 'ember-place-blocks', kind: 'place', count: 5, label: 'Place 5 blocks 放置 5 个方块' },
  {
    id: 'ember-reach-beacon', kind: 'reach',
    x: EMBER_LAYOUT.beaconCell.x, y: EMBER_LAYOUT.beaconCell.y, z: EMBER_LAYOUT.beaconCell.z,
    radius: EMBER_LAYOUT.beaconRadius, label: 'Reach the beacon 到达信标',
  },
];

export async function buildEmberIslesScene(): Promise<SceneData> {
  return buildSampleScene(
    'scene1', 'Ember Isles 余烬群岛 (G6 voxel sample)', 'ember',
    EMBER_VOXEL_DB, EMBER_OBJECTIVES, EMBER_LAYOUT,
    { sun: '#ffd9b0', beaconMaterial: 'emberBeacon', beaconAccent: 'emberBeaconTop', startMaterial: 'emberStart' },
    {
      emberBeacon: { name: 'emberBeacon', color: '#b3541e', metalness: 0.2, roughness: 0.5, emissive: '#5a2400', emissiveIntensity: 0.6 },
      emberBeaconTop: { name: 'emberBeaconTop', color: '#ff9a3d', metalness: 0.1, roughness: 0.4, emissive: '#a34d00', emissiveIntensity: 1.2 },
      emberStart: { name: 'emberStart', color: '#2e5f8a', metalness: 0.1, roughness: 0.6 },
    },
    4, // wood
  );
}

// ---- Frost Hollow (reuse dataset) --------------------------------------------------
// Canyon/valley: baseHeight 20 + amplitude 28 against seaLevel
// 4 gives deep basalt valleys with snow peaks (snowLine 46);
// quartz scatters through the deep basalt. Zero shared ids
// with Ember Isles (blocks 101..105, frost-* entities/objectives).

export const FROST_VOXEL_DB: VoxelWorldDatabase = {
  seed: 771177, generatorVersion: 1,
  baseHeight: 20, amplitude: 28, seaLevel: 4, biomeScale: 20,
  blocks: [
    { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
    { id: 101, name: 'snow', solid: true, color: '#eef4fa' },
    { id: 102, name: 'ice', solid: true, transparent: true, color: '#a8d8ea' },
    { id: 103, name: 'basalt', solid: true, color: '#3c3f46' },
    { id: 104, name: 'pine', solid: true, color: '#5a3d24' },
    { id: 105, name: 'quartz', solid: true, color: '#d9c8ff' },
  ],
};

export const FROST_LAYOUT = layoutFor(FROST_VOXEL_DB, 105, { dx: 26, dz: -10 });

export const FROST_OBJECTIVES: VoxelObjectiveDef[] = [
  { id: 'frost-mine-quartz', kind: 'mine', block: 105, count: 3, label: 'Mine 3 quartz 挖 3 颗石英' },
  { id: 'frost-build-bridge', kind: 'place', block: 104, count: 3, label: 'Build a 3-block pine bridge 搭 3 方块松木桥' },
  {
    id: 'frost-reach-beacon', kind: 'reach',
    x: FROST_LAYOUT.beaconCell.x, y: FROST_LAYOUT.beaconCell.y, z: FROST_LAYOUT.beaconCell.z,
    radius: FROST_LAYOUT.beaconRadius, label: 'Reach the beacon 到达信标',
  },
];

export async function buildFrostHollowScene(): Promise<SceneData> {
  return buildSampleScene(
    'scene1', 'Frost Hollow 霜谷 (G6 reuse dataset)', 'frost',
    FROST_VOXEL_DB, FROST_OBJECTIVES, FROST_LAYOUT,
    { sun: '#e8f2ff', beaconMaterial: 'frostBeacon', beaconAccent: 'frostBeaconTop', startMaterial: 'frostStart' },
    {
      frostBeacon: { name: 'frostBeacon', color: '#3a5a8a', metalness: 0.2, roughness: 0.5, emissive: '#0d2440', emissiveIntensity: 0.6 },
      frostBeaconTop: { name: 'frostBeaconTop', color: '#7fc4f0', metalness: 0.1, roughness: 0.4, emissive: '#1d4d73', emissiveIntensity: 1.2 },
      frostStart: { name: 'frostStart', color: '#8a2e4d', metalness: 0.1, roughness: 0.6 },
    },
    104, // pine
  );
}

const isMain = process.argv[1]?.endsWith('build-g6-sample.mts');
if (isMain) {
  const base = path.resolve(process.cwd(), 'samples/g6-voxel');
  const projects: Array<[string, SceneData, VoxelWorldDatabase]> = [
    ['ember-isles', await buildEmberIslesScene(), EMBER_VOXEL_DB],
    ['frost-hollow', await buildFrostHollowScene(), FROST_VOXEL_DB],
  ];
  for (const [dir, scene, db] of projects) {
    const root = path.join(base, dir);
    fs.mkdirSync(path.join(root, 'scenes'), { recursive: true });
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'scenes', 'scene1.json'), serializeScene(scene));
    fs.writeFileSync(path.join(root, 'assets/index.json'), JSON.stringify(assetManifest(db), null, 2));
    console.log(`${dir}: scene1 written (procedural terrain + atlas, no external assets)`);
  }
}
