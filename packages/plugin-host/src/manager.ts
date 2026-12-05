// M27 PluginManager: lifecycle state machine + grant synchronization +
// script-node registry + preview service. Sits between Core Host IPC and
// the capability gate; owns plugin processes and the persistent store.
//
// Permission linearization (ADR-013): plugin grants live in the store
// (gate checks them at request time) AND are mirrored into M0 as
// WAL PermissionRecords for actor `plugin:<id>`. Revoke updates the store
// first (gate denies new requests immediately), then enqueues the M0
// revoke in the executor's serial queue — submissions linearized before
// the revoke may commit (ADR-013 semantics), nothing submitted after the
// revoke is acknowledged can commit, and M0's commit-position permission
// check is the final guard. Both layers persist across restart.
import {
  PLUGIN_ERR, PluginError, checkCompatibility, isKnownPermission, parseManifest,
  pluginActorId, validateScriptNodeDef,
  type HostCapabilities, type PluginManifest,
  type PluginNodeEvaluationRequest, type PluginNodeEvaluationResult,
  type PluginPreviewResult, type PluginScriptNodeDef,
} from '@aether/plugin-sdk';
import { PreviewClient, EMPTY_PREVIEW_INPUT } from '@aether/preview';
import { createNodePreviewTransport } from '@aether/preview/node';
import type { NodeDef } from '@aether/scripting';
import { PluginStore } from './store.js';
import { PluginGate, type GateHost } from './gate.js';
import { PluginProcess } from './sandbox.js';
import { resolveDependencies } from './deps.js';
import type { AuditEntry, PluginBundle as SdkBundle, PluginHostServices, PluginLifecycleState, PluginStatus } from './types.js';

export interface PluginManagerOptions {
  hostCapabilities?: HostCapabilities;
  callTimeoutMs?: number;
  /** Preview runner override (tests may inject; default is the real M15 client). */
  previewRunner?: (scene: unknown, ticks: number) => Promise<PluginPreviewResult>;
}

interface RuntimeEntry {
  state: PluginLifecycleState;
  process?: PluginProcess;
  blockedReason?: string;
  error?: { code: string; message: string };
  crashCount: number;
}

const M0_SCENE_EDIT_SOURCES = ['scene.command', 'scene.transaction', 'scene.undo-own'];
const NODE_CATEGORIES = new Set([
  'event', 'condition', 'variable', 'function', 'loop', 'math', 'physics',
  'animation', 'npc', 'ui', 'input', 'audio', 'network', 'debug', 'game', 'scene',
]);

export class PluginManager implements GateHost {
  readonly store: PluginStore;
  private gate: PluginGate;
  private runtime = new Map<string, RuntimeEntry>();
  private nodeRegistry = new Map<string, { pluginId: string; def: PluginScriptNodeDef }>();
  private hostCapabilities?: HostCapabilities;

  constructor(
    sceneDir: string,
    private services: PluginHostServices,
    private opts: PluginManagerOptions = {},
  ) {
    this.store = new PluginStore(sceneDir);
    if (opts.hostCapabilities) this.hostCapabilities = opts.hostCapabilities;
    this.gate = new PluginGate(services, this);
    for (const p of this.store.listInstalled()) {
      this.runtime.set(p.manifest.id, { state: 'installed', crashCount: 0 });
    }
    if (this.store.integrityError) {
      this.services.onAudit?.({ event: 'plugin-registry-integrity', error: this.store.integrityError });
    }
  }

  /** Reconcile M0 grants with persisted plugin grants (restart persistence). */
  async init(): Promise<void> {
    for (const p of this.store.listInstalled()) {
      await this.syncM0Grants(p.manifest.id);
    }
  }

  // ---- GateHost -------------------------------------------------------------

  isActive(pluginId: string): boolean {
    return this.runtime.get(pluginId)?.state === 'active';
  }

  declaredPermissions(pluginId: string): string[] {
    return this.store.getInstalled(pluginId)?.manifest.permissions.map((p) => p.id) ?? [];
  }

  grantedPermissions(pluginId: string): string[] {
    return this.store.grantsOf(pluginId);
  }

  audit(pluginId: string, event: string, detail: Record<string, unknown>): void {
    this.store.audit(pluginId, event, detail);
    this.services.onAudit?.({ event: `plugin.${event}`, pluginId, ...detail });
  }

  registerScriptNode(pluginId: string, def: PluginScriptNodeDef): void {
    const existing = this.nodeRegistry.get(def.type);
    if (existing && existing.pluginId !== pluginId) {
      throw new PluginError(PLUGIN_ERR.NODE_INVALID, `script node type ${def.type} is owned by plugin ${existing.pluginId}`);
    }
    this.nodeRegistry.set(def.type, { pluginId, def });
  }

  readStorage(pluginId: string): Record<string, unknown> {
    return this.store.readStorage(pluginId);
  }

  writeStorage(pluginId: string, data: Record<string, unknown>): void {
    this.store.writeStorage(pluginId, data);
  }

  pluginVersion(pluginId: string): string {
    return this.store.getInstalled(pluginId)?.version ?? 'unknown';
  }

  async runPreview(pluginId: string, ticks: number): Promise<PluginPreviewResult> {
    void pluginId;
    const scene = this.services.authority.getState();
    if (this.opts.previewRunner) return this.opts.previewRunner(scene, ticks);
    const client = new PreviewClient(() => createNodePreviewTransport());
    const errors: string[] = [];
    let ticksRun = 0;
    let lastObjective = '';
    try {
      await client.start(scene);
      for (let i = 0; i < ticks; i++) {
        const frame = await client.stepAndWait(EMPTY_PREVIEW_INPUT);
        ticksRun++;
        lastObjective = frame.objective;
        for (const r of frame.scriptReports) {
          for (const e of r.errors) errors.push(`${r.graphId}:${e.code}:${e.message}`);
        }
      }
      return {
        ok: true, ticksRun,
        summary: `preview ran ${ticksRun} ticks in M15 isolation; objective="${lastObjective}"; script errors=${errors.length}`,
        errors: errors.slice(0, 20),
      };
    } catch (e) {
      return { ok: false, ticksRun, summary: `preview failed: ${e instanceof Error ? e.message : String(e)}`, errors };
    } finally {
      client.stop();
    }
  }

  // ---- status -----------------------------------------------------------------

  status(pluginId: string): PluginStatus {
    const installed = this.store.getInstalled(pluginId);
    if (!installed) throw new PluginError(PLUGIN_ERR.NOT_FOUND, `plugin ${pluginId} is not installed`);
    const rt = this.runtime.get(pluginId) ?? { state: 'installed' as const, crashCount: 0 };
    const compat = checkCompatibility(installed.manifest, this.hostCapabilities);
    return {
      id: pluginId,
      name: installed.manifest.name,
      version: installed.version,
      state: rt.state,
      declaredPermissions: installed.manifest.permissions.map((p) => p.id),
      grantedPermissions: this.store.grantsOf(pluginId),
      compatibility: compat,
      ...(rt.blockedReason ? { blockedReason: rt.blockedReason } : {}),
      ...(rt.error ? { error: rt.error } : {}),
      license: installed.manifest.license,
      dependencies: installed.manifest.dependencies ?? {},
      commands: (installed.manifest.commands ?? []).map((c) => ({ name: c.name, title: c.title })),
      panels: (installed.manifest.panels ?? []).map((p) => ({ id: p.id, title: p.title })),
      scriptNodeTypes: [...this.nodeRegistry.entries()].filter(([, v]) => v.pluginId === pluginId).map(([t]) => t),
      crashCount: rt.crashCount,
      installedAt: installed.installedAt,
      updatedAt: installed.updatedAt,
    };
  }

  listStatuses(): PluginStatus[] {
    return this.store.listInstalled().map((p) => this.status(p.manifest.id));
  }

  manifest(pluginId: string): PluginManifest {
    const installed = this.store.getInstalled(pluginId);
    if (!installed) throw new PluginError(PLUGIN_ERR.NOT_FOUND, `plugin ${pluginId} is not installed`);
    return installed.manifest;
  }

  // ---- install / upgrade / rollback / uninstall --------------------------------

  install(bundle: SdkBundle): PluginStatus {
    const manifest = parseManifest(bundle.manifest);
    const compat = checkCompatibility(manifest, this.hostCapabilities);
    if (compat.status === 'incompatible') {
      throw new PluginError(PLUGIN_ERR.INCOMPATIBLE, `plugin ${manifest.id} is incompatible: ${compat.reasons.join('; ')}`);
    }
    this.store.install(bundle);
    this.runtime.set(manifest.id, { state: 'installed', crashCount: 0 });
    if (compat.status === 'degraded') {
      this.store.audit(manifest.id, 'install-degraded', { reasons: compat.reasons, disabledFeatures: compat.disabledFeatures });
    }
    return this.status(manifest.id);
  }

  async upgrade(bundle: SdkBundle): Promise<PluginStatus> {
    const manifest = parseManifest(bundle.manifest);
    const compat = checkCompatibility(manifest, this.hostCapabilities);
    if (compat.status === 'incompatible') {
      throw new PluginError(PLUGIN_ERR.INCOMPATIBLE, `plugin ${manifest.id} upgrade is incompatible: ${compat.reasons.join('; ')}`);
    }
    const rt = this.runtime.get(manifest.id);
    if (rt?.process?.running) await this.unload(manifest.id);
    this.store.upgrade(bundle);
    // Prune grants the new manifest no longer declares.
    const declared = new Set(manifest.permissions.map((p) => p.id));
    const grants = this.store.grantsOf(manifest.id).filter((g) => declared.has(g));
    this.store.setGrants(manifest.id, grants);
    await this.syncM0Grants(manifest.id);
    this.runtime.set(manifest.id, { state: 'installed', crashCount: rt?.crashCount ?? 0 });
    return this.status(manifest.id);
  }

  async rollback(pluginId: string): Promise<PluginStatus> {
    const rt = this.runtime.get(pluginId);
    if (rt?.process?.running) await this.unload(pluginId);
    this.store.rollback(pluginId);
    const declared = new Set(this.declaredPermissions(pluginId));
    this.store.setGrants(pluginId, this.store.grantsOf(pluginId).filter((g) => declared.has(g)));
    await this.syncM0Grants(pluginId);
    this.runtime.set(pluginId, { state: 'installed', crashCount: rt?.crashCount ?? 0 });
    return this.status(pluginId);
  }

  async uninstall(pluginId: string): Promise<void> {
    const rt = this.runtime.get(pluginId);
    if (rt?.process?.running) await this.unload(pluginId);
    // Revoke M0 grants before removing the record.
    const actor = pluginActorId(pluginId);
    if (this.services.authority.permissions.has(actor, 'scene.edit')) {
      await this.services.authority.revokePermission(actor, 'scene.edit');
    }
    this.unregisterNodes(pluginId);
    this.store.uninstall(pluginId);
    this.runtime.delete(pluginId);
  }

  // ---- lifecycle ------------------------------------------------------------------

  async load(pluginId: string): Promise<PluginStatus> {
    const installed = this.store.getInstalled(pluginId);
    if (!installed) throw new PluginError(PLUGIN_ERR.NOT_FOUND, `plugin ${pluginId} is not installed`);
    const rt = this.runtime.get(pluginId) ?? { state: 'installed' as const, crashCount: 0 };
    if (rt.process?.running) return this.status(pluginId);
    rt.state = 'loading';
    delete rt.error;
    this.runtime.set(pluginId, rt);
    const proc = new PluginProcess({
      pluginId,
      pluginDir: this.store.pluginDir(pluginId),
      entry: installed.manifest.entry,
      ...(this.opts.callTimeoutMs ? { callTimeoutMs: this.opts.callTimeoutMs } : {}),
      onRequest: (method, params) => this.gate.handleRequest(pluginId, method, params),
      onLog: (level, message) => this.services.onAudit?.({ event: 'plugin.log', pluginId, level, message }),
      onExit: (info) => {
        const cur = this.runtime.get(pluginId);
        if (cur && cur.process === proc) {
          cur.crashCount++;
          if (cur.state !== 'installed') {
            cur.state = 'error';
            cur.error = { code: PLUGIN_ERR.CRASHED, message: `plugin process exited (code=${info.code} signal=${info.signal}): ${info.stderrTail.slice(-300)}` };
          }
          this.unregisterNodes(pluginId);
          this.store.audit(pluginId, 'crash', { code: info.code, signal: info.signal, crashCount: cur.crashCount });
        }
      },
    });
    rt.process = proc;
    try {
      await proc.start();
      rt.state = 'loaded';
      this.store.audit(pluginId, 'load', { version: installed.version });
    } catch (e) {
      rt.state = 'error';
      rt.error = { code: e instanceof PluginError ? e.code : PLUGIN_ERR.CRASHED, message: e instanceof Error ? e.message : String(e) };
      this.store.audit(pluginId, 'load-failed', { error: rt.error.message });
      throw e;
    }
    return this.status(pluginId);
  }

  async activate(pluginId: string): Promise<PluginStatus> {
    const installed = this.store.getInstalled(pluginId);
    if (!installed) throw new PluginError(PLUGIN_ERR.NOT_FOUND, `plugin ${pluginId} is not installed`);
    // Dependencies first, in deterministic order; problems block activation.
    const installedMap = new Map(this.store.listInstalled().map((p) => [p.manifest.id, p.manifest]));
    const resolution = resolveDependencies(pluginId, installedMap);
    if (resolution.problems.length > 0) {
      const rt = this.runtime.get(pluginId) ?? { state: 'installed' as const, crashCount: 0 };
      rt.state = 'blocked';
      rt.blockedReason = resolution.problems.map((p) => `${p.kind}: ${p.detail}`).join('; ');
      this.runtime.set(pluginId, rt);
      this.store.audit(pluginId, 'activate-blocked', { problems: resolution.problems });
      const first = resolution.problems[0]!;
      const code = first.kind === 'cycle' ? PLUGIN_ERR.DEPENDENCY_CYCLE
        : first.kind === 'conflict' ? PLUGIN_ERR.DEPENDENCY_CONFLICT : PLUGIN_ERR.DEPENDENCY_MISSING;
      throw new PluginError(code, `plugin ${pluginId} cannot activate: ${rt.blockedReason}`);
    }
    for (const depId of resolution.order) {
      if (depId === pluginId) continue;
      if (!this.isActive(depId)) await this.activate(depId);
    }
    const rt = this.runtime.get(pluginId) ?? { state: 'installed' as const, crashCount: 0 };
    if (rt.state === 'active') return this.status(pluginId);
    if (!rt.process?.running) await this.load(pluginId);
    const cur = this.runtime.get(pluginId)!;
    try {
      await cur.process!.lifecycle('activate');
    } catch (e) {
      cur.state = 'error';
      cur.error = { code: e instanceof PluginError ? e.code : PLUGIN_ERR.CRASHED, message: e instanceof Error ? e.message : String(e) };
      this.store.audit(pluginId, 'activate-failed', { error: cur.error.message });
      throw e;
    }
    cur.state = 'active';
    delete cur.blockedReason;
    delete cur.error;
    this.registerManifestNodes(pluginId);
    this.store.audit(pluginId, 'activate', { version: installed.version });
    return this.status(pluginId);
  }

  async deactivate(pluginId: string): Promise<PluginStatus> {
    const rt = this.runtime.get(pluginId);
    if (!rt) throw new PluginError(PLUGIN_ERR.NOT_FOUND, `plugin ${pluginId} is not installed`);
    if (rt.process?.running && rt.state === 'active') {
      try { await rt.process.lifecycle('deactivate'); } catch { /* process may be dead; state still moves */ }
    }
    rt.state = rt.process?.running ? 'inactive' : 'installed';
    this.unregisterNodes(pluginId);
    this.store.audit(pluginId, 'deactivate', {});
    return this.status(pluginId);
  }

  async unload(pluginId: string): Promise<PluginStatus> {
    const rt = this.runtime.get(pluginId);
    if (!rt) throw new PluginError(PLUGIN_ERR.NOT_FOUND, `plugin ${pluginId} is not installed`);
    if (rt.process) {
      // Detach before stopping so the exit handler does not count an
      // intentional stop as a crash.
      const proc = rt.process;
      delete rt.process;
      await proc.stop();
    }
    rt.state = 'installed';
    this.unregisterNodes(pluginId);
    this.store.audit(pluginId, 'unload', {});
    return this.status(pluginId);
  }

  async invokeCommand(pluginId: string, name: string, args: Record<string, unknown>): Promise<unknown> {
    const rt = this.runtime.get(pluginId);
    if (!rt?.process?.running || rt.state !== 'active') {
      throw new PluginError(PLUGIN_ERR.NOT_ACTIVE, `plugin ${pluginId} is not active`);
    }
    const declared = this.manifest(pluginId).commands ?? [];
    if (!declared.some((c) => c.name === name)) {
      throw new PluginError(PLUGIN_ERR.UNKNOWN_METHOD, `plugin ${pluginId} does not declare command ${name}`);
    }
    try {
      return await rt.process.invokeCommand(name, args);
    } catch (e) {
      this.markProcessFailure(pluginId, e);
      throw e;
    }
  }

  /** Timeout/crash during a call moves the plugin to error immediately (exit event confirms). */
  private markProcessFailure(pluginId: string, e: unknown): void {
    if (e instanceof PluginError && (e.code === PLUGIN_ERR.TIMEOUT || e.code === PLUGIN_ERR.CRASHED)) {
      const rt = this.runtime.get(pluginId);
      if (rt) {
        rt.state = 'error';
        rt.error = { code: e.code, message: e.message };
      }
    }
  }

  // ---- grants -----------------------------------------------------------------------

  async grant(pluginId: string, permission: string, grantedBy: string): Promise<PluginStatus> {
    const installed = this.store.getInstalled(pluginId);
    if (!installed) throw new PluginError(PLUGIN_ERR.NOT_FOUND, `plugin ${pluginId} is not installed`);
    if (!isKnownPermission(permission)) {
      throw new PluginError(PLUGIN_ERR.PERMISSION_UNKNOWN, `unknown permission: ${permission}`);
    }
    if (!this.declaredPermissions(pluginId).includes(permission)) {
      throw new PluginError(PLUGIN_ERR.PERMISSION_UNDECLARED, `plugin ${pluginId} did not declare permission ${permission}; grants cannot exceed declarations`);
    }
    const grants = new Set(this.store.grantsOf(pluginId));
    grants.add(permission);
    this.store.setGrants(pluginId, [...grants]);
    await this.syncM0Grants(pluginId);
    this.store.audit(pluginId, 'grant', { permission, grantedBy });
    if (permission === 'script.nodes' && this.isActive(pluginId)) this.registerManifestNodes(pluginId);
    return this.status(pluginId);
  }

  async revoke(pluginId: string, permission: string, revokedBy: string): Promise<PluginStatus> {
    const installed = this.store.getInstalled(pluginId);
    if (!installed) throw new PluginError(PLUGIN_ERR.NOT_FOUND, `plugin ${pluginId} is not installed`);
    // Store first: the gate denies new requests from this instant. Then
    // the M0 revoke linearizes against in-flight submissions in the
    // executor queue; after it resolves, no plugin submission can commit.
    const grants = new Set(this.store.grantsOf(pluginId));
    grants.delete(permission);
    this.store.setGrants(pluginId, [...grants]);
    await this.syncM0Grants(pluginId);
    this.store.audit(pluginId, 'revoke', { permission, revokedBy, m0Epoch: this.services.authority.permissions.epoch });
    if (permission === 'script.nodes') this.unregisterNodes(pluginId);
    return this.status(pluginId);
  }

  private async syncM0Grants(pluginId: string): Promise<void> {
    const actor = pluginActorId(pluginId);
    const grants = this.store.grantsOf(pluginId);
    const wantSceneEdit = M0_SCENE_EDIT_SOURCES.some((p) => grants.includes(p));
    const has = this.services.authority.permissions.has(actor, 'scene.edit');
    if (wantSceneEdit && !has) await this.services.authority.grantPermission(actor, 'scene.edit');
    if (!wantSceneEdit && has) await this.services.authority.revokePermission(actor, 'scene.edit');
  }

  // ---- script nodes -------------------------------------------------------------------

  private registerManifestNodes(pluginId: string): void {
    if (!this.grantedPermissions(pluginId).includes('script.nodes')) return;
    for (const def of this.manifest(pluginId).scriptNodes ?? []) {
      this.registerScriptNode(pluginId, validateScriptNodeDef(def, pluginId));
    }
  }

  private unregisterNodes(pluginId: string): void {
    for (const [type, entry] of [...this.nodeRegistry.entries()]) {
      if (entry.pluginId === pluginId) this.nodeRegistry.delete(type);
    }
  }

  /** M14 NodeDefs for currently-available plugin nodes (active + granted owners only). */
  scriptNodeDefs(): NodeDef[] {
    const out: NodeDef[] = [];
    for (const { pluginId, def } of this.nodeRegistry.values()) {
      if (!this.isActive(pluginId) || !this.grantedPermissions(pluginId).includes('script.nodes')) continue;
      out.push({
        type: def.type,
        category: (NODE_CATEGORIES.has(def.category) ? def.category : 'game') as NodeDef['category'],
        title: def.title,
        kind: def.kind,
        inputs: def.inputs.map((p) => ({ name: p.name, type: p.type as never, ...(p.required ? { required: true } : {}), ...(p.default !== undefined ? { default: p.default } : {}) })),
        outputs: def.outputs.map((p) => ({ name: p.name, type: p.type as never, ...(p.default !== undefined ? { default: p.default } : {}) })),
        params: def.params.map((p) => ({
          name: p.name, type: p.type as never,
          ...(p.options ? { options: p.options } : {}),
          ...(p.default !== undefined ? { default: p.default } : {}),
          ...(p.required ? { required: true } : {}),
        })),
        ...(def.capability ? { capability: def.capability } : {}),
        ...(def.persistence ? { persistence: def.persistence } : {}),
        ...(def.external ? { external: true } : {}),
        description: `[plugin:${pluginId}] ${def.description ?? def.title}`,
      });
    }
    return out;
  }

  /** Route a script-node evaluation to the owning plugin (scripting external handler). */
  async evaluateScriptNode(request: PluginNodeEvaluationRequest): Promise<PluginNodeEvaluationResult> {
    const entry = this.nodeRegistry.get(request.type);
    if (!entry) throw new PluginError(PLUGIN_ERR.NODE_UNAVAILABLE, `script node ${request.type} is not registered`);
    const { pluginId, def } = entry;
    if (!this.isActive(pluginId) || !this.grantedPermissions(pluginId).includes('script.nodes')) {
      throw new PluginError(PLUGIN_ERR.NODE_UNAVAILABLE, `script node ${request.type} owner plugin ${pluginId} is not active/granted`);
    }
    const rt = this.runtime.get(pluginId);
    if (!rt?.process?.running) throw new PluginError(PLUGIN_ERR.NODE_UNAVAILABLE, `plugin ${pluginId} process is not running`);
    let result: PluginNodeEvaluationResult;
    try {
      result = await rt.process.evaluateNode(request);
    } catch (e) {
      this.markProcessFailure(pluginId, e);
      throw e;
    }
    // A plugin node may only emit intents carrying its own capability
    // badge; the M14 adapter then checks graph grants + idempotency.
    for (const intent of result.intents ?? []) {
      if (def.kind === 'pure') {
        throw new PluginError(PLUGIN_ERR.NODE_INVALID, `pure node ${request.type} must not emit intents`);
      }
      if (intent.capability !== def.capability) {
        this.store.audit(pluginId, 'node-intent-rejected', { type: request.type, capability: intent.capability, badge: def.capability ?? null });
        throw new PluginError(PLUGIN_ERR.NODE_INVALID, `node ${request.type} emitted intent with capability ${intent.capability}, badge is ${def.capability ?? 'none'}`);
      }
    }
    return result;
  }

  async shutdown(): Promise<void> {
    for (const rt of this.runtime.values()) {
      if (rt.process) {
        const proc = rt.process;
        delete rt.process;
        await proc.stop();
      }
    }
  }

  auditTail(limit = 100, pluginId?: string): AuditEntry[] {
    return this.store.auditTail(limit, pluginId);
  }

  verifyAuditChain(): { ok: boolean; entries: number; error?: string } {
    return this.store.verifyAuditChain();
  }
}
