# M27 Plugin SDK — Completion Report

Status: **IMPLEMENTED + TESTED** (unit + security matrix + E2E green;
VERIFIED pending independent bridge review #27 — this module does not
self-approve). Scope per review #26 approval: **local development only —
no public marketplace, no hosting, no auto-update, no paid services.**
Marketplace was explicitly not built.

## 1. Architecture

```
Plugin (child process: Node --permission + module guard, heap cap)
  -> SDK API (typed, versioned; JSON-lines over stdio)
  -> Capability/Permission Gate (default-deny, explicit grants,
     durable revocation, hash-chained audit)
  -> M0 Command Pipeline (actor plugin:<id>) / M16 library (+M36 gate)
     / M13 diagnostics (read-only) / M15 preview workers
```

Packages:

- `@aether/plugin-sdk` (platform-neutral, zero dependencies): manifest
  schema + validation, dependency-free semver, the 11-permission catalog,
  typed `PluginApi` + wire protocol (`PLUGIN_API_METHODS` maps every wire
  method to exactly one permission), compatibility checker
  (compatible / degraded / incompatible with reasons), authoring helpers
  (`definePlugin`, `manifestDraft`).
- `@aether/plugin-host` (Core Host side): transactional plugin store
  (staged install, atomic version flip, rollback, registry integrity
  hash, hash-chained audit log), dependency resolver (deterministic
  topological order, cycle/conflict detection), child-process sandbox,
  the capability gate, and `PluginManager` (lifecycle state machine,
  grant linearization sync with M0, script-node registry, M15 preview
  delegation).

Integration points: Core Host IPC (`plugins*` methods; management =
`scene.admin`, invoke/read = `scene.edit`; plugin commits run the same
checkpoint + authority-loss handling as editor submits), backend routes
(`/api/scenes/{id}/plugins…`), editor Plugins panel, M14 external-node
path (compiler `extraNodeDefs`, executor handler, `GameRuntime`
extensions), editor script palette/compile fed by host-served defs.

### Sandbox choice: child processes (not worker_threads)

Chosen for a separate heap and OS process boundary: a hung plugin is
SIGKILL-able without touching the host event loop, Node's permission
model applies per process, and resource accounting (heap cap, output
caps) is enforceable. Defense in depth: `--permission` with read access
only to the plugin's own folder, a module-guard allowlist registered
before plugin code loads (pure builtins + plugin files only; `fs`,
network, `child_process`, `worker_threads`, `vm`, `os`, bare/data/http
specifiers denied), global `fetch` removed, `process.kill` disabled,
minimal environment, identity bound at spawn (handshake-verified; payload
identity forgery rejected + audited). This is process isolation, **not**
kernel/container isolation — see limits.

### Permission model

- Default-deny: install grants nothing; grants never exceed manifest
  declarations; each permission carries a risk level and the author's
  declared reason, shown in the grant UI.
- Gate check order: identity → method known → plugin active → declared →
  granted → rate limit → parameter validation → service.
- Revocation linearization: the store is updated first (gate denies new
  requests immediately), then the M0 mirror grant is revoked through the
  executor's serial queue (ADR-013). A submission linearized before the
  revoke may commit; nothing commits after the revoke ack; the M0
  commit-position permission check is the final guard. Proven against
  WAL permission epochs in M27-T24.
- Restart persistence: grants live in the plugin registry (integrity
  hashed; tampering fails closed) and are mirrored into M0 as WAL
  permission records for actor `plugin:<id>`; `init()` reconciles on
  host start (M27-T12, T14).
- No escalation surface: the catalog contains no admin/grant/WAL/host/
  license/force-undo permission, and every wire method maps to a catalog
  permission (M27-T53). Plugins cannot self-grant, cannot reach host
  internals (M27-T28), and cannot write scene state except through M0
  (architecture assertions M27-T50/T54 scan for bypass paths).

### Governed extension points

- **Script nodes (M14)**: namespaced `plugin.<id>.<name>`; effect/flow
  nodes must declare a capability badge; badge enforced at compile
  (graph must grant it), at the manager (intent capability must equal
  badge), and at the M14 adapter (grant + idempotency). Pure nodes are
  volatile and intent-free; outputs are type-checked. Builtin types can
  never be shadowed (`NODE_TYPE_COLLISION`).
- **Assets (M16/M36)**: models pass `gateModelBytes` before ingest;
  license records are judged by M16 — invalid declarations quarantine as
  `unverified`, never commercial. Provenance records `plugin:<id>`.
- **Diagnostics (M13)**: read-only report + precision notice; no repair
  path.
- **Previews (M15)**: real `PreviewClient` sessions; authoritative state
  hash/revision unchanged (M27-T44).
- **UI panels**: declarative descriptors only (text/command blocks); no
  plugin code runs in the editor.

## 2. Sample plugins

- **scatter-tool** v1.0.0 (+ v2.0.0 upgrade sample): scene-tool plugin —
  snapshot read, storage run counter, one atomic transaction of
  `entity.create`, own-undo, declarative panel. Clean-environment
  lifecycle verified end-to-end (install → default-deny → grant → run →
  undo → revoke → disable → upgrade → rollback → uninstall) in
  M27-T10/T11 and the browser E2E.
- **math-plus** v1.0.0: script-node plugin — pure `clamp-lerp` + effect
  `threshold-flag` (badge `game.flags`), executed end-to-end through the
  M0 sink and through `GameRuntime` (M27-T40/T43).

## 3. Security test matrix (all executed, all passing)

| ID | Case | Result |
|---|---|---|
| T20 | Undeclared / declared-ungranted / granted access | Denied / denied / committed as `plugin:<id>` |
| T21 | Post-revocation access | Gate denies; direct M0 submit `PERMISSION_REVOKED` (no resurrection) |
| T22 | Forged actor/pluginId; M0 bypass (`wal.rewrite`, `permission.grant`, `scene.admin`) | `IDENTITY_MISMATCH` + audited; all bypasses rejected |
| T23 | Cross-plugin permission + storage use | Isolated; grants do not leak |
| T24 | Revocation concurrent with 30 submissions | WAL proof: every plugin commit precedes the revoke record with a smaller permission epoch; all post-ack attempts denied |
| T25 | Sandbox escapes: fs read/write, net, http, fetch, child_process, worker_threads, vm, path-escape import, `process.kill(parent)` | All denied; host + siblings survive |
| T26 | Infinite loop; `process.exit(7)` | `PLUGIN_TIMEOUT` + killed; `PLUGIN_CRASHED`; siblings keep committing; reload works |
| T27 | Flooding (200 snapshot calls); 400 KiB request | Rate-limited; `REQUEST_TOO_LARGE` |
| T28 | Host-internals mutation (api surface, snapshot mutation) | No host handles exposed; snapshot is a deep copy |
| T29 | Duplicate commandId; conflicting edits from two plugins | Idempotent replay; reuse rejected; exactly one conflict winner, state consistent |
| T30 | Crash mid-transaction | Atomicity holds (0 or 3 entities); retry converges to 3 |
| T31 | Illegal refs: missing asset, `../escape` storage key, traversal asset name | All rejected |
| T32 | Asset import gates | Unlicensed PNG quarantined (`unverified`); broken GLB stopped by M36, library unpolluted |
| T01–T07 | Malicious manifest corpus: oversize, traversal entries, reserved ids, unknown permissions, missing license, node namespace/badge, dependency validation | All rejected with typed errors |
| T12/T14 | Restart persistence; tampered registry | Revocations survive restart; tampered grants dropped, integrity error surfaced |
| T13 | Dependency missing/cycle/conflict | Typed blocks; deterministic topo activation |
| T40–T44 | Script nodes: badge enforcement, deactivation, wrong-badge intents, GameRuntime, M15 preview isolation | All enforced; preview leaves state hash unchanged |
| T50–T54 | Architecture assertions (no WAL/store write paths, guard-first, SDK neutrality, catalog safety, gate is sole submitter, M36 before M16) | Pass |

No authority bypass, permission resurrection, or host corruption was
observed. Two real defects were found and fixed during testing (not by
weakening assertions): stdin EPIPE on dead plugins, and timeout/crash
state marking raced the exit event (manager now marks `error`
immediately). Intentional unload was initially miscounted as a crash;
fixed with a regression assertion.

## 4. Test counts (2026-12-05, this branch)

- `@aether/plugin-sdk`: 7/7
- `@aether/plugin-host`: 28/28 (lifecycle 5, security 13, nodes 5, architecture 5)
- `@aether/scripting`: 52/52 (external-node integration regression)
- `@aether/preview`: 24/24; `@aether/localization`: 18/18
- Backend pytest: 17/17
- E2E `tests/e2e-m27-plugins.mts`: 32 checks PASS (API lifecycle +
  browser panel drive; screenshots in `docs/evidence/m27/`)
- Editor production build green; host/plugin typechecks green;
  capability manifest regenerated + guide verification OK.

Full regression results are recorded in TEST_RESULTS.md.

## 5. Limits and boundaries (honest)

- **Native/binary plugins: out of scope.** Plugin code is JavaScript
  (`.mjs`/`.js`) in the Node sandbox only.
- **Marketplace/hosting/auto-update/paid services: not built** (per
  approval scope). Install is from local bundles / in-repo samples.
- **Sandbox is process-level**, not kernel/container isolation. A Node
  runtime escape is out of scope here; deeper hardening belongs to M29.
- **Windows**: the sandbox relies on Node's permission model +
  child processes; real-Windows verification is NOT VERIFIED (owner PC
  only, like TD-010). PLATFORM_MATRIX records this.
- **Plugin script nodes in exported player / preview worker**: not
  bridged. Those runtimes reject plugin node types with explicit
  `UNSUPPORTED_NODE` diagnostics. Plugin nodes execute in
  host-attached runtimes (Core Host services, `GameRuntime` with
  extensions). Preview-worker bridging is future work; `preview.run`
  itself runs real M15-isolated previews of builtin graphs.
- **Editor panels are declarative**; rich plugin UI (custom rendering)
  is intentionally not supported.
- Plugin storage is per-scene (plugins are installed per scene, like
  external tools); there is no cross-scene plugin registry.
- Script-node display names are not localized (plugin-provided titles
  render as-is; same retained boundary as M35's node-name note).

## 6. Commits (branch `m27-plugin-sdk`, not pushed)

- `6150d90` U1 plugin-sdk
- `a7a9b1d` U2 plugin-host + M14 integration + samples
- `dd90b92` U3 security matrix + nodes + architecture tests
- `0b0a0a3` U4 Core Host IPC + backend routes
- `2ea6aba` U5 editor panel + script integration + locales
- `0ebe969` U6 E2E + evidence
- `2bdfa02` U7 docs + state files

Docs: `docs/PLUGIN_SDK.md` (API reference, permission guide, migration
notes), `docs/ai-authoring/13-plugins.md`, capability manifest
regenerated with a `plugins` section. Evidence: `docs/evidence/m27/`.

**Next step: bridge #27** for independent review. Phase 6 is not
complete until M27 is reviewed; M27 does not self-approve.
