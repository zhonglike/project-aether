// P2-R1/R3: WAL epoch fencing + fence #3 linearization tests.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  builtinRegistry, emptyScene, CommandExecutor, ERR, AetherError,
  MemoryPersistence, type CommandEnvelope, type DecisionRecord,
} from '../src/index.js';
import { SceneStore, WalWriter, scanWal, encodeFrame, computeRecordHash, GENESIS_HASH, segmentName } from '../src/node.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-epoch-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function decision(commandId: string): DecisionRecord {
  return {
    kind: 'decision', commandId, actor: 'owner', type: 'scene.setSetting',
    fingerprint: `fp-${commandId}`, status: 'rejected', code: 'VALIDATION_ERROR',
    message: 'crafted', baseRevision: 0, permissionEpoch: 0,
  };
}

async function openStore(epoch: number, fenceCheck?: () => void) {
  const store = new SceneStore(dir, { authorityEpoch: epoch, ...(fenceCheck ? { fenceCheck } : {}) });
  const scene = emptyScene('scene-epoch', 'Epoch Test');
  if (!store.exists()) store.create(scene);
  const ex = new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence: store,
    assets: store.assets, initialGrants: { owner: ['scene.edit'] },
  });
  await ex.recover();
  return { store, ex };
}

function walDir(): string { return path.join(dir, 'wal'); }

describe('WAL epoch fencing (P2-R3)', () => {
  it('EP-T01: superseded-epoch frame at tail is truncated; prefix kept and writable', async () => {
    const { store, ex } = await openStore(2);
    const r = await ex.submit({ commandId: 'ep1-c1', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 1 } });
    expect(r.status).toBe('committed');
    const pos = store.walPosition();
    store.close();
    // A stale writer (epoch 1 < 2) appends a chain-valid frame.
    const stale = new WalWriter(walDir(), { segmentId: pos.segmentId, offset: pos.offset, lastLogSeq: pos.logSeq, lastHash: pos.lastHash, epoch: 1 });
    stale.append(decision('stale-1'));
    stale.close();
    const { store: store2, ex: ex2 } = await openStore(3);
    expect(ex2.writeBlocked).toBe(false);
    expect(ex2.currentRevision).toBe(1);
    expect(ex2.getState().settings['k']).toBe(1);
    // Stale frame physically truncated: rescan is clean, 1 frame.
    const scan = scanWal(walDir(), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    expect(scan.frames.length).toBe(1);
    // Writable after truncation.
    const r2 = await ex2.submit({ commandId: 'ep1-c2', actor: 'owner', baseRevision: 1, type: 'scene.setSetting', params: { key: 'k', value: 2 } });
    expect(r2.status).toBe('committed');
    store2.close();
  });

  it('EP-T02: legacy epoch-less prefix is accepted before epoch frames', async () => {
    const { store } = await openStore(0);
    store.close();
    // Craft a legacy frame (no epoch field, legacy hash formula).
    const rec = decision('legacy-1');
    const hash = computeRecordHash(GENESIS_HASH, 1, rec);
    const legacyBytes = encodeFrame({ logSeq: 1, prevHash: GENESIS_HASH, recordHash: hash, record: rec });
    fs.appendFileSync(path.join(walDir(), segmentName(1)), legacyBytes);
    // Then an epoch-bearing frame from a current writer.
    const w = new WalWriter(walDir(), { segmentId: 1, offset: legacyBytes.length, lastLogSeq: 1, lastHash: hash, epoch: 5 });
    w.append(decision('epoch-1'));
    w.close();
    const { store: store2, ex } = await openStore(6);
    expect(ex.writeBlocked).toBe(false);
    const scan = scanWal(walDir(), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    expect(scan.frames.length).toBe(2);
    expect(scan.frames[0]!.epoch).toBeUndefined();
    expect(scan.frames[1]!.epoch).toBe(5);
    store2.close();
  });

  it('EP-T03: legacy frame after epoch frames is a stale tail', async () => {
    const { store } = await openStore(0);
    store.close();
    const w = new WalWriter(walDir(), { segmentId: 1, offset: 0, lastLogSeq: 0, lastHash: GENESIS_HASH, epoch: 5 });
    const f1 = w.append(decision('epoch-1'));
    const off = w.offset;
    w.close();
    const rec = decision('legacy-late');
    const hash = computeRecordHash(f1.recordHash, 2, rec);
    fs.appendFileSync(path.join(walDir(), segmentName(1)), encodeFrame({ logSeq: 2, prevHash: f1.recordHash, recordHash: hash, record: rec }));
    void off;
    const scan = scanWal(walDir(), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption?.class).toBe('STALE_EPOCH_TAIL');
    expect(scan.frames.length).toBe(1);
  });

  it('EP-T04: hash-invalid regressed frame stays CORRUPTED_RECORD (never silently truncated)', async () => {
    const { store } = await openStore(0);
    store.close();
    const w = new WalWriter(walDir(), { segmentId: 1, offset: 0, lastLogSeq: 0, lastHash: GENESIS_HASH, epoch: 5 });
    const f1 = w.append(decision('epoch-1'));
    w.close();
    // Epoch-regressed AND hash-invalid: must classify as corruption.
    const bad = encodeFrame({ logSeq: 2, prevHash: f1.recordHash, recordHash: 'f'.repeat(64), epoch: 1, record: decision('bad-1') });
    fs.appendFileSync(path.join(walDir(), segmentName(1)), bad);
    const scan = scanWal(walDir(), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption?.class).toBe('CORRUPTED_RECORD');
    expect(scan.frames.length).toBe(1);
  });

  it('EP-T05: chain break with non-regressed epoch stays CHAIN_OR_SEQUENCE_BREAK', async () => {
    const { store } = await openStore(0);
    store.close();
    const w = new WalWriter(walDir(), { segmentId: 1, offset: 0, lastLogSeq: 0, lastHash: GENESIS_HASH, epoch: 5 });
    w.append(decision('epoch-1'));
    w.close();
    const rec = decision('epoch-2');
    const hash = computeRecordHash('a'.repeat(64), 2, rec, 5);
    fs.appendFileSync(path.join(walDir(), segmentName(1)), encodeFrame({ logSeq: 2, prevHash: 'a'.repeat(64), recordHash: hash, epoch: 5, record: rec }));
    const scan = scanWal(walDir(), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption?.class).toBe('CHAIN_OR_SEQUENCE_BREAK');
    expect(scan.frames.length).toBe(1);
  });
});

describe('fence #2 / #3 linearization (P2-R1)', () => {
  it('EP-T06: fence #2 failure retains the durable frame (no rollback); recovery commits exactly once', async () => {
    let fenceCalls = 0;
    const fenceCheck = () => {
      fenceCalls += 1;
      if (fenceCalls === 2) throw new AetherError(ERR.LOCK_LOST, 'injected fence #2 failure');
    };
    const { store, ex } = await openStore(1, fenceCheck);
    const cmd: CommandEnvelope = { commandId: 'ep6-c1', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 7 } };
    const r = await ex.submit(cmd);
    expect(r.status).toBe('rejected');
    expect((r as { code: string }).code).toBe(ERR.WAL_EXTERNAL_CHANGE);
    store.close();
    // Recovery: frame retained, terminal rebuilt, retry returns committed.
    const { store: store2, ex: ex2 } = await openStore(2);
    expect(ex2.currentRevision).toBe(1);
    expect(ex2.getState().settings['k']).toBe(7);
    const retry = await ex2.submit(cmd);
    expect(retry.status).toBe('committed');
    expect(ex2.currentRevision).toBe(1); // exactly once
    const scan = scanWal(walDir(), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.frames.filter((f) => f.record.kind === 'commit').length).toBe(1);
    store2.close();
  });

  it('EP-T07: fence #3 failure records no terminal and ACKs nothing; recovered retry commits exactly once', async () => {
    const scene = emptyScene('scene-f3', 'F3 Test');
    const persistence = new MemoryPersistence(scene);
    let fenceArmed = true;
    const fenceCheck = () => { if (fenceArmed) throw new AetherError(ERR.LOCK_LOST, 'injected fence #3 failure'); };
    const ex = new CommandExecutor({
      initialScene: scene, registry: builtinRegistry(), persistence,
      initialGrants: { owner: ['scene.edit'] }, fenceCheck,
    });
    const cmd: CommandEnvelope = { commandId: 'ep7-c1', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 3 } };
    const r = await ex.submit(cmd);
    expect(r.status).toBe('rejected');
    expect((r as { code: string }).code).toBe(ERR.LOCK_LOST);
    expect(ex.writeBlocked).toBe(true);
    // No terminal recorded: a retry on the zombie hits write-blocked,
    // not a committed terminal.
    const zombieRetry = await ex.submit(cmd);
    expect(zombieRetry.status).toBe('rejected');
    expect((zombieRetry as { code: string }).code).toBe(ERR.WRITE_BLOCKED);
    // Frame is durable in persistence.
    expect(persistence.records.filter((x) => x.kind === 'commit').length).toBe(1);
    // Successor recovers: terminal rebuilt, retry committed exactly once.
    fenceArmed = false;
    const ex2 = new CommandExecutor({
      initialScene: scene, registry: builtinRegistry(), persistence,
      initialGrants: { owner: ['scene.edit'] }, fenceCheck,
    });
    await ex2.recover();
    expect(ex2.currentRevision).toBe(1);
    const retry = await ex2.submit(cmd);
    expect(retry.status).toBe('committed');
    expect(ex2.currentRevision).toBe(1);
    expect(persistence.records.filter((x) => x.kind === 'commit').length).toBe(1);
    expect(ex2.getState().settings['k']).toBe(3);
  });
});
