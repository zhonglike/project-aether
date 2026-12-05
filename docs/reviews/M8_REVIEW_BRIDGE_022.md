# Review #22 — M8 P Checkpoint + M32-ACTION-01 + Windows 真机发现 (2026-12-05 13:02 CST)

Source: ChatGPT review bridge conversation (5), bridge message #22. GPT judged from submitted reports/evidence; it cannot access the repo or run tests itself.

## Verdicts

- **M8 PASS WITH ACTIONS — formally closed.** Core pipeline all PASS (closure, reproducible manifest, incremental cache, license gate, quality gate, atomic publish, state governance, failure recovery, output governance). RELEASED requiring human releasedBy explicitly endorsed.
- **M8-FX 5/5 gates PASS scoped to demo world / standalone ForgeAX package.** 83.3% count coverage ≠ 100% native equivalence; degraded node must stay disclosed in reports/UI. ZAO_HUA_HOST_COMPATIBLE=false correct; host compatibility NOT VERIFIED.
- **M32-ACTION-01 CLOSED.** qa-matrix-v2-external-load accepted. Old reports/misjudgments must be preserved; methodology changes require methodologyHash update + quiet/contaminated recalibration.
- **M26-ACTION-02 (new, OPEN): Performance Assertion Hardening for M26-T11.** Distinguish functional invariants (must hold even under contamination) from performance budgets (judged only in VALID env; contaminated results retained but excluded from baselines). Fixed warmup/sampling windows; report P50/P95/P99/max/sample count. No infinite retries, outlier removal, tolerance widening, or goal lowering. Check whether M26-T11's original assertion is actually a correctness assertion — if so it cannot be excused by contamination. Non-blocking for M17; M26-T11 performance conclusions conditionally credible until closed.
- **M17 Multi-Platform APPROVED to start**, with Windows real-machine remediation as the FIRST priority (not adding platforms). Platform states: SUPPORTED / EXPERIMENTAL / UNSUPPORTED — compile success ≠ SUPPORTED. Per-platform acceptance: install/start, IPC, filesystem, persistence (WAL/fsync/recovery), lifecycle, editor, runtime, assets, build, security. Windows needs real-machine evidence; Web needs real browser evidence; Linux keeps lock/recovery regression. M17 completion → separate P checkpoint verdict.

## Windows remediation ruling (P0/P1)

- P0: FastAPI version pinning + clean-env install test; fsync EPERM fix (handle mode, controlled error reporting, Host must not die); cross-platform IPC (authenticated loopback TCP on Windows); close_scene (IPC shutdown first, then process-tree termination + exit confirmation + orphan check; close failure must report error, never fake success; crash recovery must not create two authoritative writers); TD-010 LockFileEx helper.
- P1: pytest cross-platform paths/process management (Windows real run); THREE.Clock replacement with regression.
- IPC security: 127.0.0.1 only; per-Host-start random token; token never in logs/argv/project files; auth failure rejects commands; consider replay/forged clients/concurrent connections/stale tokens after restart; all commands still pass M0 permission/transaction/idempotency/fencing; IPC must not become a second scene-write channel. Abstract transport, keep message semantics.

## TD-010 helper ruling (important design constraint)

- Dedicated Windows helper approved as the real OS lock holder (LockFileEx), **but the helper ONLY holds the OS lock — it must NOT write WAL, scene, or SQLite authoritative state.**
- TS Core Host: requests lock, submits write intent, validates epoch. WAL writer must correspond to authorized lock holder + fencing epoch. Helper abnormal exit → OS releases lock → Host must immediately lose write qualification; no unlocked fallback writes.
- Acceptance matrix: single acquire; dual-process contention (exactly one wins); helper normal exit; helper force-kill (release + safe takeover); Core Host crash (no residual write authority); helper crash (Host immediately disqualified); PID reuse; IPC disconnect (no dual writers); epoch change (old Host cannot write); WAL concurrent commits linearized. Job Object / parent-child lifecycle mechanisms must also be tested for orphaning.
- Linux flock and Windows LockFileEx verified separately; neither substitutes for the other. TD-010 stays HIGH/OPEN until Windows real-machine tests + fault injection + takeover all pass.

## "Can Muse program?" — GPT assessment (owner question)

Direct conclusion: evidence proves real software-engineering programming capability, not just snippet generation; does NOT yet prove unsupervised delivery of a reliable cross-platform commercial engine. Proven: code implementation/module development, architecture-constraint execution, testing/debugging, performance analysis/optimization (20k-entity diagnostics 55.8s→1.1s etc.), toolchain/build integration (real ForgeAX SDK), engineering governance. Not yet proven: Windows native capability (partial), GPU rendering (unverified), real AI Provider integration (partial), ZaoHua host (unverified), large-scale real game development (partial), multi-platform stability (incomplete), unsupervised long-term development (partial). Evidence limit noted: GPT reviews reports/hashes/summaries, cannot independently run the repo's tests.

## AI Game Authoring & Verification (GPT proposal, approved as M17 validation project)

- Deliverables: `docs/AI_GAME_AUTHORING_GUIDE.md` + `docs/ai-authoring/` chapters (00-quick-start … 10-api-reference + examples) + machine-readable `docs/ai-authoring/capability-manifest.json` (tools, parameter schemas, dependencies, permission levels, Undo support, auto-verification, platforms, verification status). Guide must be generated/validated from real code/registries — no documented API that doesn't exist.
- Each chapter: when to use, inputs/outputs, minimal runnable example, common errors, success checks, recovery, real API names, platform limits.
- Independent exam (maker ≠ judge): full 3D mini adventure game — explorable scene, controllable player, ≥3 interactables, complete quest flow, win+lose conditions, UI/audio/animation, ≥1 NPC/enemy, save/load/recovery, M13 diagnostics pass, M8 build + real run. Four stages: A basic ops, B full gameplay from a design brief, C fault repair (injected missing assets/bad colliders/disconnected nodes/unreachable objectives/bad references → detect via M13/M32, fix, retest), D clean-environment rebuild. 100-point rubric (env 10, scene 15, assets/license 10, gameplay 20, presentation 10, diagnosis/repair 15, performance/stability 10, independent build 10), pass ≥80 plus hard gates (won't start / core gameplay incomplete / save recovery fails / unauthorized writes or license bypass / screenshots-only → fail). Hidden tasks at 3 difficulty levels; guide open, exam tasks not disclosed in advance. Second agent or automated system judges.
- Boundary: guide/exam preparation must not preempt Windows core remediation, nor bypass M0/M13/M16/M32/M36 quality boundaries.

## Execution authorization

This verdict is execution authorization; no owner re-approval needed for M17 start. M17 completion → formal P checkpoint report → bridge verdict. Owner exceptions unchanged (credentials/spending/PC pairing/public release/deleting data/license/visibility).
