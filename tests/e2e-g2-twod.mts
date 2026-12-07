// G2 2D-pipeline E2E (2.3.0): M0 authoring (tilemap/sprite/camera
// commands + atomic paint + validation faults) → M18 restore → M28
// backup consistency → deterministic runtime playthroughs (sample +
// reuse) → tunneling / input-residue / coordinate round-trips →
// fault injection (invalid tilemap, missing texture) → perf sim
// baseline.
//
//   ./node_modules/.bin/tsx tests/e2e-g2-twod.mts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence,
  serializeScene, deserializeScene, stateHash,
  type CommandEnvelope, type SceneData,
} from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';
import { BackupStore } from '../packages/versioning/src/index.js';
import { GameRuntime, type InputFrame } from '../packages/runtime/src/index.js';
import {
  TilemapRuntime, moveAabb, CharacterController,
  pixelToWorld, worldToPixel, worldToTile, tileCenter,
  ndcToWorld, worldToNdc, type Camera2DState,
} from '../packages/two-d/src/index.js';
import { TwoDRenderer } from '../packages/renderer/src/two-d.js';
import {
  buildSampleScene, buildReuseScene, buildPerfScene,
  HERO_SHEET, PLATFORMER_SM, TILESET,
} from '../tools/build-g2-sample.mts';

const evidence: Record<string, unknown> = {};
let failures = 0;
function assert(cond: boolean, label: string): void {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.error(`  ✗ FAIL: ${label}`); }
}

let seq = 0;
function cmd(ex: CommandExecutor, type: string, params: Record<string, unknown>): CommandEnvelope {
  return { commandId: `g2-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision, type, params };
}

console.log('== M0 authoring path ==');
{
  const scene = emptyScene('g2-m0', 'G2 M0');
  const ex = new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene),
    initialGrants: { owner: ['scene.edit', 'scene.admin', 'scene.force-undo'] },
  });
  await ex.submit(cmd(ex, 'entity.create', { entityId: 'map', name: 'Map' }));
  await ex.submit(cmd(ex, 'entity.create', { entityId: 'hero', name: 'Hero' }));
  await ex.submit(cmd(ex, 'entity.create', { entityId: 'cam', name: 'Camera' }));

  const tiles = new Array(24).fill(0);
  tiles[0] = 1; tiles[1] = 1; tiles[2] = 1;
  let r = await ex.submit(cmd(ex, 'twod.setTilemap', {
    entityId: 'map', tileset: TILESET, texture: { assetId: 'tiles' },
    width: 6, height: 4, tileSize: 1,
    layers: [{ name: 'ground', collision: true, tiles }],
  }));
  assert(r.status === 'committed', 'twod.setTilemap committed');
  r = await ex.submit(cmd(ex, 'twod.paintTiles', {
    entityId: 'map',
    edits: [{ layer: 'ground', x: 3, y: 0, tile: 1 }, { layer: 'ground', x: 3, y: 1, tile: 3 }],
  }));
  assert(r.status === 'committed', 'twod.paintTiles committed');
  const mapTiles = (ex.getState().entities['map']!.components['Tilemap']!['layers'] as { tiles: number[] }[])[0]!.tiles;
  assert(mapTiles[3] === 1 && mapTiles[9] === 3, 'painted tiles landed at exact coordinates');

  r = await ex.submit(cmd(ex, 'twod.setSprite', {
    entityId: 'hero', texture: { assetId: 'hero' }, sheet: HERO_SHEET, animation: 'idle',
  }));
  assert(r.status === 'committed', 'twod.setSprite committed');
  r = await ex.submit(cmd(ex, 'animation.setStateMachine', { entityId: 'hero', stateMachine: PLATFORMER_SM }));
  assert(r.status === 'committed', 'animation.setStateMachine committed (G3 model drives 2D frames)');
  r = await ex.submit(cmd(ex, 'twod.setCamera', { entityId: 'cam', viewHeight: 11, followEntityId: '__player' }));
  assert(r.status === 'committed', 'twod.setCamera committed');

  // Faults: named rejections, state untouched.
  const hashBefore = ex.getStateHash();
  r = await ex.submit(cmd(ex, 'twod.setTilemap', {
    entityId: 'map', tileset: TILESET, width: 6, height: 4, tileSize: 1,
    layers: [{ name: 'ground', collision: true, tiles: new Array(23).fill(0) }],
  }));
  assert(r.status === 'rejected' && /expected 24/.test(r.message), `layer size mismatch rejected by name (${r.message.slice(0, 60)})`);
  r = await ex.submit(cmd(ex, 'twod.paintTiles', {
    entityId: 'map',
    edits: [{ layer: 'ground', x: 0, y: 0, tile: 2 }, { layer: 'ground', x: 1, y: 0, tile: 99 }],
  }));
  assert(r.status === 'rejected' && /99|out of range|not in tileset/.test(r.message), 'out-of-range tile id in paint batch rejected');
  const afterTiles = (ex.getState().entities['map']!.components['Tilemap']!['layers'] as { tiles: number[] }[])[0]!.tiles;
  assert(afterTiles[0] === 1, 'paint batch atomic: first edit not applied after rejection');
  r = await ex.submit(cmd(ex, 'twod.paintTiles', {
    entityId: 'map', edits: [{ layer: 'nope', x: 0, y: 0, tile: 1 }],
  }));
  assert(r.status === 'rejected' && /nope/.test(r.message), 'unknown layer rejected by name');
  r = await ex.submit(cmd(ex, 'component.set', {
    entityId: 'map', component: 'Tilemap',
    fields: { layers: [{ name: 'ground', collision: true, tiles: [1, 2] }] },
  }));
  assert(r.status === 'rejected', 'component.set cannot bypass tilemap validation');
  r = await ex.submit(cmd(ex, 'twod.setCamera', { entityId: 'cam', followEntityId: 'ghost' }));
  assert(r.status === 'rejected' && /ghost/.test(r.message), 'camera follow target must exist');
  assert(ex.getStateHash() === hashBefore, 'state hash unchanged after all rejected commands');

  // M18 restore path: snapshot → paint → restore → exact hash + tiles.
  const snapshot = deserializeScene(serializeScene(ex.getState()), builtinRegistry());
  const hashAtSnapshot = ex.getStateHash();
  await ex.submit(cmd(ex, 'twod.paintTiles', { entityId: 'map', edits: [{ layer: 'ground', x: 5, y: 3, tile: 7 }] }));
  assert(ex.getStateHash() !== hashAtSnapshot, 'paint changed hash before restore');
  r = await ex.submit(cmd(ex, 'scene.restoreVersion', { scene: snapshot, expectedCurrentHash: ex.getStateHash() }));
  assert(r.status === 'committed', 'scene.restoreVersion committed');
  assert(ex.getStateHash() === hashAtSnapshot, 'M18 restore: hash equals snapshot hash');
  const restoredTiles = (ex.getState().entities['map']!.components['Tilemap']!['layers'] as { tiles: number[] }[])[0]!.tiles;
  assert(restoredTiles[23] === 0 && restoredTiles[3] === 1, 'M18 restore: tilemap data exactly restored (no misalignment)');
  evidence['m18RestoreHash'] = hashAtSnapshot;
}

console.log('== M28 backup consistency with 2D scene ==');
{
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g2-m28-'));
  const sceneDir = path.join(projectDir, 'scenes', 'main');
  fs.mkdirSync(sceneDir, { recursive: true });
  const store = new SceneStore(sceneDir);
  const assetFiles = ['hero.png', 'enemy.png', 'tiles.png', 'tiles2.png', 'crystal.png', 'flag.png', 'robot.png'];
  const idMap = new Map<string, string>();
  for (const f of assetFiles) {
    const bytes = new Uint8Array(fs.readFileSync(path.join('samples/g2-twod/assets', f)));
    const staged = store.assets.stage(bytes, f);
    store.assets.publish(staged.assetId);
    idMap.set(f.replace('.png', ''), staged.assetId);
  }
  const sampleScene = buildSampleScene();
  for (const e of Object.values(sampleScene.entities)) {
    const sr = e.components['SpriteRenderer']?.['texture'] as { assetId?: string } | undefined;
    if (sr?.assetId && idMap.has(sr.assetId)) sr.assetId = idMap.get(sr.assetId)!;
    const tm = e.components['Tilemap']?.['texture'] as { assetId?: string } | undefined;
    if (tm?.assetId && idMap.has(tm.assetId)) tm.assetId = idMap.get(tm.assetId)!;
  }
  store.create(sampleScene);
  const ex = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store, assets: store.assets,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex.recover();
  await ex.submit(cmd(ex, 'twod.paintTiles', { entityId: 'map', edits: [{ layer: 'ground', x: 2, y: 1, tile: 8 }] }));
  const cutHash = ex.getStateHash();
  store.close();
  const backups = new BackupStore(projectDir, 'g2-demo');
  const manifest = await backups.createBackup({ actor: 'owner', label: 'g2-twod' });
  assert(manifest.scenes[0]!.stateHash === cutHash, 'backup cut hash matches 2D scene hash');
  const store2 = new SceneStore(sceneDir);
  const ex2 = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store2, assets: store2.assets,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex2.recover();
  await ex2.submit(cmd(ex2, 'twod.paintTiles', { entityId: 'map', edits: [{ layer: 'ground', x: 2, y: 1, tile: 0 }] }));
  store2.close();
  const result = await backups.restoreBackup(manifest.backupId, { actor: 'owner' });
  assert(result.ok, 'M28 restore ok');
  const store3 = new SceneStore(sceneDir);
  const ex3 = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store3, assets: store3.assets,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex3.recover();
  const restoredScene = ex3.getState();
  store3.close();
  assert(stateHash(restoredScene) === cutHash, 'restored scene hash equals backup cut hash');
  const tiles = (restoredScene.entities['map']!.components['Tilemap']!['layers'] as { name: string; tiles: number[] }[])
    .find((l) => l.name === 'ground')!.tiles;
  assert(tiles[1 * 44 + 2] === 8, 'painted tile survives M28 backup/restore at exact coordinates');
  evidence['m28BackupId'] = manifest.backupId;
}

function botFrame(rt: GameRuntime, targetX: number, state: { lastX: number; stalled: number; wasGrounded: boolean }): InputFrame {
  const s = rt.twoDState()!;
  const dir = s.playerPos.x < targetX ? 1 : -1;
  const held = new Set<string>([dir > 0 ? 'moveRight' : 'moveLeft']);
  const pressed = new Set<string>();
  const enemyAhead = s.enemies.some((e) => (e.x - s.playerPos.x) * dir > 0.4 && (e.x - s.playerPos.x) * dir < 2.2 && Math.abs(e.y - s.playerPos.y) < 1.2);
  const walkedOff = state.wasGrounded && !s.grounded && s.vy <= 0;
  if ((s.grounded && (state.stalled >= 3 || enemyAhead)) || walkedOff) {
    pressed.add('jump');
    held.add('jump');
  } else if (!s.grounded && s.vy > 0) {
    held.add('jump');
  }
  state.wasGrounded = s.grounded;
  return { held: held as Set<never>, pressed: pressed as Set<never>, lookYaw: 0, lookPitch: 0 };
}

async function playthrough(scene: SceneData, targetX: number, maxSteps = 7200): Promise<{ rt: GameRuntime; wonAt: number; trajectory: string; anims: Set<string> }> {
  const rt = new GameRuntime();
  await rt.load(scene);
  const state = { lastX: 0, stalled: 0, wasGrounded: true };
  const anims = new Set<string>();
  const pts: string[] = [];
  let wonAt = -1;
  for (let i = 0; i < maxSteps; i++) {
    rt.step(1 / 60, botFrame(rt, targetX, state));
    const s = rt.twoDState()!;
    anims.add(s.animState);
    pts.push(`${s.playerPos.x.toFixed(4)},${s.playerPos.y.toFixed(4)}`);
    state.stalled = Math.abs(s.playerPos.x - state.lastX) < 0.001 ? state.stalled + 1 : 0;
    state.lastX = s.playerPos.x;
    const quests = [...rt.state.quests.values()];
    if (quests.length > 0 && quests.every((q) => q.status === 'complete')) { wonAt = i; break; }
  }
  return { rt, wonAt, trajectory: pts.join(';'), anims };
}

console.log('== runtime playthrough (sample) ==');
{
  const { rt, wonAt, trajectory, anims } = await playthrough(buildSampleScene(), 41.5);
  assert(wonAt >= 0, `sample completable by bot (won at step ${wonAt})`);
  assert((rt.state.inventory.get('crystal') ?? 0) >= 3, `crystals collected (${rt.state.inventory.get('crystal')})`);
  for (const st of ['idle', 'run', 'jump', 'fall']) assert(anims.has(st), `animation state '${st}' observed`);
  assert(rt.twoDState()!.errors.length === 0, 'no session errors in sample');
  assert(rt.events.some((e) => e.type === 'questComplete'), 'questComplete event fired');
  evidence['samplePlaythrough'] = { wonAt, deaths: rt.twoDState()!.deaths, crystals: rt.state.inventory.get('crystal') ?? 0 };
  // Determinism: identical run -> identical trajectory.
  const again = await playthrough(buildSampleScene(), 41.5);
  assert(again.trajectory === trajectory, 'determinism: identical trajectory hash on rerun');
}

console.log('== reuse playthrough (robot sheet, second map) ==');
{
  const { rt, wonAt, anims } = await playthrough(buildReuseScene(), 27.5);
  assert(wonAt >= 0, `reuse scene completable (won at step ${wonAt})`);
  assert(anims.has('run') && anims.has('jump'), 'reuse: robot frame states run/jump observed');
  assert(rt.twoDState()!.errors.length === 0, 'reuse: no session errors');
  evidence['reusePlaythrough'] = { wonAt, deaths: rt.twoDState()!.deaths };
}

console.log('== collision tunneling + coordinates ==');
{
  const W = 10;
  const tiles = new Array(W * 4).fill(0);
  for (let x = 0; x < W; x++) tiles[x] = 1;
  tiles[1 * W + 5] = 3; tiles[2 * W + 5] = 3;
  const tm = new TilemapRuntime(
    { width: W, height: 4, tileSize: 1, layers: [{ name: 'g', collision: true, tiles }] },
    TILESET,
  );
  const r = moveAabb({ cx: 1.5, cy: 1.5, hx: 0.35, hy: 0.5 }, 1000, 0, tm);
  assert(r.hitRight && Math.abs(r.x - (5 - 0.35)) < 1e-9, '1000 u/s mover stops exactly at 1-tile wall face (no tunneling)');
  // Controller at extreme speed.
  const cc = new CharacterController({ moveSpeed: 300, jumpSpeed: 13, gravity: 30, maxFallSpeed: 22, coyoteTime: 0.1, jumpBufferTime: 0.12 }, { x: 0.35, y: 0.5 }, { x: 1.5, y: 1.5 });
  let last = cc.step(1 / 60, { moveX: 1, jumpHeld: false, jumpPressed: false }, tm, []);
  for (let i = 0; i < 30; i++) last = cc.step(1 / 60, { moveX: 1, jumpHeld: false, jumpPressed: false }, tm, []);
  assert(Math.abs(last.x - (5 - 0.35)) < 1e-9, '300 u/s character controller stops at wall face');

  // Coordinate round-trips.
  const cam: Camera2DState = { center: { x: 3.25, y: -1.5 }, viewHeight: 11, zoom: 1.7, aspect: 16 / 9 };
  const w = { x: 7.125, y: 2.5 };
  const back = ndcToWorld(cam, worldToNdc(cam, w));
  assert(Math.abs(back.x - w.x) < 1e-12 && Math.abs(back.y - w.y) < 1e-12, 'world<->NDC round trip exact');
  const px = worldToPixel(2.5, 32);
  assert(pixelToWorld(px, 32) === 2.5, 'pixel<->world round trip exact');
  const t = worldToTile({ x: 3.7, y: 2.2 }, { x: 0, y: 0 }, 1);
  const c = tileCenter(t.tx, t.ty, { x: 0, y: 0 }, 1);
  assert(t.tx === 3 && t.ty === 2 && c.x === 3.5 && c.y === 2.5, 'world->tile->center consistent');
  const neg = worldToTile({ x: -0.2, y: -1.2 }, { x: 0, y: 0 }, 1);
  assert(neg.tx === -1 && neg.ty === -2, 'negative world coords floor to correct tiles');
}

console.log('== input residue (pause/resume/restart) ==');
{
  const rt = new GameRuntime();
  await rt.load(buildSampleScene());
  const heldRight: InputFrame = { held: new Set(['moveRight']), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
  for (let i = 0; i < 20; i++) rt.step(1 / 60, heldRight);
  rt.step(1 / 60, { held: new Set(['moveRight']), pressed: new Set(['pause']), lookYaw: 0, lookPitch: 0 });
  assert(rt.phase === 'paused', 'pause engages');
  rt.resume();
  const xPaused = rt.twoDState()!.playerPos.x;
  for (let i = 0; i < 30; i++) rt.step(1 / 60, heldRight);
  assert(Math.abs(rt.twoDState()!.playerPos.x - xPaused) < 1e-9, 'held key inert after resume (no residue)');
  rt.step(1 / 60, { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 });
  for (let i = 0; i < 10; i++) rt.step(1 / 60, heldRight);
  assert(rt.twoDState()!.playerPos.x > xPaused, 'fresh press moves again');
  await rt.restart();
  assert(Math.abs(rt.twoDState()!.playerPos.x - 1.5) < 1e-9 && rt.twoDState()!.inputClean, 'restart: position reset, input clean');
}

console.log('== fault injection ==');
{
  // Invalid tilemap inside scene JSON -> named session error, runtime alive.
  const scene = buildSampleScene();
  const map = scene.entities['map']!;
  (map.components['Tilemap']!['layers'] as { tiles: number[] }[])[1]!.tiles = [1, 2, 3];
  const rt = new GameRuntime();
  await rt.load(scene);
  const s = rt.twoDState()!;
  assert(s.errors.some((e) => /expected 616/.test(e.message)), `invalid tilemap layer named in session errors (${s.errors[0]?.message.slice(0, 70)})`);
  rt.step(1 / 60, { held: new Set(['moveRight']), pressed: new Set(), lookYaw: 0, lookPitch: 0 });
  assert(rt.phase === 'running', 'runtime keeps running with broken tilemap (no crash)');

  // Missing texture -> renderer records named error, magenta placeholder.
  const renderer = new TwoDRenderer(async () => null);
  const scene2 = buildSampleScene();
  const { createRequire } = await import('node:module');
  const requireFromRenderer = createRequire(new URL('../packages/renderer/package.json', import.meta.url));
  const THREE = requireFromRenderer('three') as typeof import('three');
  const groups = new Map<string, InstanceType<typeof THREE.Group>>();
  for (const id of Object.keys(scene2.entities)) groups.set(id, new THREE.Group());
  await renderer.sync(scene2, async () => null, groups);
  const stats = renderer.stats();
  assert(stats.errors.length > 0, `missing textures recorded (${stats.errors.length} errors)`);
  assert(renderer.info('start')!.textureOk === false, 'hero textureOk=false');
  const mesh = groups.get('start')!.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh;
  assert((mesh.material as THREE.MeshBasicMaterial).color.getHexString() === 'ff00ff', 'magenta placeholder rendered');
  renderer.dispose();
  assert(renderer.stats().sprites === 0 && renderer.active === false, 'dispose leaves zero 2D state');
}

console.log('== perf sim baseline (headless CPU) ==');
{
  const rt = new GameRuntime();
  await rt.load(buildPerfScene());
  const state = { lastX: 0, stalled: 0, wasGrounded: true };
  const t0 = performance.now();
  const steps = 600;
  for (let i = 0; i < steps; i++) rt.step(1 / 60, botFrame(rt, 100, state));
  const ms = performance.now() - t0;
  evidence['perfSim'] = { steps, totalMs: ms, perStepMs: ms / steps, note: 'headless CPU sim only; browser frame baseline in e2e-g2-browser (SwiftShader, GPU NOT VERIFIED)' };
  assert(ms / steps < 8, `perf sim step avg ${(ms / steps).toFixed(3)}ms < 8ms (200x60 map, 300 animated props)`);
  assert(rt.twoDState()!.errors.length === 0, 'perf scene: no session errors');
}

console.log(failures === 0 ? '\nG2 E2E: ALL PASS' : `\nG2 E2E: ${failures} FAILURES`);
fs.mkdirSync('docs/evidence/g2', { recursive: true });
fs.writeFileSync('docs/evidence/g2/e2e-g2-twod.json', JSON.stringify({ failures, evidence }, null, 2));
process.exit(failures === 0 ? 0 : 1);
