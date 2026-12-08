# Bridge #49 — G15-A A2 Acceptance & A3 Non-Lease Admission

- Date: 2026-12-09 00:16 CST
- Window: (9) https://chatgpt.com/c/6b17934a-7088-83ee-96e3-892f35fd8eb4
- Branch: g15-native-design, review tip a8d4d6c, baseline f07b182
- Decision: **A2 Linux protocol parity PASS WITH ACTIONS; A2 global exit OPEN; A3 non-lease parts APPROVED TO START; Rust standalone lease NOT APPROVED; no new VERIFIED**

## A2 core rulings

PASS WITH ACTIONS: 117-command capability matrix (21 ported / 96 named-rejected; boundary semantics to complete), 21 ported-command goldens (96/96 steps consistent, uncovered input boundaries remain). Linux PASS: NAT-L1-01…14, NAT-L1-20…31 (IPC 18/18 + attack surface), NAT-L1-40…43 (placeholders converted to real tests). PASS: bidirectional checkpoint compatibility (three slices + Rust-native write restored by TS to identical terminal state), Linux fencing (contention/crash/stale-holder/clock changes), Preview IPC (auth/authorization/revocation/anti-replay/structured validation), TS regression (zero TS product changes). Windows fencing NOT VERIFIED.

## Two open boundaries (must not be hidden by green CI)

1. **Windows real-device fencing unverified** — Q-04 requires Windows real-device evidence. F1–F6 fixtures are preparation, not results. Owner PC must run and submit `win-fixture-results.json` and `winlock-results.json`, reviewed at TD-010 W1–W6 standard. Until then: Windows fencing NOT VERIFIED, Q-04 OPEN, A2 global exit OPEN, Rust standalone lease prohibited.
2. **entity.create default-ID semantics diverge** — TS injects a UUID when `entityId` is missing (accepts and creates); Rust named-rejects (creates nothing). A named rejection is not equivalence; this touches Q-02 accept/reject consistency. Before A3 authority integration: pin down TS UUID injection timing/source/determinism; decide how Rust obtains identical entity-ID semantics; goldens for default ID, explicit ID, duplicate ID, replay, crash recovery; any change to TS semantics needs a separate compatibility-change proposal (never silently change only the Rust side); update matrix + protocol docs. TD-050 high priority OPEN.

## A3 non-lease admission

Approved to start (controlled development): ECS mirror (no second authoritative ECS), Rapier Rust physics adaptation (world/rigid bodies/colliders/fixed-step/events), snapshot & restore (envelope with build fingerprint/version/handle bookkeeping/app-layer state; validate-then-swap), controller rebinding, resource lifecycle (scene switch/release/reload/failure recovery/dangling-ref protection), TS/Rust golden special tests (authority semantics vs physics internals strictly separated).

Prohibited: Rust standalone authority lease; entity.create authority integration before the A2 semantics fix; native scene writes bypassing TS Core Host; unverified native scripting; Rapier internal snapshots as the permanent save format. TS Core Host keeps the sole lease; Rust acts only as controlled backend or isolated test runtime; all authoritative changes go TS Core Host → M0 → WAL; no direct SQLite/WAL/scene-file/authoritative-asset-DB writes; single-process tests never substitute for multi-process fencing evidence; test/simulated leases never become formal authority entries.

## Key A3 risks

- **Rapier TS/Rust float divergence**: never assume bit-identical physics internals. L0 authority semantics strict-equal; L1 continuous quantities by pre-registered dimensions/tolerances; L2 physics internals independently verified. Event-order/collision/settlement divergence must be root-caused, never papered over by widening tolerance.
- **Snapshot restore**: rigid/collider integrity, handle mapping + residue, controller rebinding, fixed-step continuity across restore, scene switch + resource release, corruption/unknown-version/partial-write fail-closed, SIGKILL + interrupted restore. Validate-then-swap always.
- **Three slices**: build reusable native runtime foundations for 3D adventure, Harbor Loop, VN 《潮汐信》 — do not build three complete games in A3.

## TD-049 / TD-050 rulings

TD-049 progress accepted: (4) byte reproducibility narrowed OPEN (random temp-member-name root cause found, CI double clean-build hashes equal; A5 release configuration still an independent verification point); (5) paste OPEN; (6) vendor policy accepted in principle (closure needs confirmed coverage of licenses/offline rebuild/distribution); (7) audio/text spike OPEN (CJK offline coverage evidenced; cpal NOT VERIFIED without audio device); (8) closure conditionally accepted (report must name the debt, closure condition, evidence reference). Unreported items stay OPEN.

TD-050 accepted OPEN: serde_json 1-ulp float-parse divergence (fix direction accepted; keep original failure sample + regression goldens; authoritative path must never reintroduce unverified serde_json numeric parsing; JS-semantics parsing must enter canonical goldens covering integers/floats/negative zero/exponents/NaN-Infinity rejection/overflow/rounding; passing goldens ≠ all numeric inputs verified); entity.create default-ID inconsistency (high priority, resolve before authority integration); deep-validation matrix limits (OPEN; state verified vs rejected ranges); Value-domain lone-surrogate fail-closed (principle accepted; add boundary tests). Failure history (17 /tmp false failures, SIGKILL readiness race, first-round fmt diff) must not be deleted.

## A3 review package required

ECS mirror architecture + authority-boundary statement; Rapier Rust version/build fingerprint/dependency licenses; TS/Rust physics goldens + pre-registered tolerance table; snapshot-restore/controller-rebinding/resource-lifecycle tests; fault injection + failure records; three-slice reuse evidence; NAT-L2 evidence + HF-11…24 impact check; TD-050 fix progress; Windows F1–F6 + W1–W6 real-device results (if any lease-related capability is requested).
