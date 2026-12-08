# Bridge #47 — G15-A Native Kernel Design Review

- Date: 2026-12-08 22:00 CST
- Window: (9) https://chatgpt.com/c/6b17934a-7088-83ee-96e3-892f35fd8eb4
- Design branch: g15-native-design, tip 3ae9f1e, baseline ee2e5aa
- Decision: **PASS WITH ACTIONS** — A1 entry approved; A2–A5 staged admission only
- Capability verification granted: **none**

## Verdict summary

Design approved as the G15-A architecture baseline: Rust backend is an execution backend, not a second kernel; M0/WAL/permission/hash-chain/M18/M28 semantics must not fork; N1/N2 share one authority lease per (project, scene, session); Aether-owned ECS mirror is authoritative, third-party ECS never is; no parallel C++ Engine Core; scripts affect the world only via restricted Host API → M0 commands; TS Runtime stays available.

## Q-01…Q-10 rulings (design baseline; update G15A_DESIGN §16 accordingly)

- Q-01: Rust workspace at repo-root `native/`; read-only toolchain spike and locked-version toolchain setup allowed; no early feature implementation under the spike.
- Q-02: A2 porting boundary = three-slice command subset; add machine-readable command capability matrix (ported+golden → accept; unported → UNKNOWN_COMMAND; illegal params → TS-semantics rejection; insufficient permission → epoch/permission rejection; incompatible version → explicit rejection, never approximate execution). Acceptance/rejection, resulting state hash, idempotency, permission epoch, footprint/rebase must all match.
- Q-03: Native Preview IPC independent alongside existing Core Host TCP channel; no new public TCP; Named Pipe ACL / UDS permissions + peer check; HMAC handshake, challenge, requestId, sequence, session binding, revocation retained; preview never touches SQLite/WAL/scene files. Two channels must not become two write authorities.
- Q-04: Windows fencing real-device gate approved, TD-010 W1–W6 unchanged. Lease expiry must not rely on local clock alone; holder switch requires monotonic fencing token or equivalent; stale holders must be rejected on submit even after resuming; multi-process contention, crash, handle residue, sleep/resume, clock changes all in test scope; Windows pipe/lock behavior requires real-device evidence. A2 lease exit gate must include fencing evidence; Windows native standalone must not be registered VERIFIED before that gate passes.
- Q-05: Audio/text spikes approved, no early lock-in (cpal-class / cosmic-text-class are candidates only). A1/A2 minimal spikes: device enumeration/switching, buffer & clock behavior, device loss/reconnect/errors, font loading/Chinese/fallback, font resource lifecycle & render interface, Windows/Linux compatibility, license/maintenance/dependency tree. Selection by evidence.
- Q-06: G15-A enables restricted WASM Component only (zero capability by default, explicit WASI allowlist, five quotas enforced, Host API → M0). Rhai interface slot only; Lua deferred. If WASM isolation/quotas cannot be verified, disable scripting rather than falling back to Rhai.
- Q-07: 1080p P95 ≤16.7ms / minimum ≤33.3ms approved as pre-registered initial targets, not acceptance results. Record separately: CPU main-thread frame time, GPU frame time, render submit & sync wait, scene load & resource upload, physics fixed-step cost, asset memory & VRAM peaks, 1% low/P95/P99, cold/hot start & scene-switch times. Specify target hardware, resolution, quality tier, scene scale, pre-registered sample counts. A5 may revise targets only with original target, measurements, and revision rationale retained.
- Q-08 (modified approval): if A5 misses performance but is functionally correct, data-safe, and free of hard failures, native may be an optional EXPERIMENTAL backend with TS path fully available. Any authority inconsistency, save corruption, permission bypass, or HF-11…24 hard failure bars formal release inclusion. Unstable native without safe fallback must not ship as a user-selectable backend. EXPERIMENTAL must never be the default path or replace the verified TS Runtime.
- Q-09: L0/L1/L2 layered golden tests with per-quantity-class tolerance tables. L0 authority semantics verbatim (accept/reject, state hash, idempotency, permissions, events, settlement). L1 continuous quantities: pre-registered tolerances per quantity class, never loosened after a failure. L2 physics internals: independent layer with same-build/cross-build/platform boundaries stated. NaN/Infinity/negative zero/subnormals/overflow/rounding rules explicit; canonical float encoding defined by shared spec, not by Rust/JS default formatting. Continuous quantities within tolerance must not mask authority-event or settlement divergence. Each tolerance binds unit, comparison method, test scope, approved version.
- Q-10: TS/Rust checkpoint bidirectional compatibility is an A2 exit hard condition: TS-written checkpoints readable by Rust and vice versa with identical authority semantics; post-restore authority state hash, permission epoch, transaction watermark, audit continuity consistent; unknown fields/version incompatibility/corruption/partial writes fail-closed; no silent field dropping, format guessing, or default-value masking. No Rust standalone authority lease before this passes.

## Staged admission A1→A5

- A1 Toolchain & Workspace — **approved to start**. Exit: clean-environment rebuild; lockfile + toolchain version reproducible; 15-crate dependency graph matches design (auto-checked); no C++ Engine Core or second authority writer; toolchain/build failures retained honestly. A1 must not pre-implement the full authority kernel.
- A2 Authority & Protocol Parity — waits for A1 acceptance. Exit: NAT-L1-01…14 + NAT-L1-20…31 tests pass; lease contention & stale-holder rejection; TS/Rust checkpoint bidirectional compatibility; all authority writes via the single M0/WAL path.
- A3 Native Runtime & Physics — waits for A2. Exit: same-build physics restore tests; TS/Rust golden comparison; resource release/scene-switch/interruption tests; Rapier TS/Rust float-divergence risk concluded with evidence. Unverified physics marked PARTIAL/NOT VERIFIED.
- A4 Rendering, Audio & Script — waits for A3. Exit: resource load/release correct; script privilege-escalation tests pass; audio device faults do not pollute authority state; render failures do not corrupt scene data; software rendering and GPU verification kept separate.
- A5 Three-Slice Integration & Release Gate — waits for A4. Slices must be actually playable with save/restore and full flows (static roaming / car-only movement / fixed demos rejected). Exit: three-slice real flows complete; cross-runtime golden tests pass; M18/M28 recovery & interruption verified; HF-11…24 per-item review; performance measurements & platform matrix updated; fallback path actually verified; full capability registration & release recommendation.

## A1 entry requirements

1. Lock Rust toolchain via `rust-toolchain.toml` or equivalent; never depend on whatever happens to be installed.
2. Reproducible bootstrap: idempotent, version-checked, fail-exit, offline-rebuild documented; record toolchain source/checksums/install method.
3. Create `native/` workspace with the approved 15 crates; dependency direction auto-checked.
4. Record toolchain truth: design-stage `cargo/rustc command not found` is a fact; the install plan is not verification.
5. Build & CI: format check, Clippy, unit tests, dependency audit, reproducible-build check.
6. Authority-boundary test skeleton: structural constraints forbidding M0 bypass defined before M0 implementation.
7. Platform matrix: Windows/Linux/Android registered separately, no borrowed verification.
8. Keep TS Runtime untouched as the stable path.
9. Software-render smoke test (never GPU evidence).

## Risk register

R-01…R-10 accepted, all OPEN (R-01 toolchain, R-03 Windows locks, R-04 Rapier float divergence — spike required before A3, R-06 canonical float encoding — L0 focus). Added by #47, all OPEN:

- R-11 Rust/TS protocol drift: fields/enums/rejection codes/hash algorithms/canonicalization may fork; needs protocol versioning + automated consistency checks.
- R-12 Lease split-brain: Core Host and Native Player may both believe they hold authority after crash/sleep/timeout/restart; fencing token must block stale holders.
- R-13 Native asset/resource lifecycle: GPU resources, async loading, handle recycling, scene switching may produce dangling references or release races.
- R-14 Native fallback data compatibility: Rust-produced state/asset refs/snapshots may block safe TS takeover; requires cross-runtime fallback tests.

Each risk needs independent closure conditions and evidence; design approval closes none. HF-11…24 remain fully in force. This verdict does not make G15-A implemented or 2.3.0 release-eligible.

## A1 return package (next bridge)

Toolchain locked version + install evidence; `native/` workspace tree + crate dependency graph; bootstrap clean-environment rebuild results; CI records; dependency audit results; platform states; A1 exit conditions per-item evidence; failure records and unresolved risks.
