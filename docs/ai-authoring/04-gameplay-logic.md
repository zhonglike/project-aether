# 04 — Gameplay logic

**When to use:** making a scene playable — player, pickups, quests, NPCs,
triggers, script graphs, win/lose, saves. **Inputs:** a built scene.
**Outputs:** a `GameRuntime` session whose behavior you can assert
headlessly.

## The runtime scene contract

`GameRuntime.load(scene)` interprets components as gameplay:

| Component | Runtime meaning |
| --- | --- |
| `PlayerStart` (`yaw`) | Spawn point (exactly one should exist) |
| `Interactable` + `Item` | Pickup: grants `itemId` once, then hides |
| `Interactable` (other `kind`, e.g. `use`, `lever`, `talk`) | Emits an `interact` event for scripts; `once` latches |
| `Quest` | `objectiveKind: collect` (inventory count of `targetId`), `reach` (within 3m of target entity), `talk` (talk to target NPC); `count`, `rewardItemId` |
| `Trigger` | Proximity (`radius`): `message`, `questComplete` (force-complete `questId`), `sceneSwitch` (`targetScene`) |
| `Npc` | Agent: `behavior` (`patrol`/`wander`/`idle`), `speed`, `senseRange`, `patrolPoints`, `displayName` |
| `Collider` + `Rigidbody` | Rapier bodies; `isTrigger` colliders sense without blocking |

Interaction picks the nearest target in range: interactables use 3D
distance against their `range`; NPC talk works within 2.5m (2D) and shows
`与 <name> 对话`. `rt.currentInteractTarget()` returns
`{entityId, kind, prompt, distance}` or null — assert on it in tests.

Quests recompute `collect` progress from inventory and grant
`rewardItemId` on completion. Events surface in `rt.events`:
`pickup`, `interact`, `questComplete`, `trigger`, `sceneSwitch`,
`npcTalk`, `message`. Sound requests accumulate in `rt.sfxRequests`
(evidence even without an audio device).

## Driving the runtime

```ts
const rt = new GameRuntime();
await rt.load(structuredClone(ex.getState()));
rt.step(FIXED_DT, frame);        // fixed-step 60 Hz; frameDt clamped to 0.25
await rt.flushScripts();          // let script intents land
rt.save(storage, 'slot1');
const data = rt.loadSave(storage, 'slot1');
```

Input actions: `moveForward`, `moveBack`, `moveLeft`, `moveRight`,
`jump`, `sprint`, `interact`, `pause`, `cameraToggle`. For deterministic
tests use raw `InputFrame`s or `ScriptedInput` (`hold`/`press`/`wait`).
The steering pattern that works everywhere (player yaw 0 faces −Z):

```ts
const desiredYaw = Math.atan2(-dx, -dz);
const lookYaw = wrapAngle(player.yaw - desiredYaw);
rt.step(FIXED_DT, { held: new Set(['moveForward']), pressed: new Set(), lookYaw, lookPitch: 0 });
```

Add `moveRight` when progress stalls (wall sliding). Player config
(`walkSpeed` 4.5, `sprintMultiplier` 1.8, `eyeHeight` 0.72,
`thirdPersonDistance` 5.5) can be overridden per scene via
`settings.runtime` (`playerConfigFromScene`).

## NPC behavior

`NpcAgent` runs an FSM: `patrol` (A* over a nav grid), `chase` (perception:
`senseRange`, 120° FOV, hearing at 0.5× range; chase speed = `speed ×
1.4`), `return` (after 3s without sighting), `idle`, `talk` (2s on talk
start). Observe `rt.npcs.get(id).fsmState` in tests. Honest boundary: NPC
physics bodies are static at spawn; movement is kinematic render sync, so
a chasing NPC does not push physics objects. Script control:
`npc.talk`, `npc.moveTo`, and `npc.setBehavior` — note the node enum
offers `patrol|idle|chase|flee` but the runtime accepts only
`patrol|wander|idle`; `chase`/`flee` fail at the sink (documented
mismatch; drive chase through perception instead).

## Script graphs

Gameplay rules beyond the component contract live in graphs stored via
`graph.save`. A `GraphDocument` is
`{format:"aether-graph", formatVersion:1, graphId, name, version,
permissions:[], variables:[], nodes:[{id,type,x,y,params}],
edges:[{id,from:{node,port},to:{node,port}}], groups:[]}`.

Compile before you save — and trust the compiler, not hope:

```ts
const { plan, diagnostics } = compileGraph(graph);
if (!plan) throw new Error(diagnostics.map(d => `${d.code}: ${d.message}`).join('\n'));
```

Key rules (all enforced with located diagnostics):

- **Permissions.** Effect nodes need their capability in
  `graph.permissions` (`PERMISSION_NOT_GRANTED` otherwise): e.g.
  `scene.setTransform` → `scene.transform`, `game.setFlag` →
  `game.flags`, `ui.showMessage`/`ui.setObjective` → `ui.message`,
  `audio.playSfx` → `audio.play`, `anim.play` → `anim.control`.
- **Input binding.** A data input binds to its incoming edge, else to a
  same-named node param, else to the port default. Required inputs with
  none of these fail with `MISSING_INPUT`. Wire constants explicitly
  (`math.constNumber`, `math.constBool`, `math.constString`) — it reads
  better in evidence than param-binding.
- **Event filters.** `event.onInteract`/`event.onNpcTalk` filter by param
  `entityId`; `event.onPickup` by `itemId`; `event.onQuestComplete` by
  `questId`. Empty string means "any".
- **Persistence classes.** Persistent intents survive save/load
  (`scene.setTransform`, `scene.setVisible`, `scene.setPersistentField`,
  `game.giveItem`, `game.setFlag`, `game.completeQuest`,
  `game.switchScene`, `npc.talk`, `var.set`). Transient ones do not
  (`scene.setComponentField`, `physics.applyImpulse`, `anim.*`,
  `npc.setBehavior`, `npc.moveTo`, `ui.*`, `audio.playSfx`). Script-set
  component fields deliberately stay out of saves — use
  `scene.setPersistentField` for state that must persist.
- **Durable events.** `questComplete` and `pickup` deliveries are
  idempotent forever (durable keys are never evicted): re-delivering a
  quest-complete event cannot double a reward.
- **Atomic blocks.** `flow.atomic` groups intents transactionally;
  external intents (`ui.showMessage`, `audio.playSfx`, `game.switchScene`,
  `npc.talk`, `net.sendLocal`) are rejected inside them
  (`EXTERNAL_IN_ATOMIC`).

An illegal graph is disabled at runtime load with located diagnostics in
`rt.scriptDiagnostics` — it never executes half-way. If your game "does
nothing", check there first.

## Win/lose pattern (exam-proven)

Keep win/lose in flags, evaluated every tick so quest order does not
matter:

- `event.onTick` → `flow.branch` on
  `logic.and(game.getItemCount(crystal) >= 3, game.getQuestStatus(beacon).progress >= 1, logic.not(game.getFlag(gameWon)), logic.not(game.getFlag(gameLost)))`
  → `game.setFlag(gameWon)`, `ui.setObjective(...)`, `audio.playSfx(questComplete)`.
- Lose branch: `math.distance(scene.getPosition(__player), scene.getPosition(warden)) <= 2.0`
  with the same not-won/not-lost guards → `game.setFlag(gameLost)`.

`scene.getPosition` resolves `__player` to the live player position and
NPC ids to live NPC positions. Objectives come from `ui.setObjective`
(input `text`, wired from `math.constString`); the player HUD displays
`rt.objective`. Guard every objective setter with the terminal flags: a
pickup event and the winning tick can land in the same flush (the player
may pass a reach target before finishing collection), and an unguarded
pickup branch will overwrite the win objective with a stale one. The exam
game's pickup chain branches on `gameWon` first for exactly this reason.

## Saves

`rt.save(storage, slot)` writes `<slot>.tmp`, verifies it parses, then
publishes — a crash mid-save leaves either the old save or a loadable tmp.
`loadSave` prefers the main slot, falls back to `.tmp` only when the main
slot is absent, and throws on scene-id mismatch or corrupt data
(`parseSave` validates strictly). `SaveData` (version 1) carries player
pose, inventory, quests, flags, consumed interactables, fired triggers,
play time, and script state (variables, transform overrides, persistent
fields) — so a script-opened gate is still open after reload. Storage is
pluggable (`SaveStorage`); `MemorySaveStorage` serves tests, the player
shell uses `localStorage`.

Editor-side crash recovery is the SceneStore pattern from
[01-project-structure](01-project-structure.md): reopen, `recover()`,
compare `getStateHash()`.

## Success checks

- Playthrough assertions pass: movement distance, interact target, quest
  progress transitions, gate state before/after, win flags, lose flags.
- `rt.sfxRequests` contains the expected cue names.
- Save → fresh runtime → `loadSave` restores inventory, quest progress,
  flags, and script overrides; play continues to the win.
- `rt.scriptDiagnostics` is empty for every shipped graph.

## Common errors and recovery

| Symptom | Cause | Recovery |
| --- | --- | --- |
| Graph does nothing | Compile errors disabled it | Read `rt.scriptDiagnostics`; fix and `graph.save` again |
| `PERMISSION_NOT_GRANTED` | Capability missing from `graph.permissions` | Add the capability the node declares |
| `MISSING_INPUT` | Required input unwired, no param/default | Wire a const node or set the param |
| Objective never updates | `ui.setObjective` text unwired (it has no param) | Wire `math.constString` → `text` |
| Reward granted twice | Non-durable path used for reward | Route rewards through `event.onQuestComplete` (durable) |
| Save load throws | Scene mismatch or corrupt JSON | Load into the same scene id; treat corrupt saves as lost, keep the tmp fallback |
| NPC never chases | Player outside FOV/range, or behavior `idle` | Check `senseRange`, patrol points, and `fsmState` transitions |

## Platform limits

Runtime behavior is deterministic across platforms at fixed step. NPC
nav-grid pathing and physics use the same code everywhere; rendering
differences (SwiftShader vs real GPU) do not affect gameplay assertions.
