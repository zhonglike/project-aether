// M38 External Tool Integration — core types.
//
// Core proposition (review #14): external tool integration is not handing an
// external program the project master key. Tools may propose assets and run
// tasks; authoritative writes, permission decisions, and asset publication
// stay inside Aether governance (M0 single writer, M2/M16/M36 chain).

export type ToolStatus = 'available' | 'degraded' | 'unavailable' | 'incompatible';
export type TransportKind = 'cli' | 'http' | 'file' | 'mcp';
/** Honest capability labelling for catalogued tools. */
export type SupportLevel = 'verified' | 'partial' | 'file-exchange' | 'launch-only' | 'unsupported';
/** Evidence categories required by review #14. */
export type EvidenceClass = 'local-real' | 'remote-real' | 'recorded' | 'mock';

export interface ToolOperation {
  id: string;
  description: string;
  inputKinds: string[];
  outputKinds: string[];
  /** CLI argv template; placeholders are substituted as single argv entries. */
  argsTemplate?: string[];
  defaultOutputName?: string;
  /** HTTP path appended to the tool endpoint. */
  endpointPath?: string;
  /** MCP tool name for tools/call. */
  mcpTool?: string;
}

export interface ToolDefinition {
  id: string;
  displayName: string;
  vendor?: string;
  transport: TransportKind;
  supportLevel: SupportLevel;
  executable?: string;
  versionArgs?: string[];
  versionPattern?: string;
  minVersion?: string;
  maxVersion?: string;
  endpoint?: string;
  allowRemote?: boolean;
  dataSharingApproved?: boolean;
  dropDir?: string;
  mcpCommand?: string;
  mcpArgs?: string[];
  /** Recorded MCP responses keyed by method ('tools/list', 'tools/call:<name>'). */
  mcpRecordedResponses?: Record<string, unknown>;
  operations: ToolOperation[];
  envAllowlist?: string[];
  /** License the tool claims for its outputs; recorded as a declaration, never auto-verified. */
  declaredLicenseId?: string;
  notes?: string;
}

export interface ToolRecord {
  definition: ToolDefinition;
  status: ToolStatus;
  version?: string;
  capabilities: string[];
  lastProbeAt?: string;
  probeDetail?: string;
  enabled: boolean;
  registeredAt: string;
  source: 'catalog' | 'discovered' | 'manual';
  executablePath?: string;
}

export interface ToolTaskInput {
  assetId?: string;
  role: string;
  name: string;
}

export interface ToolOutputRef {
  assetId: string;
  contentHash: string;
  menu: string;
  name: string;
}

export interface StagedOutput {
  name: string;
  path: string;
  byteLength: number;
  sha256: string;
}

export type ToolTaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface SuggestedCommand {
  text: string;
  approved: boolean;
  approvedBy?: string;
}

export interface ToolTask {
  taskId: string;
  idempotencyKey: string;
  requestHash: string;
  toolId: string;
  operationId: string;
  params: Record<string, string | number | boolean>;
  inputs: ToolTaskInput[];
  status: ToolTaskStatus;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  nextAttemptAt?: string;
  errorCode?: string;
  error?: string;
  outputs: ToolOutputRef[];
  stagedOutputs: StagedOutput[];
  suggestedCommands: SuggestedCommand[];
  callbackIds: string[];
  evidenceClass: EvidenceClass;
  log?: string;
}

export interface TransportResult {
  outputs: StagedOutput[];
  log: string;
  suggestedCommands?: string[];
  toolVersion?: string;
  /** Scripts verified+executed by this transport run (review #15 logging). */
  scriptExecutions?: { scriptId: string; version: number; sha256: string }[];
}

export interface SecurityLimits {
  timeoutMs: number;
  maxOutputBytes: number;
  maxOutputFiles: number;
  maxLogBytes: number;
  retryDelayMs: number;
}

export interface TransportContext {
  task: ToolTask;
  definition: ToolDefinition;
  operation: ToolOperation;
  workDir: string;
  outputDir: string;
  requestHash: string;
  inputFiles: { name: string; path: string; assetId?: string; role: string }[];
  signal: AbortSignal;
  limits: SecurityLimits;
}

export interface ProbeResult {
  status: ToolStatus;
  version?: string;
  detail: string;
  capabilities: string[];
  executablePath?: string;
}

export interface ToolTransport {
  kind: TransportKind;
  probe(def: ToolDefinition): Promise<ProbeResult>;
  execute(ctx: TransportContext): Promise<TransportResult>;
}

export const TOOL_ERR = {
  VALIDATION: 'VALIDATION',
  TOOL_NOT_FOUND: 'TOOL_NOT_FOUND',
  TOOL_DISABLED: 'TOOL_DISABLED',
  TOOL_UNAVAILABLE: 'TOOL_UNAVAILABLE',
  TOOL_INCOMPATIBLE: 'TOOL_INCOMPATIBLE',
  OPERATION_UNSUPPORTED: 'OPERATION_UNSUPPORTED',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  TIMEOUT: 'TIMEOUT',
  CANCELLED: 'CANCELLED',
  TOOL_FAILED: 'TOOL_FAILED',
  OUTPUT_TOO_LARGE: 'OUTPUT_TOO_LARGE',
  OUTPUT_INVALID: 'OUTPUT_INVALID',
  PATH_TRAVERSAL: 'PATH_TRAVERSAL',
  SYMLINK_REJECTED: 'SYMLINK_REJECTED',
  RECEIPT_MISMATCH: 'RECEIPT_MISMATCH',
  ENDPOINT_REJECTED: 'ENDPOINT_REJECTED',
  REDIRECT_REJECTED: 'REDIRECT_REJECTED',
  INPUT_MISSING: 'INPUT_MISSING',
  INTEGRITY_ERROR: 'INTEGRITY_ERROR',
  PERMISSION_REQUIRED: 'PERMISSION_REQUIRED',
  RECOVERED_EXHAUSTED: 'RECOVERED_EXHAUSTED',
  SCRIPT_UNREGISTERED: 'SCRIPT_UNREGISTERED',
  SCRIPT_CHANGED: 'SCRIPT_CHANGED',
  SCRIPT_UNAUTHORIZED: 'SCRIPT_UNAUTHORIZED',
} as const;

export class ToolError extends Error {
  constructor(
    public code: string,
    message: string,
    public retryable = false,
  ) {
    super(message);
    this.name = 'ToolError';
  }
}

export function evidenceClassFor(def: ToolDefinition): EvidenceClass {
  if (def.transport === 'mcp' && def.mcpRecordedResponses) return 'recorded';
  if (def.transport === 'http' && def.endpoint) {
    try {
      const host = new URL(def.endpoint).hostname;
      if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return 'remote-real';
    } catch { /* fall through */ }
  }
  return 'local-real';
}
