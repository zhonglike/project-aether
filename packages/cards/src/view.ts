// G4 cards view models: pure projection -> UI-ready structures.
// The player UI renders exclusively from these views (built from
// the human seat's projection), so the UI structurally cannot
// display hidden information.
import {
  cardDef, chosenTargetLegal,
  type CardsDatabase, type CardsProjection, type ProjectedHandCard,
  type ProjectedMinion, type ProjectedPlayer,
} from '@aether/engine-core';

export interface CardsHandView extends ProjectedHandCard {
  needsTarget: boolean;
  /** Legal chosen targets when needsTarget (instance ids + hero ids). */
  targetInstanceIds: string[];
  targetHeroIds: string[];
}

export interface CardsPlayerView {
  playerId: string;
  heroHp: number;
  maxHeroHp: number;
  resource: number;
  resourceMax: number;
  score: number;
  deckCount: number;
  handCount: number;
  board: ProjectedMinion[];
  discardCount: number;
  isActive: boolean;
}

export interface CardsMatchView {
  finished: boolean;
  winner: string | null;
  phase: CardsProjection['phase'];
  turnNumber: number;
  activePlayer: string;
  /** The viewing (human) seat. */
  self: CardsPlayerView;
  opponent: CardsPlayerView;
  hand: CardsHandView[];
  /** Own minions that may attack now, with their legal targets. */
  attackers: { instanceId: string; targetInstanceIds: string[]; canAttackHero: boolean }[];
  log: string[];
  winLabel: string;
}

function playerView(db: CardsDatabase, proj: CardsProjection, p: ProjectedPlayer): CardsPlayerView {
  return {
    playerId: p.playerId,
    heroHp: p.heroHp,
    maxHeroHp: db.rules.startingHealth,
    resource: p.resource,
    resourceMax: p.resourceMax,
    score: p.score,
    deckCount: p.deckCount,
    handCount: p.handCount,
    board: p.board,
    discardCount: p.discard.length,
    isActive: proj.activePlayer === p.playerId,
  };
}

export function buildCardsView(db: CardsDatabase, proj: CardsProjection, selfId: string): CardsMatchView {
  const self = proj.players.find((p) => p.playerId === selfId) ?? proj.players[0]!;
  const opp = proj.players.find((p) => p.playerId !== self.playerId) ?? proj.players[1]!;
  const allBoard = [...self.board, ...opp.board];
  const hand: CardsHandView[] = (self.hand ?? []).map((card) => {
    const def = cardDef(db, card.defId);
    const needsTarget = !!def?.effects.some((e) => e.target === 'chosen');
    const targetInstanceIds: string[] = [];
    const targetHeroIds: string[] = [];
    if (needsTarget && def) {
      for (const t of allBoard) {
        if (chosenTargetLegal(def, { instanceId: t.instanceId })) targetInstanceIds.push(t.instanceId);
      }
      for (const p of proj.players) {
        if (chosenTargetLegal(def, { heroId: p.playerId })) targetHeroIds.push(p.playerId);
      }
    }
    return { ...card, needsTarget, targetInstanceIds, targetHeroIds };
  });
  const taunts = opp.board.filter((m) => m.keywords.includes('taunt'));
  const attackers = self.board.filter((m) => m.canAttack).map((m) => ({
    instanceId: m.instanceId,
    targetInstanceIds: (taunts.length > 0 ? taunts : opp.board).map((t) => t.instanceId),
    canAttackHero: taunts.length === 0,
  }));
  const win = db.rules.winCondition;
  const winLabel = win.kind === 'score' ? `first to ${win.target} score` : 'reduce the enemy hero to 0';
  return {
    finished: proj.finished, winner: proj.winner, phase: proj.phase,
    turnNumber: proj.turnNumber, activePlayer: proj.activePlayer,
    self: playerView(db, proj, self),
    opponent: playerView(db, proj, opp),
    hand, attackers, log: [...proj.log], winLabel,
  };
}
