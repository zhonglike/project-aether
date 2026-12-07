// M28 backup-op helper: the single TS implementation of disaster-
// recovery writes, invoked by the Python backend (subprocess) so the
// BackupStore stays the one writer of backup manifests, the blob store,
// restore journals, and backup audit records.
//
// Usage:
//   backup-op.mts create          --project-dir <dir> --project-id <id> --payload <file>
//   backup-op.mts list            --project-dir <dir> --project-id <id>
//   backup-op.mts verify          --project-dir <dir> --project-id <id> --backup <id>
//   backup-op.mts restore         --project-dir <dir> --project-id <id> --payload <file>
//   backup-op.mts restore-new     --project-dir <dir> --project-id <id> --payload <file>
//   backup-op.mts rollback-restore --project-dir <dir> --project-id <id> --payload <file>
//   backup-op.mts drill           --project-dir <dir> --project-id <id> --backup <id> --payload <file>
//   backup-op.mts prune           --project-dir <dir> --project-id <id> --payload <file>
//   backup-op.mts journal         --project-dir <dir> --project-id <id>
//
// Payloads are JSON files; results are printed as JSON on stdout.
// Exit 0 on success, 2 on usage error, 1 on operation failure (JSON
// error). A restore that partially fails exits 1 with the full result
// JSON (ok:false) so callers can surface per-scene outcomes.
//
// Test hook: AETHER_BACKUP_KILL_AT=<phase> makes the process SIGKILL
// itself at that restore phase (kill -9 interruption evidence). It is
// only ever set by tests.
import * as fs from 'node:fs';
import { BackupStore, type BackupHooks } from '../packages/versioning/src/index.js';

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
if (!op || !projectDir || !projectId) fail('usage: backup-op.mts <op> --project-dir <dir> --project-id <id> [--backup <id>] [--payload <file>]', 2);

function readPayload<T>(): T {
  const p = arg('payload');
  if (!p) fail('--payload required', 2);
  return JSON.parse(fs.readFileSync(p!, 'utf8')) as T;
}

const killAt = process.env.AETHER_BACKUP_KILL_AT;
const hooks: BackupHooks | undefined = killAt
  ? {
      onRestorePhase: (phase) => {
        if (phase === killAt) process.kill(process.pid, 'SIGKILL');
      },
    }
  : undefined;

const store = new BackupStore(projectDir!, projectId!, hooks ? { hooks } : {});

try {
  switch (op) {
    case 'create': {
      const p = readPayload<{ actor: string; label?: string; projectName: string; mode?: 'offline' | 'checkpointed' }>();
      const manifest = await store.createBackup({
        actor: p.actor, label: p.label, projectName: p.projectName, mode: p.mode,
      });
      console.log(JSON.stringify({ ok: true, manifest }));
      break;
    }
    case 'list': {
      console.log(JSON.stringify({ ok: true, backups: store.listBackups(), journal: store.readJournal() }));
      break;
    }
    case 'journal': {
      console.log(JSON.stringify({ ok: true, journal: store.readJournal() }));
      break;
    }
    case 'verify': {
      const backupId = arg('backup');
      if (!backupId) fail('--backup required', 2);
      const p = arg('payload') ? readPayload<{ actor?: string }>() : {};
      const result = await store.verifyBackup(backupId!, { actor: p.actor, audit: true });
      console.log(JSON.stringify({ ok: result.ok, verify: result }));
      if (!result.ok) process.exit(1);
      break;
    }
    case 'restore': {
      const p = readPayload<{ backupId: string; actor: string; projectName: string }>();
      const result = await store.restoreBackup(p.backupId, { actor: p.actor, projectName: p.projectName });
      console.log(JSON.stringify({ ok: result.ok, result }));
      if (!result.ok) process.exit(1);
      break;
    }
    case 'restore-new': {
      const p = readPayload<{ backupId: string; actor: string; targetProjectDir: string }>();
      const result = await store.restoreToNewProject(p.backupId, p.targetProjectDir, { actor: p.actor });
      console.log(JSON.stringify({ ok: result.ok, result }));
      if (!result.ok) process.exit(1);
      break;
    }
    case 'rollback-restore': {
      const p = readPayload<{ actor: string }>();
      const result = await store.rollbackRestore({ actor: p.actor });
      console.log(JSON.stringify({ ok: result.ok, result }));
      if (!result.ok) process.exit(1);
      break;
    }
    case 'drill': {
      const backupId = arg('backup');
      if (!backupId) fail('--backup required', 2);
      const p = readPayload<{ actor: string }>();
      const result = await store.drillBackup(backupId!, { actor: p.actor });
      console.log(JSON.stringify({ ok: result.ok, result }));
      if (!result.ok) process.exit(1);
      break;
    }
    case 'prune': {
      const p = readPayload<{ actor: string; keepLast: number }>();
      const result = await store.pruneBackups({ actor: p.actor, keepLast: p.keepLast });
      console.log(JSON.stringify({ ok: result.ok, result }));
      if (!result.ok) process.exit(1);
      break;
    }
    default:
      fail(`unknown op: ${op}`, 2);
  }
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}
