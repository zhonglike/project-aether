// Import pipeline: detect -> validate -> metadata -> register (stage+publish).
// Duplicate detection by content hash; missing dependencies reported, never
// silently substituted. Original bytes are stored unchanged (hash-verified).
import { createHash } from 'node:crypto';
import { AssetRegistry, type AssetRecord } from '@aether/engine-core/node';
import { detectFormat, kindOf, type AssetFormat, type AssetKind } from './detect.js';
import { validateAsset, type ValidationResult } from './validate.js';

export interface ImportedAsset {
  assetId: string;
  name: string;
  format: AssetFormat;
  kind: AssetKind;
  contentHash: string;
  byteLength: number;
  metadata: Record<string, unknown>;
  dependencies: string[];
  missingDependencies: string[];
  duplicate: boolean;
  importedAt: string;
  source: string;
}

export interface ImportResult {
  ok: boolean;
  asset?: ImportedAsset;
  validation: ValidationResult;
  format: AssetFormat;
}

interface IndexEntry extends ImportedAsset {}

export class AssetPipeline {
  private registry: AssetRegistry;
  private index = new Map<string, IndexEntry>(); // assetId -> entry
  private byHash = new Map<string, string>(); // contentHash -> assetId

  constructor(private sceneDir: string, registry?: AssetRegistry) {
    this.registry = registry ?? new AssetRegistry(sceneDir);
  }

  /**
   * Import one file. `availableFiles` lists sibling filenames present alongside
   * (for dependency resolution); dependencies not in the set are reported missing.
   */
  async importAsset(
    bytes: Uint8Array,
    name: string,
    opts: { availableFiles?: string[]; source?: string; spriteSheet?: unknown } = {},
  ): Promise<ImportResult> {
    const format = detectFormat(bytes, name);
    const validation = validateAsset(format, bytes, opts.spriteSheet);
    if (!validation.ok) return { ok: false, validation, format };

    const contentHash = createHash('sha256').update(bytes).digest('hex');
    const existingId = this.byHash.get(contentHash);
    const available = new Set((opts.availableFiles ?? []).map((f) => f.toLowerCase()));
    const missing = validation.dependencies.filter((d) => !available.has(d.toLowerCase()));

    if (existingId) {
      const existing = this.index.get(existingId)!;
      return { ok: true, validation, format, asset: { ...existing, duplicate: true, missingDependencies: missing } };
    }

    const staged = this.registry.stage(bytes, name);
    const record: AssetRecord = this.registry.publish(staged.assetId);
    const assetId = record.assetId;
    if (record.contentHash !== contentHash) {
      throw new Error(`asset ${assetId} hash mismatch after publish (original bytes must be preserved)`);
    }
    const entry: IndexEntry = {
      assetId,
      name,
      format,
      kind: kindOf(format),
      contentHash,
      byteLength: bytes.length,
      metadata: validation.metadata,
      dependencies: validation.dependencies,
      missingDependencies: missing,
      duplicate: false,
      importedAt: new Date().toISOString(),
      source: opts.source ?? 'import',
    };
    this.index.set(assetId, entry);
    this.byHash.set(contentHash, assetId);
    return { ok: true, validation, format, asset: entry };
  }

  /** Batch import: each file independent; failures reported per file. */
  async importMany(
    files: { bytes: Uint8Array; name: string }[],
    opts: { source?: string } = {},
  ): Promise<{ name: string; result: ImportResult }[]> {
    const names = files.map((f) => f.name);
    const out: { name: string; result: ImportResult }[] = [];
    for (const f of files) {
      out.push({ name: f.name, result: await this.importAsset(f.bytes, f.name, { availableFiles: names, ...(opts.source ? { source: opts.source } : {}) }) });
    }
    return out;
  }

  list(): ImportedAsset[] {
    return [...this.index.values()].sort((a, b) => a.importedAt.localeCompare(b.importedAt));
  }

  get(assetId: string): ImportedAsset | undefined {
    return this.index.get(assetId);
  }

  /** Rebuild the in-memory index from the registry after restart. */
  async rebuildIndex(): Promise<void> {
    this.index.clear();
    this.byHash.clear();
    for (const record of this.registry.list()) {
      const bytes = this.registry.read(record.assetId);
      if (!bytes) continue;
      const format = detectFormat(bytes, record.originalName ?? record.assetId);
      const validation = validateAsset(format, bytes);
      const entry: IndexEntry = {
        assetId: record.assetId,
        name: record.originalName ?? record.assetId,
        format,
        kind: kindOf(format),
        contentHash: record.contentHash,
        byteLength: record.size,
        metadata: validation.metadata,
        dependencies: validation.dependencies,
        missingDependencies: [],
        duplicate: false,
        importedAt: record.publishedAt,
        source: 'registry',
      };
      this.index.set(record.assetId, entry);
      this.byHash.set(record.contentHash, record.assetId);
    }
  }
}
