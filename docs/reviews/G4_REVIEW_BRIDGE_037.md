# Review Bridge #37 — G4 Card & Board Review

- Date: 2026-12-07 18:55 CST
- Bridge conversation: 「AI游戏引擎功能规划 (8)」 https://chatgpt.com/c/6b166d20-9ca8-83ec-8090-3d07750a2f35
- Branch: `g4-card-board` (baseline `37a5972`, tip `d1a5e8b`); merge `8c8aa7e`
- Verdict: **PASS WITH ACTIONS** — merge approved; G14 may start. Full text in the bridge conversation; binding rules below.

## Acceptance results (all PASS)

Definition/instance separation (global unique instanceId, single zone registry, deep validation) · zone ownership (illegal states rejected, CARD-09) · hidden-information isolation (player/spectator/admin projections, leak scan) · RNG & shuffle (fixed seed, shuffleSeq, no re-shuffle, replay hash) · effect settlement (32-step budget, clone-commit, no partial modification) · AI permission boundary (seat projection only, legal-action interface, core re-validation) · M0 authority chain (cards.* commands, permission gates, WAL, undo) · M18/M28 recovery (RNG + hidden state + next-draw continuity) · second-dataset reuse (Ember Duel + Gem Collector) · playable samples · automation + regression. #36's six supplements all PASS; CARD-01…16 all PASS. GPT specifically praised the E2E-caught session-layer contract defect fix + "AI fallback zero-trigger" assertion as evidence that tests find problems rather than applaud.

## Maturity registration (binding)

- Single-player card rules runtime: **VERIFIED** (software path)
- Local AI matches + projection isolation: **VERIFIED**
- Online competitive: **NOT VERIFIED** (awaits G13 + specialized security acceptance)
- GPU real-device rendering: **NOT VERIFIED**
- Triggers / response windows / chains / nesting: **UNSUPPORTED**; copy/transform: **UNSUPPORTED**
- Player count: verified for 2 only

Boundaries: reproducible RNG ≠ competitive fairness (mulberry32 is for deterministic simulation/replay, never to be advertised as cryptographically secure competitive randomness; competitive fairness belongs to G13 and later specialized design). Server-side legality checks ≠ complete anti-cheat (seed prediction, timing side channels, collusion, client tampering remain in the competitive NOT VERIFIED boundary). Local AI maturity must never be equated with online competitive maturity.

## TD-042 — all OPEN, plus three execution requirements

TD-042 sub-items stay OPEN (competitive→G13; GPU/real-device; advanced effect model; 2 players only; 200-entry log/settlement cap; admin projection local-tool only; sample second-player advantage; procedural art). Requirements:

1. The 200-entry cap is a game log/settlement capacity policy only; it must never affect M0 WAL, hash-chain audit, or M28 recovery authoritative records. Retaining a `pruned` count is never grounds to delete authoritative audit records.
2. The admin projection's local-tool limit must not be worded as completed remote-admin governance; any future online admin interface needs fresh acceptance.
3. 5312 actions/s and SwiftShader browser numbers are current-environment baselines only, never "performance passed"; p95 variance is recorded honestly, no cosmetic optimization required for acceptance.

TD-026 stays OPEN; no full-suite-green claim. All G4 failure records (real session defect, scaffolding issues, browser issues) are preserved; first-failure evidence must not be cleaned up, assertions must not be weakened.

## Merge actions executed

Merged `g4-card-board` (merge `8c8aa7e`); V230_PLAN already carries G14 (#38 amendment); NEXT_ACTIONS corrected G5→G14; capability manifest/guide maturity wording consistent (single-player / local AI / competitive registered separately); TD-042 and TD-026 confirmed registered.

## G14 start conditions (from #37 + #38)

Order G4 → G14 → G5; G5 does not start before G14 passes. MCP stdio server on the official SDK; tools generated from or validated against the capability manifest; all authoritative writes via Core Host → M0 → WAL → persistence confirmation; agents default read-only with explicit write grants; M27 permission model reused but its process isolation is not a complete external-agent sandbox; no unconstrained Shell/scripts/filesystem; M11 stays in Phase 7; DSH/Claude Code/Codex each get real integration verification; DSH independent exam pass line 80/100, hard failures cannot be offset by score. **Ember Duel is designated one of G14's first MCP test projects** (agent must: query card-module capability/maturity; read legal player-visible state; create/modify a card project; submit an illegal play and handle the rejection correctly; run QA; export; trace its own operations in the audit record). G14 does not re-implement G4's competitive security boundary; G4 online competitive still waits for G13. G14 acceptance is bridge #39.
