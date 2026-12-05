# 06 — Debugging and QA

**When to use:** after every generation or edit batch; when something
looks wrong; before export. **Inputs:** a scene + revision.
**Outputs:** a clean diagnostics report, or a repaired scene with
before/after evidence.

## The loop (memorize this)

1. **Diagnose** (read-only): `diagnoseScene` for geometry, `diagnoseQa`
   for gameplay QA. Detectors never write the scene.
2. **Plan**: `planBatchFix(report, issueIds, scene, currentRevision)`
   returns fix commands plus explicit rejections. Planning is pure.
3. **Authorize + execute**: submit the plan's commands as ONE M0
   transaction (`submitTransaction`). This is the only repair write path.
4. **Re-diagnose** and repeat until clean. Then re-run playthrough
   assertions — repairs can move POIs.

`examples/02-build-village.mts` runs this loop on a generated world;
`examples/04-diagnose-repair.mts` shows it on planted faults.

## Geometry diagnostics (`diagnoseScene`)

Types: `FLOATING`, `BURIED`, `ROAD_DISCONNECTED`, `BRIDGE_DISCONNECTED`,
`BRIDGE_END_FLOATING`, `BRIDGE_END_BURIED`, `BRIDGE_BURIED`,
`OUT_OF_BOUNDS`. Each issue carries `measured` values, `threshold`s, an
`evidence` string, and a `fix` suggestion (`autoFixable`, target
position, ready-made commands). Bounds come from `Building` first, then
`Collider`, then primitive sizes (asset meshes without colliders use a
unit-box approximation — give important meshes real colliders). Logic
components (`Light`, `Camera`, `PlayerStart`, `Quest`, `Trigger`) and
`Road`/`River`/`Bridge`/`WaterBody` are non-physical. Exempt deliberate
exceptions with tags `m13:exempt` / `m13:exempt-<kind>` or a
`Diagnostics` component — exemptions are recorded, not silent.

Default tolerances (manifest `diagnostics.defaultConfig`): float gap
0.35m, contact 0.12m, bury 0.15m. Buildings get foundation sink allowance;
rocks and trees get small sink allowances.

## QA detectors (`diagnoseQa`)

Six classes, each with measured evidence and fix suggestions:

| Class | Types | Catches |
| --- | --- | --- |
| collision | `COLLISION_INTERPENETRATION` | AABB overlap beyond penetration/contact tolerances (resting contact is legal) |
| navigation | `NAV_UNREACHABLE` | Items, interactables, NPC spawns/patrol points, reach-quest targets the player cannot reach |
| asset | `ASSET_REF_MISSING`, `ASSET_LICENSE_BLOCKED` | Dangling asset refs; quarantined/noncommercial assets in commercial mode |
| flow | `FLOW_QUEST_TARGET_MISSING`, `FLOW_QUEST_CYCLE`, `FLOW_SWITCH_TARGET_MISSING`, `FLOW_INTERACT_TARGET_MISSING` | Unsatisfiable quests, reward cycles, dangling scene switches, broken interact bindings |
| runtime | `RUNTIME_SPAWN_BLOCKED`, `RUNTIME_SPAWN_UNSAFE` | Spawn inside geometry, excessive fall, submerged spawn |
| ui | `UI_BINDING_MISSING`, `UI_TEXT_OVERFLOW`, `UI_DUPLICATE_ID` | Dangling UI bindings, overlong text, duplicate ids |

Inputs are explicit: pass `assetIndex` (from `LibraryStore`) or the asset
detector is skipped *and says so* in `skipped`; pass `knownSceneIds` for
switch-target existence; `commercialMode` upgrades license findings to
errors. Absent inputs never fabricate findings. Adapt QA reports into
the repair path with `qaReportAsDiagnosticReport`.

Repair notes that matter:

- Collision fixes separate **horizontally** (preserving grounding), so
  the loop converges instead of oscillating with `FLOATING`/`BURIED`.
- `NAV_UNREACHABLE` fixes relocate the POI to the nearest reachable cell
  (patrol-point fixes rewrite `Npc.patrolPoints`). Nav reachability is a
  grid-step model (`navMaxStep` 0.9m): a relocation onto a steep slope
  can be nav-reachable yet still defeat the physics character
  controller. Always re-run the playthrough after a nav repair; if the
  player cannot actually walk there, relocate manually to a verified
  walkable spot and record the escalation.
- `ASSET_REF_MISSING` is deliberately not auto-fixable — the engine will
  not invent a replacement asset. Rebind via `asset.place` yourself.
- Script-graph faults are *not* M13/QA findings: the scripting compiler
  and `rt.scriptDiagnostics` own them ([04-gameplay-logic](04-gameplay-logic.md)).
  State that boundary in evidence instead of pretending one detector
  covers everything.

## Planning rejections

`planBatchFix` rejects with `STALE_DIAGNOSIS` (report revision ≠ current),
`STALE_OBJECT` (object changed since detection), `OBJECT_MISSING`,
`LOCKED`, `NOT_AUTO_FIXABLE`, `UNKNOWN_ISSUE`. Same-object fixes merge
(a rebuild supersedes a position fix; geometry Y fixes merge with
horizontal QA fixes). A rejected plan changes nothing — re-diagnose and
re-plan.

## Other debugging surfaces

- `auditWorld(scene)` — structural world audit beyond geometry.
- `compileGraph(graph)` — full graph validation with located diagnostics
  (`MISSING_INPUT`, `PERMISSION_NOT_GRANTED`, `EXEC_CYCLE`, `UNREACHABLE`
  warnings, …). `rt.scriptDiagnostics` shows why a graph was disabled.
  **Warnings do not block `graph.save` or builds** — an `UNREACHABLE`
  warning on a quest/gate effect node means that gameplay silently never
  fires. Treat zero diagnostics (errors AND warnings) as the bar before
  saving a graph; the editor QA panel （诊断） lists graph compile
  diagnostics next to geometry/QA findings. Navigation detection covers
  gates standing on bridge decks: a closed gate makes objectives beyond
  it `NAV_UNREACHABLE` (an opened/raised gate and low deck props do not).
- `ex.historyTimeline(limit)` — the durable command/decision timeline:
  what committed, what was rejected, and why.
- `aether doctor` — environment/structure/license health, read-only.
- `GET /api/scenes/{scene_id}/changes?since=<rev>` — incremental resync;
  `RESYNC_REQUIRED` means fetch full state instead.
- Crash recovery: reopen the `SceneStore`, `recover()`, compare
  `getStateHash()`. `ex.writeBlocked` / `clearWriteBlocked()` gate writes
  after WAL anomalies — diagnose before clearing.

## Fault injection (prove your repairs)

To verify a repair path, plant faults through M0 commands (so they are
undoable and recorded), then detect → repair → retest:

1. Missing asset: `component.set` a `MeshRenderer.mesh.assetId` to an
   unknown id → `ASSET_REF_MISSING` + build preflight failure → rebind
   with `asset.place`.
2. Bad collider: lift an entity +5m (`FLOATING`) or overlap two colliders
   (`COLLISION_INTERPENETRATION`) → `planBatchFix` transaction.
3. Disconnected script node: `graph.save` a graph with one required edge
   removed → `MISSING_INPUT` at compile, graph disabled at runtime →
   save the corrected graph.
4. Unreachable objective: `entity.placeOnTerrain` a quest item onto a
   sealed peak → `NAV_UNREACHABLE` → planner relocation.

Record before/after reports (`resultHash`/`reportHash` make comparisons
exact) plus a playthrough retest per fault.

## Success checks

- Zero error-severity issues in both reports; every warning either fixed
  or explicitly accepted with a reason.
- Zero graph compile diagnostics (errors and warnings, incl.
  `UNREACHABLE`) before `graph.save` — warnings are non-blocking, so
  this check is yours to enforce.
- Repair loop converges (bounded rounds; same issue ids do not recur).
- Playthrough assertions still pass after repairs.
- Undoing the repair transaction restores the faulty state (proof the
  repair was one authorized unit).

## Common errors and recovery

| Symptom | Cause | Recovery |
| --- | --- | --- |
| `STALE_DIAGNOSIS` | Scene moved since diagnosis | Re-diagnose at current revision, re-plan |
| Repair loop oscillates | Vertical separation vs grounding (fixed in engine) or genuinely conflicting fixes | Update the engine; if it persists, relocate one object manually via `entity.placeOnTerrain` and record why |
| Detector skipped | Missing `assetIndex`/`knownSceneIds` | Pass real inputs; treat `skipped` as "not checked", never as "passed" |
| Issue on a deliberate design | e.g. cantilevered prop | Exempt with `m13:exempt-<kind>` tag + a recorded reason |
| Graph fault invisible to QA | Wrong detector family | Use `compileGraph` / `rt.scriptDiagnostics` |

## Platform limits

Diagnostics are deterministic and platform-identical (pure functions over
scene JSON). Performance of diagnosis scales with entity count; on very
large scenes measure before assuming ([07-performance](07-performance.md)).
