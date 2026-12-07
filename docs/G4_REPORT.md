# G4 Report — Card & Board Runtime (2.3.0 module 4)

Branch `g4-card-board` on baseline `37a5972` (G1 bridge #35 archive,
pushed to `main` 2026-12-07). Commits: `302b108` (U1+U2 cards core +
effect settlement + M0 commands + projections + replay), `6a946f3`
(U3 @aether/cards + runtime session), `2c53002` (U4+U5 samples,
player UI, editor panel, E2E), U6 (this report, guide chapter 20,
manifest, state files). Not pushed, not released; submitted for
bridge #37 acceptance. Bridge #36's six supplementary requirements
and special tests CARD-01…16 are addressed clause by clause below.
Bridge #29 G4 clauses and #35's G4 requirements (server-side
visibility trimming designed correctly now, competitive maturity
registered separately, editor authoring vs player runtime capability
registered separately) are covered in the same sections.

## Capability claim (maturity registered separately, per #36)

**VERIFIED (software path, local evidence) — single-player rules
runtime:** a data-driven card/board core — card definitions vs match
instances with globally unique ids, one zone authority
(deck/hand/board/discard/exile), turn structure with mulligan,
resource growth, fatigue and hand-limit burns, two win conditions
(hero health, score race), simultaneous-damage combat with
taunt/charge/summoning sickness, a data-driven effect system with an
explicit settlement model and a hard step budget, seeded shuffles
and RNG that survive snapshots/WAL/saves exactly, replay
reproducibility, and visibility projections that keep hidden
information out of every consumer view — integrated through M0
(7 `cards.*` commands), persisted through M18 snapshots and M28
backups, played in the exported player, and authored in the editor
through M0 only.

**VERIFIED (local AI matches):** the AI opponent plays complete
matches through the same legal-action interface as the human,
deciding from its own seat's projection only. Its information
access is structurally isolated from the player view and from
authoritative state (CARD-12); illegal AI actions are rejected by
the core with state unchanged (CARD-11), and across all E2E/browser
matches the AI never needed its deterministic end-turn fallback
(session error list empty).

**NOT VERIFIED — networked competitive play.** Competitive maturity
requires G13-Core + G13-Detection + specialized attack tests, none
of which exist yet. This module delivers the prerequisites G13 will
build on — server-side visibility trimming by projection,
authoritative RNG held by the simulating authority, deterministic
settlement, exactly-once command semantics — and registers
competitive capability as NOT VERIFIED in the capability manifest,
the guide (chapter 20), and this report. "The server checks play
legality" is **not** complete anti-cheat and is not claimed as such:
legality checks stop illegal moves, not information leakage through
timing, collusion, client modification, or seed prediction in a
networked setting. No competitive VERIFIED claim appears anywhere
in this module's artifacts (CARD-16).

**NOT VERIFIED:** GPU/real-device performance (all rendering
evidence is SwiftShader software WebGL2 in headless Chrome on a
1.5-core VM); Windows/Android real-device runs of the exported
player.

**Out of scope (not claimed):** triggered abilities, response
windows, chains/nesting (the settlement model is immediate and
explicit — see below); copy and transform effects; more than 2
players; networked multiplayer matches (M34 LAN regression passes,
but card matches are single-player session state by design);
commit-reveal seed protocols (G13 scope).

## What was built

### engine-core cards core (`packages/engine-core/src/cards.ts`, zero DOM/Three)

- **Definitions vs instances.** `CardsDatabase` in
  `settings.cards.database`: `cards` (id, kind minion|spell, cost,
  attack/health, keywords taunt|charge, token flag, effects, text,
  artSeed), `decks` (cardId+count), `rules` (startingHealth/Hand,
  maxHand, resourceStart/GainPerTurn/Max, drawPerTurn, maxBoard,
  fatigueDamage, winCondition heroHealth|score{target}, mulligan,
  maxTurns). Validation is total: unknown defs, duplicate ids,
  effect shapes (≤8 per card, amounts 1..30), summon targets must be
  token minions, decks 5..60 cards with per-card count 1..10 and no
  token cards, rules ranges.
- **Instance registry = single zone authority.** Instances
  `c<matchSeq>-<n>` (summons `c<matchSeq>-t<playSeq>-<step>`) carry
  zone + owner + damage/mods/exhaustion; per-player order arrays
  (deck/hand/board/discard/exile) must agree with the registry —
  `validateCardsMatch`/`validateCardsWorld` run on every scene
  load/restore and on `scene.setSetting` wholesale replacement, so
  crafted duplicate-zone state is refused at the boundary
  (CARD-09). All zone changes go through `moveInstance`.
- **Lifecycle semantics.** Destroyed non-token minions → discard
  (status destroyed); destroyed tokens cease to exist → exile
  (audit record retained); spells → discard after resolving; burns
  (hand-full draws) → discard with a generic public log line;
  summons create new ids, never reuse. Copy/transform do not exist
  as effects — there is no silent duplication path.
- **Turn flow.** Mulligan phase (each player replaces any subset
  once; replacements shuffle back, `shuffleSeq` bumps) → main
  phases. First turn of the match has no draw; resource max grows
  on a player's turns after their first and refills at turn start;
  `gainResource` may exceed max within a turn; fatigue escalates
  (`fatigueDamage × fatigueCount`); `maxTurns` tiebreak by
  health/score, tie = draw; both heroes ≤0 in one settlement =
  draw.
- **Combat.** Simultaneous damage; taunt must be attacked first
  (`CARDS_TAUNT_BLOCKS`); charge ignores summoning sickness
  (`CARDS_SUMMONING_SICKNESS` reported before exhaustion);
  attacker exhausted after attacking.
- **Effect settlement (bridge #36 req 3, explicit).** Effects
  `damage|heal|draw|buff|summon|destroy|gainScore|gainResource` ×
  targets `none|chosen|enemyHero|ownHero|selfMinion|
  allEnemyMinions|allOwnMinions|allMinions|randomEnemyMinion|
  randomMinion`. Execution order: definition order, immediate;
  deaths processed after each effect. **Triggers, response
  windows, chains and nesting are not supported** — no effect can
  trigger another card's effect; summons do not resolve play
  effects. Budget: `MAX_EFFECT_STEPS = 32` target applications per
  settlement (deaths and summons count), `MAX_EFFECTS_PER_CARD = 8`
  at database validation. Settlement runs on a clone; budget
  overflow (`CARDS_EFFECT_BUDGET`), illegal target
  (`CARDS_ILLEGAL_TARGET`/`CARDS_TARGET_REQUIRED`) or invalid
  effect rejects the whole play and leaves authoritative state
  byte-identical; commit is a single `Object.assign` on full
  success. Same state + same input → identical final hash
  (replay-verified). Chosen-target legality is one shared function
  (`chosenTargetLegal`) used by both enumeration and validation, so
  legal-action lists never offer an action the core would reject.
- **Determinism & RNG (req 2).** Match-owned mulberry32; uint32
  `rngState` inside match state, so snapshots/WAL/saves restore
  the exact future sequence (CARD-13). Shuffles occur only inside
  `startMatch`/`mulligan`, each bumping `shuffleSeq` (unique
  shuffle transaction id); there is no standalone reshuffle op;
  duplicate `startMatch` while active → `CARDS_MATCH_ACTIVE`;
  same-`commandId` retries are deduped by the M0 WAL (CARD-05).
  The authoritative RNG lives only in the simulating authority
  (server or local session executor); clients submit intents, not
  seeds — the explicit `seed` param is a test/authoring affordance,
  and the default seed is derived (FNV-1a of scene id + match
  sequence). Production competitive seed generation
  (server entropy / commit-reveal) is explicitly G13 scope and is
  not claimed here. Player/spectator projections carry no
  seed/RNG or order-derivable metadata (CARD-02).
- **Projections (req 1).** `projectForViewer` with viewer kinds
  `player|spectator|admin`: own hand full; opponent hand count
  only; decks count only; board/discard public; exile count only;
  seed/RNG admin-only. `ProjectedMinion.canAttack` and
  `ProjectedHandCard.playable` are core-computed so
  projection-only consumers can enumerate actions without
  authoritative state. The match log records public events only
  (played card names are public; draws/mulligans/burns as
  counts/generic text) and is capped at 200 entries; settlement
  records are capped at 200 with `settlementsPruned` counting
  pruned entries (at-capacity behavior: oldest records pruned,
  count preserved — never silent loss of the count).
- **Replay.** `replayMatch(db, seats, seed, actions)` re-executes
  the action list and returns the final `matchHash`; divergence is
  a hard failure (CARD-15).

### M0 commands (7 `cards.*`)

`cards.setDatabase` (validates database + seat-deck coherence;
rejected during an active match; clears finished match),
`cards.startMatch` (seats from `CardsSeat` components sorted by
playerId — turn order), `cards.mulligan`, `cards.playCard`
(flat `targetInstanceId`/`targetHeroId` params), `cards.attack`,
`cards.endTurn`, `cards.concede`. All capability `scene.edit`,
determinism DETERMINISTIC, footprint = `settings.cards` + entity
collection read. Validate dry-runs the pure op on a clone; apply
re-runs on the draft; rejections name a `CARDS_*` code and leave
the state hash unchanged. `CardsSeat` component registered
(playerId/deckId/isAi/displayName). Raw scene state is
authority-side only; nothing in the command layer returns
projections to unprivileged actors — projections are computed by
the session/runtime for its declared viewer.

### `@aether/cards` (new package)

- **AI** (`ai.ts`): `chooseCardsAction(db, projection, playerId)`
  — input is a projection + public database only; the module never
  receives a match. `legalActionsFromProjection` mirrors core
  enumeration from projected data (tested set-equal to
  `legalActions`). Deterministic scoring: lethal first, favorable
  trades (kill without dying, trade up), curve plays, removal on
  the biggest threat, face damage, heal/draw/buff/summon value,
  score-race awareness; mulligan replaces cost ≥4. Ties break by
  enumeration order, never randomness.
- **View models** (`view.ts`): `buildCardsView` turns a projection
  into UI-ready structures (playable flags, per-card legal target
  sets, attackers with targets, hero panels, win label). The
  player UI renders only this view.
- **Save codec** (`save.ts`): `CardsSaveSlice {format:1, match,
  matchSeq, integrity}` — SHA-256 over canonical payload; decode
  checks format → integrity → `validateCardsMatch` against the
  scene database → matchSeq coherence; any defect is a named
  refusal with live state untouched.

### Runtime (`CardsSession` in `@aether/runtime`)

In-process M0 executor over a scene clone (grants
`{player:['scene.edit']}`), command queue + `pump()` in-flight
guard (the #33 A04 pattern). Human intents and AI actions go
through the identical `cards.*` path. AI driver: seats with
`isAi` act from their own projection, paced one action per 30
fixed steps; a core rejection (defense in depth — enumeration is
exact) records an explicit error and falls back to a deterministic
end-turn/mulligan-empty so a match cannot wedge. `state()` returns
the human-seat projection view + seat metadata + match hash +
errors; `projection(playerId)`/`spectatorProjection()` expose
declared views. Save/load: `exportSaveSlice`/`importSaveSlice`
(all-or-nothing install via `validateSceneData` on a rebuilt
executor; seat-coherence checked). `GameRuntime` wires the cards
branch (load/auto-start, fixed-step + AI pacing + event
translation, save slice in `SaveData.cards`, all-or-nothing
`loadSave`, static-backdrop render sync with a Camera2D entity).

### Player

`cards-ui.ts` DOM overlay rendered exclusively from
`CardsMatchView`: opponent panel + hand backs (count only),
opponent/own boards with procedural card art, own hand with
playable highlighting, click-to-select + legal-target highlighting
for chosen-target plays and attacks, mulligan mark-and-confirm,
public log, End Turn / Concede / New Match, winner banner,
rejection messages surfaced verbatim. `settings.autoBot='cards'`
drives the human seat with `chooseCardsAction` on the human
projection (demo/test bot; both-AI perf scenes are driven by the
session AI driver). HUD + `__aetherPlayerState().cards` debug
snapshot wired. i18n `cards.*` keys at parity in game en/zh-CN/de.

### Editor

`CardsPanel` (tab `cards`, label 卡牌/Cards): database draft
editing — cards (name/kind/cost/attack/health/keywords/token/text/
artSeed, effect list add/remove with kind/target/amount), decks
(per-card counts with live total), rules (all numeric params, win
condition incl. score target, mulligan toggle) — saved via
`cards.setDatabase` (core validation errors surface as toasts);
seat assignment for the selected entity via `component.set`
(playerId/deckId/isAi/displayName); match preview: start match,
per-seat/spectator projection viewer, legal-action buttons that
submit real `cards.*` commands. Editor authoring capability
(data validity through M0) and player runtime capability
(playability) are registered separately here and in the manifest
notes, per #35. Editor i18n `cards.*`/`panel.cards` at zh/en
parity (1546 keys each).

### Samples, reuse, perf

- **Ember Duel** (`samples/g4-cards/play`): 16 card defs (taunt,
  charge, summon+token, bolt/nova/heal/draw/buff/random zap/
  surge/destroy), two 30-card decks (aggro vs control),
  heroHealth rules (20 HP, resource 1→10, mulligan on). Authored
  through `cards.setDatabase` M0 validation.
- **Gem Collector** (`samples/g4-cards/reuse`): score race to 8,
  resource 3/+2/max 6, no mulligan, maxBoard 5, fatigue 2 — zero
  shared card/deck ids with Ember Duel; same runtime, no code
  changes (CARD-15).
- **Perf scene**: 60-card decks, 60 HP, both seats AI.
- **Art**: original procedural PNGs per card def from `artSeed`
  (29 files incl. table backdrop + 2 seat portraits), SHA-256
  manifest with license note in `samples/g4-cards/assets/`.
  No external assets; card art is sample-grade procedural art,
  honestly labeled.
- **Perf baselines** (SwiftShader, GPU NOT VERIFIED): core sim
  20 AI-vs-AI matches, 1271 actions in 239ms (**5312 actions/s**);
  browser perf scene frame avg **3.07ms**, p95 **11.1ms** (final evidence run; four runs measured 2.96/11.7, 5.09/64.5, 6.14/60.2, 3.07/11.1 — p95 tracks shared-VM load under SwiftShader), 7 draw
  calls. Balance observation: p2 (second player) won 18/20 sims —
  the second player's first-turn draw is a real advantage in the
  sample data; this is sample balance, not a rules defect, and is
  recorded here rather than silently tuned.

## Verification evidence

All runs 2026-12-07 in `~/workspace/aether-g4`,
`TMPDIR=~/workspace/aether-g4/.tmp`, Chrome
`~/workspace/voxel-jam-2026/chrome-linux64/chrome` with
`--enable-unsafe-swiftshader --use-angle=swiftshader`.

| Check | Command | Result |
| --- | --- | --- |
| engine-core suite (incl. `test/cards.test.ts` 22) | `pnpm test` in `packages/engine-core` | 315/315 PASS |
| @aether/cards suite (AI legality/isolation, save codec) | `pnpm test` in `packages/cards` | 6/6 PASS |
| runtime suite (incl. cards session 6) | `pnpm test` in `packages/runtime` | 79/79 PASS |
| G4 E2E (CARD-01…16, crash windows, M18/M28, replay, perf sim) | `tsx tests/e2e-g4-cards.mts` | ALL PASS (`docs/evidence/g4/e2e-g4-cards.json`) |
| G4 browser E2E (Ember + Gem playthroughs, perf, editor panel) | `tsx tests/e2e-g4-browser.mts` | PASS (`docs/evidence/g4/browser-summary.json`, screenshots `g4-01…04`) |
| Capability manifest | `tsx tools/generate-capability-manifest.mts` | 87 commands / 31 components, `cards` section with error codes |
| Guide verification | `tsx tools/verify-agent-guide.mts` | OK: 22 files, 87 commands, 64 nodes, 110 routes |
| Typechecks | engine-core, cards, runtime, player, editor | clean |
| VN regression | `pnpm test` in `packages/visual-novel`; `tests/e2e-vn-galgame.mts` | 42/42; E2E PASS |
| 3D (G3) regression | `tests/e2e-g3-animation.mts` | ALL PASS |
| G2 regression | `tests/e2e-g2-twod.mts` | ALL PASS |
| G1 regression | `tests/e2e-g1-rpg.mts` | ALL PASS |
| M34 regression | `pnpm test` in `packages/multiplayer`; `tests/e2e-m34-multiplayer.mts` | 28/28; PASS |

Browser playthrough outcomes: Ember Duel — match finished, winner
p2, mid-match board observed, banner shown, no session errors, 2D
renderer active (3 sprites). Gem Collector — match finished,
winner p1, same checks. Perf — avg 3.07ms / p95 11.1ms final run (four runs: 2.96/11.7, 5.09/64.5, 6.14/60.2, 3.07/11.1; p95 tracks shared-VM load).
Editor — database + seats authored via M0 API, CardsPanel renders
the database, panel edit committed via M0 (revision 5 → 6).

Key hashes (from `docs/evidence/g4/e2e-g4-cards.json`): M0
authoring state `9ee4977b…`; seed-2024 shuffle match hash
`71b63463…`; crash-window reference match hash `0867c1ba…` (4
settlements, final state `7d651a1d…`); M18 snapshot `f93c42cc…` →
continuation `bff09954…`; M28 backup `b1-90a08fb9` cut
`ff3cef75…`; Ember replay final `89844ba1…`; runtime playthroughs
Ember `12198024…` (p2), Gem `a73b4ec9…` (p1).

Evidence provenance: `docs/evidence/g4/e2e-g4-cards.json` is
written by `tests/e2e-g4-cards.mts` on each run (latest run
recorded). `perf-baseline.json`/`browser-summary.json` and
screenshots `g4-01-ember-{midmatch,finished}.png`,
`g4-02-gem-{midmatch,finished}.png`, `g4-03-perf.png`,
`g4-04-editor-cards-panel.png` come from the final passing browser
run; earlier failed runs are recorded in Failure records below.

## Bridge #36 requirements, item by item

1. **Hidden-information isolation at the data-source layer.**
   Authority state (`settings.cards.match`) vs client projections
   (`projectForViewer`) are separate types; the player UI, the AI,
   and the editor preview consume projections only. Opponent hand
   exposes count only (no ids/names/effects/order/refs); decks
   expose counts only (no contents/order/seed/RNG); public zones
   (board, discard) are public by rule. Side channels audited:
   match log (public events only — draws/burns never name cards),
   error messages (named codes + public identifiers only; the
   forged-play error names no hidden def), settlement records
   (public play details), serialized snapshots (authority-side
   artifacts; projections are the network unit), debug snapshot
   (`cardsState()` carries the human projection view, not raw
   match). Visibility permissions defined per role:
   player/spectator/admin (admin carries seed/RNG for local audit
   only). **AI isolation:** the AI's only input is its own seat's
   projection + public database — it cannot read authoritative
   state, structurally (the `@aether/cards` AI API takes a
   projection; CARD-12 proves decision invariance under hidden-hand
   swaps). Evidence: CARD-01/02/03/12/14.
2. **Shuffle/RNG anti-prediction.** Authoritative RNG lives only
   in the simulating authority's match state; clients submit
   intents, and the seed param is an authoring/test affordance, not
   a client competitive input. `rngState` is inside match state,
   hence inside snapshots/WAL/saves (CARD-13). Shuffles carry
   `shuffleSeq` transaction ids, occur only in startMatch/mulligan,
   and duplicate execution cannot reshuffle (commandId dedup +
   `CARDS_MATCH_ACTIVE`/`CARDS_MULLIGAN_DONE`, CARD-05). Fixed-seed
   reproducibility proven (CARD-04). Competitive seed generation
   (server entropy/commit-reveal) is explicitly G13 scope; the
   test/production distinction is registered in the guide and
   manifest. Projections leak nothing derivable into future card
   order (CARD-02).
3. **Explicit effect-settlement model.** Order = definition
   order, immediate; deaths after each effect. Triggers/response
   windows/chains/nesting: **not supported**, stated in guide +
   manifest + this report. Budgets: 32 settlement steps, 8 effects
   per card. Loop/repeat triggers cannot exist (no trigger system);
   over-budget settlements reject by name with state unpolluted
   (CARD-10, constructed through legal play: 8× heal-allMinions
   over 14 minions = 112 steps). Illegal targets/invalid effects
   reject by name. Determinism: replay hash equality (CARD-15).
   Failed settlement leaves no partial authoritative modification
   (clone-and-commit; CARD-08/10).
4. **Instance ownership & zone transfer.** Unique ids, never
   reused; one instance in exactly one zone (registry + order
   arrays cross-validated on load; crafted duplicates refused,
   CARD-09). Draw/play/discard/burn/summon/destroy all pass through
   `moveInstance`. Copying does not exist as an operation;
   summoning is the explicit creation path and mints new ids.
   Lifecycle: destroy→discard, token destroy→exile (ceases to
   exist, audit kept), spell→discard, burn→discard. Recovery never
   re-draws or re-triggers: restore installs validated state
   wholesale; settlement counts prove no re-execution (CARD-08/13).
5. **AI equal-rules interface.** AI submits intents via
   `legalActionsFromProjection` → `cards.*` commands; the core
   validates cost/target/zone/turn identically for AI and human
   (CARD-11: forged AI-seat action rejected, state unchanged).
   AI observation = its declared projection (CARD-12). AI never
   writes authoritative state (session command path only).
   Timeout/illegal handling is deterministic: rejection records an
   explicit session error and falls back to end-turn (or empty
   mulligan); across all evidence runs the fallback never fired.
6. **M18/M28 recovery verifies RNG + private info.** Snapshot
   restore: state hash exact, `rngState` exact, hidden hands/decks
   exact, per-player + spectator projections byte-identical,
   settlement count unchanged, and the post-restore continuation
   (next 10 AI actions incl. draws) identical to the uninterrupted
   run, final hash identical (CARD-13). M28 backup/restore: cut
   hash and match hash + RNG exact after restore. Save-slice
   load: same guarantees at runtime level (runtime test: mid-match
   save → fresh runtime → identical projections + identical
   continuation to the same final hash).

### Special tests CARD-01…16

| Test | Evidence |
| --- | --- |
| 01 opponent hand count-only | E2E projection JSON scan: no p2 hand ids in p1 view; `hand:null`, count matches |
| 02 deck projection leaks nothing | scan: no deck ids either side; no seed/rngState fields in player projection |
| 03 logs/errors/events no side channels | log scan (ids + hidden defIds absent); forged-play error names no hidden def |
| 04 fixed-seed reshuffle reproducible | two executors seed 2024 → identical deckOrder + matchHash `71b63463…`; seed 2025 differs |
| 05 duplicate shuffle does not reshuffle | same-commandId startMatch deduped (order + shuffleSeq unchanged); fresh startMatch → `CARDS_MATCH_ACTIVE`; 2nd mulligan → `CARDS_MULLIGAN_DONE` |
| 06 illegal play state unchanged | wrong turn / not owner / not in hand / unknown instance / insufficient resource — named rejections, hash unchanged each |
| 07 duplicate play settles once | same-commandId retry: resource charged once, settlement count unchanged; fresh duplicate → `CARDS_CARD_NOT_IN_HAND` |
| 08 mid-settlement crash exactly once | SceneStore fault hooks: afterAppendBeforeApply → rebuild settles once, hash = uninterrupted `0867c1ba…`; beforeAppend → PERSISTENCE_FAULT, nothing applied, retry settles once; restart replay hash exact |
| 09 zone uniqueness | full AI match: every instance in exactly one zone array, registry covered, `validateCardsMatch` clean; crafted duplicate via `scene.setSetting` refused |
| 10 loop/budget state unpolluted | legal-play construction (14 minions, 8×heal-all = 112 steps > 32) → `CARDS_EFFECT_BUDGET`, hash unchanged, card remains in hand |
| 11 AI illegal action rejected | forged AI-seat attack rejected, hash unchanged; session fallback deterministic; zero fallbacks across evidence runs |
| 12 AI reads no unauthorized info | hidden-hand swap (same count) → projection byte-identical → AI action identical (unit + E2E) |
| 13 RNG snapshot restore sequence | M18: RNG/hands/decks/projections exact, continuation actions + final hash identical; M28 same; save-slice same |
| 14 spectator leaks nothing | spectator projection scan: no hand/deck ids either side; all hands null |
| 15 second dataset, no hardcoding | Gem Collector (zero shared ids, score win, different resource model) full match + replay hash equal; Ember replay hash equal |
| 16 no competitive VERIFIED pre-G13 | manifest registers competitive NOT VERIFIED (positive-claim scan clean); guide ch.20 + this report same wording |

### #29 G4 hard failures

- **Nondeterministic rules** — none found: replay + dual-run hash
  equality across datasets and seeds (CARD-04/15).
- **Illegal-op bypass** — every illegal play class rejected by name
  with hash unchanged (CARD-06/11); viewer without `scene.edit`
  rejected at the capability gate.
- **Replay mismatch** — none: both datasets replay to the live
  final hash (CARD-15). (An E2E harness bug reading the wrong
  replay result field initially masked this; recorded below.)
- **Unreproducible shuffle/seed** — none (CARD-04/05).
- **Double/lost settlement** — none: commandId dedup, crash-window
  exactly-once, settlement-count assertions (CARD-07/08).
- **HF-01 bypass M0** — all match writes are `cards.*` commands;
  session/AI/UI submit commands only.
- **HF-02 second authoritative writer** — single executor per
  session; core ops are pure functions over the draft state.
- **HF-03 restart/recovery/replay inconsistency** — CARD-08/13/15.
- **HF-04 confirmed persisted data lost** — M18/M28/save restores
  exact; settlement/log pruning keeps counts (`settlementsPruned`,
  log cap documented).
- **HF-05 unexplained nondeterminism** — none observed; all
  randomness flows from the match RNG.
- **HF-06 unauthorized op modifies protected state** — capability
  gate + named rejections (CARD-06/11).
- **HF-07 dangling refs/state pollution** — load-time deep
  validation refuses crafted state (CARD-09); failed settlements
  leave state byte-identical (CARD-10).
- **HF-08 weakening assertions** — no assertion was weakened; two
  E2E harness bugs were fixed in the harness, not the product, and
  are recorded below; failure records preserved.
- **HF-09 silently swallowed errors** — session records rejection
  errors explicitly and surfaces them in state/UI; AI fallback
  logs an error entry.
- **HF-10 unverified labeled VERIFIED** — competitive and GPU
  explicitly NOT VERIFIED everywhere (CARD-16).
- **AC-14…19 (competitive)** — competitive capability is not
  claimed at all in this module; the AC gates apply at G13
  integration. Marking competitive VERIFIED now would be the hard
  failure; we do the opposite and register it NOT VERIFIED.

### #35 G4 requirements

- Server-side visibility trimming designed correctly now:
  projections are the network unit; hidden info never leaves the
  authority in a client view (CARD-01/02/14). Networked VERIFIED
  waits for G13 (CARD-16).
- Editor authoring vs player runtime capability registered
  separately: editor proves data validity through M0
  (`cards.setDatabase` validation + panel edit revision evidence);
  player proves playability (browser playthroughs). Manifest notes
  carry both statements.
- Domain independence (#29/task scope): the card domain model is
  independent — no G1 item-ledger reuse; shared infrastructure is
  M0/WAL/save plumbing only.

## Failure records (kept, not hidden)

1. **U1/U2 unit-test round (4 failures, all fixed):** (a) core bug —
   `legalActions` offered hero targets for `buff` effects that
   `playCard` then rejected; fixed with shared `chosenTargetLegal()`.
   (b) core bug — summoning-sickness check ran after the exhausted
   check, misreporting `CARDS_ATTACKER_EXHAUSTED`; sickness now
   reported first. (c) test bug — budget test math ignored deaths
   shrinking targets mid-chain; rewritten as a deterministic
   zone-surgery test. (d) test bug — leak scan substring false
   positive (`c1-1` inside `c1-16`); scan now matches quoted JSON
   ids.
2. **Session target-param contract (real bug, caught by E2E):**
   `CardsSession` submitted nested `target:{...}` params; the
   command layer expects flat `targetInstanceId`/`targetHeroId`.
   Chosen-target plays from the session were rejected
   (`CARDS_TARGET_REQUIRED`) and the AI fallback masked it in
   runtime tests. Fixed in the session (single `targetParams`
   translator) and the E2E harness; runtime test now asserts the
   AI fallback never fires (`errors` empty), closing the masking
   hole.
3. **E2E harness bugs (fixed in harness, product unaffected):**
   (a) CARD-07/08 assumed a playable opening card at fixed seeds —
   harness now advances turns deterministically. (b) CARD-15 read
   `replay.value` instead of `replay.hash`, producing a false
   replay-mismatch alarm; fixed with `failedAt` diagnostics.
   (c) CARD-10 budget database violated the per-card count cap
   (1..10) — database validation correctly refused it; harness
   decks rebuilt within caps. (d) CARD-16 regex matched the
   literal "NOT VERIFIED" wording; scan now strips negations and
   additionally asserts the explicit NOT VERIFIED registration.
4. **Browser E2E failures (fixed):** (a) backdrop sprites never
   rendered — sample used component name `Sprite2D`; the renderer
   component is `SpriteRenderer`. Sample builder + M28 remap fixed;
   sprites=3 verified. (b) victory-banner assertion raced the UI
   frame — replaced with a bounded wait. (c) token def missing
   `token:true` was refused by database validation during sample
   build (validation working as designed); sample fixed.
5. **Guide verification (fixed):** chapter 20 used error-code
   tokens not yet in the manifest; manifest gained a `cards`
   section (schema + generator + verifier token source updated),
   and two prose tokens were reworded. Verification now passes.
6. **Balance observation (not a defect):** second-player advantage
   in sample data (p2 won 18/20 sims). Recorded, not tuned away —
   sample balance is authoring data, and the rules runtime is
   symmetric.

## Residuals (TD-042)

- **Competitive NOT VERIFIED** pending G13-Core + G13-Detection +
  specialized attack tests (seed prediction, timing side channels,
  collusion, client modification). Projection interface +
  deterministic settlement are the delivered prerequisites.
- **GPU/real-device NOT VERIFIED** — SwiftShader baselines only
  (avg 3.07ms / p95 11.1ms frame in the final evidence run; p95 varied 11.1–64.5ms across runs with shared-VM load; 5312 actions/s core sim on a
  1.5-core VM). Owner-PC run still owed, as for G1–G3.
- **No triggers/chains/copy/transform** — deliberate v1 boundary;
  a future module must design the trigger/chain model explicitly
  (priority, response windows, nesting budget) rather than bolting
  it onto immediate settlement.
- **2-player only**; seat sorting by playerId defines turn order
  (documented; authors must name seats accordingly).
- **Log/settlement caps**: 200 entries kept, pruned counts
  preserved (`settlementsPruned`); full audit history beyond the
  cap requires WAL/snapshot retention, same class as TD-041's
  ledger note.
- **Admin projection** is authority-side only; any future network
  transport must never serialize it to clients (enforced by
  convention + guide, not by a transport that doesn't exist yet).
- **Sample balance**: second-player advantage in Ember Duel data
  (see Failure records 6); sample art is procedural, not final art.
- TD-026 remains OPEN (full-suite vitest RPC flake class,
  pre-existing; per-package suites above are the G4 evidence).
