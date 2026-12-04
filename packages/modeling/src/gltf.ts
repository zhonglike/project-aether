// M36 GLB/glTF round-trip + skeleton/animation (review #13).
//
// Writer: deterministic GLB (single buffer, embedded textures, PBR
// metallic-roughness, skins, animations). Aether-specific data that glTF
// has no slot for (solids, group names, material uvMode, texture source)
// travels in extras — explicit, not hidden.
// Reader: parses GLB back to MeshData (also handles foreign GLBs: no
// extras -> one solid per primitive; missing normals/UVs preserved as
// missing so the quality suite can report them).
//
// Skeleton scope (honest boundary): joint hierarchy + weight validation +
// CPU skinning + procedural keyframe clips (swing/spin/bob/wave). No
// auto-rigging of arbitrary meshes, no facial animation, no retargeting —
// those stay PARTIALLY VERIFIED.
import type { AnimationClip, JointDef, MaterialSlot, MeshData, SkinData, TextureImage } from './mesh.js';
import { qualityGate, type QualityGateOptions, type QualityReport } from './quality.js';

// ---- GLB writing ---------------------------------------------------------------

interface GltfJson {
  asset: { version: string; generator: string };
  scene: number;
  scenes: { nodes: number[] }[];
  nodes: Record<string, unknown>[];
  meshes: { name: string; primitives: Record<string, unknown>[]; extras?: unknown }[];
  materials: Record<string, unknown>[];
  textures?: { source: number }[];
  images?: { bufferView: number; mimeType: string; name: string }[];
  bufferViews: { buffer: number; byteOffset: number; byteLength: number; target?: number }[];
  accessors: Record<string, unknown>[];
  buffers: { byteLength: number }[];
  skins?: { joints: number[]; inverseBindMatrices: number; skeleton: number }[];
  animations?: Record<string, unknown>[];
}

function sniffMime(bytes: Uint8Array): string {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57) return 'image/webp';
  return 'application/octet-stream';
}

export function imageSize(bytes: Uint8Array): { width: number; height: number } {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57) {
    // WebP: VP8X / VP8L / VP8
    const tag = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (tag === 'VP8X') {
      const w = bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16);
      const h = bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16);
      return { width: w + 1, height: h + 1 };
    }
    if (tag === 'VP8L') {
      const b0 = bytes[21]!, b1 = bytes[22]!, b2 = bytes[23]!, b3 = bytes[24]!;
      const w = ((b1 & 0x3f) << 8 | b0) + 1;
      const h = ((b3 & 0x0f) << 10 | b2 << 2 | (b1 & 0xc0) >> 6) + 1;
      return { width: w, height: h };
    }
    if (tag === 'VP8 ') {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff };
    }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    // JPEG: scan for SOF0/SOF2
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const marker = bytes[i + 1]!;
      const len = (bytes[i + 2]! << 8) | bytes[i + 3]!;
      if (marker === 0xc0 || marker === 0xc2) {
        return { height: (bytes[i + 5]! << 8) | bytes[i + 6]!, width: (bytes[i + 7]! << 8) | bytes[i + 8]! };
      }
      i += 2 + len;
    }
  }
  return { width: 0, height: 0 };
}

class BufferBuilder {
  chunks: Buffer[] = [];
  length = 0;
  add(data: Uint8Array): { byteOffset: number; byteLength: number } {
    const pad = (4 - (this.length % 4)) % 4;
    if (pad > 0) { this.chunks.push(Buffer.alloc(pad)); this.length += pad; }
    const byteOffset = this.length;
    this.chunks.push(Buffer.from(data));
    this.length += data.byteLength;
    return { byteOffset, byteLength: data.byteLength };
  }
  build(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

export function writeGlb(mesh: MeshData): Uint8Array {
  const buf = new BufferBuilder();
  const bufferViews: GltfJson['bufferViews'] = [];
  const accessors: Record<string, unknown>[] = [];
  const addView = (data: Uint8Array, target?: number): number => {
    const { byteOffset, byteLength } = buf.add(data);
    bufferViews.push({ buffer: 0, byteOffset, byteLength, ...(target ? { target } : {}) });
    return bufferViews.length - 1;
  };
  const addAccessor = (view: number, componentType: number, count: number, type: string, min?: number[], max?: number[]): number => {
    accessors.push({ bufferView: view, byteOffset: 0, componentType, count, type, ...(min ? { min } : {}), ...(max ? { max } : {}) });
    return accessors.length - 1;
  };
  const f32 = (arr: Float32Array) => new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);

  // Textures first (stable order).
  const texIndex = new Map<string, number>();
  const images: NonNullable<GltfJson['images']> = [];
  const textures: NonNullable<GltfJson['textures']> = [];
  for (const tex of mesh.textures) {
    const view = addView(tex.bytes);
    images.push({ bufferView: view, mimeType: sniffMime(tex.bytes), name: tex.id });
    textures.push({ source: images.length - 1 });
    texIndex.set(tex.id, textures.length - 1);
  }
  const texRef = (id?: string) => (id && texIndex.has(id) ? { index: texIndex.get(id)! } : undefined);

  const materials = mesh.materials.map((m) => ({
    name: m.name,
    pbrMetallicRoughness: {
      baseColorFactor: m.baseColor,
      metallicFactor: m.metallic,
      roughnessFactor: m.roughness,
      ...(texRef(m.textures?.baseColor) ? { baseColorTexture: texRef(m.textures?.baseColor) } : {}),
      ...(texRef(m.textures?.roughnessMetallic) ? { metallicRoughnessTexture: texRef(m.textures?.roughnessMetallic) } : {}),
    },
    ...(m.emissive ? { emissiveFactor: m.emissive } : {}),
    ...(texRef(m.textures?.normal) ? { normalTexture: texRef(m.textures?.normal) } : {}),
    ...(texRef(m.textures?.occlusion) ? { occlusionTexture: texRef(m.textures?.occlusion) } : {}),
    ...(mesh.declaredOpen || m.doubleSided ? { doubleSided: true } : {}),
    ...(m.alphaMode === 'blend' ? { alphaMode: 'BLEND' } : m.alphaMode === 'mask' ? { alphaMode: 'MASK' } : {}),
    extras: {
      aetherUvMode: m.uvMode ?? 'tiling',
      aetherUvIntent: m.uvIntent ?? 'unique',
      aetherDoubleSided: m.doubleSided ?? false,
      ...(m.decorative ? { aetherDecorative: true } : {}),
    },
  }));

  // Shared vertex attributes.
  let minP = [Infinity, Infinity, Infinity], maxP = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = mesh.positions[i + k]!;
      if (v < minP[k]!) minP[k] = v;
      if (v > maxP[k]!) maxP[k] = v;
    }
  }
  const posAcc = addAccessor(addView(f32(mesh.positions), 34962), 5126, mesh.positions.length / 3, 'VEC3', minP, maxP);
  const normAcc = mesh.normals ? addAccessor(addView(f32(mesh.normals), 34962), 5126, mesh.normals.length / 3, 'VEC3') : undefined;
  const uvAcc = mesh.uvs ? addAccessor(addView(f32(mesh.uvs), 34962), 5126, mesh.uvs.length / 2, 'VEC2') : undefined;
  let jointsAcc: number | undefined, weightsAcc: number | undefined;
  if (mesh.skin) {
    const j8 = new Uint8Array(mesh.skin.joints.length);
    for (let i = 0; i < mesh.skin.joints.length; i++) j8[i] = Math.min(255, mesh.skin.joints[i]!);
    jointsAcc = addAccessor(addView(j8, 34962), 5121, mesh.skin.joints.length / 4, 'VEC4');
    weightsAcc = addAccessor(addView(f32(mesh.skin.weights), 34962), 5126, mesh.skin.weights.length / 4, 'VEC4');
  }

  const primitives = mesh.groups.map((g) => {
    const idx = mesh.indices.subarray(g.triangleStart * 3, (g.triangleStart + g.triangleCount) * 3);
    const idxAcc = addAccessor(addView(new Uint8Array(idx.buffer, idx.byteOffset, idx.byteLength), 34963), 5125, idx.length, 'SCALAR');
    return {
      attributes: {
        POSITION: posAcc,
        ...(normAcc !== undefined ? { NORMAL: normAcc } : {}),
        ...(uvAcc !== undefined ? { TEXCOORD_0: uvAcc } : {}),
        ...(jointsAcc !== undefined ? { JOINTS_0: jointsAcc } : {}),
        ...(weightsAcc !== undefined ? { WEIGHTS_0: weightsAcc } : {}),
      },
      indices: idxAcc,
      material: g.materialIndex,
      mode: 4,
    };
  });

  const nodes: Record<string, unknown>[] = [{ name: mesh.name, mesh: 0 }];
  const skins: NonNullable<GltfJson['skins']> = [];
  const jointNodeIndex: number[] = [];
  if (mesh.skin && mesh.skin.hierarchy.length > 0) {
    const ibms = inverseBindMatrices(mesh.skin.hierarchy);
    const ibmAcc = addAccessor(addView(f32(ibms)), 5126, mesh.skin.hierarchy.length, 'MAT4');
    const nodeOfJoint = mesh.skin.hierarchy.map((j) => {
      const idx = nodes.length;
      nodes.push({
        name: j.name,
        translation: j.translation,
        rotation: j.rotation,
        ...(j.scale ? { scale: j.scale } : {}),
      });
      return idx;
    });
    mesh.skin.hierarchy.forEach((j, i) => {
      if (j.parent >= 0) {
        const parentNode = nodes[nodeOfJoint[j.parent]!]!;
        const children = (parentNode.children as number[] | undefined) ?? [];
        children.push(nodeOfJoint[i]!);
        parentNode.children = children;
      }
    });
    const rootJoint = mesh.skin.hierarchy.findIndex((j) => j.parent < 0);
    skins.push({ joints: nodeOfJoint, inverseBindMatrices: ibmAcc, skeleton: nodeOfJoint[rootJoint < 0 ? 0 : rootJoint]! });
    nodes[0]!.skin = 0;
    jointNodeIndex.push(...nodeOfJoint);
  }

  const animations: Record<string, unknown>[] = [];
  for (const clip of mesh.animations ?? []) {
    const samplers: Record<string, unknown>[] = [];
    const channels: Record<string, unknown>[] = [];
    for (const ch of clip.channels) {
      const timesAcc = addAccessor(addView(f32(new Float32Array(ch.times))), 5126, ch.times.length, 'SCALAR', [Math.min(...ch.times)], [Math.max(...ch.times)]);
      const compCount = ch.path === 'rotation' ? 4 : 3;
      const valuesAcc = addAccessor(addView(f32(new Float32Array(ch.values))), 5126, ch.values.length / compCount, compCount === 4 ? 'VEC4' : 'VEC3');
      samplers.push({ input: timesAcc, output: valuesAcc, interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: jointNodeIndex[ch.joint]!, path: ch.path } });
    }
    animations.push({ name: clip.name, samplers, channels });
  }

  const json: GltfJson = {
    asset: { version: '2.0', generator: 'Project Aether M36' },
    scene: 0,
    scenes: [{ nodes: [0, ...(mesh.skin && mesh.skin.hierarchy.length > 0 ? [jointNodeIndex[mesh.skin.hierarchy.findIndex((j) => j.parent < 0)]!] : [])] }],
    nodes,
    meshes: [{
      name: mesh.name,
      primitives,
      extras: {
        aether: {
          solids: mesh.solids ?? [],
          groupNames: mesh.groups.map((g) => g.name),
          groupUvIntents: mesh.groups.map((g) => g.uvIntent ?? null),
          declaredOpen: mesh.declaredOpen ?? false,
          textureSources: mesh.textures.map((t) => t.source),
        },
      },
    }],
    materials,
    ...(textures.length > 0 ? { textures, images } : {}),
    bufferViews,
    accessors,
    buffers: [{ byteLength: buf.length }],
    ...(skins.length > 0 ? { skins } : {}),
    ...(animations.length > 0 ? { animations } : {}),
  };
  const bin = buf.build();
  const jsonBytes = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (bin.length % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.length + binPad;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonBytes.length + jsonPad, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.copy(out, 20);
  for (let i = 0; i < jsonPad; i++) out[20 + jsonBytes.length + i] = 0x20;
  const binStart = 20 + jsonBytes.length + jsonPad;
  out.writeUInt32LE(bin.length + binPad, binStart);
  out.writeUInt32LE(0x004e4942, binStart + 4);
  bin.copy(out, binStart + 8);
  return new Uint8Array(out);
}

// ---- GLB reading -----------------------------------------------------------------

export interface GlbReadResult {
  mesh: MeshData;
  warnings: string[];
}

type Mat4Like = Float32Array;

function matIdentity(): Mat4Like {
  const m = new Float32Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  return m;
}

function matDeterminant3(m: Mat4Like): number {
  return m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!)
    - m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!)
    + m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!);
}

function matInverseAffine(m: Mat4Like): Mat4Like {
  const det = matDeterminant3(m);
  if (Math.abs(det) < 1e-15) throw new Error('singular node transform');
  const invDet = 1 / det;
  const out = matIdentity();
  // Inverse of the 3x3 part (column-major storage).
  out[0] = (m[5]! * m[10]! - m[9]! * m[6]!) * invDet;
  out[4] = (m[8]! * m[6]! - m[4]! * m[10]!) * invDet;
  out[8] = (m[4]! * m[9]! - m[8]! * m[5]!) * invDet;
  out[1] = (m[9]! * m[2]! - m[1]! * m[10]!) * invDet;
  out[5] = (m[0]! * m[10]! - m[8]! * m[2]!) * invDet;
  out[9] = (m[8]! * m[1]! - m[0]! * m[9]!) * invDet;
  out[2] = (m[1]! * m[6]! - m[5]! * m[2]!) * invDet;
  out[6] = (m[4]! * m[2]! - m[0]! * m[6]!) * invDet;
  out[10] = (m[0]! * m[5]! - m[4]! * m[1]!) * invDet;
  out[12] = -(out[0]! * m[12]! + out[4]! * m[13]! + out[8]! * m[14]!);
  out[13] = -(out[1]! * m[12]! + out[5]! * m[13]! + out[9]! * m[14]!);
  out[14] = -(out[2]! * m[12]! + out[6]! * m[13]! + out[10]! * m[14]!);
  return out;
}

function transformPoint(m: Mat4Like, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  ];
}

function isIdentity3x3(m: Mat4Like): boolean {
  return m[0] === 1 && m[5] === 1 && m[10] === 1
    && m[1] === 0 && m[2] === 0 && m[4] === 0 && m[6] === 0 && m[8] === 0 && m[9] === 0;
}

function transformNormal(m: Mat4Like, x: number, y: number, z: number): [number, number, number] {
  const inv = matInverseAffine(m);
  // Normal matrix = inverse-transpose; with column-major inverse, apply rows.
  const nx = inv[0]! * x + inv[1]! * y + inv[2]! * z;
  const ny = inv[4]! * x + inv[5]! * y + inv[6]! * z;
  const nz = inv[8]! * x + inv[9]! * y + inv[10]! * z;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}

function decomposeMat(m: Mat4Like): { translation: [number, number, number]; rotation: [number, number, number, number]; scale: [number, number, number]; shear: boolean } {
  const translation: [number, number, number] = [m[12]!, m[13]!, m[14]!];
  const c0: [number, number, number] = [m[0]!, m[1]!, m[2]!];
  const c1: [number, number, number] = [m[4]!, m[5]!, m[6]!];
  const c2: [number, number, number] = [m[8]!, m[9]!, m[10]!];
  const sx = Math.hypot(...c0), sy = Math.hypot(...c1), sz = Math.hypot(...c2);
  const det = matDeterminant3(m);
  const scale: [number, number, number] = [det < 0 ? -sx : sx, sy, sz];
  const r0: [number, number, number] = [c0[0] / scale[0], c0[1] / scale[0], c0[2] / scale[0]];
  const r1: [number, number, number] = [c1[0] / scale[1], c1[1] / scale[1], c1[2] / scale[1]];
  const r2: [number, number, number] = [c2[0] / scale[2], c2[1] / scale[2], c2[2] / scale[2]];
  const dot = (a: [number, number, number], b: [number, number, number]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const shear = Math.abs(dot(r0, r1)) > 1e-3 || Math.abs(dot(r0, r2)) > 1e-3 || Math.abs(dot(r1, r2)) > 1e-3;
  // Rotation matrix rows from basis columns.
  const m00 = r0[0], m10 = r0[1], m20 = r0[2];
  const m01 = r1[0], m11 = r1[1], m21 = r1[2];
  const m02 = r2[0], m12 = r2[1], m22 = r2[2];
  const trace = m00 + m11 + m22;
  let q: [number, number, number, number];
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  const l = Math.hypot(...q) || 1;
  return { translation, rotation: [q[0] / l, q[1] / l, q[2] / l, q[3] / l], scale, shear };
}

function decodeDataUri(uri: string): Uint8Array {
  const comma = uri.indexOf(',');
  if (comma < 0) throw new Error('malformed data URI');
  const meta = uri.slice(0, comma);
  const data = uri.slice(comma + 1);
  if (meta.endsWith(';base64')) {
    const binary = typeof atob === 'function' ? atob(data) : Buffer.from(data, 'base64').toString('binary');
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }
  return new TextEncoder().encode(decodeURIComponent(data));
}

function parseGltfCore(json: GltfJson & Record<string, any>, buffers: Uint8Array[], dependencies: Map<string, Uint8Array>): GlbReadResult {
  const warnings: string[] = [];
  const readAccessor = (accIdx: number): { data: Float32Array | Uint32Array; count: number; compCount: number } => {
    const acc = json.accessors[accIdx] as any;
    if (acc.sparse) throw new Error(`unsupported: sparse accessor ${accIdx}`);
    const view = json.bufferViews[acc.bufferView] as any;
    const bin = buffers[view.buffer ?? 0];
    if (!bin) throw new Error(`missing glTF buffer ${view.buffer ?? 0}`);
    const compCount = acc.type === 'SCALAR' ? 1 : acc.type === 'VEC2' ? 2 : acc.type === 'VEC3' ? 3 : acc.type === 'VEC4' ? 4 : 16;
    const compSize = acc.componentType === 5126 || acc.componentType === 5125 ? 4 : acc.componentType === 5123 || acc.componentType === 5122 ? 2 : 1;
    const stride = view.byteStride ?? compCount * compSize;
    const base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const isFloat = acc.componentType === 5126;
    const out = isFloat ? new Float32Array(acc.count * compCount) : new Uint32Array(acc.count * compCount);
    const bdv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    for (let i = 0; i < acc.count; i++) {
      for (let c = 0; c < compCount; c++) {
        const off = base + i * stride + c * compSize;
        let v: number;
        switch (acc.componentType) {
          case 5126: v = bdv.getFloat32(off, true); break;
          case 5125: v = bdv.getUint32(off, true); break;
          case 5123: v = bdv.getUint16(off, true); break;
          case 5121: v = bdv.getUint8(off); break;
          case 5122: v = bdv.getInt16(off, true); break;
          case 5120: v = bdv.getInt8(off); break;
          default: throw new Error(`unsupported accessor componentType ${acc.componentType}`);
        }
        if (acc.normalized) {
          const max = acc.componentType === 5121 ? 255 : acc.componentType === 5123 ? 65535 : 1;
          v = v / max;
        }
        (out as any)[i * compCount + c] = v;
      }
    }
    return { data: out, count: acc.count, compCount };
  };

  const meshExtrasOf = (meshIdx: number) => ((json.meshes?.[meshIdx]?.extras as any)?.aether ?? undefined) as {
    solids?: MeshData['solids']; groupNames?: string[]; groupUvIntents?: (string | null)[]; declaredOpen?: boolean; textureSources?: string[];
  } | undefined;
  const firstExtras = meshExtrasOf(0);

  const textures: TextureImage[] = [];
  const texIdByIndex: string[] = [];
  (json.images ?? []).forEach((img: any, i: number) => {
    let imgBytes: Uint8Array;
    if (img.bufferView !== undefined) {
      const view = json.bufferViews[img.bufferView] as any;
      const bin = buffers[view.buffer ?? 0];
      if (!bin) throw new Error(`missing glTF buffer for image ${i}`);
      imgBytes = new Uint8Array(bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength));
    } else if (typeof img.uri === 'string' && img.uri.startsWith('data:')) {
      imgBytes = decodeDataUri(img.uri);
    } else if (typeof img.uri === 'string') {
      const dep = dependencies.get(img.uri) ?? dependencies.get(decodeURIComponent(img.uri));
      if (!dep) throw new Error(`external glTF image dependency missing: ${img.uri}`);
      imgBytes = new Uint8Array(dep);
    } else {
      throw new Error(`glTF image ${i} has neither bufferView nor uri`);
    }
    const size = imageSize(imgBytes);
    const id = img.name ?? `image-${i}`;
    textures.push({ id, bytes: imgBytes, width: size.width, height: size.height, source: firstExtras?.textureSources?.[i] ?? 'glb-import' });
    texIdByIndex.push(id);
  });
  const texId = (ref: any): string | undefined => {
    if (!ref || typeof ref.index !== 'number') return undefined;
    const tex = (json.textures ?? [])[ref.index] as any;
    return tex ? texIdByIndex[tex.source] : undefined;
  };

  const materials: MaterialSlot[] = (json.materials ?? []).map((m: any, i: number) => {
    const pbr = m.pbrMetallicRoughness ?? {};
    const slots: MaterialSlot['textures'] = {};
    const bc = texId(pbr.baseColorTexture); if (bc) slots.baseColor = bc;
    const mr = texId(pbr.metallicRoughnessTexture); if (mr) slots.roughnessMetallic = mr;
    const nm = texId(m.normalTexture); if (nm) slots.normal = nm;
    const oc = texId(m.occlusionTexture); if (oc) slots.occlusion = oc;
    return {
      name: m.name ?? `material-${i}`,
      baseColor: (pbr.baseColorFactor ?? [1, 1, 1, 1]) as [number, number, number, number],
      metallic: pbr.metallicFactor ?? 1,
      roughness: pbr.roughnessFactor ?? 1,
      ...(m.emissiveFactor ? { emissive: m.emissiveFactor as [number, number, number] } : {}),
      ...(Object.keys(slots).length > 0 ? { textures: slots } : {}),
      uvMode: (m.extras?.aetherUvMode as 'atlas' | 'tiling' | undefined) ?? 'tiling',
      uvIntent: (m.extras?.aetherUvIntent as MaterialSlot['uvIntent'] | undefined) ?? 'unique',
      alphaMode: m.alphaMode === 'BLEND' ? 'blend' : m.alphaMode === 'MASK' ? 'mask' : 'opaque',
      ...((m.extras?.aetherDoubleSided ?? m.doubleSided) ? { doubleSided: true } : {}),
      ...(m.extras?.aetherDecorative ? { decorative: true } : {}),
    };
  });
  if (materials.length === 0) materials.push({ name: 'default', baseColor: [1, 1, 1, 1], metallic: 0, roughness: 1 });

  const nodes = (json.nodes ?? []) as any[];
  const parentOf = new Map<number, number>();
  nodes.forEach((n: any, ni: number) => {
    for (const child of n.children ?? []) parentOf.set(child as number, ni);
  });
  const localMatrix = (node: any): Mat4Like => {
    if (Array.isArray(node.matrix) && node.matrix.length === 16) return new Float32Array(node.matrix);
    return matFromTRS(
      (node.translation ?? [0, 0, 0]) as [number, number, number],
      (node.rotation ?? [0, 0, 0, 1]) as [number, number, number, number],
      (node.scale ?? [1, 1, 1]) as [number, number, number],
    );
  };
  const worldOf = new Map<number, Mat4Like>();
  const computeWorld = (nodeIdx: number, visiting: Set<number>): Mat4Like => {
    const cached = worldOf.get(nodeIdx);
    if (cached) return cached;
    if (visiting.has(nodeIdx)) throw new Error(`glTF node hierarchy cycle at node ${nodeIdx}`);
    visiting.add(nodeIdx);
    const node = nodes[nodeIdx];
    if (!node) throw new Error(`glTF node ${nodeIdx} missing`);
    const parent = parentOf.get(nodeIdx);
    const world = parent === undefined ? localMatrix(node) : matMul(computeWorld(parent, visiting), localMatrix(node));
    visiting.delete(nodeIdx);
    worldOf.set(nodeIdx, world);
    return world;
  };
  const scene = (json.scenes ?? [])[json.scene ?? 0] as any;
  const roots: number[] = Array.isArray(scene?.nodes) && scene.nodes.length > 0
    ? scene.nodes as number[]
    : nodes.map((_: any, i: number) => i).filter((i: number) => !parentOf.has(i));

  interface MeshInstance { nodeIdx: number; meshIdx: number; world: Mat4Like; skinIdx?: number }
  const instances: MeshInstance[] = [];
  const visit = (nodeIdx: number) => {
    const node = nodes[nodeIdx];
    if (!node) throw new Error(`glTF node ${nodeIdx} missing`);
    const world = computeWorld(nodeIdx, new Set());
    if (typeof node.mesh === 'number') {
      instances.push({ nodeIdx, meshIdx: node.mesh, world, ...(typeof node.skin === 'number' ? { skinIdx: node.skin } : {}) });
    }
    for (const child of node.children ?? []) visit(child as number);
  };
  if (nodes.length === 0) {
    (json.meshes ?? []).forEach((_: any, meshIdx: number) => instances.push({ nodeIdx: -1, meshIdx, world: matIdentity() }));
  } else {
    for (const root of roots) visit(root);
  }
  if (instances.length === 0) throw new Error('glTF scene contains no mesh instances');

  const skins = (json.skins ?? []) as any[];
  const skinJointOffset: number[] = [];
  const nodeToJoint = new Map<number, number>();
  const hierarchy: JointDef[] = [];
  const animationUnsupportedJoints = new Set<number>();
  skins.forEach((skinDef: any, skinIdx: number) => {
    skinJointOffset[skinIdx] = hierarchy.length;
    const jointNodes = (skinDef.joints ?? []) as number[];
    const jointSet = new Set(jointNodes);
    jointNodes.forEach((nodeIdx, ji) => {
      const combined = hierarchy.length;
      nodeToJoint.set(nodeIdx, combined);
      const node = nodes[nodeIdx] ?? {};
      let ancestor = parentOf.get(nodeIdx);
      let parentJointNode: number | undefined;
      let intermediate = false;
      while (ancestor !== undefined) {
        if (jointSet.has(ancestor)) { parentJointNode = ancestor; break; }
        intermediate = true;
        ancestor = parentOf.get(ancestor);
      }
      const parent = parentJointNode === undefined ? -1 : skinJointOffset[skinIdx]! + jointNodes.indexOf(parentJointNode);
      if (!intermediate && parentJointNode === parentOf.get(nodeIdx)) {
        hierarchy.push({
          name: node.name ?? `joint-${ji}`,
          parent,
          translation: (node.translation ?? [0, 0, 0]) as [number, number, number],
          rotation: (node.rotation ?? [0, 0, 0, 1]) as [number, number, number, number],
          ...(node.scale ? { scale: node.scale as [number, number, number] } : {}),
        });
      } else if (!intermediate && parentJointNode === undefined && parentOf.get(nodeIdx) === undefined && !node.matrix) {
        hierarchy.push({
          name: node.name ?? `joint-${ji}`,
          parent: -1,
          translation: (node.translation ?? [0, 0, 0]) as [number, number, number],
          rotation: (node.rotation ?? [0, 0, 0, 1]) as [number, number, number, number],
          ...(node.scale ? { scale: node.scale as [number, number, number] } : {}),
        });
      } else {
        const jointWorld = computeWorld(nodeIdx, new Set());
        const local = parentJointNode === undefined
          ? jointWorld
          : matMul(matInverseAffine(computeWorld(parentJointNode, new Set())), jointWorld);
        const dec = decomposeMat(local);
        if (dec.shear) warnings.push(`unsupported: skin joint ${node.name ?? ji} transform has shear; TRS approximation recorded`);
        animationUnsupportedJoints.add(combined);
        hierarchy.push({ name: node.name ?? `joint-${ji}`, parent, translation: dec.translation, rotation: dec.rotation, scale: dec.scale });
      }
    });
  });

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const groups: MeshData['groups'] = [];
  const solids: NonNullable<MeshData['solids']> = [];
  const jointIdx: number[] = [];
  const weights: number[] = [];
  let hasNormals = true, hasUvs = true, hasSkin = false, mixedSkin = false;
  const singleInstance = instances.length === 1;

  for (const inst of instances) {
    const meshDef = (json.meshes ?? [])[inst.meshIdx] as any;
    if (!meshDef) throw new Error(`glTF mesh ${inst.meshIdx} missing`);
    const extras = meshExtrasOf(inst.meshIdx);
    const nodeName = inst.nodeIdx >= 0 ? (nodes[inst.nodeIdx]?.name ?? `node-${inst.nodeIdx}`) : 'root';
    const meshName = meshDef.name ?? `mesh-${inst.meshIdx}`;
    const skinned = inst.skinIdx !== undefined;
    const flipWinding = !skinned && matDeterminant3(inst.world) < 0;
    const blockByPosAccessor = new Map<number, number>();
    ((meshDef.primitives ?? []) as any[]).forEach((prim: any, pi: number) => {
      if (prim.targets) warnings.push(`unsupported: morph targets on ${meshName} primitive ${pi} are not imported`);
      const mode = prim.mode ?? 4;
      if (mode !== 4 && mode !== 5 && mode !== 6) {
        warnings.push(`unsupported: primitive mode ${mode} on ${meshName} primitive ${pi} skipped`);
        return;
      }
      const posAccIdx = prim.attributes.POSITION as number;
      let vOff = blockByPosAccessor.get(posAccIdx);
      const pos = readAccessor(posAccIdx);
      if (vOff === undefined) {
        vOff = positions.length / 3;
        blockByPosAccessor.set(posAccIdx, vOff);
        const rawPos = pos.data as Float32Array;
        for (let i = 0; i < pos.count; i++) {
          const x = rawPos[i * 3]!, y = rawPos[i * 3 + 1]!, z = rawPos[i * 3 + 2]!;
          if (skinned) positions.push(x, y, z);
          else {
            const [tx, ty, tz] = transformPoint(inst.world, x, y, z);
            positions.push(tx, ty, tz);
          }
        }
        if (prim.attributes.NORMAL !== undefined) {
          const rawN = readAccessor(prim.attributes.NORMAL).data as Float32Array;
          if (skinned || isIdentity3x3(inst.world)) {
            normals.push(...rawN);
          } else {
            for (let i = 0; i < pos.count; i++) {
              const [nx, ny, nz] = transformNormal(inst.world, rawN[i * 3]!, rawN[i * 3 + 1]!, rawN[i * 3 + 2]!);
              normals.push(nx, ny, nz);
            }
          }
        } else hasNormals = false;
        if (prim.attributes.TEXCOORD_0 !== undefined) uvs.push(...(readAccessor(prim.attributes.TEXCOORD_0).data as Float32Array));
        else hasUvs = false;
        if (prim.attributes.JOINTS_0 !== undefined && prim.attributes.WEIGHTS_0 !== undefined) {
          if (!skinned) {
            warnings.push(`unsupported: primitive ${pi} of ${meshName} has skin attributes but its node has no skin`);
            mixedSkin = true;
          } else {
            hasSkin = true;
            const offset = skinJointOffset[inst.skinIdx!] ?? 0;
            const rawJ = readAccessor(prim.attributes.JOINTS_0).data as Uint32Array;
            for (const j of rawJ) jointIdx.push(j + offset);
            weights.push(...(readAccessor(prim.attributes.WEIGHTS_0).data as Float32Array));
          }
        } else if (skinned) {
          mixedSkin = true;
        }
      }
      const rawIndices: number[] = prim.indices !== undefined
        ? [...(readAccessor(prim.indices).data as Uint32Array)]
        : Array.from({ length: pos.count }, (_, i) => i);
      const triStart = indices.length / 3;
      const pushTri = (a: number, b: number, c: number) => {
        if (flipWinding) indices.push(a + vOff, c + vOff, b + vOff);
        else indices.push(a + vOff, b + vOff, c + vOff);
      };
      if (mode === 4) {
        for (let i = 0; i + 2 < rawIndices.length; i += 3) pushTri(rawIndices[i]!, rawIndices[i + 1]!, rawIndices[i + 2]!);
      } else if (mode === 5) {
        for (let i = 0; i + 2 < rawIndices.length; i++) {
          if (i % 2 === 0) pushTri(rawIndices[i]!, rawIndices[i + 1]!, rawIndices[i + 2]!);
          else pushTri(rawIndices[i + 1]!, rawIndices[i]!, rawIndices[i + 2]!);
        }
      } else {
        for (let i = 1; i + 1 < rawIndices.length; i++) pushTri(rawIndices[0]!, rawIndices[i]!, rawIndices[i + 1]!);
      }
      const triCount = indices.length / 3 - triStart;
      if (triCount <= 0) return;
      const groupName = singleInstance && extras?.groupNames?.[pi]
        ? extras.groupNames[pi]!
        : singleInstance ? `primitive-${pi}` : `${nodeName}:${meshName}:primitive-${pi}`;
      const groupIntent = extras?.groupUvIntents?.[pi] as MeshData['groups'][number]['uvIntent'] | undefined;
      groups.push({
        name: groupName,
        materialIndex: prim.material ?? 0,
        triangleStart: triStart,
        triangleCount: triCount,
        ...(groupIntent ? { uvIntent: groupIntent } : {}),
      });
      solids.push({
        name: singleInstance ? `primitive-${pi}` : `${nodeName}:${meshName}:primitive-${pi}`,
        triangleStart: triStart,
        triangleCount: triCount,
      });
    });
  }
  if (mixedSkin) warnings.push('unsupported: mixed skinned and unskinned primitives; skin data dropped');

  let skin: SkinData | undefined;
  if (hasSkin && !mixedSkin && hierarchy.length > 0 && jointIdx.length === (positions.length / 3) * 4) {
    skin = { hierarchy, joints: new Uint16Array(jointIdx), weights: new Float32Array(weights) };
  }

  const animations: AnimationClip[] = [];
  for (const anim of (json.animations ?? []) as any[]) {
    const channels: AnimationClip['channels'] = [];
    let duration = 0;
    for (const ch of anim.channels ?? []) {
      const sampler = anim.samplers[ch.sampler];
      const times = [...(readAccessor(sampler.input).data as Float32Array)];
      const values = [...(readAccessor(sampler.output).data as Float32Array)];
      const nodeIdx = ch.target.node as number;
      const joint = nodeToJoint.get(nodeIdx) ?? -1;
      if (joint < 0) { warnings.push(`animation channel targets non-joint node ${nodeIdx}; skipped`); continue; }
      if (animationUnsupportedJoints.has(joint)) { warnings.push(`unsupported: animation channel for joint node ${nodeIdx} crosses intermediate transforms; skipped`); continue; }
      duration = Math.max(duration, times[times.length - 1] ?? 0);
      channels.push({ joint, path: ch.target.path, times, values });
    }
    animations.push({ name: anim.name ?? 'clip', duration, channels });
  }

  const mesh: MeshData = {
    name: singleInstance ? ((json.meshes?.[instances[0]!.meshIdx]?.name as string | undefined) ?? 'imported') : ((scene?.name as string | undefined) ?? 'imported-scene'),
    positions: new Float32Array(positions),
    ...(hasNormals && normals.length === positions.length ? { normals: new Float32Array(normals) } : {}),
    ...(hasUvs && uvs.length === (positions.length / 3) * 2 ? { uvs: new Float32Array(uvs) } : {}),
    indices: new Uint32Array(indices),
    groups,
    solids: singleInstance && firstExtras?.solids && firstExtras.solids.length > 0 ? firstExtras.solids : solids,
    materials,
    textures,
    ...(singleInstance && firstExtras?.declaredOpen ? { declaredOpen: true } : {}),
    ...(skin ? { skin } : {}),
    ...(animations.length > 0 ? { animations } : {}),
  };
  return { mesh, warnings };
}

export function readGlb(bytes: Uint8Array): GlbReadResult {
  if (bytes.length < 20) throw new Error('GLB too small');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB (bad magic)');
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen))) as GltfJson & Record<string, any>;
  let binStart = 20 + jsonLen;
  let bin: Uint8Array = new Uint8Array(0);
  if (binStart + 8 <= bytes.length) {
    const binLen = dv.getUint32(binStart, true);
    bin = bytes.subarray(binStart + 8, binStart + 8 + binLen);
  }
  return parseGltfCore(json, [bin], new Map());
}

export function readGltf(bytes: Uint8Array, dependencies: Map<string, Uint8Array> = new Map()): GlbReadResult {
  const json = JSON.parse(new TextDecoder().decode(bytes)) as GltfJson & Record<string, any>;
  const buffers: Uint8Array[] = ((json.buffers ?? []) as any[]).map((buf: any, i: number) => {
    if (typeof buf.uri !== 'string') throw new Error(`glTF buffer ${i} has no uri`);
    if (buf.uri.startsWith('data:')) return decodeDataUri(buf.uri);
    const dep = dependencies.get(buf.uri) ?? dependencies.get(decodeURIComponent(buf.uri));
    if (!dep) throw new Error(`external glTF buffer dependency missing: ${buf.uri}`);
    return dep;
  });
  return parseGltfCore(json, buffers, dependencies);
}

/** Parse + quality-gate GLB bytes (pipeline gate entry point). */
export function gateGlbBytes(bytes: Uint8Array, opts: QualityGateOptions = {}): { ok: boolean; errors: string[]; warnings: string[]; report?: QualityReport; parseError?: string } {
  try {
    const { mesh, warnings } = readGlb(bytes);
    const gate = qualityGate(mesh, opts);
    return { ok: gate.ok, errors: gate.errors, warnings: [...warnings, ...gate.warnings], report: gate.report };
  } catch (err) {
    return { ok: false, errors: [`glb-parse: ${(err as Error).message}`], warnings: [], parseError: (err as Error).message };
  }
}

// ---- skeleton / animation ---------------------------------------------------------

type Mat4 = Float32Array; // column-major 16

function matFromTRS(t: [number, number, number], q: [number, number, number, number], s: [number, number, number] = [1, 1, 1]): Mat4 {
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

function matMul(a: Mat4, b: Mat4): Mat4 {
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

function matInvert(m: Mat4): Mat4 {
  // General 4x4 inverse via adjugate.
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

function jointWorldMatrices(hierarchy: JointDef[], pose?: Map<number, { t?: [number, number, number]; q?: [number, number, number, number]; s?: [number, number, number] }>): Mat4[] {
  const world: Mat4[] = new Array(hierarchy.length);
  const resolve = (i: number, depth: number): Mat4 => {
    if (world[i]) return world[i]!;
    if (depth > hierarchy.length + 2) throw new Error('joint hierarchy cycle');
    const j = hierarchy[i]!;
    const p = pose?.get(i);
    const local = matFromTRS(p?.t ?? j.translation, p?.q ?? j.rotation, p?.s ?? j.scale ?? [1, 1, 1]);
    world[i] = j.parent >= 0 ? matMul(resolve(j.parent, depth + 1), local) : local;
    return world[i]!;
  };
  for (let i = 0; i < hierarchy.length; i++) resolve(i, 0);
  return world;
}

export function inverseBindMatrices(hierarchy: JointDef[]): Float32Array {
  const world = jointWorldMatrices(hierarchy);
  const out = new Float32Array(hierarchy.length * 16);
  world.forEach((m, i) => out.set(matInvert(m), i * 16));
  return out;
}

export interface SkinIssue { type: string; message: string }

export function validateSkin(mesh: MeshData): SkinIssue[] {
  const issues: SkinIssue[] = [];
  if (!mesh.skin) return issues;
  const { hierarchy, joints, weights } = mesh.skin;
  const n = mesh.positions.length / 3;
  if (joints.length !== n * 4 || weights.length !== n * 4) {
    issues.push({ type: 'skin-size', message: `skin arrays must hold 4 entries per vertex (${n})` });
    return issues;
  }
  // Cycle detection.
  for (let i = 0; i < hierarchy.length; i++) {
    let cur = i;
    const seen = new Set<number>();
    while (cur >= 0) {
      if (seen.has(cur)) { issues.push({ type: 'skin-cycle', message: `joint hierarchy cycle at joint ${i}` }); break; }
      seen.add(cur);
      cur = hierarchy[cur]!.parent;
      if (cur >= hierarchy.length) { issues.push({ type: 'skin-parent', message: `joint ${i} parent index out of range` }); break; }
    }
  }
  let badRows = 0, badIndex = 0, negative = 0;
  for (let v = 0; v < n; v++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) {
      const w = weights[v * 4 + k]!;
      sum += w;
      if (w < 0) negative++;
      if (w > 0 && joints[v * 4 + k]! >= hierarchy.length) badIndex++;
    }
    if (Math.abs(sum - 1) > 1e-3) badRows++;
  }
  if (badRows > 0) issues.push({ type: 'skin-weights', message: `${badRows} vertices have weights not summing to 1` });
  if (badIndex > 0) issues.push({ type: 'skin-index', message: `${badIndex} weight entries reference joints out of range` });
  if (negative > 0) issues.push({ type: 'skin-weights', message: `${negative} negative weights` });
  return issues;
}

function sampleChannel(ch: AnimationClip['channels'][number], t: number): number[] {
  const comp = ch.path === 'rotation' ? 4 : 3;
  const times = ch.times;
  if (times.length === 0) return new Array(comp).fill(0);
  if (t <= times[0]!) return ch.values.slice(0, comp);
  if (t >= times[times.length - 1]!) return ch.values.slice((times.length - 1) * comp, times.length * comp);
  let i = 0;
  while (i < times.length - 2 && times[i + 1]! < t) i++;
  const t0 = times[i]!, t1 = times[i + 1]!;
  const f = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
  const a = ch.values.slice(i * comp, (i + 1) * comp);
  const b = ch.values.slice((i + 1) * comp, (i + 2) * comp);
  if (ch.path === 'rotation') {
    // nlerp with hemisphere fix (adequate for procedural clips).
    let dot = 0;
    for (let k = 0; k < 4; k++) dot += a[k]! * b[k]!;
    const sign = dot < 0 ? -1 : 1;
    const out = a.map((v, k) => v + (sign * b[k]! - v) * f);
    const l = Math.hypot(...out) || 1;
    return out.map((v) => v / l);
  }
  return a.map((v, k) => v + (b[k]! - v) * f);
}

/** CPU-skin a mesh at time t of a clip; returns deformed positions. */
export function skinMeshAt(mesh: MeshData, clip: AnimationClip, t: number): Float32Array {
  if (!mesh.skin) throw new Error('mesh has no skin');
  const pose = new Map<number, { t?: [number, number, number]; q?: [number, number, number, number]; s?: [number, number, number] }>();
  for (const ch of clip.channels) {
    const v = sampleChannel(ch, t);
    const entry = pose.get(ch.joint) ?? {};
    if (ch.path === 'translation') entry.t = v as [number, number, number];
    else if (ch.path === 'rotation') entry.q = v as [number, number, number, number];
    else entry.s = v as [number, number, number];
    pose.set(ch.joint, entry);
  }
  const world = jointWorldMatrices(mesh.skin.hierarchy, pose);
  const ibms = inverseBindMatrices(mesh.skin.hierarchy);
  const skinMats = world.map((w, i) => matMul(w, ibms.subarray(i * 16, i * 16 + 16) as Mat4));
  const out = new Float32Array(mesh.positions.length);
  const n = mesh.positions.length / 3;
  for (let v = 0; v < n; v++) {
    const px = mesh.positions[v * 3]!, py = mesh.positions[v * 3 + 1]!, pz = mesh.positions[v * 3 + 2]!;
    let ox = 0, oy = 0, oz = 0;
    for (let k = 0; k < 4; k++) {
      const w = mesh.skin.weights[v * 4 + k]!;
      if (w === 0) continue;
      const m = skinMats[mesh.skin.joints[v * 4 + k]!]!;
      ox += w * (m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!);
      oy += w * (m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!);
      oz += w * (m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!);
    }
    out[v * 3] = ox; out[v * 3 + 1] = oy; out[v * 3 + 2] = oz;
  }
  return out;
}

// ---- procedural animation clips -----------------------------------------------------

function quatAxisAngle(axis: [number, number, number], angle: number): [number, number, number, number] {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

export function swingClip(name: string, joint: number, axis: [number, number, number], amplitude: number, period: number, baseRotation: [number, number, number, number] = [0, 0, 0, 1]): AnimationClip {
  const times = [0, period / 4, period / 2, (3 * period) / 4, period];
  const angles = [0, amplitude, 0, -amplitude, 0];
  const values: number[] = [];
  for (const a of angles) {
    const q = quatAxisAngle(axis, a);
    // base * swing
    const [bx, by, bz, bw] = baseRotation;
    const [qx, qy, qz, qw] = q;
    values.push(
      bw * qx + bx * qw + by * qz - bz * qy,
      bw * qy - bx * qz + by * qw + bz * qx,
      bw * qz + bx * qy - by * qx + bz * qw,
      bw * qw - bx * qx - by * qy - bz * qz,
    );
  }
  return { name, duration: period, channels: [{ joint, path: 'rotation', times, values }] };
}

export function bobClip(name: string, joint: number, base: [number, number, number], amplitude: number, period: number): AnimationClip {
  const times = [0, period / 4, period / 2, (3 * period) / 4, period];
  const ys = [0, amplitude, 0, -amplitude, 0];
  const values: number[] = [];
  for (const y of ys) values.push(base[0], base[1] + y, base[2]);
  return { name, duration: period, channels: [{ joint, path: 'translation', times, values }] };
}

export function spinClip(name: string, joint: number, axis: [number, number, number], period: number): AnimationClip {
  const times = [0, period / 4, period / 2, (3 * period) / 4, period];
  const values: number[] = [];
  for (const f of [0, 0.25, 0.5, 0.75, 1]) values.push(...quatAxisAngle(axis, f * Math.PI * 2));
  return { name, duration: period, channels: [{ joint, path: 'rotation', times, values }] };
}
