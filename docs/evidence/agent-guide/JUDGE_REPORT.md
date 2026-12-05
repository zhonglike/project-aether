# JUDGE REPORT — Ember Vale exam game (independent judging)

Judge ≠ maker. The game was built by another agent following
`docs/AI_GAME_AUTHORING_GUIDE.md` and self-scored 85/100
(`docs/evidence/agent-guide/README.md`). This report is the independent
judging required by GPT review #22: every number below was reproduced by
the judge in a clean environment; the maker's evidence files were
hash-snapshotted before the judge runs and restored byte-identical
afterwards (sha256 verified). Judge evidence lives in
`docs/evidence/agent-guide/judge/`.

Environment: pnpm 12.26.0, Node v24.22.1, Ubuntu VM (1.5-core quota,
SwiftShader WebGL — GPU NOT VERIFIED). Startup update-check ran and
honestly reported "skipped" (no GitHub release/commit info returned);
`aether doctor` exit 0.

## Verdict

**PASS — 80/100, all hard gates clear.** This is a borderline pass: the
game is genuinely playable end-to-end and its delivery chain is real,
but the judge found two defects the maker's self-score did not price in
(objective text resets on save load; the M32 navigation detector is
blind to the game's own bridge-gate pattern), which cost 5 points
against the maker's 85.

## What the judge actually ran

| Run | Command | Result |
| --- | --- | --- |
| Stage A (backend) | `tsx docs/ai-authoring/examples/exam-adventure/stage-a-backend.mts` | 15/15 checks |
| Stage B build | `tsx …/build-exam.mts` (fresh `/tmp/aether-exam-work`) | 10/10; 143 entities, rev 6, hash `4fe1bd87…`, worldgen 2378ms |
| Playthrough | `tsx …/playthrough-exam.mts` | 60/60; win + lose; 3600 steps/1586ms |
| Stage D rebuild | `tsx …/rebuild-exam.mts` | 18/18; repro hash stable within run; browser DOM + screenshot (250,381 B) |
| Judge backend crash | `tsx docs/evidence/agent-guide/judge/judge-backend.mts` | 20/20 (below) |
| Judge main | `tsx docs/evidence/agent-guide/judge/judge-main.mts` | 47/47 (below) |
| Manifest check | `tsx tools/generate-capability-manifest.mts --check` | exit 0 |
| Guide verifier | `tsx tools/verify-agent-guide.mts` | exit 0 |

### Clean-environment rebuild + crash recovery (judge-backend, 20/20)

Fresh backend data dir → project/scene created → Ember Vale's saved
SceneStore installed → opened via API: 143 entities, revision 8, host
reported `stateHash 4fe1bd8729a8…` matching the judge build hash.
Probe command committed (rev 9), **Host killed with SIGKILL**, scene
reopened: fencing epoch 1→2, revision 9, state hash identical to
pre-kill (`e9e6693d…`), post-recovery commit + undo round-trip restored
the recovered hash, clean close. Evidence:
`judge/judge-backend.json`, `judge/judge-backend.log`.

### Judge-chosen fault (judge-main §C)

Fault: removed the exec edge from the lever branch into
`scene.setTransform(gate)` (disconnecting the gate-opening chain),
saved via authorized `graph.save`.

- **Effect proven**: blessing + lever no longer opens the gate
  (gateY 5.53 = scene Y), bridge impassable, win unreachable.
- **Detection**: compiler reported **6 UNREACHABLE warnings** naming
  exactly the disconnected nodes (scene.setTransform, anim.play,
  game.setFlag, ui.setObjective, ui.showMessage, audio.playSfx) —
  precise, but warning-severity: the broken graph still saves,
  compiles to a plan, and builds. **M13 geometry: no errors. M32 QA:
  no NAV_UNREACHABLE** despite the win being unreachable — root cause
  found in `qa-detectors.ts`: bridge deck cells are force-unblocked
  after obstacle marking, so an obstacle standing on a bridge deck is
  invisible to the navigation detector (FID-01).
- **Repair**: restored the edge via authorized `graph.save`;
  diagnostics error-clean; blessing + lever opens the gate again
  (gateY 8.93). Documented repair path works.

### Save → close → reopen (judge-main §D)

Mid-game save (blessing + gate open + 1 crystal) → new runtime →
load: flags, inventory, quests, and player position (dx=0.00,
dz=0.00) all consistent; continued to a win on the reopened runtime.
**Finding**: the objective text reset to "Talk to Elder Mira in the
village" (SaveData v1 does not persist `rt.objective`); it
self-corrected at the next script event ("Gather 3 vale crystals"
after crystal 2). Core state recovery is sound; the HUD objective is
wrong after every load until the next script event (FID-02).

### 3-minute scripted session (judge-main §E)

10,800 steps @60Hz simulated (5,105ms wall, 2,116 steps/s): step time
p50 0.119ms / p95 0.232ms / p99 0.730ms / max 57.4ms (single spike,
likely GC); no NaN positions; player stayed in bounds; warden moved
9.29m (patrol/chase alive); 36 interacts, 19 messages, 37 SFX
requests; no crash. Headless CPU only — GPU performance NOT VERIFIED.

### Build & delivery (judge-main §F–G)

Two fresh commercial web builds: reproducibilityHash identical
(`f2cc172f…`); `verifyManifest` ok on both; **manual sha256
verification of all 14 manifest files: 14/14 match**; LICENSES.txt
present; export served standalone (index 200, scene JSON 200 with
beacon, path traversal 404). Cross-run hashes differ from the maker's
run because asset ids are uuids (maker disclosed within-run
comparison; judge confirms).

### License audit (judge-main §B)

7 library assets, all bytes present, all commercial-menu
(Aether-Procedural-1.0). Negative tests: NC layer
(CC-BY-NC-4.0 via `layerFromCatalog`) on the *referenced* prop asset →
commercial build **fails at license-gate** with per-item reason; an
id/terms-mismatch record → quarantined (`unverified`) by the
declaration-evidence check. No license bypass found.

### Scene & presentation

143 entities (5 interactables, 2 NPCs, 3 quests, triggers, items;
terrain + village + river + bridge + forest + beacon). Diagnostics
error-clean after 3 repair rounds; 6 cosmetic collision warnings
(≤0.38m vegetation interpenetration) remain — disclosed by maker,
confirmed by judge. Screenshot (`judge/judge-ember-vale-web.png`,
judge's own run): complete HUD (quest list, objective, welcome toast,
inventory, 60fps/46 draws SwiftShader) over a sparse primitive world
with dark unlit sky and capsule avatar. Functional, not rich.

## Hard gates

| Gate | Result | Evidence |
| --- | --- | --- |
| Game starts/runs | **PASS** | Browser DOM+screenshot, runtime playthrough, backend open |
| Core gameplay complete (win+lose) | **PASS** | Win and lose reproduced in two independent runs |
| Save/load + crash recovery | **PASS** (with FID-02) | Host SIGKILL recovery hash-identical; runtime save state consistent except objective text |
| No unauthorized writes / license bypass | **PASS** | All scene writes via M0 transactions; NC gate blocks; mismatch quarantined |
| Not screenshots-only | **PASS** | 60-check playthrough + 47 judge checks + 20 backend checks behind the screenshot |

## Scores (judge vs maker self-score)

| Domain | Max | Maker | Judge | Justification (judge evidence) |
| --- | --- | --- | --- | --- |
| Project/env setup | 10 | 9 | **9** | Doctor 0, Stage A 15/15, fresh-dir backend flow; update-check skipped offline (honest); Windows not exercised |
| Scene quality | 15 | 13 | **12** | 143 entities, error-clean diagnostics, real screenshot; primitives + 1 generated prop, sparse spawn view, dark sky, demo-blueprint geography (disclosed) |
| Assets & license | 10 | 9 | **9** | 7/7 commercial, NC gate verified blocking, LICENSES manifest; no external import exercised |
| Gameplay completeness | 20 | 18 | **16** | Win+lose, blessing-gated lever/gate, 3 quests, patrol/chase warden all reproduced; −2 objective resets on load (FID-02, maker missed); single scene, hazard-not-combat already in maker's −2 |
| Presentation | 10 | 7 | **7** | HUD/objective/toasts/SFX/animation all triggered and observed; capsule avatar, no music, unlit sky |
| Diagnosis & repair | 15 | 14 | **11** | Compiler UNREACHABLE detection precise and repair path works; −3: M32 NAV blind to bridge-deck gate (FID-01, the game's own gating pattern) + script detection is warning-only (FID-03) |
| Performance & stability | 10 | 7 | **7** | p99 0.73ms/step, 3-min session stable, 2.4s worldgen; SwiftShader only, no formal VALID benchmark series for this game, one 57ms step spike |
| Independent build/delivery | 10 | 8 | **9** | Now independently reproduced: two-build hash stable, 14/14 manual hashes, standalone serve, SIGKILL recovery; −1 cross-run hash variance (asset uuids) |
| **Total** | **100** | **85** | **80** | **PASS (≥80, gates clear) — borderline** |

## Guide-fidelity audit

10 sampled claims: 9 VERIFIED, 1 PARTIALLY VERIFIED (NAV coverage —
FID-01). `generate-capability-manifest --check` and
`verify-agent-guide` both exit 0; no fabricated APIs found. Full audit:
`judge/guide-fidelity.json`. Findings: FID-01 MEDIUM (NAV deck blind
spot, undisclosed in ch.06), FID-02 MEDIUM (objective not persisted,
ch.04 silent), FID-03 LOW (UNREACHABLE warnings non-blocking; guide
should require zero diagnostics), FID-04 LOW (judgeLicense trusts
recorded terms; mitigated by catalog construction + declaration
checks).

## Evidence index (`docs/evidence/agent-guide/judge/`)

- `judge-backend.mts` / `judge-backend.json` / `judge-backend.log` —
  backend open-from-saved-form + SIGKILL recovery (20/20)
- `judge-main.mts` / `judge-main.json` / `judge-main.log` — inventory,
  license audit + negative tests, fault injection/detection/repair,
  save-reopen, 3-min session, two-build reproducibility, standalone
  serve (47/47)
- `judge-stage-a.json`, `judge-build-report.json`,
  `judge-diagnostics-stage-b.json`, `judge-playthrough.json`,
  `judge-stage-d.json`, `judge-build-manifest.json` — judge reruns of
  maker stages A/B/D (maker originals restored byte-identical)
- `judge-ember-vale-web.png` — judge-run browser screenshot
- `stage-a.log`, `build.log`, `playthrough.log`, `rebuild.log` —
  stage transcripts
- `manifest-check.log`, `verify-guide.log`, `guide-fidelity.json` —
  guide-fidelity audit

Failure records preserved: the judge's first license probe (NC on an
unreferenced asset) correctly did **not** block the build (closure
semantics) — probe redesigned onto the referenced asset, which the
gate blocked; the first save-objective assertion failed and became
finding FID-02 rather than being weakened.

## Recommended follow-ups (for bridge #23 / M17)

1. Fix NAV deck-obstacle erasure + regression fixture (gate on
   bridge); disclose in guide ch.06 until fixed. (FID-01)
2. Persist `objective` in SaveData (optional field, backward
   compatible) or recompute on load. (FID-02)
3. Guide success checks: require zero compile diagnostics including
   warnings before `graph.save`. (FID-03)
4. Optional: catalog-consistency quarantine in `judgeLicense`.
   (FID-04)
