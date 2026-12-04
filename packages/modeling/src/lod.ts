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
  faceCountBefore: number;
  faceCountAfter: number;
}

/**
 * Vertex-clustering simplification. Vertices falling into the same grid
 * cell collapse to their centroid; degenerate triangles drop out. Groups
 * are rebuilt from surviving triangles (material preserved per triangle).
 * Solids are merged into one (LOD meshes are render proxies, not
 * production assets — the quality gate applies to LOD0).
 */
export function simplifyMesh(mesh: MeshData, cellSize: number): LodResult {
  const facesBefore = triangleCount(mesh);
  const n = vertexCount(mesh);
  const cellOf = new Map<string, number[]>();
  const cellKey = (x: number, y: number, z: number) => `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)},${Math.floor(z / cellSize)}`;
  for (let i = 0; i < n; i++) {
    const key = cellKey(mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!);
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
  for (const g of mesh.groups) {
    for (let t = g.triangleStart; t < g.triangleStart + g.triangleCount && t < facesBefore; t++) triMaterial[t] = g.materialIndex;
  }
  const byMaterial = new Map<number, number[]>();
  for (let t = 0; t < facesBefore; t++) {
    const a = remap[mesh.indices[t * 3]!]!, b = remap[mesh.indices[t * 3 + 1]!]!, c = remap[mesh.indices[t * 3 + 2]!]!;
    if (a === b || b === c || a === c) continue;
    const m = triMaterial[t]!;
    if (!byMaterial.has(m)) byMaterial.set(m, []);
    byMaterial.get(m)!.push(a, b, c);
  }
  const indices: number[] = [];
  const groups: MeshData['groups'] = [];
  for (const [matIdx, idx] of [...byMaterial.entries()].sort((a, b) => a[0] - b[0])) {
    groups.push({ name: `lod-mat-${matIdx}`, materialIndex: matIdx, triangleStart: indices.length / 3, triangleCount: idx.length / 3 });
    indices.push(...idx);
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
  return { mesh: out, cellSize, maxError, faceCountBefore: facesBefore, faceCountAfter: indices.length / 3 };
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
