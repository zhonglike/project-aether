# 09 — Troubleshooting

**When to use:** something failed and you need the recovery path, not a
guess. **First move, always:** read the actual error code/message, run
`doctor`, and check `historyTimeline` — Aether records rejections
durably, so the evidence is in the system, not in your memory.

```bash
./node_modules/.bin/tsx tools/cli/src/cli.ts doctor --project .
```

## Command rejections (M0)

| Code | What happened | Recovery |
| --- | --- | --- |
| `VALIDATION_ERROR` | Bad params or locked entity | Fix params per manifest; unlock with `entity.setFlags` |
| `INVALID_REVISION` | `baseRevision` is in the future | Re-read state; rebuild on current revision |
| `CONFLICT` / `STALE_READ` | Footprint collided with a newer commit | Re-read, rebase intent, retry once on the new revision |
| `PRECONDITION_FAILED` | Declared precondition false now | Re-evaluate; do not force |
| `PERMISSION_DENIED` / `PERMISSION_REVOKED` | Capability missing at commit position | Grant via permissions API as an authorized actor |
| `IDEMPOTENCY_KEY_REUSE` | Same `commandId`, different payload | Use a fresh `commandId` for a new intent |
| `FOOTPRINT_INCOMPLETE` / `FOOTPRINT_MALFORMED` | Declared sets wrong | Declare the real footprint or omit declarations |
| `UNKNOWN_COMMAND` / `UNKNOWN_ENTITY` / `ENTITY_EXISTS` | Bad type/id | Check the manifest; re-read state |
| `ASSET_NOT_PUBLISHED` / `ASSET_HASH_MISMATCH` / `ASSET_MISSING` | Asset reference invalid | Import/publish first; verify hash ([03-asset-pipeline](03-asset-pipeline.md)) |
| `UNDO_CONFLICT` / `REDO_INVALIDATED` | History moved under you | Re-read `historyTimeline`; target explicitly or accept |
| `RESYNC_REQUIRED` | Incremental changes no longer cover your revision | Fetch full state (`GET /api/scenes/{scene_id}/state`) |
| `WRITE_BLOCKED` | WAL/external-change guard tripped | Diagnose via timeline + store state; `clearWriteBlocked()` only after the cause is understood |
| `WAL_EXTERNAL_CHANGE` / `CORRUPTION_DETECTED` / `PERSISTENCE_FAULT` | Storage anomaly | Stop writing; recover from checkpoint/snapshot; compare `stateHash` before resuming |
| `AUTHORITY_LOCK_HELD` / `AUTHORITY_LOCK_LOST` | Another host owns the scene, or the lock helper died | Find the owning host; never write around the lock (see Windows notes) |
| `MIGRATION_FAILED` | Scene format migration failed | Keep the original bytes; report with the scene id and versions |

## Runtime and scripting failures

| Symptom | Cause | Recovery |
| --- | --- | --- |
| Graph does nothing | Compile errors disabled it at load | Read `rt.scriptDiagnostics`; fix codes (`MISSING_INPUT`, `PERMISSION_NOT_GRANTED`, `TYPE_MISMATCH`, `EXEC_CYCLE`, …); `graph.save` the corrected graph |
| Quest never completes | Wrong `targetId`, insufficient collect supply, or target entity missing | `diagnoseQa` flow class names it (`FLOW_QUEST_TARGET_MISSING`); fix supply/targets |
| Player falls through world | Missing terrain or collider gaps | Check terrain grid exists; diagnose `OUT_OF_BOUNDS`/spawn safety |
| Save load throws | Scene-id mismatch or corrupt save | Load into the same scene; corrupt saves are unrecoverable — the tmp fallback covers crash-mid-save only |
| NPC stuck | Patrol point unreachable or nav blocked | `NAV_UNREACHABLE` names the point; planner relocates it |
| Objective/HUD stale | Script chain broken before `ui.setObjective` | Assert `rt.objective` headlessly; check branch conditions |

## Backend and IPC failures

| Symptom | Cause | Recovery |
| --- | --- | --- |
| 401 | Missing/wrong `X-Aether-Token` | Dev: `GET /api/dev/session` (needs `AETHER_DEV=1`). Otherwise read `<data-dir>/backend-token` as the operator; never paste tokens into chat/Git |
| 404 on dev session | `AETHER_DEV` not set | Expected outside dev; use the token file |
| 502 with an IPC error code | Core Host IPC failure | `IPC_AUTH_FAILED`: stale token after host restart — re-open the scene. `IPC_EPOCH_MISMATCH`: host restarted under you — re-read state. `IPC_ACTOR_MISMATCH`: actor header vs host binding — align `X-Aether-Actor` |
| 503 `core host unavailable` | Host process failed to start | Read backend/host logs; run `doctor`; check data-dir writability |
| Scene close returns 500 | Host close genuinely failed (never faked) | Read the error; retry close; if the host is wedged, restart the backend — WAL recovery makes this safe |
| Editor shows stale scene | Mirror missed changes | `GET /api/scenes/{scene_id}/changes?since=<rev>`; on `RESYNC_REQUIRED` fetch full state |

IPC security invariants (do not weaken): loopback only, per-host random
token (never in logs/argv/project files), auth failure rejects commands,
and every IPC command still passes M0 permission/transaction/fencing
checks. IPC is a transport, never a second write path.

## Windows (EXPERIMENTAL) — read before debugging

- The authority lock uses a LockFileEx helper that **only holds the OS
  lock**; it never writes WAL/scene data. If the helper dies, the host
  immediately loses write qualification (`AUTHORITY_LOCK_LOST`) — this is
  correct behavior, not a bug to retry through. Restart the host cleanly.
- IPC on win32 uses TCP loopback with a per-host random token in a 0600
  discovery file; stale tokens are rejected. Re-open the scene after any
  host restart.
- fsync and close paths have win32-specific handling; a close failure
  surfaces as HTTP 500 with the real error.
- None of this is verified on real Windows hardware yet (TD-010 remains
  NOT VERIFIED). Prefer Linux for authoring; treat Windows failures as
  platform experiments and record them as such.

## Player/export failures

| Symptom | Cause | Recovery |
| --- | --- | --- |
| Blank page | Player bundle stale or JS error | Rebuild player + export; check browser console via `--dump-dom` |
| Scene 404 | `scenes/scene1.json` missing | Rebuild; the primary scene is aliased at staging |
| Game loads, wrong scene name/objective | Old build directory served | Serve the fresh `allocateOutputDir` path; compare `reproducibilityHash` |
| Screenshot black | SwiftShader flags missing | Use `--enable-unsafe-swiftshader --use-angle=swiftshader` |
| Build blocked at license gate | Quarantined asset | See [03-asset-pipeline](03-asset-pipeline.md); do not bypass |

## When you are truly stuck

1. Reproduce minimally (smallest scene/graph that fails).
2. Capture: error code + message, revision, `stateHash`, the exact
   envelope/graph, and `historyTimeline` around the failure.
3. Check whether the guide or the code is wrong: if a documented step
   fails on a clean checkout, fix the guide or the code and record it —
   never silently work around a broken documented path.
4. Say plainly what is blocked and what evidence you have. A precise
   "cannot, because X (evidence)" beats a vague workaround.
