// F8 script graph node search: ranked search over the real node
// registry by type, title, category, description, capability,
// parameter names and derived keywords. Permission-aware: nodes
// whose capability is not declared by the graph are flagged, never
// hidden (the author decides; the compiler remains the gate).
import { NODE_DEFS, type NodeCategory, type NodeDef } from './graph.js';

export interface NodeSearchResult {
  def: NodeDef;
  score: number;
  /** Fields that matched, for UI highlighting/explanation. */
  matchedFields: string[];
  /** True when the graph may use this node without new permissions. */
  permissionOk: boolean;
  /** Capability the graph must declare, when permissionOk is false. */
  missingCapability?: string | undefined;
}

export interface NodeSearchOptions {
  permissions?: string[];
  category?: NodeCategory;
  limit?: number;
}

/** Derived searchable keywords for a node definition. */
export function nodeKeywords(def: NodeDef): string[] {
  const words = new Set<string>();
  const add = (s: string) => {
    for (const w of s.toLowerCase().split(/[^a-z0-9]+/)) if (w) words.add(w);
  };
  add(def.type);
  add(def.title);
  add(def.category);
  if (def.capability) add(def.capability);
  if (def.eventType) add(def.eventType);
  for (const p of def.params) add(p.name);
  for (const p of def.inputs) add(p.name);
  for (const p of def.outputs) add(p.name);
  // Camel-case segments of the type's local name (e.g. playSfx -> play, sfx).
  const local = def.type.split('.').pop() ?? '';
  for (const w of local.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(' ')) if (w) words.add(w);
  return [...words];
}

function tokenize(query: string): string[] {
  return query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

export function searchNodes(query: string, opts: NodeSearchOptions = {}): NodeSearchResult[] {
  const tokens = tokenize(query);
  const permissions = new Set(opts.permissions ?? []);
  const results: NodeSearchResult[] = [];
  for (const def of NODE_DEFS) {
    if (opts.category && def.category !== opts.category) continue;
    const permissionOk = !def.capability || permissions.has(def.capability);
    if (tokens.length === 0) {
      results.push({ def, score: 0, matchedFields: [], permissionOk, missingCapability: permissionOk ? undefined : def.capability });
      continue;
    }
    const typeLc = def.type.toLowerCase();
    const titleLc = def.title.toLowerCase();
    const descLc = (def.description ?? '').toLowerCase();
    const keywords = nodeKeywords(def);
    let score = 0;
    const matched = new Set<string>();
    let allMatched = true;
    for (const tok of tokens) {
      let tokScore = 0;
      if (typeLc === tok) { tokScore = Math.max(tokScore, 100); matched.add('type'); }
      else if (typeLc.includes(tok)) { tokScore = Math.max(tokScore, 60); matched.add('type'); }
      if (titleLc.startsWith(tok)) { tokScore = Math.max(tokScore, 80); matched.add('title'); }
      else if (titleLc.includes(tok)) { tokScore = Math.max(tokScore, 50); matched.add('title'); }
      if (keywords.some((k) => k === tok)) { tokScore = Math.max(tokScore, 40); matched.add('keyword'); }
      else if (keywords.some((k) => k.startsWith(tok))) { tokScore = Math.max(tokScore, 25); matched.add('keyword'); }
      if (def.category === tok) { tokScore = Math.max(tokScore, 30); matched.add('category'); }
      if (descLc.includes(tok)) { tokScore = Math.max(tokScore, 15); matched.add('description'); }
      if (tokScore === 0) { allMatched = false; break; }
      score += tokScore;
    }
    if (!allMatched) continue;
    results.push({ def, score, matchedFields: [...matched], permissionOk, missingCapability: permissionOk ? undefined : def.capability });
  }
  results.sort((a, b) => b.score - a.score || a.def.type.localeCompare(b.def.type));
  return opts.limit ? results.slice(0, opts.limit) : results;
}
