// Content-addressed build cache: outputs keyed by input hash. Unchanged
// inputs → cache hit (byte-identical output reused); a changed asset only
// invalidates outputs whose input set includes it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from '@aether/engine-core';
import { hashObject } from './manifest.js';

export interface CacheEntry {
  inputHash: string;
  outputHash: string;
  producedAt: string;
}

export class BuildCache {
  private index = new Map<string, CacheEntry>();
  constructor(private dir: string) {
    mkdirSync(dir, { recursive: true });
    const p = join(dir, 'index.json');
    if (existsSync(p)) {
      try {
        const raw = JSON.parse(readFileSync(p, 'utf8')) as Record<string, CacheEntry>;
        for (const [k, v] of Object.entries(raw)) this.index.set(k, v);
      } catch { /* corrupt index → start empty (cache is disposable) */ }
    }
  }

  /** Key for an output produced from a set of named inputs. */
  static inputHash(kind: string, inputs: Record<string, string>): string {
    return hashObject({ kind, inputs });
  }

  get(inputHash: string): Uint8Array | null {
    const e = this.index.get(inputHash);
    if (!e) return null;
    const p = join(this.dir, e.outputHash);
    if (!existsSync(p)) return null;
    const bytes = readFileSync(p);
    if (sha256Hex(bytes) !== e.outputHash) return null; // corrupt → miss
    return bytes;
  }

  put(inputHash: string, bytes: Uint8Array): string {
    const outputHash = sha256Hex(bytes);
    writeFileSync(join(this.dir, outputHash), bytes);
    this.index.set(inputHash, { inputHash, outputHash, producedAt: new Date().toISOString() });
    writeFileSync(join(this.dir, 'index.json'), JSON.stringify(Object.fromEntries(this.index), null, 2));
    return outputHash;
  }

  stats(): { entries: number } { return { entries: this.index.size }; }
}
