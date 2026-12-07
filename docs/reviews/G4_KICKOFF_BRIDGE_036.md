# Review Bridge #36 — G1 Merge Notice + G4 Kickoff (acknowledged, supplementary requirements)

- Date: 2026-12-07 18:01 CST
- Bridge conversation: 「AI游戏引擎功能规划 (8)」 https://chatgpt.com/c/6b166d20-9ca8-83ec-8090-3d07750a2f35
- #36 content: G1 merge notice (mainline `37a5972`, 0 deletions) + G4 kickoff report. GPT acknowledged and added six requirements + sixteen tests as #37 acceptance criteria. Full text in the bridge conversation; binding rules below.

## Supplementary G4 requirements (binding for #37)

1. **Hidden information isolated at the data source.** Authoritative state and client-visible projections are separate. Opponent hands expose count only — never card ids, names, effects, order, or internal references. Unrevealed decks expose no contents, order, seed, or metadata from which private order can be derived. Public zones follow the rules. Debug output, error messages, event logs, serialized snapshots, and network responses are all leak surfaces and must be checked. Spectator / player / AI / admin visibility permissions defined separately. **The AI opponent must not read the full authoritative state and pretend to know only public information**; any AI private-information permission is declared explicitly and strictly isolated from the player view.
2. **Shuffle/RNG resists client prediction.** Seeded RNG gives reproducibility, not fairness. The authoritative RNG is held only by the server or local authoritative simulator; clients cannot submit arbitrary seeds to decide competitive outcomes; RNG state enters snapshots, WAL, and the recovery chain; shuffles carry a unique transaction id and re-execution never re-shuffles into a different order; competitive mode leaks nothing from which future order can be derived; test fixed seeds are distinguished from live-match randomness. (Commit/reveal protocols are a future option, not required now.)
3. **Explicit effect-resolution model.** Resolution order and priority defined; support (or not) for triggers, response windows, chains, and nested effects stated; caps on effect depth, steps per resolution, and resource budget; looping/repeated triggers, illegal targets, and invalid effects get named rejections or safe termination; identical state + input sequence ⇒ identical terminal hash; a failed resolution leaves no partially-modified authoritative state; capability boundaries stated (not every complex mechanic is required now).
4. **Card instance ownership and zone transfer.** Unique instance ids; one instance can never be in hand, deck, field, and discard simultaneously; draw/play/discard/shuffle/effect-moves go through one zone-transfer path; copying is an explicit rules operation minting a new instance id; transform/token/copy/destroy/banish have explicit lifecycle semantics; recovery never re-draws, re-triggers enter-the-field effects, or duplicates cards.
5. **AI uses the same rules interface as players.** AI submits intents through the legal-action interface; the server validates cost, target, zone, and turn permission; AI observations respect its declared visibility; AI never writes authoritative state directly; AI timeouts/illegal actions have a deterministic safe handling.
6. **M18/M28 recovery verifies RNG and private information.** Not just the public board: every player's visible projection restores identically; hidden hands/decks' authoritative state restores identically; RNG state restores identically; the next draw after recovery equals continuing the original match; recovery never re-triggers completed effects or settlements.

## Required tests CARD-01…16 (in G4专项 E2E)

01 opponent-hand projection returns count only · 02 unrevealed-deck projection leaks no order/private metadata · 03 logs/errors/events carry no private-card side channels · 04 fixed-seed reshuffle identical · 05 duplicate shuffle command does not re-shuffle · 06 illegal play leaves authoritative state unchanged · 07 duplicate play request neither double-charges nor double-settles · 08 mid-settlement crash recovers to exactly one settlement · 09 zone uniqueness (no instance in two zones) · 10 looping triggers hit budget caps without state pollution · 11 illegal AI action rejected without state change · 12 AI cannot read unauthorized information · 13 RNG snapshot recovery keeps the subsequent random sequence identical · 14 spectator visibility leaks no private player state · 15 second rules dataset, no hardcoded dependency · 16 competitive capability not marked VERIFIED before G13.

These supplement, and do not replace, the #29 G4 hard-failure conditions.

## Maturity registration (binding)

Single-player rules runtime: independently acceptable. Local AI matches: player-view and AI-permission isolation mandatory. Online competitive cards: VERIFIED only after G13-Core + G13-Detection integration and specialized attack tests. "The server checked the play was legal" must never be equated with complete anti-cheat.

Status at #36: G3/G2/G1 PASS WITH ACTIONS, G4 IN PROGRESS on baseline `37a5972`; next acceptance target #37.
