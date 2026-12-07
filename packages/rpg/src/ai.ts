// G1 enemy/NPC AI: intent-only decision functions. They receive
// read-only state and return an intent (a battle action or a
// movement goal). They hold no handle to authoritative state and
// cannot write inventory, quest rewards, currency or battle
// results — the runtime dispatches intents through rpg.* M0
// commands, which validate them (bridge #34 requirement 6,
// RPG-11). All decisions are deterministic: same state -> same
// intent, ties broken by combatant id order.
import type {
  BattleAction, Combatant, RpgBattleData, RpgDatabase, RpgEnemyDef,
} from '@aether/engine-core';
import { enemyDef, skillDef } from '@aether/engine-core';

function aliveParty(battle: RpgBattleData): Combatant[] {
  return battle.combatants.filter((c) => c.side === 'party' && c.alive);
}
function aliveEnemies(battle: RpgBattleData): Combatant[] {
  return battle.combatants.filter((c) => c.side === 'enemy' && c.alive);
}
function weakest(list: Combatant[]): Combatant {
  return [...list].sort((a, b) => a.hp - b.hp || a.cid.localeCompare(b.cid))[0]!;
}
function strongest(list: Combatant[]): Combatant {
  return [...list].sort((a, b) => b.stats.atk - a.stats.atk || a.cid.localeCompare(b.cid))[0]!;
}
function lowestHpFraction(list: Combatant[]): Combatant {
  return [...list].sort((a, b) => a.hp / a.stats.maxHp - b.hp / b.stats.maxHp || a.cid.localeCompare(b.cid))[0]!;
}

function usableSkill(db: RpgDatabase, def: RpgEnemyDef, self: Combatant, kind: string): string | null {
  for (const sid of def.skills) {
    const s = skillDef(db, sid);
    if (s && s.kind === kind && self.mp >= s.mpCost) return sid;
  }
  return null;
}

/**
 * Choose the battle action for one enemy combatant. Pure: reads
 * the battle snapshot, returns an action the caller submits as
 * rpg.battleAction. Policies:
 *  - aggressive: focus the weakest party member; damage skill when
 *    MP allows and the target is still healthy (>50% HP).
 *  - cautious: heal self/ally below 40% HP; defend below 30% HP
 *    without a heal; otherwise attack the biggest threat.
 *  - support: heal the lowest ally below 60%; apply a status
 *    skill to a party member lacking it; otherwise attack weakest.
 */
export function chooseEnemyAction(db: RpgDatabase, battle: RpgBattleData, cid: string): BattleAction {
  const self = battle.combatants.find((c) => c.cid === cid);
  if (!self || self.side !== 'enemy' || !self.alive) {
    throw new Error(`chooseEnemyAction: '${cid}' is not a living enemy combatant`);
  }
  if (!self.defId) throw new Error(`chooseEnemyAction: combatant '${cid}' has no enemy def`);
  const def = enemyDef(db, self.defId);
  if (!def) throw new Error(`chooseEnemyAction: unknown enemy def '${self.defId}'`);
  const party = aliveParty(battle);
  if (party.length === 0) return { kind: 'defend', actorCid: cid };
  const allies = aliveEnemies(battle);
  const policy = def.ai;

  if (policy === 'support') {
    const healSkill = usableSkill(db, def, self, 'heal');
    const needy = lowestHpFraction(allies);
    if (healSkill && needy.hp / needy.stats.maxHp < 0.6) {
      return { kind: 'skill', actorCid: cid, skillId: healSkill, targetCid: needy.cid };
    }
    const statusSkill = usableSkill(db, def, self, 'status');
    if (statusSkill) {
      const s = skillDef(db, statusSkill)!;
      const target = party.find((p) => !p.statusEffects.some((e) => e.kind === s.status?.kind));
      if (target) return { kind: 'skill', actorCid: cid, skillId: statusSkill, targetCid: target.cid };
    }
    return { kind: 'attack', actorCid: cid, targetCid: weakest(party).cid };
  }

  if (policy === 'cautious') {
    const healSkill = usableSkill(db, def, self, 'heal');
    const needy = lowestHpFraction(allies);
    if (healSkill && needy.hp / needy.stats.maxHp < 0.4) {
      return { kind: 'skill', actorCid: cid, skillId: healSkill, targetCid: needy.cid };
    }
    if (self.hp / self.stats.maxHp < 0.3) return { kind: 'defend', actorCid: cid };
    return { kind: 'attack', actorCid: cid, targetCid: strongest(party).cid };
  }

  // aggressive
  const target = weakest(party);
  const dmgSkill = usableSkill(db, def, self, 'damage');
  if (dmgSkill && target.hp / target.stats.maxHp > 0.5) {
    const s = skillDef(db, dmgSkill)!;
    if (s.target === 'allEnemies') return { kind: 'skill', actorCid: cid, skillId: dmgSkill };
    return { kind: 'skill', actorCid: cid, skillId: dmgSkill, targetCid: target.cid };
  }
  return { kind: 'attack', actorCid: cid, targetCid: target.cid };
}

export type NpcIntent =
  | { kind: 'idle' }
  | { kind: 'move'; dx: number; dy: number }
  | { kind: 'patrol'; targetIndex: number }
  | { kind: 'interact' };

export interface NpcIntentInput {
  /** Enemies chase and trigger battle on contact; NPCs never chase. */
  hostile: boolean;
  /** Enemy sense radius in world units (RpgEnemy.senseRange). */
  senseRange: number;
  /** Enemy patrol waypoints (RpgEnemy.patrolPoints); empty = wander cycle. */
  patrolPoints: { x: number; y: number }[];
  /** Session-maintained current waypoint index. */
  patrolIndex: number;
}

/**
 * Overworld NPC/enemy intent for one tick. Deterministic in
 * (input, positions, tick): wander direction cycles by tick so
 * replays and tests are stable. Enemies chase inside their sense
 * range and signal 'interact' (battle trigger) on contact;
 * friendly NPCs stay put and signal 'interact' (dialogue) when
 * the player is adjacent. The session turns intents into
 * movement; battle starts go through rpg.battleStart.
 */
export function chooseNpcIntent(
  input: NpcIntentInput,
  self: { x: number; y: number },
  player: { x: number; y: number },
  tick: number,
): NpcIntent {
  const dx = player.x - self.x;
  const dy = player.y - self.y;
  const dist = Math.hypot(dx, dy);
  if (input.hostile) {
    if (dist <= 0.6) return { kind: 'interact' };
    if (dist <= input.senseRange) {
      const len = Math.max(dist, 1e-6);
      return { kind: 'move', dx: dx / len, dy: dy / len };
    }
    if (input.patrolPoints.length > 0) {
      const target = input.patrolPoints[input.patrolIndex % input.patrolPoints.length]!;
      if (Math.hypot(target.x - self.x, target.y - self.y) <= 0.3) {
        return { kind: 'patrol', targetIndex: (input.patrolIndex + 1) % input.patrolPoints.length };
      }
      const pdx = target.x - self.x;
      const pdy = target.y - self.y;
      const len = Math.max(Math.hypot(pdx, pdy), 1e-6);
      return { kind: 'move', dx: pdx / len, dy: pdy / len };
    }
    return wanderIntent(tick);
  }
  if (dist <= 1.2) return { kind: 'interact' };
  return { kind: 'idle' };
}

function wanderIntent(tick: number): NpcIntent {
  // 4-direction cycle, 30 ticks per leg, pauses every other leg.
  const leg = Math.floor(tick / 30) % 8;
  if (leg % 2 === 1) return { kind: 'idle' };
  const dirs = [
    { dx: 1, dy: 0 }, { dx: 0, dy: 1 }, { dx: -1, dy: 0 }, { dx: 0, dy: -1 },
  ];
  const d = dirs[Math.floor(leg / 2)]!;
  return { kind: 'move', dx: d.dx, dy: d.dy };
}
