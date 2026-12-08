# G10 Report — Music Rhythm (2.3.0 module 11)

Branch `g10-rhythm` on baseline `27a7362` (G13 merged, bridge
#45 PASS WITH ACTIONS approved G10 start; archive
`docs/reviews/G13_REVIEW_BRIDGE_045.md`). Commits: U1
(engine-core rhythm core + unit tests), U2 (6 `rhythm.*` M0
commands + load validation), `dbe10e4` (U3 `@aether/rhythm`
package + runtime `RhythmSession` + GameRuntime wiring),
`6b98a4e` (U4 RHY-01..16 E2E + canonical `rhythmPlayHash`
fix), U5 (editor RhythmPanel + player HUD + samples +
RHY-17 browser E2E + manual-input wall-anchor timing), U6
(this report, guide chapter 26, manifest `rhythm`
registration + #45 anticheat-detection downgrade correction,
RHY-18 registration assertions, TD-048, state files). Not
pushed, not released; submitted for bridge #46 acceptance.
The pre-coding plan is `docs/G10_PLAN.md`.

## Capability claim (maturity registered separately, per #29)

**VERIFIED (software path, local evidence) — single-player
rhythm runtime:** a deterministic judgement core on an
integer-microsecond logical timeline — charts in milli-beats
with BigInt rational beat→µs conversion (half-up rounding,
Node/browser identical), BPM segments and stop segments
(speed changes and pauses shift the timeline exactly),
tap/hold notes with head+tail judgement, inclusive
Perfect/Great/Good windows with signed early/late deltas,
nearest-note matching with earlier-note tie-break, combo /
score / health with fail-truncation, and a pure
`judgeChart(chart, rules, inputs, calibrationUs, horizonUs)`
whose result depends only on the chart, the rules, and the
input log — never on an audio playback clock. Input-latency
calibration is an explicit declared offset recorded in the
play state (`judgedTime = rawTime + calibrationUs`).
Authority is M0-only (6 `rhythm.*` commands); settlement is
exactly-once with a content-bound `settlementId`, and scene
load recomputes judgements and settlement from the input log
so forged state fails closed. Incremental session judgement,
one-shot judgement, and input-log replay produce identical
judgement sequences and hashes (RHY-06, RHY-17).

**VERIFIED (local autoBot):** the seeded deterministic bot
clears both samples through the same session intent path a
player uses — Ember Beat 27300 points, max combo 91,
91 Perfect, grade S; Frost Waltz 18600 points, max combo
62, 62 Perfect, grade S — with replay reproducing the live
play hash verbatim (RHY-06/RHY-09/RHY-10).

**VERIFIED (editor authoring):** the RhythmPanel edits
charts (title/difficulty/lanes/length/seed, BPM timing
rows, stop rows, note grid with tap and 2-beat hold
placement), validates drafts live with save blocked while
invalid, edits judgement windows through `setDatabase`, and
previews the procedural music — all writes through M0 only
(browser E2E: grid click adds a note, Save revision 1→2,
API state 87→88 notes; invalid timing draft marked and save
blocked with zero state change).

**VERIFIED (player HUD + exported-player playthrough,
SwiftShader):** both samples settle in the exported player
under autoBot with judgement hash, play hash, and
settlement id byte-identical to the Node reference
(Ember `0be21933bf8a…`, Frost `2257f37f2c4f…`; RHY-17).
A manual frame-rate playthrough (autoBot stripped) drives
the real keyboard path: Start through M0, falling notes
rendered mid-play, CDP keyboard strikes land inside the
judgement window (final run: 8 hits — 6 Perfect, 1 Great,
1 Good — with an adaptive strike lead), and the judgement
readout shows grade/direction. Manual inputs are stamped
on the logical song clock via a wall-clock anchor with
catch-up advance and a timer-driven advance tick, so input
timing stays accurate at low frame rates while the
recorded input log remains the sole judgement truth
(runtime unit test + RHY-17 manual section).

**NOT VERIFIED — networked/competitive rhythm:** no G13
integration sample exists for rhythm; competitive maturity
is capped by G13 integration maturity and G4/G5 evidence
(AC-T25/T26) is not borrowed (TD-048(1)).

**NOT VERIFIED — GPU/real-device performance:** all browser
evidence is SwiftShader on a shared VM; RHY-16 numbers are
a CONTAMINATED order-of-magnitude baseline, not a frame
rate claim (TD-048(5)).

Music is procedural synthesis from the chart seed
(`musicKind: 'procedural-synth'`), labelled as such in the
manifest, guide, samples, and HUD data model; no recorded
or commercial audio is claimed (TD-048(2)).

## What was built

### engine-core rhythm core (`packages/engine-core/src/rhythm.ts`, zero DOM/Three)

Integer microseconds everywhere; charts in `beatMilli` /
`bpmMilli`. Beat→µs uses BigInt rational arithmetic with
deterministic half-up rounding so Node and browser agree
bit-for-bit; stops shift beats strictly after the stop
beat. `RhythmChart {id, title, lanes 1..8, timing[]
(first at beat 0, strictly increasing), stops[], notes[]
(tap|hold with endBeatMilli), lengthBeatMilli, difficulty,
musicKind: 'procedural-synth', musicSeed}`; database
`{charts[], rules}` with windows perfect<great<good (µs),
scores 300/200/100, health start/max/miss penalty/gains.
Judgement: nearest unmatched down in window (tie → earlier
note); inclusive windows (`|delta| ≤ perfectUs` is
Perfect); signed `deltaUs` (early negative); hold head+tail
(early release = tail Miss at release; in-window release
judged by `|upT − endT|`; held-through = Perfect tail);
Miss at window close; health ≤ 0 fails and truncates.
`judgeChart` returns finalized judgements only; the session
recomputes wholesale per M0 batch so incremental ≡ one-shot
≡ replay by construction. Deep validation
(`validateRhythmChart` / database validation) rejects
overlaps, out-of-range lanes, non-increasing timing,
invalid holds, and forged play/settlement state with named
`RHY_*` refusals and zero state change.

### M0 commands (6 `rhythm.*`, all `scene.edit`, DETERMINISTIC)

`rhythm.setDatabase`, `rhythm.upsertChart`,
`rhythm.deleteChart`, `rhythm.startPlay`,
`rhythm.sessionStep`, `rhythm.abandonPlay`. Authority state
lives at `settings.rhythm {enabled, database, playSeq,
play|null, settlements[]}`. Settlement exactly-once:
`settlementId = sha256(chartId|playSeq|inputHash)`; scene
load recomputes judgements + settlement and refuses forged
state (`RHY_SETTLEMENT_FORGED` / `RHY_STATE_FORGED`).

### `@aether/rhythm` (new package)

`samples.ts` (Ember Beat: 140→152 BPM lift, 4 lanes;
Frost Waltz: 90 BPM 3/4 with a 1.5s stop; zero shared ids;
`musicSchedule` / `renderMusicPcm` / `musicPcmHash` —
browser-safe Uint8Array hashing), `bot.ts` (seeded
deterministic bot), `view.ts` (`buildRhythmView` — HUD
projection with no authoritative internals), `save.ts`
(SHA-256 save slice with named `RHY_SAVE_*` refusals and a
database fingerprint).

### Runtime (`RhythmSession` in `@aether/runtime`)

In-process M0 executor via `RtsSessionPersistence`, 5000µs
ticks, M0 batches at bounded cadence (due inputs / every 10
ticks / song end); snapshot carries pending scheduled
inputs so restore continues hash-identically; `replay()`,
`runRhythmBot()`, `isRhythmScene()`. Wired into
`game-runtime.ts` (`rhythmState` / `rhythmHudView` /
`rhythmPump` / `rhythmStart` / `rhythmInput` /
`rhythmMusic`, `settings.autoBot='rhythm'` bot, save-slice
export/import) and `game-state.ts` (`SaveData.rhythm`).
Manual input stamping uses a wall-clock anchor
(`anchorTimeUs + wall elapsed`, clamped to the session
clock) and `step()` advances with wall-anchored catch-up
(capped at 2s per step, anchor reset beyond that), so the
song tracks real time even when M0 submits are slow; the
stamped `tUs` enters the input log verbatim, keeping
judgement/replay determinism intact.

### Player

`apps/player/src/rhythm-ui.ts`: falling-note lanes,
judgement line, combo/score/health, early/late readout,
chart select + Start, settlement screen; keys D F G H J K L
plus pointer lanes; WebAudio synth from `musicSchedule`
(presentation only — judgement never reads the audio
clock); generic shell HUD hidden during rhythm play;
judgement readout hidden while the settlement screen shows.

### Editor

`apps/editor/src/RhythmPanel.tsx` (tab `rhythm`): chart
list, draft editing (title/difficulty/lanes/length/seed),
BPM timing rows, stop rows, note grid (click = tap,
Shift+click = 2-beat hold, 500 milli-beat rows), live
`validateRhythmChart` with save blocked while invalid,
judgement-window editing via `setDatabase`, WebAudio
preview, play-state readout. i18n parity maintained
(editor en/zh-CN 1766/1766; player en/zh-CN/de 255 each).

### Samples

`tools/build-g10-sample.mts` builds
`samples/g10-rhythm/{ember-beat,frost-waltz}/scenes/scene1.json`
through M0 `rhythm.setDatabase` with
`settings.autoBot='rhythm'`, `settings.rhythmChart`, and
stage/backdrop/sun entities. Both samples clear under the
bot and in the exported player (RHY-09/RHY-10/RHY-17).

## Verification evidence

- Unit: engine-core rhythm core 24/24
  (`packages/engine-core/test/rhythm.test.ts`), commands
  7/7 (`rhythm-commands.test.ts`; U2 total 31/31),
  `@aether/rhythm` 11/11, runtime session 7/7
  (`packages/runtime/test/rhythm-session.test.ts`, incl.
  wall-anchor stamping + catch-up). Bot/session tests carry
  explicit 60s budgets for M0 submit cost on the shared VM;
  assertions unchanged. One runtime run exited 1 from the
  known vitest RPC `onTaskUpdate` timeout class with all
  7 tests passed (recorded, not hidden).
- E2E `tests/e2e-g10-rhythm.mts`: RHY-01..16 ALL PASS
  (158 assertions; evidence
  `docs/evidence/g10/e2e-g10-rhythm.json`), plus RHY-18
  maturity-registration assertions (manifest rhythm
  section, competitive/GPU NOT VERIFIED, anticheat
  detection PARTIALLY VERIFIED per #45, guide ch.26 lines).
- Browser E2E `tests/e2e-g10-browser.mts` (RHY-17):
  cross-runtime judgement/play/settlement hashes verbatim
  for both samples; settlement latched exactly once;
  manual keyboard playthrough hits inside the window;
  editor panel flow against the live backend. Screenshots
  `docs/evidence/g10/g10-01..06*.png` (settlement, manual
  play, editor panel visually inspected).
- Manifest: `generate-capability-manifest.mts --check`
  clean (117 commands, 34 components, 64 nodes, 122
  routes); `verify-agent-guide.mts` OK (28 files). The
  regeneration also corrects the stale anticheat-detection
  registration on the mainline (VERIFIED → PARTIALLY
  VERIFIED with #45 downgrade limits; the mainline manifest
  still said VERIFIED before this regen). MCP tool catalog
  regenerated for 117 commands (manifest sha256
  `245356b576c9…`); mcp-server 23/23.
- Typechecks clean: engine-core, rhythm, runtime, editor,
  player.
- Regression (2026-12-08, shared VM under load): engine-core
  530/530, runtime 143/143 (exit 1 from the known vitest
  RPC `onTaskUpdate` class, all tests passed), rhythm
  11/11, mcp-server 23/23; E2E g1/g2/g3/g4/g5/g8/g13/g14/
  m34/vn ALL PASS (vn first run failed `spawn chromium
  ENOENT` — missing CHROME env in the harness invocation,
  rerun with CHROME set PASS). G6 E2E: three full-attempt
  runs hit harness timeouts inside VOX-14 baseline
  attempts with zero check failures (~700 checks each);
  final run with `G6_VOX14_ATTEMPTS=1` (the documented U6
  append practice; attempts appended to evidence, never
  deleted) ALL G6 E2E CHECKS PASSED. G10 touches no voxel
  code paths; the only shared surface is the runtime
  `step()` rhythm-branch refactor, covered by the runtime
  suite and the G6 session checks above.

## Bridge #29 G10 requirements, item by item

- Audio/logic clock separation: judgement is a pure
  function of chart + rules + input log on the logical
  timeline; WebAudio playback is presentation only and is
  never read by judgement (RHY-01..06, RHY-17 hash
  equality across runtimes with different audio paths).
- Judgement windows: inclusive Perfect/Great/Good/Miss
  with ±1ms boundary correctness (RHY-01), early/late
  signed deltas (RHY-02).
- Chart format: BPM segments, stops, tap/hold, lanes,
  difficulty (RHY-04 speed change, RHY-05 stop segment).
- Deterministic judgement: same input log → same
  judgement sequence + settlement hash, Node/browser
  verbatim (RHY-06 replay, RHY-17 cross-runtime).
- Input-latency calibration: explicit `calibrationUs`
  offset; injected known offset shifts judgements by
  exactly the calibration value (RHY-11).
- Replay consistency: input-log replay reproduces the
  live play hash (RHY-06, session tests).

## Bridge #45 constraints

M0/WAL authority (all rhythm writes via 6 M0 commands;
SIGKILL recovery RHY-13), determinism (above), save/restore
(M18/M28 exact restore RHY-12; save-slice integrity
RHY-14), resource release (session dispose + snapshot
pending-input ownership; no leaked executors in E2E
teardown), cross-runtime consistency (RHY-17). G13
boundaries not weakened: no rhythm code touches anticheat
paths; competitive rhythm registered NOT VERIFIED; the
manifest anticheat-detection entry is corrected to
PARTIALLY VERIFIED per #45 (RHY-18 asserts it).

## G10 hard failures (specialized)

- Judgement depends on audio playback clock → cross-runtime
  inconsistency: **not triggered** (pure logical-timeline
  judgement; RHY-17 hashes verbatim).
- Judgement-window boundary errors: **not triggered**
  (RHY-01 ±1ms edges).
- Replay inconsistency: **not triggered** (RHY-06).
- Duplicate/forged settlement accepted: **not triggered**
  (RHY-07 exactly-once + forged refusal; RHY-08 forged
  chart deep-validation refusal with zero change).
- M0 bypass: **not triggered** (all writes via commands;
  editor/player flows commit through M0, revisions
  asserted).
- Deleted failure records / weakened assertions: **not
  triggered** (failure records below retained; assertion
  changes documented with reasons).
- Unverified labelled VERIFIED: **not triggered**
  (RHY-18 registration assertions).
- Procedural music passed off as recorded/commercial
  audio: **not triggered** (`musicKind:
  'procedural-synth'` in data, manifest, guide).

### HF-01…10

No hard failure triggered: no data corruption, no
WAL/recovery invariant violation (RHY-12/RHY-13), no
permission escalation (all commands `scene.edit`), no
single-writer loss, no security-boundary bypass, no
irreversible destruction, no ADR contradiction. Forged
state fails closed at load and at save import.

## Special tests RHY-01…18

RHY-01 window boundaries ±1ms + tie-break; RHY-02
early/late direction + combo/score/health; RHY-03 hold
head/tail (early release, in-window release, held-through);
RHY-04 stream + BPM speed-change segment; RHY-05 stop
segment clock shift; RHY-06 input-log replay judgement
sequence + hash verbatim; RHY-07 settlement exactly-once +
forged settlement refusal; RHY-08 forged chart deep
validation refusal, zero state change; RHY-09 Ember Beat
bot clear; RHY-10 Frost Waltz bot clear (3/4 + stop);
RHY-11 calibration offset exactness; RHY-12 M18/M28 exact
restore (incl. permission-epoch re-grant via legitimate M0
path); RHY-13 SIGKILL WAL recovery; RHY-14 save-slice
tamper/incoherence refusals (defense-in-depth: re-signed
hashes still refused by coherence check); RHY-15
abandon/restart + playSeq monotonicity; RHY-16 perf
baseline (judge recompute median 0.08ms, session tick
median 0.82ms, validity CONTAMINATED — baseline only, no
rate claim); RHY-17 cross-runtime browser equality +
manual play + editor panel; RHY-18 maturity registration.
Per-test evidence: `docs/evidence/g10/e2e-g10-rhythm.json`,
`docs/evidence/g10/e2e-g10-browser.json`, screenshots
`g10-01..06`.

## Failure records (kept, not hidden)

1. Sample charts initially had same-lane overlaps (Ember
   hold vs tap; Frost hold spanning a bar) → generator
   fixed (hold bars skip conflicting taps; Frost hold
   within-bar; random tap avoids the hold lane).
2. Save-slice test horizon bug (inputs beyond horizon
   silently rejected, return ignored) → test fixed to
   check `stepped.ok` + 3.0s horizon.
3. Session per-tick M0 submits too slow (148s) →
   bounded-cadence batching (due inputs / 50ms / song end);
   judgements unchanged by construction.
4. Snapshot/restore hash mismatch: test double-fed inputs
   after restore → snapshot now carries `pending`; test no
   longer re-feeds (stronger assertion).
5. `rhythmPlayHash` was key-order sensitive → canonical
   sorted-key hashing (U4); restoreVersion/save-slice
   restores now match.
6. RHY-14 incoherence case initially hit the TAMPERED
   layer → test re-signs both hashes so the coherence
   check is what refuses (defense-in-depth verified).
7. RHY-12 M28 restore-new: clean permission epoch by
   design → E2E re-grants via `grantPermission`
   (legitimate M0 path, not a bypass).
8. Browser manual-play section took several runs to make
   honest (all retained): bot mid-play asserts are
   unobservable via CDP polling (bot settles in ~1–2s
   wall) → mid-play evidence moved to the manual
   frame-rate flow; freezeShot timed out 3× → plain
   capture. Manual strikes then missed for three stacked
   reasons, diagnosed with session diagnostics
   (pendingInputs/pendingTUs/anchor age): (a) inputs were
   stamped at the last frame-advanced session time
   (frame quantization, up to ~200ms error at SwiftShader
   frame rates) → wall-anchor stamping; (b) the song
   clock advanced by frameDt per frame and fell behind
   wall time behind slow M0 submits (slow-motion timeline,
   stamps landing ahead of the committed horizon) →
   wall-anchored catch-up advance + adaptive submit
   cadence (one cadence submit per advance; judgement
   outcomes cadence-independent); (c) the headless
   compositor stalled rAF for seconds at a time, freezing
   the frame-driven advance while wall time moved on →
   timer-driven `rhythmTimerTick` (50ms host timer; the
   2s catch-up cap still pauses the song on long stalls).
   A further run failed because setup-latency misses
   drained health to a fail before the strike phase
   (inputs then correctly stop committing — the play is
   over) → the manual fixture raises health (input-path
   test; fail balance covered by RHY-02). Final manual
   evidence: CDP keyboard strikes with an adaptive lead
   (adjusted from each stamped input delta) land 8 hits
   (6 Perfect / 1 Great / 1 Good) inside the window;
   wall-anchor + catch-up covered by a runtime unit test.
9. `musicPcmHash` used Node `Buffer` → replaced with
   `sha256Hex(new Uint8Array(...))` (browser-safe; hash
   values changed, only ember≠frost asserted).
10. Screenshot defects: settlement/judgement text overlap,
    generic shell HUD clutter during rhythm play, editor
    panel below the fold → UI/E2E fixes (hide judgement
    readout under settlement, hide shell HUD ids during
    rhythm play, scroll panel into view) and re-shot.
11. Manifest schema lacked the `rhythm` property →
    schema extended; guide verifier lacked rhythm/anticheat
    error-code spreads → verifier extended (same pattern as
    prior modules). One runtime test run exited 1 from the
    known vitest RPC `onTaskUpdate` timeout class with all
    tests passed.
12. Regression harness incidents (not product failures):
    G6 E2E hit 900s/2400s harness timeouts inside VOX-14
    baseline attempts three times under VM load (zero
    check failures each run; final `G6_VOX14_ATTEMPTS=1`
    run ALL PASS); one regression loop died in a runtime
    restart mid-G6 and was rerun; VN E2E first run failed
    `spawn chromium ENOENT` (CHROME env missing in the
    invocation), rerun PASS; MCP catalog drift (AI-12)
    after the manifest regen → catalog regenerated,
    mcp-server 23/23. RHY-18 first run failed 3
    registration assertions on needle wording (manifest
    area names vs assertion substrings) → assertions
    aligned to the registered text, rerun ALL PASS.

## Residuals (TD-048)

(1) Networked/competitive rhythm NOT VERIFIED pending a
G13 rhythm integration sample. (2) Recorded-audio charts
unsupported (procedural synth only). (3) Hold-body tick
judgements, mine/scratch notes, intra-segment tempo ramps
unsupported. (4) Device-measured touch/audio latency
calibration NOT VERIFIED (declared offset only).
(5) Perf baseline CONTAMINATED; sessionStep M0 submit cost
(full-state hash per batch) unoptimized. (6) Editor grid
half-beat placement + fixed 2-beat hold length. All OPEN.

## Maturity registration recommendation

Register G10 as: single-player rhythm runtime **VERIFIED**
(software path), local autoBot **VERIFIED**, editor chart
authoring **VERIFIED**, player HUD + exported-player
playthrough **VERIFIED** (SwiftShader), networked/
competitive rhythm **NOT VERIFIED** (pending G13
integration), GPU/real-device **NOT VERIFIED**; recorded-
audio charts, hold-body ticks, mine/scratch notes, tempo
ramps **UNSUPPORTED**. TD-048 sub-items all OPEN. Awaiting
bridge #46 adjudication; on PASS, merge per the 2.3.0
pipeline and proceed to G15-A design-first (per #42:
technical design + implementation plan before main
implementation), then the 2.3.0 release gate.
