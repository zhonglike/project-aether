// M18 resource (asset) versions (acceptance #1): assets are already
// content-addressed by the M2 registry (assetId + contentHash, immutable
// bytes). The version index adds the human/agent-queryable layer: a
// logical asset name (originalName, falling back to assetId) with a
// monotonic ordinal version per distinct content hash. The index is
// derived deterministically from registry records and persisted as
// assets/asset-versions.json (format aether.asset-versions v1); newer
// content never rewrites older entries, and rollback never deletes
// asset files — it only re-points scene references.
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AssetVersionEntry } from './diff.js';
import { ASSET_VERSION_INDEX_FORMAT_VERSION } from './registry.js';

export interface AssetRecordLike {
  assetId: string;
  contentHash: string;
  size: number;
  publishedAt: string;
  originalName?: string;
}

export interface AssetVersionIndexData {
  formatVersion: number;
  entries: AssetVersionEntry[];
}

/** Derive the version index from published asset records (deterministic). */
export function buildAssetVersionIndex(records: AssetRecordLike[]): AssetVersionIndexData {
  const sorted = [...records].sort(
    (a, b) => a.publishedAt.localeCompare(b.publishedAt) || a.assetId.localeCompare(b.assetId),
  );
  const byName = new Map<string, AssetVersionEntry[]>();
  for (const r of sorted) {
    const logicalName = r.originalName && r.originalName !== '' ? r.originalName : r.assetId;
    const list = byName.get(logicalName) ?? [];
    if (list.some((e) => e.contentHash === r.contentHash)) {
      // Same content re-published under a new assetId: same version, keep
      // the earliest record as canonical.
      continue;
    }
    list.push({
      logicalName,
      version: list.length + 1,
      assetId: r.assetId,
      contentHash: r.contentHash,
      size: r.size,
      publishedAt: r.publishedAt,
    });
    byName.set(logicalName, list);
  }
  const entries = [...byName.values()].flat().sort(
    (a, b) => a.logicalName.localeCompare(b.logicalName) || a.version - b.version,
  );
  return { formatVersion: ASSET_VERSION_INDEX_FORMAT_VERSION, entries };
}

export function latestAssetVersion(index: AssetVersionIndexData, logicalName: string): AssetVersionEntry | undefined {
  return index.entries.filter((e) => e.logicalName === logicalName).at(-1);
}

export function assetVersionByHash(index: AssetVersionIndexData, contentHash: string): AssetVersionEntry | undefined {
  return index.entries.find((e) => e.contentHash === contentHash);
}

const INDEX_FILE = 'asset-versions.json';

export function writeAssetVersionIndex(assetsDir: string, index: AssetVersionIndexData): void {
  fs.mkdirSync(assetsDir, { recursive: true });
  const tmp = path.join(assetsDir, `.tmp-${INDEX_FILE}`);
  fs.writeFileSync(tmp, JSON.stringify(index, null, 2));
  fs.renameSync(tmp, path.join(assetsDir, INDEX_FILE));
}

export function readAssetVersionIndex(assetsDir: string): AssetVersionIndexData | null {
  const p = path.join(assetsDir, INDEX_FILE);
  if (!fs.existsSync(p)) return null;
  const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as AssetVersionIndexData;
  if (parsed.formatVersion !== ASSET_VERSION_INDEX_FORMAT_VERSION) {
    throw new Error(`asset version index formatVersion ${String(parsed.formatVersion)} unsupported (expected ${ASSET_VERSION_INDEX_FORMAT_VERSION})`);
  }
  return parsed;
}
