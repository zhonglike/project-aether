// MCP server assembly (G14). stdio transport; the server instructions
// state the permission model up front so agents plan within it.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { McpServerConfig } from './config.js';
import { BackendClient } from './backend.js';
import { GrantStore } from './grants.js';
import { AuditLog } from './audit.js';
import { DedupeStore } from './dedupe.js';
import { registerTools, type ToolContext } from './tools.js';
import { registerResources } from './resources.js';
import { registerPrompts } from './prompts.js';

export const MCP_SERVER_VERSION = '2.3.0';
export const MCP_SDK_VERSION = '1.32.2';

export function createContext(config: McpServerConfig): ToolContext {
  return {
    config,
    backend: new BackendClient(config),
    grants: new GrantStore(config.dataDir),
    audit: new AuditLog(config.dataDir, config.agentId),
    dedupe: new DedupeStore(config.dataDir),
  };
}

export function createMcpServer(config: McpServerConfig): { server: McpServer; ctx: ToolContext } {
  const ctx = createContext(config);
  const server = new McpServer(
    { name: 'aether', version: MCP_SERVER_VERSION },
    {
      instructions: [
        'Project Aether MCP server. You are an external agent with a server-bound identity; tool parameters cannot change it.',
        'Default is read-only: capability query, guide resources, and your own grant status are always available. Project/scene reads and all writes require owner grants (check aether_grant_status).',
        'Every write goes through Core Host -> M0 -> WAL; success means durably persisted. Rejected commands leave state unchanged. On TIMEOUT_UNKNOWN, resolve with aether_command_status using the same idempotencyKey — never guess.',
        'Read the guide (aether://guide/index) and aether_capabilities before building. Maturity labels are honest: NOT VERIFIED capabilities must not be claimed as supported.',
        'All calls are hash-chain audited under your agent identity.',
      ].join('\n'),
    },
  );
  registerTools(server, ctx);
  registerResources(server, ctx);
  registerPrompts(server);
  return { server, ctx };
}

export async function serveStdio(config: McpServerConfig): Promise<void> {
  const { server } = createMcpServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
