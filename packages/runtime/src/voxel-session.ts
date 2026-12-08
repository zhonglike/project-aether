// G6 voxel streaming session (2.3.0 U2): the authoritative
// world lives in the session's in-process M0 executor (the
// scene's VoxelWorld anchor component), exactly like the RTS
// session. The session streams derived chunk data around an
// observer and writes every authoritative change through M0
// commands:
//
// - Streaming: planStreaming (radius + hysteresis, nearest-
//   first) drives loads/unloads each fixed step. Loads decode
//   chunks from authoritative state (edited record or seed
//   regeneration); unloads drop only derived data. Meshing
//   is sliced by meshBudgetMsPerStep; budget exhaustion
//   defers work and never destroys resident chunks or edits
//   (G6_PLAN §3/§6).
// - Edits: player mine/place intents travel as ONE
//   voxel.sessionStep batch per fixed step. The core
//   validates per item (rejections recorded, editId
//   exactly-once); the session precomputes the pure core
//   outcome locally to surface rejection records, then
//   verifies the committed worldHash equals the local
//   outcome hash — a mismatch is recorded as an internal
//   inconsistency, never silently accepted.
// - Derived caches (decoded chunks, meshes, atlas) are
//   disposable: eviction loses nothing authoritative, and
//   tampering with them cannot change worldHash (VOX-10).
//
// Snapshot/restore mirrors the RTS session: the snapshot
// carries the authoritative world (with worldHash) plus
// session state (step counters, observer, resident keys,
// input log, events, rejections) under a SHA-256 of the
// canonical payload. Restore verifies both hashes,
// deep-validates the rebuilt scene, and only then swaps the
// executor; resident chunks re-derive from seed + edited
// records, so a restored run continues with identical future
// worldHashes (verified by test/voxel-session.test.ts).
import {
  CommandExecutor, builtinRegistry, validateSceneData,
  canonicalStringify, sha256Hex,
  voxelAnchorOfScene, validateVoxelWorld, worldHash, getChunkBlocks,
  applyVoxelSessionStep, planStreaming, worldToChunk, chunkKey, parseChunkKey,
  meshStaleChunkKeys, voxelTerrainHeightAt, localIndex, CHUNK_SIZE,
  VOX_ERR, VoxelError,
  type SceneData, type VoxelWorld, type VoxelWorldDatabase, type VoxelSessionEdit,
  type ChunkCoord,
} from '@aether/engine-core';
import {
  buildVoxelAtlas, meshChunkBlocks,
  type VoxelAtlas, type ChunkMeshData,
} from './voxel-mesh.js';
import { EMPTY_INPUT, type InputFrame } from './input.js';
import { RtsSessionPersistence } from './rts-session.js';

export const VOXEL_FIXED_DT = 1 / 60;
/** Eye height above the observer feet position (blocks). */
export const VOXEL_EYE_HEIGHT = 1.62;
/** Target raycast reach (blocks). */
export const VOXEL_REACH = 8;

export const VOXEL_SESSION_ERR = {
  SNAPSHOT_TAMPERED: 'VOX_SNAPSHOT_TAMPERED',
  SNAPSHOT_INVALID: 'VOX_SNAPSHOT_INVALID',
  HASH_MISMATCH: 'VOX_HASH_MISMATCH',
} as const;

export interface VoxelSessionOptions {
  /** Chebyshev load radius in chunks (default 2). */
  loadRadius?: number;
  /** Extra keep-radius beyond loadRadius before unload (default 1). */
  hysteresis?: number;
  /** Resident (derived) chunk cap for the planner (default 512). */
  maxResidentChunks?: number;
  /** Max chunk loads started per step (default 16). */
  loadPerStep?: number;
  /** Meshing time slice per fixed step, ms (default 8). */
  meshBudgetMsPerStep?: number;
  /** Decoded-chunk LRU cap for non-resident entries (default 512). */
  maxDecodedChunks?: number;
  observerStart?: { x: number; y: number; z: number };
  yawStart?: number;
  pitchStart?: number;
  selectedBlock?: number;
  /** Injectable clock for budget tests (default performance.now). */
  now?: () => number;
}

export interface VoxelRejection {
  step: number;
  command: string;
  editId?: string;
  code: string;
  message: string;
}

export type VoxelSessionEventKind =
  | 'chunkLoaded' | 'chunkUnloaded' | 'chunkMeshed'
  | 'blockMined' | 'blockPlaced' | 'editRejected' | 'editDuplicate'
  | 'commandRejected' | 'snapshotRestored';

export interface VoxelSessionEvent {
  step: number;
  kind: VoxelSessionEventKind;
  chunkKey?: string;
  editId?: string;
  x?: number;
  y?: number;
  z?: number;
  block?: number;
  message?: string;
}

export interface VoxelIntent {
  editId: string;
  kind: 'mine' | 'place';
  x: number;
  y: number;
  z: number;
  block?: number;
}

export interface VoxelStepInput {
  held: string[];
  pressed: string[];
  lookYaw: number;
  lookPitch: number;
  intents: VoxelIntent[];
  /** Bot velocity consumed this step (blocks/step), for replay. */
  botVelocity: { x: number; y: number; z: number } | null;
  /** Observer state at step start (replay anchor). */
  observer: { x: number; y: number; z: number; yaw: number; pitch: number };
}

export interface VoxelInputLog {
  totalSteps: number;
  entries: VoxelStepInput[];
}

export interface VoxelStepStats {
  step: number;
  stepMs: number;
  loadMs: number;
  meshMs: number;
  loaded: number;
  unloaded: number;
  deferred: number;
  meshed: number;
  resident: number;
  appliedEdits: number;
  rejectedEdits: number;
}

export interface VoxelStepReport extends VoxelStepStats {
  worldHash: string;
  target: VoxelTarget | null;
}

export interface VoxelTarget {
  x: number;
  y: number;
  z: number;
  block: number;
  /** Face normal of the hit face (place cell = target + normal). */
  nx: number;
  ny: number;
  nz: number;
  distance: number;
}

export interface VoxelSnapshot {
  version: 1;
  entityId: string;
  world: VoxelWorld;
  worldHash: string;
  session: {
    step: number;
    callCount: number;
    cmdSeq: number;
    editSeq: number;
    observer: { x: number; y: number; z: number };
    yaw: number;
    pitch: number;
    selectedBlock: number;
    residentKeys: string[];
    inputLog: VoxelInputLog;
    events: VoxelSessionEvent[];
    rejections: VoxelRejection[];
    stepStats: VoxelStepStats[];
  };
  /** SHA-256 of the canonical payload (everything above). */
  hash: string;
}

export interface VoxelView {
  step: number;
  worldHash: string;
  observer: { x: number; y: number; z: number; chunk: ChunkCoord; yaw: number; pitch: number };
  target: VoxelTarget | null;
  selectedBlock: number;
  database: { seed: number; generatorVersion: number; blocks: Array<{ id: number; name: string; color: string }> };
  residentChunks: Array<{
    key: string; cx: number; cy: number; cz: number;
    hasMesh: boolean; meshStale: boolean; faces: number; vertices: number;
  }>;
  stats: {
    residentCount: number;
    meshedCount: number;
    totalFaces: number;
    totalVertices: number;
    editedChunks: number;
    decodedCached: number;
    meshMsMean: number;
    meshMsP95: number;
    meshMsMax: number;
    lastStep: VoxelStepStats | null;
  };
  rejections: VoxelRejection[];
  events: VoxelSessionEvent[];
}

export function isVoxelScene(scene: SceneData): boolean {
  try {
    const anchor = voxelAnchorOfScene(scene);
    return !!anchor && anchor.component.enabled !== false
      && !!anchor.component.world?.database;
  } catch {
    return false;
  }
}

interface ResidentChunk {
  key: string;
  coord: ChunkCoord;
  blocks: Uint16Array;
  mesh: ChunkMeshData | null;
  meshStale: boolean;
  meshVersion: number;
  loadedStep: number;
}

type SubmitOutcome = { ok: true } | { ok: false; code: string; message: string };

function chebyshev(a: ChunkCoord, b: ChunkCoord): number {
  return Math.max(Math.abs(a.cx - b.cx), Math.abs(a.cy - b.cy), Math.abs(a.cz - b.cz));
}

export class VoxelSession {
  private executor: CommandExecutor;
  private scene: SceneData;
  private db: VoxelWorldDatabase;
  readonly entityId: string;
  private atlasData: VoxelAtlas;
  get atlas(): VoxelAtlas { return this.atlasData; }
  private readonly loadRadius: number;
  private readonly hysteresis: number;
  private readonly maxResidentChunks: number;
  private readonly loadPerStep: number;
  private readonly meshBudgetMsPerStep: number;
  private readonly maxDecodedChunks: number;
  private readonly now: () => number;

  private cmdSeq = 0;
  private editSeq = 0;
  private callCount = 0;
  private step = 0;
  private observerPos: { x: number; y: number; z: number };
  private yaw: number;
  private pitch: number;
  private selectedBlockId: number;
  private pendingIntents: VoxelIntent[] = [];
  private botVelocity: { x: number; y: number; z: number } | null = null;
  private resident = new Map<string, ResidentChunk>();
  /** Derived decoded-chunk LRU (insertion order = recency). */
  private decodedCache = new Map<string, Uint16Array>();
  private inputEntries: VoxelStepInput[] = [];
  private eventCursor = 0;
  readonly events: VoxelSessionEvent[] = [];
  readonly rejections: VoxelRejection[] = [];
  readonly stepStats: VoxelStepStats[] = [];
  lastStepReport: VoxelStepReport | null = null;
  /** Wall time of the most recent stepOnce (perf probe). */
  lastStepMs = 0;

  constructor(scene: SceneData, options: VoxelSessionOptions = {}) {
    this.scene = structuredClone(scene);
    let anchor;
    try {
      anchor = voxelAnchorOfScene(this.scene);
    } catch (err) {
      // Preserve the named VOX_* code (e.g. VOX_DUPLICATE_WORLD): every
      // other constructor refusal carries its code as a message prefix,
      // and callers/tests match on it. Rethrowing message-only would
      // silently drop the named-rejection contract.
      if (err instanceof VoxelError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
    if (!anchor || !anchor.component.world?.database) {
      throw new Error(`${VOX_ERR.NOT_INITIALIZED}: VoxelSession requires a scene with a VoxelWorld component carrying a world database (run voxel.setWorld first)`);
    }
    const issues = validateVoxelWorld(anchor.component.world);
    if (issues.length > 0) {
      throw new Error(`${issues[0]!.code}: VoxelSession refuses an invalid voxel world: ${issues.map((i) => i.message).join('; ')}`);
    }
    this.entityId = anchor.entityId;
    this.db = structuredClone(anchor.component.world.database);
    this.atlasData = buildVoxelAtlas(this.db);

    const settings = (this.scene.settings?.['voxel'] ?? {}) as Record<string, unknown>;
    const pick = <T>(opt: T | undefined, key: string, fallback: T): T => {
      if (opt !== undefined) return opt;
      const v = settings[key];
      return (typeof v === typeof fallback ? v : fallback) as T;
    };
    this.loadRadius = pick(options.loadRadius, 'loadRadius', 2);
    this.hysteresis = pick(options.hysteresis, 'hysteresis', 1);
    this.maxResidentChunks = pick(options.maxResidentChunks, 'maxResidentChunks', 512);
    this.loadPerStep = pick(options.loadPerStep, 'loadPerStep', 16);
    this.meshBudgetMsPerStep = pick(options.meshBudgetMsPerStep, 'meshBudgetMsPerStep', 8);
    this.maxDecodedChunks = pick(options.maxDecodedChunks, 'maxDecodedChunks', 512);
    this.now = options.now ?? (() => performance.now());

    const startEntity = Object.values(this.scene.entities).find((e) => e.components['PlayerStart']);
    const startPos = startEntity?.components['Transform']?.['position'] as { x?: number; y?: number; z?: number } | undefined;
    this.observerPos = options.observerStart ?? (startPos
      ? { x: startPos.x ?? 0.5, y: startPos.y ?? voxelTerrainHeightAt(this.db, 0, 0) + 1, z: startPos.z ?? 0.5 }
      : { x: 0.5, y: voxelTerrainHeightAt(this.db, 0, 0) + 1, z: 0.5 });
    this.yaw = options.yawStart ?? 0;
    this.pitch = options.pitchStart ?? 0;
    const firstSolid = [...this.db.blocks].sort((a, b) => a.id - b.id).find((b) => b.id !== 0 && b.solid)?.id ?? 1;
    this.selectedBlockId = options.selectedBlock ?? pick(undefined, 'selectedBlock', firstSolid);

    const execScene = structuredClone(this.scene);
    this.executor = new CommandExecutor({
      initialScene: execScene, registry: builtinRegistry(), persistence: new RtsSessionPersistence(execScene),
      initialGrants: { player: ['scene.edit'] },
    });
  }

  // ---- accessors --------------------------------------------------------------

  private execState(): SceneData { return this.executor.getState(); }

  private worldCacheRevision = -1;
  private worldCache: VoxelWorld | null = null;

  /** Authoritative world (read-only for callers; revision-cached). */
  world(): VoxelWorld {
    const revision = this.executor.currentRevision;
    if (revision !== this.worldCacheRevision) {
      const anchor = voxelAnchorOfScene(this.execState());
      this.worldCache = anchor?.component.world ?? null;
      this.worldCacheRevision = revision;
    }
    if (!this.worldCache) throw new Error(`${VOX_ERR.NOT_INITIALIZED}: session executor lost its VoxelWorld world`);
    return this.worldCache;
  }

  get database(): VoxelWorldDatabase { return this.db; }
  get stepCount(): number { return this.step; }
  get calls(): number { return this.callCount; }
  get revision(): number { return this.executor.currentRevision; }
  get observer(): { x: number; y: number; z: number } { return { ...this.observerPos }; }
  get eyePosition(): { x: number; y: number; z: number } {
    return { x: this.observerPos.x, y: this.observerPos.y + VOXEL_EYE_HEIGHT, z: this.observerPos.z };
  }
  get lookYaw(): number { return this.yaw; }
  get lookPitch(): number { return this.pitch; }
  get selectedBlock(): number { return this.selectedBlockId; }
  get inputLog(): VoxelInputLog {
    return { totalSteps: this.step, entries: structuredClone(this.inputEntries) };
  }
  get residentKeys(): string[] { return [...this.resident.keys()].sort(); }

  worldHashNow(): string { return worldHash(this.world()); }

  drainEvents(): VoxelSessionEvent[] {
    const out = this.events.slice(this.eventCursor);
    this.eventCursor = this.events.length;
    return out;
  }

  setSelectedBlock(blockId: number): void { this.selectedBlockId = blockId; }

  /** Teleport the observer (session state, not authoritative). */
  setObserver(pos: { x: number; y: number; z: number }, yaw?: number, pitch?: number): void {
    this.observerPos = { ...pos };
    if (yaw !== undefined) this.yaw = yaw;
    if (pitch !== undefined) this.pitch = Math.max(-1.5, Math.min(1.5, pitch));
  }

  /** Face a world point from the eye (bot steering helper). */
  setLookToward(x: number, y: number, z: number): void {
    const eye = this.eyePosition;
    const dx = x - eye.x, dy = y - eye.y, dz = z - eye.z;
    const horizontal = Math.hypot(dx, dz);
    this.yaw = Math.atan2(-dx, -dz);
    this.pitch = Math.max(-1.5, Math.min(1.5, Math.atan2(dy, horizontal)));
  }

  /** Queue a bot velocity (blocks/step) consumed by the next stepOnce. */
  setBotVelocity(v: { x: number; y: number; z: number } | null): void {
    this.botVelocity = v ? { ...v } : null;
  }

  // ---- derived block access -----------------------------------------------------

  private decodeChunkAt(coord: ChunkCoord): Uint16Array {
    const key = chunkKey(coord);
    const cached = this.decodedCache.get(key);
    if (cached) {
      this.decodedCache.delete(key);
      this.decodedCache.set(key, cached);
      return cached;
    }
    const r = getChunkBlocks(this.world(), coord.cx, coord.cy, coord.cz);
    if (!r.ok) throw new VoxelError(r.code, `chunk ${key} failed to decode: ${r.message}`);
    this.decodedCache.set(key, r.value);
    this.evictDecodedCache();
    return r.value;
  }

  private evictDecodedCache(): void {
    if (this.decodedCache.size <= this.maxDecodedChunks) return;
    for (const key of [...this.decodedCache.keys()]) {
      if (this.decodedCache.size <= this.maxDecodedChunks) break;
      if (this.resident.has(key)) continue; // resident blocks are exempt from the derived cap
      this.decodedCache.delete(key);
    }
  }

  /** Derived block read (cache -> authoritative decode). Never authoritative. */
  blockAt(x: number, y: number, z: number): number {
    const c = worldToChunk(x, y, z);
    const blocks = this.decodeChunkAt(c);
    return blocks[localIndex(x - c.cx * CHUNK_SIZE, y - c.cy * CHUNK_SIZE, z - c.cz * CHUNK_SIZE)]!;
  }

  /** Current mesh of a resident chunk (derived; null when unmeshed/unloaded). */
  meshOf(key: string): ChunkMeshData | null {
    return this.resident.get(key)?.mesh ?? null;
  }

  isResident(key: string): boolean { return this.resident.has(key); }

  /** True when a ray should stop on this block (solid or opaque). */
  private isRaycastHit(block: number): boolean {
    if (block === 0) return false;
    const def = this.db.blocks.find((b) => b.id === block);
    // Non-solid transparent blocks (water) are pass-through:
    // the ray targets the first solid/opaque block behind them.
    return !(def && !def.solid && def.transparent === true);
  }

  /**
   * Deterministic voxel raycast (Amanatides-Woo DDA) from an
   * arbitrary origin along a direction: the first solid/opaque
   * block within maxDist, with the hit face normal. Ties
   * resolve X, then Y, then Z — same inputs, same hit, in any
   * runtime. Returns null when nothing is hit within maxDist.
   */
  raycastFrom(
    origin: { x: number; y: number; z: number },
    dir: { x: number; y: number; z: number },
    maxDist: number = VOXEL_REACH,
  ): VoxelTarget | null {
    const len = Math.hypot(dir.x, dir.y, dir.z);
    if (!(len > 0) || !(maxDist > 0)) return null;
    const d = { x: dir.x / len, y: dir.y / len, z: dir.z / len };
    let x = Math.floor(origin.x), y = Math.floor(origin.y), z = Math.floor(origin.z);
    const stepX = d.x > 0 ? 1 : -1, stepY = d.y > 0 ? 1 : -1, stepZ = d.z > 0 ? 1 : -1;
    const tDeltaX = d.x !== 0 ? Math.abs(1 / d.x) : Infinity;
    const tDeltaY = d.y !== 0 ? Math.abs(1 / d.y) : Infinity;
    const tDeltaZ = d.z !== 0 ? Math.abs(1 / d.z) : Infinity;
    let tMaxX = d.x !== 0 ? (d.x > 0 ? (x + 1 - origin.x) : (origin.x - x)) * tDeltaX : Infinity;
    let tMaxY = d.y !== 0 ? (d.y > 0 ? (y + 1 - origin.y) : (origin.y - y)) * tDeltaY : Infinity;
    let tMaxZ = d.z !== 0 ? (d.z > 0 ? (z + 1 - origin.z) : (origin.z - z)) * tDeltaZ : Infinity;
    let nx = 0, ny = 0, nz = 0, t = 0;
    for (let i = 0; i < 256; i++) {
      if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
        x += stepX; t = tMaxX; tMaxX += tDeltaX; nx = -stepX; ny = 0; nz = 0;
      } else if (tMaxY <= tMaxZ) {
        y += stepY; t = tMaxY; tMaxY += tDeltaY; nx = 0; ny = -stepY; nz = 0;
      } else {
        z += stepZ; t = tMaxZ; tMaxZ += tDeltaZ; nx = 0; ny = 0; nz = -stepZ;
      }
      if (t > maxDist) return null;
      const block = this.blockAt(x, y, z);
      if (this.isRaycastHit(block)) return { x, y, z, block, nx, ny, nz, distance: t };
    }
    return null;
  }

  /** Voxel raycast from the eye along the look direction. */
  targetBlock(): VoxelTarget | null {
    const cp = Math.cos(this.pitch);
    const dir = { x: -Math.sin(this.yaw) * cp, y: Math.sin(this.pitch), z: -Math.cos(this.yaw) * cp };
    return this.raycastFrom(this.eyePosition, dir, VOXEL_REACH);
  }

  // ---- intents ------------------------------------------------------------------

  private mintEditId(): string { return `vox-${++this.editSeq}`; }

  queueMine(x: number, y: number, z: number): string {
    const editId = this.mintEditId();
    this.pendingIntents.push({ editId, kind: 'mine', x, y, z });
    return editId;
  }

  queuePlace(x: number, y: number, z: number, block: number): string {
    const editId = this.mintEditId();
    this.pendingIntents.push({ editId, kind: 'place', x, y, z, block });
    return editId;
  }

  /** Queue mining the currently targeted block (no-op without a target). */
  queueMineTarget(): string | null {
    const t = this.targetBlock();
    return t ? this.queueMine(t.x, t.y, t.z) : null;
  }

  /** Queue placing the selected (or given) block against the targeted face. */
  queuePlaceTarget(block: number = this.selectedBlockId): string | null {
    const t = this.targetBlock();
    return t ? this.queuePlace(t.x + t.nx, t.y + t.ny, t.z + t.nz, block) : null;
  }

  // ---- M0 submission --------------------------------------------------------------

  private async submitVoxel(type: string, params: Record<string, unknown>): Promise<SubmitOutcome> {
    const r = await this.executor.submit({
      commandId: `vox-${++this.cmdSeq}`,
      actor: 'player',
      baseRevision: this.executor.currentRevision,
      type,
      params: { entityId: this.entityId, ...params },
    });
    if (r.status === 'rejected') {
      const m = /^([A-Z][A-Z0-9_]+):/.exec(r.message);
      return { ok: false, code: m?.[1] ?? r.code, message: r.message };
    }
    return { ok: true };
  }

  private recordRejection(command: string, code: string, message: string, editId?: string): void {
    this.rejections.push({ step: this.step, command, ...(editId ? { editId } : {}), code, message });
    this.events.push({ step: this.step, kind: 'commandRejected', ...(editId ? { editId } : {}), message });
  }

  // ---- fixed step -----------------------------------------------------------------

  /**
   * One fixed step (1/60): look/move the observer, run the
   * streaming plan (loads/unloads sliced by budget), submit
   * queued mine/place intents as one voxel.sessionStep batch,
   * then spend the mesh budget remeshing stale chunks
   * nearest-first. Returns the step report (timings, counts,
   * worldHash, target).
   */
  async stepOnce(input: InputFrame = EMPTY_INPUT): Promise<VoxelStepReport> {
    const t0 = this.now();
    this.callCount++;
    this.step++;
    const intents = this.pendingIntents;
    this.pendingIntents = [];
    const botVelocity = this.botVelocity;
    this.botVelocity = null;
    this.inputEntries.push({
      held: [...input.held], pressed: [...input.pressed],
      lookYaw: input.lookYaw, lookPitch: input.lookPitch,
      intents: structuredClone(intents),
      botVelocity: botVelocity ? { ...botVelocity } : null,
      observer: { ...this.observerPos, yaw: this.yaw, pitch: this.pitch },
    });

    // Look + movement (fly controls; mirrors PlayerController conventions).
    this.yaw -= input.lookYaw;
    this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + input.lookPitch));
    const speed = (input.held.has('sprint') ? 14 : 7) * VOXEL_FIXED_DT;
    const cp = Math.cos(this.pitch);
    const fwd = { x: -Math.sin(this.yaw) * cp, y: Math.sin(this.pitch), z: -Math.cos(this.yaw) * cp };
    const right = { x: Math.cos(this.yaw), z: -Math.sin(this.yaw) };
    const move = { x: 0, y: 0, z: 0 };
    if (input.held.has('moveForward')) { move.x += fwd.x; move.y += fwd.y; move.z += fwd.z; }
    if (input.held.has('moveBack')) { move.x -= fwd.x; move.y -= fwd.y; move.z -= fwd.z; }
    if (input.held.has('moveRight')) { move.x += right.x; move.z += right.z; }
    if (input.held.has('moveLeft')) { move.x -= right.x; move.z -= right.z; }
    if (input.held.has('jump')) move.y += 1;
    const moveLen = Math.hypot(move.x, move.y, move.z);
    if (moveLen > 0) {
      this.observerPos.x += (move.x / moveLen) * speed;
      this.observerPos.y += (move.y / moveLen) * speed;
      this.observerPos.z += (move.z / moveLen) * speed;
    }
    if (botVelocity) {
      this.observerPos.x += botVelocity.x;
      this.observerPos.y += botVelocity.y;
      this.observerPos.z += botVelocity.z;
    }

    // Input-triggered intents (target reflects the post-move view).
    if (input.pressed.has('interact')) {
      const t = this.targetBlock();
      if (t) intents.push({ editId: this.mintEditId(), kind: 'mine', x: t.x, y: t.y, z: t.z });
    }
    if (input.pressed.has('cameraToggle')) {
      const t = this.targetBlock();
      if (t) intents.push({ editId: this.mintEditId(), kind: 'place', x: t.x + t.nx, y: t.y + t.ny, z: t.z + t.nz, block: this.selectedBlockId });
    }

    // Streaming plan.
    const loadStart = this.now();
    const observerChunk = worldToChunk(
      Math.floor(this.observerPos.x), Math.floor(this.observerPos.y), Math.floor(this.observerPos.z),
    );
    const plan = planStreaming(observerChunk, this.loadRadius, this.hysteresis,
      [...this.resident.keys()], { maxResidentChunks: this.maxResidentChunks, loadPerStep: this.loadPerStep });
    for (const key of plan.toUnload) {
      this.resident.delete(key);
      this.events.push({ step: this.step, kind: 'chunkUnloaded', chunkKey: key });
    }
    for (const key of plan.toLoad) {
      const coord = parseChunkKey(key)!;
      const blocks = this.decodeChunkAt(coord);
      this.resident.set(key, {
        key, coord, blocks, mesh: null, meshStale: true, meshVersion: 0, loadedStep: this.step,
      });
      this.events.push({ step: this.step, kind: 'chunkLoaded', chunkKey: key });
    }
    const loadMs = this.now() - loadStart;

    // Intent batch through M0.
    let appliedEdits = 0;
    let rejectedEdits = 0;
    if (intents.length > 0) {
      const edits: VoxelSessionEdit[] = intents.map((i) => ({
        editId: i.editId, kind: i.kind, x: i.x, y: i.y, z: i.z,
        ...(i.block !== undefined ? { block: i.block } : {}),
      }));
      // Pre-edit block per intent (for blockMined events, which
      // carry the mined block id for objective counting). The
      // shadow map resolves same-cell sequences inside one
      // batch in submission order, mirroring the core.
      const preBlockByEditId = new Map<string, number>();
      const shadow = new Map<string, number>();
      for (const intent of intents) {
        const key = `${intent.x},${intent.y},${intent.z}`;
        const pre = shadow.get(key) ?? this.blockAt(intent.x, intent.y, intent.z);
        preBlockByEditId.set(intent.editId, pre);
        shadow.set(key, intent.kind === 'mine' ? 0 : (intent.block ?? pre));
      }
      const local = applyVoxelSessionStep(this.world(), { step: this.step, edits });
      if (!local.ok) {
        this.recordRejection('voxel.sessionStep', local.code, local.message);
        rejectedEdits = intents.length;
      } else {
        const outcome = await this.submitVoxel('voxel.sessionStep', { step: this.step, edits });
        if (!outcome.ok) {
          this.recordRejection('voxel.sessionStep', outcome.code, outcome.message);
          rejectedEdits = intents.length;
        } else {
          const committedHash = this.worldHashNow();
          const expectedHash = worldHash(local.value.world);
          if (committedHash !== expectedHash) {
            this.recordRejection('voxel.sessionStep', VOXEL_SESSION_ERR.HASH_MISMATCH,
              `committed worldHash ${committedHash} != local core outcome ${expectedHash}`);
          }
          const byId = new Map(intents.map((i) => [i.editId, i]));
          for (const editId of local.value.applied) {
            const intent = byId.get(editId)!;
            appliedEdits++;
            // Mined events carry the block that was mined;
            // placed events carry the block placed.
            const eventBlock = intent.kind === 'mine'
              ? preBlockByEditId.get(editId)
              : intent.block;
            this.events.push({
              step: this.step,
              kind: intent.kind === 'mine' ? 'blockMined' : 'blockPlaced',
              editId, x: intent.x, y: intent.y, z: intent.z,
              ...(eventBlock !== undefined ? { block: eventBlock } : {}),
            });
            for (const key of meshStaleChunkKeys(intent.x, intent.y, intent.z)) {
              const entry = this.resident.get(key);
              if (entry) entry.meshStale = true;
            }
          }
          for (const editId of local.value.duplicates) {
            this.events.push({ step: this.step, kind: 'editDuplicate', editId });
          }
          for (const rej of local.value.rejections) {
            rejectedEdits++;
            this.rejections.push({
              step: this.step, command: 'voxel.sessionStep', editId: rej.editId, code: rej.code, message: rej.message,
            });
            this.events.push({ step: this.step, kind: 'editRejected', editId: rej.editId, message: `${rej.code}: ${rej.message}` });
          }
          // Refresh derived blocks for touched chunks from the new world.
          for (const record of local.value.records) {
            const key = chunkKey(record.cx, record.cy, record.cz);
            this.decodedCache.delete(key);
            const entry = this.resident.get(key);
            if (entry) entry.blocks = this.decodeChunkAt(entry.coord);
          }
        }
      }
    }

    // Mesh slice (nearest-first, budget-bounded; exhaustion defers).
    const meshStart = this.now();
    const stale = [...this.resident.values()]
      .filter((e) => e.meshStale)
      .sort((a, b) => chebyshev(observerChunk, a.coord) - chebyshev(observerChunk, b.coord)
        || (a.key < b.key ? -1 : 1));
    let meshed = 0;
    for (const entry of stale) {
      if (this.now() - meshStart >= this.meshBudgetMsPerStep) break;
      entry.mesh = meshChunkBlocks(entry.blocks, entry.coord.cx, entry.coord.cy, entry.coord.cz,
        (x, y, z) => this.blockAt(x, y, z), this.db, this.atlas);
      entry.meshStale = false;
      entry.meshVersion++;
      meshed++;
      this.events.push({ step: this.step, kind: 'chunkMeshed', chunkKey: entry.key });
    }
    const meshMs = this.now() - meshStart;

    const stats: VoxelStepStats = {
      step: this.step,
      stepMs: this.now() - t0,
      loadMs, meshMs,
      loaded: plan.toLoad.length,
      unloaded: plan.toUnload.length,
      deferred: plan.deferred.length,
      meshed,
      resident: this.resident.size,
      appliedEdits, rejectedEdits,
    };
    this.stepStats.push(stats);
    this.lastStepMs = stats.stepMs;
    const report: VoxelStepReport = { ...stats, worldHash: this.worldHashNow(), target: this.targetBlock() };
    this.lastStepReport = report;
    return report;
  }

  // ---- snapshot / restore / replay --------------------------------------------------

  snapshot(): VoxelSnapshot {
    const world = structuredClone(this.world());
    const payload = {
      version: 1 as const,
      entityId: this.entityId,
      world,
      worldHash: worldHash(world),
      session: {
        step: this.step,
        callCount: this.callCount,
        cmdSeq: this.cmdSeq,
        editSeq: this.editSeq,
        observer: { ...this.observerPos },
        yaw: this.yaw,
        pitch: this.pitch,
        selectedBlock: this.selectedBlockId,
        residentKeys: this.residentKeys,
        inputLog: this.inputLog,
        events: structuredClone(this.events),
        rejections: structuredClone(this.rejections),
        stepStats: structuredClone(this.stepStats),
      },
    };
    return { ...payload, hash: sha256Hex(canonicalStringify(payload)) };
  }

  /**
   * Restore a snapshot through the authoritative path: verify
   * the payload hash + worldHash, deep-validate the world and
   * the rebuilt scene, then swap the executor and re-derive
   * resident chunks. All-or-nothing: any refusal leaves the
   * live session untouched. Returns null on success.
   */
  restore(snap: VoxelSnapshot): string | null {
    if (!snap || typeof snap !== 'object' || snap.version !== 1 ||
        typeof snap.hash !== 'string' || typeof snap.worldHash !== 'string' ||
        !snap.world || !snap.session) {
      return `restore refused: ${VOXEL_SESSION_ERR.SNAPSHOT_INVALID}: snapshot shape is not a v1 voxel snapshot`;
    }
    const { hash, ...payload } = snap;
    if (sha256Hex(canonicalStringify(payload)) !== hash) {
      return `restore refused: ${VOXEL_SESSION_ERR.SNAPSHOT_TAMPERED}: snapshot payload hash mismatch (edited after capture)`;
    }
    if (!snap.world.database || worldHash(snap.world) !== snap.worldHash) {
      return `restore refused: ${VOXEL_SESSION_ERR.SNAPSHOT_TAMPERED}: worldHash does not match the snapshot world`;
    }
    if (snap.entityId !== this.entityId) {
      return `restore refused: ${VOXEL_SESSION_ERR.SNAPSHOT_INVALID}: snapshot anchor '${snap.entityId}' is not this session's anchor '${this.entityId}'`;
    }
    const issues = validateVoxelWorld(snap.world);
    if (issues.length > 0) {
      return `restore refused: ${VOXEL_SESSION_ERR.SNAPSHOT_INVALID}: ${issues[0]!.code}: ${issues[0]!.message}`;
    }
    const next = structuredClone(this.execState());
    const entity = next.entities[this.entityId];
    if (!entity) {
      return `restore refused: ${VOXEL_SESSION_ERR.SNAPSHOT_INVALID}: anchor entity '${this.entityId}' missing from scene`;
    }
    entity.components['VoxelWorld'] = {
      ...(entity.components['VoxelWorld'] ?? {}),
      world: structuredClone(snap.world),
      enabled: true,
    };
    try {
      validateSceneData(next);
    } catch (err) {
      return `restore refused: ${VOXEL_SESSION_ERR.SNAPSHOT_INVALID}: ${(err as Error).message}`;
    }
    this.executor = new CommandExecutor({
      initialScene: next, registry: builtinRegistry(), persistence: new RtsSessionPersistence(next),
      initialGrants: { player: ['scene.edit'] },
    });
    this.worldCacheRevision = -1;
    this.worldCache = null;
    this.db = structuredClone(snap.world.database);
    this.atlasData = buildVoxelAtlas(this.db);
    this.step = snap.session.step;
    this.callCount = snap.session.callCount;
    this.cmdSeq = snap.session.cmdSeq;
    this.editSeq = snap.session.editSeq;
    this.observerPos = { ...snap.session.observer };
    this.yaw = snap.session.yaw;
    this.pitch = snap.session.pitch;
    this.selectedBlockId = snap.session.selectedBlock;
    this.pendingIntents = [];
    this.botVelocity = null;
    this.decodedCache.clear();
    this.resident.clear();
    for (const key of snap.session.residentKeys) {
      const coord = parseChunkKey(key);
      if (!coord) continue;
      this.resident.set(key, {
        key, coord, blocks: this.decodeChunkAt(coord),
        mesh: null, meshStale: true, meshVersion: 0, loadedStep: this.step,
      });
    }
    this.inputEntries = structuredClone(snap.session.inputLog.entries);
    this.events.length = 0;
    this.events.push(...structuredClone(snap.session.events));
    this.rejections.length = 0;
    this.rejections.push(...structuredClone(snap.session.rejections));
    this.stepStats.length = 0;
    this.stepStats.push(...structuredClone(snap.session.stepStats));
    this.eventCursor = this.events.length;
    this.lastStepReport = null;
    this.events.push({ step: this.step, kind: 'snapshotRestored' });
    return null;
  }

  /**
   * Replay a recorded input log on a fresh session built from
   * the same initial scene. Returns the terminal worldHash.
   */
  static async replay(
    scene: SceneData, inputLog: VoxelInputLog, options: VoxelSessionOptions = {},
  ): Promise<{ worldHash: string; session: VoxelSession }> {
    const session = new VoxelSession(scene, options);
    for (const entry of inputLog.entries) {
      session.setObserver(
        { x: entry.observer.x, y: entry.observer.y, z: entry.observer.z },
        entry.observer.yaw, entry.observer.pitch,
      );
      for (const intent of entry.intents) {
        session.pendingIntents.push(structuredClone(intent));
        const n = /^vox-(\d+)$/.exec(intent.editId);
        if (n && Number(n[1]) > session.editSeq) session.editSeq = Number(n[1]);
      }
      session.setBotVelocity(entry.botVelocity);
      await session.stepOnce({
        held: new Set(entry.held as never[]), pressed: new Set(entry.pressed as never[]),
        lookYaw: entry.lookYaw, lookPitch: entry.lookPitch,
      });
    }
    return { worldHash: session.worldHashNow(), session };
  }

  // ---- view model ---------------------------------------------------------------------

  /** Read-only view model (fresh objects; safe to retain). */
  voxelView(): VoxelView {
    const world = this.world();
    const residentChunks = [...this.resident.values()]
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .map((e) => ({
        key: e.key, cx: e.coord.cx, cy: e.coord.cy, cz: e.coord.cz,
        hasMesh: e.mesh !== null, meshStale: e.meshStale,
        faces: e.mesh?.stats.quads ?? 0, vertices: e.mesh?.stats.vertices ?? 0,
      }));
    const meshTimes = this.stepStats.map((s) => s.meshMs).sort((a, b) => a - b);
    const meshMsMean = meshTimes.length ? meshTimes.reduce((a, b) => a + b, 0) / meshTimes.length : 0;
    const meshMsP95 = meshTimes.length ? meshTimes[Math.min(meshTimes.length - 1, Math.floor(meshTimes.length * 0.95))]! : 0;
    return {
      step: this.step,
      worldHash: worldHash(world),
      observer: {
        ...this.observerPos,
        chunk: worldToChunk(Math.floor(this.observerPos.x), Math.floor(this.observerPos.y), Math.floor(this.observerPos.z)),
        yaw: this.yaw, pitch: this.pitch,
      },
      target: this.targetBlock(),
      selectedBlock: this.selectedBlockId,
      database: {
        seed: this.db.seed, generatorVersion: this.db.generatorVersion,
        blocks: [...this.db.blocks].sort((a, b) => a.id - b.id)
          .map((b) => ({ id: b.id, name: b.name, color: b.color })),
      },
      residentChunks,
      stats: {
        residentCount: this.resident.size,
        meshedCount: residentChunks.filter((c) => c.hasMesh && !c.meshStale).length,
        totalFaces: residentChunks.reduce((a, c) => a + c.faces, 0),
        totalVertices: residentChunks.reduce((a, c) => a + c.vertices, 0),
        editedChunks: Object.keys(world.chunks).length,
        decodedCached: this.decodedCache.size,
        meshMsMean, meshMsP95,
        meshMsMax: meshTimes.length ? meshTimes[meshTimes.length - 1]! : 0,
        lastStep: this.stepStats.length ? { ...this.stepStats[this.stepStats.length - 1]! } : null,
      },
      rejections: structuredClone(this.rejections.slice(-50)),
      events: structuredClone(this.events.slice(-50)),
    };
  }

  state(): {
    worldHash: string;
    step: number;
    calls: number;
    observer: { x: number; y: number; z: number };
    residentCount: number;
    meshedCount: number;
    editedChunks: number;
    lastStepMs: number;
    revision: number;
    inputLogLength: number;
    rejections: VoxelRejection[];
    events: VoxelSessionEvent[];
  } {
    const view = this.voxelView();
    return {
      worldHash: view.worldHash,
      step: this.step,
      calls: this.callCount,
      observer: { ...this.observerPos },
      residentCount: view.stats.residentCount,
      meshedCount: view.stats.meshedCount,
      editedChunks: view.stats.editedChunks,
      lastStepMs: this.lastStepMs,
      revision: this.revision,
      inputLogLength: this.inputEntries.length,
      rejections: [...this.rejections],
      events: [...this.events],
    };
  }

  // ---- render sync ----------------------------------------------------------------------
  //
  // Writes chunk mesh entities into the runtime's render-scene
  // copy (the authoritative state is never touched): one
  // `__voxel-chunk-<cx>_<cy>_<cz>` entity per meshed resident
  // chunk carrying a VoxelChunkMesh component (geometry arrays
  // + version; the renderer's VoxelRenderer uploads them),
  // removed when the chunk unloads. The procedural atlas rides
  // in settings.voxelAtlas (rewritten only when its hash
  // changes). Camera follows the observer eye; a player marker
  // and a target highlight box are render-only.

  syncRenderScene(renderScene: SceneData, cameraEntityId: string): void {
    const settings = renderScene.settings as Record<string, unknown>;
    const materials = (settings['materials'] ??= {}) as Record<string, Record<string, unknown>>;
    const ensureMat = (name: string, baseColor: string, opacity = 1, emissive = '#000000', emissiveIntensity = 0): void => {
      if (!materials[name]) {
        materials[name] = { name, baseColor, emissive, emissiveIntensity, metalness: 0.1, roughness: 0.6, opacity };
      }
    };
    ensureMat('__voxelPlayer', '#2e5f8a');
    ensureMat('__voxelTarget', '#ffd34d', 0.35, '#8a6a00', 0.8);

    const prevAtlas = settings['voxelAtlas'] as { hash?: string } | undefined;
    if (prevAtlas?.hash !== this.atlas.hash) {
      settings['voxelAtlas'] = {
        width: this.atlas.width, height: this.atlas.height, tileSize: this.atlas.tileSize,
        hash: this.atlas.hash, pixels: Array.from(this.atlas.pixels), tiles: this.atlas.tiles,
      };
    }

    const live = new Set<string>();
    for (const entry of this.resident.values()) {
      if (!entry.mesh) continue;
      const id = `__voxel-chunk-${entry.coord.cx}_${entry.coord.cy}_${entry.coord.cz}`;
      live.add(id);
      let e = renderScene.entities[id];
      if (!e) {
        e = { id, name: `Voxel Chunk ${entry.key}`, parentId: null, tags: [], components: {} };
        renderScene.entities[id] = e;
      }
      e.visible = true;
      e.components['Transform'] = {
        position: { x: entry.coord.cx * CHUNK_SIZE, y: entry.coord.cy * CHUNK_SIZE, z: entry.coord.cz * CHUNK_SIZE },
        rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
      };
      const prev = e.components['VoxelChunkMesh'] as { version?: number } | undefined;
      if (prev?.version !== entry.meshVersion) {
        e.components['VoxelChunkMesh'] = {
          key: entry.key, cx: entry.coord.cx, cy: entry.coord.cy, cz: entry.coord.cz,
          version: entry.meshVersion,
          positions: entry.mesh.positions, normals: entry.mesh.normals,
          uvs: entry.mesh.uvs, indices: entry.mesh.indices,
          stats: entry.mesh.stats,
        };
      }
    }

    const putBox = (
      id: string, name: string,
      pos: { x: number; y: number; z: number },
      scale: { x: number; y: number; z: number },
      material: string,
    ): void => {
      live.add(id);
      let e = renderScene.entities[id];
      if (!e) {
        e = { id, name, parentId: null, tags: [], components: {} };
        renderScene.entities[id] = e;
      }
      e.visible = true;
      e.components['Transform'] = { position: pos, rotation: { x: 0, y: (this.yaw * 180) / Math.PI + 180, z: 0 }, scale };
      e.components['MeshRenderer'] = {
        mesh: { assetId: '' }, primitive: 'box', material, castShadow: true, receiveShadow: true,
      };
    };
    putBox('__voxel-player', 'Voxel Player',
      { x: this.observerPos.x, y: this.observerPos.y + 0.9, z: this.observerPos.z },
      { x: 0.6, y: 1.8, z: 0.6 }, '__voxelPlayer');
    const target = this.targetBlock();
    if (target) {
      putBox('__voxel-target', 'Voxel Target',
        { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5 },
        { x: 1.04, y: 1.04, z: 1.04 }, '__voxelTarget');
    }

    for (const id of Object.keys(renderScene.entities)) {
      if (id.startsWith('__voxel-') && !live.has(id)) delete renderScene.entities[id];
    }

    const cam = renderScene.entities[cameraEntityId];
    if (cam) {
      const eye = this.eyePosition;
      cam.components['Transform'] = {
        position: eye,
        rotation: { x: (this.pitch * 180) / Math.PI, y: (this.yaw * 180) / Math.PI, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      };
    }
  }
}

// ---- Deterministic autoBot (U2 foundation; U3 samples refine objectives) ------------------

export interface VoxelBotTarget {
  x: number;
  y: number;
  z: number;
  action: 'mine' | 'place';
  /** Place block id (place only). */
  block?: number;
}

export interface VoxelBotPlan {
  targets: VoxelBotTarget[];
  /** Observer speed in blocks/second (default 10). */
  speed?: number;
  /** Eye-to-cell reach required before acting (default 4.5). */
  reach?: number;
}

export interface VoxelBotResult {
  ok: boolean;
  mined: number;
  placed: number;
  steps: number;
  worldHash: string;
  message?: string;
}

/**
 * Drive a session through a fixed target list: steer the
 * observer to each target cell, face it, and submit the
 * mine/place intent through the normal session path. Fully
 * deterministic given the same initial scene + plan (fixed
 * steering math, no wall-clock or random inputs). Fails
 * honestly (ok=false + message) when a target cannot be
 * completed within maxSteps or its intent is rejected.
 */
export async function runVoxelAutoBot(
  session: VoxelSession, plan: VoxelBotPlan, maxSteps = 3600,
): Promise<VoxelBotResult> {
  const speed = (plan.speed ?? 10) * VOXEL_FIXED_DT;
  const reach = plan.reach ?? 4.5;
  let mined = 0;
  let placed = 0;
  let steps = 0;
  const fail = (message: string): VoxelBotResult => ({
    ok: false, mined, placed, steps, worldHash: session.worldHashNow(), message,
  });
  for (const target of plan.targets) {
    const center = { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5 };
    // Stand point: hover 2 blocks above the cell, offset toward -z.
    const stand = { x: center.x, y: target.y + 2, z: center.z - 2 };
    let acted = false;
    while (steps < maxSteps) {
      const eye = session.eyePosition;
      const distToCell = Math.hypot(center.x - eye.x, center.y - eye.y, center.z - eye.z);
      const obs = session.observer;
      const toStand = { x: stand.x - obs.x, y: stand.y - obs.y, z: stand.z - obs.z };
      const standDist = Math.hypot(toStand.x, toStand.y, toStand.z);
      session.setLookToward(center.x, center.y, center.z);
      if (distToCell <= reach && standDist <= Math.max(speed, 0.25)) {
        const editId = target.action === 'mine'
          ? session.queueMine(target.x, target.y, target.z)
          : session.queuePlace(target.x, target.y, target.z, target.block ?? session.selectedBlock);
        await session.stepOnce();
        steps++;
        // A recorded rejection fails the target even when the
        // cell already matches the goal state (mining air
        // leaves air behind but is not a successful mine).
        const rej = session.rejections.find((r) => r.editId === editId);
        if (rej) {
          return fail(`bot ${target.action} at (${target.x}, ${target.y}, ${target.z}) rejected: ${rej.code}: ${rej.message}`);
        }
        const after = session.blockAt(target.x, target.y, target.z);
        const done = target.action === 'mine' ? after === 0 : after === (target.block ?? session.selectedBlock);
        if (!done) {
          return fail(`bot ${target.action} at (${target.x}, ${target.y}, ${target.z}) did not take effect`);
        }
        if (target.action === 'mine') mined++; else placed++;
        acted = true;
        break;
      }
      const k = standDist > 0 ? Math.min(1, speed / standDist) : 0;
      session.setBotVelocity({ x: toStand.x * k, y: toStand.y * k, z: toStand.z * k });
      await session.stepOnce();
      steps++;
    }
    if (!acted) return fail(`bot ran out of steps (${maxSteps}) before completing ${target.action} at (${target.x}, ${target.y}, ${target.z})`);
  }
  return { ok: true, mined, placed, steps, worldHash: session.worldHashNow() };
}

/**
 * Default U2 bot plan derived from the world itself: mine
 * the nearest ore-role block (deterministic ring scan from
 * the observer column; falls back to the surface block when
 * no ore is found), place three solid blocks in a row above
 * the spawn surface, then mine one surface block. U3 sample
 * objectives replace this with dataset-specific plans.
 */
export function defaultVoxelBotPlan(session: VoxelSession): VoxelBotPlan {
  const db = session.database;
  const obs = session.observer;
  const ox = Math.floor(obs.x), oz = Math.floor(obs.z);
  const oreDef = [...db.blocks].sort((a, b) => a.id - b.id)
    .find((b) => b.id !== 0 && /(ore|crystal|quartz|gem)/.test(b.name.toLowerCase()));
  const placeDef = [...db.blocks].sort((a, b) => a.id - b.id)
    .find((b) => b.id !== 0 && b.solid && /(wood|plank|stone|basalt)/.test(b.name.toLowerCase()))
    ?? [...db.blocks].sort((a, b) => a.id - b.id).find((b) => b.id !== 0 && b.solid);
  const targets: VoxelBotTarget[] = [];
  let oreCell: { x: number; y: number; z: number } | null = null;
  if (oreDef) {
    outer: for (let ring = 0; ring <= 24; ring++) {
      for (let dz = -ring; dz <= ring; dz++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          const x = ox + dx, z = oz + dz;
          const h = voxelTerrainHeightAt(db, x, z);
          for (let y = h; y >= h - 24; y--) {
            if (session.blockAt(x, y, z) === oreDef.id) {
              oreCell = { x, y, z };
              break outer;
            }
          }
        }
      }
    }
  }
  const spawnH = voxelTerrainHeightAt(db, ox, oz);
  if (oreCell) targets.push({ ...oreCell, action: 'mine' });
  else targets.push({ x: ox + 2, y: voxelTerrainHeightAt(db, ox + 2, oz), z: oz, action: 'mine' });
  if (placeDef) {
    for (let i = 0; i < 3; i++) {
      targets.push({ x: ox + i, y: spawnH + 1, z: oz + 2, action: 'place', block: placeDef.id });
    }
  }
  targets.push({ x: ox - 2, y: voxelTerrainHeightAt(db, ox - 2, oz), z: oz, action: 'mine' });
  return { targets };
}
