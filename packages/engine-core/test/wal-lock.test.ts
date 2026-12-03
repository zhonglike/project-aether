// WAL critical-section lock tests (P2 review #4 R3).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AetherError, ERR, type DecisionRecord } from '../src/index.js';
import { WalLock, WalWriter, scanWal, GENESIS_HASH, segmentName } from '../src/node.js';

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
});
