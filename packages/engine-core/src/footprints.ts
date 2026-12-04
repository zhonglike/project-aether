// Server-authoritative footprints (R21-02). Canonical read/write scopes are
// derived by the Core Host from command type + params + current state.
// Client-declared scopes are advisory only.

export interface Rect { x0: number; z0: number; x1: number; z1: number }
export interface QueryPredicate { tag?: string; region?: Rect }

export type Scope =
  | { kind: 'entity'; entityId: string }
  | { kind: 'component'; entityId: string; componentType: string }
  | { kind: 'field'; entityId: string; componentType: string; field: string }
  | { kind: 'existence'; entityId: string }
  | { kind: 'hierarchy'; entityId: string }
  | { kind: 'collection'; name: string } // 'scene.entities' | 'tag:<tag>'
  | { kind: 'sceneSetting'; key: string }
  | { kind: 'terrainRegion'; rect: Rect }
  | { kind: 'spatial'; rect: Rect }
  | { kind: 'query'; predicate: QueryPredicate };

export interface Footprint { read: Scope[]; write: Scope[] }

/** Context for evaluating query/existence overlaps against entity facts. */
export interface OverlapContext {
  entityTags?: (entityId: string) => string[] | undefined;
  entityPosition?: (entityId: string) => { x: number; z: number } | undefined;
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x0 <= b.x1 && b.x0 <= a.x1 && a.z0 <= b.z1 && b.z0 <= a.z1;
}

function pointInRect(x: number, z: number, r: Rect): boolean {
  return x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;
}

function entityIdOf(s: Scope): string | null {
  switch (s.kind) {
    case 'entity': case 'component': case 'field': case 'existence': case 'hierarchy':
      return s.entityId;
    default:
      return null;
  }
}

/** Does write scope `w` potentially affect read/write scope `r`? Symmetric-safe. */
export function scopesOverlap(w: Scope, r: Scope, ctx: OverlapContext = {}): boolean {
  // Query predicates (negative reads / phantom conflicts).
  if (r.kind === 'query') return writeAffectsQuery(w, r.predicate, ctx);
  if (w.kind === 'query') return writeAffectsQuery(r, w.predicate, ctx);

  if (w.kind === 'sceneSetting' || r.kind === 'sceneSetting') {
    return w.kind === 'sceneSetting' && r.kind === 'sceneSetting' && w.key === r.key;
  }
  if (w.kind === 'terrainRegion' || r.kind === 'terrainRegion') {
    // Terrain writes conflict only with terrain reads/writes. Entity placement
    // depends on terrain via its terrainRegion READ scope, not via spatial.
    return w.kind === 'terrainRegion' && r.kind === 'terrainRegion' && rectsIntersect(w.rect, r.rect);
  }
  if (w.kind === 'spatial' || r.kind === 'spatial') {
    // Spatial (occupancy) scopes interact with query predicates (handled
    // above) and with per-entity position field scopes; two different
    // entities may share a cell, so spatial-vs-spatial is not a conflict.
    return false;
  }
  if (w.kind === 'collection' || r.kind === 'collection') {
    const c = w.kind === 'collection' ? w : (r as Extract<Scope, { kind: 'collection' }>);
    const other = w.kind === 'collection' ? r : w;
    if (c.name === 'scene.entities') return other.kind === 'existence';
    if (c.name.startsWith('tag:')) {
      const tag = c.name.slice(4);
      if (other.kind === 'existence') {
        const tags = ctx.entityTags?.(other.entityId);
        return tags === undefined || tags.includes(tag);
      }
      if (other.kind === 'field' && other.componentType === '@entity' && other.field === 'tags') return true;
      if (other.kind === 'entity') return true;
      return false;
    }
    return other.kind === 'collection' && other.name === c.name;
  }

  const wid = entityIdOf(w);
  const rid = entityIdOf(r);
  if (wid === null || rid === null || wid !== rid) return false;
  // Same entity from here.
  if (w.kind === 'entity' || r.kind === 'entity') return true;
  if (w.kind === 'existence' || r.kind === 'existence') return true;
  if (w.kind === 'hierarchy' || r.kind === 'hierarchy') {
    const other = w.kind === 'hierarchy' ? r : w;
    if (other.kind === 'hierarchy') return true;
    if (other.kind === 'field' && other.componentType === '@entity' && other.field === 'parentId') return true;
    return false;
  }
  // component/field pairs
  if (w.kind === 'component' && r.kind === 'component') return w.componentType === r.componentType;
  if (w.kind === 'component' && r.kind === 'field') return w.componentType === r.componentType;
  if (w.kind === 'field' && r.kind === 'component') return w.componentType === r.componentType;
  if (w.kind === 'field' && r.kind === 'field') return w.componentType === r.componentType && w.field === r.field;
  return false;
}

function writeAffectsQuery(w: Scope, pred: QueryPredicate, ctx: OverlapContext): boolean {
  if (w.kind === 'existence') {
    // Create/delete of an entity that matches (or could match) the predicate.
    if (pred.tag !== undefined) {
      const tags = ctx.entityTags?.(w.entityId);
      if (tags !== undefined && !tags.includes(pred.tag)) {
        // tag does not match; region may still match below
      } else if (tags !== undefined && tags.includes(pred.tag)) {
        return true;
      } else if (tags === undefined) {
        return true; // unknown: conservative
      }
    }
    if (pred.region !== undefined) {
      const pos = ctx.entityPosition?.(w.entityId);
      if (pos === undefined) return pred.tag === undefined;
      if (pointInRect(pos.x, pos.z, pred.region)) return true;
    }
    return pred.tag === undefined && pred.region === undefined;
  }
  if (w.kind === 'field' && w.componentType === '@entity' && w.field === 'tags') {
    return pred.tag !== undefined;
  }
  if (w.kind === 'spatial') {
    return pred.region !== undefined && rectsIntersect(w.rect, pred.region);
  }
  if (w.kind === 'entity') return true;
  if (w.kind === 'collection') {
    // scene.entities membership changes are carried by existence scopes;
    // tag collections affect only matching tag predicates.
    if (w.name.startsWith('tag:')) return pred.tag === w.name.slice(4);
    return false;
  }
  return false;
}

export function footprintOverlaps(a: Scope[], b: Scope[], ctx: OverlapContext = {}): Scope[] {
  const hits: Scope[] = [];
  for (const x of a) for (const y of b) if (scopesOverlap(x, y, ctx)) { hits.push(x); break; }
  return hits;
}

/** Is every scope in `canonical` covered by `declared` (declared is a superset)? */
export function isSuperset(declared: Scope[], canonical: Scope[]): boolean {
  return canonical.every((c) => declared.some((d) => scopeCovers(d, c)));
}

export function scopeCovers(outer: Scope, inner: Scope): boolean {
  if (outer.kind === 'entity' && entityIdOf(inner) === outer.entityId) return true;
  if (outer.kind === 'component' && inner.kind === 'field' && outer.entityId === inner.entityId && outer.componentType === inner.componentType) return true;
  if (outer.kind === 'terrainRegion' && inner.kind === 'terrainRegion') {
    return outer.rect.x0 <= inner.rect.x0 && outer.rect.z0 <= inner.rect.z0 && outer.rect.x1 >= inner.rect.x1 && outer.rect.z1 >= inner.rect.z1;
  }
  if (outer.kind === 'spatial' && inner.kind === 'spatial') {
    return outer.rect.x0 <= inner.rect.x0 && outer.rect.z0 <= inner.rect.z0 && outer.rect.x1 >= inner.rect.x1 && outer.rect.z1 >= inner.rect.z1;
  }
  return JSON.stringify(outer) === JSON.stringify(inner);
}

export function scopeToString(s: Scope): string {
  switch (s.kind) {
    case 'entity': return `entity(${s.entityId})`;
    case 'component': return `component(${s.entityId}.${s.componentType})`;
    case 'field': return `field(${s.entityId}.${s.componentType}.${s.field})`;
    case 'existence': return `existence(${s.entityId})`;
    case 'hierarchy': return `hierarchy(${s.entityId})`;
    case 'collection': return `collection(${s.name})`;
    case 'sceneSetting': return `sceneSetting(${s.key})`;
    case 'terrainRegion': return `terrain[${s.rect.x0},${s.rect.z0}..${s.rect.x1},${s.rect.z1}]`;
    case 'spatial': return `spatial[${s.rect.x0},${s.rect.z0}..${s.rect.x1},${s.rect.z1}]`;
    case 'query': return `query(${JSON.stringify(s.predicate)})`;
  }
}
