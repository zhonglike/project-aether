// G2 2D runtime tests: platformer playthrough (run/jump/collect/
// goal), enemy respawn, fall respawn, pause/resume input residue,
// save/load position restore, determinism.
import { describe, expect, it } from 'vitest';
import { emptyScene, type EntityData, type SceneData } from '@aether/engine-core';
import { GameRuntime, MemorySaveStorage, ScriptedInput, type InputFrame } from '../src/index.js';

function ent(id: string, name: string, components: EntityData['components']): EntityData {
  return { id, name, parentId: null, tags: [], components };
}
function tf(x: number, y: number): Record<string, unknown> {
  return { position: { x, y, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
}

const SHEET = {
  frameWidth: 32, frameHeight: 32, columns: 4, rows: 2,
  animations: [
    { name: 'idle', frames: [0, 1], fps: 4, loop: true },
    { name: 'run', frames: [2, 3, 4, 5], fps: 8, loop: true },
    { name: 'jump', frames: [6], fps: 8, loop: false },
    { name: 'fall', frames: [7], fps: 8, loop: true },
  ],
};
const SM = {
  initialState: 'idle',
  parameters: [
    { name: 'speed', type: 'float', default: 0 },
    { name: 'grounded', type: 'bool', default: true },
    { name: 'verticalVelocity', type: 'float', default: 0 },
    { name: 'jump', type: 'trigger', default: false },
  ],
  states: [
    { name: 'idle', clip: 'idle', loop: true, blendIn: 0 },
    { name: 'run', clip: 'run', loop: true, blendIn: 0 },
    { name: 'jump', clip: 'jump', loop: false, blendIn: 0 },
    { name: 'fall', clip: 'fall', loop: true, blendIn: 0 },
  ],
  transitions: [
    { from: 'idle', to: 'run', conditions: [{ param: 'speed', op: '>', value: 0.1 }, { param: 'grounded', op: '==', value: true }] },
    { from: 'run', to: 'idle', conditions: [{ param: 'speed', op: '<=', value: 0.1 }] },
    { from: '*', to: 'jump', conditions: [{ param: 'jump', op: '==', value: true }] },
    { from: 'jump', to: 'fall', conditions: [{ param: 'verticalVelocity', op: '<=', value: 0.5 }, { param: 'grounded', op: '==', value: false }] },
    { from: 'fall', to: 'idle', conditions: [{ param: 'grounded', op: '==', value: true }] },
    { from: 'jump', to: 'idle', conditions: [{ param: 'grounded', op: '==', value: true }], exitTime: 0.8 },
  ],
};

function buildScene(): SceneData {
  const scene = emptyScene('scene1', 'G2 Test Level');
  scene.settings = { twoD: { enabled: true, pixelsPerUnit: 32, layers: ['Background', 'Default', 'Foreground', 'UI'], background: '#87b5d9' } };
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  // 24x8 map: ground row, a 2-high step at x=10..11, pit at x=16..17.
  const W = 24;
  const H = 8;
  const tiles = new Array(W * H).fill(0);
  for (let x = 0; x < W; x++) {
    if (x === 16 || x === 17) continue; // pit
    tiles[0 * W + x] = 1;
  }
  tiles[1 * W + 10] = 1; tiles[1 * W + 11] = 1;
  tiles[2 * W + 10] = 1; tiles[2 * W + 11] = 1;
  add(ent('map', 'Map', {
    Transform: tf(0, 0),
    Tilemap: {
      tileset: { name: 't', tileWidth: 32, tileHeight: 32, columns: 4, tiles: [{ id: 1, solid: true }] },
      texture: { assetId: 'tiles' },
      width: W, height: H, tileSize: 1,
      layers: [{ name: 'ground', collision: true, tiles }],
    },
  }));
  add(ent('start', 'Player Start', {
    Transform: tf(1.5, 1),
    PlayerStart: { yaw: 0 },
    SpriteRenderer: { texture: { assetId: 'hero' }, sheet: structuredClone(SHEET), animation: 'idle', frame: 0, flipX: false, flipY: false, layer: 'Default', orderInLayer: 0, ySort: false, pivotX: 0.5, pivotY: 0, playing: true, speed: 1, color: '#ffffff' },
    Animator: { stateMachine: structuredClone(SM), clip: '', currentState: 'idle', parameters: { speed: 0, grounded: true, verticalVelocity: 0, jump: false }, playing: true, speed: 1, rootMotion: false },
    Collider2D: { shape: 'aabb', sizeX: 0.7, sizeY: 1.0, radius: 0.5, offsetX: 0, offsetY: 0, isTrigger: false },
    CharacterController2D: { moveSpeed: 6, jumpSpeed: 13, gravity: 30, maxFallSpeed: 22, coyoteTime: 0.1, jumpBufferTime: 0.12 },
  }));
  add(ent('cam', 'Camera', {
    Transform: tf(6, 4),
    Camera2D: { zoom: 1, viewHeight: 9, followEntityId: '__player', smoothing: 0, bounds: null, offsetX: 0, offsetY: 0 },
  }));
  add(ent('crystal1', 'Crystal', {
    Transform: tf(5.5, 1.5),
    SpriteRenderer: { texture: { assetId: 'crystal' }, sheet: null, animation: '', frame: 0, flipX: false, flipY: false, layer: 'Default', orderInLayer: 0, ySort: false, pivotX: 0.5, pivotY: 0.5, playing: true, speed: 1, color: '#ffffff' },
    Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Crystal', range: 1, once: true },
    Item: { itemId: 'crystal', displayName: 'Crystal' },
    Collider2D: { shape: 'aabb', sizeX: 0.8, sizeY: 0.8, radius: 0.4, offsetX: 0, offsetY: 0, isTrigger: true },
  }));
  add(ent('crystal2', 'Crystal', {
    Transform: tf(10.5, 3.5),
    SpriteRenderer: { texture: { assetId: 'crystal' }, sheet: null, animation: '', frame: 0, flipX: false, flipY: false, layer: 'Default', orderInLayer: 0, ySort: false, pivotX: 0.5, pivotY: 0.5, playing: true, speed: 1, color: '#ffffff' },
    Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Crystal', range: 1, once: true },
    Item: { itemId: 'crystal', displayName: 'Crystal' },
    Collider2D: { shape: 'aabb', sizeX: 0.8, sizeY: 0.8, radius: 0.4, offsetX: 0, offsetY: 0, isTrigger: true },
  }));
  add(ent('quest', 'Quest', {
    Transform: tf(0, 0),
    Quest: { questId: 'collect', title: 'Collect 2 crystals', objectiveKind: 'collect', targetId: 'crystal', count: 2, rewardItemId: '' },
  }));
  add(ent('goal', 'Goal', {
    Transform: tf(21.5, 1.5),
    SpriteRenderer: { texture: { assetId: 'flag' }, sheet: null, animation: '', frame: 0, flipX: false, flipY: false, layer: 'Default', orderInLayer: 0, ySort: false, pivotX: 0.5, pivotY: 0, playing: true, speed: 1, color: '#ffffff' },
    Trigger: { action: 'message', message: 'Level complete!', questId: '', targetScene: '', radius: 1, once: true },
    Collider2D: { shape: 'aabb', sizeX: 1, sizeY: 4, radius: 0.5, offsetX: 0, offsetY: 1.5, isTrigger: true },
  }));
  add(ent('enemy', 'Enemy', {
    Transform: tf(19.5, 1.4),
    SpriteRenderer: { texture: { assetId: 'enemy' }, sheet: structuredClone(SHEET), animation: 'run', frame: 2, flipX: false, flipY: false, layer: 'Default', orderInLayer: 0, ySort: false, pivotX: 0.5, pivotY: 0, playing: true, speed: 1, color: '#ffffff' },
    Npc: { behavior: 'patrol', speed: 1.2, senseRange: 0, patrolPoints: [{ x: 18.5, y: 1.4 }, { x: 20.5, y: 1.4 }], displayName: 'Enemy' },
    Collider2D: { shape: 'aabb', sizeX: 0.7, sizeY: 0.8, radius: 0.4, offsetX: 0, offsetY: 0, isTrigger: false },
  }));
  return scene;
}

async function loadRuntime(): Promise<GameRuntime> {
  const rt = new GameRuntime();
  await rt.load(buildScene());
  return rt;
}

function run(rt: GameRuntime, input: ScriptedInput, maxSteps = 4000): void {
  for (let i = 0; i < maxSteps && !input.done; i++) rt.step(1 / 60, input.poll());
}

describe('G2 2D runtime session', () => {
  it('loads as 2D, player grounded on the floor', async () => {
    const rt = await loadRuntime();
    expect(rt.twoD).not.toBeNull();
    expect(rt.player).toBeNull();
    run(rt, new ScriptedInput().wait(30));
    const s = rt.twoDState()!;
    expect(s.grounded).toBe(true);
    expect(s.playerPos.y).toBeCloseTo(1.5, 6);
    expect(s.animState).toBe('idle');
  });

  it('playthrough: run, jump the step, collect both crystals, reach goal', async () => {
    const rt = await loadRuntime();
    // State-driven bot: run toward the goal; jump when blocked by a
    // wall, when an enemy is just ahead, or at the pit edge; hold
    // jump while rising.
    const TARGET_X = 21.5;
    let lastX = 0;
    let stalled = 0;
    const botStep = (): void => {
      const s = rt.twoDState()!;
      const dir = s.playerPos.x < TARGET_X ? 1 : -1;
      const held = new Set<string>([dir > 0 ? 'moveRight' : 'moveLeft']);
      const pressed = new Set<string>();
      const enemyAhead = s.enemies.some((e) => (e.x - s.playerPos.x) * dir > 0.4 && (e.x - s.playerPos.x) * dir < 2.2 && Math.abs(e.y - s.playerPos.y) < 1.2);
      const pitEdge = dir > 0 && s.playerPos.x > 15.3 && s.playerPos.x < 15.95;
      if (s.grounded && (stalled >= 3 || enemyAhead || pitEdge)) {
        pressed.add('jump');
        held.add('jump');
      } else if (!s.grounded && s.vy > 0) {
        held.add('jump');
      }
      rt.step(1 / 60, { held: held as Set<never>, pressed: pressed as Set<never>, lookYaw: 0, lookPitch: 0 });
      const nx = rt.twoDState()!.playerPos.x;
      stalled = Math.abs(nx - lastX) < 0.001 ? stalled + 1 : 0;
      lastX = nx;
    };
    let won = false;
    for (let i = 0; i < 3600; i++) {
      botStep();
      if (rt.events.some((e) => e.type === 'message' && e.text === 'Level complete!')) { won = true; break; }
    }
    expect(won).toBe(true);
    const quest = rt.state.quests.get('collect')!;
    expect(quest.status).toBe('complete');
    expect(rt.state.inventory.get('crystal')).toBe(2);
    const s = rt.twoDState()!;
    expect(s.playerPos.x).toBeGreaterThan(20);
  });

  it('animation states follow physics (run/jump/fall/idle)', async () => {
    const rt = await loadRuntime();
    run(rt, new ScriptedInput().wait(10));
    run(rt, new ScriptedInput().hold(['moveRight'], 20));
    expect(rt.twoDState()!.animState).toBe('run');
    expect([2, 3, 4, 5]).toContain(rt.twoDState()!.frame);
    run(rt, new ScriptedInput().press('jump').hold(['jump'], 3));
    expect(rt.twoDState()!.animState).toBe('jump');
    run(rt, new ScriptedInput().hold(['jump'], 30));
    expect(['fall', 'idle']).toContain(rt.twoDState()!.animState);
    run(rt, new ScriptedInput().wait(60));
    expect(rt.twoDState()!.animState).toBe('idle');
    const hist = rt.animatorState('__player')!.history;
    expect(hist).toContain('run');
    expect(hist).toContain('jump');
  });

  it('falling into the pit respawns at start and counts deaths', async () => {
    const rt = await loadRuntime();
    // Teleport-ish: run right without jumping; the step blocks at x=10,
    // so instead drop the player via save/load position into the pit.
    const storage = new MemorySaveStorage();
    run(rt, new ScriptedInput().hold(['moveRight'], 30));
    rt.save(storage);
    const data = JSON.parse(storage.read('slot1')!) as { player: { position: { x: number; y: number; z: number } } };
    data.player.position = { x: 16.5, y: 3, z: 0 };
    storage.write('slot1', JSON.stringify(data));
    rt.loadSave(storage);
    run(rt, new ScriptedInput().wait(120));
    const s = rt.twoDState()!;
    expect(s.deaths).toBe(1);
    expect(s.playerPos.x).toBeCloseTo(1.5, 6);
    expect(rt.events.some((e) => e.type === 'playerRespawn')).toBe(true);
  });

  it('pause/resume leaves no input residue (held key does not leak)', async () => {
    const rt = await loadRuntime();
    run(rt, new ScriptedInput().wait(10));
    const x0 = rt.twoDState()!.playerPos.x;
    // Hold right, then pause via pressed pause while right is held.
    const heldRight: InputFrame = { held: new Set(['moveRight']), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
    for (let i = 0; i < 10; i++) rt.step(1 / 60, heldRight);
    expect(rt.twoDState()!.playerPos.x).toBeGreaterThan(x0);
    rt.step(1 / 60, { held: new Set(['moveRight']), pressed: new Set(['pause']), lookYaw: 0, lookPitch: 0 });
    expect(rt.phase).toBe('paused');
    rt.resume();
    const xPaused = rt.twoDState()!.playerPos.x;
    // Key still physically held (same frame repeated): must NOT move.
    for (let i = 0; i < 30; i++) rt.step(1 / 60, heldRight);
    expect(rt.twoDState()!.playerPos.x).toBeCloseTo(xPaused, 9);
    expect(rt.twoDState()!.inputClean).toBe(true);
    // Release + fresh press moves again.
    rt.step(1 / 60, { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 });
    for (let i = 0; i < 10; i++) rt.step(1 / 60, heldRight);
    expect(rt.twoDState()!.playerPos.x).toBeGreaterThan(xPaused);
  });

  it('restart clears input and resets position', async () => {
    const rt = await loadRuntime();
    run(rt, new ScriptedInput().hold(['moveRight'], 40));
    expect(rt.twoDState()!.playerPos.x).toBeGreaterThan(3);
    await rt.restart();
    expect(rt.twoDState()!.playerPos.x).toBeCloseTo(1.5, 6);
    const heldRight: InputFrame = { held: new Set(['moveRight']), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
    for (let i = 0; i < 5; i++) rt.step(1 / 60, heldRight);
    expect(rt.twoDState()!.playerPos.x).toBeGreaterThan(1.5); // fresh session: input works
  });

  it('save/load restores 2D position and collected state', async () => {
    const rt = await loadRuntime();
    run(rt, new ScriptedInput().hold(['moveRight'], 50)); // collect crystal1
    expect(rt.state.inventory.get('crystal')).toBe(1);
    const storage = new MemorySaveStorage();
    rt.save(storage);
    const savedX = rt.twoDState()!.playerPos.x;
    run(rt, new ScriptedInput().hold(['moveRight'], 30));
    expect(rt.twoDState()!.playerPos.x).toBeGreaterThan(savedX);
    rt.loadSave(storage);
    expect(rt.twoDState()!.playerPos.x).toBeCloseTo(savedX, 6);
    expect(rt.state.inventory.get('crystal')).toBe(1);
    // Crystal stays collected (no double-count on re-overlap).
    run(rt, new ScriptedInput().hold(['moveLeft'], 40).hold(['moveRight'], 40));
    expect(rt.state.inventory.get('crystal')).toBe(1);
  });

  it('determinism: identical script on two runtimes => identical trajectory', async () => {
    const runOnce = async (): Promise<string> => {
      const rt = await loadRuntime();
      const pts: string[] = [];
      const input = new ScriptedInput()
        .hold(['moveRight'], 70).press('jump').hold(['moveRight', 'jump'], 50).hold(['moveLeft'], 30).wait(20);
      for (let i = 0; i < 400 && !input.done; i++) {
        rt.step(1 / 60, input.poll());
        const s = rt.twoDState()!;
        pts.push(`${s.playerPos.x.toFixed(5)},${s.playerPos.y.toFixed(5)},${s.frame}`);
      }
      return pts.join(';');
    };
    expect(await runOnce()).toBe(await runOnce());
  });

  it('camera follows and clamps to map bounds', async () => {
    const rt = await loadRuntime();
    run(rt, new ScriptedInput().wait(5));
    const cam0 = rt.twoDState()!.camera;
    // viewHeight 9, aspect 16/9 -> halfX = 8; map 0..24 -> center clamped to [8,16].
    expect(cam0.x).toBeCloseTo(8, 6);
    run(rt, new ScriptedInput().hold(['moveRight'], 150));
    const cam1 = rt.twoDState()!.camera;
    expect(cam1.x).toBeGreaterThan(cam0.x);
    expect(cam1.x).toBeLessThanOrEqual(16);
  });

  it('invalid tilemap/sheet produce explicit session errors, not crashes', async () => {
    const scene = buildScene();
    const map = scene.entities['map']!;
    (map.components['Tilemap']!['layers'] as { tiles: number[] }[])[0]!.tiles = [1, 2, 3];
    const start = scene.entities['start']!;
    (start.components['SpriteRenderer']!['sheet'] as { animations: { frames: number[] }[] }).animations[0]!.frames = [];
    const rt = new GameRuntime();
    await rt.load(scene);
    const s = rt.twoDState()!;
    expect(s.errors.length).toBeGreaterThanOrEqual(2);
    expect(s.errors.some((e) => /expected 192/.test(e.message))).toBe(true);
    expect(s.errors.some((e) => /frames/.test(e.message))).toBe(true);
    // Runtime still steps without throwing.
    run(rt, new ScriptedInput().hold(['moveRight'], 10));
  });
});
