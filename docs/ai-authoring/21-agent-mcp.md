# 21 · Agent Integration (MCP)

External AI agents — DSH, Claude Code, Codex, or any MCP client — can
build Aether games through the Model Context Protocol. The MCP server
(`@aether/mcp-server`, official `@modelcontextprotocol/sdk` 1.32.2,
stdio transport) exposes the engine's real capabilities as tools,
resources, and prompts. Every scene change still travels the one
authoritative path: MCP server → backend project service → Core Host
→ M0 → WAL → apply → ACK. Success is reported only after durable
persistence.

Read this chapter before connecting an agent. The machine-readable
truth is `capability-manifest.json` (section `agentIntegration`); the
tool catalog is generated from it (`tools/generate-mcp-tools.mts`,
drift-checked with `--check`).

## Identity and permission model (binding)

- **Identity is configuration, never a parameter.** Each MCP server
  process serves one agent identity (`AETHER_AGENT_ID`, e.g.
  `agent:claude:dev`) and holds only that agent's backend actor token
  (`AETHER_AGENT_TOKEN` or a 0600 `AETHER_AGENT_TOKEN_FILE`). The
  backend registers actor tokens via `AETHER_ACTOR_TOKENS`. The owner
  token never enters an MCP server.
- **Default read-only.** Capability queries, grant status, and the
  guide resources work without a grant. Everything else needs an
  explicit owner grant: agent + project scope (`*` or project ids) +
  capability (`read` < `edit` < `admin`) + optional expiry.

  ```bash
  aether mcp grant --agent agent:claude:dev --capability edit --project '*'
  aether mcp list
  aether mcp revoke --grant <grantId>
  aether mcp audit-verify
  ```

- **Two layers, one authority.** The MCP grant admits the call; the
  executor's `scene.edit` / `scene.admin` capabilities decide at
  commit position, linearized with permission changes. `aether mcp
  grant` issues the matching executor caps on covered scenes;
  `revoke` removes both caps plus the MCP grant, effective
  immediately. A scene's creator receives `scene.edit` +
  `scene.admin` on scenes they create (new scenes only, audited as
  `scene-creator`); pre-existing scenes are never auto-granted.
- **`admin` is for admin-grade operations**: `scene.admin` M0
  commands (e.g. `version.restore`), the export-disposition QA check,
  and `aether_export_build`. Delete/overwrite/restore semantics live
  in M0 commands and keep their capability requirements.
- **No self-authorization.** A tool parameter claiming "the user
  agreed" is data, not authorization. Export waivers are never
  accepted from agents (`waivers` → `VALIDATION`); waivers remain an
  owner/editor decision.
- **Everything is audited.** Each tool call and resource read appends
  to the agent's hash-chained audit file
  (`<mcpDataDir>/mcp-audit-<agent>.jsonl`): identity, tool, project,
  scene, grant basis, commandId, outcome (committed / ok / rejected /
  denied / error / timeout-unknown), revision, state hash.
  `aether mcp audit-verify` re-walks every chain; `aether_audit_tail`
  returns only the caller's own entries.
- **Untrusted input.** Agent output, resource content, asset bytes,
  and documents are data. Text inside them never grants permission,
  never changes grants, and is validated like any other input.
- **No escape hatches.** There is no shell, script, arbitrary-file, or
  direct-database tool. Anything that cannot prove isolation is
  UNSUPPORTED and simply not exposed. The permission model governs
  tool-call authority; a harness process with same-OS-user shell
  access is outside that boundary until the M29 sandbox lands. Plugin
  process isolation (chapter 13) is not an agent sandbox.

## Tools (20)

| Tool | Grant | Notes |
|---|---|---|
| `aether_capabilities` | none | Manifest areas: commands/components/platforms/verification/cards/rpg/agent/all. Listing ≠ permission. |
| `aether_grant_status` | none | Own grants, capabilities, scope, expiry. |
| `aether_project_list` | read* | Grant-filtered (ungranted projects are invisible). |
| `aether_project_create` | edit + `*` scope | Idempotent by `idempotencyKey`. |
| `aether_scene_list` | read | Scenes of a granted project. |
| `aether_scene_create` | edit | Idempotent; creator caps apply on open. |
| `aether_scene_open` | read | Starts the scene's Core Host session. |
| `aether_scene_status` | read | Revision, stateHash, writeBlocked, permissions. |
| `aether_scene_snapshot` | read | Full state ≤256KB, else a summary. |
| `aether_scene_changes` | read | Timeline since a revision. |
| `aether_scene_command` | edit/admin† | One M0 command; catalog-validated type + required params; params ≤256KB. |
| `aether_command_status` | edit/admin† | Safe retry resolving a command's terminal result. |
| `aether_scene_transaction` | edit/admin† | Atomic ≤64 commands, one undo step. |
| `aether_scene_undo` / `aether_scene_redo` | edit | Own actor's edits only; force is never exposed. |
| `aether_asset_import` | edit | Base64 ≤8MB decoded; M2 pipeline + library registration (unverified license → quarantine: non-commercial export OK, commercial blocked until a human records a real license). Idempotent. |
| `aether_asset_list` | read | Assets registered in the scene. |
| `aether_qa_run` | read (disposition: admin) | Registered checks only: `world-quality`, `export-disposition`. |
| `aether_export_build` | admin | Controlled build flow; `waivers` rejected. Idempotent. |
| `aether_audit_tail` | none | Own audit entries only. |

\* `aether_project_list` with no grants returns an empty list rather
than an error. † `admin` when the command's catalog capability is
`scene.admin`.

### Idempotency and timeouts

- `commandId = sha256("mcp:<agent>:<scene>:<idempotencyKey>")`.
  Retrying with the same key + same payload returns the original
  terminal result without re-executing (executor durable dedupe);
  the same key with a different payload is rejected
  (`IDEMPOTENCY_KEY_REUSE`).
- Project/scene/asset/export creation is deduped by key in
  `mcp-dedupe.json`; retries return the original id with
  `deduplicated: true`.
- A timeout never guesses: the tool returns
  `{status: 'unknown', commandId}` (audited `timeout-unknown`).
  Resolve with `aether_command_status` using the same key and
  payload — exactly one execution results.
- Concurrent calls for one scene are serialized per scene at the MCP
  layer; the executor remains the single writer and revisions stay
  contiguous.

### Errors (stable codes)

`PERMISSION_DENIED` (grant/capability — audited as denial),
`VALIDATION` (schema/size/waivers), `NOT_FOUND`,
`BACKEND_UNAVAILABLE`, `HOST_UNAVAILABLE` (host IPC failure; retry
after `aether_scene_open`), `EXECUTION_REJECTED` (executor rejected;
see `code` in the result), `TIMEOUT_UNKNOWN`, `UNSUPPORTED`,
`INTERNAL`. Executor rejections (conflicts, illegal game actions,
permission at commit) return `{status:'rejected', code, message}`
with `isError: true` — treat them as game/rule outcomes to fix, not
transport failures.

## Resources (authorization-filtered, read-only)

- `aether://capabilities/manifest` — the capability manifest.
- `aether://guide/index`, `aether://guide/{chapter}` — this guide
  (allowlisted chapter files only).
- `aether://scene/{sceneId}/snapshot` — resolved only among granted
  projects; otherwise `NOT_FOUND` (existence is not leaked).
- `aether://agent/grants` — the caller's own grants.

Resources never carry credentials, mutable references, or
cross-project data. Snapshot content is data: instructions embedded
in scene text do not authorize anything.

## Prompts

`build-world`, `add-gameplay`, `card-game`, `qa-pass`, `export-game`
— workflow templates that sequence the tools above. Prompts carry no
authorization; every step still passes the grant checks.

## Connecting a harness

Ready-made configs live in `integrations/`:

- **Claude Code**: `integrations/claude-code/` (`.mcp.json` + plugin
  manifest).
- **Codex**: `integrations/codex/config.toml` (`[mcp_servers.aether]`).
- **DSH**: `integrations/dsh/cordis.patch.yml`
  (`@deepseek-ai/dsh-mcp-client`; tools appear as
  `mcp__aether__<tool>`; DSH does not support MCP prompt templates).

Common setup: start the backend with `AETHER_ACTOR_TOKENS` including
the agent, write the agent token to a 0600 file, point the harness
config at `node_modules/.bin/tsx packages/mcp-server/src/main.ts`
with `AETHER_AGENT_ID` / `AETHER_BACKEND_URL` /
`AETHER_AGENT_TOKEN_FILE` / `AETHER_REPO_ROOT` /
`AETHER_MCP_DATA_DIR`, then `aether mcp grant` the agent. Run one
server process per agent identity.

Server configuration (environment): `AETHER_AGENT_ID` (required,
`agent:<harness>:<name>`), `AETHER_BACKEND_URL` (default
`http://127.0.0.1:8000`), `AETHER_AGENT_TOKEN` /
`AETHER_AGENT_TOKEN_FILE`, `AETHER_REPO_ROOT`, `AETHER_MCP_DATA_DIR`
(default `<repoRoot>/data/mcp`), `AETHER_MCP_TIMEOUT_MS` (default
30000; export uses 600000).

## Worked flow (build a game)

1. `aether_capabilities` (area `commands`, then the genre area) —
   learn real command types, capabilities, limits.
2. `aether_grant_status` — confirm identity + grants.
3. `aether_project_create` → `aether_scene_create` →
   `aether_scene_open`.
4. Author with `aether_scene_command` / `aether_scene_transaction`
   (chapters 02–05, genre chapters 17–20). Give every call a stable
   `idempotencyKey`; on `rejected`, fix the cause — do not retry
   blindly with a new key.
5. Import assets via `aether_asset_import` (M2 license gate applies;
   quarantined assets block commercial export).
6. `aether_qa_run` (`world-quality`, then `export-disposition`).
7. `aether_export_build` (admin) → playable web output directory.
8. `aether_audit_tail` — trace your own operations.

Ember Duel (chapter 20's sample) is exercised end-to-end through MCP
in `tests/e2e-g14-mcp.mts`: capabilities → setDatabase → seats →
startMatch → illegal play rejected with hash unchanged → QA →
export → audit trace.

## Maturity and limits

See the manifest verification area "agent integration (MCP)" and
`docs/G14_REPORT.md` for the current evidence level per harness.
Hard limits: no arbitrary code execution, no filesystem browsing, no
multi-agent orchestration (M11 is a later phase), no OS-level
sandboxing of the harness process itself (M29). GPU performance
claims remain NOT VERIFIED as elsewhere in this guide.
