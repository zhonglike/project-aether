// CPU skinning math (G3): bone-matrix computation and vertex skinning
// used to verify glTF skins numerically — the evidence path against
// the G3 hard failure "bone matrix error → reproducible deformation".
// The renderer uses Three.js GPU skinning for display; this module
// proves the same math produces the expected vertex positions, so a
// deformation defect is caught by numbers, not eyeballs alone.

export type Mat4 = Float32Array; // column-major 16

export interface JointPose {
  translation: [number, number, number];
  rotation: [number, number, number, number]; // quaternion xyzw
  scale?: [number, number, number];
}

export interface JointDefLike {
  name: string;
  parent: number; // -1 root
  translation: [number, number, number];
  rotation: [number, number, number, number];
  scale?: [number, number, number];
}

export function matFromTRS(t: [number, number, number], q: [number, number, number, number], s: [number, number, number] = [1, 1, 1]): Mat4 {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const m = new Float32Array(16);
  m[0] = (1 - (yy + zz)) * s[0]; m[1] = (xy + wz) * s[0]; m[2] = (xz - wy) * s[0]; m[3] = 0;
  m[4] = (xy - wz) * s[1]; m[5] = (1 - (xx + zz)) * s[1]; m[6] = (yz + wx) * s[1]; m[7] = 0;
  m[8] = (xz + wy) * s[2]; m[9] = (yz - wx) * s[2]; m[10] = (1 - (xx + yy)) * s[2]; m[11] = 0;
  m[12] = t[0]; m[13] = t[1]; m[14] = t[2]; m[15] = 1;
  return m;
}

export function matMul(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + row]! * b[col * 4 + k]!;
      out[col * 4 + row] = s;
    }
  }
  return out;
}

export function matInvert(m: Mat4): Mat4 {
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
  if (Math.abs(det) < 1e-20) throw new Error('singular matrix in inverse bind computation');
  det = 1 / det;
  const out = new Float32Array(16);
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
  out[12] = (a[5]! * b07 - a[4]! * b09 - a[6]! * b06) * det;
  out[13] = (a[0]! * b09 - a[1]! * b07 + a[2]! * b06) * det;
  out[14] = (a[13]! * b01 - a[12]! * b03 - a[14]! * b00) * det;
  out[15] = (a[8]! * b03 - a[9]! * b01 + a[10]! * b00) * det;
  return out;
}

/** World matrices for a joint hierarchy under an optional pose override. */
export function jointWorldMatrices(hierarchy: JointDefLike[], pose?: Map<number, JointPose>): Mat4[] {
  const world: Mat4[] = new Array(hierarchy.length);
  const resolve = (i: number, depth: number): Mat4 => {
    if (world[i]) return world[i]!;
    if (depth > hierarchy.length + 2) throw new Error('joint hierarchy cycle');
    const j = hierarchy[i]!;
    const p = pose?.get(i);
    const local = matFromTRS(p?.translation ?? j.translation, p?.rotation ?? j.rotation, p?.scale ?? j.scale ?? [1, 1, 1]);
    world[i] = j.parent >= 0 ? matMul(resolve(j.parent, depth + 1), local) : local;
    return world[i]!;
  };
  for (let i = 0; i < hierarchy.length; i++) resolve(i, 0);
  return world;
}

/** Inverse bind matrices (flat, 16 per joint) from the bind pose. */
export function inverseBindMatrices(hierarchy: JointDefLike[]): Float32Array {
  const world = jointWorldMatrices(hierarchy);
  const out = new Float32Array(hierarchy.length * 16);
  world.forEach((m, i) => out.set(matInvert(m), i * 16));
  return out;
}

/** Bone matrices = jointWorld × inverseBind, flat 16 per joint. */
export function computeBoneMatrices(hierarchy: JointDefLike[], ibm: Float32Array, pose?: Map<number, JointPose>): Float32Array {
  const world = jointWorldMatrices(hierarchy, pose);
  const out = new Float32Array(hierarchy.length * 16);
  world.forEach((m, i) => {
    const inv = ibm.subarray(i * 16, i * 16 + 16) as Mat4;
    out.set(matMul(m, inv), i * 16);
  });
  return out;
}

export function transformPoint(m: Mat4, p: [number, number, number]): [number, number, number] {
  const [x, y, z] = p;
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  ];
}

/** Skin one vertex: Σ wᵢ · (boneᵢ · p). */
export function skinVertex(
  p: [number, number, number],
  joints4: [number, number, number, number],
  weights4: [number, number, number, number],
  boneMatrices: Float32Array,
): [number, number, number] {
  let x = 0, y = 0, z = 0;
  for (let k = 0; k < 4; k++) {
    const w = weights4[k]!;
    if (w === 0) continue;
    const m = boneMatrices.subarray(joints4[k]! * 16, joints4[k]! * 16 + 16) as Mat4;
    const tp = transformPoint(m, p);
    x += tp[0] * w; y += tp[1] * w; z += tp[2] * w;
  }
  return [x, y, z];
}

/** Skin a whole position buffer. Returns new positions. */
export function skinPositions(
  positions: Float32Array,
  joints: Uint16Array,
  weights: Float32Array,
  boneMatrices: Float32Array,
): Float32Array {
  const n = positions.length / 3;
  const out = new Float32Array(positions.length);
  for (let v = 0; v < n; v++) {
    const p = skinVertex(
      [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!],
      [joints[v * 4]!, joints[v * 4 + 1]!, joints[v * 4 + 2]!, joints[v * 4 + 3]!],
      [weights[v * 4]!, weights[v * 4 + 1]!, weights[v * 4 + 2]!, weights[v * 4 + 3]!],
      boneMatrices,
    );
    out[v * 3] = p[0]; out[v * 3 + 1] = p[1]; out[v * 3 + 2] = p[2];
  }
  return out;
}

export function quatFromAxisAngle(axis: [number, number, number], angle: number): [number, number, number, number] {
  const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const s = Math.sin(angle / 2);
  return [axis[0] / len * s, axis[1] / len * s, axis[2] / len * s, Math.cos(angle / 2)];
}

export function quatMul(a: [number, number, number, number], b: [number, number, number, number]): [number, number, number, number] {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}
