// F6 Blueprint preset gallery: deterministic, terrain-aware world
// templates (island / canyon / harbor / plains). Each preset produces
// a legal WorldBlueprint via the same layout discipline as the rule
// planner (settlement -> road -> bridge -> far-bank content), then
// snaps settlements/POIs onto terrain-valid ground sampled from the
// exact grid generation will produce. Blueprints record their
// template id, generator version and parameter snapshot; identical
// seed+version+parameters reproduce the identical blueprint hash.
import { generateTerrain, mulberry32, sampleHeight, sampleSlope, type TerrainGrid, type TerrainPreset } from '@aether/engine-core';
import {
  BLUEPRINT_FORMAT, BLUEPRINT_FORMAT_VERSION, terrainParamsFor,
  type BlueprintPoint, type WorldBlueprint,
} from './blueprint.js';

export const PRESET_GENERATOR_VERSION = '1.0.0';

export type PresetTemplateId = 'island' | 'canyon' | 'harbor' | 'plains';

export interface PresetTemplateInfo {
  id: PresetTemplateId;
  name: string;
  nameZh: string;
  description: string;
  terrainPreset: TerrainPreset;
  defaultSize: number;
}

export const PRESET_TEMPLATES: PresetTemplateInfo[] = [
  { id: 'island', name: 'Island Village', nameZh: '海岛村落', description: '海岛地形上的临河村庄，桥通对岸森林与水晶。', terrainPreset: 'island', defaultSize: 256 },
  { id: 'canyon', name: 'Canyon Stronghold', nameZh: '峡谷要塞', description: '峡谷西岸要塞，跨谷桥梁连接机关与宝藏。', terrainPreset: 'canyon', defaultSize: 256 },
  { id: 'harbor', name: 'Lakeshore Harbor', nameZh: '湖畔港口', description: '河谷湖畔港口小镇，环湖道路收集水晶。', terrainPreset: 'valley', defaultSize: 256 },
  { id: 'plains', name: 'Plains Town', nameZh: '平原城镇', description: '开阔平原上的十字路口城镇与北方森林。', terrainPreset: 'plains', defaultSize: 256 },
];

export interface PresetOptions {
  seed?: number;
  size?: number;
  mode?: 'commercial' | 'noncommercial';
  name?: string;
}

const AMPLITUDE: Record<PresetTemplateId, number> = { island: 14, canyon: 26, harbor: 16, plains: 6 };

function baseBlueprint(id: PresetTemplateId, opts: PresetOptions): WorldBlueprint {
  const info = PRESET_TEMPLATES.find((t) => t.id === id)!;
  const seed = opts.seed ?? 7;
  const size = opts.size ?? info.defaultSize;
  const bp: WorldBlueprint = {
    format: BLUEPRINT_FORMAT,
    formatVersion: BLUEPRINT_FORMAT_VERSION,
    blueprintId: `preset-${id}-${seed}`,
    name: opts.name ?? info.name,
    version: 1,
    seed,
    world: { size, terrainPreset: info.terrainPreset, amplitude: AMPLITUDE[id], waterLevel: -2, cellSize: 2 },
    regions: [],
    waterways: [],
    roads: [],
    bridges: [],
    settlements: [],
    vegetation: [],
    pois: [],
    assetPolicy: { mode: opts.mode ?? 'noncommercial', useGeneratedBuildings: true, allowLibraryAssets: true },
    constraints: [{ kind: 'maxSettlementSlope', value: 0.55 }],
  };
  bp['template'] = {
    templateId: id,
    generatorVersion: PRESET_GENERATOR_VERSION,
    parameters: { seed, size, mode: bp.assetPolicy.mode, terrainPreset: info.terrainPreset, amplitude: AMPLITUDE[id] },
  };
  return bp;
}

/** Find the nearest terrain-valid point to `p` (deterministic spiral
 * search): slope <= maxSlope and height above water + margin. */
function snapToValidGround(grid: TerrainGrid, p: BlueprintPoint, waterLevel: number, maxSlope: number, maxRadius = 40): BlueprintPoint {
  const valid = (x: number, z: number) => sampleSlope(grid, x, z) <= maxSlope && sampleHeight(grid, x, z) > waterLevel + 0.5;
  if (valid(p.x, p.z)) return { x: Math.round(p.x), z: Math.round(p.z) };
  for (let r = 4; r <= maxRadius; r += 4) {
    const steps = Math.max(8, Math.floor(r / 2));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const x = p.x + Math.cos(a) * r;
      const z = p.z + Math.sin(a) * r;
      if (valid(x, z)) return { x: Math.round(x), z: Math.round(z) };
    }
  }
  return { x: Math.round(p.x), z: Math.round(p.z) };
}

function riverLayout(bp: WorldBlueprint, rng: () => number, opts: { settlementStyle: 'village' | 'town'; buildings: number; quest: boolean; gate: boolean }): void {
  const size = bp.world.size;
  const half = size / 2;
  const riverX = Math.round(size * 0.12 + (rng() - 0.5) * 10);
  const villageRaw = { x: -Math.round(size * 0.22), z: Math.round((rng() - 0.5) * 20) };
  const bend = Math.round((rng() - 0.5) * 14);
  bp.waterways.push({
    id: 'river-main', kind: 'river', width: 7,
    points: [
      { x: riverX + bend, z: -half + 8 },
      { x: riverX - bend, z: -Math.round(size * 0.2) },
      { x: riverX, z: villageRaw.z },
      { x: riverX + bend, z: Math.round(size * 0.2) },
      { x: riverX - bend, z: half - 8 },
    ],
  });
  // Terrain-aware settlement placement.
  const grid = generateTerrain(terrainParamsFor(bp));
  const waterLevel = bp.world.waterLevel ?? -2;
  const village = snapToValidGround(grid, villageRaw, waterLevel, 0.5);
  // Keep the settlement clear of the river (spatial rule).
  if (Math.abs(village.x - riverX) < 7 / 2 + 26 * 0.5 + 4) village.x = riverX - 24;
  const farBankRaw = { x: riverX + Math.round(size * 0.22), z: village.z + Math.round((rng() - 0.5) * 16) };
  const farBank = snapToValidGround(grid, farBankRaw, waterLevel, 0.8);

  bp.settlements.push({ id: 'settlement-main', name: bp.name, center: village, radius: 26, buildingCount: opts.buildings, style: opts.settlementStyle });
  bp.regions.push({ id: 'region-settlement', name: 'Settlement', kind: 'village', center: village, radius: 34 });
  bp.regions.push({ id: 'region-far-bank', name: 'Far Bank', kind: 'forest', center: farBank, radius: 40 });

  const bridgeFrom = { x: riverX - 8, z: village.z };
  const bridgeTo = { x: riverX + 8, z: village.z };
  bp.bridges.push({ id: 'bridge-main', from: bridgeFrom, to: bridgeTo, width: 4 });
  bp.roads.push({
    id: 'road-main', width: 4, surface: 'dirt', connects: ['settlement-main'],
    points: [village, bridgeFrom, bridgeTo, farBank],
  });
  bp.vegetation.push({ id: 'veg-far-bank', kind: 'forest', center: farBank, radius: 36, density: 0.5, minWaterDistance: 6 });
  bp.vegetation.push({ id: 'veg-village-edge', kind: 'grove', center: { x: village.x - 30, z: village.z + 24 }, radius: 20, density: 0.35, minWaterDistance: 6 });

  bp.pois.push({ id: 'poi-start', kind: 'playerStart', position: { x: village.x + 4, z: village.z }, yawDeg: 90, name: 'Start' });
  bp.pois.push({ id: 'poi-npc', kind: 'npc', position: snapToValidGround(grid, { x: village.x + 8, z: village.z + 6 }, waterLevel, 0.6), name: 'Elder', nameKey: 'npc.elder.name' });
  const crystalOffsets = [{ x: 0, z: 0 }, { x: 14, z: 10 }, { x: -10, z: 16 }];
  crystalOffsets.forEach((o, i) => {
    bp.pois.push({ id: `poi-crystal-${i + 1}`, kind: 'crystal', position: snapToValidGround(grid, { x: farBank.x + o.x, z: farBank.z + o.z }, waterLevel, 0.8), name: `Crystal ${i + 1}` });
  });
  if (opts.gate) {
    bp.pois.push({ id: 'poi-lever', kind: 'lever', position: snapToValidGround(grid, { x: farBank.x + 6, z: farBank.z - 8 }, waterLevel, 0.8), name: 'Lever' });
    bp.pois.push({ id: 'poi-gate', kind: 'gate', position: snapToValidGround(grid, { x: farBank.x + 18, z: farBank.z - 2 }, waterLevel, 0.8), name: 'Gate' });
  }
  if (opts.quest) {
    bp.gameplay = {
      questId: 'quest-crystals', title: 'Gather the east crystals', titleKey: 'quest.eastCrystals.title', completeTextKey: 'quest.eastCrystals.complete', collectItem: 'crystal', collectCount: 3, rewardItem: 'gate-key',
      ...(opts.gate ? { leverPoiId: 'poi-lever', gatePoiId: 'poi-gate' } : {}),
    };
    bp.pois.push({ id: 'poi-quest', kind: 'quest', position: { x: village.x + 6, z: village.z - 4 }, name: 'Quest' });
  }
}

function harborLayout(bp: WorldBlueprint, rng: () => number): void {
  const size = bp.world.size;
  const lakeCenter = { x: Math.round(size * 0.2), z: Math.round((rng() - 0.5) * 16) };
  const lakeRadius = 34;
  bp.waterways.push({ id: 'lake-main', kind: 'lake', center: lakeCenter, radius: lakeRadius });
  const grid = generateTerrain(terrainParamsFor(bp));
  const waterLevel = bp.world.waterLevel ?? -2;
  // Settlement on the west shore: outside lake radius + settlement margin.
  const shoreRaw = { x: lakeCenter.x - lakeRadius - 26, z: lakeCenter.z };
  const village = snapToValidGround(grid, shoreRaw, waterLevel, 0.5);
  if (Math.hypot(village.x - lakeCenter.x, village.z - lakeCenter.z) < lakeRadius + 13 + 4) {
    village.x = lakeCenter.x - lakeRadius - 20;
  }
  const shorePoint = { x: lakeCenter.x - lakeRadius - 6, z: village.z };
  const northShore = snapToValidGround(grid, { x: lakeCenter.x - 10, z: lakeCenter.z - lakeRadius - 14 }, waterLevel, 0.8);
  const southShore = snapToValidGround(grid, { x: lakeCenter.x - 6, z: lakeCenter.z + lakeRadius + 14 }, waterLevel, 0.8);

  bp.settlements.push({ id: 'settlement-main', name: bp.name, center: village, radius: 26, buildingCount: 8, style: 'town' });
  bp.regions.push({ id: 'region-harbor', name: 'Harbor', kind: 'lakeshore', center: village, radius: 36 });
  bp.roads.push({ id: 'road-shore', width: 4, surface: 'stone', connects: ['settlement-main'], points: [village, shorePoint, northShore] });
  bp.roads.push({ id: 'road-south', width: 4, surface: 'dirt', points: [shorePoint, southShore] });
  bp.vegetation.push({ id: 'veg-north', kind: 'grove', center: northShore, radius: 22, density: 0.4, minWaterDistance: 6 });
  bp.vegetation.push({ id: 'veg-west', kind: 'forest', center: { x: village.x - 34, z: village.z - 20 }, radius: 26, density: 0.45, minWaterDistance: 6 });

  bp.pois.push({ id: 'poi-start', kind: 'playerStart', position: { x: village.x + 4, z: village.z }, yawDeg: 90, name: 'Start' });
  bp.pois.push({ id: 'poi-npc', kind: 'npc', position: snapToValidGround(grid, { x: village.x + 8, z: village.z + 6 }, waterLevel, 0.6), name: 'Harbor Master', nameKey: 'npc.harborMaster.name' });
  bp.pois.push({ id: 'poi-signpost', kind: 'signpost', position: shorePoint, name: 'Shore Sign' });
  bp.pois.push({ id: 'poi-crystal-1', kind: 'crystal', position: northShore, name: 'Crystal 1' });
  bp.pois.push({ id: 'poi-crystal-2', kind: 'crystal', position: southShore, name: 'Crystal 2' });
  bp.pois.push({ id: 'poi-crystal-3', kind: 'crystal', position: snapToValidGround(grid, { x: shorePoint.x - 4, z: shorePoint.z + 12 }, waterLevel, 0.8), name: 'Crystal 3' });
  bp.gameplay = { questId: 'quest-crystals', title: 'Crystals of the shore', titleKey: 'quest.shoreCrystals.title', completeTextKey: 'quest.shoreCrystals.complete', collectItem: 'crystal', collectCount: 3, rewardItem: 'harbor-badge' };
  bp.pois.push({ id: 'poi-quest', kind: 'quest', position: { x: village.x + 6, z: village.z - 4 }, name: 'Quest' });
}

function plainsLayout(bp: WorldBlueprint, rng: () => number): void {
  const size = bp.world.size;
  const grid = generateTerrain(terrainParamsFor(bp));
  const waterLevel = bp.world.waterLevel ?? -2;
  const town = snapToValidGround(grid, { x: Math.round((rng() - 0.5) * 12), z: Math.round((rng() - 0.5) * 12) }, waterLevel, 0.5);
  const north = snapToValidGround(grid, { x: town.x + Math.round((rng() - 0.5) * 10), z: town.z - Math.round(size * 0.3) }, waterLevel, 0.8);
  const east = snapToValidGround(grid, { x: town.x + Math.round(size * 0.3), z: town.z + Math.round((rng() - 0.5) * 10) }, waterLevel, 0.8);
  const west = snapToValidGround(grid, { x: town.x - Math.round(size * 0.3), z: town.z }, waterLevel, 0.8);

  bp.settlements.push({ id: 'settlement-main', name: bp.name, center: town, radius: 30, buildingCount: 10, style: 'town' });
  bp.regions.push({ id: 'region-town', name: 'Town', kind: 'village', center: town, radius: 40 });
  bp.regions.push({ id: 'region-north-forest', name: 'North Forest', kind: 'forest', center: north, radius: 38 });
  bp.roads.push({ id: 'road-north', width: 4, surface: 'dirt', connects: ['settlement-main'], points: [town, north] });
  bp.roads.push({ id: 'road-east', width: 4, surface: 'dirt', points: [town, east] });
  bp.roads.push({ id: 'road-west', width: 4, surface: 'dirt', points: [town, west] });
  bp.vegetation.push({ id: 'veg-north', kind: 'forest', center: north, radius: 34, density: 0.55 });
  bp.vegetation.push({ id: 'veg-east', kind: 'grove', center: east, radius: 20, density: 0.35 });

  bp.pois.push({ id: 'poi-start', kind: 'playerStart', position: { x: town.x + 4, z: town.z }, yawDeg: 0, name: 'Start' });
  bp.pois.push({ id: 'poi-npc', kind: 'npc', position: snapToValidGround(grid, { x: town.x + 8, z: town.z + 6 }, waterLevel, 0.6), name: 'Mayor', nameKey: 'npc.mayor.name' });
  bp.pois.push({ id: 'poi-crystal-1', kind: 'crystal', position: north, name: 'Crystal 1' });
  bp.pois.push({ id: 'poi-crystal-2', kind: 'crystal', position: east, name: 'Crystal 2' });
  bp.pois.push({ id: 'poi-crystal-3', kind: 'crystal', position: west, name: 'Crystal 3' });
  bp.gameplay = { questId: 'quest-crystals', title: 'Crystals of the crossroads', titleKey: 'quest.crossroadsCrystals.title', completeTextKey: 'quest.crossroadsCrystals.complete', collectItem: 'crystal', collectCount: 3, rewardItem: 'town-medal' };
  bp.pois.push({ id: 'poi-quest', kind: 'quest', position: { x: town.x + 6, z: town.z - 4 }, name: 'Quest' });
}

export function buildPresetBlueprint(templateId: PresetTemplateId, opts: PresetOptions = {}): WorldBlueprint {
  const bp = baseBlueprint(templateId, opts);
  const rng = mulberry32(bp.seed * 7919 + 13);
  switch (templateId) {
    case 'island':
      riverLayout(bp, rng, { settlementStyle: 'village', buildings: 6, quest: true, gate: false });
      break;
    case 'canyon':
      riverLayout(bp, rng, { settlementStyle: 'town', buildings: 8, quest: true, gate: true });
      break;
    case 'harbor':
      harborLayout(bp, rng);
      break;
    case 'plains':
      plainsLayout(bp, rng);
      break;
  }
  return bp;
}
