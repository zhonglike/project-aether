// F1 Hierarchy search/filter (pure, view-only): matches entities by
// name, component types, tags, layer and id. Ancestors of matches are
// kept as context rows so the tree stays readable. Filtering never
// touches scene state, selection, or the M0 pipeline.
import type { EntityData } from '@aether/engine-core';

export interface HierarchyRow {
  entity: EntityData;
  depth: number;
  /** True when the row itself matches the query (false = ancestor context). */
  matched: boolean;
}

function tokens(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function matchEntity(e: EntityData, query: string): boolean {
  const toks = tokens(query);
  if (toks.length === 0) return true;
  const haystacks = [
    e.name.toLowerCase(),
    e.id.toLowerCase(),
    (e.layer ?? 'Default').toLowerCase(),
    ...Object.keys(e.components).map((c) => c.toLowerCase()),
    ...e.tags.map((t) => t.toLowerCase()),
  ];
  return toks.every((tok) => haystacks.some((h) => h.includes(tok)));
}

/** Flatten the entity tree, keeping matches plus their ancestor chain. */
export function filterHierarchy(entities: Record<string, EntityData>, query: string): HierarchyRow[] {
  const byParent = new Map<string | null, EntityData[]>();
  for (const e of Object.values(entities)) {
    const list = byParent.get(e.parentId) ?? [];
    list.push(e);
    byParent.set(e.parentId, list);
  }
  const filtering = tokens(query).length > 0;
  const rows: HierarchyRow[] = [];
  const walk = (parentId: string | null, depth: number): boolean => {
    let anyVisible = false;
    for (const e of (byParent.get(parentId) ?? []).sort((a, b) => a.name.localeCompare(b.name))) {
      const matched = matchEntity(e, query);
      const rowIndex = rows.length;
      rows.push({ entity: e, depth, matched });
      const childVisible = walk(e.id, depth + 1);
      if (!filtering || matched || childVisible) {
        anyVisible = true;
      } else {
        rows.splice(rowIndex, 1);
      }
    }
    return anyVisible;
  };
  walk(null, 0);
  return rows;
}
