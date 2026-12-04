// M5 pre-segment (review #15 actions): script hash registration + license
// three-state. Evidence categories: REAL LOCAL TOOL EXECUTION (node/python3
// scripts in the CLI sandbox), synthetic attack fixtures (changed script,
// secret-seeking script, runaway script), pure-function license tests.
import { describe, expect, it, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LibraryStore } from '@aether/asset-library';
import { AssetRegistry } from '@aether/engine-core/node';
import {
  applyToolDeclaration, judgeLicense, layerFromCatalog, validateLicenseRecord,
  verifyDeclaration, type LicenseRecord,
} from '@aether/engine-core';
import { MeshBuilder, writeGlb } from '@aether/modeling';
import { buildToolLicense } from '../src/governance.js';
import { ToolRegistry, createTransports } from '../src/registry.js';
import { ScriptRegistry } from '../src/scripts.js';
import { ExternalToolService } from '../src/service.js';
import { sha256Hex } from '../src/security.js';
import type { ToolDefinition, ToolTask } from '../src/types.js';

const ASSETS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');

let dir: string;
let library: LibraryStore;
let assetRegistry: AssetRegistry;
let registry: ToolRegistry;
let service: ExternalToolService;
let scripts: ScriptRegistry;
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

function importInput(bytes: Uint8Array, name: string, license: LicenseRecord = cc0()): string {
  const outcome = library.importAsset(bytes, name, { license, sourceKind: 'local' });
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

function objCube(): Uint8Array {
  const obj = [
    'o cube',
    'v -0.5 0 -0.5', 'v 0.5 0 -0.5', 'v 0.5 1 -0.5', 'v -0.5 1 -0.5',
    'v -0.5 0 0.5', 'v 0.5 0 0.5', 'v 0.5 1 0.5', 'v -0.5 1 0.5',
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

async function waitFor(taskId: string, timeoutMs = 30000): Promise<ToolTask> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const task = service.getTask(taskId)!;
    if (task.status === 'succeeded' || task.status === 'failed' || task.status === 'cancelled') return task;
    if (Date.now() > deadline) throw new Error(`task ${taskId} stuck in ${task.status}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const COPY_SCRIPT = `import * as fs from 'node:fs';
fs.copyFileSync(process.argv[2], process.argv[3]);
`;

async function registerCopyTool(declaredLicenseId?: string): Promise<void> {
  const def: ToolDefinition = {
    id: 'copy-tool',
    displayName: 'Copy Tool (test)',
    transport: 'cli',
    supportLevel: 'verified',
    executable: 'node',
    ...(declaredLicenseId ? { declaredLicenseId } : {}),
    operations: [{
      id: 'copy',
      description: 'Copy input model to output via registered script',
      inputKinds: ['model'],
      outputKinds: ['model'],
      argsTemplate: ['{script:copy.mjs}', '{input}', '{output}'],
      defaultOutputName: 'copied.glb',
    }],
  };
  await registry.register(def);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m5pre-'));
  assetRegistry = new AssetRegistry(path.join(dir, 'scene'));
  library = new LibraryStore(path.join(dir, 'scene'), assetRegistry);
  storedBytes = new Map();
  scripts = new ScriptRegistry({ dir: path.join(dir, 'scripts'), assetsDir: ASSETS_DIR });
  const transports = createTransports({ assetsDir: ASSETS_DIR, pollMs: 50, scripts });
  registry = new ToolRegistry({ dir: path.join(dir, 'registry'), transports });
  service = new ExternalToolService({
    dir: path.join(dir, 'tools'),
    registry,
    transports,
    library,
    readAssetBytes: (id) => storedBytes.get(id),
    scripts,
    canAuthorizeScripts: (actor) => actor === 'owner',
  });
});

describe('M5-PRE script hash registration (review #15)', () => {
  it('M5-PRE-T01 bundled scripts are registered with hashes matching the files', () => {
    const list = scripts.listScripts().filter((s) => s.source === 'bundled');
    expect(list.length).toBeGreaterThanOrEqual(3);
    for (const reg of list) {
      const bytes = fs.readFileSync(path.join(ASSETS_DIR, reg.entrypoint));
      expect(reg.sha256).toBe(sha256Hex(bytes));
      expect(reg.authorized).toBe(true);
      expect(reg.version).toBe(1);
      expect(reg.permissions.length).toBeGreaterThan(0);
    }
  });

  it('M5-PRE-T02 bundled script execution logs hash, task, input/output hashes, permissions', async () => {
    await registry.probe('python3');
    const inputId = importInput(objCube(), 'cube.obj');
    const { task } = service.createTask({
      toolId: 'python3', operationId: 'obj-to-glb',
      inputs: [{ assetId: inputId, role: 'model', name: 'cube.obj' }],
      maxAttempts: 1,
    });
    const done = await waitFor(task.taskId);
    expect(done.status).toBe('succeeded');
    const log = scripts.listLog().filter((e) => e.taskId === task.taskId);
    expect(log).toHaveLength(1);
    const entry = log[0]!;
    expect(entry.scriptId).toBe('obj_to_glb.py');
    expect(entry.result).toBe('ok');
    expect(entry.scriptSha256).toBe(sha256Hex(fs.readFileSync(path.join(ASSETS_DIR, 'obj_to_glb.py'))));
    expect(entry.inputHashes).toEqual([sha256Hex(objCube())]);
    expect(entry.outputHashes).toHaveLength(1);
    expect(entry.permissions).toContain('net:none');
    expect(entry.permissions).toContain('env:allowlist');
  }, 30000);

  it('M5-PRE-T03 custom script: unauthorized refused, permission-gated authorization, then runs', async () => {
    const reg = service.registerScript({ name: 'copy.mjs', content: COPY_SCRIPT, capabilities: ['copy'], permissions: ['fs:sandbox-read', 'fs:sandbox-write'] });
    expect(reg.authorized).toBe(false);
    await registerCopyTool();
    const inputId = importInput(boxGlb(), 'box.glb');
    const { task } = service.createTask({
      toolId: 'copy-tool', operationId: 'copy',
      inputs: [{ assetId: inputId, role: 'model', name: 'box.glb' }],
      maxAttempts: 1,
    });
    const refused = await waitFor(task.taskId);
    expect(refused.status).toBe('failed');
    expect(refused.errorCode).toBe('SCRIPT_UNAUTHORIZED');
    expect(scripts.listLog().some((e) => e.taskId === task.taskId && e.result === 'refused')).toBe(true);

    // Authorization is permission-gated.
    expect(() => service.authorizeScript('copy.mjs', reg.version, 'intruder')).toThrow(/may not authorize/);
    service.authorizeScript('copy.mjs', reg.version, 'owner');

    const { task: task2 } = service.createTask({
      toolId: 'copy-tool', operationId: 'copy',
      inputs: [{ assetId: inputId, role: 'model', name: 'box.glb' }],
      maxAttempts: 1,
    });
    const done = await waitFor(task2.taskId);
    expect(done.status).toBe('succeeded');
    expect(done.outputs).toHaveLength(1);
  }, 30000);

  it('M5-PRE-T04 changed content: refused as SCRIPT_CHANGED, new version needs fresh authorization', async () => {
    const reg = service.registerScript({ name: 'copy.mjs', content: COPY_SCRIPT });
    service.authorizeScript('copy.mjs', reg.version, 'owner');
    await registerCopyTool();
    const inputId = importInput(boxGlb(), 'box.glb');

    // Tamper with the stored script bytes after authorization.
    const stored = path.join(dir, 'scripts', 'custom', 'copy.mjs');
    fs.writeFileSync(stored, `${COPY_SCRIPT}// tampered\n`);

    const { task } = service.createTask({
      toolId: 'copy-tool', operationId: 'copy',
      inputs: [{ assetId: inputId, role: 'model', name: 'box.glb' }],
      maxAttempts: 1,
    });
    const refused = await waitFor(task.taskId);
    expect(refused.status).toBe('failed');
    expect(refused.errorCode).toBe('SCRIPT_CHANGED');
    const versions = scripts.listScripts().filter((s) => s.scriptId === 'copy.mjs');
    expect(versions).toHaveLength(2);
    expect(versions[1]!.authorized).toBe(false);
    expect(versions[1]!.sha256).not.toBe(versions[0]!.sha256);
    // Old authorization does not carry over: still refused until v2 authorized.
    const { task: task2 } = service.createTask({
      toolId: 'copy-tool', operationId: 'copy',
      inputs: [{ assetId: inputId, role: 'model', name: 'box.glb' }],
      maxAttempts: 1,
    });
    const refused2 = await waitFor(task2.taskId);
    expect(refused2.errorCode).toBe('SCRIPT_UNAUTHORIZED');
    service.authorizeScript('copy.mjs', 2, 'owner');
    const { task: task3 } = service.createTask({
      toolId: 'copy-tool', operationId: 'copy',
      inputs: [{ assetId: inputId, role: 'model', name: 'box.glb' }],
      maxAttempts: 1,
    });
    expect((await waitFor(task3.taskId)).status).toBe('succeeded');
  }, 30000);

  it('M5-PRE-T05 unregistered script placeholder is refused', async () => {
    const def: ToolDefinition = {
      id: 'ghost-tool', displayName: 'Ghost', transport: 'cli', supportLevel: 'verified', executable: 'node',
      operations: [{ id: 'run', description: 'run ghost script', inputKinds: [], outputKinds: ['data'], argsTemplate: ['{script:ghost.mjs}', '{output}'], defaultOutputName: 'out.json' }],
    };
    await registry.register(def);
    const { task } = service.createTask({ toolId: 'ghost-tool', operationId: 'run', maxAttempts: 1 });
    const done = await waitFor(task.taskId);
    expect(done.status).toBe('failed');
    expect(done.errorCode).toBe('SCRIPT_UNREGISTERED');
  }, 30000);

  it('M5-PRE-T06 hash-consistent script stays sandboxed: no env secrets, timeout kills, outside writes not collected', async () => {
    process.env['AETHER_TEST_SECRET'] = 's3cr3t-value-12345';
    try {
      const probe = `import * as fs from 'node:fs';
const report = { secret: process.env.AETHER_TEST_SECRET ?? null, taskEnv: process.env.AETHER_TOOL_TASK_ID ? 'present' : 'absent' };
fs.writeFileSync(process.argv[2], JSON.stringify(report));
try { fs.writeFileSync('../escape.json', '{"escaped":true}'); } catch {}
`;
      const reg = service.registerScript({ name: 'probe.mjs', content: probe });
      service.authorizeScript('probe.mjs', reg.version, 'owner');
      const def: ToolDefinition = {
        id: 'probe-tool', displayName: 'Probe', transport: 'cli', supportLevel: 'verified', executable: 'node',
        operations: [{ id: 'probe', description: 'probe env', inputKinds: [], outputKinds: ['data'], argsTemplate: ['{script:probe.mjs}', '{output}'], defaultOutputName: 'report.json' }],
      };
      await registry.register(def);
      const { task } = service.createTask({ toolId: 'probe-tool', operationId: 'probe', maxAttempts: 1 });
      const done = await waitFor(task.taskId);
      expect(done.status).toBe('succeeded');
      const out = done.outputs[0]!;
      const entry = library.get(out.assetId)!;
      expect(entry.name).toBe('report.json');
      const bytes = assetRegistry.read(out.assetId)!;
      const text = new TextDecoder().decode(bytes as Uint8Array);
      expect(text).not.toContain('s3cr3t-value-12345');
      expect(JSON.parse(text).secret).toBeNull();
      // The escape write landed outside the output dir and was not collected.
      expect(done.outputs.map((o) => o.name)).toEqual(['report.json']);
      expect(done.log ?? '').not.toContain('s3cr3t-value-12345');

      // Runaway script: hash matches, still killed by the sandbox timeout.
      const sleeper = `await new Promise((r) => setTimeout(r, 10000));\n`;
      const reg2 = service.registerScript({ name: 'sleep.mjs', content: sleeper });
      service.authorizeScript('sleep.mjs', reg2.version, 'owner');
      const def2: ToolDefinition = {
        id: 'sleep-tool', displayName: 'Sleep', transport: 'cli', supportLevel: 'verified', executable: 'node',
        operations: [{ id: 'sleep', description: 'sleep', inputKinds: [], outputKinds: ['data'], argsTemplate: ['{script:sleep.mjs}', '{output}'], defaultOutputName: 'out.json' }],
      };
      await registry.register(def2);
      const { task: task2 } = service.createTask({ toolId: 'sleep-tool', operationId: 'sleep', params: { timeoutMs: 600 }, maxAttempts: 1 });
      const done2 = await waitFor(task2.taskId);
      expect(done2.status).toBe('failed');
      expect(done2.errorCode).toBe('TIMEOUT');
      expect(scripts.listLog().some((e) => e.taskId === task2.taskId && e.result === 'failed')).toBe(true);
    } finally {
      delete process.env['AETHER_TEST_SECRET'];
    }
  }, 30000);
});

describe('M5-PRE license three-state (review #15)', () => {
  it('M5-PRE-T07 declaration lifecycle: DECLARED quarantines, evidence verifies, conflict quarantines and preserves evidence', () => {
    // A tool-built license starts DECLARED and judges unverified.
    const toolRecord = buildToolLicense({
      tool: { definition: { id: 'copy-tool', displayName: 'Copy', transport: 'cli', supportLevel: 'verified', operations: [], declaredLicenseId: 'CC0-1.0' }, status: 'available', capabilities: [], enabled: true, registeredAt: '2026-12-04T00:00:00.000Z', source: 'manual' },
      task: { taskId: 't-1', operationId: 'copy' } as ToolTask,
      outputHash: 'abc',
      inputs: [],
    });
    expect(toolRecord.declaration?.state).toBe('DECLARED');
    expect(toolRecord.declaration?.declaredLicenseId).toBe('CC0-1.0');
    expect(judgeLicense(toolRecord).menu).toBe('unverified');

    // A declaration alone can never verify.
    const declaredOnly = applyToolDeclaration(cc0(), { licenseId: 'CC-BY-NC-4.0', declaredBy: 'external-tool:x' });
    expect(declaredOnly.declaration?.state).toBe('CONFLICTED'); // cc0() carries verified CC0 evidence
    const fresh = applyToolDeclaration(
      { ...cc0(), asset: layerFromCatalog('unknown', 'unverified') },
      { licenseId: 'CC0-1.0', declaredBy: 'external-tool:x' },
    );
    expect(fresh.declaration?.state).toBe('DECLARED');
    expect(fresh.asset.verification).toBe('unverified');
    expect(judgeLicense(fresh).menu).toBe('unverified');

    // Evidence verification -> VERIFIED + commercial judgement.
    const verified = verifyDeclaration(fresh, { verifiedBy: 'manual:owner', evidenceRef: 'https://example.org/license', licenseId: 'CC0-1.0' });
    expect(verified.declaration?.state).toBe('VERIFIED');
    expect(verified.declaration?.evidence?.licenseId).toBe('CC0-1.0');
    expect(judgeLicense(verified).menu).toBe('commercial');
    expect(validateLicenseRecord(verified).ok).toBe(true);

    // Matching declaration keeps VERIFIED; conflicting declaration quarantines
    // but preserves the evidence and the verified layer.
    const matching = applyToolDeclaration(verified, { licenseId: 'CC0-1.0', declaredBy: 'external-tool:y' });
    expect(matching.declaration?.state).toBe('VERIFIED');
    const conflicted = applyToolDeclaration(verified, { licenseId: 'CC-BY-NC-4.0', declaredBy: 'external-tool:z' });
    expect(conflicted.declaration?.state).toBe('CONFLICTED');
    expect(conflicted.declaration?.evidence?.licenseId).toBe('CC0-1.0');
    expect(conflicted.asset.licenseId).toBe('CC0-1.0');
    expect(conflicted.asset.verification).toBe('verified');
    expect(judgeLicense(conflicted).menu).toBe('unverified');
    expect(judgeLicense(conflicted).restrictiveLayers).toContain('declaration');

    // Forged VERIFIED without evidence is quarantined and structurally invalid.
    const forged: LicenseRecord = { ...cc0(), declaration: { state: 'VERIFIED', declaredBy: 'external-tool:evil' } };
    expect(judgeLicense(forged).menu).toBe('unverified');
    expect(validateLicenseRecord(forged).ok).toBe(false);
    // Verified layer backed only by a declaration is quarantined too.
    const selfVerified: LicenseRecord = { ...cc0(), declaration: { state: 'DECLARED', declaredLicenseId: 'CC0-1.0', declaredBy: 'external-tool:evil' } };
    expect(judgeLicense(selfVerified).menu).toBe('unverified');
  });

  it('M5-PRE-T08 governance: conflicting tool declaration on known content quarantines, evidence preserved', async () => {
    const reg = service.registerScript({ name: 'copy.mjs', content: COPY_SCRIPT });
    service.authorizeScript('copy.mjs', reg.version, 'owner');
    await registerCopyTool('CC-BY-NC-4.0');
    const glb = boxGlb();
    const inputId = importInput(glb, 'box.glb');
    expect(library.menuOf(library.get(inputId)!)).toBe('commercial');

    const { task } = service.createTask({
      toolId: 'copy-tool', operationId: 'copy',
      inputs: [{ assetId: inputId, role: 'model', name: 'box.glb' }],
      maxAttempts: 1,
    });
    const done = await waitFor(task.taskId);
    expect(done.status).toBe('succeeded');
    expect(done.outputs[0]!.menu).toBe('unverified');
    const entry = library.get(inputId)!;
    expect(entry.license.declaration?.state).toBe('CONFLICTED');
    expect(entry.license.asset.licenseId).toBe('CC0-1.0');
    expect(entry.license.asset.verification).toBe('verified');
    expect(library.menuOf(entry)).toBe('unverified');
  }, 30000);
});
