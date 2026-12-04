import { type MaterialSlot, type MeshData } from './mesh.js';
import { qualityGate, type QualityGateOptions, type QualityReport } from './quality.js';
import { readGlb, readGltf } from './gltf.js';

/**
 * External-model import for formats that arrive from tools (M38).
 *
 * GLB/glTF go through the scene-graph reader in gltf.ts. OBJ and STL are
 * parsed here into the same MeshData shape so the M36 quality gate applies
 * uniformly. MTL material files are not evaluated (material names are kept,
 * parameters default); that limitation is reported as a warning rather than
 * silently pretending fidelity.
 */

export interface ModelImportResult {
  mesh: MeshData;
  warnings: string[];
  format: 'glb' | 'gltf' | 'obj' | 'stl';
}

function defaultMaterial(name: string): MaterialSlot {
  return { name, baseColor: [1, 1, 1, 1], metallic: 0, roughness: 1, uvMode: 'tiling', uvIntent: 'unique' };
}

function computeNormals(positions: number[], indices: number[]): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let t = 0; t < indices.length / 3; t++) {
    const [ia, ib, ic] = [indices[t * 3]!, indices[t * 3 + 1]!, indices[t * 3 + 2]!];
    const a = [positions[ia * 3]!, positions[ia * 3 + 1]!, positions[ia * 3 + 2]!];
    const b = [positions[ib * 3]!, positions[ib * 3 + 1]!, positions[ib * 3 + 2]!];
    const c = [positions[ic * 3]!, positions[ic * 3 + 1]!, positions[ic * 3 + 2]!];
    const e1 = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const e2 = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    for (const i of [ia, ib, ic]) {
      normals[i * 3] = normals[i * 3]! + n[0]!;
      normals[i * 3 + 1] = normals[i * 3 + 1]! + n[1]!;
      normals[i * 3 + 2] = normals[i * 3 + 2]! + n[2]!;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const l = Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!) || 1;
    normals[i] = normals[i]! / l;
    normals[i + 1] = normals[i + 1]! / l;
    normals[i + 2] = normals[i + 2]! / l;
  }
  return normals;
}

export function parseObj(bytes: Uint8Array, name = 'obj-import'): ModelImportResult {
  const warnings: string[] = [];
  const text = new TextDecoder().decode(bytes);
  const srcPos: number[] = [];
  const srcUv: number[] = [];
  const srcNorm: number[] = [];
  const positions: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const vertexMap = new Map<string, number>();
  const materials: MaterialSlot[] = [];
  const materialIndex = new Map<string, number>();
  const groups: MeshData['groups'] = [];
  const solids: NonNullable<MeshData['solids']> = [];
  let currentMaterial = 'default';
  let currentObject = 'object-0';
  let groupStart = 0;
  let solidStart = 0;
  let objectCount = 0;
  let sawMtl = false;

  const matIdx = (matName: string): number => {
    let idx = materialIndex.get(matName);
    if (idx === undefined) {
      idx = materials.length;
      materials.push(defaultMaterial(matName));
      materialIndex.set(matName, idx);
    }
    return idx;
  };
  const closeGroup = () => {
    const triCount = indices.length / 3 - groupStart;
    if (triCount > 0) groups.push({ name: `${currentObject}:${currentMaterial}`, materialIndex: matIdx(currentMaterial), triangleStart: groupStart, triangleCount: triCount });
    groupStart = indices.length / 3;
  };
  const closeSolid = () => {
    const triCount = indices.length / 3 - solidStart;
    if (triCount > 0) solids.push({ name: currentObject, triangleStart: solidStart, triangleCount: triCount });
    solidStart = indices.length / 3;
  };
  const resolve = (raw: string, count: number): number => {
    const v = Number.parseInt(raw, 10);
    if (!Number.isInteger(v) || v === 0) throw new Error(`invalid OBJ index ${raw}`);
    const idx = v > 0 ? v - 1 : count + v;
    if (idx < 0 || idx >= count) throw new Error(`OBJ index ${raw} out of range`);
    return idx;
  };
  const vertexFor = (token: string): number => {
    let idx = vertexMap.get(token);
    if (idx !== undefined) return idx;
    const [pRaw, uvRaw, nRaw] = token.split('/');
    const pi = resolve(pRaw!, srcPos.length / 3);
    positions.push(srcPos[pi * 3]!, srcPos[pi * 3 + 1]!, srcPos[pi * 3 + 2]!);
    if (uvRaw) {
      const ti = resolve(uvRaw, srcUv.length / 2);
      uvs.push(srcUv[ti * 2]!, srcUv[ti * 2 + 1]!);
    } else uvs.push(0, 0);
    if (nRaw) {
      const ni = resolve(nRaw, srcNorm.length / 3);
      normals.push(srcNorm[ni * 3]!, srcNorm[ni * 3 + 1]!, srcNorm[ni * 3 + 2]!);
    } else normals.push(0, 1, 0);
    idx = positions.length / 3 - 1;
    vertexMap.set(token, idx);
    return idx;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const head = parts[0]!;
    if (head === 'v') srcPos.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    else if (head === 'vt') srcUv.push(Number(parts[1]), Number(parts[2]));
    else if (head === 'vn') srcNorm.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    else if (head === 'mtllib') sawMtl = true;
    else if (head === 'usemtl') {
      closeGroup();
      currentMaterial = parts[1] ?? 'default';
    } else if (head === 'o' || head === 'g') {
      closeGroup();
      closeSolid();
      currentObject = parts[1] ?? `object-${++objectCount}`;
    } else if (head === 'f') {
      const verts = parts.slice(1).map(vertexFor);
      if (verts.length < 3) throw new Error('OBJ face has fewer than 3 vertices');
      for (let i = 1; i + 1 < verts.length; i++) indices.push(verts[0]!, verts[i]!, verts[i + 1]!);
    }
  }
  closeGroup();
  closeSolid();
  if (positions.length === 0 || indices.length === 0) throw new Error('OBJ contains no faces');
  if (sawMtl) warnings.push('OBJ references an MTL library; material parameters were not evaluated (names preserved, defaults applied)');
  const hasUvs = srcUv.length > 0;
  const hasNormals = srcNorm.length > 0;
  const mesh: MeshData = {
    name,
    positions: new Float32Array(positions),
    normals: hasNormals ? new Float32Array(normals) : computeNormals(positions, indices),
    ...(hasUvs ? { uvs: new Float32Array(uvs) } : {}),
    indices: new Uint32Array(indices),
    groups,
    solids,
    materials: materials.length > 0 ? materials : [defaultMaterial('default')],
    textures: [],
  };
  return { mesh, warnings, format: 'obj' };
}

export function parseStl(bytes: Uint8Array, name = 'stl-import'): ModelImportResult {
  const warnings: string[] = ['STL carries no UVs or materials; a default material was assigned'];
  const positions: number[] = [];
  const indices: number[] = [];
  const isBinary = bytes.length >= 84 && (() => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = dv.getUint32(80, true);
    return 84 + count * 50 === bytes.length;
  })();
  if (isBinary) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = dv.getUint32(80, true);
    for (let i = 0; i < count; i++) {
      const base = 84 + i * 50;
      for (let v = 0; v < 3; v++) {
        const off = base + 12 + v * 12;
        positions.push(dv.getFloat32(off, true), dv.getFloat32(off + 4, true), dv.getFloat32(off + 8, true));
        indices.push(positions.length / 3 - 1);
      }
    }
  } else {
    const text = new TextDecoder().decode(bytes);
    const verts: number[] = [];
    for (const line of text.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts[0] === 'vertex') verts.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    }
    if (verts.length === 0 || verts.length % 9 !== 0) throw new Error('ASCII STL contains no complete facets');
    for (let i = 0; i < verts.length / 3; i++) {
      positions.push(verts[i * 3]!, verts[i * 3 + 1]!, verts[i * 3 + 2]!);
      indices.push(i);
    }
  }
  const triCount = indices.length / 3;
  const mesh: MeshData = {
    name,
    positions: new Float32Array(positions),
    normals: computeNormals(positions, indices),
    indices: new Uint32Array(indices),
    groups: [{ name: 'stl', materialIndex: 0, triangleStart: 0, triangleCount: triCount }],
    solids: [{ name: 'stl', triangleStart: 0, triangleCount: triCount }],
    materials: [defaultMaterial('stl-default')],
    textures: [],
  };
  return { mesh, warnings, format: 'stl' };
}

export function importModelBytes(bytes: Uint8Array, name: string, dependencies: Map<string, Uint8Array> = new Map()): ModelImportResult {
  const lower = name.toLowerCase();
  if (bytes.length >= 4 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46) {
    const r = readGlb(bytes);
    return { mesh: r.mesh, warnings: r.warnings, format: 'glb' };
  }
  if (lower.endsWith('.gltf')) {
    const r = readGltf(bytes, dependencies);
    return { mesh: r.mesh, warnings: r.warnings, format: 'gltf' };
  }
  if (lower.endsWith('.obj')) return parseObj(bytes, name.replace(/\.obj$/i, ''));
  if (lower.endsWith('.stl')) return parseStl(bytes, name.replace(/\.stl$/i, ''));
  // Content sniffing for extensionless payloads.
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 512)));
  if (head.trimStart().startsWith('{') && head.includes('"asset"')) {
    const r = readGltf(bytes, dependencies);
    return { mesh: r.mesh, warnings: r.warnings, format: 'gltf' };
  }
  if (/^\s*(v\s|#|mtllib|o\s)/m.test(head)) return parseObj(bytes, name);
  if (head.trimStart().toLowerCase().startsWith('solid')) return parseStl(bytes, name);
  throw new Error(`unsupported model format for ${name}`);
}

export interface ModelGateResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  report?: QualityReport;
  mesh?: MeshData;
  format?: ModelImportResult['format'];
  parseError?: string;
}

/** Parse any supported model payload and run the M36 quality gate. */
export function gateModelBytes(
  bytes: Uint8Array,
  name: string,
  opts: QualityGateOptions = {},
  dependencies: Map<string, Uint8Array> = new Map(),
): ModelGateResult {
  try {
    const imported = importModelBytes(bytes, name, dependencies);
    const gate = qualityGate(imported.mesh, opts);
    return {
      ok: gate.ok,
      errors: gate.errors,
      warnings: [...imported.warnings, ...gate.warnings],
      report: gate.report,
      mesh: imported.mesh,
      format: imported.format,
    };
  } catch (err) {
    return { ok: false, errors: [`model-parse: ${(err as Error).message}`], warnings: [], parseError: (err as Error).message };
  }
}
