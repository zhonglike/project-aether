// Example 05 — Export the village as a playable web build.
// Prerequisite: pnpm --filter @aether/player run build  (player bundle)
// Run: ./node_modules/.bin/tsx docs/ai-authoring/examples/05-export-web.mts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence,
  builtinRegistry, emptyScene,
} from '../../../packages/engine-core/src/index.js';
import { AssetRegistry } from '../../../packages/engine-core/src/node.js';
import { LibraryStore } from '../../../packages/asset-library/src/index.js';
import { demoBlueprint, generateWorld } from '../../../packages/world-builder/src/index.js';
import { allocateOutputDir, buildProject, verifyManifest, type BuildAsset } from '../../../packages/build-export/src/index.js';
import type { GraphDocument } from '../../../packages/scripting/src/index.js';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`  ok: ${msg}`);
}

assert(fs.existsSync('apps/player/dist/index.html'), 'player bundle built (pnpm --filter @aether/player run build)');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-example05-'));
const sceneDir = path.join(work, 'scene');
const registry = new AssetRegistry(sceneDir);
const library = new LibraryStore(sceneDir, registry);
const scene0 = emptyScene('village', 'Village');
const ex = new CommandExecutor({
  initialScene: scene0, registry: builtinRegistry(),
  commands: new CommandRegistry(BUILTIN_COMMANDS),
  persistence: new MemoryPersistence(scene0), assets: registry,
});
await ex.recover();
await generateWorld({ executor: ex, library, readAssetBytes: (id) => registry.read(id), actor: 'owner' }, demoBlueprint());

const scene = ex.getState();
const graphsRaw = scene.settings['graphs'] ?? {};
const graphs = (Array.isArray(graphsRaw) ? graphsRaw : Object.values(graphsRaw as Record<string, unknown>)) as GraphDocument[];
const assets: BuildAsset[] = [];
for (const e of library.list({})) {
  const bytes = registry.read(e.assetId);
  if (bytes) assets.push({ assetId: e.assetId, name: e.name, bytes, ext: e.format, license: e.license });
}
assert(graphs.length >= 1 && assets.length > 0, `build inputs ready (${graphs.length} graphs, ${assets.length} assets)`);

const alloc = allocateOutputDir({ root: path.join(work, 'builds'), sourceProjectDir: process.cwd() }, 'example05');
const build = buildProject(
  {
    name: 'Village', scenes: [scene],
    graphs: graphs.map((g) => ({ graphId: g.graphId, document: g })),
    assets, playerBundleDir: 'apps/player/dist', commitSha: 'example', engineVersion: '0.1.0',
  },
  { target: 'web', commercial: true, outputDir: alloc.dir, cacheDir: path.join(work, 'cache'), stateDir: path.join(work, 'states') },
);
assert(build.ok, `commercial web build ok (${build.errors.join('; ')})`);
assert(verifyManifest(build.manifest!).ok, 'build manifest verifies');
console.log(`output: ${alloc.dir}`);
console.log(`reproducibilityHash: ${build.manifest!.reproducibilityHash}`);
console.log(`files: ${build.manifest!.files.length}, cache hits/misses: ${build.cacheHits}/${build.cacheMisses}`);
console.log('serve it with: python3 -m http.server 8899 --directory <output>  then open http://127.0.0.1:8899/');
console.log('PASS 05-export-web');
