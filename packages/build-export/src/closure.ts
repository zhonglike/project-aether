// Dependency closure: everything a build needs, computed from scenes —
// referenced assets (via component fields), script graphs, scene-switch
// targets. Missing references are explicit closure errors, never silently
// dropped (review #21: build must prove it built the intended game).
import { canonicalStringify, sha256Hex, type SceneData } from '@aether/engine-core';
import { hashObject } from './manifest.js';

export interface ClosureAsset {
  assetId: string;
  contentHash: string;
  referencedBy: string[]; // entity ids
}

export interface ClosureResult {
  sceneIds: string[];
  assets: ClosureAsset[];
  graphIds: string[];
  /** Referenced but not provided: build must fail preflight. */
  missingAssets: { assetId: string; referencedBy: string[] }[];
  missingScenes: string[];
  missingGraphs: string[];
  closureHash: string;
}

const ASSET_FIELDS = ['assetId', 'modelAssetId', 'textureAssetId', 'materialAssetId', 'audioAssetId', 'meshAssetId'];
const GRAPH_FIELDS = ['graphId', 'scriptGraphId'];
const SCENE_FIELDS = ['targetSceneId', 'sceneId2', 'switchSceneId'];

function collectRefs(scene: SceneData): { assets: Map<string, string[]>; graphs: Set<string>; scenes: Set<string> } {
  const assets = new Map<string, string[]>();
  const graphs = new Set<string>();
  const scenes = new Set<string>();
  const walk = (v: unknown, entityId: string): void => {
    if (Array.isArray(v)) { v.forEach((x) => walk(x, entityId)); return; }
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      for (const [k, val] of Object.entries(o)) {
        if (typeof val === 'string' && val) {
          if (ASSET_FIELDS.includes(k)) {
            const list = assets.get(val) ?? [];
            list.push(entityId);
            assets.set(val, list);
          } else if (GRAPH_FIELDS.includes(k)) graphs.add(val);
          else if (SCENE_FIELDS.includes(k)) scenes.add(val);
        } else walk(val, entityId);
      }
    }
  };
  for (const e of Object.values(scene.entities)) walk(e.components, e.id);
  // Scene settings may reference graphs too.
  walk(scene.settings, '<settings>');
  return { assets, graphs, scenes };
}

export function computeClosure(
  scenes: SceneData[],
  availableAssets: Map<string, { contentHash: string }>,
  availableGraphs: Set<string>,
): ClosureResult {
  const sceneIds = scenes.map((s) => s.sceneId).sort();
  const assetMap = new Map<string, string[]>();
  const graphSet = new Set<string>();
  const sceneRefs = new Set<string>();
  for (const s of scenes) {
    const r = collectRefs(s);
    for (const [a, by] of r.assets) assetMap.set(a, [...(assetMap.get(a) ?? []), ...by]);
    r.graphs.forEach((g) => graphSet.add(g));
    r.scenes.forEach((x) => sceneRefs.add(x));
  }
  const assets: ClosureAsset[] = [];
  const missingAssets: ClosureResult['missingAssets'] = [];
  for (const [assetId, by] of [...assetMap.entries()].sort()) {
    const avail = availableAssets.get(assetId);
    if (avail) assets.push({ assetId, contentHash: avail.contentHash, referencedBy: [...new Set(by)].sort() });
    else missingAssets.push({ assetId, referencedBy: [...new Set(by)].sort() });
  }
  const missingGraphs = [...graphSet].filter((g) => !availableGraphs.has(g)).sort();
  const missingScenes = [...sceneRefs].filter((s) => !sceneIds.includes(s)).sort();
  const closureHash = hashObject({
    sceneHashes: scenes.map((s) => sha256Hex(canonicalStringify(s))).sort(),
    assets: assets.map((a) => `${a.assetId}:${a.contentHash}`),
    graphs: [...graphSet].sort(),
  });
  return {
    sceneIds,
    assets,
    graphIds: [...graphSet].sort(),
    missingAssets,
    missingScenes,
    missingGraphs,
    closureHash,
  };
}
