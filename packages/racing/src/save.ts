// G5 racing save slice (2.3.0 U3): the race portion of a game
// save. A self-contained, integrity-hashed snapshot of the
// session state (authoritative race world + vehicle body states +
// step counters + Rapier world snapshot bytes for bit-exact
// physics restore, TD-044(4)) plus the full input log for replay. The input
// log is saved in full (no truncation): a 3-lap sample race is
// ~6k steps x 4 racers x 3 floats, roughly 1-2 MB of JSON —
// acceptable for a save slot, and truncation would break replay
// fidelity (documented tradeoff; a future format may delta-encode).
//
// Decode never throws: every defect is a named refusal
// (RACING_SAVE_*) and the caller keeps live state untouched. The
// race state is deep-validated with validateRaceState against the
// snapshot's own database, so a forged slice (edited lap times,
// reordered results, incoherent counters) is rejected even with a
// recomputed integrity hash.
import {
  canonicalStringify, sha256Hex, validateRaceState, validateRacingWorld,
  type RacingDatabase, type RacingWorldState, type Vec3Like,
} from '@aether/engine-core';

export interface RacingVehicleSnapshot {
  position: Vec3Like;
  quaternion: { x: number; y: number; z: number; w: number };
  linvel: Vec3Like;
  angvel: Vec3Like;
  speedKmh: number;
  groundedWheels: number;
}

export interface RacingDriverInputRecord {
  steer: number;
  throttle: number;
  brake: number;
}

export interface RacingInputLogRecord {
  step: number;
  inputs: Record<string, RacingDriverInputRecord>;
  controls?: string[];
}

/** Session snapshot shape (mirrors runtime RacingSnapshot). */
export interface RacingSnapshotData {
  world: RacingWorldState;
  vehicles: Record<string, RacingVehicleSnapshot>;
  physStep: number;
  mirrorStep: number;
  inputsLogLength: number;
  rejectionsLength: number;
  eventsLength: number;
  paused: boolean;
  settled: boolean;
  trackId: string | null;
  /**
   * Base64 Rapier world snapshot (bodies/colliders/contact graph
   * /solver state) captured with the snapshot. Restoring it
   * reproduces the physics state bit-for-bit, so a restored race
   * continues identically to an uninterrupted run (TD-044(4)).
   * Null on legacy snapshots captured before world snapshots
   * existed; those restore via the named legacy-rebuild path
   * (fresh world + vehicle teleports), which does NOT guarantee
   * continuity with an uninterrupted run.
   */
  physicsSnapshot: string | null;
  /** Handle bookkeeping for physicsSnapshot; null iff it is. */
  physicsMeta: RacingPhysicsMeta | null;
  /** Checkpoint edge-detection sets per racer; null on legacy. */
  inside: Record<string, string[]> | null;
  /** Sustained stranded-step counters per racer; null on legacy. */
  strandedSteps: Record<string, number> | null;
  /** M0 command sequence counter; null on legacy. */
  cmdSeq: number | null;
  /** Controls recorded but not yet flushed to the input log. */
  pendingControls: string[] | null;
}

/** Rapier handle bookkeeping captured with a physics snapshot. */
export interface RacingPhysicsMeta {
  entityBodies: Record<string, { body: number; collider: number; kinematic: boolean }>;
  terrainCollider: number | null;
  groundBody: number | null;
  /** racerId -> chassis rigid-body handle in the snapshot. */
  vehicleBodies: Record<string, number>;
}

export interface RacingSaveSlice {
  format: 1;
  snapshot: RacingSnapshotData;
  inputsLog: RacingInputLogRecord[];
  /** sha256 of the canonical payload without this field. */
  integrity: string;
}

export const RACING_SAVE_ERR = {
  NOT_OBJECT: 'RACING_SAVE_NOT_OBJECT',
  BAD_FORMAT: 'RACING_SAVE_BAD_FORMAT',
  BAD_JSON: 'RACING_SAVE_BAD_JSON',
  INTEGRITY_MISSING: 'RACING_SAVE_INTEGRITY_MISSING',
  INTEGRITY_MISMATCH: 'RACING_SAVE_INTEGRITY_MISMATCH',
  SNAPSHOT_INVALID: 'RACING_SAVE_SNAPSHOT_INVALID',
  RACE_INVALID: 'RACING_SAVE_RACE_INVALID',
  LOG_INVALID: 'RACING_SAVE_LOG_INVALID',
  INCOHERENT: 'RACING_SAVE_INCOHERENT',
} as const;

/**
 * Named refusals from RacingSession.restore's physics path
 * (live state untouched on any of these).
 */
export const RACING_RESTORE_ERR = {
  /** Physics snapshot bytes unusable (bad base64, Rapier
   *  deserialization failure, unresolved handles, scene mismatch). */
  PHYSICS_INVALID: 'RACING_RESTORE_PHYSICS_INVALID',
  /** Restored body state disagrees with the snapshot's declared
   *  vehicle states (snapshot edited after capture, or bytes from
   *  another world/scene). */
  VEHICLE_STATE_MISMATCH: 'RACING_RESTORE_VEHICLE_STATE_MISMATCH',
} as const;

/** Chunked base64 for physics snapshot bytes (Node + browser). */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Decoded-size cap for physics snapshots (sample tracks measure
 *  well under 1 MB; the cap only refuses absurd payloads). */
export const MAX_PHYSICS_SNAPSHOT_BYTES = 32 * 1024 * 1024;

function fail(code: string, detail: string): { ok: false; error: string } {
  return { ok: false, error: `${code}: ${detail}` };
}

export function encodeRacingSaveSlice(
  snapshot: RacingSnapshotData,
  inputsLog: RacingInputLogRecord[],
): RacingSaveSlice {
  const base: Omit<RacingSaveSlice, 'integrity'> = {
    format: 1,
    snapshot: structuredClone(snapshot),
    inputsLog: structuredClone(inputsLog),
  };
  return { ...base, integrity: sha256Hex(canonicalStringify(base)) };
}

export type RacingDecodeResult =
  | { ok: true; slice: RacingSaveSlice }
  | { ok: false; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteVec3(v: unknown): boolean {
  if (!isRecord(v)) return false;
  return ['x', 'y', 'z'].every((k) => typeof v[k] === 'number' && Number.isFinite(v[k] as number));
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

/**
 * Decode + validate a racing save slice. Accepts the slice object,
 * its JSON string, or UTF-8 bytes. `db` is the scene database the
 * slice will be installed into: the snapshot world must validate
 * against its own database AND reference only tracks/vehicles the
 * scene database also defines (a slice from another dataset is
 * refused). Any defect returns a named error; nothing throws.
 */
export function decodeRacingSaveSlice(
  raw: unknown,
  db: RacingDatabase,
): RacingDecodeResult {
  let value: unknown = raw;
  if (typeof raw === 'string' || raw instanceof Uint8Array) {
    try {
      value = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch (err) {
      return fail(RACING_SAVE_ERR.BAD_JSON, `racing save slice is not valid JSON (${(err as Error).message})`);
    }
  }
  if (!isRecord(value)) return fail(RACING_SAVE_ERR.NOT_OBJECT, 'racing save slice is not an object');
  if (value['format'] !== 1) {
    return fail(RACING_SAVE_ERR.BAD_FORMAT, `racing save slice format ${String(value['format'])} unsupported (expected 1)`);
  }
  // Resource guard before integrity hashing: an absurd physics
  // payload is refused by size without hashing tens of MB first.
  const rawSnap = value['snapshot'];
  if (isRecord(rawSnap) && typeof rawSnap['physicsSnapshot'] === 'string'
    && (rawSnap['physicsSnapshot'].length / 4) * 3 > MAX_PHYSICS_SNAPSHOT_BYTES) {
    return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, `racing save slice physicsSnapshot exceeds ${MAX_PHYSICS_SNAPSHOT_BYTES} bytes`);
  }
  const { integrity, ...rest } = value;
  if (typeof integrity !== 'string' || integrity.length === 0) {
    return fail(RACING_SAVE_ERR.INTEGRITY_MISSING, 'racing save slice missing integrity hash');
  }
  if (sha256Hex(canonicalStringify(rest)) !== integrity) {
    return fail(RACING_SAVE_ERR.INTEGRITY_MISMATCH, 'racing save slice integrity hash mismatch (corrupt or tampered save)');
  }
  const slice = value as unknown as RacingSaveSlice;
  const snap = slice.snapshot;
  if (!isRecord(snap) || !isRecord(snap.world) || !isRecord(snap.vehicles)) {
    return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, 'racing save slice snapshot is malformed');
  }
  for (const field of ['physStep', 'mirrorStep', 'inputsLogLength', 'rejectionsLength', 'eventsLength'] as const) {
    if (!isNonNegInt(snap[field])) {
      return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, `racing save slice snapshot.${field} invalid`);
    }
  }
  if (typeof snap.paused !== 'boolean' || typeof snap.settled !== 'boolean') {
    return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, 'racing save slice snapshot paused/settled must be boolean');
  }
  if (snap.trackId !== null && typeof snap.trackId !== 'string') {
    return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, 'racing save slice snapshot.trackId invalid');
  }
  // Physics snapshot + session-state fields (TD-044(4)). Absent
  // fields are legacy snapshots (pre world-snapshot format) and
  // normalize to null; present fields must be well-formed.
  snap.physicsSnapshot = snap.physicsSnapshot ?? null;
  snap.physicsMeta = snap.physicsMeta ?? null;
  snap.inside = snap.inside ?? null;
  snap.strandedSteps = snap.strandedSteps ?? null;
  snap.cmdSeq = snap.cmdSeq ?? null;
  snap.pendingControls = snap.pendingControls ?? null;
  if (snap.physicsSnapshot !== null) {
    if (typeof snap.physicsSnapshot !== 'string'
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(snap.physicsSnapshot)
      || snap.physicsSnapshot.length % 4 !== 0) {
      return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, 'racing save slice snapshot.physicsSnapshot is not valid base64');
    }
    if (!isRecord(snap.physicsMeta)) {
      return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, 'racing save slice physicsSnapshot without physicsMeta');
    }
  } else if (snap.physicsMeta !== null) {
    return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, 'racing save slice physicsMeta without physicsSnapshot');
  }
  if (snap.physicsMeta !== null) {
    const meta = snap.physicsMeta;
    const isHandle = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
    if (!isRecord(meta.entityBodies) || !isRecord(meta.vehicleBodies)
      || !(meta.terrainCollider === null || isHandle(meta.terrainCollider))
      || !(meta.groundBody === null || isHandle(meta.groundBody))) {
      return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, 'racing save slice physicsMeta malformed');
    }
    for (const [entityId, h] of Object.entries(meta.entityBodies)) {
      if (!isRecord(h) || !isHandle(h.body) || !isHandle(h.collider) || typeof h.kinematic !== 'boolean') {
        return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, `racing save slice physicsMeta.entityBodies['${entityId}'] malformed`);
      }
    }
    for (const [racerId, h] of Object.entries(meta.vehicleBodies)) {
      if (!isHandle(h)) {
        return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, `racing save slice physicsMeta.vehicleBodies['${racerId}'] malformed`);
      }
    }
    const vehicleKeys = Object.keys(snap.vehicles).sort();
    const metaKeys = Object.keys(meta.vehicleBodies).sort();
    if (JSON.stringify(vehicleKeys) !== JSON.stringify(metaKeys)) {
      return fail(RACING_SAVE_ERR.INCOHERENT,
        `racing save slice physicsMeta vehicle bodies [${metaKeys.join(', ')}] do not match snapshot vehicles [${vehicleKeys.join(', ')}]`);
    }
  }
  if (snap.inside !== null) {
    if (!isRecord(snap.inside)
      || Object.values(snap.inside).some((v) => !Array.isArray(v) || v.some((c) => typeof c !== 'string'))) {
      return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, 'racing save slice snapshot.inside malformed');
    }
  }
  if (snap.strandedSteps !== null) {
    if (!isRecord(snap.strandedSteps) || Object.values(snap.strandedSteps).some((v) => !isNonNegInt(v))) {
      return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, 'racing save slice snapshot.strandedSteps malformed');
    }
  }
  if (snap.cmdSeq !== null && !isNonNegInt(snap.cmdSeq)) {
    return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, 'racing save slice snapshot.cmdSeq invalid');
  }
  if (snap.pendingControls !== null) {
    if (!Array.isArray(snap.pendingControls) || snap.pendingControls.some((c) => typeof c !== 'string')) {
      return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, 'racing save slice snapshot.pendingControls malformed');
    }
  }
  for (const [racerId, v] of Object.entries(snap.vehicles)) {
    if (!isRecord(v) || !isFiniteVec3(v.position) || !isFiniteVec3(v.linvel) || !isFiniteVec3(v.angvel)
      || !isRecord(v.quaternion)
      || !['x', 'y', 'z', 'w'].every((k) => typeof (v.quaternion as Record<string, unknown>)[k] === 'number'
        && Number.isFinite((v.quaternion as Record<string, unknown>)[k] as number))) {
      return fail(RACING_SAVE_ERR.SNAPSHOT_INVALID, `racing save slice vehicle '${racerId}' state malformed`);
    }
  }
  // Deep validation: the world (database + race) must be internally
  // coherent; validateRaceState recomputes lap arithmetic and
  // settlement ordering, so forged progress is rejected.
  const worldErrors = validateRacingWorld(snap.world);
  if (worldErrors.length > 0) {
    return fail(RACING_SAVE_ERR.RACE_INVALID, `racing save slice invalid: ${worldErrors.slice(0, 5).join('; ')}`);
  }
  const race = snap.world.race;
  if (race) {
    const raceErrors = validateRaceState(race, db);
    if (raceErrors.length > 0) {
      return fail(RACING_SAVE_ERR.RACE_INVALID, `racing save slice race does not fit scene database: ${raceErrors.slice(0, 5).join('; ')}`);
    }
    if (snap.trackId !== race.trackId) {
      return fail(RACING_SAVE_ERR.INCOHERENT, `racing save slice trackId '${snap.trackId}' != race track '${race.trackId}'`);
    }
    for (const r of race.racers) {
      if (!snap.vehicles[r.racerId]) {
        return fail(RACING_SAVE_ERR.INCOHERENT, `racing save slice missing vehicle state for racer '${r.racerId}'`);
      }
    }
    if (snap.settled !== (race.phase === 'finished')) {
      return fail(RACING_SAVE_ERR.INCOHERENT, 'racing save slice settled flag contradicts race phase');
    }
    if (snap.paused !== (race.phase === 'paused')) {
      return fail(RACING_SAVE_ERR.INCOHERENT, 'racing save slice paused flag contradicts race phase');
    }
  }
  // Input log shape + coherence with the snapshot counters.
  if (!Array.isArray(slice.inputsLog)) {
    return fail(RACING_SAVE_ERR.LOG_INVALID, 'racing save slice inputsLog must be an array');
  }
  if (slice.inputsLog.length !== snap.inputsLogLength) {
    return fail(RACING_SAVE_ERR.INCOHERENT,
      `racing save slice inputsLog length ${slice.inputsLog.length} != snapshot inputsLogLength ${snap.inputsLogLength}`);
  }
  let prevStep = 0;
  for (const [i, entry] of slice.inputsLog.entries()) {
    if (!isRecord(entry) || !isNonNegInt(entry.step) || entry.step <= prevStep || !isRecord(entry.inputs)) {
      return fail(RACING_SAVE_ERR.LOG_INVALID, `racing save slice inputsLog[${i}] malformed`);
    }
    prevStep = entry.step;
    for (const [racerId, input] of Object.entries(entry.inputs)) {
      if (!isRecord(input)
        || !['steer', 'throttle', 'brake'].every((k) => typeof input[k] === 'number' && Number.isFinite(input[k] as number))) {
        return fail(RACING_SAVE_ERR.LOG_INVALID, `racing save slice inputsLog[${i}] input for '${racerId}' malformed`);
      }
    }
    if (entry.controls !== undefined
      && (!Array.isArray(entry.controls) || entry.controls.some((c) => typeof c !== 'string'))) {
      return fail(RACING_SAVE_ERR.LOG_INVALID, `racing save slice inputsLog[${i}] controls malformed`);
    }
  }
  if (slice.inputsLog.length > 0 && prevStep !== snap.physStep) {
    return fail(RACING_SAVE_ERR.INCOHERENT,
      `racing save slice last input step ${prevStep} != snapshot physStep ${snap.physStep}`);
  }
  if (snap.mirrorStep > snap.physStep) {
    return fail(RACING_SAVE_ERR.INCOHERENT, 'racing save slice mirrorStep exceeds physStep');
  }
  return { ok: true, slice };
}
