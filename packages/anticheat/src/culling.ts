// G13-Core visibility culling: hidden entities are removed from outbound
// payloads before send (AC-04/AC-20). The game registers visibility
// semantics; the engine performs the stripping and the leak scan.

export type Visibility = 'visible' | 'hidden' | 'partial';

export interface CullableEntity { id: string; [key: string]: unknown }

/**
 * Filter entities for one viewer. Hidden entities are omitted entirely;
 * partial entities keep only `id` plus whitelisted fields.
 */
export function cullEntities<T extends CullableEntity>(
  entities: readonly T[],
  viewerId: string,
  visibilityOf: (viewerId: string, entity: T) => Visibility,
  partialFields?: (entity: T) => readonly string[],
): T[] {
  const out: T[] = [];
  for (const e of entities) {
    const v = visibilityOf(viewerId, e);
    if (v === 'hidden') continue;
    if (v === 'partial') {
      const keep = new Set<string>(['id', ...(partialFields ? partialFields(e) : [])]);
      const slim: Record<string, unknown> = {};
      for (const k of Object.keys(e)) if (keep.has(k)) slim[k] = e[k];
      out.push(slim as T);
    } else {
      out.push(e);
    }
  }
  return out;
}

export interface LeakSpec {
  /** Entity ids that must not appear anywhere in the payload. */
  forbiddenIds?: readonly string[];
  /** Field names that must not appear on any object in the payload. */
  forbiddenFields?: readonly string[];
  /** Exact string values (e.g. seeds, hidden names) that must not appear. */
  forbiddenValues?: readonly string[];
}

/** Deep-scan an outbound payload for hidden-entity leakage. Returns leak descriptions ([] = clean). */
export function scanForLeaks(payload: unknown, spec: LeakSpec): string[] {
  const leaks: string[] = [];
  const ids = new Set(spec.forbiddenIds ?? []);
  const fields = new Set(spec.forbiddenFields ?? []);
  const values = new Set(spec.forbiddenValues ?? []);
  const seen = new Set<unknown>();
  const walk = (node: unknown, path: string): void => {
    if (node === null || typeof node !== 'object') {
      if (typeof node === 'string' && values.has(node)) leaks.push(`${path}:forbidden-value`);
      return;
    }
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, `${path}[${idx}]`));
      return;
    }
    const obj = node as Record<string, unknown>;
    if (typeof obj['id'] === 'string' && ids.has(obj['id'])) leaks.push(`${path}:forbidden-id:${obj['id']}`);
    if (typeof obj['entityId'] === 'string' && ids.has(obj['entityId'])) leaks.push(`${path}:forbidden-entityId:${obj['entityId']}`);
    for (const [k, v] of Object.entries(obj)) {
      if (fields.has(k)) leaks.push(`${path}.${k}:forbidden-field`);
      walk(v, `${path}.${k}`);
    }
  };
  walk(payload, '$');
  return leaks;
}

/**
 * Strip hidden-entity references from a frame-like object: removes array
 * items whose id/entityId is hidden and deletes named fields. Returns a
 * new object; the input is not mutated.
 */
export function cullFrame<T extends Record<string, unknown>>(
  frame: T,
  hiddenIds: ReadonlySet<string>,
  stripFields: readonly string[] = [],
): T {
  const strip = new Set(stripFields);
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      return node
        .filter((item) => {
          if (item !== null && typeof item === 'object') {
            const o = item as Record<string, unknown>;
            if (typeof o['id'] === 'string' && hiddenIds.has(o['id'])) return false;
            if (typeof o['entityId'] === 'string' && hiddenIds.has(o['entityId'])) return false;
            if (typeof o['playerId'] === 'string' && hiddenIds.has(o['playerId'])) return false;
          }
          return true;
        })
        .map(walk);
    }
    if (node !== null && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (strip.has(k)) continue;
        out[k] = walk(v);
      }
      return out;
    }
    return node;
  };
  return walk(frame) as T;
}
