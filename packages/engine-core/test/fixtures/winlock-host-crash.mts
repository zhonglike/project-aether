// Host-crash fixture (TD-010 #22): create a win32 WalLock against the
// mock helper, acquire, signal readiness via a file, then die WITHOUT
// close()/release() — simulating Host process death. The helper must
// observe stdin EOF, exit, and free the lock (no residual authority).
// Usage: tsx winlock-host-crash.mts <walDir> <mockPath> <readyFile>
import * as fs from 'node:fs';
import { WalLock } from '../../src/node.js';

const [walDir, mockPath, readyFile] = process.argv.slice(2);
const lock = WalLock.create(walDir!, {
  platform: 'win32',
  winHelper: { command: process.execPath, args: [mockPath!] },
});
lock.acquire(5000);
fs.writeFileSync(readyFile!, JSON.stringify({ hostPid: process.pid, helperPid: lock.helperPid }));
// Crash: hard exit, no cleanup handlers run for the lock.
process.exit(1);
