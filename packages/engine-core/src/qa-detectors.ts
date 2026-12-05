// M32 QA Lab — extended deterministic detectors (collision / navigation /
// asset / flow / runtime / UI), built on the M13 diagnostics contract.
//
// READ-ONLY by construction (same discipline as diagnostics.ts):
// detectors consume a SceneData snapshot plus explicit QA inputs and
// produce structured issues. This module never writes the scene and
// never submits commands. Repairs are FixSuggestion drafts executed
// only through the M0 pipeline after explicit user authorization
// (planBatchFix + the M0 executor).
//
// Reproducibility (review #20): every report binds sceneRevision, input
// scene hash, detector version, rules/threshold version + config,
// environment fingerprint and a report hash over canonical issues.
// Same scene + inputs + config -> identical issues and reportHash.
// Incomplete inputs (no asset index, no terrain, no PlayerStart, ...)
// produce explicit skipped entries, never fabricated findings.

import type { EntityData, SceneData, TerrainGrid, Vec3 } from './scene.js';
import { sampleHeight } from './terrain.js';
import {
  SceneGeometry, canonicalJson, makeIssueId, numOf, objectVersionOf, r3,
  sceneSnapshotHash, vec3Of,
  type DiagnosticIssue, type DiagnosticReport, type FixSuggestion,
} from './diagnostics.js';
import { sha256Hex } from './hash.js';

export const QA_DETECTOR_VERSION = 'm32-qa-v1';
export const QA_RULES_VERSION = 'm32-rules-v1';

export type QaDetectorClass = 'collision' | 'navigation' | 'asset' | 'flow' | 'runtime' | 'ui';

export interface QaAssetIndexEntry {
  assetId: string;
  contentHash?: string;
  licenseStatus?: 'commercial' | 'noncommercial' | 'quarantined' | 'conflicted';
}

export interface QaInputs {
  /** Known assets; asset detector is skipped (explicitly) when absent. */
  assetIndex?: QaAssetIndexEntry[];
  /** Known scene ids for switch-target checks; absent -> that check skipped. */
  knownSceneIds?: string[];
  /** Commercial export intent: license-blocked assets become errors. */
  commercialMode?: boolean;
  /** Caller-provided environment fingerprint (test infra / perf-lab). */
  environmentFingerprint?: string;
}

export interface QaConfig {
  /** Interpenetration depth (m) above which a pair is an issue. */
  collisionPenetration: number;
  /** Vertical overlap (m) at or below which contact counts as resting. */
  collisionContactTol: number;
  /** Navigation grid cell size (m). */
  navCellSize: number;
  /** Max walkable height step between adjacent nav cells (m). */
  navMaxStep: number;
  /** Obstacle height above terrain (m) that blocks a nav cell. */
  navObstacleHeight: number;
  /** Pickup/interaction reach used for POI reachability (m). */
  navReachRadius: number;
  /** Max safe fall from spawn to ground (m). */
  spawnMaxFall: number;
  /** Estimated HUD text width budget (px at reference font). */
  uiTextWidthBudget: number;
}

export const DEFAULT_QA_CONFIG: QaConfig = {
  collisionPenetration: 0.15,
  collisionContactTol: 0.12,
  navCellSize: 1,
  navMaxStep: 0.9,
  navObstacleHeight: 0.6,
  navReachRadius: 2.5,
  spawnMaxFall: 10,
  uiTextWidthBudget: 420,
};

export interface QaIssue extends DiagnosticIssue {
  detectorClass: QaDetectorClass;
  detectorVersion: string;
}

export interface QaReport {
  sceneRevision: number;
  /** Hash of the input scene snapshot. */
  sceneHash: string;
  detectorVersion: string;
  rulesVersion: string;
  environmentFingerprint: string;
  issues: QaIssue[];
  checked: Record<QaDetectorClass, number>;
  skipped: { detectorClass: QaDetectorClass; reason: string }[];
  config: QaConfig;
  /** Hash over canonical issues + bindings: same inputs -> same hash. */
  reportHash: string;
}

interface QaCtx {
  scene: SceneData;
  geo: SceneGeometry;
  grid: TerrainGrid | null;
  cfg: QaConfig;
  revision: number;
  inputs: QaInputs;
}

function baseIssue(
  ctx: QaCtx, cls: QaDetectorClass, type: QaIssue['type'], severity: QaIssue['severity'],
  e: EntityData, relatedIds: string[], position: Vec3,
  extent: { min: Vec3; max: Vec3 }, rule: string,
  threshold: Record<string, number>, measured: Record<string, number>,
  confidence: number, evidence: string, fix: FixSuggestion,
): QaIssue {
  return {
    issueId: makeIssueId(type, e.id, relatedIds, position),
    type, severity, objectId: e.id, relatedIds, position, extent, rule,
    threshold, measured, certainty: 'deterministic', confidence, evidence, fix,
    sceneRevision: ctx.revision, objectVersion: objectVersionOf(e),
    detectorClass: cls, detectorVersion: QA_DETECTOR_VERSION,
  };
}

function noFix(reason: string, description: string): FixSuggestion {
  return { kind: 'none', description, autoFixable: false, reason, commands: [] };
}

function positionFix(ctx: QaCtx, e: EntityData, targetWorld: Vec3, description: string): FixSuggestion {
  const local = ctx.geo.worldToParentLocal(e.id, targetWorld);
  const t = e.components['Transform'] ?? {};
  const rot = vec3Of(t['rotation'], { x: 0, y: 0, z: 0 });
  const scale = vec3Of(t['scale'], { x: 1, y: 1, z: 1 });
  return {
    kind: 'setPosition', description, autoFixable: true, targetPosition: targetWorld,
    commands: [{ type: 'component.set', params: { entityId: e.id, componentType: 'Transform', fields: { position: local, rotation: rot, scale } } }],
  };
}

function terrainAt(ctx: QaCtx, x: number, z: number): number {
  return ctx.grid ? sampleHeight(ctx.grid, x, z) : Number.NEGATIVE_INFINITY;
}

function isAncestor(scene: SceneData, a: string, b: string): boolean {
  let cur = scene.entities[b]?.parentId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    if (cur === a) return true;
    seen.add(cur);
    cur = scene.entities[cur]?.parentId;
  }
  return false;
}

// ---- collision -----------------------------------------------------------------

const COLLISION_EXCLUDED = ['Road', 'River', 'Bridge', 'WaterBody', 'Light', 'Camera', 'PlayerStart', 'Quest', 'Trigger'];

function detectCollision(ctx: QaCtx, issues: QaIssue[]): number {
  const candidates: { e: EntityData; min: Vec3; max: Vec3; center: Vec3 }[] = [];
  for (const e of Object.values(ctx.scene.entities)) {
    if (COLLISION_EXCLUDED.some((c) => e.components[c])) continue;
    if (e.tags.includes('qa:exempt-collision') || e.components['Diagnostics']?.['exemptCollision'] === true) continue;
    const b = ctx.geo.worldBounds(e.id);
    if (b) candidates.push({ e, min: b.min, max: b.max, center: b.center });
  }
  // Spatial hash (4m cells) to keep pair checks near-linear.
  const cell = 4;
  const buckets = new Map<string, number[]>();
  candidates.forEach((c, i) => {
    const x0 = Math.floor(c.min.x / cell), x1 = Math.floor(c.max.x / cell);
    const z0 = Math.floor(c.min.z / cell), z1 = Math.floor(c.max.z / cell);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const k = `${x},${z}`;
      const list = buckets.get(k) ?? [];
      list.push(i);
      buckets.set(k, list);
    }
  });
  const seenPairs = new Set<string>();
  for (const list of buckets.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = candidates[list[i]!]!, b = candidates[list[j]!]!;
        const pairKey = [a.e.id, b.e.id].sort().join('|');
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        if (isAncestor(ctx.scene, a.e.id, b.e.id) || isAncestor(ctx.scene, b.e.id, a.e.id)) continue;
        const ox = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x);
        const oy = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y);
        const oz = Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z);
        if (ox <= 0 || oy <= 0 || oz <= 0) continue;
        // Resting contact: shallow vertical overlap with XZ overlap is a
        // legal support contact (crate on crate, prop on deck), not
        // interpenetration (TD-012 legal-contact rule).
        if (oy <= ctx.cfg.collisionContactTol) continue;
        const penetration = Math.min(ox, oy, oz);
        // Boundary-inclusive threshold (epsilon guards float noise at
        // exactly-threshold contacts, which are legal).
        if (penetration <= ctx.cfg.collisionPenetration + 1e-9) continue;
        // Deterministic mover: lexicographically later entity id.
        const [mover, other] = a.e.id < b.e.id ? [b, a] : [a, b];
        // Fix axis: horizontal separation only. Vertical separation
        // ungrounds terrain-sited objects (trees, rocks, buildings) and
        // oscillates with FLOATING/BURIED repairs (the geometry fix
        // re-grounds the mover back into the pair). Horizontal separation
        // always resolves AABB interpenetration — penetration > threshold
        // implies overlap on every axis — while preserving grounding.
        const axis = ox <= oz ? 'x' : 'z';
        const separation = (axis === 'x' ? ox : oz) + 0.02;
        const dir = (axis === 'x' ? mover.center.x - other.center.x : mover.center.z - other.center.z) >= 0 ? 1 : -1;
        const pos = ctx.geo.worldPosition(mover.e.id);
        const target = { ...pos };
        target[axis] += dir * separation;
        const mid = {
          x: (Math.max(a.min.x, b.min.x) + Math.min(a.max.x, b.max.x)) / 2,
          y: (Math.max(a.min.y, b.min.y) + Math.min(a.max.y, b.max.y)) / 2,
          z: (Math.max(a.min.z, b.min.z) + Math.min(a.max.z, b.max.z)) / 2,
        };
        issues.push(baseIssue(ctx, 'collision', 'COLLISION_INTERPENETRATION',
          penetration > 0.5 ? 'error' : 'warning', mover.e, [other.e.id], mid,
          { min: { x: Math.max(a.min.x, b.min.x), y: Math.max(a.min.y, b.min.y), z: Math.max(a.min.z, b.min.z) }, max: { x: Math.min(a.max.x, b.max.x), y: Math.min(a.max.y, b.max.y), z: Math.min(a.max.z, b.max.z) } },
          'minAxisOverlap > collisionPenetration && verticalOverlap > collisionContactTol',
          { collisionPenetration: ctx.cfg.collisionPenetration, collisionContactTol: ctx.cfg.collisionContactTol },
          { penetration: r3(penetration), overlapX: r3(ox), overlapY: r3(oy), overlapZ: r3(oz) },
          Math.min(1, 0.5 + (penetration - ctx.cfg.collisionPenetration) / 2),
          `${mover.e.id} interpenetrates ${other.e.id} by ${penetration.toFixed(2)}m (overlap ${ox.toFixed(2)}x${oy.toFixed(2)}x${oz.toFixed(2)}m)`,
          positionFix(ctx, mover.e, target, `沿 ${axis.toUpperCase()} 轴分离 ${separation.toFixed(2)}m 解除穿插`)));
      }
    }
  }
  return candidates.length;
}

// ---- navigation ------------------------------------------------------------------

interface NavField {
  cols: number; rows: number; cellSize: number;
  originX: number; originZ: number;
  reachable: Uint8Array;
  heights: Float64Array;
}

function buildNavField(ctx: QaCtx): NavField | null {
  const g = ctx.grid;
  if (!g) return null;
  const cs = ctx.cfg.navCellSize;
  const cols = Math.max(1, Math.floor(((g.width - 1) * g.cellSize) / cs));
  const rows = Math.max(1, Math.floor(((g.depth - 1) * g.cellSize) / cs));
  const heights = new Float64Array(cols * rows);
  const blocked = new Uint8Array(cols * rows);
  const center = (cx: number, cz: number): { x: number; z: number } => ({ x: g.originX + (cx + 0.5) * cs, z: g.originZ + (cz + 0.5) * cs });
  for (let cz = 0; cz < rows; cz++) {
    for (let cx = 0; cx < cols; cx++) {
      const c = center(cx, cz);
      heights[cz * cols + cx] = sampleHeight(g, c.x, c.z);
    }
  }
  // Water: below a WaterBody surface within its radius.
  for (const e of Object.values(ctx.scene.entities)) {
    const w = e.components['WaterBody'];
    if (!w) continue;
    const pos = ctx.geo.worldPosition(e.id);
    const r = numOf(w['radius'], 10);
    const level = numOf(w['waterLevel'], pos.y);
    for (let cz = 0; cz < rows; cz++) {
      for (let cx = 0; cx < cols; cx++) {
        const c = center(cx, cz);
        if (Math.hypot(c.x - pos.x, c.z - pos.z) <= r && heights[cz * cols + cx]! < level - 0.3) blocked[cz * cols + cx] = 1;
      }
    }
  }
  // Obstacles: entity AABBs rising above terrain. Bridge decks unblock
  // water/terrain-height blocking (the deck is walkable across the
  // river), but FID-01 (judge finding, 2026-12-05): a blocking entity
  // standing ON a deck (closed gate/door) must still block its cells —
  // the previous force-clear erased deck obstacles and made gated
  // bridges invisible to this detector. Deck-cell obstacle tests use
  // the deck height (bridge deckHeight) as the ground reference, and
  // an entity only blocks a deck cell if it rises from deck level
  // (bounds bottom below deck+threshold): a raised/open gate whose
  // bounds start above that band does not block, and low decorative
  // props (top within the threshold above deck) stay clear.
  const deckCells = new Set<number>();
  const deckHeightAt = new Map<number, number>();
  for (const e of Object.values(ctx.scene.entities)) {
    const bridge = e.components['Bridge'];
    if (!bridge) continue;
    const from = bridge['from'] as { x: number; z: number }, to = bridge['to'] as { x: number; z: number };
    const w = numOf(bridge['width'], 4) / 2;
    const deckY = numOf(bridge['deckHeight'], 0);
    // Exact deck footprint (FID-01 follow-up): a cell is deck iff its
    // center lies within the bridge half-width of the from->to segment
    // (plus half a cell so diagonal decks stay continuous). The prior
    // square-span dilation made the deck up to ~2m wider than physical
    // on each side, creating phantom walkable margins beside gates.
    const segDx = to.x - from.x, segDz = to.z - from.z;
    const segLen2 = segDx * segDx + segDz * segDz;
    const reach = w + cs * 0.5;
    const minCx = Math.max(0, Math.floor((Math.min(from.x, to.x) - reach - g.originX) / cs));
    const maxCx = Math.min(cols - 1, Math.floor((Math.max(from.x, to.x) + reach - g.originX) / cs));
    const minCz = Math.max(0, Math.floor((Math.min(from.z, to.z) - reach - g.originZ) / cs));
    const maxCz = Math.min(rows - 1, Math.floor((Math.max(from.z, to.z) + reach - g.originZ) / cs));
    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const c = center(cx, cz);
        const t = segLen2 > 0 ? Math.max(0, Math.min(1, ((c.x - from.x) * segDx + (c.z - from.z) * segDz) / segLen2)) : 0;
        const px = from.x + segDx * t, pz = from.z + segDz * t;
        if (Math.hypot(c.x - px, c.z - pz) <= reach) {
          const idx = cz * cols + cx;
          deckCells.add(idx);
          deckHeightAt.set(idx, Math.max(deckHeightAt.get(idx) ?? -Infinity, deckY));
        }
      }
    }
  }
  const obstacleBlocked = new Set<number>();
  for (const e of Object.values(ctx.scene.entities)) {
    if (e.components['Bridge']) continue;
    if (e.components['Road'] || e.components['River'] || e.components['WaterBody']) continue;
    if (['Light', 'Camera', 'PlayerStart', 'Quest', 'Trigger', 'Item', 'Interactable', 'Npc'].some((c) => e.components[c])) continue;
    const b = ctx.geo.worldBounds(e.id);
    if (!b) continue;
    const x0 = Math.max(0, Math.floor((b.min.x - g.originX) / cs)), x1 = Math.min(cols - 1, Math.floor((b.max.x - g.originX) / cs));
    const z0 = Math.max(0, Math.floor((b.min.z - g.originZ) / cs)), z1 = Math.min(rows - 1, Math.floor((b.max.z - g.originZ) / cs));
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const idx = cz * cols + cx;
        const deckY = deckHeightAt.get(idx);
        if (deckY !== undefined) {
          // On a bridge deck: block only if the entity rises from deck
          // level above the obstacle threshold. Entities floating
          // above the band (opened/raised gates) and low props whose
          // top stays within the threshold do not block.
          if (b.min.y < deckY + ctx.cfg.navObstacleHeight && b.max.y - deckY > ctx.cfg.navObstacleHeight) {
            blocked[idx] = 1;
            obstacleBlocked.add(idx);
          }
        } else if (b.max.y - heights[idx]! > ctx.cfg.navObstacleHeight) {
          blocked[idx] = 1;
          obstacleBlocked.add(idx);
        }
      }
    }
  }
  // Decks unblock water/terrain blocking, never entity obstacles.
  for (const idx of deckCells) if (!obstacleBlocked.has(idx)) blocked[idx] = 0;
  // BFS from PlayerStart over walkable cells (step constraint).
  const reachable = new Uint8Array(cols * rows);
  const starts = Object.values(ctx.scene.entities).filter((e) => e.components['PlayerStart']);
  const queue: number[] = [];
  for (const s of starts) {
    const pos = ctx.geo.worldPosition(s.id);
    const cx = Math.floor((pos.x - g.originX) / cs), cz = Math.floor((pos.z - g.originZ) / cs);
    if (cx >= 0 && cz >= 0 && cx < cols && cz < rows) {
      const idx = cz * cols + cx;
      if (!reachable[idx]) { reachable[idx] = 1; queue.push(idx); }
    }
  }
  while (queue.length > 0) {
    const idx = queue.shift()!;
    const cx = idx % cols, cz = Math.floor(idx / cols);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = cx + dx, nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= cols || nz >= rows) continue;
      const nidx = nz * cols + nx;
      if (reachable[nidx] || blocked[nidx]) continue;
      if (Math.abs(heights[nidx]! - heights[idx]!) > ctx.cfg.navMaxStep && !deckCells.has(nidx) && !deckCells.has(idx)) continue;
      reachable[nidx] = 1;
      queue.push(nidx);
    }
  }
  return { cols, rows, cellSize: cs, originX: g.originX, originZ: g.originZ, reachable, heights };
}

function nearestReachable(nav: NavField, x: number, z: number): { x: number; z: number; dist: number } | null {
  let best: { x: number; z: number; dist: number } | null = null;
  for (let cz = 0; cz < nav.rows; cz++) {
    for (let cx = 0; cx < nav.cols; cx++) {
      if (!nav.reachable[cz * nav.cols + cx]) continue;
      const wx = nav.originX + (cx + 0.5) * nav.cellSize, wz = nav.originZ + (cz + 0.5) * nav.cellSize;
      const d = Math.hypot(wx - x, wz - z);
      if (!best || d < best.dist) best = { x: wx, z: wz, dist: d };
    }
  }
  return best;
}

function detectNavigation(ctx: QaCtx, issues: QaIssue[], skipped: QaReport['skipped']): number {
  if (!ctx.grid) { skipped.push({ detectorClass: 'navigation', reason: 'no terrain grid: walkability cannot be derived' }); return 0; }
  const starts = Object.values(ctx.scene.entities).filter((e) => e.components['PlayerStart']);
  if (starts.length === 0) { skipped.push({ detectorClass: 'navigation', reason: 'no PlayerStart: reachability origin undefined' }); return 0; }
  const nav = buildNavField(ctx)!;
  interface Poi { e: EntityData; x: number; z: number; reach: number; label: string; patrolIndex?: number; relatedIds?: string[] }
  const pois: Poi[] = [];
  for (const e of Object.values(ctx.scene.entities)) {
    const pos = ctx.geo.worldPosition(e.id);
    if (e.components['Item']) pois.push({ e, x: pos.x, z: pos.z, reach: 1.5, label: 'item pickup' });
    const inter = e.components['Interactable'];
    if (inter) pois.push({ e, x: pos.x, z: pos.z, reach: numOf(inter['range'], 2.5), label: 'interactable' });
    const npc = e.components['Npc'];
    if (npc) {
      pois.push({ e, x: pos.x, z: pos.z, reach: 2, label: 'npc spawn' });
      const pts = (npc['patrolPoints'] ?? []) as { x: number; z: number }[];
      pts.forEach((p, i) => pois.push({ e, x: p.x, z: p.z, reach: 1, label: `patrol point ${i}`, patrolIndex: i }));
    }
    const quest = e.components['Quest'];
    if (quest && quest['objectiveKind'] === 'reach') {
      const target = ctx.scene.entities[String(quest['targetId'] ?? '')];
      if (target) {
        const tp = ctx.geo.worldPosition(target.id);
        // The fix relocates the TARGET entity, so the issue's object is
        // the target (planner merge + staleness must track the moved
        // object); the quest holder rides along as a related id.
        pois.push({ e: target, x: tp.x, z: tp.z, reach: 2, label: 'quest reach target', relatedIds: [e.id] });
      }
    }
  }
  let checked = 0;
  for (const poi of pois) {
    checked++;
    const near = nearestReachable(nav, poi.x, poi.z);
    const dist = near ? near.dist : Number.POSITIVE_INFINITY;
    if (dist <= poi.reach) continue;
    const pos = ctx.geo.worldPosition(poi.e.id);
    const groundHere = terrainAt(ctx, poi.x, poi.z);
    let fix: FixSuggestion;
    if (near && poi.patrolIndex !== undefined) {
      const npc = poi.e.components['Npc']!;
      const pts = ((npc['patrolPoints'] ?? []) as { x: number; z: number }[]).map((p, i) => (i === poi.patrolIndex ? { x: r3(near.x), z: r3(near.z) } : p));
      fix = {
        kind: 'setPosition', description: `将巡逻点 ${poi.patrolIndex} 移至最近可达格`, autoFixable: true,
        commands: [{ type: 'component.set', params: { entityId: poi.e.id, componentType: 'Npc', fields: { ...npc, patrolPoints: pts } } }],
      };
    } else if (near) {
      const groundThere = terrainAt(ctx, near.x, near.z);
      const dy = Number.isFinite(groundHere) && Number.isFinite(groundThere) ? groundThere - groundHere : 0;
      fix = positionFix(ctx, poi.e, { x: near.x, y: pos.y + dy, z: near.z }, '移至最近可达位置');
    } else {
      fix = noFix('no reachable cell exists (spawn area fully enclosed)', '手动打开通路或调整出生点');
    }
    issues.push(baseIssue(ctx, 'navigation', 'NAV_UNREACHABLE', 'error', poi.e, poi.relatedIds ?? [],
      { x: poi.x, y: Number.isFinite(groundHere) ? groundHere : pos.y, z: poi.z },
      { min: { x: poi.x - 0.5, y: pos.y, z: poi.z - 0.5 }, max: { x: poi.x + 0.5, y: pos.y + 1, z: poi.z + 0.5 } },
      'nearestReachableDistance > reachRadius',
      { navReachRadius: poi.reach, navCellSize: ctx.cfg.navCellSize, navMaxStep: ctx.cfg.navMaxStep },
      { distanceToReachable: Number.isFinite(dist) ? r3(dist) : -1, reachRadius: poi.reach },
      1,
      `${poi.label} at (${poi.x.toFixed(1)}, ${poi.z.toFixed(1)}) is ${Number.isFinite(dist) ? `${dist.toFixed(1)}m` : 'infinitely far'} from the nearest reachable cell (reach ${poi.reach}m)`,
      fix));
  }
  return checked;
}

// ---- asset -----------------------------------------------------------------------

function collectAssetRefs(e: EntityData): { assetId: string; field: string }[] {
  const out: { assetId: string; field: string }[] = [];
  const walk = (v: unknown, path: string): void => {
    if (typeof v !== 'object' || v === null) return;
    const o = v as Record<string, unknown>;
    if (typeof o['assetId'] === 'string' && o['assetId']) out.push({ assetId: o['assetId'], field: path });
    for (const [k, val] of Object.entries(o)) walk(val, `${path}.${k}`);
  };
  for (const [type, comp] of Object.entries(e.components)) walk(comp, type);
  return out;
}

function detectAsset(ctx: QaCtx, issues: QaIssue[], skipped: QaReport['skipped']): number {
  if (!ctx.inputs.assetIndex) {
    skipped.push({ detectorClass: 'asset', reason: 'asset index not provided: references cannot be resolved' });
    return 0;
  }
  const index = new Map(ctx.inputs.assetIndex.map((a) => [a.assetId, a]));
  let checked = 0;
  for (const e of Object.values(ctx.scene.entities)) {
    const refs = collectAssetRefs(e);
    if (refs.length === 0) continue;
    checked++;
    const pos = ctx.geo.worldPosition(e.id);
    const b = ctx.geo.worldBounds(e.id);
    const extent = b ? { min: b.min, max: b.max } : { min: pos, max: pos };
    for (const ref of refs) {
      const entry = index.get(ref.assetId);
      if (!entry) {
        issues.push(baseIssue(ctx, 'asset', 'ASSET_REF_MISSING', 'error', e, [], pos, extent,
          'assetRef must resolve in the asset index', {},
          { refCount: refs.length }, 1,
          `${ref.field} references asset "${ref.assetId}" which is not in the asset index`,
          noFix('cannot invent a replacement asset; re-import or rebind the reference', '手动重新绑定或导入缺失资产')));
        continue;
      }
      const status = entry.licenseStatus ?? 'commercial';
      const blocked = ctx.inputs.commercialMode
        ? status !== 'commercial'
        : status === 'quarantined' || status === 'conflicted';
      if (blocked) {
        issues.push(baseIssue(ctx, 'asset', 'ASSET_LICENSE_BLOCKED',
          ctx.inputs.commercialMode ? 'error' : 'warning', e, [], pos, extent,
          ctx.inputs.commercialMode ? 'commercial build requires commercial license status' : 'quarantined/conflicted assets must not ship silently',
          {}, { refCount: refs.length }, 1,
          `${ref.field} references asset "${ref.assetId}" with license status "${status}"${ctx.inputs.commercialMode ? ' in a commercial build' : ''}`,
          noFix('license state is governed by the asset library (M16); resolve or replace the asset there', '在资产库解决许可状态或替换资产')));
      }
    }
  }
  return checked;
}

// ---- flow --------------------------------------------------------------------------

function detectFlow(ctx: QaCtx, issues: QaIssue[], skipped: QaReport['skipped']): number {
  const entities = Object.values(ctx.scene.entities);
  const byId = ctx.scene.entities;
  const itemSupply = new Map<string, number>();
  for (const e of entities) {
    const item = e.components['Item'];
    if (item && typeof item['itemId'] === 'string' && item['itemId']) itemSupply.set(item['itemId'], (itemSupply.get(item['itemId']) ?? 0) + 1);
    const inter = e.components['Interactable'];
    if (inter && inter['kind'] === 'pickup' && typeof inter['itemId'] === 'string' && inter['itemId']) {
      itemSupply.set(inter['itemId'], (itemSupply.get(inter['itemId']) ?? 0) + 1);
    }
  }
  const quests = entities.filter((e) => e.components['Quest']);
  const questIds = new Set(quests.map((q) => String(q.components['Quest']!['questId'] ?? '')).filter(Boolean));
  let checked = 0;
  const extentOf = (e: EntityData): { min: Vec3; max: Vec3 } => {
    const b = ctx.geo.worldBounds(e.id);
    const pos = ctx.geo.worldPosition(e.id);
    return b ? { min: b.min, max: b.max } : { min: pos, max: pos };
  };
  for (const q of quests) {
    checked++;
    const quest = q.components['Quest']!;
    const pos = ctx.geo.worldPosition(q.id);
    const kind = String(quest['objectiveKind'] ?? 'collect');
    const targetId = String(quest['targetId'] ?? '');
    const count = numOf(quest['count'], 1);
    if (kind === 'collect') {
      const supply = itemSupply.get(targetId) ?? 0;
      const reward = String(quest['rewardItemId'] ?? '');
      if (reward && reward === targetId && supply < count) {
        issues.push(baseIssue(ctx, 'flow', 'FLOW_QUEST_CYCLE', 'error', q, [], pos, extentOf(q),
          'quest requires its own reward item with insufficient world supply (unsatisfiable loop)', {},
          { required: count, supply }, 1,
          `quest "${String(quest['questId'] ?? q.id)}" requires ${count}x "${targetId}" but only ${supply} exist in the world and the quest itself is the reward source`,
          noFix('quest economy is a design decision; add supply or change the reward', '手动调整任务供给或奖励')));
      } else if (supply < count) {
        issues.push(baseIssue(ctx, 'flow', 'FLOW_QUEST_TARGET_MISSING', 'error', q, [], pos, extentOf(q),
          'collect supply >= quest count', {},
          { required: count, supply }, 1,
          `quest "${String(quest['questId'] ?? q.id)}" requires ${count}x "${targetId}" but only ${supply} exist in the world`,
          noFix('quest content is a design decision; place more items or lower the count', '手动补充物品或调整数量')));
      }
    } else if (kind === 'reach') {
      if (!targetId || !byId[targetId]) {
        issues.push(baseIssue(ctx, 'flow', 'FLOW_QUEST_TARGET_MISSING', 'error', q, [], pos, extentOf(q),
          'reach target entity must exist', {}, {}, 1,
          `quest "${String(quest['questId'] ?? q.id)}" reach target "${targetId || '(empty)'}" does not exist`,
          noFix('quest target is a design decision', '手动指定任务目标')));
      }
    } else if (kind === 'talk') {
      const target = targetId ? byId[targetId] : undefined;
      if (!target || !target.components['Npc']) {
        issues.push(baseIssue(ctx, 'flow', 'FLOW_QUEST_TARGET_MISSING', 'error', q, target ? [target.id] : [], pos, extentOf(q),
          'talk target must be an existing Npc entity', {}, {}, 1,
          `quest "${String(quest['questId'] ?? q.id)}" talk target "${targetId || '(empty)'}" is not an existing NPC`,
          noFix('quest target is a design decision', '手动指定对话 NPC')));
      }
    }
  }
  for (const e of entities) {
    const trig = e.components['Trigger'];
    if (trig) {
      checked++;
      const pos = ctx.geo.worldPosition(e.id);
      if (trig['action'] === 'sceneSwitch') {
        const target = String(trig['targetScene'] ?? '');
        if (!target) {
          issues.push(baseIssue(ctx, 'flow', 'FLOW_SWITCH_TARGET_MISSING', 'error', e, [], pos, extentOf(e),
            'sceneSwitch trigger requires a targetScene', {}, {}, 1,
            'sceneSwitch trigger has an empty targetScene',
            noFix('switch destination is a design decision', '手动指定目标场景')));
        } else if (ctx.inputs.knownSceneIds && !ctx.inputs.knownSceneIds.includes(target)) {
          issues.push(baseIssue(ctx, 'flow', 'FLOW_SWITCH_TARGET_MISSING', 'error', e, [], pos, extentOf(e),
            'sceneSwitch target must be a known scene id', {}, {}, 1,
            `sceneSwitch target "${target}" is not a known scene`,
            noFix('switch destination is a design decision', '手动指定目标场景')));
        }
      }
      if (trig['action'] === 'questComplete') {
        const qid = String(trig['questId'] ?? '');
        if (!qid || !questIds.has(qid)) {
          issues.push(baseIssue(ctx, 'flow', 'FLOW_QUEST_TARGET_MISSING', 'error', e, [], pos, extentOf(e),
            'questComplete trigger must reference an existing questId', {}, {}, 1,
            `questComplete trigger references unknown quest "${qid || '(empty)'}"`,
            noFix('quest binding is a design decision', '手动绑定任务')));
        }
      }
    }
    const inter = e.components['Interactable'];
    if (inter) {
      checked++;
      const pos = ctx.geo.worldPosition(e.id);
      if (inter['kind'] === 'pickup' && !String(inter['itemId'] ?? '')) {
        issues.push(baseIssue(ctx, 'flow', 'FLOW_INTERACT_TARGET_MISSING', 'warning', e, [], pos, extentOf(e),
          'pickup interactable requires an itemId', {}, {}, 1,
          'pickup interactable grants no item (empty itemId)',
          noFix('granted item is a design decision', '手动指定拾取物品')));
      }
    }
    const item = e.components['Item'];
    if (item) {
      checked++;
      if (!String(item['itemId'] ?? '')) {
        const pos = ctx.geo.worldPosition(e.id);
        issues.push(baseIssue(ctx, 'flow', 'FLOW_INTERACT_TARGET_MISSING', 'warning', e, [], pos, extentOf(e),
          'Item entity requires an itemId', {}, {}, 1,
          'Item entity has an empty itemId (pickup would grant nothing)',
          noFix('item identity is a design decision', '手动指定物品 ID')));
      }
    }
  }
  if (!ctx.inputs.knownSceneIds) {
    skipped.push({ detectorClass: 'flow', reason: 'known scene ids not provided: switch-target existence check limited to empty targets' });
  }
  return checked;
}

// ---- runtime ------------------------------------------------------------------------

function detectRuntime(ctx: QaCtx, issues: QaIssue[], skipped: QaReport['skipped']): number {
  const starts = Object.values(ctx.scene.entities).filter((e) => e.components['PlayerStart']);
  if (starts.length === 0) {
    skipped.push({ detectorClass: 'runtime', reason: 'no PlayerStart: spawn safety cannot be evaluated' });
    return 0;
  }
  const nav = ctx.grid ? buildNavField(ctx) : null;
  let checked = 0;
  for (const s of starts) {
    checked++;
    const pos = ctx.geo.worldPosition(s.id);
    const capsule = { min: { x: pos.x - 0.35, y: pos.y, z: pos.z - 0.35 }, max: { x: pos.x + 0.35, y: pos.y + 1.7, z: pos.z + 0.35 } };
    const extent = { min: capsule.min, max: capsule.max };
    // Blocked: capsule interpenetrates an obstacle AABB.
    let blocker: EntityData | null = null;
    let blockPen = 0;
    for (const e of Object.values(ctx.scene.entities)) {
      if (e.id === s.id) continue;
      if (['Road', 'River', 'Bridge', 'WaterBody', 'Light', 'Camera', 'Quest', 'Trigger', 'Item', 'Interactable'].some((c) => e.components[c])) continue;
      const b = ctx.geo.worldBounds(e.id);
      if (!b) continue;
      const ox = Math.min(capsule.max.x, b.max.x) - Math.max(capsule.min.x, b.min.x);
      const oy = Math.min(capsule.max.y, b.max.y) - Math.max(capsule.min.y, b.min.y);
      const oz = Math.min(capsule.max.z, b.max.z) - Math.max(capsule.min.z, b.min.z);
      if (ox > 0.05 && oy > 0.05 && oz > 0.05) { blocker = e; blockPen = Math.min(ox, oy, oz); break; }
    }
    const ground = terrainAt(ctx, pos.x, pos.z);
    const fall = Number.isFinite(ground) ? pos.y - ground : Number.POSITIVE_INFINITY;
    let inWater = false;
    for (const e of Object.values(ctx.scene.entities)) {
      const w = e.components['WaterBody'];
      if (!w) continue;
      const wp = ctx.geo.worldPosition(e.id);
      if (Math.hypot(pos.x - wp.x, pos.z - wp.z) <= numOf(w['radius'], 10) && Number.isFinite(ground) && ground < numOf(w['waterLevel'], wp.y) - 0.3) inWater = true;
    }
    let triggerRisk: EntityData | null = null;
    for (const e of Object.values(ctx.scene.entities)) {
      const trig = e.components['Trigger'];
      if (!trig || trig['action'] !== 'sceneSwitch' || trig['once'] === true) continue;
      const tp = ctx.geo.worldPosition(e.id);
      if (Math.hypot(pos.x - tp.x, pos.z - tp.z) <= numOf(trig['radius'], 3)) { triggerRisk = e; break; }
    }
    const safeFix = (): FixSuggestion => {
      if (nav) {
        const near = nearestReachable(nav, pos.x, pos.z);
        if (near) {
          const g = terrainAt(ctx, near.x, near.z);
          return positionFix(ctx, s, { x: near.x, y: Number.isFinite(g) ? g : pos.y, z: near.z }, '移出生点至最近安全地面');
        }
      }
      return noFix('no safe spawn cell derivable (no terrain/reachable ground)', '手动调整出生点');
    };
    if (blocker) {
      issues.push(baseIssue(ctx, 'runtime', 'RUNTIME_SPAWN_BLOCKED', 'error', s, [blocker.id], pos, extent,
        'spawn capsule must not interpenetrate obstacle AABBs', {},
        { penetration: r3(blockPen) }, 1,
        `spawn capsule interpenetrates ${blocker.id} by ${blockPen.toFixed(2)}m (player would spawn stuck)`,
        safeFix()));
    }
    if (!Number.isFinite(ground) || fall > ctx.cfg.spawnMaxFall || inWater) {
      issues.push(baseIssue(ctx, 'runtime', 'RUNTIME_SPAWN_UNSAFE', 'error', s, [], pos, extent,
        'spawn ground within spawnMaxFall and not submerged',
        { spawnMaxFall: ctx.cfg.spawnMaxFall },
        { fallDistance: Number.isFinite(fall) ? r3(fall) : -1, inWater: inWater ? 1 : 0 }, 1,
        !Number.isFinite(ground)
          ? 'spawn has no terrain ground below (void spawn)'
          : inWater
            ? 'spawn ground is below water level (submerged spawn)'
            : `spawn is ${fall.toFixed(1)}m above ground (max safe fall ${ctx.cfg.spawnMaxFall}m)`,
        safeFix()));
    }
    if (triggerRisk) {
      issues.push(baseIssue(ctx, 'runtime', 'RUNTIME_SPAWN_UNSAFE', 'warning', s, [triggerRisk.id], pos, extent,
        'spawn must not sit inside a repeating sceneSwitch trigger', {}, {}, 1,
        `spawn is inside repeating sceneSwitch trigger ${triggerRisk.id} (instant re-trigger loop risk)`,
        safeFix()));
    }
  }
  if (starts.length > 1) {
    const s = starts[0]!;
    const pos = ctx.geo.worldPosition(s.id);
    issues.push(baseIssue(ctx, 'runtime', 'RUNTIME_SPAWN_UNSAFE', 'warning', s, starts.slice(1).map((x) => x.id), pos,
      { min: pos, max: pos }, 'exactly one PlayerStart', {}, { spawnCount: starts.length }, 1,
      `scene has ${starts.length} PlayerStart entities (spawn choice is ambiguous)`,
      noFix('which spawn is canonical is a design decision', '手动保留一个出生点')));
  }
  return checked;
}

// ---- UI -----------------------------------------------------------------------------

const UI_TEXT_FIELDS: { comp: string; field: string; required: boolean }[] = [
  { comp: 'Interactable', field: 'prompt', required: true },
  { comp: 'Quest', field: 'title', required: true },
  { comp: 'Trigger', field: 'message', required: false },
  { comp: 'Item', field: 'displayName', required: false },
  { comp: 'Npc', field: 'displayName', required: false },
];

/** Deterministic HUD text width estimate (px): CJK glyphs 14px, latin 7px avg. */
export function estimateTextWidthPx(text: string): number {
  let w = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    w += code >= 0x1100 ? 14 : 7;
  }
  return w;
}

function detectUi(ctx: QaCtx, issues: QaIssue[]): number {
  let checked = 0;
  const questIdOwners = new Map<string, string>();
  const itemIdOwners = new Map<string, string>();
  for (const e of Object.values(ctx.scene.entities)) {
    const pos = ctx.geo.worldPosition(e.id);
    const extent = { min: pos, max: pos };
    for (const { comp, field, required } of UI_TEXT_FIELDS) {
      const c = e.components[comp];
      if (!c) continue;
      checked++;
      const text = typeof c[field] === 'string' ? (c[field] as string) : '';
      if (required && !text.trim()) {
        issues.push(baseIssue(ctx, 'ui', 'UI_BINDING_MISSING', 'warning', e, [], pos, extent,
          `${comp}.${field} must be non-empty for HUD display`, {}, {}, 1,
          `${comp}.${field} is empty (HUD would show a blank label)`,
          noFix('label text is a design decision', '手动填写显示文本')));
        continue;
      }
      const width = estimateTextWidthPx(text);
      if (width > ctx.cfg.uiTextWidthBudget) {
        issues.push(baseIssue(ctx, 'ui', 'UI_TEXT_OVERFLOW', 'warning', e, [], pos, extent,
          'estimated HUD text width <= uiTextWidthBudget',
          { uiTextWidthBudget: ctx.cfg.uiTextWidthBudget },
          { estimatedWidthPx: width, textLength: [...text].length }, 0.8,
          `${comp}.${field} estimated HUD width ${width}px exceeds budget ${ctx.cfg.uiTextWidthBudget}px (overflow/truncation risk)`,
          noFix('shortening label text is a design decision', '手动缩短显示文本')));
      }
    }
    const quest = e.components['Quest'];
    if (quest) {
      const qid = String(quest['questId'] ?? '');
      if (qid) {
        const prev = questIdOwners.get(qid);
        if (prev) {
          issues.push(baseIssue(ctx, 'ui', 'UI_DUPLICATE_ID', 'error', e, [prev], pos, extent,
            'questId must be unique (HUD quest tracker binding)', {}, {}, 1,
            `questId "${qid}" is also used by ${prev} (HUD tracker binding ambiguous)`,
            noFix('renaming a quest id affects scripts/saves; manual decision', '手动改名任务 ID')));
        } else questIdOwners.set(qid, e.id);
      }
    }
    const item = e.components['Item'];
    if (item) {
      const iid = String(item['itemId'] ?? '');
      if (iid) {
        const prev = itemIdOwners.get(iid);
        if (prev) {
          // Multiple world items sharing an itemId is legitimate (collect
          // quests count them); only flag when display names conflict.
          const prevName = String(ctx.scene.entities[prev]?.components['Item']?.['displayName'] ?? '');
          const name = String(item['displayName'] ?? '');
          if (prevName && name && prevName !== name) {
            issues.push(baseIssue(ctx, 'ui', 'UI_DUPLICATE_ID', 'warning', e, [prev], pos, extent,
              'same itemId must share one displayName (inventory UI binding)', {}, {}, 1,
              `itemId "${iid}" shows as "${name}" here but "${prevName}" on ${prev} (inventory label conflict)`,
              noFix('item naming is a design decision', '手动统一物品名称')));
          }
        } else itemIdOwners.set(iid, e.id);
      }
    }
  }
  // settings.ui bindings (when present): { questTrackerQuestId?, ... }
  const ui = ctx.scene.settings['ui'];
  if (typeof ui === 'object' && ui !== null) {
    checked++;
    const questIds = new Set(Object.values(ctx.scene.entities).map((e) => String(e.components['Quest']?.['questId'] ?? '')).filter(Boolean));
    const walk = (v: unknown, path: string): void => {
      if (typeof v !== 'object' || v === null) return;
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (typeof val === 'string' && val) {
          if (k.toLowerCase().includes('quest') && !questIds.has(val)) {
            const first = Object.values(ctx.scene.entities)[0];
            if (first) {
              const pos = ctx.geo.worldPosition(first.id);
              issues.push(baseIssue(ctx, 'ui', 'UI_BINDING_MISSING', 'error', first, [], pos, { min: pos, max: pos },
                'settings.ui quest bindings must reference existing questIds', {}, {}, 1,
                `settings.ui.${path}${k} references unknown quest "${val}"`,
                noFix('UI binding is a design decision', '手动修正 UI 绑定')));
            }
          }
          if (k.toLowerCase().includes('entity') && !ctx.scene.entities[val]) {
            const first = Object.values(ctx.scene.entities)[0];
            if (first) {
              const pos = ctx.geo.worldPosition(first.id);
              issues.push(baseIssue(ctx, 'ui', 'UI_BINDING_MISSING', 'error', first, [], pos, { min: pos, max: pos },
                'settings.ui entity bindings must reference existing entities', {}, {}, 1,
                `settings.ui.${path}${k} references unknown entity "${val}"`,
                noFix('UI binding is a design decision', '手动修正 UI 绑定')));
            }
          }
        }
        walk(val, `${path}${k}.`);
      }
    };
    walk(ui, '');
  }
  return checked;
}

// ---- entry point ----------------------------------------------------------------------

/**
 * Run all M32 QA detectors over a scene snapshot. Pure and deterministic:
 * same scene + revision + inputs + config -> identical issues/reportHash.
 * Never mutates the scene.
 */
export function diagnoseQa(
  scene: SceneData,
  sceneRevision: number,
  inputs: QaInputs = {},
  config: Partial<QaConfig> = {},
): QaReport {
  const cfg: QaConfig = { ...DEFAULT_QA_CONFIG, ...config };
  const ctx: QaCtx = {
    scene, geo: new SceneGeometry(scene), grid: scene.terrain.grid ?? null,
    cfg, revision: sceneRevision, inputs,
  };
  const issues: QaIssue[] = [];
  const skipped: QaReport['skipped'] = [];
  const checked: Record<QaDetectorClass, number> = {
    collision: detectCollision(ctx, issues),
    navigation: detectNavigation(ctx, issues, skipped),
    asset: detectAsset(ctx, issues, skipped),
    flow: detectFlow(ctx, issues, skipped),
    runtime: detectRuntime(ctx, issues, skipped),
    ui: detectUi(ctx, issues),
  };
  const sevRank = (s: QaIssue['severity']): number => (s === 'error' ? 0 : 1);
  issues.sort((a, b) =>
    sevRank(a.severity) - sevRank(b.severity)
    || a.detectorClass.localeCompare(b.detectorClass)
    || a.type.localeCompare(b.type)
    || a.objectId.localeCompare(b.objectId)
    || a.issueId.localeCompare(b.issueId));
  const environmentFingerprint = inputs.environmentFingerprint ?? 'unspecified';
  const reportHash = sha256Hex(canonicalJson({
    sceneHash: sceneSnapshotHash(scene),
    detectorVersion: QA_DETECTOR_VERSION,
    rulesVersion: QA_RULES_VERSION,
    config: cfg,
    issues: issues.map((i) => ({
      issueId: i.issueId, type: i.type, severity: i.severity, objectId: i.objectId,
      relatedIds: i.relatedIds, measured: i.measured, objectVersion: i.objectVersion,
      detectorClass: i.detectorClass,
    })),
  })).slice(0, 16);
  return {
    sceneRevision,
    sceneHash: sceneSnapshotHash(scene),
    detectorVersion: QA_DETECTOR_VERSION,
    rulesVersion: QA_RULES_VERSION,
    environmentFingerprint,
    issues,
    checked,
    skipped,
    config: cfg,
    reportHash,
  };
}

/**
 * Adapt a QA report to the M13 DiagnosticReport shape so the existing
 * authorized repair path (planBatchFix -> M0 transaction) applies
 * unchanged: stale-diagnosis rejection, locked-object rejection,
 * single-transaction atomicity and Undo all come from M13/M0.
 */
export function qaReportAsDiagnosticReport(qa: QaReport): DiagnosticReport {
  return {
    sceneRevision: qa.sceneRevision,
    sceneHash: qa.sceneHash,
    issues: qa.issues,
    checked: {
      physical: qa.checked.collision,
      roads: 0,
      bridges: 0,
      bounded: qa.checked.navigation + qa.checked.runtime,
    },
    skipped: qa.skipped.map((s) => `${s.detectorClass}: ${s.reason}`),
    config: {
      floatGap: 0, contactTol: qa.config.collisionContactTol, buryTol: 0,
      burySampleFraction: 0, roadJoinMargin: 0, bridgeConnectTol: 0,
      bridgeEndMaxDrop: 0, boundsMargin: 0,
    },
    resultHash: qa.reportHash,
  };
}
