# Ember Vale — exam game (guide dogfood)

A complete 3D mini adventure built by following
[`docs/AI_GAME_AUTHORING_GUIDE.md`](../../../AI_GAME_AUTHORING_GUIDE.md)
and nothing else: M0 commands, the diagnose → repair loop, script graphs,
and `buildProject` export. Maker and scorer are the same agent; the
self-score in `docs/evidence/agent-guide/` is **not** an independent exam
pass (the independent exam uses a different maker and judge with hidden
tasks).

## The game

You arrive in Ember Vale. Elder Mira's blessing opens the bridge gate;
beyond it, three vale crystals wait in the east forest, guarded by the
Vale Warden. Collect the crystals and reach the beacon to win — let the
Warden catch you and the vale dims.

- Quests: talk (`elder-talk`), collect 3 crystals (`crystal-quest`,
  reward: medal), reach the beacon (`beacon-reach`).
- Win: all crystals + beacon reached (flag `gameWon`). Lose: Warden
  within 2m (flag `gameLost`). Both evaluated every tick, any order.
- NPCs: Elder Mira (idle, talk), Vale Warden (patrol/chase FSM).
- Interactables: lever (blessing-gated), signpost, 3 crystal pickups,
  beacon trigger.
- World: seeded blueprint generation (village, river, bridge, forest,
  mountains) + exam extension transaction + one generated GLB prop
  through the full license/quality gate chain.

## Run the stages (in order, from the repo root)

```bash
./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/stage-a-backend.mts   # env + HTTP path
./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/build-exam.mts        # Stage B build + diagnostics + recovery
./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/playthrough-exam.mts  # Stage B playthrough (win/lose/save)
./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/faults-exam.mts       # Stage C fault repair
./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/rebuild-exam.mts      # Stage B export + browser + Stage D
```

Each script asserts its checks and throws on failure. Working state lives
in `/tmp/aether-exam-work/`; evidence JSON/PNG lands in
`docs/evidence/agent-guide/`. Prerequisites: `pnpm install`,
`pnpm --filter @aether/player run build`, and a headless Chrome
(`CHROME` env var, or the Chrome-for-Testing binary the rebuild script
auto-detects).

## What each stage proves

- **Stage A** — update-check + doctor + the full backend authoring flow
  (project → scene → open → command → undo → history) over HTTP.
- **Stage B** — world generation, extension transaction, generated-asset
  gate chain, diagnose → repair convergence, checkpoint/WAL crash
  recovery; then a 60-check playthrough: movement, sprint, animation,
  lever denial, blessing, gate, pickups, save/load mid-game, win path,
  lose path with Warden chase, torn-save behavior, step throughput.
- **Stage C** — four injected faults (missing asset, floating +
  interpenetrating colliders, disconnected script node, unreachable
  objective), each detected, repaired via authorized M0 transactions,
  and retested; final full win playthrough on the repaired scene.
- **Stage D** — fresh data dir reopened from the exported scene JSON:
  state hash identical, web rebuild reproducibility hash identical, win
  reproduced. The Stage B web build is also served and driven in a real
  headless Chrome (screenshot + live DOM assertions; SwiftShader).
