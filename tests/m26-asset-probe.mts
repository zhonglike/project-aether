import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AssetRegistry } from '../packages/engine-core/src/node.js';
import { LibraryStore } from '../packages/asset-library/src/index.js';
import { coerceParams, generatorById, qualityGate, writeGlb } from '../packages/modeling/src/index.js';

function time<T>(label: string, fn: () => T): T {
  const t = performance.now();
  const r = fn();
  console.log(`${label}: ${(performance.now() - t).toFixed(1)}ms`);
  return r;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m26-asset-'));
try {
  const registry = new AssetRegistry(path.join(dir, 'scene'));
  const library = new LibraryStore(path.join(dir, 'scene'), registry);
  for (const [gen, params] of [
    ['house', { windows: 3, seed: 421 }],
    ['vegetation', { variant: 'tree', height: 4.2, seed: 127 }],
    ['rock', { size: 1.4, seed: 211 }],
  ] as const) {
    const def = generatorById(gen)!;
    const coerced = coerceParams(def, params as Record<string, string | number | boolean>).coerced;
    const mesh = time(`${gen} generate`, () => def.generate(coerced));
    const gate = time(`${gen} qualityGate`, () => qualityGate(mesh));
    console.log(`  gate ok=${gate.ok} tris=${mesh.indices.length / 3}`);
    const bytes = time(`${gen} writeGlb`, () => writeGlb(mesh));
    time(`${gen} library.importAsset`, () => library.importAsset(bytes, `probe-${gen}`, {
      license: { asset: { licenseId: 'AETHER-PROCEDURAL', verification: 'verified', basis: 'probe' }, author: 'probe', sourceUrl: 'probe', acquiredAt: new Date().toISOString(), modificationHistory: [] } as never,
      sourceKind: 'ai-generated', sourceDetail: 'probe', tags: ['probe'], category: def.category,
    }));
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
