# Plugin SDK (M27)

Local plugins for Aether Studio. A plugin is a folder of JavaScript plus a
`manifest.json`. Plugins run in **sandboxed child processes** inside the
Core Host and can only reach the engine through a **capability gate**:
every API call is checked against permissions the user explicitly granted.
There is no marketplace, no remote hosting, no auto-update, and no paid
service — plugins are installed from local bundles only.

SDK version: **1.0.0** · wire protocol: **1**

```
Plugin (child process, Node --permission + module guard)
  -> typed SDK API (JSON-lines over stdio)
  -> Capability/Permission Gate (default-deny, auditable)
  -> M0 Command Pipeline / M16 library / M13 diagnostics / M15 preview
```

## 1. Manifest

`manifest.json` (format `aether-plugin`, formatVersion 1):

```json
{
  "format": "aether-plugin",
  "formatVersion": 1,
  "id": "scatter-tool",
  "name": "Scatter Tool",
  "version": "1.0.0",
  "sdk": "^1.0.0",
  "entry": "index.mjs",
  "license": "Apache-2.0",
  "permissions": [
    { "id": "scene.transaction", "reason": "Place the whole ring atomically" }
  ],
  "commands": [{ "name": "scatter", "title": "Scatter ring" }],
  "panels": [{
    "id": "scatter", "title": "Scatter Tool",
    "blocks": [
      { "kind": "text", "text": "Create a ring of placeholder entities." },
      { "kind": "command", "command": "scatter", "label": "Scatter 8 entities" }
    ]
  }]
}
```

Rules enforced at install (invalid manifests are rejected, never repaired):

- `id`: `^[a-z][a-z0-9-]{1,63}$`; reserved ids (`aether`, `core`, `host`,
  `system`, `owner`, `script`, `plugin`, `admin`, `root`, `m0`, …) rejected.
- `version` and `sdk` are semver; `sdk` is a range (`^1.0.0`, `>=1.0.0 <2.0.0`, …).
- `entry` must be a relative `.mjs`/`.js` path inside the plugin folder.
  Absolute paths, `..` traversal, backslashes, NUL bytes, drive letters and
  Windows device names (`CON`, `NUL`, …) are rejected.
- `license` is required (SPDX id or short text). It is recorded as the
  plugin's declaration; asset licenses are still judged by M16 per asset.
- `permissions` may only list catalog ids (section 3), each at most once.
  A `reason` per permission is shown to the user in the grant UI.
- `dependencies` / `optionalDependencies`: `{ "other-plugin": "^1.0.0" }`.
  Cycles and version conflicts block activation with a typed error;
  load order is a deterministic topological order.
- `scriptNodes`: node types must be namespaced `plugin.<id>.<name>`.
  `effect`/`flow` nodes **must** declare a `capability` badge (an M14
  capability such as `game.flags`); `pure` nodes must not emit intents.
- `panels`: declarative descriptors only (text + command blocks). Plugins
  never inject code or HTML into the editor.
- Bundle caps: manifest ≤ 64 KiB, ≤ 200 files, ≤ 8 MiB per file,
  ≤ 32 MiB total.

Unknown manifest fields are preserved (`extra`) for forward compatibility.

## 2. Plugin code

The entry module default-exports a `PluginModule`:

```js
export default {
  async activate(api) {
    // api.pluginId, api.sdkVersion
    const snap = await api.scene.getSnapshot();
  },
  async deactivate() {},
  commands: {
    async scatter(api, args) { /* return value goes back to the editor */ },
  },
  nodes: {
    'plugin.math-plus.clamp-lerp': (inputs, params) => ({ outputs: { value: 0 } }),
    'plugin.math-plus.threshold-flag': (inputs, params) => ({
      outputs: {},
      intents: [{ capability: 'game.flags', type: 'game.setFlag',
                  params: { flag: params.flag, value: inputs.value >= params.threshold } }],
    }),
  },
};
```

TypeScript authors can use `definePlugin` / `manifestDraft` from
`@aether/plugin-sdk` for typed authoring; the runtime contract is the
plain object above. Two complete samples ship in
`packages/plugin-host/samples/` (`scatter-tool`, `math-plus`).

### API reference

Every method maps to exactly one permission (section 3). Calls without a
grant fail with `PLUGIN_PERMISSION_NOT_GRANTED`; calls for permissions the
manifest never declared fail with `PLUGIN_PERMISSION_UNDECLARED`.

| Wire method | Permission | Description |
|---|---|---|
| `scene.getSnapshot` | `scene.read` | Read an immutable scene snapshot |
| `scene.submitCommand` | `scene.command` | Submit one M0 command as the plugin actor |
| `scene.submitTransaction` | `scene.transaction` | Submit an atomic M0 transaction as the plugin actor |
| `scene.undoOwn` | `scene.undo-own` | Undo this plugin actor's latest edit |
| `scene.redoOwn` | `scene.undo-own` | Redo this plugin actor's undone edit |
| `assets.list` | `assets.read` | List asset library metadata |
| `assets.import` | `assets.import` | Import an asset through M16 (+M36 for models) |
| `diagnostics.get` | `diagnostics.read` | Read the M13 diagnostic report |
| `storage.get` | `storage` | Read a plugin-scoped storage value |
| `storage.set` | `storage` | Write a plugin-scoped storage value |
| `storage.delete` | `storage` | Delete a plugin-scoped storage value |
| `storage.keys` | `storage` | List plugin-scoped storage keys |
| `script.registerNode` | `script.nodes` | Register a script node definition |
| `preview.run` | `preview.run` | Run an M15-isolated preview session |

| Permission | Risk | Title | Description |

Typed surface (`PluginApi` in `@aether/plugin-sdk`):

- `scene.getSnapshot()` → `{ revision, stateHash, scene }` (deep copy; mutating it changes nothing).
- `scene.submitCommand({ type, params, baseRevision?, commandId? })` → M0 result (`committed`/`rejected` + code). The actor is always `plugin:<id>`, assigned by the host — payload actor fields are rejected as forgery.
- `scene.submitTransaction({ transactionId?, commands })` → atomic M0 transaction (≤ 200 commands).
- `scene.undoOwn()` / `scene.redoOwn()` → undo/redo of this plugin actor's own edits only. There is no force-undo and no way to target another actor's edits.
- `assets.list()` → library metadata (no bytes).
- `assets.import({ name, base64, license?, tags? })` → M16 import outcome. Models (`.glb/.gltf/.obj/.stl`) pass the M36 quality gate **before** ingest; an invalid license record lands in quarantine (`unverified`), never in a commercial menu.
- `diagnostics.get()` → M13 report (read-only, with the M13 precision notice).
- `storage.get/set/delete/keys` → per-plugin key/value store (key ≤ 128 chars `[A-Za-z0-9._-]`, value ≤ 64 KiB, total ≤ 256 KiB).
- `script.registerNode(def)` → register a node def at runtime (same validation as manifest nodes).
- `preview.run({ ticks })` → runs an M15-isolated preview (1–600 ticks) and returns `{ ok, ticksRun, summary, errors }`. Previews never write authoritative state.
- `log(level, message)` → host audit tail.

Limits: per-call timeout 5 s (configurable), ≤ 4 concurrent host→plugin
calls, request rate limit (burst 40, 20/s sustained per plugin), request
payload ≤ 256 KiB (asset import ≤ 8 MiB base64), snapshot ≤ 8 MiB,
plugin heap ≤ 128 MiB (`--max-old-space-size`).

### Script nodes

Plugin nodes execute inside M14 with the same rules as builtin nodes:

1. The graph must grant the node's capability badge (compile-time
   `PERMISSION_NOT_GRANTED` otherwise).
2. The plugin must return intents whose capability equals the badge;
   mismatches are rejected and audited.
3. Intents pass the M14 adapter (graph grant + idempotency keys) before
   any sink executes them.
4. Pure nodes are volatile (never memoized) and must not emit intents;
   outputs are type-checked against the declared ports.

Plugin nodes run in host-attached runtimes (Core Host services and tests
via `GameRuntime.scriptExtensions` or `ScriptExecutor` external nodes).
Runtimes without the host bridge (exported player, preview worker) reject
plugin node types at compile time with explicit `UNSUPPORTED_NODE`
diagnostics — a game using plugin nodes must be played in a host-attached
runtime until preview-worker bridging lands (tracked boundary, see
M27_REPORT.md).

## 3. Permissions

Default-deny. Installing a plugin grants nothing. The user grants each
declared permission individually in the editor's Plugins panel; grants
never exceed declarations. Revocation is immediate for new requests and
linearizes against in-flight submissions through the M0 executor queue:
a command that linearized before the revoke may commit (ADR-013), nothing
commits after the revoke is acknowledged. Grants and revocations persist
across restarts (plugin registry + M0 WAL permission records) and every
grant/revoke/denial is written to a hash-chained audit log.

| `scene.read` | low | Read scene snapshots | Read immutable scene snapshots (entities, components, revision). No mutation path. |
| `scene.command` | high | Submit scene commands | Submit individual M0 commands as the plugin actor. Every command still passes M0 validation, footprint, permission linearization and WAL persistence; undoable like any actor edit. |
| `scene.transaction` | high | Submit scene transactions | Submit atomic multi-command M0 transactions as the plugin actor (all-or-nothing, single undo step). |
| `scene.undo-own` | medium | Undo own edits | Undo/redo only edits made by this plugin actor (never other actors; force-undo is never available to plugins). |
| `assets.read` | low | Read asset library metadata | List library entries and read license judgements. Asset bytes are not exposed. |
| `assets.import` | medium | Import assets | Import assets through the M16 pipeline (staging → validation → license judgement → publish). Model payloads additionally pass the M36 quality gate; license-unclear assets land in quarantine. Plugins can never set or override a license verdict. |
| `script.nodes` | medium | Register script nodes | Register M14 script nodes under the plugin namespace. Effect nodes additionally require their capability badge to be declared in each graph's permissions; registration alone grants no scene access. |
| `diagnostics.read` | low | Read diagnostics | Read M13 diagnostic reports (read-only; repairs still require user authorization through the editor). |
| `storage` | low | Plugin storage | Scoped key/value storage private to this plugin (quota-limited). No filesystem access. |
| `ui.panel` | low | Contribute editor panel | Contribute a declarative editor panel (descriptor rendered by the editor; plugins never inject code into the editor). |
| `preview.run` | medium | Run previews | Request M15-isolated preview sessions and receive run summaries. Previews never write authoritative scene state. |

There is deliberately no permission for: permission management, WAL or
scene-database access, host internals, license overrides, force-undo, or
raw filesystem/network access. Architecture tests fail if one is added
without review (M27-T53).

M0 mapping: granting any of `scene.command`, `scene.transaction`,
`scene.undo-own` mirrors an M0 `scene.edit` grant for actor
`plugin:<id>` (M0 undo requires `scene.edit`); the gate still exposes
only the narrow API above, so e.g. `scene.undo-own` alone cannot submit
commands. Direct M0 submissions by a revoked plugin actor are rejected
with `PERMISSION_REVOKED` at the commit position.

## 4. Sandbox

- One child process per loaded plugin (separate heap and OS process;
  a hang or crash cannot take down the Core Host or sibling plugins).
- Node permission model: `node --permission --allow-fs-read=<pluginDir>
  --allow-fs-read=<bootstrapDir>` — the plugin can read only its own
  files; it cannot write anywhere, spawn processes, or open workers.
- A module guard is registered before the plugin entry is imported. It
  allowlists pure builtins (`events`, `util`, `buffer`, `stream`, `url`,
  `path`, `crypto`, `timers`, `assert`, `string_decoder`, `querystring`)
  and files inside the plugin folder. `fs`, `net`, `http(s)`, `dns`,
  `child_process`, `worker_threads`, `vm`, `os`, `inspector`, bare
  specifiers, `data:`/`http(s):` imports and paths escaping the plugin
  folder are all denied. Global `fetch` is removed before plugin code
  runs. `process.kill` is disabled (self-exit remains possible and is
  treated as a crash).
- Identity is bound at spawn: the host verifies the bootstrap handshake
  announces the expected plugin id, and every later request is attributed
  to the spawn-bound session. Payload `actor`/`pluginId` fields that
  disagree are rejected as `PLUGIN_IDENTITY_MISMATCH` and audited.
- Faults: timeout → SIGKILL + `PLUGIN_TIMEOUT`; abnormal exit →
  `PLUGIN_CRASHED`; either moves the plugin to `error` state, unregisters
  its script nodes, and leaves the host and siblings running. There is no
  auto-restart; unload + activate reloads explicitly.

Honest boundary: this is process isolation plus Node's permission model
plus a module allowlist — not kernel/container isolation. A native-code
escape in Node itself is out of scope (that hardening belongs to the
security module, M29). Native/binary plugins are not supported; plugin
code is JavaScript (`.mjs`/`.js`) only.

## 5. Lifecycle

States: `installed → loading → loaded → active ⇄ inactive`, plus
`error` and `blocked` (dependency/compatibility problems).

- **Install** is transactional: the bundle is validated (manifest,
  file caps, payload hash), staged, then atomically moved into
  `plugins/<id>/versions/<version>/` with the current-version pointer
  flipped last. A failed upgrade leaves the previous version intact.
- **Upgrade** unloads the running version, installs the new one, and
  prunes grants to the new manifest's declarations. **Rollback** flips
  back to the most recent other installed version.
- **Uninstall** unloads, revokes the M0 mirror grant, unregisters nodes,
  and deletes the plugin directory (files, grants, storage). Scene data
  the plugin created stays (it is ordinary M0 history).
- **Dependencies** activate recursively in topological order; missing,
  cyclic, or version-conflicting dependencies block activation with
  `PLUGIN_DEPENDENCY_MISSING/CYCLE/CONFLICT`.
- **Compatibility**: SDK range mismatch → `incompatible` (install
  rejected at activation with reasons); missing optional host features
  (script nodes, preview, panels, asset import) → `degraded` with the
  disabled features listed.
- The plugin registry carries an integrity hash; a tampered registry
  fails closed (grants dropped, integrity error surfaced).

On-disk layout per scene: `<sceneDir>/plugins/{registry.json, audit.jsonl,
<id>/versions/<ver>/, <id>/current.json, <id>/storage.json}`.

## 6. Editor & API

Editor: **Plugins** tab — sample installs, bundle-JSON install, manifest
and permission view with risk badges and declared reasons, grant/revoke,
lifecycle controls, command invocation with JSON args, declarative plugin
panels, and the audit log with chain status. Plugin script nodes appear
in the Script panel palette/search when their owner is active and
granted.

HTTP (backend, host capability gating authoritative — management requires
`scene.admin`, invoke/read requires `scene.edit`):

| Route | Purpose |
|---|---|
| `GET /api/scenes/{id}/plugins` | list + SDK version + permission catalog |
| `GET /api/scenes/{id}/plugins/samples` | in-repo sample bundles |
| `POST /api/scenes/{id}/plugins/install` / `upgrade` | body `{ bundle: { manifest, files } }` (files are base64) |
| `GET /api/scenes/{id}/plugins/{pluginId}` | status + manifest |
| `POST …/{pluginId}/activate|deactivate|unload|rollback|uninstall` | lifecycle |
| `POST …/{pluginId}/grant|revoke` | body `{ permission }` |
| `POST …/{pluginId}/invoke` | body `{ command, args }` |
| `GET /api/scenes/{id}/plugins/audit` | audit tail + chain verification |
| `GET /api/scenes/{id}/plugins/script-nodes` | active plugin node defs |

## 7. Migration notes

- SDK 1.0.0 is the first plugin API; there is no legacy plugin format to
  migrate from. External tools (M38) remain a separate mechanism for
  file-in/file-out programs; plugins are in-process-API extensions with
  scene access through the gate.
- Versioning: `SDK_VERSION` follows semver. Additive API changes bump
  minor; breaking changes bump major and older plugins then report
  `incompatible` with reasons instead of failing obscurely. The wire
  protocol version (`PLUGIN_PROTOCOL_VERSION`) only changes with
  incompatible message shapes.
- Games saved with plugin script nodes keep working as documents; in a
  runtime without the owning plugin they compile with explicit
  `UNSUPPORTED_NODE` diagnostics (never silent behavior changes).

## 8. Writing a plugin (checklist)

1. Copy a sample from `packages/plugin-host/samples/`.
2. Declare the minimum permissions, each with a user-facing `reason`.
3. Make scene edits through `scene.submitCommand/Transaction` with
   stable `commandId`s (idempotent retries converge).
4. Keep command handlers fast (< 5 s) and side-effect-free on failure —
   submit one transaction instead of many commands when atomicity matters.
5. Test the full cycle: install → grant → run → revoke → uninstall →
   upgrade. Denials are typed errors (`PLUGIN_PERMISSION_*`); handle them.
