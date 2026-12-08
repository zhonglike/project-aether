# Bridge #50 — G15-A A3 Acceptance & A4 Admission

- Date: 2026-12-09 01:26 CST
- Window: (9) https://chatgpt.com/c/6b17934a-7088-83ee-96e3-892f35fd8eb4
- Branch: g15-native-design, review tip bec9daf, baseline 5026e29
- Decision: **A3 (non-lease) PASS WITH ACTIONS; A4 APPROVED TO START (conditional); Rust standalone lease NOT APPROVED; no new VERIFIED**

## A3 item rulings

PASS: ECS mirror (private fields, restricted sync entries, incremental≡rebuild hashes), ECS graph validation (dangling parents/cycles named-rejected, whole-batch zero-change), resource lifecycle (generation handles, scene leases, cyclic-release evidence), snapshot & restore (17/17, validate-then-swap), resource/handle recovery (corrupt/truncated/unknown-version/dangling handles rejected without polluting the live world). PASS WITH ACTIONS: Rapier cross-runtime comparison (L0/L1/L2 per pre-registered standards, not bit-equivalent), three-slice validation (VN full story runtime not yet delivered). NOT VERIFIED: Windows/GPU/Android (does not affect this non-lease Linux acceptance). Mirror consistency is not authority-write qualification; TS Core Host remains sole authority.

## R-04: tolerance equivalence accepted, equivalence claims formally limited

R-04 narrowed, state **ACCEPTED WITH BOUNDARY / OPEN** (not closed — proven only for the specific versions/platform/pre-registered scope; future upgrades may diverge anew). L0 authority semantics verbatim-equal (command results, discrete events, checkpoint order, settlements). L1 continuous quantities use pre-registered per-class tolerances stating dimension, comparison method, applicable scope, build version. L2 physics internals independently verified, never substituted by L1 tolerance. No ad-hoc tolerance widening for new scenes. Rapier TS/Rust version, platform, compiler, or float-implementation changes require re-running the goldens. Same-side determinism remains an independent requirement. Bit-identical TS/Rust physics-internals claims are prohibited. The rapier3d 0.36.1 vs TS 0.36.0 patch difference stays in the version fingerprint and compatibility matrix; passing tests ≠ natural equivalence across all physics scenes.

## TD-050 rulings

- **(1) Float goldens: CLOSED** — 62+16+23 vectors + CI grep guard accepted. Conditions: original 1-ulp sample retained; serde_json never re-enters the authoritative numeric parse path; canonical goldens in CI; parser/canonical-encoding changes re-run the full vectors. Closure covers the known divergence, not all possible float inputs/platforms.
- **(2) entity.create default ID: PARTIAL / OPEN** — normal injection semantics CLOSED (inject before canonicalize, fingerprint on original params, WAL stores canonical, no re-injection on replay; goldens for default/explicit/duplicate/idempotent/SIGKILL/non-string). Entropy-failure accept/reject divergence OPEN: Rust fail-closed vs TS Math.random fallback differ on entropy-source failure. Decide formally whether TS fallback also becomes fail-closed, with compatibility migration + regression tests; Rust being safer does not make it semantically identical.
- **(4) Lone surrogates: CLOSED** — permanent fail-closed accepted; keep explicit rejection behavior, tests, error codes; no defaulting/auto-repair/silent conversion; any future change is an independent protocol change.
- **(3) LOAD GAP: P0 for Lease Eligibility / OPEN** — the most important open item. Rust loader accepts forged scenes TS six-domain deep validation rejects: identical input gets different validity judgments across runtimes. Required: machine-readable validation matrix derived from the TS six-domain implementation (structure, references, ranges, types, versions, cross-domain constraints per domain); semantically equivalent Rust validation; negative goldens for forged/truncated/out-of-range/illegal-reference/wrong-version/cyclic/cross-domain-inconsistent inputs; proof that rejection produces no partial load and does not pollute the live scene; TS/Rust bidirectional load-consistency tests; matrix in CI so TS validation additions cannot silently drift from Rust. Until closed: Rust must not independently load and take over authoritative scenes, must not obtain the standalone lease, must not serve as the production path bearing final authority-data-integrity guarantees. A4 may proceed but must not bypass the existing TS deep-validation gate.

## A4 admission (conditional)

A4 Rendering / Input / Audio / WASM Component / Native VN Runtime approved to start, still under TS Core Host single-authority mode; no M0/WAL/permission/hash-chain/M18/M28 bypass.

- **Rendering**: wgpu backend, materials, resource upload, render lifecycle. Distinguish CPU/SwiftShader software rendering, Vulkan-API device initialization, real-GPU rendering, final perf/visual results. SwiftShader ≠ real GPU; Windows/GPU/Android stay NOT VERIFIED.
- **Input**: separate raw device events, input mapping, editor/player focus, input-state snapshots, and commands/intents entering the authoritative simulation. The native input layer must never directly rewrite authoritative scene state.
- **Audio**: cpal-class spike may continue, dependency not pre-decided. Validate device enumeration/switching, output-buffer clock, device loss/reconnect, audio-resource release on scene switch, playback state separated from VN story state, Windows/Linux compatibility + licenses. Without verified audio devices, capability stays NOT VERIFIED.
- **WASM Component**: only approved script direction (Q-06). Default zero capability; explicit allowlist only; filesystem/network/Shell/native-code injection forbidden by default; five resource quotas testable and auditable; if isolation/quotas cannot be proven, disable scripting. Rhai stays interface-reserved, not enabled; Lua deferred.
- **Native VN Runtime**: A3's VN evidence was checkpoint round-trip hashes only — not a completed native story runtime. A4 must deliver dialogue nodes/branch state, character/background/sprite/performance resource references, choices and branch jumps, story-state save/restore, multi-ending settlement, TS/Rust story goldens, audio-playback vs story-authority separation, compatibility regression with TS VN. 《潮汐信》 both endings must actually run and verify.
- **Three slices**: adventure, Harbor Loop, 《潮汐信》 integrated — not isolated demos.

## A4 tracked risks (must not auto-close)

LOAD GAP OPEN/P0 lease blocker; default-ID entropy-failure divergence OPEN; Rapier cross-version/cross-platform divergence OPEN; GPU real-device NOT VERIFIED; audio device/clock NOT VERIFIED; WASM isolation/quotas NOT VERIFIED; VN native story-semantics parity NOT VERIFIED; Windows fencing NOT VERIFIED.

## Lease preconditions (unchanged)

TD-050(3) LOAD GAP closed; Windows F1–F6 + TD-010 W1–W6 real-device fencing evidence passing; no unresolved authority-semantic differences in A2 command/checkpoint protocol boundaries; later stages' authority-safety and recovery verification.

## A4 review package required

wgpu backend structure + resource lifecycle + device-loss recovery evidence; input device events/focus/mapping/replay tests; audio device/clock/buffer/reconnect tests + platform matrix; WASM Component permissions/quotas/escape/failure tests; VN native both-endings playable slice + TS/Rust goldens; three-slice integration + regressions; TD-050(3) LOAD GAP fix evidence; Windows fencing + TD-010 W1–W6 evidence (if lease capabilities requested); HF-11…24 full mapping + new hard-failure checks; full NOT VERIFIED / EXPERIMENTAL capability list.
