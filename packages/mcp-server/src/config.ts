// MCP server configuration. Identity and credentials come from the
// server process environment (set by the owner in the harness config),
// never from tool parameters (AI-06, AI-11).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { McpError } from './errors.js';

export interface McpServerConfig {
  /** Server-bound agent identity, e.g. "agent:dsh:exam". */
  agentId: string;
  /** Backend project-service base URL (loopback). */
  backendUrl: string;
  /** This agent's backend actor token (never the owner token). */
  actorToken: string;
  /** Directory holding mcp-grants.json / mcp-audit-<agent>.jsonl / mcp-dedupe.json. */
  dataDir: string;
  /** Repository root (manifest + guide resources are read from here). */
  repoRoot: string;
  /** Per-backend-call timeout. */
  requestTimeoutMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): McpServerConfig {
  const agentId = env['AETHER_AGENT_ID'] ?? '';
  if (!/^agent:[a-z0-9][a-z0-9_-]*:[a-z0-9][a-z0-9_-]*$/.test(agentId)) {
    throw new McpError('VALIDATION', 'AETHER_AGENT_ID must look like agent:<harness>:<name> (lowercase letters, digits, - _)');
  }
  const backendUrl = (env['AETHER_BACKEND_URL'] ?? 'http://127.0.0.1:8000').replace(/\/$/, '');
  let actorToken = env['AETHER_AGENT_TOKEN'] ?? '';
  const tokenFile = env['AETHER_AGENT_TOKEN_FILE'];
  if (!actorToken && tokenFile) {
    actorToken = fs.readFileSync(tokenFile, 'utf8').trim();
  }
  if (!actorToken) {
    throw new McpError('VALIDATION', 'AETHER_AGENT_TOKEN or AETHER_AGENT_TOKEN_FILE is required (the agent actor token, never the owner token)');
  }
  const repoRoot = env['AETHER_REPO_ROOT'] ? path.resolve(env['AETHER_REPO_ROOT']) : process.cwd();
  const dataDir = env['AETHER_MCP_DATA_DIR']
    ? path.resolve(env['AETHER_MCP_DATA_DIR'])
    : path.join(repoRoot, 'data', 'mcp');
  const timeoutRaw = Number.parseInt(env['AETHER_MCP_TIMEOUT_MS'] ?? '30000', 10);
  const requestTimeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 30000;
  return { agentId, backendUrl, actorToken, dataDir, repoRoot, requestTimeoutMs };
}
