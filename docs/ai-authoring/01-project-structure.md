# 01 — Project structure

**When to use:** before writing authoring code, and whenever you need to
know where state lives, what an id means, or which hash proves what.
**Inputs:** none. **Outputs:** a mental model of the data contracts.

## Repository layout

| Path | What lives there |
| --- | --- |
| `packages/engine-core` | M0 command pipeline, scene model, WAL persistence, diagnostics, QA detectors, license/export gates |
| `packages/scripting` | Graph model, compiler, executor (visual scripting) |
| `packages/runtime` | Game runtime: player, NPCs, quests, saves, audio, UI model |
| `packages/renderer` | Three.js WebGL2 backend, primitives, animation state machine |
| `packages/physics` | Rapier physics world and character controller |
| `packages/world-builder` | Blueprints → deterministic worlds via M0 transactions |
| `packages/modeling` | Procedural generators + geometry quality suite |
| `packages/asset-pipeline`, `packages/asset-library` | Format validation, license-governed library |
| `packages/build-export` | Web/Windows builds, manifests, ForgeAX conversion |
| `packages/perf-lab`, `packages/qa-lab` | Benchmarks, quality presets, test matrices/budgets |
| `packages/providers`, `packages/external-tools` | AI provider adapters; external tool channels (staging-gated) |
| `packages/editor-ui`, `apps/editor` | Editor UI (read-only mirror of Core Host state) |
| `apps/player` | Standalone playable shell used by exports |
| `services/backend`, `services/core-host` | HTTP API + per-scene authority processes |
| `tools/cli` | `doctor` and `update-check` |
| `tests/` | End-to-end `.mts` scripts run with tsx |

Package tests are vitest suites under `packages/*/test/`. Workspace
packages export from `src/index.ts`; scripts import them via relative
`../packages/<pkg>/src/index.js` paths under tsx, or by package name
(`@aether/engine-core`) inside the workspace.

## The scene document

A scene is one JSON document (`SceneData`, format version 2):

```json
{
  "formatVersion": 2,
  "sceneId": "exam-vale",
  "name": "Ember Vale",
  "settings": { "graphs": {}, "worldBlueprint": {}, "runtime": {} },
  "entities": {
    "crystal-1": {
      "id": "crystal-1", "name": "Crystal", "parentId": null, "tags": [],
      "components": {
        "Transform": { "position": {"x":0,"y":1,"z":0}, "rotation": {"x":0,"y":0,"z":0}, "scale": {"x":1,"y":1,"z":1} },
        "Item": { "itemId": "crystal" }
      }
    }
  },
  "terrain": { "heights": [], "grid": { } }
}
```

- Entities are flat records with `parentId` hierarchy. Unknown keys at
  scene/entity/component level are preserved across load/save — forward
  compatibility is a contract, not an accident.
- Components are typed by the component registry (19 built-ins; see the
  [API reference](10-api-reference.md)). Field types: `number`, `string`,
  `boolean`, `vec3`, `color`, `assetRef`, `any`. Unknown component types
  and fields are preserved, not dropped.
- `settings` carries scene-level state: `graphs` (script graphs by id),
  `prefabs`, `presets`, `mods`, `runtime` (player config overrides), and
  `worldBlueprint` (generation provenance: blueprint id, version, hash,
  seed).
- Terrain is a height grid (`width`/`depth` vertices, `cellSize` metres,
  origin at `originX`/`originZ`) plus a water level. Heights are sampled
  bilinearly; `entity.placeOnTerrain` grounds an entity from the current
  grid.

## On-disk scene storage (SceneStore)

Durable scenes live in a directory managed by `SceneStore`
(`@aether/engine-core/node`):

- `wal/` — write-ahead log segments (the commit record; recovery replays
  deltas past the last checkpoint).
- `snapshots/` — checkpoint snapshots; a corrupted current manifest falls
  back to the previous generation.
- `manifest.json` — the current generation pointer.
- Asset bytes live beside the scene in the `AssetRegistry` store.

Open pattern (also the crash-recovery pattern):

```ts
const store = new SceneStore(dir);
if (!store.exists()) store.create(emptyScene('my-scene', 'My Scene'));
const ex = new CommandExecutor({
  initialScene: emptyScene('my-scene', 'My Scene'),
  registry: builtinRegistry(), persistence: store, assets: store.assets,
});
await ex.recover(); // replays WAL; compare ex.getStateHash() with expectations
```

`store.checkpoint(state, revision, permissionEpoch, executorState)`
compacts the WAL. `MemoryPersistence` is the ephemeral equivalent for
tests and examples — same executor semantics, no durability.

## Ids and hashes (what proves what)

| Identifier | Meaning |
| --- | --- |
| `commandId` | Idempotency key for one command; same id + same payload replays the recorded result |
| `transactionId` | Atomic batch identity; world generation derives it from the blueprint hash, making regeneration idempotent |
| `revision` | Monotonic scene version; your `baseRevision` must be ≤ current |
| `stateHash` (`getStateHash()`) | Hash of the full scene state; equality proves byte-identical state after recovery/rebuild |
| `sceneHash` (generation report) | Hash of the generated scene; same blueprint + seed ⇒ same hash |
| `planHash` (script compile) | Deterministic hash of a compiled graph plan |
| `reproducibilityHash` (build manifest) | Hash over build payload files (excludes timestamps/build id); equality proves reproducible builds |
| `resultHash` / `reportHash` (diagnostics) | Deterministic hash of a diagnostic report for before/after comparison |

## Build output layout

A web build directory contains the player bundle plus:

- `scenes/<sceneId>.json` per scene, with the primary scene also aliased
  to `scenes/scene1.json` (the player boots `scene1`).
- `graphs/<graphId>.json` per script graph.
- `assets/<assetId>.<ext>` per referenced asset.
- `LICENSES.txt` — the license manifest (always emitted).
- `build-manifest.json` — file inventory + `reproducibilityHash`.

Builds are staged and published atomically: a failed build leaves the
previous build byte-identical. Output directories are allocated
monotonically (`game1`, `game2`, …) under the build root via
`allocateOutputDir`.

## Success checks

- You can name the write path for any change you plan (it is an M0
  command; find it in the manifest `commands` list).
- After recovery, `getStateHash()` matches the pre-crash hash.
- After a rebuild, `reproducibilityHash` matches the previous build.

## Common errors and recovery

| Symptom | Cause | Recovery |
| --- | --- | --- |
| Scene loads but entities missing | Read `state` from the wrong scene id, or stale checkpoint | Verify `sceneId`; run `recover()` and compare revision/hash |
| `WRITE_BLOCKED` on submit | WAL/external-change guard tripped | Inspect via `historyTimeline`; clear only after diagnosing (see [09-troubleshooting](09-troubleshooting.md)) |
| Player shows a 404/blank scene | Primary scene not aliased, or stale build | Rebuild; confirm `scenes/scene1.json` exists in the output |

## Platform limits

Storage semantics are identical on Linux and Windows, but the Windows
authority-lock path is EXPERIMENTAL: the LockFileEx helper only holds the
OS lock (it never writes scene data), and if the helper dies the host
loses write qualification rather than writing unlocked. That path is NOT
VERIFIED on real Windows hardware yet.
