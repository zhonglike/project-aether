// M27 plugin store: transactional on-disk installation + permission
// persistence + hash-chained audit log.
//
// Layout under <sceneDir>/plugins/:
//   registry.json            installed plugins + grants (integrity-hashed)
//   audit.jsonl              append-only audit chain
//   <id>/versions/<ver>/     immutable installed version payloads
//   <id>/current.json        { version } pointer (atomic flip)
//   <id>/storage.json        plugin-scoped KV storage
//
// Install/upgrade stages into a temp dir, validates every file, then
// renames into versions/<ver> and flips the pointer last — a failed
// upgrade leaves the previous version fully intact. Grants persist in
// registry.json (fsync before ack); a tampered registry fails closed
// (all grants dropped, integrity error surfaced).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  MAX_PLUGIN_FILE_BYTES, MAX_PLUGIN_FILES, MAX_PLUGIN_TOTAL_BYTES,
  PLUGIN_ERR, PluginError, parseManifest, validatePluginPath,
  type PluginManifest,
} from '@aether/plugin-sdk';
import type { AuditEntry, PluginBundle } from './types.js';

export interface InstalledPlugin {
  manifest: PluginManifest;
  version: string;
  installedAt: string;
  updatedAt: string;
  /** sha256 over sorted "path:hash" lines of the version payload. */
  payloadHash: string;
}

interface RegistryFile {
  format: 'aether-plugin-registry';
  formatVersion: 1;
  plugins: Record<string, InstalledPlugin>;
  grants: Record<string, string[]>;
  /** sha256 over canonical {plugins, grants}; tamper check on load. */
  integrityHash: string;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function writeFileAtomic(file: string, content: string): void {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, 'utf8');
  const fd = fs.openSync(tmp, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

export class PluginStore {
  readonly dir: string;
  private registry: RegistryFile;
  private auditSeq = 0;
  private auditTailHash = 'genesis';
  integrityError: string | null = null;

  constructor(sceneDir: string) {
    this.dir = path.join(sceneDir, 'plugins');
    fs.mkdirSync(this.dir, { recursive: true });
    this.registry = this.loadRegistry();
    this.loadAuditTail();
  }

  // ---- registry -----------------------------------------------------------

  private registryPath(): string { return path.join(this.dir, 'registry.json'); }

  private loadRegistry(): RegistryFile {
    const empty: RegistryFile = { format: 'aether-plugin-registry', formatVersion: 1, plugins: {}, grants: {}, integrityHash: '' };
    empty.integrityHash = sha256(canonical({ plugins: {}, grants: {} }));
    const file = this.registryPath();
    if (!fs.existsSync(file)) return empty;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as RegistryFile;
      if (parsed.format !== 'aether-plugin-registry' || parsed.formatVersion !== 1) {
        this.integrityError = 'plugin registry format mismatch; grants dropped (fail-closed)';
        return empty;
      }
      const expect = sha256(canonical({ plugins: parsed.plugins ?? {}, grants: parsed.grants ?? {} }));
      if (expect !== parsed.integrityHash) {
        // Fail closed: never trust tampered grants.
        this.integrityError = 'plugin registry integrity hash mismatch; grants dropped (fail-closed)';
        return { ...parsed, grants: {}, integrityHash: sha256(canonical({ plugins: parsed.plugins ?? {}, grants: {} })) };
      }
      return parsed;
    } catch (e) {
      this.integrityError = `plugin registry unreadable: ${e instanceof Error ? e.message : String(e)}; grants dropped (fail-closed)`;
      return empty;
    }
  }

  private saveRegistry(): void {
    this.registry.integrityHash = sha256(canonical({ plugins: this.registry.plugins, grants: this.registry.grants }));
    writeFileAtomic(this.registryPath(), JSON.stringify(this.registry, null, 2));
  }

  listInstalled(): InstalledPlugin[] {
    return Object.values(this.registry.plugins).sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  }

  getInstalled(id: string): InstalledPlugin | undefined {
    return this.registry.plugins[id];
  }

  // ---- audit --------------------------------------------------------------

  private auditPath(): string { return path.join(this.dir, 'audit.jsonl'); }

  private loadAuditTail(): void {
    const file = this.auditPath();
    if (!fs.existsSync(file)) return;
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
    if (lines.length === 0) return;
    try {
      const last = JSON.parse(lines[lines.length - 1]!) as AuditEntry;
      this.auditSeq = last.seq;
      this.auditTailHash = last.hash;
    } catch { /* corrupt tail: keep genesis; verifyAuditChain reports it */ }
  }

  audit(pluginId: string, event: string, detail: Record<string, unknown> = {}): AuditEntry {
    const seq = this.auditSeq + 1;
    const ts = new Date().toISOString();
    const hash = sha256(canonical({ seq, ts, pluginId, event, detail, prevHash: this.auditTailHash }));
    const entry: AuditEntry = { seq, ts, pluginId, event, detail, prevHash: this.auditTailHash, hash };
    fs.appendFileSync(this.auditPath(), `${JSON.stringify(entry)}\n`, 'utf8');
    const fd = fs.openSync(this.auditPath(), 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    this.auditSeq = seq;
    this.auditTailHash = hash;
    return entry;
  }

  auditTail(limit = 100, pluginId?: string): AuditEntry[] {
    const file = this.auditPath();
    if (!fs.existsSync(file)) return [];
    const out: AuditEntry[] = [];
    for (const line of fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)) {
      try {
        const e = JSON.parse(line) as AuditEntry;
        if (!pluginId || e.pluginId === pluginId) out.push(e);
      } catch { /* skip corrupt line; chain verification reports */ }
    }
    return out.slice(-limit);
  }

  verifyAuditChain(): { ok: boolean; entries: number; error?: string } {
    const file = this.auditPath();
    if (!fs.existsSync(file)) return { ok: true, entries: 0 };
    let prev = 'genesis';
    let count = 0;
    for (const line of fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)) {
      let e: AuditEntry;
      try { e = JSON.parse(line) as AuditEntry; } catch { return { ok: false, entries: count, error: `audit line ${count + 1} is not JSON` }; }
      if (e.prevHash !== prev) return { ok: false, entries: count, error: `audit chain broken at seq ${e.seq}` };
      const expect = sha256(canonical({ seq: e.seq, ts: e.ts, pluginId: e.pluginId, event: e.event, detail: e.detail, prevHash: e.prevHash }));
      if (expect !== e.hash) return { ok: false, entries: count, error: `audit hash mismatch at seq ${e.seq}` };
      prev = e.hash;
      count++;
    }
    return { ok: true, entries: count };
  }

  // ---- grants -------------------------------------------------------------

  grantsOf(id: string): string[] {
    return [...(this.registry.grants[id] ?? [])];
  }

  setGrants(id: string, grants: string[]): void {
    this.registry.grants[id] = [...new Set(grants)].sort();
    this.saveRegistry();
  }

  // ---- install / upgrade / rollback / uninstall ---------------------------

  private versionDir(id: string, version: string): string {
    return path.join(this.dir, id, 'versions', version);
  }

  pluginDir(id: string): string {
    const installed = this.registry.plugins[id];
    if (!installed) throw new PluginError(PLUGIN_ERR.NOT_FOUND, `plugin ${id} is not installed`);
    return this.versionDir(id, installed.version);
  }

  private validateBundle(bundle: PluginBundle): { manifest: PluginManifest; files: Map<string, Buffer>; payloadHash: string } {
    const manifest = parseManifest(bundle.manifest);
    const entries = Object.entries(bundle.files ?? {});
    if (entries.length === 0 || entries.length > MAX_PLUGIN_FILES) {
      throw new PluginError(PLUGIN_ERR.MANIFEST_INVALID, `plugin bundle must contain 1..${MAX_PLUGIN_FILES} files`);
    }
    const files = new Map<string, Buffer>();
    let total = 0;
    for (const [rawPath, b64] of entries) {
      const p = validatePluginPath(rawPath);
      if (files.has(p)) throw new PluginError(PLUGIN_ERR.MANIFEST_INVALID, `duplicate file in bundle: ${p}`);
      if (typeof b64 !== 'string') throw new PluginError(PLUGIN_ERR.MANIFEST_INVALID, `file ${p} content must be base64`);
      const bytes = Buffer.from(b64, 'base64');
      if (bytes.length > MAX_PLUGIN_FILE_BYTES) {
        throw new PluginError(PLUGIN_ERR.MANIFEST_INVALID, `file ${p} exceeds ${MAX_PLUGIN_FILE_BYTES} bytes`);
      }
      total += bytes.length;
      if (total > MAX_PLUGIN_TOTAL_BYTES) {
        throw new PluginError(PLUGIN_ERR.MANIFEST_INVALID, `plugin bundle exceeds ${MAX_PLUGIN_TOTAL_BYTES} bytes total`);
      }
      files.set(p, bytes);
    }
    if (!files.has(manifest.entry)) {
      throw new PluginError(PLUGIN_ERR.MANIFEST_INVALID, `bundle is missing entry file ${manifest.entry}`);
    }
    const lines = [...files.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([p, b]) => `${p}:${createHash('sha256').update(b).digest('hex')}`);
    return { manifest, files, payloadHash: sha256(lines.join('\n')) };
  }

  private writeVersion(manifest: PluginManifest, files: Map<string, Buffer>): void {
    const target = this.versionDir(manifest.id, manifest.version);
    const staging = path.join(this.dir, manifest.id, `.staging-${manifest.version}-${process.pid}-${Date.now()}`);
    fs.mkdirSync(staging, { recursive: true });
    try {
      for (const [p, bytes] of files) {
        const dest = path.join(staging, p);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, bytes);
      }
      writeFileAtomic(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
      fs.renameSync(staging, target);
    } catch (e) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw e;
    }
  }

  private flipPointer(id: string, version: string): void {
    writeFileAtomic(path.join(this.dir, id, 'current.json'), JSON.stringify({ version }));
  }

  install(bundle: PluginBundle): InstalledPlugin {
    const { manifest, files, payloadHash } = this.validateBundle(bundle);
    if (this.registry.plugins[manifest.id]) {
      throw new PluginError(PLUGIN_ERR.ALREADY_INSTALLED, `plugin ${manifest.id} is already installed; use upgrade`);
    }
    try {
      this.writeVersion(manifest, files);
    } catch (e) {
      throw new PluginError(PLUGIN_ERR.INSTALL_FAILED, `install failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    const now = new Date().toISOString();
    const installed: InstalledPlugin = { manifest, version: manifest.version, installedAt: now, updatedAt: now, payloadHash };
    this.registry.plugins[manifest.id] = installed;
    this.flipPointer(manifest.id, manifest.version);
    this.saveRegistry();
    this.audit(manifest.id, 'install', { version: manifest.version, payloadHash, license: manifest.license });
    return installed;
  }

  upgrade(bundle: PluginBundle): InstalledPlugin {
    const { manifest, files, payloadHash } = this.validateBundle(bundle);
    const existing = this.registry.plugins[manifest.id];
    if (!existing) throw new PluginError(PLUGIN_ERR.NOT_FOUND, `plugin ${manifest.id} is not installed; use install`);
    if (existing.version === manifest.version) {
      throw new PluginError(PLUGIN_ERR.UPGRADE_FAILED, `plugin ${manifest.id} is already at version ${manifest.version}`);
    }
    try {
      this.writeVersion(manifest, files);
    } catch (e) {
      // Pointer untouched: previous version remains current and intact.
      this.audit(manifest.id, 'upgrade-failed', { from: existing.version, to: manifest.version, error: e instanceof Error ? e.message : String(e) });
      throw new PluginError(PLUGIN_ERR.UPGRADE_FAILED, `upgrade failed, previous version intact: ${e instanceof Error ? e.message : String(e)}`);
    }
    const updated: InstalledPlugin = { ...existing, manifest, version: manifest.version, updatedAt: new Date().toISOString(), payloadHash };
    this.registry.plugins[manifest.id] = updated;
    this.flipPointer(manifest.id, manifest.version);
    this.saveRegistry();
    this.audit(manifest.id, 'upgrade', { from: existing.version, to: manifest.version, payloadHash });
    return updated;
  }

  rollback(id: string): InstalledPlugin {
    const existing = this.registry.plugins[id];
    if (!existing) throw new PluginError(PLUGIN_ERR.NOT_FOUND, `plugin ${id} is not installed`);
    const versionsDir = path.join(this.dir, id, 'versions');
    const versions = fs.existsSync(versionsDir) ? fs.readdirSync(versionsDir).filter((v) => v !== existing.version) : [];
    if (versions.length === 0) throw new PluginError(PLUGIN_ERR.INVALID_STATE, `plugin ${id} has no previous version to roll back to`);
    // Roll back to the most recently modified other version.
    const target = versions
      .map((v) => ({ v, mtime: fs.statSync(path.join(versionsDir, v)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)[0]!.v;
    const manifest = parseManifest(fs.readFileSync(path.join(versionsDir, target, 'manifest.json'), 'utf8'));
    const updated: InstalledPlugin = { ...existing, manifest, version: target, updatedAt: new Date().toISOString() };
    this.registry.plugins[id] = updated;
    this.flipPointer(id, target);
    this.saveRegistry();
    this.audit(id, 'rollback', { from: existing.version, to: target });
    return updated;
  }

  uninstall(id: string): void {
    if (!this.registry.plugins[id]) throw new PluginError(PLUGIN_ERR.NOT_FOUND, `plugin ${id} is not installed`);
    delete this.registry.plugins[id];
    delete this.registry.grants[id];
    this.saveRegistry();
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
    this.audit(id, 'uninstall', {});
  }

  // ---- scoped storage -------------------------------------------------------

  private storagePath(id: string): string {
    return path.join(this.dir, id, 'storage.json');
  }

  readStorage(id: string): Record<string, unknown> {
    const file = this.storagePath(id);
    if (!fs.existsSync(file)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  writeStorage(id: string, data: Record<string, unknown>): void {
    fs.mkdirSync(path.join(this.dir, id), { recursive: true });
    writeFileAtomic(this.storagePath(id), JSON.stringify(data));
  }
}
