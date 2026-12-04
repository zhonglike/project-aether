// M36 PBR material specification + procedural textures (review #13).
//
// Material slots follow glTF metallic-roughness PBR. Validation is strict:
// parameter ranges, texture budgets (size/format), slot completeness.
// Procedural textures are deterministic (seeded value-noise fbm) and tile
// seamlessly (periodic lattice), exported as PNG. Agent-generated library
// textures can be bound as maps; their license state is inherited by the
// asset (handled at the pipeline layer, recorded here as provenance).
import { deflateSync } from 'node:zlib';
import { crc32 } from '@aether/engine-core';
import { rngFromSeed, type MaterialSlot, type TextureImage } from './mesh.js';

export interface MaterialIssue {
  type: string;
  severity: 'error' | 'warning';
  message: string;
  material?: string;
}

export const TEXTURE_BUDGET = {
  maxDimension: 2048,
  minDimension: 16,
  /** Estimated GPU memory ceiling per texture (with mips), bytes. */
  maxBytesPerTexture: 16 * 1024 * 1024,
  /** Total texture memory ceiling per asset, bytes. */
  maxBytesPerAsset: 64 * 1024 * 1024,
} as const;

export function textureMemoryBytes(width: number, height: number): number {
  // RGBA8 + full mip chain (~4/3).
  return Math.ceil(width * height * 4 * (4 / 3));
}

export function validateMaterial(mat: MaterialSlot, textures: TextureImage[]): MaterialIssue[] {
  const issues: MaterialIssue[] = [];
  const err = (type: string, message: string) => issues.push({ type, severity: 'error', message, material: mat.name });
  const warn = (type: string, message: string) => issues.push({ type, severity: 'warning', message, material: mat.name });
  if (!mat.name.trim()) err('material-name', 'material name must not be empty');
  for (let i = 0; i < 4; i++) {
    const v = mat.baseColor[i]!;
    if (!Number.isFinite(v) || v < 0 || v > 1) err('base-color-range', `baseColor[${i}]=${v} outside [0,1]`);
  }
  if (!(mat.metallic >= 0 && mat.metallic <= 1)) err('metallic-range', `metallic ${mat.metallic} outside [0,1]`);
  if (!(mat.roughness >= 0 && mat.roughness <= 1)) err('roughness-range', `roughness ${mat.roughness} outside [0,1]`);
  if (mat.metallic > 0.9 && mat.roughness < 0.05) warn('mirror-surface', 'near-mirror metal (metallic>0.9, roughness<0.05) usually indicates an authoring error');
  const texById = new Map(textures.map((t) => [t.id, t]));
  const slots = mat.textures ?? {};
  for (const [slot, id] of Object.entries(slots)) {
    if (!id) continue;
    const tex = texById.get(id);
    if (!tex) {
      err('texture-missing', `material ${mat.name} slot ${slot} references missing texture ${id}`);
      continue;
    }
    if (tex.width > TEXTURE_BUDGET.maxDimension || tex.height > TEXTURE_BUDGET.maxDimension) {
      err('texture-budget', `texture ${id} is ${tex.width}x${tex.height}, exceeds ${TEXTURE_BUDGET.maxDimension}px budget`);
    }
    if (tex.width < TEXTURE_BUDGET.minDimension || tex.height < TEXTURE_BUDGET.minDimension) {
      warn('texture-small', `texture ${id} is ${tex.width}x${tex.height} (< ${TEXTURE_BUDGET.minDimension}px)`);
    }
    const mem = textureMemoryBytes(tex.width, tex.height);
    if (mem > TEXTURE_BUDGET.maxBytesPerTexture) {
      err('texture-budget', `texture ${id} needs ${(mem / 1048576).toFixed(1)}MB GPU memory, exceeds per-texture budget`);
    }
    if (!isPowerOfTwo(tex.width) || !isPowerOfTwo(tex.height)) {
      warn('texture-npot', `texture ${id} is non-power-of-two (${tex.width}x${tex.height}); mipmaps may be limited on WebGL2`);
    }
  }
  if (slots.normal && !slots.baseColor) warn('normal-without-albedo', 'normal map without baseColor map (allowed, but check authoring)');
  return issues;
}

export function validateMaterials(materials: MaterialSlot[], textures: TextureImage[]): MaterialIssue[] {
  const issues = materials.flatMap((m) => validateMaterial(m, textures));
  const total = textures.reduce((s, t) => s + textureMemoryBytes(t.width, t.height), 0);
  if (total > TEXTURE_BUDGET.maxBytesPerAsset) {
    issues.push({ type: 'texture-budget', severity: 'error', message: `total texture memory ${(total / 1048576).toFixed(1)}MB exceeds per-asset budget ${(TEXTURE_BUDGET.maxBytesPerAsset / 1048576).toFixed(0)}MB` });
  }
  return issues;
}

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

// ---- procedural textures -----------------------------------------------------

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

export function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    rows.push(Buffer.concat([Buffer.from([0]), Buffer.from(rgba.subarray(y * width * 4, (y + 1) * width * 4))]));
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.concat(rows), { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]));
}

/** Periodic value-noise lattice (tiles seamlessly). */
function makeLattice(seed: string, cells: number): Float32Array {
  const rng = rngFromSeed(seed);
  const lat = new Float32Array(cells * cells);
  for (let i = 0; i < lat.length; i++) lat[i] = rng();
  return lat;
}

function sampleLattice(lat: Float32Array, cells: number, u: number, v: number): number {
  const x = ((u % 1) + 1) % 1 * cells;
  const y = ((v % 1) + 1) % 1 * cells;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const at = (cx: number, cy: number) => lat[((cy % cells) * cells + (cx % cells))]!;
  const v00 = at(x0, y0), v10 = at(x0 + 1, y0), v01 = at(x0, y0 + 1), v11 = at(x0 + 1, y0 + 1);
  return v00 + (v10 - v00) * sx + (v01 - v00) * sy + (v00 - v10 - v01 + v11) * sx * sy;
}

function fbm(seed: string, u: number, v: number, octaves = 4): number {
  let sum = 0, amp = 0.5, total = 0;
  for (let o = 0; o < octaves; o++) {
    const cells = 4 << o;
    sum += amp * sampleLattice(latticeFor(`${seed}:${o}`, cells), cells, u, v);
    total += amp;
    amp *= 0.5;
  }
  return sum / total;
}

const latticeCache = new Map<string, Float32Array>();
function latticeFor(key: string, cells: number): Float32Array {
  let lat = latticeCache.get(key);
  if (!lat) {
    lat = makeLattice(key, cells);
    if (latticeCache.size > 64) latticeCache.clear();
    latticeCache.set(key, lat);
  }
  return lat;
}

export type ProceduralTextureKind = 'wood' | 'stone' | 'plaster' | 'metal' | 'foliage' | 'checker' | 'noise-normal';

export interface ProceduralTextureOptions {
  size?: number;
  seed?: string | number;
  /** Base RGB tint 0..1. */
  tint?: [number, number, number];
}

/** Deterministic seamless procedural texture (same seed+kind -> same bytes). */
export function proceduralTexture(kind: ProceduralTextureKind, opts: ProceduralTextureOptions = {}): TextureImage {
  const size = opts.size ?? 256;
  const seed = String(opts.seed ?? 'aether');
  const tint = opts.tint ?? [1, 1, 1];
  const rgba = new Uint8Array(size * size * 4);
  const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      let r = 0, g = 0, b = 0;
      switch (kind) {
        case 'wood': {
          const rings = 0.5 + 0.5 * Math.sin((u * 6 + fbm(`${seed}:wood`, u, v, 3) * 1.6) * Math.PI * 2);
          const grain = fbm(`${seed}:grain`, u * 3, v * 24, 2);
          const t = 0.55 + rings * 0.3 + grain * 0.15;
          r = 0.62 * t; g = 0.42 * t; b = 0.24 * t;
          break;
        }
        case 'stone': {
          const n = fbm(`${seed}:stone`, u, v, 5);
          const crack = Math.abs(fbm(`${seed}:crack`, u, v, 3) - 0.5) < 0.02 ? 0.55 : 1;
          const t = (0.45 + n * 0.4) * crack;
          r = t; g = t * 0.98; b = t * 0.95;
          break;
        }
        case 'plaster': {
          const n = fbm(`${seed}:plaster`, u, v, 4);
          const t = 0.82 + n * 0.14;
          r = t; g = t * 0.97; b = t * 0.9;
          break;
        }
        case 'metal': {
          const brush = fbm(`${seed}:brush`, u * 2, v * 48, 2);
          const n = fbm(`${seed}:metal`, u, v, 3);
          const t = 0.55 + brush * 0.15 + n * 0.2;
          r = t * 0.95; g = t * 0.97; b = t;
          break;
        }
        case 'foliage': {
          const n = fbm(`${seed}:leaf`, u, v, 5);
          const leaf = fbm(`${seed}:leaf2`, u * 2, v * 2, 3);
          r = 0.16 + n * 0.14; g = 0.34 + leaf * 0.3; b = 0.12 + n * 0.08;
          break;
        }
        case 'checker': {
          const c = (Math.floor(u * 8) + Math.floor(v * 8)) % 2 === 0 ? 0.9 : 0.25;
          r = c; g = c; b = c;
          break;
        }
        case 'noise-normal': {
          // Height -> tangent-space normal (central differences, periodic).
          const e = 1 / size;
          const hC = fbm(`${seed}:height`, u, v, 4);
          const hX = fbm(`${seed}:height`, u + e, v, 4);
          const hY = fbm(`${seed}:height`, u, v + e, 4);
          const strength = 2.2;
          let nx = (hC - hX) * strength, ny = (hY - hC) * strength, nz = 1;
          const l = Math.hypot(nx, ny, nz);
          nx /= l; ny /= l; nz /= l;
          r = nx * 0.5 + 0.5; g = ny * 0.5 + 0.5; b = nz * 0.5 + 0.5;
          break;
        }
      }
      const i = (y * size + x) * 4;
      rgba[i] = clamp255(r * tint[0]);
      rgba[i + 1] = clamp255(g * tint[1]);
      rgba[i + 2] = clamp255(b * tint[2]);
      rgba[i + 3] = 255;
    }
  }
  return {
    id: `proc-${kind}-${seed}`,
    bytes: encodePng(size, size, rgba),
    width: size,
    height: size,
    source: 'procedural',
  };
}
