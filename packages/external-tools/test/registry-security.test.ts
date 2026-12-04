// M38 registry + security-boundary tests.
// Evidence categories: REAL LOCAL TOOL EXECUTION (ffmpeg/python3 probes),
// synthetic attack fixtures (traversal/symlink/injection attempts).
import { describe, expect, it, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ToolRegistry, createTransports } from '../src/registry.js';
import { buildToolEnv, collectOutputs, redactLog, resolveInside } from '../src/security.js';
import { ToolError } from '../src/types.js';

const ASSETS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');

let dir: string;
let registry: ToolRegistry;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m38-reg-'));
  registry = new ToolRegistry({
    dir: path.join(dir, 'registry'),
    transports: createTransports({ assetsDir: ASSETS_DIR }),
    configDirs: [path.join(dir, 'config')],
  });
});

describe('M38 tool registry', () => {
  it('M38-T20: real probes report ffmpeg available and a missing tool unavailable', async () => {
    const ffmpeg = await registry.probe('ffmpeg');
    expect(ffmpeg.status).toBe('available');
    expect(ffmpeg.version).toBeTruthy();
    expect(ffmpeg.capabilities).toContain('transcode-wav');

    const missing = await registry.register({
      id: 'no-such-tool',
      displayName: 'Missing Tool',
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'aether-definitely-not-installed-xyz',
      operations: [],
    });
    expect(missing.status).toBe('unavailable');
    expect(missing.probeDetail).toContain('not found');
  });

  it('M38-T21: Blender probe is honest about the environment', async () => {
    const blender = await registry.probe('blender');
    if (blender.status === 'unavailable') {
      expect(blender.probeDetail).toContain('not found');
      expect(blender.definition.supportLevel).toBe('file-exchange');
    } else {
      expect(blender.version).toBeTruthy();
    }
  });

  it('M38-T22: version outside the declared range is incompatible', async () => {
    const record = await registry.register({
      id: 'ffmpeg-future',
      displayName: 'FFmpeg (future only)',
      transport: 'cli',
      supportLevel: 'verified',
      executable: 'ffmpeg',
      versionArgs: ['-version'],
      minVersion: '999.0',
      operations: [],
    });
    expect(record.status).toBe('incompatible');
    expect(record.probeDetail).toContain('below minimum');
  });

  it('M38-T23: registry persistence detects tampering', () => {
    const file = path.join(dir, 'registry', 'registry.json');
    const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as { payload: { records: unknown[] } };
    doc.payload.records.push({ definition: { id: 'evil' } });
    fs.writeFileSync(file, JSON.stringify(doc));
    expect(() => new ToolRegistry({
      dir: path.join(dir, 'registry'),
      transports: createTransports({ assetsDir: ASSETS_DIR }),
    })).toThrowError(/integrity/);
  });

  it('M38-T24: discovery loads *.tool.json definitions and probes them', async () => {
    const configDir = path.join(dir, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'echo.tool.json'), JSON.stringify({
      id: 'echo-tool',
      displayName: 'Echo Tool',
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'node',
      versionArgs: ['--version'],
      operations: [{ id: 'echo', description: 'echo', inputKinds: [], outputKinds: ['data'], argsTemplate: ['-e', 'process.exit(0)'] }],
    }));
    fs.writeFileSync(path.join(configDir, 'broken.tool.json'), '{not json');
    const result = await registry.discover();
    expect(result.discovered).toContain('echo-tool');
    expect(result.errors.some((e) => e.includes('broken.tool.json'))).toBe(true);
    const echo = registry.get('echo-tool')!;
    expect(echo.source).toBe('discovered');
    expect(echo.status).toBe('available');
  });

  it('M38-T25: invalid definitions are rejected', async () => {
    await expect(registry.register({
      id: 'Bad ID!',
      displayName: 'Bad',
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'node',
      operations: [],
    })).rejects.toThrowError(ToolError);
    await expect(registry.register({
      id: 'shell-y',
      displayName: 'Shell',
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'node; rm -rf /',
      operations: [],
    })).rejects.toThrowError(/metacharacters/);
  });
});

describe('M38 security primitives', () => {
  it('M38-T26: sandbox paths reject traversal, absolutes, and symlinks', () => {
    const root = path.join(dir, 'sandbox');
    fs.mkdirSync(root, { recursive: true });
    expect(resolveInside(root, 'a/b.txt')).toBe(path.join(root, 'a', 'b.txt'));
    expect(() => resolveInside(root, '../escape.txt')).toThrowError(/escapes sandbox/);
    expect(() => resolveInside(root, '/etc/passwd')).toThrowError(/absolute/);
    expect(() => resolveInside(root, 'a/../../escape.txt')).toThrowError(/escapes sandbox/);
    fs.symlinkSync('/etc', path.join(root, 'link'));
    expect(() => resolveInside(root, 'link/passwd')).toThrowError(/symlink/);
  });

  it('M38-T27: tool environment never carries credential-shaped variables', () => {
    process.env['AETHER_TEST_API_KEY'] = 'super-secret-value';
    process.env['AETHER_TEST_PLAIN'] = 'plain-value';
    try {
      const env = buildToolEnv(['AETHER_TEST_API_KEY', 'AETHER_TEST_PLAIN']);
      expect(env['AETHER_TEST_API_KEY']).toBeUndefined();
      expect(env['AETHER_TEST_PLAIN']).toBe('plain-value');
      expect(Object.values(env)).not.toContain('super-secret-value');
    } finally {
      delete process.env['AETHER_TEST_API_KEY'];
      delete process.env['AETHER_TEST_PLAIN'];
    }
  });

  it('M38-T28: logs are redacted', () => {
    const log = redactLog('Authorization: Bearer abcdefgh12345678\napi_key=xyz-secret-123\nurl https://x.test/?token=tok123&ok=1');
    expect(log).not.toContain('abcdefgh12345678');
    expect(log).not.toContain('xyz-secret-123');
    expect(log).not.toContain('tok123');
    expect(log).toContain('[REDACTED]');
  });

  it('M38-T29: output collection rejects symlinks and oversize payloads', () => {
    const out = path.join(dir, 'out');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'ok.bin'), 'hello');
    fs.symlinkSync(path.join(out, 'ok.bin'), path.join(out, 'link.bin'));
    expect(() => collectOutputs(out, { timeoutMs: 1000, maxOutputBytes: 1024, maxOutputFiles: 10, maxLogBytes: 1024, retryDelayMs: 10 }))
      .toThrowError(/symlink/);
    fs.rmSync(path.join(out, 'link.bin'));
    fs.writeFileSync(path.join(out, 'big.bin'), Buffer.alloc(2048));
    expect(() => collectOutputs(out, { timeoutMs: 1000, maxOutputBytes: 1024, maxOutputFiles: 10, maxLogBytes: 1024, retryDelayMs: 10 }))
      .toThrowError(/exceeds/);
  });
});
