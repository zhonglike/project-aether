// F4 asset reference report: reverse-reference query over scenes,
// prefabs, script graphs, scene settings and library dependencies.
//
// The report answers "what breaks if this asset goes away?" before
// any deletion: every reference carries a precise location (scene,
// entity, component field / prefab template node / graph node param /
// depending asset), and references whose recorded contentHash no
// longer matches the library entry are flagged stale.
import { builtinRegistry, type ComponentRegistry, type SceneData } from '@aether/engine-core';
import type { LibraryEntry } from './store.js';

export type ReferenceKind =
  | 'scene-entity'
  | 'prefab-template'
  | 'prefab-override'
  | 'script-graph'
  | 'scene-setting'
  | 'library-dependency';

export interface AssetReference {
  assetId: string;
  kind: ReferenceKind;
  sceneId?: string | undefined;
  entityId?: string | undefined;
  entityName?: string | undefined;
  component?: string | undefined;
  field?: string | undefined;
  prefabId?: string | undefined;
  localId?: string | undefined;
  graphId?: string | undefined;
  nodeId?: string | undefined;
  param?: string | undefined;
  /** For library-dependency: the asset that depends on this one. */
  fromAssetId?: string | undefined;
  /** JSON path for generic scans (settings/overrides). */
  path?: string | undefined;
  /** contentHash recorded at the reference site, when present. */
  refContentHash?: string | undefined;
  /** True when refContentHash disagrees with the library entry hash. */
  staleHash?: boolean | undefined;
  /** True when the referenced assetId is not in the library. */
  missing?: boolean | undefined;
}

export interface AssetReferenceReport {
  /** assetId -> references (only assets with >=1 reference appear). */
  byAsset: Record<string, AssetReference[]>;
  /** References to assetIds absent from the library. */
  dangling: AssetReference[];
  totalReferences: number;
  scannedScenes: string[];
}

interface RefShape { assetId: string; contentHash?: string | undefined }

function asRefShape(v: unknown): RefShape | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.assetId !== 'string' || o.assetId.length === 0) return null;
  return { assetId: o.assetId, contentHash: typeof o.contentHash === 'string' ? o.contentHash : undefined };
}

/** Deep-scan a JSON value for assetRef shapes, reporting JSON paths. */
function scanShapes(node: unknown, path: string, out: { ref: RefShape; path: string }[]): void {
  if (!node || typeof node !== 'object') return;
  const shape = asRefShape(node);
  if (shape) { out.push({ ref: shape, path }); return; }
  if (Array.isArray(node)) {
    node.forEach((v, i) => scanShapes(v, `${path}[${i}]`, out));
    return;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    scanShapes(v, path ? `${path}.${k}` : k, out);
  }
}

export function buildReferenceReport(
  scenes: SceneData[],
  entries: Pick<LibraryEntry, 'assetId' | 'contentHash' | 'dependencies'>[],
  registry: ComponentRegistry = builtinRegistry(),
): AssetReferenceReport {
  const byId = new Map(entries.map((e) => [e.assetId, e]));
  const refs: AssetReference[] = [];
  const seen = new Set<string>();
  const push = (r: AssetReference) => {
    const key = [r.assetId, r.kind, r.sceneId ?? '', r.entityId ?? '', r.component ?? '', r.field ?? '', r.prefabId ?? '', r.localId ?? '', r.graphId ?? '', r.nodeId ?? '', r.param ?? '', r.fromAssetId ?? '', r.path ?? ''].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    const entry = byId.get(r.assetId);
    r.missing = !entry;
    if (entry && r.refContentHash && entry.contentHash && r.refContentHash !== entry.contentHash) r.staleHash = true;
    refs.push(r);
  };

  for (const scene of scenes) {
    const sceneId = scene.sceneId;
    // --- scene entities: registry-driven assetRef fields + deep scan ---
    for (const entity of Object.values(scene.entities)) {
      for (const [compType, comp] of Object.entries(entity.components)) {
        const schema = registry.get(compType);
        const coveredFields = new Set<string>();
        if (schema) {
          for (const [field, def] of Object.entries(schema.fields)) {
            if (def.type !== 'assetRef') continue;
            const shape = asRefShape(comp[field]);
            if (shape) {
              coveredFields.add(field);
              push({ assetId: shape.assetId, kind: 'scene-entity', sceneId, entityId: entity.id, entityName: entity.name, component: compType, field, refContentHash: shape.contentHash });
            }
          }
        }
        // PrefabInstance overrides: assetRefs inside override values.
        if (compType === 'PrefabInstance' && comp['overrides'] && typeof comp['overrides'] === 'object') {
          const found: { ref: RefShape; path: string }[] = [];
          scanShapes(comp['overrides'], 'overrides', found);
          for (const f of found) {
            const localId = f.path.split('.')[1];
            push({ assetId: f.ref.assetId, kind: 'prefab-override', sceneId, entityId: entity.id, entityName: entity.name, prefabId: typeof comp['prefabId'] === 'string' ? comp['prefabId'] : undefined, localId, path: f.path, refContentHash: f.ref.contentHash });
          }
          coveredFields.add('overrides');
        }
        // Deep scan remaining fields (unknown components / any-typed fields).
        for (const [field, value] of Object.entries(comp)) {
          if (coveredFields.has(field)) continue;
          const found: { ref: RefShape; path: string }[] = [];
          scanShapes(value, field, found);
          for (const f of found) {
            push({ assetId: f.ref.assetId, kind: 'scene-entity', sceneId, entityId: entity.id, entityName: entity.name, component: compType, field, path: f.path, refContentHash: f.ref.contentHash });
          }
        }
      }
    }
    // --- prefabs (settings.prefabs) ---
    const prefabs = (scene.settings['prefabs'] ?? {}) as Record<string, { template?: { localId: string; components: Record<string, Record<string, unknown>> }[] }>;
    for (const [prefabId, def] of Object.entries(prefabs)) {
      for (const node of def.template ?? []) {
        for (const [compType, comp] of Object.entries(node.components)) {
          for (const [field, value] of Object.entries(comp)) {
            const found: { ref: RefShape; path: string }[] = [];
            scanShapes(value, field, found);
            for (const f of found) {
              push({ assetId: f.ref.assetId, kind: 'prefab-template', sceneId, prefabId, localId: node.localId, component: compType, field, path: f.path, refContentHash: f.ref.contentHash });
            }
          }
        }
      }
    }
    // --- script graphs (settings.graphs) ---
    const graphs = (scene.settings['graphs'] ?? {}) as Record<string, { nodes?: { id: string; params?: Record<string, unknown> }[] }>;
    for (const [graphId, graph] of Object.entries(graphs)) {
      for (const node of graph.nodes ?? []) {
        for (const [param, value] of Object.entries(node.params ?? {})) {
          const shape = asRefShape(value);
          if (shape) {
            push({ assetId: shape.assetId, kind: 'script-graph', sceneId, graphId, nodeId: node.id, param, refContentHash: shape.contentHash });
          } else if (typeof value === 'string' && byId.has(value)) {
            // String param exactly matching a known assetId (e.g. sound name ids).
            push({ assetId: value, kind: 'script-graph', sceneId, graphId, nodeId: node.id, param });
          } else {
            const found: { ref: RefShape; path: string }[] = [];
            scanShapes(value, param, found);
            for (const f of found) {
              push({ assetId: f.ref.assetId, kind: 'script-graph', sceneId, graphId, nodeId: node.id, param, path: f.path, refContentHash: f.ref.contentHash });
            }
          }
        }
      }
    }
    // --- remaining settings (generic) ---
    for (const [key, value] of Object.entries(scene.settings)) {
      if (key === 'prefabs' || key === 'graphs') continue;
      const found: { ref: RefShape; path: string }[] = [];
      scanShapes(value, key, found);
      for (const f of found) {
        push({ assetId: f.ref.assetId, kind: 'scene-setting', sceneId, path: f.path, refContentHash: f.ref.contentHash });
      }
    }
  }
  // --- library dependencies (asset -> asset) ---
  for (const e of entries) {
    for (const dep of e.dependencies ?? []) {
      push({ assetId: dep, kind: 'library-dependency', fromAssetId: e.assetId });
    }
  }

  const byAsset: Record<string, AssetReference[]> = {};
  const dangling: AssetReference[] = [];
  for (const r of refs) {
    if (r.missing) dangling.push(r);
    else (byAsset[r.assetId] ??= []).push(r);
  }
  return { byAsset, dangling, totalReferences: refs.length, scannedScenes: scenes.map((s) => s.sceneId) };
}

export interface DeletionGuardResult {
  assetId: string;
  referenced: boolean;
  referenceCount: number;
  references: AssetReference[];
  /** Human-readable locations for UI display. */
  locations: string[];
}

export function describeReference(r: AssetReference): string {
  switch (r.kind) {
    case 'scene-entity': return `场景实体 ${r.entityName ?? r.entityId} · ${r.component}.${r.field}`;
    case 'prefab-template': return `预制体 ${r.prefabId} 模板节点 ${r.localId} · ${r.component}.${r.field}`;
    case 'prefab-override': return `预制体实例 ${r.entityName ?? r.entityId} 覆盖 ${r.localId ?? ''} (${r.path ?? ''})`;
    case 'script-graph': return `脚本图 ${r.graphId} 节点 ${r.nodeId} 参数 ${r.param}`;
    case 'scene-setting': return `场景设置 ${r.path}`;
    case 'library-dependency': return `资产依赖（来自 ${r.fromAssetId}）`;
  }
}

/** Deletion guard: an asset with references must not be deleted silently. */
export function deletionGuard(report: AssetReferenceReport, assetId: string): DeletionGuardResult {
  const references = report.byAsset[assetId] ?? [];
  return {
    assetId,
    referenced: references.length > 0,
    referenceCount: references.length,
    references,
    locations: references.map(describeReference),
  };
}
