// G4 card AI opponent (2.3.0). The AI's ONLY input is its own
// player projection plus the public card database — it never
// receives the authoritative match, so its information access is
// structurally limited to its declared visibility (bridge #36
// requirements 1 and 5). It returns one intended action; the
// runtime submits it through the same M0 command path as human
// actions and the core re-validates legality. Deterministic:
// same projection -> same action (ties broken by enumeration
// order, never by randomness).
import {
  cardDef, chosenTargetLegal,
  type CardsAction, type CardsDatabase, type CardsProjection,
  type PlayTarget, type ProjectedMinion, type ProjectedPlayer,
} from '@aether/engine-core';

/**
 * Enumerate legal actions from a projection alone. Mirrors the
 * core's legalActions rules using only projected data (own hand,
 * public boards, core-computed canAttack/playable flags).
 */
export function legalActionsFromProjection(
  db: CardsDatabase, proj: CardsProjection, playerId: string,
): CardsAction[] {
  const actions: CardsAction[] = [];
  if (proj.finished) return actions;
  const me = proj.players.find((p) => p.playerId === playerId);
  const opp = proj.players.find((p) => p.playerId !== playerId);
  if (!me || !opp || me.hand === null) return actions;
  if (proj.phase === 'mulligan') {
    // Mulligan heuristic: replace expensive cards (cost >= 4).
    const replace = me.hand.filter((c) => c.cost >= 4).map((c) => c.instanceId);
    actions.push({ kind: 'mulligan', playerId, instanceIds: replace });
    return actions;
  }
  if (proj.activePlayer !== playerId) return actions;
  const allBoard: ProjectedMinion[] = [...me.board, ...opp.board];
  for (const card of me.hand) {
    if (!card.playable) continue;
    const def = cardDef(db, card.defId);
    if (!def) continue;
    const needsChosen = def.effects.some((e) => e.target === 'chosen');
    if (!needsChosen) {
      actions.push({ kind: 'play', playerId, instanceId: card.instanceId });
    } else {
      for (const t of allBoard) {
        const target: PlayTarget = { instanceId: t.instanceId };
        if (chosenTargetLegal(def, target)) actions.push({ kind: 'play', playerId, instanceId: card.instanceId, target });
      }
      for (const p of proj.players) {
        const target: PlayTarget = { heroId: p.playerId };
        if (chosenTargetLegal(def, target)) actions.push({ kind: 'play', playerId, instanceId: card.instanceId, target });
      }
    }
  }
  const taunts = opp.board.filter((m) => m.keywords.includes('taunt'));
  for (const m of me.board) {
    if (!m.canAttack) continue;
    const targets = taunts.length > 0 ? taunts : opp.board;
    for (const t of targets) {
      actions.push({ kind: 'attack', playerId, attackerInstanceId: m.instanceId, target: { instanceId: t.instanceId } });
    }
    if (taunts.length === 0) {
      actions.push({ kind: 'attack', playerId, attackerInstanceId: m.instanceId, target: { heroId: opp.playerId } });
    }
  }
  actions.push({ kind: 'endTurn', playerId });
  return actions;
}

function minionValue(m: ProjectedMinion): number {
  return m.attack * 1.2 + m.health + (m.keywords.includes('taunt') ? 1.5 : 0) + (m.keywords.includes('charge') ? 1 : 0);
}

function effectValue(db: CardsDatabase, proj: CardsProjection, me: ProjectedPlayer, opp: ProjectedPlayer, defId: string, target?: PlayTarget): number {
  const def = cardDef(db, defId);
  if (!def) return -Infinity;
  let v = 0;
  for (const e of def.effects) {
    switch (e.kind) {
      case 'damage': {
        const amt = e.amount ?? 0;
        if (e.target === 'chosen') {
          if (target?.heroId === opp.playerId) v += amt * (opp.heroHp <= amt ? 100 : 0.8);
          else if (target?.instanceId) {
            const t = [...me.board, ...opp.board].find((m) => m.instanceId === target.instanceId);
            if (t) v += t.health <= amt ? minionValue(t) + 2 : amt * 0.6;
          }
        } else if (e.target === 'allEnemyMinions' || e.target === 'allMinions') {
          const pool = e.target === 'allMinions' ? [...me.board, ...opp.board] : opp.board;
          for (const t of pool) {
            const sign = t === me.board.find((m) => m.instanceId === t.instanceId) ? -1 : 1;
            v += sign * (t.health <= amt ? minionValue(t) : amt * 0.5);
          }
        } else if (e.target === 'enemyHero') v += amt * (opp.heroHp <= amt ? 100 : 0.8);
        else if (e.target === 'randomEnemyMinion' || e.target === 'randomMinion') v += amt * 0.5;
        break;
      }
      case 'heal': v += Math.min(e.amount ?? 0, 20 - me.heroHp) * 0.4; break;
      case 'draw': v += (e.amount ?? 0) * 1.8; break;
      case 'buff': {
        const t = target?.instanceId ? me.board.find((m) => m.instanceId === target.instanceId) : undefined;
        v += ((e.atk ?? 0) * 1.2 + (e.hp ?? 0)) * (t ? 1 : 0.3);
        break;
      }
      case 'destroy': {
        const t = target?.instanceId ? opp.board.find((m) => m.instanceId === target.instanceId) : undefined;
        v += t ? minionValue(t) + 1 : 0;
        break;
      }
      case 'summon': {
        const tok = cardDef(db, e.tokenId ?? '');
        v += (e.amount ?? 0) * ((tok?.attack ?? 0) * 1.2 + (tok?.health ?? 0));
        break;
      }
      case 'gainScore': {
        const win = db.rules.winCondition;
        v += (e.amount ?? 0) * (win.kind === 'score' && me.score + (e.amount ?? 0) >= win.target ? 100 : 3);
        break;
      }
      case 'gainResource': v += (e.amount ?? 0) * 0.7; break;
    }
  }
  return v;
}

function scoreAction(db: CardsDatabase, proj: CardsProjection, me: ProjectedPlayer, opp: ProjectedPlayer, a: CardsAction): number {
  if (a.kind === 'endTurn') return 0;
  if (a.kind === 'mulligan') return 0;
  if (a.kind === 'concede') return -Infinity;
  if (a.kind === 'play') {
    const card = me.hand!.find((c) => c.instanceId === a.instanceId);
    if (!card) return -Infinity;
    const def = cardDef(db, card.defId)!;
    let v = effectValue(db, proj, me, opp, card.defId, a.target);
    if (def.kind === 'minion') v += (def.attack ?? 0) * 1.2 + (def.health ?? 0)
      + ((def.keywords ?? []).includes('taunt') ? 1.5 : 0)
      + ((def.keywords ?? []).includes('charge') ? 1 : 0);
    // Prefer spending resource efficiently (curve play).
    v += def.cost * 0.3;
    if (me.resource - def.cost === 0) v += 0.5;
    return v;
  }
  // attack
  const attacker = me.board.find((m) => m.instanceId === a.attackerInstanceId);
  if (!attacker) return -Infinity;
  if (a.target.heroId === opp.playerId) {
    return attacker.attack * (opp.heroHp <= attacker.attack ? 100 : 1.1);
  }
  const t = opp.board.find((m) => m.instanceId === a.target.instanceId);
  if (!t) return -Infinity;
  const kills = t.health <= attacker.attack;
  const dies = attacker.health <= t.attack;
  let v = kills ? minionValue(t) + 2 : attacker.attack * 0.7;
  if (dies) v -= minionValue(attacker) * 0.8;
  if (kills && !dies) v += 2;
  return v;
}

/**
 * Choose the AI's next action from its projection. Returns
 * endTurn when nothing scores above passing. The caller submits
 * the action through M0; the core remains the legality authority.
 */
export function chooseCardsAction(
  db: CardsDatabase, proj: CardsProjection, playerId: string,
): CardsAction {
  const me = proj.players.find((p) => p.playerId === playerId);
  const opp = proj.players.find((p) => p.playerId !== playerId);
  if (!me || !opp) return { kind: 'endTurn', playerId };
  const actions = legalActionsFromProjection(db, proj, playerId);
  if (actions.length === 0) return { kind: 'endTurn', playerId };
  let best: CardsAction = actions[actions.length - 1]!;
  let bestScore = -Infinity;
  for (const a of actions) {
    const s = scoreAction(db, proj, me, opp, a);
    if (s > bestScore) { bestScore = s; best = a; }
  }
  if (best.kind !== 'mulligan' && bestScore <= 0) return { kind: 'endTurn', playerId };
  return best;
}
