// M5 world generation executor: Blueprint -> scene, deterministically.
//
// Hard rules (review #15):
// - Generation is ONE M0 command transaction: all-or-nothing, one undo
//   removes the whole world. Zero pollution on failure is guaranteed by
//   the M0 transaction itself (precompute on a cloned view; state swaps
//   only after the WAL append succeeds). A legacy scratch dry-run is
//   available via deps.dryRun for diagnostics (M26/TD-032: it duplicated
//   the full command execution, so it is no longer the default).
// - Deterministic: same blueprint + seed -> same commands -> same scene
//   hash. Entity ids and the transaction id derive from the blueprint hash
//   (re-submitting the same blueprint is idempotent, not duplicated).
// - AI/LLM never writes SceneStore: this module only submits commands.
// - Assets come through M16 + M36 gates (WorldAssetSourcer); placement is
//   terrain-aware against a mirror grid that applies the same terrain
//   mutations the commands will, in the same order.
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, builtinRegistry,
  MemoryPersistence, applyBrush, bridgeDeckHeight, carveChannel, flattenBasin,
  flattenPath, flattenRect, generateTerrain, mulberry32, sampleHeight,
  sampleSlope, type TerrainGrid,
} from '@aether/engine-core';
import type { LibraryStore } from '@aether/asset-library';
import {
  blueprintHash, parseBlueprint, terrainParamsFor,
  type BlueprintPoint, type WorldBlueprint,
} from './blueprint.js';
import { hasErrors, pathCrossing, distToPath, validateAgainstTerrain, validateBlueprint, type BlueprintIssue } from './validate.js';
import { WorldAssetSourcer, type AssetSourcingReport, type SourcedAsset } from './assets.js';

export class WorldGenerationError extends Error {
  constructor(public code: string, message: string, public issues: BlueprintIssue[] = []) {
    super(message);
    this.name = 'WorldGenerationError';
  }
}

export interface WorldGenerationDeps {
  executor: CommandExecutor;
  library: LibraryStore;
  readAssetBytes: (assetId: string) => Uint8Array | null;
  actor: string;
  /** M26: stage timing sink (stage name, elapsed ms). Called once per stage. */
  onStage?: (stage: string, ms: number) => void;
  /** M26/TD-032: run the legacy scratch dry-run before the real submit.
   * Default false: the M0 transaction is atomic (precompute on a cloned
   * view, state swaps only after WAL append), so a rejected submit
   * already leaves the scene untouched; the dry-run re-executed every
   * command a second time (and without asset-ref validation, i.e.
   * weaker than the real submit). Kept as an opt-in diagnostic. */
  dryRun?: boolean;
}

export interface WorldGenerationReport {
  blueprintId: string;
  blueprintVersion: number;
  blueprintHash: string;
  transactionId: string;
  revision: number;
  sceneHash: string;
  commandCount: number;
  entityCount: number;
  counts: { buildings: number; vegetation: number; rocks: number; roads: number; bridges: number; pois: number };
  assetReport: AssetSourcingReport;
  warnings: string[];
  /** M26: per-stage wall times in ms (parse-validate, terrain-mirror,
   * asset-sourcing, placement, dry-run, commit, finalize). */
  timings: Record<string, number>;
}

interface Cmd { type: string; params: Record<string, unknown> }

function dist(a: BlueprintPoint, b: BlueprintPoint): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function pointAlong(a: BlueprintPoint, b: BlueprintPoint, t: number): BlueprintPoint {
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
}

/** Split a polyline at parameter positions of river crossings. */
function splitRoadAtRivers(
  road: BlueprintPoint[],
  rivers: { id: string; points: BlueprintPoint[]; width: number }[],
  explicitBridges: { id: string; from: BlueprintPoint; to: BlueprintPoint; width: number }[] = [],
): { segments: BlueprintPoint[][]; bridges: { from: BlueprintPoint; to: BlueprintPoint; riverId: string; explicitId?: string }[] } {
  const crossings: { segIndex: number; t: number; at: BlueprintPoint; riverId: string; riverWidth: number }[] = [];
  for (const river of rivers) {
    for (let i = 1; i < road.length; i++) {
      const a = road[i - 1]!, b = road[i]!;
      for (let j = 1; j < river.points.length; j++) {
        const c = river.points[j - 1]!, d = river.points[j]!;
        const r = { x: b.x - a.x, z: b.z - a.z };
        const s = { x: d.x - c.x, z: d.z - c.z };
        const denom = r.x * s.z - r.z * s.x;
        if (Math.abs(denom) < 1e-9) continue;
        const t = ((c.x - a.x) * s.z - (c.z - a.z) * s.x) / denom;
        const u = ((c.x - a.x) * r.z - (c.z - a.z) * r.x) / denom;
        if (t < 0 || t > 1 || u < 0 || u > 1) continue;
        crossings.push({ segIndex: i - 1, t, at: pointAlong(a, b, t), riverId: river.id, riverWidth: river.width });
      }
    }
  }
  if (crossings.length === 0) return { segments: [road], bridges: [] };
  crossings.sort((x, y) => x.segIndex - y.segIndex || x.t - y.t);

  const bridges: { from: BlueprintPoint; to: BlueprintPoint; riverId: string; explicitId?: string }[] = [];
  const segments: BlueprintPoint[][] = [];
  let current: BlueprintPoint[] = [road[0]!];
  let ci = 0;
  for (let i = 1; i < road.length; i++) {
    const a = road[i - 1]!, b = road[i]!;
    const segLen = dist(a, b) || 1;
    while (ci < crossings.length && crossings[ci]!.segIndex === i - 1) {
      const c = crossings[ci]!;
      // An explicit bridge near this crossing owns it: the road ends exactly
      // at its endpoints instead of growing a duplicate auto bridge.
      const explicit = explicitBridges.find((eb) => distToPath(c.at, [eb.from, eb.to]) < 6);
      let from: BlueprintPoint, to: BlueprintPoint;
      if (explicit) {
        const dir = { x: b.x - a.x, z: b.z - a.z };
        const dot = (explicit.to.x - explicit.from.x) * dir.x + (explicit.to.z - explicit.from.z) * dir.z;
        from = dot >= 0 ? explicit.from : explicit.to;
        to = dot >= 0 ? explicit.to : explicit.from;
      } else {
        const halfSpan = c.riverWidth / 2 + 2.5;
        from = pointAlong(a, b, Math.max(0, c.t - halfSpan / segLen));
        to = pointAlong(a, b, Math.min(1, c.t + halfSpan / segLen));
      }
      current.push(from);
      segments.push(current);
      bridges.push({ from, to, riverId: c.riverId, ...(explicit ? { explicitId: explicit.id } : {}) });
      current = [to];
      ci++;
    }
    current.push(b);
  }
  segments.push(current);
  return { segments: segments.filter((s) => s.length >= 2 && dist(s[0]!, s[s.length - 1]!) > 0.5), bridges };
}

export async function generateWorld(deps: WorldGenerationDeps, input: WorldBlueprint | unknown): Promise<WorldGenerationReport> {
  // M26 stage timing: cumulative per-stage wall time, reported in the
  // generation report and streamed to deps.onStage when provided.
  const timings: Record<string, number> = {};
  let stageStart = performance.now();
  const stage = (name: string) => {
    const now = performance.now();
    timings[name] = (timings[name] ?? 0) + (now - stageStart);
    deps.onStage?.(name, timings[name]!);
    stageStart = now;
  };
  const parsed = parseBlueprint(input);
  if (!parsed.ok || !parsed.blueprint) {
    throw new WorldGenerationError('BLUEPRINT_INVALID', `blueprint rejected: ${parsed.errors.join('; ')}`);
  }
  const bp = parsed.blueprint;
  const staticIssues = validateBlueprint(bp);
  if (hasErrors(staticIssues)) {
    throw new WorldGenerationError('BLUEPRINT_INVALID', 'blueprint failed spatial validation', staticIssues);
  }
  const warnings = staticIssues.filter((i) => i.severity === 'warning').map((i) => `${i.code}: ${i.message}`);

  const hash = blueprintHash(bp);
  const prefix = `wb-${hash.slice(0, 8)}`;
  const txId = `world-${hash.slice(0, 16)}`;
  const rng = mulberry32(bp.seed * 2654435761 % 4294967296);

  // Terrain mirror: same mutations, same order as the commands below.
  const tParams = terrainParamsFor(bp);
  const grid: TerrainGrid = generateTerrain(tParams);
  const terrainIssues = validateAgainstTerrain(bp, grid);
  if (hasErrors(terrainIssues)) {
    throw new WorldGenerationError('BLUEPRINT_TERRAIN', 'blueprint failed terrain-aware validation', terrainIssues);
  }
  warnings.push(...terrainIssues.filter((i) => i.severity === 'warning').map((i) => `${i.code}: ${i.message}`));
  const waterLevel = bp.world.waterLevel ?? grid.waterLevel ?? -Infinity;
  stage('parse-validate+terrain-mirror');

  const sourcer = new WorldAssetSourcer(deps.library, deps.readAssetBytes, bp.assetPolicy.mode);
  // M26: attribute time spent inside asset sourcing (M36 generation +
  // quality gate + library lookup) separately from placement math.
  let assetMs = 0;
  const timedAsset = <T>(fn: () => T): T => {
    const s = performance.now();
    const out = fn();
    assetMs += performance.now() - s;
    return out;
  };
  const cmds: Cmd[] = [];
  const counts = { buildings: 0, vegetation: 0, rocks: 0, roads: 0, bridges: 0, pois: 0 };

  // 1) Terrain.
  cmds.push({ type: 'terrain.generate', params: { ...tParams } });

  // 2) Settlement pads (flatten), mirrored.
  const padHeight = new Map<string, number>();
  for (const s of bp.settlements) {
    const h = sampleHeight(grid, s.center.x, s.center.z);
    padHeight.set(s.id, h);
    const brush = { mode: 'flatten' as const, cx: s.center.x, cz: s.center.z, radius: s.radius * 1.15, strength: 1, targetHeight: h };
    applyBrush(grid, brush);
    applyBrush(grid, brush);
    cmds.push({ type: 'terrain.brush', params: { ...brush } });
    cmds.push({ type: 'terrain.brush', params: { ...brush } });
  }

  // 3) Waterways, mirrored.
  const rivers = bp.waterways.filter((w): w is Extract<typeof w, { kind: 'river' }> => w.kind === 'river');
  for (const w of bp.waterways) {
    if (w.kind === 'river') {
      carveChannel(grid, w.points, w.width, 2.2);
      cmds.push({ type: 'world.buildRiver', params: { entityId: `${prefix}-river-${w.id}`, name: w.id, points: w.points, width: w.width } });
    } else {
      const floor = sampleHeight(grid, w.center.x, w.center.z) - 2.5;
      flattenBasin(grid, w.center.x, w.center.z, w.radius, floor, 1);
      cmds.push({ type: 'world.buildLake', params: { entityId: `${prefix}-lake-${w.id}`, name: w.id, cx: w.center.x, cz: w.center.z, radius: w.radius } });
    }
  }

  // 4) Roads (split at rivers) + bridges, mirrored.
  const bridgeSpecs: { id: string; from: BlueprintPoint; to: BlueprintPoint; width: number }[] = [];
  for (const road of bp.roads) {
    const { segments, bridges } = splitRoadAtRivers(road.points, rivers, bp.bridges);
    segments.forEach((seg, i) => {
      flattenPath(grid, seg, road.width, Math.max(1, road.width * 0.6));
      cmds.push({
        type: 'world.buildRoad',
        params: { entityId: `${prefix}-road-${road.id}-s${i}`, name: road.id, points: seg, width: road.width, surface: road.surface },
      });
      counts.roads++;
    });
    bridges.forEach((b, i) => bridgeSpecs.push({ id: b.explicitId ?? `${road.id}-x${i}`, from: b.from, to: b.to, width: road.width }));
  }
  const consumedExplicit = new Set(bridgeSpecs.map((b) => b.id));
  for (const b of bp.bridges) if (!consumedExplicit.has(b.id)) bridgeSpecs.push({ id: b.id, from: b.from, to: b.to, width: b.width });
  const seenBridge = new Set<string>();
  for (const b of bridgeSpecs) {
    const key = `${b.from.x.toFixed(1)},${b.from.z.toFixed(1)}->${b.to.x.toFixed(1)},${b.to.z.toFixed(1)}`;
    if (seenBridge.has(key)) continue;
    seenBridge.add(key);
    // Mirror world.buildBridge terrain work.
    const deckHeight = bridgeDeckHeight(grid, b.from, b.to);
    const len = dist(b.from, b.to) || 1;
    const dx = (b.to.x - b.from.x) / len, dz = (b.to.z - b.from.z) / len;
    const rot = Math.atan2(dx, dz);
    flattenPath(grid, [{ x: b.from.x - dx * 14, z: b.from.z - dz * 14 }, b.from], b.width + 1, 2);
    flattenPath(grid, [b.to, { x: b.to.x + dx * 14, z: b.to.z + dz * 14 }], b.width + 1, 2);
    flattenRect(grid, b.from.x - dx * 2, b.from.z - dz * 2, b.width / 2 + 0.5, 2.5, rot, deckHeight - 0.05, 5);
    flattenRect(grid, b.to.x + dx * 2, b.to.z + dz * 2, b.width / 2 + 0.5, 2.5, rot, deckHeight - 0.05, 5);
    cmds.push({
      type: 'world.buildBridge',
      params: { entityId: `${prefix}-bridge-${b.id}`, name: b.id, from: b.from, to: b.to, width: b.width },
    });
    counts.bridges++;
  }

  const groundY = (x: number, z: number): number => sampleHeight(grid, x, z);
  const footprintY = (x: number, z: number, half: number, sink: number): number => {
    let max = -Infinity;
    for (const fx of [-0.9, 0, 0.9]) for (const fz of [-0.9, 0, 0.9]) {
      max = Math.max(max, sampleHeight(grid, x + fx * half, z + fz * half));
    }
    return max - sink;
  };

  // 5) Buildings per settlement.
  const houseVariants: SourcedAsset[] = [];
  if (bp.assetPolicy.useGeneratedBuildings) {
    for (let v = 0; v < 3; v++) {
      const asset = timedAsset(() => sourcer.generateAsset('house', {
        width: 5 + v, depth: 4.5 + v * 0.5, wallHeight: 2.8 + v * 0.3,
        roofHeight: 1.6 + v * 0.3, roofStyle: v === 2 ? 'flat' : 'gable',
        windows: 2 + v, seed: bp.seed * 10 + v,
      }, `world-house-v${v + 1}`));
      if (asset) houseVariants.push(asset);
    }
  }
  let libraryHouse: SourcedAsset | null = null;
  if (bp.assetPolicy.allowLibraryAssets) {
    libraryHouse = timedAsset(() => sourcer.findLibraryAsset({ category: 'architecture' }));
    if (!libraryHouse && houseVariants.length > 0) {
      sourcer.report.fallbacks.push('no eligible library building asset; used M36 generated houses');
    }
  }
  const buildingAssets = libraryHouse ? [libraryHouse, ...houseVariants] : houseVariants;
  if (bp.settlements.some((s) => s.buildingCount > 0) && buildingAssets.length === 0) {
    // No gated asset available: fall back to M3 procedural buildings (not assets).
    sourcer.report.fallbacks.push('no gated building asset available; used M3 world.placeBuilding');
  }

  for (const s of bp.settlements) {
    const pad = padHeight.get(s.id) ?? groundY(s.center.x, s.center.z);
    for (let i = 0; i < s.buildingCount; i++) {
      const angle = (i / Math.max(1, s.buildingCount)) * Math.PI * 2 + rng() * 0.5;
      const ringR = s.radius * (0.35 + 0.45 * rng());
      const x = s.center.x + Math.cos(angle) * ringR;
      const z = s.center.z + Math.sin(angle) * ringR;
      const yaw = (Math.atan2(s.center.x - x, s.center.z - z) * 180) / Math.PI;
      const entityId = `${prefix}-bld-${s.id}-${i}`;
      if (buildingAssets.length > 0) {
        const asset = buildingAssets[i % buildingAssets.length]!;
        const y = footprintY(x, z, Math.max(asset.boundsSize.x, asset.boundsSize.z) / 2, 0.02);
        cmds.push({
          type: 'entity.create',
          params: {
            entityId, name: `${s.name} House ${i + 1}`, tags: ['world-builder', 'building'],
            components: {
              Transform: { position: { x, y, z }, rotation: { x: 0, y: yaw, z: 0 } },
              Collider: {
                shape: 'box',
                size: { x: asset.boundsSize.x, y: asset.boundsSize.y, z: asset.boundsSize.z },
                offset: { x: asset.boundsCenter.x, y: asset.boundsSize.y / 2, z: asset.boundsCenter.z },
                isTrigger: false,
              },
              MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
            },
          },
        });
        cmds.push({ type: 'asset.place', params: { entityId, assetId: asset.assetId, contentHash: asset.contentHash } });
      } else {
        cmds.push({
          type: 'world.placeBuilding',
          params: {
            entityId, name: `${s.name} House ${i + 1}`, x, z, rotationY: yaw,
            width: 6, depth: 5, height: 4.5, roofStyle: 'gable',
          },
        });
      }
      counts.buildings++;
    }
  }

  // 6) Vegetation / rock scatter (terrain-aware, deterministic).
  const treeAsset = timedAsset(() => sourcer.generateAsset('vegetation', { variant: 'tree', height: 4.2, seed: bp.seed * 3 + 1 }, 'world-tree'));
  const bushAsset = timedAsset(() => sourcer.generateAsset('vegetation', { variant: 'bush', height: 1.2, seed: bp.seed * 3 + 2 }, 'world-bush'));
  const rockAsset = timedAsset(() => sourcer.generateAsset('rock', { size: 1.4, seed: bp.seed * 5 + 1 }, 'world-rock'));
  const roadDistance = (p: BlueprintPoint): number => {
    let best = Infinity;
    for (const r of bp.roads) best = Math.min(best, distToPath(p, r.points));
    return best;
  };
  const waterDistance = (p: BlueprintPoint): number => {
    let best = Infinity;
    for (const w of bp.waterways) {
      if (w.kind === 'river') best = Math.min(best, distToPath(p, w.points) - w.width / 2);
      else best = Math.min(best, dist(p, w.center) - w.radius);
    }
    return best;
  };

  for (const zone of bp.vegetation) {
    const maxSlope = zone.maxSlope ?? 0.8;
    const minWater = zone.minWaterDistance ?? 4;
    const slots = Math.max(4, Math.round(zone.radius * zone.radius * 0.02 * (zone.density * 4)));
    let placed = 0;
    for (let attempt = 0; attempt < slots * 4 && placed < slots; attempt++) {
      const a = rng() * Math.PI * 2;
      const r = Math.sqrt(rng()) * zone.radius;
      const x = zone.center.x + Math.cos(a) * r;
      const z = zone.center.z + Math.sin(a) * r;
      const p = { x, z };
      if (Math.abs(x) > bp.world.size / 2 - 2 || Math.abs(z) > bp.world.size / 2 - 2) continue;
      const y = groundY(x, z);
      if (y <= waterLevel + 0.3) continue;
      if (sampleSlope(grid, x, z) > maxSlope) continue;
      if (waterDistance(p) < minWater) continue;
      if (roadDistance(p) < 4) continue;
      if (bp.settlements.some((s) => dist(p, s.center) < s.radius * 0.9)) continue;
      // POI clearance (M32): scatter must not seal gameplay points into
      // pockets narrower than the player capsule — a POI ringed by
      // colliders is unreachable in play even when each placement is
      // individually legal.
      if (bp.pois.some((poi) => dist(p, poi.position) < 3.5)) continue;
      const isRock = zone.kind === 'rocks' || (zone.kind === 'mixed' && rng() < 0.3);
      const asset = isRock ? rockAsset : (rng() < 0.75 ? treeAsset : bushAsset);
      if (!asset) continue;
      const entityId = `${prefix}-veg-${zone.id}-${placed}`;
      const scale = isRock ? 0.8 + rng() * 0.9 : 0.85 + rng() * 0.5;
      const placedY = footprintY(x, z, (Math.max(asset.boundsSize.x, asset.boundsSize.z) / 2) * scale, isRock ? 0.2 : 0.1);
      cmds.push({
        type: 'entity.create',
        params: {
          entityId, name: isRock ? 'Rock' : 'Tree', tags: ['world-builder', isRock ? 'rock' : 'vegetation'],
          components: {
            Transform: { position: { x, y: placedY, z }, rotation: { x: 0, y: rng() * 360, z: 0 }, scale: { x: scale, y: scale, z: scale } },
            Collider: {
              shape: 'box',
              size: { x: asset.boundsSize.x * scale, y: asset.boundsSize.y * scale, z: asset.boundsSize.z * scale },
              offset: { x: asset.boundsCenter.x * scale, y: (asset.boundsSize.y / 2) * scale, z: asset.boundsCenter.z * scale },
              isTrigger: false,
            },
            MeshRenderer: { mesh: { assetId: '' }, primitive: isRock ? 'rock' : 'tree', material: 'default' },
          },
        },
      });
      cmds.push({ type: 'asset.place', params: { entityId, assetId: asset.assetId, contentHash: asset.contentHash } });
      if (isRock) counts.rocks++; else counts.vegetation++;
      placed++;
    }
    if (placed === 0) warnings.push(`vegetation zone ${zone.id} placed 0 items (constraints too strict for this terrain)`);
  }

  // 7) POIs + gameplay.
  const poiEntity = new Map<string, string>();
  for (const poi of bp.pois) {
    const entityId = `${prefix}-poi-${poi.id}`;
    poiEntity.set(poi.id, entityId);
    const y = footprintY(poi.position.x, poi.position.z, poi.kind === 'gate' ? 2.6 : 0.4, 0.02);
    const base = { entityId, name: poi.name ?? poi.id, tags: ['world-builder', 'poi'] };
    switch (poi.kind) {
      case 'playerStart':
        cmds.push({ type: 'entity.create', params: { ...base, components: {
          Transform: { position: { x: poi.position.x, y, z: poi.position.z } },
          PlayerStart: { yaw: poi.yawDeg ?? 0 },
        } } });
        break;
      case 'crystal':
        cmds.push({ type: 'entity.create', params: { ...base, components: {
          Transform: { position: { x: poi.position.x, y, z: poi.position.z } },
          Item: { itemId: bp.gameplay?.collectItem ?? 'crystal' },
          Interactable: { kind: 'pickup', itemId: bp.gameplay?.collectItem ?? 'crystal', prompt: 'Collect crystal', promptKey: 'prompt.pickupCrystal', range: 3.2, once: true },
          MeshRenderer: { mesh: { assetId: '' }, primitive: 'cone', material: 'default' },
          Collider: { shape: 'box', size: { x: 0.7, y: 1.2, z: 0.7 }, offset: { x: 0, y: 0.6, z: 0 }, isTrigger: true },
        } } });
        break;
      case 'lever':
        cmds.push({ type: 'entity.create', params: { ...base, components: {
          Transform: { position: { x: poi.position.x, y, z: poi.position.z } },
          Interactable: { kind: 'lever', prompt: 'Pull lever', promptKey: 'prompt.pullLever', range: 3.2, once: false },
          MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
          Collider: { shape: 'box', size: { x: 0.6, y: 1.4, z: 0.6 }, offset: { x: 0, y: 0.7, z: 0 }, isTrigger: false },
        } } });
        break;
      case 'gate':
        cmds.push({ type: 'entity.create', params: { ...base, components: {
          Transform: { position: { x: poi.position.x, y, z: poi.position.z } },
          MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
          Collider: { shape: 'box', size: { x: 0.7, y: 3.2, z: 5.2 }, offset: { x: 0, y: 1.6, z: 0 }, isTrigger: false },
        } } });
        break;
      case 'npc':
        cmds.push({ type: 'entity.create', params: { ...base, components: {
          Transform: { position: { x: poi.position.x, y, z: poi.position.z } },
          Npc: { displayName: poi.name ?? 'Villager', ...(poi.nameKey ? { displayNameKey: poi.nameKey } : {}), behavior: 'idle' },
          MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
          Collider: { shape: 'box', size: { x: 0.7, y: 1.8, z: 0.7 }, offset: { x: 0, y: 0.9, z: 0 }, isTrigger: false },
        } } });
        break;
      case 'quest':
        cmds.push({ type: 'entity.create', params: { ...base, components: {
          Transform: { position: { x: poi.position.x, y, z: poi.position.z } },
          Quest: { questId: bp.gameplay?.questId ?? 'world-quest', title: bp.gameplay?.title ?? 'World quest', ...(bp.gameplay?.titleKey ? { titleKey: bp.gameplay.titleKey } : {}), objectiveKind: 'collect', targetId: bp.gameplay?.collectItem ?? 'crystal', count: bp.gameplay?.collectCount ?? 1, rewardItemId: '' },
        } } });
        break;
      case 'signpost':
        cmds.push({ type: 'entity.create', params: { ...base, components: {
          Transform: { position: { x: poi.position.x, y, z: poi.position.z } },
          MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
          Collider: { shape: 'box', size: { x: 0.3, y: 1.6, z: 0.3 }, offset: { x: 0, y: 0.8, z: 0 }, isTrigger: false },
        } } });
        break;
    }
    counts.pois++;
  }

  // 8) Gameplay graph via M14 (M5 requests gameplay logic; it does not
  // invent a script system of its own).
  if (bp.gameplay) {
    const questPoi = bp.pois.find((p) => p.kind === 'quest');
    if (!questPoi) {
      const start = bp.pois.find((p) => p.kind === 'playerStart')!;
      const entityId = `${prefix}-poi-quest`;
      cmds.push({ type: 'entity.create', params: {
        entityId, name: bp.gameplay.title, tags: ['world-builder', 'poi'],
        components: {
          Transform: { position: { x: start.position.x, y: groundY(start.position.x, start.position.z), z: start.position.z } },
          Quest: { questId: bp.gameplay.questId, title: bp.gameplay.title, ...(bp.gameplay.titleKey ? { titleKey: bp.gameplay.titleKey } : {}), objectiveKind: 'collect', targetId: bp.gameplay.collectItem, count: bp.gameplay.collectCount, rewardItemId: '' },
        },
      } });
      counts.pois++;
    }
    const nodes: Record<string, unknown>[] = [];
    const edges: Record<string, unknown>[] = [];
    let nodeSeq = 0;
    const node = (type: string, params: Record<string, unknown>): string => {
      const id = `n${++nodeSeq}`;
      nodes.push({ id, type, params, x: 40 + nodeSeq * 180, y: 80 });
      return id;
    };
    const edge = (from: string, fromPort: string, to: string, toPort: string): void => {
      edges.push({ id: `e${edges.length + 1}`, from: { node: from, port: fromPort }, to: { node: to, port: toPort } });
    };
    if (bp.gameplay.leverPoiId && bp.gameplay.gatePoiId) {
      const gateId = poiEntity.get(bp.gameplay.gatePoiId)!;
      const gatePoi = bp.pois.find((p) => p.id === bp.gameplay!.gatePoiId)!;
      const gy = groundY(gatePoi.position.x, gatePoi.position.z);
      const onLever = node('event.onInteract', { entityId: poiEntity.get(bp.gameplay.leverPoiId)! });
      const upPos = node('math.vec3', { x: gatePoi.position.x, y: gy + 3.4, z: gatePoi.position.z });
      const openGate = node('scene.setTransform', { entityId: gateId });
      edge(onLever, 'out', openGate, 'in');
      edge(upPos, 'value', openGate, 'position');
    }
    const onQuest = node('event.onQuestComplete', { questId: bp.gameplay.questId });
    const give = node('game.giveItem', { itemId: bp.gameplay.rewardItem });
    const msg = node('ui.showMessage', { text: `Quest complete: ${bp.gameplay.title}`, ...(bp.gameplay.completeTextKey ? { textKey: bp.gameplay.completeTextKey } : {}) });
    edge(onQuest, 'out', give, 'in');
    edge(give, 'out', msg, 'in');
    cmds.push({
      type: 'graph.save',
      params: {
        graphId: `${prefix}-gameplay`,
        graph: {
          format: 'aether-graph', formatVersion: 1, graphId: `${prefix}-gameplay`,
          name: `${bp.name} gameplay`, version: 1,
          permissions: ['scene.transform', 'ui.message', 'game.inventory', 'game.flags'],
          variables: [], nodes, edges, groups: [],
        },
      },
    });
  }

  // 9) Provenance setting (which blueprint built this world).
  cmds.push({
    type: 'scene.setSetting',
    params: { key: 'worldBlueprint', value: { blueprintId: bp.blueprintId, version: bp.version, hash, seed: bp.seed } },
  });

  // M26: close the command-build stage, splitting asset sourcing out.
  {
    const now = performance.now();
    const buildMs = now - stageStart;
    timings['asset-sourcing'] = assetMs;
    timings['placement'] = Math.max(0, buildMs - assetMs);
    deps.onStage?.('asset-sourcing', assetMs);
    deps.onStage?.('placement', timings['placement']!);
    stageStart = now;
  }

  // Idempotent re-submit: this exact blueprint already built the current
  // scene (provenance setting matches) -> the M0 transaction dedupe
  // returns the prior commit instead of duplicating the world.
  const state = deps.executor.getState();
  const existing = state.settings['worldBlueprint'] as { hash?: string } | undefined;
  if (existing?.hash === hash) {
    const prior = await deps.executor.submitTransaction({
      transactionId: txId, actor: deps.actor, baseRevision: deps.executor.currentRevision,
      commands: cmds.map((c, i) => ({ commandId: `${txId}-${i}`, type: c.type, params: c.params })),
    });
    if (prior.status !== 'committed') {
      throw new WorldGenerationError('GENERATION_REJECTED', `world re-submit rejected: ${prior.code} ${prior.message}`);
    }
    stage('commit');
    const report: WorldGenerationReport = {
      blueprintId: bp.blueprintId, blueprintVersion: bp.version, blueprintHash: hash,
      transactionId: txId, revision: prior.revision, sceneHash: deps.executor.getStateHash(),
      commandCount: cmds.length, entityCount: Object.keys(deps.executor.getState().entities).length,
      counts, assetReport: sourcer.report, warnings, timings,
    };
    stage('finalize');
    report.timings = timings;
    return report;
  }

  // M26/TD-032: the M0 transaction is atomic — processTransaction
  // precomputes on a cloned view and swaps state only after the WAL
  // append succeeds, so a rejected submit leaves the scene untouched.
  // The legacy scratch dry-run therefore duplicated the full command
  // execution (and skipped asset-ref validation). It is now opt-in.
  if (deps.dryRun) {
    const scratch = new CommandExecutor({
      initialScene: structuredClone(state),
      registry: builtinRegistry(),
      commands: new CommandRegistry(BUILTIN_COMMANDS),
      persistence: new MemoryPersistence(structuredClone(state)),
    });
    scratch.permissions.grant(deps.actor, 'scene.edit');
    scratch.permissions.grant(deps.actor, 'scene.admin');
    const envelopes = cmds.map((c, i) => ({ commandId: `${txId}-${i}`, type: c.type, params: c.params }));
    const dry = await scratch.submitTransaction({ transactionId: txId, actor: deps.actor, baseRevision: scratch.currentRevision, commands: envelopes });
    if (dry.status !== 'committed') {
      throw new WorldGenerationError('GENERATION_REJECTED', `world generation dry-run rejected: ${dry.code} ${dry.message}`);
    }
    stage('dry-run');
  }
  const realEnvelopes = cmds.map((c, i) => ({ commandId: `${txId}-${i}`, type: c.type, params: c.params }));
  const result = await deps.executor.submitTransaction({
    transactionId: txId, actor: deps.actor, baseRevision: deps.executor.currentRevision, commands: realEnvelopes,
  });
  if (result.status !== 'committed') {
    throw new WorldGenerationError('GENERATION_REJECTED', `world generation rejected: ${result.code} ${result.message}`);
  }
  stage('commit');

  const report: WorldGenerationReport = {
    blueprintId: bp.blueprintId,
    blueprintVersion: bp.version,
    blueprintHash: hash,
    transactionId: txId,
    revision: result.revision,
    sceneHash: deps.executor.getStateHash(),
    commandCount: cmds.length,
    entityCount: Object.keys(deps.executor.getState().entities).length,
    counts,
    assetReport: sourcer.report,
    warnings,
    timings,
  };
  stage('finalize');
  report.timings = timings;
  return report;
}
