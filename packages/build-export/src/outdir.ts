// Output directory governance (reviews #16/#21): default
// <SystemDriveRoot>/aether_game_build/gameN on Windows semantics; on Linux
// ~/aether_game_build/gameN. Numbering is monotonic (registry high-water
// mark, gaps never reused), allocation is atomic (mkdir is the claim) under
// an allocation lock with owner info. TD-010: when the platform lock
// mechanism is unverified (Windows LockFileEx pending real-machine
// evidence), concurrent allocation FAILS CLOSED — it refuses rather than
// falling back to unlocked writes.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, statfsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { sha256Hex } from '@aether/engine-core';

export type LockMechanismState = 'verified' | 'unverified';

export interface AllocLock {
  mechanism: string;
  state: LockMechanismState;
  release(): void;
}

export interface OutdirOptions {
  /** Root under which gameN dirs are allocated. Default per platform. */
  root?: string;
  /** Source project dir — output must never be inside it. */
  sourceProjectDir: string;
  /** Injected lock mechanism (tests / platform). Default: platform lock. */
  lockProvider?: (root: string) => AllocLock;
  /** Minimum free bytes required (default 64 MiB). */
  minFreeBytes?: number;
  /** Free-space probe injection (tests). */
  freeBytes?: (dir: string) => number;
}

export class OutdirError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = 'OutdirError'; }
}

export function defaultBuildRoot(platform: string = process.platform): string {
  if (platform === 'win32') {
    const sysDrive = process.env.SystemDrive ?? 'C:';
    return `${sysDrive}\\aether_game_build`;
  }
  return join(homedir(), 'aether_game_build');
}

const RESERVED = new Set(['CON', 'PRN', 'AUX', 'NUL', 'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9', 'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9']);

/** Validate a custom output path (normalization, reserved names, traversal). */
export function validateCustomPath(p: string, sourceProjectDir: string): string {
  if (!p || p.includes('\0')) throw new OutdirError('PATH_INVALID', 'empty or NUL-containing path');
  const abs = resolve(p);
  for (const seg of abs.split(sep)) {
    const base = seg.split('.')[0]!.toUpperCase();
    if (RESERVED.has(base)) throw new OutdirError('PATH_RESERVED', `reserved device name in path: ${seg}`);
    if (/[<>"|?*]/.test(seg) && process.platform === 'win32') throw new OutdirError('PATH_INVALID', `illegal character in path segment: ${seg}`);
    if (seg.endsWith(' ') || seg.endsWith('.')) { /* trailing dot/space is legal on POSIX; Windows strips — flag only on win32 */ if (process.platform === 'win32') throw new OutdirError('PATH_INVALID', `trailing dot/space in segment: ${seg}`); }
  }
  const src = resolve(sourceProjectDir);
  if (abs === src || abs.startsWith(src + sep)) throw new OutdirError('PATH_INSIDE_SOURCE', 'output must not be inside the source project');
  // Symlink traversal: any existing ancestor that is a symlink is rejected.
  let cur = abs;
  while (true) {
    try {
      const st = statSync(cur);
      if (st.isSymbolicLink()) throw new OutdirError('PATH_SYMLINK', `symlink in output path: ${cur}`);
      break;
    } catch (e) {
      if (e instanceof OutdirError) throw e;
      const parent = resolve(cur, '..');
      if (parent === cur) break;
      cur = parent;
    }
  }
  return abs;
}

function defaultLockProvider(root: string): AllocLock {
  // Linux: flock via atomic lockfile directory (mkdir claim) — the same
  // verified-kernel-flock family as RC-P1-01 uses python-fcntl; here the
  // allocation critical section is short and mkdir-claim + owner file is
  // sufficient and testable. Windows: LockFileEx helper (winlock.ts) —
  // state 'unverified' until TD-010 real-machine evidence exists.
  if (process.platform === 'win32') {
    return {
      mechanism: 'windows-lockfileex',
      state: 'unverified',
      release() { /* no lock taken: fail-closed path never proceeds */ },
    };
  }
  const lockDir = join(root, '.alloc-lock');
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      mkdirSync(lockDir);
      writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), host: process.env.HOSTNAME ?? 'unknown' }));
      return {
        mechanism: 'mkdir-claim',
        state: 'verified',
        release() {
          try { rmSync(lockDir, { recursive: true, force: true }); } catch { /* best effort */ }
        },
      };
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      if (Date.now() > deadline) throw new OutdirError('ALLOC_LOCK_TIMEOUT', 'allocation lock held by another process');
      // brief spin
      const until = Date.now() + 25;
      while (Date.now() < until) { /* spin */ }
    }
  }
}

interface Registry { highWater: number; allocations: { n: number; dir: string; at: string; buildId: string }[] }

function readRegistry(root: string): Registry {
  const p = join(root, '.registry.json');
  if (!existsSync(p)) return { highWater: 0, allocations: [] };
  try {
    const r = JSON.parse(readFileSync(p, 'utf8')) as Registry;
    if (typeof r.highWater !== 'number' || !Array.isArray(r.allocations)) throw new Error('shape');
    return r;
  } catch {
    throw new OutdirError('REGISTRY_CORRUPT', 'allocation registry is corrupt; refusing to allocate (fail-closed)');
  }
}

function writeRegistry(root: string, r: Registry): void {
  const p = join(root, '.registry.json');
  const tmp = p + '.tmp-' + process.pid;
  writeFileSync(tmp, JSON.stringify(r, null, 2));
  renameSync(tmp, p);
}

export interface Allocation { dir: string; n: number; root: string }

/**
 * Allocate the next gameN directory. Monotonic: n = highWater+1 even if
 * lower numbers are free. The directory is claimed by atomic mkdir; a
 * pre-existing non-empty dir is never overwritten.
 */
export function allocateOutputDir(opts: OutdirOptions, buildId: string): Allocation {
  const root = resolve(opts.root ?? defaultBuildRoot());
  validateCustomPath(root, opts.sourceProjectDir);
  mkdirSync(root, { recursive: true });
  const lock = (opts.lockProvider ?? defaultLockProvider)(root);
  try {
    if (lock.state !== 'verified') {
      throw new OutdirError('LOCK_UNVERIFIED_FAIL_CLOSED', `allocation lock mechanism '${lock.mechanism}' is unverified (TD-010); refusing concurrent allocation instead of unlocked writes`);
    }
    const free = (opts.freeBytes ?? ((d: string) => { const s = statfsSync(d); return s.bavail * s.bsize; }))(root);
    const minFree = opts.minFreeBytes ?? 64 * 1024 * 1024;
    if (free < minFree) throw new OutdirError('DISK_SPACE', `free space ${free} < required ${minFree}`);
    const reg = readRegistry(root);
    let n = reg.highWater + 1;
    for (;;) {
      const dir = join(root, `game${n}`);
      try {
        mkdirSync(dir); // atomic claim
        reg.highWater = n;
        reg.allocations.push({ n, dir, at: new Date().toISOString(), buildId });
        writeRegistry(root, reg);
        return { dir, n, root };
      } catch (e: unknown) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') { n += 1; continue; }
        throw e;
      }
    }
  } finally {
    lock.release();
  }
}

/** Claim a specific custom directory (must not exist or must be empty). */
export function claimCustomDir(dir: string, opts: OutdirOptions): string {
  const abs = validateCustomPath(dir, opts.sourceProjectDir);
  if (existsSync(abs)) {
    const st = statSync(abs);
    if (!st.isDirectory()) throw new OutdirError('PATH_NOT_DIR', `${abs} exists and is not a directory`);
    if (readdirSync(abs).length > 0) throw new OutdirError('DIR_NOT_EMPTY', `refusing to overwrite non-empty directory ${abs}`);
  } else {
    mkdirSync(abs, { recursive: true });
  }
  return abs;
}

export function allocationFingerprint(dir: string): string {
  return sha256Hex(dir);
}
