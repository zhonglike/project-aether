// Hot reload watcher: watches a directory, re-imports changed asset files,
// emits events. Debounced; never crashes on unreadable files.
import { watch, type FSWatcher } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AssetPipeline, ImportResult } from './import.js';

export interface WatchEvent {
  type: 'imported' | 'rejected' | 'error';
  name: string;
  result?: ImportResult;
  error?: string;
}

const WATCHED_EXT = new Set(['glb', 'gltf', 'obj', 'stl', 'png', 'jpg', 'jpeg', 'wav', 'mp3', 'ogg']);

export class AssetWatcher {
  private watcher: FSWatcher | null = null;
  private timers = new Map<string, NodeJS.Timeout>();

  constructor(
    private dir: string,
    private pipeline: AssetPipeline,
    private onEvent: (e: WatchEvent) => void,
  ) {}

  start(): void {
    this.watcher = watch(this.dir, (_event, filename) => {
      if (!filename) return;
      const name = filename.toString();
      const ext = name.toLowerCase().split('.').pop() ?? '';
      if (!WATCHED_EXT.has(ext)) return;
      const existing = this.timers.get(name);
      if (existing) clearTimeout(existing);
      this.timers.set(name, setTimeout(() => void this.handle(name), 250));
    });
  }

  private async handle(name: string): Promise<void> {
    try {
      const bytes = new Uint8Array(await readFile(join(this.dir, name)));
      const siblings = await readdir(this.dir).catch(() => []);
      const result = await this.pipeline.importAsset(bytes, name, { availableFiles: siblings, source: 'watch' });
      this.onEvent({ type: result.ok ? 'imported' : 'rejected', name, result });
    } catch (err) {
      this.onEvent({ type: 'error', name, error: err instanceof Error ? err.message : String(err) });
    }
  }

  stop(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.watcher?.close();
    this.watcher = null;
  }
}
