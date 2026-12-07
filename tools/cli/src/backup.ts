// `aether backup` — M28 disaster-recovery CLI (offline path).
//
// All subcommands operate on a project directory directly through the
// BackupStore. Mutating subcommands refuse while a Core Host holds a
// scene authority lock (live projects use the backend/editor instead,
// which checkpoints through the host first). Restore always creates a
// pre-restore recovery point and reports per-scene outcomes; partial
// failure exits 1 with the journal retained for resume/rollback.
import * as path from 'node:path';
import { BackupStore } from '@aether/versioning';

export interface BackupCliOptions {
  projectDir: string;
  projectId?: string;
  json: boolean;
  label?: string;
  backupId?: string;
  keepLast?: number;
  targetDir?: string;
  actor: string;
}

function print(opts: BackupCliOptions, human: string, data: unknown): void {
  console.log(opts.json ? JSON.stringify(data, null, 2) : human);
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
}

export async function runBackupCommand(sub: string, opts: BackupCliOptions): Promise<number> {
  const projectId = opts.projectId ?? path.basename(opts.projectDir);
  const store = new BackupStore(opts.projectDir, projectId);
  switch (sub) {
    case 'create': {
      const manifest = await store.createBackup({
        actor: opts.actor, projectName: projectId, mode: 'offline',
        ...(opts.label ? { label: opts.label } : {}),
      });
      print(opts, [
        `created ${manifest.backupId} "${manifest.label}" (${manifest.kind}) at ${manifest.createdAt}`,
        `  scenes: ${manifest.scenes.map((s) => `${s.sceneId}@r${s.revision}`).join(', ') || '(none)'}`,
        `  anchored to version ${manifest.versionRef ? `v${manifest.versionRef.version}` : '(none)'}, audit chain ${manifest.auditChain.count} record(s)`,
        `  stored ${fmtBytes(manifest.storedBytes)} (logical ${fmtBytes(manifest.logicalBytes)}, deduped ${fmtBytes(manifest.dedupedBytes)})`,
      ].join('\n'), { ok: true, manifest });
      return 0;
    }
    case 'list': {
      const backups = store.listBackups();
      const journal = store.readJournal();
      const lines = backups.length === 0 ? ['(no backups yet)'] : backups.map((b) => b.manifest
        ? `${b.backupId} [${b.manifest.kind}] "${b.manifest.label}" — ${b.manifest.scenes.length} scene(s), stored ${fmtBytes(b.manifest.storedBytes)}, by ${b.manifest.actor} at ${b.manifest.createdAt}${b.manifest.partial ? ' (PARTIAL)' : ''}`
        : `${b.backupId} CORRUPT: ${b.corrupt}`);
      if (journal) lines.push(`unfinished restore ${journal.restoreId} of ${journal.backupId} (phase ${journal.phase}) — resume with restore or rollback-restore`);
      print(opts, lines.join('\n'), { ok: true, backups, journal });
      return 0;
    }
    case 'verify': {
      if (!opts.backupId) throw new Error('verify requires --backup <id>');
      const result = await store.verifyBackup(opts.backupId, { actor: opts.actor, audit: true });
      const lines = [`${result.ok ? 'OK' : 'FAILED'}: backup ${result.backupId}`];
      for (const s of result.scenes) lines.push(`  ${s.sceneId}: ${s.ok ? `ok r${s.revision} ${s.stateHash?.slice(0, 12)}` : `FAILED ${s.errors.join('; ')}`}`);
      for (const e of result.errors) lines.push(`  error: ${e}`);
      if (result.compat) lines.push(`  compatibility: ${result.compat.verdict} — ${result.compat.reason}`);
      print(opts, lines.join('\n'), { ok: result.ok, verify: result });
      return result.ok ? 0 : 1;
    }
    case 'restore': {
      if (!opts.backupId) throw new Error('restore requires --backup <id>');
      const result = await store.restoreBackup(opts.backupId, { actor: opts.actor, projectName: projectId, mode: 'offline' });
      print(opts, result.message, { ok: result.ok, result });
      return result.ok ? 0 : 1;
    }
    case 'restore-new': {
      if (!opts.backupId) throw new Error('restore-new requires --backup <id>');
      if (!opts.targetDir) throw new Error('restore-new requires --target <dir>');
      const result = await store.restoreToNewProject(opts.backupId, path.resolve(opts.targetDir), { actor: opts.actor });
      print(opts, result.message, { ok: result.ok, result });
      return result.ok ? 0 : 1;
    }
    case 'rollback-restore': {
      const result = await store.rollbackRestore({ actor: opts.actor });
      print(opts, result.message, { ok: result.ok, result });
      return result.ok ? 0 : 1;
    }
    case 'drill': {
      if (!opts.backupId) throw new Error('drill requires --backup <id>');
      const result = await store.drillBackup(opts.backupId, { actor: opts.actor });
      const lines = [result.message];
      for (const s of result.scenes) lines.push(`  ${s.sceneId}: ${s.ok ? `ok r${s.revision} ${s.stateHash?.slice(0, 12)}` : `FAILED ${s.error}`}`);
      print(opts, lines.join('\n'), { ok: result.ok, result });
      return result.ok ? 0 : 1;
    }
    case 'prune': {
      if (opts.keepLast === undefined) throw new Error('prune requires --keep-last <n>');
      const result = await store.pruneBackups({ actor: opts.actor, keepLast: opts.keepLast });
      print(opts, result.message, { ok: result.ok, result });
      return result.ok ? 0 : 1;
    }
    default:
      throw new Error(`unknown backup subcommand: ${sub} (create|list|verify|restore|restore-new|rollback-restore|drill|prune)`);
  }
}
