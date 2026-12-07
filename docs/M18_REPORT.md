# M18 Report — Version Management

Date: 2026-12-07 · Branch: `m18-versioning` (base `6fce1f6`, engine
2.2.0) · Status: IMPLEMENTED + TESTED, ready for bridge review (not
pushed, no release published)

## 1. Boundary

M18 delivers version management for Project Aether per bridge #27
acceptance additions and #28 constraints: four version domains kept
distinct, auditable version changes, explicit compatibility verdicts,
non-destructive rollback, failure-safe idempotent migrations, and
scene-level + project-level diffs. It does not deliver scheduled
backups or storage deduplication (M28), cross-scene transactional
rollback (per-scene M0 commits, see §6), or plugin-initiated rollback
(no M27 permission maps to `scene.admin`, by design).

## 2. Implemented

### 2.1 `@aether/versioning` (new package)

- `registry.ts` — four domains (engine `2.2.0`, SDK `1.0.0`, project
  manifest/store formats, resource formats: scene v2, VN story v1,
  script graph v1, asset-versions v1, backend DB v2), each format with
  current/min-readable versions and migration step ids. Also the owner
  version-numbering rule (2026-12-07) as machine-readable data
  (`VERSION_NUMBERING_RULE`): engine versions are `X.Y.Z`; a feature
  update （大更新） increments the second digit and zeroes the third
  (`2.2.0 → 2.3.0`), a small update （小更新） increments the third
  (`2.3.0 → 2.3.1`); the first digit is reserved for generational
  rewrites. Helpers: `parseEngineVersion`, `nextFeatureVersion`,
  `nextPatchVersion`, `versionBumpKind`, `engineLineOf`.
- `compat.ts` — `assessCompatibility`: COMPATIBLE /
  MIGRATION_REQUIRED (with step path) / INCOMPATIBLE / UNKNOWN_FORMAT.
  Missing version = legacy v0 only where defined; malformed versions
  and unknown formats are refused, never guessed. Engine-line
  semantics follow the numbering rule (`assessEngineLine`): same
  `X.Y` line is COMPATIBLE regardless of patch (small updates must
  never change data formats incompatibly — format changes belong to
  feature updates and ship with migration steps); an older `X.Y` line
  is MIGRATION_REQUIRED (formats migrate per-format); a newer `X.Y`
  line is INCOMPATIBLE (an older engine refuses rather than misreads
  newer data); malformed versions are refused. `assessProjectOpen`
  aggregates the recorded engine line with per-scene format verdicts
  into one project-open verdict (most restrictive wins).
- `migrations.ts` — registered pure steps (scene v0→v1, v1→v2 from
  engine-core `SCENE_MIGRATIONS`), clone-based execution (original
  never mutated), per-step output-version verification, idempotent
  re-runs (identical result hash), `MigrationFailure` with step id.
- `audit.ts` — append-only hash-chained JSONL audit (actor, time,
  from/to versions, basis); `verify()` detects tampering at the first
  broken record.
- `store.ts` — `VersionStore`: immutable snapshots
  (`.aether/versions/v<N>-<hash>/`, per-file SHA-256, monotonic
  numbers), project diff, two-phase rollback (`beginRollback` preserves
  current state first and returns restore plan with
  `expectedCurrentHash`; `finishRollback` records outcome), governed
  scene-file migration with pre-migration backup + atomic replace.
  `projectOpenAssessment()` reports the open verdict for the latest
  recorded project version; rollback refuses a target recorded by a
  newer feature line before preserving or restoring anything (audited
  `compat.reject`), while older-line targets proceed and migrate
  per-format on read.
- `diff.ts` — scene diff (entities added/removed/changed with changed
  component types and renames, settings keys, terrain flag) and
  project diff (scenes + assets).
- `assets.ts` — asset version index: logical name + monotonic ordinal
  per distinct content hash, derived deterministically from M2
  registry records; content-addressed files are never deleted by
  rollback.

### 2.2 M0 authority path (`scene.restoreVersion`)

New builtin command in engine-core: full-scene restore payload,
validated + format-migrated before apply, sceneId must match,
`expectedCurrentHash` optimistic concurrency (stale restores rejected
with CONFLICT), asset references validated by the executor, one
WAL-committed undoable command. Capability `scene.admin` (owner-held
by default; plugins hold only `scene.edit` through the M27 gate, so
plugins can never restore). All rollback/migration application goes
through this command — there is no direct store-write path in M18
(architecture: `VersionStore` writes only snapshot files; live scene
mutation is executor-only).

### 2.3 Backend

- Schema migrations (`app/db.py`): `schema_migrations` table with
  checksums; v1 baseline (pre-M18 databases adopted without data
  loss), v2 `scenes.format_version` + index. Each migration runs in a
  transaction (failure rolls back, DB untouched); re-runs skip applied
  migrations; a newer-than-supported DB is refused at open.
- Endpoints: `GET /api/version-info` (includes `versionRule`: scheme,
  next feature/patch versions, line-compatibility semantics),
  `GET /api/projects/{id}/versions` (includes `projectOpen` verdict),
  `.../versions/diff`, `.../versions/audit`,
  `POST .../versions/snapshot`, `POST .../versions/rollback`.
  Snapshot/rollback file writes go through `tools/version-op.mts` so
  the TS `VersionStore` is the single writer implementation; live
  scene state is read and restored through Core Host IPC (M0).

### 2.4 CLI

`aether version info|list|diff|audit|check|migrate|snapshot|rollback`.
`info` prints the numbering rule with next feature/patch versions;
`check` reports the project-open verdict (engine line + per-scene
formats) and exits non-zero on INCOMPATIBLE/UNKNOWN_FORMAT.
Read-only subcommands never open scene stores. Mutating subcommands
open scenes offline (SceneStore + executor + recover) and refuse while
a Core Host holds the authority lock (live scenes use the
backend/editor path).

### 2.5 Editor

Versions tab: engine/SDK/DB-schema line with audit-chain status, next
feature/patch versions and the project-open verdict badge, snapshot
creation, version list (kind/label/actor/time), diff vs previous,
rollback with preserve-first confirmation, recent audit records.
zh/en keys added in parity (`panel.versions`, `ver.*`).

## 3. Acceptance mapping (bridge #27)

| # | Criterion | Evidence |
|---|---|---|
| 1 | Project/resource/engine/SDK versions distinguished, queryable | `versionInfo()` (incl. `versionRule`) + `GET /api/version-info` + CLI `info`; test "four version domains" |
| 2 | Auditable changes (who/when/from→to/basis, tamper-evident) | Hash-chained `audit.jsonl`; tamper test breaks at seq 1; E2E audit verify OK |
| 3 | Compatibility identification (compatible/migrate/incompatible, explicit) | `assessCompatibility` verdicts + engine-line semantics (same X.Y compatible / older migrates / newer refused) + `assessProjectOpen`; CLI `check`; compat + numbering-rule tests |
| 4 | Rollback never silently loses new data | Pre-rollback snapshot first; `expectedCurrentHash` guard; test: edit→rollback→preserved hash identical→undo restores; backend flow test rolls forward to preserved version |
| 5 | Migration failure aborts safely | Clone-based steps; mid-chain throw test (original byte-identical, retryable); file migration keeps backup, incompatible file untouched; DB migration transaction rollback |
| 6 | Duplicate upgrade idempotent | Re-migrate = no-op, identical hash (unit + E2E); DB migrations skip applied |
| 7 | Old resources never misread as new format | Malformed/missing/unknown refused; legacy v0 only where defined; newer-format file refused untouched |
| 8 | Hard fail: rollback corruption / authority bypass | No corruption observed; all live mutation via `scene.restoreVersion` M0 command (executor-validated, WAL-committed); stale-hash and wrong-scene restores rejected; guest (plugin-equivalent) actor denied |
| 9 | #28: records/restore/diff/consistency first; M0 not bypassed; M27 gate reused | Snapshot/restore/diff/audit are the core; restore capability `scene.admin` unreachable via M27 catalog (default-deny); SDK domain registered with M27 compat semantics |

## 4. Test evidence

- `@aether/versioning`: 23/23 (acceptance-mapped, incl. adversarial:
  stale-hash restore, guest restore denial, wrong-scene restore,
  audit tamper, snapshot tamper hash detection, mid-chain migration
  failure, wrong-output-version step; plus numbering-rule block:
  feature/patch bump classification, engine-line verdict table,
  project-open aggregation, rollback refusal of a newer-feature-line
  target with live state untouched).
- `@aether/engine-core`: 249/249 (restore command added; no assertion
  weakened).
- Backend pytest: 25/25 (8 new M18: fresh migrate, idempotent,
  legacy adoption without data loss, newer-DB refusal, checksum
  tamper, version-info incl. numbering-rule fields, full
  snapshot→rollback→roll-forward flow through real Core Host with
  `projectOpen` COMPATIBLE on the 2.2.x line).
- E2E `tests/e2e-m18-versioning.mts`: PASS — real SceneStore/WAL +
  CLI subprocesses: snapshot v1 → edit → v2 → diff → rollback →
  roll-forward with state-hash equality → legacy v0 file migration →
  idempotent re-migration → `check` project-open COMPATIBLE (2.2.x) →
  audit verify → `info` numbering rule (next feature 2.3.0, next patch
  2.2.1) (evidence `docs/evidence/m18/e2e-m18-versioning.json`).
- E2E `tests/e2e-m18-editor.mts`: PASS — real editor build + backend,
  Versions tab driven in headless Chrome (SwiftShader): snapshot
  created via panel, v1 listed, audit status rendered, numbering rule
  (2.3.0 / 2.2.1) and open verdict COMPATIBLE shown (screenshot
  `docs/evidence/m18/m18-01-editor-versions.png`, visually verified).
- Capability manifest regenerated (47 commands incl.
  `scene.restoreVersion` with `scene.admin`, 109 backend routes, CLI
  `version` command, and a `versioning` section generated from the
  real registry: numbering rule, verdicts, formats);
  `verify-agent-guide` OK (17 files). Guide chapter 15 added.
- Full regression: `pnpm typecheck` exit 0 (all packages); backend
  pytest 25/25; `pnpm test` green for every package except the
  load-polluted modeling timing assertion detailed in §5.

## 5. Failure records

- Full `pnpm test` first run: `asset-pipeline` thumbnail test failed
  (Chrome binary not found — the thumbnail code reads `AETHER_CHROME`,
  which was unset in that invocation; `CHROME` alone is not read).
  Re-run with `AETHER_CHROME` set: 20/20. Pre-existing environment
  requirement, unrelated to M18 changes; recorded here per policy.
- Confirmatory full regression (2026-12-07): every package passed
  except one load-sensitive timing assertion outside M18 scope —
  modeling M38-T11 (TD-026 large-mesh budget 8000ms) measured 8011ms
  in the parallel recursive run and 8590ms in the serial
  (`--workspace-concurrency=1 --no-bail`) run on the shared 1.5-core
  VM, while the same package run alone passed 54/54 twice. All other
  packages were green in both runs (engine-core 249/249, versioning
  23/23, runtime 54/54, scripting 52/52, visual-novel 42/42, …).
  Recorded as load-polluted timing evidence, not waived as a pass:
  `pnpm test` exit was 1 solely for M38-T11; no assertion was
  weakened and no M18 code touches the modeling quality path.
- Editor E2E first run: backend spawn ENOENT (relative venv path with
  changed cwd); fixed to absolute path; re-run PASS.
- `/tmp` tmpfs pressure: heavy runs used `TMPDIR=~/workspace/aether-m18/.tmp`.

## 6. Honest residuals (TD-037)

- Multi-scene rollback commits per scene (each an M0 command); a
  mid-rollback failure leaves earlier scenes restored. The result
  reports restored/failed scenes explicitly and the preserved version
  is the recovery path. A cross-scene transaction would need host-level
  coordination (future work, not claimed).
- Snapshots store full scene copies; no incremental/dedup storage
  (M28 scope). Asset bytes stay content-addressed (no duplication).
- Asset logical-name grouping uses `originalName`; unnamed assets key
  by assetId (each is its own v1).
- Editor diff compares against the previous version; arbitrary
  from/to diffs are available via CLI/API.
- Backend `VERSION_FORMATS`/`VERSION_RULE` mirror the TS registry
  constants (sync risk); backend tests assert engine/SDK/DB values and
  the numbering-rule fields, format list is display-only.
- CLI snapshot/rollback require closed scenes (authority lock guard);
  live-scene versioning goes through backend/editor.
- Real-device/GPU verification: NOT VERIFIED (headless evidence only),
  consistent with existing platform boundaries. Windows paths for the
  version store are untested on real Windows (TD-010 family).
