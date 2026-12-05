// M27 capability gate: the single funnel for every plugin API request.
//
// Checks, in order: session identity (bound at spawn, never from payload)
// -> plugin active -> method known -> permission declared in manifest ->
// permission granted by user -> rate limit -> parameter validation ->
// authorized service. Denials are audited. Scene mutations go to the M0
// CommandExecutor with actor `plugin:<id>`; M0 then applies its own
// validation, footprint, permission linearization (ADR-013/014) and WAL
// persistence — the gate adds plugin-level governance, never bypasses M0.
import { randomUUID } from 'node:crypto';
import {
  PLUGIN_API_METHODS, PLUGIN_ERR, PluginError, pluginActorId,
  validateScriptNodeDef,
  type PluginPreviewResult, type PluginScriptNodeDef, type SceneSnapshotView,
} from '@aether/plugin-sdk';
import { diagnoseScene, unverifiedRecord, validateLicenseRecord, type LicenseRecord } from '@aether/engine-core';
import { gateModelBytes } from '@aether/modeling';
import type { PluginHostServices } from './types.js';

export interface GateHost {
  isActive(pluginId: string): boolean;
  declaredPermissions(pluginId: string): string[];
  grantedPermissions(pluginId: string): string[];
  audit(pluginId: string, event: string, detail: Record<string, unknown>): void;
  registerScriptNode(pluginId: string, def: PluginScriptNodeDef): void;
  readStorage(pluginId: string): Record<string, unknown>;
  writeStorage(pluginId: string, data: Record<string, unknown>): void;
  runPreview(pluginId: string, ticks: number): Promise<PluginPreviewResult>;
  pluginVersion(pluginId: string): string;
}

const MAX_COMMAND_PARAMS_BYTES = 256 * 1024;
const MAX_TRANSACTION_COMMANDS = 200;
const MAX_ASSET_BYTES = 8 * 1024 * 1024;
const MAX_STORAGE_VALUE_BYTES = 64 * 1024;
const MAX_STORAGE_TOTAL_BYTES = 256 * 1024;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const STORAGE_KEY_RE = /^[A-Za-z0-9._-]{1,128}$/;
const MODEL_EXT_RE = /\.(glb|gltf|obj|stl)$/i;

class TokenBucket {
  private tokens: number;
  private last = Date.now();
  constructor(private capacity: number, private refillPerSec: number) {
    this.tokens = capacity;
  }
  tryTake(): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.refillPerSec);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

function jsonSize(value: unknown): number {
  try { return JSON.stringify(value)?.length ?? 0; } catch { return Number.POSITIVE_INFINITY; }
}

function requireObject(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PluginError(PLUGIN_ERR.REQUEST_INVALID, `${what} must be an object`);
  }
  return value as Record<string, unknown>;
}

export class PluginGate {
  private buckets = new Map<string, TokenBucket>();

  constructor(
    private services: PluginHostServices,
    private host: GateHost,
  ) {}

  private bucket(pluginId: string): TokenBucket {
    let b = this.buckets.get(pluginId);
    if (!b) {
      b = new TokenBucket(40, 20);
      this.buckets.set(pluginId, b);
    }
    return b;
  }

  async handleRequest(pluginId: string, method: string, params: Record<string, unknown>): Promise<unknown> {
    // Identity is the spawn-bound session. A payload claiming another
    // identity is a forgery attempt: reject + audit, never honor it.
    for (const field of ['pluginId', 'actor'] as const) {
      const claimed = params[field];
      if (claimed !== undefined && claimed !== pluginId && claimed !== pluginActorId(pluginId)) {
        this.host.audit(pluginId, 'identity-mismatch', { method, field, claimed: String(claimed).slice(0, 128) });
        throw new PluginError(PLUGIN_ERR.IDENTITY_MISMATCH, `request claims ${field}=${String(claimed)} but session is bound to ${pluginId}`);
      }
    }
    const def = PLUGIN_API_METHODS[method];
    if (!def) {
      this.host.audit(pluginId, 'denied', { method, reason: 'unknown-method' });
      throw new PluginError(PLUGIN_ERR.UNKNOWN_METHOD, `unknown plugin API method: ${method}`);
    }
    if (!this.host.isActive(pluginId)) {
      this.host.audit(pluginId, 'denied', { method, reason: 'not-active' });
      throw new PluginError(PLUGIN_ERR.NOT_ACTIVE, `plugin ${pluginId} is not active`);
    }
    if (def.permission !== null) {
      const declared = this.host.declaredPermissions(pluginId);
      if (!declared.includes(def.permission)) {
        this.host.audit(pluginId, 'denied', { method, permission: def.permission, reason: 'undeclared' });
        throw new PluginError(PLUGIN_ERR.PERMISSION_UNDECLARED, `plugin ${pluginId} did not declare permission ${def.permission} required by ${method}`);
      }
      const granted = this.host.grantedPermissions(pluginId);
      if (!granted.includes(def.permission)) {
        this.host.audit(pluginId, 'denied', { method, permission: def.permission, reason: 'not-granted' });
        throw new PluginError(PLUGIN_ERR.PERMISSION_NOT_GRANTED, `permission ${def.permission} is declared but not granted to plugin ${pluginId}`);
      }
    }
    if (!this.bucket(pluginId).tryTake()) {
      this.host.audit(pluginId, 'denied', { method, reason: 'rate-limited' });
      throw new PluginError(PLUGIN_ERR.RATE_LIMITED, `plugin ${pluginId} exceeds the API rate limit`);
    }
    switch (method) {
      case 'scene.getSnapshot': return this.getSnapshot(pluginId);
      case 'scene.submitCommand': return this.submitCommand(pluginId, params);
      case 'scene.submitTransaction': return this.submitTransaction(pluginId, params);
      case 'scene.undoOwn': return this.undoRedo(pluginId, 'undo');
      case 'scene.redoOwn': return this.undoRedo(pluginId, 'redo');
      case 'assets.list': return this.listAssets(pluginId);
      case 'assets.import': return this.importAsset(pluginId, params);
      case 'diagnostics.get': return this.getDiagnostics(pluginId);
      case 'storage.get': return this.storageGet(pluginId, params);
      case 'storage.set': return this.storageSet(pluginId, params);
      case 'storage.delete': return this.storageDelete(pluginId, params);
      case 'storage.keys': return Object.keys(this.host.readStorage(pluginId));
      case 'script.registerNode': return this.registerNode(pluginId, params);
      case 'preview.run': return this.runPreview(pluginId, params);
      default: throw new PluginError(PLUGIN_ERR.UNKNOWN_METHOD, `unimplemented method ${method}`);
    }
  }

  // ---- scene ---------------------------------------------------------------

  private getSnapshot(pluginId: string): SceneSnapshotView {
    const state = this.services.authority.getState();
    const view: SceneSnapshotView = {
      sceneId: state.sceneId,
      name: state.name,
      revision: this.services.authority.currentRevision,
      stateHash: this.services.authority.getStateHash(),
      entities: Object.values(state.entities).map((e) => ({
        id: e.id,
        name: e.name,
        ...(e.parentId ? { parentId: e.parentId } : {}),
        components: e.components,
      })),
      settings: state.settings,
    };
    if (jsonSize(view) > MAX_SNAPSHOT_BYTES) {
      throw new PluginError(PLUGIN_ERR.REQUEST_TOO_LARGE, `scene snapshot exceeds ${MAX_SNAPSHOT_BYTES} bytes`);
    }
    void pluginId;
    return view;
  }

  private validateCommandShape(raw: unknown): { commandId?: string; type: string; params: Record<string, unknown> } {
    const rec = requireObject(raw, 'command');
    if (typeof rec['type'] !== 'string' || rec['type'].length === 0 || rec['type'].length > 128) {
      throw new PluginError(PLUGIN_ERR.REQUEST_INVALID, 'command type must be a non-empty string');
    }
    const params = requireObject(rec['params'] ?? {}, 'command params');
    if (jsonSize(params) > MAX_COMMAND_PARAMS_BYTES) {
      throw new PluginError(PLUGIN_ERR.REQUEST_TOO_LARGE, `command params exceed ${MAX_COMMAND_PARAMS_BYTES} bytes`);
    }
    return {
      ...(typeof rec['commandId'] === 'string' && rec['commandId'].length <= 256 ? { commandId: rec['commandId'] } : {}),
      type: rec['type'],
      params,
    };
  }

  private async submitCommand(pluginId: string, params: Record<string, unknown>): Promise<unknown> {
    const cmd = this.validateCommandShape(params);
    const baseRevision = typeof params['baseRevision'] === 'number' ? params['baseRevision'] : this.services.authority.currentRevision;
    const result = await this.services.authority.submit({
      commandId: cmd.commandId ?? `plugin:${pluginId}:${randomUUID()}`,
      actor: pluginActorId(pluginId),
      baseRevision,
      type: cmd.type,
      params: cmd.params,
    });
    if (result.status === 'committed') this.services.onCommitted?.(result);
    return result;
  }

  private async submitTransaction(pluginId: string, params: Record<string, unknown>): Promise<unknown> {
    const rawCommands = params['commands'];
    if (!Array.isArray(rawCommands) || rawCommands.length === 0 || rawCommands.length > MAX_TRANSACTION_COMMANDS) {
      throw new PluginError(PLUGIN_ERR.REQUEST_INVALID, `transaction needs 1..${MAX_TRANSACTION_COMMANDS} commands`);
    }
    const commands = rawCommands.map((c) => {
      const v = this.validateCommandShape(c);
      return { commandId: v.commandId ?? `plugin:${pluginId}:${randomUUID()}`, type: v.type, params: v.params };
    });
    const baseRevision = typeof params['baseRevision'] === 'number' ? params['baseRevision'] : this.services.authority.currentRevision;
    const result = await this.services.authority.submitTransaction({
      transactionId: typeof params['transactionId'] === 'string' ? params['transactionId'] : `plugin:${pluginId}:tx:${randomUUID()}`,
      actor: pluginActorId(pluginId),
      baseRevision,
      commands,
    });
    if (result.status === 'committed') this.services.onCommitted?.(result);
    return result;
  }

  private async undoRedo(pluginId: string, which: 'undo' | 'redo'): Promise<unknown> {
    const actor = pluginActorId(pluginId);
    // No targetCommandId: M0 undoes only this actor's own stack. Plugins
    // can never force-undo or touch other actors' edits through the gate.
    const result = which === 'undo'
      ? await this.services.authority.undo(actor)
      : await this.services.authority.redo(actor);
    if (result.status === 'committed') this.services.onCommitted?.(result);
    return result;
  }

  // ---- assets ----------------------------------------------------------------

  private listAssets(pluginId: string): unknown {
    void pluginId;
    if (!this.services.library) throw new PluginError(PLUGIN_ERR.SERVICE_UNAVAILABLE, 'asset library service is not available');
    return this.services.library.list({}).map((e) => ({
      assetId: e.assetId, name: e.name, format: e.format, kind: e.kind, menu: e.menu, sourceDetail: e.sourceDetail,
    }));
  }

  private importAsset(pluginId: string, params: Record<string, unknown>): unknown {
    if (!this.services.library) throw new PluginError(PLUGIN_ERR.SERVICE_UNAVAILABLE, 'asset library service is not available');
    const name = params['name'];
    if (typeof name !== 'string' || name.length === 0 || name.length > 255 || /[/\\\0]/.test(name)) {
      throw new PluginError(PLUGIN_ERR.REQUEST_INVALID, `invalid asset name: ${JSON.stringify(name)}`);
    }
    const b64 = params['base64'];
    if (typeof b64 !== 'string' || b64.length === 0) {
      throw new PluginError(PLUGIN_ERR.REQUEST_INVALID, 'asset import needs base64 content');
    }
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length === 0 || bytes.length > MAX_ASSET_BYTES) {
      throw new PluginError(PLUGIN_ERR.REQUEST_TOO_LARGE, `asset payload must be 1..${MAX_ASSET_BYTES} bytes`);
    }
    // M36 quality gate for models runs BEFORE M16 ingest: a failing model
    // never enters the library (zero pollution).
    if (MODEL_EXT_RE.test(name)) {
      const gate = gateModelBytes(bytes, name);
      if (!gate.ok) {
        this.host.audit(pluginId, 'asset-quality-rejected', { name, errors: gate.errors.slice(0, 5) });
        return { ok: false, error: 'model quality gate failed', qualityErrors: gate.errors };
      }
    }
    // License: the plugin's declaration is judged by M16, never trusted as
    // a verdict. An invalid record degrades to License Unverified.
    let license = params['license'] as LicenseRecord;
    const lv = validateLicenseRecord(license);
    if (!lv.ok) {
      license = unverifiedRecord({ author: `plugin:${pluginId}`, sourceUrl: `plugin:${pluginId}` });
      this.host.audit(pluginId, 'asset-license-unverified', { name, errors: lv.errors.slice(0, 3) });
    }
    const outcome = this.services.library.importAsset(bytes, name, {
      license,
      sourceKind: 'external-tool',
      sourceDetail: `plugin:${pluginId}`,
      ...(Array.isArray(params['tags']) ? { tags: params['tags'].filter((t): t is string => typeof t === 'string').slice(0, 16) } : {}),
      ...(typeof params['category'] === 'string' ? { category: params['category'] } : {}),
      extraMetadata: { pluginId, pluginVersion: this.host.pluginVersion(pluginId), licenseDeclaredByPlugin: lv.ok },
    });
    this.host.audit(pluginId, outcome.ok ? 'asset-imported' : 'asset-import-failed', {
      name, ...(outcome.entry ? { assetId: outcome.entry.assetId, menu: this.services.library.menuOf(outcome.entry) } : {}),
      ...(outcome.error ? { error: outcome.error } : {}),
    });
    return {
      ok: outcome.ok,
      ...(outcome.entry ? { assetId: outcome.entry.assetId, menu: this.services.library.menuOf(outcome.entry) } : {}),
      ...(outcome.duplicate ? { duplicate: true } : {}),
      ...(outcome.error ? { error: outcome.error } : {}),
      ...(outcome.validationErrors ? { validationErrors: outcome.validationErrors } : {}),
    };
  }

  // ---- diagnostics -------------------------------------------------------------

  private getDiagnostics(pluginId: string): unknown {
    void pluginId;
    const state = this.services.authority.getState();
    const revision = this.services.authority.currentRevision;
    const report = diagnoseScene(state, revision);
    return {
      sceneRevision: revision,
      reportHash: report.resultHash,
      issues: report.issues.map((i) => ({
        id: i.issueId, type: i.type, severity: i.severity, objectId: i.objectId, message: i.evidence,
      })),
      precisionNotice: 'M13 geometry detection uses unit-box approximation; results are diagnostic guidance, not a complete geometry audit (M13-ACTION-01/02).',
    };
  }

  // ---- storage -------------------------------------------------------------------

  private storageKey(params: Record<string, unknown>): string {
    const key = params['key'];
    if (typeof key !== 'string' || !STORAGE_KEY_RE.test(key)) {
      throw new PluginError(PLUGIN_ERR.REQUEST_INVALID, `invalid storage key: ${JSON.stringify(key)}`);
    }
    return key;
  }

  private storageGet(pluginId: string, params: Record<string, unknown>): unknown {
    const data = this.host.readStorage(pluginId);
    return data[this.storageKey(params)] ?? null;
  }

  private storageSet(pluginId: string, params: Record<string, unknown>): unknown {
    const key = this.storageKey(params);
    const value = params['value'];
    if (jsonSize(value) > MAX_STORAGE_VALUE_BYTES) {
      throw new PluginError(PLUGIN_ERR.REQUEST_TOO_LARGE, `storage value exceeds ${MAX_STORAGE_VALUE_BYTES} bytes`);
    }
    const data = this.host.readStorage(pluginId);
    data[key] = value;
    if (jsonSize(data) > MAX_STORAGE_TOTAL_BYTES) {
      throw new PluginError(PLUGIN_ERR.STORAGE_QUOTA, `plugin storage quota ${MAX_STORAGE_TOTAL_BYTES} bytes exceeded`);
    }
    this.host.writeStorage(pluginId, data);
    return { ok: true };
  }

  private storageDelete(pluginId: string, params: Record<string, unknown>): unknown {
    const key = this.storageKey(params);
    const data = this.host.readStorage(pluginId);
    delete data[key];
    this.host.writeStorage(pluginId, data);
    return { ok: true };
  }

  // ---- script nodes / preview -------------------------------------------------------

  private registerNode(pluginId: string, params: Record<string, unknown>): unknown {
    const def = validateScriptNodeDef(params['def'], pluginId);
    this.host.registerScriptNode(pluginId, def);
    this.host.audit(pluginId, 'script-node-registered', { type: def.type, kind: def.kind, capability: def.capability ?? null });
    return { ok: true, type: def.type };
  }

  private async runPreview(pluginId: string, params: Record<string, unknown>): Promise<unknown> {
    const ticksRaw = typeof params['ticks'] === 'number' ? Math.floor(params['ticks']) : 120;
    const ticks = Math.min(600, Math.max(1, ticksRaw));
    return this.host.runPreview(pluginId, ticks);
  }
}
