# 15 · Version Management

Aether versions four things separately — never conflate them:

| Domain | What it is | Where to read it |
| --- | --- | --- |
| Engine | The Aether release (e.g. `2.2.0`) | `GET /api/version-info`, `aether version info` |
| Project | A project's content version (monotonic snapshot counter) + manifest format | Versions panel, `aether version list` |
| Resource | Data formats (scene, VN story, script graph, asset versions, backend DB schema) + per-asset content versions | `aether version check`, format registry |
| SDK | Plugin API version plugins declare compatibility against | `GET /api/version-info` |

## Engine version numbers

Engine versions are `X.Y.Z` with a fixed numbering rule:

- A **feature update** (new modules, game types, format additions)
  increments the **second** digit and zeroes the third:
  `2.2.0 → 2.3.0`.
- A **small update** (fixes, polish) increments the **third** digit:
  `2.3.0 → 2.3.1`.
- The first digit is reserved for generational rewrites.

Compatibility follows the digits. When a project records the engine
version that wrote it, opening it yields:

| Recorded vs running | Verdict |
| --- | --- |
| Same `X.Y` line (patch differs only) | `COMPATIBLE` — small updates never change data formats incompatibly |
| Older `X.Y` line | `MIGRATION_REQUIRED` — formats migrate per-format through their chains |
| Newer `X.Y` line | `INCOMPATIBLE` — the older engine refuses instead of misreading newer data |
| Malformed / missing | `INCOMPATIBLE` — refused, never guessed |

`GET /api/version-info` and `aether version info` expose this as
`versionRule` (scheme, next feature/patch versions, line semantics).
The project-open verdict (engine line + per-scene formats) is reported
by `aether version check`, the versions list endpoint
(`projectOpen`), and the editor Versions tab. Rollback to a snapshot
recorded by a newer feature line is refused before anything is
preserved or restored.

## Snapshots and rollback

A snapshot captures every scene's canonical state, the asset version
index, and a project manifest under `.aether/versions/v<N>-<hash>/`
with per-file SHA-256. Version numbers only increase.

Rollback is **non-destructive by contract**:

1. The current state is first preserved as a new version
   (`pre-rollback`).
2. Target scene states are applied through the M0 command pipeline
   (`scene.restoreVersion`, capability `scene.admin`) with an
   `expectedCurrentHash` optimistic-concurrency guard — a scene that
   changed since the rollback was prepared is refused, never
   overwritten.
3. The result is snapshotted (`rollback-result`) and every step is
   written to the hash-chained audit log.

Asset files are content-addressed and are never deleted by rollback;
rolling back only re-points scene references. To undo a rollback, roll
forward to the preserved version.

```bash
aether version snapshot --project <projectDir> --label before-big-change
aether version list --project <projectDir>
aether version diff --project <projectDir> --from 1 --to 2
aether version rollback --project <projectDir> --to 1
aether version audit --project <projectDir>   # verify the hash chain
```

The CLI works offline and refuses scenes a Core Host currently holds.
Live projects use the backend endpoints (or the editor Versions tab),
which snapshot through host state and restore through the same M0
command:

```
GET  /api/version-info
GET  /api/projects/{project_id}/versions
GET  /api/projects/{project_id}/versions/diff?fromVersion=&toVersion=
GET  /api/projects/{project_id}/versions/audit
POST /api/projects/{project_id}/versions/snapshot   {label}
POST /api/projects/{project_id}/versions/rollback   {targetVersion}
```

## Compatibility and migrations

Opening versioned data always yields an explicit verdict:

- `COMPATIBLE` — current version, read as-is.
- `MIGRATION_REQUIRED` — older, with a complete migration chain.
- `INCOMPATIBLE` — newer than supported, below the oldest readable
  version, a broken chain, or a malformed version value. Refused.
- `UNKNOWN_FORMAT` — unregistered format id. Refused, never guessed.

A missing version field means legacy v0 **only** for formats that
define that meaning (the scene format does; most others refuse).
Migrations are pure, registered steps executed on a clone: a failure
mid-chain leaves the original untouched and is retryable; re-running a
completed migration is a no-op with an identical result hash.

```bash
aether version check --project <projectDir>          # project-open verdict + verdict per scene
aether version migrate --project <projectDir> --file old-scene.json
```

Stored scene files migrate with a pre-migration backup kept under
`.aether/versions/pre-migration/`. Live scene upgrades apply through
`scene.restoreVersion` like rollbacks — upgrades never bypass the M0
authority path.

## Asset versions

Each published asset has a content hash (its identity) and, per logical
name (`originalName`), a monotonic ordinal version. The index is
derived deterministically from registry records and recorded in every
snapshot, so diffs can say "`hero.glb`: v1 → v2".

## Audit

`.aether/versions/audit.jsonl` records every snapshot, rollback,
migration and compatibility rejection: actor, time, from/to versions,
and the basis (snapshot id, migration ids, command id). Records are
hash-chained; `aether version audit` recomputes the chain and reports
the first broken record if history was tampered with.

## Limits (honest)

- Multi-scene rollback commits per scene through M0; it is not one
  cross-scene transaction. A mid-rollback failure reports exactly
  which scenes restored, and the preserved version is the recovery
  path.
- Snapshots store full scene copies (assets stay content-addressed);
  storage deduplication and scheduled backups are M28 territory.
- Plugins cannot roll back: no M27 permission maps to `scene.admin`.
