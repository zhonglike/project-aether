// G6 Voxel streaming core (2.3.0, U1): chunk coordinates, a
// deterministic integer-noise terrain generator, canonical
// palette/bit-packed chunk codec, edited-chunk records bound to a
// seed fingerprint + SHA-256 checksum, a pure edited-chunk world
// state, and a pure streaming budget planner. Zero DOM/Three deps
// — M0 commands, the runtime session and meshing live in later
// units and consume this core only.
//
// Authority model (mirrors G4 cards / G8 rts, per G6_PLAN §1):
// - The only authoritative voxel state is the world database
//   (seed + generator version + terrain parameters + block
//   palette) plus the registry of *edited* chunk records.
//   Unedited chunks are derived from the seed and never stored;
//   loading one regenerates it deterministically. Runtime caches
//   (decoded chunks, meshes) are derived and disposable.
// - Every mutating operation is pure: it validates fully, clones
//   the input world, applies to the clone and returns it. The
//   input is never mutated, on success or on rejection, so a
//   rejected operation leaves the caller's world byte-identical
//   (worldHash unchanged) and WAL replay converges exactly.
// - Generation is a pure function of (seed, generatorVersion,
//   terrain params, x, y, z) built from integer hash value noise
//   with fixed-point interpolation only: no Math.random, no wall
//   clock, no floating-point transcendentals. Every arithmetic
//   step is exact integer math (Math.imul 32-bit mixing, dyadic
//   fixed-point divisions with power-of-two denominators), so
//   Node and browser produce byte-identical chunks.
//
// Terrain rules (generatorVersion 1), per (x, z) column:
// - Surface height h = baseHeight + trunc((n - 32768) *
//   amplitude / 32768), where n in 0..65535 is two-octave value
//   noise: coarse lattice spacing = biomeScale blocks, fine
//   lattice spacing = max(1, floor(biomeScale / 4)), combined
//   n = floor((3 * coarse + fine) / 4).
// - y > h: water when h < seaLevel and y <= seaLevel (water
//   block missing from the palette -> air), otherwise air.
// - y == h (surface): sand when h <= seaLevel + 1 (beach and
//   lake/sea floor); snow when h >= snowLine, where
//   snowLine = baseHeight + 12 + floor(amplitude / 2);
//   otherwise grass.
// - h - 3 <= y < h (subsurface): sand for the top two layers
//   under a beach/sea floor, otherwise dirt.
// - y < h - 3 (deep): stone, except rare ore scatter: a cell
//   with depth h - y >= 5 becomes the ore block when
//   hash3(seed, x, y, z, salt 7) mod 1000 < 4 (~0.4% of deep
//   cells). There is no bedrock floor; stone continues below.
// Block roles resolve by normalized block name (exact match
// first, then substring): grass, dirt, stone, sand, water, snow,
// ore (ore also matches crystal/quartz/gem). Fallbacks when a
// role block is absent: stone -> dirt -> first solid block ->
// air; dirt -> stone; grass -> dirt; sand -> dirt; snow ->
// grass; water -> air; ore -> stone. Id 0 is always air.
import { AetherError } from './errors.js';
import { sha256Hex } from './hash.js';

// ---- Constants ------------------------------------------------------------------

/** Chunk edge length in blocks. Fixed at 16 in format v1. */
export const CHUNK_SIZE = 16;
/** Blocks per chunk (16^3). */
export const CHUNK_VOLUME = CHUNK_SIZE * CHUNK_SIZE * CHUNK_SIZE;
/** Chunk record format version written by this core. */
export const VOXEL_FORMAT_VERSION = 1;
/** Generator versions this core can generate terrain for. */
export const SUPPORTED_GENERATOR_VERSIONS: readonly number[] = [1];
/** Absolute bound for chunk coordinates (inclusive). */
export const MAX_CHUNK_COORD = 1_000_000;
/** Absolute bound for world block coordinates (inclusive). */
export const MAX_WORLD_COORD = MAX_CHUNK_COORD * CHUNK_SIZE + (CHUNK_SIZE - 1);
/** Maximum block definitions in a world database. */
export const MAX_BLOCK_DEFS = 512;
/** Maximum edits accepted by one applyBlockEdits batch. */
export const MAX_BLOCK_EDITS = 65_536;

export const VOXEL_BOUNDS = {
  seed: { min: 0, max: 4_294_967_295 },
  generatorVersion: { min: 1, max: 999 },
  baseHeight: { min: -512, max: 2048 },
  amplitude: { min: 0, max: 512 },
  seaLevel: { min: -512, max: 2048 },
  biomeScale: { min: 1, max: 512 },
  blockId: { min: 0, max: 65_535 },
} as const;

// ---- Errors -----------------------------------------------------------------------

export const VOX_ERR = {
  SEED_MISMATCH: 'VOX_SEED_MISMATCH',
  VERSION_UNSUPPORTED: 'VOX_VERSION_UNSUPPORTED',
  CHECKSUM_MISMATCH: 'VOX_CHECKSUM_MISMATCH',
  COORDINATE_OUT_OF_RANGE: 'VOX_COORDINATE_OUT_OF_RANGE',
  BLOCK_NOT_IN_PALETTE: 'VOX_BLOCK_NOT_IN_PALETTE',
  PAYLOAD_LENGTH: 'VOX_PAYLOAD_LENGTH',
  WORLD_ACTIVE: 'VOX_WORLD_ACTIVE',
  DUPLICATE_COORDINATE: 'VOX_DUPLICATE_COORDINATE',
  NOT_INITIALIZED: 'VOX_NOT_INITIALIZED',
  INVALID_DATABASE: 'VOX_INVALID_DATABASE',
  INVALID_STATE: 'VOX_INVALID_STATE',
  INVALID_ARGUMENT: 'VOX_INVALID_ARGUMENT',
  MALFORMED_PAYLOAD: 'VOX_MALFORMED_PAYLOAD',
  DUPLICATE_ID: 'VOX_DUPLICATE_ID',
  DUPLICATE_WORLD: 'VOX_DUPLICATE_WORLD',
  STALE_STEP: 'VOX_STALE_STEP',
  NOTHING_TO_MINE: 'VOX_NOTHING_TO_MINE',
  CELL_OCCUPIED: 'VOX_CELL_OCCUPIED',
} as const;

export class VoxelError extends AetherError {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(code, message, details);
    this.name = 'VoxelError';
  }
}

export type VoxelResult<T = void> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string };

function ok<T>(value: T): VoxelResult<T> { return { ok: true, value }; }
function err<T>(code: string, message: string): VoxelResult<T> { return { ok: false, code, message }; }

export interface VoxelValidationIssue {
  code: string;
  message: string;
}

function issue(code: string, message: string): VoxelValidationIssue {
  return { code, message };
}

// ---- Definitions --------------------------------------------------------------------

export interface BlockDef {
  /** Palette id, integer 0..65535. Id 0 is air. */
  id: number;
  name: string;
  solid: boolean;
  /** Defaults to false when absent. Air must be non-solid. */
  transparent?: boolean;
  /** Display color, '#rrggbb'. */
  color: string;
}

export interface VoxelWorldDatabase {
  /** uint32 world seed. */
  seed: number;
  generatorVersion: number;
  /** Mean surface height in blocks. */
  baseHeight: number;
  /** Surface height variation, +/- amplitude blocks. */
  amplitude: number;
  seaLevel: number;
  /** Coarse noise lattice spacing in blocks. */
  biomeScale: number;
  blocks: BlockDef[];
}

export interface ChunkCoord {
  cx: number;
  cy: number;
  cz: number;
}

export interface LocalCoord {
  lx: number;
  ly: number;
  lz: number;
}

export interface EncodedChunk {
  /** Distinct block ids present, strictly ascending. */
  palette: number[];
  /** Base64 of the LSB-first bit-packed palette indexes. */
  data: string;
  /** Bits per palette index, derived from palette size. */
  bits: number;
}

export interface VoxelChunkRecord {
  cx: number;
  cy: number;
  cz: number;
  seedFingerprint: string;
  version: number;
  checksum: string;
  palette: number[];
  data: string;
}

export interface VoxelWorld {
  /** Null until a world database is set (VOX_NOT_INITIALIZED). */
  database: VoxelWorldDatabase | null;
  /** Edited chunk records only, keyed by chunkKey(cx, cy, cz). */
  chunks: Record<string, VoxelChunkRecord>;
  /**
   * Session exactly-once ledger (U2): editId -> session step at
   * which the edit applied. Absent == empty. Part of the
   * authoritative state (it decides future duplicate behavior),
   * so worldHash covers it; editor commands never touch it.
   */
  appliedEdits?: Record<string, number>;
  /** Last session step accepted by applyVoxelSessionStep. Absent == 0. */
  lastSessionStep?: number;
}

export interface BlockEdit {
  x: number;
  y: number;
  z: number;
  block: number;
}

export interface StreamingBudgets {
  /** Cap on resident (derived) chunks the session aims to hold. */
  maxResidentChunks: number;
  /** Max chunk loads started per step. */
  loadPerStep: number;
}

export const DEFAULT_STREAMING_BUDGETS: StreamingBudgets = {
  maxResidentChunks: 512,
  loadPerStep: 16,
};

export interface StreamingPlan {
  /** Chunk keys to start loading, nearest-first. */
  toLoad: string[];
  /** Resident chunk keys beyond radius + hysteresis. */
  toUnload: string[];
  /** Desired chunk keys deferred by budget exhaustion. */
  deferred: string[];
}

// ---- Small helpers --------------------------------------------------------------------

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// Mirrors racing/rts canonical form (undefined-skipping so hashes
// survive JSON round-trips), duplicated locally like rts does to
// keep this module free of serialize.ts import cycles.
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}';
}

function cloneWorld(world: VoxelWorld): VoxelWorld {
  return structuredClone(world);
}

// ---- Coordinates ------------------------------------------------------------------------

/**
 * Mathematical floor division for integers (b != 0). Exact for
 * safe-integer inputs: computed via remainder, never via float
 * division rounding. floorDiv(-1, 16) === -1.
 */
export function floorDiv(a: number, b: number): number {
  if (!isInt(a) || !isInt(b) || b === 0) {
    throw new VoxelError(VOX_ERR.INVALID_ARGUMENT, `floorDiv requires integers with b != 0, got ${a} / ${b}`);
  }
  const r = a % b;
  const q = (a - r) / b;
  return r !== 0 && (r < 0) !== (b < 0) ? q - 1 : q;
}

/** Chunk coordinate containing world block (x, y, z). */
export function worldToChunk(x: number, y: number, z: number): ChunkCoord {
  return { cx: floorDiv(x, CHUNK_SIZE), cy: floorDiv(y, CHUNK_SIZE), cz: floorDiv(z, CHUNK_SIZE) };
}

/** Local coordinate of world block (x, y, z) inside its chunk, each 0..15. */
export function chunkLocal(x: number, y: number, z: number): LocalCoord {
  const c = worldToChunk(x, y, z);
  return { lx: x - c.cx * CHUNK_SIZE, ly: y - c.cy * CHUNK_SIZE, lz: z - c.cz * CHUNK_SIZE };
}

export function chunkKey(cx: number, cy: number, cz: number): string;
export function chunkKey(coord: ChunkCoord): string;
export function chunkKey(a: number | ChunkCoord, b?: number, c?: number): string {
  if (typeof a === 'object') return `${a.cx},${a.cy},${a.cz}`;
  return `${a},${b},${c}`;
}

/** Parse a "cx,cy,cz" key. Returns null for any malformed key. */
export function parseChunkKey(key: unknown): ChunkCoord | null {
  if (typeof key !== 'string') return null;
  const parts = key.split(',');
  if (parts.length !== 3) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^-?\d+$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isSafeInteger(n) || String(n) !== p) return null;
    nums.push(n);
  }
  return { cx: nums[0]!, cy: nums[1]!, cz: nums[2]! };
}

/**
 * Index of a local cell inside a chunk's block array:
 * x fastest, then z, then y. index = lx + 16*lz + 256*ly.
 */
export function localIndex(lx: number, ly: number, lz: number): number {
  return lx + CHUNK_SIZE * lz + CHUNK_SIZE * CHUNK_SIZE * ly;
}

/** Inverse of localIndex. */
export function localCoordsFromIndex(index: number): LocalCoord {
  const lx = index % CHUNK_SIZE;
  const lz = Math.floor(index / CHUNK_SIZE) % CHUNK_SIZE;
  const ly = Math.floor(index / (CHUNK_SIZE * CHUNK_SIZE));
  return { lx, ly, lz };
}

export function isValidChunkCoord(cx: unknown, cy: unknown, cz: unknown): boolean {
  return isInt(cx) && isInt(cy) && isInt(cz)
    && Math.abs(cx) <= MAX_CHUNK_COORD && Math.abs(cy) <= MAX_CHUNK_COORD && Math.abs(cz) <= MAX_CHUNK_COORD;
}

export function isValidWorldCoord(x: unknown, y: unknown, z: unknown): boolean {
  if (!isInt(x) || !isInt(y) || !isInt(z)) return false;
  const c = worldToChunk(x, y, z);
  return isValidChunkCoord(c.cx, c.cy, c.cz);
}

function requireChunkCoord(cx: number, cy: number, cz: number): void {
  if (!isValidChunkCoord(cx, cy, cz)) {
    throw new VoxelError(
      VOX_ERR.COORDINATE_OUT_OF_RANGE,
      `chunk coordinate (${cx}, ${cy}, ${cz}) outside +/-${MAX_CHUNK_COORD}`,
    );
  }
}

function requireWorldCoord(x: number, y: number, z: number): void {
  if (!isValidWorldCoord(x, y, z)) {
    throw new VoxelError(
      VOX_ERR.COORDINATE_OUT_OF_RANGE,
      `world coordinate (${x}, ${y}, ${z}) is not an integer inside the supported range`,
    );
  }
}

/** The 6 face-adjacent chunk keys of a chunk, in -x,+x,-y,+y,-z,+z order. */
export function chunkFaceNeighborKeys(cx: number, cy: number, cz: number): string[] {
  return [
    chunkKey(cx - 1, cy, cz), chunkKey(cx + 1, cy, cz),
    chunkKey(cx, cy - 1, cz), chunkKey(cx, cy + 1, cz),
    chunkKey(cx, cy, cz - 1), chunkKey(cx, cy, cz + 1),
  ];
}

/** All 26 neighboring chunk keys (3x3x3 minus center), dz/dy/dx order. */
export function chunkNeighborhoodKeys(cx: number, cy: number, cz: number): string[] {
  const keys: string[] = [];
  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        keys.push(chunkKey(cx + dx, cy + dy, cz + dz));
      }
    }
  }
  return keys;
}

/**
 * Chunk keys whose meshes an edit at (x, y, z) can stale: the
 * edited chunk plus each face-neighbor chunk across a border the
 * edited cell touches (G6_PLAN §7 cross-border rule).
 */
export function meshStaleChunkKeys(x: number, y: number, z: number): string[] {
  const c = worldToChunk(x, y, z);
  const l = chunkLocal(x, y, z);
  const keys = [chunkKey(c)];
  if (l.lx === 0) keys.push(chunkKey(c.cx - 1, c.cy, c.cz));
  if (l.lx === CHUNK_SIZE - 1) keys.push(chunkKey(c.cx + 1, c.cy, c.cz));
  if (l.ly === 0) keys.push(chunkKey(c.cx, c.cy - 1, c.cz));
  if (l.ly === CHUNK_SIZE - 1) keys.push(chunkKey(c.cx, c.cy + 1, c.cz));
  if (l.lz === 0) keys.push(chunkKey(c.cx, c.cy, c.cz - 1));
  if (l.lz === CHUNK_SIZE - 1) keys.push(chunkKey(c.cx, c.cy, c.cz + 1));
  return keys;
}

// ---- Database validation ------------------------------------------------------------------

export function blockDefOf(db: VoxelWorldDatabase, id: number): BlockDef | undefined {
  return db.blocks.find((b) => b.id === id);
}

function checkBoundedInt(
  errors: VoxelValidationIssue[], field: string, v: unknown, min: number, max: number,
): void {
  if (typeof v !== 'number') {
    errors.push(issue(VOX_ERR.INVALID_DATABASE, `${field} must be a number`));
  } else if (Number.isNaN(v)) {
    errors.push(issue(VOX_ERR.INVALID_DATABASE, `${field} must not be NaN`));
  } else if (!Number.isFinite(v)) {
    errors.push(issue(VOX_ERR.INVALID_DATABASE, `${field} must be finite`));
  } else if (!Number.isInteger(v) || v < min || v > max) {
    errors.push(issue(VOX_ERR.INVALID_DATABASE, `${field} ${v} outside integer range ${min}..${max}`));
  }
}

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Deep-validate a world database. Returns every issue found
 * (empty array = valid). Checks: numeric fields finite integers
 * inside VOXEL_BOUNDS (NaN rejected), generatorVersion
 * supported, block ids unique integers 0..65535, block 0 (air)
 * present and non-solid, names non-empty, colors '#rrggbb'.
 */
export function validateVoxelDatabase(raw: unknown): VoxelValidationIssue[] {
  const errors: VoxelValidationIssue[] = [];
  if (!isRecord(raw)) return [issue(VOX_ERR.INVALID_DATABASE, 'voxel database must be an object')];
  const db = raw as unknown as VoxelWorldDatabase;
  checkBoundedInt(errors, 'seed', db.seed, VOXEL_BOUNDS.seed.min, VOXEL_BOUNDS.seed.max);
  checkBoundedInt(errors, 'generatorVersion', db.generatorVersion, VOXEL_BOUNDS.generatorVersion.min, VOXEL_BOUNDS.generatorVersion.max);
  if (isInt(db.generatorVersion) && !SUPPORTED_GENERATOR_VERSIONS.includes(db.generatorVersion)) {
    errors.push(issue(
      VOX_ERR.VERSION_UNSUPPORTED,
      `generatorVersion ${db.generatorVersion} is not supported (supported: ${SUPPORTED_GENERATOR_VERSIONS.join(', ')})`,
    ));
  }
  checkBoundedInt(errors, 'baseHeight', db.baseHeight, VOXEL_BOUNDS.baseHeight.min, VOXEL_BOUNDS.baseHeight.max);
  checkBoundedInt(errors, 'amplitude', db.amplitude, VOXEL_BOUNDS.amplitude.min, VOXEL_BOUNDS.amplitude.max);
  checkBoundedInt(errors, 'seaLevel', db.seaLevel, VOXEL_BOUNDS.seaLevel.min, VOXEL_BOUNDS.seaLevel.max);
  checkBoundedInt(errors, 'biomeScale', db.biomeScale, VOXEL_BOUNDS.biomeScale.min, VOXEL_BOUNDS.biomeScale.max);

  if (!Array.isArray(db.blocks)) {
    errors.push(issue(VOX_ERR.INVALID_DATABASE, 'blocks must be an array'));
    return errors;
  }
  if (db.blocks.length < 1 || db.blocks.length > MAX_BLOCK_DEFS) {
    errors.push(issue(VOX_ERR.INVALID_DATABASE, `blocks count ${db.blocks.length} outside 1..${MAX_BLOCK_DEFS}`));
  }
  const seen = new Set<number>();
  let hasAir = false;
  for (const [i, b] of db.blocks.entries()) {
    if (!isRecord(b)) {
      errors.push(issue(VOX_ERR.INVALID_DATABASE, `blocks[${i}] must be an object`));
      continue;
    }
    const label = isInt(b['id']) ? `block ${b['id']}` : `blocks[${i}]`;
    checkBoundedInt(errors, `${label} id`, b['id'], VOXEL_BOUNDS.blockId.min, VOXEL_BOUNDS.blockId.max);
    if (isInt(b['id'])) {
      if (seen.has(b['id'])) {
        errors.push(issue(VOX_ERR.DUPLICATE_ID, `duplicate block id ${b['id']}`));
      }
      seen.add(b['id']);
      if (b['id'] === 0) hasAir = true;
    }
    if (typeof b['name'] !== 'string' || b['name'].length === 0 || b['name'].length > 64) {
      errors.push(issue(VOX_ERR.INVALID_DATABASE, `${label} name must be a non-empty string of at most 64 characters`));
    }
    if (typeof b['solid'] !== 'boolean') {
      errors.push(issue(VOX_ERR.INVALID_DATABASE, `${label} solid must be a boolean`));
    }
    if (b['transparent'] !== undefined && typeof b['transparent'] !== 'boolean') {
      errors.push(issue(VOX_ERR.INVALID_DATABASE, `${label} transparent must be a boolean when present`));
    }
    if (typeof b['color'] !== 'string' || !COLOR_RE.test(b['color'])) {
      errors.push(issue(VOX_ERR.INVALID_DATABASE, `${label} color must be a '#rrggbb' string`));
    }
    if (b['id'] === 0 && b['solid'] === true) {
      errors.push(issue(VOX_ERR.INVALID_DATABASE, 'block 0 (air) must not be solid'));
    }
  }
  if (!hasAir) {
    errors.push(issue(VOX_ERR.INVALID_DATABASE, 'blocks must include id 0 (air)'));
  }
  return errors;
}

function requireValidDatabase(db: VoxelWorldDatabase): void {
  const issues = validateVoxelDatabase(db);
  if (issues.length > 0) {
    throw new VoxelError(issues[0]!.code, issues.map((i) => i.message).join('; '));
  }
}

// ---- Deterministic generation ---------------------------------------------------------------
//
// Integer hash value noise. All mixing uses Math.imul (exact
// 32-bit) and all interpolation uses 16-bit fixed point with
// power-of-two denominators, so every intermediate is an exactly
// representable integer in an IEEE-754 double: Node and browser
// results are bit-identical by construction.

function hash2i(seed: number, ix: number, iz: number, salt: number): number {
  let h = (seed | 0)
    ^ Math.imul(ix | 0, 0x9e3779b1)
    ^ Math.imul(iz | 0, 0x85ebca6b)
    ^ Math.imul((salt + 1) | 0, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

function hash3i(seed: number, x: number, y: number, z: number, salt: number): number {
  let h = (seed | 0)
    ^ Math.imul(x | 0, 0x9e3779b1)
    ^ Math.imul(y | 0, 0x85ebca6b)
    ^ Math.imul(z | 0, 0xc2b2ae35)
    ^ Math.imul((salt + 1) | 0, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Smoothstep of a 16-bit fixed-point t in 0..65535, result 0..65535. */
function smooth16(t: number): number {
  // t^2 * (3*65536 - 2t) peaks near 2.8e14 < 2^53: exact integer.
  return Math.floor((t * t * (196608 - 2 * t)) / 4294967296);
}

/** Fixed-point lerp between lattice values 0..65535 with s in 0..65535. */
function lerp16(a: number, b: number, s: number): number {
  // (b - a) * s fits in 32 bits; dividing by 2^16 is exact.
  return a + Math.trunc(((b - a) * s) / 65536);
}

/** Value noise at (x, z) with the given lattice spacing; result 0..65535. */
function valueNoise2(seed: number, x: number, z: number, scale: number, salt: number): number {
  const ix = floorDiv(x, scale);
  const iz = floorDiv(z, scale);
  const fx = x - ix * scale;
  const fz = z - iz * scale;
  const sx = smooth16(Math.floor((fx * 65536) / scale));
  const sz = smooth16(Math.floor((fz * 65536) / scale));
  const v00 = hash2i(seed, ix, iz, salt) >>> 16;
  const v10 = hash2i(seed, ix + 1, iz, salt) >>> 16;
  const v01 = hash2i(seed, ix, iz + 1, salt) >>> 16;
  const v11 = hash2i(seed, ix + 1, iz + 1, salt) >>> 16;
  return lerp16(lerp16(v00, v10, sx), lerp16(v01, v11, sx), sz);
}

/**
 * Surface height (y of the top solid block) of the column at
 * (x, z) under generatorVersion 1. Pure integer arithmetic.
 */
export function voxelTerrainHeightAt(db: VoxelWorldDatabase, x: number, z: number): number {
  const coarse = valueNoise2(db.seed, x, z, db.biomeScale, 0);
  const fineScale = Math.max(1, Math.floor(db.biomeScale / 4));
  const fine = valueNoise2(db.seed, x, z, fineScale, 1);
  const n = Math.floor((coarse * 3 + fine) / 4);
  const offset = Math.trunc(((n - 32768) * db.amplitude) / 32768);
  return db.baseHeight + offset;
}

interface BlockRoles {
  grass: number;
  dirt: number;
  stone: number;
  sand: number;
  water: number;
  snow: number;
  ore: number;
}

function normalizeName(name: string): string {
  return name.toLowerCase().trim().replace(/[\s-]+/g, '_');
}

function roleByName(db: VoxelWorldDatabase, keywords: string[]): number | undefined {
  const sorted = [...db.blocks].sort((a, b) => a.id - b.id);
  for (const kw of keywords) {
    const exact = sorted.find((b) => normalizeName(b.name) === kw);
    if (exact) return exact.id;
  }
  for (const kw of keywords) {
    const partial = sorted.find((b) => b.id !== 0 && normalizeName(b.name).includes(kw));
    if (partial) return partial.id;
  }
  return undefined;
}

function resolveRoles(db: VoxelWorldDatabase): BlockRoles {
  const firstSolid = [...db.blocks].sort((a, b) => a.id - b.id).find((b) => b.id !== 0 && b.solid)?.id ?? 0;
  const stone = roleByName(db, ['stone', 'basalt', 'rock']) ?? roleByName(db, ['dirt']) ?? firstSolid;
  const dirt = roleByName(db, ['dirt', 'soil']) ?? stone;
  const grass = roleByName(db, ['grass']) ?? dirt;
  const sand = roleByName(db, ['sand']) ?? dirt;
  const snow = roleByName(db, ['snow', 'ice']) ?? grass;
  const water = roleByName(db, ['water']) ?? 0;
  const ore = roleByName(db, ['ore', 'crystal', 'quartz', 'gem']) ?? stone;
  return { grass, dirt, stone, sand, water, snow, ore };
}

function snowLineOf(db: VoxelWorldDatabase): number {
  return db.baseHeight + 12 + Math.floor(db.amplitude / 2);
}

/** Block id at (x, y, z) given the column surface height. Shared rule core. */
function blockAtWithHeight(db: VoxelWorldDatabase, roles: BlockRoles, x: number, y: number, z: number, h: number): number {
  if (y > h) {
    return h < db.seaLevel && y <= db.seaLevel ? roles.water : 0;
  }
  if (y === h) {
    if (h <= db.seaLevel + 1) return roles.sand;
    if (h >= snowLineOf(db)) return roles.snow;
    return roles.grass;
  }
  if (y >= h - 3) {
    // Subsurface: sand for the top two layers under beach/sea floor.
    if (h <= db.seaLevel + 1 && y >= h - 2) return roles.sand;
    return roles.dirt;
  }
  // Deep stone with rare deterministic ore scatter.
  if (h - y >= 5 && hash3i(db.seed, x, y, z, 7) % 1000 < 4) return roles.ore;
  return roles.stone;
}

/**
 * Generated block id at world (x, y, z). Pure function of the
 * database and coordinates. Throws VoxelError on an invalid
 * database or out-of-range coordinate.
 */
export function generateBlockAt(db: VoxelWorldDatabase, x: number, y: number, z: number): number {
  requireValidDatabase(db);
  requireWorldCoord(x, y, z);
  return blockAtWithHeight(db, resolveRoles(db), x, y, z, voxelTerrainHeightAt(db, x, z));
}

/**
 * Generate the 4096 block ids of chunk (cx, cy, cz) in
 * localIndex order. Byte-identical for identical inputs in any
 * JS runtime. Throws VoxelError on an invalid database or
 * out-of-range chunk coordinate.
 */
export function generateChunk(db: VoxelWorldDatabase, cx: number, cy: number, cz: number): Uint16Array {
  requireValidDatabase(db);
  requireChunkCoord(cx, cy, cz);
  const roles = resolveRoles(db);
  const out = new Uint16Array(CHUNK_VOLUME);
  const x0 = cx * CHUNK_SIZE;
  const y0 = cy * CHUNK_SIZE;
  const z0 = cz * CHUNK_SIZE;
  for (let lz = 0; lz < CHUNK_SIZE; lz++) {
    for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      const x = x0 + lx;
      const z = z0 + lz;
      const h = voxelTerrainHeightAt(db, x, z);
      for (let ly = 0; ly < CHUNK_SIZE; ly++) {
        out[localIndex(lx, ly, lz)] = blockAtWithHeight(db, roles, x, y0 + ly, z, h);
      }
    }
  }
  return out;
}

// ---- Chunk codec ------------------------------------------------------------------------------
//
// Canonical encoding: palette = distinct ids sorted ascending;
// bits = smallest width with 2^bits >= palette size (size 1 ->
// bits 0, empty payload); indexes packed LSB-first (index i at
// bit offset i*bits, bit p in byte p>>3 at position p&7); bytes
// base64-encoded with the standard alphabet and padding.
// encode -> decode -> encode is byte-identical.

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_VALUES: Record<string, number> = Object.fromEntries(
  [...B64_ALPHABET].map((ch, i) => [ch, i]),
);

function base64Encode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? B64_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < bytes.length ? B64_ALPHABET[b2 & 63] : '=';
  }
  return out;
}

/** Strict canonical base64 decode; null on any malformed input. */
function base64DecodeStrict(data: string): Uint8Array | null {
  if (typeof data !== 'string' || data.length % 4 !== 0) return null;
  let pad = 0;
  if (data.endsWith('==')) pad = 2;
  else if (data.endsWith('=')) pad = 1;
  const body = pad > 0 ? data.slice(0, -pad) : data;
  for (const ch of body) {
    if (!(ch in B64_VALUES)) return null;
  }
  const out = new Uint8Array((data.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < data.length; i += 4) {
    const c0 = B64_VALUES[data[i]!]!;
    const c1 = B64_VALUES[data[i + 1]!]!;
    const c2 = data[i + 2] === '=' ? 0 : B64_VALUES[data[i + 2]!]!;
    const c3 = data[i + 3] === '=' ? 0 : B64_VALUES[data[i + 3]!]!;
    if (o < out.length) out[o++] = (c0 << 2) | (c1 >> 4);
    if (o < out.length) out[o++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (o < out.length) out[o++] = ((c2 & 3) << 6) | c3;
  }
  // Canonicality: re-encoding must reproduce the input exactly
  // (rejects non-zero padding bits and alternate spellings).
  if (base64Encode(out) !== data) return null;
  return out;
}

/** Bits per palette index for a palette of the given size. */
export function paletteBits(paletteSize: number): number {
  let bits = 0;
  while ((1 << bits) < paletteSize) bits++;
  return bits;
}

/** Exact packed byte length for a palette of the given size. */
export function chunkPayloadBytes(paletteSize: number): number {
  return Math.ceil((CHUNK_VOLUME * paletteBits(paletteSize)) / 8);
}

/**
 * Encode 4096 block ids into the canonical palette payload.
 * Rejects wrong length (VOX_PAYLOAD_LENGTH) and ids outside
 * 0..65535 (VOX_INVALID_ARGUMENT).
 */
export function encodeChunk(blocks: Uint16Array | readonly number[]): VoxelResult<EncodedChunk> {
  if (!blocks || blocks.length !== CHUNK_VOLUME) {
    return err(VOX_ERR.PAYLOAD_LENGTH, `chunk payload must hold exactly ${CHUNK_VOLUME} blocks, got ${blocks?.length}`);
  }
  const distinct = new Set<number>();
  for (let i = 0; i < CHUNK_VOLUME; i++) {
    const id = blocks[i]!;
    if (!isInt(id) || id < 0 || id > 65_535) {
      return err(VOX_ERR.INVALID_ARGUMENT, `block id at index ${i} must be an integer 0..65535, got ${id}`);
    }
    distinct.add(id);
  }
  const palette = [...distinct].sort((a, b) => a - b);
  const indexOf = new Map(palette.map((id, i) => [id, i]));
  const bits = paletteBits(palette.length);
  const bytes = new Uint8Array(chunkPayloadBytes(palette.length));
  if (bits > 0) {
    let acc = 0;
    let accBits = 0;
    let bytePos = 0;
    for (let i = 0; i < CHUNK_VOLUME; i++) {
      acc |= indexOf.get(blocks[i]!)! << accBits;
      accBits += bits;
      while (accBits >= 8) {
        bytes[bytePos++] = acc & 0xff;
        acc >>>= 8;
        accBits -= 8;
      }
    }
    if (accBits > 0) bytes[bytePos++] = acc & 0xff;
  }
  return ok({ palette, data: base64Encode(bytes), bits });
}

/**
 * Decode a palette payload back to 4096 block ids. Strict:
 * palette strictly ascending ids 0..65535, bits equal to the
 * derived width, base64 canonical, byte length exact, every
 * index inside the palette, trailing bits zero.
 */
export function decodeChunk(encoded: EncodedChunk): VoxelResult<Uint16Array> {
  if (!isRecord(encoded)) {
    return err(VOX_ERR.MALFORMED_PAYLOAD, 'encoded chunk must be an object');
  }
  const { palette, data, bits } = encoded as EncodedChunk;
  if (!Array.isArray(palette) || palette.length < 1 || palette.length > 65_536) {
    return err(VOX_ERR.MALFORMED_PAYLOAD, 'palette must be a non-empty array');
  }
  for (let i = 0; i < palette.length; i++) {
    const id = palette[i]!;
    if (!isInt(id) || id < 0 || id > 65_535) {
      return err(VOX_ERR.MALFORMED_PAYLOAD, `palette[${i}] must be an integer 0..65535, got ${id}`);
    }
    if (i > 0 && id <= palette[i - 1]!) {
      return err(VOX_ERR.MALFORMED_PAYLOAD, 'palette must be strictly ascending (canonical encoding)');
    }
  }
  const expectedBits = paletteBits(palette.length);
  if (bits !== undefined && bits !== expectedBits) {
    return err(VOX_ERR.PAYLOAD_LENGTH, `bits ${bits} does not match derived width ${expectedBits} for palette size ${palette.length}`);
  }
  if (typeof data !== 'string') {
    return err(VOX_ERR.MALFORMED_PAYLOAD, 'data must be a base64 string');
  }
  const bytes = base64DecodeStrict(data);
  if (bytes === null) {
    return err(VOX_ERR.MALFORMED_PAYLOAD, 'data is not canonical base64');
  }
  const expectedBytes = chunkPayloadBytes(palette.length);
  if (bytes.length !== expectedBytes) {
    return err(VOX_ERR.PAYLOAD_LENGTH, `payload is ${bytes.length} bytes, expected ${expectedBytes} for palette size ${palette.length}`);
  }
  const out = new Uint16Array(CHUNK_VOLUME);
  if (expectedBits === 0) {
    out.fill(palette[0]!);
    return ok(out);
  }
  const mask = (1 << expectedBits) - 1;
  let acc = 0;
  let accBits = 0;
  let bytePos = 0;
  for (let i = 0; i < CHUNK_VOLUME; i++) {
    while (accBits < expectedBits) {
      acc |= bytes[bytePos++]! << accBits;
      accBits += 8;
    }
    const idx = acc & mask;
    acc >>>= expectedBits;
    accBits -= expectedBits;
    if (idx >= palette.length) {
      return err(VOX_ERR.BLOCK_NOT_IN_PALETTE, `palette index ${idx} at cell ${i} outside palette size ${palette.length}`);
    }
    out[i] = palette[idx]!;
  }
  // Canonicality: bits past the last index must be zero.
  if (acc !== 0) {
    return err(VOX_ERR.MALFORMED_PAYLOAD, 'trailing payload bits must be zero (canonical encoding)');
  }
  return ok(out);
}

// ---- Fingerprints, checksums, chunk records ---------------------------------------------------

/**
 * SHA-256 fingerprint binding edited chunks to the exact world
 * parameters that produced their base terrain: seed, generator
 * version, terrain parameters and the block palette (sorted by
 * id, colors lowercased, so block array order does not matter).
 */
export function seedFingerprint(db: VoxelWorldDatabase): string {
  const blocks = [...db.blocks]
    .sort((a, b) => a.id - b.id)
    .map((b) => `${b.id}:${b.name}:${b.solid ? 1 : 0}:${b.transparent ? 1 : 0}:${b.color.toLowerCase()}`)
    .join(';');
  return sha256Hex(
    `voxdb1|seed=${db.seed}|gv=${db.generatorVersion}|base=${db.baseHeight}`
    + `|amp=${db.amplitude}|sea=${db.seaLevel}|biome=${db.biomeScale}|blocks=${blocks}`,
  );
}

/** Alias kept for callers that hash databases by name. */
export const voxelDatabaseFingerprint = seedFingerprint;

export interface ChunkChecksumFields {
  cx: number;
  cy: number;
  cz: number;
  seedFingerprint: string;
  version: number;
  palette: number[];
  data: string;
}

/** SHA-256 over the canonical encoding of a chunk record's fields. */
export function chunkChecksum(fields: ChunkChecksumFields): string {
  return sha256Hex(
    `voxchunk1|${fields.cx},${fields.cy},${fields.cz}|${fields.seedFingerprint}`
    + `|v=${fields.version}|palette=${fields.palette.join(',')}|data=${fields.data}`,
  );
}

/**
 * Build an edited-chunk record from 4096 block ids: canonical
 * encoding, current format version, seed fingerprint and
 * checksum filled in.
 */
export function makeChunkRecord(
  db: VoxelWorldDatabase, cx: number, cy: number, cz: number, blocks: Uint16Array | readonly number[],
): VoxelResult<VoxelChunkRecord> {
  const dbIssues = validateVoxelDatabase(db);
  if (dbIssues.length > 0) return err(dbIssues[0]!.code, dbIssues.map((i) => i.message).join('; '));
  if (!isValidChunkCoord(cx, cy, cz)) {
    return err(VOX_ERR.COORDINATE_OUT_OF_RANGE, `chunk coordinate (${cx}, ${cy}, ${cz}) outside +/-${MAX_CHUNK_COORD}`);
  }
  const enc = encodeChunk(blocks);
  if (!enc.ok) return enc;
  const paletteIds = new Set(db.blocks.map((b) => b.id));
  for (const id of enc.value.palette) {
    if (!paletteIds.has(id)) {
      return err(VOX_ERR.BLOCK_NOT_IN_PALETTE, `block id ${id} is not in the world palette`);
    }
  }
  const fields: ChunkChecksumFields = {
    cx, cy, cz,
    seedFingerprint: seedFingerprint(db),
    version: VOXEL_FORMAT_VERSION,
    palette: enc.value.palette,
    data: enc.value.data,
  };
  return ok({ ...fields, checksum: chunkChecksum(fields) });
}

/**
 * Deep-validate one edited chunk record against a world
 * database (scene-load gate, G6_PLAN §4). Collects every issue:
 * coordinate range, format version, seed fingerprint, palette
 * ids inside the world palette, exact payload length, checksum.
 */
export function validateChunkRecord(record: unknown, db: VoxelWorldDatabase): VoxelValidationIssue[] {
  const errors: VoxelValidationIssue[] = [];
  const dbIssues = validateVoxelDatabase(db);
  if (dbIssues.length > 0) return dbIssues;
  if (!isRecord(record)) return [issue(VOX_ERR.INVALID_STATE, 'chunk record must be an object')];
  const r = record as unknown as VoxelChunkRecord;
  const label = `chunk (${r.cx}, ${r.cy}, ${r.cz})`;

  if (!isValidChunkCoord(r.cx, r.cy, r.cz)) {
    errors.push(issue(VOX_ERR.COORDINATE_OUT_OF_RANGE, `${label} coordinate outside +/-${MAX_CHUNK_COORD}`));
  }
  if (r.version !== VOXEL_FORMAT_VERSION) {
    errors.push(issue(VOX_ERR.VERSION_UNSUPPORTED, `${label} version ${r.version} is not supported (expected ${VOXEL_FORMAT_VERSION})`));
  }
  if (r.seedFingerprint !== seedFingerprint(db)) {
    errors.push(issue(VOX_ERR.SEED_MISMATCH, `${label} seed fingerprint does not match the world database`));
  }

  const worldIds = new Set(db.blocks.map((b) => b.id));
  let paletteShapeOk = Array.isArray(r.palette) && r.palette.length >= 1;
  if (!paletteShapeOk) {
    errors.push(issue(VOX_ERR.MALFORMED_PAYLOAD, `${label} palette must be a non-empty array`));
  } else {
    for (let i = 0; i < r.palette.length; i++) {
      const id = r.palette[i]!;
      if (!isInt(id) || id < 0 || id > 65_535) {
        errors.push(issue(VOX_ERR.MALFORMED_PAYLOAD, `${label} palette[${i}] must be an integer 0..65535, got ${id}`));
        paletteShapeOk = false;
      } else if (!worldIds.has(id)) {
        errors.push(issue(VOX_ERR.BLOCK_NOT_IN_PALETTE, `${label} palette id ${id} is not in the world palette`));
      }
      if (i > 0 && isInt(id) && isInt(r.palette[i - 1]) && id <= r.palette[i - 1]!) {
        errors.push(issue(VOX_ERR.MALFORMED_PAYLOAD, `${label} palette must be strictly ascending (canonical encoding)`));
        paletteShapeOk = false;
      }
    }
  }

  if (typeof r.data !== 'string') {
    errors.push(issue(VOX_ERR.MALFORMED_PAYLOAD, `${label} data must be a base64 string`));
  } else if (paletteShapeOk) {
    const decoded = decodeChunk({ palette: r.palette, data: r.data, bits: paletteBits(r.palette.length) });
    if (!decoded.ok) {
      errors.push(issue(decoded.code, `${label} payload rejected: ${decoded.message}`));
    }
  }

  if (typeof r.checksum !== 'string' || !/^[0-9a-f]{64}$/.test(r.checksum)) {
    errors.push(issue(VOX_ERR.CHECKSUM_MISMATCH, `${label} checksum must be a 64-character lowercase hex SHA-256`));
  } else if (
    isInt(r.cx) && isInt(r.cy) && isInt(r.cz)
    && typeof r.seedFingerprint === 'string' && isInt(r.version)
    && Array.isArray(r.palette) && typeof r.data === 'string'
  ) {
    const expected = chunkChecksum({
      cx: r.cx, cy: r.cy, cz: r.cz,
      seedFingerprint: r.seedFingerprint, version: r.version,
      palette: r.palette, data: r.data,
    });
    if (r.checksum !== expected) {
      errors.push(issue(VOX_ERR.CHECKSUM_MISMATCH, `${label} checksum does not match its fields`));
    }
  }
  return errors;
}

// ---- World state --------------------------------------------------------------------------------

export function emptyVoxelWorld(): VoxelWorld {
  return { database: null, chunks: {} };
}

/** Create a world from a database (deep-cloned). Rejects invalid databases. */
export function createVoxelWorld(db: VoxelWorldDatabase): VoxelResult<VoxelWorld> {
  const issues = validateVoxelDatabase(db);
  if (issues.length > 0) return err(issues[0]!.code, issues.map((i) => i.message).join('; '));
  return ok({ database: structuredClone(db), chunks: {} });
}

/**
 * Replace the world database. Changing the seed/generator
 * parameters (a different fingerprint) while edited chunks
 * exist is rejected VOX_WORLD_ACTIVE unless `reset` explicitly
 * clears the edited records (G6_PLAN §2/§4).
 */
export function setVoxelWorldDatabase(
  world: VoxelWorld, db: VoxelWorldDatabase, options?: { reset?: boolean },
): VoxelResult<VoxelWorld> {
  const issues = validateVoxelDatabase(db);
  if (issues.length > 0) return err(issues[0]!.code, issues.map((i) => i.message).join('; '));
  const editedCount = Object.keys(world.chunks).length;
  const sameFingerprint = world.database !== null && seedFingerprint(world.database) === seedFingerprint(db);
  if (editedCount > 0 && !sameFingerprint && options?.reset !== true) {
    return err(
      VOX_ERR.WORLD_ACTIVE,
      `world has ${editedCount} edited chunk(s); changing seed/generator parameters requires reset`,
    );
  }
  const next = cloneWorld(world);
  next.database = structuredClone(db);
  if (options?.reset === true && !sameFingerprint) {
    next.chunks = {};
    // A reset world is a new world: the session exactly-once
    // ledger and step clock belong to the old world and reset
    // with its edited records.
    delete next.appliedEdits;
    delete next.lastSessionStep;
  }
  return ok(next);
}

function requireWorldDatabase(world: VoxelWorld): VoxelWorldDatabase {
  if (!world || world.database === null || world.database === undefined) {
    throw new VoxelError(VOX_ERR.NOT_INITIALIZED, 'voxel world has no database; set one before querying or editing');
  }
  requireValidDatabase(world.database);
  return world.database;
}

function worldDatabaseResult(world: VoxelWorld): VoxelResult<VoxelWorldDatabase> {
  if (!world || world.database === null || world.database === undefined) {
    return err(VOX_ERR.NOT_INITIALIZED, 'voxel world has no database; set one before querying or editing');
  }
  const issues = validateVoxelDatabase(world.database);
  if (issues.length > 0) return err(issues[0]!.code, issues.map((i) => i.message).join('; '));
  return ok(world.database);
}

/**
 * The 4096 block ids of a chunk in this world: decoded from
 * its edited record when present, regenerated from the seed
 * otherwise. Edited records are validated before decoding.
 */
export function getChunkBlocks(world: VoxelWorld, cx: number, cy: number, cz: number): VoxelResult<Uint16Array> {
  const dbR = worldDatabaseResult(world);
  if (!dbR.ok) return dbR;
  if (!isValidChunkCoord(cx, cy, cz)) {
    return err(VOX_ERR.COORDINATE_OUT_OF_RANGE, `chunk coordinate (${cx}, ${cy}, ${cz}) outside +/-${MAX_CHUNK_COORD}`);
  }
  const record = world.chunks[chunkKey(cx, cy, cz)];
  if (!record) return ok(generateChunk(dbR.value, cx, cy, cz));
  const issues = validateChunkRecord(record, dbR.value);
  if (issues.length > 0) return err(issues[0]!.code, issues.map((i) => i.message).join('; '));
  return decodeChunk({ palette: record.palette, data: record.data, bits: paletteBits(record.palette.length) });
}

/**
 * Block id at world (x, y, z): the edited value when its chunk
 * has a record, the generated value otherwise. Throws
 * VoxelError (VOX_NOT_INITIALIZED / VOX_COORDINATE_OUT_OF_RANGE
 * / record validation codes) on invalid input.
 */
export function getBlock(world: VoxelWorld, x: number, y: number, z: number): number {
  const db = requireWorldDatabase(world);
  requireWorldCoord(x, y, z);
  const c = worldToChunk(x, y, z);
  const record = world.chunks[chunkKey(c)];
  if (!record) return generateBlockAt(db, x, y, z);
  const issues = validateChunkRecord(record, db);
  if (issues.length > 0) {
    throw new VoxelError(issues[0]!.code, issues.map((i) => i.message).join('; '));
  }
  const decoded = decodeChunk({ palette: record.palette, data: record.data, bits: paletteBits(record.palette.length) });
  if (!decoded.ok) throw new VoxelError(decoded.code, decoded.message);
  const l = chunkLocal(x, y, z);
  return decoded.value[localIndex(l.lx, l.ly, l.lz)]!;
}

/** Block at (x+dx, y+dy, z+dz); crosses chunk borders transparently. */
export function getNeighborBlock(
  world: VoxelWorld, x: number, y: number, z: number, dx: number, dy: number, dz: number,
): number {
  return getBlock(world, x + dx, y + dy, z + dz);
}

/** True when the chunk has an edited record in this world. */
export function hasChunkEdits(world: VoxelWorld, cx: number, cy: number, cz: number): boolean {
  return Object.prototype.hasOwnProperty.call(world.chunks, chunkKey(cx, cy, cz));
}

export interface SetBlockOutcome {
  world: VoxelWorld;
  record: VoxelChunkRecord;
}

/**
 * Set one block (pure). Materializes the target chunk from the
 * seed when unedited, applies the edit, re-encodes and stores
 * the edited record. The record is kept even when the edit
 * restores the generated value (clearChunkEdits removes it).
 */
export function setBlockInWorld(world: VoxelWorld, x: number, y: number, z: number, block: number): VoxelResult<SetBlockOutcome> {
  const batch = applyBlockEdits(world, [{ x, y, z, block }]);
  if (!batch.ok) return batch;
  return ok({ world: batch.value.world, record: batch.value.records[0]! });
}

export interface ApplyEditsOutcome {
  world: VoxelWorld;
  /** Records written, one per touched chunk, sorted by chunk key. */
  records: VoxelChunkRecord[];
}

/**
 * Apply a batch of block edits atomically (pure): every edit
 * is validated first (coordinates in range, block in palette,
 * no duplicate coordinates); any rejection leaves the input
 * world untouched. Chunks are materialized once per batch.
 */
export function applyBlockEdits(world: VoxelWorld, edits: readonly BlockEdit[]): VoxelResult<ApplyEditsOutcome> {
  const dbR = worldDatabaseResult(world);
  if (!dbR.ok) return dbR;
  const db = dbR.value;
  if (!Array.isArray(edits)) return err(VOX_ERR.INVALID_ARGUMENT, 'edits must be an array');
  if (edits.length > MAX_BLOCK_EDITS) {
    return err(VOX_ERR.INVALID_ARGUMENT, `batch of ${edits.length} edits exceeds the ${MAX_BLOCK_EDITS} cap`);
  }
  const paletteIds = new Set(db.blocks.map((b) => b.id));
  const seenCoords = new Set<string>();
  for (const [i, e] of edits.entries()) {
    if (!isRecord(e)) return err(VOX_ERR.INVALID_ARGUMENT, `edits[${i}] must be an object`);
    if (!isValidWorldCoord(e.x, e.y, e.z)) {
      return err(VOX_ERR.COORDINATE_OUT_OF_RANGE, `edits[${i}] coordinate (${e.x}, ${e.y}, ${e.z}) outside the supported range`);
    }
    if (!isInt(e.block) || !paletteIds.has(e.block)) {
      return err(VOX_ERR.BLOCK_NOT_IN_PALETTE, `edits[${i}] block ${e.block} is not in the world palette`);
    }
    const coordKey = `${e.x},${e.y},${e.z}`;
    if (seenCoords.has(coordKey)) {
      return err(VOX_ERR.DUPLICATE_COORDINATE, `duplicate edit coordinate (${e.x}, ${e.y}, ${e.z}) in one batch`);
    }
    seenCoords.add(coordKey);
  }
  if (edits.length === 0) return ok({ world: cloneWorld(world), records: [] });

  // Group by chunk and materialize each touched chunk once.
  const byChunk = new Map<string, { coord: ChunkCoord; edits: BlockEdit[] }>();
  for (const e of edits) {
    const c = worldToChunk(e.x, e.y, e.z);
    const key = chunkKey(c);
    let group = byChunk.get(key);
    if (!group) {
      group = { coord: c, edits: [] };
      byChunk.set(key, group);
    }
    group.edits.push(e);
  }

  const next = cloneWorld(world);
  const records: VoxelChunkRecord[] = [];
  for (const key of [...byChunk.keys()].sort()) {
    const group = byChunk.get(key)!;
    const blocksR = getChunkBlocks(world, group.coord.cx, group.coord.cy, group.coord.cz);
    if (!blocksR.ok) return blocksR;
    const blocks = blocksR.value;
    for (const e of group.edits) {
      const l = chunkLocal(e.x, e.y, e.z);
      blocks[localIndex(l.lx, l.ly, l.lz)] = e.block;
    }
    const recordR = makeChunkRecord(db, group.coord.cx, group.coord.cy, group.coord.cz, blocks);
    if (!recordR.ok) return recordR;
    next.chunks[key] = recordR.value;
    records.push(recordR.value);
  }
  return ok({ world: next, records });
}

export interface ClearChunkOutcome {
  world: VoxelWorld;
  /** True when an edited record was actually removed. */
  cleared: boolean;
}

/** Drop a chunk's edited record, reverting it to seed generation. */
export function clearChunkEdits(world: VoxelWorld, cx: number, cy: number, cz: number): VoxelResult<ClearChunkOutcome> {
  const dbR = worldDatabaseResult(world);
  if (!dbR.ok) return dbR;
  if (!isValidChunkCoord(cx, cy, cz)) {
    return err(VOX_ERR.COORDINATE_OUT_OF_RANGE, `chunk coordinate (${cx}, ${cy}, ${cz}) outside +/-${MAX_CHUNK_COORD}`);
  }
  const key = chunkKey(cx, cy, cz);
  const cleared = hasChunkEdits(world, cx, cy, cz);
  const next = cloneWorld(world);
  if (cleared) delete next.chunks[key];
  return ok({ world: next, cleared });
}

/**
 * Canonical world hash: SHA-256 over the database fingerprint,
 * the sorted (key, checksum) list of edited records, and the
 * session exactly-once ledger (last step + sorted applied
 * editIds; absent fields canonicalize to 0/empty). Depends
 * only on authoritative state — resident/unloaded runtime
 * sets never affect it.
 */
export function worldHash(world: VoxelWorld): string {
  const db = requireWorldDatabase(world);
  const entries = Object.keys(world.chunks).sort()
    .map((key) => `${key}:${world.chunks[key]!.checksum}`)
    .join(';');
  const edits = Object.keys(world.appliedEdits ?? {}).sort().join(',');
  return sha256Hex(`voxworld1|${seedFingerprint(db)}|${entries}|step=${world.lastSessionStep ?? 0}|edits=${edits}`);
}

/** Hash of a world database alone (its seed fingerprint). */
export function hashVoxelDatabase(db: VoxelWorldDatabase): string {
  return sha256Hex(canonical(db));
}

/**
 * Deep-validate a whole world: database valid, every record
 * key matches its coordinates, every record passes
 * validateChunkRecord.
 */
export function validateVoxelWorld(world: unknown): VoxelValidationIssue[] {
  if (!isRecord(world)) return [issue(VOX_ERR.INVALID_STATE, 'voxel world must be an object')];
  const w = world as unknown as VoxelWorld;
  if (w.database === null || w.database === undefined) {
    return [issue(VOX_ERR.NOT_INITIALIZED, 'voxel world has no database')];
  }
  const errors = validateVoxelDatabase(w.database);
  if (errors.length > 0) return errors;
  if (!isRecord(w.chunks)) {
    return [issue(VOX_ERR.INVALID_STATE, 'voxel world chunks must be an object keyed by chunk key')];
  }
  for (const [key, record] of Object.entries(w.chunks)) {
    const parsed = parseChunkKey(key);
    if (!parsed) {
      errors.push(issue(VOX_ERR.INVALID_STATE, `chunk key '${key}' is not a valid "cx,cy,cz" key`));
      continue;
    }
    if (!isRecord(record) || record.cx !== parsed.cx || record.cy !== parsed.cy || record.cz !== parsed.cz) {
      errors.push(issue(VOX_ERR.INVALID_STATE, `chunk record under key '${key}' does not carry matching coordinates`));
      continue;
    }
    for (const iss of validateChunkRecord(record, w.database)) {
      errors.push(issue(iss.code, `chunk '${key}': ${iss.message}`));
    }
  }
  // Session exactly-once ledger (U2): when present it must be a
  // record of editId -> step with every receipt step inside
  // 0..lastSessionStep; a ledger without a step clock (or the
  // reverse inconsistency) is forged state, refused by name.
  const lastStep = w.lastSessionStep;
  if (lastStep !== undefined && (!isInt(lastStep) || lastStep < 0)) {
    errors.push(issue(VOX_ERR.INVALID_STATE, `lastSessionStep must be a non-negative integer, got ${lastStep}`));
  }
  if (w.appliedEdits !== undefined) {
    if (!isRecord(w.appliedEdits)) {
      errors.push(issue(VOX_ERR.INVALID_STATE, 'appliedEdits must be an object keyed by editId'));
    } else {
      const entries = Object.entries(w.appliedEdits);
      if (entries.length > 0 && lastStep === undefined) {
        errors.push(issue(VOX_ERR.INVALID_STATE, 'appliedEdits carries receipts but lastSessionStep is absent'));
      }
      for (const [editId, step] of entries) {
        if (editId.length === 0) {
          errors.push(issue(VOX_ERR.INVALID_STATE, 'appliedEdits keys must be non-empty editIds'));
        }
        if (!isInt(step) || step < 0 || (isInt(lastStep) && step > lastStep)) {
          errors.push(issue(VOX_ERR.INVALID_STATE, `appliedEdits['${editId}'] step ${step} outside 0..${lastStep}`));
        }
      }
    }
  }
  return errors;
}

// ---- Streaming planner ---------------------------------------------------------------------------

function chebyshev(a: ChunkCoord, b: ChunkCoord): number {
  return Math.max(Math.abs(a.cx - b.cx), Math.abs(a.cy - b.cy), Math.abs(a.cz - b.cz));
}

function compareChunkKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Desired chunk keys within Chebyshev `radius` of the observer
 * chunk, nearest-first (distance ascending, key ascending as
 * the deterministic tie-break).
 */
export function desiredChunkKeys(observer: ChunkCoord, radius: number): string[] {
  const entries: Array<{ key: string; dist: number }> = [];
  for (let dz = -radius; dz <= radius; dz++) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const c = { cx: observer.cx + dx, cy: observer.cy + dy, cz: observer.cz + dz };
        if (!isValidChunkCoord(c.cx, c.cy, c.cz)) continue;
        entries.push({ key: chunkKey(c), dist: Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) });
      }
    }
  }
  entries.sort((a, b) => a.dist - b.dist || compareChunkKeys(a.key, b.key));
  return entries.map((e) => e.key);
}

/**
 * Pure streaming plan (G6_PLAN §3/§6). Desired chunks are
 * those within `radius` (Chebyshev) of the observer; resident
 * chunks are kept while within radius + hysteresis and
 * unloaded only beyond it. Budget exhaustion defers loads —
 * it never unloads a chunk inside radius + hysteresis and
 * never evicts resident data to make room: when the resident
 * cap is already met by kept chunks, every missing chunk is
 * deferred. Unparseable resident keys are ignored (they name
 * no chunk this planner can reason about).
 */
export function planStreaming(
  observer: ChunkCoord,
  radius: number,
  hysteresis: number,
  residentKeys: readonly string[],
  budgets: Partial<StreamingBudgets> = {},
): StreamingPlan {
  if (!observer || !isValidChunkCoord(observer.cx, observer.cy, observer.cz)) {
    throw new VoxelError(VOX_ERR.COORDINATE_OUT_OF_RANGE, 'observer chunk coordinate outside the supported range');
  }
  if (!isInt(radius) || radius < 0 || radius > 64) {
    throw new VoxelError(VOX_ERR.INVALID_ARGUMENT, `radius must be an integer 0..64, got ${radius}`);
  }
  if (!isInt(hysteresis) || hysteresis < 0 || hysteresis > 64) {
    throw new VoxelError(VOX_ERR.INVALID_ARGUMENT, `hysteresis must be an integer 0..64, got ${hysteresis}`);
  }
  const maxResident = budgets.maxResidentChunks ?? DEFAULT_STREAMING_BUDGETS.maxResidentChunks;
  const loadPerStep = budgets.loadPerStep ?? DEFAULT_STREAMING_BUDGETS.loadPerStep;
  if (!isInt(maxResident) || maxResident < 0) {
    throw new VoxelError(VOX_ERR.INVALID_ARGUMENT, `maxResidentChunks must be an integer >= 0, got ${maxResident}`);
  }
  if (!isInt(loadPerStep) || loadPerStep < 0) {
    throw new VoxelError(VOX_ERR.INVALID_ARGUMENT, `loadPerStep must be an integer >= 0, got ${loadPerStep}`);
  }

  const keepRadius = radius + hysteresis;
  const resident = new Map<string, ChunkCoord>();
  for (const key of residentKeys) {
    const parsed = parseChunkKey(key);
    if (parsed && isValidChunkCoord(parsed.cx, parsed.cy, parsed.cz)) resident.set(key, parsed);
  }

  const toUnload: Array<{ key: string; dist: number }> = [];
  let keptResidents = 0;
  for (const [key, coord] of resident) {
    const dist = chebyshev(observer, coord);
    if (dist > keepRadius) toUnload.push({ key, dist });
    else keptResidents++;
  }
  toUnload.sort((a, b) => b.dist - a.dist || compareChunkKeys(a.key, b.key));

  const missing = desiredChunkKeys(observer, radius).filter((key) => !resident.has(key));
  const capacity = Math.max(0, maxResident - keptResidents);
  const loadCount = Math.min(loadPerStep, capacity, missing.length);
  return {
    toLoad: missing.slice(0, loadCount),
    toUnload: toUnload.map((e) => e.key),
    deferred: missing.slice(loadCount),
  };
}

// ---- Session step (U2) ---------------------------------------------------------------------------
//
// The pure core behind the voxel.sessionStep M0 command,
// mirroring applyRtsSessionStep's role: per-step player
// mine/place intents travel the Command Pipeline (WAL/undo/
// permissions) instead of bypassing it. Unlike the RTS batch
// (all-or-nothing), voxel intents are validated per item
// against the evolving world: a rejected intent is recorded
// and skipped, the valid subset applies in submission order.
// Exactly-once mirrors the RTS settlementId ledger: every
// applied edit records its editId in world.appliedEdits, and
// a resubmitted editId is reported as a duplicate and never
// re-applied (even across snapshot/restore, since the ledger
// is authoritative state). Rejected edits record no receipt,
// so a corrected retry may still apply. A batch whose step
// is older than the world's last accepted step is refused
// wholesale (VOX_STALE_STEP) — replayed batches can never
// resurrect old intents.

export interface VoxelSessionEdit {
  /** Exactly-once key, minted by the session (non-empty). */
  editId: string;
  kind: 'mine' | 'place';
  x: number;
  y: number;
  z: number;
  /** Place target block id (required for place; mine sets air). */
  block?: number;
}

export interface VoxelEditRejection {
  editId: string;
  code: string;
  message: string;
}

export interface VoxelSessionStepArgs {
  step: number;
  edits?: VoxelSessionEdit[];
}

export interface VoxelSessionStepOutcome {
  world: VoxelWorld;
  /** editIds applied by this batch, in submission order. */
  applied: string[];
  /** editIds already receipted (exactly-once duplicates). */
  duplicates: string[];
  /** Per-item rejections, in submission order. */
  rejections: VoxelEditRejection[];
  /** Chunk records written, one per touched chunk, sorted by key. */
  records: VoxelChunkRecord[];
}

/** Bounded batch size (one fixed step of player intents). */
export const MAX_VOXEL_STEP_EDITS = 1024;

function isReplaceable(db: VoxelWorldDatabase, blockId: number): boolean {
  if (blockId === 0) return true;
  const def = blockDefOf(db, blockId);
  return !!def && !def.solid && def.transparent === true;
}

/**
 * Apply one session step of mine/place intents (pure). Batch-
 * level failures (uninitialized world, malformed args, stale
 * step) return err and leave the input untouched; item-level
 * failures land in outcome.rejections with named codes while
 * the valid subset applies. Mine requires a non-air target
 * (VOX_NOTHING_TO_MINE); place requires a palette non-air
 * block and a replaceable target cell — air or a non-solid
 * transparent block such as water (VOX_CELL_OCCUPIED).
 */
export function applyVoxelSessionStep(
  world: VoxelWorld, args: VoxelSessionStepArgs,
): VoxelResult<VoxelSessionStepOutcome> {
  const dbR = worldDatabaseResult(world);
  if (!dbR.ok) return dbR;
  const db = dbR.value;
  if (!args || !isInt(args.step) || args.step < 0) {
    return err(VOX_ERR.INVALID_ARGUMENT, `step must be a non-negative integer, got ${args?.step}`);
  }
  const edits = args.edits ?? [];
  if (!Array.isArray(edits)) return err(VOX_ERR.INVALID_ARGUMENT, 'edits must be an array');
  if (edits.length > MAX_VOXEL_STEP_EDITS) {
    return err(VOX_ERR.INVALID_ARGUMENT, `edits count ${edits.length} exceeds ${MAX_VOXEL_STEP_EDITS}`);
  }
  const lastStep = world.lastSessionStep ?? 0;
  if (args.step < lastStep) {
    return err(VOX_ERR.STALE_STEP, `session step ${args.step} is older than the world's last accepted step ${lastStep}`);
  }

  let next = cloneWorld(world);
  const appliedEdits: Record<string, number> = { ...(world.appliedEdits ?? {}) };
  const applied: string[] = [];
  const duplicates: string[] = [];
  const rejections: VoxelEditRejection[] = [];
  const recordsByKey = new Map<string, VoxelChunkRecord>();
  const reject = (editId: string, code: string, message: string): void => {
    rejections.push({ editId, code, message });
  };

  for (const [i, e] of edits.entries()) {
    if (!isRecord(e)) {
      reject(`#${i}`, VOX_ERR.INVALID_ARGUMENT, `edits[${i}] must be an object`);
      continue;
    }
    const editId = typeof e['editId'] === 'string' && e['editId'].length > 0 ? e['editId'] : null;
    if (editId === null) {
      reject(`#${i}`, VOX_ERR.INVALID_ARGUMENT, `edits[${i}] editId must be a non-empty string`);
      continue;
    }
    if (appliedEdits[editId] !== undefined) {
      duplicates.push(editId);
      continue;
    }
    const kind = e['kind'];
    if (kind !== 'mine' && kind !== 'place') {
      reject(editId, VOX_ERR.INVALID_ARGUMENT, `edit '${editId}' kind must be 'mine' or 'place', got ${kind}`);
      continue;
    }
    const { x, y, z } = e as { x: unknown; y: unknown; z: unknown };
    if (!isValidWorldCoord(x, y, z)) {
      reject(editId, VOX_ERR.COORDINATE_OUT_OF_RANGE, `edit '${editId}' coordinate (${x}, ${y}, ${z}) outside the supported range`);
      continue;
    }
    const wx = x as number, wy = y as number, wz = z as number;
    let current: number;
    try {
      current = getBlock(next, wx, wy, wz);
    } catch (thrown) {
      if (thrown instanceof VoxelError) {
        reject(editId, thrown.code, `edit '${editId}': ${thrown.message}`);
        continue;
      }
      throw thrown;
    }
    let targetBlock: number;
    if (kind === 'mine') {
      if (current === 0) {
        reject(editId, VOX_ERR.NOTHING_TO_MINE, `edit '${editId}' mines air at (${wx}, ${wy}, ${wz})`);
        continue;
      }
      targetBlock = 0;
    } else {
      const block = e['block'];
      if (!isInt(block) || block === 0) {
        reject(editId, VOX_ERR.INVALID_ARGUMENT, `edit '${editId}' place block must be a non-air palette id, got ${block}`);
        continue;
      }
      if (!blockDefOf(db, block)) {
        reject(editId, VOX_ERR.BLOCK_NOT_IN_PALETTE, `edit '${editId}' block ${block} is not in the world palette`);
        continue;
      }
      if (!isReplaceable(db, current)) {
        reject(editId, VOX_ERR.CELL_OCCUPIED, `edit '${editId}' places into occupied cell (${wx}, ${wy}, ${wz}) holding block ${current}`);
        continue;
      }
      targetBlock = block;
    }
    const setR = setBlockInWorld(next, wx, wy, wz, targetBlock);
    if (!setR.ok) {
      reject(editId, setR.code, `edit '${editId}': ${setR.message}`);
      continue;
    }
    next = setR.value.world;
    recordsByKey.set(chunkKey(worldToChunk(wx, wy, wz)), setR.value.record);
    appliedEdits[editId] = args.step;
    applied.push(editId);
  }

  next.appliedEdits = appliedEdits;
  next.lastSessionStep = args.step;
  const records = [...recordsByKey.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([, r]) => r);
  return ok({ world: next, applied, duplicates, rejections, records });
}

// ---- Scene anchor (U2) ---------------------------------------------------------------------------
//
// The VoxelWorld component on one anchor entity carries the
// authoritative VoxelWorld (database + edited records +
// session ledger). Exactly one VoxelWorld component may exist
// per scene; a second one is a forged/ambiguous scene and is
// refused by name (VOX_DUPLICATE_WORLD), mirroring the G8
// RtsMatch anchor. Unknown fields on the component are
// preserved verbatim across writes.

export interface VoxelWorldComponentData {
  world: VoxelWorld | null;
  enabled: boolean;
  [key: string]: unknown;
}

export interface VoxelAnchor {
  entityId: string;
  component: VoxelWorldComponentData;
}

type VoxelSceneLike = {
  entities: Record<string, { id: string; components: Record<string, Record<string, unknown>> }>;
};

/** Every entity carrying a VoxelWorld component, sorted by entity id. */
export function voxelAnchorsOfScene(scene: VoxelSceneLike): VoxelAnchor[] {
  const anchors: VoxelAnchor[] = [];
  for (const e of Object.values(scene.entities)) {
    const comp = e.components['VoxelWorld'];
    if (!comp) continue;
    anchors.push({ entityId: e.id, component: comp as unknown as VoxelWorldComponentData });
  }
  anchors.sort((a, b) => (a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0));
  return anchors;
}

/**
 * The scene's single VoxelWorld anchor, or null when the
 * scene has none. Throws VoxelError(VOX_DUPLICATE_WORLD)
 * when more than one anchor exists (ambiguous authority is
 * never guessed).
 */
export function voxelAnchorOfScene(scene: VoxelSceneLike): VoxelAnchor | null {
  const anchors = voxelAnchorsOfScene(scene);
  if (anchors.length === 0) return null;
  if (anchors.length > 1) {
    throw new VoxelError(VOX_ERR.DUPLICATE_WORLD,
      `scene carries ${anchors.length} VoxelWorld components (${anchors.map((a) => a.entityId).join(', ')}); exactly one voxel authority is allowed`);
  }
  return anchors[0]!;
}

/**
 * Deep-validate one VoxelWorld component payload (scene-load
 * gate, G6_PLAN §4): shape, then the full world validation
 * (database, every edited record's checksum/fingerprint/
 * palette/payload, session ledger). A fresh anchor (world
 * null, or a database-less world with no edited records and
 * no session receipts) is valid; edited records or receipts
 * without a database are forged state.
 */
export function validateVoxelWorldComponent(raw: unknown): VoxelValidationIssue[] {
  if (!isRecord(raw)) return [issue(VOX_ERR.INVALID_STATE, 'VoxelWorld component must be an object')];
  const issues: VoxelValidationIssue[] = [];
  if (raw['enabled'] !== undefined && typeof raw['enabled'] !== 'boolean') {
    issues.push(issue(VOX_ERR.INVALID_STATE, 'VoxelWorld.enabled must be a boolean'));
  }
  const world = raw['world'] ?? null;
  if (world === null) return issues;
  if (!isRecord(world)) {
    issues.push(issue(VOX_ERR.INVALID_STATE, 'VoxelWorld.world must be an object or null'));
    return issues;
  }
  const w = world as unknown as VoxelWorld;
  if (w.database === null || w.database === undefined) {
    if (isRecord(w.chunks) && Object.keys(w.chunks).length > 0) {
      issues.push(issue(VOX_ERR.INVALID_STATE, 'VoxelWorld carries edited chunk records without a database'));
    }
    if (isRecord(w.appliedEdits) && Object.keys(w.appliedEdits).length > 0) {
      issues.push(issue(VOX_ERR.INVALID_STATE, 'VoxelWorld carries session edit receipts without a database'));
    }
    if (w.chunks !== undefined && !isRecord(w.chunks)) {
      issues.push(issue(VOX_ERR.INVALID_STATE, 'VoxelWorld.chunks must be an object keyed by chunk key'));
    }
    return issues;
  }
  issues.push(...validateVoxelWorld(w));
  return issues;
}

/**
 * Write a world into an anchor entity's VoxelWorld component
 * (unknown component fields preserved). The entity must
 * already exist; anchor creation is the command layer's job
 * (it owns entity creation + footprints). Ownership mirrors
 * writeRtsMatch: the passed world is adopted by reference,
 * not cloned — callers pass freshly produced core states
 * into an executor draft they already own and must not
 * retain or mutate the passed object after the write.
 */
export function writeVoxelWorld(scene: VoxelSceneLike, entityId: string, world: VoxelWorld | null): void {
  const entity = scene.entities[entityId];
  if (!entity) throw new VoxelError(VOX_ERR.NOT_INITIALIZED, `VoxelWorld anchor entity '${entityId}' does not exist`);
  const prev = (entity.components['VoxelWorld'] ?? {}) as Record<string, unknown>;
  entity.components['VoxelWorld'] = {
    ...prev,
    world,
    enabled: prev['enabled'] !== false,
  } as Record<string, unknown>;
}
