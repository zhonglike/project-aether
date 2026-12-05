// Single-authority process lock with fencing (R21-04, RC-P1-01).
//
// Primary mechanism (Linux): kernel flock(2) held by a watchdog child process
// for the host's lifetime. The kernel releases the lock when the holder dies,
// so there is no stale-lock window and no takeover race: exactly one process
// can hold the flock at any instant. The watchdog exits when the host process
// (pid + start-time) disappears, releasing the lock within ~200ms of a crash.
//
// Fencing: under the flock, the holder increments authority.epoch (fsynced)
// and publishes authority.lock info. Every write path re-verifies ownership
// (flock child alive + epoch file == my epoch + info hostInstanceId == mine),
// and SceneStore re-checks the fence immediately before each WAL append, so a
// superseded ("zombie") host cannot commit even if it raced the check.
//
// Fallback (no flock binary, e.g. Windows): O_EXCL claim file + heartbeat +
// PID/start-time liveness. This path is explicitly degraded — it cannot
// provide the kernel guarantee — and is labeled mechanism='oxcl-fallback' in
// lock info and status. Windows LockFileEx helper is a [WIN] follow-up.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { AetherError, ERR } from '@aether/engine-core';
import { newUuid } from '@aether/engine-core';

export interface LockInfo {
  hostInstanceId: string;
  fencingEpoch: number;
  pid: number;
  processStartTime: string;
  bootId: string;
  acquiredAt: string;
  mechanism: 'flock' | 'oxcl-fallback';
  flockPid?: number;
}

const HEARTBEAT_MS = 2000;
const STALE_MS = 10000;
const FLOCK_RETRY_MS = 2000;
const FLOCK_POLL_MS = 150;

function bootId(): string {
  try {
    return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  } catch {
    return 'unknown-boot';
  }
}

function processStartTime(pid: number): string {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const afterComm = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return afterComm[19] ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface FsyncDeps {
  platform?: NodeJS.Platform;
  openSync?: (filePath: string, flags: string) => number;
  fsyncSync?: (fd: number) => void;
  closeSync?: (fd: number) => void;
}

/**
 * Durably fsync a regular file (WIN-FIX-2).
 *
 * Root cause: the old code opened the fd read-only ('r') and called
 * fsyncSync. Linux tolerates fsync on a read-only fd; Windows
 * FlushFileBuffers requires a write-capable handle and throws EPERM,
 * which was uncaught and killed the Host during lock acquisition.
 *
 * Fix: open read-write ('r+') so the handle is flushable on every
 * platform. Error policy (no silent durability weakening):
 * - Linux/macOS: any fsync failure is fatal and propagates.
 * - win32: an EPERM from the first fsync is treated as the known
 *   benign "handle not flushable" case ONLY by retrying once on a
 *   freshly opened read-write handle; if the retry also fails, the
 *   error propagates as a real durability failure. EPERM is never
 *   swallowed without a successful fsync.
 */
export function fsyncFileDurable(filePath: string, deps: FsyncDeps = {}): void {
  const platform = deps.platform ?? process.platform;
  const openSync = deps.openSync ?? ((p: string, f: string) => fs.openSync(p, f));
  const fsyncSync = deps.fsyncSync ?? ((fd: number) => fs.fsyncSync(fd));
  const closeSync = deps.closeSync ?? ((fd: number) => fs.closeSync(fd));
  const attempt = (): void => {
    const fd = openSync(filePath, 'r+');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  };
  try {
    attempt();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (platform === 'win32' && code === 'EPERM') {
      // Known-benign win32 case: retry once on a fresh read-write
      // handle. A second failure is a real durability failure.
      attempt();
      return;
    }
    throw e;
  }
}

function fsyncFile(filePath: string): void {
  fsyncFileDurable(filePath);
}

function fsyncDir(dir: string): void {
  try {
    const fd = fs.openSync(dir, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch { /* directory fsync unsupported on some platforms */ }
}

function sleepSync(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) { /* bounded spin during startup only */ }
}

export class AuthorityLock {
  readonly info: LockInfo;
  private lockPath: string;
  private infoPath: string;
  private epochPath: string;
  private sceneDir: string;
  private flockChild: ChildProcess | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lost = false;
  onLost?: () => void;

  private constructor(sceneDir: string, info: LockInfo, flockChild: ChildProcess | null) {
    this.sceneDir = sceneDir;
    this.lockPath = path.join(sceneDir, 'authority.lock');
    this.infoPath = path.join(sceneDir, 'authority.lock.json');
    this.epochPath = path.join(sceneDir, 'authority.epoch');
    this.info = info;
    this.flockChild = flockChild;
    if (this.flockChild) {
      this.flockChild.on('exit', () => this.markLost());
    }
  }

  get isLost(): boolean { return this.lost; }

  /**
   * Acquire authority. Takeover order (review #5): authority flock ->
   * beforeEpochAdvance hook (caller acquires the WAL flock) -> epoch++
   * -> publish. The epoch therefore never advances while a predecessor
   * writer is inside its WAL append section. If the hook throws, the
   * flock is released and the error propagates (host exits; respawn
   * retries — the predecessor's section is bounded).
   */
  static acquire(sceneDir: string, hooks: { beforeEpochAdvance?: () => void } = {}): AuthorityLock {
    fs.mkdirSync(sceneDir, { recursive: true });
    const lockPath = path.join(sceneDir, 'authority.lock');
    const epochPath = path.join(sceneDir, 'authority.epoch');
    // Ensure the lock file exists so flock has a target.
    fs.closeSync(fs.openSync(lockPath, 'a'));

    const flockChild = AuthorityLock.tryFlock(lockPath);
    let mechanism: 'flock' | 'oxcl-fallback';
    if (flockChild) {
      mechanism = 'flock';
    } else if (AuthorityLock.flockAvailable()) {
      // flock exists but the lock is held by a live host.
      const existing = AuthorityLock.readLock(lockPath);
      throw new AetherError(
        ERR.LOCK_HELD,
        `scene authority held by host ${existing?.hostInstanceId ?? 'unknown'} (pid ${existing?.pid ?? '?'}, epoch ${existing?.fencingEpoch ?? '?'})`,
        existing ? { ...existing } : {},
      );
    } else {
      mechanism = 'oxcl-fallback';
      AuthorityLock.oxclClaim(sceneDir, lockPath);
    }

    // Authority mutual exclusion held. Enter the WAL section BEFORE
    // advancing the epoch (review #5 T20 ordering).
    try {
      hooks.beforeEpochAdvance?.();
    } catch (e) {
      if (flockChild) { try { flockChild.kill('SIGKILL'); } catch { /* noop */ } }
      throw e;
    }

    // Under mutual exclusion: advance the fencing epoch durably, then publish info.
    let prevEpoch = 0;
    try { prevEpoch = parseInt(fs.readFileSync(epochPath, 'utf8'), 10) || 0; } catch { /* first */ }
    const existing = AuthorityLock.readLock(lockPath);
    if (existing) prevEpoch = Math.max(prevEpoch, existing.fencingEpoch);
    const info: LockInfo = {
      hostInstanceId: newUuid(),
      fencingEpoch: prevEpoch + 1,
      pid: process.pid,
      processStartTime: processStartTime(process.pid),
      bootId: bootId(),
      acquiredAt: new Date().toISOString(),
      mechanism,
      ...(flockChild?.pid ? { flockPid: flockChild.pid } : {}),
    };
    fs.writeFileSync(epochPath, String(info.fencingEpoch));
    fsyncFile(epochPath);
    // Info goes to authority.lock.json. The flock target (authority.lock)
    // must never be replaced: flock binds to the inode, and rename would
    // silently move the lock to an unlinked inode (found by CP-T49).
    const infoPath = path.join(sceneDir, 'authority.lock.json');
    const tmp = `${infoPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(info, null, 2));
    fs.renameSync(tmp, infoPath);
    fsyncFile(infoPath);
    fsyncDir(sceneDir);
    const lock = new AuthorityLock(sceneDir, info, flockChild);
    lock.startHeartbeat();
    return lock;
  }

  private static flockAvailableCache: boolean | null = null;
  private static flockAvailable(): boolean {
    if (AuthorityLock.flockAvailableCache !== null) return AuthorityLock.flockAvailableCache;
    try {
      fs.accessSync('/usr/bin/flock', fs.constants.X_OK);
      AuthorityLock.flockAvailableCache = true;
    } catch {
      AuthorityLock.flockAvailableCache = false;
    }
    return AuthorityLock.flockAvailableCache;
  }

  /**
   * Try to take the kernel flock via a watchdog child. Retries briefly to
   * cover the previous holder's watchdog exit lag after a crash.
   * Returns the child on success, null when the lock is held (or flock absent).
   */
  private static tryFlock(lockPath: string): ChildProcess | null {
    if (!AuthorityLock.flockAvailable()) return null;
    const hostPid = process.pid;
    const hostStart = processStartTime(hostPid);
    const deadline = Date.now() + FLOCK_RETRY_MS;
    for (;;) {
      const readyPath = `${lockPath}.ready-${hostPid}-${Date.now()}`;
      const child = spawn(
        'flock',
        ['-n', '-x', lockPath, '-c',
          `echo locked > ${readyPath}; while [ "$(awk '{print $22}' /proc/${hostPid}/stat 2>/dev/null)" = "${hostStart}" ]; do sleep 0.2; done`],
        { stdio: 'ignore' },
      );
      const got = AuthorityLock.waitForReady(child, readyPath, 1500);
      try { fs.unlinkSync(readyPath); } catch { /* noop */ }
      if (got) return child;
      try { child.kill('SIGKILL'); } catch { /* noop */ }
      if (Date.now() >= deadline) return null;
      sleepSync(FLOCK_POLL_MS);
    }
  }

  private static waitForReady(child: ChildProcess, readyPath: string, timeoutMs: number): boolean {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (fs.existsSync(readyPath)) return true;
      if (child.exitCode !== null) return false; // flock -n failed: lock held elsewhere
      sleepSync(15);
    }
    return false;
  }

  /** Degraded fallback claim when flock is unavailable (non-Linux). */
  private static oxclClaim(sceneDir: string, lockPath: string): void {
    const claimPath = path.join(sceneDir, 'authority.claim');
    try {
      const fd = fs.openSync(claimPath, 'wx');
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const existing = AuthorityLock.readLock(lockPath);
    if (existing && AuthorityLock.isOwnerAlive(existing, lockPath)) {
      throw new AetherError(ERR.LOCK_HELD, `scene authority held by host ${existing.hostInstanceId} (pid ${existing.pid}, epoch ${existing.fencingEpoch})`, { ...existing });
    }
    // Stale claim: remove and retry once.
    try { fs.unlinkSync(claimPath); } catch { /* noop */ }
    const fd = fs.openSync(claimPath, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
  }

  private static readLock(lockPath: string): LockInfo | null {
    try {
      return JSON.parse(fs.readFileSync(`${lockPath}.json`, 'utf8')) as LockInfo;
    } catch {
      return null;
    }
  }

  private static isOwnerAlive(info: LockInfo, lockPath: string): boolean {
    let mtimeAge = Infinity;
    try { mtimeAge = Date.now() - fs.statSync(lockPath).mtimeMs; } catch { return false; }
    if (mtimeAge > STALE_MS) return false;
    if (!pidAlive(info.pid)) return false;
    const startNow = processStartTime(info.pid);
    if (info.processStartTime !== 'unknown' && startNow !== 'unknown' && startNow !== info.processStartTime) return false;
    if (info.bootId !== 'unknown-boot' && bootId() !== 'unknown-boot' && info.bootId !== bootId()) return false;
    return true;
  }

  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      try {
        this.verifyOwnership();
        const now = new Date();
        fs.utimesSync(this.infoPath, now, now);
      } catch {
        this.markLost();
      }
    }, HEARTBEAT_MS);
    this.heartbeatTimer.unref();
  }

  /**
   * Synchronous flock-holder liveness. ChildProcess.exitCode is only
   * updated when the event loop processes the exit event; a host
   * blocked in a synchronous commit path (Atomics.wait hooks, sync WAL
   * append) would otherwise miss a watchdog death until the loop
   * turns. /proc state 'Z' (zombie, not yet reaped) counts as dead:
   * the flock fd is already closed by the kernel at process death.
   */
  private flockHolderAlive(): boolean {
    const child = this.flockChild;
    if (!child || child.exitCode !== null) return false;
    if (!child.pid) return false;
    try {
      const stat = fs.readFileSync(`/proc/${child.pid}/stat`, 'utf8');
      const state = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0];
      return state !== 'Z' && state !== 'X';
    } catch {
      return false; // process gone
    }
  }

  private verifyOwnership(): void {
    if (this.info.mechanism === 'flock') {
      if (!this.flockHolderAlive()) {
        throw new AetherError(ERR.LOCK_LOST, 'flock holder process exited; authority lost');
      }
    }
    let epochNow = NaN;
    try { epochNow = parseInt(fs.readFileSync(this.epochPath, 'utf8'), 10); } catch { /* handled below */ }
    if (epochNow !== this.info.fencingEpoch) {
      throw new AetherError(ERR.LOCK_LOST, `fencing epoch superseded (mine ${this.info.fencingEpoch}, current ${epochNow}); writes stopped`);
    }
    const current = AuthorityLock.readLock(this.lockPath);
    if (!current || current.hostInstanceId !== this.info.hostInstanceId) {
      throw new AetherError(ERR.LOCK_LOST, 'authority lock ownership could not be verified; writes stopped');
    }
  }

  private markLost(): void {
    if (this.lost) return;
    this.lost = true;
    this.onLost?.();
  }

  /** Verify ownership before a write batch. Throws when lost/superseded. */
  assertOwned(): void {
    if (this.lost) throw new AetherError(ERR.LOCK_LOST, 'authority lock lost; writes stopped');
    try {
      this.verifyOwnership();
    } catch (e) {
      this.markLost();
      throw e;
    }
  }

  release(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.flockChild) {
      try { this.flockChild.kill('SIGTERM'); } catch { /* noop */ }
      this.flockChild = null;
    }
    try {
      const current = AuthorityLock.readLock(this.lockPath);
      if (current?.hostInstanceId === this.info.hostInstanceId) {
        // Keep the lock file (flock target); clear ownership by leaving info
        // but the next acquirer overwrites under its own flock.
      }
    } catch { /* best effort */ }
    if (this.info.mechanism === 'oxcl-fallback') {
      try { fs.unlinkSync(path.join(this.sceneDir, 'authority.claim')); } catch { /* noop */ }
    }
  }
}
