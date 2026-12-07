// M18 version diff (acceptance: 差异比较): project-level and scene-level
// summaries between two version snapshots. Diffs are summaries for humans
// and agents — entity/component level for scenes, hash level for assets —
// not a full patch format.
import { canonicalStringify, type SceneData } from '@aether/engine-core';

export interface SceneDiff {
  sceneId: string;
  entitiesAdded: string[];
  entitiesRemoved: string[];
  entitiesChanged: { entityId: string; changedComponents: string[]; renamed?: { from: string; to: string } }[];
  settingsChanged: string[];
  terrainChanged: boolean;
  formatFrom: number;
  formatTo: number;
  identical: boolean;
}

export function diffScenes(before: SceneData, after: SceneData): SceneDiff {
  const added: string[] = [];
  const removed: string[] = [];
  const changed: SceneDiff['entitiesChanged'] = [];
  for (const id of Object.keys(after.entities)) {
    if (!(id in before.entities)) added.push(id);
  }
  for (const [id, eBefore] of Object.entries(before.entities)) {
    const eAfter = after.entities[id];
    if (!eAfter) { removed.push(id); continue; }
    if (canonicalStringify(eBefore) === canonicalStringify(eAfter)) continue;
    const compTypes = new Set([...Object.keys(eBefore.components), ...Object.keys(eAfter.components)]);
    const changedComponents = [...compTypes].filter(
      (t) => canonicalStringify(eBefore.components[t]) !== canonicalStringify(eAfter.components[t]),
    );
    changed.push({
      entityId: id,
      changedComponents,
      ...(eBefore.name !== eAfter.name ? { renamed: { from: eBefore.name, to: eAfter.name } } : {}),
    });
  }
  const settingKeys = new Set([...Object.keys(before.settings), ...Object.keys(after.settings)]);
  const settingsChanged = [...settingKeys].filter(
    (k) => canonicalStringify(before.settings[k]) !== canonicalStringify(after.settings[k]),
  );
  const terrainChanged = canonicalStringify(before.terrain) !== canonicalStringify(after.terrain);
  return {
    sceneId: after.sceneId,
    entitiesAdded: added.sort(),
    entitiesRemoved: removed.sort(),
    entitiesChanged: changed.sort((a, b) => a.entityId.localeCompare(b.entityId)),
    settingsChanged: settingsChanged.sort(),
    terrainChanged,
    formatFrom: before.formatVersion,
    formatTo: after.formatVersion,
    identical: added.length === 0 && removed.length === 0 && changed.length === 0 && settingsChanged.length === 0 && !terrainChanged && before.formatVersion === after.formatVersion,
  };
}

export interface AssetVersionEntry {
  logicalName: string;
  version: number;
  assetId: string;
  contentHash: string;
  size: number;
  publishedAt: string;
}

export interface ProjectDiff {
  fromVersion: number;
  toVersion: number;
  scenesAdded: string[];
  scenesRemoved: string[];
  scenesChanged: SceneDiff[];
  assetsAdded: AssetVersionEntry[];
  assetsRemoved: AssetVersionEntry[];
  assetsChanged: { logicalName: string; from: AssetVersionEntry; to: AssetVersionEntry }[];
  identical: boolean;
}

export function diffAssetIndexes(
  before: AssetVersionEntry[],
  after: AssetVersionEntry[],
): Pick<ProjectDiff, 'assetsAdded' | 'assetsRemoved' | 'assetsChanged'> {
  const key = (e: AssetVersionEntry) => `${e.logicalName}@${e.version}`;
  const beforeMap = new Map(before.map((e) => [key(e), e]));
  const afterMap = new Map(after.map((e) => [key(e), e]));
  const assetsAdded = after.filter((e) => !beforeMap.has(key(e)));
  const assetsRemoved = before.filter((e) => !afterMap.has(key(e)));
  const latest = (list: AssetVersionEntry[]) => {
    const m = new Map<string, AssetVersionEntry>();
    for (const e of list) {
      const cur = m.get(e.logicalName);
      if (!cur || e.version > cur.version) m.set(e.logicalName, e);
    }
    return m;
  };
  const lb = latest(before);
  const la = latest(after);
  const assetsChanged: ProjectDiff['assetsChanged'] = [];
  for (const [name, to] of la) {
    const from = lb.get(name);
    if (from && from.contentHash !== to.contentHash) assetsChanged.push({ logicalName: name, from, to });
  }
  return { assetsAdded, assetsRemoved, assetsChanged };
}
