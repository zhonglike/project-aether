// M5 blueprint version store: integrity-protected persistence, structural
// diff, rollback-as-new-version. Blueprints are project data; a tampered
// stored blueprint is refused, never silently executed.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { canonicalJson, sha256Hex } from '@aether/engine-core';
import { blueprintHash, parseBlueprint, type WorldBlueprint } from './blueprint.js';

export class BlueprintStoreError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'BlueprintStoreError';
  }
}

interface StoredBlueprint {
  blueprint: WorldBlueprint;
  contentHash: string;
  savedAt: string;
  /** Integrity hash over canonical {blueprint, contentHash}. */
  integrity: string;
}

export interface BlueprintVersionInfo {
  blueprintId: string;
  version: number;
  name: string;
  contentHash: string;
  savedAt: string;
}

export interface BlueprintDiffEntry {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
}

function integrityOf(bp: WorldBlueprint, contentHash: string): string {
  return sha256Hex(canonicalJson({ blueprint: bp, contentHash }));
}

export class BlueprintStore {
  constructor(private dir: string) {
    fs.mkdirSync(dir, { recursive: true });
  }

  private fileFor(blueprintId: string, version: number): string {
    if (!/^[\w][\w.-]*$/.test(blueprintId)) throw new BlueprintStoreError('VALIDATION', `invalid blueprintId ${blueprintId}`);
    return path.join(this.dir, `${blueprintId}.v${version}.json`);
  }

  private read(file: string): StoredBlueprint {
    let parsed: StoredBlueprint;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as StoredBlueprint;
    } catch {
      throw new BlueprintStoreError('INTEGRITY_ERROR', `stored blueprint ${path.basename(file)} is unreadable`);
    }
    if (integrityOf(parsed.blueprint, parsed.contentHash) !== parsed.integrity) {
      throw new BlueprintStoreError('INTEGRITY_ERROR', `stored blueprint ${path.basename(file)} failed integrity check (record may have been tampered with)`);
    }
    const check = parseBlueprint(parsed.blueprint);
    if (!check.ok || !check.blueprint) {
      throw new BlueprintStoreError('INTEGRITY_ERROR', `stored blueprint ${path.basename(file)} no longer parses: ${check.errors.join('; ')}`);
    }
    return parsed;
  }

  list(): BlueprintVersionInfo[] {
    const out: BlueprintVersionInfo[] = [];
    for (const name of fs.readdirSync(this.dir).sort()) {
      if (!name.endsWith('.json')) continue;
      const stored = this.read(path.join(this.dir, name));
      out.push({
        blueprintId: stored.blueprint.blueprintId,
        version: stored.blueprint.version,
        name: stored.blueprint.name,
        contentHash: stored.contentHash,
        savedAt: stored.savedAt,
      });
    }
    return out.sort((a, b) => a.blueprintId.localeCompare(b.blueprintId) || a.version - b.version);
  }

  latestVersion(blueprintId: string): number {
    let best = 0;
    for (const info of this.list()) if (info.blueprintId === blueprintId) best = Math.max(best, info.version);
    return best;
  }

  /** Save as the next version of its blueprintId. Content is validated first. */
  save(bp: WorldBlueprint): BlueprintVersionInfo {
    const check = parseBlueprint(bp);
    if (!check.ok || !check.blueprint) {
      throw new BlueprintStoreError('VALIDATION', `blueprint invalid: ${check.errors.join('; ')}`);
    }
    const version = this.latestVersion(bp.blueprintId) + 1;
    const stored: StoredBlueprint = {
      blueprint: { ...check.blueprint, version },
      contentHash: blueprintHash(check.blueprint),
      savedAt: new Date().toISOString(),
      integrity: '',
    };
    stored.integrity = integrityOf(stored.blueprint, stored.contentHash);
    const file = this.fileFor(bp.blueprintId, version);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(stored, null, 2));
    fs.renameSync(tmp, file);
    return { blueprintId: bp.blueprintId, version, name: bp.name, contentHash: stored.contentHash, savedAt: stored.savedAt };
  }

  get(blueprintId: string, version?: number): WorldBlueprint {
    const v = version ?? this.latestVersion(blueprintId);
    if (v === 0) throw new BlueprintStoreError('NOT_FOUND', `blueprint ${blueprintId} not found`);
    return structuredClone(this.read(this.fileFor(blueprintId, v)).blueprint);
  }

  /** Rollback = re-save an old version's content as a new version (history kept). */
  rollback(blueprintId: string, toVersion: number): BlueprintVersionInfo {
    const old = this.get(blueprintId, toVersion);
    return this.save(old);
  }
}

/** Structural diff between two blueprints (path-level, deterministic order). */
export function diffBlueprints(a: WorldBlueprint, b: WorldBlueprint): BlueprintDiffEntry[] {
  const out: BlueprintDiffEntry[] = [];
  const walk = (pathStr: string, x: unknown, y: unknown): void => {
    if (canonicalJson(x) === canonicalJson(y)) return;
    if (Array.isArray(x) && Array.isArray(y)) {
      const byId = (arr: unknown[]): Map<string, unknown> | null => {
        const m = new Map<string, unknown>();
        for (const item of arr) {
          if (typeof item !== 'object' || item === null || typeof (item as { id?: unknown }).id !== 'string') return null;
          m.set((item as { id: string }).id, item);
        }
        return m;
      };
      const mx = byId(x), my = byId(y);
      if (mx && my) {
        for (const id of [...new Set([...mx.keys(), ...my.keys()])].sort()) {
          if (!mx.has(id)) out.push({ path: `${pathStr}[${id}]`, kind: 'added', after: my.get(id) });
          else if (!my.has(id)) out.push({ path: `${pathStr}[${id}]`, kind: 'removed', before: mx.get(id) });
          else walk(`${pathStr}[${id}]`, mx.get(id), my.get(id));
        }
        return;
      }
      out.push({ path: pathStr, kind: 'changed', before: x, after: y });
      return;
    }
    if (typeof x === 'object' && x !== null && typeof y === 'object' && y !== null) {
      const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])].sort();
      for (const k of keys) {
        if (!(k in (x as Record<string, unknown>))) out.push({ path: `${pathStr}.${k}`, kind: 'added', after: (y as Record<string, unknown>)[k] });
        else if (!(k in (y as Record<string, unknown>))) out.push({ path: `${pathStr}.${k}`, kind: 'removed', before: (x as Record<string, unknown>)[k] });
        else walk(`${pathStr}.${k}`, (x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k]);
      }
      return;
    }
    out.push({ path: pathStr, kind: 'changed', before: x, after: y });
  };
  const { version: _va, ...ra } = a;
  const { version: _vb, ...rb } = b;
  walk('blueprint', ra, rb);
  return out;
}
