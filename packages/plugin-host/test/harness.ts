// Shared M27 test harness: real CommandExecutor (M0) + real LibraryStore
// (M16) + real PluginManager with sandboxed child processes.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
} from '@aether/engine-core';
import { LibraryStore } from '@aether/asset-library';
import { PluginManager } from '../src/index.js';
import type { PluginBundle } from '../src/index.js';

export const SAMPLES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'samples');

export function bundleFromDir(dir: string): PluginBundle {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as unknown;
  const files: Record<string, string> = {};
  const walk = (d: string, rel: string): void => {
    for (const name of fs.readdirSync(d)) {
      const full = path.join(d, name);
      const r = rel ? `${rel}/${name}` : name;
      if (fs.statSync(full).isDirectory()) walk(full, r);
      else if (name !== 'manifest.json') files[r] = fs.readFileSync(full).toString('base64');
    }
  };
  walk(dir, '');
  return { manifest, files };
}

export function bundleFromSource(manifest: Record<string, unknown>, entrySource: string, extraFiles: Record<string, string> = {}): PluginBundle {
  const files: Record<string, string> = {
    'index.mjs': Buffer.from(entrySource, 'utf8').toString('base64'),
  };
  for (const [p, content] of Object.entries(extraFiles)) {
    files[p] = Buffer.from(content, 'utf8').toString('base64');
  }
  return {
    manifest: {
      format: 'aether-plugin', formatVersion: 1, name: String(manifest['id'] ?? 'test-plugin'),
      version: '1.0.0', sdk: '^1.0.0', entry: 'index.mjs', license: 'MIT',
      permissions: [], ...manifest,
    },
    files,
  };
}

export interface World {
  dir: string;
  sceneDir: string;
  executor: CommandExecutor;
  persistence: MemoryPersistence;
  library: LibraryStore;
  manager: PluginManager;
  cleanup(): Promise<void>;
}

export async function makeWorld(opts: { callTimeoutMs?: number } = {}): Promise<World> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m27-'));
  const sceneDir = path.join(dir, 'scene');
  fs.mkdirSync(sceneDir, { recursive: true });
  const scene = emptyScene('scene-m27', 'M27 Test Scene');
  const persistence = new MemoryPersistence(scene);
  const executor = new CommandExecutor({
    initialScene: scene,
    registry: builtinRegistry(),
    persistence,
  });
  const library = new LibraryStore(sceneDir);
  const manager = new PluginManager(sceneDir, { authority: executor, library }, {
    ...(opts.callTimeoutMs ? { callTimeoutMs: opts.callTimeoutMs } : {}),
  });
  await manager.init();
  return {
    dir, sceneDir, executor, persistence, library, manager,
    async cleanup() {
      await manager.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function installGrantActivate(
  world: World,
  bundle: PluginBundle,
  grants: string[],
): Promise<string> {
  const status = world.manager.install(bundle);
  for (const g of grants) await world.manager.grant(status.id, g, 'test-owner');
  await world.manager.activate(status.id);
  return status.id;
}

export function entityCount(world: World): number {
  return Object.keys(world.executor.getState().entities).length;
}
