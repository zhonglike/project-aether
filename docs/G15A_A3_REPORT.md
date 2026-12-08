# G15-A A3 Report — Native Runtime & Physics (non-lease)

Status: IMPLEMENTED+TESTED (Linux). Branch `g15-native-design`, baseline `5026e29` (#49 archive). Commits: `da9a733` (spike pre-registration), `6d40656` (ECS mirror + assets), `b4eb746` (TD-050), `821416d` (Rapier physics + spike + slices), plus this report's integration commit. Not pushed (GitHub credential still not landed). TS product code: zero changes (golden/spike harness scripts only). TS Core Host remains sole authority lease holder; Rust holds no standalone lease and writes no authority.

## 1. ECS mirror (aether-ecs) — authority boundary

- Write entries are sync-only: `EcsMirror::from_scene(&Value)` (via `aether_scene::validate_scene_typed`), `rebuild_from_scene`, `sync_to_scene` (incremental, same sceneId). All fields private; no spawn/despawn/set-component mutators exist. API-surface tests enforce a pub-fn allowlist and intercept mutator-style names.
- Incremental route = scene diff (dependency direction forbids consuming authority footprints: authority depends on ecs). Mirror `state_hash()` equals the authoritative scene stateHash after every sync; 12-step incremental chain matches full rebuild at every step (hash-proven projection, not a second authority).
- Handles: `EntityHandle(u32)`, 0 invalid, monotonic, never reused after despawn, all retired on scene switch; initial allocation in uuid lexicographic order (TS World uses insertion order; handles are local indices, difference documented in docs/g15a/ECS_MIRROR.md). uuid↔handle bidirectional, parent/children, component stores shaped like TS stores.
- Typed reads `transform()/collider()/rigidbody()` align field-by-field with the TS registry (defaults filled; wrong types named `VALIDATION_ERROR` with TS-identical messages).
- Lifecycle events for physics consumers: `MirrorEvent::{Spawned, Despawned, ComponentChanged, ParentChanged, MetaChanged}`, deterministic order, `drain_events()`; initial build emits the full set.
- Hierarchy fail-closed: dangling parent → `MIRROR_DANGLING_PARENT`, cycle → `MIRROR_PARENT_CYCLE`, whole batch rejected with mirror unchanged (stricter than TS World.fromScene's tolerate-as-null; rationale documented). entity.delete child reparenting matches TS commands.ts.
- Tests: 15 unit + 3 API-surface, all pass (rebuild-hash, incremental==rebuild, no-write-path, unknown component/field round-trip, delete-parent reparenting, dangling/cycle/scene-mismatch/handle-exhaustion named rejections).

## 2. Rapier Rust physics (aether-physics)

- **Version**: `rapier3d` **0.36.1** (crates.io latest stable at selection; f32), locked in Cargo.lock. TS side runs `@dimforge/rapier3d-compat` 0.21.0 whose engine baseline is Rapier 0.36.0 (WASM). Build fingerprint, features, and dependency licenses: docs/g15a/RAPIER_RUST.md + docs/g15a/THIRD_PARTY_LICENSES.md (186 packages, license check PASS; rapier3d/parry3d/nalgebra all Apache-2.0). Vendor updated; offline build verified by CI.
- PhysicsWorld mirrors TS semantics: init(gravity), build_from_scene (Collider/Rigidbody/Transform, heightfield terrain, Bridge deck), add_ground_plane, step_fixed 1/60 with event queue, step(frameDt) accumulator (0.25 cap), collision event drain with entity-pair mapping, get_transform, raycast, kinematic move + character controller (offset 0.01, autostep 0.55/0.2, slope 50°).
- RaycastVehicle mirrors TS vehicle.ts: DynamicRayCastVehicleController, +Z forward, steer sign, brake impulse conversion (brakeForce·brake·dt), negative-throttle dead-zone supplementary impulse, quadratic drag (6.0 @1200kg scaled), `rebind(world, tuning, bodyHandle)`.
- Physics builds from scene Value directly (same shape as TS buildFromScene); ECS-mirror event consumption is the documented interface point (ECS events landed in parallel; wiring mirror events into physics rebuild is A4 integration, recorded here honestly rather than claimed).

## 3. TS/Rust float-divergence spike (R-04)

Pre-registration committed before any run (`da9a733`, docs/evidence/g15a-a3/SPIKE_PREREGISTRATION.md); tolerances never widened. Full data: docs/evidence/g15a-a3/spike-comparison.md + traces/ (5 scenarios × 3 runs × 2 sides).

- Same-side determinism: all 15 TS runs and 15 Rust runs bitwise self-identical.
- **L0 (discrete outcomes): PASS everywhere** — resting contact-pair sets, box ordering, grounded-wheel counts, checkpoint-crossing order, collision event pair sequences (max step delta 0).
- **L1 (continuous): PASS everywhere with wide margin** — S1 max position deviation 0.00071 m (tolerance 0.02), S2 vehicle position 0.000000 m / speed 8e-6 m/s, S2b 0.00046 m, S3 0.00089 m (tolerance 0.05), S4 3600-step drift constant 2.05e-4 m (sleep-frozen, zero growth).
- **L2 (internals)**: solver iterations 4=4, final manifold counts equal (5/0/0/3/5), sleeping counts equal, raw event counts equal.
- Root cause: patch-level version difference (0.36.0 WASM vs 0.36.1 native) + platform float codegen (FMA contraction/SIMD lanes/transcendentals) producing ulp-level noise from the first sample (S2 step 30, suspension settling, pre-contact) — signature of same-algorithm/different-codegen, not solver or controller divergence. Discrete structure identical throughout. Limitation recorded: no separate Rust 0.36.0 build to split version vs codegen contributions; combined ceiling measured ≤9e-4 m.
- **Conclusion: within-tolerance equivalence (not bitwise)**. R-04 disposition recommendation: accept tolerance-band equivalence for cross-runtime replay/comparison (pre-registered L1 values, worst usage 13%); same-build snapshot continuity is bitwise on each side independently (TS TD-044(4), Rust §4 below) and unaffected; cross-runtime bitwise equality would require locked identical engine versions + Rapier enhanced-determinism build and a re-run to zero — current evidence does not justify that cost. Longer-horizon chaotic amplification (>3600 active-contact steps) needs retest before any longer cross-runtime replay claim. Recommendation awaits GPT/owner ruling; R-04 not self-closed.
- Failure record F1 retained (docs/evidence/g15a-a3/spike-failures.md): TS harness used a non-existent narrowPhase API; fixed as harness bug, re-run under identical tolerances.

## 4. Snapshot & restore (validate-then-swap)

- Envelope: envelopeVersion, rapierVersion, buildFingerprint, fixedDt, serialized Rapier sets (serde-serialize), entity↔handle maps, terrain/ground handles, app-layer state (vehicle tuning reference + input + body mapping, step count), checksum.
- Restore deserializes into a temporary world and validates every handle + checksum + version before swapping; failures are named (`PHYS_SNAPSHOT_CORRUPT`, `PHYS_SNAPSHOT_VERSION_UNSUPPORTED`, `PHYS_SNAPSHOT_HANDLE_UNRESOLVED`, `PHYS_RESTORE_VEHICLE_STATE_MISMATCH`) and leave the live world untouched.
- Verified: same-build restore continuity bitwise (restored continuation == uninterrupted run, events identical), handle-residue checks, corrupt/truncated/unknown-version fail-closed, SIGKILL-then-restore from envelope file, interrupted restore leaves live world intact. Rapier internal bytes are runtime-recovery material inside the envelope, never the permanent save format (authority saves remain A2 checkpoints).

## 5. Resource lifecycle (aether-assets)

- AssetStore with backend trait (in-memory now, file backend same interface): register/register_with_hash (sha256 contentHash, TS-identical; same-id different-bytes → `ASSET_HASH_MISMATCH`), load with refcounting + backend hash re-verification (failure = zero state change), generation handles (`ASSET_STALE_HANDLE` after unload, ABA-safe, slot retirement at generation ceiling).
- Scene leases: `load_scene_assets` all-or-nothing (hash conflicts pre-rejected, mid-load failure rolls back the batch), consuming `SceneAssetLease` (double-unload unrepresentable), `collect_scene_asset_refs` covers assetRef shapes + TS ASSET_FIELDS.
- Leak evidence: 1000 scene-level + direct load/release cycles → `live=0 refs=0 bytes=0 slots=3` (baseline 0/0/0, bounded slot reuse). A→B→A scene switching keeps shared assets (refcount 2→1, no wrongful unload).
- Boundary: runtime lifecycle only; license/publication governance stays on the authority path (M16 unchanged).

## 6. Three-slice reuse evidence

Same ECS-mirror + physics + snapshot stack, three runtimes (docs/evidence/g15a-a3/slices/):

- **A · 3D adventure** (`samples/g3-animation/play/scenes/scene1.json`, real sample scene): physics built from scene (static colliders + terrain grid; 3 dynamic probe crates injected as fixture, disclosed in evidence), 300 steps, snapshot at 150 → continuity bitwise, event continuation identical, terrain raycast OK.
- **B · Harbor Loop** (`samples/g5-racing/play/scenes/scene1.json`, harbor-balanced tuning): vehicle drives the south straight (+X at z=-45; first fixture drove into the south-curve wall — fixture fix recorded in evidence), 900 steps, checkpoint planes [0,50] crossed in order, groundedWheels=4, snapshot at 450 → continuity bitwise.
- **C · VN《潮汐信》** (A2 checkpoint scene): zero physics bodies, 60 harmless physics steps, physics-envelope round-trip, A2 checkpoint round-trip hash identical (98e41510…), stateHash preserved. VN story-runtime endings remain TS-side until the A4 native VN runtime — stated, not claimed.

## 7. TD-050 disposition

Detail: docs/G15A_TD050_REPORT.md.

- **(2) entity.create default-ID: CLOSED.** TS semantics verified from code (injection before canonicalize/footprint in both submit and transaction paths; fingerprint over original params; canonical params into WAL; replay never re-injects). Rust mirrors it: non-string entityId → UUID v4 injection, injectable generator, default OS-urandom (fail-closed `PERSISTENCE_FAULT` on entropy failure — deliberately stricter than TS's Math.random fallback, documented in protocol §2.2; non-Unix currently fail-closed pending BCryptGenRandom in A5 platform work). Goldens: TS-captured replay hash-identical; Rust fresh submit 14 steps field-identical; explicit/duplicate (ENTITY_EXISTS)/idempotent-replay (incl. IDEMPOTENCY_KEY_REUSE on explicit-ID resubmission)/SIGKILL crash recovery/non-string (42/null/true/object/array/empty-string) all PASS. Protocol doc's earlier fingerprint wording corrected to match implementation.
- **(1) float parsing: CLOSED.** 62 accept + 16 reject + 23 bit-level vectors (incl. A2's 1.5e-300 regression anchors); parse→canonical→hash three-way consistent; grep audit: zero serde_json text-parse entry points in authority paths; CI grep guard added. One semantics fix: Value-path overflow text (1e999) now maps to Null per canonical spec §2 (residual arithmetic divergence registered as TD-050(9)). Scope honesty: goldens cover categories/boundaries, not all numeric inputs.
- **(4) lone surrogates: CLOSED as permanent fail-closed.** Text path byte-identical to TS (10 vectors); Value path now named-rejects instead of silently substituting U+FFFD; WAL frames containing lone surrogates → CORRUPTED_RECORD write-block (TS-encoded frame vectors locked). TS-round-trippable lone-surrogate scenes are rejected by Rust, never rewritten — divergence registered, never silent.
- **(3) deep-validation matrix: OPEN, matrix published** (docs/g15a/DEEP_VALIDATION_MATRIX.md). Command layer: Animator deep validation fully ported; 8 component types + rpg/cards settings packages named-rejected (NOT PORTED). **Load-layer LOAD GAP**: Rust load does structure+migration+Racing shallow guard only; TS fail-closes six domains (RPG/Cards/Racing-recompute/RTS/Voxel/Rhythm) at load. Rust currently accepts forged scenes TS rejects — must close before any Rust standalone lease (per-domain port or named load rejection; closure path in matrix §3). This is the largest remaining A2-exit-adjacent gap and is stated plainly.
- (5)(6)(7)(8) remain OPEN; (9) overflow-arithmetic residual newly registered.

## 8. TD-049 progress

- (4) byte reproducibility: dev-profile double clean build PASS in A3 CI (88cc6d28… both runs, with rapier in tree); release configuration still A5.
- (5) paste: unchanged (wgpu chain), tracked in vendor policy.
- (6) vendor distribution: **decided** — dual channel (online: bootstrap regenerates vendor from locked Cargo.lock; offline: vendor tarball as GitHub Release attachment named by lock hash). License list generated (186 packages, allowlist PASS) via native/tools/third-party-licenses.py. Closure evidence completes at A5 when the tarball path is exercised end-to-end (unpack → offline build exit 0); policy + acceptance criteria in VENDOR_POLICY.md §3.
- (8) closure record completed per #49: debt = A1 authority-boundary placeholder tests (NAT-L1-10/41/42/43 #[ignore]); closure condition = converted to real tests and passing; evidence = A2 NAT-L1-10/40…43 PASS (docs/G15A_A2_REPORT.md, CI regression green in A3).
- (1)(2)(3)(7) unchanged OPEN (Windows/Android/window/GPU/audio-device).

## 9. NAT-L2 & HF-11…24

docs/evidence/g15a-a3/NAT_L2_HF_CHECKLIST.md: NAT-L2-01…10 PASS (06/07 via slice evidence + spike; 08 at checkpoint scope with VN runtime boundary stated). HF highlights: HF-11 (mirror API-surface proof), HF-12 (TD-050 goldens + spike L0), HF-15 (snapshot app-layer validation), HF-22 (generation handles + leak evidence), HF-23 (pre-registration committed before runs).

## 10. Verification summary

- `native/tools/ci.sh` exit 0 (docs/evidence/g15a-a3/ci-run.log): fmt, clippy -D warnings (0 warnings), cargo test 161 passed / 0 failed across 38 test-result groups, cargo audit, check-deps, TD-050 serde grep guard, drift-check, command-matrix --check (117/21/21), golden --check (96 steps), td050 golden --check (14 steps, 62 float vectors), reproducible double clean build PASS.
- TS regression: engine-core 530/530 PASS; capability manifest --check OK (117/34/64/122). TS product code zero diff.
- Failure records retained: spike F1 harness bug; TD-050 report §5 (stale A2 assertion updated to stronger assertion, float-expectation typo corrected against Node, golden-generator normalization two rounds, parallel-build interference minutes); A2 failure history untouched.

## 11. Boundaries & next gates

- Rust standalone lease: still NOT APPROVED. Prerequisites before any lease request: Windows F1–F6 + TD-010 W1–W6 real-device results (owner's Azure Windows Server `tongyong` is being provisioned for fixture runs; branch `g15-native-design` is not yet on GitHub, so fixture delivery to that machine needs a push or file transfer — results NOT VERIFIED until run), TD-050(3) load-layer LOAD GAP closure, A3 acceptance (#50).
- GPU/Windows/Android/window: NOT VERIFIED. Audio device: NOT VERIFIED. Cross-runtime bitwise physics: explicitly not claimed.
- A4 (per #47 staged admission, requires #50 PASS): rendering/input/audio runtime, WASM scripting boundary, VN native runtime, slice completion toward A5 golden + real-device gate.
