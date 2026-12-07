// Owner-managed MCP admission grants (G14).
//
// The grant store is an admission gate in front of the executor's own
// WAL-persisted PermissionState — never a replacement for it. Default is
// deny: without a grant an agent reaches only capability query, its own
// grant status, guide resources, and prompts. Writes additionally require
// the matching executor capability, granted to the agent actor by the
// owner grant flow and checked by the executor at commit position, so
// revocation linearizes even against in-flight calls (AI-03, AI-07).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { McpError } from './errors.js';

export type GrantCapability = 'read' | 'edit' | 'admin';

export interface Grant {
  grantId: string;
  agentId: string;
  /** Project ids this grant covers, or '*' for all projects. */
  projectScope: string[] | '*';
  capabilities: GrantCapability[];
  expiresAt?: string | undefined;
  createdBy: string;
  createdAt: string;
}

interface GrantFile {
  version: 1;
  grants: Grant[];
}

export class GrantStore {
  private readonly filePath: string;
  private grants: Grant[] = [];

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'mcp-grants.json');
    this.reload();
  }

  reload(): void {
    if (!fs.existsSync(this.filePath)) {
      this.grants = [];
      return;
    }
    const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as GrantFile;
    this.grants = Array.isArray(parsed.grants) ? parsed.grants : [];
  }

  private persist(): void {
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, grants: this.grants } satisfies GrantFile, null, 2));
    fs.renameSync(tmp, this.filePath);
  }

  list(): Grant[] {
    this.reload();
    return [...this.grants];
  }

  forAgent(agentId: string): Grant[] {
    this.reload();
    return this.grants.filter((g) => g.agentId === agentId);
  }

  add(input: Omit<Grant, 'grantId' | 'createdAt'>): Grant {
    this.reload();
    const grant: Grant = { ...input, grantId: `grant-${randomUUID().slice(0, 8)}`, createdAt: new Date().toISOString() };
    this.grants.push(grant);
    this.persist();
    return grant;
  }

  remove(grantId: string): boolean {
    this.reload();
    const before = this.grants.length;
    this.grants = this.grants.filter((g) => g.grantId !== grantId);
    if (this.grants.length === before) return false;
    this.persist();
    return true;
  }

  /**
   * Find a grant admitting (agentId, capability, projectId). Returns the
   * grant or throws PERMISSION_DENIED with a stable reason. `projectId`
   * undefined means a project-agnostic call (capability query etc. are
   * handled outside the grant gate).
   */
  authorize(agentId: string, capability: GrantCapability, projectId?: string): Grant {
    this.reload();
    const now = Date.now();
    const mine = this.grants.filter((g) => g.agentId === agentId);
    if (mine.length === 0) {
      throw new McpError('PERMISSION_DENIED', `agent ${agentId} has no grants; the owner must grant access (aether mcp grant)`);
    }
    let sawExpired = false;
    let sawScopeMiss = false;
    let sawCapabilityMiss = false;
    for (const g of mine) {
      if (g.expiresAt && Date.parse(g.expiresAt) <= now) { sawExpired = true; continue; }
      const scopeOk = g.projectScope === '*' || (projectId !== undefined && g.projectScope.includes(projectId));
      if (!scopeOk) { sawScopeMiss = true; continue; }
      // admin implies edit implies read.
      const rank: Record<GrantCapability, number> = { read: 1, edit: 2, admin: 3 };
      const granted = Math.max(...g.capabilities.map((c) => rank[c]));
      if (granted < rank[capability]) { sawCapabilityMiss = true; continue; }
      return g;
    }
    if (sawExpired && !sawScopeMiss && !sawCapabilityMiss) {
      throw new McpError('PERMISSION_DENIED', `grant for agent ${agentId} has expired`);
    }
    if (sawCapabilityMiss) {
      throw new McpError('PERMISSION_DENIED', `agent ${agentId} lacks '${capability}' capability for this operation`);
    }
    throw new McpError('PERMISSION_DENIED', `agent ${agentId} has no grant covering project ${projectId ?? '(none)'}`);
  }

  /** Non-throwing scope check used to filter list results. */
  coversProject(agentId: string, projectId: string): boolean {
    this.reload();
    const now = Date.now();
    return this.grants.some((g) =>
      g.agentId === agentId
      && !(g.expiresAt && Date.parse(g.expiresAt) <= now)
      && (g.projectScope === '*' || g.projectScope.includes(projectId)));
  }
}
