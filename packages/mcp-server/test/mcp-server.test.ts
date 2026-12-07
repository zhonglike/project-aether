import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GrantStore } from '../src/grants.js';
import { AuditLog, verifyAuditChain } from '../src/audit.js';
import { DedupeStore } from '../src/dedupe.js';
import { McpError } from '../src/errors.js';
import { MCP_COMMAND_CATALOG, MCP_CATALOG_MANIFEST_SHA256 } from '../src/tools.generated.js';
import { createHash } from 'node:crypto';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aether-mcp-test-'));
}

describe('GrantStore', () => {
  let dir: string;
  let store: GrantStore;
  beforeEach(() => {
    dir = tmpDir();
    store = new GrantStore(dir);
  });

  it('denies by default when the agent has no grants (AI-03)', () => {
    expect(() => store.authorize('agent:dsh:exam', 'read', 'p1')).toThrowError(McpError);
    try {
      store.authorize('agent:dsh:exam', 'edit', 'p1');
    } catch (e) {
      expect((e as McpError).code).toBe('PERMISSION_DENIED');
    }
  });

  it('read grant does not admit edit (AI-03)', () => {
    store.add({ agentId: 'agent:dsh:exam', projectScope: ['p1'], capabilities: ['read'], createdBy: 'owner' });
    expect(store.authorize('agent:dsh:exam', 'read', 'p1').capabilities).toContain('read');
    expect(() => store.authorize('agent:dsh:exam', 'edit', 'p1')).toThrowError(/lacks 'edit'/);
  });

  it('admin implies edit implies read; scope is enforced', () => {
    store.add({ agentId: 'agent:codex:dev', projectScope: ['p1'], capabilities: ['admin'], createdBy: 'owner' });
    expect(store.authorize('agent:codex:dev', 'read', 'p1')).toBeTruthy();
    expect(store.authorize('agent:codex:dev', 'edit', 'p1')).toBeTruthy();
    expect(() => store.authorize('agent:codex:dev', 'read', 'p2')).toThrowError(/no grant covering/);
    expect(store.coversProject('agent:codex:dev', 'p1')).toBe(true);
    expect(store.coversProject('agent:codex:dev', 'p2')).toBe(false);
  });

  it('wildcard scope covers any project incl. project creation', () => {
    store.add({ agentId: 'agent:claude:dev', projectScope: '*', capabilities: ['edit'], createdBy: 'owner' });
    expect(store.authorize('agent:claude:dev', 'edit', '*')).toBeTruthy();
    expect(store.coversProject('agent:claude:dev', 'anything')).toBe(true);
  });

  it('expired grants deny with an expiry reason', () => {
    store.add({
      agentId: 'agent:dsh:exam', projectScope: '*', capabilities: ['edit'],
      expiresAt: new Date(Date.now() - 1000).toISOString(), createdBy: 'owner',
    });
    expect(() => store.authorize('agent:dsh:exam', 'edit', 'p1')).toThrowError(/expired/);
    expect(store.coversProject('agent:dsh:exam', 'p1')).toBe(false);
  });

  it('revocation takes effect immediately on the next authorize (AI-07)', () => {
    const g = store.add({ agentId: 'agent:dsh:exam', projectScope: '*', capabilities: ['edit'], createdBy: 'owner' });
    expect(store.authorize('agent:dsh:exam', 'edit', 'p1')).toBeTruthy();
    expect(store.remove(g.grantId)).toBe(true);
    expect(() => store.authorize('agent:dsh:exam', 'edit', 'p1')).toThrowError(McpError);
  });

  it('persists across store instances', () => {
    store.add({ agentId: 'agent:dsh:exam', projectScope: ['p9'], capabilities: ['read'], createdBy: 'owner' });
    const reopened = new GrantStore(dir);
    expect(reopened.forAgent('agent:dsh:exam')).toHaveLength(1);
  });
});

describe('AuditLog hash chain', () => {
  it('appends linked entries and verifies', () => {
    const dir = tmpDir();
    const log = new AuditLog(dir, 'agent:test:unit');
    log.append({ agentId: 'agent:dsh:exam', kind: 'tool', name: 'aether_scene_command', grantId: 'grant-1', outcome: 'committed', commandId: 'c1', revision: 3 });
    log.append({ agentId: 'agent:dsh:exam', kind: 'tool', name: 'aether_scene_command', grantId: 'none', outcome: 'denied', code: 'PERMISSION_DENIED' });
    log.append({ agentId: 'agent:codex:dev', kind: 'resource', name: 'scene-snapshot', grantId: 'grant-2', outcome: 'ok' });
    const v = verifyAuditChain(dir);
    expect(v.ok).toBe(true);
    expect(v.entries).toBe(3);
  });

  it('detects tampering with a recorded entry (AI-02)', () => {
    const dir = tmpDir();
    const log = new AuditLog(dir, 'agent:test:unit');
    log.append({ agentId: 'agent:dsh:exam', kind: 'tool', name: 'aether_scene_command', grantId: 'grant-1', outcome: 'committed', commandId: 'c1', revision: 3 });
    log.append({ agentId: 'agent:dsh:exam', kind: 'tool', name: 'aether_scene_command', grantId: 'grant-1', outcome: 'committed', commandId: 'c2', revision: 4 });
    const file = path.join(dir, 'mcp-audit-agent-test-unit.jsonl');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const tampered = JSON.parse(lines[0]!) as Record<string, unknown>;
    tampered['outcome'] = 'denied';
    lines[0] = JSON.stringify(tampered);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const v = verifyAuditChain(dir);
    expect(v.ok).toBe(false);
    expect(v.brokenAtSeq).toBe(1);
  });

  it('tail returns only the requesting agent\'s entries (AI-06)', () => {
    const dir = tmpDir();
    const log = new AuditLog(dir, 'agent:test:unit');
    log.append({ agentId: 'agent:dsh:exam', kind: 'tool', name: 'a', grantId: 'g', outcome: 'ok' });
    log.append({ agentId: 'agent:codex:dev', kind: 'tool', name: 'b', grantId: 'g', outcome: 'ok' });
    const tail = log.tail('agent:dsh:exam', 10);
    expect(tail).toHaveLength(1);
    expect(tail[0]!.name).toBe('a');
  });

  it('resumes the chain after reopening (server restart)', () => {
    const dir = tmpDir();
    const first = new AuditLog(dir, 'agent:test:unit');
    first.append({ agentId: 'agent:dsh:exam', kind: 'tool', name: 'a', grantId: 'g', outcome: 'ok' });
    const second = new AuditLog(dir, 'agent:test:unit');
    const entry = second.append({ agentId: 'agent:dsh:exam', kind: 'tool', name: 'b', grantId: 'g', outcome: 'ok' });
    expect(entry.seq).toBe(2);
    expect(verifyAuditChain(dir).ok).toBe(true);
  });
});

describe('DedupeStore', () => {
  it('returns the original id for a repeated key (AI-08)', () => {
    const dir = tmpDir();
    const store = new DedupeStore(dir);
    store.put('agent:dsh:exam:project:k1', 'project', 'proj-123');
    const reopened = new DedupeStore(dir);
    expect(reopened.get('agent:dsh:exam:project:k1')?.id).toBe('proj-123');
    expect(reopened.get('agent:dsh:exam:project:other')).toBeUndefined();
  });
});

describe('generated command catalog', () => {
  it('matches the capability manifest on disk (AI-12)', () => {
    const manifestPath = path.join(process.cwd(), '..', '..', 'docs/ai-authoring/capability-manifest.json');
    const raw = fs.readFileSync(manifestPath, 'utf8');
    expect(createHash('sha256').update(raw).digest('hex')).toBe(MCP_CATALOG_MANIFEST_SHA256);
    const manifest = JSON.parse(raw) as { commands: { type: string; capability: string; requiredParams: string[] }[] };
    expect(MCP_COMMAND_CATALOG).toHaveLength(manifest.commands.length);
    for (const c of manifest.commands) {
      const entry = MCP_COMMAND_CATALOG.find((e) => e.type === c.type);
      expect(entry, `catalog missing ${c.type}`).toBeTruthy();
      expect(entry!.capability).toBe(c.capability);
      expect(entry!.requiredParams).toEqual(c.requiredParams);
    }
  });

  it('registers scene.admin commands as admin-gated', () => {
    const admin = MCP_COMMAND_CATALOG.filter((c) => c.capability === 'scene.admin');
    expect(admin.map((c) => c.type)).toContain('scene.restoreVersion');
  });
});
