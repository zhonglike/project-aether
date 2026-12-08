# 26 · Rhythm Games (Charts, Deterministic Judgement, Calibration, Replay)

Aether's rhythm module is a **deterministic, logical-clock**
rhythm game core: charts are data (BPM timing segments, stop
segments, tap/hold notes on 1–8 lanes), judgement is a pure
function of the chart timeline plus the recorded input log,
and every play change is written through M0 commands. The
audio you hear is a presentation layer — procedurally
synthesized from the chart and scheduled from the same
logical timeline — and it **never** feeds judgement. That
separation is the binding design rule (bridge #29): a bot run
in Node and in the browser produces byte-identical judgement
hashes, and an input log replays to the identical judgement
sequence every time.

Music in the shipped samples is **procedurally synthesized**
(`musicKind: 'procedural-synth'`). It is not recorded audio
and must not be presented as a human performance or a
commercial recording.

## When to use it

- Rhythm/music games with falling-note lanes, judgement
  windows (Perfect/Great/Good/Miss), combo/score/health, and
  a settlement screen.
- Author charts in the editor RhythmPanel (BPM/stop editing,
  click-to-place note grid, judgement-window editing, synth
  preview) or as data through the M0 commands below.
- Use `settings.autoBot='rhythm'` for deterministic demo/test
  playthroughs (seeded bot; the exported player clears both
  samples under it).

## Core model (binding)

- **Integer microseconds everywhere.** Charts are authored in
  beats (`beatMilli` = beat×1000, `bpmMilli` = BPM×1000);
  beat→µs mapping uses exact rational arithmetic with
  deterministic half-up rounding, so Node and browser agree
  bit-for-bit. Stop segments add their duration to every beat
  strictly after the stop beat.
- **Judgement is a pure function.** `judgeChart(chart, rules,
  inputs, calibrationUs, horizonUs)` returns only finalized
  judgements (window closed at the horizon). Sessions
  recompute wholesale at each M0 step, so incremental play,
  one-shot judging, and replay of the same input log produce
  the identical judgement sequence and hash.
- **Windows are inclusive.** `|delta| ≤ perfectUs` is
  Perfect, `≤ greatUs` Great, `≤ goodUs` Good; beyond the
  Good window the note is a Miss at window close. Early hits
  carry a negative `deltaUs`, late hits positive. Matching is
  nearest unmatched down in the lane (ties go to the earlier
  down). Holds judge head and tail separately: early release
  is a tail Miss at the release time, release inside the
  window is judged by `|upT − endT|`, holding through is a
  Perfect tail.
- **Calibration is explicit.** Judged time = raw input time +
  `calibrationUs`, recorded on the play at `rhythm.startPlay`
  (bounded to ±500 ms). Injecting a known device delay and
  compensating with the opposite calibration reproduces the
  baseline judgements verbatim (RHY-09).
- **Settlement is exactly once and recomputed.** The
  settlement id binds chart + play sequence + input-log hash;
  it is appended once when a play clears or fails. Scene load
  recomputes judgements and settlement end to end — forged
  settlements or judgement grades fail closed
  (`RHY_SETTLEMENT_FORGED` / `RHY_STATE_FORGED`).
- **Authority is M0.** Six `rhythm.*` commands (all
  `scene.edit`, DETERMINISTIC): `rhythm.setDatabase`,
  `rhythm.upsertChart`, `rhythm.deleteChart`,
  `rhythm.startPlay`, `rhythm.sessionStep` (monotonic step,
  non-decreasing horizon, inputs non-decreasing and never
  beyond the horizon), `rhythm.abandonPlay`. Rejected
  commands leave the state hash unchanged.

## Authoring a chart

A chart (`RhythmChart`) carries: `id`, `title`, `lanes`
(1–8), `timing` (segments `{beatMilli, bpmMilli}`, first at
beat 0, strictly increasing), `stops`
(`{beatMilli, durationUs}`), `notes`
(`{id, lane, beatMilli, kind: 'tap'|'hold', endBeatMilli?}`),
`lengthBeatMilli`, `difficulty`, `musicKind:
'procedural-synth'`, `musicSeed`. Validation is deep:
same-lane overlaps (including hold bodies), duplicate note
ids, out-of-range lanes, hold end ≤ start, and malformed
timing are all refused with `RHY_CHART_INVALID` and zero
state change. Rules (`RhythmRules`) set the three windows,
per-grade scores, and health start/max/miss-penalty/gains;
inverted windows refuse with `RHY_DATABASE_INVALID`.

In the editor, open the **Rhythm Charts** panel: create the
sample database if the scene has none, pick or create a
chart, edit BPM/stop segments, click grid cells to place
notes (Shift+click for a 2-beat hold), preview the synth
music, and Save — the draft validates live and the save is
blocked while invalid.

## Playing

The player HUD renders only `buildRhythmView` output
(falling notes, judgement line, combo, score, health,
last-judgement grade with early/late direction, settlement
screen). Keys D F G H J K L ; (or pointer on lanes) stamp
inputs with the session logical clock. The view carries no
authoritative internals — no input log, judgement hash, or
settlement id. Health reaching zero fails the play and
truncates judgements at the fail point; clearing requires
surviving to chart end + Good window.

## Saves, replay, recovery

- `RhythmSession.snapshot()/restore()` carries the
  authoritative world, play hash, and scheduled-but-undue
  inputs; restore verifies payload hash + play hash + deep
  validation before swapping executors, and a restored run
  continues with identical future judgements.
- The save slice (`encodeRhythmSaveSlice`) adds a SHA-256
  integrity envelope and a database fingerprint; tampering
  refuses by name (`RHY_SAVE_INTEGRITY_MISMATCH`,
  `RHY_SAVE_DATABASE_MISMATCH`, `RHY_SAVE_INCOHERENT`, …).
- M18 `scene.restoreVersion` and M28 backup restore-new
  recover a mid-play scene hash-exactly, and SIGKILL recovery
  replays the WAL to the last committed step (RHY-12/13).

## Maturity registration (binding)

- **Single-player rhythm runtime VERIFIED** (software path):
  chart model, deterministic judgement, calibration, replay,
  settlement exactly-once, M0 authority, M18/M28 exact
  restore, SIGKILL recovery, save integrity — RHY-01..16.
- **Local autoBot VERIFIED**: the seeded bot clears both
  samples through the player M0 path; browser judgement hash
  == Node judgement hash on both samples (RHY-17).
- **Editor authoring VERIFIED**: RhythmPanel chart edits
  commit through M0 with revision evidence; invalid drafts
  are marked and blocked (RHY-17 editor section).
- **Player HUD + exported-player playthrough VERIFIED under
  SwiftShader**, including manual keyboard play at frame
  rate.
- **NOT VERIFIED — networked/competitive rhythm**: no
  networked rhythm implementation and no G13 rhythm
  integration sample exist yet. G4/G5 LAN-host integration
  evidence must not be borrowed. Competitive rhythm
  maturity stays NOT VERIFIED until a G13-gated rhythm
  integration sample passes.
- **GPU/real-device NOT VERIFIED**: all rendering evidence is
  SwiftShader headless Chrome; the judgement perf baseline
  (RHY-16) is a shared-VM order-of-magnitude measurement
  with contamination labelling, not a frame-rate claim.
- Cross-runtime hash equality was measured byte-identical
  between Node and browser SwiftShader runs of both samples;
  that measurement does not extend to a claim of
  byte-identical determinism on other CPUs/engines (not
  established).

## Unsupported / not implemented

- Recorded-audio charts (music is procedural synth only;
  loading commercial/recorded tracks is not implemented).
- Networked/competitive rhythm, leaderboards, ranked play.
- Long-note tick judgements inside a hold body (head+tail
  only), mine/bomb notes, lane-changing/scratch notes,
  tempo ramps within a segment (segments are step changes).
- Same-screen multiplayer; real-device touch latency
  calibration measurement (calibration offset is a declared
  value, verified by injected-offset equivalence, not by
  device measurement).

## Evidence

- `tests/e2e-g10-rhythm.mts` RHY-01..16 →
  `docs/evidence/g10/e2e-g10-rhythm.json`
- `tests/e2e-g10-browser.mts` RHY-17 →
  `docs/evidence/g10/e2e-g10-browser.json` + screenshots
  `g10-01..06`
- Unit: `packages/engine-core/test/rhythm*.test.ts`,
  `packages/rhythm/test/`, `packages/runtime/test/rhythm-session.test.ts`
- Report: `docs/G10_REPORT.md`; plan: `docs/G10_PLAN.md`
