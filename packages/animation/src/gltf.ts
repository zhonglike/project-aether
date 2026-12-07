// glTF skin/animation inspection (G3): parse GLB / glTF JSON, extract
// clip metadata (names, durations, root-motion tracks) and validate
// skinning integrity with named errors. This is the M2-side guard
// against the G3 hard failure "bone matrix error → reproducible
// deformation": corrupt skins are rejected at import with the concrete
// defect, never silently rendered deformed.
import type { AnimClipInfo } from '@aether/engine-core';

export interface GltfSkinInfo {
  joints: number;
  jointNames: string[];
  skeletonNode: number | null;
  hasInverseBindMatrices: boolean;
}

export interface GltfAnimationInfo {
  clips: AnimClipInfo[];
  skins: GltfSkinInfo[];
  skinnedPrimitives: number;
  errors: string[];
  warnings: string[];
}

interface GltfJson {
  nodes?: { name?: string; mesh?: number; skin?: number; children?: number[]; translation?: number[] }[];
  meshes?: { primitives?: { attributes?: Record<string, number> }[] }[];
  skins?: { joints?: number[]; inverseBindMatrices?: number; skeleton?: number }[];
  animations?: {
    name?: string;
    channels?: { sampler?: number; target?: { node?: number; path?: string } }[];
    samplers?: { input?: number; output?: number; interpolation?: string }[];
  }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType?: number; count?: number; type?: string; normalized?: boolean; sparse?: unknown }[];
  bufferViews?: { buffer?: number; byteOffset?: number; byteLength?: number; byteStride?: number }[];
  buffers?: { uri?: string; byteLength?: number }[];
}

const COMPONENT_SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

export function parseGltf(bytes: Uint8Array): { json: GltfJson; bin: Uint8Array | null; errors: string[] } {
  const errors: string[] = [];
  if (bytes.length < 4) return { json: {}, bin: null, errors: ['file too small to be glTF'] };
  const isGlb = bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46; // glTF
  if (isGlb) {
    if (bytes.length < 20) return { json: {}, bin: null, errors: ['truncated GLB header'] };
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const total = dv.getUint32(8, true);
    if (total > bytes.length) errors.push(`GLB declared length ${total} exceeds file size ${bytes.length}`);
    const jsonLen = dv.getUint32(12, true);
    if (20 + jsonLen > bytes.length) return { json: {}, bin: null, errors: ['truncated GLB JSON chunk'] };
    let json: GltfJson;
    try {
      json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen))) as GltfJson;
    } catch (e) {
      return { json: {}, bin: null, errors: [`GLB JSON chunk does not parse: ${(e as Error).message}`] };
    }
    let bin: Uint8Array | null = null;
    const binOff = 20 + jsonLen;
    if (binOff + 8 <= bytes.length) {
      const binLen = dv.getUint32(binOff, true);
      bin = bytes.subarray(binOff + 8, Math.min(bytes.length, binOff + 8 + binLen));
      if (binOff + 8 + binLen > bytes.length) errors.push('truncated GLB BIN chunk');
    }
    return { json, bin, errors };
  }
  try {
    const json = JSON.parse(new TextDecoder().decode(bytes)) as GltfJson;
    const uri = json.buffers?.[0]?.uri;
    let bin: Uint8Array | null = null;
    if (typeof uri === 'string' && uri.startsWith('data:')) {
      const comma = uri.indexOf(',');
      bin = Uint8Array.from(atob(uri.slice(comma + 1)), (c) => c.charCodeAt(0));
    } else if (uri) {
      errors.push('external buffer URI not supported by inspection (embed the buffer or use GLB)');
    }
    return { json, bin, errors };
  } catch (e) {
    return { json: {}, bin: null, errors: [`glTF JSON does not parse: ${(e as Error).message}`] };
  }
}

/** Read an accessor as flat numbers. Returns null + error string on defect. */
export function readAccessor(json: GltfJson, bin: Uint8Array | null, index: number): { values: Float64Array; count: number; components: number } | { error: string } {
  const acc = json.accessors?.[index];
  if (!acc) return { error: `accessor ${index} does not exist` };
  if (acc.sparse) return { error: `accessor ${index} is sparse (unsupported)` };
  const components = TYPE_COMPONENTS[acc.type ?? ''];
  const compSize = COMPONENT_SIZE[acc.componentType ?? 0];
  if (!components || !compSize) return { error: `accessor ${index} has unsupported type/componentType` };
  if (acc.bufferView === undefined) return { error: `accessor ${index} has no bufferView` };
  const view = json.bufferViews?.[acc.bufferView];
  if (!view) return { error: `accessor ${index} bufferView ${acc.bufferView} does not exist` };
  if (!bin) return { error: `accessor ${index} needs binary data but none is available` };
  const count = acc.count ?? 0;
  const stride = view.byteStride ?? compSize * components;
  const base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const need = base + (count > 0 ? (count - 1) * stride + compSize * components : 0);
  if (need > bin.byteLength) return { error: `accessor ${index} overruns binary buffer (${need} > ${bin.byteLength})` };
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = new Float64Array(count * components);
  const ct = acc.componentType!;
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < components; c++) {
      const off = base + i * stride + c * compSize;
      let v: number;
      switch (ct) {
        case 5120: v = dv.getInt8(off); if (acc.normalized) v = Math.max(v / 127, -1); break;
        case 5121: v = dv.getUint8(off); if (acc.normalized) v = v / 255; break;
        case 5122: v = dv.getInt16(off, true); if (acc.normalized) v = Math.max(v / 32767, -1); break;
        case 5123: v = dv.getUint16(off, true); if (acc.normalized) v = v / 65535; break;
        case 5125: v = dv.getUint32(off, true); break;
        case 5126: v = dv.getFloat32(off, true); break;
        default: return { error: `accessor ${index} componentType ${ct} unsupported` };
      }
      out[i * components + c] = v;
    }
  }
  return { values: out, count, components };
}

export function inspectGltfAnimation(bytes: Uint8Array): GltfAnimationInfo {
  const { json, bin, errors } = parseGltf(bytes);
  const warnings: string[] = [];
  const skins: GltfSkinInfo[] = [];
  const clips: AnimClipInfo[] = [];
  let skinnedPrimitives = 0;
  if (errors.length > 0 && !json.nodes) return { clips, skins, skinnedPrimitives, errors, warnings };

  const nodes = json.nodes ?? [];
  const meshes = json.meshes ?? [];

  // ---- skins -------------------------------------------------------------
  (json.skins ?? []).forEach((skin, si) => {
    const joints = skin.joints ?? [];
    const jointNames: string[] = [];
    joints.forEach((nodeIdx, ji) => {
      if (!Number.isInteger(nodeIdx) || nodeIdx < 0 || nodeIdx >= nodes.length) {
        errors.push(`skin ${si} joint ${ji} references node ${nodeIdx} which does not exist`);
      } else {
        jointNames.push(nodes[nodeIdx]?.name ?? `node-${nodeIdx}`);
      }
    });
    let hasIbm = false;
    if (skin.inverseBindMatrices === undefined) {
      errors.push(`skin ${si} has no inverseBindMatrices`);
    } else {
      const acc = json.accessors?.[skin.inverseBindMatrices];
      if (!acc) errors.push(`skin ${si} inverseBindMatrices accessor ${skin.inverseBindMatrices} does not exist`);
      else if (acc.type !== 'MAT4') errors.push(`skin ${si} inverseBindMatrices must be MAT4, got ${acc.type}`);
      else if (acc.count !== joints.length) errors.push(`skin ${si} inverseBindMatrices count ${acc.count} != joint count ${joints.length}`);
      else hasIbm = true;
    }
    skins.push({
      joints: joints.length,
      jointNames,
      skeletonNode: skin.skeleton ?? null,
      hasInverseBindMatrices: hasIbm,
    });
  });

  // ---- skinned primitives --------------------------------------------------
  nodes.forEach((node, ni) => {
    if (node.mesh === undefined) return;
    const mesh = meshes[node.mesh];
    if (!mesh) { errors.push(`node ${ni} references mesh ${node.mesh} which does not exist`); return; }
    (mesh.primitives ?? []).forEach((prim, pi) => {
      const attrs = prim.attributes ?? {};
      const hasJoints = attrs['JOINTS_0'] !== undefined;
      const hasWeights = attrs['WEIGHTS_0'] !== undefined;
      if (hasJoints !== hasWeights) {
        errors.push(`node ${ni} primitive ${pi} has ${hasJoints ? 'JOINTS_0 without WEIGHTS_0' : 'WEIGHTS_0 without JOINTS_0'}`);
        return;
      }
      if (!hasJoints) return;
      skinnedPrimitives++;
      if (node.skin === undefined) {
        errors.push(`node ${ni} primitive ${pi} is skinned but the node has no skin`);
        return;
      }
      const skin = json.skins?.[node.skin];
      const jointCount = skin?.joints?.length ?? 0;
      const jAcc = readAccessor(json, bin, attrs['JOINTS_0']!);
      const wAcc = readAccessor(json, bin, attrs['WEIGHTS_0']!);
      if ('error' in jAcc) { errors.push(`node ${ni} primitive ${pi} JOINTS_0: ${jAcc.error}`); return; }
      if ('error' in wAcc) { errors.push(`node ${ni} primitive ${pi} WEIGHTS_0: ${wAcc.error}`); return; }
      if (jAcc.count !== wAcc.count) {
        errors.push(`node ${ni} primitive ${pi} JOINTS_0 count ${jAcc.count} != WEIGHTS_0 count ${wAcc.count}`);
        return;
      }
      let badJoint = 0;
      let badWeightRows = 0;
      for (let v = 0; v < jAcc.count; v++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) {
          const j = jAcc.values[v * 4 + k]!;
          const w = wAcc.values[v * 4 + k]!;
          if (w > 0 && (j < 0 || j >= jointCount)) badJoint++;
          sum += w;
        }
        if (Math.abs(sum - 1) > 1e-3) badWeightRows++;
      }
      if (badJoint > 0) errors.push(`node ${ni} primitive ${pi} has ${badJoint} joint indices outside the skin's ${jointCount} joints`);
      if (badWeightRows > 0) errors.push(`node ${ni} primitive ${pi} has ${badWeightRows} vertices whose weights do not sum to 1`);
    });
  });

  // ---- animations ------------------------------------------------------------
  const rootNodes = new Set<number>();
  for (const s of json.skins ?? []) {
    if (s.skeleton !== undefined) rootNodes.add(s.skeleton);
    if (s.joints && s.joints.length > 0) rootNodes.add(s.joints[0]!);
  }
  (json.animations ?? []).forEach((anim, ai) => {
    const name = anim.name ?? `animation-${ai}`;
    let duration = 0;
    let rootTrack: { times: number[]; positions: number[] } | undefined;
    (anim.channels ?? []).forEach((ch, ci) => {
      const sampler = anim.samplers?.[ch.sampler ?? -1];
      if (!sampler) { errors.push(`animation '${name}' channel ${ci} references sampler ${ch.sampler} which does not exist`); return; }
      const nodeIdx = ch.target?.node;
      if (nodeIdx === undefined || nodeIdx < 0 || nodeIdx >= nodes.length) {
        errors.push(`animation '${name}' channel ${ci} targets node ${nodeIdx} which does not exist`);
        return;
      }
      const path = ch.target?.path;
      if (path !== 'translation' && path !== 'rotation' && path !== 'scale' && path !== 'weights') {
        errors.push(`animation '${name}' channel ${ci} has invalid target path '${path}'`);
        return;
      }
      const input = readAccessor(json, bin, sampler.input ?? -1);
      const output = readAccessor(json, bin, sampler.output ?? -1);
      if ('error' in input) { errors.push(`animation '${name}' channel ${ci} input: ${input.error}`); return; }
      if ('error' in output) { errors.push(`animation '${name}' channel ${ci} output: ${output.error}`); return; }
      const wantComp = path === 'rotation' ? 4 : path === 'weights' ? output.components : 3;
      if (path !== 'weights' && output.components !== wantComp) {
        errors.push(`animation '${name}' channel ${ci} output must have ${wantComp} components for path ${path}, got ${output.components}`);
        return;
      }
      if (input.count !== output.count) {
        errors.push(`animation '${name}' channel ${ci} input count ${input.count} != output count ${output.count}`);
        return;
      }
      for (let i = 1; i < input.count; i++) {
        if (input.values[i]! < input.values[i - 1]!) {
          errors.push(`animation '${name}' channel ${ci} input times are not monotonic`);
          break;
        }
      }
      if (input.count > 0) duration = Math.max(duration, input.values[input.count - 1]!);
      if (path === 'translation' && rootNodes.has(nodeIdx) && !rootTrack) {
        rootTrack = { times: [...input.values], positions: [...output.values] };
      }
    });
    clips.push({ name, duration, ...(rootTrack ? { rootTrack } : {}) });
  });

  if (skins.length > 0 && clips.length === 0) warnings.push('asset has skins but no animation clips');
  if (clips.length > 0 && skins.length === 0) warnings.push('asset has animation clips but no skins (node animation only)');
  return { clips, skins, skinnedPrimitives, errors, warnings };
}
