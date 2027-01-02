// Per-format validation with specific rejection reasons + metadata extraction.
import { inspectGltfAnimation } from '@aether/animation';
import { inspectSpriteSheet } from '@aether/two-d';
import type { SpriteSheetDef } from '@aether/engine-core';

/**
 * G3: deep skin/clip integrity. Corrupt skins (bad IBM, joint indices
 * out of range, weights not summing to 1, dangling animation targets)
 * are import errors with the concrete defect — they would otherwise
 * render as reproducible deformation. External-buffer glTF cannot be
 * deep-checked without its buffer; that limitation is a warning, and
 * the asset stays importable for the structural checks that ran.
 */
function animationChecks(bytes: Uint8Array): { errors: string[]; warnings: string[]; metadata: Record<string, unknown> } {
  const info = inspectGltfAnimation(bytes);
  const errors: string[] = [];
  const warnings: string[] = [...info.warnings];
  for (const e of info.errors) {
    if (e.includes('external buffer URI')) warnings.push(`animation deep-check skipped: ${e}`);
    else errors.push(e);
  }
  return {
    errors,
    warnings,
    metadata: {
      animationClips: info.clips.map((c) => ({ name: c.name, duration: c.duration, hasRootMotion: !!c.rootTrack })),
      skinsDetail: info.skins.map((s) => ({ joints: s.joints, jointNames: s.jointNames, hasInverseBindMatrices: s.hasInverseBindMatrices })),
      skinnedPrimitives: info.skinnedPrimitives,
      jointCount: info.skins.reduce((sum, s) => sum + s.joints, 0),
      hasRootMotion: info.clips.some((c) => c.rootTrack),
    },
  };
}
// Validators never guess: every failure names the concrete defect.
import { crc32 } from '@aether/engine-core';
import type { AssetFormat } from './detect.js';

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  metadata: Record<string, unknown>;
  /** External files this asset references (relative URIs). */
  dependencies: string[];
}

function fail(errors: string[], metadata: Record<string, unknown> = {}, dependencies: string[] = []): ValidationResult {
  return { ok: false, errors, warnings: [], metadata, dependencies };
}
function pass(metadata: Record<string, unknown>, dependencies: string[] = [], warnings: string[] = []): ValidationResult {
  return { ok: true, errors: [], warnings, metadata, dependencies };
}

export function validateAsset(format: AssetFormat, bytes: Uint8Array, spriteSheet?: unknown): ValidationResult {
  const base = validateAssetFormat(format, bytes);
  if (!base.ok || spriteSheet === undefined) return base;
  // G2: sprite-sheet slicing validation against the real image dims.
  // A sheet that does not fit the image is an import error naming the
  // defect; valid sheets record slicing metadata for the editor.
  if (format !== 'png' && format !== 'jpeg' && format !== 'webp') {
    return fail([`spriteSheet metadata requires an image asset, got format '${format}'`], base.metadata, base.dependencies);
  }
  const width = base.metadata['width'];
  const height = base.metadata['height'];
  if (typeof width !== 'number' || typeof height !== 'number') {
    return fail(['image dimensions unavailable for sprite-sheet validation'], base.metadata, base.dependencies);
  }
  const inspection = inspectSpriteSheet({ width, height }, spriteSheet as SpriteSheetDef);
  if (!inspection.ok) return fail(inspection.errors, base.metadata, base.dependencies);
  return pass({
    ...base.metadata,
    spriteSheet: {
      frameWidth: (spriteSheet as SpriteSheetDef).frameWidth,
      frameHeight: (spriteSheet as SpriteSheetDef).frameHeight,
      columns: (spriteSheet as SpriteSheetDef).columns,
      rows: inspection.rows,
      frameCount: inspection.frameCount,
      animations: inspection.animations,
    },
  }, base.dependencies, base.warnings);
}

function validateAssetFormat(format: AssetFormat, bytes: Uint8Array): ValidationResult {
  switch (format) {
    case 'glb': return validateGlb(bytes);
    case 'gltf': return validateGltf(bytes);
    case 'obj': return validateObj(bytes);
    case 'stl': return validateStl(bytes);
    case 'png': return validatePng(bytes);
    case 'jpeg': return validateJpeg(bytes);
    case 'webp': return validateWebp(bytes);
    case 'wav': return validateWav(bytes);
    case 'mp3': return validateMp3(bytes);
    case 'ogg': return validateOgg(bytes);
    case 'webm': return validateWebm(bytes);
    case 'mp4': return validateMp4(bytes);
    case 'json': return validateJson(bytes);
    case 'text': return validateText(bytes);
    default: return fail([`unsupported or unrecognized format (first bytes: ${[...bytes.subarray(0, 4)].map((b) => b.toString(16)).join(' ')})`]);
  }
}

// ---- GLB -------------------------------------------------------------------

interface GltfJson {
  asset?: { version?: string };
  buffers?: { uri?: string; byteLength?: number }[];
  images?: { uri?: string; mimeType?: string }[];
  meshes?: { primitives?: { attributes?: Record<string, number>; indices?: number }[] }[];
  accessors?: { bufferView?: number; count?: number; type?: string; min?: number[]; max?: number[] }[];
  bufferViews?: { buffer?: number; byteOffset?: number; byteLength?: number }[];
  nodes?: unknown[];
  animations?: unknown[];
  skins?: unknown[];
  materials?: unknown[];
  textures?: unknown[];
}

function gltfDeps(json: GltfJson): string[] {
  const deps: string[] = [];
  for (const b of json.buffers ?? []) if (b.uri && !b.uri.startsWith('data:')) deps.push(b.uri);
  for (const i of json.images ?? []) if (i.uri && !i.uri.startsWith('data:')) deps.push(i.uri);
  return deps;
}

function gltfMetadata(json: GltfJson, binLength: number): { metadata: Record<string, unknown>; errors: string[] } {
  const errors: string[] = [];
  let vertices = 0;
  let triangles = 0;
  const accessors = json.accessors ?? [];
  const bufferViews = json.bufferViews ?? [];
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const posIdx = prim.attributes?.['POSITION'];
      if (posIdx === undefined) { errors.push('mesh primitive missing POSITION attribute'); continue; }
      const posAcc = accessors[posIdx];
      if (!posAcc) { errors.push(`POSITION accessor ${posIdx} out of range`); continue; }
      vertices += posAcc.count ?? 0;
      if (prim.indices !== undefined) {
        const idxAcc = accessors[prim.indices];
        triangles += Math.floor((idxAcc?.count ?? 0) / 3);
      } else {
        triangles += Math.floor((posAcc.count ?? 0) / 3);
      }
    }
  }
  for (let i = 0; i < accessors.length; i++) {
    const acc = accessors[i]!;
    if (acc.bufferView !== undefined) {
      const bv = bufferViews[acc.bufferView];
      if (!bv) { errors.push(`accessor ${i} references missing bufferView ${acc.bufferView}`); continue; }
      const end = (bv.byteOffset ?? 0) + (bv.byteLength ?? 0);
      const bufLen = (bv.buffer ?? 0) === 0 && binLength > 0 ? binLength : (json.buffers?.[bv.buffer ?? 0]?.byteLength ?? Infinity);
      if (end > bufLen) errors.push(`bufferView ${acc.bufferView} overruns buffer (end ${end} > ${bufLen})`);
    }
  }
  // Bounds from POSITION accessor min/max
  let bounds: { min: number[]; max: number[] } | null = null;
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const acc = accessors[prim.attributes?.['POSITION'] ?? -1];
      if (acc?.min && acc?.max) {
        if (!bounds) bounds = { min: [...acc.min], max: [...acc.max] };
        else {
          for (let a = 0; a < 3; a++) {
            bounds.min[a] = Math.min(bounds.min[a]!, acc.min[a]!);
            bounds.max[a] = Math.max(bounds.max[a]!, acc.max[a]!);
          }
        }
      }
    }
  }
  return {
    errors,
    metadata: {
      vertices, triangles,
      meshes: json.meshes?.length ?? 0,
      nodes: json.nodes?.length ?? 0,
      materials: json.materials?.length ?? 0,
      textures: json.textures?.length ?? 0,
      animations: json.animations?.length ?? 0,
      skins: json.skins?.length ?? 0,
      ...(bounds ? { bounds } : {}),
    },
  };
}

function validateGlb(bytes: Uint8Array): ValidationResult {
  if (bytes.length < 20) return fail(['GLB too small for header + JSON chunk']);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic !== 0x46546c67) return fail(['GLB magic mismatch (not a GLB file)']);
  const version = dv.getUint32(4, true);
  if (version !== 2) return fail([`GLB version ${version} unsupported (expected 2)`]);
  const totalLength = dv.getUint32(8, true);
  if (totalLength !== bytes.length) return fail([`GLB declared length ${totalLength} != actual ${bytes.length} (truncated or padded)`]);
  // Walk every chunk: JSON first, BIN second when present, unknown
  // extension chunks after that (ignored per spec). Each chunk length
  // includes its 4-byte-alignment padding, so lengths are multiples of
  // 4 and the walk must land exactly on EOF — trailing garbage, a
  // duplicate JSON/BIN, or a BIN buried after an unknown chunk (where
  // loaders will not find the embedded buffer) are named rejections
  // instead of passing on the JSON chunk alone.
  let json: GltfJson | null = null;
  let binLength = 0;
  let hasBin = false;
  let chunks = 0;
  let offset = 12;
  while (offset < bytes.length) {
    if (bytes.length - offset < 8) return fail([`GLB truncated chunk header at offset ${offset}`]);
    const chunkLen = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    if (chunkLen % 4 !== 0) return fail([`GLB chunk at offset ${offset} length ${chunkLen} is not a multiple of 4`]);
    if (offset + 8 + chunkLen > bytes.length) return fail([`GLB chunk at offset ${offset} overruns file`]);
    if (chunks === 0) {
      if (chunkType !== 0x4e4f534a) return fail(['GLB first chunk is not JSON']);
      if (chunkLen === 0) return fail(['GLB JSON chunk is empty']);
      try {
        json = JSON.parse(new TextDecoder().decode(bytes.subarray(offset + 8, offset + 8 + chunkLen))) as GltfJson;
      } catch {
        return fail(['GLB JSON chunk is not valid JSON']);
      }
    } else if (chunkType === 0x4e4f534a) {
      return fail([`GLB duplicate JSON chunk at offset ${offset}`]);
    } else if (chunkType === 0x004e4942) {
      if (hasBin) return fail([`GLB duplicate BIN chunk at offset ${offset}`]);
      if (chunks !== 1) return fail([`GLB BIN chunk at offset ${offset} is not the second chunk`]);
      hasBin = true;
      binLength = chunkLen;
    }
    chunks++;
    offset += 8 + chunkLen;
  }
  if (!json) return fail(['GLB JSON chunk missing']);
  if (!json.asset?.version) return fail(['GLB JSON missing asset.version']);
  // The embedded buffer is buffers[0] without a uri; it must actually
  // be carried by the BIN chunk (padding may add up to 3 bytes).
  const embedded = json.buffers?.[0];
  if (embedded && !embedded.uri) {
    if (!hasBin && (embedded.byteLength ?? 0) > 0) {
      return fail([`GLB declares an embedded buffer of ${embedded.byteLength} bytes but has no BIN chunk`]);
    }
    if (hasBin && (embedded.byteLength ?? 0) > binLength) {
      return fail([`GLB embedded buffer byteLength ${embedded.byteLength} exceeds BIN chunk length ${binLength}`]);
    }
  }
  const { metadata, errors } = gltfMetadata(json, binLength);
  const anim = animationChecks(bytes);
  const allErrors = [...errors, ...anim.errors];
  const merged = { ...metadata, ...anim.metadata, chunks, binLength };
  if (allErrors.length > 0) return fail(allErrors, merged, gltfDeps(json));
  return pass({ ...merged, gltfVersion: json.asset.version }, gltfDeps(json), anim.warnings);
}

function validateGltf(bytes: Uint8Array): ValidationResult {
  let json: GltfJson;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes)) as GltfJson;
  } catch {
    return fail(['glTF file is not valid JSON']);
  }
  if (!json.asset?.version) return fail(['glTF missing asset.version']);
  const { metadata, errors } = gltfMetadata(json, 0);
  const anim = animationChecks(bytes);
  const allErrors = [...errors, ...anim.errors];
  const merged = { ...metadata, ...anim.metadata };
  if (allErrors.length > 0) return fail(allErrors, merged, gltfDeps(json));
  return pass({ ...merged, gltfVersion: json.asset.version }, gltfDeps(json), anim.warnings);
}

// ---- OBJ -------------------------------------------------------------------

function validateObj(bytes: Uint8Array): ValidationResult {
  const text = new TextDecoder().decode(bytes);
  const lines = text.split(/\r?\n/);
  let v = 0, vn = 0, vt = 0, faces = 0;
  const deps: string[] = [];
  const errors: string[] = [];
  // Mirror parseObj (packages/modeling) so validation and import agree:
  // statements are whitespace-separated (tabs included), every face index
  // field (position/uv/normal) is a strict integer, and both positive and
  // negative-relative indices must land inside what is defined so far.
  const checkIndex = (raw: string, count: number, kind: string, lineNo: number, token: string): void => {
    if (!/^[+-]?\d+$/.test(raw) || Number(raw) === 0) {
      errors.push(`face at line ${lineNo} has invalid ${kind} index "${token}"`);
      return;
    }
    const idx = Number(raw);
    if (Math.abs(idx) > count) {
      errors.push(`face at line ${lineNo} references ${kind} ${idx} but only ${count} defined so far`);
    }
  };
  // Coordinate fields mirror parseObj's finiteFields: v/vn need three
  // finite numbers (a 4th w field is ignored there and here), vt needs
  // a finite u and, when present, a finite v. Malformed coordinates
  // used to count as defined here and only fail inside the importer.
  const checkCoords = (parts: string[], count: number, kind: string, lineNo: number, line: string): void => {
    const values = parts.slice(1, 1 + count).map(Number);
    if (values.length < count || !values.every(Number.isFinite)) {
      errors.push(`${kind} at line ${lineNo} has invalid coordinates "${line}"`);
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const head = parts[0]!;
    if (head === 'v') { v++; checkCoords(parts, 3, 'vertex', i + 1, line); }
    else if (head === 'vn') { vn++; checkCoords(parts, 3, 'normal', i + 1, line); }
    else if (head === 'vt') {
      vt++;
      if (parts.length < 2) errors.push(`uv at line ${i + 1} has invalid coordinates "${line}"`);
      else checkCoords(parts, Math.min(2, parts.length - 1), 'uv', i + 1, line);
    }
    else if (head === 'mtllib') deps.push(...parts.slice(1));
    else if (head === 'f') {
      faces++;
      const verts = parts.slice(1);
      if (verts.length < 3) { errors.push(`face at line ${i + 1} has fewer than 3 vertices`); continue; }
      for (const p of verts) {
        const fields = p.split('/');
        if (fields.length > 3) { errors.push(`face at line ${i + 1} has invalid vertex "${p}"`); continue; }
        checkIndex(fields[0]!, v, 'vertex', i + 1, p);
        if (fields[1]) checkIndex(fields[1], vt, 'uv', i + 1, p);
        if (fields[2]) checkIndex(fields[2], vn, 'normal', i + 1, p);
      }
    }
  }
  if (v === 0) errors.push('OBJ contains no vertices');
  if (faces === 0) errors.push('OBJ contains no faces');
  if (errors.length > 0) return fail(errors.slice(0, 8), { vertices: v, faces }, deps);
  return pass({ vertices: v, normals: vn, uvs: vt, faces, triangles: faces }, deps);
}

// ---- STL -------------------------------------------------------------------

function validateStl(bytes: Uint8Array): ValidationResult {
  // Binary detection first, mirroring parseStl: a binary STL whose
  // 80-byte header happens to start with "solid" and contain "facet"
  // is binary, not ASCII (the classic STL ambiguity).
  const dvHead = bytes.length >= 84
    ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : null;
  const sizeMatchesBinary = dvHead !== null
    && 84 + dvHead.getUint32(80, true) * 50 === bytes.length;
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 512));
  if (!sizeMatchesBinary && text.trimStart().startsWith('solid')) {
    const full = new TextDecoder().decode(bytes);
    if (!full.includes('endsolid')) return fail(['ASCII STL missing endsolid']);
    // Mirror parseStl: every vertex line needs three finite
    // coordinates, and facets must be complete (exactly three
    // vertices each). Previously only facet/endsolid presence was
    // checked, so NaN coordinates and truncated facets passed
    // validation and only failed (or silently regrouped) at import.
    const errors: string[] = [];
    let facets = 0;
    let vertices = 0;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const lines = full.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i]!.trim().split(/\s+/);
      if (parts[0] === 'facet') facets++;
      else if (parts[0] === 'vertex') {
        vertices++;
        const values = parts.slice(1, 4).map(Number);
        if (values.length < 3 || !values.every(Number.isFinite)) {
          errors.push(`ASCII STL vertex at line ${i + 1} has invalid coordinates "${lines[i]!.trim()}"`);
          continue;
        }
        for (let a = 0; a < 3; a++) {
          min[a] = Math.min(min[a]!, values[a]!);
          max[a] = Math.max(max[a]!, values[a]!);
        }
      }
    }
    if (facets === 0) return fail(['ASCII STL contains no facets']);
    if (vertices !== facets * 3) {
      errors.push(`ASCII STL has ${facets} facets but ${vertices} vertices (expected ${facets * 3}, three per facet)`);
    }
    if (errors.length > 0) return fail(errors.slice(0, 8), { triangles: facets, ascii: true });
    return pass({ triangles: facets, vertices, ascii: true, bounds: { min, max } });
  }
  if (bytes.length < 84) return fail(['STL too small']);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triCount = dv.getUint32(80, true);
  const expected = 84 + triCount * 50;
  if (expected !== bytes.length) return fail([`binary STL size mismatch: ${triCount} triangles expect ${expected} bytes, got ${bytes.length}`]);
  if (triCount === 0) return fail(['binary STL has zero triangles']);
  // Bounds from first pass over vertices
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < triCount; t++) {
    const base = 84 + t * 50 + 12;
    for (let vert = 0; vert < 3; vert++) {
      for (let a = 0; a < 3; a++) {
        const val = dv.getFloat32(base + vert * 12 + a * 4, true);
        if (!Number.isFinite(val)) return fail([`STL triangle ${t} has non-finite coordinate`]);
        min[a] = Math.min(min[a]!, val);
        max[a] = Math.max(max[a]!, val);
      }
    }
  }
  return pass({ triangles: triCount, vertices: triCount * 3, bounds: { min, max } });
}

// ---- Images ------------------------------------------------------------------

function validatePng(bytes: Uint8Array): ValidationResult {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 33 || !sig.every((b, i) => bytes[i] === b)) return fail(['PNG signature invalid']);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdrLen = dv.getUint32(8, false);
  const ihdrType = new TextDecoder().decode(bytes.subarray(12, 16));
  if (ihdrType !== 'IHDR' || ihdrLen !== 13) return fail(['PNG first chunk is not IHDR']);
  const storedCrc = dv.getUint32(16 + 13, false);
  const computed = crc32(bytes.subarray(12, 16 + 13));
  if (storedCrc !== computed) return fail(['PNG IHDR CRC mismatch (corrupted header)']);
  const width = dv.getUint32(16, false);
  const height = dv.getUint32(20, false);
  const bitDepth = bytes[24]!;
  const colorType = bytes[25]!;
  if (width === 0 || height === 0) return fail(['PNG has zero dimension']);
  if (![1, 2, 4, 8, 16].includes(bitDepth)) return fail([`PNG invalid bit depth ${bitDepth}`]);
  if (![0, 2, 3, 4, 6].includes(colorType)) return fail([`PNG invalid color type ${colorType}`]);
  // Bit depth legality depends on color type (PNG spec table 11.1):
  // grayscale takes any depth, palette at most 8, the rest 8 or 16.
  // Previously e.g. truecolor at depth 1 passed validation and only
  // failed (or rendered garbage) at decode time.
  const legalDepths: Record<number, number[]> = {
    0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16],
  };
  if (!legalDepths[colorType]!.includes(bitDepth)) {
    return fail([`PNG bit depth ${bitDepth} is not legal for color type ${colorType}`]);
  }
  // Compression and filter methods are defined as 0 only; interlace
  // is 0 (none) or 1 (Adam7). Anything else is not a decodable PNG.
  if (bytes[26] !== 0) return fail([`PNG invalid compression method ${bytes[26]}`]);
  if (bytes[27] !== 0) return fail([`PNG invalid filter method ${bytes[27]}`]);
  if (bytes[28] !== 0 && bytes[28] !== 1) return fail([`PNG invalid interlace method ${bytes[28]}`]);
  // Walk chunks to IEND, checking every chunk's CRC (previously only
  // IHDR was checked, so a corrupted IDAT passed) and requiring the
  // image data to actually be present: an IHDR+IEND file with no
  // IDAT, or a palette image with no PLTE, previously passed.
  let offset = 8;
  let sawIend = false;
  let sawIdat = false;
  let sawPlte = false;
  let sawTrns = false;
  while (offset + 12 <= bytes.length) {
    const len = dv.getUint32(offset, false);
    const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
    if (offset + 12 + len > bytes.length) return fail([`PNG chunk ${type} overruns file`]);
    const chunkCrc = dv.getUint32(offset + 8 + len, false);
    if (chunkCrc !== crc32(bytes.subarray(offset + 4, offset + 8 + len))) {
      return fail([`PNG chunk ${type} CRC mismatch (corrupted)`]);
    }
    if (type === 'IHDR' && offset !== 8) return fail(['PNG has a second IHDR chunk']);
    if (type === 'PLTE') {
      if (len === 0 || len % 3 !== 0) return fail([`PNG PLTE length ${len} is not a positive multiple of 3`]);
      sawPlte = true;
    }
    if (type === 'tRNS') sawTrns = true;
    if (type === 'IDAT') {
      if (colorType === 3 && !sawPlte) return fail(['PNG palette image (color type 3) has IDAT before any PLTE']);
      sawIdat = true;
    }
    if (type === 'IEND') {
      if (len !== 0) return fail([`PNG IEND chunk has non-zero length ${len}`]);
      sawIend = true;
      break;
    }
    offset += 12 + len;
  }
  if (!sawIend) return fail(['PNG missing IEND (truncated)']);
  if (!sawIdat) return fail(['PNG has no IDAT chunk (no image data)']);
  return pass({
    width, height, bitDepth, colorType,
    // tRNS gives grayscale/truecolor/palette images an alpha channel too.
    hasAlpha: colorType === 4 || colorType === 6 || sawTrns,
  });
}

function validateJpeg(bytes: Uint8Array): ValidationResult {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return fail(['JPEG SOI marker missing']);
  let offset = 2;
  while (offset + 2 <= bytes.length) {
    if (bytes[offset] !== 0xff) return fail([`JPEG marker expected at offset ${offset}`]);
    // Any number of 0xFF fill bytes may precede a marker; they are
    // padding, not a segment (previously read as a length and the
    // file was rejected as overrunning).
    let markerAt = offset + 1;
    while (markerAt < bytes.length && bytes[markerAt] === 0xff) markerAt++;
    if (markerAt >= bytes.length) break;
    const marker = bytes[markerAt]!;
    if (marker === 0x00) return fail([`JPEG stuffed 0xFF00 outside scan data at offset ${offset}`]);
    if (marker === 0xd9) break; // EOI
    // TEM and RST0-7 are standalone markers with no length field.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset = markerAt + 1; continue; }
    // SOS starts entropy-coded scan data: a frame header must have
    // appeared by now, and marker-like bytes inside the scan are not
    // segments (a fake SOF there previously passed validation).
    if (marker === 0xda) return fail(['JPEG SOS marker before any SOF frame header']);
    if (markerAt + 3 > bytes.length) return fail([`JPEG segment at ${offset} overruns file`]);
    const len = (bytes[markerAt + 1]! << 8) | bytes[markerAt + 2]!;
    if (len < 2 || markerAt + 1 + len > bytes.length) return fail([`JPEG segment at ${offset} overruns file`]);
    if (marker >= 0xc0 && marker <= 0xc3) {
      // SOF payload: precision(1) height(2) width(2) components(1),
      // then 3 bytes per component; len includes its own 2 bytes.
      // A shorter segment previously read dimensions from the bytes
      // after it and passed with garbage metadata.
      if (len < 8) return fail([`JPEG SOF segment too small (${len} bytes, need at least 8)`]);
      const height = (bytes[markerAt + 4]! << 8) | bytes[markerAt + 5]!;
      const width = (bytes[markerAt + 6]! << 8) | bytes[markerAt + 7]!;
      const components = bytes[markerAt + 8]!;
      if (width === 0 || height === 0) return fail(['JPEG has zero dimension']);
      if (components === 0) return fail(['JPEG SOF declares zero components']);
      if (len !== 8 + components * 3) {
        return fail([`JPEG SOF segment length ${len} does not match ${components} components (expected ${8 + components * 3})`]);
      }
      return pass({ width, height, components, progressive: marker === 0xc2 });
    }
    offset = markerAt + 1 + len;
  }
  return fail(['JPEG SOF marker not found']);
}

// ---- Audio -------------------------------------------------------------------

// WebP: RIFF/WEBP container; first chunk VP8 (lossy), VP8L (lossless) or
// VP8X (extended). Validates container size, chunk bounds and extracts
// canvas dimensions from the bitstream header (no full decode).
function validateWebp(bytes: Uint8Array): ValidationResult {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 16));
  if (bytes.length < 21 || !text.startsWith('RIFF') || text.slice(8, 12) !== 'WEBP') {
    return fail(['WebP RIFF/WEBP header missing']);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffSize = dv.getUint32(4, true);
  const riffEnd = 8 + riffSize;
  if (riffEnd > bytes.length) return fail([`WebP RIFF size ${riffEnd} exceeds file length ${bytes.length} (truncated)`]);
  if (riffEnd < 20) return fail(['WebP RIFF chunk too small to hold a first chunk']);
  // Walk every chunk inside the RIFF bounds (previously only the
  // first chunk was looked at, checked against the file length
  // rather than the RIFF size): a chunk overrunning the RIFF, a
  // truncated trailing chunk header, and a VP8X canvas with no
  // image data after it all passed validation.
  const chunks: { fourcc: string; size: number; dataAt: number }[] = [];
  let offset = 12;
  while (offset + 8 <= riffEnd) {
    const fourcc = new TextDecoder().decode(bytes.subarray(offset, offset + 4));
    const size = dv.getUint32(offset + 4, true);
    if (size > riffEnd - offset - 8) {
      return fail([`WebP ${fourcc} chunk overruns RIFF bounds (declared ${size} bytes, ${riffEnd - offset - 8} remain)`]);
    }
    chunks.push({ fourcc, size, dataAt: offset + 8 });
    offset += 8 + size + (size % 2);
  }
  if (offset < riffEnd) return fail([`WebP truncated chunk header at offset ${offset} (${riffEnd - offset} bytes left in RIFF)`]);
  const first = chunks[0]!;
  const fourcc = first.fourcc;
  const chunkSize = first.size;
  let width = 0, height = 0, hasAlpha = false, animated = false;
  if (fourcc === 'VP8 ') {
    // Lossy: 3-byte frame tag, 3-byte start code 9d 01 2a, then 14-bit dims.
    // The chunk itself must hold that header: previously a chunkSize
    // smaller than the header still passed by reading the bytes of
    // whatever followed the chunk.
    if (chunkSize < 10) return fail([`WebP VP8 chunk too small (${chunkSize} bytes, need at least 10 for the frame header)`]);
    // Frame tag bit 0: 0 = key frame. A still image whose first
    // frame is an interframe has nothing to decode from.
    if ((bytes[20]! & 1) !== 0) return fail(['WebP VP8 first frame is not a key frame']);
    if (!(bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a)) return fail(['WebP VP8 start code invalid']);
    width = dv.getUint16(26, true) & 0x3fff;
    height = dv.getUint16(28, true) & 0x3fff;
  } else if (fourcc === 'VP8L') {
    // Lossless: 1-byte signature 0x2f, then 14-bit (width-1),(height-1), alpha+version.
    if (chunkSize < 5) return fail([`WebP VP8L chunk too small (${chunkSize} bytes, need at least 5 for the header)`]);
    if (bytes[20] !== 0x2f) return fail(['WebP VP8L signature invalid']);
    const bits = dv.getUint32(21, true);
    width = (bits & 0x3fff) + 1;
    height = ((bits >> 14) & 0x3fff) + 1;
    hasAlpha = ((bits >> 28) & 1) === 1;
    // The 3 version bits must be 0; any other value is not a
    // decodable VP8L stream.
    const version = (bits >> 29) & 0x7;
    if (version !== 0) return fail([`WebP VP8L version ${version} unsupported (must be 0)`]);
  } else if (fourcc === 'VP8X') {
    // Extended: flags byte (Rsv|I|L|E|A|R), 3 reserved, 24-bit (w-1),(h-1).
    if (chunkSize !== 10) return fail([`WebP VP8X chunk size ${chunkSize} invalid (must be exactly 10)`]);
    const flags = bytes[20]!;
    if ((flags & 0xc1) !== 0) return fail([`WebP VP8X reserved flag bits set (flags 0x${flags.toString(16)})`]);
    hasAlpha = (flags & 0x10) !== 0;
    animated = (flags & 0x02) !== 0;
    width = (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) + 1;
    height = (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) + 1;
    // VP8X is only a canvas declaration: the actual image must
    // follow (VP8/VP8L, optionally with ALPH), or, for animated
    // files, an ANIM chunk plus at least one ANMF frame. A lone
    // VP8X previously passed with dimensions but no image at all.
    const rest = chunks.slice(1).map((c) => c.fourcc);
    if (animated) {
      if (!rest.includes('ANIM') || !rest.includes('ANMF')) {
        return fail(['WebP VP8X declares animation but has no ANIM/ANMF frame data']);
      }
    } else if (!rest.includes('VP8 ') && !rest.includes('VP8L')) {
      return fail(['WebP VP8X canvas has no VP8/VP8L image chunk']);
    }
  } else {
    return fail([`WebP first chunk ${fourcc} is not VP8/VP8L/VP8X`]);
  }
  if (width === 0 || height === 0) return fail(['WebP has zero dimension']);
  return pass({ width, height, codec: fourcc.trim(), hasAlpha, animated });
}

function validateWav(bytes: Uint8Array): ValidationResult {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 64));
  if (!text.startsWith('RIFF') || text.slice(8, 12) !== 'WAVE') return fail(['WAV RIFF/WAVE header missing']);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The RIFF size bounds the chunk walk (previously it was ignored:
  // a file truncated relative to its declared RIFF size passed as
  // long as the chunks present fit, and chunks past the declared
  // RIFF end were read as if part of the stream). Streaming
  // recorders leave 0xFFFFFFFF as a placeholder; that means "to EOF".
  const riffSize = dv.getUint32(4, true);
  const riffEnd = riffSize === 0xffffffff ? bytes.length : 8 + riffSize;
  if (riffEnd > bytes.length) {
    return fail([`WAV RIFF size ${riffEnd} exceeds file length ${bytes.length} (truncated)`]);
  }
  if (riffEnd < 12) return fail(['WAV RIFF chunk too small to hold WAVE form type']);
  let offset = 12;
  let fmt: { channels: number; sampleRate: number; bitsPerSample: number; audioFormat: number; byteRate: number; blockAlign: number } | null = null;
  let dataBytes: number | null = null;
  while (offset + 8 <= riffEnd) {
    const id = new TextDecoder().decode(bytes.subarray(offset, offset + 4));
    const size = dv.getUint32(offset + 4, true);
    // Every chunk must fit inside the RIFF bounds: previously only
    // `data` was bounds-checked, so a truncated `fmt ` threw a
    // DataView RangeError out of the validator, a short `fmt ` read
    // its fields from the following chunk's header, and an
    // overrunning unknown chunk silently hid every chunk after it.
    if (size > riffEnd - offset - 8) return fail([`WAV chunk '${id}' truncated (declared ${size} bytes, ${riffEnd - offset - 8} remain in RIFF)`]);
    if (id === 'fmt ') {
      // A second fmt/data silently overwrote the first, so the
      // reported metadata could describe a different stream than
      // the audio actually present.
      if (fmt) return fail(['WAV has a second fmt chunk']);
      if (size < 16) return fail([`WAV fmt chunk too small (${size} bytes, need at least 16)`]);
      fmt = {
        audioFormat: dv.getUint16(offset + 8, true),
        channels: dv.getUint16(offset + 10, true),
        sampleRate: dv.getUint32(offset + 12, true),
        byteRate: dv.getUint32(offset + 16, true),
        blockAlign: dv.getUint16(offset + 20, true),
        bitsPerSample: dv.getUint16(offset + 22, true),
      };
    } else if (id === 'data') {
      if (dataBytes !== null) return fail(['WAV has a second data chunk']);
      dataBytes = size;
    }
    offset += 8 + size + (size % 2);
  }
  if (offset < riffEnd) return fail([`WAV truncated chunk header at offset ${offset} (${riffEnd - offset} bytes left in RIFF)`]);
  if (!fmt) return fail(['WAV fmt chunk missing']);
  if (fmt.channels === 0 || fmt.sampleRate === 0 || fmt.bitsPerSample === 0) {
    return fail([`WAV has zero channels/sampleRate/bitsPerSample (${fmt.channels}/${fmt.sampleRate}/${fmt.bitsPerSample})`]);
  }
  if (dataBytes === null) return fail(['WAV data chunk missing']);
  if (dataBytes === 0) return fail(['WAV data chunk is empty (no audio samples)']);
  // For uncompressed PCM (1) and IEEE float (3) the fmt arithmetic
  // is fully determined; a mismatch means players compute a wrong
  // duration/stride and the data ends mid-frame. Compressed formats
  // (ADPCM etc.) legitimately differ, so they are not held to this.
  if (fmt.audioFormat === 1 || fmt.audioFormat === 3) {
    const expectedBlockAlign = fmt.channels * Math.ceil(fmt.bitsPerSample / 8);
    if (fmt.blockAlign !== expectedBlockAlign) {
      return fail([`WAV blockAlign ${fmt.blockAlign} does not match ${fmt.channels} channels x ${fmt.bitsPerSample} bits (expected ${expectedBlockAlign})`]);
    }
    if (fmt.byteRate !== fmt.sampleRate * fmt.blockAlign) {
      return fail([`WAV byteRate ${fmt.byteRate} does not match sampleRate x blockAlign (expected ${fmt.sampleRate * fmt.blockAlign})`]);
    }
    if (dataBytes % fmt.blockAlign !== 0) {
      return fail([`WAV data chunk ${dataBytes} bytes is not a whole number of ${fmt.blockAlign}-byte sample frames`]);
    }
  }
  const bytesPerSec = fmt.sampleRate * fmt.channels * (fmt.bitsPerSample / 8);
  const durationSec = bytesPerSec > 0 ? dataBytes / bytesPerSec : 0;
  return pass({ ...fmt, durationSec: Math.round(durationSec * 1000) / 1000, dataBytes });
}

// MPEG audio bitrates (kbps) by version group and layer, index 1..14.
const MP3_BITRATES: Record<string, number[]> = {
  '1-1': [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_SAMPLE_RATES: Record<number, number[]> = {
  3: [44100, 48000, 32000], // MPEG-1
  2: [22050, 24000, 16000], // MPEG-2
  0: [11025, 12000, 8000], // MPEG-2.5
};

function validateMp3(bytes: Uint8Array): ValidationResult {
  let offset = 0;
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    if (bytes.length < 10) return fail(['MP3 ID3 header truncated']);
    // ID3v2 size is synchsafe: every byte must have its high bit clear.
    for (let i = 6; i < 10; i++) {
      if ((bytes[i]! & 0x80) !== 0) return fail(['MP3 ID3 size is not synchsafe']);
    }
    const size = (bytes[6]! << 21) | (bytes[7]! << 14) | (bytes[8]! << 7) | bytes[9]!;
    offset = 10 + size + ((bytes[5]! & 0x10) !== 0 ? 10 : 0); // optional footer
    if (offset > bytes.length) return fail(['MP3 ID3 tag overruns file']);
  }
  // Walk every frame (previously a single sync anywhere passed, so a
  // truncated download or a stray 0xFFEx in junk data validated): each
  // header must decode to a real bitrate/sample-rate, each frame must
  // fit, and frames must run consecutively to EOF (an ID3v1 trailer
  // is allowed). Frame length follows the MPEG formulas.
  const parseHeader = (at: number) => {
    if (at + 4 > bytes.length) return null;
    if (bytes[at] !== 0xff || (bytes[at + 1]! & 0xe0) !== 0xe0) return null;
    const versionBits = (bytes[at + 1]! >> 3) & 0x3;
    const layerBits = (bytes[at + 1]! >> 1) & 0x3;
    if (versionBits === 1 || layerBits === 0) return null;
    const layer = 4 - layerBits;
    const bitrateIndex = (bytes[at + 2]! >> 4) & 0xf;
    const sampleRateIndex = (bytes[at + 2]! >> 2) & 0x3;
    if (bitrateIndex === 0 || bitrateIndex === 15 || sampleRateIndex === 3) return null;
    const bitrateKbps = MP3_BITRATES[`${versionBits === 3 ? 1 : 2}-${layer}`]![bitrateIndex - 1]!;
    const sampleRate = MP3_SAMPLE_RATES[versionBits]![sampleRateIndex]!;
    const padding = (bytes[at + 2]! >> 1) & 0x1;
    const bitrate = bitrateKbps * 1000;
    const frameLength = layer === 1
      ? (Math.floor((12 * bitrate) / sampleRate) + padding) * 4
      : Math.floor(((layer === 3 && versionBits !== 3 ? 72 : 144) * bitrate) / sampleRate) + padding;
    const samples = layer === 1 ? 384 : layer === 2 || versionBits === 3 ? 1152 : 576;
    const channels = ((bytes[at + 3]! >> 6) & 0x3) === 3 ? 1 : 2;
    return { frameLength, samples, sampleRate, bitrateKbps, channels };
  };
  // First frame may follow a short run of zero padding after the tag;
  // a sync buried in non-zero junk is not a frame start.
  let start = -1;
  for (let i = offset; i + 4 <= bytes.length && i < offset + 1024; i++) {
    if (!parseHeader(i)) continue;
    let paddingOnly = true;
    for (let j = offset; j < i; j++) if (bytes[j] !== 0) { paddingOnly = false; break; }
    if (paddingOnly) { start = i; break; }
  }
  if (start < 0) return fail(['MP3 frame sync not found']);
  let frames = 0;
  let durationSec = 0;
  let first: ReturnType<typeof parseHeader> = null;
  let at = start;
  while (at < bytes.length) {
    // ID3v1 trailer: 128 bytes starting with "TAG".
    if (bytes.length - at === 128 && bytes[at] === 0x54 && bytes[at + 1] === 0x41 && bytes[at + 2] === 0x47) break;
    const header = parseHeader(at);
    if (!header) return fail([`MP3 frame header invalid at offset ${at} (frame ${frames})`]);
    if (at + header.frameLength > bytes.length) {
      return fail([`MP3 frame ${frames} at offset ${at} overruns file (truncated)`]);
    }
    first ??= header;
    durationSec += header.samples / header.sampleRate;
    frames++;
    at += header.frameLength;
  }
  if (frames === 0) return fail(['MP3 contains no audio frames']);
  return pass({
    frameOffset: start,
    hasId3: offset > 0,
    frames,
    durationSec: Math.round(durationSec * 1000) / 1000,
    sampleRate: first!.sampleRate,
    channels: first!.channels,
    bitrateKbps: first!.bitrateKbps,
  });
}

// Ogg page CRC: polynomial 0x04c11db7, non-reflected, init 0 — not
// the reflected IEEE CRC32 used by PNG/ZIP.
const OGG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let k = 0; k < 8; k++) r = (r & 0x80000000) !== 0 ? (r << 1) ^ 0x04c11db7 : r << 1;
    table[i] = r >>> 0;
  }
  return table;
})();

function validateOgg(bytes: Uint8Array): ValidationResult {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Walk every page (previously only the first capture pattern was
  // checked, so a truncated download or a corrupted later page
  // passed): each page header/segment table/payload must fit, the
  // page CRC must match, sequence numbers must advance per stream,
  // and the file must end on an end-of-stream page.
  let offset = 0;
  let pages = 0;
  let codec = 'unknown';
  let lastHeaderType = 0;
  const nextSeq = new Map<number, number>();
  while (offset < bytes.length) {
    if (bytes.length - offset < 27) return fail([`OGG truncated page header at offset ${offset}`]);
    if (!(bytes[offset] === 0x4f && bytes[offset + 1] === 0x67 && bytes[offset + 2] === 0x67 && bytes[offset + 3] === 0x53)) {
      return fail([`OGG capture pattern missing at offset ${offset}`]);
    }
    const version = bytes[offset + 4]!;
    if (version !== 0) return fail([`OGG page at offset ${offset} has unsupported version ${version}`]);
    const headerType = bytes[offset + 5]!;
    if ((headerType & ~0x07) !== 0) return fail([`OGG page at offset ${offset} has reserved header-type bits set (0x${headerType.toString(16)})`]);
    const serial = dv.getUint32(offset + 14, true);
    const sequence = dv.getUint32(offset + 18, true);
    const storedCrc = dv.getUint32(offset + 22, true);
    const segmentCount = bytes[offset + 26]!;
    if (bytes.length - offset < 27 + segmentCount) {
      return fail([`OGG page at offset ${offset} segment table overruns file`]);
    }
    let payloadLength = 0;
    for (let i = 0; i < segmentCount; i++) payloadLength += bytes[offset + 27 + i]!;
    const pageLength = 27 + segmentCount + payloadLength;
    if (pageLength > bytes.length - offset) {
      return fail([`OGG page at offset ${offset} overruns file (declared ${pageLength} bytes, ${bytes.length - offset} remain)`]);
    }
    let crc = 0;
    for (let i = 0; i < pageLength; i++) {
      const b = i >= 22 && i < 26 ? 0 : bytes[offset + i]!;
      crc = ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ b) & 0xff]!) >>> 0;
    }
    if (crc !== storedCrc) return fail([`OGG page ${pages} at offset ${offset} CRC mismatch (corrupted)`]);
    const expected = nextSeq.get(serial);
    if (expected === undefined) {
      if ((headerType & 0x02) === 0) return fail([`OGG stream ${serial} first page lacks beginning-of-stream flag`]);
    } else if (sequence !== expected) {
      return fail([`OGG stream ${serial} page sequence ${sequence}, expected ${expected} (missing or reordered page)`]);
    }
    nextSeq.set(serial, sequence + 1);
    if (pages === 0) {
      const payloadAt = offset + 27 + segmentCount;
      const head = new TextDecoder('latin1').decode(bytes.subarray(payloadAt, Math.min(payloadAt + 8, offset + pageLength)));
      if (head.startsWith('OpusHead')) codec = 'opus';
      else if (head.startsWith('\x01vorbis')) codec = 'vorbis';
    }
    lastHeaderType = headerType;
    pages++;
    offset += pageLength;
  }
  if (pages === 0) return fail(['OGG contains no pages']);
  if ((lastHeaderType & 0x04) === 0) return fail(['OGG last page lacks end-of-stream flag (truncated)']);
  return pass({ codec, pages, streams: nextSeq.size });
}

// ---- video (WebM / MP4): container header validation; decode by runtime ----

function validateWebm(bytes: Uint8Array): ValidationResult {
  // Walk the EBML structure (previously the magic bytes, the string
  // "webm" anywhere in the first 512 bytes, and a Segment ID anywhere
  // in the first 4 KiB passed — a truncated or header-only file
  // validated): the EBML header must parse and declare DocType
  // "webm", a Segment must follow it, and the segment's top-level
  // elements must land exactly, carrying Tracks and at least one
  // Cluster with media data.
  const readVint = (at: number, keepMarker: boolean): { value: number; length: number; unknown: boolean } | null => {
    if (at >= bytes.length) return null;
    const first = bytes[at]!;
    if (first === 0) return null;
    let length = 1;
    for (let mask = 0x80; (first & mask) === 0; mask >>= 1) length++;
    if (length > 8 || at + length > bytes.length) return null;
    let value = keepMarker ? first : first & (0xff >> length);
    let unknown = !keepMarker && value === (0xff >> length);
    for (let i = 1; i < length; i++) {
      value = value * 256 + bytes[at + i]!;
      if (bytes[at + i] !== 0xff) unknown = false;
    }
    return { value, length, unknown };
  };
  const readElement = (at: number, limit: number) => {
    const id = readVint(at, true);
    if (!id) return null;
    const size = readVint(at + id.length, false);
    if (!size) return null;
    const headerLength = id.length + size.length;
    return { id: id.value, size: size.value, unknownSize: size.unknown, headerLength, dataAt: at + headerLength, limit };
  };
  const header = readElement(0, bytes.length);
  if (!header || header.id !== 0x1a45dfa3) return fail(['WebM EBML magic missing']);
  if (header.unknownSize || header.dataAt + header.size > bytes.length) {
    return fail(['WebM EBML header overruns file']);
  }
  const headerEnd = header.dataAt + header.size;
  let docType: string | null = null;
  for (let at = header.dataAt; at < headerEnd;) {
    const child = readElement(at, headerEnd);
    if (!child || child.unknownSize || child.dataAt + child.size > headerEnd) {
      return fail([`WebM EBML header element malformed at offset ${at}`]);
    }
    if (child.id === 0x4282) {
      docType = new TextDecoder('utf-8', { fatal: false })
        .decode(bytes.subarray(child.dataAt, child.dataAt + child.size));
    }
    at = child.dataAt + child.size;
  }
  if (docType !== 'webm') {
    return fail([`EBML DocType is ${docType === null ? 'missing' : `"${docType}"`}, not "webm" (Matroska is not browser-playable)`]);
  }
  const segment = readElement(headerEnd, bytes.length);
  if (!segment || segment.id !== 0x18538067) return fail(['WebM Segment element missing after EBML header']);
  const segmentEnd = segment.unknownSize ? bytes.length : segment.dataAt + segment.size;
  if (segmentEnd > bytes.length) return fail(['WebM Segment overruns file (truncated)']);
  let hasTracks = false;
  let clusters = 0;
  let mediaBytes = 0;
  for (let at = segment.dataAt; at < segmentEnd;) {
    const child = readElement(at, segmentEnd);
    if (!child) return fail([`WebM segment element malformed at offset ${at}`]);
    if (child.id === 0x1654ae6b) hasTracks = true; // Tracks
    if (child.id === 0x1f43b675) { // Cluster
      clusters++;
      mediaBytes += child.unknownSize ? segmentEnd - child.dataAt : child.size;
    }
    if (child.unknownSize) {
      // Only Segment/Cluster may carry unknown size; it runs to the
      // end of the segment, so nothing may follow it.
      if (child.id !== 0x1f43b675) return fail([`WebM element at offset ${at} has unknown size`]);
      at = segmentEnd;
    } else {
      if (child.dataAt + child.size > segmentEnd) {
        return fail([`WebM element at offset ${at} overruns segment (truncated)`]);
      }
      at = child.dataAt + child.size;
    }
  }
  if (!hasTracks) return fail(['WebM Tracks element missing']);
  if (clusters === 0 || mediaBytes === 0) return fail(['WebM has no Cluster media data']);
  return pass({ container: 'webm', bytes: bytes.length, clusters });
}

function validateMp4(bytes: Uint8Array): ValidationResult {
  if (bytes.length < 16) return fail(['MP4 ftyp box truncated']);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const typeAt = (offset: number) => new TextDecoder('latin1').decode(bytes.subarray(offset + 4, offset + 8));
  if (typeAt(0) !== 'ftyp') return fail(['MP4 ftyp box missing']);
  // Walk every top-level box: each declared size (32-bit, 64-bit largesize,
  // or 0 = extends to EOF) must land exactly on the next box or EOF, so a
  // truncated download or zero padding cannot pass on the ftyp alone.
  let offset = 0;
  let boxes = 0;
  let moovAt = -1;
  let mediaAt = -1;
  let ftypHeaderSize = 8;
  while (offset < bytes.length) {
    if (bytes.length - offset < 8) return fail([`MP4 truncated box header at offset ${offset}`]);
    const type = typeAt(offset);
    for (let i = 0; i < 4; i++) {
      const b = bytes[offset + 4 + i]!;
      if (!((b >= 0x20 && b <= 0x7e) || b === 0xa9)) return fail([`MP4 box type at offset ${offset} is not printable`]);
    }
    const size32 = dv.getUint32(offset);
    let headerSize = 8;
    let size: number;
    if (size32 === 1) {
      headerSize = 16;
      if (bytes.length - offset < 16) return fail([`MP4 largesize box header truncated at offset ${offset}`]);
      const large = dv.getBigUint64(offset + 8);
      if (large > BigInt(bytes.length)) return fail([`MP4 ${type} box at offset ${offset} overruns file`]);
      size = Number(large);
    } else if (size32 === 0) {
      size = bytes.length - offset; // extends to EOF; only valid as the last box
    } else {
      size = size32;
    }
    if (size < headerSize) return fail([`MP4 ${type} box size ${size} smaller than its header at offset ${offset}`]);
    if (offset + size > bytes.length) return fail([`MP4 ${type} box at offset ${offset} overruns file`]);
    if (boxes === 0) {
      ftypHeaderSize = headerSize;
      // ftyp payload: major brand (4) + minor version (4) + compatible
      // brands (4 each); a partial brand means the header was cut short.
      if (size - headerSize < 8 || (size - headerSize) % 4 !== 0) {
        return fail([`MP4 ftyp box size ${size} does not hold whole brands`]);
      }
    }
    if (type === 'moov' && moovAt < 0) moovAt = offset;
    if ((type === 'mdat' && size > headerSize) || type === 'moof') {
      if (mediaAt < 0) mediaAt = offset;
    }
    boxes++;
    offset += size;
  }
  if (moovAt < 0) return fail(['MP4 moov box missing (no movie metadata)']);
  if (mediaAt < 0) return fail(['MP4 has no media data (non-empty mdat or moof box missing)']);
  const brand = new TextDecoder('latin1').decode(bytes.subarray(ftypHeaderSize, ftypHeaderSize + 4));
  return pass({ container: 'mp4', brand, bytes: bytes.length, boxes, fastStart: moovAt < mediaAt });
}

// ---- data assets (JSON / text tool reports) --------------------------------

const MAX_DATA_ASSET_BYTES = 16 * 1024 * 1024;

function validateJson(bytes: Uint8Array): ValidationResult {
  if (bytes.length > MAX_DATA_ASSET_BYTES) return fail([`JSON asset exceeds ${MAX_DATA_ASSET_BYTES} bytes`]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (err) {
    return fail([`JSON parse failed: ${(err as Error).message}`]);
  }
  const kind = Array.isArray(parsed) ? 'array' : parsed === null ? 'null' : typeof parsed;
  return pass({ jsonKind: kind });
}

function validateText(bytes: Uint8Array): ValidationResult {
  if (bytes.length > MAX_DATA_ASSET_BYTES) return fail([`text asset exceeds ${MAX_DATA_ASSET_BYTES} bytes`]);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail(['text asset is not valid UTF-8']);
  }
  if (text.includes('\0')) return fail(['text asset contains NUL bytes']);
  return pass({ lines: text.split('\n').length });
}
