// M4 layer-1 tests: task model, queue semantics, provider framework,
// license inheritance, test-double full chain, agent-mediated channel
// (including the REAL sample chain over samples/agent-generated).
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { LibraryStore } from '@aether/asset-library';
import { checkExport, layerFromCatalog, type LicenseRecord } from '@aether/engine-core';
import {
  GenerationService, GenerationQueue, testDoubleProvider, createAgentProvider,
  DECLARED_PROVIDERS, freezeSnapshot, ERR, GenerationError,
  agentChannelDirs, type GenerationTask, type AgentReceipt,
} from '../src/index.js';

let dir: string;
let library: LibraryStore;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m4-'));
  library = new LibraryStore(path.join(dir, 'scene'));
});

function makeService(env: NodeJS.ProcessEnv = {}): GenerationService {
  return new GenerationService(library, [testDoubleProvider, createAgentProvider({ baseDir: path.join(dir, 'agent'), pollMs: 20 }), ...DECLARED_PROVIDERS], {
    queueDir: path.join(dir, 'queue'),
    taskTimeoutMs: 5_000,
    env,
  });
}

const cc0: LicenseRecord = {
  asset: layerFromCatalog('CC0-1.0', 'verified'),
  author: 'Input Author', sourceUrl: 'https://example.org/in',
  acquiredAt: new Date().toISOString(), verifiedBy: 'test', modificationHistory: [],
};

describe('M4 task model + queue', () => {
  it('M4-T01: prompt snapshot is frozen and versioned (param order independent)', () => {
    const a = freezeSnapshot({ kind: 'image', providerId: 'p', modelId: 'm', prompt: 'a castle', params: { seed: 1, size: '1024' } });
    const b = freezeSnapshot({ kind: 'image', providerId: 'p', modelId: 'm', prompt: 'a castle', params: { size: '1024', seed: 1 } });
    expect(a.versionHash).toBe(b.versionHash);
    const c = freezeSnapshot({ kind: 'image', providerId: 'p', modelId: 'm', prompt: 'a castle!', params: { seed: 1, size: '1024' } });
    expect(c.versionHash).not.toBe(a.versionHash);
  });

  it('M4-T02: idempotency key dedupes task creation', async () => {
    const svc = makeService();
    const one = svc.createTask({ kind: 'image', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'tree', idempotencyKey: 'k1' });
    const two = svc.createTask({ kind: 'image', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'tree', idempotencyKey: 'k1' });
    expect(two.duplicate).toBe(true);
    expect(two.task.taskId).toBe(one.task.taskId);
    await svc.queue.drain();
    expect(svc.queue.list()).toHaveLength(1);
  });

  it('M4-T03: retry with backoff eventually succeeds; attempts recorded', async () => {
    let calls = 0;
    const q = new GenerationQueue(path.join(dir, 'q'), async (task) => {
      calls++;
      if (calls < 3) throw new GenerationError(ERR.PROVIDER_FAILED, 'transient');
      task.outputs.push({ assetId: 'x', contentHash: 'h', menu: 'unverified' });
    }, { backoffBaseMs: 1 });
    const now = new Date().toISOString();
    const task: GenerationTask = {
      taskId: 't-retry', idempotencyKey: 't-retry', kind: 'image', providerId: 'x', modelId: 'm',
      snapshot: freezeSnapshot({ kind: 'image', providerId: 'x', modelId: 'm', prompt: 'p' }),
      inputs: [], status: 'queued', attempts: 0, maxAttempts: 3, createdAt: now, updatedAt: now, outputs: [], testFixture: true,
    };
    q.enqueue(task);
    await q.drain();
    expect(q.get('t-retry')!.status).toBe('succeeded');
    expect(q.get('t-retry')!.attempts).toBe(3);
  });

  it('M4-T04: restart recovery re-queues running tasks, terminal states preserved', async () => {
    const qdir = path.join(dir, 'q2');
    const now = new Date().toISOString();
    const mk = (id: string, status: GenerationTask['status'], attempts: number): GenerationTask => ({
      taskId: id, idempotencyKey: id, kind: 'image', providerId: 'x', modelId: 'm',
      snapshot: freezeSnapshot({ kind: 'image', providerId: 'x', modelId: 'm', prompt: 'p' }),
      inputs: [], status, attempts, maxAttempts: 3, createdAt: now, updatedAt: now, outputs: [], testFixture: true,
    });
    fs.mkdirSync(qdir, { recursive: true });
    fs.writeFileSync(path.join(qdir, 'generation-tasks.json'), JSON.stringify({
      version: 1,
      tasks: [mk('was-running', 'running', 1), mk('was-running-exhausted', 'running', 3), mk('was-done', 'succeeded', 1)],
    }));
    const q = new GenerationQueue(qdir, async () => undefined);
    // Recovery re-queues and the queue pumps immediately, so assert the
    // recovered outcomes + the recovery note rather than a transient state.
    expect(q.get('was-running')!.error).toMatch(/recovered after restart/);
    expect(q.get('was-running-exhausted')!.status).toBe('failed');
    expect(q.get('was-done')!.status).toBe('succeeded');
    await q.drain();
    expect(q.get('was-running')!.status).toBe('succeeded');
    expect(q.get('was-running')!.attempts).toBe(2);
  });

  it('M4-T05: cancel stops a running task; retry re-runs it', async () => {
    const svc = makeService();
    const { task } = svc.createTask({ kind: 'image', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'slow', params: { testDelayMs: 500 } });
    await new Promise((r) => setTimeout(r, 50));
    expect(svc.queue.cancel(task.taskId).ok).toBe(true);
    await svc.queue.drain();
    expect(svc.queue.get(task.taskId)!.status).toBe('cancelled');
    expect(library.counts()).toEqual({ commercial: 0, noncommercial: 0, unverified: 0 });
    expect(svc.queue.retry(task.taskId).ok).toBe(true);
    await svc.queue.drain();
    expect(svc.queue.get(task.taskId)!.status).toBe('succeeded');
  });

  it('M4-T06: task timeout fails with PROVIDER_TIMEOUT after attempts', async () => {
    const svc = new GenerationService(library, [testDoubleProvider], { queueDir: path.join(dir, 'q3'), taskTimeoutMs: 150 });
    const { task } = svc.createTask({ kind: 'image', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'hang', params: { testMode: 'hang' }, maxAttempts: 1 });
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.status).toBe('failed');
    expect(t.errorCode).toBe(ERR.PROVIDER_TIMEOUT);
  });
});

describe('M4 provider framework + license inheritance', () => {
  it('M4-T07: declared provider without credential fails CREDENTIALS_MISSING, no fake record', async () => {
    const svc = makeService({});
    const { task } = svc.createTask({ kind: 'image', providerId: 'openai-images', modelId: 'gpt-image-1', prompt: 'castle', maxAttempts: 1 });
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.status).toBe('failed');
    expect(t.errorCode).toBe(ERR.CREDENTIALS_MISSING);
    expect(t.outputs).toHaveLength(0);
    expect(library.counts()).toEqual({ commercial: 0, noncommercial: 0, unverified: 0 });
  });

  it('M4-T08: credential value never persists to queue file or task record', async () => {
    const secret = 'sk-test-SECRET-VALUE-12345';
    const svc = makeService({ AETHER_CRED_OPENAI_API_KEY: secret });
    const { task } = svc.createTask({ kind: 'image', providerId: 'openai-images', modelId: 'gpt-image-1', prompt: 'castle', maxAttempts: 1 });
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.errorCode).toBe(ERR.PROVIDER_NOT_IMPLEMENTED); // credential present, adapter honest
    const persisted = fs.readFileSync(path.join(dir, 'queue', 'generation-tasks.json'), 'utf8');
    expect(persisted).not.toContain(secret);
    expect(JSON.stringify(t)).not.toContain(secret);
    expect(svc.listProviders().find((p) => p.id === 'openai-images')!.credentialConfigured).toBe(true);
  });

  it('M4-T09: input without library provenance is rejected before generation', () => {
    const svc = makeService();
    expect(() => svc.createTask({
      kind: 'image', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'remix',
      inputs: [{ assetId: 'not-in-library', role: 'reference' }],
    })).toThrowError(/license provenance/);
  });

  it('M4-T10: test-double full chain lands in quarantine with full provenance', async () => {
    const svc = makeService();
    const { task } = svc.createTask({ kind: 'texture', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'mossy stone wall', params: { seed: 42 } });
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.status).toBe('succeeded');
    expect(t.testFixture).toBe(true);
    expect(t.outputs).toHaveLength(1);
    const entry = library.get(t.outputs[0]!.assetId)!;
    expect(entry.sourceKind).toBe('ai-generated');
    expect(entry.sourceDetail).toBe('test-double');
    expect(library.menuOf(entry)).toBe('unverified'); // never commercial
    expect(entry.license.modelWeights?.verification).toBe('unverified');
    expect(entry.license.generatedOutput?.verification).toBe('unverified');
    expect(entry.license.modificationHistory[0]!.note).toContain(task.snapshot.versionHash.slice(0, 12));
    // Commercial export gate blocks it; non-commercial passes with manifest.
    const assets = [{ assetId: entry.assetId, name: entry.name, license: entry.license }];
    expect(checkExport(assets, { commercial: true }).ok).toBe(false);
    expect(checkExport(assets, { commercial: false }).ok).toBe(true);
  });

  it('M4-T11: bad provider output fails validation; library untouched', async () => {
    const svc = makeService();
    const { task } = svc.createTask({ kind: 'image', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'bad', params: { testMode: 'bad-output' }, maxAttempts: 1 });
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.status).toBe('failed');
    expect(t.errorCode).toBe(ERR.OUTPUT_INVALID);
    expect(library.counts()).toEqual({ commercial: 0, noncommercial: 0, unverified: 0 });
  });

  it('M4-T12: input provenance recorded; CC0 input still quarantined via unverified generation layers', async () => {
    const svc = makeService();
    const inputPng = (await import('../src/test-double.js')).makeTestPng('input', 1);
    const imported = library.importAsset(inputPng, 'ref.png', { license: cc0, sourceKind: 'local' });
    expect(imported.ok).toBe(true);
    const { task } = svc.createTask({
      kind: 'image', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'variation',
      inputs: [{ assetId: imported.entry!.assetId, role: 'reference' }],
    });
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.status).toBe('succeeded');
    const entry = library.get(t.outputs[0]!.assetId)!;
    expect(entry.license.modificationHistory[0]!.note).toContain(`${imported.entry!.assetId}:CC0-1.0/commercial`);
    expect(library.menuOf(entry)).toBe('unverified');
  });

  it('M4-T13: model + audio + description kinds run through the pipeline', async () => {
    const svc = makeService();
    const m = svc.createTask({ kind: 'model', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'a chair' });
    const a = svc.createTask({ kind: 'audio', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'a chime' });
    const d = svc.createTask({ kind: 'description', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'describe the chair' });
    await svc.queue.drain();
    expect(svc.queue.get(m.task.taskId)!.status).toBe('succeeded');
    expect(library.get(svc.queue.get(m.task.taskId)!.outputs[0]!.assetId)!.format).toBe('glb');
    expect(svc.queue.get(a.task.taskId)!.status).toBe('succeeded');
    const dt = svc.queue.get(d.task.taskId)!;
    expect(dt.status).toBe('succeeded');
    expect(dt.textOutput).toContain('describe the chair');
    expect(dt.outputs).toHaveLength(0); // descriptions are task text, not library files
  });
});

describe('M4 cross-module linkage', () => {
  it('M4-T17: generated asset -> M0 place -> M13 diagnostics + M14 graph reference + export gate', async () => {
    const { CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene, diagnoseScene } = await import('@aether/engine-core');
    const svc = makeService();
    const { task } = svc.createTask({ kind: 'model', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'a chair' });
    await svc.queue.drain();
    const out = svc.queue.get(task.taskId)!.outputs[0]!;

    const scene0 = emptyScene('m4-x', 'M4X');
    const exec = new CommandExecutor({
      initialScene: scene0, persistence: new MemoryPersistence(scene0),
      registry: builtinRegistry(), initialGrants: { owner: ['scene.edit', 'scene.force-undo'] },
    });
    await exec.recover();
    let n = 0;
    const submit = async (type: string, params: Record<string, unknown>) => {
      const r = await exec.submit({ commandId: `m4x-${n++}`, actor: 'owner', baseRevision: exec.revision, type, params });
      if (r.status !== 'committed') throw new Error(`${type} rejected: ${r.code} ${r.message ?? ''}`);
    };
    await submit('entity.create', { entityId: 'chairSlot', name: 'Chair Slot' });
    await submit('asset.place', { entityId: 'chairSlot', assetId: out.assetId, contentHash: out.contentHash });
    // M14: a script graph referencing the generated asset id saves via M0.
    await submit('graph.save', {
      graphId: 'g-chair', graph: {
        format: 'aether-graph', formatVersion: 1, graphId: 'g-chair', name: 'chair logic', version: 1,
        nodes: [], edges: [], variables: [],
        meta: { assetId: out.assetId },
      },
    });
    const state = exec.getState();
    const graphs = (state.settings as unknown as { graphs?: Record<string, { meta?: { assetId?: string } }> }).graphs ?? {};
    expect(graphs['g-chair']?.meta?.assetId).toBe(out.assetId);
    // M13 diagnostics run over the scene referencing the generated asset.
    const report = diagnoseScene(state, exec.revision);
    expect(report.resultHash).toBeTruthy();
    expect(library.missingFor([out.assetId])).toEqual([]);
    // Export gate over the placed generated asset: quarantine blocks commercial.
    const entry = library.get(out.assetId)!;
    expect(checkExport([{ assetId: entry.assetId, name: entry.name, license: entry.license }], { commercial: true }).ok).toBe(false);
  });
});

describe('M4 agent-mediated channel', () => {
  function fulfill(taskId: string, files: { name: string; bytes: Uint8Array }[], toolInfo = 'test fulfilment'): void {
    const { requests, results } = agentChannelDirs(path.join(dir, 'agent'));
    const manifest = JSON.parse(fs.readFileSync(path.join(requests, `${taskId}.json`), 'utf8')) as { promptVersionHash: string; resultDir: string };
    fs.mkdirSync(manifest.resultDir, { recursive: true });
    const receipt: AgentReceipt = {
      taskId,
      promptVersionHash: manifest.promptVersionHash,
      generatedAt: new Date().toISOString(),
      toolInfo,
      files: files.map((f) => {
        fs.writeFileSync(path.join(manifest.resultDir, f.name), f.bytes);
        return { name: f.name, sha256: createHash('sha256').update(f.bytes).digest('hex'), byteLength: f.bytes.length };
      }),
    };
    fs.writeFileSync(path.join(results, taskId, 'receipt.json'), JSON.stringify(receipt, null, 2));
  }

  it('M4-T14: channel state flow — manifest written, receipt collected, asset quarantined', async () => {
    const svc = makeService();
    const { task } = svc.createTask({ kind: 'texture', providerId: 'muse-agent-media', modelId: 'muse-media-image', prompt: 'grass texture, tileable' });
    // Wait for the manifest, then fulfil like the main agent would.
    const { requests } = agentChannelDirs(path.join(dir, 'agent'));
    for (let i = 0; i < 100 && !fs.existsSync(path.join(requests, `${task.taskId}.json`)); i++) await new Promise((r) => setTimeout(r, 20));
    const { makeTestPng } = await import('../src/test-double.js');
    fulfill(task.taskId, [{ name: 'grass.png', bytes: makeTestPng('grass', 1) }]);
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.status).toBe('succeeded');
    const entry = library.get(t.outputs[0]!.assetId)!;
    expect(entry.sourceDetail).toBe('muse-agent-media');
    expect(library.menuOf(entry)).toBe('unverified');
    expect(library.judgement(entry).reasons.join(' ')).toMatch(/Meta generated-content terms not verified/);
  });

  it('M4-T15: mismatched receipt (prompt hash) is rejected, library untouched', async () => {
    const svc = makeService();
    const { task } = svc.createTask({ kind: 'texture', providerId: 'muse-agent-media', modelId: 'muse-media-image', prompt: 'stone', maxAttempts: 1 });
    const { requests } = agentChannelDirs(path.join(dir, 'agent'));
    for (let i = 0; i < 100 && !fs.existsSync(path.join(requests, `${task.taskId}.json`)); i++) await new Promise((r) => setTimeout(r, 20));
    const { makeTestPng } = await import('../src/test-double.js');
    fulfill(task.taskId, [{ name: 'stone.png', bytes: makeTestPng('stone', 2) }]);
    // Corrupt the receipt's prompt hash after fulfilment.
    const receiptPath = path.join(dir, 'agent', 'results', task.taskId, 'receipt.json');
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as AgentReceipt;
    receipt.promptVersionHash = 'deadbeef';
    fs.writeFileSync(receiptPath, JSON.stringify(receipt));
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.status).toBe('failed');
    expect(t.errorCode).toBe(ERR.OUTPUT_INVALID);
    expect(library.counts()).toEqual({ commercial: 0, noncommercial: 0, unverified: 0 });
  });

  it('M4-T16: REAL sample chain — agent-generated webp textures ingest into quarantine', async () => {
    const samplesDir = path.resolve(process.cwd(), '../../samples/agent-generated');
    const webps = fs.readdirSync(samplesDir).filter((f) => f.endsWith('.webp')).sort();
    expect(webps.length).toBe(3);
    const svc = makeService();
    const subjects: Record<string, string> = {
      'grass': 'seamless tileable grass ground texture for a game, top-down',
      'stone-brick': 'seamless tileable stone brick wall texture for a game',
      'wood-plank': 'seamless tileable wood plank texture for a game',
    };
    const evidence: Record<string, unknown>[] = [];
    for (const file of webps) {
      const subject = Object.keys(subjects).find((k) => file.includes(k))!;
      const bytes = new Uint8Array(fs.readFileSync(path.join(samplesDir, file)));
      const sha = createHash('sha256').update(bytes).digest('hex');
      const { task } = svc.createTask({ kind: 'texture', providerId: 'muse-agent-media', modelId: 'muse-media-image', prompt: subjects[subject]! });
      const { requests } = agentChannelDirs(path.join(dir, 'agent'));
      for (let i = 0; i < 100 && !fs.existsSync(path.join(requests, `${task.taskId}.json`)); i++) await new Promise((r) => setTimeout(r, 20));
      fulfill(task.taskId, [{ name: `${subject}.webp`, bytes }], 'Muse media generation tool (main agent), webp output');
      await svc.queue.drain();
      const t = svc.queue.get(task.taskId)!;
      expect(t.status).toBe('succeeded');
      const entry = library.get(t.outputs[0]!.assetId)!;
      expect(entry.format).toBe('webp');
      expect(entry.contentHash).toBe(sha);
      expect(entry.metadata['width']).toBeGreaterThan(0);
      expect(library.menuOf(entry)).toBe('unverified');
      const assets = [{ assetId: entry.assetId, name: entry.name, license: entry.license }];
      expect(checkExport(assets, { commercial: true }).ok).toBe(false); // commercial blocked
      expect(checkExport(assets, { commercial: false }).ok).toBe(true); // non-commercial passes
      evidence.push({ file, subject, sha256: sha, byteLength: bytes.length, width: entry.metadata['width'], height: entry.metadata['height'], taskId: task.taskId, promptVersionHash: task.snapshot.versionHash, menu: 'unverified' });
    }
    expect(library.counts()).toEqual({ commercial: 0, noncommercial: 0, unverified: 3 });
    const evDir = path.resolve(process.cwd(), '../../docs/evidence/m4');
    fs.mkdirSync(evDir, { recursive: true });
    fs.writeFileSync(path.join(evDir, 'agent-samples.json'), JSON.stringify({
      provider: 'Muse Agent Media (agent-mediated, main agent media tool)',
      licensePosture: 'Meta generated-content terms not verified -> License Unverified quarantine; commercial export blocked, non-commercial allowed',
      samples: evidence,
    }, null, 2));
  }, 60_000);
});
