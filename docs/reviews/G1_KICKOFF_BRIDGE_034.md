# Review Bridge #34 — G2 Merge Notice + G1 Kickoff (acknowledged, supplementary requirements)

- Date: 2026-12-07 16:25 CST
- Bridge window change: conversation (7) `https://chatgpt.com/c/6b151e7f-5cd8-83ec-81cb-12dea81d57bd` reached its context/message limit; the browser used ChatGPT's continuation entry to open **(8)** `https://chatgpt.com/c/6b166d20-9ca8-83ec-8090-3d07750a2f35` ("接续自 AI游戏引擎功能规划 (7)"). All bridge traffic from #35 onward uses (8). Per the owner's window rule: same project, linked continuation, numbering continues.
- #34 content: G2 merge notice (mainline `e4671a6`, 0 deletions, evidence-conflict handling recorded) + G1 kickoff report. GPT acknowledged, approved the G1 direction, and added six mandatory requirements + twelve tests as #35 acceptance criteria. Full text in conversation (8); binding rules below.

## Supplementary G1 requirements (binding for #35)

1. **Item uniqueness covers ownership transfer.** Globally unique `instanceId` per holdable instance; trade/drop/pickup/equip/unequip/storage transfer all go through one ownership-change path; an instance can never exist simultaneously in inventory, equipment, shop stock, ground drops, and storage; consumable use/split/merge have explicit instance-lifecycle rules; deleted/consumed instances leave auditable terminal records, never vanish silently; equipping changes location+equipment relation, it is not a copy.
2. **Transactions handle crash windows.** Every key economic operation carries a unique transaction id, idempotency key, preconditions, commit result, WAL record, and a recoverable terminal state. Required crash tests: before WAL write; after WAL write before apply; after apply before ACK; duplicate client submission; replay after recovery. No double-charge, no item duplication, no loss of confirmed trades.
3. **Single source for stat derivation.** Pure function with explicit order (base, equipment, status effects, level growth, temporary modifiers); recomputable before/after equip; unequip fully restores; expired effects remove their modifiers; restart/recovery consistent; never store final stats and re-apply equipment bonuses on top.
4. **Quest rewards and battle settlement idempotent.** Unique settlement id per quest reward; each battle has exactly one terminal state (victory / defeat / flee / interrupted-recovery); one battle never double-grants rewards, double-consumes items, or double-settles XP. Key case: crash after Boss victory but before reward persistence → recovery completes it exactly once.
5. **Mid-battle save semantics explicit.** Define save legality at each point (player turn, enemy action, status-effect resolution, battle ended but reward unsettled, animation playing with logic settled). Logic/presentation separation: battle logic is authoritative simulation + M0; animation never decides damage/outcome/rewards; saves store logic state + deterministic RNG state; recovery may replay presentation but never re-executes completed logic settlement.
6. **NPC behavior never bypasses authoritative state.** NPC AI proposes intents only; it never writes player inventory, quest rewards, currency, or authoritative battle results directly.

## Required tests RPG-01…12 (in G1_REPORT.md + automation)

01 duplicate pickup grants once · 02 same item equipped+in inventory rejected · 03 duplicate transaction settles once · 04 equip/unequip cycles leave no stat pollution · 05 quest reward claimed twice pays once · 06 crash after Boss victory before reward settlement recovers to exactly one completion · 07 crash immediately after WAL write recovers consistently · 08 inventory+equipment restored together with no duplicate instances · 09 crash during shop purchase/stock deduction keeps currency and stock consistent · 10 mid-battle save/restore keeps logic + RNG state consistent · 11 NPC–quest interaction never oversteps authority · 12 two independent RPG datasets run with no hardcoded dependency.

These supplement, and do not replace, the #29 G1 hard-failure conditions.

## Governance restated

No second inventory/save/animation/scene authority system; all authoritative writes via M0; key trades via WAL + idempotency; reuse M18/M28 (no private RPG save bypassing the unified recovery chain); failure records kept; test passes never equated with GPU/Windows verification; G2/G3/M34/VN/3D-adventure regressions kept; #33 A04 syncScene in-flight guard re-verified under save-restore + scene-switch load. Evidence files keep their source and replacement reason, not just the final file (from the G2 evidence-conflict handling, accepted).

Status at #34: G3 PASS WITH ACTIONS, G2 PASS WITH ACTIONS, G1 IN PROGRESS on baseline `e4671a6`; next acceptance target #35.
