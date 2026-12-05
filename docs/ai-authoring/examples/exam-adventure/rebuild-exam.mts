// Exam Stage B export + Stage D clean rebuild.
// Run after build-exam.mts: ./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/rebuild-exam.mts
// Evidence: docs/evidence/agent-guide/{stage-d.json,build-manifest.json,ember-vale-web.png}
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, builtinRegistry, emptyScene,
  type SceneData,
} from '../../../../packages/engine-core/src/index.js';
import { SceneStore } from '../../../../packages/engine-core/src/node.js';
import { LibraryStore } from '../../../../packages/asset-library/src/index.js';
import { allocateOutputDir, buildProject, verifyManifest, type BuildAsset } from '../../../../packages/build-export/src/index.js';
import type { GraphDocument } from '../../../../packages/scripting/src/index.js';
import {
  Checks, EVIDENCE, OBJECTIVES, SCENE_ID, WORK, entityPos, interact,
  loadRuntime, settle, walkTo, writeEvidence,
} from './exam-lib.mts';

const checks = new Checks();
// /opt/meta-chromium/chrome requires a WebGL domain policy on this VM;
// the Chrome-for-Testing binary (same one tests/e2e-m8-export.mts uses)
// runs headless WebGL directly.
const CHROME = process.env.CHROME
  ?? (fs.existsSync('/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome')
    ? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome'
    : '/opt/meta-chromium/chrome');
const scene = JSON.parse(fs.readFileSync(path.join(WORK, 'exam-scene.json'), 'utf8')) as SceneData;
const ids = JSON.parse(fs.readFileSync(path.join(WORK, 'exam-ids.json'), 'utf8')) as {
  elder: string; lever: string; beacon: string; crystals: string[]; stageBHash: string;
};

const store = new SceneStore(path.join(WORK, 'scene-store'));
const library = new LibraryStore(path.join(WORK, 'scene-store'), store.assets);
const assets: BuildAsset[] = [];
for (const e of library.list({})) {
  const bytes = store.assets.read(e.assetId);
  if (bytes) assets.push({ assetId: e.assetId, name: e.name, bytes, ext: e.format, license: e.license });
}
store.close();
const graphsRaw = scene.settings['graphs'] ?? {};
const graphs = (Array.isArray(graphsRaw) ? graphsRaw : Object.values(graphsRaw as Record<string, unknown>)) as GraphDocument[];
checks.check('build inputs ready', graphs.length >= 2 && assets.length > 0, `${graphs.length} graphs, ${assets.length} assets`);

function buildWeb(label: string, cacheDir: string, stateDir: string) {
  const alloc = allocateOutputDir({ root: path.join(WORK, 'builds'), sourceProjectDir: process.cwd() }, label);
  const t0 = Date.now();
  const build = buildProject(
    { name: 'Ember Vale', scenes: [scene], graphs: graphs.map((g) => ({ graphId: g.graphId, document: g })), assets, playerBundleDir: 'apps/player/dist', commitSha: 'exam', engineVersion: '0.1.0' },
    { target: 'web', commercial: true, outputDir: alloc.dir, cacheDir, stateDir },
  );
  return { build, dir: alloc.dir, ms: Date.now() - t0 };
}

// ---- Stage B web build + real browser run --------------------------------------
const b1 = buildWeb('ember-vale', path.join(WORK, 'cache-b'), path.join(WORK, 'states-b'));
checks.check('Stage B commercial web build ok', b1.build.ok, b1.build.errors.join('; '));
checks.check('build manifest verifies', verifyManifest(b1.build.manifest!).ok);
const reproHash = b1.build.manifest!.reproducibilityHash;
fs.mkdirSync(EVIDENCE, { recursive: true });
fs.writeFileSync(path.join(EVIDENCE, 'build-manifest.json'), JSON.stringify(b1.build.manifest, null, 2));
checks.check('scene1 alias present', fs.existsSync(path.join(b1.dir, 'scenes/scene1.json')));
checks.check('LICENSES.txt present', fs.existsSync(path.join(b1.dir, 'LICENSES.txt')));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const server: ChildProcess = spawn('python3', ['-m', 'http.server', '8899', '--directory', b1.dir], { stdio: 'ignore' });
let domOk = false;
let shotBytes = 0;
try {
  await sleep(1500);
  const shotPath = path.join(EVIDENCE, 'ember-vale-web.png');
  const shot = spawnSync(CHROME, [
    '--headless', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--window-size=1280,720', '--virtual-time-budget=20000', `--screenshot=${shotPath}`,
    'http://127.0.0.1:8899/',
  ], { timeout: 120000, encoding: 'utf8' });
  void shot;
  shotBytes = fs.existsSync(shotPath) ? fs.statSync(shotPath).size : 0;
  checks.check('browser screenshot captured (SwiftShader)', shotBytes > 20000, `${shotBytes} bytes`);
  // dump-dom races the async scene load + WASM physics init, so poll the
  // live DOM over CDP with real-time waits until the HUD populates.
  const cdp: ChildProcess = spawn(CHROME, [
    '--headless', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--remote-debugging-port=9223', 'http://127.0.0.1:8899/',
  ], { stdio: 'ignore' });
  try {
    let wsUrl = '';
    for (let i = 0; i < 40 && !wsUrl; i++) {
      try {
        const list = await (await fetch('http://127.0.0.1:9223/json/list')).json() as { webSocketDebuggerUrl?: string; url?: string }[];
        wsUrl = list.find((t) => t.url?.includes('8899'))?.webSocketDebuggerUrl ?? '';
      } catch { /* not up yet */ }
      if (!wsUrl) await sleep(500);
    }
    if (!wsUrl) throw new Error('CDP target not found');
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error('CDP ws error')); });
    let msgId = 0;
    const pending = new Map<number, (v: string) => void>();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as { id?: number; result?: { result?: { value?: string } } };
      if (msg.id && pending.has(msg.id)) pending.get(msg.id)!(msg.result?.result?.value ?? '');
    };
    const evalText = (): Promise<string> => new Promise((resolve) => {
      const id = ++msgId;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: 'document.body ? document.body.innerText : ""', returnByValue: true } }));
    });
    let bodyText = '';
    for (let i = 0; i < 45 && !domOk; i++) {
      bodyText = await evalText();
      domOk = bodyText.includes('Gather the vale crystals') && bodyText.includes('Ember Vale') && bodyText.includes(OBJECTIVES.talk);
      if (!domOk) await sleep(2000);
    }
    console.log(`  CDP DOM poll: quest=${bodyText.includes('Gather the vale crystals')} scene=${bodyText.includes('Ember Vale')} objective=${bodyText.includes(OBJECTIVES.talk)}`);
    ws.close();
  } finally {
    cdp.kill('SIGKILL');
  }
  checks.check('browser DOM shows quest + scene name + objective', domOk);
} finally {
  server.kill('SIGKILL');
}

// ---- Stage D: fresh data dir, reopen from exported scene JSON -------------------
const dDir = path.join(WORK, 'stage-d-store');
fs.rmSync(dDir, { recursive: true, force: true });
const dStore = new SceneStore(dDir);
dStore.create(scene);
const dEx = new CommandExecutor({
  initialScene: emptyScene(SCENE_ID, 'Ember Vale'), registry: builtinRegistry(),
  commands: new CommandRegistry(BUILTIN_COMMANDS), persistence: dStore, assets: dStore.assets,
});
await dEx.recover();
checks.check('Stage D reopen: state hash matches Stage B', dEx.getStateHash() === ids.stageBHash, dEx.getStateHash().slice(0, 12));
dStore.close();

const b2 = buildWeb('ember-vale-d', path.join(WORK, 'cache-d'), path.join(WORK, 'states-d'));
checks.check('Stage D rebuild ok', b2.build.ok, b2.build.errors.join('; '));
checks.check('Stage D reproducibility hash matches', b2.build.manifest!.reproducibilityHash === reproHash,
  `${b2.build.manifest!.reproducibilityHash.slice(0, 12)} vs ${reproHash.slice(0, 12)}`);

// Win playthrough on the Stage D scene.
const rt = await loadRuntime(dEx.getState());
const elderPos = entityPos(scene, ids.elder);
const leverPos = entityPos(scene, ids.lever);
checks.check('Stage D: walk to elder', walkTo(rt, elderPos.x, elderPos.z));
await interact(rt);
checks.check('Stage D: walk to lever', walkTo(rt, leverPos.x, leverPos.z));
await interact(rt);
checks.check('Stage D: cross bridge', walkTo(rt, 34, -1));
for (const cid of ids.crystals) {
  const p = entityPos(scene, cid);
  checks.check(`Stage D: walk to ${cid.split('-').pop()}`, walkTo(rt, p.x, p.z));
  await interact(rt);
}
const bp = entityPos(scene, ids.beacon);
checks.check('Stage D: walk to beacon', walkTo(rt, bp.x, bp.z));
settle(rt, 20);
await rt.flushScripts();
checks.check('Stage D: win reproduced', rt.state.flags.get('gameWon') === true && rt.objective === OBJECTIVES.win);
rt.dispose();

writeEvidence('stage-d.json', {
  stage: 'D-clean-rebuild',
  stageBBuild: { buildId: b1.build.buildId, ms: b1.ms, reproducibilityHash: reproHash, files: b1.build.manifest!.files.length, outputDir: b1.dir },
  browser: { screenshot: 'ember-vale-web.png', screenshotBytes: shotBytes, domAssertions: domOk, renderer: 'SwiftShader (GPU NOT VERIFIED)' },
  stageD: { reopenedHash: dEx.getStateHash(), expectedHash: ids.stageBHash, rebuildHash: b2.build.manifest!.reproducibilityHash, rebuildMs: b2.ms },
  checks: checks.results,
});
console.log(`PASS rebuild-exam: ${checks.passed} checks, reproHash=${reproHash.slice(0, 12)}`);
