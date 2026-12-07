// M28 disaster recovery: project backups, verified restore, drills,
// retention. Builds on M18 mechanisms (VersionStore snapshots, hash-
// chained audit, compatibility assessment) — no second version
// authority (bridge #30 constraint).
//
// Layout (under <projectDir>/.aether/backups/):
//   backup-store.json        {formatVersion, projectId, nextBackup}
//   blobs/<sha256>           content-addressed file store (dedup: an
//                            incremental backup stores only changed
//                            blobs; every backup stays logically full)
//   b<N>-<hash8>/backup-manifest.json   immutable backup record
//   restore-journal.json     present only while a restore is unfinished
//   trash-<restoreId>/       pre-restore scene dirs (never deleted by
//                            restore; prune removes them when safe)
//
// Consistency model: a backup cut is taken per scene from a recovered
// SceneStore (offline: load + checkpoint; checkpointed: caller already
// checkpointed through the Core Host). Files are copied into blobs and
// the COPY is then loaded and verified (state hash, revision,
// permission epoch/grants, WAL chain via store recovery). The manifest
// records the verified cut, never unverified claims. A backup is
// published by atomic rename only after every scene verifies.
//
// Restore model: verify first (corrupt backups are refused, never
// partially applied); compatibility refusal reuses M18 assessment +
// compat.reject audit; a pre-restore recovery-point backup preserves
// current data; scenes swap atomically per scene (stage -> verify ->
// rename live to trash -> rename staged in) under a journal so a
// kill -9 mid-restore leaves an explicit, resumable state; permission
// revocations after the backup point are re-applied as WAL tombstones
// with epochs above the pre-restore live epoch (no permission
// resurrection, bridge #27 hard fail); partial failure is reported
// per scene and never as overall success (TD-037 constraint). The
// live audit chain is preserved and extended, never replaced by an
// older chain.
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  AetherError, CommandExecutor, ERR, builtinRegistry,
  canonicalStringify, emptyScene, sha256Hex, stateHash,
  type SceneData,
} from '@aether/engine-core';
import { SceneStore } from '@aether/engine-core/node';
import { assessCompatibility, assessProjectOpen, type ProjectOpenAssessment } from './compat.js';
import { AuditLog } from './audit.js';
import { buildAssetVersionIndex, type AssetRecordLike, type AssetVersionIndexData } from './assets.js';
import { BACKUP_FORMAT_VERSION, BACKUP_STORE_FORMAT_VERSION, ENGINE_VERSION } from './registry.js';
import { VersionStore } from './store.js';

export interface SceneBackupCut {
  sceneId: string;
  revision: number;
  stateHash: string;
  formatVersion: number;
  permissionEpoch: number;
  grants: Record<string, string[]>;
  grantsDigest: string;
  checkpointGeneration: number;
  walCut: { segmentId: number; logSeq: number; hashChainAnchor: string };
  /** Scene-relative path -> blob sha256. */
  files: Record<string, string>;
  /** Runtime/transient files deliberately not backed up. */
  excludedFiles: string[];
}

export interface BackupManifest {
  formatVersion: number;
  backupId: string;
  backupNumber: number;
  kind: 'full' | 'pre-restore';
  label: string;
  createdAt: string;
  actor: string;
  engineVersion: string;
  projectId: string;
  projectName: string;
  /** True when some scenes could not be cut (recovery points only). */
  partial: boolean;
  skippedScenes: { sceneId: string; reason: string }[];
  /** M18 snapshot anchoring this backup point. */
  versionRef: { version: number; snapshotId: string } | null;
  scenes: SceneBackupCut[];
  /** Project-relative path -> blob sha256 (versions store copy). */
  projectFiles: Record<string, string>;
  auditChain: { count: number; headHash: string };
  logicalBytes: number;
  storedBytes: number;
  dedupedBytes: number;
}

export interface BackupListEntry {
  backupId: string;
  manifest?: BackupManifest;
  corrupt?: string;
}

export interface BackupVerifyResult {
  ok: boolean;
  backupId: string;
  errors: string[];
  scenes: { sceneId: string; ok: boolean; revision?: number; stateHash?: string; errors: string[] }[];
  auditChainOk: boolean;
  compat: ProjectOpenAssessment | null;
}

export interface SceneRestoreOutcome {
  sceneId: string;
  status: 'restored' | 'failed' | 'skipped-verified';
  revision?: number;
  stateHash?: string;
  permissionEpochBefore?: number;
  permissionEpochAfter?: number;
  tombstonesApplied: { actor: string; capability: string; epoch: number }[];
  grantsAfterBackupNotRestored: { actor: string; capability: string }[];
  livePermissionStateUnreadable?: string;
  error?: string;
}

export interface RestoreResult {
  ok: boolean;
  backupId: string;
  restoreId: string;
  mode: 'in-place' | 'fresh';
  recoveryPointBackupId: string | null;
  recoveryPointSkipped: { sceneId: string; reason: string }[];
  scenes: SceneRestoreOutcome[];
  /** Live scenes absent from the backup: left untouched, reported. */
  scenesNotInBackup: string[];
  trashDir: string | null;
  resultVersion?: number;
  message: string;
}

export interface DrillResult {
  ok: boolean;
  backupId: string;
  verify: BackupVerifyResult;
  scenes: { sceneId: string; ok: boolean; revision?: number; stateHash?: string; permissionEpoch?: number; error?: string }[];
  message: string;
}

export interface PruneResult {
  ok: boolean;
  deletedBackups: string[];
  keptBackups: string[];
  gcBlobs: number;
  freedBytes: number;
  removedTrashDirs: string[];
  message: string;
}

export interface BackupHooks {
  /** Fault injection: throw to simulate blob-write failure (disk full). */
  beforeBlobWrite?: (hash: string, relPath: string) => void;
  /** Progress/fault hook at journal phase transitions (kill tests). */
  onRestorePhase?: (phase: string, sceneId?: string) => void;
}

interface BackupStoreFile {
  formatVersion: number;
  projectId: string;
  nextBackup: number;
}

interface RestoreJournal {
  formatVersion: 1;
  restoreId: string;
  backupId: string;
  actor: string;
  startedAt: string;
  phase: 'prepared' | 'restoring' | 'done' | 'rolled-back';
  recoveryPointBackupId: string | null;
  recoveryPointSkipped: { sceneId: string; reason: string }[];
  livePermissions: Record<string, { epoch: number; grants: Record<string, string[]> } | { unreadable: string }>;
  scenes: Record<string, { status: 'pending' | 'staged' | 'swapped' | 'reconciled' | 'verified' | 'failed'; error?: string }>;
  trashDir: string;
}

const RUNTIME_FILES = new Set([
  'authority.lock', 'authority.lock.json', 'authority.epoch', 'core-host.json',
]);
const WAL_RUNTIME = /^wal\/(lock|req|resp|.*\.lock.*|\.wal-lockctl-[^/]+\/.*)$/;

function fsyncFile(p: string): void {
  const fd = fs.openSync(p, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function writeFileAtomic(p: string, content: string | Buffer): void {
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content);
  fsyncFile(tmp);
  fs.renameSync(tmp, p);
}

function walkFiles(dir: string, base = '', skipped?: string[]): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    const st = fs.statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full, rel, skipped));
    // Regular files only: FIFOs/sockets/devices (e.g. the WAL lock
    // helper's control pipes under wal/.wal-lockctl-*/) must never be
    // read — readFileSync on a FIFO blocks forever.
    else if (st.isFile()) out.push(rel);
    else skipped?.push(rel);
  }
  return out;
}

function grantsDigest(grants: Record<string, string[]>): string {
  const norm: Record<string, string[]> = {};
  for (const actor of Object.keys(grants).sort()) norm[actor] = [...grants[actor]!].sort();
  return sha256Hex(canonicalStringify(norm));
}

function hostAlive(sceneDir: string): boolean {
  const infoPath = path.join(sceneDir, 'authority.lock.json');
  if (!fs.existsSync(infoPath)) return false;
  try {
    const info = JSON.parse(fs.readFileSync(infoPath, 'utf8')) as { pid?: number };
    if (!info.pid) return false;
    process.kill(info.pid, 0);
    return true;
  } catch {
    return false;
  }
}

interface LoadedScene {
  state: SceneData;
  revision: number;
  permissionEpoch: number;
  grants: Record<string, string[]>;
  checkpointGeneration: number;
  walCut: { segmentId: number; logSeq: number; hashChainAnchor: string };
}

/** Load a scene store and rebuild executor-derived state (permissions). */
async function loadScene(sceneDir: string, sceneId: string): Promise<LoadedScene> {
  const store = new SceneStore(sceneDir);
  const loaded = await store.load();
  if (!loaded) throw new AetherError(ERR.CORRUPTION, `scene ${sceneId} has no checkpoint manifest`);
  if (loaded.corruption) {
    throw new AetherError(ERR.CORRUPTION, `scene ${sceneId} WAL corruption (${loaded.corruption.class}): ${loaded.corruption.detail}`);
  }
  if (loaded.missingAssets && loaded.missingAssets.length > 0) {
    throw new AetherError(ERR.CORRUPTION, `scene ${sceneId} missing referenced assets: ${loaded.missingAssets.map((a) => a.assetId).join(', ')}`);
  }
  const executor = new CommandExecutor({
    initialScene: emptyScene(sceneId, sceneId),
    registry: builtinRegistry(),
    persistence: store,
    assets: store.assets,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'] },
  });
  executor.restoreFromRecords(loaded.state, loaded.revision, loaded.records, loaded.executorState, loaded.recordTimestamps);
  const perm = executor.permissions.snapshot();
  const pos = store.walPosition();
  const result: LoadedScene = {
    state: executor.getState(),
    revision: loaded.revision,
    permissionEpoch: perm.epoch,
    grants: perm.grants,
    checkpointGeneration: loaded.manifest.generation,
    walCut: { segmentId: pos.segmentId, logSeq: pos.logSeq, hashChainAnchor: pos.lastHash },
  };
  store.close();
  return result;
}

export class BackupStore {
  readonly dir: string;
  private readonly blobsDir: string;
  private readonly projectDir: string;
  private readonly versions: VersionStore;
  private storeFile: BackupStoreFile;
  private hooks: BackupHooks;

  constructor(projectDir: string, projectId: string, opts: { hooks?: BackupHooks } = {}) {
    this.projectDir = projectDir;
    this.dir = path.join(projectDir, '.aether', 'backups');
    this.blobsDir = path.join(this.dir, 'blobs');
    fs.mkdirSync(this.blobsDir, { recursive: true });
    const storePath = path.join(this.dir, 'backup-store.json');
    if (fs.existsSync(storePath)) {
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8')) as BackupStoreFile;
      if (parsed.formatVersion !== BACKUP_STORE_FORMAT_VERSION) {
        throw new AetherError(ERR.MIGRATION_FAILED, `backup store formatVersion ${String(parsed.formatVersion)} unsupported`);
      }
      if (parsed.projectId !== projectId) {
        throw new AetherError(ERR.VALIDATION, `backup store belongs to project ${parsed.projectId}, not ${projectId}`);
      }
      this.storeFile = parsed;
    } else {
      this.storeFile = { formatVersion: BACKUP_STORE_FORMAT_VERSION, projectId, nextBackup: 1 };
      this.persistStoreFile();
    }
    this.versions = new VersionStore(projectDir, projectId);
    this.hooks = opts.hooks ?? {};
  }

  get projectId(): string { return this.storeFile.projectId; }
  get nextBackup(): number { return this.storeFile.nextBackup; }
  get audit() { return this.versions.audit; }

  private persistStoreFile(): void {
    writeFileAtomic(path.join(this.dir, 'backup-store.json'), JSON.stringify(this.storeFile, null, 2));
  }

  private blobPath(hash: string): string {
    return path.join(this.blobsDir, hash);
  }

  private putBlob(content: Buffer, relPath: string): { hash: string; stored: boolean } {
    const hash = sha256Hex(content);
    const p = this.blobPath(hash);
    if (fs.existsSync(p)) return { hash, stored: false };
    this.hooks.beforeBlobWrite?.(hash, relPath);
    const tmp = `${p}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, content);
    fsyncFile(tmp);
    fs.renameSync(tmp, p);
    return { hash, stored: true };
  }

  private readBlob(hash: string): Buffer {
    const p = this.blobPath(hash);
    if (!fs.existsSync(p)) throw new AetherError(ERR.CORRUPTION, `backup blob ${hash} missing`);
    const content = fs.readFileSync(p);
    if (sha256Hex(content) !== hash) {
      throw new AetherError(ERR.CORRUPTION, `backup blob ${hash} hash mismatch (content tampered or truncated)`);
    }
    return content;
  }

  sceneDirs(): { sceneId: string; dir: string }[] {
    const scenesDir = path.join(this.projectDir, 'scenes');
    if (!fs.existsSync(scenesDir)) return [];
    return fs.readdirSync(scenesDir).sort()
      .filter((name) => fs.statSync(path.join(scenesDir, name)).isDirectory())
      .map((sceneId) => ({ sceneId, dir: path.join(scenesDir, sceneId) }));
  }

  listBackups(): BackupListEntry[] {
    const out: BackupListEntry[] = [];
    for (const name of fs.readdirSync(this.dir).sort()) {
      if (!/^b\d+-/.test(name)) continue;
      const p = path.join(this.dir, name, 'backup-manifest.json');
      if (!fs.existsSync(p)) {
        out.push({ backupId: name, corrupt: 'backup-manifest.json missing' });
        continue;
      }
      try {
        const manifest = JSON.parse(fs.readFileSync(p, 'utf8')) as BackupManifest;
        if (manifest.backupId !== name) {
          out.push({ backupId: name, corrupt: `manifest backupId ${manifest.backupId} does not match directory` });
        } else {
          out.push({ backupId: name, manifest });
        }
      } catch (e) {
        out.push({ backupId: name, corrupt: `manifest unparseable: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
    return out.sort((a, b) => (a.manifest?.backupNumber ?? 0) - (b.manifest?.backupNumber ?? 0));
  }

  getBackup(backupId: string): BackupManifest {
    const entry = this.listBackups().find((b) => b.backupId === backupId);
    if (!entry) throw new AetherError(ERR.VALIDATION, `backup ${backupId} not found`);
    if (!entry.manifest) throw new AetherError(ERR.CORRUPTION, `backup ${backupId} corrupt: ${entry.corrupt}`);
    return entry.manifest;
  }

  private journalPath(): string {
    return path.join(this.dir, 'restore-journal.json');
  }

  readJournal(): RestoreJournal | null {
    const p = this.journalPath();
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8')) as RestoreJournal;
  }

  private writeJournal(journal: RestoreJournal): void {
    writeFileAtomic(this.journalPath(), JSON.stringify(journal, null, 2));
  }

  private assertNoUnfinishedRestore(op: string): void {
    const j = this.readJournal();
    if (j && (j.phase === 'prepared' || j.phase === 'restoring')) {
      throw new AetherError(
        ERR.VALIDATION,
        `unfinished restore ${j.restoreId} of backup ${j.backupId} (phase ${j.phase}); resume or roll back that restore before ${op}`,
        { restoreId: j.restoreId, backupId: j.backupId, phase: j.phase },
      );
    }
  }

  /** Enumerate a scene dir's backup file set (allowlist + exclusions). */
  private sceneFileSet(sceneDir: string): { include: string[]; excluded: string[] } {
    const include: string[] = [];
    const excluded: string[] = [];
    const nonRegular: string[] = [];
    for (const rel of walkFiles(sceneDir, '', nonRegular)) {
      const base = path.basename(rel);
      if (
        RUNTIME_FILES.has(base)
        || base.startsWith('.tmp-')
        || rel.startsWith('assets/staging/')
        || WAL_RUNTIME.test(rel)
        || rel === 'wal/lock'
      ) {
        excluded.push(rel);
      } else {
        include.push(rel);
      }
    }
    excluded.push(...nonRegular);
    return { include, excluded };
  }

  private materializeFiles(files: Record<string, string>, targetDir: string): void {
    for (const [rel, hash] of Object.entries(files)) {
      const dest = path.join(targetDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const content = this.readBlob(hash);
      const tmp = `${dest}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, content);
      fsyncFile(tmp);
      fs.renameSync(tmp, dest);
    }
  }

  private assetIndexFromSceneDirs(dirs: { dir: string }[]): AssetVersionIndexData {
    const records: AssetRecordLike[] = [];
    for (const { dir } of dirs) {
      const published = path.join(dir, 'assets', 'published');
      if (!fs.existsSync(published)) continue;
      for (const name of fs.readdirSync(published).sort()) {
        if (!name.endsWith('.json')) continue;
        try {
          const rec = JSON.parse(fs.readFileSync(path.join(published, name), 'utf8')) as AssetRecordLike;
          if (rec.assetId && rec.contentHash) records.push(rec);
        } catch { /* unreadable asset record: surfaced by scene load checks */ }
      }
    }
    return buildAssetVersionIndex(records);
  }

  /**
   * Create a backup. Mode 'offline' (default) refuses live Core Hosts
   * and checkpoints each scene itself; mode 'checkpointed' is for the
   * backend, which checkpoints through the host first — the cut is
   * still taken from the verified copy, so frames appended during the
   * copy only ever extend the cut to a later committed revision.
   */
  async createBackup(opts: {
    actor: string;
    label?: string;
    kind?: 'full' | 'pre-restore';
    projectName: string;
    mode?: 'offline' | 'checkpointed';
    allowPartial?: boolean;
  }): Promise<BackupManifest> {
    this.assertNoUnfinishedRestore('creating a backup');
    const mode = opts.mode ?? 'offline';
    const backupNumber = this.storeFile.nextBackup;
    const cuts: SceneBackupCut[] = [];
    const skipped: { sceneId: string; reason: string }[] = [];
    const cutStates: { sceneId: string; data: SceneData; revision: number }[] = [];
    let logicalBytes = 0;
    let storedBytes = 0;
    let dedupedBytes = 0;
    const tmpRoot = path.join(this.dir, `.tmp-backup-${backupNumber}-${process.pid}`);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.mkdirSync(tmpRoot, { recursive: true });
    try {
      for (const { sceneId, dir } of this.sceneDirs()) {
        try {
          if (mode === 'offline' && hostAlive(dir)) {
            throw new AetherError(ERR.LOCK_HELD, `scene ${sceneId} has a live Core Host; close the scene or use the backend backup endpoint (host checkpoint)`);
          }
          const store = new SceneStore(dir);
          if (!store.exists()) {
            skipped.push({ sceneId, reason: 'scene store not initialized (no checkpoint manifest)' });
            continue;
          }
          if (mode === 'offline') {
            // Recover + publish a fresh checkpoint generation so the
            // copy is anchored at a clean, independently recoverable
            // cut (the same operation the Core Host performs).
            const raw = await store.load();
            if (!raw) throw new AetherError(ERR.CORRUPTION, `scene ${sceneId} failed to load for backup`);
            if (raw.corruption) {
              throw new AetherError(ERR.CORRUPTION, `scene ${sceneId} WAL corruption (${raw.corruption.class}): ${raw.corruption.detail}`);
            }
            const executor = new CommandExecutor({
              initialScene: emptyScene(sceneId, sceneId),
              registry: builtinRegistry(),
              persistence: store,
              assets: store.assets,
              initialGrants: { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'] },
            });
            executor.restoreFromRecords(raw.state, raw.revision, raw.records, raw.executorState, raw.recordTimestamps);
            store.checkpoint(executor.getState(), executor.currentRevision, executor.permissions.epoch, executor.exportCheckpointState());
          }
          store.close();
          const { include, excluded } = this.sceneFileSet(dir);
          const files: Record<string, string> = {};
          for (const rel of include) {
            const content = fs.readFileSync(path.join(dir, rel));
            logicalBytes += content.length;
            const { hash, stored } = this.putBlob(content, `scenes/${sceneId}/${rel}`);
            if (stored) storedBytes += content.length; else dedupedBytes += content.length;
            files[rel] = hash;
          }
          // Verify the copy: materialize and load; the manifest records
          // the verified cut values.
          const verifyDir = path.join(tmpRoot, 'verify', sceneId);
          fs.mkdirSync(verifyDir, { recursive: true });
          this.materializeFiles(files, verifyDir);
          const verified = await loadScene(verifyDir, sceneId);
          cuts.push({
            sceneId,
            revision: verified.revision,
            stateHash: stateHash(verified.state),
            formatVersion: verified.state.formatVersion,
            permissionEpoch: verified.permissionEpoch,
            grants: verified.grants,
            grantsDigest: grantsDigest(verified.grants),
            checkpointGeneration: verified.checkpointGeneration,
            walCut: verified.walCut,
            files,
            excludedFiles: excluded,
          });
          cutStates.push({ sceneId, data: verified.state, revision: verified.revision });
        } catch (e) {
          const reason = e instanceof Error ? e.message : String(e);
          if (!opts.allowPartial) throw e;
          skipped.push({ sceneId, reason });
        }
      }
      if (cuts.length === 0 && this.sceneDirs().length > 0 && !opts.allowPartial) {
        throw new AetherError(ERR.VALIDATION, 'no scene could be backed up');
      }
      // Anchor the backup point in the M18 version store.
      let versionRef: BackupManifest['versionRef'] = null;
      if (cutStates.length > 0) {
        const snap = this.versions.createSnapshot({
          label: `backup point b${backupNumber}`,
          actor: opts.actor,
          kind: 'snapshot',
          scenes: cutStates,
          assets: this.assetIndexFromSceneDirs(this.sceneDirs()),
          projectName: opts.projectName,
        });
        versionRef = { version: snap.version, snapshotId: snap.snapshotId };
      }
      const backupId = `b${backupNumber}-${sha256Hex(canonicalStringify({
        backupNumber, projectId: this.projectId,
        scenes: cuts.map((c) => ({ sceneId: c.sceneId, stateHash: c.stateHash, revision: c.revision })),
        versionRef,
      })).slice(0, 8)}`;
      this.audit.append({
        actor: opts.actor, action: 'backup.create', domain: 'project', subject: this.projectId,
        fromVersion: null, toVersion: backupId, basis: versionRef?.snapshotId ?? 'no-scenes',
        detail: {
          ok: true, kind: opts.kind ?? 'full', label: opts.label ?? 'backup',
          scenes: cuts.map((c) => c.sceneId), skipped, partial: skipped.length > 0,
        },
      });
      // Copy the versions store (includes the anchor snapshot + the
      // backup.create audit record) so a fresh restore is self-contained.
      const projectFiles: Record<string, string> = {};
      const versionsDir = path.join(this.projectDir, '.aether', 'versions');
      for (const rel of walkFiles(versionsDir)) {
        if (path.basename(rel).startsWith('.tmp-')) continue;
        const content = fs.readFileSync(path.join(versionsDir, rel));
        logicalBytes += content.length;
        const { hash, stored } = this.putBlob(content, `versions/${rel}`);
        if (stored) storedBytes += content.length; else dedupedBytes += content.length;
        projectFiles[`versions/${rel}`] = hash;
      }
      const chain = this.audit.verify();
      const records = this.audit.list();
      const manifest: BackupManifest = {
        formatVersion: BACKUP_FORMAT_VERSION,
        backupId,
        backupNumber,
        kind: opts.kind ?? 'full',
        label: opts.label ?? 'backup',
        createdAt: new Date().toISOString(),
        actor: opts.actor,
        engineVersion: ENGINE_VERSION,
        projectId: this.projectId,
        projectName: opts.projectName,
        partial: skipped.length > 0,
        skippedScenes: skipped,
        versionRef,
        scenes: cuts,
        projectFiles,
        auditChain: { count: records.length, headHash: records.at(-1)?.hash ?? '0'.repeat(64) },
        logicalBytes, storedBytes, dedupedBytes,
      };
      if (!chain.ok) {
        throw new AetherError(ERR.CORRUPTION, `audit chain broken at seq ${chain.brokenAtSeq} before backup publish`);
      }
      const finalDir = path.join(this.dir, backupId);
      const tmpDir = path.join(this.dir, `.tmp-${backupId}`);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.mkdirSync(tmpDir, { recursive: true });
      writeFileAtomic(path.join(tmpDir, 'backup-manifest.json'), JSON.stringify(manifest, null, 2));
      fs.renameSync(tmpDir, finalDir);
      this.storeFile.nextBackup = backupNumber + 1;
      this.persistStoreFile();
      return manifest;
    } catch (e) {
      try {
        this.audit.append({
          actor: opts.actor, action: 'backup.create', domain: 'project', subject: this.projectId,
          fromVersion: null, toVersion: null, basis: `b${backupNumber}`,
          detail: { ok: false, error: e instanceof Error ? e.message : String(e) },
        });
      } catch { /* audit itself unavailable (e.g. disk full): surface original error */ }
      throw e;
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }

  /** Verify a backup end to end without touching live data. */
  async verifyBackup(backupId: string, opts: { actor?: string; audit?: boolean } = {}): Promise<BackupVerifyResult> {
    const errors: string[] = [];
    const sceneResults: BackupVerifyResult['scenes'] = [];
    let manifest: BackupManifest;
    try {
      manifest = this.getBackup(backupId);
    } catch (e) {
      return { ok: false, backupId, errors: [e instanceof Error ? e.message : String(e)], scenes: [], auditChainOk: false, compat: null };
    }
    const formatCheck = assessCompatibility('aether.backup', manifest.formatVersion);
    if (formatCheck.verdict === 'INCOMPATIBLE' || formatCheck.verdict === 'UNKNOWN_FORMAT') {
      errors.push(`backup format: ${formatCheck.reason}`);
    }
    if (manifest.projectId !== this.projectId) {
      errors.push(`backup belongs to project ${manifest.projectId}, not ${this.projectId}`);
    }
    const tmpRoot = path.join(this.dir, `.tmp-verify-${backupId}-${process.pid}`);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.mkdirSync(tmpRoot, { recursive: true });
    try {
      for (const cut of manifest.scenes) {
        const sceneErrors: string[] = [];
        let revision: number | undefined;
        let hash: string | undefined;
        try {
          const verifyDir = path.join(tmpRoot, cut.sceneId);
          fs.mkdirSync(verifyDir, { recursive: true });
          this.materializeFiles(cut.files, verifyDir);
          const loaded = await loadScene(verifyDir, cut.sceneId);
          revision = loaded.revision;
          hash = stateHash(loaded.state);
          if (hash !== cut.stateHash) sceneErrors.push(`state hash mismatch: manifest ${cut.stateHash}, loaded ${hash}`);
          if (loaded.revision !== cut.revision) sceneErrors.push(`revision mismatch: manifest ${cut.revision}, loaded ${loaded.revision}`);
          if (loaded.permissionEpoch !== cut.permissionEpoch) sceneErrors.push(`permission epoch mismatch: manifest ${cut.permissionEpoch}, loaded ${loaded.permissionEpoch}`);
          if (grantsDigest(loaded.grants) !== cut.grantsDigest) sceneErrors.push('grants digest mismatch');
          if (loaded.walCut.hashChainAnchor !== cut.walCut.hashChainAnchor) sceneErrors.push('WAL hash-chain anchor mismatch');
        } catch (e) {
          sceneErrors.push(e instanceof Error ? e.message : String(e));
        }
        sceneResults.push({ sceneId: cut.sceneId, ok: sceneErrors.length === 0, ...(revision !== undefined ? { revision } : {}), ...(hash ? { stateHash: hash } : {}), errors: sceneErrors });
        errors.push(...sceneErrors.map((m) => `scene ${cut.sceneId}: ${m}`));
      }
      // Project files + audit chain copy.
      let auditChainOk = false;
      try {
        const versionsDir = path.join(tmpRoot, 'versions');
        const versionFiles: Record<string, string> = {};
        for (const [rel, hash] of Object.entries(manifest.projectFiles)) {
          if (rel.startsWith('versions/')) versionFiles[rel.slice('versions/'.length)] = hash;
        }
        this.materializeFiles(versionFiles, versionsDir);
        const chain = new AuditLog(versionsDir).verify();
        auditChainOk = chain.ok;
        if (!chain.ok) errors.push(`backup audit chain broken at seq ${chain.brokenAtSeq}: ${chain.reason}`);
        const records = new AuditLog(versionsDir).list();
        const head = records.at(-1)?.hash ?? '0'.repeat(64);
        if (head !== manifest.auditChain.headHash || records.length !== manifest.auditChain.count) {
          errors.push(`backup audit head mismatch: manifest ${manifest.auditChain.headHash}/${manifest.auditChain.count}, copy ${head}/${records.length}`);
          auditChainOk = false;
        }
      } catch (e) {
        errors.push(`project files: ${e instanceof Error ? e.message : String(e)}`);
      }
      const compat = assessProjectOpen({
        engineVersion: manifest.engineVersion,
        scenes: manifest.scenes.map((c) => ({ sceneId: c.sceneId, formatVersion: c.formatVersion })),
        basis: `backup ${backupId}`,
      });
      const ok = errors.length === 0;
      if (opts.audit) {
        this.audit.append({
          actor: opts.actor ?? 'owner', action: 'backup.verify', domain: 'project', subject: this.projectId,
          fromVersion: null, toVersion: backupId, basis: backupId,
          detail: { ok, errors: errors.slice(0, 10) },
        });
      }
      return { ok, backupId, errors, scenes: sceneResults, auditChainOk, compat };
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }

  private async readLivePermissions(sceneId: string, dir: string): Promise<{ epoch: number; grants: Record<string, string[]> } | { unreadable: string }> {
    try {
      const loaded = await loadScene(dir, sceneId);
      return { epoch: loaded.permissionEpoch, grants: loaded.grants };
    } catch (e) {
      return { unreadable: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * Restore a backup over the live project. See the file header for the
   * contract: verify-first, recovery point, journaled per-scene atomic
   * swaps, permission tombstone reconciliation, explicit partial
   * failure. Resuming an interrupted restore is the same call with the
   * same backupId (the journal drives continuation).
   */
  async restoreBackup(backupId: string, opts: {
    actor: string;
    projectName: string;
    mode?: 'offline' | 'checkpointed';
  }): Promise<RestoreResult> {
    const mode = opts.mode ?? 'offline';
    const manifest = this.getBackup(backupId);
    const existing = this.readJournal();
    let journal: RestoreJournal;
    if (existing && (existing.phase === 'prepared' || existing.phase === 'restoring')) {
      if (existing.backupId !== backupId) {
        throw new AetherError(ERR.VALIDATION, `unfinished restore ${existing.restoreId} of backup ${existing.backupId}; resume or roll it back before restoring ${backupId}`);
      }
      journal = existing;
    } else {
      // Fresh restore: verify + compat preflight before anything moves.
      const verify = await this.verifyBackup(backupId);
      if (!verify.ok) {
        this.audit.append({
          actor: opts.actor, action: 'backup.restore', domain: 'project', subject: this.projectId,
          fromVersion: null, toVersion: backupId, basis: backupId,
          detail: { ok: false, phase: 'preflight-verify', errors: verify.errors.slice(0, 10) },
        });
        throw new AetherError(ERR.CORRUPTION, `backup ${backupId} failed verification; restore refused: ${verify.errors.slice(0, 3).join('; ')}`);
      }
      if (verify.compat && (verify.compat.verdict === 'INCOMPATIBLE' || verify.compat.verdict === 'UNKNOWN_FORMAT')) {
        this.audit.append({
          actor: opts.actor, action: 'compat.reject', domain: 'project', subject: this.projectId,
          fromVersion: manifest.engineVersion, toVersion: ENGINE_VERSION, basis: backupId,
          detail: { reason: verify.compat.reason },
        });
        throw new AetherError(ERR.MIGRATION_FAILED, `backup ${backupId}: ${verify.compat.reason}`);
      }
      const restoreId = `r${Date.now().toString(36)}-${sha256Hex(`${backupId}:${Date.now()}`).slice(0, 6)}`;
      const livePermissions: RestoreJournal['livePermissions'] = {};
      for (const { sceneId, dir } of this.sceneDirs()) {
        if (mode === 'offline' && hostAlive(dir)) {
          throw new AetherError(ERR.LOCK_HELD, `scene ${sceneId} has a live Core Host; close the scene before restoring`);
        }
        livePermissions[sceneId] = await this.readLivePermissions(sceneId, dir);
      }
      // Recovery point: preserve current data before any swap. Scenes
      // that cannot even load (the disaster case) are skipped loudly;
      // their dirs are still preserved in trash during the swap.
      let recoveryPointBackupId: string | null = null;
      let recoveryPointSkipped: { sceneId: string; reason: string }[] = [];
      try {
        const rp = await this.createBackup({
          actor: opts.actor, label: `pre-restore of ${backupId}`, kind: 'pre-restore',
          projectName: opts.projectName, mode, allowPartial: true,
        });
        recoveryPointBackupId = rp.backupId;
        recoveryPointSkipped = rp.skippedScenes;
      } catch (e) {
        this.audit.append({
          actor: opts.actor, action: 'backup.restore', domain: 'project', subject: this.projectId,
          fromVersion: null, toVersion: backupId, basis: backupId,
          detail: { ok: false, phase: 'recovery-point', error: e instanceof Error ? e.message : String(e) },
        });
        throw new AetherError(ERR.PERSISTENCE_FAULT, `recovery-point backup failed; restore aborted before any change: ${e instanceof Error ? e.message : String(e)}`);
      }
      journal = {
        formatVersion: 1,
        restoreId,
        backupId,
        actor: opts.actor,
        startedAt: new Date().toISOString(),
        phase: 'prepared',
        recoveryPointBackupId,
        recoveryPointSkipped,
        livePermissions,
        scenes: Object.fromEntries(manifest.scenes.map((c) => [c.sceneId, { status: 'pending' as const }])),
        trashDir: path.join(this.dir, `trash-${restoreId}`),
      };
      this.writeJournal(journal);
      this.hooks.onRestorePhase?.('prepared');
    }

    journal.phase = 'restoring';
    this.writeJournal(journal);
    const outcomes: SceneRestoreOutcome[] = [];
    const stageRoot = path.join(this.dir, `.tmp-restore-${journal.restoreId}`);
    let anyFailed = false;
    for (const cut of manifest.scenes) {
      const sceneState = journal.scenes[cut.sceneId] ?? { status: 'pending' as const };
      journal.scenes[cut.sceneId] = sceneState;
      if (sceneState.status === 'verified') {
        outcomes.push({
          sceneId: cut.sceneId, status: 'skipped-verified', revision: cut.revision,
          stateHash: cut.stateHash, tombstonesApplied: [], grantsAfterBackupNotRestored: [],
        });
        continue;
      }
      try {
        const liveDir = path.join(this.projectDir, 'scenes', cut.sceneId);
        if (mode === 'offline' && fs.existsSync(liveDir) && hostAlive(liveDir)) {
          throw new AetherError(ERR.LOCK_HELD, `scene ${cut.sceneId} has a live Core Host`);
        }
        // Stage + verify the staged copy before it becomes live.
        const stageDir = path.join(stageRoot, cut.sceneId);
        fs.rmSync(stageDir, { recursive: true, force: true });
        fs.mkdirSync(stageDir, { recursive: true });
        this.materializeFiles(cut.files, stageDir);
        const staged = await loadScene(stageDir, cut.sceneId);
        if (stateHash(staged.state) !== cut.stateHash || staged.revision !== cut.revision) {
          throw new AetherError(ERR.CORRUPTION, `staged scene ${cut.sceneId} does not match backup cut`);
        }
        sceneState.status = 'staged';
        this.writeJournal(journal);
        this.hooks.onRestorePhase?.('staged', cut.sceneId);
        // Swap: live -> trash (preserved), staged -> live. Resume-safe:
        // every crash point between the two renames is recoverable.
        fs.mkdirSync(journal.trashDir, { recursive: true });
        const trashScene = path.join(journal.trashDir, cut.sceneId);
        const liveExists = fs.existsSync(liveDir);
        const trashExists = fs.existsSync(trashScene);
        if (liveExists && trashExists) {
          // A previous attempt already swapped (live is the restored
          // dir) or crashed after staging a second time. Keep live
          // only if it already matches the cut; otherwise displace it
          // into trash (never delete) and swap the staged copy in.
          const current = await loadScene(liveDir, cut.sceneId).catch(() => null);
          if (current && stateHash(current.state) === cut.stateHash) {
            fs.rmSync(stageDir, { recursive: true, force: true });
          } else {
            fs.renameSync(liveDir, path.join(journal.trashDir, `${cut.sceneId}.displaced-${Date.now().toString(36)}`));
            fs.renameSync(stageDir, liveDir);
          }
        } else if (liveExists) {
          fs.renameSync(liveDir, trashScene);
          fs.renameSync(stageDir, liveDir);
        } else {
          // New scene, or crash between live->trash and staged->live.
          fs.renameSync(stageDir, liveDir);
        }
        sceneState.status = 'swapped';
        this.writeJournal(journal);
        this.hooks.onRestorePhase?.('swapped', cut.sceneId);
        // Permission reconciliation: revocations after the backup
        // point stay revoked (tombstones), epoch never goes backwards.
        const livePerm = journal.livePermissions[cut.sceneId];
        const outcome: SceneRestoreOutcome = {
          sceneId: cut.sceneId, status: 'restored', revision: cut.revision,
          stateHash: cut.stateHash, tombstonesApplied: [], grantsAfterBackupNotRestored: [],
        };
        if (livePerm && 'epoch' in livePerm) {
          outcome.permissionEpochBefore = livePerm.epoch;
          const tombstones: { actor: string; capability: string }[] = [];
          for (const [actor, caps] of Object.entries(cut.grants)) {
            for (const cap of caps) {
              if (!(livePerm.grants[actor] ?? []).includes(cap)) tombstones.push({ actor, capability: cap });
            }
          }
          for (const [actor, caps] of Object.entries(livePerm.grants)) {
            for (const cap of caps) {
              if (!(cut.grants[actor] ?? []).includes(cap)) {
                outcome.grantsAfterBackupNotRestored.push({ actor, capability: cap });
              }
            }
          }
          if (tombstones.length > 0) {
            const store = new SceneStore(liveDir);
            const raw = await store.load();
            const executor = new CommandExecutor({
              initialScene: emptyScene(cut.sceneId, cut.sceneId),
              registry: builtinRegistry(),
              persistence: store,
              assets: store.assets,
              initialGrants: { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'] },
            });
            executor.restoreFromRecords(raw!.state, raw!.revision, raw!.records, raw!.executorState, raw!.recordTimestamps);
            const applied = await executor.applyPermissionTombstones(tombstones, livePerm.epoch);
            outcome.tombstonesApplied = applied.applied;
            outcome.permissionEpochAfter = applied.epoch;
            store.checkpoint(executor.getState(), executor.currentRevision, executor.permissions.epoch, executor.exportCheckpointState());
            store.close();
          } else {
            outcome.permissionEpochAfter = cut.permissionEpoch;
          }
        } else {
          outcome.livePermissionStateUnreadable = livePerm && 'unreadable' in livePerm ? livePerm.unreadable : 'scene not present before restore';
          outcome.permissionEpochAfter = cut.permissionEpoch;
        }
        sceneState.status = 'reconciled';
        this.writeJournal(journal);
        this.hooks.onRestorePhase?.('reconciled', cut.sceneId);
        // Final verification of the live restored scene.
        const after = await loadScene(liveDir, cut.sceneId);
        if (stateHash(after.state) !== cut.stateHash) {
          throw new AetherError(ERR.CORRUPTION, `restored scene ${cut.sceneId} state hash ${stateHash(after.state)} != backup cut ${cut.stateHash}`);
        }
        if (livePerm && 'epoch' in livePerm) {
          const expectedGrants: Record<string, string[]> = {};
          for (const [actor, caps] of Object.entries(cut.grants)) {
            expectedGrants[actor] = caps.filter((cap) => (livePerm.grants[actor] ?? []).includes(cap));
          }
          if (grantsDigest(after.grants) !== grantsDigest(expectedGrants)) {
            throw new AetherError(ERR.CORRUPTION, `restored scene ${cut.sceneId} grants do not match reconciled expectation (permission resurrection or loss)`);
          }
          // Epoch invariants: monotonic within the restored chain, and
          // strictly above the pre-restore live epoch whenever
          // tombstones were applied (their records carry those epochs).
          if (after.permissionEpoch < cut.permissionEpoch) {
            throw new AetherError(ERR.CORRUPTION, `restored scene ${cut.sceneId} permission epoch ${after.permissionEpoch} below backup epoch ${cut.permissionEpoch}`);
          }
          if (outcome.tombstonesApplied.length > 0 && after.permissionEpoch <= livePerm.epoch) {
            throw new AetherError(ERR.CORRUPTION, `restored scene ${cut.sceneId} tombstone epochs did not exceed pre-restore live epoch ${livePerm.epoch}`);
          }
        }
        sceneState.status = 'verified';
        this.writeJournal(journal);
        this.hooks.onRestorePhase?.('verified', cut.sceneId);
        outcomes.push(outcome);
      } catch (e) {
        anyFailed = true;
        const message = e instanceof Error ? e.message : String(e);
        sceneState.status = 'failed';
        sceneState.error = message;
        this.writeJournal(journal);
        outcomes.push({
          sceneId: cut.sceneId, status: 'failed', tombstonesApplied: [],
          grantsAfterBackupNotRestored: [], error: message,
        });
      }
    }
    const backupSceneIds = new Set(manifest.scenes.map((c) => c.sceneId));
    const scenesNotInBackup = this.sceneDirs().map((s) => s.sceneId).filter((id) => !backupSceneIds.has(id));
    const ok = !anyFailed;
    let resultVersion: number | undefined;
    if (ok) {
      const restoredStates: { sceneId: string; data: SceneData; revision: number }[] = [];
      for (const cut of manifest.scenes) {
        const loaded = await loadScene(path.join(this.projectDir, 'scenes', cut.sceneId), cut.sceneId);
        restoredStates.push({ sceneId: cut.sceneId, data: loaded.state, revision: loaded.revision });
      }
      resultVersion = this.versions.createSnapshot({
        label: `restore of ${backupId}`, actor: opts.actor, kind: 'restore-result',
        scenes: restoredStates,
        assets: this.assetIndexFromSceneDirs(this.sceneDirs()),
        projectName: opts.projectName,
      }).version;
      journal.phase = 'done';
      this.writeJournal(journal);
      fs.renameSync(this.journalPath(), path.join(this.dir, 'restore-journal.last.json'));
      fs.rmSync(stageRoot, { recursive: true, force: true });
    }
    this.audit.append({
      actor: opts.actor, action: 'backup.restore', domain: 'project', subject: this.projectId,
      fromVersion: journal.recoveryPointBackupId, toVersion: backupId, basis: backupId,
      detail: {
        ok, restoreId: journal.restoreId,
        scenes: outcomes.map((o) => ({ sceneId: o.sceneId, status: o.status, tombstones: o.tombstonesApplied.length, error: o.error ?? null })),
        scenesNotInBackup, resultVersion: resultVersion ?? null,
      },
    });
    return {
      ok,
      backupId,
      restoreId: journal.restoreId,
      mode: 'in-place',
      recoveryPointBackupId: journal.recoveryPointBackupId,
      recoveryPointSkipped: journal.recoveryPointSkipped,
      scenes: outcomes,
      scenesNotInBackup,
      trashDir: fs.existsSync(journal.trashDir) ? journal.trashDir : null,
      ...(resultVersion !== undefined ? { resultVersion } : {}),
      message: ok
        ? `restored backup ${backupId}; pre-restore data preserved as ${journal.recoveryPointBackupId ?? 'trash only'} (trash: ${journal.trashDir})`
        : `restore of ${backupId} partially applied; unfinished journal retained — resume the restore or roll it back; pre-restore data preserved as ${journal.recoveryPointBackupId ?? 'trash only'}`,
    };
  }

  /** Roll back an unfinished restore from its journal + trash dirs. */
  async rollbackRestore(opts: { actor: string }): Promise<{ ok: boolean; restoreId: string; restoredScenes: string[]; message: string }> {
    const journal = this.readJournal();
    if (!journal || (journal.phase !== 'prepared' && journal.phase !== 'restoring')) {
      throw new AetherError(ERR.VALIDATION, 'no unfinished restore to roll back');
    }
    const restoredScenes: string[] = [];
    for (const [sceneId, st] of Object.entries(journal.scenes)) {
      if (st.status === 'pending' || st.status === 'staged') continue;
      const liveDir = path.join(this.projectDir, 'scenes', sceneId);
      const trashScene = path.join(journal.trashDir, sceneId);
      if (!fs.existsSync(trashScene)) continue;
      const displaced = path.join(journal.trashDir, `${sceneId}.displaced-${Date.now().toString(36)}`);
      if (fs.existsSync(liveDir)) fs.renameSync(liveDir, displaced);
      fs.renameSync(trashScene, liveDir);
      restoredScenes.push(sceneId);
    }
    journal.phase = 'rolled-back';
    this.writeJournal(journal);
    fs.renameSync(this.journalPath(), path.join(this.dir, 'restore-journal.last.json'));
    this.audit.append({
      actor: opts.actor, action: 'backup.recover', domain: 'project', subject: this.projectId,
      fromVersion: journal.backupId, toVersion: journal.recoveryPointBackupId, basis: journal.restoreId,
      detail: { action: 'rollback-restore', restoredScenes },
    });
    return {
      ok: true, restoreId: journal.restoreId, restoredScenes,
      message: `restore ${journal.restoreId} rolled back; pre-restore scene dirs restored from trash`,
    };
  }

  /** Restore into a fresh project directory (disaster: original lost). */
  async restoreToNewProject(backupId: string, targetProjectDir: string, opts: { actor: string }): Promise<RestoreResult> {
    const manifest = this.getBackup(backupId);
    const verify = await this.verifyBackup(backupId);
    if (!verify.ok) {
      throw new AetherError(ERR.CORRUPTION, `backup ${backupId} failed verification; fresh restore refused: ${verify.errors.slice(0, 3).join('; ')}`);
    }
    if (verify.compat && (verify.compat.verdict === 'INCOMPATIBLE' || verify.compat.verdict === 'UNKNOWN_FORMAT')) {
      this.audit.append({
        actor: opts.actor, action: 'compat.reject', domain: 'project', subject: this.projectId,
        fromVersion: manifest.engineVersion, toVersion: ENGINE_VERSION, basis: backupId,
        detail: { reason: verify.compat.reason, freshRestore: true },
      });
      throw new AetherError(ERR.MIGRATION_FAILED, `backup ${backupId}: ${verify.compat.reason}`);
    }
    const targetScenes = path.join(targetProjectDir, 'scenes');
    if (fs.existsSync(targetScenes) && fs.readdirSync(targetScenes).length > 0) {
      throw new AetherError(ERR.VALIDATION, `target ${targetProjectDir} already contains scenes; fresh restore requires an empty target`);
    }
    const targetVersionsStore = path.join(targetProjectDir, '.aether', 'versions', 'store.json');
    if (fs.existsSync(targetVersionsStore)) {
      const existing = JSON.parse(fs.readFileSync(targetVersionsStore, 'utf8')) as { projectId?: string };
      if (existing.projectId && existing.projectId !== manifest.projectId) {
        throw new AetherError(ERR.VALIDATION, `target belongs to project ${existing.projectId}, backup is ${manifest.projectId}`);
      }
    }
    const outcomes: SceneRestoreOutcome[] = [];
    let anyFailed = false;
    for (const cut of manifest.scenes) {
      try {
        const dest = path.join(targetScenes, cut.sceneId);
        fs.mkdirSync(dest, { recursive: true });
        this.materializeFiles(cut.files, dest);
        const loaded = await loadScene(dest, cut.sceneId);
        if (stateHash(loaded.state) !== cut.stateHash) {
          throw new AetherError(ERR.CORRUPTION, `fresh-restored scene ${cut.sceneId} hash mismatch`);
        }
        outcomes.push({
          sceneId: cut.sceneId, status: 'restored', revision: loaded.revision,
          stateHash: cut.stateHash, permissionEpochAfter: loaded.permissionEpoch,
          tombstonesApplied: [], grantsAfterBackupNotRestored: [],
          livePermissionStateUnreadable: 'fresh restore: permission state is as-of backup point',
        });
      } catch (e) {
        anyFailed = true;
        outcomes.push({
          sceneId: cut.sceneId, status: 'failed', tombstonesApplied: [],
          grantsAfterBackupNotRestored: [], error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    const versionFiles: Record<string, string> = {};
    for (const [rel, hash] of Object.entries(manifest.projectFiles)) {
      if (rel.startsWith('versions/')) versionFiles[rel.slice('versions/'.length)] = hash;
    }
    this.materializeFiles(versionFiles, path.join(targetProjectDir, '.aether', 'versions'));
    const targetVersions = new VersionStore(targetProjectDir, manifest.projectId);
    const chain = targetVersions.audit.verify();
    if (!chain.ok) {
      throw new AetherError(ERR.CORRUPTION, `restored audit chain broken at seq ${chain.brokenAtSeq}`);
    }
    targetVersions.audit.append({
      actor: opts.actor, action: 'backup.restore', domain: 'project', subject: manifest.projectId,
      fromVersion: null, toVersion: backupId, basis: backupId,
      detail: { ok: !anyFailed, freshRestore: true, permissionStateAsOfBackup: true },
    });
    const ok = !anyFailed;
    return {
      ok, backupId, restoreId: `fresh-${Date.now().toString(36)}`, mode: 'fresh',
      recoveryPointBackupId: null, recoveryPointSkipped: [],
      scenes: outcomes, scenesNotInBackup: [], trashDir: null,
      message: ok
        ? `fresh restore of ${backupId} into ${targetProjectDir} complete; audit chain continued from backup head; permission state is as-of the backup point`
        : `fresh restore of ${backupId} partially failed; see per-scene outcomes`,
    };
  }

  /** End-to-end restore drill into a throwaway directory. */
  async drillBackup(backupId: string, opts: { actor: string }): Promise<DrillResult> {
    const verify = await this.verifyBackup(backupId);
    const manifest = this.getBackup(backupId);
    const drillRoot = path.join(this.dir, `.tmp-drill-${backupId}-${process.pid}`);
    fs.rmSync(drillRoot, { recursive: true, force: true });
    const scenes: DrillResult['scenes'] = [];
    try {
      const target = path.join(drillRoot, 'project');
      fs.mkdirSync(target, { recursive: true });
      const restore = await this.restoreToNewProject(backupId, target, { actor: opts.actor });
      for (const cut of manifest.scenes) {
        const outcome = restore.scenes.find((s) => s.sceneId === cut.sceneId);
        scenes.push({
          sceneId: cut.sceneId,
          ok: outcome?.status === 'restored' && outcome.stateHash === cut.stateHash,
          ...(outcome?.revision !== undefined ? { revision: outcome.revision } : {}),
          ...(outcome?.stateHash ? { stateHash: outcome.stateHash } : {}),
          ...(outcome?.permissionEpochAfter !== undefined ? { permissionEpoch: outcome.permissionEpochAfter } : {}),
          ...(outcome?.error ? { error: outcome.error } : {}),
        });
      }
      const ok = verify.ok && restore.ok && scenes.every((s) => s.ok);
      this.audit.append({
        actor: opts.actor, action: 'backup.drill', domain: 'project', subject: this.projectId,
        fromVersion: null, toVersion: backupId, basis: backupId,
        detail: { ok, scenes: scenes.map((s) => ({ sceneId: s.sceneId, ok: s.ok })) },
      });
      return {
        ok, backupId, verify, scenes,
        message: ok
          ? `drill passed: backup ${backupId} restored into a clean directory and every scene hash matches the backup cut`
          : `drill FAILED for backup ${backupId}; see verify/scene results`,
      };
    } finally {
      fs.rmSync(drillRoot, { recursive: true, force: true });
    }
  }

  /** Retention: keep the newest N backups; never delete the last usable one. */
  async pruneBackups(opts: { actor: string; keepLast: number }): Promise<PruneResult> {
    this.assertNoUnfinishedRestore('pruning backups');
    if (!Number.isInteger(opts.keepLast) || opts.keepLast < 1) {
      throw new AetherError(ERR.VALIDATION, 'keepLast must be an integer >= 1 (the last usable backup is never deleted)');
    }
    const entries = this.listBackups().filter((e) => e.manifest);
    const kept = entries.slice(-opts.keepLast);
    const candidates = entries.slice(0, Math.max(0, entries.length - opts.keepLast));
    const newestKept = kept.at(-1);
    if (newestKept) {
      const verify = await this.verifyBackup(newestKept.backupId);
      if (!verify.ok) {
        return {
          ok: false, deletedBackups: [], keptBackups: entries.map((e) => e.backupId),
          gcBlobs: 0, freedBytes: 0, removedTrashDirs: [],
          message: `prune aborted: newest kept backup ${newestKept.backupId} does not verify (${verify.errors.slice(0, 2).join('; ')}); nothing deleted`,
        };
      }
    }
    const deletedBackups: string[] = [];
    for (const c of candidates) {
      fs.rmSync(path.join(this.dir, c.backupId), { recursive: true, force: true });
      deletedBackups.push(c.backupId);
    }
    // GC blobs no longer referenced by any remaining manifest.
    const referenced = new Set<string>();
    for (const e of this.listBackups()) {
      if (!e.manifest) continue;
      for (const cut of e.manifest.scenes) for (const h of Object.values(cut.files)) referenced.add(h);
      for (const h of Object.values(e.manifest.projectFiles)) referenced.add(h);
    }
    let gcBlobs = 0;
    let freedBytes = 0;
    for (const name of fs.readdirSync(this.blobsDir)) {
      if (name.includes('.tmp-')) continue;
      if (!referenced.has(name)) {
        const p = path.join(this.blobsDir, name);
        freedBytes += fs.statSync(p).size;
        fs.rmSync(p, { force: true });
        gcBlobs += 1;
      }
    }
    const removedTrashDirs: string[] = [];
    for (const name of fs.readdirSync(this.dir)) {
      if (name.startsWith('trash-')) {
        fs.rmSync(path.join(this.dir, name), { recursive: true, force: true });
        removedTrashDirs.push(name);
      }
    }
    this.audit.append({
      actor: opts.actor, action: 'backup.prune', domain: 'project', subject: this.projectId,
      fromVersion: null, toVersion: null, basis: `keepLast=${opts.keepLast}`,
      detail: { deletedBackups, gcBlobs, freedBytes, removedTrashDirs },
    });
    return {
      ok: true,
      deletedBackups,
      keptBackups: kept.map((e) => e.backupId),
      gcBlobs, freedBytes, removedTrashDirs,
      message: `pruned ${deletedBackups.length} backup(s), collected ${gcBlobs} unreferenced blob(s) (${freedBytes} bytes); kept ${kept.map((e) => e.backupId).join(', ') || 'none'}`,
    };
  }
}
