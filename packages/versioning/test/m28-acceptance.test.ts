// M28 acceptance tests — one block per bridge #27/#30 hard gate.
// Real SceneStore/WAL on disk; no mocks on the persistence path.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CommandExecutor, builtinRegistry, emptyScene, stateHash,
} from '@aether/engine-core';
import { SceneStore } from '@aether/engine-core/node';
import { BackupStore, type BackupHooks } from '../src/backup.js';

let tmp: string;
let projectDir: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m28-'));
  projectDir = path.join(tmp, 'projects', 'demo');
  fs.mkdirSync(path.join(projectDir, 'scenes', 'main'), { recursive: true });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function sceneDirOf(sceneId: string): string {
  return path.join(projectDir, 'scenes', sceneId);
}

async function openExecutor(sceneId = 'main'): Promise<{ ex: CommandExecutor; store: SceneStore }> {
  const dir = sceneDirOf(sceneId);
  fs.mkdirSync(dir, { recursive: true });
  const store = new SceneStore(dir);
  if (!store.exists()) store.create(emptyScene(sceneId, sceneId));
  const ex = new CommandExecutor({
    initialScene: emptyScene(sceneId, sceneId),
    registry: builtinRegistry(),
    persistence: store,
    assets: store.assets,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'], alice: ['scene.edit'] },
  });
  await ex.recover();
  return { ex, store };
}

async function addEntity(ex: CommandExecutor, id: string, actor = 'owner'): Promise<void> {
  const r = await ex.submit({
    commandId: `m28-${id}-${ex.currentRevision}`, actor, baseRevision: ex.currentRevision,
    type: 'entity.create', params: { entityId: id, name: id },
  });
  expect(r.status).toBe('committed');
}

async function liveHash(sceneId = 'main'): Promise<string> {
  const { ex, store } = await openExecutor(sceneId);
  const h = ex.getStateHash();
  store.close();
  return h;
}

function backups(hooks?: BackupHooks): BackupStore {
  return new BackupStore(projectDir, 'demo', hooks ? { hooks } : {});
}

async function makeBackup(label = 'b'): Promise<string> {
  const m = await backups().createBackup({ actor: 'owner', label, projectName: 'demo' });
  return m.backupId;
}

describe('M28 gate: backup -> tamper -> verify refuses, restore refuses', () => {
  it('tampered blob fails verification and restore is refused before any change', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    const backupId = await makeBackup();
    const manifest = backups().getBackup(backupId);
    const blobHash = Object.values(manifest.scenes[0]!.files)[0]!;
    const blobPath = path.join(projectDir, '.aether', 'backups', 'blobs', blobHash);
    fs.appendFileSync(blobPath, 'tamper');
    const verify = await backups().verifyBackup(backupId);
    expect(verify.ok).toBe(false);
    expect(verify.errors.join(' ')).toMatch(/hash mismatch|corrupt/i);
    const hashBefore = await liveHash();
    await expect(backups().restoreBackup(backupId, { actor: 'owner', projectName: 'demo' }))
      .rejects.toThrow(/verification|refused/i);
    expect(await liveHash()).toBe(hashBefore);
  });

  it('truncated blob fails verification', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    const backupId = await makeBackup();
    const manifest = backups().getBackup(backupId);
    const walBlob = Object.entries(manifest.scenes[0]!.files).find(([rel]) => rel.startsWith('wal/'))![1];
    const blobPath = path.join(projectDir, '.aether', 'backups', 'blobs', walBlob);
    const content = fs.readFileSync(blobPath);
    fs.writeFileSync(blobPath, content.subarray(0, Math.max(1, content.length - 10)));
    const verify = await backups().verifyBackup(backupId);
    expect(verify.ok).toBe(false);
  });

  it('missing blob fails verification', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    const backupId = await makeBackup();
    const manifest = backups().getBackup(backupId);
    const blobHash = Object.values(manifest.projectFiles)[0]!;
    fs.rmSync(path.join(projectDir, '.aether', 'backups', 'blobs', blobHash));
    const verify = await backups().verifyBackup(backupId);
    expect(verify.ok).toBe(false);
    expect(verify.errors.join(' ')).toMatch(/missing/i);
  });
});

describe('M28 gate: restore returns to the backup cut, no permission resurrection', () => {
  it('state hash matches cut; post-backup revocation stays revoked; post-backup grant not restored', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    await ex.grantPermission('alice', 'scene.edit');
    const cutHash = ex.getStateHash();
    store.close();
    const backupId = await makeBackup();
    // Post-backup: edit + revoke alice + grant bob.
    const s2 = await openExecutor();
    await addEntity(s2.ex, 'sidekick');
    await s2.ex.revokePermission('alice', 'scene.edit');
    await s2.ex.grantPermission('bob', 'scene.edit');
    const liveEpoch = s2.ex.permissions.epoch;
    s2.store.close();
    const result = await backups().restoreBackup(backupId, { actor: 'owner', projectName: 'demo' });
    expect(result.ok).toBe(true);
    expect(result.recoveryPointBackupId).toBeTruthy();
    const outcome = result.scenes[0]!;
    expect(outcome.tombstonesApplied).toEqual([
      expect.objectContaining({ actor: 'alice', capability: 'scene.edit' }),
    ]);
    expect(outcome.tombstonesApplied[0]!.epoch).toBeGreaterThan(liveEpoch);
    expect(outcome.grantsAfterBackupNotRestored).toEqual([
      expect.objectContaining({ actor: 'bob', capability: 'scene.edit' }),
    ]);
    const s3 = await openExecutor();
    expect(s3.ex.getStateHash()).toBe(cutHash);
    expect(s3.ex.getState().entities['sidekick']).toBeUndefined();
    expect(s3.ex.permissions.has('alice', 'scene.edit')).toBe(false);
    expect(s3.ex.permissions.has('bob', 'scene.edit')).toBe(false);
    expect(s3.ex.permissions.epoch).toBeGreaterThan(liveEpoch);
    // Revoked actor is rejected as PERMISSION_REVOKED, not silently allowed.
    const r = await s3.ex.submit({
      commandId: 'm28-alice-after-restore', actor: 'alice', baseRevision: s3.ex.currentRevision,
      type: 'entity.rename', params: { entityId: 'hero', name: 'X' },
    });
    expect(r).toMatchObject({ status: 'rejected', code: 'PERMISSION_REVOKED' });
    s3.store.close();
  });

  it('restore is idempotent: second restore of same backup changes nothing', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    await ex.grantPermission('alice', 'scene.edit');
    store.close();
    const backupId = await makeBackup();
    const s2 = await openExecutor();
    await addEntity(s2.ex, 'sidekick');
    await s2.ex.revokePermission('alice', 'scene.edit');
    s2.store.close();
    const r1 = await backups().restoreBackup(backupId, { actor: 'owner', projectName: 'demo' });
    expect(r1.ok).toBe(true);
    const hashAfter1 = await liveHash();
    const s3 = await openExecutor();
    const epochAfter1 = s3.ex.permissions.epoch;
    s3.store.close();
    const r2 = await backups().restoreBackup(backupId, { actor: 'owner', projectName: 'demo' });
    expect(r2.ok).toBe(true);
    // Idempotent in outcome: identical state hash and grants. The
    // tombstone re-applies (the file swap restored backup-point
    // grants), advancing the epoch monotonically — never backwards.
    expect(r2.scenes[0]!.tombstonesApplied).toEqual([
      expect.objectContaining({ actor: 'alice', capability: 'scene.edit' }),
    ]);
    expect(r2.scenes[0]!.tombstonesApplied[0]!.epoch).toBeGreaterThan(epochAfter1);
    expect(await liveHash()).toBe(hashAfter1);
    const s4 = await openExecutor();
    expect(s4.ex.permissions.has('alice', 'scene.edit')).toBe(false);
    expect(s4.ex.permissions.epoch).toBeGreaterThan(epochAfter1);
    s4.store.close();
  });

  it('recovery point restores the pre-restore state (no committed data lost)', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    const backupId = await makeBackup();
    const s2 = await openExecutor();
    await addEntity(s2.ex, 'sidekick');
    const preRestoreHash = s2.ex.getStateHash();
    s2.store.close();
    const r = await backups().restoreBackup(backupId, { actor: 'owner', projectName: 'demo' });
    expect(r.ok).toBe(true);
    expect(await liveHash()).not.toBe(preRestoreHash);
    const back = await backups().restoreBackup(r.recoveryPointBackupId!, { actor: 'owner', projectName: 'demo' });
    expect(back.ok).toBe(true);
    expect(await liveHash()).toBe(preRestoreHash);
  });

  it('pre-backup commandId retry after restore returns original result (no double-apply)', async () => {
    const { ex, store } = await openExecutor();
    const r1 = await ex.submit({
      commandId: 'm28-idem-1', actor: 'owner', baseRevision: 0,
      type: 'entity.create', params: { entityId: 'hero', name: 'Hero' },
    });
    expect(r1.status).toBe('committed');
    store.close();
    const backupId = await makeBackup();
    const s2 = await openExecutor();
    await addEntity(s2.ex, 'sidekick');
    s2.store.close();
    await backups().restoreBackup(backupId, { actor: 'owner', projectName: 'demo' });
    const s3 = await openExecutor();
    const retry = await s3.ex.submit({
      commandId: 'm28-idem-1', actor: 'owner', baseRevision: 0,
      type: 'entity.create', params: { entityId: 'hero', name: 'Hero' },
    });
    expect(retry).toMatchObject({ status: 'committed', revision: 1 });
    expect(s3.ex.currentRevision).toBe(1);
    s3.store.close();
  });

  it('live scene absent from backup is left untouched and reported', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    const backupId = await makeBackup();
    const other = await openExecutor('extra');
    await addEntity(other.ex, 'thing');
    other.store.close();
    const r = await backups().restoreBackup(backupId, { actor: 'owner', projectName: 'demo' });
    expect(r.ok).toBe(true);
    expect(r.scenesNotInBackup).toEqual(['extra']);
    const check = await openExecutor('extra');
    expect(check.ex.getState().entities['thing']).toBeDefined();
    check.store.close();
  });
});

describe('M28 gate: interrupted restore is explicit and resumable / rollbackable', () => {
  it('crash after swap: journal blocks other ops; resume completes to the cut', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    const cutHash = ex.getStateHash();
    store.close();
    const backupId = await makeBackup();
    const s2 = await openExecutor();
    await addEntity(s2.ex, 'sidekick');
    s2.store.close();
    const crashing = backups({
      onRestorePhase: (phase) => {
        if (phase === 'swapped') throw new Error('simulated kill -9');
      },
    });
    const r1 = await crashing.restoreBackup(backupId, { actor: 'owner', projectName: 'demo' });
    expect(r1.ok).toBe(false);
    expect(r1.scenes[0]!.status).toBe('failed');
    // Journal present: a fresh backup attempt is refused explicitly.
    await expect(backups().createBackup({ actor: 'owner', projectName: 'demo' }))
      .rejects.toThrow(/unfinished restore/i);
    const r2 = await backups().restoreBackup(backupId, { actor: 'owner', projectName: 'demo' });
    expect(r2.ok).toBe(true);
    expect(await liveHash()).toBe(cutHash);
    expect(backups().readJournal()).toBeNull();
  });

  it('crash after swap: rollback restores pre-restore state from trash', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    const backupId = await makeBackup();
    const s2 = await openExecutor();
    await addEntity(s2.ex, 'sidekick');
    const preHash = s2.ex.getStateHash();
    s2.store.close();
    const crashing = backups({
      onRestorePhase: (phase) => {
        if (phase === 'swapped') throw new Error('simulated kill -9');
      },
    });
    const r1 = await crashing.restoreBackup(backupId, { actor: 'owner', projectName: 'demo' });
    expect(r1.ok).toBe(false);
    const rb = await backups().rollbackRestore({ actor: 'owner' });
    expect(rb.ok).toBe(true);
    expect(rb.restoredScenes).toEqual(['main']);
    expect(await liveHash()).toBe(preHash);
    expect(backups().readJournal()).toBeNull();
  });

  it('partial failure: one scene fails, other restored, result is not success', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    const other = await openExecutor('extra');
    await addEntity(other.ex, 'thing');
    other.store.close();
    const backupId = await makeBackup();
    const s2 = await openExecutor();
    await addEntity(s2.ex, 'sidekick');
    s2.store.close();
    const failing = backups({
      onRestorePhase: (phase, sceneId) => {
        if (phase === 'staged' && sceneId === 'main') throw new Error('injected staging failure');
      },
    });
    const r = await failing.restoreBackup(backupId, { actor: 'owner', projectName: 'demo' });
    expect(r.ok).toBe(false);
    const byId = Object.fromEntries(r.scenes.map((s) => [s.sceneId, s.status]));
    expect(byId['main']).toBe('failed');
    expect(byId['extra']).toBe('restored');
    // Resume without the fault completes.
    const r2 = await backups().restoreBackup(backupId, { actor: 'owner', projectName: 'demo' });
    expect(r2.ok).toBe(true);
    expect(r2.scenes.find((s) => s.sceneId === 'extra')!.status).toBe('skipped-verified');
  });
});

describe('M28 gate: compatibility refusal and audit continuity', () => {
  it('backup from a newer engine line is refused with compat.reject audit; live data unchanged', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    const backupId = await makeBackup();
    const manifestPath = path.join(projectDir, '.aether', 'backups', backupId, 'backup-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { engineVersion: string };
    manifest.engineVersion = '2.3.0';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const hashBefore = await liveHash();
    await expect(backups().restoreBackup(backupId, { actor: 'owner', projectName: 'demo' }))
      .rejects.toThrow(/2\.3\.x|newer|incompatible/i);
    expect(await liveHash()).toBe(hashBefore);
    const records = backups().audit.list();
    expect(records.some((r) => r.action === 'compat.reject')).toBe(true);
  });

  it('audit chain is preserved and extended across restore (never replaced)', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    const backupId = await makeBackup();
    const before = backups().audit.list();
    const s2 = await openExecutor();
    await addEntity(s2.ex, 'sidekick');
    s2.store.close();
    await backups().restoreBackup(backupId, { actor: 'owner', projectName: 'demo' });
    const after = backups().audit.list();
    expect(backups().audit.verify().ok).toBe(true);
    expect(after.length).toBeGreaterThan(before.length);
    // Every pre-restore record is still present with identical hash.
    for (const rec of before) {
      expect(after[rec.seq - 1]?.hash).toBe(rec.hash);
    }
    expect(after.some((r) => r.action === 'backup.restore')).toBe(true);
    expect(after.some((r) => r.action === 'backup.create')).toBe(true);
  });
});

describe('M28 regression: WAL lock-helper FIFOs never block backup', () => {
  it('backup completes with lockctl FIFOs present and records them excluded', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    // Simulate the Core Host WAL lock helper control pipes.
    const { execSync } = await import('node:child_process');
    const ctlDir = path.join(sceneDirOf('main'), 'wal', '.wal-lockctl-4242-test');
    fs.mkdirSync(ctlDir, { recursive: true });
    execSync(`mkfifo ${path.join(ctlDir, 'req')} ${path.join(ctlDir, 'resp')}`);
    const manifest = await backups().createBackup({ actor: 'owner', projectName: 'demo' });
    const excluded = manifest.scenes[0]!.excludedFiles;
    expect(excluded.some((f) => f.includes('.wal-lockctl-'))).toBe(true);
    expect(Object.keys(manifest.scenes[0]!.files).some((f) => f.includes('lockctl'))).toBe(false);
    const verify = await backups().verifyBackup(manifest.backupId);
    expect(verify.ok).toBe(true);
  });
});

describe('M28 gate: drill, fresh restore, dedup, prune, disk-full', () => {
  it('drill restores into a clean directory and every scene hash matches', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    const backupId = await makeBackup();
    const drill = await backups().drillBackup(backupId, { actor: 'owner' });
    expect(drill.ok).toBe(true);
    expect(drill.scenes[0]!.stateHash).toBe(backups().getBackup(backupId).scenes[0]!.stateHash);
  });

  it('fresh restore materializes a working project; audit chain continues from backup head', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    const cutHash = ex.getStateHash();
    store.close();
    const backupId = await makeBackup();
    const manifest = backups().getBackup(backupId);
    const target = path.join(tmp, 'restored-demo');
    const r = await backups().restoreToNewProject(backupId, target, { actor: 'owner' });
    expect(r.ok).toBe(true);
    const store2 = new SceneStore(path.join(target, 'scenes', 'main'));
    const ex2 = new CommandExecutor({
      initialScene: emptyScene('main', 'main'), registry: builtinRegistry(),
      persistence: store2, assets: store2.assets,
      initialGrants: { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'] },
    });
    await ex2.recover();
    expect(ex2.getStateHash()).toBe(cutHash);
    store2.close();
    const targetBackups = new BackupStore(target, 'demo');
    expect(targetBackups.audit.verify().ok).toBe(true);
    expect(targetBackups.audit.list().length).toBe(manifest.auditChain.count + 1);
  });

  it('incremental storage: second backup dedupes unchanged blobs', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    const staged = store.assets.stage(new TextEncoder().encode('x'.repeat(5000)), 'hero.glb');
    store.assets.publish(staged.assetId);
    store.close();
    const b1 = await backups().createBackup({ actor: 'owner', projectName: 'demo' });
    const s2 = await openExecutor();
    await addEntity(s2.ex, 'sidekick');
    s2.store.close();
    const b2 = await backups().createBackup({ actor: 'owner', projectName: 'demo' });
    expect(b2.dedupedBytes).toBeGreaterThan(0);
    expect(b2.storedBytes).toBeLessThan(b2.logicalBytes);
    expect(b2.storedBytes).toBeLessThan(b1.storedBytes);
  });

  it('prune keeps newest N, GCs blobs, refuses keepLast=0, never deletes last usable', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    const b1 = await makeBackup('one');
    const s2 = await openExecutor();
    await addEntity(s2.ex, 'sidekick');
    s2.store.close();
    const b2 = await makeBackup('two');
    const s3 = await openExecutor();
    await addEntity(s3.ex, 'third');
    s3.store.close();
    const b3 = await makeBackup('three');
    await expect(backups().pruneBackups({ actor: 'owner', keepLast: 0 })).rejects.toThrow(/keepLast/);
    const pruned = await backups().pruneBackups({ actor: 'owner', keepLast: 1 });
    expect(pruned.ok).toBe(true);
    expect(pruned.deletedBackups.sort()).toEqual([b1, b2].sort());
    expect(pruned.keptBackups).toEqual([b3]);
    expect(pruned.gcBlobs).toBeGreaterThan(0);
    const verify = await backups().verifyBackup(b3);
    expect(verify.ok).toBe(true);
    const records = backups().audit.list();
    expect(records.some((r) => r.action === 'backup.prune')).toBe(true);
  });

  it('prune aborts when the newest kept backup does not verify', async () => {
    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    await makeBackup('one');
    const b2 = await makeBackup('two');
    const manifest = backups().getBackup(b2);
    const blobHash = Object.values(manifest.scenes[0]!.files)[0]!;
    fs.appendFileSync(path.join(projectDir, '.aether', 'backups', 'blobs', blobHash), 'x');
    const pruned = await backups().pruneBackups({ actor: 'owner', keepLast: 1 });
    expect(pruned.ok).toBe(false);
    expect(pruned.deletedBackups).toEqual([]);
    expect(backups().listBackups().filter((b) => b.manifest).length).toBe(2);
  });

  it('disk-full during backup: no partial backup published, live data intact, failure audited', async () => {    const { ex, store } = await openExecutor();
    await addEntity(ex, 'hero');
    store.close();
    const failing = backups({
      beforeBlobWrite: () => { throw new Error('ENOSPC: no space left on device'); },
    });
    await expect(failing.createBackup({ actor: 'owner', projectName: 'demo' })).rejects.toThrow(/ENOSPC/);
    expect(backups().listBackups().filter((b) => b.manifest)).toEqual([]);
    const hash = await liveHash();
    expect(hash).toBeTruthy();
    const records = backups().audit.list();
    expect(records.some((r) => r.action === 'backup.create' && (r.detail as { ok?: boolean })?.ok === false)).toBe(true);
    // Retry without the fault succeeds (idempotent numbering not burned visibly).
    const ok = await backups().createBackup({ actor: 'owner', projectName: 'demo' });
    expect(ok.backupId).toBeTruthy();
  });
});
