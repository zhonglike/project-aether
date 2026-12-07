# G14 Design — Agent Integration (MCP)

Status: IMPLEMENTED scope per bridge #38 (`docs/reviews/G14_BRIDGE_038.md`)
and #37 start conditions (`docs/reviews/G4_REVIEW_BRIDGE_037.md`).
Acceptance: bridge #39. This document records the architecture decisions
the implementation follows; the acceptance evidence lives in
`docs/G14_REPORT.md`.

## Architecture: one authority path

```
DSH / Claude Code / Codex  (MCP client, stdio)
        │  MCP tools / resources / prompts
        ▼
@aether/mcp-server  (this package; holds ONLY the agent actor token)
        │  HTTP, x-aether-token + x-aether-actor: agent:<harness>:<name>
        ▼
Backend project service  (projects/scenes registry, actor auth, audit_log)
        │  Core Host IPC (handshake-bound actor)
        ▼
Core Host → M0 Command Pipeline → WAL → apply → ACK
```

The MCP server never reads or writes scene files, the project database, or
executor memory directly. Every authoritative mutation goes through the
backend project service into the Core Host M0 pipeline, exactly like editor
traffic. There is no second writer and no second permission authority:
scene-state permissions remain the executor's WAL-persisted, epoch-linearized
`PermissionState`; the MCP grant store is an additional *admission* gate in
front of it, never a replacement.

## Identity and token custody

- Agent identity is `agent:<harness>:<name>`, configured server-side
  (`AETHER_AGENT_ID`) at MCP server start. It is never taken from tool
  parameters (AI-06, AI-11).
- The backend authenticates non-owner actors against per-actor tokens
  (`AETHER_ACTOR_TOKENS`). The MCP server holds only the agent's own actor
  token (env or 0600 token file), never the owner token. The LLM never sees
  the token; it only sees MCP tools.
- Honest boundary: a harness agent with same-OS-user shell access could read
  files the user can read. The MCP permission model governs tool-call
  authority; OS-level isolation of the harness process is out of scope until
  M29. This boundary is stated in the guide chapter, not hidden.

## Grants (admission gate)

Owner-managed via `aether mcp grant|revoke|list` (CLI, owner actor).
Grant record: `{ grantId, agentId, projectScope: string[] | '*',
capabilities: ('read'|'edit'|'admin')[], expiresAt?, createdBy, createdAt }`
stored in `<dataDir>/mcp-grants.json` (atomic write).

- Default (no grant): only `aether_capabilities`, `aether_grant_status`,
  guide resources, and prompts are reachable. All project/scene tools deny.
- `read`: project/scene list, scene status/snapshot/changes, asset list,
  QA checks, export disposition, own audit tail.
- `edit`: scene commands requiring `scene.edit`, transactions, own
  undo/redo, asset import, scene create (in granted project), project
  create (wildcard scope only), export build.
- `admin`: commands requiring `scene.admin` (e.g. `scene.restoreVersion`).
  Export waivers are never accepted from agents at any capability level.
- Enforcement is two-layer: MCP checks the grant before calling the backend;
  the executor checks the actor's capability at commit position. The owner
  grant flow also grants the matching executor capability (`scene.edit` /
  `scene.admin`) to the agent actor in each granted scene via the backend
  grant route, so revocation linearizes at the executor epoch even if a
  call is already in flight (AI-07).
- Scene creation by a non-owner actor auto-grants `scene.edit` to the
  creator in the new scene only (backend project-service policy, audited in
  both the backend audit log and the WAL permission record). Existing
  scenes are never auto-granted. Without this, an agent could create a
  scene it can never edit; with it, the agent still cannot touch any
  pre-existing scene without an explicit owner grant.
- Backend hardening in G14 scope: the permission grant/revoke routes and
  plugin grant/revoke routes now require the caller to hold `scene.admin`
  in that scene (the owner holds it by default). Previously any
  authenticated actor could grant — that would have made the MCP gate
  bypassable by direct backend calls (AI-04, AI-11).

## Audit

`<dataDir>/mcp-audit.jsonl`, append-only, sha256 hash-chained
(`hash = sha256(prevHash + canonical(entry))`). Every tool call and
resource read appends an entry — allowed, denied, rejected, errored, and
timed-out alike — with: timestamp, agentId, tool/resource, projectId,
sceneId, grantId (authorization basis, or `none`), commandId/transactionId,
outcome, error code, resulting revision/stateHash when committed. Entries
link to the authoritative record by commandId + revision (the WAL record
carries the same commandId and actor). `aether mcp audit-verify` re-walks
the chain; tampering with any line breaks verification (tested).

## Idempotency and timeout semantics

- Write tools require `idempotencyKey`. Scene commands derive
  `commandId = sha256("mcp:<agentId>:<sceneId>:<idempotencyKey>")`; the
  executor's durable idempotency returns the terminal result for a retry
  instead of re-executing (AI-08). A retry with the same key but different
  payload is rejected by the executor fingerprint check.
- Project/scene creation and asset import record `key → created id` in the
  MCP dedupe store; a retry returns the original id.
- On backend timeout the tool returns `{ status: 'unknown', commandId }`
  (never a guessed success, AI-13/AI-14). `aether_command_status`
  re-submits the same commandId; executor idempotency resolves it to the
  terminal committed/rejected result without double execution.

## Tools

Tool mapping is generated from `docs/ai-authoring/capability-manifest.json`
by `tools/generate-mcp-tools.mts` into `src/tools.generated.ts` (command
catalog: type, required capability, required/optional params, undoable).
`--check` fails on drift (AI-12). The manifest is a description source,
not a security policy: listing a command never grants the right to call it.

| Tool | Capability | Backend path |
| --- | --- | --- |
| `aether_capabilities` | none | manifest (local read) |
| `aether_grant_status` | none (own) | grant store |
| `aether_project_list` | read | GET /api/projects (grant-filtered) |
| `aether_project_create` | edit + `*` | POST /api/projects |
| `aether_scene_list` | read | GET /api/projects/{id}/scenes |
| `aether_scene_create` | edit | POST /api/projects/{id}/scenes |
| `aether_scene_open` | read | POST /api/scenes/{id}/open |
| `aether_scene_status` | read | GET /api/scenes/{id}/status |
| `aether_scene_snapshot` | read | GET /api/scenes/{id}/state (size-capped summary) |
| `aether_scene_changes` | read | GET /api/scenes/{id}/changes |
| `aether_scene_command` | per manifest | POST /api/scenes/{id}/commands |
| `aether_scene_transaction` | edit | POST /api/scenes/{id}/transactions |
| `aether_scene_undo` / `aether_scene_redo` | edit | POST …/undo / …/redo (own actor only; force never exposed) |
| `aether_command_status` | edit | re-submit same commandId (idempotent) |
| `aether_asset_import` | edit | POST /api/scenes/{id}/assets/import (M2 license gate) |
| `aether_asset_list` | read | GET /api/scenes/{id}/assets |
| `aether_qa_run` | read | world quality/validate + export disposition (registered checks only) |
| `aether_export_build` | edit | POST /api/scenes/{id}/export/build (waivers rejected) |
| `aether_audit_tail` | read (own) | MCP audit log |

Explicitly UNSUPPORTED in v1 (not exposed, recorded in the report):
arbitrary shell/scripts/filesystem, version snapshot/rollback tools,
backup tools, multiplayer control, plugin management, generation
providers, scene close/shutdown, permission grant/revoke. Each is either
outside the #38 first-version list or cannot yet prove the required
isolation/audit properties.

## Resources and prompts

Resources: `aether://capabilities/manifest`, `aether://guide/index`,
`aether://guide/{chapter}` (allowlisted files under `docs/ai-authoring/`),
`aether://scene/{sceneId}/snapshot` (grant-filtered read-only),
`aether://agent/grants` (own grants only). Resource reads are audited;
denials return an explicit error, never partial data (AI-10).

Prompts: `build-world`, `add-gameplay`, `card-game`, `qa-pass`,
`export-game`. Templates carry no authority (AI-11).

## Error model

Stable structured codes: `PERMISSION_DENIED`, `VALIDATION`, `NOT_FOUND`,
`BACKEND_UNAVAILABLE`, `HOST_UNAVAILABLE`, `EXECUTION_REJECTED` (executor
code passed through), `TIMEOUT_UNKNOWN`, `UNSUPPORTED`. Oversized inputs
(params JSON > 256 KB, asset base64 > 8 MB decoded) are `VALIDATION`
errors. Unknown tools and malformed params are rejected by the SDK/schema
layer with explicit errors; nothing is silently swallowed (AI-14).

## Harness integrations

- Claude Code: `integrations/claude-code/` — `.mcp.json` + plugin manifest.
- Codex: `integrations/codex/` — `config.toml` `[mcp_servers.aether]`.
- DSH: `integrations/dsh/` — cordis patch entry for
  `@deepseek-ai/dsh-mcp-client` (stdio). DSH does not support MCP prompt
  templates; tools/resources are unaffected.

Each harness is verified by a real connection (discover tools, one read,
one authorized write) or recorded NOT VERIFIED with the exact blocker.
