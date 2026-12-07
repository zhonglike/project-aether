// G1 dialogue runner. The runner is a pure state machine over a
// dialogue definition: it evaluates choice conditions against a
// read-only context and returns effect *intents*. It never mutates
// authoritative state — the runtime session dispatches every effect
// as an rpg.* M0 command, so NPC/dialogue logic cannot bypass the
// authority path (bridge #34 requirement 6 / RPG-11). The data
// model (nodes/choices/conditions/effects) is the engine-core
// RPG dialogue model, shared vocabulary with the VN module.
import type {
  DialogueCondition, DialogueEffect, RpgActorData, RpgDialogueDef,
  RpgDialogueNode, RpgWorldState,
} from '@aether/engine-core';
import { ownedCount, questDef } from '@aether/engine-core';

export interface DialogueContext {
  actor: RpgActorData;
  world: RpgWorldState;
  actorId: string;
}

export interface DialogueView {
  dialogueId: string;
  nodeId: string;
  speaker: string;
  text: string;
  /** Choices whose conditions currently hold, in authored order. */
  choices: { text: string; index: number }[];
  /** True when the node has no next and no choices: dialogue ends. */
  ended: boolean;
}

export function evalDialogueCondition(cond: DialogueCondition | undefined, ctx: DialogueContext): boolean {
  if (!cond) return true;
  const { actor, world, actorId } = ctx;
  switch (cond.kind) {
    case 'questStatus': {
      const q = actor.quests[cond.questId];
      return (q?.status ?? 'notAccepted') === cond.status;
    }
    case 'flag':
      return (actor.flags[cond.flag] ?? false) === cond.value;
    case 'hasItem':
      return ownedCount(world, actorId, cond.itemId) >= cond.count;
    case 'goldAtLeast':
      return actor.gold >= cond.gold;
    case 'levelAtLeast':
      return actor.level >= cond.level;
    default:
      return false;
  }
}

export class DialogueRunner {
  private def: RpgDialogueDef;
  private nodeId: string;
  private endedFlag = false;

  constructor(def: RpgDialogueDef) {
    this.def = def;
    this.nodeId = def.startNode;
  }

  private node(): RpgDialogueNode {
    const n = this.def.nodes.find((x) => x.id === this.nodeId);
    if (!n) throw new Error(`dialogue '${this.def.id}': node '${this.nodeId}' missing (definition was validated; this is a bug)`);
    return n;
  }

  view(ctx: DialogueContext): DialogueView {
    const n = this.node();
    const choices = (n.choices ?? [])
      .map((c, index) => ({ c, index }))
      .filter(({ c }) => evalDialogueCondition(c.condition, ctx))
      .map(({ c, index }) => ({ text: c.text, index }));
    const ended = this.endedFlag || (!n.next && (n.choices ?? []).length === 0);
    return { dialogueId: this.def.id, nodeId: n.id, speaker: n.speaker, text: n.text, choices, ended };
  }

  /**
   * Choose a visible choice by its authored index. Returns the
   * effect intents to dispatch (in order) and moves the runner.
   * Throws on an invisible/unknown choice — callers must not be
   * able to trigger a gated effect by crafting indices.
   */
  choose(index: number, ctx: DialogueContext): { effects: DialogueEffect[]; view: DialogueView } {
    const n = this.node();
    const choice = (n.choices ?? [])[index];
    if (!choice) throw new Error(`dialogue '${this.def.id}': no choice ${index} at node '${n.id}'`);
    if (!evalDialogueCondition(choice.condition, ctx)) {
      throw new Error(`dialogue '${this.def.id}': choice ${index} at node '${n.id}' is gated by an unmet condition`);
    }
    this.nodeId = choice.next;
    return { effects: [...(choice.effects ?? [])], view: this.view(ctx) };
  }

  /** Advance a linear node (no choices). Returns entry effects. */
  advance(ctx: DialogueContext): { effects: DialogueEffect[]; view: DialogueView } {
    const n = this.node();
    if ((n.choices ?? []).length > 0) throw new Error(`dialogue '${this.def.id}': node '${n.id}' requires a choice`);
    if (!n.next) {
      this.endedFlag = true;
      return { effects: [], view: this.view(ctx) };
    }
    this.nodeId = n.next;
    const next = this.node();
    return { effects: [...(next.effects ?? [])], view: this.view(ctx) };
  }

  /** Effects attached to entering the start node. */
  startEffects(): DialogueEffect[] {
    return [...(this.node().effects ?? [])];
  }

  get ended(): boolean {
    return this.endedFlag;
  }

  get dialogueId(): string {
    return this.def.id;
  }
}

/**
 * Map a dialogue effect intent to the rpg.* M0 command that applies
 * it. Returns null for intents with no command (openShop is a UI
 * intent the session handles locally). This is the ONLY bridge from
 * dialogue to authoritative state.
 */
export function effectToCommand(
  effect: DialogueEffect,
  actorId: string,
): { type: string; params: Record<string, unknown> } | null {
  switch (effect.kind) {
    case 'acceptQuest':
      return { type: 'rpg.questAccept', params: { entityId: actorId, questId: effect.questId } };
    case 'turnInQuest':
      return { type: 'rpg.questTurnIn', params: { entityId: actorId, questId: effect.questId } };
    case 'questProgress':
      return { type: 'rpg.questProgress', params: { entityId: actorId, kind: effect.progressKind, targetId: effect.targetId, amount: effect.amount } };
    case 'giveItem':
      return { type: 'rpg.addItem', params: { entityId: actorId, itemId: effect.itemId, count: effect.count, origin: 'dialogue' } };
    case 'takeItem':
      return { type: 'rpg.removeItem', params: { entityId: actorId, itemId: effect.itemId, count: effect.count } };
    case 'giveGold':
      return { type: 'rpg.giveGold', params: { entityId: actorId, amount: effect.amount, detail: 'dialogue' } };
    case 'setFlag':
      return { type: 'rpg.setFlag', params: { entityId: actorId, flag: effect.flag, value: effect.value } };
    case 'rest':
      return { type: 'rpg.rest', params: { entityId: actorId, cost: effect.cost } };
    case 'startBattle':
      return {
        type: 'rpg.battleStart',
        params: {
          entityId: actorId, enemyDefIds: effect.enemyDefIds,
          encounterId: effect.encounterId, fleeAllowed: effect.fleeAllowed ?? true,
        },
      };
    case 'openShop':
      return null;
    default:
      return null;
  }
}

/** Quest title helper for dialogue UIs (definition lookup only). */
export function questTitle(ctx: DialogueContext, questId: string): string {
  return questDef(ctx.world.database!, questId)?.title ?? questId;
}
