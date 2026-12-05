// M27 typed plugin API surface. This is the ONLY surface a plugin can see:
// every method is a request to the host capability gate, which checks
// declared+granted permission, binds identity server-side, rate-limits,
// and forwards to authorized services (M0 / M16 / M13 / M15). Plugins get
// no SceneStore, no WAL, no filesystem, no network, no Host internals.

export const SDK_VERSION = '1.0.0';
export const PLUGIN_PROTOCOL_VERSION = 1;

/** Immutable scene snapshot handed to plugins (deep-copied, host-owned). */
export interface SceneSnapshotView {
  sceneId: string;
  name: string;
  revision: number;
  stateHash: string;
  entities: {
    id: string;
    name: string;
    parentId?: string;
    components: Record<string, Record<string, unknown>>;
  }[];
  settings: Record<string, unknown>;
}

export interface PluginCommandRequest {
  /** Idempotency key. Host generates one when omitted; replays converge. */
  commandId?: string;
  type: string;
  params: Record<string, unknown>;
  /** Defaults to the snapshot revision the plugin last read; host rebases/conflicts per M0 rules. */
  baseRevision?: number;
}

export interface PluginCommandResult {
  status: 'committed' | 'rejected';
  revision?: number;
  code?: string;
  message?: string;
  commandId: string;
  rebased?: boolean;
}

export interface PluginTransactionRequest {
  transactionId?: string;
  baseRevision?: number;
  commands: { commandId?: string; type: string; params: Record<string, unknown> }[];
}

export interface PluginAssetImportRequest {
  name: string;
  /** Base64 payload. Size-capped by the gate. */
  base64: string;
  /** License the plugin DECLARES for this asset. The host judges it through M16; a declaration is never a verdict. */
  license: Record<string, unknown>;
  tags?: string[];
  category?: string;
}

export interface PluginAssetImportResult {
  ok: boolean;
  assetId?: string;
  menu?: string;
  duplicate?: boolean;
  error?: string;
  validationErrors?: string[];
  qualityErrors?: string[];
}

export interface PluginAssetInfo {
  assetId: string;
  name: string;
  format: string;
  kind: string;
  menu: string;
  sourceDetail: string;
}

export interface PluginDiagnosticIssue {
  id: string;
  type: string;
  severity: string;
  objectId: string;
  message: string;
}

export interface PluginDiagnosticsResult {
  sceneRevision: number;
  reportHash: string;
  issues: PluginDiagnosticIssue[];
  /** M13 precision boundary notice, always present (unit-box approximation). */
  precisionNotice: string;
}

export interface PluginPreviewResult {
  ok: boolean;
  ticksRun: number;
  summary: string;
  errors: string[];
}

/** Script node definition a plugin may register (structurally an M14 NodeDef). */
export interface PluginScriptNodeDef {
  /** Must be `plugin.<pluginId>.<name>`; the host enforces the namespace. */
  type: string;
  category: string;
  title: string;
  kind: 'pure' | 'effect' | 'flow';
  inputs: { name: string; type: string; required?: boolean; default?: unknown }[];
  outputs: { name: string; type: string; default?: unknown }[];
  params: { name: string; type: string; options?: string[]; default?: unknown; required?: boolean }[];
  /** Effect nodes MUST declare a capability badge; graphs must list it in graph.permissions. */
  capability?: string;
  persistence?: 'transient' | 'persistent';
  external?: boolean;
  description?: string;
}

export interface PluginNodeEvaluationRequest {
  graphId: string;
  nodeId: string;
  type: string;
  kind: 'pure' | 'effect' | 'flow';
  inputs: Record<string, unknown>;
  params: Record<string, unknown>;
  eventId: string;
}

export interface PluginNodeIntent {
  capability: string;
  type: string;
  params: Record<string, unknown>;
}

export interface PluginNodeEvaluationResult {
  outputs: Record<string, unknown>;
  /** Effect intents, validated by the M14 adapter (capability + idempotency) before any sink executes. */
  intents?: PluginNodeIntent[];
}

export interface PluginPanelDescriptor {
  id: string;
  title: string;
  /** Declarative body: text blocks and command buttons only. No code, no HTML. */
  blocks: (
    | { kind: 'text'; text: string }
    | { kind: 'command'; command: string; label: string }
  )[];
}

export interface PluginCommandDef {
  name: string;
  title: string;
  description?: string;
}

/** The API object injected into a plugin's activate() by the sandbox bootstrap. */
export interface PluginApi {
  readonly pluginId: string;
  readonly sdkVersion: string;
  scene: {
    getSnapshot(): Promise<SceneSnapshotView>;
    submitCommand(req: PluginCommandRequest): Promise<PluginCommandResult>;
    submitTransaction(req: PluginTransactionRequest): Promise<PluginCommandResult>;
    undoOwn(): Promise<PluginCommandResult>;
    redoOwn(): Promise<PluginCommandResult>;
  };
  assets: {
    list(): Promise<PluginAssetInfo[]>;
    import(req: PluginAssetImportRequest): Promise<PluginAssetImportResult>;
  };
  diagnostics: {
    get(): Promise<PluginDiagnosticsResult>;
  };
  storage: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<void>;
    keys(): Promise<string[]>;
  };
  script: {
    registerNode(def: PluginScriptNodeDef): Promise<void>;
  };
  preview: {
    run(opts?: { ticks?: number }): Promise<PluginPreviewResult>;
  };
  log(level: 'info' | 'warn' | 'error', message: string): void;
}

/** What a plugin module exports (default export of the entry module). */
export interface PluginModule {
  activate(api: PluginApi): void | Promise<void>;
  deactivate?(): void | Promise<void>;
  /** Tool commands invocable from the editor / host API. */
  commands?: Record<string, (args: Record<string, unknown>) => unknown | Promise<unknown>>;
  /** Script node evaluators keyed by node type. */
  nodes?: Record<string, (req: PluginNodeEvaluationRequest) => PluginNodeEvaluationResult | Promise<PluginNodeEvaluationResult>>;
}

// --- Wire protocol (host <-> sandbox process, JSON lines over stdio) -------

export type PluginWireMessage =
  | { kind: 'request'; id: number; method: string; params: Record<string, unknown> }
  | { kind: 'response'; id: number; ok: boolean; result?: unknown; error?: { code: string; message: string } }
  | { kind: 'invoke'; id: number; name: string; args: Record<string, unknown> }
  | { kind: 'nodeEval'; id: number; request: PluginNodeEvaluationRequest }
  | { kind: 'invokeResult'; id: number; ok: boolean; result?: unknown; error?: { code: string; message: string } }
  | { kind: 'lifecycle'; event: 'activate' | 'deactivate' | 'shutdown' }
  | { kind: 'lifecycleAck'; event: string; ok: boolean; error?: { code: string; message: string } }
  | { kind: 'ready'; pluginId: string; protocolVersion: number }
  | { kind: 'log'; level: string; message: string };

/** Host-side method table: wire method -> required permission (null = no permission needed). */
export const PLUGIN_API_METHODS: Record<string, { permission: string | null; description: string }> = {
  'scene.getSnapshot': { permission: 'scene.read', description: 'Read an immutable scene snapshot' },
  'scene.submitCommand': { permission: 'scene.command', description: 'Submit one M0 command as the plugin actor' },
  'scene.submitTransaction': { permission: 'scene.transaction', description: 'Submit an atomic M0 transaction as the plugin actor' },
  'scene.undoOwn': { permission: 'scene.undo-own', description: 'Undo this plugin actor\'s latest edit' },
  'scene.redoOwn': { permission: 'scene.undo-own', description: 'Redo this plugin actor\'s undone edit' },
  'assets.list': { permission: 'assets.read', description: 'List asset library metadata' },
  'assets.import': { permission: 'assets.import', description: 'Import an asset through M16 (+M36 for models)' },
  'diagnostics.get': { permission: 'diagnostics.read', description: 'Read the M13 diagnostic report' },
  'storage.get': { permission: 'storage', description: 'Read a plugin-scoped storage value' },
  'storage.set': { permission: 'storage', description: 'Write a plugin-scoped storage value' },
  'storage.delete': { permission: 'storage', description: 'Delete a plugin-scoped storage value' },
  'storage.keys': { permission: 'storage', description: 'List plugin-scoped storage keys' },
  'script.registerNode': { permission: 'script.nodes', description: 'Register a script node definition' },
  'preview.run': { permission: 'preview.run', description: 'Run an M15-isolated preview session' },
};
