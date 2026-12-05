# 02 — Scene building

**When to use:** creating or editing any scene content — terrain, entities,
structures, prefabs, worlds. **Inputs:** a `CommandExecutor` (in-process)
or an opened backend scene. **Outputs:** committed revisions you can
diagnose, play, and export.

## The command contract

Every edit is a `CommandEnvelope`:

```json
{
  "commandId": "build-42",
  "actor": "owner",
  "baseRevision": 17,
  "type": "entity.create",
  "params": { "entityId": "inn", "name": "Inn" }
}
```

Optional envelope fields: `transactionId`, `declaredReadSet`,
`declaredWriteSet`, `preconditions` (`fieldEquals`, `entityExists`,
`entityAbsent`, `settingEquals`, `terrainHeightEquals`). The executor
validates params, checks the actor's capabilities at commit position,
checks footprints against concurrent commits, verifies asset references,
then WAL-commits. A rejection (`{status:"rejected", code, message}`)
changes nothing.

**Transactions** (`submitTransaction`) apply commands sequentially on an
evolving draft and commit atomically — later commands see earlier ones
(world generation relies on this: `terrain.generate` first, then entities
grounded on it). If any command rejects, nothing commits.

**Revisions.** `baseRevision` older than current is rebased when
footprints allow; a future `baseRevision` is `INVALID_REVISION`; a
footprint collision is `CONFLICT` or `STALE_READ` — re-read state and
retry on the new revision. Commands with `revalidate` (e.g.
`entity.placeOnTerrain`) re-derive their effect from current state, making
them safe rebase cases.

**Undo/redo.** `undo(actor)` undoes the actor's latest command;
`undo(actor, {targetCommandId})` targets one; undoing another actor's
command or forcing past conflicts needs `confirm: true`, and force-undo
needs the `scene.force-undo` capability. A transaction undoes as one unit.
Undo applies recorded deltas directly and is not blocked by entity locks.

**Permissions.** All 46 built-in commands require `scene.edit`. Grants are
durable, sequenced events (`grantPermission`/`revokePermission` bump the
permission epoch). Default grant: `owner` holds `scene.edit`,
`scene.force-undo`, `scene.admin`. Locked entities (`entity.setFlags`)
reject edits with `VALIDATION_ERROR` until unlocked.

## Command families (see the manifest for full params)

- **Entities:** `entity.create` (auto-adds `Transform`; injects a uuid
  `entityId` when absent), `entity.delete`, `entity.rename`,
  `entity.setParent`, `entity.setTags`, `entity.setFlags`,
  `entity.placeOnTerrain` (`entityId`, `x`, `z` — sets Y from terrain).
- **Components:** `component.set` (creates the component if absent, merges
  `fields`), `component.remove`.
- **Terrain:** `terrain.generate` (presets `plains`, `hills`, `mountains`,
  `canyon`, `island`, `valley`; `width`/`depth` 2..1025 vertices),
  `terrain.setHeight`, `terrain.brush`, `terrain.paint`,
  `terrain.setWaterLevel`, `terrain.import`, `terrain.carveChannel`,
  `terrain.flattenPath`, `terrain.flattenBasin`,
  `terrain.generateFromDescription`.
- **World features:** `world.buildRoad`, `world.buildRiver`,
  `world.buildLake`, `world.buildBridge`, `world.placeBuilding`,
  `world.generateTown`.
- **Assets & generation:** `asset.place` (`assetId`, `entityId`, optional
  `contentHash` — validated against published assets), `ai.generatePlace`
  (the one `RESULT_RECORDED` command: its result is recorded for replay).
- **Graphs & scene state:** `graph.save` (`graphId`, `graph`; stored
  version is bumped authoritatively), `graph.delete`, `scene.setSetting`,
  `scene.incrementCounter`, `scene.importConfig`.
- **Prefabs/presets/mods:** `prefab.define`, `prefab.instantiate`,
  `prefab.setOverride`, `prefab.revertOverride`, `prefab.update`,
  `prefab.delete`; `preset.save`, `preset.apply`, `preset.delete`;
  `mod.install`, `mod.setEnabled`, `mod.setSetting`, `mod.uninstall`,
  `mod.instantiateTemplate`.

## Grounding pattern (diagnostics-clean by construction)

Place the entity origin at terrain height and offset the collider so its
bounds bottom sits on the ground:

```ts
await submit('entity.create', { entityId: 'crate', name: 'Crate', components: {
  Transform: { position: { x: 4, y: 0, z: 2 } },
  MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
  Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, offset: { x: 0, y: 0.5, z: 0 }, isTrigger: false },
}});
await submit('entity.placeOnTerrain', { entityId: 'crate', x: 4, z: 2 });
```

Collider `offset.y = size.y / 2` with origin at ground height makes the
world bounds bottom exactly touch the terrain — no `FLOATING`, no
`BURIED`. World-builder POIs follow the same pattern (crystal trigger
`{0.7,1.2,0.7}` offset y 0.6; gate `{0.7,3.2,5.2}` offset y 1.6).

## Whole worlds: blueprints

For a complete explorable scene, prefer `generateWorld` over hand-placing
hundreds of entities (see `examples/02-build-village.mts`):

```ts
const report = await generateWorld(
  { executor: ex, library, readAssetBytes: (id) => registry.read(id), actor: 'owner' },
  demoBlueprint(),
);
```

One call = one atomic transaction: terrain, waterways, roads, bridges,
settlements, vegetation (with POI clearance), POIs, quest entity, gameplay
graph, and provenance setting. Same blueprint + seed ⇒ same `sceneHash`;
re-submitting is idempotent. Start from `demoBlueprint()` or
`buildPresetBlueprint('island' | 'canyon' | 'harbor' | 'plains', opts)`,
or draft one with `planFromRequirement(text, {seed})` and validate with
`parseBlueprint` / `validateBlueprint`. POI kinds: `playerStart`,
`quest`, `crystal`, `lever`, `gate`, `npc`, `signpost`. Blueprint
gameplay (`questId`, `title`, `collectItem`, `collectCount`,
`rewardItem`, optional `leverPoiId`/`gatePoiId`) wires the collect quest
and reward graph; omit the lever/gate ids when your own graph owns gating.

After generation, always run the diagnose → repair loop
([06-debugging-and-qa](06-debugging-and-qa.md)): dense vegetation can
interpenetrate, and repairs can shift POIs, so re-run playthrough checks
after repairing.

## Success checks

- Every submit returns `committed`; revision advances by exactly 1 per
  command (1 per transaction).
- `diagnoseScene` reports zero error-severity issues (warnings understood).
- Regenerating the same blueprint yields the same `sceneHash`.
- Undo returns the scene to the previous `stateHash`.

## Common errors and recovery

| Code | Meaning | Recovery |
| --- | --- | --- |
| `VALIDATION_ERROR` | Missing/mistyped param, or locked entity | Fix params per the manifest; unlock via `entity.setFlags` if locked |
| `UNKNOWN_COMMAND` | Type not in the registry | Check spelling against the manifest `commands` |
| `UNKNOWN_ENTITY` / `ENTITY_EXISTS` | Bad or duplicate `entityId` | Re-read state; choose a fresh id |
| `CONFLICT` / `STALE_READ` | Footprint collision with a newer commit | Re-read state, rebuild on current revision, retry |
| `PRECONDITION_FAILED` | A declared precondition no longer holds | Re-evaluate intent against current state |
| `PERMISSION_DENIED` | Actor lacks `scene.edit` at commit position | Grant the capability or act as an authorized actor |
| `ASSET_NOT_PUBLISHED` / `ASSET_HASH_MISMATCH` | `asset.place` reference invalid | Import/publish the asset first ([03-asset-pipeline](03-asset-pipeline.md)) |
| `FOOTPRINT_INCOMPLETE` | Declared read/write set too small | Declare the real footprint or omit declarations |

## Platform limits

Command semantics are platform-identical. On Windows (EXPERIMENTAL) the
WAL lock runs through a helper that only holds the OS lock; if the helper
dies the host stops accepting writes (`AUTHORITY_LOCK_LOST`) instead of
writing unlocked — treat that as a stop-and-diagnose event, not a retry
loop.
