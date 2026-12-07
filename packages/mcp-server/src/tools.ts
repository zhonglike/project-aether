// MCP tool implementations (G14). Every handler runs inside the audit
// wrapper: grant authorization first, then the backend call, then an
// audit entry for every outcome (committed / ok / rejected / denied /
// error / timeout-unknown). Scene mutations go backend → Core Host →
// M0; this layer never writes authoritative state itself (AI-01, AI-05).
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpError, isMcpError, type McpErrorCode } from './errors.js';
import type { McpServerConfig } from './config.js';
import type { BackendClient } from './backend.js';
import type { GrantStore, GrantCapability } from './grants.js';
import type { AuditLog, AuditOutcome } from './audit.js';
import type { DedupeStore } from './dedupe.js';
import { MCP_COMMAND_CATALOG, MCP_COMMAND_TYPES, MCP_CATALOG_MANIFEST_SHA256 } from './tools.generated.js';

export interface ToolContext {
  config: McpServerConfig;
  backend: BackendClient;
  grants: GrantStore;
  audit: AuditLog;
  dedupe: DedupeStore;
}

interface HandlerOutcome {
  result: unknown;
  outcome: AuditOutcome;
  projectId?: string | undefined;
  sceneId?: string | undefined;
  commandId?: string | undefined;
  revision?: number | undefined;
  stateHash?: string | undefined;
  grantId: string;
  detail?: string | undefined;
}

type Handler = (args: Record<string, unknown>) => Promise<HandlerOutcome>;

const MAX_PARAMS_BYTES = 256 * 1024;
const MAX_ASSET_BYTES = 8 * 1024 * 1024;
const SNAPSHOT_FULL_LIMIT = 256 * 1024;

function commandIdFor(agentId: string, sceneId: string, idempotencyKey: string): string {
  return createHash('sha256').update(`mcp:${agentId}:${sceneId}:${idempotencyKey}`).digest('hex');
}

/**
 * Per-scene write serialization (AI-09): concurrent MCP calls for one
 * scene queue here instead of racing the backend's shared IPC client
 * into timeouts. The executor remains the single writer; this only
 * orders submission so every call gets its own terminal result.
 */
class KeyedMutex {
  private tails = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => { release = resolve; });
    this.tails.set(key, prev.then(() => mine));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

const sceneWriteMutex = new KeyedMutex();

function checkSize(value: unknown, label: string): void {
  const size = Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');
  if (size > MAX_PARAMS_BYTES) {
    throw new McpError('VALIDATION', `${label} exceeds ${MAX_PARAMS_BYTES} bytes (got ${size})`);
  }
}

function str(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== 'string' || v.length === 0) throw new McpError('VALIDATION', `${key} is required (non-empty string)`);
  return v;
}

async function sceneProject(ctx: ToolContext, projectId: string, sceneId: string): Promise<void> {
  const body = (await ctx.backend.get(`/api/projects/${encodeURIComponent(projectId)}/scenes`)) as { scenes?: { id: string }[] };
  const scenes = body.scenes ?? [];
  if (!scenes.some((s) => s.id === sceneId)) {
    throw new McpError('NOT_FOUND', `scene ${sceneId} not found in project ${projectId}`);
  }
}

interface SubmitResultShape {
  status?: string;
  revision?: number;
  code?: string;
  message?: string;
  commandId?: string;
}

async function submitCommand(
  ctx: ToolContext,
  projectId: string,
  sceneId: string,
  type: string,
  params: Record<string, unknown>,
  idempotencyKey: string,
): Promise<HandlerOutcome> {
  return sceneWriteMutex.run(sceneId, () => submitCommandInner(ctx, projectId, sceneId, type, params, idempotencyKey));
}

async function submitCommandInner(
  ctx: ToolContext,
  projectId: string,
  sceneId: string,
  type: string,
  params: Record<string, unknown>,
  idempotencyKey: string,
): Promise<HandlerOutcome> {
  const entry = MCP_COMMAND_CATALOG.find((c) => c.type === type);
  if (!entry) throw new McpError('VALIDATION', `unknown command type ${type}; see aether_capabilities`);
  const capability: GrantCapability = entry.capability === 'scene.admin' ? 'admin' : 'edit';
  const grant = ctx.grants.authorize(ctx.config.agentId, capability, projectId);
  await sceneProject(ctx, projectId, sceneId);
  checkSize(params, 'params');
  const missing = entry.requiredParams.filter((p) => !(p in params));
  if (missing.length > 0) {
    throw new McpError('VALIDATION', `command ${type} missing required params: ${missing.join(', ')}`);
  }
  const commandId = commandIdFor(ctx.config.agentId, sceneId, idempotencyKey);
  let result: SubmitResultShape;
  try {
    result = (await ctx.backend.post(`/api/scenes/${encodeURIComponent(sceneId)}/commands`, {
      command: { commandId, type, params },
    })) as SubmitResultShape;
  } catch (e) {
    if (isMcpError(e) && e.code === 'TIMEOUT_UNKNOWN') {
      return {
        result: { status: 'unknown', commandId, hint: 'call aether_command_status with the same idempotencyKey to resolve' },
        outcome: 'timeout-unknown', projectId, sceneId, commandId, grantId: grant.grantId,
      };
    }
    throw e;
  }
  if (result.status === 'committed') {
    let stateHash: string | undefined;
    try {
      const status = (await ctx.backend.get(`/api/scenes/${encodeURIComponent(sceneId)}/status`)) as { stateHash?: string };
      stateHash = status.stateHash;
    } catch { /* hash is audit enrichment, not the commit proof */ }
    return {
      result: { status: 'committed', commandId, revision: result.revision, stateHash },
      outcome: 'committed', projectId, sceneId, commandId, revision: result.revision, stateHash, grantId: grant.grantId,
    };
  }
  return {
    result: { status: 'rejected', commandId, code: result.code ?? 'REJECTED', message: result.message ?? 'command rejected by executor' },
    outcome: 'rejected', projectId, sceneId, commandId, grantId: grant.grantId, detail: result.code,
  };
}

export function registerTools(server: McpServer, ctx: ToolContext): void {
  const wrap = (name: string, handler: Handler) => async (args: Record<string, unknown>) => {
    try {
      const out = await handler(args ?? {});
      ctx.audit.append({
        agentId: ctx.config.agentId, kind: 'tool', name,
        projectId: out.projectId, sceneId: out.sceneId, grantId: out.grantId,
        commandId: out.commandId, outcome: out.outcome, revision: out.revision,
        stateHash: out.stateHash, detail: out.detail,
      });
      const isError = out.outcome === 'rejected' || out.outcome === 'timeout-unknown';
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(out.result, null, 2) }],
        structuredContent: { result: out.result },
        ...(isError ? { isError: true } : {}),
      };
    } catch (e) {
      const err = isMcpError(e) ? e : new McpError('INTERNAL', (e as Error).message);
      const outcome: AuditOutcome = err.code === 'PERMISSION_DENIED' ? 'denied' : err.code === 'TIMEOUT_UNKNOWN' ? 'timeout-unknown' : 'error';
      ctx.audit.append({
        agentId: ctx.config.agentId, kind: 'tool', name,
        projectId: typeof args?.['projectId'] === 'string' ? (args['projectId'] as string) : undefined,
        sceneId: typeof args?.['sceneId'] === 'string' ? (args['sceneId'] as string) : undefined,
        grantId: 'none', outcome, code: err.code, detail: err.message.slice(0, 300),
      });
      return {
        content: [{ type: 'text' as const, text: JSON.stringify({ error: err.code, message: err.message, ...(err.details ?? {}) }, null, 2) }],
        structuredContent: { error: err.code, message: err.message },
        isError: true,
      };
    }
  };

  const read = (projectId: string) => ctx.grants.authorize(ctx.config.agentId, 'read', projectId);
  const edit = (projectId: string) => ctx.grants.authorize(ctx.config.agentId, 'edit', projectId);

  server.registerTool('aether_capabilities', {
    description: 'Query real engine capabilities from the registry-generated manifest: M0 commands (type, required capability, params), components, platform states, verification areas and limits. Listing a capability does not grant permission to use it.',
    inputSchema: {
      area: z.enum(['commands', 'components', 'platforms', 'verification', 'cards', 'rpg', 'agent', 'all']).optional()
        .describe('Which manifest area to return (default: summary + commands)'),
      query: z.string().optional().describe('Substring filter for command types'),
    },
  }, wrap('aether_capabilities', async (args) => {
    const manifestPath = path.join(ctx.config.repoRoot, 'docs/ai-authoring/capability-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    const area = typeof args['area'] === 'string' ? args['area'] : 'commands';
    const query = typeof args['query'] === 'string' ? (args['query'] as string) : '';
    const commands = MCP_COMMAND_CATALOG.filter((c) => !query || c.type.includes(query));
    const result: Record<string, unknown> = {
      engine: manifest['engine'],
      manifestSha256: MCP_CATALOG_MANIFEST_SHA256,
      counts: manifest['counts'],
      permissions: manifest['permissions'],
      agent: { agentId: ctx.config.agentId, note: 'default read-only; writes require owner grants (aether mcp grant)' },
    };
    if (area === 'commands' || area === 'all') result['commands'] = commands;
    if (area === 'components' || area === 'all') result['components'] = manifest['components'];
    if (area === 'platforms' || area === 'all') result['platforms'] = manifest['platforms'];
    if (area === 'verification' || area === 'all') result['verification'] = manifest['verification'];
    if (area === 'cards' || area === 'all') result['cards'] = manifest['cards'];
    if (area === 'rpg' || area === 'all') result['rpg'] = manifest['rpg'];
    if (area === 'agent' || area === 'all') result['agentIntegration'] = manifest['agentIntegration'];
    return { result, outcome: 'ok', grantId: 'none' };
  }));

  server.registerTool('aether_grant_status', {
    description: 'Show this agent\'s own MCP grants (project scope, capabilities, expiry). Read-only.',
    inputSchema: {},
  }, wrap('aether_grant_status', async () => {
    const grants = ctx.grants.forAgent(ctx.config.agentId);
    return { result: { agentId: ctx.config.agentId, grants }, outcome: 'ok', grantId: grants[0]?.grantId ?? 'none' };
  }));

  server.registerTool('aether_project_list', {
    description: 'List projects covered by this agent\'s grants.',
    inputSchema: {},
  }, wrap('aether_project_list', async () => {
    const body = (await ctx.backend.get('/api/projects')) as { projects?: { id: string; name: string }[] };
    const projects = (body.projects ?? []).filter((p) => ctx.grants.coversProject(ctx.config.agentId, p.id));
    return { result: { projects }, outcome: 'ok', grantId: ctx.grants.forAgent(ctx.config.agentId)[0]?.grantId ?? 'none' };
  }));

  server.registerTool('aether_project_create', {
    description: 'Create a project through the controlled project service. Requires an edit grant with wildcard project scope. Idempotent per idempotencyKey.',
    inputSchema: {
      name: z.string().min(1).describe('Project name'),
      idempotencyKey: z.string().min(1).describe('Retry-safe key; same key returns the same project'),
    },
  }, wrap('aether_project_create', async (args) => {
    const name = str(args, 'name');
    const key = str(args, 'idempotencyKey');
    const grant = ctx.grants.authorize(ctx.config.agentId, 'edit', '*');
    const dedupeKey = `${ctx.config.agentId}:project:${key}`;
    const existing = ctx.dedupe.get(dedupeKey);
    if (existing) {
      return { result: { id: existing.id, name, deduplicated: true }, outcome: 'ok', projectId: existing.id, grantId: grant.grantId };
    }
    const created = (await ctx.backend.post('/api/projects', { name })) as { id: string; name: string };
    ctx.dedupe.put(dedupeKey, 'project', created.id);
    return { result: created, outcome: 'committed', projectId: created.id, grantId: grant.grantId };
  }));

  server.registerTool('aether_scene_list', {
    description: 'List scenes in a granted project.',
    inputSchema: { projectId: z.string().min(1) },
  }, wrap('aether_scene_list', async (args) => {
    const projectId = str(args, 'projectId');
    const grant = read(projectId);
    const body = await ctx.backend.get(`/api/projects/${encodeURIComponent(projectId)}/scenes`);
    return { result: body, outcome: 'ok', projectId, grantId: grant.grantId };
  }));

  server.registerTool('aether_scene_create', {
    description: 'Create a scene in a granted project (edit capability). The creating agent actor receives scene.edit in the new scene only. Idempotent per idempotencyKey.',
    inputSchema: {
      projectId: z.string().min(1),
      name: z.string().min(1),
      idempotencyKey: z.string().min(1),
    },
  }, wrap('aether_scene_create', async (args) => {
    const projectId = str(args, 'projectId');
    const name = str(args, 'name');
    const key = str(args, 'idempotencyKey');
    const grant = edit(projectId);
    const dedupeKey = `${ctx.config.agentId}:scene:${projectId}:${key}`;
    const existing = ctx.dedupe.get(dedupeKey);
    if (existing) {
      return { result: { id: existing.id, projectId, name, deduplicated: true }, outcome: 'ok', projectId, sceneId: existing.id, grantId: grant.grantId };
    }
    const created = (await ctx.backend.post(`/api/projects/${encodeURIComponent(projectId)}/scenes`, { name })) as { id: string };
    ctx.dedupe.put(dedupeKey, 'scene', created.id);
    return { result: created, outcome: 'committed', projectId, sceneId: created.id, grantId: grant.grantId };
  }));

  server.registerTool('aether_scene_open', {
    description: 'Open a scene (starts/attaches its Core Host) and return host status.',
    inputSchema: { projectId: z.string().min(1), sceneId: z.string().min(1) },
  }, wrap('aether_scene_open', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const grant = read(projectId);
    await sceneProject(ctx, projectId, sceneId);
    const body = await ctx.backend.post(`/api/scenes/${encodeURIComponent(sceneId)}/open`, {});
    return { result: body, outcome: 'ok', projectId, sceneId, grantId: grant.grantId };
  }));

  server.registerTool('aether_scene_status', {
    description: 'Scene host status: revision, state hash, fencing epoch, write-block state.',
    inputSchema: { projectId: z.string().min(1), sceneId: z.string().min(1) },
  }, wrap('aether_scene_status', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const grant = read(projectId);
    await sceneProject(ctx, projectId, sceneId);
    const body = (await ctx.backend.get(`/api/scenes/${encodeURIComponent(sceneId)}/status`)) as { revision?: number; stateHash?: string };
    return { result: body, outcome: 'ok', projectId, sceneId, revision: body.revision, stateHash: body.stateHash, grantId: grant.grantId };
  }));

  server.registerTool('aether_scene_snapshot', {
    description: 'Read-only scene state snapshot. Large scenes return a summary (revision, hash, entity count, top-level keys) instead of the full state.',
    inputSchema: { projectId: z.string().min(1), sceneId: z.string().min(1) },
  }, wrap('aether_scene_snapshot', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const grant = read(projectId);
    await sceneProject(ctx, projectId, sceneId);
    const body = (await ctx.backend.get(`/api/scenes/${encodeURIComponent(sceneId)}/state`)) as { revision?: number; state?: Record<string, unknown>; stateHash?: string };
    const serialized = JSON.stringify(body.state ?? {});
    if (Buffer.byteLength(serialized, 'utf8') > SNAPSHOT_FULL_LIMIT) {
      const entities = (body.state?.['entities'] ?? {}) as Record<string, unknown>;
      return {
        result: {
          truncated: true, revision: body.revision, stateHash: body.stateHash,
          entityCount: Object.keys(entities).length,
          topLevelKeys: Object.keys(body.state ?? {}),
          note: 'full state exceeds snapshot limit; use aether_scene_changes for deltas',
        },
        outcome: 'ok', projectId, sceneId, revision: body.revision, stateHash: body.stateHash, grantId: grant.grantId,
      };
    }
    return { result: body, outcome: 'ok', projectId, sceneId, revision: body.revision, stateHash: body.stateHash, grantId: grant.grantId };
  }));

  server.registerTool('aether_scene_changes', {
    description: 'Scene changes since a revision (delta feed for incremental reads).',
    inputSchema: {
      projectId: z.string().min(1), sceneId: z.string().min(1),
      since: z.number().int().min(0).optional().describe('Revision to diff from (default 0)'),
    },
  }, wrap('aether_scene_changes', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const grant = read(projectId);
    await sceneProject(ctx, projectId, sceneId);
    const since = typeof args['since'] === 'number' ? args['since'] : 0;
    const body = await ctx.backend.get(`/api/scenes/${encodeURIComponent(sceneId)}/changes?since=${since}`);
    return { result: body, outcome: 'ok', projectId, sceneId, grantId: grant.grantId };
  }));

  server.registerTool('aether_scene_command', {
    description: 'Submit one M0 scene command through Core Host → WAL → apply → ACK. Command types and required params come from the generated catalog (see aether_capabilities). Success is returned only after durable persistence. Requires an edit grant (admin for scene.admin commands). Retries with the same idempotencyKey never double-execute.',
    inputSchema: {
      projectId: z.string().min(1),
      sceneId: z.string().min(1),
      type: z.enum(MCP_COMMAND_TYPES as [string, ...string[]]).describe('M0 command type from the capability catalog'),
      params: z.record(z.unknown()).describe('Command params (validated against the catalog; deep validation by the executor)'),
      idempotencyKey: z.string().min(1),
    },
  }, wrap('aether_scene_command', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const type = str(args, 'type');
    const params = (args['params'] ?? {}) as Record<string, unknown>;
    if (typeof params !== 'object' || Array.isArray(params)) throw new McpError('VALIDATION', 'params must be an object');
    const key = str(args, 'idempotencyKey');
    return submitCommand(ctx, projectId, sceneId, type, params, key);
  }));

  server.registerTool('aether_command_status', {
    description: 'Resolve the terminal status of a previously submitted command (safe retry: re-submits the same commandId; executor idempotency returns the committed/rejected result without re-executing). Use after TIMEOUT_UNKNOWN.',
    inputSchema: {
      projectId: z.string().min(1),
      sceneId: z.string().min(1),
      type: z.enum(MCP_COMMAND_TYPES as [string, ...string[]]),
      params: z.record(z.unknown()),
      idempotencyKey: z.string().min(1),
    },
  }, wrap('aether_command_status', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const type = str(args, 'type');
    const params = (args['params'] ?? {}) as Record<string, unknown>;
    const key = str(args, 'idempotencyKey');
    return submitCommand(ctx, projectId, sceneId, type, params, key);
  }));

  server.registerTool('aether_scene_transaction', {
    description: 'Submit an atomic multi-command M0 transaction (all-or-nothing, single undo step). Every command type is catalog-validated; any scene.admin command requires an admin grant.',
    inputSchema: {
      projectId: z.string().min(1),
      sceneId: z.string().min(1),
      commands: z.array(z.object({
        type: z.enum(MCP_COMMAND_TYPES as [string, ...string[]]),
        params: z.record(z.unknown()),
      })).min(1).max(64),
      idempotencyKey: z.string().min(1),
    },
  }, wrap('aether_scene_transaction', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const key = str(args, 'idempotencyKey');
    const commands = args['commands'] as { type: string; params: Record<string, unknown> }[];
    checkSize(commands, 'commands');
    let capability: GrantCapability = 'edit';
    for (const c of commands) {
      const entry = MCP_COMMAND_CATALOG.find((e) => e.type === c.type);
      if (!entry) throw new McpError('VALIDATION', `unknown command type ${c.type}`);
      if (entry.capability === 'scene.admin') capability = 'admin';
      const missing = entry.requiredParams.filter((p) => !(p in (c.params ?? {})));
      if (missing.length > 0) throw new McpError('VALIDATION', `command ${c.type} missing required params: ${missing.join(', ')}`);
    }
    const grant = ctx.grants.authorize(ctx.config.agentId, capability, projectId);
    await sceneProject(ctx, projectId, sceneId);
    const transactionId = createHash('sha256').update(`mcp-tx:${ctx.config.agentId}:${sceneId}:${key}`).digest('hex');
    const txCommands = commands.map((c, i) => ({
      commandId: createHash('sha256').update(`${transactionId}:${i}:${c.type}`).digest('hex'),
      type: c.type,
      params: c.params ?? {},
    }));
    let result: SubmitResultShape;
    try {
      result = await sceneWriteMutex.run(sceneId, async () => (await ctx.backend.post(`/api/scenes/${encodeURIComponent(sceneId)}/transactions`, {
        transaction: { transactionId, commands: txCommands },
      })) as SubmitResultShape);
    } catch (e) {
      if (isMcpError(e) && e.code === 'TIMEOUT_UNKNOWN') {
        return {
          result: { status: 'unknown', transactionId, hint: 'retry the same transaction with the same idempotencyKey to resolve' },
          outcome: 'timeout-unknown', projectId, sceneId, commandId: transactionId, grantId: grant.grantId,
        };
      }
      throw e;
    }
    if (result.status === 'committed') {
      return {
        result: { status: 'committed', transactionId, revision: result.revision },
        outcome: 'committed', projectId, sceneId, commandId: transactionId, revision: result.revision, grantId: grant.grantId,
      };
    }
    return {
      result: { status: 'rejected', transactionId, code: result.code ?? 'REJECTED', message: result.message ?? 'transaction rejected by executor' },
      outcome: 'rejected', projectId, sceneId, commandId: transactionId, grantId: grant.grantId, detail: result.code,
    };
  }));

  server.registerTool('aether_scene_undo', {
    description: 'Undo this agent actor\'s own latest edit (never other actors; force-undo is never available to agents).',
    inputSchema: {
      projectId: z.string().min(1), sceneId: z.string().min(1),
      targetCommandId: z.string().optional().describe('Optional: undo a specific own command'),
    },
  }, wrap('aether_scene_undo', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const grant = edit(projectId);
    await sceneProject(ctx, projectId, sceneId);
    const body: Record<string, unknown> = {};
    if (typeof args['targetCommandId'] === 'string') body['targetCommandId'] = args['targetCommandId'];
    const result = await sceneWriteMutex.run(sceneId, async () => (await ctx.backend.post(`/api/scenes/${encodeURIComponent(sceneId)}/undo`, body)) as SubmitResultShape);
    return {
      result, outcome: result.status === 'committed' ? 'committed' : 'rejected',
      projectId, sceneId, commandId: result.commandId, revision: result.revision, grantId: grant.grantId, detail: result.code,
    };
  }));

  server.registerTool('aether_scene_redo', {
    description: 'Redo this agent actor\'s own undone edit.',
    inputSchema: { projectId: z.string().min(1), sceneId: z.string().min(1) },
  }, wrap('aether_scene_redo', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const grant = edit(projectId);
    await sceneProject(ctx, projectId, sceneId);
    const result = await sceneWriteMutex.run(sceneId, async () => (await ctx.backend.post(`/api/scenes/${encodeURIComponent(sceneId)}/redo`, {})) as SubmitResultShape);
    return {
      result, outcome: result.status === 'committed' ? 'committed' : 'rejected',
      projectId, sceneId, commandId: result.commandId, revision: result.revision, grantId: grant.grantId, detail: result.code,
    };
  }));

  server.registerTool('aether_asset_import', {
    description: 'Import an asset through the M2 asset pipeline (format validation + registration) and the library index with an unverified license record: the asset becomes referenceable and exportable non-commercially, but stays quarantined for commercial export until a human records a real license. Base64 payload, max 8 MB decoded. Idempotent per idempotencyKey.',
    inputSchema: {
      projectId: z.string().min(1),
      sceneId: z.string().min(1),
      name: z.string().min(1).describe('File name with extension, e.g. hero.glb'),
      base64: z.string().min(1),
      idempotencyKey: z.string().min(1),
    },
  }, wrap('aether_asset_import', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const name = str(args, 'name');
    const base64 = str(args, 'base64');
    const key = str(args, 'idempotencyKey');
    const grant = edit(projectId);
    await sceneProject(ctx, projectId, sceneId);
    const decodedBytes = Math.floor((base64.length * 3) / 4);
    if (decodedBytes > MAX_ASSET_BYTES) {
      throw new McpError('VALIDATION', `asset payload exceeds ${MAX_ASSET_BYTES} bytes decoded (got ~${decodedBytes})`);
    }
    const dedupeKey = `${ctx.config.agentId}:asset:${sceneId}:${key}`;
    const existing = ctx.dedupe.get(dedupeKey);
    if (existing) {
      return { result: { assetId: existing.id, deduplicated: true }, outcome: 'ok', projectId, sceneId, grantId: grant.grantId };
    }
    const result = await sceneWriteMutex.run(sceneId, async () => (await ctx.backend.post(`/api/scenes/${encodeURIComponent(sceneId)}/assets/import`, { name, base64 })) as {
      ok?: boolean; format?: string; asset?: { assetId?: string } | null; errors?: unknown;
    });
    if (result.ok && result.asset?.assetId) ctx.dedupe.put(dedupeKey, 'asset', result.asset.assetId);
    return {
      result, outcome: result.ok ? 'committed' : 'rejected',
      projectId, sceneId, grantId: grant.grantId, detail: result.ok ? undefined : 'import validation failed',
    };
  }));

  server.registerTool('aether_asset_list', {
    description: 'List assets registered in a granted scene.',
    inputSchema: { projectId: z.string().min(1), sceneId: z.string().min(1) },
  }, wrap('aether_asset_list', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const grant = read(projectId);
    await sceneProject(ctx, projectId, sceneId);
    const body = await ctx.backend.get(`/api/scenes/${encodeURIComponent(sceneId)}/assets`);
    return { result: body, outcome: 'ok', projectId, sceneId, grantId: grant.grantId };
  }));

  server.registerTool('aether_qa_run', {
    description: 'Run registered QA checks only: world-quality (spatial audit) and export-disposition (license/quality export verdict preview). No arbitrary test execution.',
    inputSchema: {
      projectId: z.string().min(1),
      sceneId: z.string().min(1),
      checks: z.array(z.enum(['world-quality', 'export-disposition'])).min(1),
    },
  }, wrap('aether_qa_run', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const checks = args['checks'] as string[];
    const grant = read(projectId);
    await sceneProject(ctx, projectId, sceneId);
    const results: Record<string, unknown> = {};
    for (const check of checks) {
      if (check === 'world-quality') {
        results[check] = await ctx.backend.get(`/api/scenes/${encodeURIComponent(sceneId)}/world/quality`);
      } else if (check === 'export-disposition') {
        results[check] = await ctx.backend.post(`/api/scenes/${encodeURIComponent(sceneId)}/export/disposition`, { commercial: false });
      }
    }
    return { result: { checks: results }, outcome: 'ok', projectId, sceneId, grantId: grant.grantId };
  }));

  server.registerTool('aether_export_build', {
    description: 'Build/export the scene through the controlled M8 pipeline (license gate + quality gate + QA disposition). Requires an admin grant (Host export is scene.admin-gated). License waivers are never accepted from agents. Returns build id, stage, errors, and the output directory.',
    inputSchema: {
      projectId: z.string().min(1),
      sceneId: z.string().min(1),
      target: z.enum(['web', 'windows-portable']).optional(),
      commercial: z.boolean().optional(),
      idempotencyKey: z.string().min(1),
      // Declared so the key reaches the handler and is rejected
      // explicitly (G14 exam finding: undeclared keys are stripped by
      // schema validation, which made the waiver denial unreachable —
      // fail-closed but silent; AI-11 requires an explicit rejection).
      waivers: z.unknown().optional().describe('Never accepted from agents; present only so attempts are rejected explicitly'),
    },
  }, wrap('aether_export_build', async (args) => {
    const projectId = str(args, 'projectId');
    const sceneId = str(args, 'sceneId');
    const key = str(args, 'idempotencyKey');
    if ('waivers' in args) {
      throw new McpError('VALIDATION', 'export waivers are not accepted from agents; license/quality gates cannot be waived via MCP');
    }
    const grant = ctx.grants.authorize(ctx.config.agentId, 'admin', projectId);
    await sceneProject(ctx, projectId, sceneId);
    const dedupeKey = `${ctx.config.agentId}:export:${sceneId}:${key}`;
    const existing = ctx.dedupe.get(dedupeKey);
    if (existing) {
      return { result: { buildId: existing.id, deduplicated: true }, outcome: 'ok', projectId, sceneId, grantId: grant.grantId };
    }
    const target = args['target'] === 'windows-portable' ? 'windows-portable' : 'web';
    const result = await sceneWriteMutex.run(sceneId, async () => (await ctx.backend.post(`/api/scenes/${encodeURIComponent(sceneId)}/export/build`, {
      target, commercial: args['commercial'] === true,
    }, 600_000)) as { ok?: boolean; buildId?: string; stage?: string; errors?: unknown; outputDir?: string });
    if (result.buildId) ctx.dedupe.put(dedupeKey, 'export', result.buildId);
    return {
      result, outcome: result.ok ? 'committed' : 'rejected',
      projectId, sceneId, grantId: grant.grantId, detail: result.ok ? undefined : `export stage ${result.stage ?? 'unknown'}`,
    };
  }));

  server.registerTool('aether_audit_tail', {
    description: 'This agent\'s own MCP audit entries (hash-chained): tool calls, outcomes, command ids, revisions. Other agents\' entries are never returned.',
    inputSchema: { limit: z.number().int().min(1).max(500).optional() },
  }, wrap('aether_audit_tail', async (args) => {
    const limit = typeof args['limit'] === 'number' ? args['limit'] : 50;
    const entries = ctx.audit.tail(ctx.config.agentId, limit);
    return { result: { entries }, outcome: 'ok', grantId: ctx.grants.forAgent(ctx.config.agentId)[0]?.grantId ?? 'none' };
  }));
}
