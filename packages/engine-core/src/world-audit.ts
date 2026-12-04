// M3 spatial quality auditor: scans a scene for spatial defects using the
// same M1 terrain interface the builders used. Every issue carries object
// id, type, world coordinates, severity, evidence and a fix suggestion;
// re-running the audit after a fix verifies the defect is gone.
import type { EntityData, SceneData, TerrainGrid } from './scene.js';
import { sampleHeight, rectCornerHeights } from './terrain.js';
import { samplePath, bridgePiers, type PathPoint } from './world-plan.js';
import { SceneGeometry } from './diagnostics.js';

export type IssueSeverity = 'error' | 'warning';

export interface AuditIssue {
  objectId: string;
  type: string;
  severity: IssueSeverity;
  x: number; y: number; z: number;
  relatedIds: string[];
  evidence: string;
  fix: string;
}

export interface AuditReport {
  issues: AuditIssue[];
  checked: { buildings: number; roads: number; rivers: number; bridges: number; lakes: number; scatter: number };
  ok: boolean;
}


interface Obb { cx: number; cz: number; hw: number; hd: number; rot: number }

function obbOf(e: EntityData): Obb | null {
  const b = e.components['Building'];
  const t = e.components['Transform'];
  if (!b || !t) return null;
  const pos = t['position'] as { x: number; y: number; z: number };
  const rot = t['rotation'] as { y: number } | undefined;
  return {
    cx: pos.x, cz: pos.z,
    hw: (b['width'] as number) / 2, hd: (b['depth'] as number) / 2,
    rot: ((rot?.y ?? 0) * Math.PI) / 180,
  };
}

function pointInObb(obb: Obb, x: number, z: number, expand = 0): boolean {
  const dx = x - obb.cx, dz = z - obb.cz;
  const cos = Math.cos(-obb.rot), sin = Math.sin(-obb.rot);
  const lx = dx * cos - dz * sin;
  const lz = dx * sin + dz * cos;
  return Math.abs(lx) <= obb.hw + expand && Math.abs(lz) <= obb.hd + expand;
}

function obbIntersect(a: Obb, b: Obb): boolean {
  // SAT on XZ with both boxes' axes.
  const axes: [number, number][] = [];
  for (const o of [a, b]) {
    axes.push([Math.cos(o.rot), Math.sin(o.rot)]);
    axes.push([-Math.sin(o.rot), Math.cos(o.rot)]);
  }
  const corners = (o: Obb): [number, number][] => {
    const c = Math.cos(o.rot), s = Math.sin(o.rot);
    return ([[-o.hw, -o.hd], [o.hw, -o.hd], [o.hw, o.hd], [-o.hw, o.hd]] as [number, number][])
      .map(([lx, lz]) => [o.cx + lx * c - lz * s, o.cz + lx * s + lz * c]);
  };
  const ca = corners(a), cb = corners(b);
  for (const [ax, az] of axes) {
    const pa = ca.map(([x, z]) => x * ax + z * az);
    const pb = cb.map(([x, z]) => x * ax + z * az);
    if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
  }
  return true;
}

function posOf(e: EntityData): { x: number; y: number; z: number } {
  const t = e.components['Transform'];
  const p = (t?.['position'] ?? { x: 0, y: 0, z: 0 }) as { x: number; y: number; z: number };
  return p;
}

export function auditWorld(scene: SceneData): AuditReport {
  const issues: AuditIssue[] = [];
  const checked = { buildings: 0, roads: 0, rivers: 0, bridges: 0, lakes: 0, scatter: 0 };
  const grid = scene.terrain.grid;
  if (!grid) return { issues, checked, ok: true };

  const entities = Object.values(scene.entities);
  const buildings = entities.filter((e) => e.components['Building']);
  const obbs = new Map<string, Obb>();
  for (const b of buildings) {
    const o = obbOf(b);
    if (o) obbs.set(b.id, o);
  }

  // ---- Buildings ---------------------------------------------------------
  for (const e of buildings) {
    checked.buildings++;
    const b = e.components['Building']!;
    const pos = posOf(e);
    const rot = (((e.components['Transform']?.['rotation'] as { y: number } | undefined)?.y ?? 0) * Math.PI) / 180;
    const corners = rectCornerHeights(grid, pos.x, pos.z, (b['width'] as number) / 2, (b['depth'] as number) / 2, rot);
    const minC = Math.min(...corners), maxC = Math.max(...corners);
    const foundation = (b['foundationDepth'] as number) ?? 0.5;
    if (pos.y - foundation > minC + 0.3) {
      issues.push({
        objectId: e.id, type: 'BUILDING_FLOATING', severity: 'error', x: pos.x, y: pos.y, z: pos.z, relatedIds: [],
        evidence: `foundation bottom ${(pos.y - foundation).toFixed(2)} is ${(pos.y - foundation - minC).toFixed(2)}m above lowest corner terrain ${minC.toFixed(2)}`,
        fix: 'Re-place the building (world.placeBuilding) so the pad is flattened and the foundation reaches the lowest corner',
      });
    }
    if (maxC > pos.y + 0.6) {
      issues.push({
        objectId: e.id, type: 'BUILDING_BURIED', severity: 'error', x: pos.x, y: pos.y, z: pos.z, relatedIds: [],
        evidence: `terrain at highest corner ${maxC.toFixed(2)} rises ${(maxC - pos.y).toFixed(2)}m into the walls (base ${pos.y.toFixed(2)})`,
        fix: 'Re-place the building to re-flatten its pad at the current terrain height',
      });
    }
    if (maxC - minC > 1.2) {
      issues.push({
        objectId: e.id, type: 'BUILDING_UNEVEN_PAD', severity: 'warning', x: pos.x, y: pos.y, z: pos.z, relatedIds: [],
        evidence: `corner height spread ${(maxC - minC).toFixed(2)}m exceeds 1.2m`,
        fix: 'Re-place the building; its pad will be flattened with a blend band',
      });
    }
    // Door clearance: door on local +Z face.
    const doorX = pos.x + Math.sin(rot) * ((b['depth'] as number) / 2 + 1.6);
    const doorZ = pos.z + Math.cos(rot) * ((b['depth'] as number) / 2 + 1.6);
    for (const other of buildings) {
      if (other.id === e.id) continue;
      const oo = obbs.get(other.id);
      if (oo && pointInObb(oo, doorX, doorZ, 0.2)) {
        issues.push({
          objectId: e.id, type: 'DOOR_BLOCKED', severity: 'warning', x: doorX, y: pos.y, z: doorZ, relatedIds: [other.id],
          evidence: `door clearance point is inside building ${other.id}`,
          fix: 'Move one of the buildings so the door approach is clear',
        });
      }
    }
  }
  // Building overlaps.
  const bList = [...obbs.entries()];
  for (let i = 0; i < bList.length; i++) {
    for (let j = i + 1; j < bList.length; j++) {
      const [idA, a] = bList[i]!, [idB, b] = bList[j]!;
      if (obbIntersect(a, b)) {
        issues.push({
          objectId: idA, type: 'BUILDING_OVERLAP', severity: 'error', x: a.cx, y: 0, z: a.cz, relatedIds: [idB],
          evidence: `footprints of ${idA} and ${idB} intersect`,
          fix: 'Move or delete one building; town generation enforces spacing',
        });
      }
    }
  }

  // ---- Roads -------------------------------------------------------------
  for (const e of entities.filter((x) => x.components['Road'])) {
    checked.roads++;
    const road = e.components['Road']!;
    const points = road['points'] as PathPoint[];
    const width = road['width'] as number;
    const samples = samplePath(points, 2);
    let prev: { h: number; dist: number } | null = null;
    for (const s of samples) {
      const h = sampleHeight(grid, s.x, s.z);
      if (prev && s.dist > prev.dist) {
        const slope = Math.abs(h - prev.h) / (s.dist - prev.dist);
        if (slope > 0.38) {
          issues.push({
            objectId: e.id, type: 'ROAD_STEEP', severity: 'error', x: s.x, y: h, z: s.z, relatedIds: [],
            evidence: `road grade ${(slope * 100).toFixed(0)}% exceeds 38% at distance ${s.dist.toFixed(0)}m`,
            fix: 'Rebuild the road (world.buildRoad) to re-flatten the path profile, or reroute with gentler grade',
          });
        }
      }
      prev = { h, dist: s.dist };
      const px = -s.dirZ, pz = s.dirX;
      const edgeL = sampleHeight(grid, s.x + px * (width / 2), s.z + pz * (width / 2));
      const edgeR = sampleHeight(grid, s.x - px * (width / 2), s.z - pz * (width / 2));
      if (Math.max(edgeL, edgeR) > h + 0.3) {
        issues.push({
          objectId: e.id, type: 'ROAD_PIERCED', severity: 'warning', x: s.x, y: h, z: s.z, relatedIds: [],
          evidence: `terrain at road edge ${Math.max(edgeL, edgeR).toFixed(2)} rises above centerline ${h.toFixed(2)} (terrain changed after road was built)`,
          fix: 'Rebuild the road (world.buildRoad with the same points) to re-conform it to current terrain',
        });
      } else if (Math.abs(edgeL - edgeR) > 0.9) {
        issues.push({
          objectId: e.id, type: 'ROAD_TILT', severity: 'warning', x: s.x, y: h, z: s.z, relatedIds: [],
          evidence: `cross-slope across road width is ${Math.abs(edgeL - edgeR).toFixed(2)}m`,
          fix: 'Rebuild the road to re-flatten the cross profile',
        });
      }
    }
  }

  // ---- Rivers ------------------------------------------------------------
  for (const e of entities.filter((x) => x.components['River'])) {
    checked.rivers++;
    const river = e.components['River']!;
    const points = river['points'] as PathPoint[];
    const width = river['width'] as number;
    const waterLevel = river['waterLevel'] as number;
    const samples = samplePath(points, 2);
    let dry = 0;
    let prevBed: number | null = null;
    for (const s of samples) {
      const bed = sampleHeight(grid, s.x, s.z);
      const px = -s.dirZ, pz = s.dirX;
      const bank = Math.min(
        sampleHeight(grid, s.x + px * (width / 2 + 1.5), s.z + pz * (width / 2 + 1.5)),
        sampleHeight(grid, s.x - px * (width / 2 + 1.5), s.z - pz * (width / 2 + 1.5)),
      );
      if (waterLevel > bank - 0.1) {
        issues.push({
          objectId: e.id, type: 'RIVER_OVERFLOW', severity: 'error', x: s.x, y: waterLevel, z: s.z, relatedIds: [],
          evidence: `water level ${waterLevel.toFixed(2)} is above bank ${bank.toFixed(2)} at distance ${s.dist.toFixed(0)}m`,
          fix: 'Rebuild the river (world.buildRiver) to re-carve the channel and recompute the water level',
        });
      }
      if (bed > waterLevel + 0.15) dry++;
      if (prevBed !== null && bed - prevBed > 0.6) {
        issues.push({
          objectId: e.id, type: 'RIVER_UPHILL', severity: 'warning', x: s.x, y: bed, z: s.z, relatedIds: [],
          evidence: `riverbed rises ${(bed - prevBed).toFixed(2)}m against the flow direction`,
          fix: 'Rebuild the river; carving enforces a descending bed profile',
        });
      }
      prevBed = bed;
    }
    if (samples.length > 0 && dry / samples.length > 0.35) {
      issues.push({
        objectId: e.id, type: 'RIVER_DRY', severity: 'warning', x: points[0]!.x, y: waterLevel, z: points[0]!.z, relatedIds: [],
        evidence: `${Math.round((dry / samples.length) * 100)}% of the channel bed is above the water level`,
        fix: 'Rebuild the river with greater depth',
      });
    }
  }

  // ---- Bridges -----------------------------------------------------------
  // Road sample points for bridge connectivity. World-geometry entities
  // (Road/River/Bridge) store geometry in component world coordinates and
  // their Transform is only an anchor; editor moves translate the geometry
  // itself, so the audit evaluates component coordinates directly.
  const roadSamples: { x: number; z: number; roadId: string }[] = [];
  for (const r of entities.filter((x) => x.components['Road'])) {
    const pts = (r.components['Road']!['points'] ?? []) as PathPoint[];
    for (const s of samplePath(pts, 1)) roadSamples.push({ x: s.x, z: s.z, roadId: r.id });
  }
  for (const e of entities.filter((x) => x.components['Bridge'])) {
    checked.bridges++;
    const bridge = e.components['Bridge']!;
    const from = bridge['from'] as PathPoint;
    const to = bridge['to'] as PathPoint;
    const deck = bridge['deckHeight'] as number;
    // Connectivity: each end must land near a road (or another bridge end)
    // when the scene has roads. A gizmo move that shifts the span breaks it.
    if (roadSamples.length > 0) {
      for (const [label, p] of [['start', from], ['end', to]] as const) {
        let best = Infinity; let bestRoad = '';
        for (const s of roadSamples) {
          const d = Math.hypot(s.x - p.x, s.z - p.z);
          if (d < best) { best = d; bestRoad = s.roadId; }
        }
        if (best > 4) {
          issues.push({
            objectId: e.id, type: 'BRIDGE_DISCONNECTED', severity: 'error', x: p.x, y: deck, z: p.z, relatedIds: bestRoad ? [bestRoad] : [],
            evidence: `bridge ${label} end (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) is ${best.toFixed(1)}m from the nearest road point (tolerance 4m) — span no longer connects`,
            fix: 'Rebuild the bridge snapped to the nearest road endpoints (one-click fix), or move it back',
          });
        }
      }
    }
    for (const [label, p] of [['start', from], ['end', to]] as const) {
      const ground = sampleHeight(grid, p.x, p.z);
      if (deck - ground > 2.4) {
        issues.push({
          objectId: e.id, type: 'BRIDGE_END_FLOATING', severity: 'error', x: p.x, y: deck, z: p.z, relatedIds: [],
          evidence: `deck ${deck.toFixed(2)} is ${(deck - ground).toFixed(2)}m above terrain at the ${label} end (${ground.toFixed(2)}) — approach cannot connect`,
          fix: 'Rebuild the bridge (world.buildBridge) so the deck height follows current terrain, or flatten approaches with a road',
        });
      }
      if (ground > deck + 0.2) {
        issues.push({
          objectId: e.id, type: 'BRIDGE_END_BURIED', severity: 'error', x: p.x, y: deck, z: p.z, relatedIds: [],
          evidence: `terrain ${ground.toFixed(2)} at the ${label} end is above deck ${deck.toFixed(2)}`,
          fix: 'Rebuild the bridge at the current terrain heights',
        });
      }
    }
    const samples = samplePath([from, to], 1.5);
    const spanLen = samples[samples.length - 1]!.dist;
    let maxH = -Infinity, maxAt = samples[0]!;
    for (const s of samples) {
      if (s.dist < 4 || s.dist > spanLen - 4) continue; // approach pads live at the ends
      const h = sampleHeight(grid, s.x, s.z);
      if (h > maxH) { maxH = h; maxAt = s; }
    }
    if (deck < maxH + 0.3) {
      issues.push({
        objectId: e.id, type: 'BRIDGE_BURIED', severity: 'error', x: maxAt.x, y: deck, z: maxAt.z, relatedIds: [],
        evidence: `terrain ${maxH.toFixed(2)} rises to within ${(deck - maxH).toFixed(2)}m of the deck mid-span`,
        fix: 'Rebuild the bridge; deck height clears the highest terrain along the span',
      });
    }
    for (const pier of bridgePiers(grid, from, to, bridge['pierSpacing'] as number)) {
      if (deck - 0.4 <= pier.groundY) {
        issues.push({
          objectId: e.id, type: 'BRIDGE_PIER_BURIED', severity: 'warning', x: pier.x, y: pier.groundY, z: pier.z, relatedIds: [],
          evidence: `pier at (${pier.x.toFixed(1)}, ${pier.z.toFixed(1)}) has no visible length (ground ${pier.groundY.toFixed(2)} >= deck underside ${(deck - 0.4).toFixed(2)})`,
          fix: 'Rebuild the bridge or accept a causeway section here',
        });
      }
    }
  }

  // ---- Lakes -------------------------------------------------------------
  // Rim samples inside a river corridor are inflow/outflow channels, not
  // rim breaches (M32 TD-011: river->lake junctions must not false-alarm).
  const riverCorridors: { a: PathPoint; b: PathPoint; halfWidth: number }[] = [];
  for (const e of entities.filter((x) => x.components['River'])) {
    const river = e.components['River']!;
    const pts = (river['points'] as PathPoint[]) ?? [];
    // Carve influence extends to width*1.7 from the centerline
    // (terrain.ts carveChannel blend), so the exemption corridor
    // matches the carved footprint exactly.
    const halfWidth = ((river['width'] as number) ?? 4) * 1.7;
    for (let i = 0; i + 1 < pts.length; i++) riverCorridors.push({ a: pts[i]!, b: pts[i + 1]!, halfWidth });
  }
  const distToSegment = (px: number, pz: number, a: PathPoint, b: PathPoint): number => {
    const dx = b.x - a.x, dz = b.z - a.z;
    const len2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / len2));
    return Math.hypot(px - (a.x + t * dx), pz - (a.z + t * dz));
  };
  for (const e of entities.filter((x) => x.components['WaterBody'])) {
    checked.lakes++;
    const lake = e.components['WaterBody']!;
    const pos = posOf(e);
    const radius = lake['radius'] as number;
    const waterLevel = lake['waterLevel'] as number;
    let rimMin = Infinity;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const rx = pos.x + Math.cos(a) * radius, rz = pos.z + Math.sin(a) * radius;
      if (riverCorridors.some((c) => distToSegment(rx, rz, c.a, c.b) <= c.halfWidth)) continue;
      rimMin = Math.min(rimMin, sampleHeight(grid, rx, rz));
    }
    if (waterLevel > rimMin - 0.1) {
      issues.push({
        objectId: e.id, type: 'LAKE_OVERFLOW', severity: 'error', x: pos.x, y: waterLevel, z: pos.z, relatedIds: [],
        evidence: `water level ${waterLevel.toFixed(2)} exceeds lowest rim ${rimMin.toFixed(2)}`,
        fix: 'Rebuild the lake (world.buildLake) to re-flatten the basin',
      });
    }
  }

  // ---- Scatter / generic grounded entities -------------------------------
  const scatterGeo = new SceneGeometry(scene);
  for (const e of entities) {
    if (e.components['Building'] || e.components['Road'] || e.components['River'] || e.components['Bridge'] || e.components['WaterBody'] || e.components['Light'] || e.components['Camera']) continue;
    const mr = e.components['MeshRenderer'];
    if (!mr) continue;
    checked.scatter++;
    const pos = posOf(e);
    const ground = sampleHeight(grid, pos.x, pos.z);
    const primitive = mr['primitive'] as string | undefined;
    const sink = primitive === 'rock' ? 0.25 : 0;
    // Base height from world geometry when bounds are known (M32
    // TD-012): center-origin objects resting on terrain are legal;
    // the pos.y-as-base convention only applies to boundless scatter.
    const aabb = scatterGeo.worldBounds(e.id);
    const base = aabb ? aabb.min.y : pos.y;
    if (base - ground > 0.45) {
      issues.push({
        objectId: e.id, type: 'OBJECT_FLOATING', severity: 'error', x: pos.x, y: pos.y, z: pos.z, relatedIds: [],
        evidence: `object base ${base.toFixed(2)} floats ${(base - ground).toFixed(2)}m above terrain ${ground.toFixed(2)}`,
        fix: 'Re-place on terrain (entity.placeOnTerrain) or re-run scatter',
      });
    } else if (ground - base > 0.6 + sink) {
      issues.push({
        objectId: e.id, type: 'OBJECT_BURIED', severity: 'warning', x: pos.x, y: pos.y, z: pos.z, relatedIds: [],
        evidence: `terrain ${ground.toFixed(2)} covers the object base ${base.toFixed(2)} by ${(ground - base).toFixed(2)}m`,
        fix: 'Re-place on terrain (entity.placeOnTerrain)',
      });
    }
    for (const [bid, obb] of obbs) {
      if (pointInObb(obb, pos.x, pos.z, 0.3)) {
        issues.push({
          objectId: e.id, type: 'VEGETATION_IN_BUILDING', severity: 'error', x: pos.x, y: pos.y, z: pos.z, relatedIds: [bid],
          evidence: `scatter object stands inside building ${bid} footprint`,
          fix: 'Delete the object or move the building; scatter should exclude building footprints',
        });
      }
    }
  }

  return { issues, checked, ok: !issues.some((i) => i.severity === 'error') };
}
