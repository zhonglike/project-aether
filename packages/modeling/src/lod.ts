// M36 LOD generation + collision proxies + resource budgets (review #13).
//
// LOD: vertex-clustering simplification with a measured error bound (max
// cluster radius = worst-case vertex displacement). Face budgets are
// asserted by callers/tests (LOD1 <= 50% of LOD0 faces by default target).
// Collision: AABB box, bounding sphere, capsule fit, convex-hull point set
// (Rapier computes the hull), simplified trimesh. Budgets: face count,
// texture memory, draw calls (= material slots actually used).
import { boundingBox, triangleCount, vertexCount, type MeshData, type Vec3 } from './mesh.js';
import { textureMemoryBytes } from './materials.js';

export interface LodResult {
  mesh: MeshData;
  /** Grid cell size used for clustering (meters). */
  cellSize: number;
  /** Worst-case vertex displacement bound (max cluster radius, meters). */
  maxError: number;
  /** Max sampled original-vertex distance to the nearest LOD triangle. */
  surfaceError: number;
  silhouetteError: {
    bboxSizeDelta: Vec3;
    centerDelta: number;
  };
  faceCountBefore: number;
  faceCountAfter: number;
}

type V3 = [number, number, number];

function sub(a: V3, b: V3): V3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function dot(a: V3, b: V3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function len(a: V3): number { return Math.hypot(a[0], a[1], a[2]); }
function clamp01(v: number): number { return Math.max(0, Math.min(1, v)); }

function closestPointTriangle(p: V3, a: V3, b: V3, c: V3): V3 {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [a[0] + ab[0] * v, a[1] + ab[1] * v, a[2] + ab[2] * v];
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [a[0] + ac[0] * w, a[1] + ac[1] * w, a[2] + ac[2] * w];
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + d5 - d6);
    const bc = sub(c, b);
    return [b[0] + bc[0] * w, b[1] + bc[1] * w, b[2] + bc[2] * w];
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w];
}

function normalBucket(n: V3): string {
  const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
  const dominant = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
  const sx = n[0] < 0 ? 1 : 0, sy = n[1] < 0 ? 1 : 0, sz = n[2] < 0 ? 1 : 0;
  return `${dominant}:${sx}${sy}${sz}`;
}

function uvBucket(u: number, v: number): string {
  const bu = Math.max(0, Math.min(3, Math.floor(clamp01(u) * 4)));
  const bv = Math.max(0, Math.min(3, Math.floor(clamp01(v) * 4)));
  return `${bu},${bv}`;
}

function lodErrorMetrics(original: MeshData, lod: MeshData): Pick<LodResult, 'surfaceError' | 'silhouetteError'> {
  const beforeBox = boundingBox(original);
  const afterBox = boundingBox(lod);
  const centerDelta = Math.hypot(
    (beforeBox.min.x + beforeBox.max.x) / 2 - (afterBox.min.x + afterBox.max.x) / 2,
    (beforeBox.min.y + beforeBox.max.y) / 2 - (afterBox.min.y + afterBox.max.y) / 2,
    (beforeBox.min.z + beforeBox.max.z) / 2 - (afterBox.min.z + afterBox.max.z) / 2,
  );
  const lodTris: [V3, V3, V3][] = [];
  for (let t = 0; t < triangleCount(lod); t++) {
    lodTris.push([0, 1, 2].map((e) => {
      const vi = lod.indices[t * 3 + e]!;
      return [lod.positions[vi * 3]!, lod.positions[vi * 3 + 1]!, lod.positions[vi * 3 + 2]!] as V3;
    }) as [V3, V3, V3]);
  }
  let surfaceError = 0;
  if (lodTris.length > 0) {
    const n = vertexCount(original);
    const stride = n > 20000 ? Math.ceil(n / 20000) : 1;
    for (let i = 0; i < n; i += stride) {
      const p: V3 = [original.positions[i * 3]!, original.positions[i * 3 + 1]!, original.positions[i * 3 + 2]!];
      let best = Infinity;
      for (const tri of lodTris) best = Math.min(best, len(sub(p, closestPointTriangle(p, tri[0], tri[1], tri[2]))));
      surfaceError = Math.max(surfaceError, best);
    }
  }
  return {
    surfaceError,
    silhouetteError: {
      bboxSizeDelta: {
        x: Math.abs(beforeBox.size.x - afterBox.size.x),
        y: Math.abs(beforeBox.size.y - afterBox.size.y),
        z: Math.abs(beforeBox.size.z - afterBox.size.z),
      },
      centerDelta,
    },
  };
}

/**
 * Seam-aware vertex-clustering simplification. The cluster key includes the
 * position cell, a normal bucket (dominant axis + sign octant), and a UV
 * bucket, so hard edges, UV seams, and opposite faces of thin sheets are not
 * averaged into one representative. Degenerate triangles drop out. Groups
 * are rebuilt by material + UV intent. Solids are merged into one (LOD
 * meshes are render proxies, not production assets).
 */
export function simplifyMesh(mesh: MeshData, cellSize: number): LodResult {
  const facesBefore = triangleCount(mesh);
  const n = vertexCount(mesh);
  const cellOf = new Map<string, number[]>();
  const cellKey = (i: number) => {
    const x = mesh.positions[i * 3]!, y = mesh.positions[i * 3 + 1]!, z = mesh.positions[i * 3 + 2]!;
    const nb = mesh.normals ? normalBucket([mesh.normals[i * 3]!, mesh.normals[i * 3 + 1]!, mesh.normals[i * 3 + 2]!]) : 'n';
    const ub = mesh.uvs ? uvBucket(mesh.uvs[i * 2]!, mesh.uvs[i * 2 + 1]!) : 'u';
    return `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)},${Math.floor(z / cellSize)}|${nb}|${ub}`;
  };
  for (let i = 0; i < n; i++) {
    const key = cellKey(i);
    if (!cellOf.has(key)) cellOf.set(key, []);
    cellOf.get(key)!.push(i);
  }
  const remap = new Uint32Array(n);
  const newPositions: number[] = [];
  const newUvs: number[] = [];
  const newNormals: number[] = [];
  let maxError = 0;
  for (const members of cellOf.values()) {
    let cx = 0, cy = 0, cz = 0;
    for (const m of members) {
      cx += mesh.positions[m * 3]!; cy += mesh.positions[m * 3 + 1]!; cz += mesh.positions[m * 3 + 2]!;
    }
    cx /= members.length; cy /= members.length; cz /= members.length;
    const newIdx = newPositions.length / 3;
    newPositions.push(cx, cy, cz);
    if (mesh.uvs) {
      let u = 0, v = 0;
      for (const m of members) { u += mesh.uvs[m * 2]!; v += mesh.uvs[m * 2 + 1]!; }
      newUvs.push(u / members.length, v / members.length);
    }
    if (mesh.normals) {
      let nx = 0, ny = 0, nz = 0;
      for (const m of members) { nx += mesh.normals[m * 3]!; ny += mesh.normals[m * 3 + 1]!; nz += mesh.normals[m * 3 + 2]!; }
      const l = Math.hypot(nx, ny, nz) || 1;
      newNormals.push(nx / l, ny / l, nz / l);
    }
    for (const m of members) {
      remap[m] = newIdx;
      const d = Math.hypot(mesh.positions[m * 3]! - cx, mesh.positions[m * 3 + 1]! - cy, mesh.positions[m * 3 + 2]! - cz);
      if (d > maxError) maxError = d;
    }
  }
  const triMaterial = new Int32Array(facesBefore).fill(0);
  const triIntent = new Array<string>(facesBefore).fill('unique');
  for (const g of mesh.groups) {
    for (let t = g.triangleStart; t < g.triangleStart + g.triangleCount && t < facesBefore; t++) {
      triMaterial[t] = g.materialIndex;
      triIntent[t] = g.uvIntent ?? mesh.materials[g.materialIndex]?.uvIntent ?? 'unique';
    }
  }
  const byMaterial = new Map<string, { materialIndex: number; uvIntent: MeshData['groups'][number]['uvIntent']; indices: number[] }>();
  for (let t = 0; t < facesBefore; t++) {
    const a = remap[mesh.indices[t * 3]!]!, b = remap[mesh.indices[t * 3 + 1]!]!, c = remap[mesh.indices[t * 3 + 2]!]!;
    if (a === b || b === c || a === c) continue;
    const m = triMaterial[t]!;
    const intent = triIntent[t] as MeshData['groups'][number]['uvIntent'];
    const key = `${m}:${intent ?? 'unique'}`;
    if (!byMaterial.has(key)) byMaterial.set(key, { materialIndex: m, uvIntent: intent, indices: [] });
    byMaterial.get(key)!.indices.push(a, b, c);
  }
  const indices: number[] = [];
  const groups: MeshData['groups'] = [];
  for (const entry of [...byMaterial.values()].sort((a, b) => a.materialIndex - b.materialIndex || String(a.uvIntent).localeCompare(String(b.uvIntent)))) {
    groups.push({
      name: `lod-mat-${entry.materialIndex}`,
      materialIndex: entry.materialIndex,
      triangleStart: indices.length / 3,
      triangleCount: entry.indices.length / 3,
      ...(entry.uvIntent ? { uvIntent: entry.uvIntent } : {}),
    });
    indices.push(...entry.indices);
  }
  const out: MeshData = {
    name: `${mesh.name}-lod`,
    positions: new Float32Array(newPositions),
    ...(mesh.normals ? { normals: new Float32Array(newNormals) } : {}),
    ...(mesh.uvs ? { uvs: new Float32Array(newUvs) } : {}),
    indices: new Uint32Array(indices),
    groups,
    solids: [{ name: 'lod', triangleStart: 0, triangleCount: indices.length / 3 }],
    materials: mesh.materials,
    textures: mesh.textures,
  };
  return { mesh: out, cellSize, maxError, ...lodErrorMetrics(mesh, out), faceCountBefore: facesBefore, faceCountAfter: indices.length / 3 };
}

/** Build an LOD chain hitting face-ratio targets (binary search on cell size). */
export function buildLodChain(mesh: MeshData, ratios: number[] = [0.5, 0.25]): LodResult[] {
  const faces0 = triangleCount(mesh);
  const bb = boundingBox(mesh);
  const diag = Math.hypot(bb.size.x, bb.size.y, bb.size.z) || 1;
  const out: LodResult[] = [];
  for (const ratio of ratios) {
    const target = Math.max(4, Math.floor(faces0 * ratio));
    let lo = diag / 1000, hi = diag / 2, best: LodResult | undefined;
    for (let iter = 0; iter < 24; iter++) {
      const mid = (lo + hi) / 2;
      const res = simplifyMesh(mesh, mid);
      if (res.faceCountAfter > target) {
        lo = mid;
        if (!best || res.faceCountAfter < best.faceCountAfter) best = res;
      } else {
        hi = mid;
        best = res;
        if (res.faceCountAfter > target * 0.7) break;
      }
    }
    out.push(best ?? simplifyMesh(mesh, hi));
  }
  return out;
}

// ---- collision proxies --------------------------------------------------------

export type CollisionProxy =
  | { kind: 'box'; center: Vec3; halfExtents: Vec3 }
  | { kind: 'sphere'; center: Vec3; radius: number }
  | { kind: 'capsule'; center: Vec3; radius: number; halfHeight: number }
  | { kind: 'hull-points'; points: Float32Array }
  | { kind: 'trimesh'; positions: Float32Array; indices: Uint32Array };

export function collisionBox(mesh: MeshData): CollisionProxy {
  const bb = boundingBox(mesh);
  return {
    kind: 'box',
    center: { x: (bb.min.x + bb.max.x) / 2, y: (bb.min.y + bb.max.y) / 2, z: (bb.min.z + bb.max.z) / 2 },
    halfExtents: { x: bb.size.x / 2, y: bb.size.y / 2, z: bb.size.z / 2 },
  };
}

export function collisionSphere(mesh: MeshData): CollisionProxy {
  const bb = boundingBox(mesh);
  const center = { x: (bb.min.x + bb.max.x) / 2, y: (bb.min.y + bb.max.y) / 2, z: (bb.min.z + bb.max.z) / 2 };
  let radius = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const d = Math.hypot(mesh.positions[i]! - center.x, mesh.positions[i + 1]! - center.y, mesh.positions[i + 2]! - center.z);
    if (d > radius) radius = d;
  }
  return { kind: 'sphere', center, radius };
}

/** Vertical capsule fit: radius = max horizontal extent, axis along Y. */
export function collisionCapsule(mesh: MeshData): CollisionProxy {
  const bb = boundingBox(mesh);
  const cx = (bb.min.x + bb.max.x) / 2, cz = (bb.min.z + bb.max.z) / 2;
  let radius = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const d = Math.hypot(mesh.positions[i]! - cx, mesh.positions[i + 2]! - cz);
    if (d > radius) radius = d;
  }
  const halfHeight = Math.max(0, bb.size.y / 2 - radius);
  return { kind: 'capsule', center: { x: cx, y: (bb.min.y + bb.max.y) / 2, z: cz }, radius, halfHeight };
}

/** Surface point set for Rapier convexHull (clustered to <= maxPoints). */
export function collisionHullPoints(mesh: MeshData, maxPoints = 256): CollisionProxy {
  const n = vertexCount(mesh);
  if (n <= maxPoints) return { kind: 'hull-points', points: new Float32Array(mesh.positions) };
  const bb = boundingBox(mesh);
  const diag = Math.hypot(bb.size.x, bb.size.y, bb.size.z) || 1;
  let cell = diag / 16;
  for (let iter = 0; iter < 20; iter++) {
    const seen = new Map<string, [number, number, number]>();
    for (let i = 0; i < n; i++) {
      const x = mesh.positions[i * 3]!, y = mesh.positions[i * 3 + 1]!, z = mesh.positions[i * 3 + 2]!;
      const key = `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
      if (!seen.has(key)) seen.set(key, [x, y, z]);
    }
    if (seen.size <= maxPoints) {
      const pts: number[] = [];
      for (const p of seen.values()) pts.push(p[0], p[1], p[2]);
      return { kind: 'hull-points', points: new Float32Array(pts) };
    }
    cell *= 1.4;
  }
  return { kind: 'hull-points', points: new Float32Array(mesh.positions.subarray(0, maxPoints * 3)) };
}

/** Simplified trimesh collision (LOD-style clustering to a face budget). */
export function collisionTrimesh(mesh: MeshData, maxFaces = 512): CollisionProxy {
  const faces = triangleCount(mesh);
  if (faces <= maxFaces) return { kind: 'trimesh', positions: new Float32Array(mesh.positions), indices: new Uint32Array(mesh.indices) };
  const lod = buildLodChain(mesh, [maxFaces / faces])[0]!;
  return { kind: 'trimesh', positions: lod.mesh.positions, indices: lod.mesh.indices };
}

// ---- resource budgets -----------------------------------------------------------

export interface ResourceBudget {
  maxFaces: number;
  maxTextureMemoryBytes: number;
  maxDrawCalls: number;
}

export const DEFAULT_BUDGET: ResourceBudget = {
  maxFaces: 100_000,
  maxTextureMemoryBytes: 64 * 1024 * 1024,
  maxDrawCalls: 16,
};

export interface BudgetReport {
  faces: number;
  vertices: number;
  textureMemoryBytes: number;
  drawCalls: number;
  ok: boolean;
  violations: string[];
}

export function budgetReport(mesh: MeshData, budget: ResourceBudget = DEFAULT_BUDGET): BudgetReport {
  const faces = triangleCount(mesh);
  const texMem = mesh.textures.reduce((s, t) => s + textureMemoryBytes(t.width, t.height), 0);
  const drawCalls = new Set(mesh.groups.map((g) => g.materialIndex)).size;
  const violations: string[] = [];
  if (faces > budget.maxFaces) violations.push(`face count ${faces} exceeds budget ${budget.maxFaces}`);
  if (texMem > budget.maxTextureMemoryBytes) violations.push(`texture memory ${(texMem / 1048576).toFixed(1)}MB exceeds budget ${(budget.maxTextureMemoryBytes / 1048576).toFixed(0)}MB`);
  if (drawCalls > budget.maxDrawCalls) violations.push(`draw calls ${drawCalls} exceeds budget ${budget.maxDrawCalls}`);
  return { faces, vertices: vertexCount(mesh), textureMemoryBytes: texMem, drawCalls, ok: violations.length === 0, violations };
}
