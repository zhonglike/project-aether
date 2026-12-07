// `aether mcp` — G14 Agent Integration CLI.
//
// serve: run the stdio MCP server (configuration via environment, see
// docs/ai-authoring/21-agent-mcp.md).
// grant/revoke/list: owner-side management of MCP admission grants.
// Granting also grants the matching executor capability (scene.edit /
// scene.admin) to the agent actor in each covered scene through the
// backend grant route (owner actor, scene.admin-gated); revoking removes
// both layers. Partial per-scene failures are reported explicitly and
// never hidden behind a blanket success.
// audit-verify: re-walk the MCP hash-chained audit log.
//
// The owner backend token is read from AETHER_TOKEN, else
// <dataDir>/backend-token (written by the backend), else fetched from
// /api/dev/session when the backend runs in dev mode. It is never
// printed.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GrantStore, verifyAuditChain, type GrantCapability } from '@aether/mcp-server';

export interface McpCliOptions {
  backendUrl: string;
  dataDir: string;
  mcpDataDir: string;
  json: boolean;
  agent?: string;
  project?: string;
  capability?: string;
  expires?: string;
  grantId?: string;
}

async function ownerToken(opts: McpCliOptions): Promise<string> {
  const fromEnv = process.env['AETHER_TOKEN'];
  if (fromEnv) return fromEnv;
  const tokenFile = path.join(opts.dataDir, 'backend-token');
  if (fs.existsSync(tokenFile)) return fs.readFileSync(tokenFile, 'utf8').trim();
  const res = await fetch(`${opts.backendUrl}/api/dev/session`);
  if (res.ok) {
    const body = (await res.json()) as { token?: string };
    if (body.token) return body.token;
  }
  throw new Error('owner token unavailable: set AETHER_TOKEN or point --data-dir at the backend data dir');
}

async function backendCall(opts: McpCliOptions, token: string, method: string, p: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${opts.backendUrl}${p}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-aether-token': token, 'x-aether-actor': 'owner' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  if (!res.ok) {
    const detail = parsed && typeof parsed === 'object' && 'detail' in parsed ? String((parsed as Record<string, unknown>)['detail']) : text;
    throw new Error(`backend ${method} ${p} -> ${res.status}: ${detail}`);
  }
  return parsed;
}

interface SceneRef { projectId: string; sceneId: string }

async function coveredScenes(opts: McpCliOptions, token: string, projectScope: string[] | '*'): Promise<SceneRef[]> {
  const projectsBody = (await backendCall(opts, token, 'GET', '/api/projects')) as { projects?: { id: string }[] };
  const out: SceneRef[] = [];
  for (const p of projectsBody.projects ?? []) {
    if (projectScope !== '*' && !projectScope.includes(p.id)) continue;
    const scenesBody = (await backendCall(opts, token, 'GET', `/api/projects/${encodeURIComponent(p.id)}/scenes`)) as { scenes?: { id: string }[] };
    for (const s of scenesBody.scenes ?? []) out.push({ projectId: p.id, sceneId: s.id });
  }
  return out;
}

function executorCaps(capability: GrantCapability): string[] {
  if (capability === 'admin') return ['scene.edit', 'scene.admin'];
  if (capability === 'edit') return ['scene.edit'];
  return [];
}

async function applyExecutorGrants(
  opts: McpCliOptions, token: string, agentId: string, projectScope: string[] | '*', capability: GrantCapability, action: 'grant' | 'revoke',
): Promise<{ sceneId: string; capability: string; ok: boolean; error?: string }[]> {
  const results: { sceneId: string; capability: string; ok: boolean; error?: string }[] = [];
  // Revoke always removes BOTH executor caps: scene-creator auto-grants
  // may have given the agent scene.admin on scenes it created, and a
  // grant revocation must cut executor access completely, not just
  // the caps this grant originally issued.
  const caps = action === 'revoke' ? ['scene.edit', 'scene.admin'] : executorCaps(capability);
  if (caps.length === 0) return results;
  const scenes = await coveredScenes(opts, token, projectScope);
  for (const s of scenes) {
    for (const cap of caps) {
      try {
        await backendCall(opts, token, 'POST', `/api/scenes/${encodeURIComponent(s.sceneId)}/permissions/${action}`, { actor: agentId, capability: cap });
        results.push({ sceneId: s.sceneId, capability: cap, ok: true });
      } catch (e) {
        results.push({ sceneId: s.sceneId, capability: cap, ok: false, error: (e as Error).message });
      }
    }
  }
  return results;
}

export async function runMcpCommand(sub: string, opts: McpCliOptions): Promise<number> {
  const print = (value: unknown, human: string): void => {
    console.log(opts.json ? JSON.stringify(value, null, 2) : human);
  };
  if (sub === 'serve') {
    const { loadConfig, serveStdio } = await import('@aether/mcp-server');
    await serveStdio(loadConfig());
    return 0;
  }
  const store = new GrantStore(opts.mcpDataDir);
  if (sub === 'list') {
    const grants = store.list();
    print({ grants }, grants.length === 0 ? 'no MCP grants' : grants.map((g) => `${g.grantId}  ${g.agentId}  scope=${g.projectScope === '*' ? '*' : g.projectScope.join(',')}  caps=${g.capabilities.join('+')}${g.expiresAt ? `  expires=${g.expiresAt}` : ''}`).join('\n'));
    return 0;
  }
  if (sub === 'audit-verify') {
    const result = verifyAuditChain(opts.mcpDataDir);
    print(result, result.ok ? `audit chain OK (${result.entries} entries)` : `audit chain BROKEN at seq ${result.brokenAtSeq}: ${result.reason}`);
    return result.ok ? 0 : 1;
  }
  if (sub === 'grant') {
    if (!opts.agent || !/^agent:[a-z0-9][a-z0-9_-]*:[a-z0-9][a-z0-9_-]*$/.test(opts.agent)) {
      console.error('--agent must look like agent:<harness>:<name>');
      return 2;
    }
    const capability = opts.capability as GrantCapability | undefined;
    if (capability !== 'read' && capability !== 'edit' && capability !== 'admin') {
      console.error('--capability must be read|edit|admin');
      return 2;
    }
    const projectScope: string[] | '*' = !opts.project || opts.project === '*' ? '*' : opts.project.split(',').map((s) => s.trim()).filter(Boolean);
    const grant = store.add({
      agentId: opts.agent,
      projectScope,
      capabilities: [capability],
      ...(opts.expires ? { expiresAt: opts.expires } : {}),
      createdBy: 'owner',
    });
    const token = await ownerToken(opts);
    const executor = await applyExecutorGrants(opts, token, opts.agent, projectScope, capability, 'grant');
    const failed = executor.filter((r) => !r.ok);
    print(
      { grant, executor },
      `granted ${grant.grantId} to ${opts.agent} (${capability}, scope=${projectScope === '*' ? '*' : projectScope.join(',')}); executor grants: ${executor.length - failed.length}/${executor.length} ok${failed.length ? ` — FAILED: ${failed.map((f) => `${f.sceneId}/${f.capability}: ${f.error}`).join('; ')}` : ''}`,
    );
    return failed.length > 0 ? 1 : 0;
  }
  if (sub === 'revoke') {
    if (!opts.grantId) {
      console.error('--grant <grantId> is required');
      return 2;
    }
    const grant = store.list().find((g) => g.grantId === opts.grantId);
    if (!grant) {
      console.error(`grant ${opts.grantId} not found`);
      return 1;
    }
    const token = await ownerToken(opts);
    const capability = (grant.capabilities.includes('admin') ? 'admin' : grant.capabilities.includes('edit') ? 'edit' : 'read') as GrantCapability;
    const executor = await applyExecutorGrants(opts, token, grant.agentId, grant.projectScope, capability, 'revoke');
    store.remove(opts.grantId);
    const failed = executor.filter((r) => !r.ok);
    print(
      { revoked: opts.grantId, executor },
      `revoked ${opts.grantId}; executor revokes: ${executor.length - failed.length}/${executor.length} ok${failed.length ? ` — FAILED: ${failed.map((f) => `${f.sceneId}/${f.capability}: ${f.error}`).join('; ')}` : ''}`,
    );
    return failed.length > 0 ? 1 : 0;
  }
  console.error(`unknown mcp subcommand: ${sub} (serve|grant|revoke|list|audit-verify)`);
  return 2;
}
