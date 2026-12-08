# Bridge #48 — G15-A A1 Acceptance & A2 Admission

- Date: 2026-12-08 23:11 CST
- Window: (9) https://chatgpt.com/c/6b17934a-7088-83ee-96e3-892f35fd8eb4
- Branch: g15-native-design, review tip 02f9710, baseline ea534cf
- Decision: **A1 PASS WITH ACTIONS**; A2 approved to start; Rust standalone authority lease NOT approved; no new VERIFIED

## A1 exit rulings

PASS: toolchain lock, bootstrap/offline rebuild, 15-crate workspace, dependency-direction auto-check (parent re-verified), no second authority writer (structural layer), Linux build & tests, TS Runtime intact. NOT PASS: byte-level reproducible builds (hashes differ; TD-049(4) retained — "can rebuild" must not be passed off as byte-identical). NOT VERIFIED (do not block A1): GPU/window system, Windows/Android. Dependency audit PASS WITH ACTIONS (paste warning tracked). Authority-boundary test skeleton PARTIAL (A2 placeholders must not count as passed).

## TD-049

All 8 items accepted, OPEN, each needs an owner stage, closure evidence, and stated capability impact: byte-level reproducibility (keep root-causing rlib hash diffs; remap/debuginfo tricks must not mask), Windows verification, Android SDK/NDK target builds, real-display window lifecycle, GPU (SwiftShader never substitutes), paste unmaintained warning (track upstream/alternatives; CI exit 0 does not make it risk-free), vendor distribution policy (supply chain/licenses/size/offline rebuild), audio/text spike + behavior-test placeholders (A2 continues candidate evaluation; no capability claims before verification). TD-049 does not block A2 but stays in the release gate and platform capability list. A1 pass ≠ reproducible builds pass ≠ GPU/Windows/Android support ≠ native runtime may safely take over authority.

## R-01

Narrowed, not closed: Linux toolchain establishment and offline rebuild are covered by A1 evidence. R-01 stays OPEN until Windows toolchain+build verification, Android toolchain+target build verification, and upgrade/lock/offline-rebuild flow safety are confirmed. R-02…R-14 all OPEN; A1 auto-closes none.

## A2 admission and hard exit conditions

A2 Authority & Protocol Parity approved to start. Goal: prove Rust matches TS authority semantics strictly — not to grant write access early. Work packages: M0/WAL protocol (envelope, transactions, idempotency, WAL, hash chain, ACK, permission epoch); three-slice command capability matrix with per-command TS counterparts and rejection semantics; command equivalence (accept/reject, resultingStateHash, footprint/rebase, idempotency, permission epoch); fencing (lease uniqueness, monotonic fencing token, stale-holder rejection after resumption); checkpoint bidirectional compatibility; Preview IPC (Named Pipe/UDS, auth, authorization, rate limiting, anti-replay, revocation, structured validation).

Hard exit conditions (all required):
1. NAT-L1-01…14 all pass (placeholders never count).
2. NAT-L1-20…31 all pass (Preview IPC auth/authorization/revocation/anti-replay/security boundaries).
3. Command capability matrix maps item-by-item to TS; unported commands return named UNKNOWN_COMMAND, never guessed execution.
4. Illegal params, permission rejections, version rejections keep TS semantics; no approximate execution.
5. TS/Rust bidirectional checkpoint restore verifies state hash, permission epoch, transaction watermark, audit continuity.
6. Fencing evidence covers real contention, crashes, stale-holder resumption, sleep/resume, clock changes, handle residue.
7. Windows Named Pipe and file-lock evidence must come from a real Windows machine, never Linux simulation.
8. Preview IPC must not directly access SQLite, WAL, scene files, or the authoritative asset database.

Before A2 passes: Rust must not become a standalone authority writer, must not open unverified native submission channels, must not bypass M0/WAL for test convenience, Editor Mirror/Preview Player get no write permission, ported commands do not imply scene authority. Only after A2 exit may the Rust standalone lease exit be requested per #47. A3/A4/A5 remain staged, each independently reviewed. Next review focuses: TS rejection-semantics fidelity, lossless bidirectional checkpoints, fencing against resurrected stale holders, Preview IPC permission-boundary bypasses — any one failure cannot be offset by other green tests.
