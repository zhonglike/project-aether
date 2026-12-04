// File-backed asset registry: stage -> verify -> durable publish (R22-3).
// Scene commands may only reference published assets; recovery validates
// every referenced asset; orphan cleanup never deletes referenced assets.
import * as fs from 'node:fs';
import { writeAllSync } from './wal.js';
import * as path from 'node:path';
import { AetherError, ERR } from './errors.js';
import { newUuid } from './ids.js';
import { sha256Hex } from './hash.js';
import type { AssetRef } from './commands.js';
import type { AssetValidator } from './executor.js';
import type { SceneData } from './scene.js';

export interface AssetRecord {
  assetId: string;
  contentHash: string;
  size: number;
  publishedAt: string;
  originalName?: string;
}

interface StagedMeta {
  assetId: string;
  contentHash: string;
  size: number;
  stagedAt: string;
  originalName?: string;
}

export class AssetRegistry implements AssetValidator {
  private stagingDir: string;
  private publishedDir: string;

  constructor(sceneDir: string) {
    this.stagingDir = path.join(sceneDir, 'assets', 'staging');
    this.publishedDir = path.join(sceneDir, 'assets', 'published');
    fs.mkdirSync(this.stagingDir, { recursive: true });
    fs.mkdirSync(this.publishedDir, { recursive: true });
  }

  stage(bytes: Uint8Array, originalName?: string): StagedMeta {
    const assetId = newUuid();
    const contentHash = sha256Hex(bytes);
    const meta: StagedMeta = {
      assetId, contentHash, size: bytes.length, stagedAt: new Date().toISOString(),
      ...(originalName ? { originalName } : {}),
    };
    fs.writeFileSync(path.join(this.stagingDir, `${assetId}.bin`), bytes);
    fs.writeFileSync(path.join(this.stagingDir, `${assetId}.json`), JSON.stringify(meta));
    return meta;
  }

  /** Verify staged content and durably publish. Returns the asset record. */
  publish(assetId: string): AssetRecord {
    const metaPath = path.join(this.stagingDir, `${assetId}.json`);
    const binPath = path.join(this.stagingDir, `${assetId}.bin`);
    if (!fs.existsSync(metaPath) || !fs.existsSync(binPath)) {
      throw new AetherError(ERR.ASSET_NOT_PUBLISHED, `asset ${assetId} is not staged`);
    }
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as StagedMeta;
    const bytes = fs.readFileSync(binPath);
    const actualHash = sha256Hex(bytes);
    if (actualHash !== meta.contentHash) {
      throw new AetherError(ERR.ASSET_HASH_MISMATCH, `staged asset ${assetId} content corrupted`, { expected: meta.contentHash, actual: actualHash });
    }
    const record: AssetRecord = {
      assetId, contentHash: meta.contentHash, size: meta.size,
      publishedAt: new Date().toISOString(),
      ...(meta.originalName ? { originalName: meta.originalName } : {}),
    };
    // Content-addressed durable publish: temp -> fsync -> rename.
    const tmpBin = path.join(this.publishedDir, `.tmp-${assetId}`);
    const fd = fs.openSync(tmpBin, 'w');
    try { writeAllSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmpBin, path.join(this.publishedDir, `${meta.contentHash}.bin`));
    fs.writeFileSync(path.join(this.publishedDir, `${assetId}.json`), JSON.stringify(record, null, 2));
    fs.unlinkSync(binPath);
    fs.unlinkSync(metaPath);
    return record;
  }

  getRecord(assetId: string): AssetRecord | null {
    const p = path.join(this.publishedDir, `${assetId}.json`);
    if (!fs.existsSync(p)) return null;
    try { return JSON.parse(fs.readFileSync(p, 'utf8')) as AssetRecord; } catch { return null; }
  }

  /** Staged (not yet published) asset metas — used by library staging recovery. */
  listStaged(): StagedMeta[] {
    if (!fs.existsSync(this.stagingDir)) return [];
    const out: StagedMeta[] = [];
    for (const f of fs.readdirSync(this.stagingDir)) {
      if (!f.endsWith('.json')) continue;
      try { out.push(JSON.parse(fs.readFileSync(path.join(this.stagingDir, f), 'utf8')) as StagedMeta); } catch { /* skip corrupt meta */ }
    }
    return out;
  }

  /** Discard a staged asset without publishing (recovery path). */
  discardStaged(assetId: string): boolean {
    const metaPath = path.join(this.stagingDir, `${assetId}.json`);
    const binPath = path.join(this.stagingDir, `${assetId}.bin`);
    let removed = false;
    if (fs.existsSync(metaPath)) { fs.unlinkSync(metaPath); removed = true; }
    if (fs.existsSync(binPath)) { fs.unlinkSync(binPath); removed = true; }
    return removed;
  }

  /** All published asset records. */
  list(): AssetRecord[] {
    if (!fs.existsSync(this.publishedDir)) return [];
    const out: AssetRecord[] = [];
    for (const f of fs.readdirSync(this.publishedDir)) {
      if (!f.endsWith('.json')) continue;
      try { out.push(JSON.parse(fs.readFileSync(path.join(this.publishedDir, f), 'utf8')) as AssetRecord); } catch { /* skip corrupt record */ }
    }
    return out;
  }

  /** Published asset bytes (stored by content hash), or null when missing. */
  read(assetId: string): Uint8Array | null {
    const record = this.getRecord(assetId);
    if (!record) return null;
    const binPath = path.join(this.publishedDir, `${record.contentHash}.bin`);
    if (!fs.existsSync(binPath)) return null;
    return new Uint8Array(fs.readFileSync(binPath));
  }

  validateRef(ref: AssetRef): { ok: true } | { ok: false; code: string; message: string } {
    const record = this.getRecord(ref.assetId);
    if (!record) return { ok: false, code: ERR.ASSET_NOT_PUBLISHED, message: `asset ${ref.assetId} is not published` };
    if (ref.contentHash && ref.contentHash !== record.contentHash) {
      return { ok: false, code: ERR.ASSET_HASH_MISMATCH, message: `asset ${ref.assetId} hash mismatch` };
    }
    const binPath = path.join(this.publishedDir, `${record.contentHash}.bin`);
    if (!fs.existsSync(binPath)) return { ok: false, code: ERR.ASSET_MISSING, message: `asset ${ref.assetId} content file missing` };
    return { ok: true };
  }

  /** Verify file content hash (recovery-time deep check). */
  verifyContent(assetId: string): boolean {
    const record = this.getRecord(assetId);
    if (!record) return false;
    const binPath = path.join(this.publishedDir, `${record.contentHash}.bin`);
    if (!fs.existsSync(binPath)) return false;
    return sha256Hex(fs.readFileSync(binPath)) === record.contentHash;
  }

  /**
   * Orphan handling: staged assets older than TTL are deleted; published
   * unreferenced assets are reported as candidates and deleted only when
   * `deletePublished` is true AND the reference scan proves zero references.
   * Referenced assets are never deleted.
   */
  collectOrphans(referencedAssetIds: Set<string>, opts: { stagedTtlMs?: number; deletePublished?: boolean; now?: number } = {}): {
    deletedStaged: string[];
    publishedCandidates: string[];
    deletedPublished: string[];
  } {
    const now = opts.now ?? Date.now();
    const ttl = opts.stagedTtlMs ?? 24 * 3600 * 1000;
    const deletedStaged: string[] = [];
    for (const f of fs.readdirSync(this.stagingDir)) {
      if (!f.endsWith('.json')) continue;
      const meta = JSON.parse(fs.readFileSync(path.join(this.stagingDir, f), 'utf8')) as StagedMeta;
      if (now - Date.parse(meta.stagedAt) > ttl) {
        fs.unlinkSync(path.join(this.stagingDir, `${meta.assetId}.json`));
        const bin = path.join(this.stagingDir, `${meta.assetId}.bin`);
        if (fs.existsSync(bin)) fs.unlinkSync(bin);
        deletedStaged.push(meta.assetId);
      }
    }
    const publishedCandidates: string[] = [];
    const deletedPublished: string[] = [];
    for (const f of fs.readdirSync(this.publishedDir)) {
      if (!f.endsWith('.json')) continue;
      const record = JSON.parse(fs.readFileSync(path.join(this.publishedDir, f), 'utf8')) as AssetRecord;
      if (referencedAssetIds.has(record.assetId)) continue;
      publishedCandidates.push(record.assetId);
      if (opts.deletePublished) {
        fs.unlinkSync(path.join(this.publishedDir, f));
        deletedPublished.push(record.assetId);
      }
    }
    return { deletedStaged, publishedCandidates, deletedPublished };
  }
}

/** Scan a scene for asset references (MeshRenderer.mesh + any assetRef-shaped field). */
export function scanSceneAssetRefs(scene: SceneData): AssetRef[] {
  const refs: AssetRef[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o['assetId'] === 'string' && o['assetId'] !== '') {
        refs.push({ assetId: o['assetId'], contentHash: typeof o['contentHash'] === 'string' ? o['contentHash'] : undefined });
      }
      Object.values(o).forEach(walk);
    }
  };
  walk(scene.entities);
  return refs;
}
