// M18 version store: project snapshots, non-destructive rollback, and
// governed migration of stored data.
//
// Layout (under <projectDir>/.aether/versions/):
//   store.json                 {formatVersion, projectId, nextVersion}
//   audit.jsonl                hash-chained audit trail (audit.ts)
//   v<N>-<hash8>/manifest.json version record (immutable)
//   v<N>-<hash8>/scenes/<sceneId>.json
//   v<N>-<hash8>/assets.json   asset version index at snapshot time
//   v<N>-<hash8>/project.json  project manifest at snapshot time
//
// Rollback contract (acceptance #4, hard-fail guard): rollback NEVER
// overwrites newer data silently. It first snapshots the current state
// (a new version), then applies the target scene states through the M0
// command pipeline (scene.restoreVersion, capability scene.admin) with
// expectedCurrentHash optimistic concurrency. Version numbers are
// monotonic and never reused; a rollback is itself a new version event.
// Asset files are content-addressed and are never deleted by rollback.
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  AetherError, ERR, canonicalStringify, serializeScene, sha256Hex, stateHash,
  validateSceneData, type SceneData, type SubmitResult,
} from '@aether/engine-core';
import { AuditLog } from './audit.js';
import {
  assessCompatibility, assessProjectOpen,
  type CompatAssessment, type ProjectOpenAssessment,
} from './compat.js';
import { diffAssetIndexes, diffScenes, type AssetVersionEntry, type ProjectDiff } from './diff.js';
import { migrateData, MigrationFailure } from './migrations.js';
import {
  ENGINE_VERSION, PROJECT_MANIFEST_FORMAT_VERSION, VERSION_STORE_FORMAT_VERSION,
} from './registry.js';
import type { AssetVersionIndexData } from './assets.js';

/** Minimal authority surface rollback needs (CommandExecutor satisfies it). */
export interface SceneAuthority {
  getState(): SceneData;
  getStateHash(): string;
  readonly revision: number;
  submit(envelope: {
    commandId: string;
    actor: string;
    baseRevision: number;
    type: string;
    params: Record<string, unknown>;
  }): Promise<SubmitResult>;
}

export interface ProjectManifest {
  formatVersion: number;
  projectId: string;
  name: string;
  engineVersion: string;
  currentVersion: number;
  updatedAt: string;
}

export interface VersionManifest {
  formatVersion: number;
  version: number;
  snapshotId: string;
  label: string;
  kind: 'snapshot' | 'pre-rollback' | 'rollback-result' | 'pre-migration' | 'pre-restore' | 'restore-result';
  createdAt: string;
  actor: string;
  engineVersion: string;
  parentVersion: number | null;
  scenes: { sceneId: string; stateHash: string; formatVersion: number; revision: number }[];
  assetCount: number;
  files: Record<string, string>;
}

export interface SnapshotInput {
  label: string;
  actor: string;
  kind?: VersionManifest['kind'];
  scenes: { sceneId: string; data: SceneData; revision: number }[];
  assets: AssetVersionIndexData;
  projectName: string;
}

export interface RollbackResult {
  ok: boolean;
  targetVersion: number;
  /** Version created to preserve pre-rollback (newer) data. */
  preservedVersion: number;
  /** Version recorded for the rolled-back state (when ok). */
  resultVersion?: number;
  restoredScenes: string[];
  failedScenes: { sceneId: string; code: string; message: string }[];
  /** Assets newer than the target that remain on disk, untouched. */
  preservedAssets: AssetVersionEntry[];
  message: string;
}

interface StoreFile {
  formatVersion: number;
  projectId: string;
  nextVersion: number;
}

export class VersionStore {
  readonly dir: string;
  readonly audit: AuditLog;
  private storeFile: StoreFile;

  constructor(projectDir: string, projectId: string) {
    this.dir = path.join(projectDir, '.aether', 'versions');
    fs.mkdirSync(this.dir, { recursive: true });
    const storePath = path.join(this.dir, 'store.json');
    if (fs.existsSync(storePath)) {
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8')) as StoreFile;
      if (parsed.formatVersion !== VERSION_STORE_FORMAT_VERSION) {
        throw new AetherError(ERR.MIGRATION_FAILED, `version store formatVersion ${String(parsed.formatVersion)} unsupported`);
      }
      if (parsed.projectId !== projectId) {
        throw new AetherError(ERR.VALIDATION, `version store belongs to project ${parsed.projectId}, not ${projectId}`);
      }
      this.storeFile = parsed;
    } else {
      this.storeFile = { formatVersion: VERSION_STORE_FORMAT_VERSION, projectId, nextVersion: 1 };
      this.persistStoreFile();
    }
    this.audit = new AuditLog(this.dir);
  }

  private persistStoreFile(): void {
    const tmp = path.join(this.dir, '.tmp-store.json');
    fs.writeFileSync(tmp, JSON.stringify(this.storeFile, null, 2));
    fs.renameSync(tmp, path.join(this.dir, 'store.json'));
  }

  get projectId(): string { return this.storeFile.projectId; }
  get nextVersion(): number { return this.storeFile.nextVersion; }

  listVersions(): VersionManifest[] {
    const out: VersionManifest[] = [];
    for (const name of fs.readdirSync(this.dir)) {
      if (!/^v\d+-/.test(name)) continue;
      const p = path.join(this.dir, name, 'manifest.json');
      if (fs.existsSync(p)) out.push(JSON.parse(fs.readFileSync(p, 'utf8')) as VersionManifest);
    }
    return out.sort((a, b) => a.version - b.version);
  }

  getVersion(version: number): VersionManifest | undefined {
    return this.listVersions().find((v) => v.version === version);
  }

  /**
   * Open verdict for the latest recorded project version under the
   * owner numbering rule (same X.Y compatible, older X.Y migrates,
   * newer X.Y refused). Read-only: never writes audit records. A
   * project with no recorded versions has nothing to refuse.
   */
  projectOpenAssessment(): ProjectOpenAssessment {
    const latest = this.listVersions().at(-1);
    if (!latest) {
      return {
        verdict: 'COMPATIBLE',
        basis: 'no recorded project version',
        engineLine: null,
        sceneFormats: [],
        reason: 'no recorded project version; nothing to assess',
      };
    }
    return assessProjectOpen({
      engineVersion: latest.engineVersion,
      scenes: latest.scenes,
      basis: `latest recorded project version v${latest.version} (${latest.snapshotId})`,
    });
  }

  private versionDir(manifest: VersionManifest): string {
    return path.join(this.dir, manifest.snapshotId);
  }

  readScene(version: number, sceneId: string): SceneData {
    const manifest = this.getVersion(version);
    if (!manifest) throw new AetherError(ERR.VALIDATION, `version ${version} not found`);
    const p = path.join(this.versionDir(manifest), 'scenes', `${sceneId}.json`);
    if (!fs.existsSync(p)) throw new AetherError(ERR.VALIDATION, `scene ${sceneId} not in version ${version}`);
    const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
    // Stored scenes are hash-verified against the manifest before use.
    const expected = manifest.scenes.find((s) => s.sceneId === sceneId)?.stateHash;
    const scene = validateSceneData(raw);
    if (expected && stateHash(scene) !== expected) {
      throw new AetherError(ERR.CORRUPTION, `snapshot scene ${sceneId} hash mismatch in version ${version}`);
    }
    return scene;
  }

  readAssets(version: number): AssetVersionIndexData {
    const manifest = this.getVersion(version);
    if (!manifest) throw new AetherError(ERR.VALIDATION, `version ${version} not found`);
    return JSON.parse(fs.readFileSync(path.join(this.versionDir(manifest), 'assets.json'), 'utf8')) as AssetVersionIndexData;
  }

  createSnapshot(input: SnapshotInput): VersionManifest {
    const version = this.storeFile.nextVersion;
    const scenesMeta = input.scenes.map((s) => ({
      sceneId: s.sceneId, stateHash: stateHash(s.data), formatVersion: s.data.formatVersion, revision: s.revision,
    }));
    const contentHash = sha256Hex(canonicalStringify({
      scenes: scenesMeta, assets: input.assets.entries, version,
    }));
    const snapshotId = `v${version}-${contentHash.slice(0, 8)}`;
    const dir = path.join(this.dir, snapshotId);
    const tmpDir = path.join(this.dir, `.tmp-${snapshotId}`);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(tmpDir, 'scenes'), { recursive: true });
    const files: Record<string, string> = {};
    const writeFile = (rel: string, content: string) => {
      fs.writeFileSync(path.join(tmpDir, rel), content);
      files[rel] = sha256Hex(content);
    };
    for (const s of input.scenes) {
      writeFile(path.join('scenes', `${s.sceneId}.json`), serializeScene(s.data));
    }
    writeFile('assets.json', JSON.stringify(input.assets, null, 2));
    const parent = this.listVersions().at(-1)?.version ?? null;
    const manifest: VersionManifest = {
      formatVersion: VERSION_STORE_FORMAT_VERSION,
      version,
      snapshotId,
      label: input.label,
      kind: input.kind ?? 'snapshot',
      createdAt: new Date().toISOString(),
      actor: input.actor,
      engineVersion: ENGINE_VERSION,
      parentVersion: parent,
      scenes: scenesMeta,
      assetCount: input.assets.entries.length,
      files,
    };
    const projectManifest: ProjectManifest = {
      formatVersion: PROJECT_MANIFEST_FORMAT_VERSION,
      projectId: this.projectId,
      name: input.projectName,
      engineVersion: ENGINE_VERSION,
      currentVersion: version,
      updatedAt: manifest.createdAt,
    };
    writeFile('project.json', JSON.stringify(projectManifest, null, 2));
    manifest.files = files;
    fs.writeFileSync(path.join(tmpDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    fs.renameSync(tmpDir, dir);
    this.storeFile.nextVersion = version + 1;
    this.persistStoreFile();
    this.audit.append({
      actor: input.actor, action: 'snapshot.create', domain: 'project',
      subject: this.projectId, fromVersion: parent, toVersion: version,
      basis: snapshotId, detail: { label: input.label, kind: manifest.kind, scenes: scenesMeta.map((s) => s.sceneId) },
    });
    return manifest;
  }

  diffVersions(fromVersion: number, toVersion: number): ProjectDiff {
    const from = this.getVersion(fromVersion);
    const to = this.getVersion(toVersion);
    if (!from || !to) throw new AetherError(ERR.VALIDATION, `version ${!from ? fromVersion : toVersion} not found`);
    const fromIds = new Set(from.scenes.map((s) => s.sceneId));
    const toIds = new Set(to.scenes.map((s) => s.sceneId));
    const scenesAdded = [...toIds].filter((id) => !fromIds.has(id)).sort();
    const scenesRemoved = [...fromIds].filter((id) => !toIds.has(id)).sort();
    const scenesChanged = [...toIds].filter((id) => fromIds.has(id))
      .map((id) => diffScenes(this.readScene(fromVersion, id), this.readScene(toVersion, id)))
      .filter((d) => !d.identical);
    const assetDiff = diffAssetIndexes(this.readAssets(fromVersion).entries, this.readAssets(toVersion).entries);
    return {
      fromVersion, toVersion, scenesAdded, scenesRemoved, scenesChanged,
      ...assetDiff,
      identical: scenesAdded.length === 0 && scenesRemoved.length === 0 && scenesChanged.length === 0
        && assetDiff.assetsAdded.length === 0 && assetDiff.assetsRemoved.length === 0 && assetDiff.assetsChanged.length === 0,
    };
  }

  /**
   * Rollback phase 1 (shared by CLI local executors and the backend IPC
   * flow): preserve current state as a new version, then return the
   * restore plan (target payloads + expected current hashes). Nothing is
   * overwritten in this phase; if preflight fails the plan is empty and
   * the abort is audited.
   */
  beginRollback(targetVersion: number, opts: {
    actor: string;
    projectName: string;
    currentScenes: { sceneId: string; data: SceneData; revision: number }[];
    currentAssets: AssetVersionIndexData;
    knownSceneIds: Set<string>;
  }): { ok: boolean; preservedVersion: number; targets: { sceneId: string; scene: SceneData; expectedCurrentHash: string }[]; failedScenes: RollbackResult['failedScenes'] } {
    const target = this.getVersion(targetVersion);
    if (!target) throw new AetherError(ERR.VALIDATION, `version ${targetVersion} not found`);
    // Engine-line guard (owner numbering rule): a snapshot recorded by a
    // newer feature line is refused before anything is preserved or
    // restored; older lines proceed and migrate per-format on read.
    const targetOpen = assessProjectOpen({
      engineVersion: target.engineVersion,
      scenes: target.scenes,
      basis: `rollback target v${targetVersion} (${target.snapshotId})`,
    });
    if (targetOpen.verdict === 'INCOMPATIBLE' || targetOpen.verdict === 'UNKNOWN_FORMAT') {
      this.audit.append({
        actor: opts.actor, action: 'compat.reject', domain: 'project', subject: this.projectId,
        fromVersion: target.engineVersion, toVersion: ENGINE_VERSION,
        basis: target.snapshotId, detail: { targetVersion, reason: targetOpen.reason },
      });
      throw new AetherError(ERR.MIGRATION_FAILED, `rollback target v${targetVersion}: ${targetOpen.reason}`);
    }
    const preserved = this.createSnapshot({
      label: `pre-rollback to v${targetVersion}`, actor: opts.actor, kind: 'pre-rollback',
      scenes: opts.currentScenes, assets: opts.currentAssets, projectName: opts.projectName,
    });
    const currentById = new Map(opts.currentScenes.map((s) => [s.sceneId, s.data]));
    const targets: { sceneId: string; scene: SceneData; expectedCurrentHash: string }[] = [];
    const failed: RollbackResult['failedScenes'] = [];
    for (const s of target.scenes) {
      if (!opts.knownSceneIds.has(s.sceneId) || !currentById.has(s.sceneId)) {
        failed.push({ sceneId: s.sceneId, code: 'NO_AUTHORITY', message: `no live authority for scene ${s.sceneId}` });
        continue;
      }
      try {
        targets.push({
          sceneId: s.sceneId,
          scene: this.readScene(targetVersion, s.sceneId),
          expectedCurrentHash: stateHash(currentById.get(s.sceneId)!),
        });
      } catch (e) {
        failed.push({ sceneId: s.sceneId, code: e instanceof AetherError ? e.code : 'ERROR', message: e instanceof Error ? e.message : String(e) });
      }
    }
    if (failed.length > 0) {
      this.audit.append({
        actor: opts.actor, action: 'snapshot.rollback', domain: 'project', subject: this.projectId,
        fromVersion: preserved.version, toVersion: targetVersion, basis: target.snapshotId,
        detail: { ok: false, phase: 'preflight', failed },
      });
      return { ok: false, preservedVersion: preserved.version, targets: [], failedScenes: failed };
    }
    return { ok: true, preservedVersion: preserved.version, targets, failedScenes: [] };
  }

  /** Rollback phase 2: record the outcome; on success snapshot the result. */
  finishRollback(targetVersion: number, opts: {
    actor: string;
    projectName: string;
    preservedVersion: number;
    restoredScenes: string[];
    failedScenes: RollbackResult['failedScenes'];
    afterScenes: { sceneId: string; data: SceneData; revision: number }[];
    currentAssets: AssetVersionIndexData;
  }): RollbackResult {
    const target = this.getVersion(targetVersion)!;
    const ok = opts.failedScenes.length === 0;
    let resultVersion: number | undefined;
    if (ok) {
      resultVersion = this.createSnapshot({
        label: `rollback to v${targetVersion}`, actor: opts.actor, kind: 'rollback-result',
        scenes: opts.afterScenes, assets: opts.currentAssets, projectName: opts.projectName,
      }).version;
    }
    const targetAssetKeys = new Set(this.readAssets(targetVersion).entries.map((e) => `${e.logicalName}@${e.version}`));
    const preservedAssets = opts.currentAssets.entries.filter((e) => !targetAssetKeys.has(`${e.logicalName}@${e.version}`));
    this.audit.append({
      actor: opts.actor, action: 'snapshot.rollback', domain: 'project', subject: this.projectId,
      fromVersion: opts.preservedVersion, toVersion: targetVersion, basis: target.snapshotId,
      detail: { ok, restored: opts.restoredScenes, failed: opts.failedScenes, resultVersion: resultVersion ?? null },
    });
    return {
      ok, targetVersion, preservedVersion: opts.preservedVersion,
      ...(resultVersion !== undefined ? { resultVersion } : {}),
      restoredScenes: opts.restoredScenes, failedScenes: opts.failedScenes, preservedAssets,
      message: ok
        ? `rolled back to v${targetVersion}; newer data preserved as v${opts.preservedVersion}`
        : `rollback partially applied (${opts.restoredScenes.length} restored, ${opts.failedScenes.length} failed); pre-rollback state preserved as v${opts.preservedVersion} and can be restored`,
    };
  }

  /**
   * Non-destructive rollback: preserve current state as a new version,
   * then restore target scenes through the M0 pipeline. Scenes present
   * now but absent in the target are NOT deleted (their data stays in
   * the preserved version and the live scene is left untouched) — the
   * result reports them explicitly.
   */
  async rollback(targetVersion: number, opts: {
    actor: string;
    projectName: string;
    authorities: Map<string, SceneAuthority>;
    currentAssets: AssetVersionIndexData;
  }): Promise<RollbackResult> {
    const currentScenes = [...opts.authorities.entries()].map(([sceneId, a]) => ({
      sceneId, data: a.getState(), revision: a.revision,
    }));
    const plan = this.beginRollback(targetVersion, {
      actor: opts.actor, projectName: opts.projectName,
      currentScenes, currentAssets: opts.currentAssets,
      knownSceneIds: new Set(opts.authorities.keys()),
    });
    if (!plan.ok) {
      return {
        ok: false, targetVersion, preservedVersion: plan.preservedVersion,
        restoredScenes: [], failedScenes: plan.failedScenes,
        preservedAssets: opts.currentAssets.entries,
        message: `rollback aborted at preflight; current data preserved as v${plan.preservedVersion}, nothing was overwritten`,
      };
    }
    const restored: string[] = [];
    const failed: RollbackResult['failedScenes'] = [];
    for (const t of plan.targets) {
      const authority = opts.authorities.get(t.sceneId)!;
      const result = await authority.submit({
        commandId: `m18-rollback-v${targetVersion}-${t.sceneId}-${plan.preservedVersion}`,
        actor: opts.actor,
        baseRevision: authority.revision,
        type: 'scene.restoreVersion',
        params: {
          scene: t.scene as unknown as Record<string, unknown>,
          sourceVersion: targetVersion,
          expectedCurrentHash: t.expectedCurrentHash,
        },
      });
      if (result.status === 'committed') restored.push(t.sceneId);
      else failed.push({ sceneId: t.sceneId, code: result.code, message: result.message });
    }
    const afterScenes = [...opts.authorities.entries()].map(([sceneId, a]) => ({
      sceneId, data: a.getState(), revision: a.revision,
    }));
    return this.finishRollback(targetVersion, {
      actor: opts.actor, projectName: opts.projectName,
      preservedVersion: plan.preservedVersion,
      restoredScenes: restored, failedScenes: failed,
      afterScenes, currentAssets: opts.currentAssets,
    });
  }

  /**
   * Governed migration of a stored scene JSON file: assess, back up the
   * original bytes into a pre-migration snapshot file, migrate on a
   * clone, validate, then atomically replace. On failure the original
   * file is untouched and the abort is audited (acceptance #5).
   */
  migrateSceneFile(sceneFile: string, opts: { actor: string; sceneId: string }): { assessment: CompatAssessment; appliedSteps: string[]; backupFile: string | null } {
    const originalBytes = fs.readFileSync(sceneFile, 'utf8');
    const raw = JSON.parse(originalBytes) as Record<string, unknown>;
    const assessment = assessCompatibility('aether.scene', raw['formatVersion']);
    if (assessment.verdict === 'INCOMPATIBLE' || assessment.verdict === 'UNKNOWN_FORMAT') {
      this.audit.append({
        actor: opts.actor, action: 'compat.reject', domain: 'resource', subject: opts.sceneId,
        fromVersion: assessment.foundVersion, toVersion: assessment.currentVersion,
        basis: sceneFile, detail: { reason: assessment.reason },
      });
      throw new AetherError(ERR.MIGRATION_FAILED, `scene ${opts.sceneId}: ${assessment.reason}`);
    }
    if (assessment.verdict === 'COMPATIBLE') {
      return { assessment, appliedSteps: [], backupFile: null };
    }
    const backupDir = path.join(this.dir, 'pre-migration');
    fs.mkdirSync(backupDir, { recursive: true });
    const backupFile = path.join(backupDir, `${opts.sceneId}-v${assessment.foundVersion}-${sha256Hex(originalBytes).slice(0, 8)}.json`);
    fs.writeFileSync(backupFile, originalBytes);
    try {
      const result = migrateData('aether.scene', raw);
      const scene = validateSceneData(result.data);
      const tmp = `${sceneFile}.tmp-m18`;
      fs.writeFileSync(tmp, serializeScene(scene));
      fs.renameSync(tmp, sceneFile);
      this.audit.append({
        actor: opts.actor, action: 'migration.apply', domain: 'resource', subject: opts.sceneId,
        fromVersion: result.fromVersion, toVersion: result.toVersion,
        basis: result.appliedSteps.join(','), detail: { backupFile, resultHash: result.resultHash },
      });
      return { assessment, appliedSteps: result.appliedSteps, backupFile };
    } catch (e) {
      this.audit.append({
        actor: opts.actor, action: 'migration.abort', domain: 'resource', subject: opts.sceneId,
        fromVersion: assessment.foundVersion, toVersion: assessment.currentVersion,
        basis: e instanceof MigrationFailure ? e.stepId : 'unknown',
        detail: { backupFile, error: e instanceof Error ? e.message : String(e) },
      });
      throw e;
    }
  }
}
