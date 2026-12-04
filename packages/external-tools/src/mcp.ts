// M38 MCP transport: JSON-RPC over stdio (initialize / tools/list /
// tools/call) plus a recorded-response replay mode for offline evidence.
//
// Security boundary: the server process runs with the allowlisted
// environment in the task sandbox; only inline base64 outputs or
// sandbox-contained file resources are accepted; names/hashes/sizes are
// validated before staging. Recorded responses are labelled evidence class
// 'recorded' by the service, never presented as a live connection.
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import { buildToolEnv, capText, ensureExistingInside, redactLog, resolveInside, sha256Hex, writeStagedOutput } from './security.js';
import { resolveExecutable } from './cli.js';
import {
  TOOL_ERR, ToolError, type ProbeResult, type StagedOutput, type ToolDefinition,
  type ToolTransport, type TransportContext, type TransportResult,
} from './types.js';

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

class McpStdioClient {
  private child: ChildProcess;
  private buffer = '';
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: JsonRpcResponse) => void; reject: (e: Error) => void }>();

  constructor(command: string, args: string[], cwd: string, env: Record<string, string>) {
    this.child = spawn(command, args, { cwd, env, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdout?.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8');
      let nl = this.buffer.indexOf('\n');
      while (nl >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        nl = this.buffer.indexOf('\n');
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as JsonRpcResponse;
          if (typeof msg.id === 'number') {
            const waiter = this.pending.get(msg.id);
            if (waiter) { this.pending.delete(msg.id); waiter.resolve(msg); }
          }
        } catch { /* non-JSON stdout noise is ignored, never trusted */ }
      }
    });
    this.child.on('error', (err) => {
      for (const waiter of this.pending.values()) waiter.reject(err);
      this.pending.clear();
    });
    this.child.on('close', () => {
      for (const waiter of this.pending.values()) waiter.reject(new Error('MCP server exited'));
      this.pending.clear();
    });
  }

  call(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ToolError(TOOL_ERR.TIMEOUT, `MCP ${method} timed out after ${timeoutMs}ms`, true));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (r) => {
          clearTimeout(timer);
          if (r.error) reject(new ToolError(TOOL_ERR.TOOL_FAILED, `MCP ${method} error ${r.error.code}: ${r.error.message}`));
          else resolve(r.result ?? {});
        },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method: string): void {
    this.child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  }

  close(): void {
    try { this.child.stdin?.end(); } catch { /* noop */ }
    try { this.child.kill('SIGKILL'); } catch { /* noop */ }
  }
}

async function initializeClient(client: McpStdioClient, timeoutMs: number): Promise<Record<string, unknown>> {
  const init = await client.call('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'project-aether-m38', version: '0.1.0' },
  }, timeoutMs);
  client.notify('notifications/initialized');
  return init;
}

interface McpOutputItem { name: string; contentBase64: string; sha256?: string }

function extractOutputs(result: Record<string, unknown>, ctx: TransportContext): { outputs: StagedOutput[]; log: string; suggestedCommands: string[] } {
  const outputs: StagedOutput[] = [];
  const logs: string[] = [];
  const suggested: string[] = [];
  let total = 0;
  const accept = (item: McpOutputItem) => {
    const data = Buffer.from(item.contentBase64, 'base64');
    total += data.length;
    if (total > ctx.limits.maxOutputBytes) throw new ToolError(TOOL_ERR.OUTPUT_TOO_LARGE, 'MCP outputs exceed size cap');
    if (item.sha256 && sha256Hex(data) !== item.sha256) throw new ToolError(TOOL_ERR.OUTPUT_INVALID, `MCP output ${item.name} hash mismatch`);
    outputs.push(writeStagedOutput(ctx.outputDir, item.name, data));
  };
  const structured = result['structuredContent'] as { outputs?: McpOutputItem[]; suggestedCommands?: string[] } | undefined;
  for (const item of structured?.outputs ?? []) accept(item);
  for (const cmd of structured?.suggestedCommands ?? []) suggested.push(cmd);
  const content = (result['content'] ?? []) as Record<string, unknown>[];
  for (const item of content) {
    if (item['type'] === 'text' && typeof item['text'] === 'string') {
      logs.push(item['text']);
      try {
        const parsed = JSON.parse(item['text']) as { outputs?: McpOutputItem[] };
        for (const out of parsed.outputs ?? []) accept(out);
      } catch { /* plain text log */ }
    } else if (item['type'] === 'resource') {
      const resource = item['resource'] as { uri?: string; blob?: string } | undefined;
      if (resource?.blob) {
        const name = resource.uri ? resource.uri.split('/').pop() ?? 'resource.bin' : 'resource.bin';
        accept({ name, contentBase64: resource.blob });
      } else if (resource?.uri?.startsWith('file://')) {
        const filePath = decodeURIComponent(resource.uri.slice('file://'.length));
        ensureExistingInside(ctx.workDir, filePath);
        const data = fs.readFileSync(filePath);
        total += data.length;
        if (total > ctx.limits.maxOutputBytes) throw new ToolError(TOOL_ERR.OUTPUT_TOO_LARGE, 'MCP outputs exceed size cap');
        outputs.push(writeStagedOutput(ctx.outputDir, filePath.split('/').pop() ?? 'resource.bin', data));
      } else {
        throw new ToolError(TOOL_ERR.OUTPUT_INVALID, 'MCP resource without blob or sandbox file URI rejected');
      }
    }
  }
  return { outputs, log: capText(redactLog(logs.join('\n') || 'MCP call completed'), ctx.limits.maxLogBytes), suggestedCommands: suggested };
}

export function createMcpTransport(): ToolTransport {
  return {
    kind: 'mcp',
    async probe(def: ToolDefinition): Promise<ProbeResult> {
      if (def.mcpRecordedResponses) {
        const list = def.mcpRecordedResponses['tools/list'] as { tools?: { name: string }[] } | undefined;
        return {
          status: 'available',
          detail: 'recorded MCP responses configured (evidence class: recorded)',
          capabilities: (list?.tools ?? []).map((t) => t.name),
        };
      }
      if (!def.mcpCommand) return { status: 'unavailable', detail: 'no MCP command configured', capabilities: [] };
      const exe = resolveExecutable(def.mcpCommand);
      if (!exe) return { status: 'unavailable', detail: `MCP command not found: ${def.mcpCommand}`, capabilities: [] };
      const client = new McpStdioClient(exe, def.mcpArgs ?? [], process.cwd(), buildToolEnv(def.envAllowlist));
      try {
        const init = await initializeClient(client, 5000);
        const list = await client.call('tools/list', {}, 5000);
        const tools = (list['tools'] ?? []) as { name: string }[];
        const serverInfo = init['serverInfo'] as { name?: string; version?: string } | undefined;
        return {
          status: 'available',
          ...(serverInfo?.version ? { version: serverInfo.version } : {}),
          detail: `MCP server ${serverInfo?.name ?? 'unknown'} responded with ${tools.length} tools`,
          capabilities: tools.map((t) => t.name),
          executablePath: exe,
        };
      } catch (err) {
        return { status: 'degraded', detail: `MCP probe failed: ${(err as Error).message}`, capabilities: [], executablePath: exe };
      } finally {
        client.close();
      }
    },
    async execute(ctx: TransportContext): Promise<TransportResult> {
      const def = ctx.definition;
      if (!ctx.operation.mcpTool) throw new ToolError(TOOL_ERR.OPERATION_UNSUPPORTED, `operation ${ctx.operation.id} has no MCP tool name`);
      const inputs = ctx.inputFiles.map((f) => {
        const bytes = fs.readFileSync(f.path);
        return { name: f.name, role: f.role, sha256: sha256Hex(bytes), contentBase64: Buffer.from(bytes).toString('base64') };
      });
      const args = { taskId: ctx.task.taskId, operationId: ctx.operation.id, params: ctx.task.params, inputs };
      if (def.mcpRecordedResponses) {
        const recorded = def.mcpRecordedResponses[`tools/call:${ctx.operation.mcpTool}`] as Record<string, unknown> | undefined;
        if (!recorded) throw new ToolError(TOOL_ERR.OPERATION_UNSUPPORTED, `no recorded MCP response for ${ctx.operation.mcpTool}`);
        if (recorded['isError']) throw new ToolError(TOOL_ERR.TOOL_FAILED, 'recorded MCP result is an error');
        const { outputs, log, suggestedCommands } = extractOutputs(recorded, ctx);
        return { outputs, log: `[recorded] ${log}`, suggestedCommands };
      }
      if (!def.mcpCommand) throw new ToolError(TOOL_ERR.TOOL_UNAVAILABLE, 'no MCP command configured');
      const exe = resolveExecutable(def.mcpCommand);
      if (!exe) throw new ToolError(TOOL_ERR.TOOL_UNAVAILABLE, `MCP command not found: ${def.mcpCommand}`);
      const tmpDir = resolveInside(ctx.workDir, 'tmp');
      fs.mkdirSync(tmpDir, { recursive: true });
      const client = new McpStdioClient(exe, def.mcpArgs ?? [], ctx.workDir, buildToolEnv(def.envAllowlist, { TMPDIR: tmpDir }));
      try {
        const timeoutMs = Number(ctx.task.params['timeoutMs'] ?? ctx.limits.timeoutMs);
        const onAbort = () => client.close();
        ctx.signal.addEventListener('abort', onAbort, { once: true });
        try {
          await initializeClient(client, Math.min(timeoutMs, 10000));
          const result = await client.call('tools/call', { name: ctx.operation.mcpTool, arguments: args }, timeoutMs);
          if (ctx.signal.aborted) throw new ToolError(TOOL_ERR.CANCELLED, 'tool task cancelled');
          if (result['isError']) throw new ToolError(TOOL_ERR.TOOL_FAILED, 'MCP tool reported an error');
          const { outputs, log, suggestedCommands } = extractOutputs(result, ctx);
          return { outputs, log, suggestedCommands };
        } finally {
          ctx.signal.removeEventListener('abort', onAbort);
        }
      } finally {
        client.close();
      }
    },
  };
}
