// Stable MCP-layer error codes (G14). Tool handlers return these in
// structured error results; nothing is silently swallowed (AI-14).

export type McpErrorCode =
  | 'PERMISSION_DENIED'
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'BACKEND_UNAVAILABLE'
  | 'HOST_UNAVAILABLE'
  | 'EXECUTION_REJECTED'
  | 'TIMEOUT_UNKNOWN'
  | 'UNSUPPORTED'
  | 'INTERNAL';

export class McpError extends Error {
  readonly code: McpErrorCode;
  readonly details?: Record<string, unknown> | undefined;
  constructor(code: McpErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export function isMcpError(e: unknown): e is McpError {
  return e instanceof McpError;
}
