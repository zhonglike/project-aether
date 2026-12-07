// `aether version` — M18 version management CLI (offline path).
//
// Read-only subcommands (info/list/diff/audit/check) never open scene
// stores. Mutating subcommands (snapshot/rollback) open scenes offline
// through SceneStore + CommandExecutor and refuse while a Core Host
// holds the scene authority lock — live scenes are versioned through
// the backend/editor instead. Rollback always goes through the M0
// pipeline (scene.restoreVersion) and preserves newer data first.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CommandExecutor, builtinRegistry, emptyScene } from '@aether/engine-core';
import { SceneStore } from '@aether/engine-core/node';
import {
  VersionStore, assessCompatibility, buildAssetVersionIndex, versionInfo,
  type SceneAuthority,
} from '@aether/versioning';

export interface VersionCliOptions {
  projectDir: string;
  projectId?: string;
  json: boolean;
  label?: string;
  from?: number;
  to?: number;
  file?: string;
  actor: string;
}

function projectIdOf(opts: VersionCliOptions): string {
  return opts.projectId ?? path.basename(opts.projectDir);
}

function sceneDirs(projectDir: string): { sceneId: string; dir: string }[] {
  const scenesDir = path.join(projectDir, 'scenes');
  if (!fs.existsSync(scenesDir)) return [];
  return fs.readdirSync(scenesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ sceneId: d.name, dir: path.join(scenesDir, d.name) }))
    .sort((a, b) => a.sceneId.localeCompare(b.sceneId));
}

function hostAlive(sceneDir: string): boolean {
  const infoPath = path.join(sceneDir, 'authority.lock.json');
  if (!fs.existsSync(infoPath)) return false;
  try {
    const info = JSON.parse(fs.readFileSync(infoPath, 'utf8')) as { pid?: number };
    if (typeof info.pid !== 'number') return false;
    process.kill(info.pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function openSceneOffline(sceneId: string, dir: string): Promise<{ store: SceneStore; authority: SceneAuthority }> {
  if (hostAlive(dir)) {
    throw new Error(`scene ${sceneId} is open in a Core Host; close it first or use the editor/backend version panel`);
  }
  const store = new SceneStore(dir);
  if (!store.exists()) store.create(emptyScene(sceneId, sceneId));
  const executor = new CommandExecutor({
    initialScene: emptyScene(sceneId, sceneId),
    registry: builtinRegistry(),
    persistence: store,
    assets: store.assets,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'] },
  });
  await executor.recover();
  return {
    store,
    authority: {
      getState: () => executor.getState(),
      getStateHash: () => executor.getStateHash(),
      get revision() { return executor.currentRevision; },
      submit: (env) => executor.submit(env),
    },
  };
}

function print(opts: VersionCliOptions, human: string, data: unknown): void {
  console.log(opts.json ? JSON.stringify(data, null, 2) : human);
}

export async function runVersionCommand(sub: string, opts: VersionCliOptions): Promise<number> {
  const projectId = projectIdOf(opts);
  const store = new VersionStore(opts.projectDir, projectId);
  switch (sub) {
    case 'info': {
      const info = versionInfo();
      const versions = store.listVersions();
      print(opts, [
        `engine ${info.engine} · sdk ${info.sdk}`,
        `version rule ${info.versionRule.scheme}: feature update -> ${info.versionRule.nextFeature} (2nd digit), small update -> ${info.versionRule.nextPatch} (3rd digit); same ${info.engine.split('.').slice(0, 2).join('.')}.x line compatible, older line migrates, newer line refused`,
        ...info.formats.map((f) => `  ${f.formatId} (${f.domain}) current v${f.currentVersion}, readable from v${f.minReadableVersion}`),
        `project ${projectId}: ${versions.length} version(s), next v${store.nextVersion}`,
      ].join('\n'), { ok: true, ...info, projectId, versionCount: versions.length, nextVersion: store.nextVersion });
      return 0;
    }
    case 'list': {
      const versions = store.listVersions();
      print(opts, versions.length === 0 ? '(no versions yet)' : versions.map((v) =>
        `v${v.version} ${v.snapshotId} [${v.kind}] ${v.label} — ${v.scenes.length} scene(s), ${v.assetCount} asset(s), by ${v.actor} at ${v.createdAt}`,
      ).join('\n'), { ok: true, versions });
      return 0;
    }
    case 'diff': {
      if (opts.from === undefined || opts.to === undefined) throw new Error('diff requires --from <n> --to <n>');
      const diff = store.diffVersions(opts.from, opts.to);
      const lines = [`v${diff.fromVersion} -> v${diff.toVersion}${diff.identical ? ' (identical)' : ''}`];
      for (const id of diff.scenesAdded) lines.push(`  scene + ${id}`);
      for (const id of diff.scenesRemoved) lines.push(`  scene - ${id}`);
      for (const d of diff.scenesChanged) {
        lines.push(`  scene ~ ${d.sceneId}: +${d.entitiesAdded.length} -${d.entitiesRemoved.length} ~${d.entitiesChanged.length} entities, settings [${d.settingsChanged.join(', ')}]${d.terrainChanged ? ', terrain changed' : ''}`);
      }
      for (const a of diff.assetsChanged) lines.push(`  asset ~ ${a.logicalName}: v${a.from.version} -> v${a.to.version}`);
      print(opts, lines.join('\n'), { ok: true, diff });
      return 0;
    }
    case 'audit': {
      const verify = store.audit.verify();
      const records = store.audit.list();
      print(opts, [
        `audit chain: ${verify.ok ? 'OK' : `BROKEN at seq ${verify.brokenAtSeq}: ${verify.reason}`} (${verify.count} record(s))`,
        ...records.slice(-10).map((r) => `  #${r.seq} ${r.ts} ${r.actor} ${r.action} ${r.subject} ${String(r.fromVersion)} -> ${String(r.toVersion)} [${r.basis}]`),
      ].join('\n'), { ok: verify.ok, verify, records });
      return verify.ok ? 0 : 1;
    }
    case 'check': {
      const projectOpen = store.projectOpenAssessment();
      const results: { sceneId: string; verdict: string; reason: string; foundVersion: number | null }[] = [];
      for (const { sceneId, dir } of sceneDirs(opts.projectDir)) {
        const snapDir = path.join(dir, 'snapshots');
        let found: unknown = undefined;
        const manifestPath = path.join(dir, 'manifest.json');
        if (fs.existsSync(manifestPath)) {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { snapshotId?: string };
          if (manifest.snapshotId) {
            const snapPath = path.join(snapDir, manifest.snapshotId);
            if (fs.existsSync(snapPath)) {
              const scene = JSON.parse(fs.readFileSync(snapPath, 'utf8')) as Record<string, unknown>;
              found = scene['formatVersion'];
            }
          }
        }
        const a = assessCompatibility('aether.scene', found);
        results.push({ sceneId, verdict: a.verdict, reason: a.reason, foundVersion: a.foundVersion });
      }
      const bad = projectOpen.verdict === 'INCOMPATIBLE' || projectOpen.verdict === 'UNKNOWN_FORMAT'
        || results.some((r) => r.verdict === 'INCOMPATIBLE' || r.verdict === 'UNKNOWN_FORMAT');
      const lines = [
        `project open: ${projectOpen.verdict} — ${projectOpen.reason} [${projectOpen.basis}]`,
        ...(results.length === 0 ? ['(no scenes)'] : results.map((r) => `${r.sceneId}: ${r.verdict} — ${r.reason}`)),
      ];
      print(opts, lines.join('\n'), { ok: !bad, projectOpen, results });
      return bad ? 1 : 0;
    }
    case 'migrate': {
      if (!opts.file) throw new Error('migrate requires --file <scene.json>');
      const sceneId = path.basename(opts.file).replace(/\.json$/, '');
      const r = store.migrateSceneFile(path.resolve(opts.file), { actor: opts.actor, sceneId });
      print(opts, r.appliedSteps.length === 0
        ? `${opts.file}: already current (no migration)`
        : `${opts.file}: migrated via ${r.appliedSteps.join(', ')}; original backed up to ${r.backupFile}`,
      { ok: true, ...r });
      return 0;
    }
    case 'snapshot': {
      const scenes = [];
      const assetRecords = [];
      for (const { sceneId, dir } of sceneDirs(opts.projectDir)) {
        const { store: sceneStore, authority } = await openSceneOffline(sceneId, dir);
        scenes.push({ sceneId, data: authority.getState(), revision: authority.revision });
        assetRecords.push(...sceneStore.assets.list());
      }
      const manifest = store.createSnapshot({
        label: opts.label ?? 'snapshot', actor: opts.actor, projectName: projectId,
        scenes, assets: buildAssetVersionIndex(assetRecords),
      });
      print(opts, `created v${manifest.version} (${manifest.snapshotId}): ${manifest.scenes.length} scene(s), ${manifest.assetCount} asset version(s)`,
        { ok: true, manifest });
      return 0;
    }
    case 'rollback': {
      if (opts.to === undefined) throw new Error('rollback requires --to <n>');
      const authorities = new Map<string, SceneAuthority>();
      const assetRecords = [];
      for (const { sceneId, dir } of sceneDirs(opts.projectDir)) {
        const { store: sceneStore, authority } = await openSceneOffline(sceneId, dir);
        authorities.set(sceneId, authority);
        assetRecords.push(...sceneStore.assets.list());
      }
      const result = await store.rollback(opts.to, {
        actor: opts.actor, projectName: projectId,
        authorities, currentAssets: buildAssetVersionIndex(assetRecords),
      });
      print(opts, result.message, { ok: result.ok, result });
      return result.ok ? 0 : 1;
    }
    default:
      throw new Error(`unknown version subcommand: ${sub} (info|list|diff|audit|check|migrate|snapshot|rollback)`);
  }
}
