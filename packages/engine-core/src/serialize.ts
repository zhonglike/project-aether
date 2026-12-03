// Canonical serialization, hashing, and migration chain (ADR-002).
// Canonical form: JSON with recursively sorted object keys, so equal states
// hash equally regardless of insertion order.
import { AetherError, ERR } from './errors.js';
import { CURRENT_FORMAT_VERSION, type SceneData } from './scene.js';
import { sha256Hex } from './hash.js';

export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(canonicalStringify).join(',') + ']';
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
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
  return migrated as unknown as SceneData;
}

// ---- Migration chain -------------------------------------------------------
// Each step upgrades formatVersion N -> N+1. Migrations are pure functions on
// plain data; the store backs up the pre-migration file before persisting.

type Migration = (data: Record<string, unknown>) => Record<string, unknown>;

const MIGRATIONS: Record<number, Migration> = {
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
};

export function migrateToCurrent(data: Record<string, unknown>): Record<string, unknown> {
  let current = data;
  let version = typeof current['formatVersion'] === 'number' ? (current['formatVersion'] as number) : 0;
  while (version < CURRENT_FORMAT_VERSION) {
    const step = MIGRATIONS[version];
    if (!step) throw new AetherError(ERR.MIGRATION_FAILED, `no migration from formatVersion ${version}`, { version });
    current = step(current);
    version = current['formatVersion'] as number;
  }
  return current;
}
