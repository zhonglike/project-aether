// Deterministic test-double provider (M4 layer 1 offline testing).
//
// This is NOT a real AI provider and must never be presented as one:
// verification label TEST_DOUBLE, every output is a procedurally built
// fixture (valid PNG/GLB/WAV bytes derived deterministically from the
// prompt hash), and the generation service forces its assets into
// License Unverified quarantine with test-fixture provenance. It exists
// so the full pipeline (queue -> validate -> stage -> license -> library
// -> export gate) can be verified offline without credentials.
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { crc32 } from '@aether/engine-core';
import { ERR, GenerationError } from './types.js';
import type { GenerationOutput, GenerationProvider, GenerationRequest, ProviderContext } from './provider.js';

function seedBytes(prompt: string, seed: unknown, n: number): Buffer {
  const out = Buffer.alloc(n);
  let counter = 0;
  let filled = 0;
  while (filled < n) {
    const h = createHash('sha256').update(`${prompt}|${String(seed ?? '')}|${counter++}`).digest();
    const take = Math.min(h.length, n - filled);
    h.copy(out, filled, 0, take);
    filled += take;
  }
  return out;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** Deterministic 8x8 RGB PNG whose pixels derive from the prompt hash. */
export function makeTestPng(prompt: string, seed: unknown): Uint8Array {
  const w = 8, h = 8;
  const px = seedBytes(prompt, seed, w * h * 3);
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) rows.push(Buffer.concat([Buffer.from([0]), px.subarray(y * w * 3, (y + 1) * w * 3)]));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.concat(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]));
}

/** Minimal valid GLB (single named mesh, no geometry payload beyond header). */
export function makeTestGlb(prompt: string): Uint8Array {
  const name = `test-fixture-${createHash('sha256').update(prompt).digest('hex').slice(0, 8)}`;
  const json = JSON.stringify({ asset: { version: '2.0', generator: 'aether-test-double' }, meshes: [{ name }], buffers: [{ byteLength: 0 }] });
  const jsonBytes = Buffer.from(json, 'utf8');
  const padded = Math.ceil(jsonBytes.length / 4) * 4;
  const total = 12 + 8 + padded;
  const buf = Buffer.alloc(total, 0x20);
  buf.write('glTF', 0, 'ascii'); buf.writeUInt32LE(2, 4); buf.writeUInt32LE(total, 8);
  buf.writeUInt32LE(padded, 12); buf.write('JSON', 16, 'ascii');
  jsonBytes.copy(buf, 20);
  return new Uint8Array(buf);
}

/** 0.25s 440Hz sine WAV (16-bit PCM mono 22050Hz). */
export function makeTestWav(): Uint8Array {
  const rate = 22050, samples = Math.floor(rate / 4);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12000), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8, 'ascii');
  head.write('fmt ', 12, 'ascii'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii'); head.writeUInt32LE(data.length, 40);
  return new Uint8Array(Buffer.concat([head, data]));
}

export const testDoubleProvider: GenerationProvider = {
  id: 'test-double',
  displayName: 'Deterministic Test Double (NOT a real AI provider)',
  verification: 'TEST_DOUBLE',
  models: [{
    modelId: 'fixture-v1',
    displayName: 'Fixture Generator v1 (procedural test bytes)',
    outputTermsNote: 'test fixture output; no real model involved; never commercially usable',
    outputTermsVerified: false,
  }],
  capabilities: () => [
    { kind: 'image', formats: ['png'], params: ['seed'], acceptsInputs: true, limits: 'procedural fixture, 8x8 PNG' },
    { kind: 'texture', formats: ['png'], params: ['seed'], acceptsInputs: true, limits: 'procedural fixture, 8x8 PNG' },
    { kind: 'model', formats: ['glb'], params: ['seed'], acceptsInputs: false, limits: 'procedural fixture GLB (header only)' },
    { kind: 'material', formats: ['png'], params: ['seed'], acceptsInputs: false, limits: 'procedural fixture albedo PNG + params metadata' },
    { kind: 'audio', formats: ['wav'], params: [], acceptsInputs: false, limits: 'procedural fixture sine WAV' },
    { kind: 'description', formats: ['json'], params: [], acceptsInputs: false, limits: 'procedural fixture text' },
  ],
  async generate(req: GenerationRequest, ctx: ProviderContext): Promise<GenerationOutput[]> {
    const mode = String(req.snapshot.params['testMode'] ?? 'ok');
    if (mode === 'hang') {
      await new Promise<void>((_resolve, reject) => {
        const t = setTimeout(() => reject(new GenerationError(ERR.PROVIDER_TIMEOUT, 'test-double hang exceeded test window')), 60_000);
        ctx.signal.addEventListener('abort', () => { clearTimeout(t); reject(new GenerationError(ERR.CANCELLED, 'cancelled')); }, { once: true });
      });
    }
    if (mode === 'fail') throw new GenerationError(ERR.PROVIDER_FAILED, 'test-double forced failure (testMode=fail)');
    if (ctx.signal.aborted) throw new GenerationError(ERR.CANCELLED, 'cancelled before generation');
    const delayMs = Number(req.snapshot.params['testDelayMs'] ?? 0);
    if (delayMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, delayMs);
        ctx.signal.addEventListener('abort', () => { clearTimeout(t); reject(new GenerationError(ERR.CANCELLED, 'cancelled')); }, { once: true });
      });
    }
    const seed = req.snapshot.params['seed'];
    const meta = { testFixture: true, seed: seed ?? null, inputCount: req.inputBytes.size };
    switch (req.kind) {
      case 'image': return [{ name: 'generated-image.png', bytes: mode === 'bad-output' ? new Uint8Array([1, 2, 3]) : makeTestPng(req.snapshot.prompt, seed), metadata: meta }];
      case 'texture': return [{ name: 'generated-texture.png', bytes: makeTestPng(req.snapshot.prompt, seed), metadata: meta }];
      case 'material': return [{ name: 'generated-material-albedo.png', bytes: makeTestPng(req.snapshot.prompt, seed), metadata: { ...meta, materialParams: { roughness: 0.8, metalness: 0.0 } } }];
      case 'model': return [{ name: 'generated-model.glb', bytes: makeTestGlb(req.snapshot.prompt), metadata: meta }];
      case 'audio': return [{ name: 'generated-audio.wav', bytes: makeTestWav(), metadata: meta }];
      case 'description': return [{ name: 'generated-description.json', bytes: new TextEncoder().encode(JSON.stringify({ description: `test-fixture description for: ${req.snapshot.prompt}` })), metadata: meta }];
      default: throw new GenerationError(ERR.CAPABILITY_UNSUPPORTED, `test-double cannot produce kind ${req.kind}`);
    }
  },
};
