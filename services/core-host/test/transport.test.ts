// WIN-FIX-3: transport resolution + endpoint forms.
import { describe, it, expect } from 'vitest';
import { formatTcpEndpoint, isTcpEndpoint, parseTcpEndpoint, resolveTransport } from '../src/transport.js';

describe('resolveTransport', () => {
  it('defaults: win32 -> tcp, linux/darwin -> unix', () => {
    expect(resolveTransport({ platform: 'win32', env: {} })).toBe('tcp');
    expect(resolveTransport({ platform: 'linux', env: {} })).toBe('unix');
    expect(resolveTransport({ platform: 'darwin', env: {} })).toBe('unix');
  });

  it('env forces tcp on Linux (test/debug path)', () => {
    expect(resolveTransport({ platform: 'linux', env: { AETHER_IPC_TRANSPORT: 'tcp' } })).toBe('tcp');
    expect(resolveTransport({ platform: 'win32', env: { AETHER_IPC_TRANSPORT: 'unix' } })).toBe('unix');
  });

  it('explicit arg wins over env and platform; garbage falls through', () => {
    expect(resolveTransport({ platform: 'linux', env: { AETHER_IPC_TRANSPORT: 'unix' }, arg: 'tcp' })).toBe('tcp');
    expect(resolveTransport({ platform: 'linux', env: {}, arg: 'bogus' })).toBe('unix');
    expect(resolveTransport({ platform: 'win32', env: { AETHER_IPC_TRANSPORT: 'bogus' } })).toBe('tcp');
  });
});

describe('tcp endpoint forms', () => {
  it('formats and parses round-trip', () => {
    expect(formatTcpEndpoint(51234)).toBe('tcp://127.0.0.1:51234');
    expect(parseTcpEndpoint('tcp://127.0.0.1:51234')).toEqual({ host: '127.0.0.1', port: 51234 });
    expect(isTcpEndpoint('tcp://127.0.0.1:1')).toBe(true);
  });

  it('rejects unix paths and malformed tcp endpoints', () => {
    expect(parseTcpEndpoint('/tmp/aether/scene.sock')).toBeNull();
    expect(isTcpEndpoint('/tmp/aether/scene.sock')).toBe(false);
    expect(parseTcpEndpoint('tcp://127.0.0.1:0')).toBeNull();
    expect(parseTcpEndpoint('tcp://127.0.0.1:99999')).toBeNull();
    expect(parseTcpEndpoint('tcp://127.0.0.1')).toBeNull();
    expect(parseTcpEndpoint('tcp://127.0.0.1:abc')).toBeNull();
  });
});
