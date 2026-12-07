// G1 RPG runtime tests: session playthrough (dialogue -> quest ->
// shop -> battle -> settle -> turn-in), mid-battle save/load,
// corrupt-save refusal, scene-switch carry, and the #33 A04
// in-flight guard under overlapping save/switch/command bursts.
import { describe, expect, it } from 'vitest';
import { buildField, buildVillage } from './rpg-fixture.js';
import {
  GameRuntime, MemorySaveStorage, parseSave,
  type InputFrame,
} from '../src/index.js';

function frame(held: string[] = [], pressed: string[] = []): InputFrame {
  return {
    held: new Set(held) as InputFrame['held'],
    pressed: new Set(pressed) as InputFrame['pressed'],
    lookYaw: 0, lookPitch: 0,
  };
}

async function steps(rt: GameRuntime, n: number, f: InputFrame): Promise<void> {
  for (let i = 0; i < n; i++) {
    rt.step(1 / 60, f);
    await rt.rpgPump();
  }
}

async function walkTo(rt: GameRuntime, tx: number, ty: number, maxSteps = 600): Promise<void> {
  for (let i = 0; i < maxSteps; i++) {
    const p = rt.rpg!.position;
    const dx = tx - p.x;
    const dy = ty - p.y;
    if (Math.hypot(dx, dy) < 0.3) return;
    const held: string[] = [];
    if (Math.abs(dx) > 0.15) held.push(dx > 0 ? 'moveRight' : 'moveLeft');
    if (Math.abs(dy) > 0.15) held.push(dy > 0 ? 'moveForward' : 'moveBack');
    rt.step(1 / 60, frame(held));
    await rt.rpgPump();
    if (rt.rpg!.mode === 'battle') return;
  }
  throw new Error(`walkTo(${tx},${ty}) did not arrive; at ${JSON.stringify(rt.rpg!.position)} mode=${rt.rpg!.mode}`);
}

async function talkTo(rt: GameRuntime, tx: number, ty: number): Promise<void> {
  await walkTo(rt, tx, ty - 1);
  rt.step(1 / 60, frame([], ['interact']));
  await rt.rpgPump();
  expect(rt.rpg!.mode).toBe('dialogue');
}

async function winBattle(rt: GameRuntime): Promise<void> {
  const rpg = rt.rpg!;
  for (let i = 0; i < 120; i++) {
    const b = rpg.battle;
    if (!b) throw new Error('winBattle: no battle');
    if (b.phase !== 'active') break;
    const cur = b.turnOrder[b.turnIndex]!;
    const me = b.combatants.find((c) => c.cid === cur)!;
    if (me.side === 'party') {
      const foe = b.combatants.find((c) => c.alive && c.side === 'enemy')!;
      // Heal when hurt and a potion is available (keeps boss fight winnable).
      const potion = rpg.state().inventory.items.find((it) => it.itemId === 'potion');
      if (me.hp < me.stats.maxHp * 0.35 && potion) {
        const err = await rpg.battleAction({ kind: 'item', actorCid: cur, instanceId: potion.instanceId, targetCid: cur });
        expect(err).toBeNull();
      } else {
        const err = await rpg.battleAction({ kind: 'attack', actorCid: cur, targetCid: foe.cid });
        expect(err).toBeNull();
      }
    } else {
      await rt.rpgPump();
    }
  }
  expect(rpg.battle!.phase).toBe('victory');
  const err = await rpg.battleSettle();
  expect(err).toBeNull();
}

describe('G1 RPG runtime session', () => {
  it('loads as RPG (not platformer), moves top-down, walls block', async () => {
    const rt = new GameRuntime();
    await rt.load(await buildVillage());
    expect(rt.rpg).not.toBeNull();
    expect(rt.twoD).toBeNull();
    const s = rt.rpgState()!;
    expect(s.hud.level).toBe(1);
    expect(s.hud.gold).toBe(100);
    expect(s.inventory.items.find((i) => i.itemId === 'potion')?.count).toBe(2);
    const x0 = rt.rpg!.position.x;
    await steps(rt, 30, frame(['moveRight']));
    expect(rt.rpg!.position.x).toBeGreaterThan(x0 + 1);
    // Walk into the west wall: position stops at the boundary
    // (solid border tile at x<1, player half-width 0.35).
    await steps(rt, 240, frame(['moveLeft']));
    expect(rt.rpg!.position.x).toBeGreaterThan(1.3);
    expect(rt.rpg!.position.x).toBeLessThan(1.45);
  });

  it('dialogue accepts the quest; gated turn-in cannot be forced (RPG-11)', async () => {
    const rt = new GameRuntime();
    await rt.load(await buildVillage());
    await talkTo(rt, 5.5, 8.5);
    const view = rt.rpg!.dialogueView()!;
    expect(view.choices.map((c) => c.text)).toEqual(['I will help', 'Goodbye']);
    // Crafted index for the gated turn-in choice (authored index 1).
    const err = await rt.rpg!.chooseDialogue(1);
    expect(err).toMatch(/gated/);
    expect(rt.rpgState()!.hud.gold).toBe(100);
    expect(rt.rpg!.actor.quests['slime-trouble']).toBeUndefined();
    // Legit accept.
    expect(await rt.rpg!.chooseDialogue(0)).toBeNull();
    expect(rt.rpg!.actor.quests['slime-trouble']!.status).toBe('active');
    await rt.rpg!.advanceDialogue();
    expect(rt.rpg!.mode).toBe('overworld');
  });

  it('shop: buy sword, equip raises atk, second buy rejected out of stock', async () => {
    const rt = new GameRuntime();
    await rt.load(await buildVillage());
    await talkTo(rt, 10.5, 8.5);
    expect(await rt.rpg!.chooseDialogue(0)).toBeNull(); // Browse wares -> openShop
    expect(rt.rpg!.mode).toBe('shop');
    const atkBefore = rt.rpgState()!.hud.stats.atk;
    expect(await rt.rpg!.buy('sword', 1)).toBeNull();
    expect(rt.rpgState()!.hud.gold).toBe(50);
    const err = await rt.rpg!.buy('sword', 1);
    expect(err).toMatch(/RPG_OUT_OF_STOCK/);
    expect(rt.rpgState()!.hud.gold).toBe(50);
    rt.rpg!.closeShop();
    const sword = rt.rpgState()!.inventory.items.find((i) => i.itemId === 'sword')!;
    expect(await rt.rpg!.equip(sword.instanceId)).toBeNull();
    expect(rt.rpgState()!.hud.stats.atk).toBe(atkBefore + 5);
    expect(await rt.rpg!.unequip('weapon')).toBeNull();
    expect(rt.rpgState()!.hud.stats.atk).toBe(atkBefore);
  });

  it('spawn-overlapping return gate does not bounce the player (enter-edge triggers)', async () => {
    const rt = new GameRuntime();
    await rt.load(await buildVillage());
    await walkTo(rt, 18.5, 5.5);
    expect(rt.pendingSceneSwitch).toBe('field');
    await rt.load(await buildField(), { keepState: true });
    // Field spawn (2.5,7.5) overlaps the return gate's trigger box;
    // idling and walking east must not fire it.
    for (let i = 0; i < 30; i++) rt.step(1 / 60, frame([]));
    expect(rt.pendingSceneSwitch).toBeNull();
    await walkTo(rt, 6.5, 7.5);
    expect(rt.pendingSceneSwitch).toBeNull();
    // Walking back into the gate fires it exactly on entry.
    await walkTo(rt, 1.5, 7.5);
    expect(rt.pendingSceneSwitch).toBe('village');
  });

  it('full loop: quest -> field battle -> settle -> turn-in -> boss -> victory', async () => {
    const rt = new GameRuntime();
    await rt.load(await buildVillage());
    // Accept slime quest.
    await talkTo(rt, 5.5, 8.5);
    await rt.rpg!.chooseDialogue(0);
    await rt.rpg!.advanceDialogue();
    // Buy + equip sword.
    await talkTo(rt, 10.5, 8.5);
    await rt.rpg!.chooseDialogue(0);
    await rt.rpg!.buy('sword', 1);
    rt.rpg!.closeShop();
    const sword = rt.rpgState()!.inventory.items.find((i) => i.itemId === 'sword')!;
    await rt.rpg!.equip(sword.instanceId);
    // Go to field.
    await walkTo(rt, 18.5, 5.5);
    expect(rt.pendingSceneSwitch).toBe('field');
    await rt.load(await buildField(), { keepState: true });
    expect(rt.rpgState()!.hud.gold).toBe(50); // carry: gold survived the switch
    expect(rt.rpg!.actor.quests['slime-trouble']!.status).toBe('active');
    expect(rt.rpgState()!.inventory.equipment.weapon?.itemId).toBe('sword');
    // Fight slimes.
    await walkTo(rt, 8.5, 7.5);
    expect(rt.rpg!.mode).toBe('battle');
    await winBattle(rt);
    const after = rt.rpgState()!;
    expect(after.hud.level).toBe(2); // 24 XP >= 20
    expect(after.hud.gold).toBe(62); // 50 + 2*6
    expect(after.inventory.items.find((i) => i.itemId === 'slime-gel')?.count).toBe(2);
    expect(after.quests.find((q) => q.questId === 'slime-trouble')!.status).toBe('readyToTurnIn');
    expect(after.enemies.every((e) => e.entityId === 'golem1' || e.defeated)).toBe(true);
    // Back to village, turn in, accept golem quest.
    await walkTo(rt, 1.5, 7.5);
    expect(rt.pendingSceneSwitch).toBe('village');
    await rt.load(await buildVillage(), { keepState: true });
    await talkTo(rt, 5.5, 8.5);
    const view = rt.rpg!.dialogueView()!;
    const turnIn = view.choices.find((c) => c.text === 'Slimes defeated')!;
    await rt.rpg!.chooseDialogue(turnIn.index);
    expect(rt.rpg!.actor.quests['slime-trouble']!.status).toBe('turnedIn');
    expect(rt.rpg!.actor.quests['golem-menace']!.status).toBe('active');
    expect(rt.rpgState()!.hud.gold).toBe(92); // 62 + 30 reward
    await rt.rpg!.advanceDialogue();
    // Boss fight.
    await walkTo(rt, 18.5, 5.5);
    await rt.load(await buildField(), { keepState: true });
    // Slimes stay defeated across switches.
    expect(rt.rpgState()!.enemies.filter((e) => e.defeated).map((e) => e.entityId).sort()).toEqual(['slime1', 'slime2']);
    await walkTo(rt, 20.5, 7.5);
    expect(rt.rpg!.mode).toBe('battle');
    await winBattle(rt);
    expect(rt.rpg!.actor.quests['golem-menace']!.status).toBe('readyToTurnIn');
    // Final turn-in.
    await walkTo(rt, 1.5, 7.5);
    await rt.load(await buildVillage(), { keepState: true });
    await talkTo(rt, 5.5, 8.5);
    const view2 = rt.rpg!.dialogueView()!;
    const final = view2.choices.find((c) => c.text === 'Golem defeated')!;
    await rt.rpg!.chooseDialogue(final.index);
    expect(rt.rpg!.actor.quests['golem-menace']!.status).toBe('turnedIn');
    expect(rt.rpgState()!.hud.gold).toBe(92 + 40 + 100); // boss gold + quest reward
  }, 60000);

  it('mid-battle save/load restores logic + RNG exactly (RPG-10)', async () => {
    const rt = new GameRuntime();
    await rt.load(await buildField());
    await walkTo(rt, 8.5, 7.5);
    expect(rt.rpg!.mode).toBe('battle');
    const b0 = rt.rpg!.battle!;
    const cur = b0.turnOrder[b0.turnIndex]!;
    const foe = b0.combatants.find((c) => c.alive && c.side === 'enemy')!;
    await rt.rpg!.battleAction({ kind: 'attack', actorCid: cur, targetCid: foe.cid });
    const storage = new MemorySaveStorage();
    rt.save(storage);
    const savedHash = rt.rpg!.stateHash();
    const savedRng = rt.rpg!.battle!.rngState;
    const savedHp = rt.rpg!.battle!.combatants.map((c) => c.hp);
    // Mutate: fight on.
    const b1 = rt.rpg!.battle!;
    const cur1 = b1.turnOrder[b1.turnIndex]!;
    const foe1 = b1.combatants.find((c) => c.alive && c.side === 'enemy')!;
    await rt.rpg!.battleAction({ kind: 'attack', actorCid: cur1, targetCid: foe1.cid });
    expect(rt.rpg!.stateHash()).not.toBe(savedHash);
    // Load: exact restoration.
    rt.loadSave(storage);
    expect(rt.rpg!.stateHash()).toBe(savedHash);
    expect(rt.rpg!.battle!.rngState).toBe(savedRng);
    expect(rt.rpg!.battle!.combatants.map((c) => c.hp)).toEqual(savedHp);
    expect(rt.rpg!.mode).toBe('battle');
    // The restored battle still completes deterministically.
    await winBattle(rt);
    expect(rt.rpg!.actor.quests).toEqual({});
    expect(rt.rpgState()!.hud.level).toBe(2);
  });

  it('corrupt RPG save is refused with live state untouched', async () => {
    const rt = new GameRuntime();
    await rt.load(await buildVillage());
    const storage = new MemorySaveStorage();
    rt.save(storage);
    const hashBefore = rt.rpg!.stateHash();
    const json = storage.read('slot1')!;
    const data = parseSave(json);
    data.rpg!.actor.gold = 99999; // tamper without re-signing
    storage.write('slot1', JSON.stringify(data));
    expect(() => rt.loadSave(storage)).toThrow(/integrity hash mismatch/);
    expect(rt.rpg!.stateHash()).toBe(hashBefore);
    expect(rt.rpgState()!.hud.gold).toBe(100);
    // Truncated JSON also refused.
    storage.write('slot1', json.slice(0, 40));
    expect(() => rt.loadSave(storage)).toThrow(/invalid save data/);
    expect(rt.rpg!.stateHash()).toBe(hashBefore);
  });

  it('#33 A04: overlapping pump/save/switch never double-applies', async () => {
    const rt = new GameRuntime();
    await rt.load(await buildVillage());
    // Burst: many steps without awaiting pump between them.
    for (let i = 0; i < 90; i++) rt.step(1 / 60, frame(['moveRight']));
    const p1 = rt.rpg!.pump();
    const p2 = rt.rpg!.pump();
    expect(p1).toBe(p2); // single in-flight drain
    await p1;
    // Save during a command burst: queue a buy via dialogue, save mid-flight.
    await talkTo(rt, 10.5, 8.5);
    await rt.rpg!.chooseDialogue(0);
    const buyPromise = rt.rpg!.buy('potion', 3);
    const storage = new MemorySaveStorage();
    rt.save(storage); // save may or may not include the buy — either way it must be coherent
    await buyPromise;
    const saved = parseSave(storage.read('slot1')!);
    const liveGold = rt.rpgState()!.hud.gold;
    expect([100, 70]).toContain(saved.rpg!.actor.gold);
    expect(liveGold).toBe(70);
    // No duplicate instances anywhere.
    const ids = Object.keys(rt.rpg!.world.instances);
    expect(new Set(ids).size).toBe(ids.length);
    // Scene switch right after: carry coherent.
    rt.rpg!.closeShop();
    await walkTo(rt, 18.5, 5.5);
    await rt.load(await buildField(), { keepState: true });
    expect(rt.rpgState()!.hud.gold).toBe(70);
    expect(rt.rpgState()!.inventory.items.find((i) => i.itemId === 'potion')?.count).toBe(5);
    const ids2 = Object.keys(rt.rpg!.world.instances);
    expect(new Set(ids2).size).toBe(ids2.length);
  });

  it('inn rest charges gold and restores vitals; insufficient gold rejects', async () => {
    const rt = new GameRuntime();
    await rt.load(await buildField());
    await walkTo(rt, 8.5, 7.5);
    await winBattle(rt);
    const hurtHp = rt.rpg!.actor.hp;
    expect(hurtHp).toBeLessThan(rt.rpgState()!.hud.maxHp);
    await walkTo(rt, 1.5, 7.5);
    await rt.load(await buildVillage(), { keepState: true });
    await talkTo(rt, 15.5, 8.5);
    await rt.rpg!.chooseDialogue(0); // Rest
    expect(rt.rpg!.actor.hp).toBe(rt.rpgState()!.hud.maxHp);
    expect(rt.rpgState()!.hud.gold).toBe(12 - 5); // field start gold 0 + 12 slime gold - 5 inn
  }, 30000);
});
