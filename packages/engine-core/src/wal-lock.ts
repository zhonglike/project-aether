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
// - 'win32-lockfile': Windows LockFileEx LOCK-ONLY helper
//   (tools/winlock/winlock-helper.ps1, PowerShell + .NET
//   FileStream.Lock). Per GPT review #22 (binding design correction),
//   the Windows helper only holds the OS lock — it never executes WAL
//   mutations or writes authoritative state (unlike Linux
//   holder==writer). The TS Host submits write intent, validates the
//   epoch, and appends itself only while the helper is alive, the
//   lock-held attestation matches (pid+starttime identity, epoch
//   binding), and fencing checks pass before AND after the append.
//   Helper death/disconnect immediately disqualifies the Host
//   (LOCK_LOST) with NO unlocked fallback. Implemented +
//   protocol-tested against a mock helper on Linux. Real-Windows
//   step-4 run (tongyong, 2026-12-09) exposed a transport bug
//   (numeric-fd pipe driving is impossible on Windows); the win32
//   transport is now a worker-thread async bridge (see
//   Win32HelperBridge). TD-010 closes only on a passing step-4
//   re-run on real Windows.
// - 'none-degraded': no holder available: ops run directly in-process,
//   explicitly labeled; platform NOT VERIFIED for single-writer safety
//   (docs/PLATFORM_SUPPORT.md). On win32 this also keeps concurrent
//   export allocation fail-closed (build-export TD-010 gate).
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
import { spawn, spawnSync, execSync, type ChildProcess } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { AetherError, ERR } from './errors.js';

export type WalLockMechanism = 'python-fcntl' | 'flock-cli' | 'win32-lockfile' | 'none-degraded';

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
    // No /proc (win32): fall back to signal-0 probing.
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'EPERM';
    }
  }
}

// ---------------------------------------------------------------------
// win32 helper transport: worker-thread async bridge (TD-010 step 4
// fix, tongyong real-Windows evidence 2026-12-09).
//
// The original transport drove the helper's stdio pipes synchronously
// through numeric file descriptors (stream.fd / _handle.fd +
// fs.readSync/writeSync). On Windows, Node/libuv pipe handles expose
// NO numeric fd (diag: stdin fd -1, stdout fd -1), so trySpawnWin32
// always threw 'helper pipe fds unavailable' and WalLock degraded to
// 'none-degraded' on real Windows — invisible on Linux, where POSIX
// pipes do have fds.
//
// Fix: a worker thread owns the helper child process and its stdio
// streams (async IO, works on every platform). The main thread keeps
// the existing synchronous op protocol: it copies one request line
// into a SharedArrayBuffer, flips the control word, and Atomics.wait
// for the response line. Fencing order is unchanged (the main thread
// still performs fence -> append -> fence synchronously; the bridge
// only moves bytes). Helper death is detected by the worker (child
// 'exit' -> control state DEAD + notify) and, belt-and-braces, by the
// main thread polling pidAlive(helperPid) between wait slices — the
// worker thread runs independently of the blocked main thread, so
// death surfaces within one slice. Every wait is deadline-bounded;
// timeouts throw and the caller poisons the lock (markDead), which
// terminates the worker and kills the helper. The helper wire
// protocol (READY/ACQUIRE/STATUS/RELEASE/QUIT lines) is unchanged.
// ---------------------------------------------------------------------

const BRIDGE_CTRL_BYTES = 64;
const BRIDGE_REQ_CAP = 65536;
const BRIDGE_RESP_CAP = 65536;
// Control word (Int32Array index 0): 0 idle, 1 request pending,
// 2 response ready, 3 helper dead, 4 terminate worker.
// ctrl[1] = request byte length, ctrl[2] = response byte length,
// ctrl[3] = helper pid (set by the worker at spawn).

const WIN_BRIDGE_WORKER = `
const { workerData } = require('worker_threads');
const { spawn } = require('child_process');
const sab = workerData.sab;
const ctrl = new Int32Array(sab, 0, 8);
const reqBuf = new Uint8Array(sab, ${BRIDGE_CTRL_BYTES}, ${BRIDGE_REQ_CAP});
const respBuf = new Uint8Array(sab, ${BRIDGE_CTRL_BYTES + BRIDGE_REQ_CAP}, ${BRIDGE_RESP_CAP});
const dec = new TextDecoder();
const enc = new TextEncoder();
let child = null;
let lineBuf = '';
const lineQueue = [];
let lineWaiter = null;
let childDead = false;
function setState(v) { Atomics.store(ctrl, 0, v); Atomics.notify(ctrl, 0); }
function markDead() { if (!childDead) { childDead = true; setState(3); } }
function deliverLine(line) {
  if (lineWaiter) { const w = lineWaiter; lineWaiter = null; w(line); }
  else lineQueue.push(line);
}
function nextLine(timeoutMs) {
  if (lineQueue.length) return Promise.resolve(lineQueue.shift());
  if (childDead) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => { lineWaiter = null; resolve(null); }, timeoutMs);
    lineWaiter = (line) => { clearTimeout(timer); resolve(line); };
  });
}
function respond(line) {
  const bytes = enc.encode(line);
  const n = Math.min(bytes.length, respBuf.length);
  respBuf.set(bytes.subarray(0, n));
  Atomics.store(ctrl, 2, n);
  setState(2);
}
async function main() {
  try {
    child = spawn(workerData.command, workerData.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  } catch { markDead(); return; }
  if (!child.pid || !child.stdin || !child.stdout) { markDead(); return; }
  Atomics.store(ctrl, 3, child.pid);
  child.stderr.on('data', () => {});
  child.stdout.on('data', (chunk) => {
    lineBuf += chunk.toString('utf8');
    let nl;
    while ((nl = lineBuf.indexOf('\\n')) >= 0) {
      const line = lineBuf.slice(0, nl).trim();
      lineBuf = lineBuf.slice(nl + 1);
      if (line) deliverLine(line);
    }
  });
  child.on('exit', () => { markDead(); if (lineWaiter) { const w = lineWaiter; lineWaiter = null; w(null); } });
  child.on('error', () => markDead());
  child.stdin.on('error', () => markDead());
  // Handshake: first helper line is delivered as the first response.
  const ready = await nextLine(30000);
  if (ready === null) { markDead(); return; }
  respond(ready);
  for (;;) {
    // Poll for a request without blocking this thread's event loop
    // (stdout 'data' events must keep flowing).
    while (Atomics.load(ctrl, 0) === 0) {
      if (childDead) return;
      await new Promise((r) => setTimeout(r, 1));
    }
    const state = Atomics.load(ctrl, 0);
    if (state === 3 || state === 4) return;
    if (state !== 1) continue;
    const len = Atomics.load(ctrl, 1);
    const line = dec.decode(reqBuf.subarray(0, len));
    try { child.stdin.write(line + '\\n'); } catch { markDead(); return; }
    const resp = await nextLine(60000);
    if (resp === null) { markDead(); return; }
    respond(resp);
    if (line === 'QUIT') {
      try { child.kill(); } catch {}
      return;
    }
  }
}
main().catch(() => markDead());
`;

/** Synchronous request/response bridge to the win32 helper (worker-owned). */
class Win32HelperBridge {
  readonly helperPid: number;
  readonly handshakeLine: string;
  private worker: Worker;
  private ctrl: Int32Array;
  private reqBuf: Uint8Array;
  private respBuf: Uint8Array;
  private terminated = false;

  private constructor(worker: Worker, sab: SharedArrayBuffer, helperPid: number, handshakeLine: string) {
    this.worker = worker;
    this.ctrl = new Int32Array(sab, 0, 8);
    this.reqBuf = new Uint8Array(sab, BRIDGE_CTRL_BYTES, BRIDGE_REQ_CAP);
    this.respBuf = new Uint8Array(sab, BRIDGE_CTRL_BYTES + BRIDGE_REQ_CAP, BRIDGE_RESP_CAP);
    this.helperPid = helperPid;
    this.handshakeLine = handshakeLine;
  }

  /** Spawn worker + helper and consume the READY handshake. Throws on failure. */
  static start(command: string, args: string[], timeoutMs: number): Win32HelperBridge {
    const sab = new SharedArrayBuffer(BRIDGE_CTRL_BYTES + BRIDGE_REQ_CAP + BRIDGE_RESP_CAP);
    const ctrl = new Int32Array(sab, 0, 8);
    const worker = new Worker(WIN_BRIDGE_WORKER, { eval: true, workerData: { command, args, sab } });
    // Prevent an unhandled worker error from crashing the Host before
    // the synchronous wait loop observes the dead state.
    worker.on('error', () => { Atomics.store(ctrl, 0, 3); Atomics.notify(ctrl, 0); });
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const state = Atomics.load(ctrl, 0);
      if (state === 2) {
        const len = Atomics.load(ctrl, 2);
        const resp = new Uint8Array(sab, BRIDGE_CTRL_BYTES + BRIDGE_REQ_CAP, BRIDGE_RESP_CAP);
        const line = new TextDecoder().decode(resp.subarray(0, len));
        const helperPid = Atomics.load(ctrl, 3);
        Atomics.store(ctrl, 0, 0);
        return new Win32HelperBridge(worker, sab, helperPid, line);
      }
      if (state === 3) {
        void worker.terminate();
        throw new Error('win32 helper died during startup');
      }
      if (Date.now() >= deadline) {
        void worker.terminate();
        throw new Error('win32 helper startup timeout');
      }
      Atomics.wait(ctrl, 0, state, 50);
    }
  }

  /** One synchronous line request/response. Throws on timeout / helper death. */
  request(line: string, timeoutMs: number): string {
    if (this.terminated) throw new Error('wal lock helper died');
    if (Atomics.load(this.ctrl, 0) === 3) throw new Error('wal lock helper died');
    const bytes = new TextEncoder().encode(line);
    if (bytes.length > this.reqBuf.length) throw new Error('win32 helper request too large');
    this.reqBuf.set(bytes);
    Atomics.store(this.ctrl, 1, bytes.length);
    Atomics.store(this.ctrl, 0, 1);
    Atomics.notify(this.ctrl, 0);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const state = Atomics.load(this.ctrl, 0);
      if (state === 2) {
        const len = Atomics.load(this.ctrl, 2);
        const out = new TextDecoder().decode(this.respBuf.subarray(0, len));
        Atomics.store(this.ctrl, 0, 0);
        return out;
      }
      if (state === 3) throw new Error('wal lock helper died');
      if (this.helperPid > 0 && !pidAlive(this.helperPid)) {
        Atomics.store(this.ctrl, 0, 3);
        throw new Error('wal lock helper died');
      }
      if (Date.now() >= deadline) throw new Error('wal lock helper response timeout');
      Atomics.wait(this.ctrl, 0, state, 50);
    }
  }

  /** Terminate the worker and kill the helper (lock certainly released). */
  terminate(): void {
    if (this.terminated) return;
    this.terminated = true;
    try { Atomics.store(this.ctrl, 0, 4); Atomics.notify(this.ctrl, 0); } catch { /* noop */ }
    if (this.helperPid > 0) {
      try { process.kill(this.helperPid, 'SIGKILL'); } catch { /* gone */ }
    }
    void this.worker.terminate();
  }
}

export interface WalLockOptions {
  /** authority.epoch file the helper checks inside APPEND (authority context). */
  epochFile?: string;
  /** Platform override (tests). Defaults to process.platform. */
  platform?: string;
  /** Explicit win32 helper command (tests inject a mock helper). */
  winHelper?: { command: string; args: string[] };
  /** Explicit winlock-helper.ps1 path (skips candidate search). */
  winHelperScript?: string;
}

/**
 * Ordered mechanism candidates for a platform (windows-fix item 5).
 * win32 has no mkfifo/python3-fcntl/flock: those mechanisms are never
 * attempted there (no mkfifo noise, no retry spam). The win32 list is
 * the LockFileEx helper (TD-010, item 6) with 'none-degraded' as the
 * honest fallback when the helper is unavailable.
 */
export function walLockMechanismPlan(platform: string): WalLockMechanism[] {
  if (platform === 'win32') return ['win32-lockfile', 'none-degraded'];
  return ['python-fcntl', 'flock-cli', 'none-degraded'];
}

/** Candidate locations for tools/winlock/winlock-helper.ps1. */
export function winHelperScriptCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  if (env['AETHER_WINLOCK_HELPER']) out.push(env['AETHER_WINLOCK_HELPER']);
  // packages/engine-core/src -> repo root is three levels up.
  // fileURLToPath (not URL.pathname): on win32 pathname carries a
  // leading slash that produced 'C:\C:\...' double-drive candidates
  // (TD-010 step-4 real-Windows evidence).
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    out.push(path.resolve(here, '..', '..', '..', 'tools', 'winlock', 'winlock-helper.ps1'));
  } catch { /* import.meta unavailable in some bundlers */ }
  out.push(path.join(process.cwd(), 'tools', 'winlock', 'winlock-helper.ps1'));
  return out;
}

export interface WinHelperProbe {
  available: boolean;
  command?: string;
  args?: string[];
  reason: string;
}

let powershellProbeCache: boolean | null = null;

function powershellAvailable(): boolean {
  if (powershellProbeCache !== null) return powershellProbeCache;
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', 'exit 0'], { timeout: 8000, stdio: 'ignore' });
    powershellProbeCache = r.status === 0;
  } catch {
    powershellProbeCache = false;
  }
  return powershellProbeCache;
}

/**
 * Probe for the win32 LockFileEx helper (TD-010). An explicit helper
 * command (tests / deployment override) is trusted as-is; otherwise
 * powershell.exe must answer and the helper script must exist. Any
 * miss yields available=false and the caller degrades honestly to
 * 'none-degraded' (concurrent export allocation stays fail-closed).
 */
export function probeWinHelper(opts: WalLockOptions = {}): WinHelperProbe {
  if (opts.winHelper) {
    return { available: true, command: opts.winHelper.command, args: opts.winHelper.args, reason: 'explicit helper command' };
  }
  const script = opts.winHelperScript ?? winHelperScriptCandidates().find((p) => {
    try { return fs.statSync(p).isFile(); } catch { return false; }
  });
  if (!script) return { available: false, reason: 'winlock-helper.ps1 not found in candidate paths' };
  try {
    if (!fs.statSync(script).isFile()) return { available: false, reason: `winlock-helper.ps1 not found: ${script}` };
  } catch {
    return { available: false, reason: `winlock-helper.ps1 not found: ${script}` };
  }
  if (!powershellAvailable()) return { available: false, reason: 'powershell.exe probe failed' };
  return {
    available: true,
    command: 'powershell.exe',
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
    reason: `helper script ${script}`,
  };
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
  /** 'fifo' (Linux helpers) or 'bridge' (win32 helper via worker bridge). */
  private transport: 'fifo' | 'bridge' = 'fifo';
  private bridge: Win32HelperBridge | null = null;
  /** win32 helper identity (pid + starttime; never pid alone, #22). */
  private helperIdentity: { pid: number; startTime: string } | null = null;
  /** Epoch bound at win32 ACQUIRE (lock-held attestation). */
  private boundEpoch: number | null = null;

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
      // them (windows-fix item 5). LockFileEx holder==writer helper
      // (item 6, TD-010): spawn via powershell when the probe passes;
      // otherwise degrade honestly to 'none-degraded' (concurrent
      // export allocation stays fail-closed via the TD-010 gate).
      const win = WalLock.trySpawnWin32(walDir, lockPath, epochFile, opts);
      if (win) return win;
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

  /**
   * Spawn the win32 LockFileEx helper (TD-010) through the worker
   * bridge (see Win32HelperBridge: Windows pipe handles have no
   * numeric fd, so the helper's stdio is owned by a worker thread
   * doing async IO while this thread keeps the synchronous op
   * protocol). Any probe/handshake failure returns null and the
   * caller degrades to 'none-degraded' — never a silent unlocked
   * claim of safety.
   */
  private static trySpawnWin32(walDir: string, lockPath: string, epochFile: string, opts: WalLockOptions): WalLock | null {
    const probe = probeWinHelper(opts);
    if (!probe.available || !probe.command) return null;
    let bridge: Win32HelperBridge;
    try {
      bridge = Win32HelperBridge.start(
        probe.command,
        [...(probe.args ?? []), '-LockFile', lockPath, '-EpochFile', epochFile],
        START_TIMEOUT_MS,
      );
    } catch {
      return null;
    }
    const lock = new WalLock(walDir, 'win32-lockfile', bridge.helperPid, epochFile);
    lock.transport = 'bridge';
    lock.bridge = bridge;
    try {
      // Handshake: READY <pid> <startTime> — identity is pid+starttime,
      // never pid alone (PID-reuse guard, review #22).
      const m = /^READY (\d+) (\S+)$/.exec(bridge.handshakeLine);
      if (!m) throw new Error(`win32 helper handshake failed: ${bridge.handshakeLine}`);
      lock.helperIdentity = { pid: parseInt(m[1]!, 10), startTime: m[2]! };
      if (lock.helperIdentity.pid !== bridge.helperPid) throw new Error('win32 helper identity pid mismatch');
      return lock;
    } catch {
      bridge.terminate();
      return null;
    }
  }

  private closeFds(): void {
    if (this.transport === 'bridge') {
      this.bridge?.terminate();
      this.bridge = null;
      return;
    }
    for (const fd of [this.reqFd, this.respFd]) {
      if (fd >= 0) { try { fs.closeSync(fd); } catch { /* noop */ } }
    }
    this.reqFd = -1;
    this.respFd = -1;
  }

  private killHelper(): void {
    if (this.bridge) {
      this.bridge.terminate();
      this.bridge = null;
    }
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
      if (this.bridge) {
        // win32 lock-only protocol is line-only (no payloads; WAL
        // mutations run in-process under fences).
        if (payload) throw new Error('win32 helper protocol carries no payloads');
        return this.bridge.request(line, timeoutMs);
      }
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
    if (this.mechanism === 'win32-lockfile') {
      // Lock-only helper (#22): bind the current authority epoch into
      // the lock-held attestation. Reply: OK <boundEpoch>.
      // Takeover order acquires the WAL section BEFORE epoch++
      // (review #5), so at this point the epoch file may be missing
      // (fresh scene) or still hold the predecessor epoch. Bind what
      // is readable (-1 when missing/unreadable); the caller rebinds
      // to the advanced epoch via bindEpoch() after epoch++ and
      // before any write. A corrupt epoch file still fails closed:
      // bindEpoch requires the file to equal the target epoch.
      const read = this.epochFile ? this.readEpochFile() : -1;
      const epochArg = read === 'ERR' ? -1 : read;
      const line = this.op(`ACQUIRE ${deadlineSec} ${epochArg}`, timeoutMs + 1000);
      const m = /^OK (-?\d+)$/.exec(line);
      if (!m || parseInt(m[1]!, 10) !== epochArg) {
        this.markDead();
        throw new AetherError(ERR.LOCK_LOST, `wal critical section unavailable: ${line}`);
      }
      this.boundEpoch = epochArg;
      this.held = true;
      return;
    }
    const line = this.op(`ACQUIRE ${deadlineSec}`, timeoutMs + 1000);
    if (line !== 'OK') {
      this.markDead();
      throw new AetherError(ERR.LOCK_LOST, `wal critical section unavailable: ${line}`);
    }
    this.held = true;
  }

  /**
   * Rebind the win32 lock-held attestation to the advanced authority
   * epoch (takeover order: WAL section acquired -> epoch++ -> rebind
   * -> recovery/writes). No-op for other mechanisms and when the
   * section is not held (the next acquire binds from the epoch file
   * directly). Safety: the helper must attest HELD with the current
   * bound epoch and the exact handshake identity, the epoch file
   * must already equal the target, and the target must advance
   * monotonically. A stale Host cannot rebind its way back: epoch++
   * only happens under the authority flock + WAL section, so a
   * successor's advance implies this Host's helper no longer holds
   * the lock (STATUS FREE) or is dead — both fail here with
   * LOCK_LOST and zero writes.
   */
  bindEpoch(epoch: number): void {
    if (this.mechanism !== 'win32-lockfile' || !this.held) return;
    if (this.dead) throw new AetherError(ERR.LOCK_LOST, 'wal lock helper dead; authority restart required');
    if (epoch === this.boundEpoch) return;
    const fail = (msg: string): never => {
      this.markDead();
      throw new AetherError(ERR.LOCK_LOST, msg);
    };
    if (!Number.isInteger(epoch) || epoch < 0 || (this.boundEpoch !== null && this.boundEpoch >= 0 && epoch <= this.boundEpoch)) {
      fail(`win32 epoch rebind not monotonic: ${this.boundEpoch} -> ${epoch}`);
    }
    if (this.epochFile && this.readEpochFile() !== epoch) {
      fail('authority epoch file does not match rebind target; writes stopped');
    }
    const line = this.op('STATUS', OP_TIMEOUT_MS);
    const m = /^OK (HELD|FREE) (-?\d+) (\d+) (\S+)$/.exec(line);
    if (!m) fail(`win32 lock attestation malformed at rebind: ${line}`);
    const [, state, epochStr, pidStr, startTime] = m!;
    if (!this.helperIdentity || parseInt(pidStr!, 10) !== this.helperIdentity.pid || startTime !== this.helperIdentity.startTime) {
      fail('win32 helper identity mismatch at rebind (possible PID reuse); write qualification revoked');
    }
    if (state !== 'HELD' || parseInt(epochStr!, 10) !== this.boundEpoch) {
      fail(`win32 lock not held for bound epoch at rebind: ${line}`);
    }
    const reply = this.op(`REBIND ${epoch}`, OP_TIMEOUT_MS);
    if (reply !== `OK ${epoch}`) fail(`win32 epoch rebind refused: ${reply}`);
    this.boundEpoch = epoch;
  }

  /** Read the authority epoch file (win32 fencing). 'ERR' on any failure. */
  private readEpochFile(): number | 'ERR' {
    try {
      const v = parseInt(fs.readFileSync(this.epochFile, 'utf8').trim(), 10);
      return Number.isInteger(v) ? v : 'ERR';
    } catch {
      return 'ERR';
    }
  }

  /**
   * win32 fencing check (#22): STATUS round-trip to the lock-only
   * helper. The reply must attest HELD with the bound epoch and the
   * exact helper identity (pid+starttime) from the handshake; the
   * authority epoch file must still equal the bound epoch (and the
   * caller's expected epoch when given). Any failure — helper death,
   * IPC disconnect, identity flip (PID reuse), epoch change —
   * immediately disqualifies this Host: markDead + LOCK_LOST, with
   * no unlocked fallback.
   */
  private fenceWin32(expectedEpoch?: number): void {
    const line = this.op('STATUS', OP_TIMEOUT_MS);
    const m = /^OK (HELD|FREE) (-?\d+) (\d+) (\S+)$/.exec(line);
    if (!m) {
      this.markDead();
      throw new AetherError(ERR.LOCK_LOST, `win32 lock attestation malformed: ${line}`);
    }
    const [, state, epochStr, pidStr, startTime] = m;
    if (!this.helperIdentity || parseInt(pidStr!, 10) !== this.helperIdentity.pid || startTime !== this.helperIdentity.startTime) {
      this.markDead();
      throw new AetherError(ERR.LOCK_LOST, 'win32 helper identity mismatch (possible PID reuse); write qualification revoked');
    }
    if (state !== 'HELD' || parseInt(epochStr!, 10) !== this.boundEpoch) {
      this.markDead();
      throw new AetherError(ERR.LOCK_LOST, `win32 lock not held for bound epoch: ${line}`);
    }
    if (this.epochFile) {
      const cur = this.readEpochFile();
      if (cur !== this.boundEpoch || (expectedEpoch !== undefined && cur !== expectedEpoch)) {
        this.markDead();
        throw new AetherError(ERR.LOCK_LOST, 'authority epoch changed; stale Host write qualification revoked');
      }
    } else if (expectedEpoch !== undefined && this.boundEpoch !== -1 && expectedEpoch !== this.boundEpoch) {
      this.markDead();
      throw new AetherError(ERR.LOCK_LOST, 'win32 bound epoch mismatch; write qualification revoked');
    }
  }

  /** Leave the critical section. Never throws; failure poisons the lock. */
  release(): void {
    if (this.mechanism === 'none-degraded' || !this.held) return;
    this.held = false;
    this.boundEpoch = null;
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
   * Append one frame. Linux mechanisms: via the lock holder
   * (holder == writer; helper epoch/offset checks inside the section,
   * STALE_EPOCH/OFFSET write zero bytes). win32-lockfile (#22): the
   * Host appends itself between STATUS fencing checks (attestation +
   * epoch before AND after); helper death/disconnect/epoch change
   * revokes write qualification with LOCK_LOST and no unlocked
   * fallback. Helper death mid-append may leave a partial frame;
   * recovery truncates it (never ACKed).
   */
  appendFrame(segmentPath: string, expectedOffset: number, expectedEpoch: number, bytes: Buffer, opts: { nofsync?: boolean } = {}): number {
    this.requireHeld('append');
    if (this.mechanism === 'win32-lockfile') {
      // Lock-only helper (#22): the Host appends itself, fenced by
      // attestation+epoch checks before AND after. A failed pre-fence
      // writes zero bytes; a failed post-fence revokes qualification
      // (the frame is never ACKed by the caller on LOCK_LOST).
      this.fenceWin32(expectedEpoch);
      const size = this.appendInProcess(segmentPath, expectedOffset, bytes, opts);
      this.fenceWin32(expectedEpoch);
      return size;
    }
    if (this.mechanism === 'none-degraded') {
      return this.appendInProcess(segmentPath, expectedOffset, bytes, opts);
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

  /** In-process append (none-degraded directly; win32 under fences). */
  private appendInProcess(segmentPath: string, expectedOffset: number, bytes: Buffer, opts: { nofsync?: boolean }): number {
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

  /** Run an in-process WAL mutation under win32 fences (#22). */
  private fencedWin32<T>(fn: () => T): T {
    this.fenceWin32();
    const out = fn();
    this.fenceWin32();
    return out;
  }

  truncateSegment(segmentPath: string, size: number): void {
    this.requireHeld('truncate');
    if (this.mechanism === 'win32-lockfile') {
      this.fencedWin32(() => {
        const fd = fs.openSync(segmentPath, 'r+');
        try { fs.ftruncateSync(fd, size); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      });
      return;
    }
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
    if (this.mechanism === 'win32-lockfile' || this.mechanism === 'none-degraded') {
      const doRewrite = (): void => {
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
      };
      if (this.mechanism === 'win32-lockfile') this.fencedWin32(doRewrite);
      else doRewrite();
      return;
    }
    const line = this.op(`REWRITE ${segmentPath} ${bytes.length}`, REWRITE_TIMEOUT_MS, bytes);
    if (line !== 'OK') { this.markDead(); throw new AetherError(ERR.LOCK_LOST, `wal rewrite refused by helper: ${line}`); }
  }

  fsyncSegment(segmentPath: string): void {
    this.requireHeld('fsync');
    if (this.mechanism === 'win32-lockfile' || this.mechanism === 'none-degraded') {
      const doFsync = (): void => {
        const fd = fs.openSync(segmentPath, 'a');
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      };
      if (this.mechanism === 'win32-lockfile') this.fencedWin32(doFsync);
      else doFsync();
      return;
    }
    const line = this.op(`FSYNC ${segmentPath}`, OP_TIMEOUT_MS);
    if (line !== 'OK') { this.markDead(); throw new AetherError(ERR.LOCK_LOST, `wal fsync refused by helper: ${line}`); }
  }

  unlinkSegment(segmentPath: string): void {
    this.requireHeld('unlink');
    if (this.mechanism === 'win32-lockfile' || this.mechanism === 'none-degraded') {
      const doUnlink = (): void => { try { fs.unlinkSync(segmentPath); } catch { /* best effort */ } };
      if (this.mechanism === 'win32-lockfile') this.fencedWin32(doUnlink);
      else doUnlink();
      return;
    }
    const line = this.op(`UNLINK ${segmentPath}`, OP_TIMEOUT_MS);
    if (line !== 'OK') { this.markDead(); throw new AetherError(ERR.LOCK_LOST, `wal unlink refused by helper: ${line}`); }
  }

  close(): void {
    if (this.held) this.release();
    if (this.mechanism !== 'none-degraded') {
      try {
        if (this.bridge) this.bridge.request('QUIT', RELEASE_TIMEOUT_MS);
        else this.writeLine('QUIT');
      } catch { /* helper may be gone */ }
      this.killHelper();
      this.closeFds();
    }
    if (this.ctlDir) {
      try { fs.rmSync(this.ctlDir, { recursive: true, force: true }); } catch { /* noop */ }
      this.ctlDir = null;
    }
  }
}
