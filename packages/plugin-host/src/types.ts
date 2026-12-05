// M27 plugin host service interfaces. The host depends on narrow,
// structural service contracts — never on SceneStore/WAL internals — so
// the capability gate is the only path from a plugin to authoritative
// state (architecture assertion tests enforce the import boundary).
import type {
  CommandEnvelope, SceneData, SubmitResult, TransactionEnvelope,
} from '@aether/engine-core';
import type { ImportOutcome, LibraryEntry } from '@aether/asset-library';
import type { LicenseRecord } from '@aether/engine-core';

/** M0 authority surface the gate may use. Implemented by CommandExecutor. */
export interface SceneAuthority {
  submit(cmd: CommandEnvelope): Promise<SubmitResult>;
  submitTransaction(tx: TransactionEnvelope): Promise<SubmitResult>;
  undo(actor: string, opts?: { targetCommandId?: string; force?: boolean; confirm?: boolean }): Promise<SubmitResult>;
  redo(actor: string): Promise<SubmitResult>;
  getState(): SceneData;
  getStateHash(): string;
  readonly currentRevision: number;
  grantPermission(actor: string, capability: string): Promise<{ epoch: number }>;
  revokePermission(actor: string, capability: string): Promise<{ epoch: number }>;
  permissions: { has(actor: string, capability: string): boolean; readonly epoch: number };
}

/** M16 library surface the gate may use. Implemented by LibraryStore. */
export interface AssetLibraryService {
  importAsset(bytes: Uint8Array, name: string, opts: {
    license: LicenseRecord;
    sourceKind?: 'external-tool';
    sourceDetail?: string;
    tags?: string[];
    category?: string;
    extraMetadata?: Record<string, unknown>;
  }): ImportOutcome;
  list(query?: Record<string, unknown>): (LibraryEntry & { menu: string })[];
  menuOf(entry: LibraryEntry): string;
}

export interface PluginHostServices {
  authority: SceneAuthority;
  library?: AssetLibraryService;
  /** Called after a plugin command/transaction commits (checkpoint cadence in Core Host). */
  onCommitted?: (result: SubmitResult) => void;
  /** Audit sink mirrored into Core Host audit tail. */
  onAudit?: (event: Record<string, unknown>) => void;
}

export type PluginLifecycleState =
  | 'installed'   // on disk, no process
  | 'loading'     // process spawning / handshake
  | 'loaded'      // process ready, not activated
  | 'active'      // activated; gate accepts requests
  | 'inactive'    // deactivated (process may still be loaded)
  | 'error'       // crashed / timed out / failed activation
  | 'blocked';    // dependency or compatibility problem prevents activation

export interface PluginStatus {
  id: string;
  name: string;
  version: string;
  state: PluginLifecycleState;
  declaredPermissions: string[];
  grantedPermissions: string[];
  compatibility: { status: string; reasons: string[]; disabledFeatures: string[] };
  blockedReason?: string;
  error?: { code: string; message: string };
  license: string;
  dependencies: Record<string, string>;
  commands: { name: string; title: string }[];
  panels: { id: string; title: string }[];
  scriptNodeTypes: string[];
  crashCount: number;
  installedAt: string;
  updatedAt: string;
}

export interface PluginBundle {
  manifest: unknown;
  /** path -> base64 content. Must include manifest.entry. */
  files: Record<string, string>;
}

export interface AuditEntry {
  seq: number;
  ts: string;
  pluginId: string;
  event: string;
  detail: Record<string, unknown>;
  prevHash: string;
  hash: string;
}
