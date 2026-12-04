// M5 blueprint validation: spatial/constraint checks over a parsed
// blueprint, plus a terrain-aware tier the executor runs against the exact
// grid it will generate. Validation is pure and deterministic; a blueprint
// with error-severity issues must never reach execution.
import { sampleHeight, sampleSlope, type TerrainGrid } from '@aether/engine-core';
import type { BlueprintPoint, WorldBlueprint } from './blueprint.js';

export interface BlueprintIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  refId?: string;
}

const KNOWN_CONSTRAINTS = new Set(['maxSettlementSlope', 'maxRoadSlope', 'minBridgeClearance', 'maxVegetationSlope']);

function dist(a: BlueprintPoint, b: BlueprintPoint): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function distToSegment(p: BlueprintPoint, a: BlueprintPoint, b: BlueprintPoint): number {
  const dx = b.x - a.x, dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  if (len2 === 0) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2));
  return dist(p, { x: a.x + dx * t, z: a.z + dz * t });
}

export function distToPath(p: BlueprintPoint, points: BlueprintPoint[]): number {
  let best = Infinity;
  for (let i = 1; i < points.length; i++) best = Math.min(best, distToSegment(p, points[i - 1]!, points[i]!));
  return best;
}

function segmentsCross(a: BlueprintPoint, b: BlueprintPoint, c: BlueprintPoint, d: BlueprintPoint): BlueprintPoint | null {
  const r = { x: b.x - a.x, z: b.z - a.z };
  const s = { x: d.x - c.x, z: d.z - c.z };
  const denom = r.x * s.z - r.z * s.x;
  if (Math.abs(denom) < 1e-9) return null;
  const t = ((c.x - a.x) * s.z - (c.z - a.z) * s.x) / denom;
  const u = ((c.x - a.x) * r.z - (c.z - a.z) * r.x) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: a.x + r.x * t, z: a.z + r.z * t };
}

/** First crossing point between two polylines, if any. */
export function pathCrossing(a: BlueprintPoint[], b: BlueprintPoint[]): BlueprintPoint | null {
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      const hit = segmentsCross(a[i - 1]!, a[i]!, b[j - 1]!, b[j]!);
      if (hit) return hit;
    }
  }
  return null;
}

function inBounds(bp: WorldBlueprint, p: BlueprintPoint, margin = 0): boolean {
  const half = bp.world.size / 2 - margin;
  return Math.abs(p.x) <= half && Math.abs(p.z) <= half;
}

/**
 * Static validation (no terrain): bounds, water conflicts, bridge sanity,
 * road-network connectivity, POI/gameplay consistency, constraint kinds.
 */
export function validateBlueprint(bp: WorldBlueprint): BlueprintIssue[] {
  const issues: BlueprintIssue[] = [];
  const err = (code: string, message: string, refId?: string) =>
    issues.push({ code, severity: 'error', message, ...(refId ? { refId } : {}) });
  const warn = (code: string, message: string, refId?: string) =>
    issues.push({ code, severity: 'warning', message, ...(refId ? { refId } : {}) });

  for (const r of bp.regions) {
    if (!inBounds(bp, r.center, -r.radius)) err('OUT_OF_BOUNDS', `region ${r.id} center outside world`, r.id);
  }
  for (const w of bp.waterways) {
    if (w.kind === 'river') {
      for (const p of w.points) if (!inBounds(bp, p)) err('OUT_OF_BOUNDS', `river ${w.id} point outside world`, w.id);
    } else if (!inBounds(bp, w.center, -w.radius)) err('OUT_OF_BOUNDS', `lake ${w.id} center outside world`, w.id);
  }
  for (const s of bp.settlements) {
    if (!inBounds(bp, s.center, s.radius * 0.5)) err('OUT_OF_BOUNDS', `settlement ${s.id} outside world bounds`, s.id);
    for (const w of bp.waterways) {
      if (w.kind === 'river') {
        const d = distToPath(s.center, w.points);
        if (d < w.width / 2 + s.radius * 0.5) err('SETTLEMENT_IN_WATER', `settlement ${s.id} overlaps river ${w.id} (distance ${d.toFixed(1)}m)`, s.id);
      } else if (dist(s.center, w.center) < w.radius + s.radius * 0.5) {
        err('SETTLEMENT_IN_WATER', `settlement ${s.id} overlaps lake ${w.id}`, s.id);
      }
    }
  }
  for (let i = 0; i < bp.settlements.length; i++) {
    for (let j = i + 1; j < bp.settlements.length; j++) {
      const a = bp.settlements[i]!, b = bp.settlements[j]!;
      if (dist(a.center, b.center) < (a.radius + b.radius) * 0.6) {
        warn('SETTLEMENT_OVERLAP', `settlements ${a.id} and ${b.id} overlap heavily`, a.id);
      }
    }
  }
  for (const road of bp.roads) {
    for (const p of road.points) if (!inBounds(bp, p)) err('OUT_OF_BOUNDS', `road ${road.id} point outside world`, road.id);
  }
  for (const b of bp.bridges) {
    if (!inBounds(bp, b.from) || !inBounds(bp, b.to)) err('OUT_OF_BOUNDS', `bridge ${b.id} endpoint outside world`, b.id);
    const len = dist(b.from, b.to);
    if (len < 2) err('BRIDGE_TOO_SHORT', `bridge ${b.id} span ${len.toFixed(1)}m is too short`, b.id);
    const crossesRiver = bp.waterways.some((w) => w.kind === 'river' && pathCrossing([b.from, b.to], w.points));
    const crossesLake = bp.waterways.some((w) => w.kind === 'lake' && distToSegment(w.center, b.from, b.to) < w.radius);
    if (!crossesRiver && !crossesLake) warn('BRIDGE_NO_WATER', `bridge ${b.id} does not span any waterway`, b.id);
  }
  for (const v of bp.vegetation) {
    if (!inBounds(bp, v.center, -v.radius)) err('OUT_OF_BOUNDS', `vegetation zone ${v.id} outside world`, v.id);
  }

  // POI + gameplay consistency.
  const starts = bp.pois.filter((p) => p.kind === 'playerStart');
  if (starts.length === 0) err('NO_PLAYER_START', 'blueprint has no playerStart POI');
  if (starts.length > 1) err('MULTIPLE_PLAYER_STARTS', `blueprint has ${starts.length} playerStart POIs`);
  for (const p of bp.pois) {
    if (!inBounds(bp, p.position)) err('OUT_OF_BOUNDS', `poi ${p.id} outside world`, p.id);
    for (const w of bp.waterways) {
      if (w.kind === 'river' && distToPath(p.position, w.points) < w.width / 2) {
        err('POI_IN_WATER', `poi ${p.id} sits in river ${w.id}`, p.id);
      }
      if (w.kind === 'lake' && dist(p.position, w.center) < w.radius) {
        err('POI_IN_WATER', `poi ${p.id} sits in lake ${w.id}`, p.id);
      }
    }
  }
  if (bp.gameplay) {
    const crystals = bp.pois.filter((p) => p.kind === 'crystal');
    if (crystals.length < bp.gameplay.collectCount) {
      err('QUEST_UNREACHABLE', `quest needs ${bp.gameplay.collectCount} crystals but blueprint has ${crystals.length}`);
    }
    if (bp.gameplay.leverPoiId && !bp.pois.some((p) => p.id === bp.gameplay!.leverPoiId && p.kind === 'lever')) {
      err('QUEST_BAD_REF', `gameplay.leverPoiId ${bp.gameplay.leverPoiId} is not a lever POI`);
    }
    if (bp.gameplay.gatePoiId && !bp.pois.some((p) => p.id === bp.gameplay!.gatePoiId && p.kind === 'gate')) {
      err('QUEST_BAD_REF', `gameplay.gatePoiId ${bp.gameplay.gatePoiId} is not a gate POI`);
    }
  }

  // Road-network connectivity: settlements and the player start must be
  // connected through roads/bridges. Graph nodes are road endpoints,
  // bridge endpoints, settlement centers and POIs; edges connect points
  // within snap distance along shared roads/bridges.
  const SNAP = 6;
  const nodes: { id: string; p: BlueprintPoint }[] = [];
  const nodeIndex = (id: string, p: BlueprintPoint): number => {
    for (let i = 0; i < nodes.length; i++) if (dist(nodes[i]!.p, p) <= SNAP) return i;
    nodes.push({ id, p });
    return nodes.length - 1;
  };
  const adj = new Map<number, Set<number>>();
  const link = (a: number, b: number) => {
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  };
  for (const road of bp.roads) {
    let prev = -1;
    for (const p of road.points) {
      const idx = nodeIndex(`${road.id}`, p);
      if (prev >= 0) link(prev, idx);
      prev = idx;
    }
  }
  for (const b of bp.bridges) link(nodeIndex(b.id, b.from), nodeIndex(b.id, b.to));
  // Roads crossing rivers get executor-inserted bridges; connectivity counts
  // the crossing as passable (the executor guarantees the bridge + segments).
  for (const road of bp.roads) {
    for (const w of bp.waterways) {
      if (w.kind !== 'river') continue;
      const hit = pathCrossing(road.points, w.points);
      if (hit) {
        const idx = nodeIndex(`${road.id}-x-${w.id}`, hit);
        link(idx, nodeIndex(road.id, road.points[0]!));
        link(idx, nodeIndex(road.id, road.points[road.points.length - 1]!));
      }
    }
  }
  const anchorOf = (p: BlueprintPoint): number => {
    let best = -1, bestD = Infinity;
    nodes.forEach((n, i) => { const d = dist(n.p, p); if (d < bestD) { bestD = d; best = i; } });
    return bestD <= 40 ? best : -1;
  };
  if (starts.length === 1 && bp.settlements.length > 0) {
    const startNode = anchorOf(starts[0]!.position);
    if (startNode < 0) err('DISCONNECTED', 'playerStart is not near any road');
    else {
      const seen = new Set<number>([startNode]);
      const queue = [startNode];
      while (queue.length) {
        const cur = queue.pop()!;
        for (const next of adj.get(cur) ?? []) if (!seen.has(next)) { seen.add(next); queue.push(next); }
      }
      for (const s of bp.settlements) {
        const idx = anchorOf(s.center);
        if (idx < 0 || !seen.has(idx)) err('DISCONNECTED', `settlement ${s.id} is not connected to playerStart by roads/bridges`, s.id);
      }
      for (const p of bp.pois.filter((x) => x.kind === 'crystal')) {
        const idx = anchorOf(p.position);
        if (idx < 0 || !seen.has(idx)) {
          if (bp.gameplay) err('QUEST_UNREACHABLE', `crystal ${p.id} is not reachable from playerStart via roads/bridges`, p.id);
          else warn('POI_OFF_ROAD', `crystal ${p.id} is far from the road network`, p.id);
        }
      }
    }
  }

  for (const c of bp.constraints) {
    if (!KNOWN_CONSTRAINTS.has(c.kind)) warn('UNKNOWN_CONSTRAINT', `constraint kind ${c.kind} is not enforced by this executor version (preserved)`);
  }
  return issues;
}

export interface TerrainValidationOptions {
  maxSettlementSlope?: number;
  maxRoadSlope?: number;
}

/**
 * Terrain-aware validation against the exact grid generation will produce:
 * settlement pads and road corridors must be buildable, POIs must stand
 * above water. Runs before any command is submitted.
 */
export function validateAgainstTerrain(
  bp: WorldBlueprint,
  grid: TerrainGrid,
  opts: TerrainValidationOptions = {},
): BlueprintIssue[] {
  const issues: BlueprintIssue[] = [];
  const constraintVal = (kind: string, fallback: number): number => {
    const c = bp.constraints.find((x) => x.kind === kind);
    return typeof c?.value === 'number' ? c.value : fallback;
  };
  const maxSettlementSlope = opts.maxSettlementSlope ?? constraintVal('maxSettlementSlope', 0.55);
  const maxRoadSlope = opts.maxRoadSlope ?? constraintVal('maxRoadSlope', 0.9);
  const waterLevel = bp.world.waterLevel ?? grid.waterLevel ?? -Infinity;

  for (const s of bp.settlements) {
    const slope = sampleSlope(grid, s.center.x, s.center.z);
    if (slope > maxSettlementSlope) {
      issues.push({
        code: 'SETTLEMENT_TOO_STEEP', severity: 'error', refId: s.id,
        message: `settlement ${s.id} center slope ${slope.toFixed(2)} exceeds ${maxSettlementSlope} (pad flattening cannot fix a cliff)`,
      });
    }
    const h = sampleHeight(grid, s.center.x, s.center.z);
    if (h <= waterLevel) {
      issues.push({ code: 'SETTLEMENT_BELOW_WATER', severity: 'error', refId: s.id, message: `settlement ${s.id} center height ${h.toFixed(1)} is at/below water level ${waterLevel}` });
    }
  }
  for (const road of bp.roads) {
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1]!, b = road.points[i]!;
      const steps = Math.max(2, Math.ceil(dist(a, b) / 4));
      for (let k = 0; k <= steps; k++) {
        const x = a.x + (b.x - a.x) * (k / steps), z = a.z + (b.z - a.z) * (k / steps);
        const slope = sampleSlope(grid, x, z);
        if (slope > maxRoadSlope) {
          issues.push({
            code: 'ROAD_TOO_STEEP', severity: 'warning', refId: road.id,
            message: `road ${road.id} crosses slope ${slope.toFixed(2)} at (${x.toFixed(0)},${z.toFixed(0)}) above ${maxRoadSlope}; path flattening will cut/fill`,
          });
          break;
        }
      }
    }
  }
  for (const p of bp.pois) {
    const h = sampleHeight(grid, p.position.x, p.position.z);
    if (h <= waterLevel) {
      issues.push({ code: 'POI_BELOW_WATER', severity: 'error', refId: p.id, message: `poi ${p.id} height ${h.toFixed(1)} is at/below water level ${waterLevel}` });
    }
  }
  return issues;
}

export function hasErrors(issues: BlueprintIssue[]): boolean {
  return issues.some((i) => i.severity === 'error');
}
