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
  // General 4x4 inverse via adjugate (TRS matrices are well-conditioned here).
  const a = m;
  const b00 = a[0]! * a[5]! - a[1]! * a[4]!;
  const b01 = a[0]! * a[6]! - a[2]! * a[4]!;
  const b02 = a[0]! * a[7]! - a[3]! * a[4]!;
  const b03 = a[1]! * a[6]! - a[2]! * a[5]!;
  const b04 = a[1]! * a[7]! - a[3]! * a[5]!;
  const b05 = a[2]! * a[7]! - a[3]! * a[6]!;
  const b06 = a[8]! * a[13]! - a[9]! * a[12]!;
  const b07 = a[8]! * a[14]! - a[10]! * a[12]!;
  const b08 = a[8]! * a[15]! - a[11]! * a[12]!;
  const b09 = a[9]! * a[14]! - a[10]! * a[13]!;
  const b10 = a[9]! * a[15]! - a[11]! * a[13]!;
  const b11 = a[10]! * a[15]! - a[11]! * a[14]!;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return identity();
  det = 1 / det;
  const out = new Array(16);
  out[0] = (a[5]! * b11 - a[6]! * b10 + a[7]! * b09) * det;
  out[1] = (a[2]! * b10 - a[1]! * b11 - a[3]! * b09) * det;
  out[2] = (a[13]! * b05 - a[14]! * b04 + a[15]! * b03) * det;
  out[3] = (a[10]! * b04 - a[9]! * b05 - a[11]! * b03) * det;
  out[4] = (a[6]! * b08 - a[4]! * b11 - a[7]! * b07) * det;
  out[5] = (a[0]! * b11 - a[2]! * b08 + a[3]! * b07) * det;
  out[6] = (a[14]! * b02 - a[12]! * b05 - a[15]! * b01) * det;
  out[7] = (a[8]! * b05 - a[10]! * b02 + a[11]! * b01) * det;
  out[8] = (a[4]! * b10 - a[5]! * b08 + a[7]! * b06) * det;
  out[9] = (a[1]! * b08 - a[0]! * b10 - a[3]! * b06) * det;
  out[10] = (a[12]! * b04 - a[13]! * b02 + a[15]! * b00) * det;
  out[11] = (a[9]! * b02 - a[8]! * b04 - a[11]! * b00) * det;
  out[12] = (a[7]! * b07 - a[6]! * b09 - a[5]! * b11) * det;
  out[13] = (a[3]! * b09 - a[2]! * b07 + a[1]! * b11) * det;
  out[14] = (a[15]! * b01 - a[14]! * b03 - a[13]! * b04) * det;
  out[15] = (a[11]! * b03 - a[10]! * b01 + a[9]! * b00) * det;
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
