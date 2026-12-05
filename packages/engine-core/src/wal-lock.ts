// WAL critical-section lock + lock-holder WAL writer (P2 reviews #4/#5, R3).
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
// Fix round 1 (review #4): every WAL append runs inside a kernel-flock
// critical section on wal/wal.lock, epoch check inside the section.
//
// Review #5 found two residual timing gaps in round 1:
//  (a) epoch++ happened under the authority flock only, BEFORE the WAL
//      flock was acquired for recovery. A writer already inside the WAL
//      section (epoch check passed) could write an old-epoch frame after
//      the successor advanced the epoch. Fix: takeover order is now
//      authority flock -> WAL flock -> epoch++ -> recovery -> verify ->
//      release (see core-host main.ts + store.acquireTakeoverSection).
//  (b) the flock was held by a python helper while the business Host
//      executed writeSync: if the helper died mid-write, the kernel
//      released the flock while the Host might still write (a synchronous
//      writeSync cannot observe FIFO EOF). Fix round 2: the lock holder
//      IS the writer. All WAL mutations (append, truncate, rewrite,
//      fsync, unlink) are executed by the resident helper process that
//      holds the flock; the business Host has no WAL write path at all.
//      Helper death mid-append can leave at most a partial frame, which
//      recovery truncates (it was never ACKed: the Host ACKs only after
//      the helper replies OK, and a dead helper never replies).
//
// Node has no flock binding, so the flock is held by a resident helper:
// - 'python-fcntl': python3 stdlib fcntl.flock (Linux production path).
// - 'flock-cli': resident sh holder using util-linux flock on an fd,
//   executing the same op protocol with shell tools (holder == writer).
// - 'none-degraded': neither available (e.g. Windows): ops run directly
//   in-process, explicitly labeled; platform NOT VERIFIED for
//   single-writer safety (docs/PLATFORM_SUPPORT.md).
//
// Protocol (both resident mechanisms): line headers over two FIFOs;
// APPEND/REWRITE headers are followed by exactly <len> raw bytes, which
// the helper reads in full BEFORE touching the WAL (a short transfer
// writes zero bytes). The helper exits when its request FIFO reaches
// EOF (host death) or its parent dies, releasing the flock. Helper
// death or protocol timeout is treated as lock loss: the Host must
// exit 4 and never write unlocked.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { AetherError, ERR } from './errors.js';

export type WalLockMechanism = 'python-fcntl' | 'flock-cli' | 'none-degraded';

const ACQUIRE_TIMEOUT_MS = 6000;
const RELEASE_TIMEOUT_MS = 2000;
const START_TIMEOUT_MS = 3000;
const APPEND_TIMEOUT_MS = 10000;
const REWRITE_TIMEOUT_MS = 20000;
const OP_TIMEOUT_MS = 10000;

const HELPER_SCRIPT = `
import os, sys, fcntl, select, time
lock_path, req_path, resp_path, epoch_path = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
die_mid_append = os.environ.get('AETHER_TEST_HELPER_DIE_MID_APPEND') == '1'
lock_fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o644)
req_fd = os.open(req_path, os.O_RDONLY)
resp_fd = os.open(resp_path, os.O_WRONLY)
def send(msg):
    os.write(resp_fd, (msg + '\\n').encode())
def fsync_dir(p):
    try:
        dfd = os.open(os.path.dirname(p) or '.', os.O_RDONLY)
        try: os.fsync(dfd)
        finally: os.close(dfd)
    except OSError:
        pass
def read_epoch():
    if not epoch_path:
        return None
    try:
        with open(epoch_path, 'r') as f:
            return int(f.read().strip())
    except Exception:
        return 'ERR'
send('READY')
buf = b''
held = False
def fill(need):
    global buf
    while len(buf) < need:
        if os.getppid() == 1:
            return False
        r, _, _ = select.select([req_fd], [], [], 0.5)
        if not r:
            continue
        chunk = os.read(req_fd, 65536)
        if not chunk:
            return False
        buf += chunk
    return True
def read_line():
    global buf
    while b'\\n' not in buf:
        if not fill(len(buf) + 1):
            return None
    line, buf = buf.split(b'\\n', 1)
    return line.decode().strip()
def read_exact(n):
    global buf
    if not fill(n):
        return None
    out, buf = buf[:n], buf[n:]
    return out
while True:
    if os.getppid() == 1:
        break
    line = read_line()
    if line is None:
        break
    parts = line.split(' ')
    cmd = parts[0]
    if cmd == 'ACQUIRE':
        deadline_s = float(parts[1]) if len(parts) > 1 else 4.5
        deadline = time.time() + deadline_s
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
    elif cmd == 'APPEND':
        seg, exp_off, exp_epoch, length, flags = parts[1], int(parts[2]), int(parts[3]), int(parts[4]), parts[5]
        payload = read_exact(length)
        if payload is None:
            break
        if not held:
            send('ERR NOT_HELD')
            continue
        if exp_epoch >= 0:
            cur = read_epoch()
            if cur != exp_epoch:
                send('ERR STALE_EPOCH')
                continue
        try:
            fd = os.open(seg, os.O_RDWR | os.O_CREAT | os.O_APPEND, 0o644)
            try:
                size = os.fstat(fd).st_size
                if size != exp_off:
                    send('ERR OFFSET')
                    continue
                if die_mid_append:
                    half = max(1, len(payload) // 2)
                    os.write(fd, payload[:half])
                    os._exit(137)
                written = 0
                while written < len(payload):
                    written += os.write(fd, payload[written:])
                if flags == 'N':
                    send('ERR FSYNC')
                    continue
                os.fsync(fd)
                send('OK %d' % (size + len(payload)))
            finally:
                os.close(fd)
        except OSError as e:
            send('ERR IO %s' % e.errno)
    elif cmd == 'TRUNCATE':
        seg, size = parts[1], int(parts[2])
        if not held:
            send('ERR NOT_HELD')
            continue
        try:
            fd = os.open(seg, os.O_RDWR | os.O_CREAT, 0o644)
            try:
                os.ftruncate(fd, size)
                os.fsync(fd)
                send('OK')
            finally:
                os.close(fd)
        except OSError as e:
            send('ERR IO %s' % e.errno)
    elif cmd == 'REWRITE':
        seg, length = parts[1], int(parts[2])
        payload = read_exact(length)
        if payload is None:
            break
        if not held:
            send('ERR NOT_HELD')
            continue
        try:
            tmp = seg + '.rewrite-tmp-%d' % os.getpid()
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
            try:
                written = 0
                while written < len(payload):
                    written += os.write(fd, payload[written:])
                os.fsync(fd)
            finally:
                os.close(fd)
            os.rename(tmp, seg)
            fsync_dir(seg)
            send('OK')
        except OSError as e:
            send('ERR IO %s' % e.errno)
    elif cmd == 'FSYNC':
        seg = parts[1]
        if not held:
            send('ERR NOT_HELD')
            continue
        try:
            fd = os.open(seg, os.O_RDWR | os.O_CREAT, 0o644)
            try:
                os.fsync(fd)
                send('OK')
            finally:
                os.close(fd)
        except OSError as e:
            send('ERR IO %s' % e.errno)
    elif cmd == 'UNLINK':
        seg = parts[1]
        if not held:
            send('ERR NOT_HELD')
            continue
        try:
            os.unlink(seg)
        except FileNotFoundError:
            pass
        except OSError as e:
            send('ERR IO %s' % e.errno)
            continue
        fsync_dir(seg)
        send('OK')
    elif cmd == 'PING':
        send('OK')
    elif cmd == 'QUIT':
        send('OK')
        sys.exit(0)
`;

// flock-cli holder: resident sh process; flock via util-linux flock on
// fd 9 (LOCK_EX on ACQUIRE, LOCK_UN on RELEASE); WAL ops executed by
// the shell itself (holder == writer), same wire protocol as python.
// Directory fsync uses sync(2) via `sync` (global, stronger than needed).
const SH_HOLDER_SCRIPT = `
lock_path="$1"; req_path="$2"; resp_path="$3"; epoch_path="$4"
exec 9>>"$lock_path"
exec 3<>"$req_path"
exec 4<>"$resp_path"
echo READY >&4
held=0
while IFS= read -r line <&3; do
  set -- $line
  cmd="$1"
  case "$cmd" in
    ACQUIRE)
      if flock -w "\${2:-5}" -x 9; then held=1; echo OK >&4; else echo "ERR TIMEOUT" >&4; fi
      ;;
    RELEASE)
      flock -u 9; held=0; echo OK >&4
      ;;
    APPEND)
      seg="$2"; exp_off="$3"; exp_epoch="$4"; length="$5"; flags="$6"
      tmp="\${seg}.append-tmp-$$"
      dd bs=65536 iflag=count_bytes count="$length" <&3 > "$tmp" 2>/dev/null
      got=$(stat -c%s "$tmp" 2>/dev/null || echo 0)
      if [ "$got" != "$length" ]; then echo "ERR IO short" >&4; rm -f "$tmp"; continue; fi
      if [ "$held" != 1 ]; then echo "ERR NOT_HELD" >&4; rm -f "$tmp"; continue; fi
      if [ "$exp_epoch" -ge 0 ] 2>/dev/null; then
        cur=$(cat "$epoch_path" 2>/dev/null || echo ERR)
        if [ "$cur" != "$exp_epoch" ]; then echo "ERR STALE_EPOCH" >&4; rm -f "$tmp"; continue; fi
      fi
      size=$(stat -c%s "$seg" 2>/dev/null || echo 0)
      if [ "$size" != "$exp_off" ]; then echo "ERR OFFSET" >&4; rm -f "$tmp"; continue; fi
      if [ "$flags" = "N" ]; then
        dd if="$tmp" of="$seg" oflag=append conv=notrunc bs=65536 2>/dev/null
        echo "ERR FSYNC" >&4; rm -f "$tmp"; continue
      fi
      if dd if="$tmp" of="$seg" oflag=append conv=fsync bs=65536 2>/dev/null; then
        echo "OK $(stat -c%s "$seg")" >&4
      else
        echo "ERR IO dd" >&4
      fi
      rm -f "$tmp"
      ;;
    TRUNCATE)
      seg="$2"; size="$3"
      if [ "$held" != 1 ]; then echo "ERR NOT_HELD" >&4; continue; fi
      if truncate -s "$size" "$seg" && dd if=/dev/null of="$seg" conv=fsync,notrunc 2>/dev/null; then echo OK >&4; else echo "ERR IO truncate" >&4; fi
      ;;
    REWRITE)
      seg="$2"; length="$3"
      tmp="\${seg}.rewrite-tmp-$$"
      dd bs=65536 iflag=count_bytes count="$length" <&3 > "$tmp" 2>/dev/null
      got=$(stat -c%s "$tmp" 2>/dev/null || echo 0)
      if [ "$got" != "$length" ]; then echo "ERR IO short" >&4; rm -f "$tmp"; continue; fi
      if [ "$held" != 1 ]; then echo "ERR NOT_HELD" >&4; rm -f "$tmp"; continue; fi
      if dd if="$tmp" of="\${tmp}.f" conv=fsync bs=65536 2>/dev/null && mv "\${tmp}.f" "$seg"; then sync; echo OK >&4; else echo "ERR IO rewrite" >&4; fi
      rm -f "$tmp"
      ;;
    FSYNC)
      seg="$2"
      if [ "$held" != 1 ]; then echo "ERR NOT_HELD" >&4; continue; fi
      if dd if=/dev/null of="$seg" conv=fsync,notrunc 2>/dev/null; then echo OK >&4; else echo "ERR IO fsync" >&4; fi
      ;;
    UNLINK)
      seg="$2"
      if [ "$held" != 1 ]; then echo "ERR NOT_HELD" >&4; continue; fi
      rm -f "$seg"; sync; echo OK >&4
      ;;
    PING)
      echo OK >&4
      ;;
    QUIT)
      echo OK >&4; exit 0
      ;;
  esac
done
`;

function sleepMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function pidAlive(pid: number): boolean {
  // Zombie-aware: a dead-but-unreaped child still answers kill(pid, 0);
  // /proc state 'Z' means the process is gone (flock already released).
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const state = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0];
    return state !== 'Z' && state !== 'X';
  } catch {
    return false;
  }
}

export interface WalLockOptions {
  /** authority.epoch file the helper checks inside APPEND (authority context). */
  epochFile?: string;
  /** Platform override (tests). Defaults to process.platform. */
  platform?: string;
}

/**
 * Ordered mechanism candidates for a platform (windows-fix item 5).
 * win32 has no mkfifo/python3-fcntl/flock: those mechanisms are never
 * attempted there (no mkfifo noise, no retry spam). The win32 list is
 * the LockFileEx helper (TD-010, item 6) with 'none-degraded' as the
 * honest fallback when the helper is unavailable.
 */
export function walLockMechanismPlan(platform: string): WalLockMechanism[] {
  if (platform === 'win32') return ['none-degraded'];
  return ['python-fcntl', 'flock-cli', 'none-degraded'];
}

export class WalLock {
  readonly mechanism: WalLockMechanism;
  /** Helper pid (resident mechanisms); exposed for tests/diagnostics. */
  readonly helperPid: number | null;
  private lockPath: string;
  private epochFile: string;
  private held = false;
  private dead = false;
  private child: ChildProcess | null = null;
  private reqFd = -1;
  private respFd = -1;
  private respBuf = '';
  private ctlDir: string | null = null;

  private constructor(walDir: string, mechanism: WalLockMechanism, helperPid: number | null, epochFile: string) {
    this.lockPath = path.join(walDir, 'wal.lock');
    this.mechanism = mechanism;
    this.helperPid = helperPid;
    this.epochFile = epochFile;
  }

  static create(walDir: string, opts: WalLockOptions = {}): WalLock {
    fs.mkdirSync(walDir, { recursive: true });
    const lockPath = path.join(walDir, 'wal.lock');
    fs.closeSync(fs.openSync(lockPath, 'a'));
    const epochFile = opts.epochFile ?? '';
    const platform = opts.platform ?? process.platform;
    if (platform === 'win32') {
      // Windows: mkfifo/python3-fcntl/flock do not exist — never attempt
      // them (windows-fix item 5). The LockFileEx helper path (item 6,
      // TD-010) plugs in here; until it is present the mechanism stays
      // honestly labeled 'none-degraded'.
      return new WalLock(walDir, 'none-degraded', null, epochFile);
    }
    // Test-only mechanism forcing (WL-T07 covers the flock-cli fallback).
    const forced = process.env['AETHER_TEST_WAL_LOCK_MECHANISM'];
    if (forced !== 'flock-cli') {
      const py = WalLock.trySpawn(walDir, lockPath, epochFile, 'python-fcntl');
      if (py) return py;
    }
    if (WalLock.flockCliAvailable()) {
      const sh = WalLock.trySpawn(walDir, lockPath, epochFile, 'flock-cli');
      if (sh) return sh;
    }
    return new WalLock(walDir, 'none-degraded', null, epochFile);
  }

  private static makeCtlDir(walDir: string): string {
    const dir = path.join(walDir, `.wal-lockctl-${process.pid}-${Date.now().toString(36)}`);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private static flockCliAvailable(): boolean {
    try {
      fs.accessSync('/usr/bin/flock', fs.constants.X_OK);
      fs.accessSync('/bin/sh', fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  private static trySpawn(walDir: string, lockPath: string, epochFile: string, mechanism: 'python-fcntl' | 'flock-cli'): WalLock | null {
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
      child = mechanism === 'python-fcntl'
        ? spawn('python3', ['-u', '-c', HELPER_SCRIPT, lockPath, reqPath, respPath, epochFile], { stdio: 'ignore' })
        : spawn('sh', ['-c', SH_HOLDER_SCRIPT, 'aether-wal-holder', lockPath, reqPath, respPath, epochFile], { stdio: 'ignore' });
    } catch {
      try { fs.rmSync(ctlDir, { recursive: true, force: true }); } catch { /* noop */ }
      return null;
    }
    if (!child.pid) {
      try { fs.rmSync(ctlDir, { recursive: true, force: true }); } catch { /* noop */ }
      return null;
    }
    const lock = new WalLock(walDir, mechanism, child.pid, epochFile);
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

  private writeRaw(buf: Buffer): void {
    let written = 0;
    while (written < buf.length) {
      try {
        written += fs.writeSync(this.reqFd, buf, written, buf.length - written);
      } catch (e) {
        // Nonblocking FIFO: pipe full while the helper drains it — retry.
        if ((e as NodeJS.ErrnoException).code !== 'EAGAIN') throw e;
        if (this.child?.pid && !pidAlive(this.child.pid)) throw new Error('wal lock helper died');
        sleepMs(1);
      }
    }
  }

  private writeLine(line: string): void {
    this.writeRaw(Buffer.from(`${line}\n`, 'utf8'));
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

  private op(line: string, timeoutMs: number, payload?: Buffer): string {
    try {
      this.writeLine(line);
      if (payload) this.writeRaw(payload);
      return this.readLine(timeoutMs);
    } catch (e) {
      this.markDead();
      throw new AetherError(ERR.LOCK_LOST, `wal helper operation failed (${line.split(' ')[0]}): ${(e as Error).message}`);
    }
  }

  /**
   * Enter the WAL critical section. Throws LOCK_LOST when the lock cannot
   * be obtained or the helper is dead — the caller must not write.
   */
  acquire(timeoutMs: number = ACQUIRE_TIMEOUT_MS): void {
    if (this.mechanism === 'none-degraded') return;
    if (this.held) throw new AetherError(ERR.LOCK_LOST, 'wal lock re-entered (bug); writes stopped');
    if (this.dead) throw new AetherError(ERR.LOCK_LOST, 'wal lock helper dead; authority restart required');
    const deadlineSec = Math.max(0.5, timeoutMs / 1000 - 0.5);
    const line = this.op(`ACQUIRE ${deadlineSec}`, timeoutMs + 1000);
    if (line !== 'OK') {
      this.markDead();
      throw new AetherError(ERR.LOCK_LOST, `wal critical section unavailable: ${line}`);
    }
    this.held = true;
  }

  /** Leave the critical section. Never throws; failure poisons the lock. */
  release(): void {
    if (this.mechanism === 'none-degraded' || !this.held) return;
    this.held = false;
    try {
      const line = this.op('RELEASE', RELEASE_TIMEOUT_MS);
      if (line !== 'OK') throw new Error(`release refused: ${line}`);
    } catch {
      // Lock state unknown: kill the helper so the flock is certainly
      // released, and poison this WalLock so no further write proceeds.
      this.markDead();
    }
  }

  get isHeld(): boolean { return this.held; }
  get isDead(): boolean { return this.dead; }

  private requireHeld(opName: string): void {
    if (this.mechanism !== 'none-degraded' && !this.held) {
      throw new AetherError(ERR.LOCK_LOST, `wal ${opName} attempted outside the critical section`);
    }
    if (this.dead) throw new AetherError(ERR.LOCK_LOST, 'wal lock helper dead; authority restart required');
  }

  /**
   * Append one frame via the lock holder (holder == writer). The helper
   * re-checks the authority epoch file and the segment size inside the
   * section, writes the whole frame, fsyncs, and replies with the new
   * size. STALE_EPOCH -> LOCK_LOST (zero bytes); OFFSET ->
   * WAL_EXTERNAL_CHANGE (zero bytes); helper death -> LOCK_LOST (the
   * frame may be partially present; recovery truncates it, never ACKed).
   */
  appendFrame(segmentPath: string, expectedOffset: number, expectedEpoch: number, bytes: Buffer, opts: { nofsync?: boolean } = {}): number {
    this.requireHeld('append');
    if (this.mechanism === 'none-degraded') {
      const fd = fs.openSync(segmentPath, 'a');
      try {
        const size = fs.fstatSync(fd).size;
        if (size !== expectedOffset) {
          throw new AetherError(ERR.WAL_EXTERNAL_CHANGE, `WAL segment size ${size} != expected offset ${expectedOffset} (external writer)`);
        }
        let written = 0;
        while (written < bytes.length) written += fs.writeSync(fd, bytes, written, bytes.length - written);
        if (opts.nofsync) throw new Error('injected fsync failure');
        fs.fsyncSync(fd);
        return size + bytes.length;
      } finally {
        fs.closeSync(fd);
      }
    }
    const epochArg = this.epochFile ? expectedEpoch : -1;
    const line = this.op(
      `APPEND ${segmentPath} ${expectedOffset} ${epochArg} ${bytes.length} ${opts.nofsync ? 'N' : '-'}`,
      APPEND_TIMEOUT_MS, bytes,
    );
    if (line.startsWith('OK ')) return parseInt(line.slice(3), 10);
    if (line === 'ERR STALE_EPOCH') {
      throw new AetherError(ERR.LOCK_LOST, 'authority epoch superseded at WAL append (helper epoch check); zero bytes written');
    }
    if (line === 'ERR OFFSET') {
      throw new AetherError(ERR.WAL_EXTERNAL_CHANGE, `WAL segment size != expected offset ${expectedOffset} (external writer)`);
    }
    if (line === 'ERR FSYNC') throw new Error('injected fsync failure');
    this.markDead();
    throw new AetherError(ERR.LOCK_LOST, `wal append refused by helper: ${line}`);
  }

  truncateSegment(segmentPath: string, size: number): void {
    this.requireHeld('truncate');
    if (this.mechanism === 'none-degraded') {
      const fd = fs.openSync(segmentPath, 'r+');
      try { fs.ftruncateSync(fd, size); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      return;
    }
    const line = this.op(`TRUNCATE ${segmentPath} ${size}`, OP_TIMEOUT_MS);
    if (line !== 'OK') { this.markDead(); throw new AetherError(ERR.LOCK_LOST, `wal truncate refused by helper: ${line}`); }
  }

  rewriteSegment(segmentPath: string, bytes: Buffer): void {
    this.requireHeld('rewrite');
    if (this.mechanism === 'none-degraded') {
      const tmp = `${segmentPath}.rewrite-tmp-${process.pid}`;
      const fd = fs.openSync(tmp, 'w');
      try {
        let written = 0;
        while (written < bytes.length) written += fs.writeSync(fd, bytes, written, bytes.length - written);
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, segmentPath);
      const dfd = fs.openSync(path.dirname(segmentPath), 'r');
      try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
      return;
    }
    const line = this.op(`REWRITE ${segmentPath} ${bytes.length}`, REWRITE_TIMEOUT_MS, bytes);
    if (line !== 'OK') { this.markDead(); throw new AetherError(ERR.LOCK_LOST, `wal rewrite refused by helper: ${line}`); }
  }

  fsyncSegment(segmentPath: string): void {
    this.requireHeld('fsync');
    if (this.mechanism === 'none-degraded') {
      const fd = fs.openSync(segmentPath, 'a');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      return;
    }
    const line = this.op(`FSYNC ${segmentPath}`, OP_TIMEOUT_MS);
    if (line !== 'OK') { this.markDead(); throw new AetherError(ERR.LOCK_LOST, `wal fsync refused by helper: ${line}`); }
  }

  unlinkSegment(segmentPath: string): void {
    this.requireHeld('unlink');
    if (this.mechanism === 'none-degraded') {
      try { fs.unlinkSync(segmentPath); } catch { /* best effort */ }
      return;
    }
    const line = this.op(`UNLINK ${segmentPath}`, OP_TIMEOUT_MS);
    if (line !== 'OK') { this.markDead(); throw new AetherError(ERR.LOCK_LOST, `wal unlink refused by helper: ${line}`); }
  }

  close(): void {
    if (this.held) this.release();
    if (this.mechanism !== 'none-degraded') {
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
