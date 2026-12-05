// WAL critical-section lock tests (P2 review #4 R3).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AetherError, ERR, type DecisionRecord } from '../src/index.js';
import { WalLock, WalWriter, scanWal, GENESIS_HASH, segmentName, walLockMechanismPlan } from '../src/node.js';

let dir: string;
let walDir: string;
const locks: WalLock[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-wallock-'));
  walDir = path.join(dir, 'wal');
  fs.mkdirSync(walDir, { recursive: true });
});

afterEach(() => {
  for (const l of locks.splice(0)) l.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function makeLock(): WalLock {
  const l = WalLock.create(walDir);
  locks.push(l);
  return l;
}

function decision(commandId: string): DecisionRecord {
  return {
    kind: 'decision', commandId, actor: 'owner', type: 'scene.setSetting',
    fingerprint: `fp-${commandId}`, status: 'rejected', code: 'VALIDATION_ERROR',
    message: 'crafted', baseRevision: 0, permissionEpoch: 0,
  };
}

describe('WalLock critical section (review #4 R3)', () => {
  it('WL-T01: two lock instances mutually exclude; second acquires after release', () => {
    const a = makeLock();
    expect(['python-fcntl', 'flock-cli']).toContain(a.mechanism);
    a.acquire();
    expect(a.isHeld).toBe(true);
    const b = makeLock();
    // Bounded wait: b must fail with LOCK_LOST while a holds the section.
    expect(() => b.acquire(400)).toThrowError(AetherError);
    try {
      b.acquire(400);
    } catch (e) {
      expect((e as AetherError).code).toBe(ERR.LOCK_LOST);
    }
    a.release();
    expect(a.isHeld).toBe(false);
    const c = makeLock();
    c.acquire(3000);
    expect(c.isHeld).toBe(true);
    c.release();
  });

  it('WL-T02: helper death poisons the lock; acquire refuses (never writes unlocked)', () => {
    const a = makeLock();
    if (a.mechanism !== 'python-fcntl' || !a.helperPid) {
      // flock-cli has no resident helper; the python path is the Linux
      // production mechanism and is what this test targets.
      expect(a.mechanism).not.toBe('none-degraded');
      return;
    }
    a.acquire();
    a.release();
    process.kill(a.helperPid, 'SIGKILL');
    expect(() => a.acquire(3000)).toThrowError(AetherError);
    expect(a.isDead).toBe(true);
  });

  it('WL-T03: epoch-check failure inside the section writes zero bytes and releases the lock', () => {
    const lock = makeLock();
    let epochValid = false;
    const writer = new WalWriter(
      walDir,
      { segmentId: 1, offset: 0, lastLogSeq: 0, lastHash: GENESIS_HASH, epoch: 1 },
      {},
      undefined,
      {
        lock,
        epochCheck: () => {
          if (!epochValid) throw new AetherError(ERR.LOCK_LOST, 'epoch superseded (test)');
        },
      },
    );
    const segPath = path.join(walDir, segmentName(1));
    const sizeBefore = fs.statSync(segPath).size;
    expect(() => writer.append(decision('wl3-blocked'))).toThrowError(AetherError);
    // Zero bytes appended; no frame in the WAL.
    expect(fs.statSync(segPath).size).toBe(sizeBefore);
    const scan = scanWal(walDir, { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.frames.length).toBe(0);
    // Lock was released despite the throw: a valid append now succeeds.
    expect(lock.isHeld).toBe(false);
    epochValid = true;
    const frame = writer.append(decision('wl3-ok'));
    expect(frame.logSeq).toBe(1);
    expect(fs.statSync(segPath).size).toBeGreaterThan(sizeBefore);
    writer.close();
  });

  it('WL-T04 (review #5): holder-side epoch check rejects stale epoch with zero bytes', () => {
    const epochFile = path.join(dir, 'authority.epoch');
    fs.writeFileSync(epochFile, '2');
    const lock = WalLock.create(walDir, { epochFile });
    locks.push(lock);
    expect(lock.mechanism).toBe('python-fcntl');
    const writer = new WalWriter(
      walDir,
      { segmentId: 1, offset: 0, lastLogSeq: 0, lastHash: GENESIS_HASH, epoch: 1 },
      {},
      undefined,
      { lock },
    );
    const segPath = path.join(walDir, segmentName(1));
    const sizeBefore = fs.statSync(segPath).size;
    // Writer epoch 1, epoch file says 2: the HOLDER refuses the append.
    let code = '';
    try { writer.append(decision('wl4-stale')); } catch (e) { code = (e as AetherError).code; }
    expect(code).toBe(ERR.LOCK_LOST);
    expect(fs.statSync(segPath).size).toBe(sizeBefore); // zero bytes
    expect(lock.isHeld).toBe(false); // section released despite refusal
    // Matching epoch appends fine through the holder.
    fs.writeFileSync(epochFile, '1');
    const frame = writer.append(decision('wl4-ok'));
    expect(frame.logSeq).toBe(1);
    expect(fs.statSync(segPath).size).toBeGreaterThan(sizeBefore);
    writer.close();
  });

  it('WL-T05 (review #5): helper death mid-append -> LOCK_LOST, partial frame truncatable, no ACK path', () => {
    process.env['AETHER_TEST_HELPER_DIE_MID_APPEND'] = '1';
    try {
      const lock = makeLock();
      expect(lock.mechanism).toBe('python-fcntl');
      const writer = new WalWriter(
        walDir,
        { segmentId: 1, offset: 0, lastLogSeq: 0, lastHash: GENESIS_HASH, epoch: 1 },
        {},
        undefined,
        { lock },
      );
      const segPath = path.join(walDir, segmentName(1));
      let code = '';
      try { writer.append(decision('wl5-doomed')); } catch (e) { code = (e as AetherError).code; }
      expect(code).toBe(ERR.LOCK_LOST);
      expect(lock.isDead).toBe(true);
      // At most a partial frame landed; recovery classifies it as a
      // truncatable incomplete tail, never a valid frame.
      const partialSize = fs.statSync(segPath).size;
      expect(partialSize).toBeGreaterThan(0);
      const scan = scanWal(walDir, { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
      expect(scan.frames.length).toBe(0);
      expect(scan.corruption?.class).toBe('INCOMPLETE_TAIL');
      writer.close();
    } finally {
      delete process.env['AETHER_TEST_HELPER_DIE_MID_APPEND'];
    }
  });

  it('WL-T06 (review #5): truncate/rewrite/fsync/unlink execute in the holder', () => {
    const lock = makeLock();
    const writer = new WalWriter(
      walDir,
      { segmentId: 1, offset: 0, lastLogSeq: 0, lastHash: GENESIS_HASH, epoch: 1 },
      {},
      undefined,
      { lock },
    );
    writer.append(decision('wl6-a'));
    const sizeAfterA = writer.offset;
    writer.append(decision('wl6-b'));
    writer.close();
    const segPath = path.join(walDir, segmentName(1));
    lock.acquire();
    // Rewrite: drop frame b's bytes (excision-style), rescan sees only a.
    const data = fs.readFileSync(segPath);
    lock.rewriteSegment(segPath, data.subarray(0, sizeAfterA));
    lock.fsyncSegment(segPath);
    let scan = scanWal(walDir, { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    expect(scan.frames.map((f) => f.record.commandId)).toEqual(['wl6-a']);
    // Truncate to zero, then unlink a scratch segment.
    lock.truncateSegment(segPath, 0);
    expect(fs.statSync(segPath).size).toBe(0);
    const scratch = path.join(walDir, segmentName(7));
    fs.writeFileSync(scratch, 'x');
    lock.unlinkSegment(scratch);
    expect(fs.existsSync(scratch)).toBe(false);
    lock.release();
    scan = scanWal(walDir, { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.frames.length).toBe(0);
  });

  it('WL-T07 (review #5): flock-cli holder writes with epoch check and mutual exclusion', () => {
    process.env['AETHER_TEST_WAL_LOCK_MECHANISM'] = 'flock-cli';
    try {
      const epochFile = path.join(dir, 'authority.epoch');
      fs.writeFileSync(epochFile, '3');
      const lock = WalLock.create(walDir, { epochFile });
      locks.push(lock);
      expect(lock.mechanism).toBe('flock-cli');
      const writer = new WalWriter(
        walDir,
        { segmentId: 1, offset: 0, lastLogSeq: 0, lastHash: GENESIS_HASH, epoch: 3 },
        {},
        undefined,
        { lock },
      );
      const frame = writer.append(decision('wl7-ok'));
      expect(frame.logSeq).toBe(1);
      // Stale epoch: holder shell refuses, zero bytes.
      fs.writeFileSync(epochFile, '4');
      const segPath = path.join(walDir, segmentName(1));
      const sizeBefore = fs.statSync(segPath).size;
      let code = '';
      try { writer.append(decision('wl7-stale')); } catch (e) { code = (e as AetherError).code; }
      expect(code).toBe(ERR.LOCK_LOST);
      expect(fs.statSync(segPath).size).toBe(sizeBefore);
      writer.close();
      // Mutual exclusion across holder shells.
      lock.acquire();
      const other = WalLock.create(walDir, { epochFile });
      locks.push(other);
      expect(() => other.acquire(500)).toThrowError(AetherError);
      lock.release();
    } finally {
      delete process.env['AETHER_TEST_WAL_LOCK_MECHANISM'];
    }
  });

  it('WL-T08 (windows-fix 5): win32 path never attempts mkfifo mechanisms', () => {
    // Mechanism plan: win32 excludes every FIFO-based mechanism.
    const plan = walLockMechanismPlan('win32');
    expect(plan).not.toContain('python-fcntl');
    expect(plan).not.toContain('flock-cli');
    expect(walLockMechanismPlan('linux')).toEqual(['python-fcntl', 'flock-cli', 'none-degraded']);
    // Platform-stubbed create: no helper spawn, no ctl dir (mkfifo lives
    // behind ctl-dir creation in trySpawn), honest degraded label.
    const lock = WalLock.create(walDir, { platform: 'win32' });
    locks.push(lock);
    expect(lock.mechanism).toBe('none-degraded');
    expect(lock.helperPid).toBeNull();
    const ctlDirs = fs.readdirSync(walDir).filter((n) => n.startsWith('.wal-lockctl-'));
    expect(ctlDirs).toEqual([]);
    // Degraded ops still function in-process (labeled, not silent).
    lock.acquire();
    const seg = path.join(walDir, segmentName(1));
    const size = lock.appendFrame(seg, 0, 1, Buffer.from('win32-degraded-frame'));
    expect(size).toBe('win32-degraded-frame'.length);
    lock.release();
    lock.close();
  });
});
