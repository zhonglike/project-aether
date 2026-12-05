// M13 AI Visual Debugger — deterministic geometry diagnostics.
//
// READ-ONLY by construction: detectors consume a SceneData snapshot and
// produce structured issues. This module never writes the scene, never
// touches the authoritative store and never emits commands; fixes are
// planned as drafts in diagnostics-fix.ts and executed only through the
// M0 command pipeline after explicit user authorization.
//
// Geometry facts come from these deterministic detectors (terrain
// heightfield, world AABBs, support chains, road-network connectivity).
// Explanation text is templated from measured fields only; the LLM
// explanation layer is PARTIALLY VERIFIED (no credentials) and is
// contractually barred from inventing coordinates or measurements.

import type { EntityData, SceneData, TerrainGrid, Vec3 } from './scene.js';
import { sampleHeight } from './terrain.js';
import { samplePath, type PathPoint } from './world-plan.js';
import { sha256Hex } from './hash.js';

export type DiagnosticType =
  | 'FLOATING'
  | 'BURIED'
  | 'ROAD_DISCONNECTED'
  | 'BRIDGE_DISCONNECTED'
  | 'BRIDGE_END_FLOATING'
  | 'BRIDGE_END_BURIED'
  | 'BRIDGE_BURIED'
  | 'OUT_OF_BOUNDS'
  // M32 QA detector classes (qa-detectors.ts)
  | 'COLLISION_INTERPENETRATION'
  | 'NAV_UNREACHABLE'
  | 'ASSET_REF_MISSING'
  | 'ASSET_LICENSE_BLOCKED'
  | 'FLOW_QUEST_TARGET_MISSING'
  | 'FLOW_QUEST_CYCLE'
  | 'FLOW_SWITCH_TARGET_MISSING'
  | 'FLOW_INTERACT_TARGET_MISSING'
  | 'RUNTIME_SPAWN_BLOCKED'
  | 'RUNTIME_SPAWN_UNSAFE'
  | 'UI_BINDING_MISSING'
  | 'UI_TEXT_OVERFLOW'
  | 'UI_DUPLICATE_ID';

// FID-03 (review #23): severity is its own axis (info/warning/error/
// critical), separate from export disposition (allow/warn/block) — see
// export-disposition.ts. Detectors emit error/warning; the disposition
// registry escalates core findings to critical.
export type DiagnosticSeverity = 'info' | 'warning' | 'error' | 'critical';

export interface FixCommandDraft { type: string; params: Record<string, unknown> }

export interface FixSuggestion {
  kind: 'setPosition' | 'rebuildBuilding' | 'connectRoads' | 'rebuildBridge' | 'clampToBounds' | 'none';
  description: string;
  autoFixable: boolean;
  /** Why not auto-fixable (when autoFixable=false). */
  reason?: string;
  /** Draft M0 commands (not executed by diagnostics). */
  commands: FixCommandDraft[];
  /** Target world position for setPosition/clamp fixes (merge input). */
  targetPosition?: Vec3;
}

export interface DiagnosticIssue {
  issueId: string;
  type: DiagnosticType;
  severity: DiagnosticSeverity;
  objectId: string;
  relatedIds: string[];
  position: Vec3;
  /** World AABB of the affected region. */
  extent: { min: Vec3; max: Vec3 };
  rule: string;
  threshold: Record<string, number>;
  measured: Record<string, number>;
  /** Geometry facts are deterministic; confidence scales with margin. */
  certainty: 'deterministic';
  confidence: number;
  evidence: string;
  fix: FixSuggestion;
  sceneRevision: number;
  /** Hash of the object JSON at detection time (staleness check). */
  objectVersion: string;
  /** M32 QA detector class (qa-detectors.ts); absent for M13 geometry issues. */
  detectorClass?: string;
  /** M32 detector implementation version that produced this issue. */
  detectorVersion?: string;
}

export interface DiagnosticsConfig {
  /** Gap above support (m) that counts as floating. */
  floatGap: number;
  /** Contact tolerance (m): support within this of the bottom counts. */
  contactTol: number;
  /** Penetration beyond allowed sink (m) that counts as buried. */
  buryTol: number;
  /** Fraction of footprint samples that must penetrate for BURIED. */
  burySampleFraction: number;
  /** Extra join distance (m) beyond touching road edges. */
  roadJoinMargin: number;
  /** Bridge end to road tolerance (m). */
  bridgeConnectTol: number;
  /** Max deck-to-ground height at a bridge end (m). */
  bridgeEndMaxDrop: number;
  /** Scene-bounds margin (m) beyond the terrain extent. */
  boundsMargin: number;
}

export const DEFAULT_DIAGNOSTICS_CONFIG: DiagnosticsConfig = {
  floatGap: 0.35,
  contactTol: 0.12,
  buryTol: 0.15,
  burySampleFraction: 0.5,
  roadJoinMargin: 1.0,
  bridgeConnectTol: 4,
  bridgeEndMaxDrop: 2.4,
  boundsMargin: 0,
};

export interface DiagnosticReport {
  sceneRevision: number;
  sceneHash: string;
  issues: DiagnosticIssue[];
  checked: { physical: number; roads: number; bridges: number; bounded: number };
  skipped: string[];
  config: DiagnosticsConfig;
  /** Hash over canonical issues: same scene + config -> same hash. */
  resultHash: string;
}

// ---- canonical JSON + hashing ----------------------------------------------

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

export function sceneSnapshotHash(scene: SceneData): string {
  return sha256Hex(canonicalJson(scene)).slice(0, 16);
}

export function objectVersionOf(e: EntityData): string {
  return sha256Hex(canonicalJson(e)).slice(0, 16);
}

export function r3(n: number): number { return Math.round(n * 1000) / 1000; }

export function makeIssueId(type: DiagnosticType, objectId: string, relatedIds: string[], pos: Vec3): string {
  const key = `${type}|${objectId}|${[...relatedIds].sort().join(',')}|${r3(pos.x)},${r3(pos.y)},${r3(pos.z)}`;
  return `m13-${sha256Hex(key).slice(0, 10)}`;
}

// ---- world transforms & bounds ----------------------------------------------

type Mat4 = number[]; // column-major 4x4

function matIdentity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function matMul(a: Mat4, b: Mat4): Mat4 {
  const out = new Array(16).fill(0) as number[];
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      out[c * 4 + r] = s;
    }
  }
  return out;
}

function matFromTRS(pos: Vec3, rotDeg: Vec3, scale: Vec3): Mat4 {
  const rx = (rotDeg.x * Math.PI) / 180, ry = (rotDeg.y * Math.PI) / 180, rz = (rotDeg.z * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  // R = Rx * Ry * Rz (three.js Euler 'XYZ' composition).
  const r00 = cy * cz, r01 = -cy * sz, r02 = sy;
  const r10 = cx * sz + sx * sy * cz, r11 = cx * cz - sx * sy * sz, r12 = -sx * cy;
  const r20 = sx * sz - cx * sy * cz, r21 = sx * cz + cx * sy * sz, r22 = cx * cy;
  return [
    r00 * scale.x, r10 * scale.x, r20 * scale.x, 0,
    r01 * scale.y, r11 * scale.y, r21 * scale.y, 0,
    r02 * scale.z, r12 * scale.z, r22 * scale.z, 0,
    pos.x, pos.y, pos.z, 1,
  ];
}

function matApply(m: Mat4, p: Vec3): Vec3 {
  return {
    x: m[0]! * p.x + m[4]! * p.y + m[8]! * p.z + m[12]!,
    y: m[1]! * p.x + m[5]! * p.y + m[9]! * p.z + m[13]!,
    z: m[2]! * p.x + m[6]! * p.y + m[10]! * p.z + m[14]!,
  };
}

export function vec3Of(v: unknown, dflt: Vec3): Vec3 {
  if (typeof v === 'object' && v !== null) {
    const o = v as Record<string, unknown>;
    return {
      x: typeof o['x'] === 'number' ? o['x'] : dflt.x,
      y: typeof o['y'] === 'number' ? o['y'] : dflt.y,
      z: typeof o['z'] === 'number' ? o['z'] : dflt.z,
    };
  }
  return { ...dflt };
}

export function numOf(v: unknown, dflt: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : dflt;
}

export interface WorldBounds { min: Vec3; max: Vec3; center: Vec3 }

function localBounds(e: EntityData): { min: Vec3; max: Vec3 } | null {
  const b = e.components['Building'];
  if (b) {
    const w = numOf(b['width'], 6) / 2, d = numOf(b['depth'], 5) / 2;
    return { min: { x: -w, y: -numOf(b['foundationDepth'], 0.6), z: -d }, max: { x: w, y: numOf(b['height'], 3.2), z: d } };
  }
  const col = e.components['Collider'];
  if (col) {
    const size = vec3Of(col['size'], { x: 1, y: 1, z: 1 });
    const off = vec3Of(col['offset'], { x: 0, y: 0, z: 0 });
    const shape = typeof col['shape'] === 'string' ? col['shape'] : 'box';
    if (shape === 'sphere') {
      const r = size.x / 2;
      return { min: { x: off.x - r, y: off.y - r, z: off.z - r }, max: { x: off.x + r, y: off.y + r, z: off.z + r } };
    }
    if (shape === 'capsule') {
      const r = size.x / 2;
      return { min: { x: off.x - r, y: off.y - size.y / 2, z: off.z - r }, max: { x: off.x + r, y: off.y + size.y / 2, z: off.z + r } };
    }
    return { min: { x: off.x - size.x / 2, y: off.y - size.y / 2, z: off.z - size.z / 2 }, max: { x: off.x + size.x / 2, y: off.y + size.y / 2, z: off.z + size.z / 2 } };
  }
  const mr = e.components['MeshRenderer'];
  if (mr) {
    const prim = typeof mr['primitive'] === 'string' ? mr['primitive'] : '';
    switch (prim) {
      case 'sphere': return { min: { x: -0.5, y: -0.5, z: -0.5 }, max: { x: 0.5, y: 0.5, z: 0.5 } };
      case 'cone': case 'cylinder': return { min: { x: -0.5, y: -0.5, z: -0.5 }, max: { x: 0.5, y: 0.5, z: 0.5 } };
      case 'rock': return { min: { x: -0.6, y: -0.48, z: -0.6 }, max: { x: 0.6, y: 0.48, z: 0.6 } };
      case 'tree': return { min: { x: -0.85, y: 0, z: -0.85 }, max: { x: 0.85, y: 3.25, z: 0.85 } };
      case 'bush': return { min: { x: -0.45, y: -0.1, z: -0.45 }, max: { x: 0.62, y: 0.82, z: 0.45 } };
      case 'capsule': return { min: { x: -0.32, y: -0.7, z: -0.32 }, max: { x: 0.32, y: 1.03, z: 0.32 } };
      case 'crystal': return { min: { x: -0.28, y: -0.6, z: -0.28 }, max: { x: 0.28, y: 0.6, z: 0.28 } };
      case 'box': return { min: { x: -0.5, y: -0.5, z: -0.5 }, max: { x: 0.5, y: 0.5, z: 0.5 } };
      default: {
        // Asset mesh without collider: unit-box approximation (documented).
        const mesh = mr['mesh'] as { assetId?: unknown } | undefined;
        if (mesh && typeof mesh.assetId === 'string' && mesh.assetId) {
          return { min: { x: -0.5, y: -0.5, z: -0.5 }, max: { x: 0.5, y: 0.5, z: 0.5 } };
        }
        return null;
      }
    }
  }
  return null;
}

export class SceneGeometry {
  private matrices = new Map<string, Mat4>();
  private boundsCache = new Map<string, WorldBounds | null>();

  constructor(private scene: SceneData) {}

  worldMatrix(entityId: string): Mat4 {
    const cached = this.matrices.get(entityId);
    if (cached) return cached;
    const chain: EntityData[] = [];
    let cur: EntityData | undefined = this.scene.entities[entityId];
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur);
      cur = cur.parentId ? this.scene.entities[cur.parentId] : undefined;
    }
    let m = matIdentity();
    for (const e of chain) {
      const t = e.components['Transform'];
      m = matMul(m, matFromTRS(
        vec3Of(t?.['position'], { x: 0, y: 0, z: 0 }),
        vec3Of(t?.['rotation'], { x: 0, y: 0, z: 0 }),
        vec3Of(t?.['scale'], { x: 1, y: 1, z: 1 }),
      ));
    }
    this.matrices.set(entityId, m);
    return m;
  }

  worldPosition(entityId: string): Vec3 {
    const m = this.worldMatrix(entityId);
    return { x: m[12]!, y: m[13]!, z: m[14]! };
  }

  /** Convert a world-space point into the entity's local (parent) space. */
  worldToParentLocal(entityId: string, world: Vec3): Vec3 {
    const e = this.scene.entities[entityId];
    if (!e?.parentId) return world;
    const pm = this.worldMatrix(e.parentId);
    // Invert affine: local = R^-1 * (world - t) with R = 3x3 block.
    const a = pm[0]!, b = pm[4]!, c = pm[8]!;
    const d = pm[1]!, f = pm[5]!, g = pm[9]!;
    const h = pm[2]!, i = pm[6]!, j = pm[10]!;
    const det = a * (f * j - g * i) - b * (d * j - g * h) + c * (d * i - f * h);
    if (Math.abs(det) < 1e-12) return world;
    const dx = world.x - pm[12]!, dy = world.y - pm[13]!, dz = world.z - pm[14]!;
    const inv = 1 / det;
    return {
      x: ((f * j - g * i) * dx + (c * i - b * j) * dy + (b * g - c * f) * dz) * inv,
      y: ((g * h - d * j) * dx + (a * j - c * h) * dy + (c * d - a * g) * dz) * inv,
      z: ((d * i - f * h) * dx + (b * h - a * i) * dy + (a * f - b * d) * dz) * inv,
    };
  }

  worldBounds(entityId: string): WorldBounds | null {
    if (this.boundsCache.has(entityId)) return this.boundsCache.get(entityId)!;
    const e = this.scene.entities[entityId];
    const local = e ? localBounds(e) : null;
    let out: WorldBounds | null = null;
    if (local) {
      const m = this.worldMatrix(entityId);
      const corners: Vec3[] = [];
      for (const x of [local.min.x, local.max.x]) {
        for (const y of [local.min.y, local.max.y]) {
          for (const z of [local.min.z, local.max.z]) corners.push(matApply(m, { x, y, z }));
        }
      }
      const min = { x: Math.min(...corners.map((c) => c.x)), y: Math.min(...corners.map((c) => c.y)), z: Math.min(...corners.map((c) => c.z)) };
      const max = { x: Math.max(...corners.map((c) => c.x)), y: Math.max(...corners.map((c) => c.y)), z: Math.max(...corners.map((c) => c.z)) };
      out = { min, max, center: { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 } };
    }
    this.boundsCache.set(entityId, out);
    return out;
  }
}

// ---- exemptions --------------------------------------------------------------

const LOGIC_COMPONENTS = ['Light', 'Camera', 'PlayerStart', 'Quest', 'Trigger'];

function isExempt(e: EntityData, kind: 'floating' | 'buried'): boolean {
  if (e.tags.includes('m13:exempt') || e.tags.includes(`m13:exempt-${kind}`)) return true;
  const d = e.components['Diagnostics'];
  if (d && d[kind === 'floating' ? 'exemptFloating' : 'exemptBuried'] === true) return true;
  return false;
}

function isPhysical(e: EntityData): boolean {
  if (e.components['Road'] || e.components['River'] || e.components['Bridge'] || e.components['WaterBody']) return false;
  if (LOGIC_COMPONENTS.some((c) => e.components[c])) return false;
  return localBounds(e) !== null;
}

function allowedSink(e: EntityData): number {
  const b = e.components['Building'];
  if (b) return numOf(b['foundationDepth'], 0.6) + 0.6; // foundation + wall tolerance
  const prim = e.components['MeshRenderer']?.['primitive'];
  if (prim === 'rock') return 0.25;
  if (prim === 'tree') return 0.15;
  return 0;
}

// ---- detectors -----------------------------------------------------------------

interface Ctx {
  scene: SceneData;
  geo: SceneGeometry;
  grid: TerrainGrid | null;
  cfg: DiagnosticsConfig;
  revision: number;
  supporters: { id: string; bounds: WorldBounds }[];
  /** Spatial hash over supporters (M32 TD-012: support lookup was
   * O(n^2) — 56s at 20k entities; hash prunes candidates only, the
   * max-support semantics are unchanged). */
  supporterIndex: Map<string, { id: string; bounds: WorldBounds }[]>;
}

const SUPPORTER_CELL = 4;
function supporterCellKey(x: number, z: number): string {
  return `${Math.floor(x / SUPPORTER_CELL)},${Math.floor(z / SUPPORTER_CELL)}`;
}
function buildSupporterIndex(supporters: { id: string; bounds: WorldBounds }[]): Map<string, { id: string; bounds: WorldBounds }[]> {
  const index = new Map<string, { id: string; bounds: WorldBounds }[]>();
  for (const sup of supporters) {
    const b = sup.bounds;
    for (let cx = Math.floor(b.min.x / SUPPORTER_CELL); cx <= Math.floor(b.max.x / SUPPORTER_CELL); cx++) {
      for (let cz = Math.floor(b.min.z / SUPPORTER_CELL); cz <= Math.floor(b.max.z / SUPPORTER_CELL); cz++) {
        const key = `${cx},${cz}`;
        const arr = index.get(key);
        if (arr) arr.push(sup); else index.set(key, [sup]);
      }
    }
  }
  return index;
}

function terrainAt(ctx: Ctx, x: number, z: number): number {
  return ctx.grid ? sampleHeight(ctx.grid, x, z) : Number.NEGATIVE_INFINITY;
}

/** Support surface height at (x,z) for an entity whose bottom is `bottom`. */
function supportAt(ctx: Ctx, x: number, z: number, bottom: number, excludeId: string): number {
  let s = terrainAt(ctx, x, z);
  const candidates = ctx.supporterIndex.get(supporterCellKey(x, z)) ?? [];
  for (const sup of candidates) {
    if (sup.id === excludeId) continue;
    const b = sup.bounds;
    if (x < b.min.x || x > b.max.x || z < b.min.z || z > b.max.z) continue;
    // A supporter only counts if its top is at or below the bottom
    // (within contact tolerance): things above cannot support from below.
    if (b.max.y <= bottom + ctx.cfg.contactTol && b.max.y > s) s = b.max.y;
  }
  return s;
}

function footprintSamples(b: WorldBounds): { x: number; z: number }[] {
  const insetX = (b.max.x - b.min.x) * 0.1, insetZ = (b.max.z - b.min.z) * 0.1;
  const xs = [b.min.x + insetX, b.center.x, b.max.x - insetX];
  const zs = [b.min.z + insetZ, b.center.z, b.max.z - insetZ];
  const out: { x: number; z: number }[] = [];
  for (const x of xs) for (const z of zs) out.push({ x, z });
  return out;
}

function positionFix(ctx: Ctx, e: EntityData, targetWorld: Vec3, description: string): FixSuggestion {
  const local = ctx.geo.worldToParentLocal(e.id, targetWorld);
  const t = e.components['Transform'] ?? {};
  const rot = vec3Of(t['rotation'], { x: 0, y: 0, z: 0 });
  const scale = vec3Of(t['scale'], { x: 1, y: 1, z: 1 });
  return {
    kind: 'setPosition',
    description,
    autoFixable: true,
    targetPosition: targetWorld,
    commands: [{
      type: 'component.set',
      params: { entityId: e.id, componentType: 'Transform', fields: { position: local, rotation: rot, scale } },
    }],
  };
}

function buildingRebuildFix(e: EntityData, at?: { x: number; z: number }): FixSuggestion {
  const b = e.components['Building']!;
  const pos = vec3Of(e.components['Transform']?.['position'], { x: 0, y: 0, z: 0 });
  const rotY = vec3Of(e.components['Transform']?.['rotation'], { x: 0, y: 0, z: 0 }).y;
  return {
    kind: 'rebuildBuilding',
    description: '删除并按当前地形重新放置建筑（重整地基垫层）',
    autoFixable: true,
    commands: [
      { type: 'entity.delete', params: { entityId: e.id } },
      {
        type: 'world.placeBuilding',
        params: {
          entityId: e.id, x: at?.x ?? pos.x, z: at?.z ?? pos.z, rotationY: rotY,
          width: b['width'], depth: b['depth'], height: b['height'],
          roofStyle: b['roofStyle'], wallColor: b['wallColor'], roofColor: b['roofColor'],
        },
      },
    ],
  };
}

function detectFloatingBuried(ctx: Ctx, issues: DiagnosticIssue[]): number {
  let checked = 0;
  for (const e of Object.values(ctx.scene.entities)) {
    if (!isPhysical(e)) continue;
    const bounds = ctx.geo.worldBounds(e.id);
    if (!bounds) continue;
    checked++;
    const bottom = bounds.min.y;
    const samples = footprintSamples(bounds);
    // Attachment to parent counts as support (handles, mounted parts).
    let attached = false;
    if (e.parentId) {
      const pb = ctx.geo.worldBounds(e.parentId);
      if (pb) {
        const overlapX = bounds.min.x <= pb.max.x + 0.05 && bounds.max.x >= pb.min.x - 0.05;
        const overlapZ = bounds.min.z <= pb.max.z + 0.05 && bounds.max.z >= pb.min.z - 0.05;
        if (overlapX && overlapZ && bottom <= pb.max.y + ctx.cfg.contactTol && bottom >= pb.min.y - ctx.cfg.contactTol) attached = true;
      }
    }
    // ---- FLOATING ----
    if (!attached && !isExempt(e, 'floating')) {
      let support = Number.NEGATIVE_INFINITY;
      for (const s of samples) support = Math.max(support, supportAt(ctx, s.x, s.z, bottom, e.id));
      if (Number.isFinite(support)) {
        const gap = bottom - support;
        if (gap > ctx.cfg.floatGap) {
          const pos = ctx.geo.worldPosition(e.id);
          const target = { x: pos.x, y: pos.y - gap, z: pos.z };
          issues.push({
            issueId: makeIssueId('FLOATING', e.id, [], bounds.center),
            type: 'FLOATING',
            severity: gap > 1.0 ? 'error' : 'warning',
            objectId: e.id, relatedIds: [],
            position: bounds.center, extent: { min: bounds.min, max: bounds.max },
            rule: 'bottom - supportHeight > floatGap',
            threshold: { floatGap: ctx.cfg.floatGap, contactTol: ctx.cfg.contactTol },
            measured: { bottom: r3(bottom), supportHeight: r3(support), gap: r3(gap) },
            certainty: 'deterministic',
            confidence: Math.min(1, 0.5 + (gap - ctx.cfg.floatGap) / 2),
            evidence: `bottom ${bottom.toFixed(2)} is ${gap.toFixed(2)}m above support ${support.toFixed(2)} (threshold ${ctx.cfg.floatGap}m)`,
            fix: e.components['Building'] && !e.parentId
              ? buildingRebuildFix(e)
              : positionFix(ctx, e, target, `下移 ${gap.toFixed(2)}m 至支撑面`),
            sceneRevision: ctx.revision, objectVersion: objectVersionOf(e),
          });
        }
      }
    }
    // ---- BURIED ----
    if (ctx.grid && !isExempt(e, 'buried')) {
      const sink = allowedSink(e);
      let maxPen = Number.NEGATIVE_INFINITY;
      let penetrating = 0;
      for (const s of samples) {
        const pen = terrainAt(ctx, s.x, s.z) - bottom;
        if (pen > maxPen) maxPen = pen;
        if (pen > sink + ctx.cfg.buryTol) penetrating++;
      }
      const frac = penetrating / samples.length;
      if (frac >= ctx.cfg.burySampleFraction && maxPen > sink + ctx.cfg.buryTol) {
        const height = bounds.max.y - bounds.min.y;
        const pos = ctx.geo.worldPosition(e.id);
        const raise = maxPen - sink;
        const target = { x: pos.x, y: pos.y + raise, z: pos.z };
        issues.push({
          issueId: makeIssueId('BURIED', e.id, [], bounds.center),
          type: 'BURIED',
          severity: maxPen > sink + 0.8 || maxPen > height * 0.5 ? 'error' : 'warning',
          objectId: e.id, relatedIds: [],
          position: bounds.center, extent: { min: bounds.min, max: bounds.max },
          rule: 'penetratingSamples >= burySampleFraction && maxPenetration > allowedSink + buryTol',
          threshold: { buryTol: ctx.cfg.buryTol, burySampleFraction: ctx.cfg.burySampleFraction, allowedSink: sink },
          measured: { bottom: r3(bottom), maxPenetration: r3(maxPen), penetratingFraction: r3(frac) },
          certainty: 'deterministic',
          confidence: Math.min(1, 0.5 + (maxPen - sink - ctx.cfg.buryTol) / 2),
          evidence: `terrain penetrates ${maxPen.toFixed(2)}m above bottom ${bottom.toFixed(2)} at ${penetrating}/${samples.length} footprint samples (allowed sink ${sink.toFixed(2)}m)`,
          fix: e.components['Building'] && !e.parentId
            ? buildingRebuildFix(e)
            : positionFix(ctx, e, target, `上移 ${raise.toFixed(2)}m 脱离地形穿插`),
          sceneRevision: ctx.revision, objectVersion: objectVersionOf(e),
        });
      }
    }
  }
  return checked;
}

interface RoadSample { x: number; z: number; roadId: string; width: number }

function roadSamplesOf(scene: SceneData): RoadSample[] {
  const out: RoadSample[] = [];
  for (const e of Object.values(scene.entities)) {
    const road = e.components['Road'];
    if (!road) continue;
    const pts = (road['points'] ?? []) as PathPoint[];
    const width = numOf(road['width'], 4);
    for (const s of samplePath(pts, 1)) out.push({ x: s.x, z: s.z, roadId: e.id, width });
  }
  return out;
}

function detectRoads(ctx: Ctx, issues: DiagnosticIssue[]): number {
  const roads = Object.values(ctx.scene.entities).filter((e) => e.components['Road']);
  if (roads.length === 0) return 0;
  const samples = roadSamplesOf(ctx.scene);
  // Union-find over samples: same road is connected; cross-road joins when
  // edges touch (distance <= (wA+wB)/2 + margin). Bridge ends also join.
  const parent = samples.map((_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r]!;
    while (parent[i] !== r) { const n = parent[i]!; parent[i] = r; i = n; }
    return r;
  };
  const union = (a: number, b: number): void => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const byRoad = new Map<string, number[]>();
  samples.forEach((s, i) => {
    const list = byRoad.get(s.roadId) ?? [];
    list.push(i);
    byRoad.set(s.roadId, list);
  });
  for (const list of byRoad.values()) for (let i = 1; i < list.length; i++) union(list[0]!, list[i]!);
  for (let i = 0; i < samples.length; i++) {
    for (let j = i + 1; j < samples.length; j++) {
      const a = samples[i]!, b = samples[j]!;
      if (a.roadId === b.roadId) continue;
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      if (d <= (a.width + b.width) / 2 + ctx.cfg.roadJoinMargin) union(i, j);
    }
  }
  // Bridges act as connectors between the roads their ends touch.
  for (const e of Object.values(ctx.scene.entities)) {
    const bridge = e.components['Bridge'];
    if (!bridge) continue;
    const ends = [bridge['from'] as PathPoint, bridge['to'] as PathPoint];
    const touched: number[] = [];
    for (const p of ends) {
      let best = -1; let bestD = Infinity;
      samples.forEach((s, i) => {
        const d = Math.hypot(s.x - p.x, s.z - p.z);
        if (d < bestD) { bestD = d; best = i; }
      });
      if (best >= 0 && bestD <= ctx.cfg.bridgeConnectTol) touched.push(best);
    }
    for (let i = 1; i < touched.length; i++) union(touched[0]!, touched[i]!);
  }
  const rootOf = samples.map((_, i) => find(i));
  const components = new Map<number, Set<string>>();
  samples.forEach((s, i) => {
    const root = rootOf[i]!;
    const set = components.get(root) ?? new Set<string>();
    set.add(s.roadId);
    components.set(root, set);
  });
  if (components.size <= 1) return roads.length;
  // Main component = most samples; others are disconnected.
  const compSamples = new Map<number, number>();
  rootOf.forEach((root) => compSamples.set(root, (compSamples.get(root) ?? 0) + 1));
  const mainRoot = [...compSamples.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  for (const [root, roadIds] of components) {
    if (root === mainRoot) continue;
    // Nearest pair between this component and the main component.
    const best: { a: RoadSample | null; b: RoadSample | null; d: number } = { a: null, b: null, d: Infinity };
    samples.forEach((s, i) => {
      if (rootOf[i] !== root) return;
      samples.forEach((t, j) => {
        if (rootOf[j] !== mainRoot) return;
        const d = Math.hypot(s.x - t.x, s.z - t.z);
        if (d < best.d) { best.d = d; best.a = s; best.b = t; }
      });
    });
    const bestA = best.a; const bestB = best.b; const bestD = best.d;
    const firstRoad = [...roadIds].sort()[0]!;
    const roadEntity = ctx.scene.entities[firstRoad]!;
    const mid = bestA && bestB
      ? { x: (bestA.x + bestB.x) / 2, y: ctx.grid ? sampleHeight(ctx.grid, (bestA.x + bestB.x) / 2, (bestA.z + bestB.z) / 2) : 0, z: (bestA.z + bestB.z) / 2 }
      : { x: 0, y: 0, z: 0 };
    const grade = bestA && bestB && ctx.grid && bestD > 0.01
      ? Math.abs(sampleHeight(ctx.grid, bestA.x, bestA.z) - sampleHeight(ctx.grid, bestB.x, bestB.z)) / bestD
      : 0;
    const linkId = `m13-link-${sha256Hex(`${firstRoad}|${bestB?.roadId ?? ''}|${r3(mid.x)},${r3(mid.z)}`).slice(0, 8)}`;
    issues.push({
      issueId: makeIssueId('ROAD_DISCONNECTED', firstRoad, bestB ? [bestB.roadId] : [], mid),
      type: 'ROAD_DISCONNECTED',
      severity: 'error',
      objectId: firstRoad,
      relatedIds: bestB ? [bestB.roadId] : [],
      position: mid,
      extent: { min: { x: mid.x - 1, y: mid.y, z: mid.z - 1 }, max: { x: mid.x + 1, y: mid.y + 1, z: mid.z + 1 } },
      rule: 'road network has >1 connected component (join distance <= (wA+wB)/2 + roadJoinMargin)',
      threshold: { roadJoinMargin: ctx.cfg.roadJoinMargin },
      measured: { gapDistance: r3(bestD), grade: r3(grade), componentRoads: roadIds.size, totalComponents: components.size },
      certainty: 'deterministic',
      confidence: 1,
      evidence: `road component (${[...roadIds].sort().join(', ')}) is disconnected from the main network; nearest gap ${bestD.toFixed(1)}m (grade ${(grade * 100).toFixed(0)}%)`,
      fix: bestA && bestB
        ? {
            kind: 'connectRoads',
            description: `在断点间修建连接路（${bestD.toFixed(1)}m）`,
            autoFixable: true,
            commands: [{
              type: 'world.buildRoad',
              params: {
                entityId: linkId,
                points: [{ x: bestA.x, z: bestA.z }, { x: bestB.x, z: bestB.z }],
                width: Math.min(bestA.width, bestB.width),
                surface: (ctx.scene.entities[bestB.roadId]?.components['Road']?.['surface'] as string) ?? 'dirt',
              },
            }],
          }
        : { kind: 'none', description: '手动连接路网', autoFixable: false, reason: 'no nearest pair found', commands: [] },
      sceneRevision: ctx.revision, objectVersion: objectVersionOf(roadEntity),
    });
  }
  return roads.length;
}

function detectBridges(ctx: Ctx, issues: DiagnosticIssue[]): number {
  const bridges = Object.values(ctx.scene.entities).filter((e) => e.components['Bridge']);
  const samples = roadSamplesOf(ctx.scene);
  const bridgeEnds: { x: number; z: number; bridgeId: string }[] = [];
  for (const e of bridges) {
    const b = e.components['Bridge']!;
    bridgeEnds.push({ ...(b['from'] as PathPoint), bridgeId: e.id }, { ...(b['to'] as PathPoint), bridgeId: e.id });
  }
  for (const e of bridges) {
    const bridge = e.components['Bridge']!;
    const from = bridge['from'] as PathPoint;
    const to = bridge['to'] as PathPoint;
    const deck = numOf(bridge['deckHeight'], 0);
    const rebuild = (): FixSuggestion => {
      const snap = (p: PathPoint): PathPoint => {
        let best = p; let bestD = 40;
        for (const s of samples) {
          const d = Math.hypot(s.x - p.x, s.z - p.z);
          if (d < bestD) { bestD = d; best = { x: s.x, z: s.z }; }
        }
        return best;
      };
      const f = snap(from), t = snap(to);
      return {
        kind: 'rebuildBridge',
        description: '删除并按道路端点吸附重建桥梁',
        autoFixable: true,
        commands: [
          { type: 'entity.delete', params: { entityId: e.id } },
          { type: 'world.buildBridge', params: { entityId: e.id, from: { x: f.x, z: f.z }, to: { x: t.x, z: t.z }, width: bridge['width'] } },
        ],
      };
    };
    if (samples.length > 0) {
      for (const [label, p] of [['start', from], ['end', to]] as const) {
        let best = Infinity; let bestRoad = '';
        for (const s of samples) {
          const d = Math.hypot(s.x - p.x, s.z - p.z);
          if (d < best) { best = d; bestRoad = s.roadId; }
        }
        for (const be of bridgeEnds) {
          if (be.bridgeId === e.id) continue;
          const d = Math.hypot(be.x - p.x, be.z - p.z);
          if (d < best) { best = d; bestRoad = be.bridgeId; }
        }
        if (best > ctx.cfg.bridgeConnectTol) {
          const pos = { x: p.x, y: deck, z: p.z };
          issues.push({
            issueId: makeIssueId('BRIDGE_DISCONNECTED', e.id, bestRoad ? [bestRoad] : [], pos),
            type: 'BRIDGE_DISCONNECTED', severity: 'error',
            objectId: e.id, relatedIds: bestRoad ? [bestRoad] : [],
            position: pos,
            extent: { min: { x: p.x - 1, y: deck - 1, z: p.z - 1 }, max: { x: p.x + 1, y: deck + 1, z: p.z + 1 } },
            rule: 'bridge end distance to nearest road/bridge end > bridgeConnectTol',
            threshold: { bridgeConnectTol: ctx.cfg.bridgeConnectTol },
            measured: { distance: r3(best), deckHeight: r3(deck) },
            certainty: 'deterministic', confidence: 1,
            evidence: `bridge ${label} end (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) is ${best.toFixed(1)}m from the nearest road point (tolerance ${ctx.cfg.bridgeConnectTol}m)`,
            fix: rebuild(),
            sceneRevision: ctx.revision, objectVersion: objectVersionOf(e),
          });
        }
      }
    }
    if (ctx.grid) {
      for (const [label, p] of [['start', from], ['end', to]] as const) {
        const ground = sampleHeight(ctx.grid, p.x, p.z);
        const pos = { x: p.x, y: deck, z: p.z };
        if (deck - ground > ctx.cfg.bridgeEndMaxDrop) {
          issues.push({
            issueId: makeIssueId('BRIDGE_END_FLOATING', e.id, [], pos),
            type: 'BRIDGE_END_FLOATING', severity: 'error',
            objectId: e.id, relatedIds: [], position: pos,
            extent: { min: { x: p.x - 1, y: ground, z: p.z - 1 }, max: { x: p.x + 1, y: deck, z: p.z + 1 } },
            rule: 'deckHeight - terrainAtEnd > bridgeEndMaxDrop',
            threshold: { bridgeEndMaxDrop: ctx.cfg.bridgeEndMaxDrop },
            measured: { deckHeight: r3(deck), ground: r3(ground), drop: r3(deck - ground) },
            certainty: 'deterministic', confidence: 1,
            evidence: `deck ${deck.toFixed(2)} is ${(deck - ground).toFixed(2)}m above terrain at the ${label} end (${ground.toFixed(2)})`,
            fix: rebuild(),
            sceneRevision: ctx.revision, objectVersion: objectVersionOf(e),
          });
        } else if (ground > deck + 0.2) {
          issues.push({
            issueId: makeIssueId('BRIDGE_END_BURIED', e.id, [], pos),
            type: 'BRIDGE_END_BURIED', severity: 'error',
            objectId: e.id, relatedIds: [], position: pos,
            extent: { min: { x: p.x - 1, y: deck, z: p.z - 1 }, max: { x: p.x + 1, y: ground, z: p.z + 1 } },
            rule: 'terrainAtEnd > deckHeight + 0.2',
            threshold: { buryTol: 0.2 },
            measured: { deckHeight: r3(deck), ground: r3(ground) },
            certainty: 'deterministic', confidence: 1,
            evidence: `terrain ${ground.toFixed(2)} at the ${label} end is above deck ${deck.toFixed(2)}`,
            fix: rebuild(),
            sceneRevision: ctx.revision, objectVersion: objectVersionOf(e),
          });
        }
      }
      const span = samplePath([from, to], 1.5);
      const spanLen = span[span.length - 1]!.dist;
      let maxH = Number.NEGATIVE_INFINITY; let maxAt = span[0]!;
      for (const s of span) {
        if (s.dist < 4 || s.dist > spanLen - 4) continue;
        const h = sampleHeight(ctx.grid, s.x, s.z);
        if (h > maxH) { maxH = h; maxAt = s; }
      }
      if (Number.isFinite(maxH) && deck < maxH + 0.3) {
        const pos = { x: maxAt.x, y: deck, z: maxAt.z };
        issues.push({
          issueId: makeIssueId('BRIDGE_BURIED', e.id, [], pos),
          type: 'BRIDGE_BURIED', severity: 'error',
          objectId: e.id, relatedIds: [], position: pos,
          extent: { min: { x: maxAt.x - 1, y: deck, z: maxAt.z - 1 }, max: { x: maxAt.x + 1, y: maxH, z: maxAt.z + 1 } },
          rule: 'deckHeight < maxTerrainMidSpan + 0.3',
          threshold: { clearance: 0.3 },
          measured: { deckHeight: r3(deck), maxTerrain: r3(maxH) },
          certainty: 'deterministic', confidence: 1,
          evidence: `terrain ${maxH.toFixed(2)} rises to within ${(deck - maxH).toFixed(2)}m of the deck mid-span`,
          fix: rebuild(),
          sceneRevision: ctx.revision, objectVersion: objectVersionOf(e),
        });
      }
    }
  }
  return bridges.length;
}

function detectBounds(ctx: Ctx, issues: DiagnosticIssue[]): number {
  if (!ctx.grid) return 0;
  const g = ctx.grid;
  const minX = g.originX - ctx.cfg.boundsMargin;
  const maxX = g.originX + (g.width - 1) * g.cellSize + ctx.cfg.boundsMargin;
  const minZ = g.originZ - ctx.cfg.boundsMargin;
  const maxZ = g.originZ + (g.depth - 1) * g.cellSize + ctx.cfg.boundsMargin;
  let checked = 0;
  const eps = 1e-6;
  for (const e of Object.values(ctx.scene.entities)) {
    if (e.components['Light'] || e.components['Camera']) continue;
    // Determine XZ extent + center.
    let min: Vec3; let max: Vec3; let center: Vec3;
    const road = e.components['Road'];
    const bridge = e.components['Bridge'];
    const water = e.components['WaterBody'];
    if (road) {
      const pts = (road['points'] ?? []) as PathPoint[];
      if (pts.length === 0) continue;
      const w = numOf(road['width'], 4) / 2;
      min = { x: Math.min(...pts.map((p) => p.x)) - w, y: 0, z: Math.min(...pts.map((p) => p.z)) - w };
      max = { x: Math.max(...pts.map((p) => p.x)) + w, y: 0, z: Math.max(...pts.map((p) => p.z)) + w };
      center = { x: pts[0]!.x, y: 0, z: pts[0]!.z };
    } else if (bridge) {
      const from = bridge['from'] as PathPoint, to = bridge['to'] as PathPoint;
      const w = numOf(bridge['width'], 4) / 2;
      min = { x: Math.min(from.x, to.x) - w, y: 0, z: Math.min(from.z, to.z) - w };
      max = { x: Math.max(from.x, to.x) + w, y: 0, z: Math.max(from.z, to.z) + w };
      center = { x: (from.x + to.x) / 2, y: numOf(bridge['deckHeight'], 0), z: (from.z + to.z) / 2 };
    } else if (water) {
      const pos = ctx.geo.worldPosition(e.id);
      const r = numOf(water['radius'], 10);
      min = { x: pos.x - r, y: pos.y, z: pos.z - r };
      max = { x: pos.x + r, y: pos.y, z: pos.z + r };
      center = pos;
    } else {
      const b = ctx.geo.worldBounds(e.id);
      if (!b) continue;
      min = b.min; max = b.max; center = b.center;
    }
    checked++;
    const centerOut = center.x < minX - eps || center.x > maxX + eps || center.z < minZ - eps || center.z > maxZ + eps;
    const crosses = min.x < minX - eps || max.x > maxX + eps || min.z < minZ - eps || max.z > maxZ + eps;
    if (!centerOut && !crosses) continue;
    const overflow = Math.max(minX - min.x, max.x - maxX, minZ - min.z, max.z - maxZ, 0);
    let fix: FixSuggestion;
    if (e.components['Building'] && !e.parentId) {
      const pos = ctx.geo.worldPosition(e.id);
      const cx = Math.min(Math.max(pos.x, minX + (max.x - min.x) / 2), maxX - (max.x - min.x) / 2);
      const cz = Math.min(Math.max(pos.z, minZ + (max.z - min.z) / 2), maxZ - (max.z - min.z) / 2);
      fix = { ...buildingRebuildFix(e, { x: cx, z: cz }), kind: 'clampToBounds', description: '在场景边界内重新放置建筑' };
    } else if (road || bridge) {
      fix = {
        kind: 'none', description: '手动调整路径至场景边界内', autoFixable: false,
        reason: 'road/bridge geometry rebuild is a manual design decision', commands: [],
      };
    } else {
      const pos = ctx.geo.worldPosition(e.id);
      const halfX = (max.x - min.x) / 2, halfZ = (max.z - min.z) / 2;
      const cx = Math.min(Math.max(pos.x, minX + halfX), maxX - halfX);
      const cz = Math.min(Math.max(pos.z, minZ + halfZ), maxZ - halfZ);
      fix = { ...positionFix(ctx, e, { x: cx, y: pos.y, z: cz }, '钳制位置至场景边界内'), kind: 'clampToBounds' };
    }
    issues.push({
      issueId: makeIssueId('OUT_OF_BOUNDS', e.id, [], center),
      type: 'OUT_OF_BOUNDS',
      severity: centerOut ? 'error' : 'warning',
      objectId: e.id, relatedIds: [],
      position: center, extent: { min, max },
      rule: 'entity XZ extent outside terrain bounds (inclusive boundary is legal)',
      threshold: { boundsMargin: ctx.cfg.boundsMargin },
      measured: { overflow: r3(overflow), centerOut: centerOut ? 1 : 0 },
      certainty: 'deterministic', confidence: 1,
      evidence: centerOut
        ? `entity center (${center.x.toFixed(1)}, ${center.z.toFixed(1)}) is outside scene bounds [${minX.toFixed(1)}..${maxX.toFixed(1)}]x[${minZ.toFixed(1)}..${maxZ.toFixed(1)}]`
        : `entity extent crosses scene bounds by ${overflow.toFixed(2)}m`,
      fix,
      sceneRevision: ctx.revision, objectVersion: objectVersionOf(e),
    });
  }
  return checked;
}

// ---- entry point -----------------------------------------------------------------

/**
 * Run all M13 detectors over a scene snapshot. Pure and deterministic:
 * same scene + revision + config -> identical issues and resultHash.
 * Never mutates the scene.
 */
export function diagnoseScene(
  scene: SceneData,
  sceneRevision: number,
  config: Partial<DiagnosticsConfig> = {},
): DiagnosticReport {
  const cfg: DiagnosticsConfig = { ...DEFAULT_DIAGNOSTICS_CONFIG, ...config };
  const geo = new SceneGeometry(scene);
  const grid = scene.terrain.grid ?? null;
  const supporters: { id: string; bounds: WorldBounds }[] = [];
  for (const e of Object.values(scene.entities)) {
    if (e.components['Road'] || e.components['River'] || e.components['WaterBody']) continue;
    if (e.components['Bridge']) {
      const b = e.components['Bridge']!;
      const from = b['from'] as PathPoint, to = b['to'] as PathPoint;
      const deck = numOf(b['deckHeight'], 0);
      const w = numOf(b['width'], 4) / 2;
      supporters.push({
        id: e.id,
        bounds: {
          min: { x: Math.min(from.x, to.x) - w, y: deck - 0.4, z: Math.min(from.z, to.z) - w },
          max: { x: Math.max(from.x, to.x) + w, y: deck, z: Math.max(from.z, to.z) + w },
          center: { x: (from.x + to.x) / 2, y: deck, z: (from.z + to.z) / 2 },
        },
      });
      continue;
    }
    const bounds = geo.worldBounds(e.id);
    if (bounds) supporters.push({ id: e.id, bounds });
  }
  const ctx: Ctx = { scene, geo, grid, cfg, revision: sceneRevision, supporters, supporterIndex: buildSupporterIndex(supporters) };
  const issues: DiagnosticIssue[] = [];
  const skipped: string[] = [];
  const physical = detectFloatingBuried(ctx, issues);
  const roads = detectRoads(ctx, issues);
  const bridges = detectBridges(ctx, issues);
  const bounded = detectBounds(ctx, issues);
  if (!grid) skipped.push('BURIED (no terrain grid)', 'OUT_OF_BOUNDS (no terrain grid)', 'BRIDGE terrain checks (no terrain grid)');
  const sevRank = (s: DiagnosticSeverity): number => (s === 'error' ? 0 : 1);
  issues.sort((a, b) =>
    sevRank(a.severity) - sevRank(b.severity)
    || a.type.localeCompare(b.type)
    || a.objectId.localeCompare(b.objectId)
    || a.issueId.localeCompare(b.issueId));
  const resultHash = sha256Hex(canonicalJson(issues.map((i) => ({
    issueId: i.issueId, type: i.type, severity: i.severity, objectId: i.objectId,
    relatedIds: i.relatedIds, measured: i.measured, objectVersion: i.objectVersion,
  })))).slice(0, 16);
  return {
    sceneRevision,
    sceneHash: sceneSnapshotHash(scene),
    issues,
    checked: { physical, roads, bridges, bounded },
    skipped,
    config: cfg,
    resultHash,
  };
}
