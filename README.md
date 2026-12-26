# Project Aether 2.0

[![No Claude](https://raw.githubusercontent.com/CyberJoy1995/no-claude/main/badge.svg)](https://github.com/CyberJoy1995/no-claude) [![No Claude](https://noclaude.spacepixel.cn/badge/s/3.svg)](https://noclaude.spacepixel.cn/s/3) · [拒绝 Anthropic 训练声明](https://github.com/CyberJoy1995/no-claude/blob/v0.1.0-preview.1/NO-CLAUDE.md)

**English** | [简体中文](README.zh-CN.md)

**An AI-native 3D game development platform — built so AI can make complete games, and humans can verify them.**

Project Aether 2.0 is a game engine and toolchain designed from the ground up for AI-driven development: a custom ECS engine with a transactional command pipeline, a full editor, visual scripting, AI asset generation, license-governed asset management, AI world building, and a playable runtime — all running locally in the browser, with game export on the roadmap.

> 中文简介：Project Aether 2.0 是 AI 原生 3D 游戏开发平台——自研 ECS 引擎、事务式命令管线、完整编辑器、可视化脚本、AI 资产生成、许可治理资产库、AI 世界构建与可玩运行时，全部在本地浏览器运行，让 AI 能做出完整游戏并打包导出。

**▶ [在线预览 / Live preview](https://zhonglike.tech/aether/)** — playable demo + editor UI preview.

![AI world building — demo world generated from a natural-language requirement](docs/images/world-building.svg)

*AI world building: a village + river + bridge + road network + forest demo world generated from one natural-language requirement, with geometry quality checks and visual-script gameplay.*

![Aether Studio editor](docs/images/editor.svg)

*Aether Studio editor: viewport with Gizmo, hierarchy, and schema-driven inspector.*

![Visual scripting](docs/images/script-graph.svg)

*Visual scripting: door & quest logic as a node graph, compiled to a deterministic execution plan.*

![Playable runtime](docs/images/gameplay.svg)

*Playable runtime: quest HUD in the demo world — collect crystals, talk to villagers, open the gate.*

## Why Aether

Most engines assume a human clicks through an editor. Aether assumes an AI agent does the building — so every edit is a serializable, undoable **Command**; every AI output is treated as **untrusted input** until it passes validation; every asset carries **machine-checked license data**; and every claim of "done" is backed by reproducible tests. The result is an engine where an AI can generate a world, a script, or a model — and the system can prove what it did, roll it back, and keep unlicensed content out of commercial builds.

## Features

- **Custom ECS engine core** — zero DOM/Three.js dependencies in `engine-core`; versioned canonical scene JSON with unknown-field preservation and migration chains.
- **Transactional command pipeline** — all edits are commands; WAL + fsync before apply/ack, hash-chained commits, crash recovery, single-writer authority with fencing epochs.
- **Full editor** — selection & Gizmo with preview/submit separation, Hierarchy, schema-driven Inspector, Prefabs with overrides, JSON/MOD config import with malicious-input guards.
- **Visual scripting** — 55-node graph → deterministic compiler → budgeted executor; three-layer event idempotency (durable keys never evicted); node-level diagnostics with reproducible trace hashes.
- **Live preview** — the game runtime runs in an isolated Worker; hot reload via prepare → quiesce → atomic swap with commit-record recovery; leak-counted reloads and a five-scenario crash matrix.
- **AI visual debugger** — deterministic geometry detectors (floating / buried / road & bridge connectivity / out-of-bounds), zero false positives on a counterexample set, authorized single-transaction batch repair with Undo.
- **License-governed asset library** — license as first-class data: four-layer judgment (asset / model weights / model code / generation result), commercial & non-commercial menus, License-Unverified quarantine, export gate with a LICENSES manifest.
- **AI asset generation** — provider task model with queue/cancel/timeout/retry/recovery, license inheritance on ingest, and an agent-mediated channel where a connected AI agent fulfills generation tasks through a hash-validated file channel.
- **Professional 3D** — geometry quality suite (manifold / normals / UV / self-intersection detection with defect fixtures), parametric generators, PBR, LOD, Rapier-verified colliders, GLB round-trip.
- **External tool integration** — CLI / HTTP / file-delivery / MCP channels with sandboxing, mandatory script-hash registration, and governance-chain import; external tools can never write the authoritative scene directly.
- **Plugins** — local JavaScript plugins run in sandboxed child processes behind a default-deny permission gate: explicit per-permission grants with risk levels, revocation that linearizes against in-flight edits and persists across restarts, and a hash-chained audit log. Plugins edit scenes only through the command pipeline, import assets through the license/quality gates, register script nodes with capability badges, and contribute declarative editor panels. Transactional install/upgrade/rollback with dependency resolution; two sample plugins included. Local only — no marketplace or auto-update.
- **Visual novels (2.2.0)** — a complete 2D visual-novel path: JSON story format (scenes, sprite placements with expression swaps, choices with flag conditions, multiple endings, CG unlocks), a validator that rejects dangling targets and dead ends with located errors, and a deterministic runtime (backlog, skip-read/skip-all, integrity-hashed save snapshots). The player runs visual novels with a title screen, typewriter dialogue, 6 save slots, a CG gallery, per-line voice playback, procedural ambient music (labeled as such), and live Chinese/English switching. The editor has a visual-novel panel (scene/line/choice editing, live validation, embedded preview, bundle export), and a CLI builds a static web package through the same governed build path as 3D games. Ships with a complete sample game, 《潮汐信 / Letters of the Tide》 (16 scenes, 2 endings, bilingual, voiced). Sample art is AI-generated with unverified license terms and stays quarantined as a non-commercial sample; sample voices are local text-to-speech.
- **AI world building** — World Blueprint planning separated from execution, deterministic single-transaction world generation, terrain-aware placement, geometry quality loop, and a complete playable demo world (village + river + bridge + road network + forest + mountains) driven by visual-script gameplay.
- **Terrain & world builder** — chunked heightfield terrain with LOD, roads/rivers/bridges/buildings, world audit with structured fix suggestions.
- **Game runtime** — fixed-step simulation, character controller, NPC navigation, quests/interactables, save/load; standalone player shell.
- **Performance lab** — reproducible benchmark suite with load-contamination control: every run classified VALID/CONTAMINATED/INVALID, formal claims require ≥3 independent-process VALID runs, contaminated samples never mixed into pass claims.
- **QA lab** — six read-only detector classes (collision, navigation, asset, flow, runtime, UI) with reproducible report bindings and authorized single-transaction repairs; environment fingerprints, four-class evidence labels, append-only failure records, contamination-aware performance budgets, a cross-package integration matrix and a real-process fault-injection suite.
- **Authoring helpers** — `aether doctor` health check; asset reference report + deletion guard; duplicate asset finder with license-conflict flagging; Blueprint preset gallery (island/canyon/harbor/plains) and seed variants with preview-before-commit; script-graph node search; Hierarchy filtering; read-only Undo history timeline over WAL records; shortcut cheatsheet from a single-source catalog; Player PNG screenshot export.

## Architecture

```
apps/editor        React + TypeScript + Vite editor (localhost)
apps/player        Standalone runtime shell (export target)
packages/
  engine-core      ECS, scene model, serialization, commands, diagnostics, license model
  renderer         Render abstraction + Three.js WebGL2 backend
  physics          Rapier physics wrapper (fixed 60 Hz)
  runtime          Game runtime (controller / NPC / quests / saves)
  terrain          Chunked terrain geometry, LOD, scatter
  scripting        Visual scripting graph → compiler → executor
  preview          Worker-isolated live preview & hot reload
  asset-pipeline   Import / validation / registration
  asset-library    License-governed asset library & source adapters
  providers        AI generation provider framework & task queue
  modeling         3D quality suite, generators, GLB IO, LOD/colliders
  external-tools   External tool registry & channel isolation
  plugin-sdk       Plugin manifest, permission catalog, typed API
  plugin-host      Sandboxed plugin runtime & capability gate
  world-builder    World Blueprint, planning, generation executor
  visual-novel     Visual-novel story format, validator, deterministic runtime
  core-host        Authoritative host process (single-writer, WAL, IPC)
  editor-ui        Design-system components
  agent-tools      Agent tool definitions (Gateway / CLI / MCP)
services/backend   Python FastAPI + SQLite
tests/             Cross-package integration & E2E tests
docs/              Specifications, module reports, review archives, evidence
```

Design invariants: the backend Core Host holds the single authoritative scene state (the editor is a read-only mirror); the command pipeline is the only scene-write path; AI output is untrusted until validated; unknown licenses never default to commercial.

## Quick start

Requirements: Node.js 24+, pnpm 12+, Python 3.12+.

```bash
pnpm install

# Backend (Core Host + API)
AETHER_DEV=1 AETHER_DATA_DIR=./data services/backend/.venv/bin/uvicorn app.main:app \
  --app-dir services/backend --host 127.0.0.1 --port 8000

# Editor
pnpm --filter @aether/editor dev   # http://127.0.0.1:5173
```

Run tests:

```bash
pnpm test                                  # all packages
pnpm --filter @aether/engine-core test     # a single package
cd services/backend && .venv/bin/python -m pytest tests/ -q
npx tsx tests/e2e-m5-world.mts             # end-to-end (needs CHROME env for headless Chrome)
```

## Building games with an AI agent

Agents building complete games with Aether should start from the [AI Game Authoring Guide](docs/AI_GAME_AUTHORING_GUIDE.md): scene building, gameplay logic, diagnostics and repair, and verified export, with runnable examples and a machine-readable capability manifest generated from the real registries.

## Run it inside an AI agent

Aether is built to be operated by AI agents and bots, not just by people clicking an editor. Everything an agent needs is machine-readable: a CLI, an HTTP API on the local engine host, a capability manifest generated from the real registries, and step-by-step authoring chapters written for agents. Three concrete ways people run it:

- **A personal AI agent on its own machine** (for example a Muse-style assistant with shell and browser access): the agent installs the engine, reads the authoring guide, writes scenes, story scripts and gameplay through the CLI/API, runs the validators and tests, exports a playable build, and ships it. This is literally how Aether itself is developed, and how the bundled sample games — including the visual novel *Letters of the Tide* — were produced: an AI agent authored the content, generated the art and voice assets, and verified both endings with automated playthroughs.
- **A coding agent in an IDE or terminal**: point the agent at the capability manifest plus the authoring chapters. It scaffolds a project, writes story/scene content against the real APIs (never invented ones — the manifest is generated from the registries and a verifier checks the guide against it), runs validation, fixes what the diagnostics report, and exports for web, Windows portable, or Android.
- **A chatbot or bot service**: a bot backend calls the engine's local HTTP API to generate, validate and export games on request — for example "make me a short visual novel about a lighthouse" — and hands the user a link; the exported game runs in the browser with no engine server needed.

What is verified, honestly: agent-driven authoring was proven by an independent exam in which an agent that had not seen the engine built a complete playable game using only the guide and manifest. Visual-novel exports are verified end-to-end in a real browser, including running from local files with no server. The Android export generates a complete wrapper project; building the actual APK still requires an Android SDK on the publisher's machine and is marked unverified until that build and a device run are done. Windows portable packages are structure-verified; a real Windows run is still pending. Per-platform evidence lives in [docs/PLATFORM_MATRIX.md](docs/PLATFORM_MATRIX.md).

## Deploy on an Ubuntu server

Aether runs on Ubuntu (developed and verified on Ubuntu 24.04): the Python backend + Node Core Host as services, the editor and player as static sites. A deployment package (install script, systemd units, nginx example, update script) lives in `deploy/ubuntu/`; see [docs/DEPLOY_UBUNTU.md](docs/DEPLOY_UBUNTU.md).

```bash
git clone https://github.com/zhonglike/project-aether.git
cd project-aether
sudo bash deploy/ubuntu/install.sh
```

**Startup update check:** every engine start checks GitHub for a newer release and tells you when one is available (the editor shows a dismissible notice). Updating is always your choice — the check never blocks startup and never auto-updates.

Aether is local-first and single-writer by design: services bind to localhost by default. For public exposure put them behind a reverse proxy with TLS and authentication; there is no multi-user account system yet.

## Deploy on Windows

A script-based Windows deployment package (PowerShell installer, start/stop/status scripts, Scheduled Task service mode, update script with rollback points) lives in `deploy/windows/`; see [docs/DEPLOY_WINDOWS.md](docs/DEPLOY_WINDOWS.md). The same startup update check runs on every start.

```powershell
git clone https://github.com/zhonglike/project-aether.git
cd project-aether
powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1
```

Honest status: this is a script package, not an NSIS/MSI installer. A first real-PC deployment ran the engine in degraded mode; the reported issues (dependency pinning, fsync, IPC transport, scene-close process hygiene, lock helper) are fixed and regression-verified on Linux, with a Windows verification checklist in the guide for re-confirmation on your machine. Windows file-lock concurrency stays fail-closed until the lock test suite passes on real hardware. See the remediation report in `docs/WINDOWS_REMEDIATION_REPORT.md`.

## Platform support

Platform states follow a strict rule: a platform is only called supported when install, startup, inter-process communication, filesystem behavior, persistence and crash recovery, lifecycle, the editor, the runtime, assets, building, and security have all been verified with evidence on real hardware or a real browser. Compiling successfully is not support. Full per-domain evidence tables live in [docs/PLATFORM_MATRIX.md](docs/PLATFORM_MATRIX.md).

- **Linux (Ubuntu 24.04, x86_64) — supported.** The development and verification platform: the single-writer lock, write-ahead-log crash recovery, local IPC, editor, preview, and export paths are all covered by automated evidence re-run on 2026-12-05 (see `docs/evidence/m17-linux/`). Boundary: graphics run through software rendering in the verification environment, so real-GPU rendering performance is not yet verified; support covers functional behavior, not frame-rate claims. Other distributions and CPU architectures are not separately verified.
- **Web (browser) — experimental.** The production editor and exported games were exercised end-to-end in a real browser session on 2026-12-05: scene editing with hash-checked undo/redo, live preview play, and an exported game completing its quest from a plain static server with no backend running (see `docs/evidence/m17-web/`). It stays experimental because that evidence used headless Chromium with software rendering — not real GPU hardware — and only one browser engine; Firefox and Safari are untested.
- **Windows 10/11 (x64) — experimental.** A first real-PC deployment ran the engine in degraded mode; the reported problems are fixed and regression-verified on Linux, and a verification checklist plus a file-lock test suite are ready to re-run on a real Windows machine. Until that evidence exists, Windows file-lock concurrency stays fail-closed by design.
- **macOS — unsupported.** Not yet verified; the POSIX-based code paths need testing on real macOS hardware before any claim.
- **Android — experimental.** Visual-novel (and web) exports can generate a complete Android wrapper project: a fullscreen WebView shell with the game bundled offline and saves persisted on-device. The wrapper structure and bundled payload are verified by automated tests; building the actual APK requires an Android SDK on the publisher's machine and is not yet verified (no APK is claimed until one is built and run). iOS remains unsupported.

## Project status

Aether is developed in stages with hard review checkpoints; each subsystem ships with test evidence and an explicit verification status. Current state:

- **Core platform complete**: engine core & command pipeline, terrain/world/runtime, editor & visual scripting & live preview & visual debugger, and the full asset ecosystem (library, AI generation, 3D modeling, external tools, AI world building).
- **Now**: performance lab, ten authoring helpers, the QA lab (six detector classes, fault-injection suite, boundary hardening), and build & export (reproducible transactional builds with license/quality gates, plus a ForgeAX/Tiangong export adapter verified through five equivalence gates) are complete; multiplayer (authoritative co-op over LAN), localization & accessibility (zh-CN/en/de with a translation review queue, keyboard navigation, contrast-audited themes), and the plugin SDK (sandboxed local plugins behind a permission gate) are implemented and tested, pending independent review. **Version 2.2.0** adds visual-novel support with the complete sample game 《潮汐信 / Letters of the Tide》 (see Features). Multi-platform verification: Linux supported, Web and Windows experimental — see Platform support above.
- Honest boundaries: real AI-provider end-to-end paths require the user's own provider credentials (interfaces and offline pipelines are verified; live provider calls are PARTIALLY VERIFIED without credentials). GPU performance and Windows-native verification require real hardware and are tracked as open items, not claimed.

Development documents, module reports, and review archives live in `docs/`. Start with `docs/MODULE_MAPPING.md` for the module canon and `PROJECT_STATE.md` for current state.

## License

Project Aether 2.0 is licensed under the **Apache License, Version 2.0**. See [LICENSE](LICENSE) for the full text.

- You may use, modify, and redistribute Aether, including commercially, under the Apache-2.0 terms (keep the license and attribution notices; mark changed files).
- **Games you make with Aether are yours.** The engine license does not claim your game content, assets, or code. (Assets you import into a game keep their own licenses — Aether's asset library tracks them and blocks unlicensed content from commercial exports.)
- Third-party dependencies (Three.js, Rapier, React, FastAPI, etc.) remain under their own licenses; see [NOTICE](NOTICE).
- Sample assets under `samples/` are development fixtures. AI-generated samples whose generation terms could not be verified are marked License Unverified in the asset library and are **not** cleared for commercial use.

## Contributing

Issues and pull requests are welcome. Please keep the project's evidence discipline: changes to shared subsystems need regression tests, and status claims must match what was actually verified. See `AGENTS.md` for the development rules this repository is built under.

---

*Project Aether 2.0 — 让 AI 能做出完整游戏，也让每一步都可验证、可回滚。*
