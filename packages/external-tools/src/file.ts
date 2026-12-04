// M38 file-delivery transport: drop directory + receipt validation.
//
// Follows the M4 Agent-channel pattern: a request manifest lands in the drop
// directory, an external worker (human, script, or DCC tool) fulfils it, and
// a receipt is validated by taskId + request hash + output hashes before any
// byte enters staging. Stale or mismatched receipts are rejected.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ensureExistingInside, resolveInside, sha256Hex, writeJsonAtomic, writeStagedOutput } from './security.js';
import {
  TOOL_ERR, ToolError, type ProbeResult, type StagedOutput, type ToolDefinition,
  type ToolTransport, type TransportContext, type TransportResult,
} from './types.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface FileReceipt {
  taskId: string;
  requestHash: string;
  toolId: string;
  status: 'succeeded' | 'failed';
  outputs?: { name: string; sha256: string; byteLength: number }[];
  error?: string;
  toolVersion?: string;
  suggestedCommands?: string[];
}

export function createFileTransport(opts: { pollMs?: number } = {}): ToolTransport {
  const pollMs = opts.pollMs ?? 100;
  return {
    kind: 'file',
    async probe(def: ToolDefinition): Promise<ProbeResult> {
      if (!def.dropDir) return { status: 'unavailable', detail: 'no drop directory configured', capabilities: [] };
      try {
        fs.mkdirSync(def.dropDir, { recursive: true });
        fs.accessSync(def.dropDir, fs.constants.W_OK);
        return { status: 'available', detail: `drop directory ready: ${def.dropDir}`, capabilities: def.operations.map((o) => o.id) };
      } catch (err) {
        return { status: 'degraded', detail: `drop directory not writable: ${(err as Error).message}`, capabilities: [] };
      }
    },
    async execute(ctx: TransportContext): Promise<TransportResult> {
      const def = ctx.definition;
      if (!def.dropDir) throw new ToolError(TOOL_ERR.TOOL_UNAVAILABLE, 'tool has no drop directory configured');
      const taskDir = resolveInside(def.dropDir, ctx.task.taskId);
      const inputDir = resolveInside(taskDir, 'input');
      const outputDir = resolveInside(taskDir, 'output');
      fs.mkdirSync(inputDir, { recursive: true });
      fs.mkdirSync(outputDir, { recursive: true });
      const inputManifest = ctx.inputFiles.map((f) => {
        const bytes = fs.readFileSync(f.path);
        const target = resolveInside(inputDir, f.name);
        fs.writeFileSync(target, bytes);
        return { name: f.name, role: f.role, sha256: sha256Hex(bytes), byteLength: bytes.length };
      });
      writeJsonAtomic(path.join(taskDir, 'request.json'), {
        taskId: ctx.task.taskId,
        idempotencyKey: ctx.task.idempotencyKey,
        requestHash: ctx.requestHash,
        toolId: def.id,
        operationId: ctx.operation.id,
        params: ctx.task.params,
        inputs: inputManifest,
        createdAt: new Date().toISOString(),
      });
      const timeoutMs = Number(ctx.task.params['timeoutMs'] ?? ctx.limits.timeoutMs);
      const deadline = Date.now() + timeoutMs;
      const receiptPath = path.join(taskDir, 'receipt.json');
      for (;;) {
        if (ctx.signal.aborted) throw new ToolError(TOOL_ERR.CANCELLED, 'tool task cancelled');
        if (fs.existsSync(receiptPath)) {
          let receipt: FileReceipt;
          try { receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as FileReceipt; }
          catch { throw new ToolError(TOOL_ERR.RECEIPT_MISMATCH, 'receipt is not valid JSON'); }
          if (receipt.taskId !== ctx.task.taskId || receipt.requestHash !== ctx.requestHash || receipt.toolId !== def.id) {
            throw new ToolError(TOOL_ERR.RECEIPT_MISMATCH, 'receipt taskId/requestHash/toolId mismatch');
          }
          if (receipt.status === 'failed') {
            throw new ToolError(TOOL_ERR.TOOL_FAILED, `file tool reported failure: ${receipt.error ?? 'unknown'}`);
          }
          const outputs: StagedOutput[] = [];
          let total = 0;
          for (const out of receipt.outputs ?? []) {
            const source = resolveInside(outputDir, out.name);
            ensureExistingInside(outputDir, source);
            const bytes = fs.readFileSync(source);
            total += bytes.length;
            if (total > ctx.limits.maxOutputBytes) throw new ToolError(TOOL_ERR.OUTPUT_TOO_LARGE, 'file tool outputs exceed size cap');
            if (bytes.length !== out.byteLength || sha256Hex(bytes) !== out.sha256) {
              throw new ToolError(TOOL_ERR.RECEIPT_MISMATCH, `receipt hash mismatch for ${out.name}`);
            }
            outputs.push(writeStagedOutput(ctx.outputDir, out.name, bytes));
          }
          return {
            outputs,
            log: `file delivery fulfilled via ${taskDir}`,
            suggestedCommands: receipt.suggestedCommands ?? [],
            ...(receipt.toolVersion ? { toolVersion: receipt.toolVersion } : {}),
          };
        }
        if (Date.now() > deadline) throw new ToolError(TOOL_ERR.TIMEOUT, `file tool did not deliver a receipt within ${timeoutMs}ms`, true);
        await sleep(pollMs);
      }
    },
  };
}
