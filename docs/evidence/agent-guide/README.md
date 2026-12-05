# Agent guide exam — evidence summary (SELF-SCORED dogfood)

Game: **Ember Vale** (`docs/ai-authoring/examples/exam-adventure/`), built
by following `docs/AI_GAME_AUTHORING_GUIDE.md` only. Maker = scorer =
this agent. **This is preparation evidence, not an independent exam
pass.** The independent exam (different maker and judge, hidden tasks)
remains future work per review #22.

## Transcript summary (actual commands, in order)

```bash
./node_modules/.bin/tsx tools/cli/src/cli.ts update-check --project . --json   # current 0.1.0, no update available
./node_modules/.bin/tsx tools/cli/src/cli.ts doctor --project . --json         # exit 0, no error/warning findings
./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/stage-a-backend.mts
#   uvicorn (AETHER_DEV=1) -> health -> dev/session -> projects -> scenes
#   -> open -> state -> commands(entity.create) -> undo -> history -> close
./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/build-exam.mts
#   generateWorld(examBlueprint) -> graph compile -> extension tx
#   -> prop generator -> qualityGate -> library import -> asset.place
#   -> diagnose/repair loop -> checkpoint -> reopen/WAL recovery checks
./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/playthrough-exam.mts
#   win path (60 checks) + lose path + save/load + torn-save + throughput
./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/faults-exam.mts
#   F1 asset rebind, F2 planBatchFix tx, F3 graph.save fix, F4 nav relocation
./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/rebuild-exam.mts
#   buildProject web (commercial) -> serve -> Chrome screenshot + CDP DOM
#   -> fresh store from exported JSON -> rebuild -> win reproduced
./node_modules/.bin/tsx tools/generate-capability-manifest.mts --check
./node_modules/.bin/tsx tools/verify-agent-guide.mts
```

## Results

| Stage | Evidence | Result |
| --- | --- | --- |
| A environment/backend | `stage-a.json` | 15/15 checks; doctor exit 0; full HTTP flow incl. 401 rejection, undo, history |
| B build | `build-report.json`, `diagnostics-stage-b.json` | 138 entities, 83-node graph compiles clean; QA 24 errors → 0 in 3 repair rounds (6 cosmetic collision warnings remain, penetration ≤0.5m); checkpoint + WAL recovery hash-identical |
| B playthrough | `playthrough.json` | 60/60 checks: move/sprint/anim, lever denial → blessing → gate, 3 pickups, medal, mid-game save/load, win, lose with Warden chase, torn-save fallback; 3600 steps in 1250ms (2880 steps/s) |
| B export + browser | `build-manifest.json`, `ember-vale-web.png` | Commercial web build ok, manifest verifies; headless Chrome (SwiftShader) screenshot + live DOM assertions (quest title, scene name, objective) |
| C fault repair | `stage-c.json` | F1–F4 detected, repaired via authorized M0 transactions, retested; final full win playthrough + diagnostics error-clean |
| D clean rebuild | `stage-d.json` | Reopen from exported JSON: state hash identical; rebuild reproducibility hash identical (`01b878a46150…`); win reproduced |

## Self-score (SELF-SCORED — not an independent pass)

| Rubric area | Max | Self-score | Basis / deductions |
| --- | --- | --- | --- |
| Environment setup | 10 | 9 | Update-check, doctor, backend flow all pass. −1: Windows environment not exercised (EXPERIMENTAL, unverified). |
| Scene construction | 15 | 13 | Terrain, village, river, bridge, forest, beacon, generated prop; diagnostics error-clean. −2: visual richness is primitives + one generated prop. |
| Assets & license | 10 | 9 | Procedural assets commercial-menu, license gate + LICENSES manifest, F1 rebind. −1: no external asset import exercised. |
| Gameplay completeness | 20 | 18 | 3 quests, blessing-gated lever/gate, win + lose, patrol/chase NPC, save/load. −2: single scene (no scene switch); Warden is a hazard, not a combat enemy. |
| Presentation | 10 | 7 | HUD/objective/toasts, procedural SFX, bob/spin/clip animation, browser screenshot. −3: dark unlit sky, capsule avatar, no music. |
| Diagnosis & repair | 15 | 14 | Repair loop converges; 4 faults detected/repaired/retested with before/after hashes. −1: F3 detection is compiler/runtime-owned, not M13/QA (boundary disclosed). |
| Performance & stability | 10 | 7 | 2880 steps/s headless, 4s worldgen, reproducible builds, crash recovery. −3: no formal VALID benchmark series; SwiftShader only (GPU NOT VERIFIED). |
| Independent build | 10 | 8 | Stage D hash-identical rebuild + win reproduced from exported state. −2: same agent and machine; not an independent judge. |
| **Total** | **100** | **85** | Self-assessed against the ≥80 bar; **not** an independent pass. |

Hard gates (all must hold; self-checked):

- Game starts and runs: **pass** (browser screenshot + DOM + playthrough).
- Core gameplay complete (win and lose reachable): **pass**.
- Save/load + crash recovery: **pass** (mid-game save, torn-save
  fallback, WAL replay, checkpoint recovery).
- No unauthorized writes or license bypass: **pass** (every scene write
  via M0; commercial export passed the license gate legitimately).
- Not screenshots-only: **pass** (60 playthrough assertions + Stage C/D
  retests behind the screenshot).

## Guide failures found while dogfooding (all fixed or documented)

| ID | Finding | Resolution |
| --- | --- | --- |
| GF-01 | `game.getQuestStatus` bridge returned a bare string; executor expects `{status, progress}` — progress branches never fired | Code fix + regression test GUIDE-FIX-01 (`174b3dd`) |
| GF-02 | Player HUD never displayed `runtime.objective`; scene names hardcoded | Code fix: `#objective` element + real scene name (`174b3dd`) |
| GF-03 | `npc.setBehavior` node enum offers `chase`/`flee`; runtime accepts only `patrol`/`wander`/`idle` | Documented in guide ch.04 |
| GF-04 | Player `npcTalk` toast is a fixed demo line; item names beyond crystal/medal fall back to itemId | Documented in guide ch.05 |
| GF-05 | QA asset-missing fix is `noFix` by design; script faults are compiler-owned, not M13/QA | Documented in guide ch.03/06; F1/F3 evidence states the boundary |
| GF-06 | Collision repair separated along min-overlap axis (often Y), ungrounding vegetation and oscillating with FLOATING/BURIED repairs | Code fix: horizontal separation + GUIDE-FIX-02 (`1351d86`) |
| GF-07 | NAV reach-quest fix moved the quest holder instead of the target (infinite loop); planner silently dropped patrol-point rewrites | Code fixes + GUIDE-FIX-03 (`dfde975`) |
| GF-08 | Win tick and pickup event in one flush: unguarded pickup branch overwrote the win objective | Exam graph guard + guide ch.04 lesson |
| GF-09 | NAV-reachable ≠ controller-walkable on steep slopes (mountain relocation still unclimbable) | Guide ch.06 caveat; F4 redesigned to a building-sealed objective |

## Honesty box

- Windows: NOT VERIFIED (EXPERIMENTAL platform; lock/IPC paths unproven
  on real hardware). GPU rendering/performance: NOT VERIFIED
  (SwiftShader only). ForgeAX/ZaoHua host compatibility: NOT VERIFIED
  (not exercised by this exam). Real AI providers + NL-to-graph:
  PARTIALLY VERIFIED (need owner credentials; not used here).
- The exam world reuses the demo blueprint's geography topology (seed 42)
  with a new gameplay layer — disclosed, per guide ch.02's blueprint
  starting point.
- Asset ids are uuids, so the Stage B state hash differs across clean
  runs; all hash comparisons in this evidence are within-run.
