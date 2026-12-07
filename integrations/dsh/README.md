# DSH integration

Connect DSH (DeepSeek Harness) to a local Aether engine through MCP,
using DSH's `@deepseek-ai/dsh-mcp-client` plugin.

## Setup

1. Start the Aether backend. Register an actor token for this agent in
   the backend environment, e.g.
   `AETHER_ACTOR_TOKENS={"agent:dsh:dev":"<token>"}`, and write the
   same token to `data/mcp/agent-dsh-dev.token` (mode 0600). Never use
   the owner token here.
2. Add the entry from `cordis.patch.yml` in this directory to your DSH
   profile's `cordis.patch.yml`, replacing `/path/to/project-aether`
   with your checkout path. Tools appear as `mcp__aether__<tool>`.
3. Grant the agent access (owner action, from the checkout):

   ```bash
   ./node_modules/.bin/tsx tools/cli/src/cli.ts mcp grant \
     --agent agent:dsh:dev --capability edit --project '*'
   ```

4. Start DSH and ask the model to call `mcp__aether__aether_capabilities`.

Notes: DSH does not support MCP prompt templates (tools and resources
are unaffected). DSH scrubs the ambient environment for stdio servers;
the `env:` block in the patch entry is what the server receives.

## Revoke / audit

```bash
./node_modules/.bin/tsx tools/cli/src/cli.ts mcp list
./node_modules/.bin/tsx tools/cli/src/cli.ts mcp revoke --grant <grantId>
./node_modules/.bin/tsx tools/cli/src/cli.ts mcp audit-verify
```

## Troubleshooting

- No `mcp__aether__*` tools: the server failed to start or connect;
  DSH logs the connection error at startup. Check `cwd`, the tsx path,
  and that the backend is running.
- `PERMISSION_DENIED`: grant missing/expired/out of scope — check
  `aether_grant_status`.
- `TIMEOUT_UNKNOWN`: resolve with `aether_command_status` (same
  idempotency key).

## Security limits

Default read-only; writes need explicit grants; no shell/filesystem
tool; export waivers are never accepted from agents. See
`docs/ai-authoring/21-agent-mcp.md`.
