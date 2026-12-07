// M16 library store: license-governed asset registry over the M2 pipeline.
//
// Import flow: stage (AssetRegistry) -> validate (format/integrity/hash via
// M2 validateAsset) -> license completeness check -> publish -> register.
// A failed step never pollutes the published library: staged bytes stay in
// staging and are reported for recovery. The index is persistent JSON with
// a per-entry integrity hash; a tampered entry is quarantined on load
// (license judgement forced unverified) instead of being trusted.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  judgeLicense, validateLicenseRecord, unverifiedRecord,
  type LicenseRecord, type LicenseJudgement, type LicenseMenu,
} from '@aether/engine-core';
import { AssetRegistry } from '@aether/engine-core/node';
import { detectFormat, kindOf, validateAsset, type AssetFormat, type AssetKind } from '@aether/asset-pipeline';
import { unpackZip, detectDeclaredLicense, isLicenseFileName, DEFAULT_ZIP_LIMITS, type ZipLimits } from './zip.js';
import { layerFromCatalog } from '@aether/engine-core';

export type SourceKind = 'local' | 'ai-generated' | 'external-tool' | 'open-source' | 'marketplace';

export interface LibraryEntry {
  assetId: string;
  name: string;
  format: AssetFormat;
  kind: AssetKind;
  contentHash: string;
  byteLength: number;
  sourceKind: SourceKind;
  /** Provider/source identifier, e.g. 'polyhaven', 'local-import'. */
  sourceDetail: string;
  license: LicenseRecord;
  tags: string[];
  category: string;
  dependencies: string[];
  missingDependencies: string[];
  metadata: Record<string, unknown>;
  importedAt: string;
  /** sha256 over the canonical entry (excluding this field); tamper check. */
  entryHash: string;
  /** Set when the stored entry failed its integrity check on load. */
  integrityError?: string;
}

export interface ImportOutcome {
  ok: boolean;
  name: string;
  entry?: LibraryEntry;
  duplicate?: boolean;
  error?: string;
  validationErrors?: string[];
}

export interface LibraryQuery {
  menu?: LicenseMenu;
  text?: string;
  kind?: AssetKind;
  sourceKind?: SourceKind;
  sourceDetail?: string;
  category?: string;
  tag?: string;
  licenseId?: string;
}

/** Recursive stable stringify (sorted keys at every level). */
function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

function canonicalEntryHash(e: Omit<LibraryEntry, 'entryHash' | 'integrityError'>): string {
  return createHash('sha256').update(stableStringify(e)).digest('hex');
}

function withHash(e: Omit<LibraryEntry, 'entryHash' | 'integrityError'>): LibraryEntry {
  return { ...e, entryHash: canonicalEntryHash(e) };
}

export class LibraryStore {
  private registry: AssetRegistry;
  private indexPath: string;
  private entries = new Map<string, LibraryEntry>();
  private byHash = new Map<string, string>();

  constructor(private sceneDir: string, registry?: AssetRegistry) {
    this.registry = registry ?? new AssetRegistry(sceneDir);
    const dir = path.join(sceneDir, 'library');
    fs.mkdirSync(dir, { recursive: true });
    this.indexPath = path.join(dir, 'index.json');
    this.load();
  }

  private load(): void {
    this.entries.clear();
    this.byHash.clear();
    if (!fs.existsSync(this.indexPath)) return;
    let parsed: unknown;
    try { parsed = JSON.parse(fs.readFileSync(this.indexPath, 'utf8')); } catch { return; }
    const list = (parsed as { entries?: unknown[] }).entries ?? [];
    for (const raw of list) {
      const e = raw as LibraryEntry;
      if (!e || typeof e.assetId !== 'string') continue;
      const { entryHash, integrityError: _ie, ...rest } = e;
      const expect = canonicalEntryHash(rest as Omit<LibraryEntry, 'entryHash' | 'integrityError'>);
      if (expect !== entryHash) {
        // Tampered or corrupt entry: keep it visible but force quarantine.
        e.integrityError = 'entry integrity hash mismatch (record may have been tampered with)';
        e.license = unverifiedRecord({
          author: e.license?.author ?? '',
          sourceUrl: e.license?.sourceUrl ?? '',
          asset: { ...e.license.asset, verificationNote: 'license record failed integrity check' } as LicenseRecord['asset'],
        });
      }
      const v = validateLicenseRecord(e.license);
      if (!v.ok && !e.integrityError) {
        e.integrityError = `license record invalid: ${v.errors.join('; ')}`;
        e.license = unverifiedRecord({ author: '', sourceUrl: '' });
      }
      this.entries.set(e.assetId, e);
      if (e.contentHash) this.byHash.set(e.contentHash, e.assetId);
    }
  }

  private save(): void {
    const tmp = `${this.indexPath}.tmp`;
    const data = JSON.stringify({ version: 1, entries: [...this.entries.values()] }, null, 2);
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, this.indexPath);
  }

  judgement(entry: LibraryEntry): LicenseJudgement {
    return judgeLicense(entry.license);
  }

  menuOf(entry: LibraryEntry): LicenseMenu {
    return this.judgement(entry).menu;
  }

  get(assetId: string): LibraryEntry | undefined {
    return this.entries.get(assetId);
  }

  list(query: LibraryQuery = {}): (LibraryEntry & { menu: LicenseMenu })[] {
    const out: (LibraryEntry & { menu: LicenseMenu })[] = [];
    for (const e of this.entries.values()) {
      const menu = this.menuOf(e);
      if (query.menu && menu !== query.menu) continue;
      if (query.kind && e.kind !== query.kind) continue;
      if (query.sourceKind && e.sourceKind !== query.sourceKind) continue;
      if (query.sourceDetail && e.sourceDetail !== query.sourceDetail) continue;
      if (query.category && e.category !== query.category) continue;
      if (query.tag && !e.tags.includes(query.tag)) continue;
      if (query.licenseId && e.license.asset.licenseId !== query.licenseId) continue;
      if (query.text) {
        const hay = `${e.name} ${e.license.author} ${e.category} ${e.tags.join(' ')} ${e.sourceDetail}`.toLowerCase();
        if (!hay.includes(query.text.toLowerCase())) continue;
      }
      out.push({ ...e, menu });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || a.assetId.localeCompare(b.assetId));
  }

  counts(): Record<LicenseMenu, number> {
    const c: Record<LicenseMenu, number> = { commercial: 0, noncommercial: 0, unverified: 0 };
    for (const e of this.entries.values()) c[this.menuOf(e)]++;
    return c;
  }

  /**
   * Governed import: stage -> validate -> license check -> publish ->
   * register. License record must be structurally valid; an unverified
   * license still publishes but lands in quarantine (menu derived).
   */
  importAsset(bytes: Uint8Array, name: string, opts: {
    license: LicenseRecord;
    sourceKind?: SourceKind;
    sourceDetail?: string;
    tags?: string[];
    category?: string;
    availableFiles?: string[];
    /** Provenance/quality summaries merged over validation metadata. */
    extraMetadata?: Record<string, unknown>;
  }): ImportOutcome {
    const lv = validateLicenseRecord(opts.license);
    if (!lv.ok) return { ok: false, name, error: 'invalid license record', validationErrors: lv.errors };

    const format = detectFormat(bytes, name);
    const validation = validateAsset(format, bytes);
    if (!validation.ok) {
      return { ok: false, name, error: 'asset validation failed', validationErrors: validation.errors ?? [] };
    }
    const contentHash = createHash('sha256').update(bytes).digest('hex');
    const dupId = this.byHash.get(contentHash);
    if (dupId) {
      const existing = this.entries.get(dupId);
      if (existing) return { ok: true, name, duplicate: true, entry: existing };
    }

    const staged = this.registry.stage(bytes, name);
    let record;
    try {
      record = this.registry.publish(staged.assetId);
    } catch (err) {
      return { ok: false, name, error: `publish failed: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (record.contentHash !== contentHash) {
      return { ok: false, name, error: 'content hash mismatch after publish' };
    }
    const available = new Set((opts.availableFiles ?? []).map((f) => f.toLowerCase()));
    const missing = validation.dependencies.filter((d) => !available.has(d.toLowerCase()));
    const entry = withHash({
      assetId: record.assetId,
      name,
      format,
      kind: kindOf(format),
      contentHash,
      byteLength: bytes.length,
      sourceKind: opts.sourceKind ?? 'local',
      sourceDetail: opts.sourceDetail ?? 'local-import',
      license: opts.license,
      tags: opts.tags ?? [],
      category: opts.category ?? '',
      dependencies: validation.dependencies,
      missingDependencies: missing,
      metadata: { ...validation.metadata, ...(opts.extraMetadata ?? {}) },
      importedAt: new Date().toISOString(),
    });
    this.entries.set(entry.assetId, entry);
    this.byHash.set(contentHash, entry.assetId);
    this.save();
    return { ok: true, name, entry };
  }

  /**
   * Register an already-published registry asset in the library index
   * (G14 exam finding: pipeline imports published bytes but never
   * entered the export asset index, so referencing them core-blocked
   * exports with ASSET_REF_MISSING). The asset keeps its registry
   * assetId; the license record decides export disposition (imports
   * without license evidence register as unverified -> quarantine:
   * commercial export blocked until a human records a real license).
   * Idempotent per assetId/contentHash.
   */
  registerPublished(assetId: string, name: string, license: LicenseRecord, sourceDetail = 'pipeline-import'): ImportOutcome {
    const existing = this.entries.get(assetId);
    if (existing) return { ok: true, name, duplicate: true, entry: existing };
    const lv = validateLicenseRecord(license);
    if (!lv.ok) return { ok: false, name, error: 'invalid license record', validationErrors: lv.errors };
    const record = this.registry.getRecord(assetId);
    if (!record) return { ok: false, name, error: `asset ${assetId} is not published` };
    const dupId = this.byHash.get(record.contentHash);
    if (dupId) {
      const dup = this.entries.get(dupId);
      if (dup) return { ok: true, name, duplicate: true, entry: dup };
    }
    const bytes = this.registry.read(assetId);
    if (!bytes) return { ok: false, name, error: `asset ${assetId} content missing` };
    const format = detectFormat(bytes, name);
    const validation = validateAsset(format, bytes);
    if (!validation.ok) {
      return { ok: false, name, error: 'asset validation failed', validationErrors: validation.errors ?? [] };
    }
    const entry = withHash({
      assetId,
      name,
      format,
      kind: kindOf(format),
      contentHash: record.contentHash,
      byteLength: bytes.length,
      sourceKind: 'local',
      sourceDetail,
      license,
      tags: [],
      category: '',
      dependencies: validation.dependencies,
      missingDependencies: validation.dependencies,
      metadata: { ...validation.metadata },
      importedAt: new Date().toISOString(),
    });
    this.entries.set(entry.assetId, entry);
    this.byHash.set(entry.contentHash, entry.assetId);
    this.save();
    return { ok: true, name, entry };
  }

  /** Batch import: per-item outcomes; one failure never swallows the rest. */
  importMany(items: { bytes: Uint8Array; name: string; license: LicenseRecord; sourceKind?: SourceKind; sourceDetail?: string; tags?: string[]; category?: string; extraMetadata?: Record<string, unknown> }[]): ImportOutcome[] {
    const names = items.map((i) => i.name);
    return items.map((i) => this.importAsset(i.bytes, i.name, { ...i, availableFiles: names }));
  }

  /**
   * Update an asset's license record (e.g. after manual verification or a
   * newly granted authorization). Requires a structurally valid record and
   * appends to the modification history; a bare checkbox cannot bypass
   * verification — the record itself must carry verified layers.
   */
  setLicense(assetId: string, license: LicenseRecord, note: string): { ok: boolean; error?: string; entry?: LibraryEntry } {
    const e = this.entries.get(assetId);
    if (!e) return { ok: false, error: `asset ${assetId} not in library` };
    const lv = validateLicenseRecord(license);
    if (!lv.ok) return { ok: false, error: `invalid license record: ${lv.errors.join('; ')}` };
    const history = [...license.modificationHistory, { at: new Date().toISOString(), note }];
    const { entryHash: _h, integrityError: _ie, ...rest } = e;
    const updated = withHash({ ...rest, license: { ...license, modificationHistory: history } });
    this.entries.set(assetId, updated);
    this.save();
    return { ok: true, entry: updated };
  }

  /** Staged-but-unpublished leftovers (crash between stage and publish). */
  stagedLeftovers(): { assetId: string; originalName?: string; stagedAt: string; contentHash: string }[] {
    return this.registry.listStaged().filter((s) => !this.entries.has(s.assetId));
  }

  /**
   * Recover staging leftovers: 'adopt' publishes and registers them with an
   * unverified license (quarantine); 'discard' removes the staged bytes.
   */
  recoverStaging(action: 'adopt' | 'discard'): { adopted: string[]; discarded: string[]; failed: { assetId: string; error: string }[] } {
    const adopted: string[] = [];
    const discarded: string[] = [];
    const failed: { assetId: string; error: string }[] = [];
    for (const s of this.stagedLeftovers()) {
      if (action === 'discard') {
        if (this.registry.discardStaged(s.assetId)) discarded.push(s.assetId);
        continue;
      }
      try {
        const record = this.registry.publish(s.assetId);
        const bytes = this.registry.read(s.assetId);
        const name = s.originalName ?? s.assetId;
        const format = bytes ? detectFormat(bytes, name) : 'unknown';
        const validation = bytes ? validateAsset(format, bytes) : { ok: false, dependencies: [] as string[], metadata: {} as Record<string, unknown> };
        const entry = withHash({
          assetId: record.assetId,
          name,
          format,
          kind: kindOf(format),
          contentHash: record.contentHash,
          byteLength: record.size,
          sourceKind: 'local',
          sourceDetail: 'staging-recovery',
          license: unverifiedRecord({}),
          tags: [],
          category: '',
          dependencies: validation.dependencies,
          missingDependencies: [],
          metadata: validation.metadata,
          importedAt: new Date().toISOString(),
        });
        this.entries.set(entry.assetId, entry);
        this.byHash.set(entry.contentHash, entry.assetId);
        adopted.push(s.assetId);
      } catch (err) {
        failed.push({ assetId: s.assetId, error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (adopted.length) this.save();
    return { adopted, discarded, failed };
  }

  /**
   * M16-ACTION-02: governed ZIP pack import. The archive is unpacked
   * under strict limits (traversal/symlink/duplicate/bomb guards); every
   * extracted file goes through importAsset individually (staging ->
   * validate -> hash -> register) with dependencies resolved against the
   * pack's file list. The pack-level (outer) license does NOT cover inner
   * files: an inner file is quarantined unless the pack itself carries a
   * license declaration file naming a catalog license — and even then the
   * layer is recorded unverified (provenance not independently checked),
   * so commercial use still requires verification. `outerLicense` is
   * recorded as acquisition context only.
   */
  importZip(bytes: Uint8Array, packName: string, opts: {
    outerLicense?: LicenseRecord;
    sourceKind?: SourceKind;
    sourceDetail?: string;
    tags?: string[];
    category?: string;
    limits?: ZipLimits;
  } = {}): { ok: boolean; error?: string; outcomes: ImportOutcome[]; rejected: { path: string; reason: string }[]; declaredLicenseId?: string } {
    const unpacked = unpackZip(bytes, opts.limits ?? DEFAULT_ZIP_LIMITS);
    if (!unpacked.ok) return { ok: false, error: unpacked.error ?? 'zip unpack failed', outcomes: [], rejected: unpacked.rejected };
    // Inner license declaration (package LICENSE file), if any.
    let declaredLicenseId: string | undefined;
    for (const e of unpacked.entries) {
      if (isLicenseFileName(e.path)) {
        declaredLicenseId = detectDeclaredLicense(new TextDecoder('utf-8', { fatal: false }).decode(e.bytes.subarray(0, 8192)));
        if (declaredLicenseId) break;
      }
    }
    const fileNames = unpacked.entries.map((e) => e.path.split('/').pop() ?? e.path);
    const outcomes: ImportOutcome[] = [];
    for (const e of unpacked.entries) {
      if (isLicenseFileName(e.path)) continue; // declaration file itself is not an asset
      const base = e.path.split('/').pop() ?? e.path;
      const license: LicenseRecord = declaredLicenseId
        ? {
            asset: layerFromCatalog(declaredLicenseId, 'unverified', `declared in package license file of ${packName}; provenance not independently verified`),
            author: opts.outerLicense?.author ?? '',
            sourceUrl: opts.outerLicense?.sourceUrl ?? '',
            acquiredAt: new Date().toISOString(),
            modificationHistory: [{ at: new Date().toISOString(), note: `imported from zip pack ${packName} (${e.path})` }],
          }
        : unverifiedRecord({
            author: opts.outerLicense?.author ?? '',
            sourceUrl: opts.outerLicense?.sourceUrl ?? '',
            asset: {
              licenseId: 'unknown', licenseName: 'Unknown license',
              terms: { commercialUse: 'unknown', attributionRequired: false, shareAlike: false, modificationsAllowed: 'unknown', redistributionAllowed: 'unknown', embedInCommercialGame: 'unknown', restrictions: [] },
              verification: 'unverified',
              verificationNote: `zip pack ${packName} carries no inner license declaration; outer license does not cover inner files`,
            } as LicenseRecord['asset'],
          });
      outcomes.push(this.importAsset(e.bytes, base, {
        license,
        sourceKind: opts.sourceKind ?? 'local',
        sourceDetail: opts.sourceDetail ?? `zip:${packName}`,
        ...(opts.tags ? { tags: opts.tags } : {}),
        ...(opts.category ? { category: opts.category } : {}),
        availableFiles: fileNames,
      }));
    }
    return { ok: true, outcomes, rejected: unpacked.rejected, ...(declaredLicenseId ? { declaredLicenseId } : {}) };
  }

  /** Assets referenced by a scene but missing/corrupt in the library. */
  missingFor(assetIds: string[]): { assetId: string; reason: string }[] {
    const out: { assetId: string; reason: string }[] = [];
    for (const id of assetIds) {
      const e = this.entries.get(id);
      if (!e) { out.push({ assetId: id, reason: 'not registered in library' }); continue; }
      const v = this.registry.validateRef({ assetId: id, contentHash: e.contentHash });
      if (!v.ok) out.push({ assetId: id, reason: v.message });
    }
    return out;
  }
}
