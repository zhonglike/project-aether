# 13 · Plugins

Plugins extend the editor and the script system with local JavaScript
that runs **sandboxed** behind a permission gate. Use a plugin when a
game or workflow needs a custom editor tool (arrange/scatter/paint
helpers) or custom script nodes that builtins don't cover. Plugins are
local only: no marketplace, no downloads, no auto-update.

Full reference: `docs/PLUGIN_SDK.md`. This chapter is the working
summary for building and using plugins while authoring a game.

## 1. Anatomy

```
my-plugin/
  manifest.json   # id, version, sdk range, entry, permissions, commands, nodes, panels
  index.mjs       # default-exports { activate, deactivate?, commands?, nodes? }
```

The manifest declares permissions (default-deny — installing grants
nothing). The editor's **Plugins** tab shows each declared permission
with a risk badge and the author's reason; the user grants or revokes
each one. Every grant, revoke, and denied attempt lands in a
hash-chained audit log shown in the same tab.

## 2. What a plugin can do (with grants)

| Capability | Permission | Notes |
|---|---|---|
| Read scene snapshots | `scene.read` | Deep copy; cannot mutate |
| Submit M0 commands | `scene.command` | Actor is `plugin:<id>`; full M0 validation + WAL |
| Submit atomic transactions | `scene.transaction` | One undo step; ≤ 200 commands |
| Undo own edits | `scene.undo-own` | Own actor only; no force-undo |
| Import assets | `assets.import` | M16 pipeline; models pass the M36 gate first; unclear licenses quarantine |
| Register script nodes | `script.nodes` | Types namespaced `plugin.<id>.<name>`; effect nodes need a capability badge |
| Read diagnostics | `diagnostics.read` | M13 report, read-only |
| Private storage | `storage` | Per-plugin key/value, quota-limited |
| Editor panel | `ui.panel` | Declarative text/command blocks only |
| Run previews | `preview.run` | M15-isolated; never writes scene state |

There is no permission for files, network, host internals, permission
management, or license overrides — by design.

## 3. Scene-tool plugin (pattern)

```js
export default {
  async activate(api) {},
  commands: {
    async scatter(api, args) {
      const snap = await api.scene.getSnapshot();
      const run = ((await api.storage.get('runCounter')) ?? 0) + 1;
      await api.storage.set('runCounter', run);
      const commands = [];
      for (let i = 0; i < (args.count ?? 8); i++) {
        commands.push({
          commandId: `my-plugin:run:${run}:${i}`,
          type: 'entity.create',
          params: { entityId: `ring-${run}-${i}`, name: `Ring ${run}-${i}`, tags: ['my-plugin'] },
        });
      }
      return api.scene.submitTransaction({ transactionId: `my-plugin:tx:${run}`, commands });
    },
  },
};
```

Rules that keep plugins safe and undo-friendly:

- Prefer **one transaction** per user-visible action (atomic, one undo).
- Use stable, namespaced `commandId`s — retries then converge instead of
  duplicating.
- Handle typed denials (`PLUGIN_PERMISSION_NOT_GRANTED` etc.) — the user
  may revoke at any time, including mid-run; a command linearized before
  the revoke may commit, nothing commits after.
- Keep handlers under the 5 s per-call budget; long work belongs in
  external tools (chapter on M38-style file tools), not plugins.

## 4. Script-node plugin (pattern)

Declare nodes in the manifest; implement them under `nodes`:

```json
"scriptNodes": [{
  "type": "plugin.math-plus.threshold-flag", "category": "game",
  "title": "Threshold Flag", "kind": "effect", "capability": "game.flags",
  "inputs": [{ "name": "in", "type": "exec" }, { "name": "value", "type": "number" }],
  "outputs": [{ "name": "out", "type": "exec" }],
  "params": [{ "name": "threshold", "type": "number", "default": 5 },
             { "name": "flag", "type": "string", "default": "flag" }]
}]
```

- `pure` nodes return `{ outputs }` and must not emit intents.
- `effect` nodes return `{ outputs, intents }`; every intent's
  capability must equal the declared badge, and the **graph** must grant
  that capability or compilation fails with `PERMISSION_NOT_GRANTED`.
- Intents still pass the M14 adapter (grant + idempotency) before any
  sink runs them — a plugin node cannot outrun graph permissions.
- In the editor, plugin nodes appear in the Script panel palette and
  search (badged "Plugin node") while their owner is active and granted.
- Runtimes without the host bridge (exported player, preview worker)
  reject plugin node types with `UNSUPPORTED_NODE` diagnostics. Ship
  games that depend on plugin nodes only for host-attached play until
  preview-worker bridging lands.

## 5. Lifecycle from the editor

Plugins tab → install a sample or a bundle JSON (`{ manifest, files }`,
files base64) → grant the permissions you accept → Activate → run
commands or use the plugin's declarative panel. Upgrade keeps the old
version until the new bundle validates; Roll back flips to the previous
version; Uninstall removes files/grants/storage but keeps scene data
the plugin created (ordinary M0 history, undoable).

## 6. Failure behavior to expect

- Plugin crashes or hangs: the plugin moves to `error`, its nodes
  unregister, the editor and other plugins keep working. Unload +
  Activate reloads it.
- Revoked mid-run: later calls fail with `PLUGIN_PERMISSION_NOT_GRANTED`;
  already-committed edits stay (undo them as the plugin actor or via
  normal editor undo of those commands).
- Tampered registry or audit chain: grants fail closed and the panel
  reports the broken chain — treat that scene's plugin state as suspect.
