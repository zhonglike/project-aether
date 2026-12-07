// Backend project-service HTTP client. The MCP server is a client of
// the same controlled project service the editor uses; it never touches
// scene files or the project database directly (AI-01, AI-05).
//
// Timeout semantics: a timed-out write returns TIMEOUT_UNKNOWN with the
// commandId — the caller resolves it via command status (executor
// idempotency), never by guessing (AI-13, AI-14).
import { McpError } from './errors.js';
import type { McpServerConfig } from './config.js';

export interface BackendResponse {
  status: number;
  body: unknown;
}

export class BackendClient {
  constructor(private readonly config: McpServerConfig) {}

  async call(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<BackendResponse> {
    const url = `${this.config.backendUrl}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? this.config.requestTimeoutMs);
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-aether-token': this.config.actorToken,
          'x-aether-actor': this.config.agentId,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        throw new McpError('TIMEOUT_UNKNOWN', `backend call ${method} ${path} timed out; execution state unknown`);
      }
      throw new McpError('BACKEND_UNAVAILABLE', `backend unreachable at ${this.config.backendUrl}: ${(e as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let parsed: unknown = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    if (res.status === 401 || res.status === 403) {
      throw new McpError('PERMISSION_DENIED', `backend rejected agent credentials (${res.status}): ${detailOf(parsed)}`);
    }
    if (res.status === 404) {
      throw new McpError('NOT_FOUND', detailOf(parsed) || `not found: ${path}`);
    }
    if (res.status === 503) {
      throw new McpError('HOST_UNAVAILABLE', detailOf(parsed) || 'core host unavailable');
    }
    if (res.status === 502) {
      throw new McpError('HOST_UNAVAILABLE', `core host IPC failed: ${detailOf(parsed)}`);
    }
    if (!res.ok) {
      throw new McpError('EXECUTION_REJECTED', `backend ${method} ${path} -> ${res.status}: ${detailOf(parsed)}`, { httpStatus: res.status });
    }
    return { status: res.status, body: parsed };
  }

  async get(path: string): Promise<unknown> {
    return (await this.call('GET', path)).body;
  }

  async post(path: string, body: unknown, timeoutMs?: number): Promise<unknown> {
    return (await this.call('POST', path, body, timeoutMs)).body;
  }
}

function detailOf(body: unknown): string {
  if (body && typeof body === 'object' && 'detail' in body) {
    const d = (body as Record<string, unknown>)['detail'];
    return typeof d === 'string' ? d : JSON.stringify(d);
  }
  return typeof body === 'string' ? body : JSON.stringify(body ?? '');
}
