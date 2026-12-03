// WAL append critical-section lock (P2 review #4, R3 final remediation).
//
// Problem (bridge review #4 counterexample): the authority flock is held by
// a watchdog child while the business Host executes WAL writeSync. Nothing
// serialized "epoch check" against "write": a zombie Host that passed its
// fence check could be paused, lose its watchdog, watch a successor take
// over (epoch++), recover, commit and ACK — and then execute its queued
// writeSync, appending a stale-epoch frame physically before the
// successor's frame. Recovery then faced a chain break at the successor's
// ACKed frame: potential ACKed-loss.
//
// Fix: every WAL append runs inside a kernel-flock critical section on
// wal/wal.lock, and the authority epoch check happens INSIDE that section:
//
//   acquire wal flock -> epoch check (authority epoch file == my epoch,
//   watchdog alive) -> fstat offset check -> single-frame writeSync ->
//   fsync -> release wal flock.
//
// A zombie that acquires the wal flock after takeover fails the in-section
// epoch check and aborts with zero bytes written. A zombie that wrote
// before takeover linearized inside its valid authority window (successor
// recovery includes the frame; fence #2/#3 still prevent its ACK).
//
// Node has no flock binding, so the flock is held by a resident python3
// helper (fcntl.flock, stdlib). The helper is spawned per Host; Node talks
// to it synchronously over two FIFOs (O_RDWR|O_NONBLOCK fds + bounded
// polling), matching WalWriter's synchronous append. The helper exits when
// its request FIFO reaches EOF (host death) or its parent dies, releasing
// the flock. Helper death or protocol timeout is treated as lock loss:
// the Host must exit 4 and never write unlocked.
//
// Fallbacks (explicitly labeled, never silent):
// - python3 unavailable -> 'flock-cli': per-section `flock -w` holder shell.
// - neither (e.g. Windows) -> 'none-degraded': no mutual exclusion; the
//   epoch check still runs but the platform is NOT VERIFIED for
//   single-writer safety (docs/PLATFORM_SUPPORT.md).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { AetherError, ERR } from './errors.js';

export type WalLockMechanism = 'python-fcntl' | 'flock-cli' | 'none-degraded';

const ACQUIRE_TIMEOUT_MS = 6000;
const RELEASE_TIMEOUT_MS = 2000;
const START_TIMEOUT_MS = 3000;
const PY_ACQUIRE_DEADLINE_S = 4.5;

const HELPER_SCRIPT = `
import os, sys, fcntl, select, time
lock_path, req_path, resp_path = sys.argv[1], sys.argv[2], sys.argv[3]
lock_fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o644)
req_fd = os.open(req_path, os.O_RDONLY)
resp_fd = os.open(resp_path, os.O_WRONLY)
def send(msg):
    os.write(resp_fd, (msg + '\\n').encode())
send('READY')
buf = b''
held = False
while True:
    if os.getppid() == 1:
        break
    r, _, _ = select.select([req_fd], [], [], 0.5)
    if not r:
        continue
    chunk = os.read(req_fd, 4096)
    if not chunk:
        break
    buf += chunk
    while b'\\n' in buf:
        line, buf = buf.split(b'\\n', 1)
        cmd = line.decode().strip()
        if cmd == 'ACQUIRE':
            deadline = time.time() + ${PY_ACQUIRE_DEADLINE_S}
            ok = False
            while time.time() < deadline:
                try:
                    fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    ok = True
                    break
                except BlockingIOError:
                    time.sleep(0.002)
            held = ok
            send('OK' if ok else 'ERR TIMEOUT')
        elif cmd == 'RELEASE':
            if held:
                fcntl.flock(lock_fd, fcntl.LOCK_UN)
                held = False
            send('OK')
        elif cmd == 'PING':
            send('OK')
        elif cmd == 'QUIT':
            send('OK')
            sys.exit(0)
`;

function sleepMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class WalLock {
  readonly mechanism: WalLockMechanism;
  /** Helper pid (python-fcntl only); exposed for tests/diagnostics. */
  readonly helperPid: number | null;
  private lockPath: string;
  private walDir: string;
  private held = false;
  private dead = false;
  // python-fcntl state
  private child: ChildProcess | null = null;
  private reqFd = -1;
  private respFd = -1;
  private respBuf = '';
  private ctlDir: string | null = null;
  // flock-cli state
  private cliChild: ChildProcess | null = null;
  private cliReadyPath = '';
  private cliReleasePath = '';

  private constructor(walDir: string, mechanism: WalLockMechanism, helperPid: number | null) {
    this.walDir = walDir;
    this.lockPath = path.join(walDir, 'wal.lock');
    this.mechanism = mechanism;
    this.helperPid = helperPid;
  }

  static create(walDir: string): WalLock {
    fs.mkdirSync(walDir, { recursive: true });
    const lockPath = path.join(walDir, 'wal.lock');
    fs.closeSync(fs.openSync(lockPath, 'a'));
    const py = WalLock.tryPython(walDir, lockPath);
    if (py) return py;
    if (WalLock.flockCliAvailable()) {
      const lock = new WalLock(walDir, 'flock-cli', null);
      lock.ctlDir = WalLock.makeCtlDir(walDir);
      return lock;
    }
    return new WalLock(walDir, 'none-degraded', null);
  }

  private static makeCtlDir(walDir: string): string {
    const dir = path.join(walDir, `.wal-lockctl-${process.pid}-${Date.now().toString(36)}`);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private static flockCliAvailable(): boolean {
    try {
      fs.accessSync('/usr/bin/flock', fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  private static tryPython(walDir: string, lockPath: string): WalLock | null {
    let ctlDir: string;
    try {
      ctlDir = WalLock.makeCtlDir(walDir);
      execSync(`mkfifo ${path.join(ctlDir, 'req')} ${path.join(ctlDir, 'resp')}`, { timeout: 5000 });
    } catch {
      return null;
    }
    const reqPath = path.join(ctlDir, 'req');
    const respPath = path.join(ctlDir, 'resp');
    let child: ChildProcess;
    try {
      child = spawn('python3', ['-u', '-c', HELPER_SCRIPT, lockPath, reqPath, respPath], { stdio: 'ignore' });
    } catch {
      try { fs.rmSync(ctlDir, { recursive: true, force: true }); } catch { /* noop */ }
      return null;
    }
    if (!child.pid) {
      try { fs.rmSync(ctlDir, { recursive: true, force: true }); } catch { /* noop */ }
      return null;
    }
    const lock = new WalLock(walDir, 'python-fcntl', child.pid);
    lock.ctlDir = ctlDir;
    lock.child = child;
    child.on('exit', () => { lock.dead = true; });
    try {
      const flags = fs.constants.O_RDWR | fs.constants.O_NONBLOCK;
      lock.reqFd = fs.openSync(reqPath, flags);
      lock.respFd = fs.openSync(respPath, flags);
      const line = lock.readLine(START_TIMEOUT_MS);
      if (line !== 'READY') throw new Error(`helper handshake failed: ${line}`);
      return lock;
    } catch {
      lock.killHelper();
      lock.closeFds();
      try { fs.rmSync(ctlDir, { recursive: true, force: true }); } catch { /* noop */ }
      return null;
    }
  }

  private closeFds(): void {
    for (const fd of [this.reqFd, this.respFd]) {
      if (fd >= 0) { try { fs.closeSync(fd); } catch { /* noop */ } }
    }
    this.reqFd = -1;
    this.respFd = -1;
  }

  private killHelper(): void {
    if (this.child?.pid) {
      try { process.kill(this.child.pid, 'SIGKILL'); } catch { /* gone */ }
    }
    this.child = null;
  }

  private markDead(): void {
    this.dead = true;
    this.held = false;
    // Guarantee the flock is released even if the helper is wedged.
    this.killHelper();
  }

  private writeLine(line: string): void {
    const buf = Buffer.from(`${line}\n`, 'utf8');
    let written = 0;
    while (written < buf.length) {
      written += fs.writeSync(this.reqFd, buf, written, buf.length - written);
    }
  }

  /** Read one '\n'-terminated line; throws on timeout / helper death. */
  private readLine(timeoutMs: number): string {
    const deadline = Date.now() + timeoutMs;
    const chunk = Buffer.alloc(4096);
    for (;;) {
      const nl = this.respBuf.indexOf('\n');
      if (nl >= 0) {
        const line = this.respBuf.slice(0, nl).trim();
        this.respBuf = this.respBuf.slice(nl + 1);
        return line;
      }
      if (this.child?.pid && !pidAlive(this.child.pid)) {
        throw new Error('wal lock helper died');
      }
      if (Date.now() >= deadline) throw new Error('wal lock helper response timeout');
      let n = 0;
      try {
        n = fs.readSync(this.respFd, chunk, 0, chunk.length, null);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EAGAIN') throw e;
      }
      if (n > 0) this.respBuf += chunk.subarray(0, n).toString('utf8');
      else sleepMs(1);
    }
  }

  private pythonAcquire(timeoutMs: number): void {
    this.writeLine('ACQUIRE');
    const line = this.readLine(timeoutMs);
    if (line !== 'OK') throw new Error(`wal lock acquire refused: ${line}`);
  }

  private pythonRelease(): void {
    this.writeLine('RELEASE');
    const line = this.readLine(RELEASE_TIMEOUT_MS);
    if (line !== 'OK') throw new Error(`wal lock release refused: ${line}`);
  }

  private cliAcquire(timeoutMs: number): void {
    const stamp = `${process.pid}-${Date.now()}`;
    this.cliReadyPath = path.join(this.ctlDir!, `ready-${stamp}`);
    this.cliReleasePath = path.join(this.ctlDir!, `release-${stamp}`);
    const waitSec = Math.max(1, Math.floor(timeoutMs / 1000));
    this.cliChild = spawn('flock', ['-w', String(waitSec), '-x', this.lockPath, 'sh', '-c',
      `echo ok > ${this.cliReadyPath}; while [ ! -f ${this.cliReleasePath} ]; do sleep 0.005; done`],
    { stdio: 'ignore' });
    const deadline = Date.now() + timeoutMs + 1000;
    while (Date.now() < deadline) {
      if (fs.existsSync(this.cliReadyPath)) return;
      if (this.cliChild.exitCode !== null) throw new Error('flock-cli holder exited before acquiring');
      sleepMs(2);
    }
    throw new Error('flock-cli acquire timeout');
  }

  private cliRelease(): void {
    try { fs.writeFileSync(this.cliReleasePath, 'release'); } catch { /* noop */ }
    const child = this.cliChild;
    this.cliChild = null;
    if (!child?.pid) return;
    const deadline = Date.now() + RELEASE_TIMEOUT_MS;
    while (Date.now() < deadline && pidAlive(child.pid)) sleepMs(2);
    if (pidAlive(child.pid)) { try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ } }
    try { fs.unlinkSync(this.cliReadyPath); } catch { /* noop */ }
    try { fs.unlinkSync(this.cliReleasePath); } catch { /* noop */ }
  }

  /**
   * Enter the WAL critical section. Throws LOCK_LOST when the lock cannot
   * be obtained or the helper is dead — the caller must not write.
   */
  acquire(timeoutMs: number = ACQUIRE_TIMEOUT_MS): void {
    if (this.mechanism === 'none-degraded') return;
    if (this.held) throw new AetherError(ERR.LOCK_LOST, 'wal lock re-entered (bug); writes stopped');
    if (this.dead) throw new AetherError(ERR.LOCK_LOST, 'wal lock helper dead; authority restart required');
    try {
      if (this.mechanism === 'python-fcntl') this.pythonAcquire(timeoutMs);
      else this.cliAcquire(timeoutMs);
    } catch (e) {
      this.markDead();
      throw new AetherError(ERR.LOCK_LOST, `wal critical section unavailable: ${(e as Error).message}`);
    }
    this.held = true;
  }

  /** Leave the critical section. Never throws; failure poisons the lock. */
  release(): void {
    if (this.mechanism === 'none-degraded' || !this.held) return;
    this.held = false;
    try {
      if (this.mechanism === 'python-fcntl') this.pythonRelease();
      else this.cliRelease();
    } catch {
      // Lock state unknown: kill the helper so the flock is certainly
      // released, and poison this WalLock so no further write proceeds.
      this.markDead();
    }
  }

  get isHeld(): boolean { return this.held; }
  get isDead(): boolean { return this.dead; }

  close(): void {
    if (this.held) this.release();
    if (this.mechanism === 'python-fcntl') {
      try { this.writeLine('QUIT'); } catch { /* helper may be gone */ }
      this.killHelper();
      this.closeFds();
    }
    if (this.ctlDir) {
      try { fs.rmSync(this.ctlDir, { recursive: true, force: true }); } catch { /* noop */ }
      this.ctlDir = null;
    }
  }
}
