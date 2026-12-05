## [Unreleased]

- Plugin SDK: local JavaScript plugins run in sandboxed child processes (Node permission model + module allowlist, heap/output caps) behind a default-deny capability gate — 11 permissions with risk levels and declared reasons, explicit per-permission grants, revocation that linearizes against in-flight M0 submissions and persists across restarts, and a hash-chained audit log of grants/revocations/denials. Plugins reach the scene only as M0 actor `plugin:<id>` (no WAL/host access, no force-undo, no self-granting); assets enter through M16 with the M36 quality gate first (unclear licenses quarantine); script nodes register through M14 with capability badges enforced at compile, manager, and adapter layers; diagnostics are M13 read-only; previews run in M15 isolation. Transactional install/upgrade/rollback, dependency resolution with cycle/conflict detection, declarative editor panels, and an editor plugin manager (samples, bundle install, grant UI, lifecycle, audit view). Two sample plugins ship (scatter-tool scene tool, math-plus script nodes). Verified by the mandatory security matrix (forged identity, cross-plugin isolation, revocation linearization vs WAL epochs, sandbox escapes, infinite loop/crash isolation, flooding, mid-transaction crash, architecture bypass assertions) and a browser E2E. Local only — no marketplace/hosting/auto-update; native plugins unsupported; Windows sandbox and preview-worker node bridging NOT VERIFIED. Report: `docs/M27_REPORT.md`; reference: `docs/PLUGIN_SDK.md`.
- Localization & accessibility: string-table localization core with fallback chain (zh-CN→zh→en→key), dev-visible missing-key markers + diagnostics, placeholder/plural/number/date formatting, JSON/CSV import-export with validation, and a review queue where manual/imported/AI translation proposals are approved per key before they ever touch formal resources (AI translation reports unavailable without provider credentials; corrupt locale files fall back with diagnostics and never block startup). Editor UI (1145 keys, zh-CN/en parity) and game text (zh-CN/en/de) switch live without restart; scene/script/world text resolves via keys with compiler warnings for missing translations; exports bundle locale resources with the license manifest unchanged. Accessibility: editor + player UI scaling, full keyboard navigation with visible focus indicators, WCAG AA contrast audit (40/40 theme pairs pass after token fixes), SFX/dialogue subtitles, reduced-motion options, icon+text status indicators across license/quality/QA/export panels, and remappable player keys with conflict reporting. Verified by unit tests (M35-T01..T26) and browser E2E (zh/en scripted playthroughs reaching win, German overflow at small viewport). RTL layout mirroring and AI translation remain partially verified. Report: `docs/M35_REPORT.md`.
- Multiplayer (M34): authoritative multiplayer hosted inside the Core Host — clients submit intents (move/interact/edit/rpc) that commit only as M0 commands; session tokens hashed at rest with resume rotation, sequence + idempotency + anti-replay, role model (host/player/spectator) with immediate revocation, rate limiting and flood containment, snapshot+delta sync, deterministic conflict resolution with audit log, crash recovery with exactly-once outcomes. TCP and WebSocket transports; editor multiplayer panel; exported players join by address over WebSocket; dedicated-server autostart mode. Verified on Linux localhost/LAN (multi-process E2E, 8/16-client stress, browser E2E); NAT traversal/TLS out of scope, Windows multiplayer not real-device verified. Report: `docs/M34_REPORT.md`.
- Export disposition (FID-03): QA severity and export disposition are now separate axes. Core blocks (compile failure, missing resources, unloadable scenes, license non-compliance, mandatory quality gates, hash mismatches) cannot be waived; gameplay blocks accept audited waivers (operator/reason/rule/time). Exports re-validate at export time — stale reports are rejected and recomputed — and blocked builds publish nothing. The editor export panel shows per-finding disposition with waiver controls for waivable rules only.
- Multi-platform status (M17): Linux is SUPPORTED (Ubuntu 24.04 x86_64; ten-domain evidence — lock/WAL/crash-recovery regression, IT-01 hash-identical recovery; GPU performance NOT VERIFIED, software rendering only). Web is EXPERIMENTAL with full real-browser evidence (production editor/player, hash-checked undo/redo, exported game played standalone without a backend; headless Chromium + SwiftShader is not real GPU hardware, Firefox/Safari untested). Windows stays EXPERIMENTAL pending owner-PC verification. Platform matrix with per-domain evidence: `docs/PLATFORM_MATRIX.md`; report: `docs/M17_REPORT.md`.
- Performance assertion hardening (M26-ACTION-02): terrain-patch timing assertions split into functional invariants (enforced under any load) and a performance budget judged only in load-valid environments (fixed warmup + interleaved samples, P50 comparison, contaminated runs recorded but excluded from baselines). Evidence: `docs/evidence/m26/action02-hardening.md`.
- Independent-judge finding repairs (Ember Vale exam, PASS 80/100): navigation detector now respects blocking entities on bridge decks (closed gates detected; exact deck footprint), save games persist the HUD objective text (old saves load unchanged), the QA panel surfaces script-graph compile diagnostics (incl. UNREACHABLE warnings), and license judgement quarantines records whose commercial terms conflict with the license catalog.
- Windows remediation (owner PC report): FastAPI dependency pin (clean-env 500 fix), fsync handle fix, cross-platform IPC (authenticated loopback TCP on Windows), close-scene process hygiene (IPC shutdown + tree kill + exit confirmation), TD-010 LockFileEx lock-only helper + W1-W6 PC test runner (NOT VERIFIED until owner PC evidence), cross-platform backend tests, THREE.Clock replacement. Fixed a latent checkpoint bug: redo after checkpoint/close/reopen failed with REDO_INVALIDATED (absent values now survive JSON round-trips).
- AI game authoring guide: entry guide + 11 chapters + registry-generated capability manifest + guide verifier; Ember Vale exam game (self-scored dogfood 85/100, not an independent pass) with fault-repair and clean-rebuild stages.

# Changelog

All notable changes to Project Aether 2.0 are recorded here. Versioning follows development checkpoints (P0–P8) until the first stable release.

## Unreleased — Build & export (2026-12-05)

- **Reproducible game builds** — dependency closure (scenes/assets/script graphs), content-addressed build cache with incremental rebuilds, and a build manifest recording source revision, engine/toolchain versions, scene+asset manifest hash, license and quality report hashes, parameters and per-file output hashes; same inputs and toolchain produce the same reproducibility hash. Builds are transactional (staging + atomic publish): crashes, missing assets, license/quality failures, simulated disk-full and packaging failures leave the previous good build byte-identical. Output directories are allocated monotonically (`aether_game_build/gameN`, never reused or overwritten) with traversal/symlink/free-space checks. Build states are recorded separately (BUILD GENERATED / PACKAGE VERIFIED / RELEASED); releasing always requires an explicit human record.
- **License + quality gates** — commercial builds are blocked by non-commercial, quarantined or license-conflicted assets with per-item reasons; model quality failures block publishing; every package carries a LICENSES manifest.
- **ForgeAX (Tiangong) export adapter** — converts a project into a native ForgeAX project through a canonical semantic representation with five equivalence gates (structure, assets, real SDK check/build/package, behavior equivalence on key gameplay events, platform status). Script graphs compile to TypeScript where provable; anything else runs through an explicitly marked restricted compatibility interpreter and is listed in the conversion report with count- and importance-weighted coverage. Standalone packages are verified locally; ZaoHua host compatibility is not claimed (lifecycle bridge stub only). The demo world converts end-to-end: 138/138 entities, 6/6 assets, SDK check/build/package pass.
- **Windows lock verification kit** — a LockFileEx holder + dual-process verification harness ships in `tools/winlock/`; until it passes on real Windows hardware, concurrent Windows allocation fails closed instead of falling back to unlocked writes. Windows portable packages are prepared but not yet verified on a real Windows machine.
- **Editor export panel** — target selection, commercial toggle, build/convert actions, state badges and a manifest/conversion-report viewer, behind the existing permission-gated host IPC.

Details: `docs/M8_REPORT.md`.

## Unreleased — Windows deployment package (2026-12-05)

- **Windows deployment package** (`deploy/windows/`) — script-based (PowerShell 5.1+), not an NSIS/MSI installer: idempotent `install.ps1` (prerequisite checks with download links, winget only via explicit `-InstallDeps`, `-DryRun` preview), `start.ps1`/`stop.ps1`/`status.ps1` (PID files, logs, process-tree stop), Scheduled Task service mode with supervised restarts (`install-service.ps1`; NSSM documented as an alternative), `update.ps1` with recorded rollback points, and a dependency-free Node static server (`serve.mjs`: editor at `/`, player at `/player/`, `/api` proxy). Guide: `docs/DEPLOY_WINDOWS.md`.
- **Startup update check on Windows** — `start.ps1` runs `aether update-check` on every start (non-blocking, writes `data/update-status.json`, editor notice as on Ubuntu).
- **Verification status**: static review passed (balance/PS5.1-compatibility/Unix-ism scans; pwsh unavailable in the dev VM) and `serve.mjs` + the update-check invocation were exercised on Linux; real Windows install/boot/service/scene-IPC verification is pending the owner's PC checklist. Windows file-lock concurrency stays fail-closed until verified on real hardware.

## Unreleased — Ubuntu deployment + startup update check (2026-12-05)

- **Ubuntu deployment package** (`deploy/ubuntu/`) — idempotent `install.sh` (Node 20+/pnpm/Python venv, builds, data dir, `.env`, systemd units; `--dry-run` previews), `update.sh` with recorded rollback point, `aether-host` preflight + `aether-backend` units (localhost binding, dedicated user), nginx example (static editor/player + `/api/` proxy, TLS/auth guidance). Guide: `docs/DEPLOY_UBUNTU.md`.
- **Startup update check** — `aether update-check` compares the local version with the latest GitHub release and main-branch commits (5s timeout, always exits 0, writes `data/update-status.json`). systemd units run it on every start; the backend serves `GET /api/update-status`; the editor shows a dismissible bilingual notice when an update exists. Checking is mandatory on every startup (AGENTS.md rule for humans and AI agents alike); updating stays optional and never automatic.

## Unreleased — M32 QA Lab (2026-12-04)

- **QA detectors (six classes)** — collision, navigation, asset, flow, runtime and UI checks over scene snapshots: read-only, reproducible report bindings (scene revision + scene hash + detector/rules versions + environment fingerprint + report hash), per-class negative/positive/boundary/incomplete-input tests, repairs only through the authorized atomic-transaction path. Editor diagnostics panel groups all six classes with the existing repair flow.
- **QA infrastructure** — environment fingerprints, four-class evidence labels (no cross-class upgrading), append-only failure records, per-suite performance budgets with contamination-aware verdicts, cross-package integration matrix, real-process fault-injection suite (10/10), test-infrastructure self-tests (mutation spot-checks, load classification, timeout audit, order independence).
- **Boundary hardening** — extreme-terrain and legal-contact audit fixes (lake-rim river corridor, AABB scatter base, spatial-hash support lookup: 55.8s→1.1s at 20k entities); character movement via exact capsule sweep with ceiling clamp; NPC unreachable-target handling; vegetation scatter keeps gameplay-point clearance; non-finite collider sizes sanitized.
- **Test-harness rulings** — LOCK-T03 classified as a test/process-exit race (flock exits with its watchdog shell; takeover assertions unchanged); M14-T35 classified as a wall-clock test-host defect (virtual clock + deterministic timeout coverage).

Details: `docs/M32_REPORT.md`.

## Unreleased — M26 Perf Lab + F1–F10 feature batch (2026-12-04)

- **M26 Perf Lab** — benchmark suite, entity-scale scenes, terrain patch metrics; load-contamination control (VALID/CONTAMINATED/INVALID classification, ≥3 independent-process formal runs, pause-aware percentile gates). GPU performance remains NOT VERIFIED (SwiftShader evidence only).
- **F10 `aether doctor`** — read-only project health check (environment, dependencies, structure, config, asset references, licenses, test inventory).
- **F4 Asset reference report** — reverse references across scenes/entities/prefabs/script graphs with deletion guard.
- **F5 Duplicate asset finder** — content-hash groups + near-duplicate candidates with per-asset license conflict flagging; merge impact reports only.
- **F6 Blueprint preset gallery** — island/canyon/harbor/plains templates with terrain-aware placement and template metadata.
- **F7 Seed randomizer + variants** — preview-before-commit variant generation, single-transaction commit, single Undo.
- **F8 Script graph node search** — ranked, permission-aware search over the node registry with one-click insert.
- **F1 Hierarchy search/filter** — view-only filtering by name/component/tags/layer (zero M0 commands).
- **F2 Undo history timeline** — read-only audit view over persisted WAL records (committed/rejected/undone/recovery-replayed).
- **F3 Shortcut cheatsheet** — single-source shortcut catalog rendered per editor mode.
- **F9 Player screenshot** — validated PNG export via controlled browser download (pause menu / F2).

Details: `docs/FEATURES_F1_F10_REPORT.md`.

## v0.1.0 — P4 checkpoint (2026-12-04)

Phase 4 (asset ecosystem) closed: P4 PASS WITH ACTIONS.

- **M16 Unified Asset Library** — license as first-class data (four-layer judgment), commercial/non-commercial menus + License-Unverified quarantine, staging→validation→publish governance, ZIP unpack governance, real-network source adapters (Poly Haven/ambientCG), export gate with LICENSES manifest.
- **M4 AI Asset Generation** — provider task model/queue/idempotency, license inheritance, agent-mediated real image generation (verified, scoped), API providers ready for owner credentials.
- **M36 Professional 3D** — geometry quality suite, parametric generators, PBR, LOD + Rapier-verified colliders, GLB round-trip, skeleton validation.
- **M38 External Tools** — tool registry, CLI/HTTP/file/MCP channel isolation, mandatory script-hash registration, license three-state (DECLARED/VERIFIED/CONFLICTED), governance-chain import.
- **M5 AI World Building** — World Blueprint, planning/execution separation, deterministic single-transaction world generation, M13 quality loop, playable demo world.

Also in this release: open-sourced under Apache-2.0 (github.com/zhonglike/project-aether), bilingual README with screenshots, online preview at zhonglike.tech/aether, release package v0.1.0-p4.

## Earlier phases

- **Phase 3** — M9 Editor, M14 Visual Scripting, M15 Live Preview, M13 AI Visual Debugger (P3 PASS).
- **Phase 2** — M1 Terrain, M3 World Builder, M6 Game Runtime (P2 PASS WITH ACTIONS; RC-P1-01 single-writer lock verified on Linux).
- **Phase 1** — M30 design system, M2 asset pipeline, M31 renderer foundation (PARTIALLY VERIFIED), M33 materials (P1 conditionally approved).
- **Phase 0** — architecture, ECS/command pipeline, Core Host with WAL (P0 approved).
