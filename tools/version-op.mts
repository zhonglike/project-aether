// M18 version-op helper: the single TS implementation of version-store
// writes, invoked by the Python backend (subprocess) so snapshot/rollback
// file formats and audit records have exactly one writer implementation.
//
// Usage:
//   version-op.mts snapshot        --project-dir <dir> --project-id <id> --payload <file>
//   version-op.mts rollback-begin  --project-dir <dir> --project-id <id> --payload <file>
//   version-op.mts rollback-finish --project-dir <dir> --project-id <id> --payload <file>
//   version-op.mts info            --project-dir <dir> --project-id <id>
//   version-op.mts list            --project-dir <dir> --project-id <id>
//   version-op.mts diff            --project-dir <dir> --project-id <id> --from <n> --to <n>
//   version-op.mts audit           --project-dir <dir> --project-id <id>
//
// Payloads are JSON files; results are printed as JSON on stdout.
// Exit 0 on success, 2 on usage error, 1 on operation failure (JSON error).
import * as fs from 'node:fs';
import {
  VersionStore, buildAssetVersionIndex, versionInfo,
  type AssetRecordLike, type AssetVersionIndexData,
} from '../packages/versioning/src/index.js';
import type { SceneData } from '../packages/engine-core/src/index.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function fail(message: string, code = 1): never {
  console.log(JSON.stringify({ ok: false, error: message }));
  process.exit(code);
}

const op = process.argv[2];
const projectDir = arg('project-dir');
const projectId = arg('project-id');
if (!op || !projectDir || !projectId) fail('usage: version-op.mts <op> --project-dir <dir> --project-id <id> [--payload <file>]', 2);

function readPayload<T>(): T {
  const p = arg('payload');
  if (!p) fail('--payload required', 2);
  return JSON.parse(fs.readFileSync(p!, 'utf8')) as T;
}

interface ScenePayload { sceneId: string; data: SceneData; revision: number }

function assetsFromPayload(p: { assets?: AssetVersionIndexData; assetRecords?: AssetRecordLike[] }): AssetVersionIndexData {
  if (p.assets) return p.assets;
  return buildAssetVersionIndex(p.assetRecords ?? []);
}

try {
  const store = new VersionStore(projectDir!, projectId!);
  switch (op) {
    case 'info': {
      console.log(JSON.stringify({ ok: true, ...versionInfo(), projectId, versions: store.listVersions().length, nextVersion: store.nextVersion, projectOpen: store.projectOpenAssessment() }));
      break;
    }
    case 'list': {
      console.log(JSON.stringify({ ok: true, versions: store.listVersions(), projectOpen: store.projectOpenAssessment() }));
      break;
    }
    case 'diff': {
      const from = Number(arg('from'));
      const to = Number(arg('to'));
      if (!Number.isInteger(from) || !Number.isInteger(to)) fail('--from/--to must be integers', 2);
      console.log(JSON.stringify({ ok: true, diff: store.diffVersions(from, to) }));
      break;
    }
    case 'audit': {
      console.log(JSON.stringify({ ok: true, verify: store.audit.verify(), records: store.audit.list() }));
      break;
    }
    case 'snapshot': {
      const p = readPayload<{ label: string; actor: string; projectName: string; scenes: ScenePayload[]; assets?: AssetVersionIndexData; assetRecords?: AssetRecordLike[] }>();
      const manifest = store.createSnapshot({
        label: p.label, actor: p.actor, projectName: p.projectName,
        scenes: p.scenes, assets: assetsFromPayload(p),
      });
      console.log(JSON.stringify({ ok: true, manifest }));
      break;
    }
    case 'rollback-begin': {
      const p = readPayload<{ targetVersion: number; actor: string; projectName: string; currentScenes: ScenePayload[]; assets?: AssetVersionIndexData; assetRecords?: AssetRecordLike[] }>();
      const plan = store.beginRollback(p.targetVersion, {
        actor: p.actor, projectName: p.projectName,
        currentScenes: p.currentScenes,
        currentAssets: assetsFromPayload(p),
        knownSceneIds: new Set(p.currentScenes.map((s) => s.sceneId)),
      });
      console.log(JSON.stringify({ ok: true, plan }));
      break;
    }
    case 'rollback-finish': {
      const p = readPayload<{ targetVersion: number; actor: string; projectName: string; preservedVersion: number; restoredScenes: string[]; failedScenes: { sceneId: string; code: string; message: string }[]; afterScenes: ScenePayload[]; assets?: AssetVersionIndexData; assetRecords?: AssetRecordLike[] }>();
      const result = store.finishRollback(p.targetVersion, {
        actor: p.actor, projectName: p.projectName,
        preservedVersion: p.preservedVersion,
        restoredScenes: p.restoredScenes, failedScenes: p.failedScenes,
        afterScenes: p.afterScenes, currentAssets: assetsFromPayload(p),
      });
      console.log(JSON.stringify({ ok: true, result }));
      break;
    }
    default:
      fail(`unknown op: ${op}`, 2);
  }
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}
