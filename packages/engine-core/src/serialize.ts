// Canonical serialization, hashing, and migration chain (ADR-002).
// Canonical form: JSON with recursively sorted object keys, so equal states
// hash equally regardless of insertion order.
import { AetherError, ERR } from './errors.js';
import { CURRENT_FORMAT_VERSION, type SceneData } from './scene.js';
import { sha256Hex } from './hash.js';
import {
  validateRpgWorld, validateRpgActor, validateRpgBattle, validateRpgNpc,
  validateRpgEnemy, type RpgWorldState,
} from './rpg.js';
import {
  validateCardsWorld, validateCardsSeat, deckDef, type CardsWorldState,
} from './cards.js';
import {
  validateRacingWorld, validateRacingEntry, vehicleDef, type RacingWorldState,
} from './racing.js';
import {
  validateRtsMatchComponent, RTS_ERR,
} from './rts.js';
import {
  validateVoxelWorldComponent, VOX_ERR,
} from './voxel.js';
import {
  validateRhythmWorld, type RhythmWorldState,
} from './rhythm.js';

export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(canonicalStringify).join(',') + ']';
  const obj = value as Record<string, unknown>;
  // JSON-round-trip stability (G14 fault-injection finding): undefined
  // object values must be skipped, exactly as JSON.stringify drops
  // them. Rendering them as null made WAL record hashes computed over
  // in-memory records (e.g. baseRevision: undefined) unverifiable
  // after the frame was persisted and re-parsed — every such scene
  // recovered as CORRUPTED_RECORD after a host restart.
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalStringify(obj[k])).join(',') + '}';
}

export function stateHash(scene: SceneData): string {
  return sha256Hex(canonicalStringify(scene));
}

export function serializeScene(scene: SceneData): string {
  return canonicalStringify(scene);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Parse + structurally validate a scene. Unknown keys are preserved verbatim. */
export function deserializeScene(json: string): SceneData {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new AetherError(ERR.VALIDATION, 'scene JSON is not parseable');
  }
  return validateSceneData(raw);
}

export function validateSceneData(raw: unknown): SceneData {
  if (!isRecord(raw)) throw new AetherError(ERR.VALIDATION, 'scene must be an object');
  const version = raw['formatVersion'];
  if (typeof version !== 'number') throw new AetherError(ERR.VALIDATION, 'scene.formatVersion missing');
  if (version > CURRENT_FORMAT_VERSION) {
    throw new AetherError(ERR.MIGRATION_FAILED, `scene formatVersion ${version} is newer than supported ${CURRENT_FORMAT_VERSION}`, { version });
  }
  const migrated = migrateToCurrent(raw);
  if (typeof migrated['sceneId'] !== 'string') throw new AetherError(ERR.VALIDATION, 'scene.sceneId missing');
  if (typeof migrated['name'] !== 'string') throw new AetherError(ERR.VALIDATION, 'scene.name missing');
  if (!isRecord(migrated['settings'])) migrated['settings'] = {};
  if (!isRecord(migrated['entities'])) throw new AetherError(ERR.VALIDATION, 'scene.entities missing');
  if (!isRecord(migrated['terrain'])) migrated['terrain'] = { heights: {} };
  const entities = migrated['entities'] as Record<string, unknown>;
  for (const [id, e] of Object.entries(entities)) {
    if (!isRecord(e)) throw new AetherError(ERR.VALIDATION, `entity ${id} must be an object`);
    if (e['id'] !== id) throw new AetherError(ERR.VALIDATION, `entity key ${id} does not match entity.id`);
    if (typeof e['name'] !== 'string') throw new AetherError(ERR.VALIDATION, `entity ${id}.name missing`);
    if (e['parentId'] !== null && typeof e['parentId'] !== 'string') throw new AetherError(ERR.VALIDATION, `entity ${id}.parentId invalid`);
    if (!Array.isArray(e['tags'])) e['tags'] = [];
    if (!isRecord(e['components'])) e['components'] = {};
  }
  // G1: RPG state gets deep validation on every scene load/restore —
  // a snapshot or backup carrying incoherent item ownership, phantom
  // equipment or unsettled quest records is refused, never guessed.
  const rpgSettings = (migrated['settings'] as Record<string, unknown>)['rpg'];
  const hasRpgComponents = Object.values(entities).some((e) => {
    const comps = (e as Record<string, unknown>)['components'] as Record<string, unknown>;
    return comps['RpgActor'] || comps['RpgBattle'] || comps['RpgNpc'] || comps['RpgEnemy'];
  });
  if (rpgSettings !== undefined || hasRpgComponents) {
    const errors: string[] = [];
    const world = (rpgSettings ?? null) as RpgWorldState | null;
    if (world) errors.push(...validateRpgWorld(world));
    const db = world?.database ?? null;
    for (const [id, e] of Object.entries(entities)) {
      const comps = (e as Record<string, unknown>)['components'] as Record<string, Record<string, unknown>>;
      if (comps['RpgActor']) errors.push(...validateRpgActor(db, world, id, comps['RpgActor']));
      if (comps['RpgBattle']) errors.push(...validateRpgBattle(db, comps['RpgBattle']));
      if (comps['RpgNpc']) errors.push(...validateRpgNpc(comps['RpgNpc']));
      if (comps['RpgEnemy']) errors.push(...validateRpgEnemy(db, comps['RpgEnemy']));
    }
    if (errors.length > 0) {
      throw new AetherError(ERR.VALIDATION, `invalid RPG state: ${errors.slice(0, 6).join('; ')}`, { errors });
    }
  }
  // G4: card match state gets the same deep validation on load —
  // incoherent zone ownership, duplicated instances or a broken
  // RNG state are refused, never guessed.
  const cardsSettings = (migrated['settings'] as Record<string, unknown>)['cards'];
  const hasCardsComponents = Object.values(entities).some((e) => {
    const comps = (e as Record<string, unknown>)['components'] as Record<string, unknown>;
    return comps['CardsSeat'];
  });
  if (cardsSettings !== undefined || hasCardsComponents) {
    const errors: string[] = [];
    const world = (cardsSettings ?? null) as CardsWorldState | null;
    if (world) errors.push(...validateCardsWorld(world));
    for (const [id, e] of Object.entries(entities)) {
      const comps = (e as Record<string, unknown>)['components'] as Record<string, Record<string, unknown>>;
      if (comps['CardsSeat']) {
        errors.push(...validateCardsSeat(comps['CardsSeat']).map((m) => `entity ${id}: ${m}`));
        const deckId = comps['CardsSeat']['deckId'];
        if (world?.database && typeof deckId === 'string' && deckId !== '' && !deckDef(world.database, deckId)) {
          errors.push(`entity ${id}: CardsSeat deck '${deckId}' not in cards database`);
        }
      }
    }
    if (errors.length > 0) {
      throw new AetherError(ERR.VALIDATION, `invalid cards state: ${errors.slice(0, 6).join('; ')}`, { errors });
    }
  }
  // G5: race state gets the same deep validation on load —
  // tampered lap times, forged finish order or checkpoint
  // progress that contradicts the lap arithmetic are refused.
  const racingSettings = (migrated['settings'] as Record<string, unknown>)['racing'];
  const hasRacingComponents = Object.values(entities).some((e) => {
    const comps = (e as Record<string, unknown>)['components'] as Record<string, unknown>;
    return comps['RacingEntry'];
  });
  if (racingSettings !== undefined || hasRacingComponents) {
    const errors: string[] = [];
    const world = (racingSettings ?? null) as RacingWorldState | null;
    if (world) errors.push(...validateRacingWorld(world));
    for (const [id, e] of Object.entries(entities)) {
      const comps = (e as Record<string, unknown>)['components'] as Record<string, Record<string, unknown>>;
      if (comps['RacingEntry']) {
        errors.push(...validateRacingEntry(comps['RacingEntry']).map((m) => `entity ${id}: ${m}`));
        const vehicleId = comps['RacingEntry']['vehicleId'];
        if (world?.database && typeof vehicleId === 'string' && vehicleId !== '' && !vehicleDef(world.database, vehicleId)) {
          errors.push(`entity ${id}: RacingEntry vehicle '${vehicleId}' not in racing database`);
        }
      }
    }
    if (errors.length > 0) {
      throw new AetherError(ERR.VALIDATION, `invalid racing state: ${errors.slice(0, 6).join('; ')}`, { errors });
    }
  }
  // G8: RTS match state gets the same deep validation on load —
  // the RtsMatch component's database and match state are
  // recomputed end to end (ledger conservation, registry
  // uniqueness, terminal irreversibility, route validity), so a
  // forged gold balance or resurrected enemy is refused, never
  // guessed. Exactly one RtsMatch anchor may exist per scene.
  const rtsAnchorIds = Object.entries(entities)
    .filter(([, e]) => ((e as Record<string, unknown>)['components'] as Record<string, unknown>)['RtsMatch'])
    .map(([id]) => id);
  if (rtsAnchorIds.length > 0) {
    const errors: string[] = [];
    if (rtsAnchorIds.length > 1) {
      errors.push(`${RTS_ERR.DUPLICATE_MATCH}: scene carries ${rtsAnchorIds.length} RtsMatch components (${rtsAnchorIds.join(', ')}); exactly one match authority is allowed`);
    }
    for (const id of rtsAnchorIds) {
      const comps = (entities[id] as Record<string, unknown>)['components'] as Record<string, unknown>;
      for (const iss of validateRtsMatchComponent(comps['RtsMatch'])) {
        errors.push(`entity ${id}: ${iss.code}: ${iss.message}`);
      }
    }
    if (errors.length > 0) {
      throw new AetherError(ERR.VALIDATION, `invalid rts state: ${errors.slice(0, 6).join('; ')}`, { errors });
    }
  }
  // G6: voxel world state gets the same deep validation on
  // load — the VoxelWorld component's database and every
  // edited chunk record are recomputed end to end (seed
  // fingerprint, payload canonicality, SHA-256 checksum,
  // palette membership, session ledger), so a forged chunk
  // is refused by name and the load fails closed. Exactly
  // one VoxelWorld anchor may exist per scene.
  const voxelAnchorIds = Object.entries(entities)
    .filter(([, e]) => ((e as Record<string, unknown>)['components'] as Record<string, unknown>)['VoxelWorld'])
    .map(([id]) => id);
  if (voxelAnchorIds.length > 0) {
    const errors: string[] = [];
    if (voxelAnchorIds.length > 1) {
      errors.push(`${VOX_ERR.DUPLICATE_WORLD}: scene carries ${voxelAnchorIds.length} VoxelWorld components (${voxelAnchorIds.join(', ')}); exactly one voxel authority is allowed`);
    }
    for (const id of voxelAnchorIds) {
      const comps = (entities[id] as Record<string, unknown>)['components'] as Record<string, unknown>;
      for (const iss of validateVoxelWorldComponent(comps['VoxelWorld'])) {
        errors.push(`entity ${id}: ${iss.code}: ${iss.message}`);
      }
    }
    if (errors.length > 0) {
      throw new AetherError(ERR.VALIDATION, `invalid voxel state: ${errors.slice(0, 6).join('; ')}`, { errors });
    }
  }
  // G10: rhythm state gets the same deep validation on load —
  // judgements and settlement are recomputed from the recorded
  // input log end to end, so a forged score or settlement is
  // refused by name and the load fails closed.
  const rhythmSettings = (migrated['settings'] as Record<string, unknown>)['rhythm'];
  if (rhythmSettings !== undefined) {
    const errors = validateRhythmWorld(rhythmSettings as RhythmWorldState);
    if (errors.length > 0) {
      throw new AetherError(ERR.VALIDATION, `invalid rhythm state: ${errors.slice(0, 6).join('; ')}`, { errors });
    }
  }
  return migrated as unknown as SceneData;
}

// ---- Migration chain -------------------------------------------------------
// Each step upgrades formatVersion N -> N+1. Migrations are pure functions on
// plain data; the store backs up the pre-migration file before persisting.

export type SceneMigration = (data: Record<string, unknown>) => Record<string, unknown>;

/**
 * Scene format migration steps (M18): step N upgrades formatVersion N -> N+1.
 * Exported so the versioning framework can register them with ids, audit
 * records and failure-safe execution; `migrateToCurrent` remains the direct
 * in-memory chain used by deserialization.
 */
export const SCENE_MIGRATIONS: Record<number, SceneMigration> = {
  // v0 (pre-release legacy): entities as array, no settings/terrain.
  0: (data) => {
    const out: Record<string, unknown> = { ...data };
    const arr = Array.isArray(data['entities']) ? (data['entities'] as unknown[]) : [];
    const map: Record<string, unknown> = {};
    for (const e of arr) {
      if (isRecord(e) && typeof e['id'] === 'string') map[e['id']] = e;
    }
    out['entities'] = map;
    if (!isRecord(out['settings'])) out['settings'] = {};
    if (!isRecord(out['terrain'])) out['terrain'] = { heights: {} };
    out['formatVersion'] = 1;
    return out;
  },
  // v1 -> v2: sparse terrain heights become a tiled heightfield grid (M1).
  1: (data) => {
    const out: Record<string, unknown> = { ...data };
    const terrain: Record<string, unknown> = isRecord(out['terrain']) ? { ...(out['terrain'] as Record<string, unknown>) } : { heights: {} };
    const sparse = isRecord(terrain['heights']) ? (terrain['heights'] as Record<string, unknown>) : {};
    const entries = Object.entries(sparse).filter(([, v]) => typeof v === 'number');
    if (entries.length > 0 && !isRecord(terrain['grid'])) {
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (const [k] of entries) {
        const [xs, zs] = k.split(',');
        const x = parseInt(xs ?? '', 10), z = parseInt(zs ?? '', 10);
        if (Number.isNaN(x) || Number.isNaN(z)) continue;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
      if (minX !== Infinity) {
        const width = maxX - minX + 1, depth = maxZ - minZ + 1;
        const tileSize = 32;
        const tiles: Record<string, number[]> = {};
        for (let tz = 0; tz < Math.ceil(depth / tileSize); tz++) {
          for (let tx = 0; tx < Math.ceil(width / tileSize); tx++) {
            const w = Math.min(tileSize, width - tx * tileSize);
            const d = Math.min(tileSize, depth - tz * tileSize);
            tiles[`${tx},${tz}`] = new Array(w * d).fill(0);
          }
        }
        for (const [k, v] of entries) {
          const [xs, zs] = k.split(',');
          const x = parseInt(xs ?? '', 10) - minX, z = parseInt(zs ?? '', 10) - minZ;
          if (Number.isNaN(x) || Number.isNaN(z)) continue;
          const tx = Math.floor(x / tileSize), tz = Math.floor(z / tileSize);
          const w = Math.min(tileSize, width - tx * tileSize);
          tiles[`${tx},${tz}`]![(z - tz * tileSize) * w + (x - tx * tileSize)] = v as number;
        }
        terrain['grid'] = { width, depth, cellSize: 1, originX: minX, originZ: minZ, tileSize, tiles };
        terrain['heights'] = {};
      }
    }
    out['terrain'] = terrain;
    out['formatVersion'] = 2;
    return out;
  },
};

export function migrateToCurrent(data: Record<string, unknown>): Record<string, unknown> {
  let current = data;
  let version = typeof current['formatVersion'] === 'number' ? (current['formatVersion'] as number) : 0;
  while (version < CURRENT_FORMAT_VERSION) {
    const step = SCENE_MIGRATIONS[version];
    if (!step) throw new AetherError(ERR.MIGRATION_FAILED, `no migration from formatVersion ${version}`, { version });
    current = step(current);
    version = current['formatVersion'] as number;
  }
  return current;
}
