// G8 RTS save slice (2.3.0 U3): the match portion of a game
// save. A self-contained, integrity-hashed wrapper around the
// runtime session snapshot (core database + match state + session
// simulation state: separation offsets, stuck counters, pending
// projectiles, input log, events, rejections), so save/load
// restores the exact future sequence and never re-triggers a
// completed settlement. The slice is validated against the scene
// database on load: a slice captured on another dataset is
// refused by name.
//
// Decode never throws: every defect is a named refusal
// (RTS_SAVE_*) and the caller keeps live state untouched. Beyond
// the SHA-256 integrity hash, decode re-verifies the snapshot's
// own payload hash and matchHash and deep-validates the match
// state (validateRtsMatchState recomputes the gold ledger, baseHp
// and registry coherence), so a forged slice is rejected even
// with recomputed hashes. A decoded slice's snapshot is handed to
// RtsSession.restore(), which re-verifies everything again on
// the authoritative path before swapping live state.
import {
  canonicalStringify, hashRtsDatabase, hashRtsMatch, sha256Hex,
  validateRtsDatabase, validateRtsMatchState,
  type RtsDatabase, type RtsMatchState,
} from '@aether/engine-core';

/** Session event kinds (mirrors runtime RtsSessionEventKind). */
export type RtsSessionEventKindLike =
  | 'waveStarted' | 'enemySpawned' | 'towerFired' | 'enemyKilled' | 'enemyLeaked'
  | 'waveCleared' | 'matchWon' | 'matchLost' | 'paused' | 'resumed'
  | 'towerBuilt' | 'towerSold' | 'towerUpgraded' | 'stuck' | 'unstuck'
  | 'noPath' | 'repathed' | 'commandRejected' | 'settled';

/** Session snapshot shape (mirrors runtime RtsSnapshot). */
export interface RtsSnapshotData {
  version: 1;
  entityId: string;
  database: RtsDatabase;
  match: RtsMatchState;
  matchHash: string;
  session: {
    callCount: number;
    playerSeq: number;
    cmdSeq: number;
    offsets: Record<string, { x: number; y: number }>;
    stuckCounts: Record<string, number>;
    unstuckTimers: Record<string, number>;
    projectiles: Array<{
      towerId: string; targetId: string; damage: number;
      fireStep: number; hitStep: number;
    }>;
    noPathSeen: string[];
    inputLog: {
      totalCalls: number;
      entries: Array<{
        call: number; step: number; type: string;
        params: Record<string, unknown>; playerSeq: number;
      }>;
    };
    events: Array<{
      step: number; kind: RtsSessionEventKindLike;
      instanceId?: string; towerId?: string; cell?: number; message?: string;
    }>;
    rejections: Array<{ step: number; command: string; code: string; message: string; instanceId?: string }>;
  };
  /** SHA-256 of the canonical snapshot payload (everything above). */
  hash: string;
}

export interface RtsSaveSlice {
  format: 1;
  snapshot: RtsSnapshotData;
  /** sha256 of the canonical payload without this field. */
  integrity: string;
}

export const RTS_SAVE_ERR = {
  NOT_OBJECT: 'RTS_SAVE_NOT_OBJECT',
  BAD_FORMAT: 'RTS_SAVE_BAD_FORMAT',
  BAD_JSON: 'RTS_SAVE_BAD_JSON',
  INTEGRITY_MISSING: 'RTS_SAVE_INTEGRITY_MISSING',
  INTEGRITY_MISMATCH: 'RTS_SAVE_INTEGRITY_MISMATCH',
  SNAPSHOT_INVALID: 'RTS_SAVE_SNAPSHOT_INVALID',
  SNAPSHOT_TAMPERED: 'RTS_SAVE_SNAPSHOT_TAMPERED',
  DATABASE_MISMATCH: 'RTS_SAVE_DATABASE_MISMATCH',
  MATCH_INVALID: 'RTS_SAVE_MATCH_INVALID',
  LOG_INVALID: 'RTS_SAVE_LOG_INVALID',
  INCOHERENT: 'RTS_SAVE_INCOHERENT',
} as const;

function fail(code: string, detail: string): { ok: false; error: string } {
  return { ok: false, error: `${code}: ${detail}` };
}

export function encodeRtsSaveSlice(snapshot: RtsSnapshotData): RtsSaveSlice {
  const base: Omit<RtsSaveSlice, 'integrity'> = {
    format: 1,
    snapshot: structuredClone(snapshot),
  };
  return { ...base, integrity: sha256Hex(canonicalStringify(base)) };
}

export type RtsDecodeResult =
  | { ok: true; slice: RtsSaveSlice }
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
 * Decode + validate an RTS save slice. Accepts the slice object,
 * its JSON string, or UTF-8 bytes. `db` is the scene database
 * the slice will be installed into: the snapshot database must
 * hash-equal it (a slice from another dataset is refused). Any
 * defect returns a named error; nothing throws.
 */
export function decodeRtsSaveSlice(raw: unknown, db: RtsDatabase): RtsDecodeResult {
  let value: unknown = raw;
  if (typeof raw === 'string' || raw instanceof Uint8Array) {
    try {
      value = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch (err) {
      return fail(RTS_SAVE_ERR.BAD_JSON, `rts save slice is not valid JSON (${(err as Error).message})`);
    }
  }
  if (!isRecord(value)) return fail(RTS_SAVE_ERR.NOT_OBJECT, 'rts save slice is not an object');
  if (value['format'] !== 1) {
    return fail(RTS_SAVE_ERR.BAD_FORMAT, `rts save slice format ${String(value['format'])} unsupported (expected 1)`);
  }
  const { integrity, ...rest } = value;
  if (typeof integrity !== 'string' || integrity.length === 0) {
    return fail(RTS_SAVE_ERR.INTEGRITY_MISSING, 'rts save slice missing integrity hash');
  }
  if (sha256Hex(canonicalStringify(rest)) !== integrity) {
    return fail(RTS_SAVE_ERR.INTEGRITY_MISMATCH, 'rts save slice integrity hash mismatch (corrupt or tampered save)');
  }
  const slice = value as unknown as RtsSaveSlice;
  const snap = slice.snapshot;
  if (!isRecord(snap) || snap.version !== 1
    || typeof snap.entityId !== 'string' || snap.entityId.length === 0
    || !isRecord(snap.database) || !isRecord(snap.match)
    || typeof snap.matchHash !== 'string' || typeof snap.hash !== 'string'
    || !isRecord(snap.session)) {
    return fail(RTS_SAVE_ERR.SNAPSHOT_INVALID, 'rts save slice snapshot is malformed');
  }
  // The snapshot's own payload hash: catches edits whose author
  // recomputed the slice integrity but not the snapshot hash.
  const { hash, ...snapPayload } = snap;
  if (sha256Hex(canonicalStringify(snapPayload)) !== hash) {
    return fail(RTS_SAVE_ERR.SNAPSHOT_TAMPERED, 'rts save slice snapshot payload hash mismatch (edited after capture)');
  }
  const session = snap.session;
  for (const field of ['callCount', 'playerSeq', 'cmdSeq'] as const) {
    if (!isNonNegInt(session[field])) {
      return fail(RTS_SAVE_ERR.SNAPSHOT_INVALID, `rts save slice session.${field} invalid`);
    }
  }
  if (!isRecord(session.offsets)
    || Object.values(session.offsets).some((o) => !isRecord(o) || !isFiniteNumber(o['x']) || !isFiniteNumber(o['y']))) {
    return fail(RTS_SAVE_ERR.SNAPSHOT_INVALID, 'rts save slice session.offsets malformed');
  }
  for (const field of ['stuckCounts', 'unstuckTimers'] as const) {
    if (!isRecord(session[field]) || Object.values(session[field]).some((v) => !isNonNegInt(v))) {
      return fail(RTS_SAVE_ERR.SNAPSHOT_INVALID, `rts save slice session.${field} malformed`);
    }
  }
  if (!Array.isArray(session.projectiles)
    || session.projectiles.some((p) => !isRecord(p)
      || typeof p['towerId'] !== 'string' || typeof p['targetId'] !== 'string'
      || !isFiniteNumber(p['damage']) || (p['damage'] as number) <= 0
      || !isNonNegInt(p['fireStep']) || !isNonNegInt(p['hitStep'])
      || (p['hitStep'] as number) <= (p['fireStep'] as number))) {
    return fail(RTS_SAVE_ERR.SNAPSHOT_INVALID, 'rts save slice session.projectiles malformed');
  }
  if (!Array.isArray(session.noPathSeen) || session.noPathSeen.some((k) => typeof k !== 'string')) {
    return fail(RTS_SAVE_ERR.SNAPSHOT_INVALID, 'rts save slice session.noPathSeen malformed');
  }
  if (!Array.isArray(session.events)
    || session.events.some((e) => !isRecord(e) || !isNonNegInt(e['step']) || typeof e['kind'] !== 'string')) {
    return fail(RTS_SAVE_ERR.SNAPSHOT_INVALID, 'rts save slice session.events malformed');
  }
  if (!Array.isArray(session.rejections)
    || session.rejections.some((r) => !isRecord(r) || !isNonNegInt(r['step'])
      || typeof r['command'] !== 'string' || typeof r['code'] !== 'string'
      || typeof r['message'] !== 'string')) {
    return fail(RTS_SAVE_ERR.SNAPSHOT_INVALID, 'rts save slice session.rejections malformed');
  }
  // Input log shape + coherence with the session counters.
  const log = session.inputLog;
  if (!isRecord(log) || !isNonNegInt(log.totalCalls) || !Array.isArray(log.entries)) {
    return fail(RTS_SAVE_ERR.LOG_INVALID, 'rts save slice session.inputLog malformed');
  }
  if (log.totalCalls !== session.callCount) {
    return fail(RTS_SAVE_ERR.INCOHERENT,
      `rts save slice inputLog.totalCalls ${log.totalCalls} != session.callCount ${session.callCount}`);
  }
  let prevCall = 0;
  let maxPlayerSeq = 0;
  for (const [i, entry] of log.entries.entries()) {
    if (!isRecord(entry) || !isNonNegInt(entry['call']) || !isNonNegInt(entry['step'])
      || typeof entry['type'] !== 'string' || !(entry['type'] as string).startsWith('rts.')
      || !isRecord(entry['params']) || !isNonNegInt(entry['playerSeq'])) {
      return fail(RTS_SAVE_ERR.LOG_INVALID, `rts save slice inputLog.entries[${i}] malformed`);
    }
    if ((entry['call'] as number) < prevCall || (entry['call'] as number) > log.totalCalls) {
      return fail(RTS_SAVE_ERR.LOG_INVALID, `rts save slice inputLog.entries[${i}] call out of order or beyond totalCalls`);
    }
    prevCall = entry['call'] as number;
    if ((entry['playerSeq'] as number) > maxPlayerSeq) maxPlayerSeq = entry['playerSeq'] as number;
  }
  if (session.playerSeq !== maxPlayerSeq) {
    return fail(RTS_SAVE_ERR.INCOHERENT,
      `rts save slice session.playerSeq ${session.playerSeq} != max input playerSeq ${maxPlayerSeq}`);
  }
  if (session.cmdSeq < log.entries.length) {
    return fail(RTS_SAVE_ERR.INCOHERENT,
      `rts save slice session.cmdSeq ${session.cmdSeq} below recorded player inputs ${log.entries.length}`);
  }
  // Database identity: the slice must belong to this scene's dataset.
  const dbIssues = validateRtsDatabase(snap.database);
  if (dbIssues.length > 0) {
    return fail(RTS_SAVE_ERR.MATCH_INVALID, `rts save slice database invalid: ${dbIssues.slice(0, 3).map((i) => `${i.code}: ${i.message}`).join('; ')}`);
  }
  if (hashRtsDatabase(snap.database) !== hashRtsDatabase(db)) {
    return fail(RTS_SAVE_ERR.DATABASE_MISMATCH, 'rts save slice database does not match the scene database (slice from another dataset)');
  }
  if (hashRtsMatch(snap.match) !== snap.matchHash) {
    return fail(RTS_SAVE_ERR.SNAPSHOT_TAMPERED, 'rts save slice matchHash does not match the snapshot match state');
  }
  // Deep validation: recomputes ledger, baseHp, registry and
  // route coherence, so forged progress is rejected even with
  // recomputed hashes.
  const matchIssues = validateRtsMatchState(snap.match, snap.database);
  if (matchIssues.length > 0) {
    return fail(RTS_SAVE_ERR.MATCH_INVALID, `rts save slice match invalid: ${matchIssues.slice(0, 3).map((i) => `${i.code}: ${i.message}`).join('; ')}`);
  }
  // Session/match coherence: sim bookkeeping only ever references
  // living enemies and standing towers, and pending projectiles
  // land strictly in the future.
  const match = snap.match;
  const aliveIds = new Set(match.enemies.filter((e) => e.state === 'alive').map((e) => e.instanceId));
  const towerIds = new Set(match.towers.map((t) => t.instanceId));
  for (const field of ['offsets', 'stuckCounts', 'unstuckTimers'] as const) {
    for (const id of Object.keys(session[field])) {
      if (!aliveIds.has(id)) {
        return fail(RTS_SAVE_ERR.INCOHERENT, `rts save slice session.${field} references non-living enemy '${id}'`);
      }
    }
  }
  for (const p of session.projectiles) {
    if (!towerIds.has(p.towerId)) {
      return fail(RTS_SAVE_ERR.INCOHERENT, `rts save slice projectile references unknown tower '${p.towerId}'`);
    }
    if (!aliveIds.has(p.targetId)) {
      return fail(RTS_SAVE_ERR.INCOHERENT, `rts save slice projectile references non-living enemy '${p.targetId}'`);
    }
    if (p.hitStep <= match.step) {
      return fail(RTS_SAVE_ERR.INCOHERENT, `rts save slice projectile hitStep ${p.hitStep} is not after match step ${match.step}`);
    }
  }
  for (const e of session.events) {
    if (e.step > match.step) {
      return fail(RTS_SAVE_ERR.INCOHERENT, `rts save slice event step ${e.step} exceeds match step ${match.step}`);
    }
  }
  return { ok: true, slice };
}
