// G6 voxel streaming E2E (2.3.0 U4): bridge #43 special tests
// VOX-01..15 — coordinate round-trips incl. negatives, seed
// determinism (dual instance + dual process), codec round-trips
// at bit-width boundaries, border-edit cross-chunk consistency
// against an independent non-streamed reference mesher,
// unload/reload byte-identity, budget exhaustion (defer, never
// destroy), SIGKILL WAL recovery (deterministic + prefix
// atomicity), seed/version/coordinate named rejections, forged
// chunk refusal at scene load, single-authority cache-tamper
// detection, M18 restoreVersion + M28 restore-new exactness,
// dual-dataset objective playthroughs with exactly-once
// settlement, streaming baseline tiers (radius 2/4/6 with M26
// contamination classification), and the competitive
// NOT VERIFIED registration boundary. VOX-16 (browser) is U5;
// VOX-17 (regressions) runs after this suite and is recorded in
// docs/evidence/g6/failures.md.
//
//   TMPDIR=$PWD/.tmp ./node_modules/.bin/tsx tests/e2e-g6-voxel.mts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence,
  serializeScene, deserializeScene, validateSceneData, stateHash,
  canonicalStringify, sha256Hex,
  CHUNK_SIZE, CHUNK_VOLUME, MAX_WORLD_COORD, MAX_CHUNK_COORD, VOX_ERR, VoxelError,
  floorDiv, worldToChunk, chunkLocal, chunkKey, parseChunkKey,
  localIndex, localCoordsFromIndex, isValidChunkCoord, isValidWorldCoord,
  meshStaleChunkKeys, blockDefOf,
  validateVoxelDatabase, voxelTerrainHeightAt, generateBlockAt, generateChunk,
  paletteBits, chunkPayloadBytes, encodeChunk, decodeChunk,
  seedFingerprint, chunkChecksum, makeChunkRecord, validateChunkRecord,
  createVoxelWorld, setVoxelWorldDatabase, getChunkBlocks, getBlock, getNeighborBlock,
  hasChunkEdits, setBlockInWorld, applyBlockEdits, worldHash,
  validateVoxelWorld, planStreaming, desiredChunkKeys,
  voxelAnchorOfScene,
  type CommandEnvelope, type SceneData, type VoxelWorld, type VoxelWorldDatabase,
  type VoxelChunkRecord,
} from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';
import { BackupStore } from '../packages/versioning/src/index.js';
import {
  VoxelSession, VOXEL_SESSION_ERR, GameRuntime, EMPTY_INPUT, FIXED_DT,
  buildChunkMesh, meshChunkBlocks, meshHash, expandUnitFaces,
} from '../packages/runtime/src/index.js';
import {
  runVoxelObjectiveBot, VoxelObjectiveTracker, validateVoxelObjectiveState,
  encodeVoxelSaveSlice, decodeVoxelSaveSlice, VOXEL_SAVE_ERR,
  freshVoxelObjectiveState, voxelObjectiveTarget,
  type VoxelObjectiveDef,
} from '../packages/voxel/src/index.js';
import { LoadMonitor, classifyRun } from '../packages/perf-lab/src/index.js';
import {
  buildEmberIslesScene, buildFrostHollowScene,
  EMBER_VOXEL_DB, FROST_VOXEL_DB, EMBER_OBJECTIVES, FROST_OBJECTIVES,
} from '../tools/build-g6-sample.mts';

const evidence: Record<string, Record<string, unknown>> = {};
const notes: string[] = [];
let failures = 0;
function assert(cond: boolean, label: string): void {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.error(`  ✗ FAIL: ${label}`); }
}
async function section(id: string, title: string, fn: () => Promise<void>): Promise<void> {
  console.log(`\n== ${id}: ${title} ==`);
  const before = failures;
  try {
    await fn();
  } catch (err) {
    failures++;
    console.error(`  ✗ FAIL: ${id} threw: ${(err as Error).message}`);
    evidence[id] = { ...(evidence[id] ?? {}), error: (err as Error).message };
  }
  evidence[id] = { ...(evidence[id] ?? {}), pass: failures === before };
}

// ---- shared helpers -------------------------------------------------------------

let seq = 0;
function cmd(ex: CommandExecutor, type: string, params: Record<string, unknown>, actor = 'player'): CommandEnvelope {
  return { commandId: `g6-${++seq}`, actor, baseRevision: ex.currentRevision, type, params };
}
function makeMemoryExecutor(sceneId = 'g6-m0'): CommandExecutor {
  const scene = emptyScene(sceneId, 'G6 M0');
  return new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene),
    initialGrants: { player: ['scene.edit', 'scene.admin', 'scene.force-undo'] },
  });
}
function worldOf(ex: CommandExecutor): VoxelWorld {
  const anchor = voxelAnchorOfScene(ex.getState());
  if (!anchor?.component.world) throw new Error('no voxel world in executor state');
  return anchor.component.world;
}
async function mustCommit(ex: CommandExecutor, type: string, params: Record<string, unknown>, label: string): Promise<void> {
  const r = await ex.submit(cmd(ex, type, params));
  assert(r.status === 'committed', `${label} committed (${r.status === 'rejected' ? r.message : r.status})`);
}
async function mustReject(
  ex: CommandExecutor, type: string, params: Record<string, unknown>, code: string, label: string,
): Promise<string> {
  const hashBefore = ex.getStateHash();
  let worldHashBefore: string | null = null;
  try { worldHashBefore = worldHash(worldOf(ex)); } catch { /* world not initialized yet */ }
  const r = await ex.submit(cmd(ex, type, params));
  assert(r.status === 'rejected' && r.message.includes(code), `${label} rejected ${code} (${r.status === 'rejected' ? r.message : r.status})`);
  let worldHashAfter: string | null = null;
  try { worldHashAfter = worldHash(worldOf(ex)); } catch { /* still uninitialized */ }
  assert(ex.getStateHash() === hashBefore && worldHashAfter === worldHashBefore, `${label}: scene+world hash unchanged (zero state change)`);
  return r.status === 'rejected' ? r.message : r.status;
}

/** Deterministic test-only PRNG (sampling only; never product state). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FLAT_BLOCKS = [
  { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
  { id: 1, name: 'grass', solid: true, color: '#5fae3f' },
  { id: 2, name: 'dirt', solid: true, color: '#8a5a33' },
  { id: 3, name: 'stone', solid: true, color: '#7d7d7d' },
  { id: 4, name: 'sand', solid: true, color: '#e3d18b' },
  { id: 5, name: 'water', solid: false, transparent: true, color: '#3366cc' },
  { id: 7, name: 'ore', solid: true, color: '#c9a227' },
  { id: 8, name: 'wood', solid: true, color: '#7a4a21' },
  { id: 9, name: 'snow', solid: true, color: '#eef4fa' },
  { id: 10, name: 'glass', solid: true, transparent: true, color: '#cfe8ef' },
];
/** Flat world: surface y=10 grass everywhere (predictable border math). */
const FLAT_DB: VoxelWorldDatabase = {
  seed: 7, generatorVersion: 1, baseHeight: 10, amplitude: 0, seaLevel: 5, biomeScale: 8,
  blocks: FLAT_BLOCKS,
};
/** Hilly world: varied heights, beaches, snow line, ore scatter. */
const HILLY_DB: VoxelWorldDatabase = {
  seed: 424242, generatorVersion: 1, baseHeight: 12, amplitude: 18, seaLevel: 8, biomeScale: 16,
  blocks: FLAT_BLOCKS,
};

async function buildVoxelScene(db: VoxelWorldDatabase, sceneId = 'g6-scene'): Promise<SceneData> {
  const ex = makeMemoryExecutor(sceneId);
  await mustCommit(ex, 'voxel.setWorld', { database: db }, `build scene ${sceneId}: voxel.setWorld`);
  return ex.getState();
}
async function seededExecutor(db: VoxelWorldDatabase = FLAT_DB): Promise<CommandExecutor> {
  const ex = makeMemoryExecutor();
  await mustCommit(ex, 'voxel.setWorld', { database: db }, 'seed voxel.setWorld');
  return ex;
}
function chunkEncodeHash(db: VoxelWorldDatabase, cx: number, cy: number, cz: number): string {
  const enc = encodeChunk(generateChunk(db, cx, cy, cz));
  if (!enc.ok) throw new Error(enc.message);
  return sha256Hex(canonicalStringify(enc.value));
}
function blocksEqual(a: Uint16Array, b: Uint16Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
async function settleUntil(session: VoxelSession, pred: () => boolean, maxSteps: number): Promise<number> {
  let steps = 0;
  while (!pred() && steps < maxSteps) {
    await session.stepOnce();
    steps++;
    if (steps % 20 === 0) await new Promise<void>((r) => setImmediate(r));
  }
  return steps;
}

const flatScene = await buildVoxelScene(FLAT_DB, 'g6-flat');
const emberScene = await buildEmberIslesScene();
const frostScene = await buildFrostHollowScene();

// ---- VOX-01: coordinate round-trips --------------------------------------------------

await section('VOX-01', '坐标往返：负坐标/边界值/大范围抽样 world↔chunk+local 精确往返', async () => {
  const details: Record<string, unknown> = {};
  // floorDiv table (mathematical floor, exact).
  const divCases: Array<[number, number, number]> = [
    [-1, 16, -1], [-15, 16, -1], [-16, 16, -1], [-17, 16, -2],
    [0, 16, 0], [15, 16, 0], [16, 16, 1], [31, 16, 1], [32, 16, 2],
    [-16000000, 16, -1000000], [16000015, 16, 1000000],
  ];
  for (const [a, b, want] of divCases) {
    assert(floorDiv(a, b) === want, `VOX-01: floorDiv(${a}, ${b}) === ${want}`);
  }
  let divThrew = '';
  try { floorDiv(1.5, 16); } catch (err) { divThrew = (err as VoxelError).code; }
  assert(divThrew === VOX_ERR.INVALID_ARGUMENT, 'VOX-01: floorDiv rejects non-integer by name');

  // Exhaustive small range on all axes.
  let smallChecked = 0;
  let smallBad = 0;
  for (let x = -70; x <= 70; x++) {
    for (const y of [-33, -17, -16, -1, 0, 15, 16, 31, 32]) {
      for (const z of [-49, -16, -1, 0, 1, 16, 47]) {
        const c = worldToChunk(x, y, z);
        const l = chunkLocal(x, y, z);
        smallChecked++;
        if (c.cx * 16 + l.lx !== x || c.cy * 16 + l.ly !== y || c.cz * 16 + l.lz !== z) smallBad++;
        if (l.lx < 0 || l.lx > 15 || l.ly < 0 || l.ly > 15 || l.lz < 0 || l.lz > 15) smallBad++;
        if (c.cx !== Math.floor(x / 16) || c.cy !== Math.floor(y / 16) || c.cz !== Math.floor(z / 16)) smallBad++;
      }
    }
  }
  assert(smallBad === 0, `VOX-01: exhaustive small range round-trip exact (${smallChecked} coords, ${smallBad} bad)`);

  // Large-range sampling across the full supported coordinate space.
  const rand = mulberry32(20261208);
  let largeBad = 0;
  const SAMPLES = 8000;
  for (let i = 0; i < SAMPLES; i++) {
    const cx = Math.floor(rand() * (2 * MAX_CHUNK_COORD + 1)) - MAX_CHUNK_COORD;
    const cy = Math.floor(rand() * (2 * MAX_CHUNK_COORD + 1)) - MAX_CHUNK_COORD;
    const cz = Math.floor(rand() * (2 * MAX_CHUNK_COORD + 1)) - MAX_CHUNK_COORD;
    const lx = Math.floor(rand() * 16), ly = Math.floor(rand() * 16), lz = Math.floor(rand() * 16);
    const x = cx * 16 + lx, y = cy * 16 + ly, z = cz * 16 + lz;
    const c = worldToChunk(x, y, z);
    const l = chunkLocal(x, y, z);
    if (c.cx !== cx || c.cy !== cy || c.cz !== cz || l.lx !== lx || l.ly !== ly || l.lz !== lz) largeBad++;
    const parsed = parseChunkKey(chunkKey(c));
    if (!parsed || parsed.cx !== cx || parsed.cy !== cy || parsed.cz !== cz) largeBad++;
    if (!isValidWorldCoord(x, y, z) || !isValidChunkCoord(cx, cy, cz)) largeBad++;
  }
  assert(largeBad === 0, `VOX-01: large-range sampling round-trip exact (${SAMPLES} coords across ±${MAX_CHUNK_COORD} chunks, ${largeBad} bad)`);

  // Boundary values.
  assert(MAX_WORLD_COORD === MAX_CHUNK_COORD * 16 + 15, 'VOX-01: MAX_WORLD_COORD derivation');
  assert(isValidWorldCoord(MAX_WORLD_COORD, 0, 0), 'VOX-01: +MAX_WORLD_COORD valid (cx=+1000000)');
  assert(!isValidWorldCoord(MAX_WORLD_COORD + 1, 0, 0), 'VOX-01: MAX_WORLD_COORD+1 invalid');
  assert(isValidWorldCoord(-MAX_CHUNK_COORD * 16, 0, 0), 'VOX-01: -16000000 valid (cx=-1000000, lx=0)');
  assert(!isValidWorldCoord(-MAX_CHUNK_COORD * 16 - 1, 0, 0), 'VOX-01: -16000001 invalid');
  assert(!isValidWorldCoord(1.5, 0, 0) && !isValidWorldCoord(NaN, 0, 0), 'VOX-01: non-integer/NaN coords invalid');
  const edge = worldToChunk(MAX_WORLD_COORD, -MAX_CHUNK_COORD * 16, -1);
  assert(edge.cx === 1000000 && edge.cy === -1000000 && edge.cz === -1, 'VOX-01: boundary chunk coords exact');
  const edgeLocal = chunkLocal(MAX_WORLD_COORD, -MAX_CHUNK_COORD * 16, -1);
  assert(edgeLocal.lx === 15 && edgeLocal.ly === 0 && edgeLocal.lz === 15, 'VOX-01: boundary locals exact');

  // Key parsing strictness.
  for (const bad of ['01,0,0', '1,2', 'a,b,c', '1.5,0,0', '+1,0,0', '', '1,2,3,4', ' 1,2,3', '1,,3', '--1,0,0']) {
    assert(parseChunkKey(bad) === null, `VOX-01: parseChunkKey rejects '${bad}'`);
  }
  assert(parseChunkKey('-1000000,0,1000000') !== null, 'VOX-01: parseChunkKey accepts boundary key');

  // localIndex bijection over the whole chunk.
  let idxBad = 0;
  const seenIdx = new Set<number>();
  for (let ly = 0; ly < 16; ly++) for (let lz = 0; lz < 16; lz++) for (let lx = 0; lx < 16; lx++) {
    const idx = localIndex(lx, ly, lz);
    seenIdx.add(idx);
    const back = localCoordsFromIndex(idx);
    if (back.lx !== lx || back.ly !== ly || back.lz !== lz) idxBad++;
  }
  assert(idxBad === 0 && seenIdx.size === CHUNK_VOLUME, `VOX-01: localIndex is a bijection over ${CHUNK_VOLUME} cells`);
  details['smallChecked'] = smallChecked;
  details['largeSamples'] = SAMPLES;
  evidence['VOX-01'] = details;
});

// ---- VOX-02: seed determinism ----------------------------------------------------------

await section('VOX-02', '种子确定性：同种子双实例/双进程哈希相等、异种子不同、生成编码哈希稳定', async () => {
  const details: Record<string, unknown> = {};
  // Terrain-intersecting chunks only: a pure-sky chunk (e.g. y 64-79)
  // is all-air under every seed by construction and proves nothing
  // about seed sensitivity (run-1 failure, test bug).
  const coords: Array<[number, number, number]> = [
    [0, 0, 0], [1, 0, -1], [-3, 1, 2], [17, -2, -17], [5, 0, 5], [-100, 0, 100],
  ];
  // Dual instance (two independent worlds + two sessions).
  const w1 = createVoxelWorld(HILLY_DB);
  const w2 = createVoxelWorld(structuredClone(HILLY_DB));
  assert(w1.ok && w2.ok, 'VOX-02 setup: dual worlds created');
  if (w1.ok && w2.ok) {
    assert(worldHash(w1.value) === worldHash(w2.value), 'VOX-02: dual-instance worldHash identical');
    for (const [cx, cy, cz] of coords) {
      const a = getChunkBlocks(w1.value, cx, cy, cz);
      const b = getChunkBlocks(w2.value, cx, cy, cz);
      assert(a.ok && b.ok && blocksEqual(a.value, b.value), `VOX-02: chunk (${cx},${cy},${cz}) byte-identical across instances`);
    }
  }
  const hashes1 = coords.map(([cx, cy, cz]) => chunkEncodeHash(HILLY_DB, cx, cy, cz));
  const hashes2 = coords.map(([cx, cy, cz]) => chunkEncodeHash(structuredClone(HILLY_DB), cx, cy, cz));
  assert(JSON.stringify(hashes1) === JSON.stringify(hashes2), 'VOX-02: generated chunk encoding hashes stable across instances');
  // Repeated generation in one process is byte-identical (no hidden state).
  assert(chunkEncodeHash(HILLY_DB, 0, 0, 0) === hashes1[0], 'VOX-02: repeated generation identical (pure function)');

  // Different seed differs.
  const otherDb: VoxelWorldDatabase = { ...structuredClone(HILLY_DB), seed: HILLY_DB.seed + 1 };
  const otherHashes = coords.map(([cx, cy, cz]) => chunkEncodeHash(otherDb, cx, cy, cz));
  const differing = hashes1.filter((h, i) => h !== otherHashes[i]).length;
  assert(differing === coords.length, `VOX-02: different seed differs on every sampled chunk (${differing}/${coords.length})`);
  // A pure-sky chunk is all-air under both seeds — seed-independence
  // there is correct behaviour, asserted explicitly so the sampling
  // above cannot silently degrade into sky-only coverage.
  const skyA = chunkEncodeHash(HILLY_DB, 0, 4, 0);
  const skyB = chunkEncodeHash(otherDb, 0, 4, 0);
  assert(skyA === skyB && generateChunk(HILLY_DB, 0, 4, 0).every((b) => b === 0),
    'VOX-02: pure-sky chunk is all-air and seed-independent (documented, not counted as seed evidence)');
  const baseChunk = generateChunk(HILLY_DB, 0, 0, 0);
  const otherChunk = generateChunk(otherDb, 0, 0, 0);
  let diffCells = 0;
  for (let i = 0; i < CHUNK_VOLUME; i++) if (baseChunk[i] !== otherChunk[i]) diffCells++;
  assert(diffCells > 100, `VOX-02: different seed changes terrain materially (${diffCells} cells differ in chunk 0,0,0)`);
  assert(seedFingerprint(HILLY_DB) !== seedFingerprint(otherDb), 'VOX-02: seed fingerprint binds the seed');

  // generateBlockAt agrees with generateChunk cell-for-cell (sampled).
  const rand = mulberry32(777);
  let agreeBad = 0;
  for (let i = 0; i < 600; i++) {
    const [cx, cy, cz] = coords[Math.floor(rand() * coords.length)]!;
    const chunk = generateChunk(HILLY_DB, cx, cy, cz);
    const lx = Math.floor(rand() * 16), ly = Math.floor(rand() * 16), lz = Math.floor(rand() * 16);
    const x = cx * 16 + lx, y = cy * 16 + ly, z = cz * 16 + lz;
    if (generateBlockAt(HILLY_DB, x, y, z) !== chunk[localIndex(lx, ly, lz)]) agreeBad++;
    if (voxelTerrainHeightAt(HILLY_DB, x, z) !== voxelTerrainHeightAt(HILLY_DB, x, z)) agreeBad++;
  }
  assert(agreeBad === 0, 'VOX-02: generateBlockAt == generateChunk cells (600 samples)');

  // Dual process: a fresh tsx child regenerates the same encoding hashes.
  fs.mkdirSync(path.join(process.cwd(), '.tmp'), { recursive: true });
  const childPath = path.join(process.cwd(), '.tmp', 'g6-gen-child.mts');
  fs.writeFileSync(childPath, `
import { generateChunk, encodeChunk, sha256Hex, canonicalStringify, type VoxelWorldDatabase } from '../packages/engine-core/src/index.js';
const db = JSON.parse(process.argv[2]!) as VoxelWorldDatabase;
const coords = JSON.parse(process.argv[3]!) as Array<[number, number, number]>;
const out: Record<string, string> = {};
for (const [cx, cy, cz] of coords) {
  const enc = encodeChunk(generateChunk(db, cx, cy, cz));
  if (!enc.ok) throw new Error(enc.message);
  out[\`\${cx},\${cy},\${cz}\`] = sha256Hex(canonicalStringify(enc.value));
}
console.log(JSON.stringify(out));
`);
  const childOut = await new Promise<string>((resolve, reject) => {
    const child: ChildProcess = spawn('./node_modules/.bin/tsx', [childPath, JSON.stringify(HILLY_DB), JSON.stringify(coords)], {
      cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, TMPDIR: path.join(process.cwd(), '.tmp') },
    });
    let out = '';
    let err = '';
    child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { err += d.toString(); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`gen child timed out: ${err.slice(0, 300)}`)); }, 60_000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      else reject(new Error(`gen child exit ${code}: ${err.slice(0, 500)}`));
    });
  });
  const childHashes = JSON.parse(childOut) as Record<string, string>;
  let procBad = 0;
  coords.forEach(([cx, cy, cz], i) => {
    if (childHashes[`${cx},${cy},${cz}`] !== hashes1[i]) procBad++;
  });
  assert(procBad === 0, `VOX-02: dual-process generation hashes identical (${coords.length} chunks, fresh tsx process)`);
  notes.push('VOX-02: Node dual-process determinism verified here; Node↔browser byte-identity is VOX-16 (U5 browser E2E), not claimed at U4. Generation is integer-only by construction (engine-core voxel.ts), so cross-runtime equality is expected but remains NOT VERIFIED until U5.');
  details['chunkHashes'] = Object.fromEntries(coords.map(([cx, cy, cz], i) => [`${cx},${cy},${cz}`, hashes1[i]]));
  details['diffCellsOtherSeed'] = diffCells;
  evidence['VOX-02'] = details;
});

// ---- VOX-03: codec round-trips -----------------------------------------------------------

await section('VOX-03', '编解码往返逐字：位宽边界 1..4096 调色板 + 真实区块 + 具名拒绝', async () => {
  const details: Record<string, unknown> = {};
  // Bit-width boundaries.
  const bitCases: Array<[number, number]> = [
    [1, 0], [2, 1], [3, 2], [4, 2], [5, 3], [8, 3], [9, 4], [16, 4], [17, 5],
    [32, 5], [33, 6], [64, 6], [65, 7], [128, 7], [129, 8], [256, 8], [257, 9],
    [512, 9], [1024, 10], [2048, 11], [4096, 12], [65536, 16],
  ];
  for (const [size, bits] of bitCases) {
    assert(paletteBits(size) === bits, `VOX-03: paletteBits(${size}) === ${bits}`);
  }
  assert(chunkPayloadBytes(1) === 0 && chunkPayloadBytes(2) === 512 && chunkPayloadBytes(4096) === 6144,
    'VOX-03: payload byte lengths exact at boundaries');

  const rand = mulberry32(31337);
  const roundTrip = (label: string, blocks: Uint16Array): void => {
    const enc = encodeChunk(blocks);
    assert(enc.ok, `VOX-03 ${label}: encode ok`);
    if (!enc.ok) return;
    const dec = decodeChunk(enc.value);
    assert(dec.ok && blocksEqual(dec.value, blocks), `VOX-03 ${label}: decode(encode(x)) === x byte-identical`);
    if (!dec.ok) return;
    const enc2 = encodeChunk(dec.value);
    assert(enc2.ok && enc2.value.data === enc.value.data
      && JSON.stringify(enc2.value.palette) === JSON.stringify(enc.value.palette)
      && enc2.value.bits === enc.value.bits,
    `VOX-03 ${label}: encode(decode(encode(x))) byte-identical (canonical)`);
    const byteLen = Buffer.from(enc.value.data, 'base64').length;
    assert(byteLen === chunkPayloadBytes(enc.value.palette.length),
      `VOX-03 ${label}: payload ${byteLen}B == chunkPayloadBytes(${enc.value.palette.length})`);
  };

  // Synthetic palettes at every width boundary.
  for (const size of [1, 2, 3, 4, 5, 8, 9, 16, 17, 32, 33, 64, 65, 128, 129, 256, 257, 512, 1024, 4096]) {
    const blocks = new Uint16Array(CHUNK_VOLUME);
    for (let i = 0; i < CHUNK_VOLUME; i++) {
      // Deterministic spread guaranteeing every palette id appears.
      blocks[i] = i < size ? i : Math.floor(rand() * size);
    }
    roundTrip(`palette-${size}`, blocks);
  }
  // Edge patterns: all-same, alternating (byte-boundary stress), first/last distinct.
  roundTrip('all-air', new Uint16Array(CHUNK_VOLUME));
  const alt = new Uint16Array(CHUNK_VOLUME);
  for (let i = 0; i < CHUNK_VOLUME; i++) alt[i] = i % 2 === 0 ? 0 : 65535;
  roundTrip('alternating-0-65535', alt);
  const edges = new Uint16Array(CHUNK_VOLUME).fill(7);
  edges[0] = 1;
  edges[CHUNK_VOLUME - 1] = 2;
  roundTrip('first-last-distinct', edges);
  // Real generated chunks (both test DBs + both samples).
  for (const [name, db] of [['flat', FLAT_DB], ['hilly', HILLY_DB], ['ember', EMBER_VOXEL_DB], ['frost', FROST_VOXEL_DB]] as const) {
    roundTrip(`generated-${name}`, generateChunk(db, -2, 1, 3));
  }

  // Named rejections.
  const short = encodeChunk(new Uint16Array(4095));
  assert(!short.ok && short.code === VOX_ERR.PAYLOAD_LENGTH, 'VOX-03: 4095-cell payload rejected VOX_PAYLOAD_LENGTH');
  const badId = encodeChunk(Array.from({ length: CHUNK_VOLUME }, (_, i) => (i === 10 ? 65536 : 0)));
  assert(!badId.ok && badId.code === VOX_ERR.INVALID_ARGUMENT, 'VOX-03: block id 65536 rejected VOX_INVALID_ARGUMENT');
  const fracId = encodeChunk(Array.from({ length: CHUNK_VOLUME }, (_, i) => (i === 0 ? 1.5 : 0)));
  assert(!fracId.ok && fracId.code === VOX_ERR.INVALID_ARGUMENT, 'VOX-03: fractional block id rejected VOX_INVALID_ARGUMENT');

  const genuine = encodeChunk(generateChunk(HILLY_DB, 0, 0, 0));
  assert(genuine.ok, 'VOX-03 setup: genuine encoding');
  if (genuine.ok) {
    const g = genuine.value;
    const wrongBits = decodeChunk({ palette: g.palette, data: g.data, bits: g.bits + 1 });
    assert(!wrongBits.ok && wrongBits.code === VOX_ERR.PAYLOAD_LENGTH, 'VOX-03: bits mismatch rejected VOX_PAYLOAD_LENGTH');
    const bytes = Buffer.from(g.data, 'base64');
    const truncated = decodeChunk({ palette: g.palette, data: bytes.subarray(0, bytes.length - 1).toString('base64'), bits: g.bits });
    assert(!truncated.ok && truncated.code === VOX_ERR.PAYLOAD_LENGTH, 'VOX-03: truncated payload rejected VOX_PAYLOAD_LENGTH');
    const badB64 = decodeChunk({ palette: g.palette, data: '####', bits: g.bits });
    assert(!badB64.ok && badB64.code === VOX_ERR.MALFORMED_PAYLOAD, 'VOX-03: non-base64 data rejected VOX_MALFORMED_PAYLOAD');
    const descPalette = decodeChunk({ palette: [...g.palette].reverse(), data: g.data, bits: g.bits });
    assert(!descPalette.ok && descPalette.code === VOX_ERR.MALFORMED_PAYLOAD, 'VOX-03: non-ascending palette rejected VOX_MALFORMED_PAYLOAD');
    // Palette index out of range: palette size 3 (2 bits), all-ones payload -> index 3.
    const oob = decodeChunk({ palette: [0, 5, 9], data: Buffer.alloc(chunkPayloadBytes(3), 0xff).toString('base64'), bits: 2 });
    assert(!oob.ok && oob.code === VOX_ERR.BLOCK_NOT_IN_PALETTE, 'VOX-03: palette index 3 of size-3 palette rejected VOX_BLOCK_NOT_IN_PALETTE');
    details['genuinePalette'] = g.palette;
    details['genuineBits'] = g.bits;
  }
  evidence['VOX-03'] = details;
});

// ---- VOX-04: border-edit cross-chunk consistency -------------------------------------------

/** Independent non-streamed reference mesher (test-side face rule). */
function referenceUnitFaces(world: VoxelWorld, region: {
  x0: number; x1: number; y0: number; y1: number; z0: number; z1: number;
}): string[] {
  const db = world.database!;
  const opaque = (id: number): boolean => {
    if (id === 0) return false;
    const def = blockDefOf(db, id);
    return !!def && def.transparent !== true;
  };
  const dirs: Array<[string, number, number, number]> = [
    ['+x', 1, 0, 0], ['-x', -1, 0, 0], ['+y', 0, 1, 0], ['-y', 0, -1, 0], ['+z', 0, 0, 1], ['-z', 0, 0, -1],
  ];
  const out: string[] = [];
  for (let y = region.y0; y < region.y1; y++) {
    for (let z = region.z0; z < region.z1; z++) {
      for (let x = region.x0; x < region.x1; x++) {
        const block = getBlock(world, x, y, z);
        if (block === 0) continue;
        for (const [name, dx, dy, dz] of dirs) {
          const n = getBlock(world, x + dx, y + dy, z + dz);
          const visible = n === 0 || (!opaque(n) && n !== block);
          if (visible) out.push(`${name},${x},${y},${z},${block}`);
        }
      }
    }
  }
  return out.sort();
}

await section('VOX-04', '边界编辑跨界一致：双侧 getBlock/网格面集合与非流式参考逐字一致', async () => {
  const details: Record<string, unknown> = {};
  // Core-level: mesh-stale propagation keys.
  // z=0 sits on the cz border too (lz=0), so the -z neighbor is
  // stale as well (run-1 expectation omitted it — test bug).
  assert(meshStaleChunkKeys(15, 11, 0).join('|') === '0,0,0|1,0,0|0,0,-1', 'VOX-04: edit at lx=15 stales +x neighbor chunk (and -z at lz=0)');
  assert(meshStaleChunkKeys(16, 11, 0).join('|') === '1,0,0|0,0,0|1,0,-1', 'VOX-04: edit at lx=0 stales -x neighbor chunk (and -z at lz=0)');
  assert(meshStaleChunkKeys(-1, 11, -1).join('|') === '-1,0,-1|0,0,-1|-1,0,0', 'VOX-04: negative corner edit stales both face neighbors');
  assert(meshStaleChunkKeys(8, 11, 8).join('|') === '0,0,0', 'VOX-04: interior edit stales only its own chunk');
  assert(meshStaleChunkKeys(15, 15, 15).length === 4, 'VOX-04: chunk-corner edit stales 3 neighbors + own');

  // Core-level atomic border batch + neighbor reads.
  const ex = await seededExecutor();
  await mustCommit(ex, 'voxel.setBlocks', {
    edits: [
      { x: 15, y: 11, z: 0, block: 3 }, { x: 16, y: 11, z: 0, block: 3 },
      { x: -1, y: 11, z: 0, block: 8 }, { x: -16, y: 11, z: -1, block: 10 },
      { x: 0, y: 10, z: 0, block: 0 },
    ],
  }, 'VOX-04: atomic border batch');
  const w = worldOf(ex);
  assert(getBlock(w, 15, 11, 0) === 3 && getBlock(w, 16, 11, 0) === 3, 'VOX-04: both sides of +x border read stone');
  assert(getNeighborBlock(w, 15, 11, 0, 1, 0, 0) === 3 && getNeighborBlock(w, 16, 11, 0, -1, 0, 0) === 3,
    'VOX-04: cross-border neighbor reads agree both directions');
  assert(getBlock(w, -1, 11, 0) === 8 && getNeighborBlock(w, -1, 11, 0, 1, 0, 0) === 0,
    'VOX-04: negative-border block reads correctly, neighbor across border is air');
  assert(getBlock(w, -16, 11, -1) === 10 && getBlock(w, 0, 10, 0) === 0, 'VOX-04: chunk-origin glass + mined surface read correctly');
  assert(hasChunkEdits(w, 0, 0, 0) && hasChunkEdits(w, 1, 0, 0) && hasChunkEdits(w, -1, 0, 0) && hasChunkEdits(w, -1, 0, -1),
    'VOX-04: border batch materialized exactly the touched chunks');

  // Session-level: streamed meshes vs independent reference, before/after border edits.
  const session = new VoxelSession(flatScene, {
    loadRadius: 1, hysteresis: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000,
  });
  await session.stepOnce();
  // Region must cover every streamed chunk (radius 1 around chunk
  // (0,0,0) = cx,cz in -1..1, i.e. z -16..32). Run 1 used z1=16,
  // silently excluding cz=1 (test bug; per-chunk meshHash equality
  // against buildChunkMesh passed throughout).
  const region = { x0: -16, x1: 32, y0: 0, y1: 16, z0: -16, z1: 32 };
  const streamedUnion = (): string[] => {
    const out: string[] = [];
    for (let cx = -1; cx <= 1; cx++) for (let cz = -1; cz <= 1; cz++) {
      const mesh = session.meshOf(chunkKey(cx, 0, cz));
      assert(mesh !== null, `VOX-04: chunk (${cx},0,${cz}) meshed`);
      if (mesh) out.push(...expandUnitFaces(mesh));
    }
    return out.sort();
  };
  const checkAgainstReference = (label: string): void => {
    const world = session.world();
    const ref = referenceUnitFaces(world, region);
    const streamed = streamedUnion();
    assert(JSON.stringify(streamed) === JSON.stringify(ref),
      `VOX-04 ${label}: streamed unit-face set == independent reference (${streamed.length} faces)`);
    // Per-chunk streamed meshHash == buildChunkMesh reference hash.
    for (let cx = -1; cx <= 1; cx++) for (let cz = -1; cz <= 1; cz++) {
      const key = chunkKey(cx, 0, cz);
      const refMesh = buildChunkMesh(world, cx, 0, cz, session.atlas);
      assert(meshHash(session.meshOf(key)!) === meshHash(refMesh), `VOX-04 ${label}: chunk ${key} streamed meshHash == reference`);
    }
    details[label] = { faces: ref.length };
  };
  checkAgainstReference('baseline');

  // Place on the +x border cell, then its cross-border twin.
  const facesBefore = expandUnitFaces(session.meshOf('0,0,0')!).length;
  session.queuePlace(15, 11, 0, 3);
  await session.stepOnce();
  assert(session.blockAt(15, 11, 0) === 3 && session.blockAt(16, 11, 0) === 0, 'VOX-04: border place reads correctly both sides');
  assert(expandUnitFaces(session.meshOf('0,0,0')!).includes('+x,15,11,0,3'), 'VOX-04: +x face visible while neighbor is air');
  checkAgainstReference('after-border-place');
  session.queuePlace(16, 11, 0, 3);
  const hashChunk0Before = meshHash(session.meshOf('0,0,0')!);
  const hashChunk1Before = meshHash(session.meshOf('1,0,0')!);
  await session.stepOnce();
  assert(!expandUnitFaces(session.meshOf('0,0,0')!).includes('+x,15,11,0,3'), 'VOX-04: +x face culled after cross-border twin placed');
  assert(!expandUnitFaces(session.meshOf('1,0,0')!).includes('-x,16,11,0,3'), 'VOX-04: -x face culled on the twin side');
  assert(meshHash(session.meshOf('0,0,0')!) !== hashChunk0Before && meshHash(session.meshOf('1,0,0')!) !== hashChunk1Before,
    'VOX-04: BOTH border chunk meshes updated in the same step (mesh hashes changed)');
  assert(session.voxelView().residentChunks.every((c) => !c.meshStale), 'VOX-04: no stale meshes remain after border remesh');
  checkAgainstReference('after-twin-place');

  // Mine the twin back: the border face must reappear on the other side.
  session.queueMine(16, 11, 0);
  await session.stepOnce();
  assert(expandUnitFaces(session.meshOf('0,0,0')!).includes('+x,15,11,0,3'), 'VOX-04: border face reappears after twin mined');
  checkAgainstReference('after-twin-mine');

  // Negative border + transparent-border semantics (glass twin hides internal faces).
  session.queuePlace(-1, 11, 0, 10);
  await session.stepOnce();
  session.queuePlace(0, 11, 0, 10);
  await session.stepOnce();
  assert(!expandUnitFaces(session.meshOf('-1,0,0')!).includes('+x,-1,11,0,10'), 'VOX-04: same-type transparent twin hides internal face (-1 side)');
  assert(!expandUnitFaces(session.meshOf('0,0,0')!).includes('-x,0,11,0,10'), 'VOX-04: same-type transparent twin hides internal face (0 side)');
  checkAgainstReference('after-glass-border');
  details['facesBeforeBorderPlace'] = facesBefore;
  evidence['VOX-04'] = details;
});

// ---- VOX-05: unload / reload ---------------------------------------------------------------

await section('VOX-05', '卸载再加载：已编辑区块逐字恢复、未编辑种子重生一致、远移触发卸载后返回', async () => {
  const details: Record<string, unknown> = {};
  const session = new VoxelSession(flatScene, {
    loadRadius: 1, hysteresis: 0, loadPerStep: 64, meshBudgetMsPerStep: 60_000,
  });
  await session.stepOnce();
  session.queuePlace(2, 11, 2, 7);
  session.queuePlace(-3, 11, -3, 8);
  session.queuePlace(15, 11, 15, 10);
  session.queueMine(0, 10, 0);
  session.queuePlace(17, 12, 17, 3);
  await session.stepOnce();
  const worldBefore = session.world();
  const hashBefore = session.worldHashNow();
  const checksumsBefore: Record<string, string> = {};
  for (const [key, rec] of Object.entries(worldBefore.chunks)) checksumsBefore[key] = rec.checksum;
  assert(Object.keys(checksumsBefore).length >= 3, `VOX-05 setup: ${Object.keys(checksumsBefore).length} edited chunks recorded`);
  const meshHashesBefore: Record<string, string> = {};
  for (const key of session.residentKeys) meshHashesBefore[key] = meshHash(session.meshOf(key)!);
  // (1,0,-1) receives no edit — the seed-regeneration witness.
  // (Run 1 wrongly used (1,0,1), which queuePlace(17,12,17) edits.)
  const uneditedKey = '1,0,-1';
  assert(!hasChunkEdits(worldBefore, 1, 0, -1), 'VOX-05 setup: chunk (1,0,-1) unedited');
  const uneditedHashBefore = chunkEncodeHash(FLAT_DB, 1, 0, -1);
  const uneditedMeshBefore = meshHashesBefore[uneditedKey]!;
  const blocksSample: Array<[number, number, number, number]> = [
    [2, 11, 2, 7], [-3, 11, -3, 8], [15, 11, 15, 10], [0, 10, 0, 0], [17, 12, 17, 3], [5, 10, 5, 1],
  ];
  for (const [x, y, z, want] of blocksSample) {
    assert(session.blockAt(x, y, z) === want, `VOX-05 setup: blockAt(${x},${y},${z}) === ${want}`);
  }

  // Observer far away: everything around origin unloads.
  session.setObserver({ x: 200.5, y: 11, z: 200.5 });
  await session.stepOnce();
  assert(!session.isResident('0,0,0') && !session.isResident('-1,0,-1') && !session.isResident('1,0,1'),
    'VOX-05: far move unloads origin chunks');
  assert(session.events.some((e) => e.kind === 'chunkUnloaded' && e.chunkKey === '0,0,0'), 'VOX-05: chunkUnloaded event recorded');
  assert(session.worldHashNow() === hashBefore, 'VOX-05: unload leaves authoritative worldHash untouched');
  // Authority still readable while unloaded (derived decode on demand).
  assert(session.blockAt(2, 11, 2) === 7, 'VOX-05: edited block still authoritative while chunk unloaded');

  // Return: reload must be byte-identical.
  session.setObserver({ x: 0.5, y: 11, z: 0.5 });
  await session.stepOnce();
  assert(session.isResident('0,0,0') && session.isResident('-1,0,-1'), 'VOX-05: return reloads origin chunks');
  assert(session.worldHashNow() === hashBefore, 'VOX-05: worldHash identical after unload/reload cycle');
  const worldAfter = session.world();
  for (const [key, sum] of Object.entries(checksumsBefore)) {
    assert(worldAfter.chunks[key]?.checksum === sum, `VOX-05: edited chunk ${key} record checksum identical after reload`);
  }
  for (const [x, y, z, want] of blocksSample) {
    assert(session.blockAt(x, y, z) === want, `VOX-05: blockAt(${x},${y},${z}) === ${want} after reload`);
  }
  for (const key of Object.keys(meshHashesBefore)) {
    assert(meshHash(session.meshOf(key)!) === meshHashesBefore[key], `VOX-05: chunk ${key} meshHash identical after reload`);
  }
  // Unedited chunk: seed regeneration identical, still no record.
  assert(!hasChunkEdits(worldAfter, 1, 0, -1), 'VOX-05: unedited chunk still has no edited record after reload');
  assert(chunkEncodeHash(FLAT_DB, 1, 0, -1) === uneditedHashBefore, 'VOX-05: unedited chunk seed regeneration hash stable');
  assert(meshHash(session.meshOf(uneditedKey)!) === uneditedMeshBefore, 'VOX-05: unedited chunk mesh identical after reload');
  const regen = getChunkBlocks(worldAfter, 1, 0, -1);
  assert(regen.ok && blocksEqual(regen.value, generateChunk(FLAT_DB, 1, 0, -1)), 'VOX-05: unedited chunk blocks == fresh seed generation');

  // Second cycle with a different far point (negative quadrant).
  session.setObserver({ x: -300.5, y: 11, z: -300.5 });
  await session.stepOnce();
  assert(!session.isResident('0,0,0'), 'VOX-05: negative-quadrant move unloads origin again');
  session.setObserver({ x: 0.5, y: 11, z: 0.5 });
  await session.stepOnce();
  assert(session.worldHashNow() === hashBefore && session.blockAt(15, 11, 15) === 10,
    'VOX-05: second unload/reload cycle still byte-identical');
  details['worldHash'] = hashBefore;
  details['editedChunks'] = Object.keys(checksumsBefore);
  evidence['VOX-05'] = details;
});

// ---- VOX-06: budget exhaustion ---------------------------------------------------------------

await section('VOX-06', '预算耗尽：极低预算下驻留数据与编辑记录完整、编辑可提交、预算恢复后流式继续', async () => {
  const details: Record<string, unknown> = {};
  // Pure planner: exhaustion defers, never evicts inside keep radius.
  const obs = { cx: 0, cy: 0, cz: 0 };
  const desired = desiredChunkKeys(obs, 2);
  assert(desired.length === 125, 'VOX-06: radius-2 desired set is 125 chunks');
  const starvedPlan = planStreaming(obs, 2, 1, desired.slice(0, 10), { maxResidentChunks: 0, loadPerStep: 0 });
  assert(starvedPlan.toLoad.length === 0 && starvedPlan.toUnload.length === 0 && starvedPlan.deferred.length === 115,
    'VOX-06: zero budgets defer all missing loads and unload nothing inside keep radius');
  const capPlan = planStreaming(obs, 2, 1, desired.slice(0, 10), { maxResidentChunks: 10, loadPerStep: 64 });
  assert(capPlan.toLoad.length === 0 && capPlan.deferred.length === 115, 'VOX-06: resident cap met by kept chunks defers every missing chunk');

  // Fake-clock mesh starvation mid-session, then budget restored.
  let t = 0;
  let jump = 0;
  const session = new VoxelSession(flatScene, {
    loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 8,
    now: () => { t += jump; return t; },
  });
  await session.stepOnce();
  assert(session.residentKeys.length === 27 && session.voxelView().stats.meshedCount === 27, 'VOX-06 setup: 27 chunks resident+meshed');
  const meshBefore = session.meshOf('0,0,0')!;
  const meshHashBefore = meshHash(meshBefore);
  const hashBefore = session.worldHashNow();
  jump = 100; // every clock read blows the 8ms mesh budget
  session.queuePlace(1, 11, 1, 8);
  session.queueMine(0, 10, 0);
  const starved = await session.stepOnce();
  assert(starved.appliedEdits === 2, 'VOX-06: edits commit under mesh-budget exhaustion');
  assert(starved.meshed === 0, 'VOX-06: meshing deferred (0 meshed) under exhaustion');
  assert(session.residentKeys.length === 27, 'VOX-06: resident set preserved under exhaustion (no eviction)');
  assert(session.meshOf('0,0,0') === meshBefore && meshHash(session.meshOf('0,0,0')!) === meshHashBefore,
    'VOX-06: previous mesh preserved untouched (deferred, not destroyed)');
  assert(session.voxelView().residentChunks.find((c) => c.key === '0,0,0')!.meshStale, 'VOX-06: edited chunk marked mesh-stale while deferred');
  assert(session.worldHashNow() !== hashBefore, 'VOX-06: authoritative hash moved only by the committed edits');
  assert(validateVoxelWorld(session.world()).length === 0, 'VOX-06: world validates clean under exhaustion');
  assert(session.blockAt(1, 11, 1) === 8 && session.blockAt(0, 10, 0) === 0, 'VOX-06: committed edits readable under exhaustion');
  const checksumsStarved = Object.fromEntries(
    Object.entries(session.world().chunks).map(([k, r]) => [k, r.checksum]),
  );
  jump = 0; // budget restored
  const restored = await session.stepOnce();
  assert(restored.meshed > 0, 'VOX-06: meshing resumes after budget restored');
  assert(!session.voxelView().residentChunks.find((c) => c.key === '0,0,0')!.meshStale, 'VOX-06: stale chunk remeshed after restore');
  assert(meshHash(session.meshOf('0,0,0')!) !== meshHashBefore, 'VOX-06: remeshed chunk reflects the starved-period edits');
  const refMesh = buildChunkMesh(session.world(), 0, 0, 0, session.atlas);
  assert(meshHash(session.meshOf('0,0,0')!) === meshHash(refMesh), 'VOX-06: post-restore mesh equals reference');
  for (const [key, sum] of Object.entries(checksumsStarved)) {
    assert(session.world().chunks[key]?.checksum === sum, `VOX-06: edited record ${key} checksum intact across starvation+restore`);
  }

  // Load starvation: loadPerStep=1 still streams to completion; edits commit meanwhile.
  const slow = new VoxelSession(flatScene, { loadRadius: 1, loadPerStep: 1, meshBudgetMsPerStep: 60_000 });
  const s1 = await slow.stepOnce();
  assert(s1.loaded === 1 && s1.deferred === 26 && s1.resident === 1, 'VOX-06: loadPerStep=1 loads nearest chunk, defers 26');
  slow.queuePlace(0, 11, 0, 8);
  const s2 = await slow.stepOnce();
  assert(s2.appliedEdits === 1 && slow.blockAt(0, 11, 0) === 8, 'VOX-06: edit commits while loads are starved');
  await settleUntil(slow, () => slow.residentKeys.length === 27, 40);
  assert(slow.residentKeys.length === 27, 'VOX-06: starved loading eventually completes (streaming continues)');
  assert(slow.blockAt(0, 11, 0) === 8, 'VOX-06: starved-period edit survives full load');

  // Resident cap: defer instead of evict; snapshot into a raised-budget session completes.
  const capped = new VoxelSession(flatScene, {
    loadRadius: 2, loadPerStep: 64, maxResidentChunks: 5, meshBudgetMsPerStep: 60_000,
  });
  const c1 = await capped.stepOnce();
  assert(c1.resident === 5 && c1.deferred === 120, 'VOX-06: maxResident=5 caps residency, defers 120');
  capped.queuePlace(0, 11, 0, 7);
  const c2 = await capped.stepOnce();
  assert(c2.appliedEdits === 1 && c2.resident === 5, 'VOX-06: edit commits at resident cap without eviction');
  for (const key of capped.residentKeys) {
    const [cx, cy, cz] = key.split(',').map(Number) as [number, number, number];
    assert(capped.blockAt(cx * 16 + 1, cy * 16 + 10, cz * 16 + 1) === getBlock(capped.world(), cx * 16 + 1, cy * 16 + 10, cz * 16 + 1),
      `VOX-06: resident chunk ${key} derived data matches authority at cap`);
  }
  const cappedHash = capped.worldHashNow();
  const snap = capped.snapshot();
  const raised = new VoxelSession(flatScene, {
    loadRadius: 2, loadPerStep: 64, maxResidentChunks: 512, meshBudgetMsPerStep: 60_000,
  });
  assert(raised.restore(snap) === null, 'VOX-06: capped-session snapshot restores into raised-budget session');
  assert(raised.worldHashNow() === cappedHash, 'VOX-06: restore preserves worldHash across budget configs');
  await settleUntil(raised, () => raised.residentKeys.length === 125, 10);
  assert(raised.residentKeys.length === 125 && raised.blockAt(0, 11, 0) === 7,
    'VOX-06: raised budget streams to full radius with capped-period edits intact');
  details['starvedMeshed'] = starved.meshed;
  details['cappedResident'] = c1.resident;
  evidence['VOX-06'] = details;
});

// ---- VOX-07: SIGKILL recovery + save/unload concurrency --------------------------------------

async function spawnKillChild(childPath: string, dir: string): Promise<{ child: ChildProcess; stderr: () => string }> {
  // detached: own process group. node_modules/.bin/tsx is a shell
  // shim that spawns node as a grandchild — SIGKILL to the shim
  // alone leaves the real WAL writer orphaned and alive (run-2
  // VOX-07 failure: orphan kept appending during parent recovery,
  // store correctly refused with WAL_EXTERNAL_CHANGE). The kill
  // must take the whole group.
  const child: ChildProcess = spawn('./node_modules/.bin/tsx', [childPath, dir], {
    cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, TMPDIR: path.join(process.cwd(), '.tmp') },
  });
  let err = '';
  child.stderr?.on('data', (d: Buffer) => { err += d.toString(); });
  child.stdout?.on('data', () => undefined);
  return { child, stderr: () => err };
}

/** SIGKILL the child's whole process group, await exit, then prove
 *  the store directory is quiescent (no surviving writer) before
 *  recovery — the precondition SceneStore's WAL_EXTERNAL_CHANGE
 *  guard enforces. */
async function killTreeAndQuiesce(child: ChildProcess, dir: string, label: string): Promise<void> {
  try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  await new Promise<void>((r) => child.once('exit', () => r()));
  const dirBytes = (): number => {
    let total = 0;
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else total += fs.statSync(p).size;
      }
    };
    walk(dir);
    return total;
  };
  const deadline = Date.now() + 10_000;
  let prev = dirBytes();
  let stable = false;
  while (Date.now() < deadline) {
    await new Promise<void>((r) => setTimeout(r, 200));
    const now = dirBytes();
    if (now === prev) { stable = true; break; }
    prev = now;
  }
  assert(stable, `${label}: store directory quiescent after group SIGKILL (no orphan writer)`);
}
async function waitForFile(file: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(file) && Date.now() < deadline) {
    await new Promise<void>((r) => setTimeout(r, 100));
  }
  return fs.existsSync(file);
}

await section('VOX-07', '保存/卸载并发与 SIGKILL：子进程编辑后强杀恢复 worldHash 逐字一致', async () => {
  const details: Record<string, unknown> = {};
  fs.mkdirSync(path.join(process.cwd(), '.tmp'), { recursive: true });

  // Child A: deterministic commit sequence (setWorld + border batch + sessionStep), then idle.
  const killDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g6-sigkill-'));
  const childAPath = path.join(process.cwd(), '.tmp', 'g6-wal-child.mts');
  fs.writeFileSync(childAPath, `
import * as fs from 'node:fs';
import * as path from 'node:path';
import { builtinRegistry, emptyScene, CommandExecutor, worldHash, voxelAnchorOfScene, type VoxelWorldDatabase } from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';
const dir = process.argv[2]!;
const DB: VoxelWorldDatabase = {
  seed: 7, generatorVersion: 1, baseHeight: 10, amplitude: 0, seaLevel: 5, biomeScale: 8,
  blocks: [
    { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
    { id: 1, name: 'grass', solid: true, color: '#5fae3f' },
    { id: 2, name: 'dirt', solid: true, color: '#8a5a33' },
    { id: 3, name: 'stone', solid: true, color: '#7d7d7d' },
    { id: 4, name: 'sand', solid: true, color: '#e3d18b' },
    { id: 5, name: 'water', solid: false, transparent: true, color: '#3366cc' },
    { id: 7, name: 'ore', solid: true, color: '#c9a227' },
    { id: 8, name: 'wood', solid: true, color: '#7a4a21' },
    { id: 9, name: 'snow', solid: true, color: '#eef4fa' },
    { id: 10, name: 'glass', solid: true, transparent: true, color: '#cfe8ef' },
  ],
};
const store = new SceneStore(dir);
if (!store.exists()) store.create(emptyScene('g6-sigkill', 'G6 SIGKILL'));
const ex = new CommandExecutor({ initialScene: emptyScene('g6-sigkill', 'G6 SIGKILL'), registry: builtinRegistry(), persistence: store, initialGrants: { player: ['scene.edit', 'scene.admin'] } });
await ex.recover();
let n = 0;
const sub = async (type: string, params: Record<string, unknown>): Promise<void> => {
  const r = await ex.submit({ commandId: 'child-' + (++n), actor: 'player', baseRevision: ex.currentRevision, type, params });
  if (r.status !== 'committed') throw new Error(type + ' rejected: ' + (r.status === 'rejected' ? r.message : r.status));
};
await sub('voxel.setWorld', { database: DB });
await sub('voxel.setBlocks', { edits: [
  { x: 15, y: 11, z: 0, block: 3 }, { x: 16, y: 11, z: 0, block: 3 },
  { x: -20, y: 12, z: -20, block: 7 }, { x: 0, y: 10, z: 0, block: 0 },
] });
await sub('voxel.sessionStep', { step: 1, edits: [
  { editId: 'kill-e1', kind: 'mine', x: 1, y: 10, z: 1 },
  { editId: 'kill-e2', kind: 'place', x: 2, y: 11, z: 2, block: 8 },
] });
const world = voxelAnchorOfScene(ex.getState())!.component.world!;
const checksums: Record<string, string> = {};
for (const [k, rec] of Object.entries(world.chunks)) checksums[k] = rec.checksum;
fs.writeFileSync(path.join(dir, 'ready.json'), JSON.stringify({
  stateHash: ex.getStateHash(), worldHash: worldHash(world), checksums,
  appliedEdits: world.appliedEdits ?? {}, lastSessionStep: world.lastSessionStep ?? 0,
}));
setInterval(() => undefined, 1000);
`);
  const a = await spawnKillChild(childAPath, killDir);
  const readyFile = path.join(killDir, 'ready.json');
  const readyOk = await waitForFile(readyFile, 60_000);
  assert(readyOk, `VOX-07 SIGKILL setup: child committed and signalled ready (stderr: ${a.stderr().slice(0, 200)})`);
  const report = JSON.parse(fs.readFileSync(readyFile, 'utf8')) as {
    stateHash: string; worldHash: string; checksums: Record<string, string>;
    appliedEdits: Record<string, number>; lastSessionStep: number;
  };
  await killTreeAndQuiesce(a.child, killDir, 'VOX-07 SIGKILL');
  const storeK = new SceneStore(killDir);
  const exK = new CommandExecutor({
    initialScene: emptyScene('g6-sigkill', 'G6 SIGKILL'), registry: builtinRegistry(),
    persistence: storeK, initialGrants: { player: ['scene.edit', 'scene.admin'] },
  });
  await exK.recover();
  assert(exK.getStateHash() === report.stateHash, 'VOX-07 SIGKILL: WAL reopen recovers exact pre-kill scene hash');
  const recoveredWorld = worldOf(exK);
  assert(worldHash(recoveredWorld) === report.worldHash, 'VOX-07 SIGKILL: recovered worldHash equals pre-kill worldHash verbatim');
  for (const [key, sum] of Object.entries(report.checksums)) {
    assert(recoveredWorld.chunks[key]?.checksum === sum, `VOX-07 SIGKILL: chunk ${key} checksum recovered exactly`);
  }
  assert(JSON.stringify(recoveredWorld.appliedEdits ?? {}) === JSON.stringify(report.appliedEdits)
    && (recoveredWorld.lastSessionStep ?? 0) === report.lastSessionStep,
  'VOX-07 SIGKILL: session exactly-once ledger recovered exactly');
  assert(getBlock(recoveredWorld, 15, 11, 0) === 3 && getBlock(recoveredWorld, 16, 11, 0) === 3
    && getBlock(recoveredWorld, -20, 12, -20) === 7 && getBlock(recoveredWorld, 1, 10, 1) === 0
    && getBlock(recoveredWorld, 2, 11, 2) === 8,
  'VOX-07 SIGKILL: recovered block contents exact (border pair, ore, mined, placed)');
  assert(validateVoxelWorld(recoveredWorld).length === 0, 'VOX-07 SIGKILL: recovered world validates clean');
  // Exactly-once survives the kill: resubmitting kill-e1 is a duplicate, not a re-apply.
  const dupR = await exK.submit(cmd(exK, 'voxel.sessionStep', {
    step: report.lastSessionStep, edits: [{ editId: 'kill-e1', kind: 'mine', x: 1, y: 10, z: 1 }],
  }));
  assert(dupR.status === 'committed' && exK.getStateHash() === report.stateHash,
    'VOX-07 SIGKILL: post-recovery duplicate editId is exactly-once (hash unchanged)');
  storeK.close();
  details['sigkill'] = report;

  // Child B: kill mid-stream; recovery must land on a committed prefix (WAL atomicity).
  const killDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g6-sigkill-b-'));
  const childBPath = path.join(process.cwd(), '.tmp', 'g6-wal-child-b.mts');
  fs.writeFileSync(childBPath, `
import * as fs from 'node:fs';
import * as path from 'node:path';
import { builtinRegistry, emptyScene, CommandExecutor, worldHash, voxelAnchorOfScene, type VoxelWorldDatabase } from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';
const dir = process.argv[2]!;
const DB: VoxelWorldDatabase = JSON.parse(process.argv[3]!) as VoxelWorldDatabase;
const store = new SceneStore(dir);
if (!store.exists()) store.create(emptyScene('g6-sigkill-b', 'G6 SIGKILL B'));
const ex = new CommandExecutor({ initialScene: emptyScene('g6-sigkill-b', 'G6 SIGKILL B'), registry: builtinRegistry(), persistence: store, initialGrants: { player: ['scene.edit', 'scene.admin'] } });
await ex.recover();
let n = 0;
const sub = async (type: string, params: Record<string, unknown>): Promise<void> => {
  const r = await ex.submit({ commandId: 'childb-' + (++n), actor: 'player', baseRevision: ex.currentRevision, type, params });
  if (r.status !== 'committed') throw new Error(type + ' rejected: ' + (r.status === 'rejected' ? r.message : r.status));
};
await sub('voxel.setWorld', { database: DB });
const logFile = path.join(dir, 'hashes.jsonl');
for (let i = 0; i < 24; i++) {
  await sub('voxel.setBlock', { x: i, y: 11, z: 5, block: 3 });
  const world = voxelAnchorOfScene(ex.getState())!.component.world!;
  fs.appendFileSync(logFile, JSON.stringify({ i, stateHash: ex.getStateHash(), worldHash: worldHash(world) }) + '\\n');
  await new Promise<void>((r) => setTimeout(r, 40));
}
fs.writeFileSync(path.join(dir, 'done.json'), '{}');
setInterval(() => undefined, 1000);
`);
  const childB: ChildProcess = spawn('./node_modules/.bin/tsx', [childBPath, killDirB, JSON.stringify(FLAT_DB)], {
    cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, TMPDIR: path.join(process.cwd(), '.tmp') },
  });
  let errB = '';
  childB.stderr?.on('data', (d: Buffer) => { errB += d.toString(); });
  const logFileB = path.join(killDirB, 'hashes.jsonl');
  const deadlineB = Date.now() + 60_000;
  let linesB: string[] = [];
  while (Date.now() < deadlineB) {
    if (fs.existsSync(logFileB)) {
      linesB = fs.readFileSync(logFileB, 'utf8').trim().split('\n').filter(Boolean);
      if (linesB.length >= 6) break;
    }
    await new Promise<void>((r) => setTimeout(r, 50));
  }
  assert(linesB.length >= 6, `VOX-07 SIGKILL-B setup: child committed >=6 edits before kill (got ${linesB.length}, stderr: ${errB.slice(0, 200)})`);
  await killTreeAndQuiesce(childB, killDirB, 'VOX-07 SIGKILL-B');
  linesB = fs.readFileSync(logFileB, 'utf8').trim().split('\n').filter(Boolean);
  const storeB = new SceneStore(killDirB);
  const exB = new CommandExecutor({
    initialScene: emptyScene('g6-sigkill-b', 'G6 SIGKILL B'), registry: builtinRegistry(),
    persistence: storeB, initialGrants: { player: ['scene.edit', 'scene.admin'] },
  });
  await exB.recover();
  const worldB = worldOf(exB);
  assert(validateVoxelWorld(worldB).length === 0, 'VOX-07 SIGKILL-B: recovered world validates clean (no torn state)');
  // Recovered content must be an exact committed prefix: cells 0..k-1 placed, cell k untouched.
  let k = 0;
  while (k < 24 && getBlock(worldB, k, 11, 5) === 3) k++;
  assert(k >= 6, `VOX-07 SIGKILL-B: recovered prefix covers at least the 6 observed commits (k=${k})`);
  let prefixExact = true;
  for (let i = 0; i < 24; i++) {
    const want = i < k ? 3 : 0;
    if (getBlock(worldB, i, 11, 5) !== want) prefixExact = false;
  }
  assert(prefixExact, `VOX-07 SIGKILL-B: recovered blocks form exact prefix 0..${k - 1} (no partial commit)`);
  // Independent reconstruction of prefix k must hash identically
  // (rebuilt with the child's exact scene identity).
  const childScene = emptyScene('g6-sigkill-b', 'G6 SIGKILL B');
  const replay2 = new CommandExecutor({
    initialScene: childScene, registry: builtinRegistry(), persistence: new MemoryPersistence(childScene),
    initialGrants: { player: ['scene.edit', 'scene.admin'] },
  });
  let rn = 0;
  const rsub = async (type: string, params: Record<string, unknown>): Promise<void> => {
    const r = await replay2.submit({ commandId: `replay-${++rn}`, actor: 'player', baseRevision: replay2.currentRevision, type, params });
    assert(r.status === 'committed', `VOX-07 SIGKILL-B replay ${type} committed`);
  };
  await rsub('voxel.setWorld', { database: FLAT_DB });
  for (let i = 0; i < k; i++) await rsub('voxel.setBlock', { x: i, y: 11, z: 5, block: 3 });
  assert(replay2.getStateHash() === exB.getStateHash(), 'VOX-07 SIGKILL-B: recovered scene hash == independent prefix reconstruction');
  assert(worldHash(worldOf(replay2)) === worldHash(worldB), 'VOX-07 SIGKILL-B: recovered worldHash == independent prefix reconstruction');
  storeB.close();
  details['sigkillPrefix'] = { k, observedLines: linesB.length };

  // Save/unload concurrency: snapshot taken, then unloads + further edits; snapshot intact.
  const session = new VoxelSession(flatScene, {
    loadRadius: 1, hysteresis: 0, loadPerStep: 64, meshBudgetMsPerStep: 60_000,
  });
  await session.stepOnce();
  session.queuePlace(3, 11, 3, 7);
  await session.stepOnce();
  const snap = session.snapshot();
  const snapHash = snap.worldHash;
  assert(worldHash(snap.world) === snapHash, 'VOX-07 setup: snapshot self-consistent');
  session.setObserver({ x: 500.5, y: 11, z: 500.5 });
  await session.stepOnce(); // unloads origin
  session.queuePlace(501, 11, 501, 8);
  await session.stepOnce(); // edits far away
  assert(session.worldHashNow() !== snapHash, 'VOX-07 setup: live world moved on after snapshot');
  assert(worldHash(snap.world) === snapHash, 'VOX-07: unload+edit during save window does not corrupt the taken snapshot');
  assert(session.restore(snap) === null, 'VOX-07: snapshot restores after unload/edit churn');
  assert(session.worldHashNow() === snapHash && session.blockAt(3, 11, 3) === 7 && session.blockAt(501, 11, 501) === 0,
    'VOX-07: restored snapshot reproduces exact pre-churn world (far edit gone)');
  evidence['VOX-07'] = details;
});

// ---- VOX-08: seed/version/coordinate mismatch rejections ---------------------------------------

await section('VOX-08', '不一致具名拒绝零变化：指纹变更/伪造版本/坐标越界/生成器版本', async () => {
  const details: Record<string, unknown> = {};
  const ex = await seededExecutor();
  await mustCommit(ex, 'voxel.setBlock', { x: 1, y: 11, z: 1, block: 3 }, 'VOX-08 setup: edit');
  const editedHash = ex.getStateHash();

  // Fingerprint change without reset while edits exist.
  const otherSeed: VoxelWorldDatabase = { ...structuredClone(FLAT_DB), seed: 8 };
  details['worldActive'] = await mustReject(ex, 'voxel.setWorld', { database: otherSeed }, VOX_ERR.WORLD_ACTIVE,
    'VOX-08: seed change with edits, no reset');
  const otherAmp: VoxelWorldDatabase = { ...structuredClone(FLAT_DB), amplitude: 3 };
  await mustReject(ex, 'voxel.setWorld', { database: otherAmp }, VOX_ERR.WORLD_ACTIVE,
    'VOX-08: terrain-param change with edits, no reset');
  // Same fingerprint (block array reordered) commits and preserves edits.
  const reordered: VoxelWorldDatabase = { ...structuredClone(FLAT_DB), blocks: [...FLAT_DB.blocks].reverse() };
  assert(seedFingerprint(reordered) === seedFingerprint(FLAT_DB), 'VOX-08: fingerprint is block-order independent');
  await mustCommit(ex, 'voxel.setWorld', { database: reordered }, 'VOX-08: same-fingerprint setWorld');
  assert(getBlock(worldOf(ex), 1, 11, 1) === 3, 'VOX-08: same-fingerprint setWorld preserves edited chunks');
  // Explicit reset clears edits + ledger.
  await mustCommit(ex, 'voxel.sessionStep', {
    step: 1, edits: [{ editId: 'vox08-e1', kind: 'place', x: 2, y: 11, z: 2, block: 8 }],
  }, 'VOX-08 setup: session edit');
  await mustCommit(ex, 'voxel.setWorld', { database: otherSeed, reset: true }, 'VOX-08: reset seed change');
  const resetWorld = worldOf(ex);
  assert(Object.keys(resetWorld.chunks).length === 0 && resetWorld.appliedEdits === undefined
    && resetWorld.lastSessionStep === undefined,
  'VOX-08: reset clears edited records and session ledger');
  assert(getBlock(resetWorld, 1, 11, 1) === 0, 'VOX-08: reset world regenerates from new seed (old edit gone)');
  void editedHash;

  // Unsupported generator version + invalid databases.
  const ex2 = await seededExecutor();
  await mustReject(ex2, 'voxel.setWorld',
    { database: { ...structuredClone(FLAT_DB), generatorVersion: 2 } },
    VOX_ERR.VERSION_UNSUPPORTED, 'VOX-08: generatorVersion 2');
  await mustReject(ex2, 'voxel.setWorld',
    { database: { ...structuredClone(FLAT_DB), seed: NaN } },
    VOX_ERR.INVALID_DATABASE, 'VOX-08: NaN seed');
  await mustReject(ex2, 'voxel.setWorld',
    { database: { ...structuredClone(FLAT_DB), blocks: FLAT_DB.blocks.filter((b) => b.id !== 0) } },
    VOX_ERR.INVALID_DATABASE, 'VOX-08: palette without air');

  // Coordinate / palette / duplicate rejections at command level.
  await mustReject(ex2, 'voxel.setBlock', { x: MAX_WORLD_COORD + 1, y: 11, z: 0, block: 3 },
    VOX_ERR.COORDINATE_OUT_OF_RANGE, 'VOX-08: setBlock beyond +MAX_WORLD_COORD');
  await mustReject(ex2, 'voxel.setBlock', { x: -MAX_CHUNK_COORD * 16 - 1, y: 11, z: 0, block: 3 },
    VOX_ERR.COORDINATE_OUT_OF_RANGE, 'VOX-08: setBlock beyond -range');
  await mustReject(ex2, 'voxel.setBlock', { x: 1.5, y: 11, z: 0, block: 3 },
    VOX_ERR.INVALID_ARGUMENT, 'VOX-08: fractional coordinate');
  await mustReject(ex2, 'voxel.setBlock', { x: 0, y: 11, z: 0, block: 999 },
    VOX_ERR.BLOCK_NOT_IN_PALETTE, 'VOX-08: out-of-palette block');
  await mustReject(ex2, 'voxel.setBlocks', {
    edits: [{ x: 1, y: 11, z: 1, block: 3 }, { x: 1, y: 11, z: 1, block: 8 }],
  }, VOX_ERR.DUPLICATE_COORDINATE, 'VOX-08: duplicate coordinate in batch');
  await mustReject(ex2, 'voxel.clearChunkEdits', { cx: MAX_CHUNK_COORD + 1, cy: 0, cz: 0 },
    VOX_ERR.COORDINATE_OUT_OF_RANGE, 'VOX-08: clearChunkEdits out-of-range chunk');
  // Boundary coordinates commit fine.
  await mustCommit(ex2, 'voxel.setBlock', { x: MAX_WORLD_COORD, y: 11, z: -MAX_CHUNK_COORD * 16, block: 3 },
    'VOX-08: boundary coordinate setBlock');
  assert(getBlock(worldOf(ex2), MAX_WORLD_COORD, 11, -MAX_CHUNK_COORD * 16) === 3, 'VOX-08: boundary edit reads back');

  // Core-level named throws.
  let coreCode = '';
  try { getBlock(worldOf(ex2), MAX_WORLD_COORD + 1, 0, 0); } catch (err) { coreCode = (err as VoxelError).code; }
  assert(coreCode === VOX_ERR.COORDINATE_OUT_OF_RANGE, 'VOX-08: core getBlock out-of-range throws VOX_COORDINATE_OUT_OF_RANGE');
  const stale = applyBlockEdits(worldOf(ex2), [{ x: 0, y: 11, z: 0, block: 999 }]);
  assert(!stale.ok && stale.code === VOX_ERR.BLOCK_NOT_IN_PALETTE, 'VOX-08: core batch out-of-palette rejected by name');

  // Forged version / fingerprint records refused at validation + scene load.
  const genuineWorld = worldOf(ex2);
  const genuineKey = Object.keys(genuineWorld.chunks)[0]!;
  const genuineRec = genuineWorld.chunks[genuineKey]!;
  const forgeScene = (mutate: (rec: VoxelChunkRecord) => void): SceneData => {
    const scene = structuredClone(ex2.getState());
    const anchor = voxelAnchorOfScene(scene)!;
    const rec = structuredClone(anchor.component.world!.chunks[genuineKey]!);
    mutate(rec);
    anchor.component.world!.chunks[genuineKey] = rec;
    return scene;
  };
  const expectSceneRefusal = (label: string, scene: SceneData, code: string): void => {
    let thrown = '';
    try { validateSceneData(structuredClone(scene)); } catch (err) { thrown = (err as Error).message; }
    assert(thrown.includes('invalid voxel state') && thrown.includes(code),
      `VOX-08: scene load refuses ${label} (${code})`);
    details[label] = thrown.slice(0, 220);
  };
  expectSceneRefusal('version-99', forgeScene((rec) => {
    rec.version = 99;
    rec.checksum = chunkChecksum(rec); // isolate the version defect
  }), VOX_ERR.VERSION_UNSUPPORTED);
  expectSceneRefusal('seed-fingerprint', forgeScene((rec) => {
    rec.seedFingerprint = seedFingerprint(otherSeed);
    rec.checksum = chunkChecksum(rec);
  }), VOX_ERR.SEED_MISMATCH);
  // restoreVersion with the forged scene: rejected, live hash unchanged.
  const forgedVersionScene = forgeScene((rec) => {
    rec.version = 99;
    rec.checksum = chunkChecksum(rec);
  });
  const hashBeforeRestore = ex2.getStateHash();
  const rr = await ex2.submit(cmd(ex2, 'scene.restoreVersion', {
    scene: forgedVersionScene, expectedCurrentHash: hashBeforeRestore,
  }));
  assert(rr.status === 'rejected' && rr.message.includes(VOX_ERR.VERSION_UNSUPPORTED),
    'VOX-08: restoreVersion refuses forged-version scene by name');
  assert(ex2.getStateHash() === hashBeforeRestore, 'VOX-08: live hash unchanged after forged restore attempt');
  void genuineRec;

  // Cross-dataset save slice refused by name (seed binding at the save layer).
  const session = new VoxelSession(emberScene);
  await session.stepOnce();
  const slice = encodeVoxelSaveSlice(session.snapshot() as never, freshVoxelObjectiveState(EMBER_OBJECTIVES));
  const cross = decodeVoxelSaveSlice(JSON.stringify(slice), FROST_VOXEL_DB, FROST_OBJECTIVES);
  assert(!cross.ok && cross.error.includes(VOXEL_SAVE_ERR.DATABASE_MISMATCH),
    'VOX-08: Ember save slice refused on Frost dataset (VOX_SAVE_DATABASE_MISMATCH)');
  const sameDb = decodeVoxelSaveSlice(JSON.stringify(slice), EMBER_VOXEL_DB, EMBER_OBJECTIVES);
  assert(sameDb.ok, 'VOX-08: genuine slice decodes on its own dataset (positive control)');
  evidence['VOX-08'] = details;
});

// ---- VOX-09: forged chunk refusal ---------------------------------------------------------------

await section('VOX-09', '伪造区块拒绝：校验和/调色板/截断/错位逐项 fail-closed 且原状态不变', async () => {
  const details: Record<string, unknown> = {};
  const ex = await seededExecutor();
  await mustCommit(ex, 'voxel.setBlocks', {
    edits: [{ x: 2, y: 11, z: 2, block: 7 }, { x: 3, y: 10, z: 3, block: 0 }, { x: -5, y: 11, z: -5, block: 8 }],
  }, 'VOX-09 setup: edits');
  const liveHash = ex.getStateHash();
  const liveWorld = worldOf(ex);
  const key = '0,0,0';
  const genuine = liveWorld.chunks[key]!;
  assert(validateChunkRecord(genuine, FLAT_DB).length === 0, 'VOX-09 setup: genuine record validates clean');

  const sceneWith = (mutate: (world: VoxelWorld) => void): SceneData => {
    const scene = structuredClone(ex.getState());
    mutate(voxelAnchorOfScene(scene)!.component.world!);
    return scene;
  };
  const expectForge = (label: string, scene: SceneData, code: string): void => {
    const world = voxelAnchorOfScene(scene)!.component.world!;
    const issues = validateVoxelWorld(world);
    assert(issues.some((i) => i.code === code), `VOX-09: ${label} named ${code} by validateVoxelWorld (got ${issues.map((i) => i.code).join(',') || 'none'})`);
    let thrown = '';
    try { validateSceneData(structuredClone(scene)); } catch (err) { thrown = (err as Error).message; }
    assert(thrown.includes('invalid voxel state') && thrown.includes(code), `VOX-09: scene load refuses ${label} fail-closed`);
    let deserThrown = '';
    try { deserializeScene(serializeScene(scene), builtinRegistry()); } catch (err) { deserThrown = (err as Error).message; }
    assert(deserThrown.includes(code), `VOX-09: deserializeScene refuses ${label}`);
    let sessionThrew = '';
    try { new VoxelSession(scene); } catch (err) { sessionThrew = (err as Error).message; }
    assert(sessionThrew.includes(code), `VOX-09: VoxelSession refuses ${label} at construction`);
    details[label] = thrown.slice(0, 220);
  };

  // (1) Checksum tamper: flip one payload character, keep checksum.
  expectForge('checksum-tamper', sceneWith((w) => {
    const rec = w.chunks[key]!;
    const i = rec.data.length - 5;
    rec.data = rec.data.slice(0, i) + (rec.data[i] === 'A' ? 'B' : 'A') + rec.data.slice(i + 1);
  }), VOX_ERR.CHECKSUM_MISMATCH);
  // (2) Palette out of world palette (valid encoding + recomputed checksum, id 999).
  expectForge('palette-out-of-world', sceneWith((w) => {
    const blocks = new Uint16Array(CHUNK_VOLUME).fill(999);
    const enc = encodeChunk(blocks);
    if (!enc.ok) throw new Error(enc.message);
    const fields = {
      cx: 0, cy: 0, cz: 0, seedFingerprint: seedFingerprint(FLAT_DB), version: 1,
      palette: enc.value.palette, data: enc.value.data,
    };
    w.chunks[key] = { ...fields, checksum: chunkChecksum(fields) };
  }), VOX_ERR.BLOCK_NOT_IN_PALETTE);
  // (3) Payload truncated (checksum recomputed to isolate length defect).
  expectForge('payload-truncated', sceneWith((w) => {
    const rec = w.chunks[key]!;
    const bytes = Buffer.from(rec.data, 'base64');
    rec.data = bytes.subarray(0, bytes.length - 3).toString('base64');
    rec.checksum = chunkChecksum(rec);
  }), VOX_ERR.PAYLOAD_LENGTH);
  // (4) Key/coordinate misalignment: record for (5,0,0) stored under '0,0,0'.
  expectForge('key-misalignment', sceneWith((w) => {
    const blocks = getChunkBlocks(w, 0, 0, 0);
    if (!blocks.ok) throw new Error(blocks.message);
    const rec5 = makeChunkRecord(FLAT_DB, 5, 0, 0, blocks.value);
    if (!rec5.ok) throw new Error(rec5.message);
    w.chunks[key] = rec5.value;
  }), VOX_ERR.INVALID_STATE);
  // (5) Palette index out of range inside payload (checksum recomputed).
  expectForge('index-out-of-range', sceneWith((w) => {
    const fields = {
      cx: 0, cy: 0, cz: 0, seedFingerprint: seedFingerprint(FLAT_DB), version: 1,
      palette: [0, 1, 3], data: Buffer.alloc(chunkPayloadBytes(3), 0xff).toString('base64'),
    };
    w.chunks[key] = { ...fields, checksum: chunkChecksum(fields) };
  }), VOX_ERR.BLOCK_NOT_IN_PALETTE);
  // (6) Non-canonical base64 payload (checksum recomputed).
  expectForge('noncanonical-base64', sceneWith((w) => {
    const rec = w.chunks[key]!;
    rec.data = rec.data.slice(0, -4) + '####';
    rec.checksum = chunkChecksum(rec);
  }), VOX_ERR.MALFORMED_PAYLOAD);
  // (7) Malformed key.
  expectForge('malformed-key', sceneWith((w) => {
    w.chunks['bogus-key'] = structuredClone(w.chunks[key]!);
  }), VOX_ERR.INVALID_STATE);
  // (8) Duplicate authority: second VoxelWorld anchor (scene-level forge).
  {
    const scene = structuredClone(ex.getState());
    const anchorId = voxelAnchorOfScene(scene)!.entityId;
    scene.entities['second-world'] = {
      id: 'second-world', name: 'Second World', parentId: null, tags: [],
      components: {
        Transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        VoxelWorld: structuredClone(scene.entities[anchorId]!.components['VoxelWorld']!),
      },
    };
    let thrown = '';
    try { validateSceneData(structuredClone(scene)); } catch (err) { thrown = (err as Error).message; }
    assert(thrown.includes(VOX_ERR.DUPLICATE_WORLD), 'VOX-09: scene load refuses duplicate VoxelWorld authority (VOX_DUPLICATE_WORLD)');
    let sessionThrew = '';
    try { new VoxelSession(scene); } catch (err) { sessionThrew = (err as Error).message; }
    assert(sessionThrew.includes(VOX_ERR.DUPLICATE_WORLD), 'VOX-09: VoxelSession refuses duplicate authority');
    details['duplicate-world'] = thrown.slice(0, 220);
  }

  // Fail-closed: every refusal above left the live executor untouched.
  assert(ex.getStateHash() === liveHash, 'VOX-09: live executor hash unchanged after all forge attempts');
  assert(worldHash(worldOf(ex)) === worldHash(liveWorld), 'VOX-09: live worldHash unchanged');

  // Forged save slice (chunk checksum broken, all outer hashes recomputed) refused.
  const session = new VoxelSession(flatScene, { loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000 });
  await session.stepOnce();
  session.queuePlace(4, 11, 4, 7);
  await session.stepOnce();
  const snap = session.snapshot();
  const forgedSnap = structuredClone(snap);
  const forgedRec = forgedSnap.world.chunks['0,0,0']!;
  const fi = forgedRec.data.length - 5;
  forgedRec.data = forgedRec.data.slice(0, fi) + (forgedRec.data[fi] === 'A' ? 'B' : 'A') + forgedRec.data.slice(fi + 1);
  forgedSnap.worldHash = worldHash(forgedSnap.world);
  const { hash: _oldHash, ...payload } = forgedSnap;
  forgedSnap.hash = sha256Hex(canonicalStringify(payload));
  const forgedSlice = encodeVoxelSaveSlice(forgedSnap as never, freshVoxelObjectiveState([]));
  const decoded = decodeVoxelSaveSlice(JSON.stringify(forgedSlice), FLAT_DB, []);
  assert(!decoded.ok && decoded.error.includes(VOXEL_SAVE_ERR.WORLD_INVALID) && decoded.error.includes(VOX_ERR.CHECKSUM_MISMATCH),
    `VOX-09: fully-rehashed forged slice refused WORLD_INVALID/CHECKSUM (${decoded.ok ? 'ok' : decoded.error})`);
  const restoreErr = session.restore(forgedSnap as never);
  assert(restoreErr !== null && restoreErr.includes(VOXEL_SESSION_ERR.SNAPSHOT_INVALID),
    'VOX-09: session.restore refuses forged snapshot by name');
  assert(session.worldHashNow() === snap.worldHash, 'VOX-09: live session hash untouched after forged restore attempt');
  details['forgedSlice'] = decoded.ok ? 'ok' : decoded.error;
  evidence['VOX-09'] = details;
});

// ---- VOX-10: single authority ---------------------------------------------------------------

await section('VOX-10', '单一权威：派生缓存篡改不改权威哈希；绕过 M0 的组件篡改无路径/被检出', async () => {
  const details: Record<string, unknown> = {};
  // (a) Executor getState() is a clone: mutating it cannot bypass M0.
  const ex = await seededExecutor();
  await mustCommit(ex, 'voxel.setBlock', { x: 1, y: 11, z: 1, block: 3 }, 'VOX-10 setup: edit');
  const hashA = ex.getStateHash();
  const leaked = ex.getState();
  const leakedWorld = voxelAnchorOfScene(leaked)!.component.world!;
  const fakeBlocks = new Uint16Array(CHUNK_VOLUME).fill(3);
  const fakeRec = makeChunkRecord(FLAT_DB, 9, 9, 9, fakeBlocks);
  assert(fakeRec.ok, 'VOX-10 setup: fake record crafted');
  if (fakeRec.ok) leakedWorld.chunks['9,9,9'] = fakeRec.value;
  leakedWorld.chunks['0,0,0']!.palette = [0];
  assert(ex.getStateHash() === hashA, 'VOX-10: mutating getState() clone leaves executor authority untouched');
  assert(worldOf(ex).chunks['9,9,9'] === undefined, 'VOX-10: fake chunk never entered authoritative state');
  const expected = setBlockInWorld(worldOf(ex), 2, 11, 2, 8);
  assert(expected.ok, 'VOX-10 setup: expected next world computed');
  await mustCommit(ex, 'voxel.setBlock', { x: 2, y: 11, z: 2, block: 8 }, 'VOX-10: legit edit after clone tamper');
  if (expected.ok) {
    assert(worldHash(worldOf(ex)) === worldHash(expected.value.world),
      'VOX-10: post-tamper commit hash == pure-core expectation (authority moved only via M0)');
  }

  // (b) Session derived-cache tamper: mesh arrays + view objects.
  const session = new VoxelSession(flatScene, {
    loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000, maxDecodedChunks: 4,
  });
  await session.stepOnce();
  session.queuePlace(2, 11, 2, 7);
  await session.stepOnce();
  const h0 = session.worldHashNow();
  const mesh = session.meshOf('0,0,0')!;
  mesh.positions[0] = 12345;
  mesh.stats.quads = 999999;
  const view = session.voxelView();
  view.stats.totalFaces = -1;
  view.residentChunks.length = 0;
  assert(session.worldHashNow() === h0, 'VOX-10: mesh/view tamper leaves worldHash untouched');
  assert(session.blockAt(2, 11, 2) === 7, 'VOX-10: block reads unaffected by mesh tamper');
  session.queueMine(2, 11, 2);
  await session.stepOnce();
  const refMesh = buildChunkMesh(session.world(), 0, 0, 0, session.atlas);
  assert(meshHash(session.meshOf('0,0,0')!) === meshHash(refMesh),
    'VOX-10: remesh re-derives clean mesh (tampered derived data overwritten, never authoritative)');

  // (c) world() cache tamper: confined to the cache, detected by name on next commit.
  const snapPre = session.snapshot();
  const hPre = session.worldHashNow();
  const cached = session.world();
  if (fakeRec.ok) cached.chunks['9,9,9'] = structuredClone(fakeRec.value);
  assert(session.worldHashNow() !== hPre, 'VOX-10 setup: cache tamper visible in cached hash (precondition)');
  session.queuePlace(5, 11, 5, 8);
  await session.stepOnce();
  assert(session.rejections.some((r) => r.code === VOXEL_SESSION_ERR.HASH_MISMATCH),
    'VOX-10: cache tamper detected by name (VOX_HASH_MISMATCH) on next commit');
  assert(session.world().chunks['9,9,9'] === undefined, 'VOX-10: fake chunk absent from refreshed authoritative world');
  assert(session.blockAt(9 * 16 + 1, 11, 9 * 16 + 1) === generateBlockAt(FLAT_DB, 9 * 16 + 1, 11, 9 * 16 + 1),
    'VOX-10: fake-chunk cell reads seed generation, not the forged record');
  const replayed = await VoxelSession.replay(flatScene, session.inputLog, {
    loadRadius: 1, loadPerStep: 64, meshBudgetMsPerStep: 60_000, maxDecodedChunks: 4,
  });
  assert(replayed.worldHash === session.worldHashNow(),
    'VOX-10: authoritative hash == M0-only input-log replay (tamper never entered authority)');
  assert(session.restore(snapPre) === null && session.worldHashNow() === hPre,
    'VOX-10: pre-tamper snapshot restores exact authority');
  details['hashMismatchDetected'] = true;

  // (d) Hash invariance across every non-M0 operation; movement only via committed commands.
  const s2 = new VoxelSession(flatScene, {
    loadRadius: 1, hysteresis: 0, loadPerStep: 64, meshBudgetMsPerStep: 60_000, maxDecodedChunks: 2,
  });
  const hs = s2.worldHashNow();
  await s2.stepOnce();
  assert(s2.worldHashNow() === hs, 'VOX-10: streaming step without intents leaves hash invariant');
  s2.setObserver({ x: 300.5, y: 11, z: 300.5 });
  await s2.stepOnce();
  assert(s2.worldHashNow() === hs, 'VOX-10: observer teleport + unload leaves hash invariant');
  for (let i = 0; i < 40; i++) s2.blockAt(i * 37, 10, i * -53); // churn decoded LRU
  assert(s2.worldHashNow() === hs, 'VOX-10: decoded-cache churn/eviction leaves hash invariant');
  const snap2 = s2.snapshot();
  s2.setObserver({ x: 0.5, y: 11, z: 0.5 });
  await s2.stepOnce();
  assert(s2.restore(snap2) === null && s2.worldHashNow() === hs, 'VOX-10: snapshot/restore round-trip leaves hash invariant');
  const checksumsPreReject = Object.fromEntries(
    Object.entries(s2.world().chunks).map(([k, r]) => [k, r.checksum]),
  );
  s2.queueMine(0, 99, 0); // rejected intent (air)
  const rejStep = await s2.stepOnce();
  assert(rejStep.rejectedEdits === 1 && rejStep.appliedEdits === 0, 'VOX-10: air-mine intent rejected, nothing applied');
  const checksumsPostReject = Object.fromEntries(
    Object.entries(s2.world().chunks).map(([k, r]) => [k, r.checksum]),
  );
  assert(JSON.stringify(checksumsPostReject) === JSON.stringify(checksumsPreReject),
    'VOX-10: rejected intent changes no chunk record (only the session step clock receipts the batch)');
  notes.push('VOX-10 semantics: a sessionStep batch receipts the step clock (lastSessionStep) even when every intent is rejected, so worldHash moves via the step field only; chunk records are byte-identical. Asserted by checksum comparison, not by hash invariance.');
  s2.queuePlace(1, 11, 1, 3);
  await s2.stepOnce();
  assert(s2.worldHashNow() !== hs, 'VOX-10: committed M0 edit moves the hash (positive control)');
  notes.push('VOX-10: session.world() returns the revision-cached clone (read-only by contract, doc-commented). Tampering it is confined to the cache, detected as VOX_HASH_MISMATCH on the next commit, and never reaches executor authority (proven by input-log replay equality). Executor getState() clones, so no public path mutates authority outside M0 commands.');
  evidence['VOX-10'] = details;
});

// ---- VOX-11: M18 restoreVersion ---------------------------------------------------------------

await section('VOX-11', 'M18 restoreVersion 精确恢复已编辑区块（含会话账本）', async () => {
  const details: Record<string, unknown> = {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g6-m18-'));
  const openStore = async (): Promise<{ store: SceneStore; ex: CommandExecutor }> => {
    const store = new SceneStore(dir);
    if (!store.exists()) store.create(emptyScene('g6-m18', 'G6 M18'));
    const ex = new CommandExecutor({
      initialScene: emptyScene('g6-m18', 'G6 M18'), registry: builtinRegistry(),
      persistence: store, initialGrants: { player: ['scene.edit', 'scene.admin', 'scene.force-undo'] },
    });
    await ex.recover();
    return { store, ex };
  };
  let { store, ex } = await openStore();
  await mustCommit(ex, 'voxel.setWorld', { database: FLAT_DB }, 'VOX-11 M18: setWorld');
  await mustCommit(ex, 'voxel.setBlocks', {
    edits: [{ x: 15, y: 11, z: 0, block: 3 }, { x: 16, y: 11, z: 0, block: 3 }, { x: -7, y: 12, z: -7, block: 10 }],
  }, 'VOX-11 M18: border edits');
  await mustCommit(ex, 'voxel.sessionStep', {
    step: 3, edits: [
      { editId: 'm18-e1', kind: 'mine', x: 0, y: 10, z: 0 },
      { editId: 'm18-e2', kind: 'place', x: 4, y: 11, z: 4, block: 7 },
    ],
  }, 'VOX-11 M18: session edits');
  const snapshot = deserializeScene(serializeScene(ex.getState()), builtinRegistry());
  const hashAtSnapshot = ex.getStateHash();
  const worldHashAtSnapshot = worldHash(worldOf(ex));
  const checksumsAtSnapshot = Object.fromEntries(
    Object.entries(worldOf(ex).chunks).map(([k, r]) => [k, r.checksum]),
  );
  const lastStepAtSnapshot = worldOf(ex).lastSessionStep ?? 0;
  // Move on: more edits + clear one chunk.
  await mustCommit(ex, 'voxel.setBlock', { x: 30, y: 11, z: 30, block: 8 }, 'VOX-11 M18: move on (edit)');
  await mustCommit(ex, 'voxel.clearChunkEdits', { cx: -1, cy: 0, cz: -1 }, 'VOX-11 M18: move on (clear)');
  const hashMovedOn = ex.getStateHash();
  assert(hashMovedOn !== hashAtSnapshot, 'VOX-11 setup: state moved on after snapshot');
  store.close();
  ({ store, ex } = await openStore());
  assert(ex.getStateHash() === hashMovedOn, 'VOX-11: SceneStore reopen recovers exact hash (WAL replay)');
  const rr = await ex.submit(cmd(ex, 'scene.restoreVersion', { scene: snapshot, expectedCurrentHash: ex.getStateHash() }));
  assert(rr.status === 'committed', 'VOX-11 M18: scene.restoreVersion committed');
  assert(ex.getStateHash() === hashAtSnapshot, 'VOX-11 M18: restored scene hash equals snapshot-time hash');
  const restored = worldOf(ex);
  assert(worldHash(restored) === worldHashAtSnapshot, 'VOX-11 M18: restored worldHash equals snapshot-time worldHash');
  for (const [key, sum] of Object.entries(checksumsAtSnapshot)) {
    assert(restored.chunks[key]?.checksum === sum, `VOX-11 M18: chunk ${key} checksum restored exactly`);
  }
  assert(getBlock(restored, 15, 11, 0) === 3 && getBlock(restored, 16, 11, 0) === 3
    && getBlock(restored, -7, 12, -7) === 10 && getBlock(restored, 30, 11, 30) === 0
    && getBlock(restored, 0, 10, 0) === 0 && getBlock(restored, 4, 11, 4) === 7,
  'VOX-11 M18: block contents restored field-exact (moved-on edit gone, cleared chunk back)');
  assert((restored.lastSessionStep ?? 0) === lastStepAtSnapshot
    && restored.appliedEdits?.['m18-e1'] === 3 && restored.appliedEdits?.['m18-e2'] === 3,
  'VOX-11 M18: session ledger restored exactly');
  assert(validateVoxelWorld(restored).length === 0, 'VOX-11 M18: restored world validates clean');
  // Ledger exactly-once after restore: resubmitting m18-e1 at the snapshot step is a duplicate.
  const dup = await ex.submit(cmd(ex, 'voxel.sessionStep', {
    step: lastStepAtSnapshot, edits: [{ editId: 'm18-e1', kind: 'mine', x: 0, y: 10, z: 0 }],
  }));
  assert(dup.status === 'committed' && ex.getStateHash() === hashAtSnapshot,
    'VOX-11 M18: restored ledger makes resubmitted editId an exactly-once duplicate');
  store.close();
  details['hashAtSnapshot'] = hashAtSnapshot;
  details['worldHashAtSnapshot'] = worldHashAtSnapshot;
  evidence['VOX-11'] = details;
});

// ---- VOX-12: M28 restore-new -------------------------------------------------------------------

await section('VOX-12', 'M28 restore-new 精确恢复已编辑区块', async () => {
  const details: Record<string, unknown> = {};
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g6-m28-'));
  const sceneDir = path.join(projectDir, 'scenes', 'main');
  fs.mkdirSync(sceneDir, { recursive: true });
  const store = new SceneStore(sceneDir);
  store.create(await buildVoxelScene(FLAT_DB, 'scene1'));
  const ex = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store,
    initialGrants: { player: ['scene.edit', 'scene.admin'] },
  });
  await ex.recover();
  await mustCommit(ex, 'voxel.setBlocks', {
    edits: [{ x: 15, y: 11, z: 0, block: 3 }, { x: 16, y: 11, z: 0, block: 3 }, { x: -33, y: 13, z: 20, block: 9 }],
  }, 'VOX-12 M28: border edits');
  await mustCommit(ex, 'voxel.sessionStep', {
    step: 2, edits: [{ editId: 'm28-e1', kind: 'place', x: 6, y: 11, z: 6, block: 7 }],
  }, 'VOX-12 M28: session edit');
  const cutHash = ex.getStateHash();
  const cutWorldHash = worldHash(worldOf(ex));
  const cutChecksums = Object.fromEntries(
    Object.entries(worldOf(ex).chunks).map(([k, r]) => [k, r.checksum]),
  );
  store.close();
  const backups = new BackupStore(projectDir, 'g6-demo');
  const manifest = await backups.createBackup({ actor: 'player', label: 'g6-voxel' });
  assert(manifest.scenes[0]!.stateHash === cutHash, 'VOX-12 M28: backup cut hash matches live voxel scene hash');
  const targetDir = path.join(projectDir, 'restored');
  const result = await backups.restoreToNewProject(manifest.backupId, targetDir, { actor: 'player' });
  assert(result.ok, 'VOX-12 M28: restore-new ok');
  const store2 = new SceneStore(path.join(targetDir, 'scenes', 'main'));
  const ex2 = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store2,
    initialGrants: { player: ['scene.edit', 'scene.admin'] },
  });
  await ex2.recover();
  assert(stateHash(ex2.getState()) === cutHash, 'VOX-12 M28: restored-new scene hash equals backup cut');
  const restored = worldOf(ex2);
  assert(worldHash(restored) === cutWorldHash, 'VOX-12 M28: restored-new worldHash equals backup-time worldHash');
  for (const [key, sum] of Object.entries(cutChecksums)) {
    assert(restored.chunks[key]?.checksum === sum, `VOX-12 M28: chunk ${key} checksum restored exactly`);
  }
  assert(getBlock(restored, 15, 11, 0) === 3 && getBlock(restored, 16, 11, 0) === 3
    && getBlock(restored, -33, 13, 20) === 9 && getBlock(restored, 6, 11, 6) === 7,
  'VOX-12 M28: restored block contents exact');
  assert(restored.appliedEdits?.['m28-e1'] === 2, 'VOX-12 M28: session ledger restored exactly');
  assert(validateVoxelWorld(restored).length === 0, 'VOX-12 M28: restored world validates clean');
  store2.close();
  details['backupId'] = manifest.backupId;
  details['cutHash'] = cutHash;
  details['cutWorldHash'] = cutWorldHash;
  evidence['VOX-12'] = details;
});

// ---- VOX-13: dual-dataset playthroughs ------------------------------------------------------------

await section('VOX-13', '双数据集通关：Ember/Frost 目标结算恰好一次、双跑哈希相等、零共享 id', async () => {
  const details: Record<string, unknown> = {};
  const emberBlockIds = new Set(EMBER_VOXEL_DB.blocks.filter((b) => b.id !== 0).map((b) => b.id));
  const frostBlockIds = FROST_VOXEL_DB.blocks.filter((b) => b.id !== 0).map((b) => b.id);
  assert(frostBlockIds.every((id) => !emberBlockIds.has(id)), 'VOX-13: datasets share zero non-air block ids');
  const emberObjIds = new Set(EMBER_OBJECTIVES.map((o) => o.id));
  assert(FROST_OBJECTIVES.every((o) => !emberObjIds.has(o.id)), 'VOX-13: datasets share zero objective ids');
  const emberEntityIds = new Set(Object.keys(emberScene.entities));
  assert(Object.keys(frostScene.entities).every((id) => !emberEntityIds.has(id)), 'VOX-13: datasets share zero entity ids');

  const runDataset = async (
    name: string, scene: SceneData, defs: VoxelObjectiveDef[], db: VoxelWorldDatabase,
  ): Promise<{ worldHash: string; steps: number; settledStep: number | null }> => {
    const t0 = Date.now();
    const session = new VoxelSession(scene);
    // Independent tracker fed incrementally, mirroring the bot's own
    // feed pattern (initial feed + per-step fresh events with the
    // live observer position). Reach-objective completion steps are
    // observer-trajectory-dependent: feeding all events at the end
    // with the final position cannot reproduce them (run-1 failure,
    // test bug — the bot's internal tracker is fed per step).
    const tracker = new VoxelObjectiveTracker(defs, db);
    let eventCursor = 0;
    const feedTracker = (): void => {
      const fresh = session.events.slice(eventCursor);
      eventCursor = session.events.length;
      tracker.applyEvents(fresh, session.observer, session.stepCount);
    };
    feedTracker();
    const result = await runVoxelObjectiveBot(session, defs, { onStep: feedTracker });
    const wallMs = Date.now() - t0;
    console.log(`  ${name} bot: ok=${result.ok} steps=${result.steps} mined=${result.mined} placed=${result.placed} wall=${wallMs}ms hash=${result.worldHash.slice(0, 12)}…`);
    assert(result.ok, `VOX-13 ${name}: objective bot completed (failures: ${JSON.stringify(result.failures)})`);
    assert(result.objectives.settled && result.objectives.settledStep !== null, `VOX-13 ${name}: settlement fired (step ${result.objectives.settledStep})`);
    assert(session.rejections.length === 0, `VOX-13 ${name}: zero core rejections across the playthrough`);
    assert(validateVoxelObjectiveState(result.objectives, defs, session.stepCount).length === 0,
      `VOX-13 ${name}: objective state validates (progress == ledger recomputation)`);
    for (const def of defs) {
      const entry = result.objectives.progress[def.id]!;
      assert(entry.progress === voxelObjectiveTarget(def) && entry.completedStep !== null,
        `VOX-13 ${name}: objective ${def.id} complete (${entry.progress}/${voxelObjectiveTarget(def)} @${entry.completedStep})`);
    }
    // The independently-fed tracker must reproduce the bot's
    // objective state exactly (progress, completion steps,
    // settlement step, countedEdits ledger).
    assert(JSON.stringify(tracker.state()) === JSON.stringify(result.objectives),
      `VOX-13 ${name}: independent incremental tracker state == bot objective state`);
    // Exactly-once settlement: re-feeding the full event stream
    // settles nothing twice and changes nothing.
    const stateAfterFirst = JSON.stringify(tracker.state());
    const second = tracker.applyEvents(session.events, session.observer, session.stepCount);
    assert(!second.settledNow && second.newlyCompleted.length === 0
      && JSON.stringify(tracker.state()) === stateAfterFirst,
    `VOX-13 ${name}: re-feeding events settles nothing twice (exactly-once)`);
    const uniqueEditIds = new Set(
      session.events.filter((e) => (e.kind === 'blockMined' || e.kind === 'blockPlaced') && e.editId).map((e) => e.editId!),
    );
    assert(Object.keys(tracker.state().countedEdits).length === uniqueEditIds.size,
      `VOX-13 ${name}: countedEdits ledger == unique committed edit events (${uniqueEditIds.size})`);
    details[name] = {
      steps: result.steps, mined: result.mined, placed: result.placed,
      settledStep: result.objectives.settledStep, worldHash: result.worldHash, wallMs,
      countedEdits: uniqueEditIds.size,
    };
    return { worldHash: result.worldHash, steps: result.steps, settledStep: result.objectives.settledStep };
  };

  const ember1 = await runDataset('ember', emberScene, EMBER_OBJECTIVES, EMBER_VOXEL_DB);
  const ember2 = await runDataset('ember-rerun', emberScene, EMBER_OBJECTIVES, EMBER_VOXEL_DB);
  assert(ember1.worldHash === ember2.worldHash && ember1.steps === ember2.steps,
    'VOX-13: Ember dual-run worldHash + steps identical');
  const frost1 = await runDataset('frost', frostScene, FROST_OBJECTIVES, FROST_VOXEL_DB);
  const frost2 = await runDataset('frost-rerun', frostScene, FROST_OBJECTIVES, FROST_VOXEL_DB);
  assert(frost1.worldHash === frost2.worldHash && frost1.steps === frost2.steps,
    'VOX-13: Frost dual-run worldHash + steps identical');

  // GameRuntime path (settings.autoBot='voxel' + sample objectives) settles identically.
  const rt = new GameRuntime();
  await rt.load(structuredClone(emberScene));
  let rtSteps = 0;
  while (!rt.voxelState()?.settled && rtSteps < 4000) {
    rt.step(FIXED_DT, EMPTY_INPUT);
    await rt.voxelPump();
    rtSteps++;
  }
  const rtState = rt.voxelState()!;
  assert(rtState.settled, `VOX-13 runtime: Ember settled through GameRuntime (${rtSteps} runtime steps)`);
  assert(rtState.objectiveBot?.ok === true, 'VOX-13 runtime: objective bot result ok');
  assert(rtState.worldHash === ember1.worldHash, 'VOX-13 runtime: GameRuntime worldHash == direct-session worldHash');
  assert(rtState.objectives?.settledStep === ember1.settledStep, 'VOX-13 runtime: settledStep identical across paths');
  rt.dispose();
  details['runtime'] = { steps: rtSteps, worldHash: rtState.worldHash };
  evidence['VOX-13'] = details;
});

// ---- VOX-14: streaming baseline ---------------------------------------------------------------

await section('VOX-14', '流式基线：半径 2/4/6 驻留/加载/网格耗时分布/帧时/内存 + M26 污染标注', async () => {
  const details: Record<string, unknown> = {};
  const percentile = (xs: number[], p: number): number => {
    const sorted = [...xs].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
  };
  const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
  const dist = (xs: number[]): Record<string, number> => ({
    n: xs.length,
    mean: Number(mean(xs).toFixed(3)),
    p50: Number(percentile(xs, 0.5).toFixed(3)),
    p95: Number(percentile(xs, 0.95).toFixed(3)),
    max: Number(Math.max(...xs).toFixed(3)),
  });
  const meshBytes = (session: VoxelSession): number => {
    let bytes = 0;
    for (const key of session.residentKeys) {
      const mesh = session.meshOf(key);
      if (mesh) {
        bytes += (mesh.positions.length + mesh.normals.length + mesh.uvs.length + mesh.indices.length) * 8;
        bytes += mesh.quads.length * 48;
      }
    }
    return bytes;
  };

  const tiers: Record<string, unknown> = {};
  const memoryByTier: Record<number, number> = {};
  // Session budgets for every tier/attempt, recorded in the baseline:
  // meshBudgetMsPerStep 60s = effectively unlimited mesh slice, so
  // steady-step times measure full-cost steps (load + M0 batch +
  // all pending meshes), not budget-sliced frames.
  const TIER_BUDGETS = { hysteresis: 1, maxResidentChunks: 4096, loadPerStep: 256, meshBudgetMsPerStep: 60_000 };
  // M26 bounded attempts: up to 3 measured attempts per tier per
  // run, ALL retained in the baseline; the tier summary is the
  // first VALID attempt, else the last attempt (labelled
  // CONTAMINATED). Run 1 measured each tier once under heavy
  // parallel load (all three CONTAMINATED, availability
  // 0.16-0.21). U6: the baseline file is append-only across runs
  // — attempts from earlier runs (U4 + U6 reruns) are loaded and
  // kept, new attempts continue the numbering, and summaries are
  // recomputed over all attempts. G6_VOX14_ATTEMPTS bounds new
  // attempts for validation reruns (default 3; recorded).
  const MAX_ATTEMPTS = Number(process.env['G6_VOX14_ATTEMPTS'] ?? 3);
  const priorBaseline = fs.existsSync('docs/evidence/g6/perf-baseline.json')
    ? JSON.parse(fs.readFileSync('docs/evidence/g6/perf-baseline.json', 'utf8')) as Record<string, unknown>
    : null;
  const priorTiers = (priorBaseline?.['tiers'] ?? {}) as Record<string, Record<string, unknown>>;

  const measureTier = async (radius: number, attempt: number): Promise<Record<string, unknown>> => {
    const monitor = new LoadMonitor();
    await monitor.start();
    monitor.beginMeasuredSpan();
    const heapBefore = process.memoryUsage().heapUsed;
    const session = new VoxelSession(emberScene, { loadRadius: radius, ...TIER_BUDGETS });
    const desired = (2 * radius + 1) ** 3;
    // Cold load to full residency + meshing.
    const coldT0 = performance.now();
    let coldSteps = 0;
    let coldLoadMs = 0;
    let coldMeshMs = 0;
    while (coldSteps < 60) {
      const report = await session.stepOnce();
      coldSteps++;
      coldLoadMs += report.loadMs;
      coldMeshMs += report.meshMs;
      if (coldSteps % 5 === 0) monitor.sampleNow('measured');
      const view = session.voxelView();
      if (view.stats.residentCount === desired && view.stats.meshedCount === desired) break;
      await new Promise<void>((r) => setImmediate(r));
    }
    const coldWallMs = performance.now() - coldT0;
    const coldView = session.voxelView();
    assert(coldView.stats.residentCount === desired,
      `VOX-14 r=${radius} a${attempt}: cold load reaches full residency (${coldView.stats.residentCount}/${desired})`);
    assert(coldView.stats.meshedCount === desired, `VOX-14 r=${radius} a${attempt}: all resident chunks meshed after cold load`);

    // Per-chunk mesh generation cost, session-representative: blocks
    // for every resident chunk + face neighbors are decoded ONCE
    // (untimed), then meshChunkBlocks is timed against a sampler
    // over the pre-decoded map — the same inputs the session's own
    // mesh slice works from. (Run 1 timed buildChunkMesh, which
    // rebuilds a world sampler per call and regenerates neighbor
    // chunks inside the timed region, inflating per-chunk cost
    // ~7x; the decode counter below proves no decode happens
    // inside the timed loop.)
    const world = session.world();
    const keys = session.residentKeys;
    const decoded = new Map<string, Uint16Array>();
    let decodeCount = 0;
    const decode = (cx: number, cy: number, cz: number): Uint16Array => {
      const k = chunkKey(cx, cy, cz);
      let b = decoded.get(k);
      if (!b) {
        const r = getChunkBlocks(world, cx, cy, cz);
        b = r.ok ? r.value : new Uint16Array(CHUNK_VOLUME);
        decoded.set(k, b);
        decodeCount++;
      }
      return b;
    };
    for (const key of keys) {
      const c = parseChunkKey(key)!;
      decode(c.cx, c.cy, c.cz);
      decode(c.cx + 1, c.cy, c.cz); decode(c.cx - 1, c.cy, c.cz);
      decode(c.cx, c.cy + 1, c.cz); decode(c.cx, c.cy - 1, c.cz);
      decode(c.cx, c.cy, c.cz + 1); decode(c.cx, c.cy, c.cz - 1);
    }
    const sampler = (x: number, y: number, z: number): number => {
      const c = worldToChunk(x, y, z);
      const l = chunkLocal(x, y, z);
      return decode(c.cx, c.cy, c.cz)[localIndex(l.lx, l.ly, l.lz)]!;
    };
    const meshOne = (key: string): ReturnType<typeof meshChunkBlocks> => {
      const c = parseChunkKey(key)!;
      return meshChunkBlocks(decode(c.cx, c.cy, c.cz), c.cx, c.cy, c.cz, sampler, EMBER_VOXEL_DB, session.atlas);
    };
    for (const key of keys.slice(0, 8)) meshOne(key); // warmup
    const decodesBeforeTiming = decodeCount;
    const meshTimes: number[] = [];
    let sampledHashBad = 0;
    keys.forEach((key, i) => {
      const t0 = performance.now();
      const ref = meshOne(key);
      meshTimes.push(performance.now() - t0);
      if (i % Math.max(1, Math.floor(keys.length / 25)) === 0) {
        if (meshHash(session.meshOf(key)!) !== meshHash(ref)) sampledHashBad++;
      }
    });
    assert(decodeCount === decodesBeforeTiming,
      `VOX-14 r=${radius} a${attempt}: zero chunk decodes inside the timed mesh region (${decodesBeforeTiming} pre-decoded)`);
    assert(sampledHashBad === 0, `VOX-14 r=${radius} a${attempt}: sampled streamed meshes == reference at scale`);
    const meshDist = dist(meshTimes);
    assert((meshDist['mean'] as number) > 0, `VOX-14 r=${radius} a${attempt}: mesh mean ${(meshDist['mean'] as number).toFixed(3)}ms > 0`);

    // Steady-state streaming: observer drifts +x/+z, forcing load/unload/mesh churn.
    const stepTimes: number[] = [];
    const loadTimes: number[] = [];
    const stepMeshTimes: number[] = [];
    const residentTrace: number[] = [];
    const STEADY_STEPS = 240;
    for (let i = 0; i < STEADY_STEPS; i++) {
      session.setBotVelocity({ x: 0.35, y: 0, z: 0.12 });
      const report = await session.stepOnce();
      stepTimes.push(report.stepMs);
      loadTimes.push(report.loadMs);
      stepMeshTimes.push(report.meshMs);
      residentTrace.push(report.resident);
      if (i % 10 === 0) monitor.sampleNow('measured');
      if (i % 20 === 19) await new Promise<void>((r) => setImmediate(r));
    }
    const stepDist = dist(stepTimes);
    assert((stepDist['p95'] as number) < 250, `VOX-14 r=${radius} a${attempt}: steady step p95 ${(stepDist['p95'] as number).toFixed(2)}ms < 250ms loose bound`);
    const minResident = Math.min(...residentTrace);
    const maxResident = Math.max(...residentTrace);
    assert(minResident >= desired, `VOX-14 r=${radius} a${attempt}: residency never drops below desired during drift (min ${minResident})`);
    assert(maxResident <= (2 * radius + 3) ** 3, `VOX-14 r=${radius} a${attempt}: residency bounded by hysteresis fringe (max ${maxResident})`);

    // Memory estimate: decoded arrays + mesh arrays + atlas (documented formula).
    const view = session.voxelView();
    const derivedBytes = view.stats.decodedCached * CHUNK_VOLUME * 2 + meshBytes(session) + session.atlas.pixels.length;
    const heapAfter = process.memoryUsage().heapUsed;

    monitor.endMeasuredSpan();
    const load = monitor.stop();
    const p50 = percentile(stepTimes, 0.5);
    const pauseThreshold = Math.max(10 * p50, 5);
    const pausePct = (stepTimes.filter((t) => t > pauseThreshold).length / stepTimes.length) * 100;
    const totalSteps = coldSteps + STEADY_STEPS;
    const cls = classifyRun({
      completed: true, expectedSamples: totalSteps, actualSamples: totalSteps,
      measuredPauseFramePct: pausePct, load,
    });
    assert(cls.classification !== 'INVALID', `VOX-14 r=${radius} a${attempt}: run classification recorded (${cls.classification}: ${cls.reasons.join('; ')})`);
    console.log(`  VOX-14 r=${radius} a${attempt}: resident=${desired} cold=${coldWallMs.toFixed(0)}ms/${coldSteps} steps mesh mean=${(meshDist['mean'] as number).toFixed(3)} p95=${(meshDist['p95'] as number).toFixed(3)} max=${(meshDist['max'] as number).toFixed(3)} step avg=${(stepDist['mean'] as number).toFixed(2)} p95=${(stepDist['p95'] as number).toFixed(2)} mem=${(derivedBytes / 1048576).toFixed(2)}MiB class=${cls.classification}`);
    return {
      attempt,
      budgets: { loadRadius: radius, ...TIER_BUDGETS },
      coldLoad: {
        steps: coldSteps, wallMs: Number(coldWallMs.toFixed(1)),
        loadMsSum: Number(coldLoadMs.toFixed(1)), meshMsSum: Number(coldMeshMs.toFixed(1)),
        residentChunks: coldView.stats.residentCount, meshedChunks: coldView.stats.meshedCount,
        totalFaces: coldView.stats.totalFaces, totalVertices: coldView.stats.totalVertices,
      },
      meshGenerationMs: meshDist,
      meshTimingMethod: 'meshChunkBlocks over pre-decoded resident+face-neighbor blocks (decode excluded, counter-verified); 8-chunk warmup',
      steadyStep: {
        steps: STEADY_STEPS, stepMs: stepDist, loadMs: dist(loadTimes), meshMs: dist(stepMeshTimes),
        residentMin: minResident, residentMax: maxResident,
        pauseFramePct: Number(pausePct.toFixed(3)), pauseThresholdMs: Number(pauseThreshold.toFixed(3)),
      },
      memory: {
        derivedBytesEstimate: derivedBytes,
        derivedMiB: Number((derivedBytes / 1048576).toFixed(3)),
        decodedCachedChunks: view.stats.decodedCached,
        meshArrayBytes: meshBytes(session),
        atlasBytes: session.atlas.pixels.length,
        heapUsedDeltaBytes: heapAfter - heapBefore,
        formula: 'decodedCached*4096*2 (Uint16 blocks) + mesh arrays (positions+normals+uvs+indices)*8B + quads*48B + atlas RGBA bytes; JS object overhead excluded',
      },
      classification: cls.classification,
      classificationReasons: cls.reasons,
      load: load.summary ? {
        measuredAvailability: load.summary.measuredAvailability,
        minMeasuredAvailability: load.summary.minMeasuredAvailability,
        meanExternalCpuRatio: load.summary.meanExternalCpuRatio,
        meanLoadAvgPerCore: load.summary.meanLoadAvgPerCore,
        minFreeMemoryMiB: load.summary.minFreeMemoryMiB,
        parallelTaskState: load.parallelTaskState,
        cpuCount: load.cpuCount,
        samples: load.samples.length,
      } : null,
      worldHash: session.worldHashNow(),
    };
  };

  for (const radius of [2, 4, 6]) {
    const priorAttempts = ((priorTiers[`radius${radius}`]?.['attempts'] ?? []) as Array<Record<string, unknown>>);
    const attempts: Array<Record<string, unknown>> = [...priorAttempts];
    const nextAttempt = attempts.length > 0 ? Math.max(...attempts.map((r) => r['attempt'] as number)) + 1 : 1;
    for (let a = 0; a < MAX_ATTEMPTS; a++) {
      const rec = await measureTier(radius, nextAttempt + a);
      attempts.push(rec);
      if (rec['classification'] === 'VALID') break;
    }
    const summary = attempts.find((r) => r['classification'] === 'VALID') ?? attempts[attempts.length - 1]!;
    memoryByTier[radius] = (summary['memory'] as Record<string, unknown>)['derivedBytesEstimate'] as number;
    const desired = (2 * radius + 1) ** 3;

    // Determinism at scale (functional, outside measured spans):
    // two fresh sessions, same cold+drift prefix -> same residency
    // + sampled meshes + worldHash.
    const twin = new VoxelSession(emberScene, { loadRadius: radius, ...TIER_BUDGETS });
    await settleUntil(twin, () => twin.voxelView().stats.meshedCount === desired, 60);
    for (let i = 0; i < 60; i++) {
      twin.setBotVelocity({ x: 0.35, y: 0, z: 0.12 });
      await twin.stepOnce();
    }
    const probe = new VoxelSession(emberScene, { loadRadius: radius, ...TIER_BUDGETS });
    await settleUntil(probe, () => probe.voxelView().stats.meshedCount === desired, 60);
    for (let i = 0; i < 60; i++) {
      probe.setBotVelocity({ x: 0.35, y: 0, z: 0.12 });
      await probe.stepOnce();
    }
    assert(JSON.stringify(twin.residentKeys) === JSON.stringify(probe.residentKeys),
      `VOX-14 r=${radius}: dual-run resident key sets identical after identical drift`);
    let twinHashBad = 0;
    const twinKeys = twin.residentKeys;
    for (let i = 0; i < twinKeys.length; i += Math.max(1, Math.floor(twinKeys.length / 20))) {
      const key = twinKeys[i]!;
      const a = twin.meshOf(key);
      const b = probe.meshOf(key);
      if ((a === null) !== (b === null) || (a && b && meshHash(a) !== meshHash(b))) twinHashBad++;
    }
    assert(twinHashBad === 0, `VOX-14 r=${radius}: dual-run sampled mesh hashes identical`);
    assert(twin.worldHashNow() === probe.worldHashNow(), `VOX-14 r=${radius}: dual-run worldHash identical`);

    tiers[`radius${radius}`] = {
      radius,
      desiredChunks: desired,
      budgets: { loadRadius: radius, ...TIER_BUDGETS },
      attempts,
      summaryAttempt: summary['attempt'],
      summaryRule: 'first VALID attempt, else last attempt (all attempts retained)',
      coldLoad: summary['coldLoad'],
      meshGenerationMs: summary['meshGenerationMs'],
      steadyStep: summary['steadyStep'],
      memory: summary['memory'],
      classification: summary['classification'],
      classificationReasons: summary['classificationReasons'],
      load: summary['load'],
      worldHash: summary['worldHash'],
    };
  }

  assert(memoryByTier[6]! > memoryByTier[4]! && memoryByTier[4]! > memoryByTier[2]!,
    `VOX-14: derived memory grows with radius (r2 ${(memoryByTier[2]! / 1048576).toFixed(2)}MiB < r4 ${(memoryByTier[4]! / 1048576).toFixed(2)}MiB < r6 ${(memoryByTier[6]! / 1048576).toFixed(2)}MiB)`);

  const baseline = {
    ...(priorBaseline ?? {}),
    kind: 'g6-voxel-streaming-baseline',
    evidenceClass: 'REAL-RUNTIME',
    generatedAt: priorBaseline?.['generatedAt'] ?? new Date().toISOString(),
    lastE2eRunAt: new Date().toISOString(),
    e2eRunAttemptsPerTier: MAX_ATTEMPTS,
    scene: 'Ember Isles sample (tools/build-g6-sample.mts), observer at PlayerStart, drift +x0.35/+z0.12 blocks/step',
    environment: {
      node: process.version, platform: process.platform, arch: process.arch,
      cpuCount: os.cpus().length, loadAvg: os.loadavg(),
      totalMemoryMiB: Math.round(os.totalmem() / 1048576),
      rendering: 'none (Node simulation only); GPU/real-device performance NOT VERIFIED — SwiftShader browser evidence is U5 (VOX-16)',
    },
    methodology: 'M26 load-contamination methodology: LoadMonitor measured spans per attempt + classifyRun (DEFAULT_LOAD_THRESHOLDS: availability>=0.70, worst span>=0.60, mean external<=0.40, free>=256MiB, pause frames<=0.5% where pause = stepMs > max(10*p50, 5ms)). Bounded attempts: up to 3 per tier, ALL retained; tier summary = first VALID attempt else last (labelled). Contaminated samples are retained, never dropped or mixed into pass claims; functional invariants assert on every attempt regardless of classification. Mesh distribution: meshChunkBlocks timed over pre-decoded resident+face-neighbor blocks (decode excluded, counter-verified) after 8-chunk warmup — session-representative inputs. Fixed step = VoxelSession.stepOnce (streaming + M0 batch + mesh slice) under recorded budgets (meshBudgetMsPerStep 60000 = full-cost steps), 1/60 fixed dt. Dual-run determinism is checked once per tier outside measured spans.',
    td007: 'Streaming baseline across radius tiers 2/4/6 (resident counts, mesh time distribution, frame avg/p95, memory) + VOX-05/06/07 data-integrity evidence; GPU NOT VERIFIED labelling explicit. TD-007 closure judgment is U6 (G6_PLAN §10) — see docs/G6_REPORT.md TD-007 section. Attempts are append-only across runs (U4 E2E, U6 reruns incl. budget-sliced profile, U6 E2E validation run); summaries = first VALID attempt else last.',
    tiers,
  };
  fs.mkdirSync('docs/evidence/g6', { recursive: true });
  fs.writeFileSync('docs/evidence/g6/perf-baseline.json', JSON.stringify(baseline, null, 2));
  console.log('  VOX-14: wrote docs/evidence/g6/perf-baseline.json');
  details['tiers'] = Object.fromEntries(Object.entries(tiers).map(([k, v]) => {
    const t = v as Record<string, unknown>;
    return [k, {
      classification: t['classification'],
      meshGenerationMs: t['meshGenerationMs'],
      steadyStepMs: (t['steadyStep'] as Record<string, unknown>)['stepMs'],
      derivedMiB: (t['memory'] as Record<string, unknown>)['derivedMiB'],
    }];
  }));
  details['baselineFile'] = 'docs/evidence/g6/perf-baseline.json';
  evidence['VOX-14'] = details;
});

// ---- VOX-15: competitive registration boundary ---------------------------------------------------

await section('VOX-15', '竞技 NOT VERIFIED 登记：清单 voxel 段+验证区显式登记（U6），样本/会话/包/指南无正向竞技宣称', async () => {
  const details: Record<string, unknown> = {};
  // Plan carries the explicit registration line.
  const plan = fs.readFileSync('docs/G6_PLAN.md', 'utf8');
  assert(plan.includes('VOX-15') && plan.includes('competitive NOT VERIFIED'),
    'VOX-15: G6_PLAN registers competitive NOT VERIFIED (VOX-15 line)');
  assert(plan.includes('GPU-NOT-VERIFIED') || plan.includes('GPU NOT VERIFIED') || plan.includes('SwiftShader/GPU-NOT-VERIFIED'),
    'VOX-15: G6_PLAN carries explicit SwiftShader/GPU NOT VERIFIED labelling (TD-007 §10)');

  // Samples: no competitive/multiplayer claims anywhere in scene payloads.
  for (const [name, scene] of [['ember', emberScene], ['frost', frostScene]] as const) {
    const json = JSON.stringify(scene);
    assert(!/competitive|multiplayer|ranked|联网竞技|竞技/i.test(json),
      `VOX-15 ${name}: sample scene carries no competitive/multiplayer claim`);
    const objectives = (scene.settings['voxelSample'] as { objectives: VoxelObjectiveDef[] }).objectives;
    assert(objectives.every((o) => o.kind === 'mine' || o.kind === 'place' || o.kind === 'reach'),
      `VOX-15 ${name}: objectives are single-player mine/place/reach only`);
  }
  // Session + package surfaces: no competitive API or claim.
  const session = new VoxelSession(emberScene);
  const view = session.voxelView();
  const viewKeys = [...Object.keys(view), ...Object.keys(view.stats), ...Object.keys(view.database)];
  assert(!viewKeys.some((k) => /competitive|multiplayer|ranked|network/i.test(k)),
    'VOX-15: session view model exposes no competitive/multiplayer field');
  const stateKeys = Object.keys(session.state());
  assert(!stateKeys.some((k) => /competitive|multiplayer|ranked/i.test(k)),
    'VOX-15: session state exposes no competitive field');
  const pkgSources = ['packages/voxel/src/objectives.ts', 'packages/voxel/src/view.ts', 'packages/voxel/src/save.ts', 'packages/voxel/src/bot.ts', 'packages/runtime/src/voxel-session.ts'];
  for (const file of pkgSources) {
    const src = fs.readFileSync(file, 'utf8');
    assert(!/competitive|multiplayer/i.test(src), `VOX-15: ${file} carries no competitive/multiplayer claim or API`);
  }
  // Manifest (U6 regeneration): explicit voxel section + verification
  // areas. Single-player/autoBot/editor/HUD register VERIFIED
  // (software path); competitive + GPU register NOT VERIFIED; the
  // regex guard proves no positive competitive claim exists anywhere
  // (strip literal NOT VERIFIED, then scan competitive|networked ...
  // VERIFIED — the G4/G5/G8 guard, unchanged).
  const manifest = JSON.parse(fs.readFileSync('docs/ai-authoring/capability-manifest.json', 'utf8')) as Record<string, unknown>;
  const manifestJson = JSON.stringify(manifest);
  const positiveClaims = manifestJson.replace(/NOT VERIFIED/g, '');
  const voxClaimMatches = [...positiveClaims.matchAll(/(competitive|networked)[^"]{0,80}VERIFIED/gi)];
  assert(voxClaimMatches.every((m) => /LAN|AC-T2[56]/.test(m[0])),
    `VOX-15: every competitive VERIFIED mention in the manifest is LAN/AC-T scoped (${voxClaimMatches.length} matches)`);
  const voxelSection = manifest['voxel'] as Record<string, unknown> | undefined;
  assert(voxelSection !== undefined, 'VOX-15: capability manifest carries an explicit voxel section (U6)');
  const voxelErrorCodes = (voxelSection?.['errorCodes'] as string[] | undefined) ?? [];
  assert(voxelErrorCodes.includes('VOX_SEED_MISMATCH') && voxelErrorCodes.includes('VOX_DUPLICATE_WORLD'),
    'VOX-15: voxel section registers the VOX_* error codes');
  assert(typeof voxelSection?.['streamingBaseline'] === 'string' && (voxelSection['streamingBaseline'] as string).includes('CONTAMINATED'),
    'VOX-15: voxel section records the streaming baseline with its CONTAMINATED labelling (TD-007 honesty)');
  const areas = ((manifest['verification'] as { areas?: Array<{ area: string; status: string }> } | undefined)?.areas) ?? [];
  const racingCompetitive = areas.find((a) => /racing/i.test(a.area) && /public/i.test(a.area) && /competitive/i.test(a.area));
  const rtsCompetitive = areas.find((a) => /rts/i.test(a.area) && /competitive|networked/i.test(a.area));
  assert(racingCompetitive?.status === 'NOT VERIFIED' && rtsCompetitive?.status === 'NOT VERIFIED',
    'VOX-15: racing public + rts competitive areas remain registered NOT VERIFIED');
  const voxelAreas = areas.filter((a) => /voxel/i.test(a.area));
  const voxelCompetitive = voxelAreas.find((a) => /competitive|networked/i.test(a.area));
  const voxelGpu = voxelAreas.find((a) => /GPU|real-device/i.test(a.area));
  const voxelVerified = voxelAreas.filter((a) => a.status === 'VERIFIED');
  assert(voxelAreas.length >= 6, `VOX-15: manifest registers ${voxelAreas.length} voxel verification areas (>= 6)`);
  assert(voxelCompetitive?.status === 'NOT VERIFIED',
    'VOX-15: voxel networked/competitive area registered NOT VERIFIED (pending G13)');
  assert(voxelGpu?.status === 'NOT VERIFIED',
    'VOX-15: voxel GPU/real-device area registered NOT VERIFIED');
  assert(voxelVerified.length >= 4 && voxelVerified.every((a) => !/competitive|networked|GPU|real-device/i.test(a.area)),
    `VOX-15: voxel VERIFIED areas are single-player/autoBot/editor/HUD only (${voxelVerified.length} areas)`);
  // Guide chapter 24 carries the same registration wording.
  const guide = fs.readFileSync('docs/ai-authoring/24-voxel-streaming.md', 'utf8');
  assert(guide.includes('NOT VERIFIED — networked/competitive') && guide.includes('G13'),
    'VOX-15: guide chapter 24 registers competitive NOT VERIFIED pending G13');
  const voxGuideMatches = [...positiveClaims.matchAll(/(competitive|networked)[^"]{0,80}VERIFIED/gi)];
  assert(voxGuideMatches.every((m) => /LAN|AC-T2[56]/.test(m[0])),
    'VOX-15: guide chapter 24 carries no positive competitive claim');
  details['manifestVoxelSection'] = 'present (U6)';
  details['manifestVoxelAreas'] = voxelAreas;
  details['registration'] = 'explicit (U6): manifest voxel section + 6 verification areas (single-player/autoBot/editor/HUD VERIFIED software path; competitive + GPU NOT VERIFIED); guide chapter 24 same wording; regex guard passes';
  notes.push('VOX-15 at U6: explicit manifest registration landed (voxel section + verification areas) and this section now asserts it directly, mirroring RTS-17/RACE-16. The competitive-claim regex guard is unchanged from U4.');
  evidence['VOX-15'] = details;
});

// ---- evidence -------------------------------------------------------------------------------------

fs.mkdirSync('docs/evidence/g6', { recursive: true });
fs.writeFileSync('docs/evidence/g6/e2e-g6-voxel.json', JSON.stringify({ failures, notes, evidence }, null, 2));
console.log(failures === 0 ? '\nALL G6 E2E CHECKS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
