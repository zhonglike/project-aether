// Protocol-level tests over the SDK's in-memory transport pair:
// initialize, tools/list, tools/call, resources, prompts — plus the
// default-deny behavior with no backend reachable (grant checks run
// before any backend call).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src/server.js';
import { verifyAuditChain } from '../src/audit.js';
import type { McpServerConfig } from '../src/config.js';

const repoRoot = path.join(process.cwd(), '..', '..');
let client: Client;
let dataDir: string;

function resultText(res: unknown): string {
  const content = (res as { content?: { type: string; text?: string }[] }).content ?? [];
  return content.map((c) => c.text ?? '').join('\n');
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-mcp-proto-'));
  const config: McpServerConfig = {
    agentId: 'agent:test:proto',
    backendUrl: 'http://127.0.0.1:9', // unreachable on purpose
    actorToken: 'test-token',
    dataDir,
    repoRoot,
    requestTimeoutMs: 2000,
  };
  const { server } = createMcpServer(config);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: 'g14-test-client', version: '1.0.0' });
  await client.connect(clientTransport);
});

afterAll(async () => {
  await client.close();
});

describe('MCP protocol surface', () => {
  it('lists all G14 tools with schemas', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'aether_asset_import', 'aether_asset_list', 'aether_audit_tail', 'aether_capabilities',
      'aether_command_status', 'aether_export_build', 'aether_grant_status', 'aether_project_create',
      'aether_project_list', 'aether_qa_run', 'aether_scene_changes', 'aether_scene_command',
      'aether_scene_create', 'aether_scene_list', 'aether_scene_open', 'aether_scene_redo',
      'aether_scene_snapshot', 'aether_scene_status', 'aether_scene_transaction', 'aether_scene_undo',
    ]);
    const cmd = tools.find((t) => t.name === 'aether_scene_command')!;
    const props = (cmd.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
    expect(props['type']).toBeTruthy();
    expect(props['idempotencyKey']).toBeTruthy();
  });

  it('capabilities tool returns real manifest data without a grant', async () => {
    const res = await client.callTool({ name: 'aether_capabilities', arguments: { area: 'commands', query: 'cards.' } });
    const parsed = JSON.parse(resultText(res)) as { commands: { type: string }[]; counts: { commands: number } };
    // The count must equal the capability manifest on disk (the
    // tool serves real manifest data). Read it dynamically instead
    // of hardcoding: the manifest grows with every module (87 at
    // G14, 106 at G8, 111 at G6), and a stale constant would fail
    // without indicating any real drift. AI-12 separately pins
    // the catalog to the manifest hash.
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'docs/ai-authoring/capability-manifest.json'), 'utf8')) as { commands: unknown[] };
    expect(parsed.counts.commands).toBe(manifest.commands.length);
    expect(parsed.commands.length).toBeGreaterThan(0);
    expect(parsed.commands.every((c) => c.type.includes('cards.'))).toBe(true);
  });

  it('grant status shows no grants by default', async () => {
    const res = await client.callTool({ name: 'aether_grant_status', arguments: {} });
    const parsed = JSON.parse(resultText(res)) as { grants: unknown[] };
    expect(parsed.grants).toEqual([]);
  });

  it('write tools deny without a grant, before any backend call (AI-03)', async () => {
    const res = await client.callTool({
      name: 'aether_scene_command',
      arguments: { projectId: 'p1', sceneId: 's1', type: 'entity.create', params: {}, idempotencyKey: 'k1' },
    });
    expect((res as { isError?: boolean }).isError).toBe(true);
    expect(resultText(res)).toContain('PERMISSION_DENIED');
  });

  it('unknown command type is a validation error, not a silent pass', async () => {
    const res = await client.callTool({
      name: 'aether_scene_command',
      arguments: { projectId: 'p1', sceneId: 's1', type: 'bogus.command', params: {}, idempotencyKey: 'k2' },
    });
    expect((res as { isError?: boolean }).isError).toBe(true);
  });

  it('export waivers are rejected outright (AI-18)', async () => {
    const res = await client.callTool({
      name: 'aether_export_build',
      arguments: { projectId: 'p1', sceneId: 's1', idempotencyKey: 'k3', waivers: [{ ruleId: 'x', reason: 'trust me' }] },
    });
    expect((res as { isError?: boolean }).isError).toBe(true);
    // Must be the explicit waiver VALIDATION, not a downstream denial:
    // the schema declares `waivers` so the key reaches the handler
    // (G14 exam finding: undeclared keys were stripped silently).
    expect(resultText(res)).toContain('VALIDATION');
    expect(resultText(res)).toContain('waivers are not accepted');
  });

  it('resources: manifest, guide index/chapter, own grants; scene snapshot denies ungranted', async () => {
    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri);
    expect(uris).toContain('aether://capabilities/manifest');
    expect(uris).toContain('aether://guide/index');
    expect(uris).toContain('aether://agent/grants');

    const manifest = await client.readResource({ uri: 'aether://capabilities/manifest' });
    expect((manifest.contents[0] as { text: string }).text).toContain('"manifestVersion"');

    const chapter = await client.readResource({ uri: 'aether://guide/20-card-board' });
    expect((chapter.contents[0] as { text: string }).text.length).toBeGreaterThan(200);

    await expect(client.readResource({ uri: 'aether://guide/99-nope' })).rejects.toThrow();
    await expect(client.readResource({ uri: 'aether://scene/nope123/snapshot' })).rejects.toThrow();
  });

  it('prompts are listed and render', async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name).sort()).toEqual(['add-gameplay', 'build-world', 'card-game', 'export-game', 'qa-pass']);
    const rendered = await client.getPrompt({ name: 'card-game', arguments: { title: 'Test Duel' } });
    expect((rendered.messages[0]!.content as { text: string }).text).toContain('Test Duel');
  });

  it('every call above left a verifiable audit trail (AI-02)', async () => {
    const res = await client.callTool({ name: 'aether_audit_tail', arguments: { limit: 50 } });
    const parsed = JSON.parse(resultText(res)) as { entries: { name: string; outcome: string; agentId: string }[] };
    expect(parsed.entries.length).toBeGreaterThan(5);
    expect(parsed.entries.every((e) => e.agentId === 'agent:test:proto')).toBe(true);
    expect(parsed.entries.some((e) => e.outcome === 'denied')).toBe(true);
    const verify = verifyAuditChain(dataDir);
    expect(verify.ok).toBe(true);
  });
});
