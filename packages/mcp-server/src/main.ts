#!/usr/bin/env node
// aether-mcp entry: stdio MCP server. Configuration via environment
// (AETHER_AGENT_ID, AETHER_BACKEND_URL, AETHER_AGENT_TOKEN[_FILE],
// AETHER_REPO_ROOT, AETHER_MCP_DATA_DIR). See docs/ai-authoring/21-agent-mcp.md.
import { loadConfig } from './config.js';
import { serveStdio } from './server.js';

async function main(): Promise<void> {
  const config = loadConfig();
  await serveStdio(config);
}

main().catch((e: unknown) => {
  console.error(`aether-mcp failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
});
