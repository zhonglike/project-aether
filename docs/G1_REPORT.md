# G1 Report — RPG Core (2.3.0 module 3)

Branch `g1-rpg` on baseline `e4671a6` (G2 bridge #33 archive, pushed to
`main` 2026-12-07). Commits: `8eacade` (U1 core + M0 commands),
`843090d` (U2 @aether/rpg), `ee69953` (U3 runtime), `a71beca` (U4 samples
+ E2E), `1c4ef46` (U5 player/editor + fixes), U6 (this report, manifest,
state files). Not pushed, not released; submitted for bridge #35
acceptance. Bridge #34's six mandatory requirements and special tests
RPG-01…12 are addressed clause by clause below.

## Capability claim

**VERIFIED (software path, local evidence):** a data-driven RPG core —
character stats with one pure derivation function, level/XP progression,
item instances with globally unique ids and a single ownership-transfer
settlement path, equipment, currency/shop economy, quest state machine
with idempotent rewards, deterministic turn-based battle with
turn-atomic save points and exactly-once settlement, dialogue with
condition-gated choices, NPC/enemy intent AI — integrated through M0
(25 `rpg.*` commands), persisted through M18 snapshots and M28 backups,
played in the exported player on the G2 2D pipeline with G3 frame
animation, and authored in the editor through M0 only.

**NOT VERIFIED:** GPU/real-device performance (all rendering evidence is
SwiftShader software WebGL2 in headless Chrome on a 1.5-core VM);
Windows/Android real-device runs of the exported player; multiplayer RPG
state (M34 LAN regression passes, but RPG state is single-player session
state by design).

**Out of scope (not claimed):** real-time combat, grid tactics, crafting,
party-of-many battle authoring beyond the leader-led party model,
networked RPG synchronization, 3D RPG presentation.

## What was built

### engine-core RPG core (`packages/engine-core/src/rpg.ts`, zero DOM/Three)

- **Definitions vs instances.** `RpgDatabase` holds authored definitions
  as id-keyed arrays: `classes`, `items`, `skills`, `enemies`, `quests`,
  `shops`, `dialogues`, optional `initialInstances`. Item instances live
  in one registry (`settings.rpg.instances`): every instance has a
  globally unique `instanceId` (`inst-<seq>` from a persisted sequence),
  a `count`, exactly one location — `{inventory|equipment|storage,
  actorId[, slot]}`, `{shop, shopId}`, or `{ground, sceneId, dropId, x,
  y}` — and a status (`active`, or terminal `consumed`/`sold`/
  `destroyed`/`merged` with `count: 0` and an audit record
  `{reason, ledgerSeq}`). Terminal instances are never deleted and never
  pruned.
- **Single ownership path.** All instance movement funnels through
  `createInstance` / `transferInstance` / `terminateInstance` /
  `splitInstance` and the merge helpers. Equip changes an instance's
  location to the equipment slot (swap returns the old item to inventory
  in the same operation); it never copies. Pickup merges into stacks and
  terminates the ground instance as `merged`. Split conserves total
  count and records `parentInstanceId`. Every economy operation appends
  to a deterministic in-state ledger (`ledgerSeq`, capped at 1000 entries
  with the pruned count recorded in `ledgerPruned`; terminal instance
  records are outside the cap). Quest reward settlements are identified
  `qr-<ledgerSeq>`, battle settlements `bs-<ledgerSeq>`.
- **Stats: one pure function.** `deriveStats(db, world, actorId, actor)`
  is the only derivation source. Binding order: (1) `class.base +
  class.growth × (level − 1)`; (2) add equipment flat modifiers; (3)
  apply equipment percent modifiers with floor; (4) apply status percent
  modifiers with floor; (5) clamp `maxHp/maxMp` to `[1, 99999]`, other
  stats to `[0, 9999]`. Final stats are never stored; actor records keep
  only progression state (level, xp, gold, hp/mp, status effects, learned
  skills, skill points, quest states, flags, battle sequence). Unequip
  restores prior derived stats exactly because derivation is recomputed
  from the same inputs (RPG-04: 50 equip/unequip cycles, stat equality
  asserted). XP: need for level 1→2 is `xpBase`, each later need is
  `floor(prev × (100 + xpGrowthPct) / 100)`; level-up raises current
  HP/MP by the derived-max increase (not a full heal); XP caps at the
  max-level need.
- **Economy is atomic and precondition-checked.** Capacity counts
  inventory instances (one stack = one slot); stackable adds merge first,
  then create instances, planned before any mutation. Shop buy validates
  stock, gold, and capacity before deducting gold, decrementing finite
  stock, and creating/merging instances in one operation. Sell rejects
  equipped and non-sellable items; unit sell price is `floor(price ×
  sellRatePct / 100)`; sold counts terminate as `sold` and finite stock
  increases. `adjustGold` rejects a negative result
  (`RPG_INSUFFICIENT_GOLD`). Storage transfers check `storageCapacity` /
  inventory capacity.
- **Quests.** Statuses `notAccepted → active → readyToTurnIn →
  turnedIn` (terminal). Prerequisites must be `turnedIn`. `collect`
  progress is derived from owned count across inventory + storage +
  equipment; `kill`/`talk`/`reach` advance only through progress events
  and never decrease. Turn-in refreshes collect progress, rejects
  incomplete quests with objective details, prevalidates reward capacity
  (including slots freed by `consumeOnTurnIn`, which consumes inventory
  first, then storage, never equipped copies) and rejects with
  `RPG_QUEST_REWARD_NO_CAPACITY` leaving the quest ready; XP, gold,
  items, consumption, status, and `rewardTxId` settle in one operation.
  A second turn-in rejects with `RPG_QUEST_ALREADY_TURNED_IN` (RPG-05).
- **Battle (turn-based, deterministic).** Mulberry32 RNG with `rngState`
  persisted in the `RpgBattle` component. Turn order: speed descending,
  party before enemies on ties, then combatant id (`p:<entityId>`,
  `e:<index>:<defId>`). Party combatants snapshot derived stats at battle
  start; equipment/economy commands are locked during an active battle
  (`RPG_EQUIP_DURING_BATTLE`), so snapshots cannot go stale. Damage:
  variance roll −10..10, crit roll 0..99 with chance `5 + floor(luk/10)`,
  raw `floor(stat × power / 100)` adjusted by variance, minus
  `floor(targetDef / 2)`, crit ×150/100, minimum 1; defending halves
  (minimum 1). Status effects tick at round end (poison/regen flat
  `power`, durations decrement, expired removed, dead combatants clear
  effects); buff/debuff modify effective ATK/DEF by percent at action
  time. Flee chance `clamp(50 + floor((avgPartySpd − avgEnemySpd) × 2),
  10, 95)`; `fleeAllowed=false` rejects fleeing. Every persisted battle
  state is a turn-atomic logic boundary: party HP/MP/status write back to
  actor records inside the same battle-action operation. Settlement is a
  separate operation allowed only from terminal phases
  (`victory`/`defeat`/`fled`); `settled` + `settleTxId` make it
  exactly-once. Victory grants XP, gold, drops (rolled at settlement with
  the battle RNG in combatant/drop order; drops that do not fit become
  ground instances, never lost), and kill-quest progress atomically.
  Defeat deducts `floor(gold × defeatGoldLossPct / 100)`, restores HP/MP
  to half max (minimum 1), clears status effects. Flee grants nothing and
  preserves vitals/status.
- **Mid-battle save semantics (#34 requirement 5).** Logic state and
  presentation state are separate: the authoritative simulation (core ops
  via M0) decides damage, victory, and rewards; animation never does.
  Saves store logic state plus the deterministic RNG state. Save points:
  player turn, enemy action boundary, status settlement (round end),
  battle ended but rewards unsettled (terminal phase with
  `settled=false` — a first-class persisted state), and presentation
  playing after logic settlement (presentation is derived, not saved).
  Recovery replays presentation from logic state and never re-executes a
  completed settlement (RPG-06, RPG-10).
- **Validation.** `validateRpgDatabase`, `validateRpgSettings`, and
  component validators run on `component.set`, `entity.create`,
  `scene.setSetting` (key `rpg`), and every scene load/restore
  (`validateSceneData`). Crafted states with duplicate equipped
  instances or dangling quest rewards are refused at load with named
  errors (RPG-02, fault injection).

### M0 commands (25 `rpg.*`)

`rpg.setDatabase`, `rpg.setActor`, `rpg.gainXp`, `rpg.giveGold`,
`rpg.addItem`, `rpg.removeItem`, `rpg.useItem`, `rpg.equip`,
`rpg.unequip`, `rpg.splitItem`, `rpg.dropItem`, `rpg.pickupItem`,
`rpg.storeItem`, `rpg.retrieveItem`, `rpg.buy`, `rpg.sell`,
`rpg.learnSkill`, `rpg.questAccept`, `rpg.questProgress`,
`rpg.questTurnIn`, `rpg.setFlag`, `rpg.rest`, `rpg.battleStart`,
`rpg.battleAction`, `rpg.battleSettle`. All carry capability
`scene.edit`, determinism `DETERMINISTIC`; validation dry-runs the pure
core op on a clone, apply re-runs the same op on the draft, so a
rejected command leaves the state hash unchanged. The WAL `commandId`
is the transaction id; the executor dedups by commandId + fingerprint
(terminal and in-flight maps), which is the idempotency key. Crash
windows were fault-injected through executor hooks (`beforeAppend`,
`afterAppendBeforeApply`, `duringApply`, `afterFence3BeforeTerminal`):
a throw after append yields `AUTHORITY_RECOVERY_REQUIRED`, the executor
rebuilds from WAL, and resubmitting the same commandId commits exactly
once; a throw before append yields `PERSISTENCE_FAULT` with the executor
write-blocked, and restart recovery (rebuild) then resubmission settles
exactly once (RPG-03, RPG-07, RPG-09). `rpg.setDatabase` rejects a
database that would orphan active instances, actor classes/skills/
quests, or enemy entity defs; `initialInstances` materialize only on the
null→set transition; surviving finite shop-stock counts are preserved.
`rpg.setActor` merges registry defaults under partially authored
components and reseeds atomically (existing instances terminate with
reason `actor-reseed`). `rpg.battleStart` defaults its seed
deterministically from the leader's `battleSeq` + `encounterId`.

### `@aether/rpg` (new package)

- `dialogue.ts` — `DialogueRunner`: condition-filtered choices (a gated
  choice cannot be forced by a crafted index; `choose` throws on an unmet
  condition — RPG-11), `evalDialogueCondition`, `effectToCommand` maps
  every dialogue effect (`acceptQuest`, `turnInQuest`, `questProgress`,
  `giveItem`, `takeItem`, `giveGold`, `setFlag`, `rest`, `startBattle`)
  to an `rpg.*` command; `openShop` is a UI intent (null command). The
  runner never mutates state. `DialogueView` exposes `dialogueId` +
  `nodeId` so consumers match nodes to the right dialogue.
- `ai.ts` — `chooseEnemyAction` (deterministic `aggressive`/`cautious`/
  `support` policies) and `chooseNpcIntent` (`idle|move|patrol|
  interact`). AI proposes intents only; it never writes player inventory,
  quest rewards, currency, or battle results (#34 requirement 6).
- `save.ts` — `RpgSaveSlice` format 1: leader id, actor, battle (or
  null), instances, shop stock, sequences, the full ledger, pruned
  count, defeat-gold-loss percent, defeated-by-scene record, player
  position, and a SHA-256 integrity hash over the canonical payload.
  `decodeRpgSaveSlice` verifies the hash, then runs the core deep
  validators; corrupt or dangling saves are refused with named errors.
- `view.ts` — pure projections: `buildHudView`, `buildInventoryView`,
  `buildQuestViews`, `buildShopView`, `buildBattleView`.

### Runtime (`RpgSession` in `@aether/runtime`)

- Owns an in-process `CommandExecutor` + `MemoryPersistence` over a scene
  clone; every authoritative change is an `rpg.*` command (`rpg-<seq>`
  ids). The session itself owns presentation only: top-down movement via
  the G2 `TilemapRuntime` + `moveAabb`, G3 `FrameAnimator`, camera
  follow, dialogue/shop/battle modes. Commands drain through an async
  queue behind an in-flight guard; a throwing thunk is recorded as a
  `commandRejected` event and never wedges the queue.
- Enemy contact starts a battle (same-`groupId` group); enemy turns
  auto-resolve through `chooseEnemyAction` (cap 200). Victory despawns
  the battle's enemy entities unless `respawn`; defeat teleports the
  player to spawn; fleeing grants a 180-tick grace. Ground drops render
  as `__drop-<instanceId>` entities from the `settings.rpgDropSprite`
  template with walk-over pickup. `reach` objectives complete by
  proximity; `talk` progress fires on dialogue open. Triggers use
  enter-edge semantics initialized from spawn overlap, so spawning inside
  a return-gate volume does not bounce the player between scenes.
- `GameRuntime` checks the RPG branch before 2D (RPG scenes also carry
  Tilemap/Camera2D). Scene-switch carry is validated **before**
  `disposeWorld()` — an incompatible carry or an in-progress battle
  throws and the old scene stays playable (#33 A04 re-examined: the
  `syncScene` in-flight guard holds; a runtime test asserts a single
  in-flight pump promise `p1 === p2` and coherent saves during a buy
  burst). `save()` embeds `data.rpg = rpg.exportSaveSlice()`;
  `loadSave()` installs the slice all-or-nothing and throws on a missing
  or incompatible slice. Pause/resume reset the input latch, so no held
  key survives a lifecycle transition.
- Performance: executor `getState()` deep-clones per call; the session
  caches the state snapshot and hash keyed by revision (the session is
  the executor's only writer, so the cache is exact) and gates the render
  mirror by revision. Perf scene simulation: 0.270 ms/step average over
  600 steps with 60 NPCs + 20 enemies (E2E rerun 2026-12-07; earlier run
  0.834 ms/step before the same fix stabilized).

### Player

- `apps/player/src/rpg-ui.ts`: DOM overlay — HUD (HP/MP/XP bars, gold,
  stats), quest tracker, dialogue box, shop panel, battle panel
  (attack/skill/item/defend/flee plus an explicit settle button for the
  "battle ended, rewards unsettled" state), inventory/equipment/learn-
  skill panels, victory banner on the `game-complete` flag. All actions
  call `RpgSession` methods; the UI never writes state. Styled
  black-white minimalist per owner preference. `rpg.*` i18n keys in
  en/zh-CN/de (125 keys each, parity asserted by the localization suite).
- `settings.autoBot: 'rpg'`: a deterministic bot that reads the RPG
  database (quest order, dialogue effects via `dialogueId`, shop stock)
  and plays accept → shop/equip → fight → learn skill → boss → turn in →
  victory flag on either dataset with no dataset-specific ids. Movement
  uses axis-dominant steering with stall detection and perpendicular
  slide escape. Diagnostics are exposed as `rpgBot {busy, error,
  target}` in `__aetherPlayerState`.

### Editor

- `apps/editor/src/RpgPanel.tsx`: database sections (classes, items,
  skills, enemies, quests, shops, dialogues) with structured field
  editors and add/delete; Save submits the whole draft via
  `rpg.setDatabase` (core validation rejects orphans with a toast).
  Actor authoring shows a pure `deriveStats` preview and applies via
  `rpg.setActor`; NPC/enemy authoring applies via `component.set`.
  Starter-database creation when no database exists. Author state changes
  only through M0. Editor i18n zh/en parity (1490 keys each). The panel
  edits one effect per dialogue choice; multi-effect dialogues remain
  authorable via JSON/agents and the panel preserves unrendered
  structure.

### Samples, reuse, perf

- **Ember Village** (`samples/g1-rpg/play`, scenes `scene1` + `field`):
  village 24×14 (elder house, shop, inn, well, east gate; chest ground
  drop), field 28×16 (slime group of 3, golem arena behind a partial
  stone ring). Quests `slime-trouble` (kill 3) → `golem-menace` (kill
  boss, `fleeAllowed=false`). Hero starts with gold 100 and 2 potions;
  buy the sword first, armor after quest 1; golem winnable with potions
  and the fire skill. Victory flag `game-complete`.
- **Frost Harbor** (`samples/g1-rpg/reuse`, single scene 26×14): harbor,
  dock, road; captain + merchant; wolf pair; yeti. Different class,
  items, skills, enemies, quests, shop sell rate. **No item/quest/enemy
  id is shared with Ember** (asserted in E2E — RPG-12).
- **Perf** (`samples/g1-rpg/perf`, 40×24): 60 NPCs, 20 patrolling
  slimes. Browser baseline (SwiftShader): frameMs avg 11.37, p95 61.3,
  75 draw calls, 83 sprites, 960 tile quads
  (`docs/evidence/g1/perf-baseline.json`). GPU NOT VERIFIED.
- Assets are original procedural PNGs from `tools/generate-g1-assets.mts`
  (person sheets with idle/walk poses, slime/golem/wolf/yeti sheets, drop
  pouch, two tilesets); scenes are built by `tools/build-g1-sample.mts`
  through executor `rpg.setDatabase`/`rpg.setActor` + `validateSceneData`.

## Verification evidence

All runs 2026-12-07 in `~/workspace/aether-g1`, `TMPDIR=~/workspace/aether-g1/.tmp`,
Chrome `~/workspace/voxel-jam-2026/chrome-linux64/chrome` with
`--enable-unsafe-swiftshader --use-angle=swiftshader`.

| Check | Command | Result |
| --- | --- | --- |
| engine-core suite (incl. `test/rpg.test.ts` 24) | `pnpm test` in `packages/engine-core` | 293/293 PASS |
| @aether/rpg suite | `pnpm test` in `packages/rpg` | 11/11 PASS |
| runtime suite (incl. RPG session 9) | `pnpm test` in `packages/runtime` | 73/73 PASS |
| two-d suite (incl. depenetration regression) | `pnpm test` in `packages/two-d` | 28/28 PASS |
| G1 E2E (RPG-01…12, crash windows, M18/M28, dual playthroughs ×2 hash-equal, perf sim) | `pnpm exec tsx tests/e2e-g1-rpg.mts` | ALL PASS (`docs/evidence/g1/e2e-g1-rpg.json`) |
| G1 browser E2E (Ember + Frost playthroughs, perf, editor panel) | `pnpm exec tsx tests/e2e-g1-browser.mts` | PASS (`docs/evidence/g1/browser-summary.json`, screenshots `g1-01…04`) |
| Capability manifest | `pnpm exec tsx tools/generate-capability-manifest.mts` | 80 commands / 30 components, `rpg` section with error codes |
| Guide verification | `pnpm exec tsx tools/verify-agent-guide.mts` | OK: 21 files, 80 commands, 64 nodes, 110 routes |
| VN regression | `pnpm test` in `packages/visual-novel`; `tests/e2e-vn-galgame.mts` | 42/42; E2E PASS |
| 3D adventure regression | `tests/e2e-g3-animation.mts` | ALL PASS |
| M34 LAN regression | `pnpm test` in `packages/multiplayer`; `tests/e2e-m34-multiplayer.mts` | 28/28; PASS |

Browser playthrough outcomes: Ember — victory flag set, both quests
turned in, hero Lv 5, sword equipped, gold 198, no session errors,
dialogue/shop/battle UI observed. Frost — victory flag set, both quests
turned in, hero Lv 4, frost-blade equipped, no session errors. Editor —
database + actor authored via M0 API, panel renders database sections,
panel edit committed via M0 (revision 3 → 4).

Evidence provenance: `docs/evidence/g1/e2e-g1-rpg.json` is written by
`tests/e2e-g1-rpg.mts` on each run (replaced wholesale; the U4 run and
the U6 rerun both passed — the file records the latest run).
`docs/evidence/g1/perf-baseline.json` and `browser-summary.json` are
written by `tests/e2e-g1-browser.mts` (final passing run 2026-12-07;
earlier failed runs are recorded in Failure records below, and their
partial screenshots were overwritten by the passing run's screenshots of
the same names). Screenshots `g1-01-ember-{dialogue,shop,battle,victory}.png`,
`g1-02-frost-{dialogue,shop,battle,victory}.png`, `g1-03-perf.png`,
`g1-04-editor-rpg-panel.png` come from that passing run.

## Bridge #34 requirements, item by item

1. **Item uniqueness covers ownership transfer.** One registry, unique
   `instanceId` per instance, exactly one location at all times; trade,
   drop, pickup, equip, unequip, and storage all go through
   `transferInstance`/`terminateInstance`/`splitInstance`; consumable use
   decrements and terminates at zero; split/merge conserve counts with
   `parentInstanceId` lineage; terminal instances keep
   `{reason, ledgerSeq}` audit records and are never pruned. Equip is a
   location change, not a copy. Evidence: RPG-01/02/08, crafted
   duplicate-equipment scene refused at load.
2. **Transaction settlement handles crash windows.** Transaction id =
   WAL `commandId`; idempotency = executor dedup by commandId +
   fingerprint; preconditions validated on a clone before append; commit
   result is the executor terminal; WAL record precedes apply
   (append → fsync → apply → ACK); terminal state is recoverable from
   WAL. Fault-injected: before-append crash (`PERSISTENCE_FAULT`,
   write-blocked, restart recovery settles once), after-append-before-
   apply crash (`AUTHORITY_RECOVERY_REQUIRED`, rebuild, resubmit commits
   once), duplicate submission (deduped), replay after recovery (hash
   equal, no duplicate instance ids). Evidence: RPG-03/07/09.
3. **Single source for stat derivation.** `deriveStats` pure function,
   binding order documented above; equipment changes recompute; unequip
   fully restores (RPG-04, 50 cycles); expired status effects are removed
   at round end and derivation reflects removal immediately; restart
   recovery recomputes from persisted progression state (RPG-08 hash
   equality). Final stats are never stored.
4. **Quest rewards and battle settlement are idempotent.** Quest reward
   settlement id `qr-<ledgerSeq>` recorded as `rewardTxId`; second
   turn-in rejected (RPG-05). Battle has one terminal outcome
   (victory/defeat/fled; interruption recovers to the persisted
   turn-atomic state); settlement id `bs-<ledgerSeq>` with `settled`
   guard — the same battle cannot grant rewards, consume items, or settle
   XP twice. Boss victory followed by crash before settlement recovers
   to the unsettled terminal state and completes settlement exactly once
   (RPG-06: close/reopen hash equal, settle once, second settle
   rejected).
5. **Mid-battle save semantics explicit.** Defined above: five save
   points, logic/presentation separation, saves carry logic + RNG state,
   recovery never re-executes completed settlements. Evidence: RPG-10
   (mid-battle save, two continuations converge to the same hash;
   tampered save refused by integrity hash).
6. **NPC behavior cannot bypass authoritative state.** `chooseNpcIntent`
   and `chooseEnemyAction` return intents/actions only; dialogue effects
   map to `rpg.*` commands executed through the session's executor with
   the `scene.edit` capability; gated dialogue choices cannot be forced
   by crafted indices; a viewer-capability `rpg.giveGold` is rejected.
   Evidence: RPG-11 (runtime + E2E).

### Special tests RPG-01…12

| Test | Where | Result |
| --- | --- | --- |
| RPG-01 repeated pickup grants once | `tests/e2e-g1-rpg.mts` | PASS (ground instance terminates `merged`; second pickup rejected) |
| RPG-02 same item equipped + in inventory rejected | E2E + core tests | PASS (equip moves the instance; crafted duplicate-equipment `scene.setSetting`/scene refused) |
| RPG-03 same transaction submitted repeatedly settles once | E2E crash-window section | PASS (commandId dedup; gold/stock move once) |
| RPG-04 equip/unequip cycles leave no stat pollution | E2E | PASS (50 cycles, derived stats identical) |
| RPG-05 repeated quest-reward claim grants once | E2E + core tests | PASS (`RPG_QUEST_ALREADY_TURNED_IN`) |
| RPG-06 boss victory, crash before settlement, recover once | E2E SceneStore section | PASS (hash equal after reopen; settle once; second settle rejected) |
| RPG-07 crash immediately after WAL write recovers consistently | E2E (`afterAppendBeforeApply` hook) | PASS (`AUTHORITY_RECOVERY_REQUIRED` → rebuild → commit once) |
| RPG-08 inventory + equipment restore together, no duplicates | E2E M18 + M28 sections | PASS (snapshot/restore and backup/restore: hash, RNG, instance ids, equipped sword exact) |
| RPG-09 shop purchase + stock deduction crash together | E2E (`beforeAppend`/`afterAppendBeforeApply` on buys) | PASS (gold −60 exactly once, stock 0; pre-append crash applies nothing, retry settles once) |
| RPG-10 mid-battle save/load preserves logic + RNG | runtime tests + E2E | PASS (hash + RNG equality; two continuations converge; tampered save refused) |
| RPG-11 NPC/quest interactions cannot exceed authority | runtime tests + E2E | PASS (gated choice forced → error, state untouched; viewer `rpg.giveGold` rejected; bulk buy atomic reject) |
| RPG-12 two independent datasets, no hardcoded dependency | E2E dual playthroughs + browser E2E | PASS (Ember + Frost completed by the same runtime and the same data-driven bot; disjoint id sets asserted; each E2E run twice with identical final state hash) |

### Bridge #33 G1 requirements

- Level/XP consistency, item acquisition/equipment/unequip/stat updates,
  inventory duplication/loss prevention, quest state and duplicate-
  settlement prevention: core tests + RPG-01…05.
- Save, restart, recovery consistency: RPG-06…10 (SceneStore reopen,
  M18 `scene.restoreVersion`, M28 backup restore, restart replay hash
  equality).
- Reuse verification and fault injection: Frost Harbor (RPG-12); fault
  injection covers crafted double-equipment scenes, dangling quest
  reward references, broken tilemaps (session error, runtime alive),
  corrupt saves (integrity refusal), over-budget purchases, ghost
  instance equips.
- M0/WAL/permission integrity: all RPG mutations are `rpg.*` commands;
  rejected commands leave the hash unchanged; viewer capability rejected.
- A04 `syncScene` in-flight guard re-examined under save/scene-switch
  async load: carry validated before `disposeWorld()`; runtime test
  asserts one in-flight pump (`p1 === p2`) and coherent save during a
  buy burst. No overlapping accumulation observed.
- VN, 3D adventure, M34 LAN regressions: PASS (table above).

### #29 G1 hard failures

Stat-math inconsistency — not observed; derivation is a single pure
function with boundary tests (clamps, percent floors, expired effects).
Item duplication/loss/double-charge — not observed; single ownership
path + crash-window tests. Unequip residue — RPG-04. Quest rollback or
double settlement — RPG-05/06. Save-restore inconsistency — RPG-08/10.
HF-01 (bypass M0): no RPG write path outside `rpg.*` commands and
validated `component.set`/`scene.setSetting`. HF-02 (second writer):
session is the executor's only writer; UI and AI submit intents/commands
only. HF-03 (restart/recovery/replay inconsistency): restart replay hash
equality asserted. HF-04 (persisted data lost): drops that do not fit
become ground instances; terminal records retained. HF-05
(nondeterminism): dual playthroughs run twice with identical final
hashes; battle RNG state persisted. HF-06 (unauthorized modification):
capability gate + RPG-11. HF-07 (dangling refs after scene switch):
carry validated before dispose; incompatible carry throws with the old
scene playable. HF-08 (weakened assertions): none; failures below were
fixed in code or in test predicates that misdescribed the system, with
records kept. HF-09 (silent errors): session errors surface as events
and `state().errors`; corrupt saves refuse loudly. HF-10 (unverified
labeled VERIFIED): GPU and real-device runs are labeled NOT VERIFIED.

## Failure records (kept, not hidden)

1. **U3 pump race.** The first `RpgSession.pump()` stored an async IIFE
   whose synchronous completion overwrote the `finally`-null, wedging the
   command queue forever (dialogue/battle never triggered). Fixed by
   storing the promise and clearing it in `run.finally` guarded by
   identity; throwing thunks now record `commandRejected` events.
2. **U3 `rpg.setActor` on empty components.** Hand-built scenes with
   `RpgActor: {}` crashed derivation ("statusEffects is not iterable").
   Fixed in core: `applySetActor` merges registry defaults under
   partially authored components.
3. **U3 save slice dropped the ledger.** Mid-battle save/load hash
   mismatch because the slice omitted ledger entries. Fixed: the slice
   and scene-switch carry include the full ledger.
4. **U2 missing dialogue effects.** Core `DialogueEffect` lacked
   `giveGold`/`questProgress`; added to the core type + validator. A U2
   test also passed `applyBattleAction` arguments in the wrong order
   (test fixed; signature is `(db, world, actorsRecord, battle, action)`).
5. **U4 E2E authoring faults.** SceneStore used before `store.create`
   (authoring rejected, crash on undefined world) — seed the store first.
   Two assertion regexes mismatched real error names
   (`RPG_INSTANCE_NOT_FOUND`; stock check precedes gold check, so the
   gold test buys potion ×11). Crash-window C resubmitted on a
   write-blocked executor; the correct procedure (restart recovery, hash
   equal, retry settles once) is now asserted. M28 section was
   write-blocked by unreferenced assets; assets are staged/published and
   texture ids remapped (G2 pattern). RPG-11 bulk buy used sword ×99
   (stock check fired first); changed to potion ×99.
6. **U4 perf 40 ms/step.** Executor `getState()` deep-clones per call and
   session getters called it repeatedly per step. Fixed with
   revision-keyed state/hash caches and a revision-gated render mirror
   (0.834 ms/step then; 0.270 ms/step on the U6 rerun). The monster
   state machine also lacked an `idle` clip; `MONSTER_SHEET` gained an
   `idle` animation.
7. **U5 browser-found defects (three, fixed in code).**
   - *Well-tile trap:* axis-separated sweeps in `moveAabb` left a mover
     corner-penetrating a solid tile and stuck inside geometry forever.
     Fixed with tile depenetration via union-face exit candidates
     (a first per-tile-push attempt oscillated between adjacent tiles
     and was replaced). Regression test in two-d.
   - *Gate bounce:* trigger `inside` initialized `false`, so spawning
     inside a return-gate volume fired `sceneSwitch` on the first step
     and bounced the player between scenes. Fixed with enter-edge
     initialization from spawn overlap. Regression test in runtime.
   - *Cross-scene NPC targeting:* the bot idled in the field when the
     turn-in NPC was in another scene. Fixed with a gate fallback and a
     gear-up shop rule.
8. **U5 bot dialogue mis-match.** The bot resolved dialogue effects by
   `nodeId` only; elder and shopkeeper both use node `start`, so the
   shopkeeper dialogue resolved elder effects and the bot looped on
   "Leave". Fixed by exposing `dialogueId` on `DialogueView` and
   matching by id.
9. **U5 first browser E2E run FAILED** (Ember timeout at 420 s, quest
   active, gold 100). Root causes were defects 7–8 above, found by CDP
   sampling; the run's partial screenshot was overwritten by the passing
   run. A later editor-section failure was a test-predicate error (the
   wait looked for item names that render as input values, not text);
   diagnostics showed the panel rendering correctly, and the predicate
   now checks the save button + item ids.
10. **U5 field-name mismatches.** Panel/bot/UI initially assumed Record
    collections and wrong def fields (`modifiers`→`mods`, skill
    `effects`→`kind/power/stat`, enemy `xp/gold/behavior`→
    `xpReward/goldReward/ai`, quest `description` removed, dialogue
    `conditions`→`condition` + required `startNode`, actor
    `skills`→`learnedSkills`, missing `actorCid` on battle actions).
    All fixed against the core types; player/editor `tsc --noEmit` clean.
11. **U6 manifest schema.** Adding the `rpg` manifest section first
    failed schema validation (`unexpected property "rpg"`); the schema
    now declares the section. The guide verifier also needed the RPG
    error codes sourced from the manifest (`manifest.rpg.errorCodes`)
    rather than allowlisted by hand.

## Residuals (TD-041)

- GPU/real-device performance NOT VERIFIED; browser baselines are
  SwiftShader on a shared VM (frame p95 includes software-render and
  host-load noise). Owner-PC verification remains the gate for any GPU
  claim.
- Single party leader authors battles; multi-actor party battle
  authoring beyond the leader-led model, real-time combat, grid tactics,
  and crafting are not implemented.
- Editor dialogue editing covers one effect per choice; multi-effect
  dialogues are authored via JSON/agents (panel preserves structure).
- RPG state is single-player session state; M34 multiplayer does not
  synchronize RPG state (regression passes; no RPG-over-LAN claim).
- Ledger is capped at 1000 entries with `ledgerPruned` counting pruned
  entries; terminal instance records are retained without cap, so very
  long sessions grow the instance registry monotonically (by design for
  audit; compaction is future work).
- Windows/Android real-device runs of the exported RPG player NOT
  VERIFIED (web/`file://` path verified for the sample scope).
