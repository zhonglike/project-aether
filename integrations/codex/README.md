# Codex integration

Connect Codex to a local Aether engine through MCP.

## Setup

1. Start the Aether backend. Register an actor token for this agent in
   the backend environment, e.g.
   `AETHER_ACTOR_TOKENS={"agent:codex:dev":"<token>"}`, and write the
   same token to `data/mcp/agent-codex-dev.token` (mode 0600). Never
   use the owner token here.
2. Merge `config.toml` from this directory into `~/.codex/config.toml`
   (or a project `.codex/config.toml`), replacing `/path/to/project-aether`
   with your checkout path.
3. Grant the agent access (owner action, from the checkout):

   ```bash
   ./node_modules/.bin/tsx tools/cli/src/cli.ts mcp grant \
     --agent agent:codex:dev --capability edit --project '*'
   ```

4. Run `codex mcp list` to confirm the `aether` server, then start
   Codex and ask it to call `aether_capabilities`.

## Revoke / audit

```bash
./node_modules/.bin/tsx tools/cli/src/cli.ts mcp list
./node_modules/.bin/tsx tools/cli/src/cli.ts mcp revoke --grant <grantId>
./node_modules/.bin/tsx tools/cli/src/cli.ts mcp audit-verify
```

## Troubleshooting

- `BACKEND_UNAVAILABLE`: backend not running at `AETHER_BACKEND_URL`,
  or actor token mismatch with `AETHER_ACTOR_TOKENS`.
- `PERMISSION_DENIED`: grant missing/expired/out of scope — check
  `aether_grant_status`.
- `TIMEOUT_UNKNOWN`: resolve with `aether_command_status` (same
  idempotency key); never assume success or failure.
- Server fails to start: check `cwd` points at the checkout and
  `./node_modules/.bin/tsx` exists (`pnpm install`).

## Security limits

Default read-only; writes need explicit grants; no shell/filesystem
tool; export waivers are never accepted from agents. See
`docs/ai-authoring/21-agent-mcp.md`.
