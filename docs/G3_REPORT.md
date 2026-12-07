# G3 Report — Skeletal Animation (2.3.0 module 1)

- Module: G3 (glTF skeletal animation), first game-type module of 2.3.0
- Branch: `g3-skeletal-animation`, base `dfae4ac`
- Commits: `98fbdfe` (U1–U4) + U5/U6 commit (this report; SHA recorded in state files)
- Review: bridge #32 (pending at report time; parent agent sends it)
- Date: 2026-12-07

## Capability claim

**Skeletal animation: VERIFIED within the software-render scope.**
glTF skinning, multi-clip playback/switching, crossfade blending,
parameter-driven state machines, time control, root motion, ECS/M0
integration, asset-pipeline validation, editor preview, a playable
sample, and a second-hierarchy reuse scene are all covered by
reproducible tests below.

**GPU real-device rendering: NOT VERIFIED** (VM has no GPU; all
rendering evidence is SwiftShader software WebGL2 in headless
Chrome). Software-render verification is never presented as GPU
verification.

## What was built

### `@aether/animation` (new package, zero DOM/Three)
- `AnimatorRuntime`: deterministic state machine runtime — parameters
  (float/bool/trigger), conditions (`> >= < <= == !=`, AND-combined,
  `*` wildcard), exitTime gating, crossfade weights summing to 1,
  trigger consumed only when its transition fires, non-loop clamp +
  `finished`, loop-aware unwrapped root-motion integration,
  snapshot/restore, transition history.
- `inspectGltfAnimation`: structural glTF validation — skin joint
  bounds, inverse-bind-matrix presence/type/count, JOINTS_0/WEIGHTS_0
  pairing, joint-index bounds, weight normalization, channel
  sampler/target/path validity, input/output count match, monotonic
  keyframe times. Defects are named errors, never silent.
- CPU skinning math (`computeBoneMatrices`, `skinVertex`) used as
  numeric evidence against deformation-class defects.

### engine-core (zero Three/DOM preserved)
- Serializable `Animator` component (stateMachine, clip,
  currentState, parameters, playing, speed, rootMotion).
- Four M0 commands, all `scene.edit`-gated and DETERMINISTIC:
  `animation.setStateMachine` (validates; illegal machines rejected
  with the named defect; null clears), `animation.setState`,
  `animation.setParameter` (type-checked), `animation.setPlayback`.
- Capability manifest regenerated: 51 commands, 20 components
  (`tools/generate-capability-manifest.mts --check` OK;
  `tools/verify-agent-guide.mts` OK).

### Renderer
- `SkeletalAnimator`: assets load once; each entity gets its own
  `SkeletonUtils.clone` + `AnimationMixer` (fixes a pre-G3 defect
  where one mixer on the cached object left plain clones unanimated
  and shared skeletons). Definition-only rebuild signature;
  per-frame presentation fields applied incrementally. External-blends
  mode mirrors game-runtime blends in the player. Preview overrides
  (play/pause/speed/seek/force-state/params) are local-only and never
  write authoritative state. Detach stops actions, uncaches the
  mixer root, disposes geometry/materials/skeleton; unload detaches
  users first. Counts exposed for dangling-reference tests.

### Asset pipeline (M2)
- GLB/glTF import runs `inspectGltfAnimation`; skin/clip defects are
  import errors. Metadata records `animationClips`, `skinsDetail`,
  `skinnedPrimitives`, `jointCount`, `hasRootMotion`. License gate
  unchanged.

### Runtime / player
- Game runtime builds an `AnimatorRuntime` per animated entity
  (player avatar from the PlayerStart entity's model+Animator;
  NPCs/props from authored components). Player parameters
  `speed/grounded/verticalVelocity` + `jump` trigger; NPC `speed`
  from movement delta. Presentation fields written into the render
  scene each fixed step. Root-motion drive (opt-in
  `settings.rootMotionDrive`) scales locomotion speed by the clip's
  root speed, clamped 0.25–3×. Missing clip metadata is an explicit
  recorded error, never a silent fallback.
- Player resolves exported assets (`assets/index.json`, written by
  build-export) and passes inspected clip metadata to the runtime.

### Editor
- Animation panel: clip list with preview/set-clip, play/pause/
  speed/seek preview controls, blend weights, state list with
  preview/set-state, transitions, parameter sliders/toggles,
  add-Animator, build-state-machine-from-clips, authored
  play/pause + root-motion toggle (all authored changes via M0).
  zh/en i18n keys (`panel.animation`, 32 `anim.*` keys, parity
  maintained).

### Sample + reuse (`samples/g3-animation/`)
- Original procedural assets generated in-repo
  (`tools/generate-g3-characters.mts`, deterministic, SHA-256 in
  `assets/manifest.json`): hero (16 joints, idle/walk/run/jump/fall)
  and robot (12-joint quadruped, idle/walk). No external assets.
- Playable slice: third-person hero with locomotion state machine,
  collect 3 crystals, reach the goal; patrolling robot NPC;
  root-motion drive on. Reuse scene: robot avatar + hero NPC patrol
  (second hierarchy, same framework). Perf scene: 24 heroes.

## Acceptance against bridge #29 G3 clauses

| #29 clause | Evidence | Result |
| --- | --- | --- |
| glTF skin/joints/inverse-bind | `inspectGltfAnimation` unit tests (valid, truncated, IBM mismatch, joint OOB); CPU skinning: bind-pose identity, 90° arm swing tip (0,1,1), blended weights | PASS |
| Multi-clip switching | Runtime tests + sample playthrough idle→walk→run→jump→fall→idle | PASS |
| Blending / state machine | Crossfade weight-sum tests; exitTime gating; trigger consume-on-fire; editor preview param drives idle→walk→run in browser E2E | PASS |
| Time control | Pause/speed/seek tests; editor preview controls | PASS |
| ECS lifecycle consistency | Clone independence (A runs, B idle); detach/unload → zero mixers/assets; reload-after-unload fresh; scene-switch NPC cleanup in runtime tests | PASS |
| M0-routed state changes | engine-core animation tests: illegal machine rejected, permission gate (viewer without scene.edit rejected), undo restores, WAL recovery consistent | PASS |
| No dangling refs after unload | E2E unload assertions (mixer/asset counts 0) | PASS |
| Multiple hierarchies/characters | Hero 16-joint biped + robot 12-joint quadruped; reuse scene robot avatar + hero NPC completes quest | PASS |
| Playable-clear sample | Headless playthrough + exported-player browser run (`?auto=win`): quest 3/3, goal reached; screenshot `g3-01-player-win.png` | PASS |
| Reuse verification | `buildReuseScene` E2E section | PASS |
| Fault verification | Corrupt/truncated GLB named errors; missing clip `moonwalk` explicit runtime error, runtime keeps running; illegal SM rejected at M0; M18 `scene.restoreVersion` restores Animator state/params + hash equality; M28 BackupStore create/restore with animated scene | PASS |
| Guide chapter | `docs/ai-authoring/17-skeletal-animation.md`; manifest + guide verification OK | PASS |
| Performance baseline | 24 heroes SwiftShader: avg frame 23.93 ms, p95 69.8 ms, 178 draws (`docs/evidence/g3/perf-baseline.json`) — software-render baseline only | PASS (scope-labeled) |
| VN/3D-adventure regression | visual-novel 42/42, runtime 54/54, engine-core 257/257 (this run), modeling 54/54, build-export 20/20, localization 18/18 | PASS |

## Test evidence (2026-12-07, exit codes recorded)

- `pnpm --filter @aether/animation test` — 18/18 passed
- `pnpm --filter @aether/engine-core test` — 257/257 passed (17 files)
- `pnpm --filter @aether/renderer test` — 13/13 passed; typecheck exit 0
- `pnpm --filter @aether/asset-pipeline test` — 20/20 passed
- `pnpm --filter @aether/runtime test` — 54/54 passed (4 files)
- `pnpm --filter @aether/modeling test` — 54/54 passed
- `pnpm --filter @aether/build-export test` — 20/20 passed
- `pnpm --filter @aether/visual-novel test` — 42/42 passed
- `pnpm --filter @aether/localization test` — 18/18 passed
- Editor/player/animation typecheck — exit 0; editor build OK
- `tsx tests/e2e-g3-animation.mts` — ALL PASS
  (`docs/evidence/g3/e2e-g3-animation.json`)
- `tsx tests/e2e-g3-browser.mts` — PASS, exit 0 (player playthrough,
  perf baseline, editor panel; screenshots g3-01/02/03)
- Manifest `--check` OK (51 commands / 20 components / 64 nodes /
  117 routes); `verify-agent-guide` OK

## Hard-failure checklist (HF-01…HF-10 + G3-specific)

- Bone-matrix deformation/misalignment: **none** — CPU skinning
  verified numerically (bind identity, known rotations); renderer
  bone motion measured (footL moved 0.794 m during walk).
- Unrecoverable switch pollution: **none** — crossfade/trigger/
  exitTime tests; preview-vs-authored sync defects found during E2E
  were fixed (preview params win while active; authored state
  re-applied only on change) and re-verified.
- Resources referenced after unload: **none** — counts asserted 0.
- Animation state bypassing M0: **none** — authored state only via
  the four commands; preview is presentation-local; runtime
  presentation fields live in the render scene copy, not the
  authoritative scene.
- HF-01…HF-10: no instance triggered. Failure records below are
  retained, not deleted (HF-08).

## Failure records (retained)

- engine-core full suite earlier in the session: 9 failed / 248
  passed under load (vitest RPC `Timeout calling "onTaskUpdate"`
  class + one test-side undo-API misuse, fixed). Final run 257/257.
  TD-026 remains OPEN; full-suite green is not claimed as a standing
  property.
- asset-pipeline PNG-thumbnail test failed once (`spawn
  google-chrome ENOENT` after the AETHER_CHROME candidate errored
  under parallel load); isolated rerun 20/20. Flake recorded.
- Browser E2E editor section failed repeatedly during development:
  import-response field shape, DOM `.click()` not reaching React
  handlers (fixed with real CDP mouse events), headless RAF
  throttling to ~1 Hz (fixed with anti-throttling Chrome flags +
  longer wait; each frame still carries real elapsed dt), preview
  params overwritten by authored syncs (fixed in renderer). Final
  run PASS.
- VM service restart mid-run killed one E2E attempt and dropped
  pnpm (reinstalled, 12.26.0). No data loss.

## Residuals / limits (TD-039)

- GPU real-device rendering NOT VERIFIED (SwiftShader only).
- Morph-target weights are not blended by the state machine
  (glTF morph animation channels play through Three's mixer only
  in direct-clip mode; SM blending covers transform tracks).
- Root-track detection uses the first skeleton joint's translation
  channels; multi-skin assets with several root tracks use the
  first detected track (documented in guide ch. 17).
- No retargeting, no IK, no additive layers (out of G3 scope).
- Root-motion drive clamp 0.25–3× is a tuning bound, not physical
  root-motion locomotion.
- Editor preview root-motion offset accumulates while previewing
  (seek re-centres it); authored scenes are unaffected.

## Evidence files

- `docs/evidence/g3/e2e-g3-animation.json` (sha256 b82e88ee…)
- `docs/evidence/g3/browser-summary.json` (34826cfb…)
- `docs/evidence/g3/perf-baseline.json` (ae5d42a6…)
- `docs/evidence/g3/g3-01-player-win.png` (d31f674b…)
- `docs/evidence/g3/g3-02-perf-24-heroes.png` (7a279705…)
- `docs/evidence/g3/g3-03-editor-animation-panel.png` (debd2a6b…)
- `samples/g3-animation/assets/hero.glb` (ee467197…),
  `robot.glb` (dc3f8528…)
- `docs/ai-authoring/17-skeletal-animation.md` (99862f0d…)
