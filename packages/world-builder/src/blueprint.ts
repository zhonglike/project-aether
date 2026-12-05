// M5 World Blueprint: the structured plan between AI planning and scene
// execution (review #15). A blueprint is DATA: planners (rule-based, LLM,
// agent channel) produce blueprints; only the world executor consumes them,
// and it writes exclusively through M0 command transactions. Nothing in the
// planning layer has a SceneStore write path (asserted in tests).
//
// Format rules mirror the scene format: schema-versioned, unknown fields
// preserved through round-trips, hard size/count caps so untrusted planner
// output (LLM / agent files) can be validated before it can do anything.
import { canonicalJson, sha256Hex, type TerrainPreset } from '@aether/engine-core';

export const BLUEPRINT_FORMAT = 'aether-world-blueprint';
export const BLUEPRINT_FORMAT_VERSION = 1;
export const MAX_BLUEPRINT_BYTES = 512 * 1024;

export const BLUEPRINT_CAPS = {
  regions: 64,
  waterways: 64,
  roads: 128,
  bridges: 64,
  settlements: 32,
  vegetation: 128,
  pois: 512,
  pathPoints: 256,
  constraints: 64,
} as const;

export interface BlueprintPoint { x: number; z: number }

export interface BlueprintRegion {
  id: string;
  name: string;
  kind: 'village' | 'forest' | 'mountains' | 'plain' | 'lakeshore' | 'custom';
  center: BlueprintPoint;
  radius: number;
  [unknown: string]: unknown;
}

export type BlueprintWaterway =
  | { id: string; kind: 'river'; points: BlueprintPoint[]; width: number; [unknown: string]: unknown }
  | { id: string; kind: 'lake'; center: BlueprintPoint; radius: number; [unknown: string]: unknown };

export interface BlueprintRoad {
  id: string;
  points: BlueprintPoint[];
  width: number;
  surface: string;
  /** Settlement/POI ids this road is intended to connect (validator input). */
  connects?: string[];
  [unknown: string]: unknown;
}

export interface BlueprintBridge {
  id: string;
  from: BlueprintPoint;
  to: BlueprintPoint;
  width: number;
  [unknown: string]: unknown;
}

export interface BlueprintSettlement {
  id: string;
  name: string;
  center: BlueprintPoint;
  radius: number;
  buildingCount: number;
  style: 'village' | 'town';
  [unknown: string]: unknown;
}

export interface BlueprintVegetationZone {
  id: string;
  kind: 'forest' | 'grove' | 'rocks' | 'mixed';
  center: BlueprintPoint;
  radius: number;
  /** 0..1 placement density (fraction of candidate slots filled). */
  density: number;
  maxSlope?: number;
  minWaterDistance?: number;
  [unknown: string]: unknown;
}

export type BlueprintPoiKind = 'playerStart' | 'quest' | 'crystal' | 'lever' | 'gate' | 'npc' | 'signpost';

export interface BlueprintPoi {
  id: string;
  kind: BlueprintPoiKind;
  position: BlueprintPoint;
  yawDeg?: number;
  name?: string;
  /** M35: localization key for an NPC display name (literal name is fallback). */
  nameKey?: string;
  [unknown: string]: unknown;
}

export interface BlueprintGameplay {
  questId: string;
  title: string;
  /** M35: localization key for the quest title (literal title is fallback). */
  titleKey?: string;
  /** M35: localization key for the quest-complete script message. */
  completeTextKey?: string;
  collectItem: string;
  collectCount: number;
  rewardItem: string;
  leverPoiId?: string;
  gatePoiId?: string;
  [unknown: string]: unknown;
}

export interface BlueprintConstraint {
  kind: string;
  value?: number;
  [unknown: string]: unknown;
}

export interface WorldBlueprint {
  format: typeof BLUEPRINT_FORMAT;
  formatVersion: number;
  blueprintId: string;
  name: string;
  version: number;
  seed: number;
  world: {
    /** World extent in meters (square, centered on origin). */
    size: number;
    terrainPreset: TerrainPreset;
    amplitude: number;
    waterLevel?: number;
    cellSize?: number;
  };
  regions: BlueprintRegion[];
  waterways: BlueprintWaterway[];
  roads: BlueprintRoad[];
  bridges: BlueprintBridge[];
  settlements: BlueprintSettlement[];
  vegetation: BlueprintVegetationZone[];
  pois: BlueprintPoi[];
  gameplay?: BlueprintGameplay;
  assetPolicy: {
    mode: 'commercial' | 'noncommercial';
    useGeneratedBuildings: boolean;
    allowLibraryAssets: boolean;
  };
  constraints: BlueprintConstraint[];
  [unknown: string]: unknown;
}

export interface ParseBlueprintResult {
  ok: boolean;
  blueprint?: WorldBlueprint;
  errors: string[];
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
function checkPoint(v: unknown, label: string, errors: string[]): void {
  if (!isObj(v) || !isFiniteNum(v['x']) || !isFiniteNum(v['z'])) errors.push(`${label} must be a point {x,z} of finite numbers`);
}
function checkPath(v: unknown, label: string, errors: string[]): void {
  if (!Array.isArray(v) || v.length < 2) { errors.push(`${label} must be a path of at least 2 points`); return; }
  if (v.length > BLUEPRINT_CAPS.pathPoints) errors.push(`${label} exceeds ${BLUEPRINT_CAPS.pathPoints} points`);
  v.forEach((p, i) => checkPoint(p, `${label}[${i}]`, errors));
}

/**
 * Parse + structurally validate untrusted blueprint input. Unknown fields
 * are preserved (the returned blueprint is the input object with defaults
 * filled for known collections). Semantic/spatial checks live in
 * validateBlueprint; this layer only guarantees shape + caps.
 */
export function parseBlueprint(input: unknown): ParseBlueprintResult {
  const errors: string[] = [];
  if (!isObj(input)) return { ok: false, errors: ['blueprint must be an object'] };
  let serialized = '';
  try { serialized = JSON.stringify(input); } catch { return { ok: false, errors: ['blueprint is not JSON-serializable'] }; }
  if (serialized.length > MAX_BLUEPRINT_BYTES) {
    return { ok: false, errors: [`blueprint exceeds ${MAX_BLUEPRINT_BYTES} bytes (${serialized.length})`] };
  }
  if (input['format'] !== BLUEPRINT_FORMAT) errors.push(`format must be ${BLUEPRINT_FORMAT}`);
  if (input['formatVersion'] !== BLUEPRINT_FORMAT_VERSION) errors.push(`formatVersion must be ${BLUEPRINT_FORMAT_VERSION}`);
  if (typeof input['blueprintId'] !== 'string' || !input['blueprintId']) errors.push('blueprintId required');
  if (typeof input['name'] !== 'string' || !input['name']) errors.push('name required');
  if (!isFiniteNum(input['seed']) || !Number.isInteger(input['seed'])) errors.push('seed must be an integer');
  if (input['version'] !== undefined && (!isFiniteNum(input['version']) || (input['version'] as number) < 1)) errors.push('version must be >= 1');

  const world = input['world'];
  if (!isObj(world)) errors.push('world required');
  else {
    if (!isFiniteNum(world['size']) || (world['size'] as number) < 32 || (world['size'] as number) > 1024) errors.push('world.size must be 32..1024');
    if (!['plains', 'hills', 'mountains', 'canyon', 'island', 'valley'].includes(String(world['terrainPreset']))) errors.push('world.terrainPreset invalid');
    if (!isFiniteNum(world['amplitude']) || (world['amplitude'] as number) < 0 || (world['amplitude'] as number) > 200) errors.push('world.amplitude must be 0..200');
    if (world['waterLevel'] !== undefined && !isFiniteNum(world['waterLevel'])) errors.push('world.waterLevel must be a finite number');
    if (world['cellSize'] !== undefined && (!isFiniteNum(world['cellSize']) || (world['cellSize'] as number) <= 0)) errors.push('world.cellSize must be positive');
  }

  const collections: [string, number][] = [
    ['regions', BLUEPRINT_CAPS.regions], ['waterways', BLUEPRINT_CAPS.waterways],
    ['roads', BLUEPRINT_CAPS.roads], ['bridges', BLUEPRINT_CAPS.bridges],
    ['settlements', BLUEPRINT_CAPS.settlements], ['vegetation', BLUEPRINT_CAPS.vegetation],
    ['pois', BLUEPRINT_CAPS.pois], ['constraints', BLUEPRINT_CAPS.constraints],
  ];
  for (const [key, cap] of collections) {
    const v = input[key];
    if (v === undefined) continue;
    if (!Array.isArray(v)) { errors.push(`${key} must be an array`); continue; }
    if (v.length > cap) errors.push(`${key} exceeds cap ${cap}`);
  }

  const ids = new Set<string>();
  const checkId = (item: unknown, label: string) => {
    if (!isObj(item) || typeof item['id'] !== 'string' || !item['id']) { errors.push(`${label} requires a string id`); return; }
    if (ids.has(item['id'])) errors.push(`duplicate id ${item['id']}`);
    ids.add(item['id']);
  };
  const arr = (key: string): unknown[] => (Array.isArray(input[key]) ? (input[key] as unknown[]) : []);

  for (const r of arr('regions')) {
    checkId(r, 'region');
    if (isObj(r)) {
      checkPoint(r['center'], `region ${String(r['id'])}.center`, errors);
      if (!isFiniteNum(r['radius']) || (r['radius'] as number) <= 0) errors.push(`region ${String(r['id'])}.radius must be positive`);
    }
  }
  for (const w of arr('waterways')) {
    checkId(w, 'waterway');
    if (!isObj(w)) continue;
    if (w['kind'] === 'river') {
      checkPath(w['points'], `river ${String(w['id'])}.points`, errors);
      if (!isFiniteNum(w['width']) || (w['width'] as number) <= 0) errors.push(`river ${String(w['id'])}.width must be positive`);
    } else if (w['kind'] === 'lake') {
      checkPoint(w['center'], `lake ${String(w['id'])}.center`, errors);
      if (!isFiniteNum(w['radius']) || (w['radius'] as number) <= 0) errors.push(`lake ${String(w['id'])}.radius must be positive`);
    } else errors.push(`waterway ${String(w['id'])}.kind must be river|lake`);
  }
  for (const r of arr('roads')) {
    checkId(r, 'road');
    if (isObj(r)) {
      checkPath(r['points'], `road ${String(r['id'])}.points`, errors);
      if (!isFiniteNum(r['width']) || (r['width'] as number) <= 0) errors.push(`road ${String(r['id'])}.width must be positive`);
    }
  }
  for (const b of arr('bridges')) {
    checkId(b, 'bridge');
    if (isObj(b)) {
      checkPoint(b['from'], `bridge ${String(b['id'])}.from`, errors);
      checkPoint(b['to'], `bridge ${String(b['id'])}.to`, errors);
      if (!isFiniteNum(b['width']) || (b['width'] as number) <= 0) errors.push(`bridge ${String(b['id'])}.width must be positive`);
    }
  }
  for (const s of arr('settlements')) {
    checkId(s, 'settlement');
    if (isObj(s)) {
      checkPoint(s['center'], `settlement ${String(s['id'])}.center`, errors);
      if (!isFiniteNum(s['radius']) || (s['radius'] as number) <= 0) errors.push(`settlement ${String(s['id'])}.radius must be positive`);
      if (!isFiniteNum(s['buildingCount']) || (s['buildingCount'] as number) < 0 || (s['buildingCount'] as number) > 200) errors.push(`settlement ${String(s['id'])}.buildingCount must be 0..200`);
    }
  }
  for (const v of arr('vegetation')) {
    checkId(v, 'vegetation');
    if (isObj(v)) {
      checkPoint(v['center'], `vegetation ${String(v['id'])}.center`, errors);
      if (!isFiniteNum(v['radius']) || (v['radius'] as number) <= 0) errors.push(`vegetation ${String(v['id'])}.radius must be positive`);
      if (!isFiniteNum(v['density']) || (v['density'] as number) < 0 || (v['density'] as number) > 1) errors.push(`vegetation ${String(v['id'])}.density must be 0..1`);
    }
  }
  const poiKinds = ['playerStart', 'quest', 'crystal', 'lever', 'gate', 'npc', 'signpost'];
  for (const p of arr('pois')) {
    checkId(p, 'poi');
    if (isObj(p)) {
      if (!poiKinds.includes(String(p['kind']))) errors.push(`poi ${String(p['id'])}.kind invalid`);
      checkPoint(p['position'], `poi ${String(p['id'])}.position`, errors);
    }
  }
  const policy = input['assetPolicy'];
  if (policy !== undefined) {
    if (!isObj(policy)) errors.push('assetPolicy must be an object');
    else if (policy['mode'] !== undefined && !['commercial', 'noncommercial'].includes(String(policy['mode']))) errors.push('assetPolicy.mode invalid');
  }
  const gameplay = input['gameplay'];
  if (gameplay !== undefined) {
    if (!isObj(gameplay)) errors.push('gameplay must be an object');
    else {
      if (typeof gameplay['questId'] !== 'string' || !gameplay['questId']) errors.push('gameplay.questId required');
      if (gameplay['titleKey'] !== undefined && (typeof gameplay['titleKey'] !== 'string' || !gameplay['titleKey'])) errors.push('gameplay.titleKey must be a non-empty string');
      if (gameplay['completeTextKey'] !== undefined && (typeof gameplay['completeTextKey'] !== 'string' || !gameplay['completeTextKey'])) errors.push('gameplay.completeTextKey must be a non-empty string');
      if (!isFiniteNum(gameplay['collectCount']) || (gameplay['collectCount'] as number) < 1) errors.push('gameplay.collectCount must be >= 1');
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  const bp = input as unknown as WorldBlueprint;
  bp.version = typeof bp.version === 'number' ? bp.version : 1;
  bp.regions ??= [];
  bp.waterways ??= [];
  bp.roads ??= [];
  bp.bridges ??= [];
  bp.settlements ??= [];
  bp.vegetation ??= [];
  bp.pois ??= [];
  bp.constraints ??= [];
  bp.assetPolicy = {
    mode: bp.assetPolicy?.mode ?? 'noncommercial',
    useGeneratedBuildings: bp.assetPolicy?.useGeneratedBuildings ?? true,
    allowLibraryAssets: bp.assetPolicy?.allowLibraryAssets ?? true,
  };
  return { ok: true, blueprint: bp, errors: [] };
}

/** Content hash of a blueprint (canonical JSON; version field excluded so
 * re-saving identical content keeps the same generation identity). */
export function blueprintHash(bp: WorldBlueprint): string {
  const { version: _v, ...rest } = bp;
  return sha256Hex(canonicalJson(rest));
}

/** Terrain grid parameters the executor will use (single source of truth). */
export function terrainParamsFor(bp: WorldBlueprint): {
  seed: number; preset: TerrainPreset; width: number; depth: number;
  cellSize: number; amplitude: number; originX: number; originZ: number; waterLevel?: number;
} {
  const cellSize = bp.world.cellSize ?? 2;
  const cells = Math.max(2, Math.min(1025, Math.round(bp.world.size / cellSize) + 1));
  return {
    seed: bp.seed,
    preset: bp.world.terrainPreset,
    width: cells,
    depth: cells,
    cellSize,
    amplitude: bp.world.amplitude,
    originX: -bp.world.size / 2,
    originZ: -bp.world.size / 2,
    ...(bp.world.waterLevel !== undefined ? { waterLevel: bp.world.waterLevel } : {}),
  };
}
