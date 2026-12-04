// M38 HTTP transport: localhost by default, explicit approval for remote.
//
// Security boundary: non-local endpoints require allowRemote +
// dataSharingApproved + HTTPS; redirects are manual and same-origin only;
// responses are size-capped; retries carry the task idempotency key; output
// names/hashes are validated before anything lands in staging.
import * as fs from 'node:fs';
import { capText, redactLog, sha256Hex, writeStagedOutput } from './security.js';
import {
  TOOL_ERR, ToolError, type ProbeResult, type StagedOutput, type ToolDefinition,
  type ToolTransport, type TransportContext, type TransportResult,
} from './types.js';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const MAX_INPUT_BYTES = 32 * 1024 * 1024;

export function validateEndpoint(def: ToolDefinition): URL {
  if (!def.endpoint) throw new ToolError(TOOL_ERR.ENDPOINT_REJECTED, 'tool has no endpoint configured');
  let url: URL;
  try { url = new URL(def.endpoint); } catch { throw new ToolError(TOOL_ERR.ENDPOINT_REJECTED, `invalid endpoint: ${def.endpoint}`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ToolError(TOOL_ERR.ENDPOINT_REJECTED, `endpoint protocol not allowed: ${url.protocol}`);
  }
  if (url.username || url.password) throw new ToolError(TOOL_ERR.ENDPOINT_REJECTED, 'endpoint must not embed credentials');
  const local = LOCAL_HOSTS.has(url.hostname);
  if (!local) {
    if (!def.allowRemote || !def.dataSharingApproved) {
      throw new ToolError(TOOL_ERR.ENDPOINT_REJECTED, `remote endpoint ${url.hostname} requires explicit allowRemote + dataSharingApproved`);
    }
    if (url.protocol !== 'https:') throw new ToolError(TOOL_ERR.ENDPOINT_REJECTED, 'remote endpoints must use HTTPS');
  }
  return url;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  const onAbort = () => controller.abort(new Error('cancelled'));
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal, redirect: 'manual' });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ToolError(TOOL_ERR.OUTPUT_TOO_LARGE, `HTTP response exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createHttpTransport(): ToolTransport {
  return {
    kind: 'http',
    async probe(def: ToolDefinition): Promise<ProbeResult> {
      let base: URL;
      try { base = validateEndpoint(def); } catch (err) {
        return { status: 'incompatible', detail: (err as Error).message, capabilities: [] };
      }
      try {
        const res = await fetchWithTimeout(new URL('/health', base).toString(), { method: 'GET' }, 3000);
        const version = res.headers.get('x-tool-version') ?? undefined;
        await res.body?.cancel().catch(() => undefined);
        if (res.status >= 200 && res.status < 300) {
          return { status: 'available', ...(version ? { version } : {}), detail: `health check ${res.status}`, capabilities: def.operations.map((o) => o.id) };
        }
        if (res.status === 404) {
          return { status: 'degraded', detail: 'endpoint responds but has no /health route', capabilities: def.operations.map((o) => o.id) };
        }
        return { status: 'degraded', detail: `health check ${res.status}`, capabilities: def.operations.map((o) => o.id) };
      } catch (err) {
        return { status: 'unavailable', detail: `endpoint unreachable: ${(err as Error).message}`, capabilities: [] };
      }
    },
    async execute(ctx: TransportContext): Promise<TransportResult> {
      const base = validateEndpoint(ctx.definition);
      if (!ctx.operation.endpointPath) {
        throw new ToolError(TOOL_ERR.OPERATION_UNSUPPORTED, `operation ${ctx.operation.id} has no HTTP endpoint path`);
      }
      const url = new URL(ctx.operation.endpointPath, base).toString();
      const inputs = ctx.inputFiles.map((f) => {
        const bytes = fs.readFileSync(f.path);
        if (bytes.length > MAX_INPUT_BYTES) throw new ToolError(TOOL_ERR.OUTPUT_TOO_LARGE, `input ${f.name} exceeds HTTP input cap`);
        return { name: f.name, role: f.role, sha256: sha256Hex(bytes), contentBase64: Buffer.from(bytes).toString('base64') };
      });
      const body = JSON.stringify({
        taskId: ctx.task.taskId,
        idempotencyKey: ctx.task.idempotencyKey,
        requestHash: ctx.requestHash,
        operationId: ctx.operation.id,
        params: ctx.task.params,
        inputs,
      });
      const timeoutMs = Number(ctx.task.params['timeoutMs'] ?? ctx.limits.timeoutMs);
      const maxAttempts = 3;
      let lastError: Error | undefined;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (ctx.signal.aborted) throw new ToolError(TOOL_ERR.CANCELLED, 'tool task cancelled');
        try {
          let res = await fetchWithTimeout(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'idempotency-key': ctx.task.idempotencyKey },
            body,
          }, timeoutMs, ctx.signal);
          let redirects = 0;
          while (res.status >= 300 && res.status < 400) {
            const location = res.headers.get('location');
            await res.body?.cancel().catch(() => undefined);
            if (!location || redirects >= 2) throw new ToolError(TOOL_ERR.REDIRECT_REJECTED, 'redirect without location or too many redirects');
            const next = new URL(location, url);
            if (next.origin !== base.origin) throw new ToolError(TOOL_ERR.REDIRECT_REJECTED, `cross-origin redirect rejected: ${next.origin}`);
            redirects++;
            res = await fetchWithTimeout(next.toString(), {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'idempotency-key': ctx.task.idempotencyKey },
              body,
            }, timeoutMs, ctx.signal);
          }
          if (res.status === 502 || res.status === 503 || res.status === 504) {
            await res.body?.cancel().catch(() => undefined);
            throw new ToolError(TOOL_ERR.TOOL_FAILED, `transient HTTP ${res.status}`, true);
          }
          const bytes = await readCapped(res, ctx.limits.maxOutputBytes);
          const text = new TextDecoder().decode(bytes);
          if (res.status < 200 || res.status >= 300) {
            throw new ToolError(TOOL_ERR.TOOL_FAILED, `HTTP ${res.status}: ${capText(redactLog(text), 1024)}`);
          }
          let parsed: { outputs?: { name: string; contentBase64: string; sha256?: string }[]; log?: string; suggestedCommands?: string[]; toolVersion?: string };
          try { parsed = JSON.parse(text); } catch { throw new ToolError(TOOL_ERR.OUTPUT_INVALID, 'HTTP tool response is not JSON'); }
          const outputs: StagedOutput[] = [];
          let total = 0;
          for (const out of parsed.outputs ?? []) {
            const data = Buffer.from(out.contentBase64, 'base64');
            total += data.length;
            if (total > ctx.limits.maxOutputBytes) throw new ToolError(TOOL_ERR.OUTPUT_TOO_LARGE, 'HTTP tool outputs exceed size cap');
            if (out.sha256 && sha256Hex(data) !== out.sha256) {
              throw new ToolError(TOOL_ERR.OUTPUT_INVALID, `output ${out.name} hash mismatch`);
            }
            outputs.push(writeStagedOutput(ctx.outputDir, out.name, data));
          }
          return {
            outputs,
            log: capText(redactLog(parsed.log ?? `HTTP ${res.status}`), ctx.limits.maxLogBytes),
            suggestedCommands: parsed.suggestedCommands ?? [],
            ...(parsed.toolVersion ? { toolVersion: parsed.toolVersion } : {}),
          };
        } catch (err) {
          if (err instanceof ToolError && (err.code === TOOL_ERR.CANCELLED || err.code === TOOL_ERR.REDIRECT_REJECTED || err.code === TOOL_ERR.OUTPUT_TOO_LARGE || err.code === TOOL_ERR.OUTPUT_INVALID)) throw err;
          if (ctx.signal.aborted) throw new ToolError(TOOL_ERR.CANCELLED, 'tool task cancelled');
          lastError = err as Error;
          const retryable = err instanceof ToolError ? err.retryable : true;
          if (!retryable || attempt === maxAttempts) break;
          await sleep(ctx.limits.retryDelayMs * 2 ** (attempt - 1));
        }
      }
      if (lastError instanceof ToolError) throw lastError;
      throw new ToolError(TOOL_ERR.TOOL_FAILED, `HTTP tool failed: ${lastError?.message ?? 'unknown'}`, true);
    },
  };
}
