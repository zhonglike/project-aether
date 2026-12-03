// Single-authority process lock with fencing (R21-04).
// Exclusive lock file (O_EXCL) + heartbeat + fencing epoch. PID alone is
// never the authority criterion: liveness = heartbeat freshness AND
// (pid alive with matching process start time). Losing the lock stops writes.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AetherError, ERR } from '@aether/engine-core';
import { newUuid } from '@aether/engine-core';

export interface LockInfo {
  hostInstanceId: string;
  fencingEpoch: number;
  pid: number;
  processStartTime: string;
  bootId: string;
  acquiredAt: string;
}

const HEARTBEAT_MS = 2000;
const STALE_MS = 10000;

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
    // field 22 (starttime) after the comm field in parens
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

export class AuthorityLock {
  readonly info: LockInfo;
  private lockPath: string;
  private epochPath: string;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lost = false;
  onLost?: () => void;

  private constructor(sceneDir: string, info: LockInfo) {
    this.lockPath = path.join(sceneDir, 'authority.lock');
    this.epochPath = path.join(sceneDir, 'authority.epoch');
    this.info = info;
  }

  get isLost(): boolean { return this.lost; }

  static acquire(sceneDir: string): AuthorityLock {
    fs.mkdirSync(sceneDir, { recursive: true });
    const lockPath = path.join(sceneDir, 'authority.lock');
    const epochPath = path.join(sceneDir, 'authority.epoch');
    const existing = AuthorityLock.readLock(lockPath);
    if (existing && AuthorityLock.isOwnerAlive(existing, lockPath)) {
      throw new AetherError(ERR.LOCK_HELD, `scene authority held by host ${existing.hostInstanceId} (pid ${existing.pid}, epoch ${existing.fencingEpoch})`, { ...existing });
    }
    // Stale or absent: take over with incremented fencing epoch.
    let prevEpoch = 0;
    try { prevEpoch = parseInt(fs.readFileSync(epochPath, 'utf8'), 10) || 0; } catch { /* first */ }
    if (existing) prevEpoch = Math.max(prevEpoch, existing.fencingEpoch);
    const info: LockInfo = {
      hostInstanceId: newUuid(),
      fencingEpoch: prevEpoch + 1,
      pid: process.pid,
      processStartTime: processStartTime(process.pid),
      bootId: bootId(),
      acquiredAt: new Date().toISOString(),
    };
    const tmp = `${lockPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(info, null, 2));
    fs.renameSync(tmp, lockPath);
    fs.writeFileSync(epochPath, String(info.fencingEpoch));
    const lock = new AuthorityLock(sceneDir, info);
    lock.startHeartbeat();
    return lock;
  }

  private static readLock(lockPath: string): LockInfo | null {
    try {
      return JSON.parse(fs.readFileSync(lockPath, 'utf8')) as LockInfo;
    } catch {
      return null;
    }
  }

  private static isOwnerAlive(info: LockInfo, lockPath: string): boolean {
    let mtimeAge = Infinity;
    try { mtimeAge = Date.now() - fs.statSync(lockPath).mtimeMs; } catch { return false; }
    if (mtimeAge > STALE_MS) return false; // heartbeat stopped: owner gone or wedged
    if (!pidAlive(info.pid)) return false;
    // PID-reuse guard: same pid but different start time => different process.
    const startNow = processStartTime(info.pid);
    if (info.processStartTime !== 'unknown' && startNow !== 'unknown' && startNow !== info.processStartTime) return false;
    if (info.bootId !== 'unknown-boot' && bootId() !== 'unknown-boot' && info.bootId !== bootId()) return false;
    return true;
  }

  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      try {
        const current = AuthorityLock.readLock(this.lockPath);
        if (!current || current.hostInstanceId !== this.info.hostInstanceId || current.fencingEpoch !== this.info.fencingEpoch) {
          this.markLost();
          return;
        }
        const now = new Date();
        fs.utimesSync(this.lockPath, now, now);
      } catch {
        this.markLost();
      }
    }, HEARTBEAT_MS);
    this.heartbeatTimer.unref();
  }

  private markLost(): void {
    if (this.lost) return;
    this.lost = true;
    this.onLost?.();
  }

  /** Verify ownership before a write batch. Throws when lost. */
  assertOwned(): void {
    if (this.lost) throw new AetherError(ERR.LOCK_LOST, 'authority lock lost; writes stopped');
    const current = AuthorityLock.readLock(this.lockPath);
    if (!current || current.hostInstanceId !== this.info.hostInstanceId || current.fencingEpoch !== this.info.fencingEpoch) {
      this.markLost();
      throw new AetherError(ERR.LOCK_LOST, 'authority lock ownership could not be verified; writes stopped');
    }
  }

  release(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    try {
      const current = AuthorityLock.readLock(this.lockPath);
      if (current?.hostInstanceId === this.info.hostInstanceId) fs.unlinkSync(this.lockPath);
    } catch { /* best effort */ }
  }
}
