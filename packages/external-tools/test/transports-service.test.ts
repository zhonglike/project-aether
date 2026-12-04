// M38 transport + service + governance tests.
// Evidence categories: REAL LOCAL TOOL EXECUTION (ffmpeg, python3, node
// scripts, local HTTP server, local MCP stdio server), RECORDED MCP replay,
// synthetic attack/defect fixtures.
import { describe, expect, it, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LibraryStore } from '@aether/asset-library';
import { layerFromCatalog, type LicenseRecord } from '@aether/engine-core';
import { MeshBuilder, writeGlb, type MeshData } from '@aether/modeling';
import { ToolRegistry, createTransports } from '../src/registry.js';
import { ExternalToolService } from '../src/service.js';
import { sha256Hex } from '../src/security.js';
import type { ToolTask } from '../src/types.js';

const ASSETS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');
const SRC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

let dir: string;
let library: LibraryStore;
let registry: ToolRegistry;
let service: ExternalToolService;
let storedBytes: Map<string, Uint8Array>;

function cc0(): LicenseRecord {
  return {
    asset: layerFromCatalog('CC0-1.0'),
    author: 'Test',
    sourceUrl: 'https://example.org/test',
    acquiredAt: '2026-12-04T00:00:00.000Z',
    modificationHistory: [],
  };
}

function importInput(bytes: Uint8Array, name: string): string {
  const outcome = library.importAsset(bytes, name, { license: cc0(), sourceKind: 'local' });
  if (!outcome.ok || !outcome.entry) throw new Error(`input import failed: ${outcome.error}`);
  storedBytes.set(outcome.entry.assetId, bytes);
  return outcome.entry.assetId;
}

function boxGlb(): Uint8Array {
  const b = new MeshBuilder();
  b.beginSolid('box');
  b.beginGroup('box', 0);
  b.box(0, 0.5, 0, 1, 1, 1);
  const mesh = b.build('box', [{ name: 'plain', baseColor: [1, 1, 1, 1], metallic: 0, roughness: 1 }]);
  return writeGlb(mesh);
}

function defectiveGlb(): Uint8Array {
  const b = new MeshBuilder();
  b.beginSolid('box');
  b.beginGroup('box', 0);
  b.box(0, 0.5, 0, 1, 1, 1);
  const mesh: MeshData = b.build('broken', [{ name: 'plain', baseColor: [1, 1, 1, 1], metallic: 0, roughness: 1 }]);
  mesh.indices = mesh.indices.subarray(0, 30);
  mesh.groups[0]!.triangleCount = 10;
  mesh.solids![0]!.triangleCount = 10;
  return writeGlb(mesh);
}

function objCube(yBase = 0): Uint8Array {
  const y0 = yBase, y1 = yBase + 1;
  const obj = [
    'o cube',
    `v -0.5 ${y0} -0.5`, `v 0.5 ${y0} -0.5`, `v 0.5 ${y1} -0.5`, `v -0.5 ${y1} -0.5`,
    `v -0.5 ${y0} 0.5`, `v 0.5 ${y0} 0.5`, `v 0.5 ${y1} 0.5`, `v -0.5 ${y1} 0.5`,
    'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1',
    'vn 0 0 1', 'vn 0 0 -1', 'vn 1 0 0', 'vn -1 0 0', 'vn 0 1 0', 'vn 0 -1 0',
    'usemtl plain',
    'f 5/1/1 6/2/1 7/3/1 8/4/1',
    'f 2/1/2 1/2/2 4/3/2 3/4/2',
    'f 6/1/3 2/2/3 3/3/3 7/4/3',
    'f 1/1/4 5/2/4 8/3/4 4/4/4',
    'f 8/1/5 7/2/5 3/3/5 4/4/5',
    'f 1/1/6 2/2/6 6/3/6 5/4/6',
  ].join('\n');
  return new TextEncoder().encode(obj);
}

async function waitFor(taskId: string, timeoutMs = 20000): Promise<ToolTask> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const task = service.getTask(taskId)!;
    if (task.status === 'succeeded' || task.status === 'failed' || task.status === 'cancelled') return task;
    if (Date.now() > deadline) throw new Error(`task ${taskId} stuck in ${task.status}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function writeScript(name: string, code: string): string {
  const p = path.join(dir, name);
  fs.writeFileSync(p, code);
  return p;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m38-'));
  library = new LibraryStore(path.join(dir, 'scene'));
  storedBytes = new Map();
  const transports = createTransports({ assetsDir: ASSETS_DIR, pollMs: 50 });
  registry = new ToolRegistry({ dir: path.join(dir, 'registry'), transports });
  service = new ExternalToolService({
    dir: path.join(dir, 'tools'),
    registry,
    transports,
    library,
    readAssetBytes: (id) => storedBytes.get(id),
    limits: { timeoutMs: 15000, retryDelayMs: 50 },
  });
});

describe('M38 CLI transport (real local execution)', () => {
  it('M38-T30: ffmpeg transcodes a real WAV through governance', async () => {
    await registry.probe('ffmpeg');
    const wavPath = path.join(dir, 'tone.wav');
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', '-ar', '8000', '-ac', '1', '-acodec', 'pcm_u8', wavPath], { stdio: 'ignore' });
    const inputId = importInput(fs.readFileSync(wavPath), 'tone.wav');
    const before = library.list().length;
    const { task } = service.createTask({
      toolId: 'ffmpeg',
      operationId: 'transcode-wav',
      inputs: [{ assetId: inputId, role: 'input', name: 'tone.wav' }],
    });
    const done = await waitFor(task.taskId);
    expect(done.status).toBe('succeeded');
    expect(done.evidenceClass).toBe('local-real');
    expect(done.outputs).toHaveLength(1);
    expect(done.outputs[0]!.menu).toBe('unverified');
    expect(library.list().length).toBe(before + 1);
    const entry = library.get(done.outputs[0]!.assetId)!;
    expect(entry.sourceKind).toBe('external-tool');
    const meta = entry.metadata['externalTool'] as { toolId: string; outputHash: string };
    expect(meta.toolId).toBe('ffmpeg');
    expect(meta.outputHash).toBe(entry.contentHash);
  }, 30000);

  it('M38-T31: python3 obj-to-glb converts and passes the M36 gate', async () => {
    await registry.probe('python3');
    const inputId = importInput(objCube(), 'cube.obj');
    const { task } = service.createTask({
      toolId: 'python3',
      operationId: 'obj-to-glb',
      inputs: [{ assetId: inputId, role: 'input', name: 'cube.obj' }],
    });
    const done = await waitFor(task.taskId);
    expect(done.status).toBe('succeeded');
    const entry = library.get(done.outputs[0]!.assetId)!;
    expect(entry.format).toBe('glb');
    const quality = entry.metadata['quality'] as { reportHash: string; verdict: string };
    expect(quality.verdict).toBe('pass');
    expect(quality.reportHash).toBeTruthy();
  }, 30000);

  it('M38-T32: shell metacharacters in params stay inert; credentials stay out of env', async () => {
    const evil = path.join(dir, 'pwned.txt');
    const script = writeScript('echo-tool.mjs', `
import * as fs from 'node:fs';
const payload = process.argv[2];
const out = process.argv[3];
fs.writeFileSync(out, JSON.stringify({ payload, secret: process.env.AETHER_TEST_API_KEY ?? 'absent' }));
`);
    process.env['AETHER_TEST_API_KEY'] = 'should-not-leak';
    try {
      await registry.register({
        id: 'echo-tool',
        displayName: 'Echo Tool',
        transport: 'cli',
        supportLevel: 'partial',
        executable: 'node',
        versionArgs: ['--version'],
        envAllowlist: ['AETHER_TEST_API_KEY'],
        operations: [{
          id: 'echo', description: 'echo', inputKinds: [], outputKinds: ['data'],
          argsTemplate: [script, '{param:payload}', '{output}'], defaultOutputName: 'echo.json',
        }],
      });
      const { task } = service.createTask({
        toolId: 'echo-tool',
        operationId: 'echo',
        params: { payload: `x; touch ${evil} && echo hacked` },
      });
      const done = await waitFor(task.taskId);
      expect(done.status).toBe('succeeded');
      expect(fs.existsSync(evil)).toBe(false);
      const entry = library.get(done.outputs[0]!.assetId)!;
      const staged = done.stagedOutputs[0]!;
      const parsed = JSON.parse(fs.readFileSync(staged.path, 'utf8')) as { payload: string; secret: string };
      expect(parsed.payload).toContain('touch');
      expect(parsed.secret).toBe('absent');
      expect(entry.name).toBe('echo.json');
    } finally {
      delete process.env['AETHER_TEST_API_KEY'];
    }
  }, 30000);

  it('M38-T33: timeout and cancel terminate tool processes', async () => {
    const script = writeScript('sleep-tool.mjs', `
import * as fs from 'node:fs';
fs.writeFileSync(process.argv[2], 'started');
setTimeout(() => fs.writeFileSync(process.argv[3], 'done'), 30000);
`);
    await registry.register({
      id: 'sleep-tool',
      displayName: 'Sleep Tool',
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'node',
      versionArgs: ['--version'],
      operations: [{
        id: 'sleep', description: 'sleep', inputKinds: [], outputKinds: ['data'],
        argsTemplate: [script, '{outputDir}/started.txt', '{output}'], defaultOutputName: 'done.txt',
      }],
    });
    const t1 = service.createTask({ toolId: 'sleep-tool', operationId: 'sleep', params: { timeoutMs: 400 }, maxAttempts: 1 }).task;
    const done1 = await waitFor(t1.taskId);
    expect(done1.status).toBe('failed');
    expect(done1.errorCode).toBe('TIMEOUT');

    const t2 = service.createTask({ toolId: 'sleep-tool', operationId: 'sleep', params: { timeoutMs: 30000 }, maxAttempts: 1 }).task;
    await new Promise((r) => setTimeout(r, 600));
    expect(service.cancel(t2.taskId).ok).toBe(true);
    const done2 = await waitFor(t2.taskId);
    expect(done2.status).toBe('cancelled');
  }, 30000);

  it('M38-T34: unavailable tool fails explicitly with zero library pollution', async () => {
    await registry.register({
      id: 'ghost-tool',
      displayName: 'Ghost',
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'aether-ghost-xyz',
      operations: [{ id: 'run', description: 'run', inputKinds: [], outputKinds: ['data'], argsTemplate: ['x'] }],
    });
    const before = library.list().length;
    const { task } = service.createTask({ toolId: 'ghost-tool', operationId: 'run' });
    const done = await waitFor(task.taskId);
    expect(done.status).toBe('failed');
    expect(done.errorCode).toBe('TOOL_UNAVAILABLE');
    expect(library.list().length).toBe(before);
  }, 30000);
});

describe('M38 governance chain', () => {
  it('M38-T35: defective model output rejects the task with zero pollution', async () => {
    const badPath = path.join(dir, 'bad.glb');
    fs.writeFileSync(badPath, defectiveGlb());
    const script = writeScript('copy-bad.mjs', `
import * as fs from 'node:fs';
fs.copyFileSync(process.argv[2], process.argv[3]);
fs.copyFileSync(process.argv[4], process.argv[5]);
`);
    const goodPath = path.join(dir, 'good.glb');
    fs.writeFileSync(goodPath, boxGlb());
    await registry.register({
      id: 'copy-tool',
      displayName: 'Copy Tool',
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'node',
      versionArgs: ['--version'],
      operations: [{
        id: 'copy-two', description: 'copy two outputs', inputKinds: [], outputKinds: ['model'],
        argsTemplate: [script, goodPath, '{outputDir}/good.glb', badPath, '{outputDir}/bad.glb'],
      }],
    });
    const before = library.list().length;
    const { task } = service.createTask({ toolId: 'copy-tool', operationId: 'copy-two' });
    const done = await waitFor(task.taskId);
    expect(done.status).toBe('failed');
    expect(done.errorCode).toBe('OUTPUT_INVALID');
    expect(done.error).toContain('quality gate');
    expect(library.list().length).toBe(before);
  }, 30000);

  it('M38-T36: declared tool license stays an unverified declaration in quarantine', async () => {
    const goodPath = path.join(dir, 'good2.glb');
    fs.writeFileSync(goodPath, boxGlb());
    const script = writeScript('copy-good.mjs', `
import * as fs from 'node:fs';
fs.copyFileSync(process.argv[2], process.argv[3]);
`);
    await registry.register({
      id: 'declared-tool',
      displayName: 'Declared Tool',
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'node',
      versionArgs: ['--version'],
      declaredLicenseId: 'CC-BY-4.0',
      operations: [{
        id: 'make', description: 'make', inputKinds: [], outputKinds: ['model'],
        argsTemplate: [script, goodPath, '{output}'], defaultOutputName: 'made.glb',
      }],
    });
    const { task } = service.createTask({ toolId: 'declared-tool', operationId: 'make' });
    const done = await waitFor(task.taskId);
    expect(done.status).toBe('succeeded');
    const entry = library.get(done.outputs[0]!.assetId)!;
    expect(library.menuOf(entry)).toBe('unverified');
    expect(entry.license.asset.licenseId).toBe('CC-BY-4.0');
    expect(entry.license.asset.verification).toBe('unverified');
    expect(entry.license.asset.verificationNote).toContain('declared by external tool');
  }, 30000);

  it('M38-T37: origin normalization is explicit and recorded', async () => {
    await registry.probe('python3');
    const inputId = importInput(objCube(5), 'offset.obj');
    const plain = service.createTask({
      toolId: 'python3', operationId: 'obj-to-glb',
      inputs: [{ assetId: inputId, role: 'input', name: 'offset.obj' }],
    }).task;
    const donePlain = await waitFor(plain.taskId);
    expect(donePlain.status).toBe('failed');
    expect(donePlain.error).toContain('origin');

    const normalized = service.createTask({
      toolId: 'python3', operationId: 'obj-to-glb',
      params: { normalizeOrigin: true },
      inputs: [{ assetId: inputId, role: 'input', name: 'offset.obj' }],
    }).task;
    const doneNorm = await waitFor(normalized.taskId);
    expect(doneNorm.status).toBe('succeeded');
    const entry = library.get(doneNorm.outputs[0]!.assetId)!;
    const meta = entry.metadata['externalTool'] as { transform?: string };
    expect(meta.transform).toContain('origin normalized');
  }, 30000);

  it('M38-T38: idempotency dedupes and conflicts are rejected', async () => {
    await registry.probe('python3');
    const inputId = importInput(objCube(), 'cube2.obj');
    const first = service.createTask({
      toolId: 'python3', operationId: 'inspect-model', idempotencyKey: 'key-1',
      inputs: [{ assetId: inputId, role: 'input', name: 'cube2.obj' }],
    });
    const second = service.createTask({
      toolId: 'python3', operationId: 'inspect-model', idempotencyKey: 'key-1',
      inputs: [{ assetId: inputId, role: 'input', name: 'cube2.obj' }],
    });
    expect(second.duplicate).toBe(true);
    expect(second.task.taskId).toBe(first.task.taskId);
    expect(() => service.createTask({
      toolId: 'python3', operationId: 'obj-to-glb', idempotencyKey: 'key-1',
      inputs: [{ assetId: inputId, role: 'input', name: 'cube2.obj' }],
    })).toThrowError(/different request/);
    const done = await waitFor(first.task.taskId);
    expect(done.status).toBe('succeeded');
  }, 30000);

  it('M38-T39: duplicate callbacks apply at most once', async () => {
    const { task } = service.createTask({ toolId: 'python3', operationId: 'inspect-model', inputs: [] });
    expect(service.handleCallback(task.taskId, 'cb-1').applied).toBe(true);
    expect(service.handleCallback(task.taskId, 'cb-1').applied).toBe(false);
    await waitFor(task.taskId);
  }, 30000);

  it('M38-T40: restart recovery fails exhausted running tasks explicitly', async () => {
    const script = writeScript('sleep2.mjs', `setTimeout(() => {}, 30000);`);
    await registry.register({
      id: 'sleep-tool-2',
      displayName: 'Sleep 2',
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'node',
      versionArgs: ['--version'],
      operations: [{
        id: 'sleep', description: 'sleep', inputKinds: [], outputKinds: ['data'],
        argsTemplate: [script], defaultOutputName: 'x.txt',
      }],
    });
    const { task } = service.createTask({ toolId: 'sleep-tool-2', operationId: 'sleep', maxAttempts: 1, params: { timeoutMs: 30000 } });
    await new Promise((r) => setTimeout(r, 600));
    expect(service.getTask(task.taskId)!.status).toBe('running');
    const transports = createTransports({ assetsDir: ASSETS_DIR });
    const restarted = new ExternalToolService({
      dir: path.join(dir, 'tools'),
      registry,
      transports,
      library,
      readAssetBytes: (id) => storedBytes.get(id),
    });
    const recovered = restarted.getTask(task.taskId)!;
    expect(recovered.status).toBe('failed');
    expect(recovered.errorCode).toBe('RECOVERED_EXHAUSTED');
    service.cancel(task.taskId);
    await waitFor(task.taskId);
  }, 30000);

  it('M38-T41: tool-suggested commands are gated and never executed', async () => {
    const evil = path.join(dir, 'suggested-pwned.txt');
    const script = writeScript('suggest.mjs', `
import * as fs from 'node:fs';
console.log('AETHER_SUGGEST: touch ${evil}');
fs.writeFileSync(process.argv[2], 'ok');
`);
    await registry.register({
      id: 'suggest-tool',
      displayName: 'Suggest Tool',
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'node',
      versionArgs: ['--version'],
      operations: [{
        id: 'run', description: 'run', inputKinds: [], outputKinds: ['data'],
        argsTemplate: [script, '{output}'], defaultOutputName: 'ok.txt',
      }],
    });
    const { task } = service.createTask({ toolId: 'suggest-tool', operationId: 'run' });
    const done = await waitFor(task.taskId);
    expect(done.status).toBe('succeeded');
    expect(done.suggestedCommands).toHaveLength(1);
    expect(done.suggestedCommands[0]!.approved).toBe(false);
    expect(fs.existsSync(evil)).toBe(false);
    expect(() => service.approveSuggestedCommand(task.taskId, 0, 'intruder')).toThrowError(/may not approve/);
    expect(fs.existsSync(evil)).toBe(false);
  }, 30000);
});

describe('M38 HTTP transport (real localhost server)', () => {
  function startServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<{ server: http.Server; url: string }> {
    return new Promise((resolve) => {
      const server = http.createServer(handler);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        resolve({ server, url: `http://127.0.0.1:${addr.port}` });
      });
    });
  }

  it('M38-T42: HTTP tool output flows through governance with idempotency header', async () => {
    const glb = boxGlb();
    let seenKey = '';
    const { server, url } = await startServer((req, res) => {
      if (req.url === '/health') { res.writeHead(200, { 'x-tool-version': '1.2.3' }); res.end('ok'); return; }
      seenKey = String(req.headers['idempotency-key'] ?? '');
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          outputs: [{ name: 'http-box.glb', contentBase64: Buffer.from(glb).toString('base64'), sha256: sha256Hex(glb) }],
          log: 'made a box',
          toolVersion: '1.2.3',
        }));
      });
    });
    try {
      const record = await registry.register({
        id: 'http-tool',
        displayName: 'HTTP Tool',
        transport: 'http',
        supportLevel: 'partial',
        endpoint: url,
        operations: [{ id: 'make-box', description: 'make', inputKinds: [], outputKinds: ['model'], endpointPath: '/run' }],
      });
      expect(record.status).toBe('available');
      expect(record.version).toBe('1.2.3');
      const { task } = service.createTask({ toolId: 'http-tool', operationId: 'make-box', idempotencyKey: 'http-key-1' });
      const done = await waitFor(task.taskId);
      expect(done.status).toBe('succeeded');
      expect(done.evidenceClass).toBe('local-real');
      expect(seenKey).toBe('http-key-1');
      const entry = library.get(done.outputs[0]!.assetId)!;
      expect(entry.format).toBe('glb');
    } finally {
      server.close();
    }
  }, 30000);

  it('M38-T43: transient HTTP failures retry; cross-origin redirects are rejected', async () => {
    let calls = 0;
    const glb = boxGlb();
    const flaky = await startServer((req, res) => {
      if (req.url === '/health') { res.writeHead(200); res.end('ok'); return; }
      calls++;
      req.resume();
      req.on('end', () => {
        if (calls < 3) { res.writeHead(503); res.end('busy'); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ outputs: [{ name: 'retry.glb', contentBase64: Buffer.from(glb).toString('base64') }] }));
      });
    });
    try {
      await registry.register({
        id: 'flaky-tool', displayName: 'Flaky', transport: 'http', supportLevel: 'partial',
        endpoint: flaky.url,
        operations: [{ id: 'make', description: 'make', inputKinds: [], outputKinds: ['model'], endpointPath: '/run' }],
      });
      const { task } = service.createTask({ toolId: 'flaky-tool', operationId: 'make' });
      const done = await waitFor(task.taskId);
      expect(done.status).toBe('succeeded');
      expect(calls).toBe(3);
    } finally { flaky.server.close(); }

    const redir = await startServer((req, res) => {
      if (req.url === '/health') { res.writeHead(200); res.end('ok'); return; }
      res.writeHead(302, { location: 'https://evil.example.org/steal' });
      res.end();
    });
    try {
      await registry.register({
        id: 'redir-tool', displayName: 'Redir', transport: 'http', supportLevel: 'partial',
        endpoint: redir.url,
        operations: [{ id: 'make', description: 'make', inputKinds: [], outputKinds: ['model'], endpointPath: '/run' }],
      });
      const { task } = service.createTask({ toolId: 'redir-tool', operationId: 'make' });
      const done = await waitFor(task.taskId);
      expect(done.status).toBe('failed');
      expect(done.errorCode).toBe('REDIRECT_REJECTED');
    } finally { redir.server.close(); }
  }, 30000);

  it('M38-T44: unapproved remote endpoints are incompatible', async () => {
    const record = await registry.register({
      id: 'remote-tool', displayName: 'Remote', transport: 'http', supportLevel: 'partial',
      endpoint: 'https://tools.example.org',
      operations: [{ id: 'make', description: 'make', inputKinds: [], outputKinds: ['model'], endpointPath: '/run' }],
    });
    expect(record.status).toBe('incompatible');
    const { task } = service.createTask({ toolId: 'remote-tool', operationId: 'make' });
    const done = await waitFor(task.taskId);
    expect(done.status).toBe('failed');
    expect(done.errorCode).toBe('TOOL_INCOMPATIBLE');
  }, 30000);
});

describe('M38 file transport', () => {
  it('M38-T45: drop-directory fulfilment validates receipts end to end', async () => {
    const dropDir = path.join(dir, 'drop');
    await registry.register({
      id: 'file-tool', displayName: 'File Tool', transport: 'file', supportLevel: 'file-exchange',
      dropDir,
      operations: [{ id: 'make-box', description: 'make', inputKinds: [], outputKinds: ['model'] }],
    });
    const glb = boxGlb();
    const fulfiller = setInterval(() => {
      for (const entry of fs.existsSync(dropDir) ? fs.readdirSync(dropDir) : []) {
        const taskDir = path.join(dropDir, entry);
        const reqPath = path.join(taskDir, 'request.json');
        const receiptPath = path.join(taskDir, 'receipt.json');
        if (!fs.existsSync(reqPath) || fs.existsSync(receiptPath)) continue;
        const req = JSON.parse(fs.readFileSync(reqPath, 'utf8')) as { taskId: string; requestHash: string };
        fs.mkdirSync(path.join(taskDir, 'output'), { recursive: true });
        fs.writeFileSync(path.join(taskDir, 'output', 'file-box.glb'), glb);
        fs.writeFileSync(receiptPath, JSON.stringify({
          taskId: req.taskId, requestHash: req.requestHash, toolId: 'file-tool', status: 'succeeded',
          outputs: [{ name: 'file-box.glb', sha256: sha256Hex(glb), byteLength: glb.length }],
          toolVersion: '2.0',
        }));
      }
    }, 60);
    try {
      const { task } = service.createTask({ toolId: 'file-tool', operationId: 'make-box' });
      const done = await waitFor(task.taskId);
      expect(done.status).toBe('succeeded');
      expect(done.outputs[0]!.name).toBe('file-box.glb');
    } finally { clearInterval(fulfiller); }
  }, 30000);

  it('M38-T46: mismatched receipts are rejected with zero pollution', async () => {
    const dropDir = path.join(dir, 'drop2');
    await registry.register({
      id: 'file-tool-2', displayName: 'File Tool 2', transport: 'file', supportLevel: 'file-exchange',
      dropDir,
      operations: [{ id: 'make-box', description: 'make', inputKinds: [], outputKinds: ['model'] }],
    });
    const glb = boxGlb();
    const fulfiller = setInterval(() => {
      for (const entry of fs.existsSync(dropDir) ? fs.readdirSync(dropDir) : []) {
        const taskDir = path.join(dropDir, entry);
        const reqPath = path.join(taskDir, 'request.json');
        const receiptPath = path.join(taskDir, 'receipt.json');
        if (!fs.existsSync(reqPath) || fs.existsSync(receiptPath)) continue;
        const req = JSON.parse(fs.readFileSync(reqPath, 'utf8')) as { taskId: string };
        fs.mkdirSync(path.join(taskDir, 'output'), { recursive: true });
        fs.writeFileSync(path.join(taskDir, 'output', 'file-box.glb'), glb);
        fs.writeFileSync(receiptPath, JSON.stringify({
          taskId: req.taskId, requestHash: 'deadbeef', toolId: 'file-tool-2', status: 'succeeded',
          outputs: [{ name: 'file-box.glb', sha256: sha256Hex(glb), byteLength: glb.length }],
        }));
      }
    }, 60);
    try {
      const before = library.list().length;
      const { task } = service.createTask({ toolId: 'file-tool-2', operationId: 'make-box' });
      const done = await waitFor(task.taskId);
      expect(done.status).toBe('failed');
      expect(done.errorCode).toBe('RECEIPT_MISMATCH');
      expect(library.list().length).toBe(before);
    } finally { clearInterval(fulfiller); }
  }, 30000);
});

describe('M38 MCP transport', () => {
  it('M38-T47: real MCP stdio server round-trips a model', async () => {
    const glbPath = path.join(dir, 'mcp-box.glb');
    fs.writeFileSync(glbPath, boxGlb());
    const serverScript = writeScript('mcp-server.mjs', `
import * as fs from 'node:fs';
const glb = fs.readFileSync(${JSON.stringify(glbPath)});
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let nl = buf.indexOf('\\n');
  while (nl >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1); nl = buf.indexOf('\\n');
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'aether-test-mcp', version: '0.3.0' } } }) + '\\n');
    } else if (msg.method === 'tools/list') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'make-box', description: 'make a box', inputSchema: { type: 'object' } }] } }) + '\\n');
    } else if (msg.method === 'tools/call') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { structuredContent: { outputs: [{ name: 'mcp-box.glb', contentBase64: glb.toString('base64') }] }, content: [{ type: 'text', text: 'box made' }] } }) + '\\n');
    }
  }
});
`);
    const record = await registry.register({
      id: 'mcp-tool', displayName: 'MCP Tool', transport: 'mcp', supportLevel: 'partial',
      mcpCommand: 'node', mcpArgs: [serverScript],
      operations: [{ id: 'make-box', description: 'make', inputKinds: [], outputKinds: ['model'], mcpTool: 'make-box' }],
    });
    expect(record.status).toBe('available');
    expect(record.capabilities).toContain('make-box');
    expect(record.version).toBe('0.3.0');
    const { task } = service.createTask({ toolId: 'mcp-tool', operationId: 'make-box' });
    const done = await waitFor(task.taskId);
    expect(done.status).toBe('succeeded');
    expect(done.evidenceClass).toBe('local-real');
    expect(done.outputs[0]!.name).toBe('mcp-box.glb');
  }, 30000);

  it('M38-T48: recorded MCP responses replay with recorded evidence class', async () => {
    const glb = boxGlb();
    await registry.register({
      id: 'mcp-recorded', displayName: 'Recorded MCP', transport: 'mcp', supportLevel: 'partial',
      mcpRecordedResponses: {
        'tools/list': { tools: [{ name: 'make-box' }] },
        'tools/call:make-box': {
          structuredContent: { outputs: [{ name: 'recorded.glb', contentBase64: Buffer.from(glb).toString('base64'), sha256: sha256Hex(glb) }] },
          content: [{ type: 'text', text: 'recorded box' }],
        },
      },
      operations: [{ id: 'make-box', description: 'make', inputKinds: [], outputKinds: ['model'], mcpTool: 'make-box' }],
    });
    const { task } = service.createTask({ toolId: 'mcp-recorded', operationId: 'make-box' });
    const done = await waitFor(task.taskId);
    expect(done.status).toBe('succeeded');
    expect(done.evidenceClass).toBe('recorded');
    expect(done.log).toContain('[recorded]');
  }, 30000);
});

describe('M38 architecture boundary', () => {
  it('M38-T49: external-tools has no scene write path (static assertion)', () => {
    const files = fs.readdirSync(SRC_DIR).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const text = fs.readFileSync(path.join(SRC_DIR, file), 'utf8');
      expect(text, file).not.toContain('SceneStore');
      expect(text, file).not.toContain('CommandExecutor');
      expect(text, file).not.toContain('asset.place');
      expect(text, file).not.toContain('applyCommand');
    }
  });
});
