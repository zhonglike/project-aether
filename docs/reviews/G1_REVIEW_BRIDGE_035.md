# Review Bridge #35 — G1 RPG (PASS WITH ACTIONS)

- Date: 2026-12-07 17:58 CST
- Bridge conversation: 「AI游戏引擎功能规划 (8)」 https://chatgpt.com/c/6b166d20-9ca8-83ec-8090-3d07750a2f35
- Verdict: **PASS WITH ACTIONS** — merge and push approved; 2.3.0 proceeds to G4 Card & Board. Full text in the bridge conversation; binding rules below.

## Per-item verdicts

PASS: item definition/instance separation · ownership transfer · stat derivation · quests/rewards · battle settlement · crash recovery · mid-battle saves · NPC authority boundary · editor + player UI · reuse verification · regressions. Bounded: platform verification (SwiftShader). Evidence singled out: Boss-victory-before-settlement crash recovering to exactly one settlement; post-WAL crash keeping currency/stock/ownership consistent; inventory+equipment joint restore with no duplicate instances; two datasets with identical hashes across reruns; syncScene guard re-verified under save-restore + scene-switch load.

## Capability wording (binding)

Verified: single-player RPG core data + runtime; definition/instance separation with unique ownership; pure-function stat derivation; exactly-once quest/battle settlement; turn-atomic saves with deterministic recovery; dialogue condition gating + NPC intent behavior; two independent RPG datasets; M0/WAL/M18/M28 integration. Not verified / out of scope: GPU real-device path; full party battle model; multi-effect dialogue editing; RPG state over M34 multiplayer sync; ledger archival beyond current capacity. Maturity wording must not be expanded.

## Actions (all OPEN)

- **A01 TD-041 GPU/real-device.** SwiftShader numbers are not GPU performance; 0.270ms/step is simulation cost, not full rendering performance. Later: real-GPU character counts, battle-unit scale, memory, frame times.
- **A02 TD-041 battle model scope.** Single-captain battle model only; never advertised as full party composition, multiplayer co-op battle, or complex formations. A future party model re-verifies damage settlement, status effects, turn order, save/recovery consistency.
- **A03 TD-041 dialogue editor.** Editor dialogue supports a single effect; runtime condition gating ≠ full multi-effect authoring. Docs/manifest must distinguish runtime capability from editor authoring capability. Multi-effect expansion must verify condition branches, execution order, failure rollback, M0 submission.
- **A04 TD-041 RPG state × M34.** RPG state does not sync via M34; multiplayer RPG sync must not be advertised as mature; clients must never decide inventory/currency/quest rewards/battle results via sync messages. Future multiplayer RPG reuses the M34 authoritative-server model and applicable G13 governance; no second authority system; trades/drops/pickups/quests/battles need server-side consistency + anti-duplication.
- **A05 TD-041 ledger 1000-entry cap.** Must define at-capacity behavior (reject / archive / safe compaction), audit traceability after archival, and how recovery + idempotency checks treat archived records. Silently deleting ledger records or clearing history to solve capacity is forbidden.
- **A06 TD-026 — OPEN.** G1's专项 passes do not close the suite-stability debt.

## Merge + sequencing

Merge commit `7b0af7f` on main (2026-12-07; baseline `e4671a6` confirmed; 0 deletions; report, evidence, and all 11 failure records preserved; no other TD closed). **2.3.0 enters G4 — Card & Board Game.** G4 independent-acceptance requirements from the verdict: reusable card/board rules runtime; card definition/instance + zone ownership model; draw/shuffle/play/discard/effect settlement; turn order, win/lose judgment, illegal-operation rejection; deterministic randomness with RNG-state save/restore; rule state via the M0 authoritative command chain; duplicate-play/settlement/reward prevention; second independent rules dataset or second sample for reuse; fault injection, restart, recovery, idempotency tests; M18/M28 integration plus VN, 3D, G2, G3, G1, M34 regressions; editor rule-authoring capability and player runtime capability registered separately. Competitive mode must integrate G13 and is not VERIFIED until G13-Core + G13-Detection integration and specialized security acceptance complete. Rule state must never be client-decided; hidden hands, private decks, and per-player private information belong in the server-side visibility-culling design — UI-only hiding is not security ("把保险箱钥匙贴在保险箱上"). G4 must not copy G1's item ledger as its card-rules authority; verified infrastructure may be reused, domain-model boundaries stay separate. Single-player rules runtime may be built first; competitive maturity waits for G13.
