// G10 rhythm save slice (2.3.0 U3): integrity-hashed wrapper
// around the runtime session snapshot (authoritative rhythm
// world + session counters + input log), so save/load
// restores the exact future judgement sequence and never
// re-fires a settlement. Decode never throws: every defect
// is a named refusal (RHY_SAVE_*). Beyond the SHA-256
// integrity hash, decode re-verifies the snapshot payload
// hash, deep-validates the world (validateRhythmWorld
// recomputes judgements + settlement from the input log),
// checks the database fingerprint against the scene
// database, and verifies session/world coherence.
import {
  canonicalStringify, sha256Hex, validateRhythmWorld, rhythmPlayHash,
  type RhythmDatabase, type RhythmWorldState,
} from '@aether/engine-core';

export interface RhythmSnapshotData {
  version: 1;
  world: RhythmWorldState;
  playHash: string | null;
  session: {
    step: number;
    cmdSeq: number;
    timeUs: number;
    inputLog: Array<{ step: number; horizonUs: number; inputs: Array<{ tUs: number; lane: number; kind: 'down' | 'up' }> }>;
    pending?: Array<{ tUs: number; lane: number; kind: 'down' | 'up' }>;
  };
  hash: string;
}

export interface RhythmSaveSlice {
  format: 1;
  snapshot: RhythmSnapshotData;
  integrity: string;
}

export const RHYTHM_SAVE_ERR = {
  NOT_OBJECT: 'RHY_SAVE_NOT_OBJECT',
  BAD_FORMAT: 'RHY_SAVE_BAD_FORMAT',
  BAD_JSON: 'RHY_SAVE_BAD_JSON',
  INTEGRITY_MISSING: 'RHY_SAVE_INTEGRITY_MISSING',
  INTEGRITY_MISMATCH: 'RHY_SAVE_INTEGRITY_MISMATCH',
  SNAPSHOT_INVALID: 'RHY_SAVE_SNAPSHOT_INVALID',
  SNAPSHOT_TAMPERED: 'RHY_SAVE_SNAPSHOT_TAMPERED',
  DATABASE_MISMATCH: 'RHY_SAVE_DATABASE_MISMATCH',
  WORLD_INVALID: 'RHY_SAVE_WORLD_INVALID',
  INCOHERENT: 'RHY_SAVE_INCOHERENT',
} as const;

function fail(code: string, detail: string): { ok: false; error: string } {
  return { ok: false, error: `${code}: ${detail}` };
}

export function rhythmDatabaseFingerprint(db: RhythmDatabase): string {
  return sha256Hex(canonicalStringify(db));
}

export function encodeRhythmSaveSlice(snapshot: RhythmSnapshotData): RhythmSaveSlice {
  const base: Omit<RhythmSaveSlice, 'integrity'> = { format: 1, snapshot: structuredClone(snapshot) };
  return { ...base, integrity: sha256Hex(canonicalStringify(base)) };
}

export type RhythmDecodeResult =
  | { ok: true; slice: RhythmSaveSlice }
  | { ok: false; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function decodeRhythmSaveSlice(raw: unknown, db: RhythmDatabase): RhythmDecodeResult {
  let value: unknown = raw;
  if (typeof raw === 'string' || raw instanceof Uint8Array) {
    try {
      value = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch (err) {
      return fail(RHYTHM_SAVE_ERR.BAD_JSON, `rhythm save slice is not valid JSON (${(err as Error).message})`);
    }
  }
  if (!isRecord(value)) return fail(RHYTHM_SAVE_ERR.NOT_OBJECT, 'rhythm save slice is not an object');
  if (value['format'] !== 1) {
    return fail(RHYTHM_SAVE_ERR.BAD_FORMAT, `rhythm save slice format ${String(value['format'])} unsupported (expected 1)`);
  }
  const { integrity, ...rest } = value;
  if (typeof integrity !== 'string' || integrity.length === 0) {
    return fail(RHYTHM_SAVE_ERR.INTEGRITY_MISSING, 'rhythm save slice missing integrity hash');
  }
  if (sha256Hex(canonicalStringify(rest)) !== integrity) {
    return fail(RHYTHM_SAVE_ERR.INTEGRITY_MISMATCH, 'rhythm save slice integrity hash mismatch (corrupt or tampered save)');
  }
  const slice = structuredClone(value) as unknown as RhythmSaveSlice;
  const snap = slice.snapshot;
  if (!isRecord(snap) || snap.version !== 1 || !isRecord(snap.world) || !isRecord(snap.session)
    || typeof snap.hash !== 'string') {
    return fail(RHYTHM_SAVE_ERR.SNAPSHOT_INVALID, 'rhythm save slice snapshot is malformed');
  }
  const { hash, ...snapPayload } = snap;
  if (sha256Hex(canonicalStringify(snapPayload)) !== hash) {
    return fail(RHYTHM_SAVE_ERR.SNAPSHOT_TAMPERED, 'rhythm save slice snapshot payload hash mismatch (edited after capture)');
  }
  const session = snap.session;
  if (!Number.isInteger(session.step) || session.step < 0
    || !Number.isInteger(session.cmdSeq) || session.cmdSeq < 0
    || !Number.isInteger(session.timeUs) || session.timeUs < 0
    || !Array.isArray(session.inputLog)) {
    return fail(RHYTHM_SAVE_ERR.SNAPSHOT_INVALID, 'rhythm save slice session counters malformed');
  }
  for (const [i, entry] of session.inputLog.entries()) {
    if (!isRecord(entry) || !Number.isInteger(entry['step']) || !Number.isInteger(entry['horizonUs'])
      || !Array.isArray(entry['inputs'])) {
      return fail(RHYTHM_SAVE_ERR.SNAPSHOT_INVALID, `rhythm save slice inputLog[${i}] malformed`);
    }
  }
  const worldIssues = validateRhythmWorld(snap.world);
  if (worldIssues.length > 0) {
    return fail(RHYTHM_SAVE_ERR.WORLD_INVALID, `rhythm save slice world invalid: ${worldIssues.slice(0, 3).join('; ')}`);
  }
  if (!snap.world.database
    || rhythmDatabaseFingerprint(snap.world.database) !== rhythmDatabaseFingerprint(db)) {
    return fail(RHYTHM_SAVE_ERR.DATABASE_MISMATCH, 'rhythm save slice database does not match the scene database (slice from another dataset)');
  }
  const play = snap.world.play;
  const expectedPlayHash = play ? rhythmPlayHash(play) : null;
  if (snap.playHash !== expectedPlayHash) {
    return fail(RHYTHM_SAVE_ERR.SNAPSHOT_TAMPERED, 'rhythm save slice playHash does not match the snapshot play state');
  }
  if (play && play.lastStep > session.step) {
    return fail(RHYTHM_SAVE_ERR.INCOHERENT, `rhythm save slice play lastStep ${play.lastStep} exceeds session step ${session.step}`);
  }
  const loggedInputs = session.inputLog.reduce((acc, e) => acc + e.inputs.length, 0);
  if (play && loggedInputs !== play.inputs.length) {
    return fail(RHYTHM_SAVE_ERR.INCOHERENT, `rhythm save slice input log carries ${loggedInputs} inputs, play state has ${play.inputs.length}`);
  }
  return { ok: true, slice };
}
