// Minimal TRS matrix math for editor transform operations (align/batch).
// Column-major 4x4, Euler XYZ in degrees to match the scene Transform schema.
export type Mat4 = number[]; // length 16, column-major
export interface Vec3 { x: number; y: number; z: number }
export interface TRS { position: Vec3; rotation: Vec3; scale: Vec3 }

export function identity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

export function compose(t: TRS): Mat4 {
  const rx = (t.rotation.x * Math.PI) / 180;
  const ry = (t.rotation.y * Math.PI) / 180;
  const rz = (t.rotation.z * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // R = Rz * Ry * Rx applied as XYZ euler (three.js default order 'XYZ'
  // composes as R = Rx then Ry then Rz extrinsic Z*Y*X).
  const m00 = cy * cz, m01 = -cy * sz, m02 = sy;
  const m10 = cx * sz + sx * sy * cz, m11 = cx * cz - sx * sy * sz, m12 = -sx * cy;
  const m20 = sx * sz - cx * sy * cz, m21 = sx * cz + cx * sy * sz, m22 = cx * cy;
  return [
    m00 * t.scale.x, m10 * t.scale.x, m20 * t.scale.x, 0,
    m01 * t.scale.y, m11 * t.scale.y, m21 * t.scale.y, 0,
    m02 * t.scale.z, m12 * t.scale.z, m22 * t.scale.z, 0,
    t.position.x, t.position.y, t.position.z, 1,
  ];
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      out[c * 4 + r] = s;
    }
  }
  return out;
}

export function invert(m: Mat4): Mat4 {
  // General 4x4 inverse via cofactors (column-major storage, m[col*4+row]).
  const at = (r: number, c: number) => m[c * 4 + r]!;
  const det3 = (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) =>
    a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  const cof = (r: number, c: number): number => {
    const rows = [0, 1, 2, 3].filter((x) => x !== r);
    const cols = [0, 1, 2, 3].filter((x) => x !== c);
    const v = det3(
      at(rows[0]!, cols[0]!), at(rows[0]!, cols[1]!), at(rows[0]!, cols[2]!),
      at(rows[1]!, cols[0]!), at(rows[1]!, cols[1]!), at(rows[1]!, cols[2]!),
      at(rows[2]!, cols[0]!), at(rows[2]!, cols[1]!), at(rows[2]!, cols[2]!),
    );
    return ((r + c) % 2 === 0 ? 1 : -1) * v;
  };
  let det = 0;
  for (let c = 0; c < 4; c++) det += at(0, c) * cof(0, c);
  if (!det) return identity();
  const out = new Array(16).fill(0) as number[];
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[c * 4 + r] = cof(c, r) / det;
  return out;
}

export function decompose(m: Mat4): TRS {
  const position = { x: m[12]!, y: m[13]!, z: m[14]! };
  const sx = Math.hypot(m[0]!, m[1]!, m[2]!);
  const sy = Math.hypot(m[4]!, m[5]!, m[6]!);
  const sz = Math.hypot(m[8]!, m[9]!, m[10]!);
  const r00 = m[0]! / sx, r10 = m[1]! / sx, r20 = m[2]! / sx;
  const r01 = m[4]! / sy, r11 = m[5]! / sy, r21 = m[6]! / sy;
  const r02 = m[8]! / sz, r12 = m[9]! / sz, r22 = m[10]! / sz;
  // XYZ euler from R = Z*Y*X (matches compose above)
  const y = Math.asin(Math.max(-1, Math.min(1, r02)));
  let x: number, z: number;
  if (Math.abs(r02) < 0.99999) {
    x = Math.atan2(-r12, r22);
    z = Math.atan2(-r01, r00);
  } else {
    x = Math.atan2(r21, r11);
    z = 0;
  }
  const rad2deg = 180 / Math.PI;
  return {
    position,
    rotation: { x: x * rad2deg, y: y * rad2deg, z: z * rad2deg },
    scale: { x: sx, y: sy, z: sz },
  };
}

export function worldMatrixOf(
  entityId: string,
  entities: Record<string, { parentId: string | null; components: Record<string, Record<string, unknown>> }>,
  localOf: (e: { components: Record<string, Record<string, unknown>> }) => TRS,
): Mat4 {
  const chain: TRS[] = [];
  let cur: string | null = entityId;
  const guard = new Set<string>();
  while (cur && entities[cur] && !guard.has(cur)) {
    guard.add(cur);
    chain.unshift(localOf(entities[cur]!));
    cur = entities[cur]!.parentId;
  }
  let m = identity();
  for (const t of chain) m = multiply(m, compose(t));
  return m;
}

export function snapValue(v: number, step: number): number {
  return step > 0 ? Math.round(v / step) * step : v;
}

/**
 * Shear measure of a 3x3 basis: max |dot| between normalized columns.
 * 0 = pure TRS (losslessly decomposable). Above SHEAR_EPSILON the matrix
 * contains shear (e.g. non-uniform scale under a rotated parent) which TRS
 * cannot represent; decompose() then drops the shear (documented policy:
 * rotation/scale are approximated, position exact; the editor surfaces a
 * warning instead of silently pretending losslessness).
 */
export const SHEAR_EPSILON = 0.01;
export function shearAmount(m: Mat4): number {
  const cols = [0, 1, 2].map((c) => {
    const x = m[c * 4]!, y = m[c * 4 + 1]!, z = m[c * 4 + 2]!;
    const len = Math.hypot(x, y, z) || 1;
    return [x / len, y / len, z / len] as const;
  });
  let worst = 0;
  for (const [a, b] of [[0, 1], [0, 2], [1, 2]] as const) {
    const d = Math.abs(cols[a]![0] * cols[b]![0] + cols[a]![1] * cols[b]![1] + cols[a]![2] * cols[b]![2]);
    if (d > worst) worst = d;
  }
  return worst;
}
export function hasShear(m: Mat4): boolean { return shearAmount(m) > SHEAR_EPSILON; }

export function applyToPoint(m: Mat4, p: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  return {
    x: m[0]! * p.x + m[4]! * p.y + m[8]! * p.z + m[12]!,
    y: m[1]! * p.x + m[5]! * p.y + m[9]! * p.z + m[13]!,
    z: m[2]! * p.x + m[6]! * p.y + m[10]! * p.z + m[14]!,
  };
}
