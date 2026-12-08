// Core Host: single-writer authority process per scene.
// Owns the CommandExecutor + SceneStore; serves authenticated local IPC.
// Usage: node main.ts --scene-dir <dir> --socket <path> --token-file <path> [--scene-id <id> --scene-name <name>]
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import {
  AetherError, ERR, builtinRegistry, emptyScene, CommandExecutor,
  type CommandEnvelope, type TransactionEnvelope,
} from '@aether/engine-core';
import { SceneStore } from '@aether/engine-core/node';
import { AssetPipeline, makeThumbnail } from '@aether/asset-pipeline';
import { LibraryStore, adapterById, buildReferenceReport, deletionGuard, findDuplicates, mergeImpact, defaultJsonTransport, defaultTransport } from '@aether/asset-library';
import { checkExport, judgeLicense, unverifiedRecord, type LicenseRecord } from '@aether/engine-core';
import { GenerationService, testDoubleProvider, createAgentProvider, DECLARED_PROVIDERS, GenerationError, type GenerationKind } from '@aether/providers';
import { procedural3dProvider, gateModelBytes, GENERATORS, readGlb, buildLodChain, budgetReport, collisionBox, collisionHullPoints, collisionTrimesh, triangleCount } from '@aether/modeling';
import {
  ExternalToolService, ScriptRegistry, ToolError, ToolRegistry, createTransports, type ToolDefinition,
} from '@aether/external-tools';
import {
  BlueprintStore, BlueprintStoreError, PlannerError, WorldGenerationError,
  PRESET_TEMPLATES, buildPresetBlueprint, randomSeed, variantBlueprint,
  collectWorldBlueprint, demoBlueprint, diffBlueprints, generateWorld,
  parseBlueprint, planFromRequirement, repairWorld, runWorldQuality,
  terrainParamsFor, validateAgainstTerrain, validateBlueprint,
  writeWorldRequirement, type PresetTemplateId, type WorldRequirementManifest,
} from '@aether/world-builder';
import { generateTerrain } from '@aether/engine-core';
import {
  QUALITY_PRESETS, qualityFromSceneSettings, resolveQuality, runBenchmark,
  type PerfReport, type QualityPresetId, type QualitySettings,
} from '@aether/perf-lab';
import { allocateOutputDir, buildProject, BuildStateStore, computeBuildDisposition, convertToForgeax, type BuildAsset, type BuildProject } from '@aether/build-export';
import { PluginManager, type PluginBundle } from '@aether/plugin-host';
import { PERMISSION_CATALOG, PluginError, SDK_VERSION } from '@aether/plugin-sdk';
import type { ExportWaiver } from '@aether/engine-core';
import { fileURLToPath } from 'node:url';
import * as crypto from 'node:crypto';
import { AuthorityLock } from './lock.js';
import { MultiplayerHost } from './multiplayer-host.js';
import type { MpRole } from '@aether/multiplayer';
import { formatTcpEndpoint, resolveTransport, type IpcTransport } from './transport.js';

const PROTOCOL_VERSION = 1;
const CHECKPOINT_EVERY = 50;

interface Args { sceneDir: string; socketPath: string | undefined; transport: IpcTransport; tokenFile: string; sceneId?: string | undefined; sceneName?: string | undefined }

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const sceneDir = get('--scene-dir');
  const socketPath = get('--socket');
  const tokenFile = get('--token-file');
  // WIN-FIX-3: win32 has no usable AF_UNIX path here (EACCES), so the
  // transport resolves to TCP on win32; --socket is only required for
  // the unix transport. AETHER_IPC_TRANSPORT=tcp forces TCP on Linux.
  const transport = resolveTransport({ arg: get('--transport') });
  if (!sceneDir || !tokenFile || (transport === 'unix' && !socketPath)) {
    console.error('usage: core-host --scene-dir <dir> --socket <path> --token-file <path> [--transport unix|tcp]');
    process.exit(2);
  }
  return { sceneDir, socketPath, transport, tokenFile, sceneId: get('--scene-id'), sceneName: get('--scene-name') };
}

interface IpcRequest {
  id?: number;
  type?: string;
  method?: string;
  params?: Record<string, unknown>;
  actor?: string;
  // handshake fields
  token?: string;
  projectId?: string;
  sceneId?: string;
  hostInstanceId?: string;
  fencingEpoch?: number;
  protocolVersion?: number;
  boundActor?: string;
}

function frame(obj: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  const out = Buffer.alloc(4 + payload.length);
  out.writeUInt32LE(payload.length, 0);
  payload.copy(out, 4);
  return out;
}

class FrameReader {
  private buf = Buffer.alloc(0);
  push(chunk: Buffer): IpcRequest[] {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out: IpcRequest[] = [];
    while (this.buf.length >= 4) {
      const len = this.buf.readUInt32LE(0);
      if (this.buf.length < 4 + len) break;
      const payload = this.buf.subarray(4, 4 + len);
      this.buf = this.buf.subarray(4 + len);
      try { out.push(JSON.parse(payload.toString('utf8')) as IpcRequest); } catch { /* skip malformed */ }
    }
    return out;
  }
}

async function main(): Promise<void> {
  const args = parseArgs();
  fs.mkdirSync(args.sceneDir, { recursive: true });
  // WIN-FIX-3: TCP is reachable by any local process that can guess the
  // port, so it gets a random per-host token published only in the
  // discovery file (0600 where the platform supports it); the handshake
  // rejects wrong/missing tokens. The unix transport keeps the
  // token-file secret (socket itself is 0600).
  const ipcToken = args.transport === 'tcp' ? crypto.randomBytes(32).toString('hex') : undefined;
  const expectedToken = ipcToken ?? fs.readFileSync(args.tokenFile, 'utf8').trim();

  // Takeover order (review #5): authority flock -> WAL flock -> epoch++
  // -> WAL recovery -> verify -> release WAL section -> accept commands.
  // The store (and its WAL lock helper) is therefore created before the
  // authority lock; the fence check late-binds to the acquired lock.
  let lock: AuthorityLock;
  const fenceCheck = (): void => {
    if (!lock) throw new AetherError(ERR.LOCK_LOST, 'authority lock not yet acquired');
    lock.assertOwned();
  };
  // Test-only fault injection (LOCK-T14/T15/T16, P2-R1/R2). Never set in
  // production. Both hooks kill the flock holder tree, then POLL for the
  // successor's takeover signal (epoch file advanced past mine) instead
  // of a fixed sleep: on the 1.5-core VM a fixed 1200ms sleep raced the
  // successor's acquire+epoch++ and the blocked event loop delayed the
  // flockChild exit event, so fence #2 could pass before takeover
  // (LOCK-T14 flake root cause). Polling sync-reads the epoch file,
  // which works while the event loop is blocked in Atomics.wait.
  const killFlockTree = (): void => {
    try {
      const info = JSON.parse(fs.readFileSync(path.join(args.sceneDir, 'authority.lock.json'), 'utf8')) as { flockPid: number };
      const kids = execSync(`pgrep -P ${info.flockPid} || true`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
      for (const k of kids) { try { process.kill(parseInt(k, 10), 'SIGKILL'); } catch { /* gone */ } }
      // flock(1) exits itself once its watchdog shell dies (M32
      // LOCK-T03): ESRCH = already exited, fine; the takeover poll
      // below is the real proof of lock release either way.
      try { process.kill(info.flockPid, 'SIGKILL'); } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
      }
    } catch { /* best effort */ }
  };
  const waitTakeover = (): void => {
    const epochPath = path.join(args.sceneDir, 'authority.epoch');
    const deadline = Date.now() + 20000;
    const slice = new Int32Array(new SharedArrayBuffer(4));
    while (Date.now() < deadline) {
      try {
        const epochNow = parseInt(fs.readFileSync(epochPath, 'utf8'), 10);
        if (epochNow > lock!.info.fencingEpoch) return;
      } catch { /* epoch file momentarily unreadable; keep polling */ }
      Atomics.wait(slice, 0, 0, 25);
    }
  };
  const killAndWaitTakeover = (): void => { killFlockTree(); waitTakeover(); };
  // LOCK-T17: pause at the WAL append entry (before the critical section
  // is acquired) until the test releases us via a file. Bounded: after
  // 60s proceed anyway so a failed test cannot wedge the host forever.
  let pauseArmed = process.env['AETHER_TEST_PAUSE_BEFORE_WAL_WRITE'] === '1';
  const pauseBeforeWalWrite = (): void => {
    if (!pauseArmed) return;
    pauseArmed = false;
    const readyPath = path.join(args.sceneDir, 'test-pause-ready.json');
    const releasePath = path.join(args.sceneDir, 'test-pause-release');
    fs.writeFileSync(readyPath, JSON.stringify({ pid: process.pid, epoch: lock!.info.fencingEpoch, at: new Date().toISOString() }));
    const deadline = Date.now() + 60000;
    const slice = new Int32Array(new SharedArrayBuffer(4));
    while (Date.now() < deadline && !fs.existsSync(releasePath)) {
      Atomics.wait(slice, 0, 0, 25);
    }
  };
  // LOCK-T19a/T20: pause INSIDE the WAL critical section, after the
  // epoch check passed and before the frame reaches the lock holder.
  let pauseCsArmed = process.env['AETHER_TEST_PAUSE_IN_WAL_CS'] === '1';
  const pauseInWalCs = (): void => {
    if (!pauseCsArmed) return;
    pauseCsArmed = false;
    const readyPath = path.join(args.sceneDir, 'test-pause-cs-ready.json');
    const releasePath = path.join(args.sceneDir, 'test-pause-cs-release');
    fs.writeFileSync(readyPath, JSON.stringify({ pid: process.pid, epoch: lock!.info.fencingEpoch, at: new Date().toISOString() }));
    const deadline = Date.now() + 60000;
    const slice = new Int32Array(new SharedArrayBuffer(4));
    while (Date.now() < deadline && !fs.existsSync(releasePath)) {
      Atomics.wait(slice, 0, 0, 25);
    }
  };
  const walTestHooks: { afterWriteBeforeFsync?: () => void; beforeAppend?: () => void; inCsAfterEpochCheck?: () => void } = {};
  if (process.env['AETHER_TEST_FLOCK_KILL_AFTER_WRITE'] === '1') walTestHooks.afterWriteBeforeFsync = killAndWaitTakeover;
  if (pauseArmed) walTestHooks.beforeAppend = pauseBeforeWalWrite;
  if (pauseCsArmed) walTestHooks.inCsAfterEpochCheck = pauseInWalCs;
  const executorHookSet: { afterAppendBeforeApply?: () => void; afterFence3BeforeTerminal?: () => void } = {};
  if (process.env['AETHER_TEST_FLOCK_KILL_AFTER_FENCE2'] === '1') executorHookSet.afterAppendBeforeApply = killAndWaitTakeover;
  // LOCK-T18: watchdog dies after fence #3 passed, before terminal/ACK.
  if (process.env['AETHER_TEST_FLOCK_KILL_AFTER_FENCE3'] === '1') executorHookSet.afterFence3BeforeTerminal = killAndWaitTakeover;
  const executorTestHooks = Object.keys(executorHookSet).length > 0 ? { hooks: executorHookSet } : {};
  const store = new SceneStore(args.sceneDir, {
    fenceCheck,
    epochFile: path.join(args.sceneDir, 'authority.epoch'),
    // Passed by reference: the LOCK-T19c hook below is attached after
    // construction (it needs store.walHelperPid at call time) but
    // before create()/load() build the WalWriter.
    hooks: { wal: walTestHooks },
  });
  // LOCK-T19c: WAL helper dies after a durable append, before fence #2.
  if (process.env['AETHER_TEST_KILL_WAL_HELPER_AFTER_APPEND'] === '1') {
    walTestHooks.afterWriteBeforeFsync = () => {
      const pid = store.walHelperPid;
      if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    };
  }
  lock = AuthorityLock.acquire(args.sceneDir, {
    beforeEpochAdvance: () => store.acquireTakeoverSection(),
  });
  store.setAuthorityEpoch(lock.info.fencingEpoch);
  const sceneId = args.sceneId ?? path.basename(args.sceneDir);
  if (!store.exists()) {
    store.create(emptyScene(sceneId, args.sceneName ?? sceneId));
  }
  const audits: Record<string, unknown>[] = [];
  const executor = new CommandExecutor({
    initialScene: emptyScene(sceneId, args.sceneName ?? sceneId),
    registry: builtinRegistry(),
    persistence: store,
    assets: store.assets,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'] },
    onAudit: (e) => audits.push(e),
    // Fence #3 (P2-R1): re-verified after apply, before terminal/ACK.
    fenceCheck,
    ...executorTestHooks,
  });
  try {
    await executor.recover();
  } finally {
    // Recovery verified inside the section (store.loadLocked rechecks
    // size + hash tail); only now may the WAL section be released.
    store.releaseTakeoverSection();
  }
  const pipeline = new AssetPipeline(args.sceneDir, store.assets);
  await pipeline.rebuildIndex();
  const library = new LibraryStore(args.sceneDir, store.assets);
  const generation = new GenerationService(
    library,
    [testDoubleProvider, createAgentProvider({ baseDir: path.join(args.sceneDir, 'generation', 'agent-channel') }), procedural3dProvider, ...DECLARED_PROVIDERS],
    {
      queueDir: path.join(args.sceneDir, 'generation'),
      readAssetBytes: (assetId) => store.assets.read(assetId) ?? undefined,
      // M36 quality gate: every model output must pass geometry quality
      // checks before it may enter the library (review #13).
      outputGate: (kind, name, bytes) => {
        if (kind !== 'model') return { ok: true, errors: [] };
        const gate = gateModelBytes(bytes, name);
        return { ok: gate.ok, errors: gate.errors, warnings: gate.warnings, ...(gate.report ? { report: gate.report } : {}) };
      },
    },
  );
  // M38 external tools: registry + task service. A registry/service load
  // failure degrades to an explicit error surface; the editor and project
  // data stay usable (tool unavailability must not crash the host).
  let toolRegistry: ToolRegistry | undefined;
  let toolService: ExternalToolService | undefined;
  let toolServiceError: string | undefined;
  try {
    const assetsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'external-tools', 'assets');
    // Review #15: script hash registration is mandatory for {script:…} runs.
    const scriptRegistry = new ScriptRegistry({
      dir: path.join(args.sceneDir, 'external-tools', 'scripts'),
      assetsDir,
    });
    const transports = createTransports({ assetsDir, scripts: scriptRegistry });
    toolRegistry = new ToolRegistry({
      dir: path.join(args.sceneDir, 'external-tools'),
      transports,
      configDirs: [path.join(args.sceneDir, 'external-tools', 'config')],
    });
    toolService = new ExternalToolService({
      dir: path.join(args.sceneDir, 'external-tools'),
      registry: toolRegistry,
      transports,
      library,
      readAssetBytes: (assetId) => store.assets.read(assetId) ?? undefined,
      canApproveSuggestions: (actor) => executor.permissions.has(actor, 'scene.admin'),
      scripts: scriptRegistry,
      canAuthorizeScripts: (actor) => executor.permissions.has(actor, 'scene.admin'),
    });
    void toolRegistry.probeAll().catch(() => undefined);
    void toolService.pump();
  } catch (e) {
    toolServiceError = e instanceof Error ? e.message : String(e);
    audits.push({ event: 'external-tools.init-failed', error: toolServiceError });
  }
  lock.onLost = () => {
    audits.push({ event: 'authority-lock-lost' });
  };
  // M5 AI World Building: blueprint store + agent channel per scene.
  const blueprintStore = new BlueprintStore(path.join(args.sceneDir, 'world-blueprints'));
  const worldAgentDir = path.join(args.sceneDir, 'world-agent');
  const worldDeps = (): { executor: typeof executor; library: LibraryStore; readAssetBytes: (id: string) => Uint8Array | null; actor: string } => ({
    executor,
    library,
    readAssetBytes: (id: string) => store.assets.read(id),
    actor: 'owner',
  });
  const worldError = (e: unknown): { ok: false; errorCode: string; error: string; issues?: unknown } => {
    if (e instanceof WorldGenerationError || e instanceof PlannerError) {
      return { ok: false, errorCode: e.code, error: e.message, issues: e.issues };
    }
    if (e instanceof BlueprintStoreError) return { ok: false, errorCode: e.code, error: e.message };
    throw e;
  };
  // M26 Perf Lab: last benchmark report held in host memory (reports are
  // measurements, not scene state; they do not enter the WAL).
  let lastPerfReport: PerfReport | null = null;

  let commitsSinceCheckpoint = 0;
  const maybeCheckpoint = (): void => {
    commitsSinceCheckpoint += 1;
    if (commitsSinceCheckpoint >= CHECKPOINT_EVERY) {
      commitsSinceCheckpoint = 0;
      try {
        store.checkpoint(executor.getState(), executor.currentRevision, executor.permissions.epoch, executor.exportCheckpointState());
      } catch (e) {
        // Fence #3 already passed for the commit being ACKed, so the ACK
        // stands (the WAL frame is durable; a checkpoint is only a
        // snapshot optimization). Authority loss here means: exit 4 for
        // a clean restart; the successor recovers from the WAL.
        const code = (e as AetherError).code;
        if (code === ERR.LOCK_LOST || code === ERR.WAL_EXTERNAL_CHANGE) {
          setTimeout(() => process.exit(4), 150);
          return;
        }
        throw e;
      }
    }
  };
  const exitIfAuthorityLost = (result: { status?: string; code?: string }): void => {
    if (result.status === 'rejected' && (result.code === ERR.WAL_EXTERNAL_CHANGE || result.code === ERR.LOCK_LOST)) {
      // Authority integrity uncertain: exit so the backend respawns a
      // clean host whose recovery replays the valid WAL prefix.
      setTimeout(() => process.exit(4), 150);
    }
  };

  // WIN-FIX-4: set by the IPC `shutdown` method; the socket handler
  // runs the graceful shutdown after the response frame is written.
  let shutdownRequested = false;

  // M27 plugin host: sandboxed local plugins behind the capability gate.
  // Init failure degrades to an explicit error surface (M38 pattern);
  // the authority path never depends on plugins being available.
  let pluginManager: PluginManager | undefined;
  let pluginManagerError: string | undefined;
  try {
    pluginManager = new PluginManager(args.sceneDir, {
      authority: executor,
      library,
      onCommitted: (result) => {
        maybeCheckpoint();
        exitIfAuthorityLost(result);
      },
      onAudit: (event) => audits.push(event),
    });
    await pluginManager.init();
  } catch (e) {
    pluginManagerError = e instanceof Error ? e.message : String(e);
    audits.push({ event: 'plugins.init-failed', error: pluginManagerError });
    pluginManager = undefined;
  }

  // M34: multiplayer server embedded in this authority process. Scene
  // writes from network intents go through executor.submit (M0) with
  // the same checkpoint/authority-loss handling as IPC submits.
  const mpHost = new MultiplayerHost({
    executor,
    sceneDir: args.sceneDir,
    sceneId,
    fencingEpoch: () => lock.info.fencingEpoch,
    assertOwned: () => lock.assertOwned(),
    onSubmitResult: (result) => {
      if (result.status === 'committed') maybeCheckpoint();
      exitIfAuthorityLost(result);
    },
    audit: (entry) => audits.push(entry),
  });

  const handleMethod = async (req: IpcRequest, boundActor: string): Promise<unknown> => {
    const method = req.method ?? '';
    const params = req.params ?? {};
    // Actor is bound to the authenticated session; payload actor must match.
    if (req.actor !== undefined && req.actor !== boundActor) {
      throw new AetherError(ERR.IPC_ACTOR, `actor ${req.actor} does not match session-bound actor ${boundActor}`);
    }
    const actor = boundActor;
    const isWrite = ['submit', 'submitTransaction', 'undo', 'redo', 'grant', 'revoke', 'checkpoint', 'shutdown', 'stageAsset', 'publishAsset', 'importAsset', 'libraryImport', 'librarySetLicense', 'libraryRecoverStaging', 'libraryDownload', 'generationCreate', 'generationCancel', 'generationRetry', 'toolsDiscover', 'toolsRegister', 'toolsProbe', 'toolsSetEnabled', 'toolTaskCreate', 'toolTaskCancel', 'toolTaskRetry', 'toolTaskApproveSuggestion', 'toolScriptRegister', 'toolScriptAuthorize', 'worldBlueprintSave', 'worldBlueprintRollback', 'worldGenerate', 'worldRepair', 'worldAgentRequirement', 'perfSetPreset', 'exportBuild', 'exportConvertForgeax', 'mpStart', 'mpStop', 'mpKick', 'mpSetRole', 'mpRevoke', 'mpAnticheatConfirmBan', 'mpAnticheatOverturn', 'pluginsInstall', 'pluginsUpgrade', 'pluginsRollback', 'pluginsUninstall', 'pluginsActivate', 'pluginsDeactivate', 'pluginsUnload', 'pluginsGrant', 'pluginsRevoke', 'pluginsInvoke'].includes(method);
    if (isWrite) lock.assertOwned();
    const requireCap = (capability: string): void => {
      if (!executor.permissions.has(actor, capability)) {
        throw new AetherError(ERR.PERMISSION_DENIED, `actor ${actor} lacks capability ${capability}`);
      }
    };
    // FID-03: assemble the export project exactly as the pipeline sees it
    // (shared by exportDisposition preview and exportBuild).
    const assembleBuildProject = (): BuildProject => {
      const state = executor.getState();
      const graphsRaw = state.settings['graphs'] ?? {};
      const graphs = (Array.isArray(graphsRaw) ? graphsRaw : Object.values(graphsRaw as Record<string, unknown>)) as { graphId: string }[];
      const assets: BuildAsset[] = [];
      for (const e of library.list({})) {
        const bytes = store.assets.read(e.assetId);
        if (bytes) assets.push({ assetId: e.assetId, name: e.name, bytes, ext: e.format, license: e.license, expectedContentHash: e.contentHash });
      }
      const playerBundleDir = process.env.AETHER_PLAYER_DIST ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'apps', 'player', 'dist');
      return { name: state.name, scenes: [state], graphs: graphs.map((g) => ({ graphId: g.graphId, document: g })), assets, playerBundleDir, commitSha: 'host', engineVersion: '0.1.0' };
    };
    // Waiver operator is bound to the authenticated actor (never trusted
    // from payload); timestamps are stamped server-side.
    const parseWaivers = (raw: unknown, boundActor: string): ExportWaiver[] => {
      if (!Array.isArray(raw)) return [];
      const out: ExportWaiver[] = [];
      for (const w of raw) {
        if (!w || typeof w !== 'object') continue;
        const rec = w as Record<string, unknown>;
        if (typeof rec['ruleId'] !== 'string' || typeof rec['reason'] !== 'string') continue;
        out.push({
          ruleId: rec['ruleId'],
          ...(typeof rec['issueId'] === 'string' ? { issueId: rec['issueId'] } : {}),
          operator: boundActor, reason: rec['reason'], at: new Date().toISOString(),
        });
      }
      return out;
    };
    const requireTools = (): { registry: ToolRegistry; service: ExternalToolService } => {
      if (!toolRegistry || !toolService) {
        throw new AetherError(ERR.VALIDATION, `external tools unavailable: ${toolServiceError ?? 'not initialized'}`);
      }
      return { registry: toolRegistry, service: toolService };
    };
    const requirePlugins = (): PluginManager => {
      if (!pluginManager) {
        throw new AetherError(ERR.VALIDATION, `plugins unavailable: ${pluginManagerError ?? 'not initialized'}`);
      }
      return pluginManager;
    };
    const pluginResult = async (fn: () => Promise<unknown> | unknown): Promise<unknown> => {
      try {
        return await fn();
      } catch (e) {
        if (e instanceof PluginError) return { ok: false, errorCode: e.code, error: e.message };
        throw e;
      }
    };
    switch (method) {
      case 'status':
        return {
          hostInstanceId: lock.info.hostInstanceId, fencingEpoch: lock.info.fencingEpoch, lockMechanism: lock.info.mechanism,
          walLockMechanism: store.walLockMechanism, walHelperPid: store.walHelperPid,
          revision: executor.currentRevision, stateHash: executor.getStateHash(),
          writeBlocked: executor.writeBlocked, writeBlockedReason: executor.writeBlockedReason,
          permissions: executor.permissions.snapshot(), sceneId,
          multiplayer: mpHost.status(),
        };
      case 'submit': {
        const cmd = params['command'] as CommandEnvelope;
        const result = await executor.submit({ ...cmd, actor });
        if (result.status === 'committed') maybeCheckpoint();
        exitIfAuthorityLost(result);
        return result;
      }
      case 'submitTransaction': {
        const tx = params['transaction'] as TransactionEnvelope;
        const result = await executor.submitTransaction({ ...tx, actor });
        if (result.status === 'committed') maybeCheckpoint();
        exitIfAuthorityLost(result);
        return result;
      }
      case 'undo': {
        const result = await executor.undo(actor, {
          ...(typeof params['targetCommandId'] === 'string' ? { targetCommandId: params['targetCommandId'] } : {}),
          ...(params['force'] === true ? { force: true } : {}),
          ...(params['confirm'] === true ? { confirm: true } : {}),
        });
        if (result.status === 'committed') maybeCheckpoint();
        exitIfAuthorityLost(result);
        return result;
      }
      case 'redo': {
        const result = await executor.redo(actor);
        if (result.status === 'committed') maybeCheckpoint();
        exitIfAuthorityLost(result);
        return result;
      }
      case 'getState':
        return { revision: executor.currentRevision, state: executor.getState(), stateHash: executor.getStateHash() };
      case 'getChanges':
        return executor.getChangesSince(typeof params['since'] === 'number' ? params['since'] : 0);
      case 'grant':
        return executor.grantPermission(String(params['actor']), String(params['capability']));
      case 'revoke':
        return executor.revokePermission(String(params['actor']), String(params['capability']));
      case 'checkpoint': {
        const m = store.checkpoint(executor.getState(), executor.currentRevision, executor.permissions.epoch, executor.exportCheckpointState());
        commitsSinceCheckpoint = 0;
        return { generation: m.generation, revision: m.revision };
      }
      case 'shutdown': {
        // WIN-FIX-4: backend close_scene asks the Host to exit itself
        // (flush WAL via checkpoint, release the authority lock, exit
        // 0) instead of relying on wrapper-process termination, which
        // leaked the real Host on Windows. The actual exit runs after
        // this response is written (see socket handler).
        requireCap('scene.admin');
        audits.push({ event: 'host.shutdown-requested', actor });
        shutdownRequested = true;
        return { shuttingDown: true, fencingEpoch: lock.info.fencingEpoch, revision: executor.currentRevision };
      }
      case 'stageAsset': {
        const bytes = Buffer.from(String(params['base64'] ?? ''), 'base64');
        return store.assets.stage(bytes, typeof params['name'] === 'string' ? params['name'] : undefined);
      }
      case 'publishAsset':
        return store.assets.publish(String(params['assetId']));
      case 'importAsset': {
        const bytes = new Uint8Array(Buffer.from(String(params['base64'] ?? ''), 'base64'));
        const name = String(params['name'] ?? 'asset');
        const available = Array.isArray(params['availableFiles']) ? (params['availableFiles'] as string[]) : undefined;
        const result = await pipeline.importAsset(bytes, name, { ...(available ? { availableFiles: available } : {}), source: 'editor' });
        if (!result.ok || !result.asset) {
          return {
            ok: result.ok, format: result.format,
            errors: result.validation.errors, warnings: result.validation.warnings,
            asset: result.asset ?? null,
          };
        }
        // G14 exam finding: pipeline-published assets never entered the
        // library index that export assembly reads, so referencing an
        // imported asset core-blocked exports (ASSET_REF_MISSING).
        // Register the published asset with an unverified license
        // record (quarantine: commercial export stays blocked until a
        // human records a real license via librarySetLicense).
        const registered = library.registerPublished(result.asset.assetId, name, unverifiedRecord({}), 'pipeline-import');
        if (!registered.ok) {
          return {
            ok: false, format: result.format,
            errors: [`library registration failed: ${registered.error ?? 'unknown'}`],
            warnings: result.validation.warnings,
            asset: result.asset,
          };
        }
        audits.push({ event: 'asset.import', name, assetId: result.asset.assetId, libraryRegistered: true });
        return {
          ok: true, format: result.format,
          errors: result.validation.errors, warnings: result.validation.warnings,
          asset: result.asset,
          library: {
            registered: true,
            duplicate: registered.duplicate === true,
            licenseMenu: judgeLicense(registered.entry!.license).menu,
            commercialAllowed: judgeLicense(registered.entry!.license).commercialAllowed,
          },
        };
      }
      case 'listAssets':
        return { assets: pipeline.list() };
      case 'assetBytes': {
        const bytes = store.assets.read(String(params['assetId']));
        if (!bytes) throw new AetherError(ERR.ASSET_MISSING, `asset ${String(params['assetId'])} content missing`);
        return { base64: Buffer.from(bytes).toString('base64') };
      }
      case 'assetThumbnail': {
        const assetId = String(params['assetId']);
        const entry = pipeline.get(assetId);
        const bytes = store.assets.read(assetId);
        if (!entry || !bytes) throw new AetherError(ERR.ASSET_MISSING, `asset ${assetId} not found`);
        const thumb = await makeThumbnail(entry.format, bytes, entry.metadata, entry.name);
        return { mime: thumb.mime, kind: thumb.kind, base64: Buffer.from(thumb.data).toString('base64') };
      }
      case 'auditTail':
        return { events: audits.slice(-100) };
      case 'historyTimeline': {
        const limit = typeof params['limit'] === 'number' ? Math.max(1, Math.min(1000, params['limit'])) : 200;
        return executor.historyTimeline(limit);
      }
      case 'libraryList': {
        const q = (params['query'] ?? {}) as Record<string, unknown>;
        const entries = library.list({
          ...(typeof q['menu'] === 'string' ? { menu: q['menu'] as never } : {}),
          ...(typeof q['text'] === 'string' ? { text: q['text'] } : {}),
          ...(typeof q['kind'] === 'string' ? { kind: q['kind'] as never } : {}),
          ...(typeof q['sourceKind'] === 'string' ? { sourceKind: q['sourceKind'] as never } : {}),
          ...(typeof q['sourceDetail'] === 'string' ? { sourceDetail: q['sourceDetail'] } : {}),
          ...(typeof q['category'] === 'string' ? { category: q['category'] } : {}),
          ...(typeof q['tag'] === 'string' ? { tag: q['tag'] } : {}),
          ...(typeof q['licenseId'] === 'string' ? { licenseId: q['licenseId'] } : {}),
        });
        return { entries, counts: library.counts(), staged: library.stagedLeftovers() };
      }
      case 'libraryImport': {
        const bytes = new Uint8Array(Buffer.from(String(params['base64'] ?? ''), 'base64'));
        const name = String(params['name'] ?? 'asset');
        const license = params['license'] as LicenseRecord;
        const outcome = library.importAsset(bytes, name, {
          license,
          ...(typeof params['sourceKind'] === 'string' ? { sourceKind: params['sourceKind'] as never } : {}),
          ...(typeof params['sourceDetail'] === 'string' ? { sourceDetail: params['sourceDetail'] } : {}),
          ...(Array.isArray(params['tags']) ? { tags: params['tags'] as string[] } : {}),
          ...(typeof params['category'] === 'string' ? { category: params['category'] } : {}),
        });
        audits.push({ event: 'library.import', name, ok: outcome.ok });
        return outcome;
      }
      case 'librarySetLicense': {
        const result = library.setLicense(String(params['assetId']), params['license'] as LicenseRecord, String(params['note'] ?? 'license updated'));
        audits.push({ event: 'library.setLicense', assetId: String(params['assetId']), ok: result.ok });
        return result;
      }
      case 'libraryRecoverStaging': {
        const action = params['action'] === 'discard' ? 'discard' : 'adopt';
        return library.recoverStaging(action);
      }
      case 'librarySearchRemote': {
        const adapter = adapterById(String(params['provider'] ?? ''));
        if (!adapter) throw new AetherError(ERR.VALIDATION, `unknown provider ${String(params['provider'])}`);
        const results = await adapter.search(String(params['query'] ?? ''), defaultJsonTransport);
        return { results: results.map((r) => ({ ...r, license: adapter.toLicenseRecord(r) })) };
      }
      case 'libraryDownload': {
        const adapter = adapterById(String(params['provider'] ?? ''));
        if (!adapter) throw new AetherError(ERR.VALIDATION, `unknown provider ${String(params['provider'])}`);
        const remote = params['remote'] as { downloadUrl?: string; name?: string; format?: string } | undefined;
        if (!remote?.downloadUrl) throw new AetherError(ERR.VALIDATION, 'remote.downloadUrl required');
        const bytes = await defaultTransport(remote.downloadUrl);
        const name = `${String(remote.name ?? 'asset').replace(/[^\w.-]+/g, '_')}.${String(remote.format ?? 'bin')}`;
        const outcome = library.importAsset(bytes, name, {
          license: params['license'] as LicenseRecord,
          sourceKind: 'open-source',
          sourceDetail: adapter.id,
        });
        audits.push({ event: 'library.download', provider: adapter.id, ok: outcome.ok });
        return outcome;
      }
      case 'libraryDuplicates': {
        // F5: duplicate groups + near candidates; impact report only.
        const entries = library.list({});
        const duplicates = findDuplicates(entries);
        const keepAssetId = typeof params['keepAssetId'] === 'string' ? params['keepAssetId'] : null;
        const groupAssetIds = Array.isArray(params['groupAssetIds']) ? params['groupAssetIds'].filter((x): x is string => typeof x === 'string') : null;
        let impact = null;
        if (keepAssetId && groupAssetIds && groupAssetIds.length > 1) {
          const references = buildReferenceReport([executor.getState()], entries);
          impact = mergeImpact(entries, references, groupAssetIds, keepAssetId);
        }
        return { duplicates, impact };
      }
      case 'libraryReferences': {
        // F4: reverse-reference report over the loaded scene + library.
        const report = buildReferenceReport([executor.getState()], library.list({}));
        const assetId = typeof params['assetId'] === 'string' ? params['assetId'] : null;
        return {
          report,
          ...(assetId ? { guard: deletionGuard(report, assetId) } : {}),
        };
      }
      case 'libraryExportCheck': {
        const commercial = params['commercial'] === true;
        const state = executor.getState();
        // F4: shared scanner covers entities, prefabs, script graphs
        // and settings (previously MeshRenderer.mesh only).
        const report = buildReferenceReport([state], library.list({}));
        const referenced = new Set<string>();
        for (const [id, refs] of Object.entries(report.byAsset)) {
          if (refs.some((r) => r.kind !== 'library-dependency')) referenced.add(id);
        }
        // Dependency closure: assets needed by referenced assets export too.
        let grew = true;
        while (grew) {
          grew = false;
          for (const [id, refs] of Object.entries(report.byAsset)) {
            if (!referenced.has(id) && refs.some((r) => r.kind === 'library-dependency' && r.fromAssetId && referenced.has(r.fromAssetId))) {
              referenced.add(id);
              grew = true;
            }
          }
        }
        const refs = [...referenced].map((id) => {
          const entry = library.get(id);
          if (!entry) return null;
          const quality = entry.metadata['quality'] as {
            reportHash?: string; verdict?: string;
            warnings?: { type: string; message: string; severity?: string }[];
            waivers?: { id: string; issueType: string; reason: string }[];
          } | undefined;
          return {
            assetId: id,
            name: entry.name,
            contentHash: entry.contentHash,
            license: entry.license,
            ...(quality ? {
              quality: {
                ...(quality.reportHash ? { reportHash: quality.reportHash } : {}),
                ...(quality.verdict ? { verdict: quality.verdict } : {}),
                warnings: quality.warnings ?? [],
                waivers: quality.waivers ?? [],
              },
            } : {}),
          };
        });
        const missing = library.missingFor([...referenced]);
        const result = checkExport(refs.filter((r): r is NonNullable<typeof r> => r !== null), { commercial });
        return { ...result, missing, referencedCount: referenced.size };
      }
      case 'generationProviders': {
        return { providers: generation.listProviders() };
      }
      case 'generationList': {
        return { tasks: generation.queue.list() };
      }
      case 'generationCreate': {
        try {
          const { task, duplicate } = generation.createTask({
            kind: String(params['kind']) as GenerationKind,
            providerId: String(params['providerId']),
            modelId: String(params['modelId']),
            prompt: String(params['prompt'] ?? ''),
            ...(params['negativePrompt'] ? { negativePrompt: String(params['negativePrompt']) } : {}),
            ...(params['params'] ? { params: params['params'] as Record<string, string | number | boolean> } : {}),
            ...(Array.isArray(params['inputs']) ? { inputs: params['inputs'] as { assetId: string; role: string }[] } : {}),
            ...(params['idempotencyKey'] ? { idempotencyKey: String(params['idempotencyKey']) } : {}),
          });
          audits.push({ event: 'generation.create', taskId: task.taskId, provider: task.providerId, duplicate });
          return { ok: true, task, duplicate };
        } catch (e) {
          if (e instanceof GenerationError) return { ok: false, errorCode: e.code, error: e.message };
          throw e;
        }
      }
      case 'generationCancel': {
        const result = generation.queue.cancel(String(params['taskId']));
        audits.push({ event: 'generation.cancel', taskId: String(params['taskId']), ok: result.ok });
        return result;
      }
      case 'generationRetry': {
        const result = generation.queue.retry(String(params['taskId']));
        audits.push({ event: 'generation.retry', taskId: String(params['taskId']), ok: result.ok });
        return result;
      }
      case 'modelingGenerators': {
        return {
          generators: GENERATORS.map((g) => ({
            id: g.id, displayName: g.displayName, category: g.category, description: g.description, params: g.params,
          })),
        };
      }
      case 'modelingQuality': {
        const assetId = String(params['assetId']);
        const bytes = store.assets.read(assetId);
        if (!bytes) return { ok: false, error: `asset ${assetId} not found` };
        const entry = library.get(assetId);
        const gate = gateModelBytes(bytes, entry?.name ?? `${assetId}.glb`);
        return { ok: gate.ok, errors: gate.errors, warnings: gate.warnings, report: gate.report ?? null, parseError: gate.parseError ?? null };
      }
      case 'modelingLod': {
        const assetId = String(params['assetId']);
        const bytes = store.assets.read(assetId);
        if (!bytes) return { ok: false, error: `asset ${assetId} not found` };
        try {
          const { mesh } = readGlb(bytes);
          const chain = buildLodChain(mesh, [0.5, 0.25]);
          const hull = collisionHullPoints(mesh);
          const tri = collisionTrimesh(mesh, 512);
          return {
            ok: true,
            faces: triangleCount(mesh),
            budget: budgetReport(mesh),
            lod: chain.map((l) => ({ faces: l.faceCountAfter, maxError: l.maxError, cellSize: l.cellSize })),
            collision: {
              box: collisionBox(mesh),
              hullPoints: hull.kind === 'hull-points' ? hull.points.length / 3 : 0,
              trimeshFaces: tri.kind === 'trimesh' ? tri.indices.length / 3 : 0,
            },
          };
        } catch (e) {
          return { ok: false, error: (e as Error).message };
        }
      }
      case 'toolsList': {
        return { tools: toolRegistry?.list() ?? [], error: toolServiceError ?? null };
      }
      case 'toolsDiscover': {
        requireCap('scene.admin');
        const { registry } = requireTools();
        const result = await registry.discover();
        audits.push({ event: 'external-tools.discover', discovered: result.discovered, errors: result.errors.length });
        return { ok: true, ...result };
      }
      case 'toolsRegister': {
        requireCap('scene.admin');
        const { registry } = requireTools();
        try {
          const record = await registry.register(params['definition'] as ToolDefinition);
          audits.push({ event: 'external-tools.register', toolId: record.definition.id, status: record.status });
          return { ok: true, tool: record };
        } catch (e) {
          if (e instanceof ToolError) return { ok: false, errorCode: e.code, error: e.message };
          throw e;
        }
      }
      case 'toolsProbe': {
        requireCap('scene.edit');
        const { registry } = requireTools();
        try {
          const toolId = typeof params['toolId'] === 'string' ? params['toolId'] : undefined;
          const tools = toolId ? [await registry.probe(toolId)] : await registry.probeAll();
          audits.push({ event: 'external-tools.probe', toolId: toolId ?? 'all', count: tools.length });
          return { ok: true, tools };
        } catch (e) {
          if (e instanceof ToolError) return { ok: false, errorCode: e.code, error: e.message };
          throw e;
        }
      }
      case 'toolsSetEnabled': {
        requireCap('scene.admin');
        const { registry } = requireTools();
        try {
          const record = registry.setEnabled(String(params['toolId']), params['enabled'] === true);
          audits.push({ event: 'external-tools.set-enabled', toolId: record.definition.id, enabled: record.enabled });
          return { ok: true, tool: record };
        } catch (e) {
          if (e instanceof ToolError) return { ok: false, errorCode: e.code, error: e.message };
          throw e;
        }
      }
      case 'toolTasksList': {
        return { tasks: toolService?.listTasks() ?? [], error: toolServiceError ?? null };
      }
      case 'toolTaskCreate': {
        requireCap('scene.edit');
        const { service } = requireTools();
        try {
          const { task, duplicate } = service.createTask({
            toolId: String(params['toolId']),
            operationId: String(params['operationId']),
            ...(params['params'] ? { params: params['params'] as Record<string, string | number | boolean> } : {}),
            ...(Array.isArray(params['inputs']) ? { inputs: params['inputs'] as { assetId?: string; role: string; name: string }[] } : {}),
            ...(params['idempotencyKey'] ? { idempotencyKey: String(params['idempotencyKey']) } : {}),
            ...(typeof params['maxAttempts'] === 'number' ? { maxAttempts: params['maxAttempts'] } : {}),
          });
          audits.push({ event: 'external-tools.task-create', taskId: task.taskId, toolId: task.toolId, duplicate });
          return { ok: true, task, duplicate };
        } catch (e) {
          if (e instanceof ToolError) return { ok: false, errorCode: e.code, error: e.message };
          throw e;
        }
      }
      case 'toolTaskCancel': {
        requireCap('scene.edit');
        const { service } = requireTools();
        const result = service.cancel(String(params['taskId']));
        audits.push({ event: 'external-tools.task-cancel', taskId: String(params['taskId']), ok: result.ok });
        return result;
      }
      case 'toolTaskRetry': {
        requireCap('scene.edit');
        const { service } = requireTools();
        const result = service.retry(String(params['taskId']));
        audits.push({ event: 'external-tools.task-retry', taskId: String(params['taskId']), ok: result.ok });
        return result;
      }
      case 'toolTaskApproveSuggestion': {
        requireCap('scene.admin');
        const { service } = requireTools();
        try {
          const result = service.approveSuggestedCommand(String(params['taskId']), Number(params['index'] ?? 0), actor);
          audits.push({ event: 'external-tools.approve-suggestion', taskId: String(params['taskId']), ok: result.ok });
          return result;
        } catch (e) {
          if (e instanceof ToolError) return { ok: false, errorCode: e.code, error: e.message };
          throw e;
        }
      }
      case 'toolScriptsList': {
        const { service } = requireTools();
        return { ok: true, scripts: service.listScripts(), log: service.listScriptLog().slice(-100) };
      }
      case 'toolScriptRegister': {
        requireCap('scene.admin');
        const { service } = requireTools();
        try {
          const script = service.registerScript({
            name: String(params['name']),
            content: String(params['content'] ?? ''),
            ...(params['sourceDetail'] ? { sourceDetail: String(params['sourceDetail']) } : {}),
            ...(Array.isArray(params['dependencies']) ? { dependencies: params['dependencies'] as string[] } : {}),
            ...(Array.isArray(params['capabilities']) ? { capabilities: params['capabilities'] as string[] } : {}),
            ...(Array.isArray(params['permissions']) ? { permissions: params['permissions'] as string[] } : {}),
          });
          audits.push({ event: 'external-tools.script-register', scriptId: script.scriptId, version: script.version });
          return { ok: true, script };
        } catch (e) {
          if (e instanceof ToolError) return { ok: false, errorCode: e.code, error: e.message };
          throw e;
        }
      }
      case 'toolScriptAuthorize': {
        requireCap('scene.admin');
        const { service } = requireTools();
        try {
          const script = service.authorizeScript(String(params['scriptId']), Number(params['version']), actor);
          audits.push({ event: 'external-tools.script-authorize', scriptId: script.scriptId, version: script.version });
          return { ok: true, script };
        } catch (e) {
          if (e instanceof ToolError) return { ok: false, errorCode: e.code, error: e.message };
          throw e;
        }
      }
      case 'pluginsList': {
        requireCap('scene.edit');
        return {
          plugins: pluginManager?.listStatuses() ?? [],
          error: pluginManagerError ?? null,
          sdkVersion: SDK_VERSION,
          permissionCatalog: PERMISSION_CATALOG,
        };
      }
      case 'pluginsStatus': {
        requireCap('scene.edit');
        const pm = requirePlugins();
        return pluginResult(() => ({ ok: true, status: pm.status(String(params['pluginId'])) }));
      }
      case 'pluginsManifest': {
        requireCap('scene.edit');
        const pm = requirePlugins();
        return pluginResult(() => ({ ok: true, manifest: pm.manifest(String(params['pluginId'])) }));
      }
      case 'pluginsInstall': {
        requireCap('scene.admin');
        const pm = requirePlugins();
        return pluginResult(() => {
          const status = pm.install(params['bundle'] as PluginBundle);
          audits.push({ event: 'plugins.install', pluginId: status.id, version: status.version, actor });
          return { ok: true, status };
        });
      }
      case 'pluginsUpgrade': {
        requireCap('scene.admin');
        const pm = requirePlugins();
        return pluginResult(async () => {
          const status = await pm.upgrade(params['bundle'] as PluginBundle);
          audits.push({ event: 'plugins.upgrade', pluginId: status.id, version: status.version, actor });
          return { ok: true, status };
        });
      }
      case 'pluginsRollback': {
        requireCap('scene.admin');
        const pm = requirePlugins();
        return pluginResult(async () => {
          const status = await pm.rollback(String(params['pluginId']));
          audits.push({ event: 'plugins.rollback', pluginId: status.id, version: status.version, actor });
          return { ok: true, status };
        });
      }
      case 'pluginsUninstall': {
        requireCap('scene.admin');
        const pm = requirePlugins();
        return pluginResult(async () => {
          const pluginId = String(params['pluginId']);
          await pm.uninstall(pluginId);
          audits.push({ event: 'plugins.uninstall', pluginId, actor });
          return { ok: true };
        });
      }
      case 'pluginsActivate': {
        requireCap('scene.admin');
        const pm = requirePlugins();
        return pluginResult(async () => ({ ok: true, status: await pm.activate(String(params['pluginId'])) }));
      }
      case 'pluginsDeactivate': {
        requireCap('scene.admin');
        const pm = requirePlugins();
        return pluginResult(async () => ({ ok: true, status: await pm.deactivate(String(params['pluginId'])) }));
      }
      case 'pluginsUnload': {
        requireCap('scene.admin');
        const pm = requirePlugins();
        return pluginResult(async () => ({ ok: true, status: await pm.unload(String(params['pluginId'])) }));
      }
      case 'pluginsGrant': {
        requireCap('scene.admin');
        const pm = requirePlugins();
        return pluginResult(async () => ({
          ok: true,
          status: await pm.grant(String(params['pluginId']), String(params['permission']), actor),
        }));
      }
      case 'pluginsRevoke': {
        requireCap('scene.admin');
        const pm = requirePlugins();
        return pluginResult(async () => ({
          ok: true,
          status: await pm.revoke(String(params['pluginId']), String(params['permission']), actor),
        }));
      }
      case 'pluginsInvoke': {
        requireCap('scene.edit');
        const pm = requirePlugins();
        return pluginResult(async () => ({
          ok: true,
          result: await pm.invokeCommand(
            String(params['pluginId']),
            String(params['command']),
            (params['args'] as Record<string, unknown> | undefined) ?? {},
          ),
        }));
      }
      case 'pluginsAudit': {
        requireCap('scene.edit');
        const pm = requirePlugins();
        const limit = typeof params['limit'] === 'number' ? Math.min(500, Math.max(1, Math.floor(params['limit']))) : 100;
        const pluginId = typeof params['pluginId'] === 'string' ? params['pluginId'] : undefined;
        return { entries: pm.auditTail(limit, pluginId), chain: pm.verifyAuditChain() };
      }
      case 'pluginsScriptNodeDefs': {
        requireCap('scene.edit');
        return { defs: pluginManager?.scriptNodeDefs() ?? [] };
      }
      case 'worldPlan': {
        try {
          const plan = planFromRequirement(String(params['text'] ?? ''), {
            ...(typeof params['seed'] === 'number' ? { seed: params['seed'] } : {}),
            ...(params['mode'] === 'commercial' || params['mode'] === 'noncommercial' ? { mode: params['mode'] } : {}),
            ...(typeof params['name'] === 'string' ? { name: params['name'] } : {}),
          });
          return { ok: true, blueprint: plan.blueprint, trace: plan.trace, warnings: plan.warnings, planner: plan.planner };
        } catch (e) { return worldError(e); }
      }
      case 'worldValidate': {
        const parsed = parseBlueprint(params['blueprint']);
        if (!parsed.ok || !parsed.blueprint) return { ok: false, errorCode: 'BLUEPRINT_INVALID', error: parsed.errors.join('; '), issues: [] };
        const issues = validateBlueprint(parsed.blueprint);
        const grid = generateTerrain(terrainParamsFor(parsed.blueprint));
        issues.push(...validateAgainstTerrain(parsed.blueprint, grid));
        return { ok: !issues.some((i) => i.severity === 'error'), issues };
      }
      case 'worldDemo': {
        return { ok: true, blueprint: demoBlueprint() };
      }
      case 'worldPresets': {
        return { ok: true, templates: PRESET_TEMPLATES };
      }
      case 'worldPreset': {
        const templateId = String(params['templateId'] ?? '') as PresetTemplateId;
        if (!PRESET_TEMPLATES.some((t) => t.id === templateId)) {
          return { ok: false, errorCode: 'UNKNOWN_TEMPLATE', error: `unknown preset template ${templateId}` };
        }
        const blueprint = buildPresetBlueprint(templateId, {
          ...(typeof params['seed'] === 'number' ? { seed: params['seed'] } : {}),
          ...(typeof params['size'] === 'number' ? { size: params['size'] } : {}),
          ...(params['mode'] === 'commercial' || params['mode'] === 'noncommercial' ? { mode: params['mode'] } : {}),
        });
        const issues = validateBlueprint(blueprint);
        issues.push(...validateAgainstTerrain(blueprint, generateTerrain(terrainParamsFor(blueprint))));
        return { ok: !issues.some((i) => i.severity === 'error'), blueprint, issues, planner: 'preset' };
      }
      case 'worldVariant': {
        const parsed = parseBlueprint(params['blueprint']);
        if (!parsed.ok || !parsed.blueprint) return { ok: false, errorCode: 'BLUEPRINT_INVALID', error: parsed.errors.join('; '), issues: [] };
        const seed = typeof params['seed'] === 'number' ? Math.trunc(params['seed']) : randomSeed();
        const result = variantBlueprint(parsed.blueprint, seed);
        return { ok: result.ok, seed: result.seed, blueprint: result.blueprint, issues: result.issues, source: result.source };
      }
      case 'worldBlueprintList': {
        return { ok: true, blueprints: blueprintStore.list() };
      }
      case 'worldBlueprintSave': {
        requireCap('scene.edit');
        try {
          const parsed = parseBlueprint(params['blueprint']);
          if (!parsed.ok || !parsed.blueprint) return { ok: false, errorCode: 'BLUEPRINT_INVALID', error: parsed.errors.join('; ') };
          const saved = blueprintStore.save(parsed.blueprint);
          audits.push({ event: 'world.blueprint-save', blueprintId: saved.blueprintId, version: saved.version });
          return { ok: true, saved };
        } catch (e) { return worldError(e); }
      }
      case 'worldBlueprintGet': {
        try {
          const blueprint = blueprintStore.get(String(params['blueprintId']), typeof params['version'] === 'number' ? params['version'] : undefined);
          return { ok: true, blueprint };
        } catch (e) { return worldError(e); }
      }
      case 'worldBlueprintDiff': {
        try {
          const id = String(params['blueprintId']);
          const diff = diffBlueprints(blueprintStore.get(id, Number(params['from'])), blueprintStore.get(id, Number(params['to'])));
          return { ok: true, diff };
        } catch (e) { return worldError(e); }
      }
      case 'worldBlueprintRollback': {
        requireCap('scene.edit');
        try {
          const saved = blueprintStore.rollback(String(params['blueprintId']), Number(params['version']));
          audits.push({ event: 'world.blueprint-rollback', blueprintId: saved.blueprintId, version: saved.version });
          return { ok: true, saved };
        } catch (e) { return worldError(e); }
      }
      case 'worldGenerate': {
        requireCap('scene.edit');
        try {
          let blueprint: unknown = params['blueprint'];
          if (blueprint === undefined && typeof params['blueprintId'] === 'string') {
            blueprint = blueprintStore.get(params['blueprintId'], typeof params['version'] === 'number' ? params['version'] : undefined);
          }
          const report = await generateWorld({ ...worldDeps(), actor }, blueprint);
          maybeCheckpoint();
          audits.push({ event: 'world.generate', blueprintId: report.blueprintId, blueprintHash: report.blueprintHash, revision: report.revision, entities: report.entityCount });
          return { ok: true, report };
        } catch (e) { return worldError(e); }
      }
      case 'worldQuality': {
        const report = runWorldQuality(executor);
        return {
          ok: true,
          report: {
            revision: report.revision, sceneHash: report.sceneHash, issueCount: report.issueCount,
            byType: report.byType, bySeverity: report.bySeverity, fixableCount: report.fixableCount,
            config: report.config, diagnosticsHash: report.diagnosticsHash, reportHash: report.reportHash,
            issues: report.diagnostics.issues.slice(0, 200),
          },
        };
      }
      case 'worldRepair': {
        const authorized = params['authorized'] === true;
        if (authorized) requireCap('scene.admin');
        const report = runWorldQuality(executor);
        const result = await repairWorld(executor, report, { authorized, actor });
        if (authorized && result.fixedCount > 0) maybeCheckpoint();
        audits.push({ event: 'world.repair', authorized, fixed: result.fixedCount, before: result.before.issueCount, after: result.after.issueCount });
        return {
          ok: true, authorized, fixedCount: result.fixedCount, rejected: result.rejected,
          before: { issueCount: result.before.issueCount, reportHash: result.before.reportHash },
          after: { issueCount: result.after.issueCount, reportHash: result.after.reportHash },
          revision: result.revision, sceneHash: result.sceneHash,
        };
      }
      case 'worldAgentRequirement': {
        requireCap('scene.edit');
        const requirementId = `world-req-${Date.now().toString(36)}`;
        const manifest = writeWorldRequirement(worldAgentDir, {
          requirementId,
          text: String(params['text'] ?? ''),
          ...(typeof params['seed'] === 'number' ? { seed: params['seed'] } : {}),
          ...(params['mode'] === 'commercial' || params['mode'] === 'noncommercial' ? { mode: params['mode'] } : {}),
        });
        audits.push({ event: 'world.agent-requirement', requirementId });
        return { ok: true, manifest };
      }
      case 'worldAgentCollect': {
        try {
          const requirementId = String(params['requirementId']);
          const manifestFile = path.join(worldAgentDir, 'requests', `${requirementId}.json`);
          if (!fs.existsSync(manifestFile)) return { ok: false, errorCode: 'NOT_FOUND', error: `requirement ${requirementId} not found` };
          const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as WorldRequirementManifest;
          const plan = collectWorldBlueprint(worldAgentDir, manifest);
          return { ok: true, blueprint: plan.blueprint, trace: plan.trace, warnings: plan.warnings, planner: plan.planner };
        } catch (e) { return worldError(e); }
      }
      case 'perfPresets': {
        const current = qualityFromSceneSettings(executor.getState().settings as Record<string, unknown>);
        return { ok: true, presets: QUALITY_PRESETS, current };
      }
      case 'perfSetPreset': {
        requireCap('scene.edit');
        const presetRaw = String(params['preset'] ?? 'medium');
        const preset: QualityPresetId = (['low', 'medium', 'high', 'ultra', 'custom'] as const).includes(presetRaw as QualityPresetId)
          ? (presetRaw as QualityPresetId) : 'medium';
        const custom = params['custom'] as Partial<QualitySettings> | undefined;
        const resolved = resolveQuality(preset === 'custom' ? { preset, custom: custom as QualitySettings } : { preset });
        const value = { preset: resolved.preset, settings: resolved.settings };
        const result = await executor.submit({
          commandId: `perf-preset-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`,
          type: 'scene.setSetting',
          params: { key: 'quality', value },
          actor,
          baseRevision: executor.currentRevision,
        } as CommandEnvelope);
        if (result.status === 'committed') maybeCheckpoint();
        exitIfAuthorityLost(result);
        audits.push({ event: 'perf.set-preset', preset: resolved.preset, status: result.status });
        return { ok: result.status === 'committed', result, current: resolved };
      }
      case 'perfRun': {
        // Read-only measurement: benchmarks run on isolated scenes and
        // never write to this scene (worldgen profile uses its own
        // throwaway executor/library). Long-running; bounded by deadline.
        const report = await runBenchmark({
          includeWorldgen: params['worldgen'] !== false,
          measureLegacyDryRun: params['legacyDryRun'] === true,
          includePreviewMetrics: params['preview'] !== false,
          includeTerrainMetrics: params['terrain'] !== false,
          ...(typeof params['measuredFrames'] === 'number' ? { measuredFrames: params['measuredFrames'] } : {}),
          ...(typeof params['warmupFrames'] === 'number' ? { warmupFrames: params['warmupFrames'] } : {}),
          ...(Array.isArray(params['scaleTierIds']) ? { scaleTierIds: params['scaleTierIds'] as string[] } : {}),
          deadlineMs: 900_000,
        });
        lastPerfReport = report;
        audits.push({ event: 'perf.run', reportHash: report.reportHash, evidence: report.environment.evidenceClass, classification: report.classification?.classification ?? 'unrecorded' });
        return { ok: true, report };
      }
      case 'perfReport': {
        return { ok: true, report: lastPerfReport };
      }
      case 'exportDisposition': {
        // FID-03: fresh export disposition preview (read-only; the build
        // pipeline re-validates at export time regardless).
        requireCap('scene.admin');
        const commercial = params['commercial'] === true;
        const waivers = parseWaivers(params['waivers'], actor);
        const project = assembleBuildProject();
        const { report } = computeBuildDisposition(project, commercial, {
          sceneRevisions: { [project.scenes[0]!.sceneId]: executor.currentRevision }, waivers,
        });
        return { ok: true, disposition: report };
      }
      case 'exportBuild': {
        // M8: transactional build of the current scene. Write-gated by
        // scene.admin; output allocated under the scene data dir.
        requireCap('scene.admin');
        const target = params['target'] === 'windows-portable' ? 'windows-portable' : 'web';
        const commercial = params['commercial'] === true;
        const waivers = parseWaivers(params['waivers'], actor);
        const project = assembleBuildProject();
        const alloc = allocateOutputDir({ root: path.join(path.dirname(args.sceneDir), 'aether-builds'), sourceProjectDir: args.sceneDir }, `export-${Date.now()}`);
        const result = buildProject(
          project,
          {
            target, commercial, outputDir: alloc.dir, cacheDir: path.join(args.sceneDir, 'build-cache'), stateDir: path.join(args.sceneDir, 'build-states'),
            qa: { sceneRevisions: { [project.scenes[0]!.sceneId]: executor.currentRevision }, waivers },
          },
        );
        audits.push({ event: 'export.build', ok: result.ok, buildId: result.buildId, target, dispositionVerdict: result.disposition?.verdict, waivers: waivers.length });
        return {
          ok: result.ok, buildId: result.buildId, stage: result.stage, errors: result.errors, outputDir: result.outputDir,
          manifest: result.manifest ? { reproducibilityHash: result.manifest.reproducibilityHash, files: result.manifest.files.length, qaDisposition: result.manifest.qaDisposition } : undefined,
          disposition: result.disposition,
        };
      }
      case 'exportStates': {
        const store2 = new BuildStateStore(path.join(args.sceneDir, 'build-states'));
        const buildId = String(params['buildId'] ?? '');
        return { ok: true, states: buildId ? store2.read(buildId) : [] };
      }
      case 'exportConvertForgeax': {
        requireCap('scene.admin');
        const sdkDir = process.env.AETHER_FORGEAX_SDK ?? '';
        if (!sdkDir) throw new AetherError(ERR.VALIDATION, 'ForgeAX SDK not configured (AETHER_FORGEAX_SDK)');
        const project = assembleBuildProject();
        const alloc = allocateOutputDir({ root: path.join(path.dirname(args.sceneDir), 'aether-builds'), sourceProjectDir: args.sceneDir }, `forgeax-${Date.now()}`);
        const result = convertToForgeax(project.scenes[0]!, project.graphs.map((g) => g.document) as never[], project.assets, {
          sdkDir, stagingDir: alloc.dir + '.staging', publishDir: alloc.dir,
          commercial: params['commercial'] === true, runSdk: params['runSdk'] !== false, sdkTimeoutMs: 1_200_000,
          sceneRevision: executor.currentRevision, waivers: parseWaivers(params['waivers'], actor),
        });
        audits.push({ event: 'export.forgeax', ok: result.ok, dispositionVerdict: result.disposition?.verdict });
        return { ok: result.ok, stage: result.stage, errors: result.errors, report: result.report, publishDir: result.publishDir, disposition: result.disposition };
      }
      case 'mpStart': {
        requireCap('scene.admin');
        const transportsRaw = params['transports'];
        const transports = Array.isArray(transportsRaw)
          ? transportsRaw.filter((t): t is 'tcp' | 'ws' => t === 'tcp' || t === 'ws')
          : undefined;
        const status = await mpHost.start({
          ...(typeof params['tcpPort'] === 'number' ? { tcpPort: params['tcpPort'] } : {}),
          ...(typeof params['wsPort'] === 'number' ? { wsPort: params['wsPort'] } : {}),
          ...(typeof params['host'] === 'string' ? { host: params['host'] } : {}),
          ...(typeof params['maxPlayers'] === 'number' ? { maxPlayers: params['maxPlayers'] } : {}),
          ...(typeof params['hostPlayerName'] === 'string' ? { hostPlayerName: params['hostPlayerName'] } : {}),
          ...(transports?.length ? { transports } : {}),
          anticheat: {
            competitive: params['anticheatCompetitive'] === true,
            viewRadius: typeof params['anticheatViewRadius'] === 'number' ? params['anticheatViewRadius'] : 0,
            ...(params['anticheatRules'] !== undefined ? { rules: params['anticheatRules'] } : {}),
          },
        });
        audits.push({ event: 'multiplayer.start-ipc', actor });
        return { ok: true, status };
      }
      case 'mpStop': {
        requireCap('scene.admin');
        const status = await mpHost.stop();
        audits.push({ event: 'multiplayer.stop-ipc', actor });
        return { ok: true, status };
      }
      case 'mpStatus': {
        return { ok: true, status: mpHost.status() };
      }
      case 'mpKick': {
        requireCap('scene.admin');
        const sessionId = String(params['sessionId'] ?? '');
        if (!sessionId) throw new AetherError(ERR.VALIDATION, 'sessionId required');
        return { ok: await mpHost.kick(sessionId, typeof params['reason'] === 'string' ? params['reason'] : 'kicked by host') };
      }
      case 'mpSetRole': {
        requireCap('scene.admin');
        const sessionId = String(params['sessionId'] ?? '');
        const role = params['role'];
        if (!sessionId || (role !== 'host' && role !== 'player' && role !== 'spectator')) {
          throw new AetherError(ERR.VALIDATION, 'sessionId and role (host|player|spectator) required');
        }
        return { ok: await mpHost.setRole(sessionId, role as MpRole) };
      }
      case 'mpRevoke': {
        requireCap('scene.admin');
        const sessionId = String(params['sessionId'] ?? '');
        if (!sessionId) throw new AetherError(ERR.VALIDATION, 'sessionId required');
        return { ok: await mpHost.revoke(sessionId) };
      }
      case 'mpLog': {
        requireCap('scene.admin');
        const limit = typeof params['limit'] === 'number' ? Math.min(500, Math.max(1, Math.floor(params['limit']))) : 100;
        return { ok: true, entries: mpHost.log(limit) };
      }
      case 'mpAnticheat': {
        requireCap('scene.admin');
        return { ok: true, anticheat: mpHost.anticheatStatus() };
      }
      case 'mpAnticheatEvidence': {
        requireCap('scene.admin');
        const limit = typeof params['limit'] === 'number' ? Math.min(500, Math.max(1, Math.floor(params['limit']))) : 100;
        return { ok: true, entries: mpHost.anticheatEvidence(limit) };
      }
      case 'mpAnticheatExport': {
        requireCap('scene.admin');
        const playerId = String(params['playerId'] ?? '');
        if (!playerId) throw new AetherError(ERR.VALIDATION, 'playerId required');
        return { ok: true, package: mpHost.anticheatExportEvidence(playerId) };
      }
      case 'mpAnticheatConfirmBan': {
        requireCap('scene.admin');
        const playerId = String(params['playerId'] ?? '');
        if (!playerId) throw new AetherError(ERR.VALIDATION, 'playerId required');
        return { ok: true, decision: mpHost.anticheatConfirmBan(playerId, actor) };
      }
      case 'mpAnticheatOverturn': {
        requireCap('scene.admin');
        const playerId = String(params['playerId'] ?? '');
        if (!playerId) throw new AetherError(ERR.VALIDATION, 'playerId required');
        return { ok: true, decision: mpHost.anticheatOverturn(playerId, actor, typeof params['note'] === 'string' ? params['note'] : 'appeal reviewed') };
      }
      default:
        throw new AetherError(ERR.VALIDATION, `unknown method ${method}`);
    }
  };

  // Assigned once the server is listening (below); the socket handler
  // only runs after that, so the placeholder is never observed.
  let gracefulShutdown: () => void = () => process.exit(0);

  const server = net.createServer((socket) => {
    const reader = new FrameReader();
    let boundActor: string | null = null;
    socket.on('data', (chunk: Buffer) => {
      void (async () => {
        for (const req of reader.push(chunk)) {
          if (boundActor === null) {
            // Handshake gate.
            const fail = (code: string, message: string): void => {
              socket.write(frame({ type: 'handshake-error', code, message }));
              socket.end();
            };
            if (req.type !== 'handshake') { fail(ERR.IPC_AUTH, 'first frame must be handshake'); return; }
            if (req.token !== expectedToken) { fail(ERR.IPC_AUTH, 'invalid token'); return; }
            if (req.protocolVersion !== PROTOCOL_VERSION) { fail(ERR.IPC_AUTH, `protocol version mismatch (host ${PROTOCOL_VERSION})`); return; }
            if (req.sceneId !== undefined && req.sceneId !== sceneId) { fail(ERR.IPC_AUTH, `scene mismatch: host serves ${sceneId}`); return; }
            if (req.fencingEpoch !== undefined && req.fencingEpoch !== lock.info.fencingEpoch) {
              fail(ERR.IPC_EPOCH, `fencing epoch mismatch: host epoch ${lock.info.fencingEpoch}`);
              return;
            }
            if (req.hostInstanceId !== undefined && req.hostInstanceId !== lock.info.hostInstanceId) {
              fail(ERR.IPC_EPOCH, 'host instance mismatch');
              return;
            }
            if (typeof req.boundActor !== 'string' || req.boundActor.length === 0) { fail(ERR.IPC_ACTOR, 'boundActor required'); return; }
            boundActor = req.boundActor;
            socket.write(frame({
              type: 'handshake-ok', hostInstanceId: lock.info.hostInstanceId,
              fencingEpoch: lock.info.fencingEpoch, revision: executor.currentRevision, sceneId,
            }));
            continue;
          }
          try {
            const result = await handleMethod(req, boundActor);
            socket.write(frame({ id: req.id, ok: true, result }));
            if (shutdownRequested) {
              // WIN-FIX-4: response is on the wire; exit gracefully
              // (checkpoint/WAL flush, lock release, exit 0).
              setTimeout(() => gracefulShutdown(), 25);
            }
          } catch (e) {
            const err = e as AetherError;
            socket.write(frame({ id: req.id, ok: false, code: err.code ?? 'INTERNAL', message: err.message }));
            if (err.code === ERR.LOCK_LOST || err.code === ERR.WAL_EXTERNAL_CHANGE) {
              setTimeout(() => process.exit(4), 150);
            }
          }
        }
      })();
    });
    socket.on('error', () => { /* client went away */ });
  });

  // WIN-FIX-3: listen on the resolved transport. TCP binds loopback
  // only with an ephemeral port; the endpoint + random per-host token
  // go to the discovery file (never argv/logs). Unix keeps the 0600
  // socket + token-file secret.
  let endpoint: string;
  if (args.transport === 'tcp') {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('tcp listen did not yield a port');
    endpoint = formatTcpEndpoint(addr.port);
  } else {
    try { fs.unlinkSync(args.socketPath!); } catch { /* no stale socket */ }
    await new Promise<void>((resolve) => server.listen(args.socketPath!, resolve));
    fs.chmodSync(args.socketPath!, 0o600);
    endpoint = args.socketPath!;
  }

  const discoveryPath = path.join(args.sceneDir, 'core-host.json');
  fs.writeFileSync(discoveryPath, JSON.stringify({
    hostInstanceId: lock.info.hostInstanceId, fencingEpoch: lock.info.fencingEpoch, lockMechanism: lock.info.mechanism,
    pid: process.pid, transport: args.transport, endpoint,
    // Back-compat: older readers used socketPath for the unix path.
    socketPath: endpoint, sceneId, startedAt: new Date().toISOString(),
    ...(ipcToken ? { ipcToken } : {}),
  }, null, 2));
  // The discovery file carries the TCP auth token: restrict it where
  // the platform supports POSIX modes (best effort on win32 ACLs).
  try { fs.chmodSync(discoveryPath, 0o600); } catch { /* platform without POSIX modes */ }
  console.log(`core-host ready scene=${sceneId} epoch=${lock.info.fencingEpoch} revision=${executor.currentRevision} transport=${args.transport}`);
  void mpHost.autostart();

  gracefulShutdown = (): void => {
    void mpHost.shutdown();
    // Stop plugin child processes so no sandbox outlives the authority.
    void pluginManager?.shutdown().catch(() => undefined);
    // Flush: checkpoint writes a durable snapshot (WAL frames are
    // already fsynced per commit); then release authority and exit 0.
    try { store.checkpoint(executor.getState(), executor.currentRevision, executor.permissions.epoch, executor.exportCheckpointState()); } catch { /* best effort */ }
    try { fs.unlinkSync(discoveryPath); } catch { /* noop */ }
    if (args.transport === 'unix' && args.socketPath) {
      try { fs.unlinkSync(args.socketPath); } catch { /* noop */ }
    }
    store.close();
    lock.release();
    server.close();
    process.exit(0);
  };
  process.on('SIGTERM', gracefulShutdown);
  process.on('SIGINT', gracefulShutdown);
}

main().catch((e) => {
  const err = e as AetherError;
  console.error(`core-host failed: ${err.code ?? ''} ${err.message}`);
  process.exit(err.code === ERR.LOCK_HELD ? 3 : 1);
});
