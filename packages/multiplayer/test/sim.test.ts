// M34 authoritative sim verification: determinism, movement authority
// (speed cap, door collision), interact validation, quest/win flow,
// restart-consistent economy from scene flags.
import { describe, it, expect } from 'vitest';
import { emptyScene, createGrid, type SceneData, type EntityData } from '@aether/engine-core';
import { AuthoritativeSim } from '../src/index.js';

const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });
function entity(id: string, components: EntityData['components'], tags: string[] = []): EntityData {
  return { id, name: id, parentId: null, tags, components } as EntityData;
}

function coopScene(): SceneData {
  const scene = emptyScene('coop', 'Coop');
  scene.terrain.grid = createGrid(65, 65, 2, -64, -64, 0);
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  add(entity('spawn1', { Transform: T(-8, 0, 0), PlayerStart: { yaw: 0 } }));
  add(entity('spawn2', { Transform: T(-8, 0, 3), PlayerStart: { yaw: 0 } }));
  add(entity('lever', { Transform: T(-4, 0.5, 0), Interactable: { kind: 'use', itemId: '', prompt: 'Pull', range: 2.5, once: false, targetEntityId: 'door' } }));
  add(entity('door', {
    Transform: T(0, 1, 0),
    Collider: { shape: 'box', size: { x: 1, y: 2, z: 4 }, isTrigger: false },
    Interactable: { kind: 'door', itemId: '', prompt: 'Door', range: 2.5, once: false, open: false },
  }, ['solid']));
  add(entity('wall', {
    Transform: T(0, 1, 6),
    Collider: { shape: 'box', size: { x: 1, y: 2, z: 8 }, isTrigger: false },
  }, ['solid']));
  for (let i = 1; i <= 3; i++) {
    add(entity(`crystal${i}`, {
      Transform: T(4 + i, 0.5, 0),
      Item: { itemId: 'crystal', displayName: 'Crystal' },
      Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Take', range: 2.5, once: true },
    }));
  }
  add(entity('quest', { Transform: T(0, 0, -6), Quest: { questId: 'gather', title: 'Gather crystals', objectiveKind: 'collect', targetId: 'crystal', count: 3, rewardItemId: '' } }));
  add(entity('exit', { Transform: T(12, 0, 0) }, ['exit']));
  add(entity('guard', { Transform: T(6, 0, -6), Npc: { behavior: 'patrol', speed: 2, senseRange: 12, patrolPoints: [{ x: 6, z: -6 }, { x: 6, z: 6 }], displayName: 'Guard' } }));
  return scene;
}

function walkTo(sim: AuthoritativeSim, playerId: string, tx: number, tz: number, maxTicks = 400): { kind: string }[] {
  const events: { kind: string }[] = [];
  for (let i = 0; i < maxTicks; i++) {
    const a = sim.avatarOf(playerId)!;
    const dx = tx - a.pos.x, dz = tz - a.pos.z;
    if (Math.hypot(dx, dz) < 0.3) break;
    sim.setInput(playerId, { dirX: dx, dirZ: dz }, i + 1);
    events.push(...sim.step());
  }
  sim.setInput(playerId, { dirX: 0, dirZ: 0 }, maxTicks + 1);
  return events;
}

describe('M34 authoritative sim', () => {
  it('MP-T10: determinism — same scene + inputs -> identical state hash', () => {
    const run = (): string => {
      const sim = new AuthoritativeSim(coopScene());
      sim.addPlayer('p1'); sim.addPlayer('p2');
      for (let i = 0; i < 120; i++) {
        sim.setInput('p1', { dirX: 1, dirZ: 0.2 }, i);
        sim.setInput('p2', { dirX: 0.5, dirZ: -1 }, i);
        sim.step();
      }
      return sim.stateHash();
    };
    expect(run()).toBe(run());
  });

  it('MP-T11: movement authority — input magnitude cannot exceed speed cap; closed door blocks', () => {
    const sim = new AuthoritativeSim(coopScene());
    const a = sim.addPlayer('p1');
    const startX = a.pos.x;
    for (let i = 0; i < 20; i++) { sim.setInput('p1', { dirX: 100, dirZ: 0 }, i); sim.step(); } // 1s of hacked input
    const after = sim.avatarOf('p1')!;
    expect(after.pos.x - startX).toBeLessThanOrEqual(4.5 + 0.01);
    // Walk east into the closed door: must stop before x=0 plane.
    walkTo(sim, 'p1', 10, 0);
    expect(sim.avatarOf('p1')!.pos.x).toBeLessThan(0);
  });

  it('MP-T12: interact validation — range, consumed, door toggle via M0 mutation shape', () => {
    const scene = coopScene();
    const sim = new AuthoritativeSim(scene);
    sim.addPlayer('p1');
    // Too far from lever.
    expect(sim.checkInteract('p1', 'lever')).toMatchObject({ ok: false, code: 'MP_OUT_OF_RANGE' });
    walkTo(sim, 'p1', -4, 0);
    const lever = sim.checkInteract('p1', 'lever');
    expect(lever.ok).toBe(true);
    expect(lever.m0).toMatchObject({ type: 'component.set', params: { entityId: 'door', componentType: 'Interactable', fields: { open: true } } });
    // Unknown entity / non-interactable.
    expect(sim.checkInteract('p1', 'nope').ok).toBe(false);
    expect(sim.checkInteract('p1', 'wall').ok).toBe(false);
    // Apply the lever's M0 mutation (door opens) as the server would.
    (scene.entities['door']!.components['Interactable'] as Record<string, unknown>)['open'] = true;
    sim.rebuildFromScene(scene);
    sim.applyInteractEffect('p1', lever);
    // Pickup consumed once.
    walkTo(sim, 'p1', 5, 0);
    const pick = sim.checkInteract('p1', 'crystal1');
    expect(pick.ok).toBe(true);
    sim.applyInteractEffect('p1', pick);
    expect(sim.checkInteract('p1', 'crystal1').ok).toBe(false);
  });

  it('MP-T13: full coop flow — lever opens door, 3 crystals complete quest, both at exit -> win', () => {
    const scene = coopScene();
    const sim = new AuthoritativeSim(scene);
    sim.addPlayer('p1'); sim.addPlayer('p2');
    // P1 pulls lever; apply M0 mutation to the scene copy + rebuild (as server does).
    walkTo(sim, 'p1', -4, 0);
    const lever = sim.checkInteract('p1', 'lever');
    expect(lever.ok).toBe(true);
    (scene.entities['door']!.components['Interactable'] as Record<string, unknown>)['open'] = true;
    sim.rebuildFromScene(scene);
    sim.applyInteractEffect('p1', lever);
    // Both walk through the door and collect crystals.
    walkTo(sim, 'p1', 5, 0);
    walkTo(sim, 'p2', 6, 0);
    expect(sim.avatarOf('p1')!.pos.x).toBeGreaterThan(0);
    for (const [pid, cid] of [['p1', 'crystal1'], ['p2', 'crystal2'], ['p1', 'crystal3']] as const) {
      const c = scene.entities[cid]!;
      const t = c.components['Transform'] as { position: { x: number; z: number } };
      walkTo(sim, pid, t.position.x, t.position.z);
      const pick = sim.checkInteract(pid, cid);
      expect(pick.ok, cid).toBe(true);
      (c.components['Interactable'] as Record<string, unknown>)['consumed'] = true;
      sim.rebuildFromScene(scene);
      sim.applyInteractEffect(pid, pick);
    }
    expect(sim.questStates()[0]).toMatchObject({ questId: 'gather', progress: 3, complete: true });
    expect(sim.win).toBe(false); // not at exit yet
    const exitEvents = [...walkTo(sim, 'p1', 12, 0), ...walkTo(sim, 'p2', 12, 1), ...sim.step()];
    const events = exitEvents;
    expect(sim.win).toBe(true);
    expect(events.some((e) => e.kind === 'win')).toBe(true);
  });

  it('MP-T14: restart economy — fresh sim over mutated scene recovers inventory + quest completion', () => {
    const scene = coopScene();
    for (const cid of ['crystal1', 'crystal2', 'crystal3']) {
      (scene.entities[cid]!.components['Interactable'] as Record<string, unknown>)['consumed'] = true;
    }
    const sim = new AuthoritativeSim(scene);
    expect(sim.inventoryState()).toEqual({ crystal: 3 });
    expect(sim.questStates()[0]!.complete).toBe(true);
    // No duplicate questComplete events on the first live step.
    const events = sim.step();
    expect(events.some((e) => e.kind === 'questComplete')).toBe(false);
  });

  it('MP-T15: NPC patrol is server-driven and deterministic', () => {
    const sim = new AuthoritativeSim(coopScene());
    const before = sim.npcStates()[0]!;
    for (let i = 0; i < 40; i++) sim.step();
    const after = sim.npcStates()[0]!;
    expect(after.pos.z).toBeGreaterThan(before.pos.z);
    expect(after.pos.z).toBeLessThanOrEqual(6);
  });
});
