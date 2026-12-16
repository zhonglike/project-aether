// M31 runtime tests: NPC nav/perception/FSM/BT/utility, templates, game UI.
import { describe, it, expect } from 'vitest';
import { builtinRegistry, serializeScene, deserializeScene } from '@aether/engine-core';
import { NavGrid, Perception, FiniteStateMachine, BtSelector, BtSequence, BtCondition, BtAction, UtilityBrain } from '../src/npc.js';
import { TEMPLATES, createFromTemplate } from '../src/templates.js';
import { GameUi, createHud } from '../src/game-ui.js';
import { AnimatorRuntime } from '@aether/renderer';

describe('M31 navigation', () => {
  it('A* finds path around a wall', () => {
    const grid = new NavGrid(10, 10, 1);
    for (let z = 0; z < 9; z++) grid.block(5, z); // wall with gap at z=9
    const path = grid.findPath({ x: 1.5, z: 1.5 }, { x: 8.5, z: 1.5 });
    expect(path).not.toBeNull();
    expect(path!.length).toBeGreaterThan(7);
    expect(path!.some((p) => p.z > 9)).toBe(true); // went through the gap
  });

  it('A* returns null when goal is sealed', () => {
    const grid = new NavGrid(5, 5, 1);
    grid.block(1, 2); grid.block(3, 2); grid.block(2, 1); grid.block(2, 3);
    expect(grid.findPath({ x: 0.5, z: 0.5 }, { x: 2.5, z: 2.5 })).toBeNull();
  });

  it('line of sight blocked by wall', () => {
    const grid = new NavGrid(10, 10, 1);
    grid.block(5, 5);
    expect(grid.hasLineOfSight({ x: 2.5, z: 5.5 }, { x: 8.5, z: 5.5 })).toBe(false);
    expect(grid.hasLineOfSight({ x: 2.5, z: 2.5 }, { x: 8.5, z: 2.5 })).toBe(true);
  });
});

describe('M31 perception', () => {
  it('sees target in cone, not behind, hears nearby', () => {
    const p = new Perception(20, 100, 6);
    const facing = 0; // facing +z (atan2 convention: angle to target = atan2(dx,dz))
    const seen = p.sense({ x: 0, z: 0 }, facing, [
      { id: 'front', position: { x: 0, z: 10 } },
      { id: 'behind', position: { x: 0, z: -10 } },
      { id: 'near-side', position: { x: 3, z: 0 } },
    ]);
    const front = seen.find((s) => s.id === 'front');
    expect(front?.visible).toBe(true);
    expect(seen.find((s) => s.id === 'behind')).toBeUndefined();
    const near = seen.find((s) => s.id === 'near-side');
    expect(near?.heard).toBe(true);
  });
});

describe('M31 FSM / BT / utility', () => {
  it('FSM transitions patrol -> chase -> attack', () => {
    interface Ctx { distance: number }
    const ctx: Ctx = { distance: 20 };
    const fsm = new FiniteStateMachine<Ctx>(ctx, 'patrol');
    fsm.add({ name: 'patrol', update: (c) => (c.distance < 12 ? 'chase' : null) });
    fsm.add({ name: 'chase', update: (c) => (c.distance < 2 ? 'attack' : c.distance > 15 ? 'patrol' : null) });
    fsm.add({ name: 'attack', update: (c) => (c.distance > 3 ? 'chase' : null) });
    fsm.update(0.1);
    expect(fsm.current).toBe('patrol');
    ctx.distance = 8;
    fsm.update(0.1);
    expect(fsm.current).toBe('chase');
    ctx.distance = 1;
    fsm.update(0.1);
    expect(fsm.current).toBe('attack');
    expect(fsm.history).toEqual(['patrol', 'chase', 'attack']);
  });

  it('behavior tree selector picks first viable branch', () => {
    interface Ctx { hasTarget: boolean; attacked: boolean }
    const ctx: Ctx = { hasTarget: false, attacked: false };
    const tree = new BtSelector<Ctx>([
      new BtSequence<Ctx>([
        new BtCondition<Ctx>((c) => c.hasTarget),
        new BtAction<Ctx>((c) => { c.attacked = true; return 'success'; }),
      ]),
      new BtAction<Ctx>(() => 'success'), // idle
    ]);
    expect(tree.tick(ctx)).toBe('success');
    expect(ctx.attacked).toBe(false);
    ctx.hasTarget = true;
    expect(tree.tick(ctx)).toBe('success');
    expect(ctx.attacked).toBe(true);
  });

  it('utility brain picks highest score', () => {
    interface Ctx { health: number; chose: string }
    const ctx: Ctx = { health: 0.2, chose: '' };
    const brain = new UtilityBrain<Ctx>([
      { name: 'attack', score: (c) => c.health, execute: (c) => { c.chose = 'attack'; } },
      { name: 'flee', score: (c) => 1 - c.health, execute: (c) => { c.chose = 'flee'; } },
    ]);
    expect(brain.decide(ctx)).toBe('flee');
    ctx.health = 0.9;
    expect(brain.decide(ctx)).toBe('attack');
  });

  it('animation state machine transitions on params (G3 AnimatorRuntime)', () => {
    const asm = new AnimatorRuntime({
      initialState: 'idle',
      parameters: [
        { name: 'speed', type: 'float', default: 0 },
        { name: 'jump', type: 'trigger', default: false },
      ],
      states: [
        { name: 'idle', clip: 'idle', loop: true, speed: 1 },
        { name: 'run', clip: 'run', loop: true, speed: 1.2 },
        { name: 'jump', clip: 'jump', loop: false, speed: 1 },
      ],
      transitions: [
        { from: 'idle', to: 'run', conditions: [{ param: 'speed', op: '>', value: 0.1 }] },
        { from: '*', to: 'jump', conditions: [{ param: 'jump', op: '==', value: true }] },
      ],
    }, [
      { name: 'idle', duration: 1 }, { name: 'run', duration: 0.8 }, { name: 'jump', duration: 0.5 },
    ]);
    asm.setParam('speed', 3);
    expect(asm.update(0.1).state).toBe('run');
    asm.setTrigger('jump');
    expect(asm.update(0.1).state).toBe('jump');
  });
});

describe('M31 templates', () => {
  it('all 10 templates produce valid, serializable scenes with player spawn', () => {
    const registry = builtinRegistry();
    expect(TEMPLATES).toHaveLength(10);
    for (const t of TEMPLATES) {
      const scene = createFromTemplate(t.id, `Test ${t.id}`);
      const entities = Object.values(scene.entities);
      expect(entities.length).toBeGreaterThanOrEqual(3);
      expect(entities.some((e) => e.tags.includes('player'))).toBe(true);
      expect(entities.some((e) => e.components['Light'])).toBe(true);
      // Component fields validate against registry defaults round-trip
      const json = serializeScene(scene);
      const back = deserializeScene(json, registry);
      expect(Object.keys(back.entities).length).toBe(entities.length);
    }
  });

  it('unknown template rejected', () => {
    expect(() => createFromTemplate('nope', 'x')).toThrow(/unknown template/);
  });

  it('TD-050(2): template instantiation fails closed by name without entropy (no substitute IDs)', () => {
    const realCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
    try {
      let err: unknown;
      try { createFromTemplate('empty', 'No Entropy'); } catch (e) { err = e; }
      expect((err as { code?: string }).code).toBe('PERSISTENCE_FAULT');
      expect((err as Error).message).toContain('secure random source unavailable');
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: realCrypto, configurable: true, writable: true });
    }
    // Entropy restored: instantiation works again.
    expect(Object.keys(createFromTemplate('empty', 'Entropy Back').entities).length).toBeGreaterThanOrEqual(3);
  });
});

describe('M31 game UI', () => {
  it('HUD widgets update and buttons fire', () => {
    const ui = new GameUi();
    createHud(ui);
    ui.setValue('health', 0.5);
    expect(ui.get('health')!.value).toBe(0.5);
    ui.setValue('health', 2);
    expect(ui.get('health')!.value).toBe(1); // clamped
    let clicked = false;
    ui.add({ id: 'btn', kind: 'button', text: 'Start', anchor: 'center', onClick: () => { clicked = true; } });
    expect(ui.click('btn')).toBe(true);
    expect(clicked).toBe(true);
    ui.setVisible('btn', false);
    expect(ui.click('btn')).toBe(false);
  });
});
