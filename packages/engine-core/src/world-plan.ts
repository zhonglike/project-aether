// M3 World Builder planning: deterministic placement logic shared by the
// world.* commands and the spatial quality auditor. All terrain queries go
// through the M1 interface (sampleHeight/sampleSlope) — one sampling truth.
import type { TerrainGrid } from './scene.js';
import { sampleHeight, sampleSlope, rectCornerHeights, type PathPoint } from './terrain.js';
import { mulberry32 } from './terrain-gen.js';

export type { PathPoint };

export function pathLength(points: PathPoint[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.z - points[i - 1]!.z);
  }
  return len;
}

/** Sample a polyline at even spacing; returns points with cumulative distance. */
export function samplePath(points: PathPoint[], spacing: number): { x: number; z: number; dist: number; dirX: number; dirZ: number }[] {
  if (points.length < 2) return points.map((p) => ({ x: p.x, z: p.z, dist: 0, dirX: 1, dirZ: 0 }));
  const out: { x: number; z: number; dist: number; dirX: number; dirZ: number }[] = [];
  let acc = 0;
  let nextAt = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const segLen = Math.hypot(b.x - a.x, b.z - a.z);
    if (segLen === 0) continue;
    const dirX = (b.x - a.x) / segLen, dirZ = (b.z - a.z) / segLen;
    while (nextAt <= acc + segLen) {
      const t = (nextAt - acc) / segLen;
      out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, dist: nextAt, dirX, dirZ });
      nextAt += spacing;
    }
    acc += segLen;
  }
  const last = points[points.length - 1]!;
  const prev = points[points.length - 2]!;
  const l = Math.hypot(last.x - prev.x, last.z - prev.z) || 1;
  out.push({ x: last.x, z: last.z, dist: acc, dirX: (last.x - prev.x) / l, dirZ: (last.z - prev.z) / l });
  return out;
}

/** Water level for a carved river: below the lowest bank, above the bed. */
export function riverWaterLevel(grid: TerrainGrid, points: PathPoint[], width: number): number {
  const samples = samplePath(points, 2);
  let minBed = Infinity, sumBed = 0, minBank = Infinity;
  for (const s of samples) {
    const bed = sampleHeight(grid, s.x, s.z);
    minBed = Math.min(minBed, bed);
    sumBed += bed;
    const px = -s.dirZ, pz = s.dirX;
    const bankL = sampleHeight(grid, s.x + px * (width / 2 + 1.5), s.z + pz * (width / 2 + 1.5));
    const bankR = sampleHeight(grid, s.x - px * (width / 2 + 1.5), s.z - pz * (width / 2 + 1.5));
    minBank = Math.min(minBank, bankL, bankR);
  }
  const avgBed = sumBed / Math.max(1, samples.length);
  return Math.min(avgBed + 0.45, minBank - 0.25);
}

/** Deck height for a bridge: above both ends and everything in between. */
export function bridgeDeckHeight(grid: TerrainGrid, from: PathPoint, to: PathPoint): number {
  const samples = samplePath([from, to], 1.5);
  let maxH = -Infinity;
  for (const s of samples) maxH = Math.max(maxH, sampleHeight(grid, s.x, s.z));
  const endMax = Math.max(sampleHeight(grid, from.x, from.z), sampleHeight(grid, to.x, to.z));
  return Math.max(endMax + 1.0, maxH + 0.7);
}

/** Pier positions along a bridge span (deterministic, grounded by sampling). */
export function bridgePiers(grid: TerrainGrid, from: PathPoint, to: PathPoint, pierSpacing: number): { x: number; z: number; groundY: number }[] {
  const len = Math.hypot(to.x - from.x, to.z - from.z);
  const count = Math.max(0, Math.floor(len / pierSpacing) - 1);
  const piers: { x: number; z: number; groundY: number }[] = [];
  for (let i = 1; i <= count; i++) {
    const t = i / (count + 1);
    const x = from.x + (to.x - from.x) * t;
    const z = from.z + (to.z - from.z) * t;
    piers.push({ x, z, groundY: sampleHeight(grid, x, z) });
  }
  return piers;
}

export interface BuildingPlan {
  x: number; z: number; rotationY: number;
  width: number; depth: number; height: number;
  roofStyle: string; wallColor: string; roofColor: string;
}

const WALL_COLORS = ['#cbb59a', '#b8a88f', '#d6c7ae', '#a89a80', '#c4b299'];
const ROOF_COLORS = ['#7a4a35', '#5d4037', '#8a5a3b', '#4e342e', '#6d4c41'];

/**
 * Deterministic town layout: a main street through the center, buildings on
 * both sides facing the street, spacing + slope + overlap constraints.
 * Pure function of (grid, params) so commands stay deterministic.
 */
export function planTown(
  grid: TerrainGrid,
  cx: number, cz: number,
  radius: number,
  seed: number,
  buildingCount: number,
): { roadPoints: PathPoint[]; buildings: BuildingPlan[] } {
  const rand = mulberry32(seed);
  const angle = rand() * Math.PI;
  const dirX = Math.cos(angle), dirZ = Math.sin(angle);
  const perpX = -dirZ, perpZ = dirX;
  const bend = (rand() - 0.5) * radius * 0.35;
  const roadPoints: PathPoint[] = [
    { x: cx - dirX * radius, z: cz - dirZ * radius },
    { x: cx + perpX * bend, z: cz + perpZ * bend },
    { x: cx + dirX * radius, z: cz + dirZ * radius },
  ];
  const buildings: BuildingPlan[] = [];
  const placed: { x: number; z: number; r: number }[] = [];
  const street = samplePath(roadPoints, 3);
  let attempts = 0;
  while (buildings.length < buildingCount && attempts < buildingCount * 30) {
    attempts++;
    const s = street[Math.floor(rand() * street.length)]!;
    const side = rand() < 0.5 ? 1 : -1;
    const offset = 6.5 + rand() * Math.max(4, radius * 0.55);
    const along = (rand() - 0.5) * 4;
    const x = s.x + (-s.dirZ) * side * offset + s.dirX * along;
    const z = s.z + s.dirX * side * offset + s.dirZ * along;
    if (Math.hypot(x - cx, z - cz) > radius) continue;
    const slope = sampleSlope(grid, x, z);
    if (slope > 0.5) continue;
    const w = 5 + rand() * 3.5;
    const d = 4.5 + rand() * 3;
    const faceAngle0 = Math.atan2(s.x - x, s.z - z);
    const corners = rectCornerHeights(grid, x, z, w / 2, d / 2, faceAngle0);
    if (Math.max(...corners) - Math.min(...corners) > 2.4) continue;
    const r = Math.hypot(w, d) / 2 + 1.2;
    if (placed.some((p) => Math.hypot(p.x - x, p.z - z) < p.r + r)) continue;
    const faceAngle = Math.atan2(s.x - x, s.z - z);
    buildings.push({
      x, z,
      rotationY: (faceAngle * 180) / Math.PI,
      width: w, depth: d,
      height: 2.8 + rand() * 2.2,
      roofStyle: rand() < 0.75 ? 'gable' : 'flat',
      wallColor: WALL_COLORS[Math.floor(rand() * WALL_COLORS.length)]!,
      roofColor: ROOF_COLORS[Math.floor(rand() * ROOF_COLORS.length)]!,
    });
    placed.push({ x, z, r });
  }
  return { roadPoints, buildings };
}
