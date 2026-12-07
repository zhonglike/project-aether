# 20 · Card & Board Games (Decks, Zones, Deterministic Matches)

Aether makes complete data-driven card games: card definitions and
decks as scene data, a deterministic match runtime with hidden
information handled correctly (opponent hands and deck order never
leak into a player's view), an AI opponent that plays by the same
rules through the same command path, and save/load + replay that
reproduce a match exactly. Everything is scene data changed only
through M0 `cards.*` commands; the runtime session is a
presentation layer over an in-process command executor, so play
and authoring share one authority.

## Core model (binding)

- **Definitions vs instances.** `CardsDatabase` (in
  `settings.cards.database`) holds definitions: `cards` (each with
  a unique `id`, `kind` `minion|spell`, `cost`, minion
  `attack`/`health`, optional `keywords` `taunt|charge`, `token`
  for summon-only defs, data-driven `effects`, display `text`,
  procedural `artSeed`), `decks` (card id + count lists), and
  `rules`. A match materializes one **instance** per physical
  card with a globally unique `instanceId` (`c<matchSeq>-<n>`,
  summons `c<matchSeq>-t<playSeq>-<step>`). Instance ids are never
  reused.
- **One zone authority.** Every instance lives in exactly one zone
  — `deck`, `hand`, `board`, `discard`, `exile` — recorded in the
  instance registry, with per-player order arrays that must agree
  with the registry (validated on every scene load). All zone
  changes (draw, play, destroy, burn, summon) go through one
  transfer path. Destroyed non-token minions go to `discard`;
  destroyed tokens cease to exist (`exile`, audit record kept);
  spells go to `discard` after resolving. There is no copy or
  transform effect in this version — summoning creates a new
  instance id.
- **Turn structure.** Optional mulligan phase (each player replaces
  any subset once; replacements shuffle back), then alternating
  main phases. The match's first turn has no draw; later turns
  draw `drawPerTurn` (hand-full draws burn to discard). Resource
  max grows by `resourceGainPerTurn` on a player's turns after
  their first and refills at turn start; `gainResource` may exceed
  the max within a turn. Empty-deck draws escalate fatigue damage.
  `maxTurns` ends the match by health/score tiebreak (tie = draw).
  Win conditions: `heroHealth` (reduce the enemy hero to 0) or
  `score` (first to the target). Both heroes at ≤0 in one
  settlement is a draw.
- **Combat.** Simultaneous damage; `taunt` minions must be attacked
  first; `charge` ignores summoning sickness; attackers exhaust
  after attacking.
- **Effect settlement (explicit model).** Effects are data:
  `damage|heal|draw|buff|summon|destroy|gainScore|gainResource`
  with targets `none|chosen|enemyHero|ownHero|selfMinion|
  allEnemyMinions|allOwnMinions|allMinions|randomEnemyMinion|
  randomMinion`. A play resolves its effects immediately in
  definition order; deaths are processed after each effect.
  **There are no triggered abilities, response windows, chains, or
  nested triggers in this version** — that boundary is deliberate.
  Settlement runs on a clone with a hard budget of 32 target
  applications (deaths and summons count); databases cap effects
  per card at 8. A budget overflow or illegal target rejects the
  whole play with a named error and leaves authoritative state
  byte-identical — no partial settlement ever commits. Summoned
  tokens do not resolve play effects.
- **Determinism.** The match owns a mulberry32 RNG whose state
  lives inside the match state, so snapshots, WAL recovery, and
  saves restore the exact future sequence. Shuffles happen only
  inside `cards.startMatch` and `cards.mulligan`, each bumping
  `shuffleSeq` (the shuffle transaction id); duplicate commands
  are deduped by `commandId` and never reshuffle. Same seed +
  same action list → identical final `matchHash`
  (`replayMatch`); divergence is a hard failure. The default seed
  is derived from scene id + match sequence; an explicit `seed`
  param is a test/authoring affordance. Competitive seed
  generation (server entropy / commit-reveal) belongs to the
  anti-cheat module and is **not** part of this runtime's verified
  scope.
- **Settlement records.** Every match event that settles (start,
  mulligan, play, attack, turn, concede) is recorded with a
  deterministic sequence number (200 kept; pruned count in
  `settlementsPruned`). The public match log (also capped at 200)
  records public events only: played card names are public, draws
  and burns are counts/generic text, never card identities.

## Commands (M0)

All match operations are commands with capability `scene.edit`,
idempotent by `commandId`; rejected commands leave the state hash
unchanged and name the reason (named cards error codes).

| Command | Params | Notes |
| --- | --- | --- |
| `cards.setDatabase` | `database` | Validates the whole database + seat decks. Rejected during an active match; clears any finished match. |
| `cards.startMatch` | `seed?` | Seats come from `CardsSeat` components, sorted by `playerId` (turn order). Rejected with `CARDS_MATCH_ACTIVE` while a match runs. |
| `cards.mulligan` | `playerId`, `instanceIds` | Once per player; second attempt → `CARDS_MULLIGAN_DONE`. |
| `cards.playCard` | `playerId`, `instanceId`, `targetInstanceId?`, `targetHeroId?` | Validates turn, ownership, zone, cost, board space, target legality, then settles effects atomically. |
| `cards.attack` | `playerId`, `attackerInstanceId`, `targetInstanceId?` / `targetHeroId?` | Taunt, exhaustion, and summoning sickness enforced. |
| `cards.endTurn` | `playerId` | Draw/resource/fatigue processing for the next player. |
| `cards.concede` | `playerId` | Ends the match; opponent wins. |

Seats are authored as entities with a `CardsSeat` component
(`playerId`, `deckId`, `isAi`, `displayName`) via `component.set`.
Exactly 2 seats are supported in this version.

## Visibility projections (hidden information)

Authoritative state (`settings.cards.match`) is authority-side
only. Every consumer reads a **projection** (`projectForViewer`)
for its declared role:

- **player** — own hand in full; opponent hand as a count only;
  decks as counts only; board and discard public; exile count
  only; no seed/RNG.
- **spectator** — like a player with no hand at all.
- **admin** — additionally carries seed/RNG for audit. Admin
  projections are for local tooling only, never for network
  clients.

Projections are the only input the AI receives (see below), the
only thing the player UI renders, and the unit of the leak tests:
opponent hand instance ids, deck contents/order, and
seed-derivable metadata must never appear in a player or spectator
projection, in the public match log, or in error messages. If you
build a networked mode on top, send projections, never raw match
state.

## AI opponent

`chooseCardsAction(db, projection, playerId)` (in `@aether/cards`)
returns one intended action from the AI seat's own projection
plus the public database. It enumerates legal actions from the
projection (`legalActionsFromProjection` — verified equal to the
core enumeration) and scores them deterministically (lethal,
favorable trades, curve plays, removal, face damage). The runtime
submits the action through the same `cards.*` command path as
human actions; the core re-validates everything, and a rejected
AI action falls back to a deterministic end-turn so a match can
never wedge. The AI's information access is structurally limited
to its projection: swapping the opponent's hidden hand (same
count) cannot change its decision (tested).

## Runtime & saves

A scene with `settings.cards.enabled` + a database runs a
`CardsSession` in `GameRuntime` (`runtime.cards`,
`runtime.cardsState()`, `runtime.cardsPump()`). The session
auto-starts a match when the scene carries none, paces AI actions
(one per 0.5s), and exposes human intents (`playCard`, `attack`,
`endTurn`, `mulligan`, `concede`, `startMatch`). The player UI
renders the human seat's projection view (`buildCardsView`).

Saves carry a `CardsSaveSlice` (integrity-hashed match snapshot:
zones, hidden hands/decks, RNG state, settlement records).
Loading validates the slice against the scene database and
installs it all-or-nothing: a corrupt slice is refused with live
state untouched, and a restored match continues with the exact
next draws of the uninterrupted match. M18 snapshots and M28
backups restore match state, RNG, and per-player projections
exactly, without re-executing completed settlements.

## Authoring

The editor's Cards panel edits cards, decks, and rules as a draft
and saves through `cards.setDatabase`; seats are assigned via
`component.set`; the match preview starts matches and submits
legal actions through M0 while showing per-seat/spectator
projections. Editor authoring capability and player runtime
capability are registered separately: authoring proves data
validity, runtime proves playability.

## Samples

- **Ember Duel** (`samples/g4-cards/play`) — hero-health duel:
  taunt/charge minions, targeted/AoE/random damage, heal, draw,
  buff, summon+token, resource surge, destroy. Player vs AI.
- **Gem Collector** (`samples/g4-cards/reuse`) — score-race reuse
  dataset: different resource model (start 3, +2/turn, max 6),
  no mulligan, zero shared card/deck ids with Ember Duel. Same
  runtime, no code changes.
- Card art is original procedural PNGs generated from `artSeed`
  (`tools/generate-g4-assets.mts`, SHA-256 manifest alongside the
  assets in `samples/g4-cards/assets/`).

## Verified scope & boundaries

- Single-player rules runtime: **verified** by unit tests, the
  CARD-01…16 headless E2E (projections, shuffle reproducibility,
  crash-window exactly-once settlement, zone uniqueness, effect
  budget, AI isolation, RNG restore, dual-dataset replay), and
  browser playthroughs of both datasets.
- Local AI matches respect player-view/AI-permission isolation
  (projection-only AI input).
- **Networked competitive play is NOT VERIFIED.** It requires the
  anti-cheat module (server authority + detection) and dedicated
  attack tests. "The server checks play legality" is not complete
  anti-cheat: this runtime provides the visibility-correct
  projection interface and deterministic settlement that a
  competitive server would build on, and registers competitive
  maturity separately.
- Out of scope in this version: triggered abilities / response
  windows / chains, copy & transform effects, more than 2
  players, deck-building UI in the player (authoring is
  editor-side), GPU performance (SwiftShader evidence only).
