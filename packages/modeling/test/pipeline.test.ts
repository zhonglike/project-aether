import { describe, expect, it, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { LibraryStore } from '@aether/asset-library';
import { layerFromCatalog, type LicenseRecord } from '@aether/engine-core';
import { DECLARED_PROVIDERS, GenerationService, type GenerationProvider } from '@aether/providers';
import { MeshBuilder } from '../src/mesh.js';
import { gateGlbBytes, readGlb, writeGlb } from '../src/gltf.js';
import { procedural3dProvider, PROCEDURAL_PROVIDER_ID } from '../src/provider.js';

// Evidence categories: REAL GENERATION through the M4 pipeline with the
// M36 quality gate; synthetic defective fixtures for gate rejection.

let dir: string;
let library: LibraryStore;
let storedBytes: Map<string, Uint8Array>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m36-'));
  library = new LibraryStore(path.join(dir, 'scene'));
  storedBytes = new Map();
});

function gateHook(kind: string, _name: string, bytes: Uint8Array): { ok: boolean; errors: string[] } {
  if (kind !== 'model') return { ok: true, errors: [] };
  const g = gateGlbBytes(bytes);
  return { ok: g.ok, errors: g.errors };
}

function makeService(extra: GenerationProvider[] = [], env: NodeJS.ProcessEnv = {}): GenerationService {
  return new GenerationService(library, [procedural3dProvider, ...extra, ...DECLARED_PROVIDERS], {
    queueDir: path.join(dir, 'queue'),
    taskTimeoutMs: 30_000,
    env,
    readAssetBytes: (assetId) => storedBytes.get(assetId),
    outputGate: gateHook,
  });
}

function defectiveGlb(): Uint8Array {
  // Open shell box (missing top): boundary edges -> quality gate error.
  const b = new MeshBuilder();
  b.beginSolid('open');
  b.beginGroup('body', 0);
  b.box(0, 0.5, 0, 1, 1, 1);
  const mesh = b.build('open-box', [{ name: 'm', baseColor: [1, 1, 1, 1], metallic: 0, roughness: 1 }]);
  // Remove the top face triangles (first 2 triangles of box = +z face in our builder? remove last 2 instead: any removal opens the shell).
  mesh.indices = mesh.indices.subarray(0, mesh.indices.length - 6);
  mesh.groups[0]!.triangleCount -= 2;
  mesh.solids![0]!.triangleCount -= 2;
  return writeGlb(mesh);
}

function findStoredGlb(contentHash: string): Uint8Array {
  const walk = (d: string): string | undefined => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name);
      if (fs.statSync(p).isDirectory()) {
        const hit = walk(p);
        if (hit) return hit;
      } else if (name.includes(contentHash)) return p;
    }
    return undefined;
  };
  const found = walk(dir);
  if (!found) throw new Error(`stored asset for hash ${contentHash} not found under ${dir}`);
  return new Uint8Array(fs.readFileSync(found));
}

const badProvider: GenerationProvider = {
  id: 'bad-3d-fixture',
  displayName: 'Defective GLB fixture provider',
  verification: 'TEST_DOUBLE',
  models: [{ modelId: 'bad-v1', displayName: 'Bad fixture', outputTermsNote: 'fixture', outputTermsVerified: false }],
  capabilities: () => [{ kind: 'model', formats: ['glb'], params: [], acceptsInputs: false, limits: 'fixture' }],
  async generate() {
    return [{ name: 'bad.glb', bytes: defectiveGlb(), metadata: {} }];
  },
};

const mixedProvider: GenerationProvider = {
  ...badProvider,
  id: 'mixed-3d-fixture',
  async generate(req) {
    const good = await procedural3dProvider.generate({ ...req, modelId: 'rock', snapshot: { ...req.snapshot, params: { size: 1 } } }, { signal: new AbortController().signal });
    return [...good, { name: 'bad.glb', bytes: defectiveGlb(), metadata: {} }];
  },
};

describe('M36 pipeline integration (M4 service + quality gate + M16 library)', () => {
  it('M36-T50: procedural house flows task -> gate -> library (commercial menu)', async () => {
    const svc = makeService();
    const { task } = svc.createTask({
      kind: 'model', providerId: PROCEDURAL_PROVIDER_ID, modelId: 'house',
      prompt: 'a house with chimney', params: { width: 7, seed: 5 }, idempotencyKey: 'm36-t50',
    });
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.status).toBe('succeeded');
    expect(t.outputs).toHaveLength(1);
    expect(t.outputs[0]!.menu).toBe('commercial');
    const entry = library.get(t.outputs[0]!.assetId)!;
    expect(entry.sourceKind).toBe('ai-generated');
    expect(entry.license.asset.licenseId).toBe('Aether-Procedural-1.0');
    // Stored bytes re-gate clean.
    const bytes = findStoredGlb(entry.contentHash);
    expect(gateGlbBytes(bytes).ok).toBe(true);
  }, 60000);

  it('M36-T51: quality-gate failure rejects with zero library pollution', async () => {
    const svc = makeService([badProvider]);
    const before = library.list().length;
    const { task } = svc.createTask({ kind: 'model', providerId: 'bad-3d-fixture', modelId: 'bad-v1', prompt: 'bad' });
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.status).toBe('failed');
    expect(t.errorCode).toBe('OUTPUT_INVALID');
    expect(t.error).toContain('quality gate');
    expect(library.list().length).toBe(before);
  }, 60000);

  it('M36-T52: multi-output task is all-or-nothing at the gate', async () => {
    const svc = makeService([mixedProvider]);
    const before = library.list().length;
    const { task } = svc.createTask({ kind: 'model', providerId: 'mixed-3d-fixture', modelId: 'bad-v1', prompt: 'mixed' });
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.status).toBe('failed');
    expect(library.list().length).toBe(before);
  }, 60000);

  it('M36-T53: Agent texture input binds as baseColor and taints license to unverified', async () => {
    // Real Agent-generated sample texture from M4 (samples/agent-generated).
    const samplePath = path.join(process.cwd(), '..', '..', 'samples', 'agent-generated');
    const files = fs.existsSync(samplePath) ? fs.readdirSync(samplePath).filter((f) => f.endsWith('.webp')) : [];
    expect(files.length).toBeGreaterThan(0);
    const texBytes = new Uint8Array(fs.readFileSync(path.join(samplePath, files[0]!)));
    const unverified: LicenseRecord = {
      asset: layerFromCatalog('LicenseRef-Agent-Unverified', 'unverified', 'agent-mediated generation; terms unverified'),
      author: 'Muse (agent-mediated)', sourceUrl: 'internal://agent-channel',
      acquiredAt: new Date().toISOString(), verifiedBy: 'test', modificationHistory: [],
    };
    const imported = library.importAsset(texBytes, files[0]!, { license: unverified, sourceKind: 'ai-generated' });
    expect(imported.ok).toBe(true);
    storedBytes.set(imported.entry!.assetId, texBytes);
    const svc = makeService();
    const { task } = svc.createTask({
      kind: 'model', providerId: PROCEDURAL_PROVIDER_ID, modelId: 'house',
      prompt: 'house with agent texture',
      params: { seed: 2, textureInput: imported.entry!.assetId },
      inputs: [{ assetId: imported.entry!.assetId, role: 'texture' }],
    });
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.status).toBe('succeeded');
    expect(t.outputs[0]!.menu).toBe('unverified');
    const entry = library.get(t.outputs[0]!.assetId)!;
    const bytes = findStoredGlb(entry.contentHash);
    const { mesh } = readGlb(bytes);
    expect(mesh.textures.some((x) => x.id === `input-${imported.entry!.assetId}`)).toBe(true);
    expect(gateGlbBytes(bytes).ok).toBe(true);
  }, 60000);

  it('M36-T54: declared 3D providers refuse honestly (no credential / not implemented)', async () => {
    const svc = makeService();
    const { task } = svc.createTask({ kind: 'model', providerId: 'meshy', modelId: 'meshy-4', prompt: 'a chair' });
    await svc.queue.drain();
    const t = svc.queue.get(task.taskId)!;
    expect(t.status).toBe('failed');
    expect(t.errorCode).toBe('CREDENTIALS_MISSING');
    const svc2 = makeService([], { AETHER_CRED_MESHY_API_KEY: 'fixture-value-not-a-real-key' });
    const { task: task2 } = svc2.createTask({ kind: 'model', providerId: 'meshy', modelId: 'meshy-4', prompt: 'a chair' });
    await svc2.queue.drain();
    const t2 = svc2.queue.get(task2.taskId)!;
    expect(t2.status).toBe('failed');
    expect(t2.errorCode).toBe('PROVIDER_NOT_IMPLEMENTED');
  }, 60000);

  it('M36-T55: same params through the pipeline produce the same content hash', async () => {
    const svc = makeService();
    const a = svc.createTask({ kind: 'model', providerId: PROCEDURAL_PROVIDER_ID, modelId: 'rock', prompt: 'rock', params: { size: 1.5, seed: 8 }, idempotencyKey: 'a' });
    const b = svc.createTask({ kind: 'model', providerId: PROCEDURAL_PROVIDER_ID, modelId: 'rock', prompt: 'rock', params: { size: 1.5, seed: 8 }, idempotencyKey: 'b' });
    await svc.queue.drain();
    const ta = svc.queue.get(a.task.taskId)!;
    const tb = svc.queue.get(b.task.taskId)!;
    expect(ta.status).toBe('succeeded');
    expect(tb.status).toBe('succeeded');
    expect(ta.outputs[0]!.contentHash).toBe(tb.outputs[0]!.contentHash);
  }, 60000);
});
