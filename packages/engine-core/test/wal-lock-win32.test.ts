// TD-010 win32 LockFileEx LOCK-ONLY helper: Linux-side protocol +
// fencing tests (windows-fix item 6, reworked per GPT review #22).
// The Windows helper only holds the OS lock; the Host appends itself
// under STATUS fencing (attestation pid+starttime, epoch binding,
// checks before AND after appends). Helper death/disconnect revokes
// write qualification with no unlocked fallback. The real PowerShell
// helper cannot run here; a Node mock speaking the identical protocol
// stands in. TD-010 stays NOT VERIFIED until the owner-PC run
// (tools/winlock/run-winlock-tests.ps1).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AetherError, ERR, type DecisionRecord } from '../src/index.js';
import { WalLock, WalWriter, probeWinHelper, walLockMechanismPlan, winHelperScriptCandidates, segmentName, scanWal, GENESIS_HASH } from '../src/node.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOCK = path.join(HERE, 'fixtures', 'winlock-mock.mjs');
const TSX = path.resolve(HERE, '..', '..', '..', 'node_modules', '.bin', 'tsx');

let dir: string;
let walDir: string;
const locks: WalLock[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-winlock-'));
  walDir = path.join(dir, 'wal');
  fs.mkdirSync(walDir, { recursive: true });
});

afterEach(() => {
  for (const l of locks.splice(0)) l.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function makeWinLock(opts: { epochFile?: string; env?: Record<string, string> } = {}): WalLock {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(opts.env ?? {})) { saved[k] = process.env[k]; process.env[k] = v; }
  try {
    const l = WalLock.create(walDir, {
      platform: 'win32',
      winHelper: { command: process.execPath, args: [MOCK] },
      epochFile: opts.epochFile,
    });
    locks.push(l);
    return l;
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function segPath(): string {
  const p = path.join(walDir, segmentName(1));
  if (!fs.existsSync(p)) fs.writeFileSync(p, '');
  return p;
}

function expectLockLost(fn: () => unknown): void {
  let code = '';
  try { fn(); } catch (e) { code = (e as AetherError).code; }
  expect(code).toBe(ERR.LOCK_LOST);
}

describe('win32 LockFileEx lock-only helper (TD-010, review #22)', () => {
  it('WL-W01: mechanism selection — helper present => win32-lockfile, absent => none-degraded, never mkfifo', () => {
    expect(walLockMechanismPlan('win32')).toEqual(['win32-lockfile', 'none-degraded']);
    const withHelper = makeWinLock();
    expect(withHelper.mechanism).toBe('win32-lockfile');
    expect(withHelper.helperPid).toBeGreaterThan(0);
    const probe = probeWinHelper({ winHelperScript: path.join(dir, 'no-such-helper.ps1') });
    expect(probe.available).toBe(false);
    expect(probe.reason).toMatch(/not found/);
    const degraded = WalLock.create(walDir, { platform: 'win32', winHelperScript: path.join(dir, 'no-such-helper.ps1') });
    locks.push(degraded);
    expect(degraded.mechanism).toBe('none-degraded');
    expect(degraded.helperPid).toBeNull();
    expect(fs.readdirSync(walDir).filter((n) => n.startsWith('.wal-lockctl-'))).toEqual([]);
  });

  it('WL-W02: single acquire + fenced appends; helper never receives write ops', () => {
    const oplog = path.join(dir, 'oplog.txt');
    const epochFile = path.join(dir, 'authority.epoch');
    fs.writeFileSync(epochFile, '5');
    const lock = makeWinLock({ epochFile, env: { MOCK_OPLOG: oplog } });
    const seg = segPath();
    lock.acquire();
    const payload = Buffer.from('frame-one\x00\xff-binary\nwith-newlines');
    expect(lock.appendFrame(seg, 0, 5, payload)).toBe(payload.length);
    expect(fs.readFileSync(seg).equals(payload)).toBe(true);
    // Offset mismatch: external-change classification, zero bytes.
    let code = '';
    try { lock.appendFrame(seg, 999, 5, Buffer.from('x')); } catch (e) { code = (e as AetherError).code; }
    expect(code).toBe(ERR.WAL_EXTERNAL_CHANGE);
    expect(fs.statSync(seg).size).toBe(payload.length);
    // Truncate/rewrite/fsync/unlink run in the Host under fences.
    lock.rewriteSegment(seg, Buffer.from('rewritten'));
    lock.fsyncSegment(seg);
    lock.truncateSegment(seg, 4);
    expect(fs.readFileSync(seg, 'utf8')).toBe('rewr');
    lock.release();
    // The lock-only helper saw no WAL write ops (#22).
    const ops = fs.readFileSync(oplog, 'utf8').trim().split('\n');
    expect(ops).toContain('ACQUIRE');
    expect(ops).toContain('STATUS');
    expect(ops).toContain('RELEASE');
    for (const writeOp of ['APPEND', 'TRUNCATE', 'REWRITE', 'FSYNC', 'UNLINK']) {
      expect(ops).not.toContain(writeOp);
    }
  });

  it('WL-W03: dual contention — exactly one winner; loser acquires after release', () => {
    const a = makeWinLock();
    a.acquire();
    const b = makeWinLock();
    expectLockLost(() => b.acquire(500));
    a.release();
    const c = makeWinLock();
    c.acquire(15000); // generous budget: full-suite parallel load on 1.5 cores
    expect(c.isHeld).toBe(true);
    c.release();
  }, 60000); // spawns 3 mock helpers; default 5s is load-fragile on this VM

  it('WL-W04: helper force-kill -> immediate disqualification, zero bytes, no unlocked fallback', () => {
    const lock = makeWinLock();
    const seg = segPath();
    lock.acquire();
    expect(lock.appendFrame(seg, 0, 1, Buffer.from('before'))).toBe(6);
    process.kill(lock.helperPid!, 'SIGKILL');
    expectLockLost(() => lock.appendFrame(seg, 6, 1, Buffer.from('after')));
    expect(lock.isDead).toBe(true);
    expect(fs.statSync(seg).size).toBe(6); // zero bytes from the refused append
    // No fallback: further writes stay refused.
    expectLockLost(() => lock.appendFrame(seg, 6, 1, Buffer.from('retry')));
    expect(fs.statSync(seg).size).toBe(6);
  });

  it('WL-W05: helper crash right after acquire (IPC disconnect) disqualifies before any write', () => {
    const lock = makeWinLock({ env: { MOCK_EXIT_AFTER_ACQUIRE: '1' } });
    const seg = segPath();
    lock.acquire();
    expectLockLost(() => lock.appendFrame(seg, 0, 1, Buffer.from('x')));
    expect(lock.isDead).toBe(true);
    expect(fs.statSync(seg).size).toBe(0);
  });

  it('WL-W06: epoch change — stale Host cannot write (fence revokes qualification)', () => {
    const epochFile = path.join(dir, 'authority.epoch');
    fs.writeFileSync(epochFile, '1');
    const lock = makeWinLock({ epochFile });
    const seg = segPath();
    lock.acquire(); // binds epoch 1
    expect(lock.appendFrame(seg, 0, 1, Buffer.from('epoch1'))).toBe(6);
    // Takeover advances the authority epoch while this Host still holds
    // its (now stale) attestation.
    fs.writeFileSync(epochFile, '2');
    expectLockLost(() => lock.appendFrame(seg, 6, 1, Buffer.from('stale')));
    expect(fs.statSync(seg).size).toBe(6);
    expect(lock.isDead).toBe(true);
  });

  it('WL-W07: PID-reuse guard — helper identity flip (starttime change) disqualifies', () => {
    const lock = makeWinLock({ env: { MOCK_IDENTITY_FLIP: '1' } });
    const seg = segPath();
    lock.acquire();
    // First append: pre-fence STATUS #1 (identity ok), post-fence
    // STATUS #2 (flipped) -> disqualified; frame never ACKed.
    expectLockLost(() => lock.appendFrame(seg, 0, 1, Buffer.from('x')));
    expect(lock.isDead).toBe(true);
    expectLockLost(() => lock.appendFrame(seg, 1, 1, Buffer.from('y')));
  });

  it('WL-W08: Host crash leaves no residual authority — helper exits, successor acquires', () => {
    const readyFile = path.join(dir, 'host-ready.json');
    const r = spawnSync(TSX, [path.join(HERE, 'fixtures', 'winlock-host-crash.mts'), walDir, MOCK, readyFile], {
      timeout: 60000, encoding: 'utf8',
    });
    expect(r.status).toBe(1); // crashed as designed
    const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8')) as { hostPid: number; helperPid: number };
    expect(ready.helperPid).toBeGreaterThan(0);
    // Helper must be gone (stdin EOF on host death).
    const deadline = Date.now() + 10000;
    let helperGone = false;
    while (Date.now() < deadline) {
      try { process.kill(ready.helperPid, 0); } catch { helperGone = true; break; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    expect(helperGone).toBe(true);
    // Successor acquires cleanly — no residual lock.
    const successor = makeWinLock();
    successor.acquire(5000);
    expect(successor.isHeld).toBe(true);
    successor.release();
  }, 60000); // spawns a tsx child process; default 5s is load-fragile on this VM

  it('WL-W09: concurrent commit linearization — serialized WAL appends keep the hash chain intact', () => {
    // Two Hosts (separate win32 locks + writers, one WAL) contend.
    // Each append runs under its holder's lock with fencing; a
    // contending acquire during a held section loses. Afterwards the
    // real WAL hash chain must scan clean with sequential logSeq.
    const epochFile = path.join(dir, 'authority.epoch');
    fs.writeFileSync(epochFile, '1');
    const lockA = makeWinLock({ epochFile });
    const lockB = makeWinLock({ epochFile });
    const mkWriter = (lock: WalLock, startOffset: number, startSeq: number, startHash: string) => new WalWriter(
      walDir,
      { segmentId: 1, offset: startOffset, lastLogSeq: startSeq, lastHash: startHash, epoch: 1 },
      {},
      undefined,
      { lock },
    );
    const decision = (commandId: string): DecisionRecord => ({
      kind: 'decision', commandId, actor: 'owner', type: 'scene.setSetting',
      fingerprint: `fp-${commandId}`, status: 'rejected', code: 'VALIDATION_ERROR',
      message: 'crafted', baseRevision: 0, permissionEpoch: 0,
    });
    let offset = 0;
    let seq = 0;
    let hash: string = GENESIS_HASH;
    const ids: string[] = [];
    for (let round = 0; round < 4; round++) {
      const lock = round % 2 === 0 ? lockA : lockB;
      const writer = mkWriter(lock, offset, seq, hash);
      const frame = writer.append(decision(`w9-r${round}`));
      ids.push(`w9-r${round}`);
      offset = writer.offset;
      seq = frame.logSeq;
      hash = frame.recordHash;
      writer.close();
    }
    const scan = scanWal(walDir, { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    expect(scan.frames.map((f) => f.record.commandId)).toEqual(ids);
    expect(scan.frames.map((f) => f.logSeq)).toEqual([1, 2, 3, 4]);
  });

  it('WL-W10: ops outside the critical section are refused', () => {
    const lock = makeWinLock();
    const seg = segPath();
    expectLockLost(() => lock.appendFrame(seg, 0, 1, Buffer.from('x')));
    expect(fs.statSync(seg).size).toBe(0);
  });

  it('WL-W11: worker-bridge timeout — hung helper response disqualifies, zero bytes (TD-010 step-4 fix)', () => {
    // The win32 transport is a worker-thread async bridge (Windows
    // pipe handles have no numeric fd). A helper that never replies
    // must surface as a bounded timeout -> LOCK_LOST, never a hang
    // and never an unlocked write.
    const lock = makeWinLock({ env: { MOCK_HANG_STATUS: '1' } });
    const seg = segPath();
    lock.acquire(); // ACQUIRE replies normally; STATUS hangs
    const t0 = Date.now();
    expectLockLost(() => lock.appendFrame(seg, 0, 1, Buffer.from('x')));
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(30000); // bounded (OP_TIMEOUT_MS 10s + slack)
    expect(lock.isDead).toBe(true);
    expect(fs.statSync(seg).size).toBe(0);
  }, 60000);

  it('WL-W13: takeover rebind — acquire before epoch++ (missing epoch file), rebind, then fenced writes (TD-010 step-4)', () => {
    // Real core-host order (review #5): authority flock -> WAL
    // section -> epoch++ -> setAuthorityEpoch -> recovery/writes.
    // On a fresh scene the epoch file does not exist at WAL acquire.
    const epochFile = path.join(dir, 'authority.epoch');
    const seg = segPath();
    const a = makeWinLock({ epochFile });
    a.acquire(); // binds -1 (epoch file missing), must not fail
    expect(a.isHeld).toBe(true);
    // No writes happen before rebind in the real flow (create/recover
    // run after setAuthorityEpoch). epoch++ is performed by
    // AuthorityLock under both locks, then the Host rebinds.
    fs.writeFileSync(epochFile, '1');
    a.bindEpoch(1);
    expect(a.appendFrame(seg, 0, 1, Buffer.from('epoch1'))).toBe(6);
    // Successor cannot acquire while A holds; A releases, B takes over.
    const b = makeWinLock({ epochFile });
    expectLockLost(() => b.acquire(500));
    a.release();
    // (successor acquire below uses a generous budget for load)
    const c = makeWinLock({ epochFile });
    c.acquire(); // binds epoch 1 from file
    fs.writeFileSync(epochFile, '2'); // successor epoch++
    c.bindEpoch(2);
    expect(c.appendFrame(seg, 6, 2, Buffer.from('epoch2'))).toBe(12);
    // Stale A (released, not held) cannot rebind back in.
    expect(() => a.bindEpoch(3)).not.toThrow(); // not held -> no-op by contract
    expectLockLost(() => a.appendFrame(seg, 12, 3, Buffer.from('stale')));
    expect(fs.statSync(seg).size).toBe(12);
    c.release();
  }, 60000); // spawns 3 mock helpers; default 5s is load-fragile on this VM

  it('WL-W12: helper-script candidates use fileURLToPath (no double-drive C:\\C: paths)', () => {
    const candidates = winHelperScriptCandidates({});
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    for (const c of candidates) {
      expect(c).not.toMatch(/^[A-Za-z]:\\[A-Za-z]:\\/); // C:\C:\... regression
      expect(c.endsWith(path.join('tools', 'winlock', 'winlock-helper.ps1'))).toBe(true);
      expect(path.isAbsolute(c)).toBe(true);
    }
    // The repo-relative candidate resolves to the real helper script.
    expect(candidates.some((c) => fs.existsSync(c))).toBe(true);
  });
});
