# AI Game Authoring Guide — Project Aether 2.0

This guide is written for AI agents that build complete, playable 3D games
with Project Aether. It documents only APIs that exist in the code: every
command, endpoint, node, and payload named here is verified against
[`capability-manifest.json`](ai-authoring/capability-manifest.json), which is
generated from the real registries by
`tools/generate-capability-manifest.mts` and checked by
`tools/verify-agent-guide.mts`. If this guide and the manifest ever
disagree, the manifest (and the code) wins — fix the guide.

## What Aether is, in agent terms

Aether is a local-first game engine whose entire authoring surface is
machine-operable:

- **One write path.** Every scene change goes through the M0 command
  pipeline (`CommandExecutor.submit` / `submitTransaction`). Commands are
  validated, permission-checked, footprint-checked, WAL-committed, and
  undoable as units. There is no second scene-write channel — not the
  editor, not scripts, not external tools.
- **Deterministic worlds.** Terrain and world generation are seeded and
  reproducible: the same blueprint + seed yields the same scene hash, and
  re-submitting a generation transaction is idempotent.
- **Script graphs, not code files.** Gameplay logic is a visual-scripting
  graph (`GraphDocument`) compiled with located diagnostics, executed with
  budgets and durable-event idempotency, and saved inside the scene.
- **Diagnostics before repair.** Geometry and QA detectors are read-only.
  Repairs are planned (`planBatchFix`) and executed only as authorized M0
  transactions, then re-diagnosed.
- **License governance.** Assets carry four-layer license records; exports
  pass a license gate and ship a `LICENSES.txt` manifest. Unverified
  generated output stays quarantined.
- **Playable exports.** `buildProject` produces a static web build (and a
  Windows portable folder) with a verifiable, reproducible manifest.

## First rule: check for updates at every startup

Before any engine work in a session, run:

```bash
./node_modules/.bin/tsx tools/cli/src/cli.ts update-check --project .
```

If a newer release exists, tell the user the current version, the latest
version, and the release link. Never auto-update without approval. If the
check cannot reach the network it still exits 0 — report it as skipped
(offline) and continue. Then run the read-only health check:

```bash
./node_modules/.bin/tsx tools/cli/src/cli.ts doctor --project .
```

`doctor` never modifies anything; it prints problems with suggested fixes
for you to apply deliberately.

## How to use this guide

1. Start with [00-quick-start](ai-authoring/00-quick-start.md) and run
   `ai-authoring/examples/01-hello-scene.mts` until it prints PASS.
2. Build scenes with [02-scene-building](ai-authoring/02-scene-building.md);
   add gameplay with [04-gameplay-logic](ai-authoring/04-gameplay-logic.md).
3. After every generation or edit batch, run the diagnose → plan → repair →
   re-diagnose loop from
   [06-debugging-and-qa](ai-authoring/06-debugging-and-qa.md).
4. Prove the game plays: headless playthrough assertions (move, interact,
   quest progress, win path, lose path) as in
   `ai-authoring/examples/03-playthrough.mts`, then export with
   [08-build-and-export](ai-authoring/08-build-and-export.md).
5. Look up exact names, params, and routes in the generated
   [10-api-reference](ai-authoring/10-api-reference.md) or the
   [capability manifest](ai-authoring/capability-manifest.json).

Each chapter states when to use it, its inputs/outputs, a minimal runnable
example, common errors, success checks, and recovery steps.

## Capability summary (from the manifest)

| Area | Surface | Verification status |
| --- | --- | --- |
| Scene editing | 46 M0 commands, transactions, undo/redo, permissions | VERIFIED (Windows lock path NOT VERIFIED) |
| Components | 19 built-in component types | VERIFIED |
| Scripting | 64 graph nodes, compiler diagnostics, budgets | VERIFIED (NL-to-graph PARTIALLY VERIFIED) |
| Runtime | player, NPC FSM, quests, triggers, saves | VERIFIED (skeletal animation NOT VERIFIED) |
| Diagnostics/QA | 8 geometry types, 13 QA types in 6 classes | VERIFIED |
| Assets/license | formats, 7 generators, 10-license catalog, export gate | VERIFIED (remote adapters need network) |
| World building | blueprints, presets, seeded generation | VERIFIED |
| Export | web + windows-portable, reproducible manifest, export disposition (core blocks + audited waivers) | VERIFIED for web (real Windows NOT VERIFIED) |
| Multiplayer | authoritative sessions, intents via M0, TCP/WebSocket, resume/replay protection | VERIFIED on Linux localhost/LAN (NAT/TLS out of scope; Windows NOT real-device verified) |
| Backend API | 88 routes, token auth, Core Host IPC | VERIFIED on Linux; Windows EXPERIMENTAL |
| Perf lab | benchmarks, quality presets, evidence classes | VERIFIED (GPU performance NOT VERIFIED) |

Platforms: Linux SUPPORTED; Windows EXPERIMENTAL (degraded lock/IPC paths,
see [09-troubleshooting](ai-authoring/09-troubleshooting.md)); Web
EXPERIMENTAL; macOS/Android/iOS UNSUPPORTED. The authoritative table is in
the manifest `platforms` section.

## Hard rules (do not bypass)

- Scene writes only via M0 commands. Diagnostics never write; repairs go
  through `planBatchFix` + an authorized transaction. Multiplayer clients
  likewise only submit intents; the server commits M0 commands.
- License and quality gates are not optional: unverified assets stay
  quarantined and cannot enter commercial exports.
- External-tool output enters through staging → validation → quality gate →
  license quarantine. Tool-claimed licenses are declarations, not proof.
- Status words must match evidence: IMPLEMENTED is not VERIFIED. A green
  local run proves only the checks that ran; name them.
- Secrets never go in logs, frontend code, or Git. Backend tokens live in
  the data dir (mode 0600) and travel only in the `X-Aether-Token` header.

## Chapter map

| Chapter | Use it when |
| --- | --- |
| [00-quick-start](ai-authoring/00-quick-start.md) | First session: install, update-check, first scene, first run |
| [01-project-structure](ai-authoring/01-project-structure.md) | You need the data model, file layout, ids and hashes |
| [02-scene-building](ai-authoring/02-scene-building.md) | Creating terrain, entities, worlds, prefabs via commands |
| [03-asset-pipeline](ai-authoring/03-asset-pipeline.md) | Importing/generating assets under license governance |
| [04-gameplay-logic](ai-authoring/04-gameplay-logic.md) | Quests, NPCs, triggers, script graphs, win/lose, saves |
| [05-ui-audio-animation](ai-authoring/05-ui-audio-animation.md) | HUD/objective, sound, procedural animation |
| [06-debugging-and-qa](ai-authoring/06-debugging-and-qa.md) | Diagnosing and repairing scenes; fault injection |
| [07-performance](ai-authoring/07-performance.md) | Budgets, benchmarks, evidence classes |
| [08-build-and-export](ai-authoring/08-build-and-export.md) | Shipping a playable build and proving it runs |
| [09-troubleshooting](ai-authoring/09-troubleshooting.md) | Something failed: error codes and recovery |
| [10-api-reference](ai-authoring/10-api-reference.md) | Exact names/params/routes (generated) |
| [11-multiplayer](ai-authoring/11-multiplayer.md) | Authoritative multiplayer: host a session, join by address, coop design |
| [12-localization-accessibility](ai-authoring/12-localization-accessibility.md) | String tables, script text keys, player language/accessibility settings, review-gated translation |
| [13-plugins](ai-authoring/13-plugins.md) | Sandboxed local plugins: permissions, scene tools, script nodes, panels |
| [14-visual-novel](ai-authoring/14-visual-novel.md) | Visual novels: story format, validator, runtime, player mode, editor panel, web export |
| [15-version-management](ai-authoring/15-version-management.md) | Versions: snapshots, non-destructive rollback, migrations, compatibility checks, audit |
| [16-disaster-recovery](ai-authoring/16-disaster-recovery.md) | Backups: verified cuts, content-addressed storage, restore with recovery points and permission tombstones, drills, retention |
| [17-skeletal-animation](ai-authoring/17-skeletal-animation.md) | Skeletal animation: glTF skins/clips, Animator component, state machines, root motion, M0 commands |
| [18-2d-pipeline](ai-authoring/18-2d-pipeline.md) | 2D pipeline: sprites/sheets, tilemaps, frame animation on the G3 state machine, platformer runtime, editor level panel |
| [19-rpg](ai-authoring/19-rpg.md) | RPG: derived stats, item instances + ledger, equipment/shops, quests, dialogues, deterministic turn-based battle, RPG saves |
| [20-card-board](ai-authoring/20-card-board.md) | Card & board games: card instances + zones, deterministic matches, effect settlement budget, visibility projections, projection-only AI, saves/replay |
| [21-agent-mcp](ai-authoring/21-agent-mcp.md) | Agent integration: MCP tools/resources/prompts, grants + audit, idempotency, harness configs (DSH/Claude Code/Codex) |
| [22-racing](ai-authoring/22-racing.md) | Racing games: raycast vehicles + tuning bounds, ordered checkpoints/laps, deterministic replay, AiView-isolated AI drivers, saves, editor panel + player HUD |
| [23-rts-tower-defense](ai-authoring/23-rts-tower-defense.md) | RTS/tower defense: grid A* + would-block build rule, waves/towers, exactly-once economy ledger, deterministic session + autoBot, saves, editor panel + player HUD |
| [24-voxel-streaming](ai-authoring/24-voxel-streaming.md) | Voxel streaming: seeded 16³ chunks + canonical codec, budgeted load/unload/meshing, mine/place objectives + autoBot, saves, editor panel + player HUD |
| [25-anticheat](ai-authoring/25-anticheat.md) | Anti-cheat for networked/competitive play: server-authoritative recomputation, input integrity, visibility culling, anomaly detection, graded disposition, hash-chained evidence + appeal replay, editor panel + player notices |
| [26-rhythm](ai-authoring/26-rhythm.md) | Rhythm games: chart data model (BPM/stops/tap/hold), deterministic logical-clock judgement + calibration + replay, M0 authority, editor chart panel + player HUD |

A complete worked game built by following this guide (the self-scored exam
dogfood) lives in `ai-authoring/examples/exam-adventure/` with evidence under
`docs/evidence/agent-guide/`. It is preparation evidence, not an
independent exam pass: the independent exam (different maker and judge,
hidden tasks) is future work.
