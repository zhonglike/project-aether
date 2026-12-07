# Claude Code integration

Connect Claude Code to a local Aether engine through MCP.

## Setup

1. Start the Aether backend (it owns projects/scenes and spawns Core
   Hosts). Register an actor token for this agent in the backend
   environment, e.g. `AETHER_ACTOR_TOKENS={"agent:claude:dev":"<token>"}`,
   and write the same token to `data/mcp/agent-claude-dev.token`
   (mode 0600). Never use the owner token here.
2. Copy `.mcp.json` from this directory into your Aether checkout root
   (or merge the `aether` entry into your existing `.mcp.json`), and
   adjust `cwd`/paths if your checkout is elsewhere.
3. Grant the agent access (owner action, from the checkout):

   ```bash
   ./node_modules/.bin/tsx tools/cli/src/cli.ts mcp grant \
     --agent agent:claude:dev --capability edit --project '*'
   ```

   Use `--capability admin` only if the agent must export builds or run
   `scene.admin` commands. Scope `--project` to specific project ids to
   keep the agent out of other projects.
4. Start Claude Code in the checkout and run `/mcp` — the `aether`
   server should list 20 tools. Ask it to call `aether_capabilities`
   and `aether_grant_status` to confirm identity and grants.

The `.claude-plugin/plugin.json` in this directory lets the integration
ship as a Claude Code plugin (marketplace packaging); the MCP server
entry itself is the `.mcp.json` above.

## Revoke / audit

```bash
./node_modules/.bin/tsx tools/cli/src/cli.ts mcp list
./node_modules/.bin/tsx tools/cli/src/cli.ts mcp revoke --grant <grantId>
./node_modules/.bin/tsx tools/cli/src/cli.ts mcp audit-verify
```

Revocation removes the MCP admission grant and the executor capability
in every covered scene; in-flight calls linearize at the executor.

## Troubleshooting

- `BACKEND_UNAVAILABLE`: the backend is not running at
  `AETHER_BACKEND_URL`, or the actor token does not match
  `AETHER_ACTOR_TOKENS`.
- `PERMISSION_DENIED` on writes: no grant, expired grant, or the grant
  lacks the capability/project scope — check `aether_grant_status`.
- `HOST_UNAVAILABLE`: the scene's Core Host failed to start; check the
  backend log and `aether doctor`.
- `TIMEOUT_UNKNOWN`: the write may have committed; call
  `aether_command_status` with the same idempotency key to resolve.

## Security limits

Default read-only; writes need explicit grants; export waivers are
never accepted from agents; there is no shell/filesystem tool. The MCP
permission model governs tool-call authority — a harness process with
same-OS-user shell access is outside that boundary until M29. See
`docs/ai-authoring/21-agent-mcp.md`.
