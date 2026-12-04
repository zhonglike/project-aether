// In-memory PersistenceAdapter for tests and ephemeral scenes.
// Durable behavior is simulated: records are kept verbatim; load() replays
// deltas from the initial scene. Failure injection via `failNextAppend`.
import type { SceneData } from './scene.js';
import { applyDelta } from './delta.js';
import type { PersistenceAdapter, WalRecord } from './executor.js';

export class MemoryPersistence implements PersistenceAdapter {
  records: WalRecord[] = [];
  failNextAppend = false;
  private initialScene: SceneData;

  constructor(initialScene: SceneData) {
    this.initialScene = structuredClone(initialScene);
  }

  async append(record: WalRecord): Promise<void> {
    if (this.failNextAppend) {
      this.failNextAppend = false;
      throw new Error('injected append failure');
    }
    this.records.push(structuredClone(record));
  }

  async load(): Promise<{ state: SceneData; revision: number; records: WalRecord[] } | null> {
    if (this.records.length === 0) return null;
    let state = structuredClone(this.initialScene);
    let revision = 0;
    for (const rec of this.records) {
      if (rec.kind === 'commit' || rec.kind === 'transaction') {
        state = applyDelta(state, rec.delta);
        revision = rec.revision;
      }
    }
    return { state, revision, records: structuredClone(this.records) };
  }
}
