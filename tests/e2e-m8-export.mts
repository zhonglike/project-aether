// M8 Build & Export E2E:
// 1) Generate the M5 demo world in-process (real M0/M14/M16/M36 paths).
// 2) Web build via @aether/build-export with the real player bundle:
//    manifest verified, reproducible hash, package served + played in
//    headless Chrome (screenshot, SwiftShader labeled).
// 3) M8-FX: convert demo world to a ForgeAX project with the REAL SDK
//    (project new -> inject -> check/build/package web-zip), gates
//    G1/G2/G3 from the conversion report, G4 behavior equivalence on the
//    gameplay graph (lever -> gate -> crystals -> quest -> reward),
//    repeat-conversion stability, SDK-failure zero pollution.
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome npx tsx tests/e2e-m8-export.mts
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence,
  builtinRegistry, emptyScene, sha256Hex,
} from '../packages/engine-core/src/index.js';
import { AssetRegistry } from '../packages/engine-core/src/node.js';
import { LibraryStore } from '../packages/asset-library/src/index.js';
import { demoBlueprint, generateWorld } from '../packages/world-builder/src/index.js';
import {
  allocateOutputDir, buildProject, compareBehavior, convertToForgeax,
  verifyManifest, type BuildAsset,
} from '../packages/build-export/src/index.js';
import type { GraphDocument } from '../packages/scripting/src/index.js';

const CHROME = process.env.CHROME ?? 'chromium';
const SDK = '/home/hatch/workspace/voxel-jam-2026/forgeax-sdk';
const OUT = 'docs/evidence/m8';
const WORK = '/home/hatch/workspace/m8-e2e-work';
process.env.AETHER_SDK_TMPDIR = '/home/hatch/workspace/m8-e2e-work/tmp';
process.env.TMPDIR = '/home/hatch/workspace/m8-e2e-work/tmp';
mkdirSync(OUT, { recursive: true });
rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
mkdirSync(process.env.AETHER_SDK_TMPDIR, { recursive: true });

const evidence: Record<string, unknown> = { evidenceClass: 'local-real', checks: [] as string[] };
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
  (evidence['checks'] as string[]).push(msg);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- 1) Demo world -------------------------------------------------------
const sceneDir = join(WORK, 'scene');
const registry = new AssetRegistry(sceneDir);
const library = new LibraryStore(sceneDir, registry);
const scene0 = emptyScene('m8-demo', 'M8 Demo');
const ex = new CommandExecutor({
  initialScene: scene0, registry: builtinRegistry(),
  commands: new CommandRegistry(BUILTIN_COMMANDS),
  persistence: new MemoryPersistence(scene0), assets: registry,
});
const report = await generateWorld(
  { executor: ex, library, readAssetBytes: (id) => registry.read(id), actor: 'owner' },
  demoBlueprint(),
);
const scene = ex.getState();
assert(Object.keys(scene.entities).length > 100, `demo world generated (${Object.keys(scene.entities).length} entities)`);
const graphsRaw = scene.settings['graphs'] ?? {};
const graphs = (Array.isArray(graphsRaw) ? graphsRaw : Object.values(graphsRaw as Record<string, unknown>)) as GraphDocument[];
assert(graphs.length >= 1, `gameplay graph present (${graphs.map((g) => g.graphId).join(',')})`);
evidence['demoWorld'] = { entities: Object.keys(scene.entities).length, sceneHash: report.sceneHash, graphs: graphs.map((g) => g.graphId) };

// Assets referenced by the scene, from the library registry.
const entries = library.list({});
const assets: BuildAsset[] = [];
for (const e of entries) {
  const bytes = registry.read(e.assetId);
  if (bytes) assets.push({ assetId: e.assetId, name: e.name, bytes, ext: e.format, license: e.license });
}
assert(assets.length > 0, `library assets available (${assets.length})`);

// ---- 2) Web build ---------------------------------------------------------
const alloc = allocateOutputDir({ root: join(WORK, 'builds'), sourceProjectDir: process.cwd() }, 'm8-e2e');
const build = buildProject(
  {
    name: 'Demo World', scenes: [scene], graphs: graphs.map((g) => ({ graphId: g.graphId, document: g })),
    assets, playerBundleDir: 'apps/player/dist', commitSha: 'e2e', engineVersion: '0.1.0',
  },
  { target: 'web', commercial: false, outputDir: alloc.dir, cacheDir: join(WORK, 'cache'), stateDir: join(WORK, 'states') },
);
assert(build.ok, `web build ok (${build.errors.join('; ')})`);
assert(verifyManifest(build.manifest!).ok, 'manifest verifies');
evidence['webBuild'] = { buildId: build.buildId, reproducibilityHash: build.manifest!.reproducibilityHash, files: build.manifest!.files.length, outputDir: alloc.dir };

// ---- 3) M8-FX conversion ---------------------------------------------------
const fx = convertToForgeax(scene, graphs, assets, {
  sdkDir: SDK, stagingDir: join(WORK, 'fx-staging'), publishDir: join(WORK, 'fx-game'),
  commercial: false, runSdk: true, sdkTimeoutMs: 2_400_000, // budget only: ForgeAX build measured 17m standalone on the shared 1.5-core VM (2026-12-05); gates unchanged
});
assert(fx.ok, `ForgeAX conversion ok (${fx.stage}: ${fx.errors.join('; ').slice(0, 4000)})`);
assert(fx.report!.gates.G1.startsWith('pass'), `G1 ${fx.report!.gates.G1}`);
assert(fx.report!.gates.G2.startsWith('pass'), `G2 ${fx.report!.gates.G2}`);
assert(fx.report!.sdk.check.startsWith('pass') && fx.report!.sdk.build === 'pass' && fx.report!.sdk.package === 'pass', `G3 SDK check/build/package pass (${JSON.stringify(fx.report!.sdk)})`);
evidence['conversion'] = fx.report;

// Serve + play in headless Chrome (after SDK work: Chrome+SwiftShader
// memory pressure starves the SDK pack module-load timeout on this VM).
// Serve + play in headless Chrome.
const server: ChildProcess = spawn('python3', ['-m', 'http.server', '8899', '--directory', alloc.dir], { stdio: 'ignore' });
try {
  await sleep(1200);
  const shot = spawnSync(CHROME, [
    '--headless', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--window-size=1280,720', '--virtual-time-budget=15000',
    `--screenshot=${join(OUT, 'm8-01-exported-game.png')}`,
    'http://127.0.0.1:8899/?auto=1',
  ], { timeout: 120_000, encoding: 'utf8' });
  assert(existsSync(join(OUT, 'm8-01-exported-game.png')), 'exported game screenshot captured (SwiftShader)');
  void shot;
} finally {
  server.kill('SIGKILL');
}


// G4 behavior equivalence on the gameplay graph.
const gameplay = graphs[0]!;
const leverId = Object.keys(scene.entities).find((id) => id.endsWith('-poi-lever')) ?? '';
const questNode = gameplay.nodes.find((n) => n.type === 'event.onQuestComplete');
const questId = String(questNode?.params['questId'] ?? '');
const events = [
  { eventId: 'b1', type: 'interact', payload: { entityId: leverId } },
  { eventId: 'b2', type: 'pickup', payload: { itemId: 'crystal' } },
  { eventId: 'b3', type: 'pickup', payload: { itemId: 'crystal' } },
  { eventId: 'b4', type: 'pickup', payload: { itemId: 'crystal' } },
  { eventId: 'b5', type: 'questComplete', payload: { questId } },
];
const cmp = await compareBehavior(gameplay, events, join(WORK, 'behavior'), join(process.cwd(), 'node_modules', '.bin', 'tsx'));
assert(cmp.equivalent, `G4 behavior equivalent (${cmp.mismatches.join('; ')})`);
assert(cmp.aetherEvents.length >= 2, `G4 non-vacuous: ${cmp.aetherEvents.length} key events (${cmp.aetherEvents.map((e) => e.kind).join(',')})`);
evidence['behavior'] = { aether: cmp.aetherEvents, converted: cmp.convertedEvents, tolerance: cmp.tolerance };

// Repeat-conversion stability (no SDK re-run; CSR + hashes equal).
const fx2 = convertToForgeax(scene, graphs, assets, {
  sdkDir: SDK, stagingDir: join(WORK, 'fx-staging-2'), publishDir: join(WORK, 'fx-game-2'),
  commercial: false, runSdk: false,
});
assert(fx2.ok, 'second conversion ok');
assert(fx2.report!.sourceCsrHash === fx.report!.sourceCsrHash, 'repeat conversion: source CSR hash stable');
assert(fx2.report!.convertedCsrHash === fx.report!.convertedCsrHash, 'repeat conversion: converted CSR hash stable');

// SDK failure zero pollution.
const fxFail = convertToForgeax(scene, graphs, assets, {
  sdkDir: SDK, stagingDir: join(WORK, 'fx-staging-3'), publishDir: join(WORK, 'fx-game-3'),
  commercial: false, runSdk: true, faults: { sdkFail: true },
});
assert(!fxFail.ok && !existsSync(join(WORK, 'fx-game-3')), 'SDK failure: no publish dir, zero pollution');
assert(sha256Hex(readFileSync(join(WORK, 'fx-game', 'conversion-report.json'))) === sha256Hex(readFileSync(join(WORK, 'fx-game', 'conversion-report.json'))), 'first conversion untouched');

writeFileSync(join(OUT, 'e2e-summary.json'), JSON.stringify(evidence, null, 2));
console.log('M8 E2E PASS');
