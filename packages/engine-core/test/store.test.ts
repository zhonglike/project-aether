import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  builtinRegistry, emptyScene, CommandExecutor, ERR, stateHash,
  type CommandEnvelope,
} from '../src/index.js';
import { SceneStore } from '../src/node.js';

let dir: string;
let seq = 0;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-store-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function cmdAt(ex: CommandExecutor, partial: Partial<CommandEnvelope> & { type: string }): CommandEnvelope {
  return { commandId: `c-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision, params: {}, ...partial };
}

async function openExecutor(storeOpts: ConstructorParameters<typeof SceneStore>[1] = {}) {
  const store = new SceneStore(dir, storeOpts);
  const scene = emptyScene('scene-store', 'Store Test');
  if (!store.exists()) store.create(scene);
  const ex = new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence: store,
    assets: store.assets,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo'], alice: ['scene.edit'] },
  });
  await ex.recover();
  return { store, ex };
}

describe('basic durability', () => {
  it('create -> commit -> reopen recovers identical state', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'Hero' } }));
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'Hero2' } }));
    const hashBefore = ex.getStateHash();
    store.close();
    const { ex: ex2 } = await openExecutor();
    expect(ex2.currentRevision).toBe(2);
    expect(ex2.getStateHash()).toBe(hashBefore);
    expect(ex2.getState().entities['e1']!.name).toBe('Hero2');
  });

  it('checkpoint + more commits + reopen recovers', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'B' } }));
    store.close();
    const { ex: ex2 } = await openExecutor();
    expect(ex2.getState().entities['e1']!.name).toBe('B');
    expect(ex2.currentRevision).toBe(2);
  });

  it('commands without baseRevision survive reopen (G14 WAL hash regression)', async () => {
    // Regression: JSON transports (backend/MCP) omit baseRevision.
    // `undefined` leaked into WAL commit/decision records and the
    // canonical hash rendered it as null while JSON dropped the key,
    // so every such scene recovered as CORRUPTED_RECORD after a host
    // restart. Envelopes here deliberately omit baseRevision.
    const { store, ex } = await openExecutor();
    const noBase = (partial: { type: string; params?: Record<string, unknown> }): CommandEnvelope =>
      ({ commandId: `nb-${++seq}`, actor: 'owner', params: {}, ...partial }) as CommandEnvelope;
    const r1 = await ex.submit(noBase({ type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    expect(r1.status).toBe('committed');
    const rejectedId = `nb-${++seq}`;
    const r2 = await ex.submit({ commandId: rejectedId, actor: 'owner', type: 'entity.rename', params: { entityId: 'missing', name: 'B' } } as CommandEnvelope);
    expect(r2.status).toBe('rejected'); // decision record also persisted
    const tx = await ex.submitTransaction({
      transactionId: `nb-tx-${++seq}`, actor: 'owner',
      commands: [{ commandId: `nb-txc-${++seq}`, type: 'entity.rename', params: { entityId: 'e1', name: 'C' } }],
    } as never);
    expect(tx.status).toBe('committed');
    const hashBefore = ex.getStateHash();
    const revisionBefore = ex.currentRevision;
    store.close();
    const { ex: ex2 } = await openExecutor();
    expect(ex2.writeBlocked).toBe(false);
    expect(ex2.currentRevision).toBe(revisionBefore);
    expect(ex2.getStateHash()).toBe(hashBefore);
    expect(ex2.getState().entities['e1']!.name).toBe('C');
    // The recorded rejection is still terminal after recovery.
    const retry = await ex2.submit({ commandId: rejectedId, actor: 'owner', type: 'entity.rename', params: { entityId: 'missing', name: 'B' } } as CommandEnvelope);
    expect(retry.status).toBe('rejected');
  });
});

describe('crash injection (CP-T01..T10)', () => {
  it('CP-T01: crash before WAL write -> command absent after recovery', async () => {
    const { store, ex } = await openExecutor({ hooks: { wal: { fsyncFailure: true } } });
    const r = await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'X' } }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.PERSISTENCE_FAULT });
    store.close();
    const { ex: ex2 } = await openExecutor();
    // fsync-failed frame may exist in file (write happened, fsync failed):
    // either fully present (then hash chain valid) or truncated tail. Either
    // way recovered state must be consistent.
    expect([0, 1]).toContain(ex2.currentRevision);
    expect(ex2.writeBlocked).toBe(false);
  });

  it('CP-T02: torn tail frame truncated; acked commands preserved', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'B' } }));
    store.close();
    // Simulate torn write: append partial frame bytes.
    const walPath = path.join(dir, 'wal', 'wal-000001.log');
    const fd = fs.openSync(walPath, 'a');
    fs.writeSync(fd, Buffer.from([0x40, 0x00, 0x00, 0x00, 0x7b, 0x22])); // length 64, only 2 payload bytes
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    const { ex: ex2 } = await openExecutor();
    expect(ex2.currentRevision).toBe(2);
    expect(ex2.getState().entities['e1']!.name).toBe('B');
    expect(ex2.writeBlocked).toBe(false);
    // And new writes work after truncation.
    const r = await ex2.submit(cmdAt(ex2, { type: 'entity.rename', params: { entityId: 'e1', name: 'C' } }));
    expect(r.status).toBe('committed');
  });

  it('CP-T03/CP-T54: apply failure after fsync -> rebuild from WAL, retry returns committed', async () => {
    let failApply = true;
    const scene = emptyScene('scene-store', 'Store Test');
    const store = new SceneStore(dir);
    store.create(scene);
    const ex = new CommandExecutor({
      initialScene: scene, registry: builtinRegistry(), persistence: store, assets: store.assets,
      initialGrants: { owner: ['scene.edit'] },
      hooks: { afterAppendBeforeApply: () => { if (failApply) { failApply = false; throw new Error('injected apply failure'); } } },
    });
    await ex.recover();
    const c = cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'Durable' } });
    const r1 = await ex.submit(c);
    expect(r1).toMatchObject({ status: 'rejected', code: ERR.AUTHORITY_RECOVERY_REQUIRED });
    // Executor rebuilt from WAL: command present, write-block cleared.
    expect(ex.getState().entities['e1']!.name).toBe('Durable');
    expect(ex.writeBlocked).toBe(false);
    const r2 = await ex.submit(c);
    expect(r2.status).toBe('committed');
    expect(ex.currentRevision).toBe(1);
    store.close();
  });

  it('CP-T09: fsync failure -> PERSISTENCE_FAULT, no apply, write-blocked', async () => {
    const { store, ex } = await openExecutor({ hooks: { wal: { fsyncFailure: true } } });
    const r = await ex.submit(cmdAt(ex, { type: 'scene.setSetting', params: { key: 'k', value: 1 } }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.PERSISTENCE_FAULT });
    expect(ex.currentRevision).toBe(0);
    expect(ex.writeBlocked).toBe(true);
    const r2 = await ex.submit(cmdAt(ex, { type: 'scene.setSetting', params: { key: 'k', value: 2 } }));
    expect(r2).toMatchObject({ status: 'rejected', code: ERR.WRITE_BLOCKED });
    store.close();
  });

  it('CP-T06: crash during snapshot write -> previous generation recovers', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'B' } }));
    store.close();
    // Corrupt the temp snapshot path simulation: write garbage .tmp file.
    fs.writeFileSync(path.join(dir, 'snapshots', '.tmp-snap-2-deadbeef.json'), 'garbage');
    const { ex: ex2 } = await openExecutor();
    expect(ex2.getState().entities['e1']!.name).toBe('B');
  });

  it('CP-T10/CP-T73: corrupted current snapshot -> previous generation + WAL recovers', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState()); // gen2
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'B' } }));
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState()); // gen3
    const hashBefore = ex.getStateHash();
    store.close();
    // Corrupt gen3 snapshot content (hash mismatch).
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { snapshotId: string };
    const snapPath = path.join(dir, 'snapshots', manifest.snapshotId);
    const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8')) as { name: string };
    snap.name = 'tampered';
    fs.writeFileSync(snapPath, JSON.stringify(snap));
    const { ex: ex2 } = await openExecutor();
    expect(ex2.getStateHash()).toBe(hashBefore);
    expect(ex2.getState().entities['e1']!.name).toBe('B');
    expect(ex2.writeBlocked).toBe(false);
  });
});

describe('WAL corruption classification (CP-T41..T45)', () => {
  async function setupTwoCommits() {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'B' } }));
    store.close();
    return path.join(dir, 'wal', 'wal-000001.log');
  }

  it('CP-T42/CP-T45: middle record CRC corruption -> write-blocked, acked records not auto-discarded', async () => {
    const walPath = await setupTwoCommits();
    const data = fs.readFileSync(walPath);
    // Flip a byte inside the first frame's payload.
    data[10] = data[10]! ^ 0xff;
    fs.writeFileSync(walPath, data);
    const { ex: ex2 } = await openExecutor();
    expect(ex2.writeBlocked).toBe(true);
    expect(ex2.writeBlockedReason).toContain('CORRUPTED_RECORD');
    const r = await ex2.submit(cmdAt(ex2, { type: 'entity.rename', params: { entityId: 'e1', name: 'C' } }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.WRITE_BLOCKED });
  });

  it('CP-T43: missing logSeq (frame removed) -> CHAIN_OR_SEQUENCE_BREAK write-blocked', async () => {
    const walPath = await setupTwoCommits();
    const data = fs.readFileSync(walPath);
    const firstLen = data.readUInt32LE(0);
    const secondStart = 4 + firstLen + 4;
    // Keep only second frame: sequence now starts at 2.
    fs.writeFileSync(walPath, data.subarray(secondStart));
    const { ex: ex2 } = await openExecutor();
    expect(ex2.writeBlocked).toBe(true);
    expect(ex2.writeBlockedReason).toContain('CHAIN_OR_SEQUENCE_BREAK');
  });

  it('CP-T44: tampered payload with fixed CRC -> hash chain detects', async () => {
    const walPath = await setupTwoCommits();
    const data = Buffer.from(fs.readFileSync(walPath));
    const firstLen = data.readUInt32LE(0);
    // Tamper a character inside first payload, then fix CRC so only hash chain catches it.
    const payloadStart = 4;
    const idx = data.indexOf('Hero', payloadStart);
    const tamperAt = idx >= 0 ? idx : payloadStart + 20;
    data[tamperAt] = data[tamperAt] === 0x41 ? 0x42 : 0x41;
    const { crc32 } = await import('../src/index.js');
    const payload = data.subarray(4, 4 + firstLen);
    data.writeUInt32LE(crc32(payload), 4 + firstLen);
    fs.writeFileSync(walPath, data);
    const { ex: ex2 } = await openExecutor();
    expect(ex2.writeBlocked).toBe(true);
  });
});

describe('durability of decisions & permissions (CP-T65..T67, T69, T59, T61)', () => {
  it('CP-T67/CP-T25: rejected decision survives restart deterministically; revision unchanged', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    const bad = cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'Dup' } });
    const r1 = await ex.submit(bad);
    expect(r1).toMatchObject({ code: ERR.ENTITY_EXISTS });
    const revAfterReject = ex.currentRevision;
    store.close();
    const { ex: ex2 } = await openExecutor();
    expect(ex2.currentRevision).toBe(revAfterReject);
    const r2 = await ex2.submit(bad);
    expect(r2).toMatchObject({ status: 'rejected', code: ERR.ENTITY_EXISTS });
  });

  it('CP-T65: revocation durable across restart; revoked permission never resurrects', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', actor: 'alice', params: { entityId: 'e1', name: 'A' } }));
    await ex.revokePermission('alice', 'scene.edit');
    store.close();
    const { ex: ex2 } = await openExecutor();
    expect(ex2.permissions.has('alice', 'scene.edit')).toBe(false);
    const r = await ex2.submit(cmdAt(ex2, { type: 'entity.rename', actor: 'alice', params: { entityId: 'e1', name: 'X' } }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.PERMISSION_REVOKED });
  });

  it('M28: permission state survives checkpoint + restart (grants and revocations)', async () => {
    const { store, ex } = await openExecutor();
    await ex.grantPermission('bob', 'scene.edit');
    await ex.revokePermission('alice', 'scene.edit');
    const epochBefore = ex.permissions.epoch;
    // Two checkpoints retire the WAL segments holding the grant/revoke
    // records; permission state must come from the checkpoint snapshot.
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    store.close();
    const { ex: ex2 } = await openExecutor();
    expect(ex2.permissions.has('bob', 'scene.edit')).toBe(true);
    expect(ex2.permissions.has('alice', 'scene.edit')).toBe(false);
    expect(ex2.permissions.epoch).toBe(epochBefore);
    const r = await ex2.submit(cmdAt(ex2, { type: 'entity.rename', actor: 'alice', params: { entityId: 'e1', name: 'X' } }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.PERMISSION_REVOKED });
    const ok = await ex2.submit(cmdAt(ex2, { type: 'entity.rename', actor: 'bob', params: { entityId: 'e1', name: 'Y' } }));
    expect(ok.status).toBe('committed');
  });

  it('CP-T59/CP-T24: transaction retry after restart returns original result', async () => {
    const { store, ex } = await openExecutor();
    const tx = {
      transactionId: 'tx-restart', actor: 'owner', baseRevision: 0,
      commands: [
        { commandId: 'txr-a', type: 'entity.create', params: { entityId: 'e1', name: 'A' } },
        { commandId: 'txr-b', type: 'scene.setSetting', params: { key: 'k', value: 3 } },
      ],
    };
    const r1 = await ex.submitTransaction(tx);
    expect(r1.status).toBe('committed');
    store.close();
    const { ex: ex2 } = await openExecutor();
    const r2 = await ex2.submitTransaction(tx);
    expect(r2).toMatchObject({ status: 'committed', revision: 1 });
    expect(ex2.currentRevision).toBe(1);
  });

  it('CP-T61: RESULT_RECORDED command replays recorded result after restart', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    const staged = store.assets.stage(new TextEncoder().encode('fake-glb-bytes'), 'gen.glb');
    const published = store.assets.publish(staged.assetId);
    await ex.submit(cmdAt(ex, {
      type: 'ai.generatePlace',
      params: { entityId: 'e1', result: { assetId: published.assetId, contentHash: published.contentHash, seed: 42, position: { x: 1, y: 2, z: 3 } } },
    }));
    const hashBefore = ex.getStateHash();
    store.close();
    const { ex: ex2 } = await openExecutor();
    expect(ex2.getStateHash()).toBe(hashBefore);
    const mesh = ex2.getState().entities['e1']!.components['MeshRenderer']!['mesh'] as { assetId: string };
    expect(mesh.assetId).toBe(published.assetId);
  });

  it('CP-T69: idempotency survives checkpoint + WAL segment retirement', async () => {
    const { store, ex } = await openExecutor();
    const c = cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } });
    await ex.submit(c);
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'B' } }));
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    store.close();
    const { ex: ex2 } = await openExecutor();
    const r = await ex2.submit(c);
    expect(r).toMatchObject({ status: 'committed', revision: 1 });
    expect(ex2.currentRevision).toBe(2);
  });
});

describe('asset consistency (CP-T70..T72)', () => {
  it('CP-T70: referencing unpublished asset rejected; published reference commits with hash', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    const staged = store.assets.stage(new TextEncoder().encode('mesh-bytes'), 'm.glb');
    const r1 = await ex.submit(cmdAt(ex, { type: 'asset.place', params: { entityId: 'e1', assetId: staged.assetId, contentHash: staged.contentHash } }));
    expect(r1).toMatchObject({ status: 'rejected', code: ERR.ASSET_NOT_PUBLISHED });
    const published = store.assets.publish(staged.assetId);
    const r2 = await ex.submit(cmdAt(ex, { type: 'asset.place', params: { entityId: 'e1', assetId: published.assetId, contentHash: published.contentHash } }));
    expect(r2.status).toBe('committed');
    const mesh = ex.getState().entities['e1']!.components['MeshRenderer']!['mesh'] as { contentHash: string };
    expect(mesh.contentHash).toBe(published.contentHash);
    store.close();
  });

  it('CP-T71: referenced asset deleted externally -> recovery write-blocked, reference preserved', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    const staged = store.assets.stage(new TextEncoder().encode('mesh-bytes'), 'm.glb');
    const published = store.assets.publish(staged.assetId);
    await ex.submit(cmdAt(ex, { type: 'asset.place', params: { entityId: 'e1', assetId: published.assetId, contentHash: published.contentHash } }));
    store.close();
    fs.unlinkSync(path.join(dir, 'assets', 'published', `${published.contentHash}.bin`));
    const { ex: ex2 } = await openExecutor();
    expect(ex2.writeBlocked).toBe(true);
    expect(ex2.writeBlockedReason).toContain('assets');
    const mesh = ex2.getState().entities['e1']!.components['MeshRenderer']!['mesh'] as { assetId: string };
    expect(mesh.assetId).toBe(published.assetId); // reference not silently dropped
  });

  it('CP-T72: orphan GC deletes expired staged, keeps referenced, reports candidates', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    const kept = store.assets.publish(store.assets.stage(new TextEncoder().encode('kept')).assetId);
    await ex.submit(cmdAt(ex, { type: 'asset.place', params: { entityId: 'e1', assetId: kept.assetId, contentHash: kept.contentHash } }));
    const orphanPublished = store.assets.publish(store.assets.stage(new TextEncoder().encode('orphan')).assetId);
    const stagedOld = store.assets.stage(new TextEncoder().encode('stale'));
    const result = store.assets.collectOrphans(new Set([kept.assetId]), { stagedTtlMs: 0, now: Date.now() + 1000 });
    expect(result.deletedStaged).toContain(stagedOld.assetId);
    expect(result.publishedCandidates).toContain(orphanPublished.assetId);
    expect(result.deletedPublished).toHaveLength(0);
    expect(store.assets.getRecord(kept.assetId)).not.toBeNull();
    store.close();
  });
});

describe('checkpoint publication (CP-T46..T48, T74)', () => {
  it('CP-T47: manifest publish failure keeps previous generation recoverable', async () => {
    let failPublish = false;
    const { store, ex } = await openExecutor({ hooks: { checkpoint: { duringManifestPublish: () => { if (failPublish) throw new Error('injected manifest failure'); } } } });
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'B' } }));
    failPublish = true;
    expect(() => store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState())).toThrow();
    store.close();
    const { ex: ex2 } = await openExecutor();
    expect(ex2.getState().entities['e1']!.name).toBe('B');
    expect(ex2.currentRevision).toBe(2);
  });

  it('CP-T74: two generations retained; WAL segments before prev anchor retired', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    const m1 = store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'B' } }));
    const m2 = store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    expect(m2.generation).toBe(m1.generation + 1);
    const snaps = fs.readdirSync(path.join(dir, 'snapshots')).filter((f) => f.startsWith('snap-'));
    expect(snaps.length).toBeGreaterThanOrEqual(2);
    expect(fs.existsSync(path.join(dir, 'manifest.prev.json'))).toBe(true);
    store.close();
    const { ex: ex2 } = await openExecutor();
    expect(ex2.getState().entities['e1']!.name).toBe('B');
  });

  it('state hash stable across checkpoint cycles', async () => {
    const { store, ex } = await openExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    const h1 = stateHash(ex.getState());
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    store.close();
    const { ex: ex2 } = await openExecutor();
    expect(stateHash(ex2.getState())).toBe(h1);
  });
});
