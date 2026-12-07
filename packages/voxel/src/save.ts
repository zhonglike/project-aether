// G6 voxel save slice (2.3.0 U3): the voxel portion of a game
// save. A self-contained, integrity-hashed wrapper around the
// runtime session snapshot (authoritative world + session
// state: observer, counters, input log, events, rejections)
// plus the objective state, so save/load restores the exact
// future sequence and never re-fires a completed settlement.
// The slice is validated against the scene database on load: a
// slice captured on another dataset is refused by name.
//
// Decode never throws: every defect is a named refusal
// (VOX_SAVE_*) and the caller keeps live state untouched.
// Beyond the SHA-256 integrity hash, decode re-verifies the
// snapshot's own payload hash and worldHash, deep-validates
// the world (validateVoxelWorld recomputes every chunk
// checksum/fingerprint), checks session/world coherence
// (input-log editIds vs the authoritative exactly-once
// ledger) and objective-state coherence (progress recomputed
// from the countedEdits ledger), so a forged slice is rejected
// even with recomputed hashes. Older slices missing optional
// fields (objectives, stepStats, events, rejections,
// residentKeys) are normalized to defaults after the
// integrity check; the snapshot payload hash is then
// recomputed over the normalized form (normalization only
// fills absent fields, it never alters present ones).
import {
  canonicalStringify, parseChunkKey, seedFingerprint, sha256Hex,
  validateVoxelWorld, worldHash,
  type VoxelWorld, type VoxelWorldDatabase,
} from '@aether/engine-core';
import {
  freshVoxelObjectiveState, validateVoxelObjectiveState,
  type VoxelObjectiveDef, type VoxelObjectiveState,
} from './objectives.js';

/** Session event kinds (mirrors runtime VoxelSessionEventKind). */
export type VoxelSessionEventKindLike =
  | 'chunkLoaded' | 'chunkUnloaded' | 'chunkMeshed'
  | 'blockMined' | 'blockPlaced' | 'editRejected' | 'editDuplicate'
  | 'commandRejected' | 'snapshotRestored';

/** Session snapshot shape (mirrors runtime VoxelSnapshot). */
export interface VoxelSnapshotData {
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
    inputLog: {
      totalSteps: number;
      entries: Array<{
        held: string[]; pressed: string[]; lookYaw: number; lookPitch: number;
        intents: Array<{ editId: string; kind: 'mine' | 'place'; x: number; y: number; z: number; block?: number }>;
        botVelocity: { x: number; y: number; z: number } | null;
        observer: { x: number; y: number; z: number; yaw: number; pitch: number };
      }>;
    };
    events: Array<{
      step: number; kind: VoxelSessionEventKindLike; chunkKey?: string; editId?: string;
      x?: number; y?: number; z?: number; block?: number; message?: string;
    }>;
    rejections: Array<{ step: number; command: string; editId?: string; code: string; message: string }>;
    stepStats: Array<{
      step: number; stepMs: number; loadMs: number; meshMs: number;
      loaded: number; unloaded: number; deferred: number; meshed: number;
      resident: number; appliedEdits: number; rejectedEdits: number;
    }>;
  };
  /** SHA-256 of the canonical snapshot payload (everything above). */
  hash: string;
}

export interface VoxelSaveSlice {
  format: 1;
  snapshot: VoxelSnapshotData;
  objectives: VoxelObjectiveState;
  /** sha256 of the canonical payload without this field. */
  integrity: string;
}

export const VOXEL_SAVE_ERR = {
  NOT_OBJECT: 'VOX_SAVE_NOT_OBJECT',
  BAD_FORMAT: 'VOX_SAVE_BAD_FORMAT',
  BAD_JSON: 'VOX_SAVE_BAD_JSON',
  INTEGRITY_MISSING: 'VOX_SAVE_INTEGRITY_MISSING',
  INTEGRITY_MISMATCH: 'VOX_SAVE_INTEGRITY_MISMATCH',
  SNAPSHOT_INVALID: 'VOX_SAVE_SNAPSHOT_INVALID',
  SNAPSHOT_TAMPERED: 'VOX_SAVE_SNAPSHOT_TAMPERED',
  DATABASE_MISMATCH: 'VOX_SAVE_DATABASE_MISMATCH',
  WORLD_INVALID: 'VOX_SAVE_WORLD_INVALID',
  OBJECTIVES_INVALID: 'VOX_SAVE_OBJECTIVES_INVALID',
  INCOHERENT: 'VOX_SAVE_INCOHERENT',
} as const;

function fail(code: string, detail: string): { ok: false; error: string } {
  return { ok: false, error: `${code}: ${detail}` };
}

export function encodeVoxelSaveSlice(
  snapshot: VoxelSnapshotData, objectives: VoxelObjectiveState,
): VoxelSaveSlice {
  const base: Omit<VoxelSaveSlice, 'integrity'> = {
    format: 1,
    snapshot: structuredClone(snapshot),
    objectives: structuredClone(objectives),
  };
  return { ...base, integrity: sha256Hex(canonicalStringify(base)) };
}

export type VoxelDecodeResult =
  | { ok: true; slice: VoxelSaveSlice }
  | { ok: false; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Decode + validate a voxel save slice. Accepts the slice
 * object, its JSON string, or UTF-8 bytes. `db` is the scene
 * database the slice will be installed into (the snapshot
 * world must fingerprint-match it) and `defs` the scene's
 * objective definitions. Any defect returns a named error;
 * nothing throws.
 */
export function decodeVoxelSaveSlice(
  raw: unknown, db: VoxelWorldDatabase, defs: readonly VoxelObjectiveDef[],
): VoxelDecodeResult {
  let value: unknown = raw;
  if (typeof raw === 'string' || raw instanceof Uint8Array) {
    try {
      value = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch (err) {
      return fail(VOXEL_SAVE_ERR.BAD_JSON, `voxel save slice is not valid JSON (${(err as Error).message})`);
    }
  }
  if (!isRecord(value)) return fail(VOXEL_SAVE_ERR.NOT_OBJECT, 'voxel save slice is not an object');
  if (value['format'] !== 1) {
    return fail(VOXEL_SAVE_ERR.BAD_FORMAT, `voxel save slice format ${String(value['format'])} unsupported (expected 1)`);
  }
  const { integrity, ...rest } = value;
  if (typeof integrity !== 'string' || integrity.length === 0) {
    return fail(VOXEL_SAVE_ERR.INTEGRITY_MISSING, 'voxel save slice missing integrity hash');
  }
  if (sha256Hex(canonicalStringify(rest)) !== integrity) {
    return fail(VOXEL_SAVE_ERR.INTEGRITY_MISMATCH, 'voxel save slice integrity hash mismatch (corrupt or tampered save)');
  }
  const slice = structuredClone(value) as unknown as VoxelSaveSlice;
  const snap = slice.snapshot;
  if (!isRecord(snap) || snap.version !== 1
    || typeof snap.entityId !== 'string' || snap.entityId.length === 0
    || !isRecord(snap.world) || typeof snap.worldHash !== 'string'
    || typeof snap.hash !== 'string' || !isRecord(snap.session)) {
    return fail(VOXEL_SAVE_ERR.SNAPSHOT_INVALID, 'voxel save slice snapshot is malformed');
  }
  // The snapshot's own payload hash: catches edits whose author
  // recomputed the slice integrity but not the snapshot hash.
  const { hash, ...snapPayload } = snap;
  if (sha256Hex(canonicalStringify(snapPayload)) !== hash) {
    return fail(VOXEL_SAVE_ERR.SNAPSHOT_TAMPERED, 'voxel save slice snapshot payload hash mismatch (edited after capture)');
  }
  const session = snap.session;
  for (const field of ['step', 'callCount', 'cmdSeq', 'editSeq'] as const) {
    if (!isNonNegInt(session[field])) {
      return fail(VOXEL_SAVE_ERR.SNAPSHOT_INVALID, `voxel save slice session.${field} invalid`);
    }
  }
  if (!isRecord(session.observer)
    || !isFiniteNumber(session.observer.x) || !isFiniteNumber(session.observer.y) || !isFiniteNumber(session.observer.z)
    || !isFiniteNumber(session.yaw) || !isFiniteNumber(session.pitch)
    || !isNonNegInt(session.selectedBlock)) {
    return fail(VOXEL_SAVE_ERR.SNAPSHOT_INVALID, 'voxel save slice session observer/look/selectedBlock malformed');
  }
  // Normalize absent optional session fields (older slices).
  let normalized = false;
  if (session.residentKeys === undefined) { session.residentKeys = []; normalized = true; }
  if (session.events === undefined) { session.events = []; normalized = true; }
  if (session.rejections === undefined) { session.rejections = []; normalized = true; }
  if (session.stepStats === undefined) { session.stepStats = []; normalized = true; }
  if (session.inputLog === undefined) {
    session.inputLog = { totalSteps: session.step, entries: [] };
    normalized = true;
  }
  if (!Array.isArray(session.residentKeys)
    || session.residentKeys.some((k) => typeof k !== 'string' || parseChunkKey(k) === null)) {
    return fail(VOXEL_SAVE_ERR.SNAPSHOT_INVALID, 'voxel save slice session.residentKeys malformed');
  }
  if (!Array.isArray(session.events)
    || session.events.some((e) => !isRecord(e) || !isNonNegInt(e['step']) || typeof e['kind'] !== 'string')) {
    return fail(VOXEL_SAVE_ERR.SNAPSHOT_INVALID, 'voxel save slice session.events malformed');
  }
  if (!Array.isArray(session.rejections)
    || session.rejections.some((r) => !isRecord(r) || !isNonNegInt(r['step'])
      || typeof r['command'] !== 'string' || typeof r['code'] !== 'string' || typeof r['message'] !== 'string')) {
    return fail(VOXEL_SAVE_ERR.SNAPSHOT_INVALID, 'voxel save slice session.rejections malformed');
  }
  if (!Array.isArray(session.stepStats)) {
    return fail(VOXEL_SAVE_ERR.SNAPSHOT_INVALID, 'voxel save slice session.stepStats malformed');
  }
  const log = session.inputLog;
  if (!isRecord(log) || !isNonNegInt(log.totalSteps) || !Array.isArray(log.entries)) {
    return fail(VOXEL_SAVE_ERR.SNAPSHOT_INVALID, 'voxel save slice session.inputLog malformed');
  }
  if (log.totalSteps !== session.step) {
    return fail(VOXEL_SAVE_ERR.INCOHERENT,
      `voxel save slice inputLog.totalSteps ${log.totalSteps} != session.step ${session.step}`);
  }
  if (log.entries.length > 0 && log.entries.length !== session.step) {
    return fail(VOXEL_SAVE_ERR.INCOHERENT,
      `voxel save slice inputLog has ${log.entries.length} entries for session.step ${session.step}`);
  }
  if (session.stepStats.length > 0 && session.stepStats.length !== session.step) {
    return fail(VOXEL_SAVE_ERR.INCOHERENT,
      `voxel save slice stepStats has ${session.stepStats.length} entries for session.step ${session.step}`);
  }
  const intentEditIds = new Set<string>();
  let maxEditSeq = 0;
  for (const [i, entry] of log.entries.entries()) {
    if (!isRecord(entry) || !Array.isArray(entry['held']) || !Array.isArray(entry['pressed'])
      || !isFiniteNumber(entry['lookYaw']) || !isFiniteNumber(entry['lookPitch'])
      || !Array.isArray(entry['intents']) || !isRecord(entry['observer'])) {
      return fail(VOXEL_SAVE_ERR.SNAPSHOT_INVALID, `voxel save slice inputLog.entries[${i}] malformed`);
    }
    for (const intent of entry['intents'] as unknown[]) {
      if (!isRecord(intent) || typeof intent['editId'] !== 'string' || intent['editId'].length === 0
        || (intent['kind'] !== 'mine' && intent['kind'] !== 'place')) {
        return fail(VOXEL_SAVE_ERR.SNAPSHOT_INVALID, `voxel save slice inputLog.entries[${i}] intent malformed`);
      }
      intentEditIds.add(intent['editId'] as string);
      const m = /^vox-(\d+)$/.exec(intent['editId'] as string);
      if (m) maxEditSeq = Math.max(maxEditSeq, Number(m[1]));
    }
  }
  if (session.editSeq < maxEditSeq) {
    return fail(VOXEL_SAVE_ERR.INCOHERENT,
      `voxel save slice session.editSeq ${session.editSeq} below recorded intent seq ${maxEditSeq}`);
  }
  for (const e of session.events) {
    if (e.step > session.step) {
      return fail(VOXEL_SAVE_ERR.INCOHERENT, `voxel save slice event step ${e.step} exceeds session step ${session.step}`);
    }
  }
  // World: deep validation (chunk checksums/fingerprints/payloads).
  const world = snap.world;
  if (!isRecord(world.database)) {
    return fail(VOXEL_SAVE_ERR.WORLD_INVALID, 'voxel save slice world has no database');
  }
  const worldIssues = validateVoxelWorld(world);
  if (worldIssues.length > 0) {
    return fail(VOXEL_SAVE_ERR.WORLD_INVALID,
      `voxel save slice world invalid: ${worldIssues.slice(0, 3).map((i) => `${i.code}: ${i.message}`).join('; ')}`);
  }
  if (seedFingerprint(world.database) !== seedFingerprint(db)) {
    return fail(VOXEL_SAVE_ERR.DATABASE_MISMATCH, 'voxel save slice world database does not match the scene database (slice from another dataset)');
  }
  if (worldHash(world) !== snap.worldHash) {
    return fail(VOXEL_SAVE_ERR.SNAPSHOT_TAMPERED, 'voxel save slice worldHash does not match the snapshot world');
  }
  // Session/world coherence: the authoritative exactly-once
  // ledger only ever receipts edits the input log submitted,
  // and the world's step clock never runs ahead of the session.
  const lastStep = world.lastSessionStep ?? 0;
  if (lastStep > session.step) {
    return fail(VOXEL_SAVE_ERR.INCOHERENT,
      `voxel save slice world lastSessionStep ${lastStep} exceeds session step ${session.step}`);
  }
  if (log.entries.length > 0) {
    for (const editId of Object.keys(world.appliedEdits ?? {})) {
      if (!intentEditIds.has(editId)) {
        return fail(VOXEL_SAVE_ERR.INCOHERENT,
          `voxel save slice world appliedEdits receipts '${editId}' which the input log never submitted`);
      }
    }
  }
  // Objectives: absent in older slices -> fresh state.
  if (slice.objectives === undefined) {
    slice.objectives = freshVoxelObjectiveState(defs);
    normalized = true;
  }
  const objectiveProblems = validateVoxelObjectiveState(slice.objectives, defs, session.step);
  if (objectiveProblems.length > 0) {
    return fail(VOXEL_SAVE_ERR.OBJECTIVES_INVALID,
      `voxel save slice objectives invalid: ${objectiveProblems.slice(0, 3).join('; ')}`);
  }
  for (const editId of Object.keys(slice.objectives.countedEdits)) {
    if ((world.appliedEdits ?? {})[editId] === undefined) {
      return fail(VOXEL_SAVE_ERR.INCOHERENT,
        `voxel save slice objectives counted edit '${editId}' the world never applied`);
    }
  }
  if (normalized) {
    // Re-hash the snapshot payload over its normalized form so
    // the session restore gate sees a consistent payload.
    const { hash: _old, ...payload } = snap;
    snap.hash = sha256Hex(canonicalStringify(payload));
  }
  return { ok: true, slice };
}
