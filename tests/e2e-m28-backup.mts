// M28 disaster-recovery E2E: real project on disk, real CLI + backup-op
// subprocesses, real kill -9 of a restore process.
// Chain: build -> CLI backup create -> edit + revoke -> CLI verify ->
// backup-op restore killed with SIGKILL after swap -> journal explicit
// -> CLI resume restore -> hash == backup cut, revocation kept ->
// tamper blob -> verify refuses -> drill -> prune -> fresh restore ->
// audit chain verify -> evidence JSON.
// Run: npx tsx tests/e2e-m28-backup.mts
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CommandExecutor, builtinRegistry, emptyScene } from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';
import { BackupStore } from '../packages/versioning/src/index.js';

const evidence: Record<string, unknown> = {
  evidenceClass: 'local-real (real SceneStore/WAL + real CLI/backup-op subprocesses + real SIGKILL)',
  checks: [] as string[],
};
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
  (evidence['checks'] as string[]).push(msg);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m28-e2e-'));
const projectDir = path.join(root, 'projects', 'demo');
const sceneDir = path.join(projectDir, 'scenes', 'main');
fs.mkdirSync(sceneDir, { recursive: true });
const CLI = path.resolve('tools/cli/src/cli.ts');
const BACKUP_OP = path.resolve('tools/backup-op.mts');
const TSX = path.resolve('node_modules/.bin/tsx');

function runCli(args: string[]): { code: number; out: string; json?: Record<string, unknown> } {
  try {
    const out = execFileSync(TSX, [CLI, 'backup', ...args, '--project', projectDir, '--project-id', 'demo', '--json'], {
      encoding: 'utf8', timeout: 180_000,
    });
    return { code: 0, out, json: JSON.parse(out) as Record<string, unknown> };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    const out = `${err.stdout ?? ''}\n${err.stderr ?? ''}`;
    let json: Record<string, unknown> | undefined;
    try { json = JSON.parse((err.stdout ?? '').trim()) as Record<string, unknown>; } catch { /* human output */ }
    return { code: err.status ?? 1, out, ...(json ? { json } : {}) };
  }
}

function backupOp(args: string[], payload: unknown, env: Record<string, string> = {}): { code: number | null; signal: string | null; out: string; json?: Record<string, unknown> } {
  const payloadFile = path.join(root, `payload-${Date.now()}.json`);
  fs.writeFileSync(payloadFile, JSON.stringify(payload));
  // Run node directly (tsx loader in-process) so a self-SIGKILL in the
  // restore process is observable as a signal, not a wrapper exit code.
  const r = spawnSync(process.execPath, ['--import', 'tsx', BACKUP_OP, ...args, '--project-dir', projectDir, '--project-id', 'demo', '--payload', payloadFile], {
    encoding: 'utf8', timeout: 180_000, env: { ...process.env, ...env },
  });
  let json: Record<string, unknown> | undefined;
  try { json = JSON.parse((r.stdout ?? '').trim().split('\n').at(-1) ?? '') as Record<string, unknown>; } catch { /* killed */ }
  return { code: r.status, signal: r.signal, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}`, ...(json ? { json } : {}) };
}

async function openExecutor(): Promise<{ ex: CommandExecutor; store: SceneStore }> {
  const store = new SceneStore(sceneDir);
  if (!store.exists()) store.create(emptyScene('main', 'Main'));
  const ex = new CommandExecutor({
    initialScene: emptyScene('main', 'Main'),
    registry: builtinRegistry(),
    persistence: store,
    assets: store.assets,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'] },
  });
  await ex.recover();
  return { ex, store };
}

async function addEntity(ex: CommandExecutor, id: string): Promise<void> {
  const r = await ex.submit({
    commandId: `m28e2e-${id}`, actor: 'owner', baseRevision: ex.currentRevision,
    type: 'entity.create', params: { entityId: id, name: id },
  });
  assert(r.status === 'committed', `entity ${id} created`);
}

console.log('== build project + CLI backup create ==');
let cutHash = '';
{
  const { ex, store } = await openExecutor();
  await addEntity(ex, 'hero');
  await ex.grantPermission('alice', 'scene.edit');
  const staged = store.assets.stage(new TextEncoder().encode('fake-glb-bytes'), 'hero.glb');
  store.assets.publish(staged.assetId);
  cutHash = ex.getStateHash();
  store.close();
}
const created = runCli(['create', '--label', 'hero-backup']);
assert(created.code === 0, `CLI backup create (${created.out.slice(0, 200)})`);
const manifest = created.json!['manifest'] as { backupId: string; scenes: { stateHash: string }[]; versionRef: { version: number } | null };
const backupId = manifest.backupId;
assert(manifest.scenes[0]!.stateHash === cutHash, 'backup cut hash matches live state hash');
assert(manifest.versionRef !== null, 'backup anchored to M18 version snapshot');
evidence['backupId'] = backupId;
evidence['cutHash'] = cutHash;

console.log('== post-backup edits + revocation ==');
{
  const { ex, store } = await openExecutor();
  await addEntity(ex, 'sidekick');
  await ex.revokePermission('alice', 'scene.edit');
  store.close();
}
const verify1 = runCli(['verify', '--backup', backupId]);
assert(verify1.code === 0 && verify1.json!['ok'] === true, 'CLI verify OK before restore');

console.log('== kill -9 mid-restore (after swap) ==');
const killed = backupOp(['restore'], { backupId, actor: 'owner', projectName: 'demo' }, { AETHER_BACKUP_KILL_AT: 'swapped' });
assert(killed.signal === 'SIGKILL', `restore process died by SIGKILL (signal=${killed.signal})`);
const store1 = new BackupStore(projectDir, 'demo');
const journal = store1.readJournal();
assert(journal !== null && journal.backupId === backupId, 'restore journal present after kill (explicit unfinished state)');
evidence['journalAfterKill'] = journal;
const listAfterKill = runCli(['list']);
assert(listAfterKill.code === 0, 'CLI list runs with unfinished restore');

console.log('== resume restore via CLI ==');
const resumed = runCli(['restore', '--backup', backupId]);
assert(resumed.code === 0 && resumed.json!['ok'] === true, `CLI resume restore completes (${resumed.out.slice(0, 300)})`);
const result = resumed.json!['result'] as { recoveryPointBackupId: string; scenes: { tombstonesApplied: { actor: string }[] }[] };
assert(result.recoveryPointBackupId.length > 0, 'recovery point recorded');
assert(result.scenes[0]!.tombstonesApplied.some((t) => t.actor === 'alice'), 'alice revocation tombstone applied');
assert(new BackupStore(projectDir, 'demo').readJournal() === null, 'journal cleared after completed restore');
{
  const { ex, store } = await openExecutor();
  assert(ex.getStateHash() === cutHash, 'restored state hash equals backup cut');
  assert(ex.getState().entities['sidekick'] === undefined, 'post-backup entity gone after restore');
  assert(ex.permissions.has('alice', 'scene.edit') === false, 'revoked permission did not resurrect');
  store.close();
}

console.log('== tamper -> verify refuses ==');
{
  const m = new BackupStore(projectDir, 'demo').getBackup(backupId);
  const blobHash = Object.values(m.scenes[0]!.files)[0]!;
  fs.appendFileSync(path.join(projectDir, '.aether', 'backups', 'blobs', blobHash), 'tamper');
  const v = runCli(['verify', '--backup', backupId]);
  assert(v.code === 1 && v.json!['ok'] === false, 'tampered backup fails verification');
  const r = runCli(['restore', '--backup', backupId]);
  assert(r.code === 1, 'tampered backup restore refused');
  const { ex, store } = await openExecutor();
  assert(ex.getStateHash() === cutHash, 'live data unchanged after refused restore');
  store.close();
  // Undo tamper for drill/prune evidence.
  const blobPath = path.join(projectDir, '.aether', 'backups', 'blobs', blobHash);
  const content = fs.readFileSync(blobPath);
  fs.writeFileSync(blobPath, content.subarray(0, content.length - 'tamper'.length));
}

console.log('== drill + prune + fresh restore ==');
const drill = runCli(['drill', '--backup', backupId]);
assert(drill.code === 0 && drill.json!['ok'] === true, 'CLI drill OK');
evidence['drill'] = drill.json!['result'];
const second = runCli(['create', '--label', 'second']);
assert(second.code === 0, 'second backup created');
const prune = runCli(['prune', '--keep-last', '1']);
assert(prune.code === 0 && prune.json!['ok'] === true, 'CLI prune OK');
const pruneResult = prune.json!['result'] as { keptBackups: string[]; deletedBackups: string[] };
assert(pruneResult.keptBackups.length === 1 && pruneResult.deletedBackups.length >= 1, 'prune kept newest, deleted older');
const targetDir = path.join(root, 'restored-demo');
const fresh = runCli(['restore-new', '--backup', pruneResult.keptBackups[0]!, '--target', targetDir]);
assert(fresh.code === 0 && fresh.json!['ok'] === true, 'CLI restore-new OK');
{
  const store2 = new SceneStore(path.join(targetDir, 'scenes', 'main'));
  const ex2 = new CommandExecutor({
    initialScene: emptyScene('main', 'Main'), registry: builtinRegistry(),
    persistence: store2, assets: store2.assets,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'] },
  });
  await ex2.recover();
  assert(ex2.getState().entities['hero'] !== undefined, 'fresh-restored project opens with hero');
  store2.close();
}

console.log('== audit chain ==');
const finalStore = new BackupStore(projectDir, 'demo');
const auditVerify = finalStore.audit.verify();
assert(auditVerify.ok, 'audit chain verifies after backup/restore/drill/prune');
const actions = finalStore.audit.list().map((r) => r.action);
for (const a of ['backup.create', 'backup.restore', 'backup.drill', 'backup.prune', 'backup.verify']) {
  assert(actions.includes(a), `audit contains ${a}`);
}
evidence['auditActions'] = actions;
evidence['auditVerify'] = auditVerify;

const evidenceDir = path.resolve('docs/evidence/m28');
fs.mkdirSync(evidenceDir, { recursive: true });
fs.writeFileSync(path.join(evidenceDir, 'e2e-m28-backup.json'), JSON.stringify(evidence, null, 2));
console.log(`\nM28 E2E PASS — evidence docs/evidence/m28/e2e-m28-backup.json (${(evidence['checks'] as string[]).length} checks)`);
