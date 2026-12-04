// M36 geometry quality suite (review #13): the difference between a model
// that opens and a model that can ship in a game.
//
// Checks (per solid): edge manifoldness, boundary edges, degenerate faces,
// duplicate faces/vertices, normal consistency & flipped winding, UV
// presence/coverage/overlap/stretch, self-intersection, internal faces.
// Whole-mesh: units/scale sanity, production origin, NaN coordinates,
// part intersections between solids (warning, normal for kitbash parts).
//
// The report is structured (stable issue ids, severity, location, measured
// evidence) and reproducible: same mesh -> same report hash.
import { createHash } from 'node:crypto';
import { PRODUCTION_SPEC, boundingBox, triangleCount, vertexCount, type MeshData, type Vec3 } from './mesh.js';

export type IssueSeverity = 'error' | 'warning' | 'info';

export interface QualityIssue {
  id: string;
  type: string;
  severity: IssueSeverity;
  message: string;
  /** Solid name the issue belongs to, when applicable. */
  solid?: string;
  /** Triangle index (global) when localizable. */
  triangle?: number;
  /** Vertex index when localizable. */
  vertex?: number;
  position?: Vec3;
  /** Measured evidence values. */
  measured?: Record<string, number>;
}

export interface QualityMetrics {
  vertices: number;
  triangles: number;
  solids: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  degenerateFaces: number;
  duplicateFaces: number;
  duplicateVertices: number;
  flippedFaces: number;
  selfIntersections: number;
  partIntersections: number;
  internalFaces: number;
  uvCoverage: number;
  uvOverlapRatio: number;
  uvStretchMax: number;
  uvStretchMean: number;
  signedVolume: number;
  surfaceArea: number;
  boundsSize: Vec3;
}

export interface QualityReport {
  meshName: string;
  verdict: 'pass' | 'fail';
  issues: QualityIssue[];
  metrics: QualityMetrics;
  /** sha256 over canonical issue list + metrics (reproducibility). */
  reportHash: string;
}

export interface QualityGateOptions {
  /** Require production origin (bottom-center). Default true. */
  requireOrigin?: boolean;
  /** UV overlap ratio above this is an error for atlas materials. Default 0.02. */
  maxUvOverlapAtlas?: number;
  /** Max UV stretch factor warning threshold. Default 8. */
  maxUvStretch?: number;
  /** Skip the (slower) self-intersection test. Default false. */
  skipSelfIntersection?: boolean;
}

type V3 = [number, number, number];

function sub(a: V3, b: V3): V3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross(a: V3, b: V3): V3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot(a: V3, b: V3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function len(a: V3): number { return Math.hypot(a[0], a[1], a[2]); }

function triVerts(mesh: MeshData, t: number): [V3, V3, V3] {
  const p = mesh.positions;
  const idx = [mesh.indices[t * 3]!, mesh.indices[t * 3 + 1]!, mesh.indices[t * 3 + 2]!];
  return idx.map((i) => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!] as V3) as [V3, V3, V3];
}

/** Position-welded vertex ids for topology analysis (hard-edge duplicates weld). */
function weldedIds(mesh: MeshData): { ids: Uint32Array; count: number; positions: V3[] } {
  const bb = boundingBox(mesh);
  const diag = Math.max(len([bb.size.x, bb.size.y, bb.size.z]), 1e-9);
  const eps = diag * 1e-6;
  const map = new Map<string, number>();
  const ids = new Uint32Array(vertexCount(mesh));
  const positions: V3[] = [];
  for (let i = 0; i < vertexCount(mesh); i++) {
    const x = mesh.positions[i * 3]!, y = mesh.positions[i * 3 + 1]!, z = mesh.positions[i * 3 + 2]!;
    const key = `${Math.round(x / eps)},${Math.round(y / eps)},${Math.round(z / eps)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = positions.length;
      map.set(key, id);
      positions.push([x, y, z]);
    }
    ids[i] = id;
  }
  return { ids, count: positions.length, positions };
}

interface SolidRange { name: string; start: number; count: number }

function solidRanges(mesh: MeshData): SolidRange[] {
  if (mesh.solids && mesh.solids.length > 0) {
    return mesh.solids.map((s) => ({ name: s.name, start: s.triangleStart, count: s.triangleCount }));
  }
  return [{ name: mesh.name, start: 0, count: triangleCount(mesh) }];
}

// ---- triangle-triangle intersection (Möller–Trumbore based segment test) ---

function triTriIntersect(p1: V3, p2: V3, p3: V3, q1: V3, q2: V3, q3: V3): boolean {
  // Plane of Q
  const e1 = sub(q2, q1), e2 = sub(q3, q1);
  const n = cross(e1, e2);
  const d1 = dot(n, sub(p1, q1)), d2 = dot(n, sub(p2, q1)), d3 = dot(n, sub(p3, q1));
  if ((d1 > 0 && d2 > 0 && d3 > 0) || (d1 < 0 && d2 < 0 && d3 < 0)) return false;
  // Plane of P
  const f1 = sub(p2, p1), f2 = sub(p3, p1);
  const m = cross(f1, f2);
  const e1d = dot(m, sub(q1, p1)), e2d = dot(m, sub(q2, p1)), e3d = dot(m, sub(q3, p1));
  if ((e1d > 0 && e2d > 0 && e3d > 0) || (e1d < 0 && e2d < 0 && e3d < 0)) return false;
  // Coplanar case: treat overlapping coplanar triangles as intersecting only
  // when they overlap with positive area (shared edges already excluded by caller).
  if (Math.abs(d1) < 1e-12 && Math.abs(d2) < 1e-12 && Math.abs(d3) < 1e-12) {
    return coplanarOverlap(p1, p2, p3, q1, q2, q3, n);
  }
  // Intersection line direction
  const dir = cross(n, m);
  const axis = Math.abs(dir[0]) >= Math.abs(dir[1]) && Math.abs(dir[0]) >= Math.abs(dir[2]) ? 0 : Math.abs(dir[1]) >= Math.abs(dir[2]) ? 1 : 2;
  const proj = (p: V3) => p[axis]!;
  const interval = (a: V3, b: V3, c: V3, da: number, db: number, dc: number): [number, number] | null => {
    const pts: [V3, number][] = [[a, da], [b, db], [c, dc]];
    const vals: number[] = [];
    for (let i = 0; i < 3; i++) {
      const [pa, daa] = pts[i]!;
      const [pb, dbb] = pts[(i + 1) % 3]!;
      if ((daa > 0 && dbb < 0) || (daa < 0 && dbb > 0)) {
        const t = daa / (daa - dbb);
        vals.push(proj(pa) + t * (proj(pb) - proj(pa)));
      } else if (daa === 0) vals.push(proj(pa));
    }
    if (vals.length < 2) return null;
    return [Math.min(...vals), Math.max(...vals)];
  };
  const i1 = interval(p1, p2, p3, d1, d2, d3);
  const i2 = interval(q1, q2, q3, e1d, e2d, e3d);
  if (!i1 || !i2) return false;
  // Strict overlap: touching at a shared vertex/edge point is adjacency,
  // not intersection.
  const eps = 1e-9 * Math.max(1, Math.abs(i1[0]), Math.abs(i1[1]), Math.abs(i2[0]), Math.abs(i2[1]));
  return i1[0] < i2[1] - eps && i2[0] < i1[1] - eps;
}

function coplanarOverlap(p1: V3, p2: V3, p3: V3, q1: V3, q2: V3, q3: V3, n: V3): boolean {
  const axis = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2;
  const proj = (p: V3): [number, number] => axis === 0 ? [p[1], p[2]] : axis === 1 ? [p[0], p[2]] : [p[0], p[1]];
  const P = [proj(p1), proj(p2), proj(p3)];
  const Q = [proj(q1), proj(q2), proj(q3)];
  const pointInTri = (pt: [number, number], tri: [number, number][]): boolean => {
    const [a, b, c] = tri as [[number, number], [number, number], [number, number]];
    const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(d) < 1e-15) return false;
    const l1 = ((b[1] - c[1]) * (pt[0] - c[0]) + (c[0] - b[0]) * (pt[1] - c[1])) / d;
    const l2 = ((c[1] - a[1]) * (pt[0] - c[0]) + (a[0] - c[0]) * (pt[1] - c[1])) / d;
    const l3 = 1 - l1 - l2;
    return l1 > 1e-9 && l2 > 1e-9 && l3 > 1e-9;
  };
  return P.some((pt) => pointInTri(pt, Q)) || Q.some((pt) => pointInTri(pt, P));
}

/** Count intersecting triangle pairs within a set (skips welded-adjacent pairs). */
function countIntersections(
  mesh: MeshData,
  tris: number[],
  welded: Uint32Array,
  limit: number,
): { count: number; firstPair?: [number, number] } {
  // Spatial hash on triangle centroids, cell = median bbox diag / 16.
  const bb = boundingBox(mesh);
  const diag = Math.max(len([bb.size.x, bb.size.y, bb.size.z]), 1e-6);
  const cell = diag / 24;
  const grid = new Map<string, number[]>();
  const centroids = new Map<number, V3>();
  const radii = new Map<number, number>();
  for (const t of tris) {
    const [a, b, c] = triVerts(mesh, t);
    const cen: V3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    centroids.set(t, cen);
    radii.set(t, Math.max(len(sub(a, cen)), len(sub(b, cen)), len(sub(c, cen))));
    const key = `${Math.floor(cen[0] / cell)},${Math.floor(cen[1] / cell)},${Math.floor(cen[2] / cell)}`;
    const arr = grid.get(key) ?? [];
    arr.push(t);
    grid.set(key, arr);
  }
  let count = 0;
  let firstPair: [number, number] | undefined;
  const seen = new Set<string>();
  for (const t of tris) {
    const cen = centroids.get(t)!;
    const r = radii.get(t)!;
    const span = Math.ceil((r * 2) / cell) + 1;
    const cx = Math.floor(cen[0] / cell), cy = Math.floor(cen[1] / cell), cz = Math.floor(cen[2] / cell);
    for (let gx = cx - span; gx <= cx + span; gx++)
      for (let gy = cy - span; gy <= cy + span; gy++)
        for (let gz = cz - span; gz <= cz + span; gz++) {
          const arr = grid.get(`${gx},${gy},${gz}`);
          if (!arr) continue;
          for (const u of arr) {
            if (u <= t) continue;
            const pairKey = `${t}:${u}`;
            if (seen.has(pairKey)) continue;
            seen.add(pairKey);
            // Skip edge-adjacent triangles (share >= 2 welded vertices).
            // Vertex-only neighbours can still intersect elsewhere.
            const tw = [welded[mesh.indices[t * 3]!]!, welded[mesh.indices[t * 3 + 1]!]!, welded[mesh.indices[t * 3 + 2]!]!];
            const uw = [welded[mesh.indices[u * 3]!]!, welded[mesh.indices[u * 3 + 1]!]!, welded[mesh.indices[u * 3 + 2]!]!];
            if (tw.filter((w) => uw.includes(w)).length >= 2) continue;
            const cu = centroids.get(u)!;
            if (len(sub(cen, cu)) > r + radii.get(u)!) continue;
            const [a, b, c] = triVerts(mesh, t);
            const [d, e, f] = triVerts(mesh, u);
            if (triTriIntersect(a, b, c, d, e, f)) {
              count++;
              firstPair ??= [t, u];
              if (count >= limit) return { count, firstPair };
            }
          }
        }
  }
  return { count, ...(firstPair ? { firstPair } : {}) };
}

/** Point-in-solid test by ray parity (3 directions, majority). */
function pointInsideSolid(mesh: MeshData, range: SolidRange, pt: V3, excludeTri = -1): boolean {
  const dirs: V3[] = [[1, 0.37, 0.11], [0.23, 1, 0.41], [0.31, 0.17, 1]];
  return parityVotes(mesh, range, pt, dirs, excludeTri) >= 2;
}

/**
 * Is the point just in front of a face (centroid + normal*eps) inside the
 * solid? Rays go into the outward hemisphere of the face normal: from an
 * exterior face they escape (even crossings); from an internal face they
 * hit the boundary from inside (odd). Majority of 3 jittered directions.
 */
function frontPointInside(mesh: MeshData, range: SolidRange, pt: V3, normal: V3, excludeTri: number): boolean {
  const ref: V3 = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const t1raw = cross(normal, ref);
  const t1: V3 = [t1raw[0] / len(t1raw), t1raw[1] / len(t1raw), t1raw[2] / len(t1raw)];
  const t2 = cross(normal, t1);
  const mk = (a: number, b: number): V3 => {
    const v: V3 = [normal[0] + t1[0] * a + t2[0] * b, normal[1] + t1[1] * a + t2[1] * b, normal[2] + t1[2] * a + t2[2] * b];
    const l = len(v) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const dirs: V3[] = [mk(0, 0), mk(0.35, 0.12), mk(-0.12, 0.35)];
  return parityVotes(mesh, range, pt, dirs, excludeTri) >= 2;
}

function parityVotes(mesh: MeshData, range: SolidRange, pt: V3, dirs: V3[], excludeTri: number): number {
  let votes = 0;
  for (const dir of dirs) {
    let hits = 0;
    for (let t = range.start; t < range.start + range.count; t++) {
      if (t === excludeTri) continue;
      const [a, b, c] = triVerts(mesh, t);
      // Möller–Trumbore
      const e1 = sub(b, a), e2 = sub(c, a);
      const pv = cross(dir, e2);
      const det = dot(e1, pv);
      if (Math.abs(det) < 1e-12) continue;
      const inv = 1 / det;
      const tv = sub(pt, a);
      const u = dot(tv, pv) * inv;
      if (u < 0 || u > 1) continue;
      const qv = cross(tv, e1);
      const v = dot(dir, qv) * inv;
      if (v < 0 || u + v > 1) continue;
      const dist = dot(e2, qv) * inv;
      if (dist > 1e-9) hits++;
    }
    if (hits % 2 === 1) votes++;
  }
  return votes;
}

export function analyzeMesh(mesh: MeshData, opts: QualityGateOptions = {}): QualityReport {
  const issues: QualityIssue[] = [];
  const push = (i: QualityIssue) => issues.push(i);
  const tris = triangleCount(mesh);
  const verts = vertexCount(mesh);
  const bb = boundingBox(mesh);
  const metrics: QualityMetrics = {
    vertices: verts, triangles: tris, solids: 0,
    boundaryEdges: 0, nonManifoldEdges: 0, degenerateFaces: 0, duplicateFaces: 0,
    duplicateVertices: 0, flippedFaces: 0, selfIntersections: 0, partIntersections: 0,
    internalFaces: 0, uvCoverage: 0, uvOverlapRatio: 0, uvStretchMax: 0, uvStretchMean: 0,
    signedVolume: 0, surfaceArea: 0, boundsSize: bb.size,
  };

  if (verts === 0 || tris === 0) {
    push({ id: 'Q-EMPTY', type: 'empty-mesh', severity: 'error', message: 'mesh has no geometry' });
    return finish(mesh, issues, metrics);
  }

  // NaN / Infinity coordinates
  let nonFinite = 0;
  for (let i = 0; i < mesh.positions.length; i++) if (!Number.isFinite(mesh.positions[i]!)) nonFinite++;
  if (nonFinite > 0) {
    push({ id: 'Q-NONFINITE', type: 'non-finite-coordinate', severity: 'error', message: `${nonFinite} non-finite coordinate values`, measured: { count: nonFinite } });
  }

  // Scale / units sanity
  const maxDim = Math.max(bb.size.x, bb.size.y, bb.size.z);
  if (maxDim > PRODUCTION_SPEC.maxDimensionM || maxDim < PRODUCTION_SPEC.minDimensionM) {
    push({
      id: 'Q-SCALE', type: 'unit-scale', severity: 'error',
      message: `bounding box max dimension ${maxDim.toFixed(4)}m outside production range [${PRODUCTION_SPEC.minDimensionM}, ${PRODUCTION_SPEC.maxDimensionM}]m (unit error?)`,
      measured: { maxDimensionM: maxDim },
    });
  }

  // Production origin
  if (opts.requireOrigin !== false) {
    const tol = PRODUCTION_SPEC.originToleranceM;
    if (Math.abs(bb.min.y) > tol || Math.abs(bb.center.x) > tol || Math.abs(bb.center.z) > tol) {
      push({
        id: 'Q-ORIGIN', type: 'origin', severity: 'error',
        message: `origin is not bottom-center (min.y=${bb.min.y.toFixed(4)}, center.x=${bb.center.x.toFixed(4)}, center.z=${bb.center.z.toFixed(4)})`,
        measured: { minY: bb.min.y, centerX: bb.center.x, centerZ: bb.center.z },
      });
    }
  }

  const welded = weldedIds(mesh);
  metrics.duplicateVertices = verts - welded.count;

  // Per-triangle geometry: area, degenerate, duplicates, volume, normals.
  const faceKeys = new Map<string, number>();
  let totalArea = 0;
  let signedVolume = 0;
  const faceNormals: V3[] = [];
  const faceAreas: number[] = [];
  for (let t = 0; t < tris; t++) {
    const [a, b, c] = triVerts(mesh, t);
    const n = cross(sub(b, a), sub(c, a));
    const area2 = len(n);
    const area = area2 / 2;
    faceAreas.push(area);
    totalArea += area;
    signedVolume += dot(a, cross(b, c)) / 6;
    faceNormals.push(area2 > 0 ? [n[0] / area2, n[1] / area2, n[2] / area2] : [0, 0, 0]);
    const wi = [welded.ids[mesh.indices[t * 3]!]!, welded.ids[mesh.indices[t * 3 + 1]!]!, welded.ids[mesh.indices[t * 3 + 2]!]!];
    if (wi[0] === wi[1] || wi[1] === wi[2] || wi[0] === wi[2] || area < 1e-14) {
      metrics.degenerateFaces++;
      if (metrics.degenerateFaces <= 5) {
        push({ id: `Q-DEGEN-${t}`, type: 'degenerate-face', severity: 'error', message: `triangle ${t} is degenerate (area ${area.toExponential(2)})`, triangle: t, measured: { area } });
      }
    }
    const key = [...wi].sort((x, y) => x - y).join(',');
    const prev = faceKeys.get(key);
    if (prev !== undefined) {
      metrics.duplicateFaces++;
      if (metrics.duplicateFaces <= 5) {
        push({ id: `Q-DUPFACE-${t}`, type: 'duplicate-face', severity: 'error', message: `triangle ${t} duplicates triangle ${prev}`, triangle: t, measured: { duplicateOf: prev } });
      }
    } else faceKeys.set(key, t);
  }
  metrics.surfaceArea = totalArea;
  metrics.signedVolume = signedVolume;
  if (metrics.degenerateFaces > 5) {
    push({ id: 'Q-DEGEN-TOTAL', type: 'degenerate-face', severity: 'error', message: `${metrics.degenerateFaces} degenerate triangles total`, measured: { count: metrics.degenerateFaces } });
  }
  if (metrics.duplicateFaces > 5) {
    push({ id: 'Q-DUPFACE-TOTAL', type: 'duplicate-face', severity: 'error', message: `${metrics.duplicateFaces} duplicate triangles total`, measured: { count: metrics.duplicateFaces } });
  }

  // Per-solid topology + intersections + internal faces.
  const ranges = solidRanges(mesh);
  metrics.solids = ranges.length;
  const allTris: number[] = [];
  for (const range of ranges) {
    const edgeCount = new Map<string, { count: number; tri: number }>();
    const solidTris: number[] = [];
    for (let t = range.start; t < range.start + range.count; t++) {
      solidTris.push(t);
      allTris.push(t);
      const wi = [welded.ids[mesh.indices[t * 3]!]!, welded.ids[mesh.indices[t * 3 + 1]!]!, welded.ids[mesh.indices[t * 3 + 2]!]!];
      for (let e = 0; e < 3; e++) {
        const a = wi[e]!, b = wi[(e + 1) % 3]!;
        if (a === b) continue;
        const key = a < b ? `${a}-${b}` : `${b}-${a}`;
        const entry = edgeCount.get(key) ?? { count: 0, tri: t };
        entry.count++;
        edgeCount.set(key, entry);
      }
    }
    let boundary = 0, nonManifold = 0;
    for (const [key, entry] of edgeCount) {
      if (entry.count === 1) boundary++;
      else if (entry.count > 2) {
        nonManifold++;
        if (nonManifold <= 3) {
          push({ id: `Q-NONMANIFOLD-${range.name}-${key}`, type: 'non-manifold-edge', severity: 'error', solid: range.name, message: `edge ${key} shared by ${entry.count} faces in solid ${range.name}`, triangle: entry.tri, measured: { faceCount: entry.count } });
        }
      }
    }
    metrics.boundaryEdges += boundary;
    metrics.nonManifoldEdges += nonManifold;
    if (boundary > 0) {
      push({
        id: `Q-BOUNDARY-${range.name}`, type: 'boundary-edge',
        severity: mesh.declaredOpen ? 'warning' : 'error', solid: range.name,
        message: `solid ${range.name} has ${boundary} boundary edges (open shell${mesh.declaredOpen ? ', declared open' : ''})`,
        measured: { count: boundary },
      });
    }
    if (nonManifold > 3) {
      push({ id: `Q-NONMANIFOLD-TOTAL-${range.name}`, type: 'non-manifold-edge', severity: 'error', solid: range.name, message: `${nonManifold} non-manifold edges in solid ${range.name}`, measured: { count: nonManifold } });
    }

    if (!opts.skipSelfIntersection) {
      const self = countIntersections(mesh, solidTris, welded.ids, 1000);
      metrics.selfIntersections += self.count;
      if (self.count > 0) {
        push({
          id: `Q-SELFINT-${range.name}`, type: 'self-intersection', severity: 'error', solid: range.name,
          message: `solid ${range.name} has ${self.count} self-intersecting triangle pairs${self.firstPair ? ` (first: ${self.firstPair[0]} x ${self.firstPair[1]})` : ''}`,
          ...(self.firstPair ? { triangle: self.firstPair[0] } : {}),
          measured: { pairs: self.count },
        });
      }
    }

    // Internal faces: probe just outside each face along its normal; if the
    // probe is inside the rest of the solid, the face is internal/inward.
    // Runs even when the solid has boundary edges (an internal face itself
    // creates them); skipped only for declared-open meshes.
    if (!mesh.declaredOpen && range.count > 4) {
      let internal = 0;
      for (const t of solidTris) {
        const [a, b, c] = triVerts(mesh, t);
        const cen: V3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
        const n = faceNormals[t]!;
        const probe: V3 = [cen[0] + n[0] * 1e-4, cen[1] + n[1] * 1e-4, cen[2] + n[2] * 1e-4];
        if (frontPointInside(mesh, range, probe, n, t)) {
          internal++;
          if (internal <= 3) {
            push({ id: `Q-INTERNAL-${t}`, type: 'internal-face', severity: 'error', solid: range.name, message: `triangle ${t} faces inward / lies inside solid ${range.name}`, triangle: t, position: { x: cen[0], y: cen[1], z: cen[2] } });
          }
        }
      }
      metrics.internalFaces += internal;
      if (internal > 3) {
        push({ id: `Q-INTERNAL-TOTAL-${range.name}`, type: 'internal-face', severity: 'error', solid: range.name, message: `${internal} internal faces in solid ${range.name}`, measured: { count: internal } });
      }
    }
  }

  // Part intersections between solids (warning: normal for kitbash parts).
  if (ranges.length > 1 && !opts.skipSelfIntersection) {
    const all = countIntersections(mesh, allTris, welded.ids, 100000);
    metrics.partIntersections = Math.max(0, all.count - metrics.selfIntersections);
    if (metrics.partIntersections > 0) {
      push({ id: 'Q-PARTINT', type: 'part-intersection', severity: 'warning', message: `${metrics.partIntersections} intersecting triangle pairs between solids (kitbash part overlap)`, measured: { pairs: metrics.partIntersections } });
    }
  }

  // Normals: presence, unit length, agreement with winding.
  if (!mesh.normals) {
    push({ id: 'Q-NONORMALS', type: 'missing-normals', severity: 'error', message: 'mesh has no vertex normals' });
  } else {
    let badLen = 0;
    for (let i = 0; i < verts; i++) {
      const l = Math.hypot(mesh.normals[i * 3]!, mesh.normals[i * 3 + 1]!, mesh.normals[i * 3 + 2]!);
      if (Math.abs(l - 1) > 0.01) badLen++;
    }
    if (badLen > 0) {
      push({ id: 'Q-NORMALLEN', type: 'normal-length', severity: 'warning', message: `${badLen} vertex normals are not unit length`, measured: { count: badLen } });
    }
    // Flipped faces: vertex normals opposing the geometric face normal.
    let flipped = 0;
    for (let t = 0; t < tris; t++) {
      const fn = faceNormals[t]!;
      if (len(fn) === 0) continue;
      let agree = 0;
      for (let e = 0; e < 3; e++) {
        const vi = mesh.indices[t * 3 + e]!;
        const vn: V3 = [mesh.normals[vi * 3]!, mesh.normals[vi * 3 + 1]!, mesh.normals[vi * 3 + 2]!];
        agree += dot(vn, fn);
      }
      if (agree < 0) flipped++;
    }
    metrics.flippedFaces = flipped;
    if (flipped > 0) {
      push({ id: 'Q-FLIPPED', type: 'flipped-normals', severity: 'error', message: `${flipped} triangles have vertex normals opposing their winding (flipped faces)`, measured: { count: flipped } });
    }
    if (signedVolume < 0 && metrics.boundaryEdges === 0) {
      push({ id: 'Q-VOLUME', type: 'inverted-winding', severity: 'error', message: `signed volume ${signedVolume.toFixed(4)} < 0: winding is inverted for a closed mesh`, measured: { signedVolume } });
    }
  }

  // Orphan vertices (not referenced by any triangle) waste memory and
  // usually indicate a broken weld/merge step.
  {
    const used = new Uint8Array(vertexCount(mesh));
    for (const i of mesh.indices) if (i < used.length) used[i] = 1;
    let orphans = 0;
    for (const u of used) if (!u) orphans++;
    if (orphans > 0) {
      push({ id: 'Q-ORPHAN', type: 'orphan-vertex', severity: 'warning', message: `${orphans} vertices are not referenced by any triangle`, measured: { count: orphans } });
    }
  }

  // UV analysis.
  const texturedMaterials = mesh.materials.filter((m) => m.textures?.baseColor || m.textures?.normal || m.textures?.roughnessMetallic || m.textures?.occlusion);
  if (!mesh.uvs) {
    if (texturedMaterials.length > 0) {
      push({ id: 'Q-NOUV', type: 'missing-uv', severity: 'error', message: 'textured materials present but mesh has no UVs' });
    } else {
      push({ id: 'Q-NOUV', type: 'missing-uv', severity: 'warning', message: 'mesh has no UVs (untextured materials only)' });
    }
  } else {
    const uv = analyzeUv(mesh, faceAreas);
    metrics.uvCoverage = uv.coverage;
    metrics.uvOverlapRatio = uv.overlapRatio;
    metrics.uvStretchMax = uv.stretchMax;
    metrics.uvStretchMean = uv.stretchMean;
    const maxOverlap = opts.maxUvOverlapAtlas ?? 0.02;
    for (const [matIdx, ratio] of uv.overlapByMaterial) {
      const material = mesh.materials[matIdx];
      const mode = material?.uvMode ?? 'tiling';
      const matName = material?.name ?? `material-${matIdx}`;
      if (mode === 'atlas' && ratio > maxOverlap) {
        push({ id: `Q-UVOVERLAP-${matName}`, type: 'uv-overlap', severity: 'error', message: `UV overlap ratio ${(ratio * 100).toFixed(1)}% exceeds atlas limit ${(maxOverlap * 100).toFixed(1)}% (material ${matName})`, measured: { overlapRatio: ratio } });
      } else if (mode === 'tiling' && ratio > 0.5) {
        push({ id: `Q-UVOVERLAP-${matName}`, type: 'uv-overlap', severity: 'warning', message: `UV overlap ratio ${(ratio * 100).toFixed(1)}% (tiling material ${matName}; expected for repeated texture space)`, measured: { overlapRatio: ratio } });
      }
    }
    const maxStretch = opts.maxUvStretch ?? 8;
    if (uv.stretchMax > maxStretch) {
      push({ id: 'Q-UVSTRETCH', type: 'uv-stretch', severity: 'warning', message: `max UV stretch ${uv.stretchMax.toFixed(1)}x exceeds ${maxStretch}x (texel density varies strongly)`, measured: { stretchMax: uv.stretchMax, stretchMean: uv.stretchMean } });
    }
    if (uv.outOfRange > 0) {
      push({ id: 'Q-UVRANGE', type: 'uv-out-of-range', severity: 'warning', message: `${uv.outOfRange} UV coordinates outside [0,1]`, measured: { count: uv.outOfRange } });
    }
    if (uv.degenerateUvFaces > 0) {
      push({ id: 'Q-UVDEGEN', type: 'uv-degenerate', severity: 'warning', message: `${uv.degenerateUvFaces} triangles have zero UV area`, measured: { count: uv.degenerateUvFaces } });
    }
  }

  return finish(mesh, issues, metrics);
}

function analyzeUv(mesh: MeshData, faceAreas: number[]): { coverage: number; overlapRatio: number; overlapByMaterial: Map<number, number>; stretchMax: number; stretchMean: number; outOfRange: number; degenerateUvFaces: number } {
  const uvs = mesh.uvs!;
  let outOfRange = 0;
  for (let i = 0; i < uvs.length; i++) if (uvs[i]! < -1e-6 || uvs[i]! > 1 + 1e-6) outOfRange++;
  // Overlap is measured per material: different textures may legitimately
  // reuse the same UV space. Rasterize each material's triangles separately.
  const G = 256;
  const tris = triangleCount(mesh);
  const triMaterial = new Int32Array(tris).fill(-1);
  for (const g of mesh.groups) {
    for (let t = g.triangleStart; t < g.triangleStart + g.triangleCount && t < tris; t++) triMaterial[t] = g.materialIndex;
  }
  const grids = new Map<number, Uint16Array>();
  let uvAreaTotal = 0;
  let degenerateUvFaces = 0;
  const stretches: number[] = [];
  for (let t = 0; t < tris; t++) {
    const pts: [number, number][] = [0, 1, 2].map((e) => {
      const vi = mesh.indices[t * 3 + e]!;
      return [uvs[vi * 2]!, uvs[vi * 2 + 1]!] as [number, number];
    });
    const [a, b, c] = pts as [[number, number], [number, number], [number, number]];
    const uvArea = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
    uvAreaTotal += uvArea;
    if (uvArea < 1e-12) { degenerateUvFaces++; continue; }
    const area3d = faceAreas[t]!;
    if (area3d > 0) stretches.push(Math.sqrt(area3d / uvArea));
    const matIdx = triMaterial[t]!;
    let grid = grids.get(matIdx);
    if (!grid) { grid = new Uint16Array(G * G); grids.set(matIdx, grid); }
    // rasterize bbox cells, barycentric test at cell centers
    const minU = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]) * G));
    const maxU = Math.min(G - 1, Math.ceil(Math.max(a[0], b[0], c[0]) * G));
    const minV = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]) * G));
    const maxV = Math.min(G - 1, Math.ceil(Math.max(a[1], b[1], c[1]) * G));
    const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(d) < 1e-15) continue;
    for (let gy = minV; gy <= maxV; gy++) {
      for (let gx = minU; gx <= maxU; gx++) {
        const px = (gx + 0.5) / G, py = (gy + 0.5) / G;
        const l1 = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / d;
        const l2 = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / d;
        const l3 = 1 - l1 - l2;
        if (l1 >= 0 && l2 >= 0 && l3 >= 0) grid[gy * G + gx]!++;
      }
    }
  }
  const overlapByMaterial = new Map<number, number>();
  let coveredTotal = 0, overlapRatio = 0;
  for (const [matIdx, grid] of grids) {
    let covered = 0, overlapped = 0;
    for (let i = 0; i < grid.length; i++) {
      if (grid[i]! > 0) covered++;
      if (grid[i]! > 1) overlapped++;
    }
    const ratio = covered > 0 ? overlapped / covered : 0;
    overlapByMaterial.set(matIdx, ratio);
    overlapRatio = Math.max(overlapRatio, ratio);
    coveredTotal += covered;
  }
  const coverage = coveredTotal / (G * G);
  let stretchMax = 0, stretchMean = 0;
  if (stretches.length > 0) {
    const sorted = [...stretches].sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    const ratios = stretches.map((s) => Math.max(s / median, median / s));
    stretchMax = Math.max(...ratios);
    stretchMean = ratios.reduce((s, v) => s + v, 0) / ratios.length;
  }
  return { coverage, overlapRatio, overlapByMaterial, stretchMax, stretchMean, outOfRange, degenerateUvFaces };
}

function finish(mesh: MeshData, issues: QualityIssue[], metrics: QualityMetrics): QualityReport {
  const verdict = issues.some((i) => i.severity === 'error') ? 'fail' : 'pass';
  const canonical = JSON.stringify({
    issues: issues.map((i) => [i.id, i.type, i.severity]),
    metrics: { ...metrics, boundsSize: [metrics.boundsSize.x, metrics.boundsSize.y, metrics.boundsSize.z] },
  });
  return {
    meshName: mesh.name,
    verdict,
    issues,
    metrics,
    reportHash: createHash('sha256').update(canonical).digest('hex'),
  };
}

/** Quality gate for the generation pipeline: pass/fail + human-readable errors. */
export function qualityGate(mesh: MeshData, opts: QualityGateOptions = {}): { ok: boolean; errors: string[]; report: QualityReport } {
  const report = analyzeMesh(mesh, opts);
  const errors = report.issues.filter((i) => i.severity === 'error').map((i) => `${i.type}: ${i.message}`);
  return { ok: report.verdict === 'pass', errors, report };
}
