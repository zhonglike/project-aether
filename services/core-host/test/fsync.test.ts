// WIN-FIX-2: fsync on a read-only fd throws EPERM on Windows
// (FlushFileBuffers needs a write-capable handle) and killed the Host.
// fsyncFileDurable opens read-write, retries the known-benign win32
// EPERM once on a fresh handle, and keeps every other failure fatal.
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fsyncFileDurable } from '../src/lock.js';

function eperm(): NodeJS.ErrnoException {
  const e = new Error('operation not permitted, fsync') as NodeJS.ErrnoException;
  e.code = 'EPERM';
  return e;
}

describe('fsyncFileDurable (WIN-FIX-2)', () => {
  it('opens read-write (r+) so the handle is flushable on win32', () => {
    const flags: string[] = [];
    fsyncFileDurable('/tmp/whatever', {
      platform: 'win32',
      openSync: (_p, f) => { flags.push(f); return 42; },
      fsyncSync: () => undefined,
      closeSync: () => undefined,
    });
    expect(flags).toEqual(['r+']);
  });

  it('win32 EPERM once: retries on a fresh r+ handle and succeeds', () => {
    let calls = 0;
    const flags: string[] = [];
    fsyncFileDurable('/tmp/whatever', {
      platform: 'win32',
      openSync: (_p, f) => { flags.push(f); return 42; },
      fsyncSync: () => { calls += 1; if (calls === 1) throw eperm(); },
      closeSync: () => undefined,
    });
    expect(calls).toBe(2);
    expect(flags).toEqual(['r+', 'r+']);
  });

  it('win32 EPERM twice: real durability failure propagates (never swallowed)', () => {
    expect(() => fsyncFileDurable('/tmp/whatever', {
      platform: 'win32',
      openSync: () => 42,
      fsyncSync: () => { throw eperm(); },
      closeSync: () => undefined,
    })).toThrowError(/operation not permitted/);
  });

  it('linux EPERM: fatal immediately, no retry, no weakening', () => {
    let calls = 0;
    expect(() => fsyncFileDurable('/tmp/whatever', {
      platform: 'linux',
      openSync: () => 42,
      fsyncSync: () => { calls += 1; throw eperm(); },
      closeSync: () => undefined,
    })).toThrowError(/operation not permitted/);
    expect(calls).toBe(1);
  });

  it('linux EIO: fatal', () => {
    const eio = new Error('input/output error, fsync') as NodeJS.ErrnoException;
    eio.code = 'EIO';
    expect(() => fsyncFileDurable('/tmp/whatever', {
      platform: 'linux',
      openSync: () => 42,
      fsyncSync: () => { throw eio; },
      closeSync: () => undefined,
    })).toThrowError(/input\/output/);
  });

  it('real file: fsyncs an existing file on this platform', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-fsync-'));
    try {
      const p = path.join(dir, 'authority.epoch');
      fs.writeFileSync(p, '7');
      expect(() => fsyncFileDurable(p)).not.toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
