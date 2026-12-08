// Mock win32 LockFileEx LOCK-ONLY helper for Linux protocol tests
// (TD-010, GPT review #22 design). Mirrors
// tools/winlock/winlock-helper.ps1: the helper ONLY holds the OS
// lock — it never receives or executes WAL write ops.
//
// Protocol (stdin/stdout lines):
//   -> READY <pid> <startTime>            (identity: pid+starttime)
//   ACQUIRE <deadlineSec> <epoch>         -> OK <epoch> | ERR TIMEOUT
//   STATUS                                -> OK HELD <epoch> <pid> <startTime>
//                                            | OK FREE -1 <pid> <startTime>
//   RELEASE                               -> OK
//   QUIT                                  -> OK, exit 0
//   anything else (incl. APPEND/...)      -> ERR UNKNOWN
// Stdin EOF (host death) exits the helper and frees the lock — no
// residual authority. Exclusion is simulated with an O_EXCL claim
// file carrying owner pid+starttime; a claim whose owner process is
// dead is stealable (emulating kernel release on process death).
//
// Test hooks (env):
//   MOCK_OPLOG=<path>          append every received command word
//   MOCK_IDENTITY_FLIP=1       STATUS startTime changes after 1st reply
//   MOCK_EXIT_AFTER_ACQUIRE=1  exit(3) right after ACQUIRE OK
// Args: -LockFile <path> -EpochFile <path> (powershell-style).
import * as fs from 'node:fs';

const argv = process.argv.slice(2);
function arg(name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : '';
}
const lockPath = arg('-LockFile');
const claimPath = lockPath + '.mocklock';
const startTime = String(Date.now());
const oplog = process.env.MOCK_OPLOG || '';
const flipIdentity = process.env.MOCK_IDENTITY_FLIP === '1';
const exitAfterAcquire = process.env.MOCK_EXIT_AFTER_ACQUIRE === '1';
const hangStatus = process.env.MOCK_HANG_STATUS === '1';

let buf = Buffer.alloc(0);
let held = false;
let boundEpoch = -1;
let statusCount = 0;

function send(msg) { fs.writeSync(1, msg + '\n'); }
function logOp(cmd) {
  if (oplog) { try { fs.appendFileSync(oplog, cmd + '\n'); } catch { /* noop */ } }
}
function currentStartTime() {
  return flipIdentity && statusCount > 1 ? String(Number(startTime) + 1) : startTime;
}
function fill(need) {
  while (buf.length < need) {
    const chunk = Buffer.alloc(65536);
    let n = 0;
    try { n = fs.readSync(0, chunk, 0, chunk.length, null); } catch { return false; }
    if (n <= 0) return false;
    buf = Buffer.concat([buf, chunk.subarray(0, n)]);
  }
  return true;
}
function readLine() {
  for (;;) {
    const nl = buf.indexOf(0x0a);
    if (nl >= 0) {
      const line = buf.subarray(0, nl).toString('utf8').trim();
      buf = buf.subarray(nl + 1);
      return line;
    }
    if (!fill(buf.length + 1)) return null;
  }
}
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function ownerAlive() {
  try {
    const owner = JSON.parse(fs.readFileSync(claimPath, 'utf8'));
    if (owner.pid === process.pid) return true;
    try { process.kill(owner.pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
  } catch { return false; }
}
function tryClaim() {
  try {
    const fd = fs.openSync(claimPath, 'wx');
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, startTime }));
    fs.closeSync(fd);
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') return false;
    if (!ownerAlive()) {
      try { fs.unlinkSync(claimPath); } catch { return false; }
      return tryClaim();
    }
    return false;
  }
}
function releaseClaim() {
  if (!held) return;
  try {
    const owner = JSON.parse(fs.readFileSync(claimPath, 'utf8'));
    if (owner.pid === process.pid && owner.startTime === startTime) fs.unlinkSync(claimPath);
  } catch { /* noop */ }
  held = false;
  boundEpoch = -1;
}

send(`READY ${process.pid} ${startTime}`);
for (;;) {
  const line = readLine();
  if (line === null) break; // host death / IPC disconnect: exit, lock freed
  const parts = line.split(' ');
  const cmd = parts[0];
  logOp(cmd);
  if (cmd === 'ACQUIRE') {
    const epoch = parseInt(parts[2] ?? '-1', 10);
    if (held) { send(`OK ${boundEpoch}`); continue; }
    const deadline = Date.now() + parseFloat(parts[1] ?? '4.5') * 1000;
    let ok = false;
    while (Date.now() < deadline) {
      if (tryClaim()) { ok = true; break; }
      sleepSync(2);
    }
    if (ok) {
      held = true;
      boundEpoch = epoch;
      send(`OK ${boundEpoch}`);
      if (exitAfterAcquire) process.exit(3);
    } else {
      send('ERR TIMEOUT');
    }
  } else if (cmd === 'REBIND') {
    if (!held) { send('ERR NOT_HELD'); continue; }
    boundEpoch = parseInt(parts[1] ?? '-1', 10);
    send(`OK ${boundEpoch}`);
  } else if (cmd === 'STATUS') {
    if (hangStatus) { for (;;) sleepSync(1000); } // never replies: bridge timeout test
    statusCount++;
    if (held) send(`OK HELD ${boundEpoch} ${process.pid} ${currentStartTime()}`);
    else send(`OK FREE -1 ${process.pid} ${currentStartTime()}`);
  } else if (cmd === 'RELEASE') {
    releaseClaim();
    send('OK');
  } else if (cmd === 'QUIT') {
    send('OK');
    releaseClaim();
    process.exit(0);
  } else {
    send('ERR UNKNOWN');
  }
}
releaseClaim();
process.exit(0);
