// G6 voxel streaming core unit tests (U1): coordinate math
// incl. negatives, database validation, seed determinism,
// terrain rules, codec canonicality, forged-record rejection,
// pure world edits, world hash stability, streaming budgets.
// Style mirrors racing.test.ts / rts.test.ts.
import { describe, expect, it } from 'vitest';
import {
  CHUNK_SIZE, CHUNK_VOLUME, VOXEL_FORMAT_VERSION, MAX_CHUNK_COORD, VOX_ERR, VoxelError,
  floorDiv, worldToChunk, chunkLocal, chunkKey, parseChunkKey, localIndex, localCoordsFromIndex,
  isValidWorldCoord, chunkFaceNeighborKeys, chunkNeighborhoodKeys, meshStaleChunkKeys,
  validateVoxelDatabase, voxelTerrainHeightAt, generateBlockAt, generateChunk,
  paletteBits, chunkPayloadBytes, encodeChunk, decodeChunk,
  seedFingerprint, chunkChecksum, makeChunkRecord, validateChunkRecord,
  emptyVoxelWorld, createVoxelWorld, setVoxelWorldDatabase, getChunkBlocks, getBlock,
  getNeighborBlock, hasChunkEdits, setBlockInWorld, applyBlockEdits, clearChunkEdits,
  worldHash, validateVoxelWorld, desiredChunkKeys, planStreaming,
  type VoxelWorldDatabase, type VoxelWorld, type VoxelChunkRecord,
} from '../src/voxel.js';

const BLOCKS = [
  { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
  { id: 1, name: 'grass', solid: true, color: '#5fae3f' },
  { id: 2, name: 'dirt', solid: true, color: '#8a5a33' },
  { id: 3, name: 'stone', solid: true, color: '#7d7d7d' },
  { id: 4, name: 'sand', solid: true, color: '#e3d18b' },
  { id: 5, name: 'water', solid: false, transparent: true, color: '#3366cc' },
  { id: 6, name: 'snow', solid: true, color: '#f2f7fa' },
  { id: 7, name: 'ore', solid: true, color: '#c9a227' },
  { id: 8, name: 'wood', solid: true, color: '#7a4a21' },
  { id: 9, name: 'leaves', solid: true, transparent: true, color: '#3e7d2e' },
  { id: 10, name: 'glass', solid: true, transparent: true, color: '#cfe8ef' },
  { id: 20, name: 'ember crystal', solid: true, color: '#ff7722' },
];

const DB: VoxelWorldDatabase = {
  seed: 20261208, generatorVersion: 1, baseHeight: 10, amplitude: 6, seaLevel: 8, biomeScale: 16,
  blocks: BLOCKS,
};
const FLAT_DB: VoxelWorldDatabase = { ...DB, seed: 7, baseHeight: 10, amplitude: 0, seaLevel: 5, biomeScale: 8 };
const WATER_DB: VoxelWorldDatabase = { ...DB, seed: 7, baseHeight: 5, amplitude: 0, seaLevel: 8, biomeScale: 8 };
const SNOW_DB: VoxelWorldDatabase = { ...DB, seed: 99, baseHeight: 10, amplitude: 40, seaLevel: 0, biomeScale: 16 };

function newWorld(db: VoxelWorldDatabase = DB): VoxelWorld {
  const r = createVoxelWorld(db);
  if (!r.ok) throw new Error(r.message);
  return r.value;
}

function expectVoxelThrow(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(VoxelError);
    expect((e as VoxelError).code).toBe(code);
    return;
  }
  throw new Error(`expected VoxelError ${code}, but nothing was thrown`);
}

function codesOf(issues: Array<{ code: string }>): string[] {
  return issues.map((i) => i.code);
}

// ---- Coordinates -------------------------------------------------------------------------

describe('coordinates', () => {
  it('floorDiv is mathematical floor, including negatives', () => {
    expect(floorDiv(0, 16)).toBe(0);
    expect(floorDiv(15, 16)).toBe(0);
    expect(floorDiv(16, 16)).toBe(1);
    expect(floorDiv(-1, 16)).toBe(-1);
    expect(floorDiv(-16, 16)).toBe(-1);
    expect(floorDiv(-17, 16)).toBe(-2);
    expect(floorDiv(7, -2)).toBe(-4);
    expect(floorDiv(-7, -2)).toBe(3);
    expectVoxelThrow(() => floorDiv(1, 0), VOX_ERR.INVALID_ARGUMENT);
  });

  it('world -> chunk + local round-trips exactly, negatives included', () => {
    const coords: Array<[number, number, number]> = [
      [0, 0, 0], [15, 15, 15], [16, 0, -16], [-1, -1, -1], [-16, -17, 31],
      [1000, -999, 12345], [-123456, 789, -1], [16_000_015, -16_000_000, 0],
    ];
    for (const [x, y, z] of coords) {
      const c = worldToChunk(x, y, z);
      const l = chunkLocal(x, y, z);
      expect(l.lx).toBeGreaterThanOrEqual(0);
      expect(l.lx).toBeLessThan(CHUNK_SIZE);
      expect(l.ly).toBeGreaterThanOrEqual(0);
      expect(l.ly).toBeLessThan(CHUNK_SIZE);
      expect(l.lz).toBeGreaterThanOrEqual(0);
      expect(l.lz).toBeLessThan(CHUNK_SIZE);
      expect(c.cx * CHUNK_SIZE + l.lx).toBe(x);
      expect(c.cy * CHUNK_SIZE + l.ly).toBe(y);
      expect(c.cz * CHUNK_SIZE + l.lz).toBe(z);
    }
    expect(worldToChunk(-1, -1, -1)).toEqual({ cx: -1, cy: -1, cz: -1 });
    expect(chunkLocal(-1, -1, -1)).toEqual({ lx: 15, ly: 15, lz: 15 });
  });

  it('chunkKey / parseChunkKey round-trip and reject malformed keys', () => {
    expect(chunkKey(1, -2, 3)).toBe('1,-2,3');
    expect(chunkKey({ cx: -5, cy: 0, cz: 7 })).toBe('-5,0,7');
    expect(parseChunkKey('-5,0,7')).toEqual({ cx: -5, cy: 0, cz: 7 });
    expect(parseChunkKey('0,0,0')).toEqual({ cx: 0, cy: 0, cz: 0 });
    for (const bad of ['', '1,2', '1,2,3,4', 'a,b,c', '1.5,0,0', '01,0,0', ' 1,0,0', '1,0,0 ', '+1,0,0', null, 42, undefined]) {
      expect(parseChunkKey(bad)).toBeNull();
    }
  });

  it('localIndex is a bijection over 0..4095', () => {
    const seen = new Set<number>();
    for (let ly = 0; ly < 16; ly++) {
      for (let lz = 0; lz < 16; lz++) {
        for (let lx = 0; lx < 16; lx++) {
          const idx = localIndex(lx, ly, lz);
          seen.add(idx);
          expect(localCoordsFromIndex(idx)).toEqual({ lx, ly, lz });
        }
      }
    }
    expect(seen.size).toBe(CHUNK_VOLUME);
    expect(Math.min(...seen)).toBe(0);
    expect(Math.max(...seen)).toBe(CHUNK_VOLUME - 1);
  });

  it('world coordinate range validation honors the chunk bound', () => {
    expect(isValidWorldCoord(16_000_015, 0, 0)).toBe(true);
    expect(isValidWorldCoord(16_000_016, 0, 0)).toBe(false);
    expect(isValidWorldCoord(-16_000_000, 0, 0)).toBe(true);
    expect(isValidWorldCoord(-16_000_001, 0, 0)).toBe(false);
    expect(isValidWorldCoord(1.5, 0, 0)).toBe(false);
    expect(isValidWorldCoord(Number.NaN, 0, 0)).toBe(false);
  });

  it('neighborhood keys: 6 face neighbors, 26 full neighbors, all unique', () => {
    const face = chunkFaceNeighborKeys(0, 0, 0);
    expect(face).toEqual(['-1,0,0', '1,0,0', '0,-1,0', '0,1,0', '0,0,-1', '0,0,1']);
    const hood = chunkNeighborhoodKeys(2, -3, 4);
    expect(hood).toHaveLength(26);
    expect(new Set(hood).size).toBe(26);
    expect(hood).not.toContain('2,-3,4');
    for (const k of face.map((f) => {
      const p = parseChunkKey(f)!;
      return chunkKey(p.cx + 2, p.cy - 3, p.cz + 4);
    })) {
      expect(hood).toContain(k);
    }
  });

  it('meshStaleChunkKeys covers border neighbors only when touching a border', () => {
    expect(meshStaleChunkKeys(8, 8, 8)).toEqual(['0,0,0']);
    expect(meshStaleChunkKeys(15, 8, 8)).toEqual(['0,0,0', '1,0,0']);
    expect(meshStaleChunkKeys(16, 8, 8)).toEqual(['1,0,0', '0,0,0']);
    expect(meshStaleChunkKeys(0, 0, 0)).toEqual(['0,0,0', '-1,0,0', '0,-1,0', '0,0,-1']);
    expect(meshStaleChunkKeys(-1, -1, -1)).toEqual(['-1,-1,-1', '0,-1,-1', '-1,0,-1', '-1,-1,0']);
  });
});

// ---- Database validation -------------------------------------------------------------------

describe('database validation', () => {
  it('accepts the fixture databases', () => {
    expect(validateVoxelDatabase(DB)).toEqual([]);
    expect(validateVoxelDatabase(FLAT_DB)).toEqual([]);
    expect(validateVoxelDatabase(SNOW_DB)).toEqual([]);
  });

  it('rejects duplicate block ids and a missing air block', () => {
    const dup: VoxelWorldDatabase = { ...DB, blocks: [...BLOCKS, { id: 3, name: 'stone2', solid: true, color: '#111111' }] };
    expect(codesOf(validateVoxelDatabase(dup))).toContain(VOX_ERR.DUPLICATE_ID);
    const noAir: VoxelWorldDatabase = { ...DB, blocks: BLOCKS.filter((b) => b.id !== 0) };
    const issues = validateVoxelDatabase(noAir);
    expect(codesOf(issues)).toContain(VOX_ERR.INVALID_DATABASE);
    expect(issues.some((i) => i.message.includes('id 0'))).toBe(true);
  });

  it('rejects solid air, bad colors, empty names and non-boolean solid', () => {
    const bad = {
      ...DB,
      blocks: [
        { id: 0, name: 'air', solid: true, color: '#000000' },
        { id: 1, name: '', solid: true, color: 'green' },
        { id: 2, name: 'dirt', solid: 'yes', color: '#8a5a33' },
      ],
    };
    const messages = validateVoxelDatabase(bad).map((i) => i.message).join('\n');
    expect(messages).toContain('must not be solid');
    expect(messages).toContain('name must be');
    expect(messages).toContain("color must be a '#rrggbb'");
    expect(messages).toContain('solid must be a boolean');
  });

  it('rejects NaN, Infinity and out-of-bounds numeric fields', () => {
    const bad = { ...DB, seed: -1, amplitude: Number.NaN, biomeScale: 0, baseHeight: Number.POSITIVE_INFINITY, seaLevel: 1.5 };
    const messages = validateVoxelDatabase(bad).map((i) => i.message).join('\n');
    expect(messages).toContain('seed');
    expect(messages).toContain('amplitude must not be NaN');
    expect(messages).toContain('biomeScale');
    expect(messages).toContain('baseHeight must be finite');
    expect(messages).toContain('seaLevel');
    expect(validateVoxelDatabase(null)).toHaveLength(1);
    expect(validateVoxelDatabase({ ...DB, blocks: 'nope' }).length).toBeGreaterThan(0);
  });

  it('rejects an unsupported generatorVersion by name', () => {
    const issues = validateVoxelDatabase({ ...DB, generatorVersion: 2 });
    expect(codesOf(issues)).toContain(VOX_ERR.VERSION_UNSUPPORTED);
    expectVoxelThrow(() => generateChunk({ ...DB, generatorVersion: 2 }, 0, 0, 0), VOX_ERR.VERSION_UNSUPPORTED);
  });
});

// ---- Deterministic generation ----------------------------------------------------------------

describe('deterministic generation', () => {
  it('same seed generates byte-identical chunks and records', () => {
    const a = generateChunk(DB, -2, 0, 3);
    const b = generateChunk(DB, -2, 0, 3);
    expect(a).toEqual(b);
    const encA = encodeChunk(a);
    const encB = encodeChunk(b);
    expect(encA).toEqual(encB);
    const recA = makeChunkRecord(DB, -2, 0, 3, a);
    const recB = makeChunkRecord(DB, -2, 0, 3, b);
    expect(recA).toEqual(recB);
    // A JSON round-tripped database generates identically.
    const dbJson = JSON.parse(JSON.stringify(DB)) as VoxelWorldDatabase;
    expect(generateChunk(dbJson, -2, 0, 3)).toEqual(a);
  });

  it('a different seed produces different terrain', () => {
    const other: VoxelWorldDatabase = { ...DB, seed: DB.seed + 1 };
    let differs = false;
    for (let cx = -1; cx <= 1 && !differs; cx++) {
      for (let cz = -1; cz <= 1 && !differs; cz++) {
        const a = encodeChunk(generateChunk(DB, cx, 0, cz));
        const b = encodeChunk(generateChunk(other, cx, 0, cz));
        if (a.ok && b.ok && a.value.data !== b.value.data) differs = true;
      }
    }
    expect(differs).toBe(true);
    expect(seedFingerprint(other)).not.toBe(seedFingerprint(DB));
  });

  it('generateBlockAt agrees with generateChunk cell by cell', () => {
    for (const [cx, cy, cz] of [[0, 0, 0], [-1, -1, 2], [3, 1, -2]] as const) {
      const chunk = generateChunk(DB, cx, cy, cz);
      for (let i = 0; i < CHUNK_VOLUME; i += 97) {
        const l = localCoordsFromIndex(i);
        const x = cx * 16 + l.lx;
        const y = cy * 16 + l.ly;
        const z = cz * 16 + l.lz;
        expect(generateBlockAt(DB, x, y, z)).toBe(chunk[i]);
      }
    }
  });

  it('flat world: grass surface, dirt subsurface, stone deep, air above', () => {
    expect(voxelTerrainHeightAt(FLAT_DB, 123, -456)).toBe(10);
    expect(generateBlockAt(FLAT_DB, 0, 10, 0)).toBe(1); // grass
    expect(generateBlockAt(FLAT_DB, 0, 9, 0)).toBe(2); // dirt
    expect(generateBlockAt(FLAT_DB, 0, 7, 0)).toBe(2); // dirt (h-3)
    expect(generateBlockAt(FLAT_DB, 0, 6, 0)).toBe(3); // stone (h-4, ore needs depth >= 5)
    expect(generateBlockAt(FLAT_DB, 0, 11, 0)).toBe(0); // air
    expect([3, 7]).toContain(generateBlockAt(FLAT_DB, 5, 0, 5)); // stone or ore
  });

  it('water fills from the surface up to sea level over a sand floor', () => {
    expect(generateBlockAt(WATER_DB, 0, 5, 0)).toBe(4); // sand floor
    expect(generateBlockAt(WATER_DB, 0, 4, 0)).toBe(4); // sand
    expect(generateBlockAt(WATER_DB, 0, 3, 0)).toBe(4); // sand (h-2)
    expect(generateBlockAt(WATER_DB, 0, 2, 0)).toBe(2); // dirt
    expect(generateBlockAt(WATER_DB, 0, 6, 0)).toBe(5); // water
    expect(generateBlockAt(WATER_DB, 0, 8, 0)).toBe(5); // water at sea level
    expect(generateBlockAt(WATER_DB, 0, 9, 0)).toBe(0); // air above sea level
  });

  it('high columns get a snow surface', () => {
    const snowLine = SNOW_DB.baseHeight + 12 + Math.floor(SNOW_DB.amplitude / 2);
    let found: { x: number; z: number; h: number } | null = null;
    outer: for (let x = -256; x <= 256; x++) {
      for (let z = -256; z <= 256; z++) {
        const h = voxelTerrainHeightAt(SNOW_DB, x, z);
        if (h >= snowLine) {
          found = { x, z, h };
          break outer;
        }
      }
    }
    expect(found).not.toBeNull();
    expect(generateBlockAt(SNOW_DB, found!.x, found!.h, found!.z)).toBe(6); // snow
    expect(generateBlockAt(SNOW_DB, found!.x, found!.h + 1, found!.z)).toBe(0); // air
  });

  it('ore scatters rarely in deep stone and never near the surface', () => {
    let oreCount = 0;
    let deepCount = 0;
    let nonStoneOrOre = 0;
    for (let cx = -2; cx <= 2; cx++) {
      for (let cz = -2; cz <= 2; cz++) {
        const chunk = generateChunk(DB, cx, -1, cz); // y in -16..-1, all deep
        for (let i = 0; i < CHUNK_VOLUME; i++) {
          deepCount++;
          if (chunk[i] === 7) oreCount++;
          else if (chunk[i] !== 3) nonStoneOrOre++;
        }
      }
    }
    expect(nonStoneOrOre).toBe(0);
    expect(oreCount).toBeGreaterThan(0);
    expect(oreCount / deepCount).toBeLessThan(0.02);
    // No ore at depth < 5 anywhere in the surface chunk.
    const surface = generateChunk(DB, 0, 0, 0);
    for (let i = 0; i < CHUNK_VOLUME; i++) {
      if (surface[i] === 7) {
        const l = localCoordsFromIndex(i);
        const h = voxelTerrainHeightAt(DB, l.lx, l.lz);
        expect(h - l.ly).toBeGreaterThanOrEqual(5);
      }
    }
  });

  it('generation rejects invalid databases and out-of-range chunks by name', () => {
    expectVoxelThrow(() => generateChunk(DB, MAX_CHUNK_COORD + 1, 0, 0), VOX_ERR.COORDINATE_OUT_OF_RANGE);
    expectVoxelThrow(() => generateBlockAt(DB, 16_000_016, 0, 0), VOX_ERR.COORDINATE_OUT_OF_RANGE);
    expectVoxelThrow(() => generateChunk({ ...DB, seed: -5 }, 0, 0, 0), VOX_ERR.INVALID_DATABASE);
  });

  it('a minimal palette (air + stone only) still generates solid terrain', () => {
    const minimal: VoxelWorldDatabase = {
      seed: 1, generatorVersion: 1, baseHeight: 4, amplitude: 0, seaLevel: 2, biomeScale: 4,
      blocks: [
        { id: 0, name: 'air', solid: false, color: '#000000' },
        { id: 9, name: 'stone', solid: true, color: '#888888' },
      ],
    };
    expect(validateVoxelDatabase(minimal)).toEqual([]);
    expect(generateBlockAt(minimal, 0, 4, 0)).toBe(9); // surface falls back to stone
    expect(generateBlockAt(minimal, 0, 5, 0)).toBe(0);
  });
});

// ---- Codec -------------------------------------------------------------------------------------

describe('chunk codec', () => {
  it('all-air chunk encodes to bits 0 with an empty payload', () => {
    const enc = encodeChunk(new Uint16Array(CHUNK_VOLUME));
    expect(enc.ok).toBe(true);
    if (!enc.ok) return;
    expect(enc.value.palette).toEqual([0]);
    expect(enc.value.bits).toBe(0);
    expect(enc.value.data).toBe('');
    const dec = decodeChunk(enc.value);
    expect(dec.ok).toBe(true);
    if (dec.ok) expect(dec.value).toEqual(new Uint16Array(CHUNK_VOLUME));
  });

  it('all-same-block chunk round-trips', () => {
    const blocks = new Uint16Array(CHUNK_VOLUME).fill(20);
    const enc = encodeChunk(blocks);
    expect(enc.ok).toBe(true);
    if (!enc.ok) return;
    expect(enc.value.palette).toEqual([20]);
    const dec = decodeChunk(enc.value);
    expect(dec.ok).toBe(true);
    if (dec.ok) expect(dec.value).toEqual(blocks);
  });

  it('bit width follows palette-size boundaries and round-trips exactly', () => {
    const cases: Array<[number, number]> = [[1, 0], [2, 1], [3, 2], [4, 2], [5, 3], [8, 3], [9, 4], [16, 4], [17, 5], [33, 6]];
    for (const [size, bits] of cases) {
      expect(paletteBits(size)).toBe(bits);
      const blocks = new Uint16Array(CHUNK_VOLUME);
      for (let i = 0; i < CHUNK_VOLUME; i++) blocks[i] = i % size;
      const enc = encodeChunk(blocks);
      expect(enc.ok).toBe(true);
      if (!enc.ok) continue;
      expect(enc.value.bits).toBe(bits);
      expect(enc.value.palette).toEqual(Array.from({ length: size }, (_, i) => i));
      const dec = decodeChunk(enc.value);
      expect(dec.ok).toBe(true);
      if (!dec.ok) continue;
      expect(dec.value).toEqual(blocks);
      // Canonical: re-encoding the decoded chunk is byte-identical.
      const reEnc = encodeChunk(dec.value);
      expect(reEnc).toEqual(enc);
    }
  });

  it('generated chunks round-trip byte-identically', () => {
    for (const [cx, cy, cz] of [[0, 0, 0], [-3, -1, 5], [7, 1, -7]] as const) {
      const blocks = generateChunk(DB, cx, cy, cz);
      const enc = encodeChunk(blocks);
      expect(enc.ok).toBe(true);
      if (!enc.ok) continue;
      const dec = decodeChunk(enc.value);
      expect(dec.ok).toBe(true);
      if (!dec.ok) continue;
      expect(dec.value).toEqual(blocks);
      expect(encodeChunk(dec.value)).toEqual(enc);
    }
  });

  it('encode rejects wrong lengths and out-of-range ids', () => {
    const short = encodeChunk(new Uint16Array(100));
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.code).toBe(VOX_ERR.PAYLOAD_LENGTH);
    const bad = new Uint16Array(CHUNK_VOLUME);
    const badArr = [...bad];
    badArr[10] = 65_536;
    const r = encodeChunk(badArr);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(VOX_ERR.INVALID_ARGUMENT);
  });

  it('decode rejects truncated, extended and bit-width-mismatched payloads', () => {
    const blocks = new Uint16Array(CHUNK_VOLUME);
    for (let i = 0; i < CHUNK_VOLUME; i++) blocks[i] = i % 5;
    const enc = encodeChunk(blocks);
    expect(enc.ok).toBe(true);
    if (!enc.ok) return;
    const truncated = decodeChunk({ ...enc.value, data: enc.value.data.slice(0, -4) });
    expect(truncated.ok).toBe(false);
    if (!truncated.ok) expect(truncated.code).toBe(VOX_ERR.PAYLOAD_LENGTH);
    const extended = decodeChunk({ ...enc.value, data: enc.value.data + 'AAAA' });
    expect(extended.ok).toBe(false);
    if (!extended.ok) expect(extended.code).toBe(VOX_ERR.PAYLOAD_LENGTH);
    const wrongBits = decodeChunk({ ...enc.value, bits: enc.value.bits + 1 });
    expect(wrongBits.ok).toBe(false);
    if (!wrongBits.ok) expect(wrongBits.code).toBe(VOX_ERR.PAYLOAD_LENGTH);
    expect(chunkPayloadBytes(5)).toBe(1536);
  });

  it('decode rejects non-canonical base64 and non-ascending palettes', () => {
    const blocks = new Uint16Array(CHUNK_VOLUME);
    for (let i = 0; i < CHUNK_VOLUME; i++) blocks[i] = i % 2;
    const enc = encodeChunk(blocks);
    expect(enc.ok).toBe(true);
    if (!enc.ok) return;
    // 512 payload bytes -> one '=' pad; flip a pad bit in the last data char.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const data = enc.value.data;
    expect(data.endsWith('=')).toBe(true);
    const lastIdx = alphabet.indexOf(data[data.length - 2]!);
    const tampered = data.slice(0, -2) + alphabet[(lastIdx & ~3) | 1] + '=';
    const padTamper = decodeChunk({ ...enc.value, data: tampered });
    expect(padTamper.ok).toBe(false);
    if (!padTamper.ok) expect(padTamper.code).toBe(VOX_ERR.MALFORMED_PAYLOAD);
    const badChar = decodeChunk({ ...enc.value, data: '!!!!' + data.slice(4) });
    expect(badChar.ok).toBe(false);
    const badLen = decodeChunk({ ...enc.value, data: data + 'A' });
    expect(badLen.ok).toBe(false);
    const unsorted = decodeChunk({ palette: [1, 0], data: enc.value.data, bits: 1 });
    expect(unsorted.ok).toBe(false);
    if (!unsorted.ok) expect(unsorted.code).toBe(VOX_ERR.MALFORMED_PAYLOAD);
    const dup = decodeChunk({ palette: [0, 0], data: enc.value.data, bits: 1 });
    expect(dup.ok).toBe(false);
  });

  it('decode rejects palette indexes outside the palette', () => {
    // Palette size 3 (bits 2); 0xff bytes decode to index 3 everywhere.
    const data = Buffer.from(new Uint8Array(chunkPayloadBytes(3)).fill(0xff)).toString('base64');
    const r = decodeChunk({ palette: [0, 1, 2], data, bits: 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(VOX_ERR.BLOCK_NOT_IN_PALETTE);
  });
});

// ---- Chunk records -----------------------------------------------------------------------------

describe('chunk records', () => {
  function baseRecord(): VoxelChunkRecord {
    const r = makeChunkRecord(DB, 1, 0, -1, generateChunk(DB, 1, 0, -1));
    if (!r.ok) throw new Error(r.message);
    return r.value;
  }

  function withChecksum(rec: VoxelChunkRecord): VoxelChunkRecord {
    return { ...rec, checksum: chunkChecksum(rec) };
  }

  it('a freshly made record validates clean and carries version + fingerprint', () => {
    const rec = baseRecord();
    expect(rec.version).toBe(VOXEL_FORMAT_VERSION);
    expect(rec.seedFingerprint).toBe(seedFingerprint(DB));
    expect(rec.checksum).toBe(chunkChecksum(rec));
    expect(validateChunkRecord(rec, DB)).toEqual([]);
  });

  it('seedFingerprint is stable, order-independent and parameter-sensitive', () => {
    expect(seedFingerprint(DB)).toBe(seedFingerprint(structuredClone(DB)));
    const reordered: VoxelWorldDatabase = { ...DB, blocks: [...BLOCKS].reverse() };
    expect(seedFingerprint(reordered)).toBe(seedFingerprint(DB));
    expect(seedFingerprint({ ...DB, amplitude: DB.amplitude + 1 })).not.toBe(seedFingerprint(DB));
    expect(seedFingerprint({ ...DB, seaLevel: DB.seaLevel + 1 })).not.toBe(seedFingerprint(DB));
    expect(seedFingerprint({ ...DB, blocks: BLOCKS.map((b) => (b.id === 1 ? { ...b, color: '#000001' } : b)) }))
      .not.toBe(seedFingerprint(DB));
  });

  it('forged checksum is rejected by name', () => {
    const rec = baseRecord();
    const forged = { ...rec, checksum: (rec.checksum[0] === '0' ? '1' : '0') + rec.checksum.slice(1) };
    expect(codesOf(validateChunkRecord(forged, DB))).toContain(VOX_ERR.CHECKSUM_MISMATCH);
    // Tamper a middle payload character (the tail is zero bytes -> 'AAAA').
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const mid = 10;
    const swapped = alphabet[(alphabet.indexOf(rec.data[mid]!) + 1) % 64]!;
    const forgedData = { ...rec, data: rec.data.slice(0, mid) + swapped + rec.data.slice(mid + 1) };
    expect(forgedData.data).not.toBe(rec.data);
    expect(codesOf(validateChunkRecord(forgedData, DB))).toContain(VOX_ERR.CHECKSUM_MISMATCH);
  });

  it('forged version and fingerprint are rejected by name (checksum repaired)', () => {
    const rec = baseRecord();
    const badVersion = withChecksum({ ...rec, version: VOXEL_FORMAT_VERSION + 1 });
    const vCodes = codesOf(validateChunkRecord(badVersion, DB));
    expect(vCodes).toContain(VOX_ERR.VERSION_UNSUPPORTED);
    expect(vCodes).not.toContain(VOX_ERR.CHECKSUM_MISMATCH);
    const badSeed = withChecksum({ ...rec, seedFingerprint: seedFingerprint({ ...DB, seed: 1 }) });
    const sCodes = codesOf(validateChunkRecord(badSeed, DB));
    expect(sCodes).toContain(VOX_ERR.SEED_MISMATCH);
    expect(sCodes).not.toContain(VOX_ERR.CHECKSUM_MISMATCH);
  });

  it('palette ids outside the world palette are rejected by name', () => {
    const rec = baseRecord();
    const palette = [...rec.palette];
    palette[palette.length - 1] = 999; // keeps size and ascending order
    const forged = withChecksum({ ...rec, palette });
    const codes = codesOf(validateChunkRecord(forged, DB));
    expect(codes).toContain(VOX_ERR.BLOCK_NOT_IN_PALETTE);
    expect(codes).not.toContain(VOX_ERR.CHECKSUM_MISMATCH);
  });

  it('payload length and coordinate forgeries are rejected by name', () => {
    const rec = baseRecord();
    const shortPayload = withChecksum({ ...rec, data: rec.data.slice(0, -4) });
    expect(codesOf(validateChunkRecord(shortPayload, DB))).toContain(VOX_ERR.PAYLOAD_LENGTH);
    const badCoord = withChecksum({ ...rec, cx: MAX_CHUNK_COORD + 1 });
    expect(codesOf(validateChunkRecord(badCoord, DB))).toContain(VOX_ERR.COORDINATE_OUT_OF_RANGE);
    const fractional = withChecksum({ ...rec, cy: 0.5 });
    expect(codesOf(validateChunkRecord(fractional, DB))).toContain(VOX_ERR.COORDINATE_OUT_OF_RANGE);
    expect(validateChunkRecord(null, DB).length).toBeGreaterThan(0);
    expect(validateChunkRecord('chunk', DB).length).toBeGreaterThan(0);
  });

  it('makeChunkRecord refuses blocks outside the world palette', () => {
    const blocks = new Uint16Array(CHUNK_VOLUME).fill(999);
    const r = makeChunkRecord(DB, 0, 0, 0, blocks);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(VOX_ERR.BLOCK_NOT_IN_PALETTE);
  });
});

// ---- World operations ----------------------------------------------------------------------------

describe('world operations', () => {
  it('getBlock on an unedited world equals generation, negatives included', () => {
    const world = newWorld();
    for (const [x, y, z] of [[0, 10, 0], [-1, 5, -1], [100, -20, -100], [-1000, 30, 999]] as const) {
      expect(getBlock(world, x, y, z)).toBe(generateBlockAt(DB, x, y, z));
    }
    expectVoxelThrow(() => getBlock(emptyVoxelWorld(), 0, 0, 0), VOX_ERR.NOT_INITIALIZED);
    expectVoxelThrow(() => getBlock(world, 16_000_016, 0, 0), VOX_ERR.COORDINATE_OUT_OF_RANGE);
    const noDb = setBlockInWorld(emptyVoxelWorld(), 0, 0, 0, 1);
    expect(noDb.ok).toBe(false);
    if (!noDb.ok) expect(noDb.code).toBe(VOX_ERR.NOT_INITIALIZED);
  });

  it('createVoxelWorld rejects invalid databases and clones valid ones', () => {
    const bad = createVoxelWorld({ ...DB, blocks: [] });
    expect(bad.ok).toBe(false);
    const world = newWorld();
    expect(world.chunks).toEqual({});
    expect(world.database).toEqual(DB);
    expect(world.database).not.toBe(DB);
  });

  it('setBlock materializes the chunk, keeps other cells generated, input untouched', () => {
    const world = newWorld();
    const hashBefore = worldHash(world);
    const r = setBlockInWorld(world, 3, 20, 3, 10); // glass in the air
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(getBlock(r.value.world, 3, 20, 3)).toBe(10);
    expect(r.value.record.cx).toBe(0);
    expect(hasChunkEdits(r.value.world, 0, 1, 0)).toBe(true);
    // Neighboring unedited cells still read as generated.
    expect(getBlock(r.value.world, 4, 20, 3)).toBe(generateBlockAt(DB, 4, 20, 3));
    expect(getBlock(r.value.world, 3, 10, 3)).toBe(generateBlockAt(DB, 3, 10, 3));
    // Purity: the input world is byte-identical.
    expect(worldHash(world)).toBe(hashBefore);
    expect(world.chunks).toEqual({});
    expect(worldHash(r.value.world)).not.toBe(hashBefore);
  });

  it('setBlock rejects out-of-palette blocks and bad coordinates with zero change', () => {
    const world = newWorld();
    const hashBefore = worldHash(world);
    const badBlock = setBlockInWorld(world, 0, 0, 0, 999);
    expect(badBlock.ok).toBe(false);
    if (!badBlock.ok) expect(badBlock.code).toBe(VOX_ERR.BLOCK_NOT_IN_PALETTE);
    const badCoord = setBlockInWorld(world, 16_000_016, 0, 0, 1);
    expect(badCoord.ok).toBe(false);
    if (!badCoord.ok) expect(badCoord.code).toBe(VOX_ERR.COORDINATE_OUT_OF_RANGE);
    expect(worldHash(world)).toBe(hashBefore);
    expect(world.chunks).toEqual({});
  });

  it('edits and neighbor queries cross chunk borders consistently', () => {
    let world = newWorld();
    const a = setBlockInWorld(world, 15, 20, 8, 8); // wood, last cell of chunk 0
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    world = a.value.world;
    const b = setBlockInWorld(world, 16, 20, 8, 10); // glass, first cell of chunk 1
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    world = b.value.world;
    expect(getBlock(world, 15, 20, 8)).toBe(8);
    expect(getBlock(world, 16, 20, 8)).toBe(10);
    expect(getNeighborBlock(world, 15, 20, 8, 1, 0, 0)).toBe(10);
    expect(getNeighborBlock(world, 16, 20, 8, -1, 0, 0)).toBe(8);
    expect(getNeighborBlock(world, 0, 20, 0, -1, 0, 0)).toBe(generateBlockAt(DB, -1, 20, 0));
    // Border edit stales both chunks' meshes; interior edit only its own.
    expect(meshStaleChunkKeys(15, 20, 8)).toContain('1,1,0');
    expect(meshStaleChunkKeys(16, 20, 8)).toContain('0,1,0');
    // Negative border: x=-1 (chunk -1) and x=0 (chunk 0).
    const c = setBlockInWorld(world, -1, 20, 0, 20);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(getNeighborBlock(c.value.world, 0, 20, 0, -1, 0, 0)).toBe(20);
    expect(getNeighborBlock(c.value.world, -1, 20, 0, 1, 0, 0)).toBe(generateBlockAt(DB, 0, 20, 0));
  });

  it('applyBlockEdits is atomic: one bad edit rejects the whole batch', () => {
    const world = newWorld();
    const hashBefore = worldHash(world);
    const r = applyBlockEdits(world, [
      { x: 0, y: 20, z: 0, block: 8 },
      { x: 1, y: 20, z: 0, block: 999 },
      { x: 2, y: 20, z: 0, block: 8 },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(VOX_ERR.BLOCK_NOT_IN_PALETTE);
    expect(worldHash(world)).toBe(hashBefore);
    expect(world.chunks).toEqual({});
    expect(getBlock(world, 0, 20, 0)).toBe(generateBlockAt(DB, 0, 20, 0));
  });

  it('duplicate coordinates in one batch are rejected with zero change', () => {
    const world = newWorld();
    const hashBefore = worldHash(world);
    const r = applyBlockEdits(world, [
      { x: 5, y: 20, z: 5, block: 8 },
      { x: 40, y: 20, z: 5, block: 8 },
      { x: 5, y: 20, z: 5, block: 10 },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(VOX_ERR.DUPLICATE_COORDINATE);
    expect(worldHash(world)).toBe(hashBefore);
    expect(world.chunks).toEqual({});
  });

  it('a multi-chunk batch writes one record per touched chunk', () => {
    const world = newWorld();
    const r = applyBlockEdits(world, [
      { x: 0, y: 20, z: 0, block: 8 },
      { x: 1, y: 20, z: 0, block: 8 },
      { x: 100, y: 20, z: -100, block: 10 },
      { x: -1, y: 20, z: -1, block: 20 },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.records).toHaveLength(3);
    expect(Object.keys(r.value.world.chunks).sort()).toEqual(['-1,1,-1', '0,1,0', '6,1,-7']);
    expect(getBlock(r.value.world, 100, 20, -100)).toBe(10);
    expect(getBlock(r.value.world, -1, 20, -1)).toBe(20);
    expect(validateVoxelWorld(r.value.world)).toEqual([]);
    const empty = applyBlockEdits(world, []);
    expect(empty.ok).toBe(true);
    if (empty.ok) expect(worldHash(empty.value.world)).toBe(worldHash(world));
  });

  it('clearChunkEdits reverts to generation and reports whether it cleared', () => {
    const world = newWorld();
    const set = setBlockInWorld(world, 3, 20, 3, 10);
    expect(set.ok).toBe(true);
    if (!set.ok) return;
    const cleared = clearChunkEdits(set.value.world, 0, 1, 0);
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) return;
    expect(cleared.value.cleared).toBe(true);
    expect(getBlock(cleared.value.world, 3, 20, 3)).toBe(generateBlockAt(DB, 3, 20, 3));
    expect(worldHash(cleared.value.world)).toBe(worldHash(world));
    const again = clearChunkEdits(cleared.value.world, 0, 1, 0);
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.value.cleared).toBe(false);
    const bad = clearChunkEdits(world, MAX_CHUNK_COORD + 1, 0, 0);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe(VOX_ERR.COORDINATE_OUT_OF_RANGE);
  });

  it('editing back to the generated value keeps a valid record', () => {
    const world = newWorld();
    const generated = generateBlockAt(DB, 3, 20, 3);
    const set = setBlockInWorld(world, 3, 20, 3, generated);
    expect(set.ok).toBe(true);
    if (!set.ok) return;
    expect(hasChunkEdits(set.value.world, 0, 1, 0)).toBe(true);
    expect(getBlock(set.value.world, 3, 20, 3)).toBe(generated);
    expect(validateVoxelWorld(set.value.world)).toEqual([]);
  });

  it('setVoxelWorldDatabase guards edited worlds with VOX_WORLD_ACTIVE', () => {
    const world = newWorld();
    const set = setBlockInWorld(world, 0, 20, 0, 8);
    expect(set.ok).toBe(true);
    if (!set.ok) return;
    const edited = set.value.world;
    const otherDb: VoxelWorldDatabase = { ...DB, seed: 42 };
    const blocked = setVoxelWorldDatabase(edited, otherDb);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe(VOX_ERR.WORLD_ACTIVE);
    const reset = setVoxelWorldDatabase(edited, otherDb, { reset: true });
    expect(reset.ok).toBe(true);
    if (!reset.ok) return;
    expect(reset.value.chunks).toEqual({});
    expect(getBlock(reset.value, 0, 20, 0)).toBe(generateBlockAt(otherDb, 0, 20, 0));
    // Same fingerprint (block order shuffled) is not a parameter change.
    const shuffled: VoxelWorldDatabase = { ...DB, blocks: [...BLOCKS].reverse() };
    const same = setVoxelWorldDatabase(edited, shuffled);
    expect(same.ok).toBe(true);
    if (same.ok) expect(Object.keys(same.value.chunks)).toHaveLength(1);
    // Unedited worlds accept a new database without reset.
    const fresh = setVoxelWorldDatabase(world, otherDb);
    expect(fresh.ok).toBe(true);
  });

  it('getChunkBlocks returns edited data for edited chunks, generated otherwise', () => {
    const world = newWorld();
    const gen = getChunkBlocks(world, 0, 0, 0);
    expect(gen.ok).toBe(true);
    if (gen.ok) expect(gen.value).toEqual(generateChunk(DB, 0, 0, 0));
    const set = setBlockInWorld(world, 2, 3, 4, 20);
    expect(set.ok).toBe(true);
    if (!set.ok) return;
    const edited = getChunkBlocks(set.value.world, 0, 0, 0);
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.value[localIndex(2, 3, 4)]).toBe(20);
    const expected = generateChunk(DB, 0, 0, 0);
    expected[localIndex(2, 3, 4)] = 20;
    expect(edited.value).toEqual(expected);
  });

  it('validateVoxelWorld catches key/coordinate mismatches and forged records', () => {
    const world = newWorld();
    const set = setBlockInWorld(world, 0, 20, 0, 8);
    expect(set.ok).toBe(true);
    if (!set.ok) return;
    expect(validateVoxelWorld(set.value.world)).toEqual([]);
    const moved: VoxelWorld = {
      database: set.value.world.database,
      chunks: { '5,5,5': set.value.record },
    };
    expect(codesOf(validateVoxelWorld(moved))).toContain(VOX_ERR.INVALID_STATE);
    const forged: VoxelWorld = structuredClone(set.value.world);
    forged.chunks['0,1,0']!.checksum = '0'.repeat(64);
    expect(codesOf(validateVoxelWorld(forged))).toContain(VOX_ERR.CHECKSUM_MISMATCH);
    expect(codesOf(validateVoxelWorld(emptyVoxelWorld()))).toContain(VOX_ERR.NOT_INITIALIZED);
  });

  it('world state survives a JSON round-trip byte-identically', () => {
    const world = newWorld();
    const r = applyBlockEdits(world, [
      { x: 0, y: 20, z: 0, block: 8 },
      { x: -40, y: -5, z: 33, block: 20 },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const revived = JSON.parse(JSON.stringify(r.value.world)) as VoxelWorld;
    expect(validateVoxelWorld(revived)).toEqual([]);
    expect(worldHash(revived)).toBe(worldHash(r.value.world));
    expect(getBlock(revived, -40, -5, 33)).toBe(20);
  });
});

// ---- World hash --------------------------------------------------------------------------------

describe('world hash', () => {
  it('is stable for identical state and independent of edit order', () => {
    const w0 = newWorld();
    const a1 = setBlockInWorld(w0, 0, 20, 0, 8);
    if (!a1.ok) throw new Error(a1.message);
    const a2 = setBlockInWorld(a1.value.world, 100, 20, 0, 10);
    if (!a2.ok) throw new Error(a2.message);
    const b1 = setBlockInWorld(w0, 100, 20, 0, 10);
    if (!b1.ok) throw new Error(b1.message);
    const b2 = setBlockInWorld(b1.value.world, 0, 20, 0, 8);
    if (!b2.ok) throw new Error(b2.message);
    expect(worldHash(a2.value.world)).toBe(worldHash(b2.value.world));
    expect(worldHash(newWorld())).toBe(worldHash(w0));
  });

  it('changes on edit, returns on clear, and ignores streaming residence', () => {
    const w0 = newWorld();
    const h0 = worldHash(w0);
    const set = setBlockInWorld(w0, 0, 20, 0, 8);
    if (!set.ok) throw new Error(set.message);
    const h1 = worldHash(set.value.world);
    expect(h1).not.toBe(h0);
    // Planning loads/unloads (runtime residence) never changes the hash.
    const plan = planStreaming({ cx: 0, cy: 1, cz: 0 }, 2, 1, ['0,1,0', '9,9,9'], { loadPerStep: 4 });
    expect(plan.toUnload).toContain('9,9,9');
    expect(worldHash(set.value.world)).toBe(h1);
    const cleared = clearChunkEdits(set.value.world, 0, 1, 0);
    if (!cleared.ok) throw new Error(cleared.message);
    expect(worldHash(cleared.value.world)).toBe(h0);
  });

  it('different seeds hash differently even with no edits', () => {
    expect(worldHash(newWorld({ ...DB, seed: 1 }))).not.toBe(worldHash(newWorld({ ...DB, seed: 2 })));
    expectVoxelThrow(() => worldHash(emptyVoxelWorld()), VOX_ERR.NOT_INITIALIZED);
  });
});

// ---- Streaming planner -----------------------------------------------------------------------------

describe('streaming planner', () => {
  const OBS = { cx: 0, cy: 0, cz: 0 };

  function dist(key: string): number {
    const p = parseChunkKey(key)!;
    return Math.max(Math.abs(p.cx - OBS.cx), Math.abs(p.cy - OBS.cy), Math.abs(p.cz - OBS.cz));
  }

  it('desiredChunkKeys is nearest-first with the observer first', () => {
    const keys = desiredChunkKeys(OBS, 2);
    expect(keys).toHaveLength(125);
    expect(keys[0]).toBe('0,0,0');
    const dists = keys.map(dist);
    for (let i = 1; i < dists.length; i++) expect(dists[i]!).toBeGreaterThanOrEqual(dists[i - 1]!);
    expect(desiredChunkKeys(OBS, 0)).toEqual(['0,0,0']);
  });

  it('loads missing chunks nearest-first and skips resident ones', () => {
    const resident = desiredChunkKeys(OBS, 1); // 27 resident
    const plan = planStreaming(OBS, 2, 1, resident, { loadPerStep: 1000, maxResidentChunks: 1000 });
    expect(plan.toLoad).toHaveLength(125 - 27);
    expect(plan.deferred).toEqual([]);
    expect(plan.toUnload).toEqual([]);
    for (const k of plan.toLoad) expect(resident).not.toContain(k);
    expect(dist(plan.toLoad[0]!)).toBe(2);
  });

  it('hysteresis keeps the band resident and unloads only beyond it', () => {
    const resident = ['2,0,0', '3,0,0', '4,0,0', '-3,0,0', '0,0,5'];
    const plan = planStreaming(OBS, 2, 1, resident, { loadPerStep: 1000, maxResidentChunks: 1000 });
    // dist 3 == radius + hysteresis: kept. dist 4, 5: unloaded.
    expect(plan.toUnload).toEqual(['0,0,5', '4,0,0']);
    expect(plan.toUnload).not.toContain('3,0,0');
    expect(plan.toUnload).not.toContain('-3,0,0');
    expect(plan.toUnload).not.toContain('2,0,0');
  });

  it('budget exhaustion defers loads and never unloads inside the band', () => {
    // loadPerStep = 0: everything defers, nothing inside the band unloads.
    const resident = desiredChunkKeys(OBS, 1);
    const starved = planStreaming(OBS, 2, 1, resident, { loadPerStep: 0, maxResidentChunks: 1000 });
    expect(starved.toLoad).toEqual([]);
    expect(starved.deferred).toHaveLength(125 - 27);
    expect(starved.toUnload).toEqual([]);
    // Resident cap already met by kept chunks: loads defer, kept chunks stay.
    const capped = planStreaming(OBS, 2, 1, resident, { loadPerStep: 1000, maxResidentChunks: 27 });
    expect(capped.toLoad).toEqual([]);
    expect(capped.deferred).toHaveLength(125 - 27);
    expect(capped.toUnload).toEqual([]);
    // Partial step budget: exactly loadPerStep loads, the rest defer in order.
    const partial = planStreaming(OBS, 2, 1, resident, { loadPerStep: 10, maxResidentChunks: 1000 });
    expect(partial.toLoad).toHaveLength(10);
    expect(partial.deferred).toHaveLength(125 - 27 - 10);
    expect([...partial.toLoad, ...partial.deferred]).toEqual(
      desiredChunkKeys(OBS, 2).filter((k) => !resident.includes(k)),
    );
  });

  it('toUnload only ever contains chunks beyond radius + hysteresis', () => {
    const residents = [
      ...desiredChunkKeys(OBS, 3),
      '10,0,0', '-7,2,1', '0,0,-9', '4,4,4', 'not-a-key',
    ];
    for (const [radius, hysteresis] of [[0, 0], [1, 0], [2, 1], [3, 2], [2, 0]] as const) {
      const plan = planStreaming(OBS, radius, hysteresis, residents, { loadPerStep: 3, maxResidentChunks: 20 });
      for (const k of plan.toUnload) expect(dist(k)).toBeGreaterThan(radius + hysteresis);
      for (const k of plan.toLoad) expect(dist(k)).toBeLessThanOrEqual(radius);
      for (const k of plan.deferred) expect(dist(k)).toBeLessThanOrEqual(radius);
      expect(plan.toLoad.filter((k) => plan.deferred.includes(k))).toEqual([]);
      expect(plan.toLoad.filter((k) => residents.includes(k))).toEqual([]);
    }
  });

  it('rejects invalid planner arguments by name', () => {
    expectVoxelThrow(() => planStreaming(OBS, -1, 0, []), VOX_ERR.INVALID_ARGUMENT);
    expectVoxelThrow(() => planStreaming(OBS, 1, -1, []), VOX_ERR.INVALID_ARGUMENT);
    expectVoxelThrow(() => planStreaming(OBS, 1.5, 0, []), VOX_ERR.INVALID_ARGUMENT);
    expectVoxelThrow(() => planStreaming(OBS, 1, 0, [], { loadPerStep: -1 }), VOX_ERR.INVALID_ARGUMENT);
    expectVoxelThrow(() => planStreaming({ cx: MAX_CHUNK_COORD + 1, cy: 0, cz: 0 }, 1, 0, []), VOX_ERR.COORDINATE_OUT_OF_RANGE);
  });
});
