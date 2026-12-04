// M36 mesh data model + production specification (review #13).
//
// Production spec (定版): meters, +Y up, right-handed (glTF convention),
// counter-clockwise front faces, origin at bottom-center for placeable
// assets (min.y == 0, bbox center x/z == 0). Every generator output and
// every quality-gate judgement is measured against this spec.
import { createHash } from 'node:crypto';

export interface Vec3 { x: number; y: number; z: number }

export interface MaterialSlot {
  name: string;
  /** PBR parameters (validated in materials.ts). */
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  /** Texture references by slot name -> texture id in MeshData.textures. */
  textures?: { baseColor?: string; normal?: string; roughnessMetallic?: string; occlusion?: string };
  /** 'tiling' textures may reuse UV space; 'atlas' requires low overlap. */
  uvMode?: 'tiling' | 'atlas';
}

export interface TextureImage {
  id: string;
  /** PNG bytes (embedded in GLB on export). */
  bytes: Uint8Array;
  width: number;
  height: number;
  /** Provenance: 'procedural' | library assetId | 'agent-generated'. */
  source: string;
}

export interface MeshGroup {
  name: string;
  materialIndex: number;
  /** Triangle index range [start, start+count) in the index buffer (in triangles). */
  triangleStart: number;
  triangleCount: number;
}

export interface SkinData {
  /** Per-vertex joint indices, 4 per vertex. */
  joints: Uint16Array;
  /** Per-vertex weights, 4 per vertex, rows sum to 1. */
  weights: Float32Array;
}

export interface MeshSolid {
  name: string;
  /** Triangle index range [start, start+count) in the index buffer (in triangles). */
  triangleStart: number;
  triangleCount: number;
}

export interface MeshData {
  name: string;
  positions: Float32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  indices: Uint32Array;
  groups: MeshGroup[];
  /** Closed parts of the mesh. Topology/self-intersection checks run per
   *  solid; intersections BETWEEN solids are reported as part intersections
   *  (normal in kitbash-style production assets), not defects. */
  solids?: MeshSolid[];
  materials: MaterialSlot[];
  textures: TextureImage[];
  skin?: SkinData;
  /** True when the mesh is intentionally open (e.g. a banner cloth). */
  declaredOpen?: boolean;
}

export const PRODUCTION_SPEC = {
  unit: 'meter',
  upAxis: 'Y',
  handedness: 'right',
  origin: 'bottom-center',
  originToleranceM: 0.001,
  minDimensionM: 0.001,
  maxDimensionM: 1000,
} as const;

export function vertexCount(mesh: MeshData): number {
  return mesh.positions.length / 3;
}
export function triangleCount(mesh: MeshData): number {
  return mesh.indices.length / 3;
}

export function boundingBox(mesh: MeshData): { min: Vec3; max: Vec3; size: Vec3; center: Vec3 } {
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i]!, y = mesh.positions[i + 1]!, z = mesh.positions[i + 2]!;
    if (x < min.x) min.x = x; if (x > max.x) max.x = x;
    if (y < min.y) min.y = y; if (y > max.y) max.y = y;
    if (z < min.z) min.z = z; if (z > max.z) max.z = z;
  }
  return {
    min, max,
    size: { x: max.x - min.x, y: max.y - min.y, z: max.z - min.z },
    center: { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 },
  };
}

/** Canonical geometry hash: positions+indices+uvs+material params (order-stable). */
export function meshHash(mesh: MeshData): string {
  const h = createHash('sha256');
  h.update(Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength));
  h.update(Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength));
  if (mesh.uvs) h.update(Buffer.from(mesh.uvs.buffer, mesh.uvs.byteOffset, mesh.uvs.byteLength));
  if (mesh.normals) h.update(Buffer.from(mesh.normals.buffer, mesh.normals.byteOffset, mesh.normals.byteLength));
  h.update(JSON.stringify(mesh.materials.map((m) => [m.name, m.baseColor, m.metallic, m.roughness])));
  h.update(JSON.stringify(mesh.groups.map((g) => [g.name, g.materialIndex, g.triangleStart, g.triangleCount])));
  return h.digest('hex');
}

// ---- deterministic RNG -----------------------------------------------------

export function rngFromSeed(seed: string | number): () => number {
  let a = 0;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) a = (Math.imul(a, 31) + s.charCodeAt(i)) >>> 0;
  if (a === 0) a = 0x9e3779b9;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- mesh builder ------------------------------------------------------------

/**
 * Incremental builder producing welded-by-construction geometry: callers add
 * primitives whose vertices are already shared correctly (hard edges use
 * duplicated vertices with distinct normals/UVs, as in production assets).
 */
export class MeshBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  indices: number[] = [];
  groups: MeshGroup[] = [];
  solids: MeshSolid[] = [];
  private groupStart = 0;
  private groupMaterial = 0;
  private groupName = 'default';
  private solidStart = 0;
  private solidName = 'solid';

  beginSolid(name: string): void {
    this.flushSolid();
    this.solidName = name;
    this.solidStart = this.indices.length / 3;
  }
  private flushSolid(): void {
    const count = this.indices.length / 3 - this.solidStart;
    if (count > 0) this.solids.push({ name: this.solidName, triangleStart: this.solidStart, triangleCount: count });
  }

  beginGroup(name: string, materialIndex: number): void {
    this.flushGroup();
    this.groupName = name;
    this.groupMaterial = materialIndex;
    this.groupStart = this.indices.length / 3;
  }
  private flushGroup(): void {
    const count = this.indices.length / 3 - this.groupStart;
    if (count > 0) this.groups.push({ name: this.groupName, materialIndex: this.groupMaterial, triangleStart: this.groupStart, triangleCount: count });
  }

  vertex(p: Vec3, n: Vec3, uv: [number, number]): number {
    this.positions.push(p.x, p.y, p.z);
    this.normals.push(n.x, n.y, n.z);
    this.uvs.push(uv[0], uv[1]);
    return this.positions.length / 3 - 1;
  }
  tri(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }
  quad(a: number, b: number, c: number, d: number): void {
    // a-b-c-d counter-clockwise when viewed from the front.
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  /**
   * Axis-aligned box centered at (cx, cy, cz) with full sizes (sx, sy, sz).
   * UVs use a cube-net layout inside the given atlas cell so faces do not
   * overlap: cell = [u0, v0, u1, v1]; net = 3 cols x 2 rows of faces.
   */
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, cell: [number, number, number, number] = [0, 0, 1, 1]): void {
    const x0 = cx - sx / 2, x1 = cx + sx / 2;
    const y0 = cy - sy / 2, y1 = cy + sy / 2;
    const z0 = cz - sz / 2, z1 = cz + sz / 2;
    const [u0, v0, u1, v1] = cell;
    const uw = (u1 - u0) / 3, vh = (v1 - v0) / 2;
    // face uv rects in net: [+x, -x, +y] top row, [-y, +z, -z] bottom row
    const rect = (col: number, row: number): [number, number, number, number] => [u0 + col * uw, v0 + row * vh, u0 + (col + 1) * uw, v0 + (row + 1) * vh];
    const face = (pts: [Vec3, Vec3, Vec3, Vec3], n: Vec3, r: [number, number, number, number]) => {
      const [ru0, rv0, ru1, rv1] = r;
      const a = this.vertex(pts[0], n, [ru0, rv0]);
      const b = this.vertex(pts[1], n, [ru1, rv0]);
      const c = this.vertex(pts[2], n, [ru1, rv1]);
      const d = this.vertex(pts[3], n, [ru0, rv1]);
      this.quad(a, b, c, d);
    };
    // +z front (CCW from +z): (x0,y0) (x1,y0) (x1,y1) (x0,y1)
    face([{ x: x0, y: y0, z: z1 }, { x: x1, y: y0, z: z1 }, { x: x1, y: y1, z: z1 }, { x: x0, y: y1, z: z1 }], { x: 0, y: 0, z: 1 }, rect(1, 1));
    // -z back (CCW from -z)
    face([{ x: x1, y: y0, z: z0 }, { x: x0, y: y0, z: z0 }, { x: x0, y: y1, z: z0 }, { x: x1, y: y1, z: z0 }], { x: 0, y: 0, z: -1 }, rect(2, 1));
    // +x right (CCW from +x): (z1,y0) (z0,y0) (z0,y1) (z1,y1)
    face([{ x: x1, y: y0, z: z1 }, { x: x1, y: y0, z: z0 }, { x: x1, y: y1, z: z0 }, { x: x1, y: y1, z: z1 }], { x: 1, y: 0, z: 0 }, rect(0, 0));
    // -x left
    face([{ x: x0, y: y0, z: z0 }, { x: x0, y: y0, z: z1 }, { x: x0, y: y1, z: z1 }, { x: x0, y: y1, z: z0 }], { x: -1, y: 0, z: 0 }, rect(1, 0));
    // +y top (CCW from +y): (x0,z1) (x1,z1) (x1,z0) (x0,z0)
    face([{ x: x0, y: y1, z: z1 }, { x: x1, y: y1, z: z1 }, { x: x1, y: y1, z: z0 }, { x: x0, y: y1, z: z0 }], { x: 0, y: 1, z: 0 }, rect(2, 0));
    // -y bottom
    face([{ x: x0, y: y0, z: z0 }, { x: x1, y: y0, z: z0 }, { x: x1, y: y0, z: z1 }, { x: x0, y: y0, z: z1 }], { x: 0, y: -1, z: 0 }, rect(0, 1));
  }

  /**
   * Vertical prism (cylinder) with capped ends. Side UVs unwrap around;
   * caps get circular UVs in their own cells (no overlap with side).
   */
  cylinder(cx: number, cy: number, cz: number, radius: number, height: number, segments: number, opts: { radiusTop?: number; cell?: [number, number, number, number]; capTop?: boolean; capBottom?: boolean } = {}): void {
    const rTop = opts.radiusTop ?? radius;
    const [u0, v0, u1, v1] = opts.cell ?? [0, 0, 1, 1];
    const y0 = cy - height / 2, y1 = cy + height / 2;
    const sideV0 = v0, sideV1 = v0 + (v1 - v0) * 0.6;
    const capV0 = sideV1, capV1 = v1;
    // side
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const n0 = { x: Math.cos(a0), y: 0, z: Math.sin(a0) };
      const n1 = { x: Math.cos(a1), y: 0, z: Math.sin(a1) };
      const p00 = { x: cx + Math.cos(a0) * radius, y: y0, z: cz + Math.sin(a0) * radius };
      const p10 = { x: cx + Math.cos(a1) * radius, y: y0, z: cz + Math.sin(a1) * radius };
      const p11 = { x: cx + Math.cos(a1) * rTop, y: y1, z: cz + Math.sin(a1) * rTop };
      const p01 = { x: cx + Math.cos(a0) * rTop, y: y1, z: cz + Math.sin(a0) * rTop };
      const ua = u0 + (i / segments) * (u1 - u0);
      const ub = u0 + ((i + 1) / segments) * (u1 - u0);
      const va = this.vertex(p00, n0, [ua, sideV0]);
      const vb = this.vertex(p10, n1, [ub, sideV0]);
      const vc = this.vertex(p11, n1, [ub, sideV1]);
      const vd = this.vertex(p01, n0, [ua, sideV1]);
      // Outward winding: (bottom0, top0, top1) + (bottom0, top1, bottom1).
      this.quad(va, vd, vc, vb);
    }
    const cap = (y: number, r: number, up: boolean, cellU: [number, number]) => {
      const n = { x: 0, y: up ? 1 : -1, z: 0 };
      const cu = (cellU[0] + cellU[1]) / 2, cv = (capV0 + capV1) / 2;
      const ru = (cellU[1] - cellU[0]) / 2, rv = (capV1 - capV0) / 2;
      const center = this.vertex({ x: cx, y, z: cz }, n, [cu, cv]);
      for (let i = 0; i < segments; i++) {
        const a0 = (i / segments) * Math.PI * 2;
        const a1 = ((i + 1) / segments) * Math.PI * 2;
        const p0 = { x: cx + Math.cos(a0) * r, y, z: cz + Math.sin(a0) * r };
        const p1 = { x: cx + Math.cos(a1) * r, y, z: cz + Math.sin(a1) * r };
        const v0i = this.vertex(p0, n, [cu + Math.cos(a0) * ru, cv + Math.sin(a0) * rv]);
        const v1i = this.vertex(p1, n, [cu + Math.cos(a1) * ru, cv + Math.sin(a1) * rv]);
        if (up) this.tri(center, v1i, v0i); else this.tri(center, v0i, v1i);
      }
    };
    if (opts.capTop !== false) cap(y1, rTop, true, [u0, (u0 + u1) / 2]);
    if (opts.capBottom !== false) cap(y0, radius, false, [(u0 + u1) / 2, u1]);
  }

  /** Triangular prism (roof): ridge along Z, base rectangle sx x sz, height sy, base at cy. */
  prismRoof(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, cell: [number, number, number, number] = [0, 0, 1, 1]): void {
    const x0 = cx - sx / 2, x1 = cx + sx / 2;
    const z0 = cz - sz / 2, z1 = cz + sz / 2;
    const yT = cy + sy;
    const [u0, v0, u1, v1] = cell;
    const uw = (u1 - u0) / 3, vh = (v1 - v0) / 2;
    const cellRect = (col: number, row: number): [number, number, number, number] => [u0 + col * uw, v0 + row * vh, u0 + (col + 1) * uw, v0 + (row + 1) * vh];
    const slopeLen = Math.hypot(sx / 2, sy);
    const nL = { x: -sy / slopeLen, y: (sx / 2) / slopeLen, z: 0 };
    const nR = { x: sy / slopeLen, y: (sx / 2) / slopeLen, z: 0 };
    // left slope (CCW from outside-left), cell (0,0)
    {
      const [a0, b0, a1, b1] = cellRect(0, 0);
      const a = this.vertex({ x: x0, y: cy, z: z1 }, nL, [a0, b0]);
      const b = this.vertex({ x: cx, y: yT, z: z1 }, nL, [a1, b0]);
      const c = this.vertex({ x: cx, y: yT, z: z0 }, nL, [a1, b1]);
      const d = this.vertex({ x: x0, y: cy, z: z0 }, nL, [a0, b1]);
      this.quad(a, b, c, d);
    }
    // right slope, cell (1,0)
    {
      const [a0, b0, a1, b1] = cellRect(1, 0);
      const a = this.vertex({ x: x1, y: cy, z: z0 }, nR, [a0, b0]);
      const b = this.vertex({ x: cx, y: yT, z: z0 }, nR, [a1, b0]);
      const c = this.vertex({ x: cx, y: yT, z: z1 }, nR, [a1, b1]);
      const d = this.vertex({ x: x1, y: cy, z: z1 }, nR, [a0, b1]);
      this.quad(a, b, c, d);
    }
    // front gable (+z), cell (2,0)
    {
      const [a0, b0, a1, b1] = cellRect(2, 0);
      const n = { x: 0, y: 0, z: 1 };
      const a = this.vertex({ x: x0, y: cy, z: z1 }, n, [a0, b0]);
      const b = this.vertex({ x: x1, y: cy, z: z1 }, n, [a1, b0]);
      const c = this.vertex({ x: cx, y: yT, z: z1 }, n, [(a0 + a1) / 2, b1]);
      this.tri(a, b, c);
    }
    // back gable (-z), cell (0,1)
    {
      const [a0, b0, a1, b1] = cellRect(0, 1);
      const n = { x: 0, y: 0, z: -1 };
      const a = this.vertex({ x: x1, y: cy, z: z0 }, n, [a0, b0]);
      const b = this.vertex({ x: x0, y: cy, z: z0 }, n, [a1, b0]);
      const c = this.vertex({ x: cx, y: yT, z: z0 }, n, [(a0 + a1) / 2, b1]);
      this.tri(a, b, c);
    }
    // underside (closes the solid so the mesh is manifold), cell (1,1)
    {
      const [a0, b0, a1, b1] = cellRect(1, 1);
      const n = { x: 0, y: -1, z: 0 };
      const a = this.vertex({ x: x0, y: cy, z: z0 }, n, [a0, b0]);
      const b = this.vertex({ x: x1, y: cy, z: z0 }, n, [a1, b0]);
      const c = this.vertex({ x: x1, y: cy, z: z1 }, n, [a1, b1]);
      const d = this.vertex({ x: x0, y: cy, z: z1 }, n, [a0, b1]);
      this.quad(a, b, c, d);
    }
  }

  build(name: string, materials: MaterialSlot[], textures: TextureImage[] = []): MeshData {
    this.flushGroup();
    this.flushSolid();
    return {
      name,
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      uvs: new Float32Array(this.uvs),
      indices: new Uint32Array(this.indices),
      groups: this.groups,
      solids: this.solids,
      materials,
      textures,
    };
  }
}

/** Translate mesh so origin is bottom-center (production spec). Returns new mesh. */
export function normalizeOrigin(mesh: MeshData): MeshData {
  const bb = boundingBox(mesh);
  const dx = -bb.center.x, dy = -bb.min.y, dz = -bb.center.z;
  const positions = new Float32Array(mesh.positions);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i]! += dx; positions[i + 1]! += dy; positions[i + 2]! += dz;
  }
  return { ...mesh, positions };
}

/** Weld vertices closer than eps (position+normal+uv aware when present). */
export function weldVertices(mesh: MeshData, eps = 1e-6): MeshData {
  const map = new Map<string, number>();
  const remap = new Uint32Array(vertexCount(mesh));
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const q = (v: number) => Math.round(v / eps);
  for (let i = 0; i < vertexCount(mesh); i++) {
    const x = mesh.positions[i * 3]!, y = mesh.positions[i * 3 + 1]!, z = mesh.positions[i * 3 + 2]!;
    const nx = mesh.normals?.[i * 3] ?? 0, ny = mesh.normals?.[i * 3 + 1] ?? 0, nz = mesh.normals?.[i * 3 + 2] ?? 0;
    const u = mesh.uvs?.[i * 2] ?? 0, v = mesh.uvs?.[i * 2 + 1] ?? 0;
    const key = `${q(x)},${q(y)},${q(z)}|${q(nx)},${q(ny)},${q(nz)}|${q(u)},${q(v)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = positions.length / 3;
      map.set(key, idx);
      positions.push(x, y, z);
      normals.push(nx, ny, nz);
      uvs.push(u, v);
    }
    remap[i] = idx;
  }
  const indices = new Uint32Array(mesh.indices.length);
  for (let i = 0; i < mesh.indices.length; i++) indices[i] = remap[mesh.indices[i]!]!;
  return {
    ...mesh,
    positions: new Float32Array(positions),
    ...(mesh.normals ? { normals: new Float32Array(normals) } : {}),
    ...(mesh.uvs ? { uvs: new Float32Array(uvs) } : {}),
    indices,
  };
}

/** Compute smooth vertex normals (area-weighted). */
export function computeSmoothNormals(mesh: MeshData): MeshData {
  const normals = new Float32Array(mesh.positions.length);
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!];
    const ax = mesh.positions[a * 3]!, ay = mesh.positions[a * 3 + 1]!, az = mesh.positions[a * 3 + 2]!;
    const bx = mesh.positions[b * 3]!, by = mesh.positions[b * 3 + 1]!, bz = mesh.positions[b * 3 + 2]!;
    const cx = mesh.positions[c * 3]!, cy = mesh.positions[c * 3 + 1]!, cz = mesh.positions[c * 3 + 2]!;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const i of [a, b, c]) {
      normals[i * 3]! += nx; normals[i * 3 + 1]! += ny; normals[i * 3 + 2]! += nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!) || 1;
    normals[i]! /= len; normals[i + 1]! /= len; normals[i + 2]! /= len;
  }
  return { ...mesh, normals };
}
