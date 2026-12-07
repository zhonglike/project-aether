# 19 · RPG (Stats, Items, Quests, Turn-Based Battle)

Aether makes complete data-driven RPGs: classes with derived stats,
item instances with auditable lifecycles, equipment, shops, quests,
NPC dialogues, deterministic turn-based battles, and save/load that
restores the whole RPG state exactly. Everything is scene data
changed only through M0 `rpg.*` commands; the runtime session is a
presentation layer over an in-process command executor, so play and
authoring share one authority.

## Core model (binding)

- **Definitions vs instances.** `RpgDatabase` (in
  `settings.rpg.database`) holds definitions: `classes`, `items`,
  `skills`, `enemies`, `quests`, `shops`, `dialogues` (all arrays
  of defs with unique `id`s), plus optional `initialInstances`
  materialized when the database is first set.
- **Item instances** live in one registry (`settings.rpg.instances`).
  Every instance has a globally unique `instanceId` and exactly one
  location: `inventory`, `equipment` (with slot), `storage`,
  `shop`, or `ground` (scene + drop id + position). Equip/unequip,
  trade, drop, pickup, and storage moves are ownership transfers of
  the same instance — never copies. Consumed/sold/merged/destroyed
  instances stay in the registry as terminal records with an audit
  entry (`terminal: {reason, ledgerSeq}`); they never silently
  disappear.
- **One settlement path.** Every economy mutation goes through the
  pure core operations behind `rpg.*` commands. Commands are
  idempotent by `commandId` (the WAL transaction id): resubmitting
  the same command settles once. Rejected commands leave the state
  hash unchanged.
- **Ledger.** `settings.rpg.ledger` records every economy/quest/
  battle settlement with a deterministic sequence number (capped at
  1000 entries; pruned count kept in `ledgerPruned`). Quest rewards
  settle under `qr-<seq>`, battle rewards under `bs-<seq>`.
- **Stats are derived, never stored.** `deriveStats` is the single
  pure formula, applied in this order:
  1. `class.base + class.growth * (level - 1)`
  2. equipment flat modifiers (`mods.flat`)
  3. equipment percent modifiers (`mods.pct`, floored)
  4. status-effect percent modifiers (floored)
  5. clamps: `maxHp/maxMp` to `[1, 99999]`, others to `[0, 9999]`

  Unequipping restores the exact prior derived stats; there is no
  stored "final stats" value to drift.

## Progression

- XP need for level 1→2 is `xpBase`; each later need is
  `floor(prev * (100 + xpGrowthPct) / 100)`. Level-up raises
  current HP/MP by the derived-max increase (not a full heal).
  XP at `maxLevel` is capped. Each level grants
  `skillPointsPerLevel` points; `rpg.learnSkill` spends
  `pointCost` and enforces `unlockLevel`/`prereqSkillId`.

## Items, equipment, shops

- Stackable items merge into existing stacks first, then create new
  instances; adds are atomic (capacity is planned before any
  mutation, so a failed add changes nothing). One stack uses one
  inventory slot.
- Equip requires the instance to be in the actor's inventory; an
  occupied slot swaps the old item back in the same operation.
  Unequip requires a free inventory slot. Equipment and economy
  commands are locked during an active battle.
- Shops: buy validates stock, gold, and capacity before mutating,
  then deducts gold, decrements finite stock, and creates/merges
  instances atomically. Sell price is
  `floor(price * sellRatePct / 100)`; equipped items must be
  unequipped first. `stock: null` means infinite.
- Ground drops: `rpg.dropItem` transfers (or splits then transfers)
  an instance to the ground; `rpg.pickupItem` merges it back and
  terminates the ground instance as `merged`. Picking up the same
  drop twice is rejected — the second attempt finds a terminal
  instance.

## Quests

Status machine: `notAccepted → active → readyToTurnIn → turnedIn`
(terminal). Objectives: `kill`, `collect`, `talk`, `reach`.
`collect` progress is derived from owned counts (inventory +
storage + equipment); the others advance only via progress events
and never decrease. Turn-in refreshes collect progress, optionally
consumes collect items (`consumeOnTurnIn`, inventory first, then
storage, never equipped copies), prevalidates reward capacity
(including slots freed by consumption), then settles XP, gold,
items, consumption, status, and the reward transaction id in one
operation. A second turn-in is rejected
(`RPG_QUEST_ALREADY_TURNED_IN`) — rewards are granted exactly once.
`prereqQuestId` must be `turnedIn` before accepting.

## Battle (turn-based, deterministic)

- RNG is mulberry32; the RNG state is stored in the `RpgBattle`
  component, so a saved battle resumes with the exact same random
  sequence. Same seed + same actions ⇒ same outcome, always.
- Turn order: speed descending; party before enemies on ties; then
  combatant id. Party combatants snapshot derived stats at battle
  start (equipment is locked mid-battle, so snapshots cannot go
  stale).
- Damage: variance roll −10..10%, crit chance `5 + floor(luk/10)`
  percent (crit ×1.5), `floor(stat * power / 100)`, minus
  `floor(def / 2)`, minimum 1; defending halves damage (minimum 1).
  Status effects (poison/regen/buff/debuff) tick at round end.
- Flee chance: `clamp(50 + floor((avgPartySpd − avgEnemySpd) * 2),
  10, 95)`; encounters with `fleeAllowed: false` reject fleeing.
- **Settlement is separate and idempotent.** A battle ends in
  exactly one terminal phase (`victory` / `defeat` / `fled`);
  `rpg.battleSettle` then grants XP/gold/drops and kill-quest
  progress atomically (drops that do not fit become ground drops —
  never lost), or applies the defeat penalty
  (`defeatGoldLossPct`, HP/MP restored to half). Settling twice is
  rejected. Crashing between victory and settlement is safe: the
  unsettled terminal battle survives save/load and settles exactly
  once afterwards.
- **Save points:** every persisted battle state is a turn-atomic
  logic boundary (after each action's full resolution). Saves store
  logic state + RNG state, never animation state; presentation may
  replay after load but completed settlements never re-execute.

## Dialogues and NPCs

Dialogues are data: nodes with `speaker`/`text`, optional `next`,
and `choices` with `condition` and `effects`. Conditions:
`questStatus`, `hasItem`, `flag`, `levelAtLeast`, `goldAtLeast`.
Effects map one-to-one onto `rpg.*` commands (`acceptQuest`,
`turnInQuest`, `questProgress`, `giveItem`, `takeItem`,
`giveGold`, `setFlag`, `openShop`, `rest`, `startBattle`). The
dialogue runner only proposes; effects execute as commands, and a
choice whose condition is unmet cannot be forced by a crafted
index. NPC/enemy AI likewise only proposes intents (patrol, chase,
interact; battle policies `aggressive`/`cautious`/`support`) — it
never writes inventory, currency, quest rewards, or battle results
directly.

## Authoring

- `rpg.setDatabase` validates the whole database (references,
  ranges, duplicate ids) and refuses a database that would orphan
  existing instances, actor classes/skills/quests, or enemy
  entities. `rpg.setActor` seeds/reseeds an actor (reseeding
  terminates the actor's old instances with an audit reason).
- Components: `RpgActor` (progression), `RpgNpc`
  (`displayName`, `dialogueId`, `shopId`, `innCost`), `RpgEnemy`
  (`enemyDefId`, `groupId`, `behavior`, `senseRange`, `speed`,
  `patrolPoints`, `respawn`, `fleeAllowed`), `RpgBattle` (runtime
  battle state on the party leader).
- Scene settings: `settings.rpg.enabled`, `settings.rpgDropSprite`
  (sprite template for ground drops), `settings.autoBot: 'rpg'`
  (deterministic demo bot in the player).
- The editor RPG panel edits the database, actors (with a
  derived-stat preview), and NPC/enemy components — all through M0.
- RPG scenes reuse the 2D pipeline (tilemap exploration, G3 frame
  animation state machines); there is no second animation or save
  system.

## Saves

`GameRuntime.save()` embeds an RPG save slice (format 1): leader
actor, battle (if any), the full instance registry, shop stock,
ledger, defeat memory, and player position, sealed with a SHA-256
integrity hash over the canonical payload. `loadSave` verifies the
hash and deep-validates references; a tampered or dangling save is
refused by name, never partially applied. Scene switches carry the
same slice (`exportCarry`/`applyCarry`); an incompatible carry or
an in-progress battle refuses the switch and the old scene stays
playable. M18 snapshots and M28 backups restore RPG state exactly
(verified by hash + registry comparison in the G1 E2E).

## Limits (honest)

- Single party leader drives battles (party combatants are
  supported by the core, but the session authors one leader).
- No real-time combat, no grid tactics, no crafting, no party
  formation UI.
- Battle presentation is log + cards; damage numbers come from the
  authoritative simulation, animation never decides outcomes.
- GPU/real-device performance is NOT VERIFIED (SwiftShader only);
  see `docs/G1_REPORT.md` for the full verification record and
  `docs/evidence/g1/` for baselines.

## Commands (25)

`rpg.setDatabase`, `rpg.setActor`, `rpg.gainXp`, `rpg.giveGold`,
`rpg.addItem`, `rpg.removeItem`, `rpg.useItem`, `rpg.equip`,
`rpg.unequip`, `rpg.splitItem`, `rpg.dropItem`, `rpg.pickupItem`,
`rpg.storeItem`, `rpg.retrieveItem`, `rpg.buy`, `rpg.sell`,
`rpg.learnSkill`, `rpg.questAccept`, `rpg.questProgress`,
`rpg.questTurnIn`, `rpg.setFlag`, `rpg.rest`, `rpg.battleStart`,
`rpg.battleAction`, `rpg.battleSettle`. Parameters and error codes
are in `capability-manifest.json`; named rejections look like
`RPG_INSUFFICIENT_GOLD`, `RPG_QUEST_ALREADY_TURNED_IN`,
`RPG_EQUIP_DURING_BATTLE`.
