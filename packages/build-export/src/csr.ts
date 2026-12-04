// Canonical Semantic Representation (CSR) for export equivalence (review
// #16): stable entity IDs, component types/versions, key attributes,
// hierarchy/transforms, asset refs + content hashes, script graph
// structure, physics/interaction config. Comparison is normalized — never
// raw JSON hash equality.
import { canonicalStringify, sha256Hex, type SceneData } from '@aether/engine-core';
import { hashObject } from './manifest.js';

export interface CsrEntity {
  id: string;
  name: string;
  parentId: string | null;
  components: Record<string, Record<string, unknown>>;
}

export interface Csr {
  csrVersion: 1;
  sceneId: string;
  formatVersion: number;
  entities: CsrEntity[];
  terrainHash: string;
  assetRefs: { assetId: string; contentHash: string }[];
  graphs: { graphId: string; planHash?: string; nodeCount: number; nodeTypes: string[] }[];
  settings: Record<string, unknown>;
}

const FLOAT_TOL = 1e-6;

function normalizeValue(v: unknown): unknown {
  if (typeof v === 'number') return Math.round(v / FLOAT_TOL) * FLOAT_TOL;
  if (Array.isArray(v)) return v.map(normalizeValue);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().map((k) => [k, normalizeValue(o[k])]));
  }
  return v;
}

export function buildCsr(scene: SceneData, assetHashes: Map<string, string>, graphs: { graphId: string; planHash?: string; nodes: { type: string }[] }[]): Csr {
  const entities: CsrEntity[] = Object.values(scene.entities)
    .map((e) => ({ id: e.id, name: e.name, parentId: e.parentId, components: normalizeValue(e.components) as Record<string, Record<string, unknown>> }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const assetIds = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (typeof val === 'string' && /assetId$/i.test(k) && val) assetIds.add(val);
        else walk(val);
      }
    }
  };
  entities.forEach((e) => walk(e.components));
  return {
    csrVersion: 1,
    sceneId: scene.sceneId,
    formatVersion: scene.formatVersion,
    entities,
    terrainHash: sha256Hex(canonicalStringify(scene.terrain)),
    assetRefs: [...assetIds].sort().map((id) => ({ assetId: id, contentHash: assetHashes.get(id) ?? 'missing' })),
    graphs: graphs.map((g) => ({ graphId: g.graphId, ...(g.planHash ? { planHash: g.planHash } : {}), nodeCount: g.nodes.length, nodeTypes: [...new Set(g.nodes.map((n) => n.type))].sort() })).sort((a, b) => a.graphId.localeCompare(b.graphId)),
    settings: normalizeValue(scene.settings) as Record<string, unknown>,
  };
}

export function csrHash(csr: Csr): string { return hashObject(csr); }

export interface CsrDiff {
  equivalent: boolean;
  missingEntities: string[];
  extraEntities: string[];
  changedEntities: { id: string; fields: string[] }[];
  assetMismatches: { assetId: string; a: string; b: string }[];
  graphMismatches: string[];
  terrainEqual: boolean;
}

function diffFields(a: Record<string, unknown>, b: Record<string, unknown>, prefix: string, out: string[]): void {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const va = a[k], vb = b[k];
    if (canonicalStringify(va) === canonicalStringify(vb)) continue;
    if (va && vb && typeof va === 'object' && typeof vb === 'object' && !Array.isArray(va) && !Array.isArray(vb)) {
      diffFields(va as Record<string, unknown>, vb as Record<string, unknown>, `${prefix}${k}.`, out);
    } else out.push(`${prefix}${k}`);
  }
}

/** G1: structural equivalence of two CSRs (normalized comparison). */
export function compareCsr(a: Csr, b: Csr): CsrDiff {
  const aBy = new Map(a.entities.map((e) => [e.id, e]));
  const bBy = new Map(b.entities.map((e) => [e.id, e]));
  const missingEntities = [...aBy.keys()].filter((id) => !bBy.has(id)).sort();
  const extraEntities = [...bBy.keys()].filter((id) => !aBy.has(id)).sort();
  const changedEntities: CsrDiff['changedEntities'] = [];
  for (const [id, ea] of aBy) {
    const eb = bBy.get(id);
    if (!eb) continue;
    const fields: string[] = [];
    if (ea.name !== eb.name) fields.push('name');
    if (ea.parentId !== eb.parentId) fields.push('parentId');
    diffFields(ea.components, eb.components, 'components.', fields);
    if (fields.length) changedEntities.push({ id, fields: fields.sort() });
  }
  const assetMismatches: CsrDiff['assetMismatches'] = [];
  const bAssets = new Map(b.assetRefs.map((x) => [x.assetId, x.contentHash]));
  for (const x of a.assetRefs) {
    const hb = bAssets.get(x.assetId);
    if (hb !== x.contentHash) assetMismatches.push({ assetId: x.assetId, a: x.contentHash, b: hb ?? 'missing' });
  }
  const graphMismatches: string[] = [];
  const bGraphs = new Map(b.graphs.map((g) => [g.graphId, g]));
  for (const g of a.graphs) {
    const gb = bGraphs.get(g.graphId);
    if (!gb) graphMismatches.push(`graph ${g.graphId} missing`);
    else if (gb.nodeCount !== g.nodeCount) graphMismatches.push(`graph ${g.graphId} nodeCount ${g.nodeCount} != ${gb.nodeCount}`);
  }
  const terrainEqual = a.terrainHash === b.terrainHash;
  const equivalent = !missingEntities.length && !extraEntities.length && !changedEntities.length && !assetMismatches.length && !graphMismatches.length && terrainEqual;
  return { equivalent, missingEntities, extraEntities, changedEntities, assetMismatches, graphMismatches, terrainEqual };
}
