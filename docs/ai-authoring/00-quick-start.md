# 00 — Quick start

**When to use:** your first Aether session, or when setting up a fresh
checkout. **Inputs:** a repo checkout, Node ≥ 20, pnpm. **Outputs:** a
verified environment, one committed scene, one playable run.

## 1. Update check (mandatory, every session)

```bash
./node_modules/.bin/tsx tools/cli/src/cli.ts update-check --project .
```

Exit code is always 0. If it reports a newer release, tell the user the
current version, latest version, and release link; never auto-update
without approval. Offline failure is reported as skipped — continue.

## 2. Install and health-check

```bash
pnpm install
./node_modules/.bin/tsx tools/cli/src/cli.ts doctor --project .
```

`doctor` is read-only: exit 0 = healthy, 1 = problems found, 2 = the check
itself failed. It prints suggested fixes; apply them deliberately, then
re-run. Checks cover environment, structure, dependencies, config, asset
references, licenses, and the test inventory (see the manifest
`cli.doctorChecks`).

## 3. First scene (in-process path)

The fastest authoring loop needs no server: construct a `CommandExecutor`
over `MemoryPersistence` and submit commands. Run the worked example:

```bash
./node_modules/.bin/tsx docs/ai-authoring/examples/01-hello-scene.mts
```

It generates terrain, creates a player start and a pickup, grounds them
with `entity.placeOnTerrain`, exercises undo/redo, a permission denial, a
stale-revision rejection, idempotent resubmission, and a clean
`diagnoseScene` pass. The envelope it submits is the core contract:

```json
{
  "commandId": "hello-1",
  "actor": "owner",
  "baseRevision": 0,
  "type": "terrain.generate",
  "params": { "preset": "plains", "seed": 7, "width": 33, "depth": 33, "cellSize": 2, "amplitude": 2, "originX": -32, "originZ": -32, "waterLevel": -2 }
}
```

Rules that matter from day one:

- `baseRevision` is the revision your edit was based on. Read it from
  `ex.currentRevision` (in-process) or `GET /api/scenes/{scene_id}/state`.
- `commandId` is your idempotency key: resubmitting the identical envelope
  replays the recorded result; reusing the id with a different payload is
  rejected with `IDEMPOTENCY_KEY_REUSE`.
- Results are `{status: "committed"}` or
  `{status: "rejected", code, message}`. Rejections change nothing and are
  recorded durably.

## 4. Backend path (editor transport)

The editor talks to a local backend that owns Core Host processes:

```bash
AETHER_DATA_DIR=/tmp/aether-data AETHER_DEV=1 \
  services/backend/.venv/bin/uvicorn app.main:app --app-dir services/backend --host 127.0.0.1 --port 8000
```

Then run `examples/06-backend-quickstart.sh`. The flow:

1. `GET /api/health` (public) — liveness.
2. `GET /api/dev/session` — returns `{token, actor}`; only when
   `AETHER_DEV=1`, otherwise 404. In production the token is read from
   `<data-dir>/backend-token` (mode 0600) by the operator, never pasted
   into chat or Git.
3. `POST /api/projects` with `{"name": "..."}` → `{id, name}`.
4. `POST /api/projects/{project_id}/scenes` with `{"name": "..."}`.
5. `POST /api/scenes/{scene_id}/open` — starts the Core Host.
6. `GET /api/scenes/{scene_id}/state` → `{revision, state, stateHash}`;
   use `revision` as your next `baseRevision`.
7. `POST /api/scenes/{scene_id}/commands` with `{"command": <envelope>}`,
   or `/transactions` with `{"transaction": <envelope>}`.
8. `POST /api/scenes/{scene_id}/undo` with `{}` (or
   `{"targetCommandId": ..., "force": true, "confirm": true}` for
   force-undo, which needs the `scene.force-undo` capability).

Every non-public route needs the `X-Aether-Token` header; the actor
defaults to `owner` and can be overridden with `X-Aether-Actor` when extra
actors are configured. The backend binds 127.0.0.1 only.

## 5. Play something

```bash
pnpm --filter @aether/player run build
./node_modules/.bin/tsx docs/ai-authoring/examples/05-export-web.mts
python3 -m http.server 8899 --directory <output-dir-from-the-example>
```

Open `http://127.0.0.1:8899/`: WASD moves, E interacts, Esc pauses. For
headless proof, see [08-build-and-export](08-build-and-export.md).

## Success checks

- `update-check` ran and its result was reported.
- `doctor` exits 0 (or every problem it lists is understood).
- Example 01 prints PASS with a revision and hash.
- Example 06 completes project → scene → command → undo → history.

## Common errors and recovery

| Symptom | Cause | Recovery |
| --- | --- | --- |
| 401 on backend routes | Missing/wrong `X-Aether-Token` | Re-read the token via dev session (dev only) or the token file; never hardcode it |
| 503 `core host unavailable` | Core Host failed to start | Check the backend log and `doctor` output; on Windows see [09-troubleshooting](09-troubleshooting.md) |
| `INVALID_REVISION` | `baseRevision` ahead of the host | Re-read state, rebuild the envelope on the current revision |
| `PERMISSION_DENIED` | Actor lacks `scene.edit` | Grant via `POST /api/scenes/{scene_id}/permissions/grant` as an authorized actor, or use `owner` |
| Example 05 fails on player bundle | `apps/player/dist` missing | Run `pnpm --filter @aether/player run build` first |

## Platform limits

Linux is SUPPORTED. Windows is EXPERIMENTAL: the backend and Core Host run,
but the authority lock and IPC transport use degraded paths that are not
yet verified on real hardware — author on Linux when you can, and treat
Windows runs as experiments. Web output is EXPERIMENTAL (playable preview;
multi-browser and real-GPU evidence pending).
