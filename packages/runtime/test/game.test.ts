// M6 game runtime tests: movement, jump, collision, camera, interaction,
// quests, NPC assembly, triggers/scene switch, save/load, pause, input.
// Scenes are built with the real M0/M1/M3 commands (game-demo-builder).
import { describe, it, expect, beforeAll } from 'vitest';
import { GameRuntime, MemorySaveStorage, InputSource, InputMap, ScriptedInput, FIXED_DT, parseSave, type InputFrame, type SaveStorage } from '../src/index.js';
import { buildDemoScene1, buildDemoScene2 } from '../../../tests/game-demo-builder.mts';
import type { SceneData } from '@aether/engine-core';

let scene1: SceneData;
let scene2: SceneData;
beforeAll(() => {
  scene1 = buildDemoScene1();
  scene2 = buildDemoScene2();
});

function frame(held: string[] = [], pressed: string[] = [], lookYaw = 0): InputFrame {
  return {
    held: new Set(held as never[]),
    pressed: new Set(pressed as never[]),
    lookYaw,
    lookPitch: 0,
  };
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Steer the player toward (x,z) with look+forward input until close. */
function walkTo(rt: GameRuntime, x: number, z: number, maxFrames = 60 * 40, tol = 1.2): boolean {
  const player = rt.player!;
  let stuckFrames = 0;
  let lastPos = { ...player.position };
  for (let i = 0; i < maxFrames; i++) {
    const p = player.position;
    const dx = x - p.x;
    const dz = z - p.z;
    if (Math.hypot(dx, dz) <= tol) return true;
    const desiredYaw = Math.atan2(-dx, -dz);
    const lookYaw = wrapAngle(player.yaw - desiredYaw);
    const held = stuckFrames > 30 ? ['moveForward', 'moveRight'] : ['moveForward'];
    rt.step(FIXED_DT, frame(held, [], lookYaw));
    if (Math.hypot(p.x - lastPos.x, p.z - lastPos.z) < 0.02) stuckFrames++;
    else stuckFrames = 0;
    lastPos = { ...player.position };
  }
  const p = player.position;
  return Math.hypot(x - p.x, z - p.z) <= tol + 1;
}

function settle(rt: GameRuntime, frames = 30): void {
  for (let i = 0; i < frames; i++) rt.step(FIXED_DT, frame());
}

describe('M6 game runtime', () => {
  it('RT-T01: player walks forward, stays grounded, sprint is faster', async () => {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    const start = { ...rt.player!.position };
    expect(rt.player!.grounded).toBe(true);
    for (let i = 0; i < 120; i++) rt.step(FIXED_DT, frame(['moveForward']));
    const walked = Math.hypot(rt.player!.position.x - start.x, rt.player!.position.z - start.z);
    expect(walked).toBeGreaterThan(6);
    expect(rt.player!.grounded).toBe(true);
    expect(rt.player!.animState).toBe('walk');
    const mid = { ...rt.player!.position };
    for (let i = 0; i < 120; i++) rt.step(FIXED_DT, frame(['moveForward', 'sprint']));
    const sprinted = Math.hypot(rt.player!.position.x - mid.x, rt.player!.position.z - mid.z);
    expect(sprinted).toBeGreaterThan(walked * 1.4);
    expect(rt.player!.animState).toBe('run');
    rt.dispose();
  });

  it('RT-T02: jump leaves the ground and lands again', async () => {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    const groundY = rt.player!.position.y;
    rt.step(FIXED_DT, frame(['jump'], ['jump']));
    let maxY = groundY;
    let sawAirborne = false;
    for (let i = 0; i < 90; i++) {
      rt.step(FIXED_DT, frame());
      maxY = Math.max(maxY, rt.player!.position.y);
      if (!rt.player!.grounded) sawAirborne = true;
    }
    expect(sawAirborne).toBe(true);
    expect(maxY).toBeGreaterThan(groundY + 0.5);
    expect(rt.player!.grounded).toBe(true);
    expect(Math.abs(rt.player!.position.y - groundY)).toBeLessThan(0.3);
    rt.dispose();
  });

  it('RT-T03: building wall blocks the player (no penetration)', async () => {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    const building = Object.values(scene1.entities).find((e) => e.components['Building'])!;
    const bp = building.components['Transform']!['position'] as { x: number; z: number };
    const w = building.components['Building']!['width'] as number;
    // Stand 8m west of the building, walk straight at its center.
    rt.player!.teleport({ x: bp.x - w / 2 - 8, y: rt.player!.position.y + 2, z: bp.z }, 0);
    settle(rt, 60);
    walkTo(rt, bp.x, bp.z, 60 * 8, 0.1);
    const p = rt.player!.position;
    const distToCenter = Math.hypot(p.x - bp.x, p.z - bp.z);
    expect(distToCenter).toBeGreaterThan(w / 2 - 0.5); // stopped at the wall, not inside
    expect(p.x).toBeLessThan(bp.x); // still on the approach side
    rt.dispose();
  });

  it('RT-T04: camera rigs — third person behind, first person at eye, toggle works', async () => {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    const third = rt.player!.cameraTransform();
    const p = rt.player!.position;
    const distThird = Math.hypot(third.position.x - p.x, third.position.y - p.y, third.position.z - p.z);
    expect(distThird).toBeGreaterThan(3);
    rt.step(FIXED_DT, frame(['cameraToggle'], ['cameraToggle']));
    expect(rt.player!.cameraMode).toBe('first');
    const first = rt.player!.cameraTransform();
    expect(Math.abs(first.position.x - p.x)).toBeLessThan(0.01);
    expect(first.position.y).toBeGreaterThan(p.y);
    // Render scene camera entity mirrors the rig.
    const cam = rt.renderScene!.entities['__camera']!;
    const camPos = cam.components['Transform']!['position'] as { x: number };
    expect(Math.abs(camPos.x - first.position.x)).toBeLessThan(0.5);
    rt.dispose();
  });

  it('RT-T05: pickup interaction grants item once and hides the pickup', async () => {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    expect(walkTo(rt, 10, 5)).toBe(true); // crystal-2
    const target = rt.currentInteractTarget();
    expect(target?.entityId).toBe('crystal-2');
    rt.step(FIXED_DT, frame(['interact'], ['interact']));
    expect(rt.state.itemCount('crystal')).toBe(1);
    expect(rt.events.some((e) => e.type === 'pickup')).toBe(true);
    expect(rt.sfxRequests).toContain('pickup');
    // Second interact: consumed, no double grant.
    rt.step(FIXED_DT, frame(['interact'], ['interact']));
    expect(rt.state.itemCount('crystal')).toBe(1);
    const scale = rt.renderScene!.entities['crystal-2']!.components['Transform']!['scale'] as { x: number };
    expect(scale.x).toBeLessThan(0.01);
    rt.dispose();
  });

  it('RT-T06+IT-03: collect all crystals across the bridge; quest completes with reward', async () => {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    // Crystal 1 (town edge).
    expect(walkTo(rt, -20, -8)).toBe(true);
    rt.step(FIXED_DT, frame(['interact'], ['interact']));
    expect(rt.state.itemCount('crystal')).toBe(1);
    // Crystal 2 (road).
    expect(walkTo(rt, 10, 5)).toBe(true);
    rt.step(FIXED_DT, frame(['interact'], ['interact']));
    expect(rt.state.itemCount('crystal')).toBe(2);
    // Cross the bridge: approach, deck, far side. Track min Y over the river.
    expect(walkTo(rt, 28, 0)).toBe(true);
    const bridge = scene1.entities['bridge-main']!.components['Bridge']!;
    const deckY = bridge['deckHeight'] as number;
    let minYOnDeck = Infinity;
    let crossed = false;
    for (let i = 0; i < 60 * 30; i++) {
      const p = rt.player!.position;
      if (Math.hypot(76 - p.x, 0 - p.z) <= 1.2) { crossed = true; break; }
      const desiredYaw = Math.atan2(-(76 - p.x), -(0 - p.z));
      rt.step(FIXED_DT, frame(['moveForward'], [], wrapAngle(rt.player!.yaw - desiredYaw)));
      if (p.x > 34 && p.x < 72) minYOnDeck = Math.min(minYOnDeck, rt.player!.position.y);
    }
    expect(crossed).toBe(true);
    // Player center rides ~0.9 above the deck surface; never fell to the riverbed.
    expect(minYOnDeck).toBeGreaterThan(deckY + 0.4);
    // Crystal 3 (far side).
    expect(walkTo(rt, 84, 4)).toBe(true);
    rt.step(FIXED_DT, frame(['interact'], ['interact']));
    expect(rt.state.itemCount('crystal')).toBe(3);
    const quest = rt.state.quests.get('crystals')!;
    expect(quest.status).toBe('complete');
    expect(rt.state.itemCount('medal')).toBe(1); // reward granted
    expect(rt.events.some((e) => e.type === 'questComplete' && e.questId === 'crystals')).toBe(true);
    rt.dispose();
  }, 30_000);

  it('RT-T07: NPC patrols, perceives player, chases, talks (quest), returns', async () => {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    const npc = rt.npcs.get('villager')!;
    const startPos = { ...npc.position };
    for (let i = 0; i < 60 * 8; i++) rt.step(FIXED_DT, frame());
    const moved = Math.hypot(npc.position.x - startPos.x, npc.position.z - startPos.z);
    expect(moved).toBeGreaterThan(2); // patrol actually moves
    expect(npc.mode).toBe('patrol');
    // Teleport player 3m in front of the NPC.
    const fx = Math.sin(npc.facing);
    const fz = Math.cos(npc.facing);
    rt.player!.teleport({ x: npc.position.x + fx * 3, y: npc.position.y, z: npc.position.z + fz * 3 }, 0);
    for (let i = 0; i < 60; i++) rt.step(FIXED_DT, frame());
    expect(npc.mode).toBe('chase');
    // Talk to the NPC.
    const target = rt.currentInteractTarget();
    expect(target?.kind).toBe('talk');
    rt.step(FIXED_DT, frame(['interact'], ['interact']));
    expect(rt.events.some((e) => e.type === 'npcTalk')).toBe(true);
    expect(rt.state.quests.get('meet')!.status).toBe('complete');
    // Player leaves far away; NPC loses trail and returns to patrol.
    rt.player!.teleport({ x: 100, y: rt.player!.position.y + 5, z: 100 }, 0);
    settle(rt, 60);
    for (let i = 0; i < 60 * 20; i++) rt.step(FIXED_DT, frame());
    expect(npc.mode).toBe('patrol');
    expect(npc.stateHistory).toContain('chase');
    rt.dispose();
  });

  it('RT-T08: bridge-exit trigger requests scene switch; state survives the switch', async () => {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    expect(walkTo(rt, 10, 5)).toBe(true);
    rt.step(FIXED_DT, frame(['interact'], ['interact']));
    expect(rt.state.itemCount('crystal')).toBe(1);
    rt.player!.teleport({ x: 80, y: rt.player!.position.y + 2, z: 0 }, 0);
    settle(rt, 60);
    expect(rt.pendingSceneSwitch).toBe('scene2');
    expect(rt.events.some((e) => e.type === 'sceneSwitch')).toBe(true);
    await rt.load(structuredClone(scene2), { keepState: true });
    expect(rt.state.itemCount('crystal')).toBe(1);
    expect(rt.sceneId).toBe('scene2');
    settle(rt);
    expect(rt.player!.grounded).toBe(true);
    rt.dispose();
  });

  it('RT-T09: save/load round-trip restores position, inventory, quests, consumed pickups', async () => {
    const storage = new MemorySaveStorage();
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    expect(walkTo(rt, 10, 5)).toBe(true);
    rt.step(FIXED_DT, frame(['interact'], ['interact']));
    expect(walkTo(rt, 20, -4)).toBe(true);
    const savedPos = { ...rt.player!.position };
    const data = rt.save(storage);
    expect(data.sceneId).toBe('scene1');
    expect(data.inventory['crystal']).toBe(1);
    rt.dispose();

    const rt2 = new GameRuntime();
    await rt2.load(structuredClone(scene1));
    settle(rt2);
    const loaded = rt2.loadSave(storage);
    expect(loaded).not.toBeNull();
    expect(Math.hypot(rt2.player!.position.x - savedPos.x, rt2.player!.position.z - savedPos.z)).toBeLessThan(0.5);
    expect(rt2.state.itemCount('crystal')).toBe(1);
    expect(rt2.state.quests.get('crystals')!.progress).toBe(1);
    expect(rt2.state.consumedInteractables.has('crystal-2')).toBe(true);
    // Save is runtime-only: editor scene state untouched (no __player in source).
    expect(scene1.entities['__player']).toBeUndefined();
    rt2.dispose();
  });

  it('RT-T10: pause freezes simulation; resume continues; restart resets', async () => {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    rt.pause();
    const pos = { ...rt.player!.position };
    const t = rt.state.playTimeSec;
    for (let i = 0; i < 60; i++) rt.step(FIXED_DT, frame(['moveForward']));
    expect(rt.player!.position).toEqual(pos);
    expect(rt.state.playTimeSec).toBe(t);
    rt.resume();
    for (let i = 0; i < 60; i++) rt.step(FIXED_DT, frame(['moveForward']));
    expect(Math.hypot(rt.player!.position.x - pos.x, rt.player!.position.z - pos.z)).toBeGreaterThan(2);
    await rt.restart();
    expect(rt.state.itemCount('crystal')).toBe(0);
    expect(rt.state.playTimeSec).toBeLessThan(1);
    rt.dispose();
  });

  it('RT-T11: input mapping — custom bindings and scripted press semantics', () => {
    const map = new InputMap({ KeyI: 'interact', Space: 'jump' });
    const src = new InputSource(map);
    src.keyDown('KeyI');
    src.keyDown('Space');
    src.addLook(0.3, -0.1);
    const f1 = src.poll();
    expect(f1.held.has('interact')).toBe(true);
    expect(f1.pressed.has('jump')).toBe(true);
    expect(f1.lookYaw).toBeCloseTo(0.3);
    const f2 = src.poll();
    expect(f2.pressed.size).toBe(0); // pressed only on transition frame
    expect(f2.held.has('interact')).toBe(true);
    src.keyUp('KeyI');
    expect(src.poll().held.has('interact')).toBe(false);

    const script = new ScriptedInput().hold(['moveForward'], 3).press('interact').wait(2);
    expect(script.poll().held.has('moveForward')).toBe(true);
    script.poll(); script.poll();
    const press = script.poll();
    expect(press.pressed.has('interact')).toBe(true);
    script.poll(); script.poll();
    expect(script.done).toBe(true);
  });

  it('RT-T12: dynamic rigidbody falls and rests (physics assembly)', async () => {
    const scene = structuredClone(scene2);
    scene.entities['crate'] = {
      id: 'crate', name: 'Crate', parentId: null, tags: [],
      components: {
        Transform: { position: { x: 3, y: 8, z: 3 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default', castShadow: true, receiveShadow: true },
        Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
        Rigidbody: { mass: 5, kinematic: false },
      },
    };
    const rt = new GameRuntime();
    await rt.load(scene);
    for (let i = 0; i < 60 * 4; i++) rt.step(FIXED_DT, frame());
    const cratePos = rt.renderScene!.entities['crate']!.components['Transform']!['position'] as { y: number };
    expect(cratePos.y).toBeLessThan(8); // fell
    const y1 = cratePos.y;
    for (let i = 0; i < 60; i++) rt.step(FIXED_DT, frame());
    const y2 = (rt.renderScene!.entities['crate']!.components['Transform']!['position'] as { y: number }).y;
    expect(Math.abs(y2 - y1)).toBeLessThan(0.05); // at rest on terrain
    rt.dispose();
  });
});

describe('M6 save robustness (P2 review #3 actions)', () => {
  async function savedRuntime(storage: SaveStorage): Promise<{ rt: GameRuntime; json: string }> {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    expect(walkTo(rt, 10, 5)).toBe(true);
    rt.step(FIXED_DT, frame(['interact'], ['interact']));
    expect(rt.state.itemCount('crystal')).toBe(1);
    rt.save(storage);
    return { rt, json: storage.read('slot1')! };
  }

  it('RT-T13: corrupt JSON is rejected safely; runtime state untouched', async () => {
    const storage = new MemorySaveStorage();
    const { rt } = await savedRuntime(storage);
    storage.write('slot1', '{not json!!');
    const before = rt.state.itemCount('crystal');
    expect(() => rt.loadSave(storage)).toThrow(/invalid save data/);
    expect(rt.state.itemCount('crystal')).toBe(before);
    expect(() => parseSave('{"version":1,')).toThrow(/not valid JSON/);
    rt.dispose();
  });

  it('RT-T14: unknown version and missing/malformed fields are rejected', async () => {
    const storage = new MemorySaveStorage();
    const { rt, json } = await savedRuntime(storage);
    const good = JSON.parse(json) as Record<string, unknown>;
    const variants: Record<string, unknown>[] = [
      { ...good, version: 99 },
      { ...good, version: '1' },
      { ...good, inventory: undefined },
      { ...good, inventory: { crystal: -1 } },
      { ...good, inventory: { crystal: 'one' } },
      { ...good, quests: [{ questId: 'crystals', status: 'done', progress: 1 }] },
      { ...good, quests: 'crystals' },
      { ...good, flags: { met: 'yes' } },
      { ...good, consumedInteractables: [42] },
      { ...good, playTimeSec: -5 },
      { ...good, player: { position: { x: 'a', y: 0, z: 0 }, yaw: 0, pitch: 0, cameraMode: 'third' } },
      { ...good, player: { position: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, cameraMode: 'orbit' } },
      { ...good, sceneId: 7 },
    ];
    for (const v of variants) {
      expect(() => parseSave(JSON.stringify(v))).toThrow(/invalid save data/);
    }
    // A valid save still parses.
    expect(parseSave(json).sceneId).toBe('scene1');
    rt.dispose();
  });

  it('RT-T15: interrupted save (storage fault) leaves the previous save readable', async () => {
    class FlakyStorage extends MemorySaveStorage {
      failOnWrite = -1;
      writes = 0;
      override write(slot: string, data: string): void {
        this.writes += 1;
        if (this.writes === this.failOnWrite) throw new Error('injected storage failure');
        super.write(slot, data);
      }
    }
    const storage = new FlakyStorage();
    const { rt, json } = await savedRuntime(storage);
    // Fail the NEXT save's main-slot publish (writes: tmp=1, main=2).
    storage.writes = 0;
    storage.failOnWrite = 2;
    rt.state.addItem('crystal');
    expect(() => rt.save(storage)).toThrow(/injected storage failure/);
    // Previous save intact and loadable.
    expect(storage.read('slot1')).toBe(json);
    const rt2 = new GameRuntime();
    await rt2.load(structuredClone(scene1));
    settle(rt2);
    const loaded = rt2.loadSave(storage);
    expect(loaded).not.toBeNull();
    expect(rt2.state.itemCount('crystal')).toBe(1);
    // Fail even earlier (temp staging): main slot still intact.
    storage.writes = 0;
    storage.failOnWrite = 1;
    expect(() => rt.save(storage)).toThrow(/injected storage failure/);
    expect(storage.read('slot1')).toBe(json);
    rt.dispose();
    rt2.dispose();
  });

  it('RT-T16: torn temp slot never shadows a valid main save; first-save interruption falls back to temp', async () => {
    const storage = new MemorySaveStorage();
    const { rt, json } = await savedRuntime(storage);
    // Simulate a crashed second save leaving garbage in the temp slot.
    storage.write('slot1.tmp', '{"version":1,"sceneId":"scene1","player":');
    const rt2 = new GameRuntime();
    await rt2.load(structuredClone(scene1));
    settle(rt2);
    expect(rt2.loadSave(storage)).not.toBeNull();
    expect(rt2.state.itemCount('crystal')).toBe(1);
    // First-ever save interrupted after staging: main absent, temp valid.
    const storage2 = new MemorySaveStorage();
    storage2.write('slot1.tmp', json);
    const rt3 = new GameRuntime();
    await rt3.load(structuredClone(scene1));
    settle(rt3);
    expect(rt3.loadSave(storage2)).not.toBeNull();
    expect(rt3.state.itemCount('crystal')).toBe(1);
    rt.dispose();
    rt2.dispose();
    rt3.dispose();
  });

  it('FID-02: objective text persists across save/load; old-format save (no objective field) loads with initial objective', async () => {
    const storage = new MemorySaveStorage();
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    rt.objective = 'Gather 3 vale crystals';
    rt.state.addItem('crystal');
    const saved = rt.save(storage);
    expect(saved.objective).toBe('Gather 3 vale crystals');
    expect(parseSave(storage.read('slot1')!).objective).toBe('Gather 3 vale crystals');

    const rt2 = new GameRuntime();
    await rt2.load(structuredClone(scene1));
    settle(rt2);
    rt2.objective = 'Talk to Elder Mira in the village'; // initial objective from start scripts
    rt2.loadSave(storage);
    expect(rt2.objective).toBe('Gather 3 vale crystals');

    // Old-format save: strip the field; load must succeed and keep the
    // initial objective (no crash, no reset to empty).
    const oldJson = JSON.parse(storage.read('slot1')!) as Record<string, unknown>;
    delete oldJson['objective'];
    const oldStorage = new MemorySaveStorage();
    oldStorage.write('slot1', JSON.stringify(oldJson));
    const rt3 = new GameRuntime();
    await rt3.load(structuredClone(scene1));
    settle(rt3);
    rt3.objective = 'Talk to Elder Mira in the village';
    expect(rt3.loadSave(oldStorage)).not.toBeNull();
    expect(rt3.objective).toBe('Talk to Elder Mira in the village');
    expect(rt3.state.itemCount('crystal')).toBe(1);

    // Malformed objective is rejected by parseSave.
    const badJson = JSON.parse(storage.read('slot1')!) as Record<string, unknown>;
    badJson['objective'] = 42;
    expect(() => parseSave(JSON.stringify(badJson))).toThrow(/objective invalid/);
    rt.dispose();
    rt2.dispose();
    rt3.dispose();
  });
});

describe('M9 runtime parameters from scene settings', () => {
  it('RT-T17: settings.runtime walkSpeed changes player displacement', async () => {
    const slow = structuredClone(scene1);
    slow.settings['runtime'] = { walkSpeed: 1 };
    const fast = structuredClone(scene1);
    fast.settings['runtime'] = { walkSpeed: 9 };
    const run = async (scene: SceneData) => {
      const rt = new GameRuntime();
      await rt.load(structuredClone(scene));
      settle(rt);
      const start = { ...rt.player!.position };
      for (let i = 0; i < 120; i++) rt.step(FIXED_DT, frame(['moveForward']));
      const end = rt.player!.position;
      const d = Math.hypot(end.x - start.x, end.z - start.z);
      rt.dispose();
      return d;
    };
    const dSlow = await run(slow);
    const dFast = await run(fast);
    expect(dSlow).toBeGreaterThan(0.5);
    expect(dFast).toBeGreaterThan(dSlow * 3);
  });
});

describe('M9 edit/run isolation (bridge#7 unit 7)', () => {
  it('RT-T18: runtime never mutates the editor scene snapshot; saves stay separate', async () => {
    const scene = structuredClone(scene1);
    const before = JSON.stringify(scene);
    const rt = new GameRuntime();
    await rt.load(scene);
    settle(rt);
    for (let i = 0; i < 240; i++) rt.step(FIXED_DT, frame(['moveForward', 'sprint']));
    rt.step(FIXED_DT, frame([], ['interact']));
    const storage = new MemorySaveStorage();
    rt.save(storage);
    rt.loadSave(storage);
    for (let i = 0; i < 60; i++) rt.step(FIXED_DT, frame(['moveBackward']));
    expect(JSON.stringify(scene)).toBe(before);
    rt.dispose();
  });
});
