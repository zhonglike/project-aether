# 16 · Disaster Recovery (Backups)

Backups protect a project against data loss and corruption. They build
on version management (chapter 15) — a backup is not a second version
system. Every backup point anchors an M18 version snapshot, and every
backup event lands in the same hash-chained audit log.

## What a backup contains

A backup captures, for every scene in the project:

- the checkpoint manifest chain (`manifest.json`, `manifest.prev.json`,
  snapshot files) and the WAL segments,
- the executor state (idempotency records, undo/redo stacks, and the
  permission state),
- published assets and their registry records,
- a copy of the project's version/audit store (`.aether/versions/`),
  so a backup restored into a fresh location is self-contained.

Runtime files are never backed up: authority locks, host descriptors,
asset staging, and the WAL lock helper's control pipes. The manifest
records every excluded file by name.

Each scene is recorded as a **verified cut**: before a backup is
published, the copied files are materialized into a scratch directory,
loaded through the real scene store, and the resulting state hash,
revision, permission epoch, and grants digest are written into the
backup manifest (`backup-manifest.json`, one `sha256` per file). A
backup whose copy does not load cleanly is never published.

Storage is **content-addressed**: file contents live once in a blob
store (`.aether/backups/blobs/<sha256>`) and manifests reference them
by hash. Every backup is logically a full backup, but unchanged files
are shared, so later backups store only what changed. The manifest
reports `logicalBytes`, `storedBytes`, and `dedupedBytes`.

## Creating backups

- Editor: **Backups** tab → label → *Create backup*.
- Backend: `POST /api/projects/{project_id}/backups` — the backend first asks
  each scene's Core Host to checkpoint (the host stays the sole
  writer), then copies and verifies.
- CLI (offline, scenes closed): `aether backup create --project <dir>`.

If a scene cannot be cut (corrupt WAL, live host on the offline path),
backup creation fails loudly and publishes nothing; the failure is
audited (`backup.create` with `ok: false`).

## Verifying and drilling

- **Verify** (`aether backup verify --backup <id>`,
  `POST /api/projects/{project_id}/backups/{backup_id}/verify`): re-materializes every scene from
  the blob store, checks each file hash, reloads each scene, compares
  state hash / revision / permission epoch / grants digest against
  the manifest cut, verifies the copied audit chain, and reports the
  M18 compatibility verdict. Tampered, truncated, or missing blobs
  fail verification.
- **Drill** (`aether backup drill --backup <id>`): verify, then
  restore into a clean temporary directory and compare every scene's
  state hash. A drill proves the backup actually restores — run one
  after creating a backup you intend to rely on.

Neither verify nor drill touches live data.

## Restoring

Restore is deliberately conservative:

1. The backup is verified first. A corrupt backup is refused before
   anything moves; a backup from an incompatible engine line is
   refused with a `compat.reject` audit record. Live data is
   untouched in both cases.
2. A **recovery point** backup of the current state is created
   (`pre-restore` kind). If it cannot be created, the restore aborts
   before any change.
3. Each scene is staged from the blob store, verified against the
   manifest cut, then swapped in atomically; the displaced live
   directory is preserved in a `trash-<restoreId>` directory. A
   restore journal records progress per scene.
4. **Permissions are reconciled, never resurrected.** Capabilities
   revoked after the backup point stay revoked: the restore appends
   WAL revocation tombstones with epochs strictly above the
   pre-restore live epoch. Capabilities granted after the backup
   point are reported as not restored. The restored scene's final
   state hash must equal the backup cut, and its grants must equal
   the backup grants minus tombstones — otherwise the scene is
   reported failed.
5. On success, a `restore-result` version snapshot is recorded and
   the journal is archived. Live scenes that are not in the backup
   are left untouched and reported by name.

Partial failure is reported per scene (`restored` / `failed` /
`skipped-verified`) and the overall result is `ok: false` — a partial
restore never masquerades as success.

### Interrupted restores

If the process dies mid-restore (including `kill -9`), the journal
remains and the state is explicit: the editor's Backups tab shows the
unfinished restore, and other backup operations refuse to start until
it is resolved. You can:

- **Resume**: run restore again for the same backup; verified scenes
  are skipped, the rest complete.
- **Roll back the restore**: `aether backup rollback-restore` (or the
  panel button) moves the preserved pre-restore directories back.

Restoring the same backup twice is idempotent in outcome: identical
state hash and grants; the permission epoch only moves forward.

### Restore to a new location

`aether backup restore-new --backup <id> --target <dir>` (or
`POST /api/projects/{project_id}/backups/{backup_id}/restore-new`) materializes a fresh project:
scenes plus the version/audit store, with the audit chain continued
from the backup's head. Permission state is as of the backup point
(the response says so explicitly). The backend endpoint refuses with
409 if a scene id already exists; use the CLI to a directory for
manual recovery in that case.

### Who may restore

Backend restore-class operations (restore, restore-new, prune,
rollback-restore) require the actor to hold `scene.admin` on **every**
scene of the project, checked against the live Core Host permission
snapshot before anything is closed or moved. The gate is
default-deny: a missing capability, or a scene whose host cannot be
queried, refuses the operation.

## Retention (prune)

`aether backup prune --keep-last <n>` keeps the newest `n` backups
(`n ≥ 1` enforced), verifies the newest kept backup first — if it
does not verify, prune aborts and deletes nothing — then deletes
older manifests, garbage-collects unreferenced blobs, removes
leftover restore trash directories, and audits the prune. The last
usable backup is never deleted.

## Audit

Backup create/verify/drill/restore/prune/recover events are appended
to the M18 hash-chained audit log (`backup.create`, `backup.verify`,
`backup.drill`, `backup.restore`, `backup.prune`, `backup.recover`).
An in-place restore preserves and extends the live chain — it never
replaces it with the backup's older copy — so the chain verifies
before and after restore (`aether version audit`).

## Limits to know

- Cross-scene restore is per-scene atomic, not cross-scene atomic
  (TD-037): a multi-scene restore can partially succeed; the journal,
  trash preservation, and recovery point make that state explicit and
  recoverable, but there is no single cross-scene transaction.
- The backend restore-new endpoint requires free scene ids (409
  otherwise); scene-id remapping is not implemented.
- Offline CLI backup/restore refuse scenes held by a live Core Host;
  use the backend/editor path for live projects.
