// M5 demonstration world blueprint: village + river + bridge + road network
// + east forest + north mountains, with a playable chain (lever -> gate ->
// bridge -> 3 crystals -> quest reward) driven by an M14 graph.
// Archived to docs/evidence/m5/demo-blueprint.json for reproducibility.
import { BLUEPRINT_FORMAT, BLUEPRINT_FORMAT_VERSION, type WorldBlueprint } from './blueprint.js';

export function demoBlueprint(): WorldBlueprint {
  return {
    format: BLUEPRINT_FORMAT,
    formatVersion: BLUEPRINT_FORMAT_VERSION,
    blueprintId: 'demo-world',
    name: 'Demo World: Village & East Forest',
    version: 1,
    seed: 42,
    world: { size: 256, terrainPreset: 'hills', amplitude: 14, waterLevel: -2, cellSize: 2 },
    regions: [
      { id: 'region-village', name: 'Village', kind: 'village', center: { x: -45, z: 0 }, radius: 36 },
      { id: 'region-river', name: 'River', kind: 'custom', center: { x: 20, z: 0 }, radius: 30 },
      { id: 'region-forest', name: 'East Forest', kind: 'forest', center: { x: 70, z: -8 }, radius: 44 },
      { id: 'region-mountains', name: 'North Mountains', kind: 'mountains', center: { x: -10, z: -85 }, radius: 40 },
    ],
    waterways: [
      {
        id: 'river-main', kind: 'river', width: 7,
        points: [
          { x: 26, z: -120 }, { x: 14, z: -60 }, { x: 20, z: 0 }, { x: 26, z: 60 }, { x: 16, z: 120 },
        ],
      },
    ],
    roads: [
      {
        id: 'road-main', width: 5, surface: 'stone',
        points: [{ x: -45, z: 0 }, { x: -5, z: 0 }, { x: 8, z: 0 }, { x: 32, z: -2 }, { x: 60, z: -4 }],
        connects: ['village', 'player-start'],
      },
      {
        id: 'road-north', width: 4, surface: 'dirt',
        points: [{ x: -45, z: 0 }, { x: -30, z: -40 }, { x: -12, z: -78 }],
        connects: ['village'],
      },
    ],
    bridges: [
      { id: 'bridge-main', from: { x: 11, z: 0 }, to: { x: 29, z: -1 }, width: 5 },
    ],
    settlements: [
      { id: 'village', name: 'Village', center: { x: -45, z: 0 }, radius: 26, buildingCount: 6, style: 'village' },
    ],
    vegetation: [
      { id: 'forest-east', kind: 'forest', center: { x: 70, z: -8 }, radius: 36, density: 0.65, maxSlope: 0.7, minWaterDistance: 6 },
      { id: 'grove-west', kind: 'mixed', center: { x: -70, z: 22 }, radius: 22, density: 0.4, maxSlope: 0.7, minWaterDistance: 6 },
      { id: 'rocks-north', kind: 'rocks', center: { x: -10, z: -85 }, radius: 30, density: 0.5, maxSlope: 1.2, minWaterDistance: 4 },
    ],
    pois: [
      { id: 'player-start', kind: 'playerStart', position: { x: -41, z: 6 }, yawDeg: 90 },
      { id: 'elder', kind: 'npc', position: { x: -45, z: -3 }, name: 'Elder', nameKey: 'npc.elder.name' },
      { id: 'signpost-bridge', kind: 'signpost', position: { x: 2, z: 3 }, name: 'To the east forest' },
      { id: 'lever-bridge', kind: 'lever', position: { x: 9, z: -3 } },
      { id: 'gate-bridge', kind: 'gate', position: { x: 31, z: -1 } },
      { id: 'crystal-1', kind: 'crystal', position: { x: 64, z: -10 } },
      { id: 'crystal-2', kind: 'crystal', position: { x: 74, z: 2 } },
      { id: 'crystal-3', kind: 'crystal', position: { x: 60, z: 8 } },
    ],
    gameplay: {
      questId: 'crystal-quest', title: 'Gather the east crystals', titleKey: 'quest.eastCrystals.title', completeTextKey: 'quest.eastCrystals.complete',
      collectItem: 'crystal', collectCount: 3, rewardItem: 'star',
      leverPoiId: 'lever-bridge', gatePoiId: 'gate-bridge',
    },
    assetPolicy: { mode: 'noncommercial', useGeneratedBuildings: true, allowLibraryAssets: true },
    constraints: [{ kind: 'maxSettlementSlope', value: 0.55 }],
  };
}
