// G1 RPG save slice: the RPG portion of a game save. The slice is
// a self-contained, integrity-hashed snapshot of everything that
// must survive save/load exactly: actor progression, the full
// item-instance registry (including terminal audit records), shop
// stock, ledger sequence, an in-progress battle (logic state +
// deterministic RNG state), per-scene defeated-enemy despawn
// state, and the player's position.
//
// Mid-battle save semantics (bridge #34 requirement 5): a save
// taken at any moment stores the battle's turn-atomic logic state
// exactly as persisted by the last rpg.battleAction command —
// player turn, enemy turn, post-status-tick, and
// terminal-but-unsettled phases are all valid save points because
// every persisted battle state is a logic boundary. Presentation
// (animation) state is never saved; on load the UI re-renders
// from logic state and no completed settlement re-executes
// (settled/settleTxId travel inside the slice).
import {
  canonicalStringify, sha256Hex, validateRpgActor, validateRpgBattle,
  validateRpgWorld, type LedgerEntry, type RpgActorData, type RpgBattleData,
  type RpgDatabase, type ItemInstance, type RpgWorldState,
} from '@aether/engine-core';

export interface RpgSaveSlice {
  format: 1;
  leaderEntityId: string;
  actor: RpgActorData;
  battle: RpgBattleData | null;
  instances: Record<string, ItemInstance>;
  shopStock: Record<string, Record<string, number | null>>;
  nextInstanceSeq: number;
  ledgerSeq: number;
  /** Full ledger entries (capped at LEDGER_CAP by the core) so the
   *  audit trail survives save/load exactly. */
  ledger: LedgerEntry[];
  ledgerPruned: number;
  defeatGoldLossPct: number;
  /** sceneId -> enemy entity ids already defeated (despawned). */
  defeatedByScene: Record<string, string[]>;
  playerPos: { sceneId: string; x: number; y: number } | null;
  /** sha256 of the canonical payload without this field. */
  integrity: string;
}

export interface RpgSaveInput {
  leaderEntityId: string;
  actor: RpgActorData;
  battle: RpgBattleData | null;
  world: RpgWorldState;
  defeatedByScene: Record<string, string[]>;
  playerPos: { sceneId: string; x: number; y: number } | null;
}

function payloadOf(slice: Omit<RpgSaveSlice, 'integrity'>): string {
  return canonicalStringify(slice);
}

export function encodeRpgSaveSlice(input: RpgSaveInput): RpgSaveSlice {
  const base: Omit<RpgSaveSlice, 'integrity'> = {
    format: 1,
    leaderEntityId: input.leaderEntityId,
    actor: structuredClone(input.actor),
    battle: input.battle ? structuredClone(input.battle) : null,
    instances: structuredClone(input.world.instances),
    shopStock: structuredClone(input.world.shopStock),
    nextInstanceSeq: input.world.nextInstanceSeq,
    ledgerSeq: input.world.ledgerSeq,
    ledger: structuredClone(input.world.ledger),
    ledgerPruned: input.world.ledgerPruned,
    defeatGoldLossPct: input.world.defeatGoldLossPct,
    defeatedByScene: structuredClone(input.defeatedByScene),
    playerPos: input.playerPos ? { ...input.playerPos } : null,
  };
  return { ...base, integrity: sha256Hex(payloadOf(base)) };
}

export type DecodeResult =
  | { ok: true; slice: RpgSaveSlice }
  | { ok: false; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Decode and fully validate a save slice against the scene's
 * database. Any defect — structural, integrity hash, dangling
 * definition references, incoherent registry/battle state — is an
 * explicit named error; the caller must refuse the load and keep
 * the live state untouched. Nothing is guessed or repaired.
 */
export function decodeRpgSaveSlice(raw: unknown, db: RpgDatabase): DecodeResult {
  if (!isRecord(raw)) return { ok: false, error: 'RPG save slice is not an object' };
  if (raw['format'] !== 1) return { ok: false, error: `RPG save slice format ${String(raw['format'])} unsupported (expected 1)` };
  const { integrity, ...rest } = raw as Record<string, unknown>;
  if (typeof integrity !== 'string') return { ok: false, error: 'RPG save slice missing integrity hash' };
  const computed = sha256Hex(canonicalStringify(rest));
  if (computed !== integrity) {
    return { ok: false, error: 'RPG save slice integrity hash mismatch (corrupt or tampered save)' };
  }
  const slice = raw as unknown as RpgSaveSlice;
  if (typeof slice.leaderEntityId !== 'string' || !slice.leaderEntityId) {
    return { ok: false, error: 'RPG save slice missing leaderEntityId' };
  }
  if (!isRecord(slice.actor)) return { ok: false, error: 'RPG save slice missing actor' };
  if (!isRecord(slice.instances)) return { ok: false, error: 'RPG save slice missing instances' };
  if (!isRecord(slice.shopStock)) return { ok: false, error: 'RPG save slice missing shopStock' };
  if (!isRecord(slice.defeatedByScene)) return { ok: false, error: 'RPG save slice missing defeatedByScene' };

  // Rebuild a world shell and run the same deep validation M0
  // applies on scene load — one validator, no drift.
  const world: RpgWorldState = {
    enabled: true,
    database: db,
    instances: slice.instances,
    shopStock: slice.shopStock,
    nextInstanceSeq: slice.nextInstanceSeq,
    ledgerSeq: slice.ledgerSeq,
    ledger: Array.isArray(slice.ledger) ? slice.ledger : [],
    ledgerPruned: slice.ledgerPruned,
    defeatGoldLossPct: slice.defeatGoldLossPct,
  };
  const errors: string[] = [];
  errors.push(...validateRpgWorld(world));
  errors.push(...validateRpgActor(db, world, slice.leaderEntityId, slice.actor as unknown as Record<string, unknown>));
  if (slice.battle !== null) {
    if (!isRecord(slice.battle)) return { ok: false, error: 'RPG save slice battle is malformed' };
    errors.push(...validateRpgBattle(db, slice.battle as unknown as Record<string, unknown>));
    // A settled battle must never be resurrected as unsettled:
    // validateRpgBattle already enforces settleTxId presence.
  }
  for (const [sceneId, ids] of Object.entries(slice.defeatedByScene)) {
    if (!Array.isArray(ids) || ids.some((i) => typeof i !== 'string')) {
      errors.push(`defeatedByScene['${sceneId}'] must be an array of entity ids`);
    }
  }
  if (slice.playerPos !== null) {
    const p = slice.playerPos as Record<string, unknown>;
    if (typeof p['sceneId'] !== 'string' || typeof p['x'] !== 'number' || typeof p['y'] !== 'number') {
      errors.push('playerPos must be {sceneId, x, y} or null');
    }
  }
  if (errors.length > 0) return { ok: false, error: `RPG save slice invalid: ${errors.slice(0, 5).join('; ')}` };
  return { ok: true, slice };
}

/** Apply a validated slice onto a world shell (registry + stock). */
export function worldFromSlice(slice: RpgSaveSlice, db: RpgDatabase): RpgWorldState {
  return {
    enabled: true,
    database: db,
    instances: structuredClone(slice.instances),
    shopStock: structuredClone(slice.shopStock),
    nextInstanceSeq: slice.nextInstanceSeq,
    ledgerSeq: slice.ledgerSeq,
    ledger: structuredClone(Array.isArray(slice.ledger) ? slice.ledger : []),
    ledgerPruned: slice.ledgerPruned,
    defeatGoldLossPct: slice.defeatGoldLossPct,
  };
}
