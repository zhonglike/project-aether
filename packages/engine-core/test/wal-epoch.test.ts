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

describe('WAL excision defense (review #4 R3)', () => {
  it('EP-T08: stale frame bypassed by successor frame is excised; successor survives recovery', async () => {
    const { store, ex } = await openStore(2);
    const r = await ex.submit({ commandId: 'ep8-c1', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 1 } });
    expect(r.status).toBe('committed');
    const pos = store.walPosition();
    store.close();
    // Zombie (epoch 1) appends a chain-valid frame after the prefix.
    const zombie = new WalWriter(walDir(), { segmentId: pos.segmentId, offset: pos.offset, lastLogSeq: pos.logSeq, lastHash: pos.lastHash, epoch: 1 });
    zombie.append(decision('ep8-zombie'));
    zombie.close();
    // Successor (epoch 2) had recovered the prefix only: its frame
    // chains onto the prefix, physically after the zombie frame.
    // (Crafted via raw append: a cooperating successor writer would
    // refuse on the fstat check and respawn — excision is the recovery
    // defense for interleavings that already landed.)
    const succRecord = decision('ep8-succ');
    const succHash = computeRecordHash(pos.lastHash, pos.logSeq + 1, succRecord, 2);
    fs.appendFileSync(path.join(walDir(), segmentName(1)),
      encodeFrame({ logSeq: pos.logSeq + 1, prevHash: pos.lastHash, recordHash: succHash, epoch: 2, record: succRecord }));
    // Scan: zombie excised, successor accepted, no corruption.
    const scan = scanWal(walDir(), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    expect(scan.excisions?.length).toBe(1);
    expect(scan.excisions?.[0]?.class).toBe('STALE_EPOCH_EXCISED');
    expect(scan.excisions?.[0]?.epoch).toBe(1);
    expect(scan.frames.map((f) => f.record.commandId)).toEqual(['ep8-c1', 'ep8-succ']);
    // Store recovery physically excises and stays writable.
    const store3 = new SceneStore(dir, { authorityEpoch: 3 });
    const load = await store3.load();
    expect(load?.excisedStaleFrames).toBe(1);
    const ex3 = new CommandExecutor({
      initialScene: emptyScene('scene-epoch', 'Epoch Test'), registry: builtinRegistry(), persistence: store3,
      assets: store3.assets, initialGrants: { owner: ['scene.edit'] },
    });
    await ex3.recover();
    expect(ex3.writeBlocked).toBe(false);
    expect(ex3.currentRevision).toBe(1);
    const rescan = scanWal(walDir(), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(rescan.corruption).toBeUndefined();
    expect(rescan.excisions).toBeUndefined();
    expect(rescan.frames.map((f) => f.record.commandId)).toEqual(['ep8-c1', 'ep8-succ']);
    const r2 = await ex3.submit({ commandId: 'ep8-c2', actor: 'owner', baseRevision: 1, type: 'scene.setSetting', params: { key: 'k', value: 2 } });
    expect(r2.status).toBe('committed');
    store3.close();
  });

  it('EP-T09: stale frame built upon by successor is accepted as history', async () => {
    const { store, ex } = await openStore(2);
    await ex.submit({ commandId: 'ep9-c1', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 1 } });
    const pos = store.walPosition();
    store.close();
    // Zombie epoch-1 frame chained on the prefix.
    const zombie = new WalWriter(walDir(), { segmentId: pos.segmentId, offset: pos.offset, lastLogSeq: pos.logSeq, lastHash: pos.lastHash, epoch: 1 });
    const zf = zombie.append(decision('ep9-zombie'));
    const zoff = zombie.offset;
    zombie.close();
    // Successor epoch-2 recovered INCLUDING the zombie frame and built on it.
    const succ = new WalWriter(walDir(), { segmentId: pos.segmentId, offset: zoff, lastLogSeq: zf.logSeq, lastHash: zf.recordHash, epoch: 2 });
    succ.append(decision('ep9-succ'));
    succ.close();
    const scan = scanWal(walDir(), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    expect(scan.excisions).toBeUndefined();
    expect(scan.acceptedStaleHistory?.length).toBe(1);
    expect(scan.acceptedStaleHistory?.[0]?.epoch).toBe(1);
    expect(scan.frames.map((f) => f.record.commandId)).toEqual(['ep9-c1', 'ep9-zombie', 'ep9-succ']);
    const { store: store3, ex: ex3 } = await openStore(3);
    expect(ex3.writeBlocked).toBe(false);
    expect(ex3.currentRevision).toBe(1);
    const r = await ex3.submit({ commandId: 'ep9-c2', actor: 'owner', baseRevision: 1, type: 'scene.setSetting', params: { key: 'k', value: 2 } });
    expect(r.status).toBe('committed');
    expect(ex3.currentRevision).toBe(2);
    store3.close();
  });

  it('EP-T10: excision preserves hash chain, revision and stateHash of the successor commit', async () => {
    // Main WAL: epoch-2 commit c1 (k=1, rev1).
    const { store, ex } = await openStore(2);
    await ex.submit({ commandId: 'ep10-c1', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 1 } });
    const pos = store.walPosition();
    store.close();
    // Zombie commit record (k=99, rev2) produced by an epoch-1 executor
    // on identical state, re-chained onto the main prefix as epoch 1.
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-epoch-b-'));
    try {
      const storeB = new SceneStore(dirB, { authorityEpoch: 1 });
      const sceneB = emptyScene('scene-epoch', 'Epoch Test');
      storeB.create(sceneB);
      const exB = new CommandExecutor({
        initialScene: sceneB, registry: builtinRegistry(), persistence: storeB,
        assets: storeB.assets, initialGrants: { owner: ['scene.edit'] },
      });
      await exB.recover();
      await exB.submit({ commandId: 'ep10-c1', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 1 } });
      await exB.submit({ commandId: 'ep10-zombie', actor: 'owner', baseRevision: 1, type: 'scene.setSetting', params: { key: 'k', value: 99 } });
      const scanB = scanWal(path.join(dirB, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
      const zombieRecord = scanB.frames[1]!.record;
      storeB.close();
      const zHash = computeRecordHash(pos.lastHash, 2, zombieRecord, 1);
      fs.appendFileSync(path.join(walDir(), segmentName(1)),
        encodeFrame({ logSeq: 2, prevHash: pos.lastHash, recordHash: zHash, epoch: 1, record: zombieRecord }));
      // Successor commit (k=2, rev2) chained on the prefix, epoch 2,
      // physically after the zombie frame.
      const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-epoch-c-'));
      try {
        const storeC = new SceneStore(dirC, { authorityEpoch: 2 });
        const sceneC = emptyScene('scene-epoch', 'Epoch Test');
        storeC.create(sceneC);
        const exC = new CommandExecutor({
          initialScene: sceneC, registry: builtinRegistry(), persistence: storeC,
          assets: storeC.assets, initialGrants: { owner: ['scene.edit'] },
        });
        await exC.recover();
        await exC.submit({ commandId: 'ep10-c1', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 1 } });
        await exC.submit({ commandId: 'ep10-c2', actor: 'owner', baseRevision: 1, type: 'scene.setSetting', params: { key: 'k', value: 2 } });
        const succHash = exC.getStateHash();
        storeC.close();
        const dataC = fs.readFileSync(path.join(dirC, 'wal', segmentName(1)));
        const firstLen = 4 + dataC.readUInt32LE(0) + 4;
        fs.appendFileSync(path.join(walDir(), segmentName(1)), dataC.subarray(firstLen));
        // Recovery: zombie excised; successor commit is history.
        const store3 = new SceneStore(dir, { authorityEpoch: 3 });
        const load = await store3.load();
        expect(load?.excisedStaleFrames).toBe(1);
        expect(load?.revision).toBe(2);
        const ex3 = new CommandExecutor({
          initialScene: emptyScene('scene-epoch', 'Epoch Test'), registry: builtinRegistry(), persistence: store3,
          assets: store3.assets, initialGrants: { owner: ['scene.edit'] },
        });
        await ex3.recover();
        expect(ex3.writeBlocked).toBe(false);
        expect(ex3.currentRevision).toBe(2);
        expect(ex3.getState().settings['k']).toBe(2); // successor wins; zombie k=99 never applied
        expect(ex3.getStateHash()).toBe(succHash);
        const rescan = scanWal(walDir(), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
        expect(rescan.corruption).toBeUndefined();
        expect(rescan.frames.map((f) => f.epoch)).toEqual([2, 2]);
        expect(rescan.frames.map((f) => f.record.commandId)).toEqual(['ep10-c1', 'ep10-c2']);
        const r3 = await ex3.submit({ commandId: 'ep10-c3', actor: 'owner', baseRevision: 2, type: 'scene.setSetting', params: { key: 'k', value: 3 } });
        expect(r3.status).toBe('committed');
        expect(ex3.currentRevision).toBe(3);
        store3.close();
      } finally {
        fs.rmSync(dirC, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('EP-T11 (review #5 floor fix): chain-valid frames below the manifest floor are history, never truncated', async () => {
    const { store, ex } = await openStore(1);
    await ex.submit({ commandId: 'ep11-c1', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 1 } });
    const pos = store.walPosition();
    store.close();
    // Successor epoch-2 frame built on the epoch-1 prefix.
    const succ = new WalWriter(walDir(), { segmentId: pos.segmentId, offset: pos.offset, lastLogSeq: pos.logSeq, lastHash: pos.lastHash, epoch: 2 });
    succ.append(decision('ep11-succ'));
    succ.close();
    // Scan as a checkpoint with floor=2 would (anchor before both
    // frames): the ACKed epoch-1 frame must survive as history.
    const scan = scanWal(walDir(), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 2 });
    expect(scan.corruption).toBeUndefined();
    expect(scan.frames.map((f) => f.record.commandId)).toEqual(['ep11-c1', 'ep11-succ']);
    expect(scan.acceptedStaleHistory?.length).toBe(1);
    expect(scan.acceptedStaleHistory?.[0]?.epoch).toBe(1);
    // Full recovery keeps both; revision/state intact; writable.
    const { store: store2, ex: ex2 } = await openStore(3);
    expect(ex2.writeBlocked).toBe(false);
    expect(ex2.currentRevision).toBe(1);
    expect(ex2.getState().settings['k']).toBe(1);
    const r = await ex2.submit({ commandId: 'ep11-c2', actor: 'owner', baseRevision: 1, type: 'scene.setSetting', params: { key: 'k', value: 2 } });
    expect(r.status).toBe('committed');
    store2.close();
  });

  it('EP-T12 (review #5): successor bypass at floor 0 excises the superseded frame, successor survives', async () => {
    const { store, ex } = await openStore(2);
    await ex.submit({ commandId: 'ep12-c1', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 1 } });
    const pos = store.walPosition();
    store.close();
    // Superseded epoch-1 frame chained on the prefix (not yet stale at
    // floor 0: running maximum is 2 only after c1... craft the floor-0
    // shape: zombie frame first at seq 2 with epoch 1, successor epoch 2
    // re-chains onto the prefix). c1 is epoch 2, so use a fresh WAL:
    // rebuild with epoch-1 c1 to get the true floor-0 interleaving.
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-epoch12-'));
    try {
      const storeB = new SceneStore(dirB, { authorityEpoch: 1 });
      const sceneB = emptyScene('scene-epoch', 'Epoch Test');
      storeB.create(sceneB);
      const exB = new CommandExecutor({
        initialScene: sceneB, registry: builtinRegistry(), persistence: storeB,
        assets: storeB.assets, initialGrants: { owner: ['scene.edit'] },
      });
      await exB.recover();
      await exB.submit({ commandId: 'ep12-c1', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 1 } });
      const posB = storeB.walPosition();
      storeB.close();
      // Zombie epoch-1 frame chained on the prefix (chain-valid).
      const zombie = new WalWriter(path.join(dirB, 'wal'), { segmentId: posB.segmentId, offset: posB.offset, lastLogSeq: posB.logSeq, lastHash: posB.lastHash, epoch: 1 });
      zombie.append(decision('ep12-zombie'));
      zombie.close();
      // Successor epoch-2 frame re-chains onto the prefix (bypass).
      const succRecord = decision('ep12-succ');
      const succHash = computeRecordHash(posB.lastHash, posB.logSeq + 1, succRecord, 2);
      fs.appendFileSync(path.join(dirB, 'wal', segmentName(1)),
        encodeFrame({ logSeq: posB.logSeq + 1, prevHash: posB.lastHash, recordHash: succHash, epoch: 2, record: succRecord }));
      const scan = scanWal(path.join(dirB, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
      expect(scan.corruption).toBeUndefined();
      expect(scan.excisions?.length).toBe(1);
      expect(scan.excisions?.[0]?.epoch).toBe(1);
      expect(scan.frames.map((f) => f.record.commandId)).toEqual(['ep12-c1', 'ep12-succ']);
      // Recovery physically excises; successor commit survives; writable.
      const store3 = new SceneStore(dirB, { authorityEpoch: 3 });
      const load = await store3.load();
      expect(load?.excisedStaleFrames).toBe(1);
      const ex3 = new CommandExecutor({
        initialScene: sceneB, registry: builtinRegistry(), persistence: store3,
        assets: store3.assets, initialGrants: { owner: ['scene.edit'] },
      });
      await ex3.recover();
      expect(ex3.writeBlocked).toBe(false);
      expect(ex3.currentRevision).toBe(1);
      const rescan = scanWal(path.join(dirB, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
      expect(rescan.corruption).toBeUndefined();
      expect(rescan.frames.map((f) => f.record.commandId)).toEqual(['ep12-c1', 'ep12-succ']);
      store3.close();
    } finally {
      fs.rmSync(dirB, { recursive: true, force: true });
    }
    void pos;
  });
});
