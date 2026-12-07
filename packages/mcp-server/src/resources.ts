// MCP resources (G14): read-only, authorization-filtered views.
// Guide chapters come from an allowlisted directory; scene snapshots
// require a read grant covering the scene's project. Denials are
// explicit errors and are audited (AI-10). Resource content is data,
// never an authorization instruction (AI-11).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpError, isMcpError } from './errors.js';
import type { ToolContext } from './tools.js';

const GUIDE_DIR = 'docs/ai-authoring';

function guideChapters(repoRoot: string): string[] {
  const dir = path.join(repoRoot, GUIDE_DIR);
  return fs.readdirSync(dir)
    .filter((f) => /^\d{2}-[a-z0-9-]+\.md$/.test(f))
    .sort();
}

async function resolveSceneProject(ctx: ToolContext, sceneId: string): Promise<string> {
  const body = (await ctx.backend.get('/api/projects')) as { projects?: { id: string }[] };
  for (const p of body.projects ?? []) {
    if (!ctx.grants.coversProject(ctx.config.agentId, p.id)) continue;
    const scenes = (await ctx.backend.get(`/api/projects/${encodeURIComponent(p.id)}/scenes`)) as { scenes?: { id: string }[] };
    if ((scenes.scenes ?? []).some((s) => s.id === sceneId)) return p.id;
  }
  throw new McpError('NOT_FOUND', `scene ${sceneId} not found in any project covered by this agent's grants`);
}

export function registerResources(server: McpServer, ctx: ToolContext): void {
  const auditRead = (name: string, outcome: 'ok' | 'denied' | 'error', extra: { projectId?: string; sceneId?: string; grantId?: string; code?: string }) => {
    ctx.audit.append({
      agentId: ctx.config.agentId, kind: 'resource', name,
      projectId: extra.projectId, sceneId: extra.sceneId,
      grantId: extra.grantId ?? 'none', outcome, code: extra.code,
    });
  };

  server.registerResource('capability-manifest', 'aether://capabilities/manifest', {
    title: 'Aether capability manifest',
    description: 'Registry-generated capability description (commands, components, platforms, verification areas). Description only — not a security policy.',
    mimeType: 'application/json',
  }, async (uri) => {
    auditRead('capability-manifest', 'ok', {});
    const text = fs.readFileSync(path.join(ctx.config.repoRoot, GUIDE_DIR, 'capability-manifest.json'), 'utf8');
    return { contents: [{ uri: uri.href, mimeType: 'application/json', text }] };
  });

  server.registerResource('guide-index', 'aether://guide/index', {
    title: 'AI game authoring guide index',
    description: 'Chapter list of the AI game authoring guide. Read chapters via aether://guide/{chapter}.',
    mimeType: 'application/json',
  }, async (uri) => {
    auditRead('guide-index', 'ok', {});
    const chapters = guideChapters(ctx.config.repoRoot);
    return {
      contents: [{
        uri: uri.href, mimeType: 'application/json',
        text: JSON.stringify({ chapters: chapters.map((c) => ({ chapter: c.replace(/\.md$/, ''), uri: `aether://guide/${c.replace(/\.md$/, '')}` })) }, null, 2),
      }],
    };
  });

  server.registerResource('guide-chapter', new ResourceTemplate('aether://guide/{chapter}', {
    list: async () => ({
      resources: guideChapters(ctx.config.repoRoot).map((c) => ({
        uri: `aether://guide/${c.replace(/\.md$/, '')}`,
        name: c,
        mimeType: 'text/markdown',
      })),
    }),
  }), {
    title: 'AI game authoring guide chapter',
    description: 'One chapter of the AI game authoring guide (allowlisted files under docs/ai-authoring/).',
    mimeType: 'text/markdown',
  }, async (uri, variables) => {
    const chapter = String(variables['chapter'] ?? '');
    const file = `${chapter}.md`;
    if (!guideChapters(ctx.config.repoRoot).includes(file)) {
      auditRead('guide-chapter', 'denied', { code: 'NOT_FOUND' });
      throw new McpError('NOT_FOUND', `guide chapter ${chapter} not found`);
    }
    auditRead('guide-chapter', 'ok', {});
    const text = fs.readFileSync(path.join(ctx.config.repoRoot, GUIDE_DIR, file), 'utf8');
    return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text }] };
  });

  server.registerResource('scene-snapshot', new ResourceTemplate('aether://scene/{sceneId}/snapshot', { list: undefined }), {
    title: 'Scene snapshot (read-only)',
    description: 'Read-only scene state for scenes in projects covered by this agent\'s grants. Large scenes return a summary.',
    mimeType: 'application/json',
  }, async (uri, variables) => {
    const sceneId = String(variables['sceneId'] ?? '');
    try {
      const projectId = await resolveSceneProject(ctx, sceneId);
      const grant = ctx.grants.authorize(ctx.config.agentId, 'read', projectId);
      const body = (await ctx.backend.get(`/api/scenes/${encodeURIComponent(sceneId)}/state`)) as { revision?: number; state?: Record<string, unknown>; stateHash?: string };
      auditRead('scene-snapshot', 'ok', { projectId, sceneId, grantId: grant.grantId });
      const serialized = JSON.stringify(body.state ?? {});
      const text = Buffer.byteLength(serialized, 'utf8') > 256 * 1024
        ? JSON.stringify({
          truncated: true, revision: body.revision, stateHash: body.stateHash,
          entityCount: Object.keys((body.state?.['entities'] ?? {}) as Record<string, unknown>).length,
          topLevelKeys: Object.keys(body.state ?? {}),
        }, null, 2)
        : JSON.stringify(body, null, 2);
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text }] };
    } catch (e) {
      const err = isMcpError(e) ? e : new McpError('INTERNAL', (e as Error).message);
      auditRead('scene-snapshot', err.code === 'NOT_FOUND' || err.code === 'PERMISSION_DENIED' ? 'denied' : 'error', { sceneId, code: err.code });
      throw err;
    }
  });

  server.registerResource('agent-grants', 'aether://agent/grants', {
    title: 'Own MCP grants',
    description: 'This agent\'s own grants only.',
    mimeType: 'application/json',
  }, async (uri) => {
    auditRead('agent-grants', 'ok', {});
    const grants = ctx.grants.forAgent(ctx.config.agentId);
    return {
      contents: [{
        uri: uri.href, mimeType: 'application/json',
        text: JSON.stringify({ agentId: ctx.config.agentId, grants }, null, 2),
      }],
    };
  });
}
