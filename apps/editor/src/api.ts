import { t } from '@aether/editor-ui';
// Backend API client. Token comes from the dev session endpoint (localhost
// dev only); actor is bound server-side from the authenticated session.
export interface Project { id: string; name: string }
export interface SceneInfo { id: string; project_id: string; name: string }
export interface SubmitResult { status: string; revision?: number; code?: string; message?: string; commandId: string }

let token = '';
let actor = 'owner';

export async function initSession(): Promise<void> {
  const res = await fetch('/api/dev/session');
  if (!res.ok) throw new Error(t('ed.apits.7082eb'));
  const data = (await res.json()) as { token: string; actor: string };
  token = data.token;
  actor = data.actor;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Aether-Token': token,
      'X-Aether-Actor': actor,
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status}: ${text}`);
  }
  return (await res.json()) as T;
}

export const apiClient = {
  listProjects: () => api<{ projects: Project[] }>('/api/projects'),
  createProject: (name: string) => api<Project>('/api/projects', { method: 'POST', body: JSON.stringify({ name }) }),
  listScenes: (projectId: string) => api<{ scenes: SceneInfo[] }>(`/api/projects/${projectId}/scenes`),
  createScene: (projectId: string, name: string) =>
    api<{ id: string }>(`/api/projects/${projectId}/scenes`, { method: 'POST', body: JSON.stringify({ name }) }),
  openScene: (sceneId: string) => api<Record<string, unknown>>(`/api/scenes/${sceneId}/open`, { method: 'POST' }),
  closeScene: (sceneId: string) => api<{ closed: boolean }>(`/api/scenes/${sceneId}/close`, { method: 'POST' }),
  status: (sceneId: string) => api<Record<string, unknown>>(`/api/scenes/${sceneId}/status`),
  state: (sceneId: string) => api<{ revision: number; state: unknown; stateHash: string }>(`/api/scenes/${sceneId}/state`),
  changes: (sceneId: string, since: number) =>
    api<{ resyncRequired: boolean; revision: number; changes: { revision: number; delta: unknown[] }[]; state?: unknown }>(
      `/api/scenes/${sceneId}/changes?since=${since}`,
    ),
  submit: (sceneId: string, command: Record<string, unknown>) =>
    api<SubmitResult>(`/api/scenes/${sceneId}/commands`, { method: 'POST', body: JSON.stringify({ command }) }),
  submitTransaction: (sceneId: string, transaction: Record<string, unknown>) =>
    api<SubmitResult>(`/api/scenes/${sceneId}/transactions`, { method: 'POST', body: JSON.stringify({ transaction }) }),
  undo: (sceneId: string) => api<SubmitResult>(`/api/scenes/${sceneId}/undo`, { method: 'POST', body: '{}' }),
  redo: (sceneId: string) => api<SubmitResult>(`/api/scenes/${sceneId}/redo`, { method: 'POST', body: '{}' }),
  checkpoint: (sceneId: string) => api<Record<string, unknown>>(`/api/scenes/${sceneId}/checkpoint`, { method: 'POST' }),
  importAsset: (sceneId: string, name: string, base64: string) =>
    api<ImportAssetResult>(`/api/scenes/${sceneId}/assets/import`, { method: 'POST', body: JSON.stringify({ name, base64 }) }),
  listAssets: (sceneId: string) => api<{ assets: AssetInfo[] }>(`/api/scenes/${sceneId}/assets`),
  assetThumbnail: (sceneId: string, assetId: string) =>
    api<{ mime: string; kind: string; base64: string }>(`/api/scenes/${sceneId}/assets/${assetId}/thumbnail`),
  assetBytes: (sceneId: string, assetId: string) =>
    api<{ base64: string }>(`/api/scenes/${sceneId}/assets/${assetId}/bytes`),
  libraryList: (sceneId: string, query: Record<string, string> = {}) => {
    const qs = new URLSearchParams(query).toString();
    return api<LibraryListResult>(`/api/scenes/${sceneId}/library${qs ? `?${qs}` : ''}`);
  },
  libraryImport: (sceneId: string, body: Record<string, unknown>) =>
    api<LibraryImportResult>(`/api/scenes/${sceneId}/library/import`, { method: 'POST', body: JSON.stringify(body) }),
  librarySetLicense: (sceneId: string, assetId: string, license: unknown, note: string) =>
    api<{ ok: boolean; error?: string }>(`/api/scenes/${sceneId}/library/${assetId}/license`, { method: 'POST', body: JSON.stringify({ license, note }) }),
  libraryRecoverStaging: (sceneId: string, action: 'adopt' | 'discard') =>
    api<{ adopted: string[]; discarded: string[]; failed: { assetId: string; error: string }[] }>(`/api/scenes/${sceneId}/library/recover-staging`, { method: 'POST', body: JSON.stringify({ action }) }),
  librarySearchRemote: (sceneId: string, provider: string, query: string) =>
    api<{ results: RemoteAssetInfo[] }>(`/api/scenes/${sceneId}/library/search-remote`, { method: 'POST', body: JSON.stringify({ provider, query }) }),
  libraryDownload: (sceneId: string, provider: string, remote: unknown, license: unknown) =>
    api<LibraryImportResult>(`/api/scenes/${sceneId}/library/download`, { method: 'POST', body: JSON.stringify({ provider, remote, license }) }),
  libraryExportCheck: (sceneId: string, commercial: boolean) =>
    api<ExportCheckInfo>(`/api/scenes/${sceneId}/library/export-check`, { method: 'POST', body: JSON.stringify({ commercial }) }),
  libraryReferences: (sceneId: string, assetId?: string) =>
    api<LibraryReferencesResult>(`/api/scenes/${sceneId}/library/references${assetId ? `?asset_id=${encodeURIComponent(assetId)}` : ''}`),
  libraryDuplicates: (sceneId: string) =>
    api<LibraryDuplicatesResult>(`/api/scenes/${sceneId}/library/duplicates`),
  libraryMergeImpact: (sceneId: string, keepAssetId: string, groupAssetIds: string[]) =>
    api<LibraryDuplicatesResult>(`/api/scenes/${sceneId}/library/duplicates/impact`, { method: 'POST', body: JSON.stringify({ keepAssetId, groupAssetIds }) }),
  generationProviders: (sceneId: string) =>
    api<{ providers: ProviderInfo[] }>(`/api/scenes/${sceneId}/generation/providers`),
  generationTasks: (sceneId: string) =>
    api<{ tasks: GenerationTaskInfo[] }>(`/api/scenes/${sceneId}/generation/tasks`),
  generationCreate: (sceneId: string, body: Record<string, unknown>) =>
    api<{ ok: boolean; task?: GenerationTaskInfo; duplicate?: boolean; errorCode?: string; error?: string }>(`/api/scenes/${sceneId}/generation/tasks`, { method: 'POST', body: JSON.stringify(body) }),
  generationCancel: (sceneId: string, taskId: string) =>
    api<{ ok: boolean; error?: string }>(`/api/scenes/${sceneId}/generation/tasks/${taskId}/cancel`, { method: 'POST' }),
  generationRetry: (sceneId: string, taskId: string) =>
    api<{ ok: boolean; error?: string }>(`/api/scenes/${sceneId}/generation/tasks/${taskId}/retry`, { method: 'POST' }),
  worldPlan: (sceneId: string, body: { text: string; seed?: number; mode?: string; name?: string }) =>
    api<WorldPlanResult>(`/api/scenes/${sceneId}/world/plan`, { method: 'POST', body: JSON.stringify(body) }),
  worldValidate: (sceneId: string, blueprint: unknown) =>
    api<WorldValidateResult>(`/api/scenes/${sceneId}/world/validate`, { method: 'POST', body: JSON.stringify({ blueprint }) }),
  worldDemo: (sceneId: string) =>
    api<{ ok: boolean; blueprint: unknown }>(`/api/scenes/${sceneId}/world/demo`),
  worldPresets: (sceneId: string) =>
    api<{ ok: boolean; templates: WorldPresetInfo[] }>(`/api/scenes/${sceneId}/world/presets`),
  worldPreset: (sceneId: string, body: { templateId: string; seed?: number; size?: number; mode?: string }) =>
    api<WorldPlanResult>(`/api/scenes/${sceneId}/world/preset`, { method: 'POST', body: JSON.stringify(body) }),
  worldVariant: (sceneId: string, body: { blueprint: unknown; seed?: number }) =>
    api<WorldVariantResult>(`/api/scenes/${sceneId}/world/variant`, { method: 'POST', body: JSON.stringify(body) }),
  history: (sceneId: string, limit = 200) =>
    api<HistoryTimelineResult>(`/api/scenes/${sceneId}/history?limit=${limit}`),
  versionInfo: () =>
    api<VersionInfoResult>('/api/version-info'),
  versions: (projectId: string) =>
    api<{ ok: boolean; versions: VersionManifestInfo[]; projectOpen: ProjectOpenAssessmentInfo }>(`/api/projects/${projectId}/versions`),
  versionDiff: (projectId: string, fromVersion: number, toVersion: number) =>
    api<{ ok: boolean; diff: ProjectDiffInfo }>(`/api/projects/${projectId}/versions/diff?fromVersion=${fromVersion}&toVersion=${toVersion}`),
  versionAudit: (projectId: string) =>
    api<{ ok: boolean; verify: { ok: boolean; count: number; brokenAtSeq?: number }; records: VersionAuditRecord[] }>(`/api/projects/${projectId}/versions/audit`),
  versionSnapshot: (projectId: string, label: string) =>
    api<{ ok: boolean; manifest: VersionManifestInfo }>(`/api/projects/${projectId}/versions/snapshot`, { method: 'POST', body: JSON.stringify({ label }) }),
  versionRollback: (projectId: string, targetVersion: number) =>
    api<{ ok: boolean; result: RollbackResultInfo }>(`/api/projects/${projectId}/versions/rollback`, { method: 'POST', body: JSON.stringify({ targetVersion }) }),
  backups: (projectId: string) =>
    api<{ ok: boolean; backups: BackupListEntryInfo[]; journal: RestoreJournalInfo | null }>(`/api/projects/${projectId}/backups`),
  backupCreate: (projectId: string, label: string) =>
    api<{ ok: boolean; manifest: BackupManifestInfo }>(`/api/projects/${projectId}/backups`, { method: 'POST', body: JSON.stringify({ label }) }),
  backupVerify: (projectId: string, backupId: string) =>
    api<{ ok: boolean; verify: BackupVerifyInfo }>(`/api/projects/${projectId}/backups/${backupId}/verify`, { method: 'POST', body: '{}' }),
  backupDrill: (projectId: string, backupId: string) =>
    api<{ ok: boolean; result: BackupDrillInfo }>(`/api/projects/${projectId}/backups/${backupId}/drill`, { method: 'POST', body: '{}' }),
  backupRestore: (projectId: string, backupId: string) =>
    api<{ ok: boolean; result: BackupRestoreInfo }>(`/api/projects/${projectId}/backups/${backupId}/restore`, { method: 'POST', body: '{}' }),
  backupRestoreNew: (projectId: string, backupId: string, name: string) =>
    api<{ ok: boolean; projectId?: string; result?: BackupRestoreInfo }>(`/api/projects/${projectId}/backups/${backupId}/restore-new`, { method: 'POST', body: JSON.stringify({ name }) }),
  backupPrune: (projectId: string, keepLast: number) =>
    api<{ ok: boolean; result: BackupPruneInfo }>(`/api/projects/${projectId}/backups/prune`, { method: 'POST', body: JSON.stringify({ keepLast }) }),
  backupRollbackRestore: (projectId: string) =>
    api<{ ok: boolean; result: { ok: boolean; restoreId: string; restoredScenes: string[]; message: string } }>(`/api/projects/${projectId}/backups/rollback-restore`, { method: 'POST', body: '{}' }),
  worldGenerate: (sceneId: string, body: { blueprint?: unknown; blueprintId?: string; version?: number }) =>
    api<WorldGenerateResult>(`/api/scenes/${sceneId}/world/generate`, { method: 'POST', body: JSON.stringify(body) }),
  worldQuality: (sceneId: string) =>
    api<WorldQualityResult>(`/api/scenes/${sceneId}/world/quality`),
  worldRepair: (sceneId: string, authorized: boolean) =>
    api<WorldRepairResult>(`/api/scenes/${sceneId}/world/repair`, { method: 'POST', body: JSON.stringify({ authorized }) }),
  worldBlueprints: (sceneId: string) =>
    api<{ ok: boolean; blueprints: WorldBlueprintInfo[] }>(`/api/scenes/${sceneId}/world/blueprints`),
  worldBlueprintSave: (sceneId: string, blueprint: unknown) =>
    api<{ ok: boolean; saved?: WorldBlueprintInfo; error?: string }>(`/api/scenes/${sceneId}/world/blueprints`, { method: 'POST', body: JSON.stringify({ blueprint }) }),
  worldBlueprintGet: (sceneId: string, blueprintId: string, version?: number) =>
    api<{ ok: boolean; blueprint?: unknown; error?: string }>(`/api/scenes/${sceneId}/world/blueprints/${blueprintId}${version ? `?version=${version}` : ''}`),
  worldBlueprintRollback: (sceneId: string, blueprintId: string, version: number) =>
    api<{ ok: boolean; saved?: WorldBlueprintInfo; error?: string }>(`/api/scenes/${sceneId}/world/blueprints/${blueprintId}/rollback`, { method: 'POST', body: JSON.stringify({ version }) }),
  worldAgentRequirement: (sceneId: string, body: { text: string; seed?: number; mode?: string }) =>
    api<{ ok: boolean; manifest?: WorldAgentManifest; error?: string }>(`/api/scenes/${sceneId}/world/agent/requirement`, { method: 'POST', body: JSON.stringify(body) }),
  worldAgentCollect: (sceneId: string, requirementId: string) =>
    api<WorldPlanResult>(`/api/scenes/${sceneId}/world/agent/collect`, { method: 'POST', body: JSON.stringify({ requirementId }) }),
  modelingGenerators: (sceneId: string) =>
    api<{ generators: ModelingGeneratorInfo[] }>(`/api/scenes/${sceneId}/modeling/generators`),
  modelingQuality: (sceneId: string, assetId: string) =>
    api<ModelingQualityInfo>(`/api/scenes/${sceneId}/modeling/quality/${assetId}`),
  modelingLod: (sceneId: string, assetId: string) =>
    api<ModelingLodInfo>(`/api/scenes/${sceneId}/modeling/lod/${assetId}`),
  externalTools: (sceneId: string) =>
    api<{ tools: ExternalToolInfo[]; error: string | null }>(`/api/scenes/${sceneId}/external-tools`),
  pluginsList: (sceneId: string) =>
    api<PluginsListResult>(`/api/scenes/${sceneId}/plugins`),
  pluginsSamples: (sceneId: string) =>
    api<{ samples: PluginSample[] }>(`/api/scenes/${sceneId}/plugins/samples`),
  pluginsInstall: (sceneId: string, bundle: PluginBundle) =>
    api<PluginActionResult>(`/api/scenes/${sceneId}/plugins/install`, { method: 'POST', body: JSON.stringify({ bundle }) }),
  pluginsUpgrade: (sceneId: string, bundle: PluginBundle) =>
    api<PluginActionResult>(`/api/scenes/${sceneId}/plugins/upgrade`, { method: 'POST', body: JSON.stringify({ bundle }) }),
  pluginsStatus: (sceneId: string, pluginId: string) =>
    api<{ ok: boolean; status?: PluginStatusInfo; manifest?: PluginManifestInfo }>(`/api/scenes/${sceneId}/plugins/${pluginId}`),
  pluginsActivate: (sceneId: string, pluginId: string) =>
    api<PluginActionResult>(`/api/scenes/${sceneId}/plugins/${pluginId}/activate`, { method: 'POST', body: '{}' }),
  pluginsDeactivate: (sceneId: string, pluginId: string) =>
    api<PluginActionResult>(`/api/scenes/${sceneId}/plugins/${pluginId}/deactivate`, { method: 'POST', body: '{}' }),
  pluginsUnload: (sceneId: string, pluginId: string) =>
    api<PluginActionResult>(`/api/scenes/${sceneId}/plugins/${pluginId}/unload`, { method: 'POST', body: '{}' }),
  pluginsRollback: (sceneId: string, pluginId: string) =>
    api<PluginActionResult>(`/api/scenes/${sceneId}/plugins/${pluginId}/rollback`, { method: 'POST', body: '{}' }),
  pluginsUninstall: (sceneId: string, pluginId: string) =>
    api<PluginActionResult>(`/api/scenes/${sceneId}/plugins/${pluginId}/uninstall`, { method: 'POST', body: '{}' }),
  pluginsGrant: (sceneId: string, pluginId: string, permission: string) =>
    api<PluginActionResult>(`/api/scenes/${sceneId}/plugins/${pluginId}/grant`, { method: 'POST', body: JSON.stringify({ permission }) }),
  pluginsRevoke: (sceneId: string, pluginId: string, permission: string) =>
    api<PluginActionResult>(`/api/scenes/${sceneId}/plugins/${pluginId}/revoke`, { method: 'POST', body: JSON.stringify({ permission }) }),
  pluginsInvoke: (sceneId: string, pluginId: string, command: string, args: Record<string, unknown> = {}) =>
    api<{ ok: boolean; result?: unknown; errorCode?: string; error?: string }>(`/api/scenes/${sceneId}/plugins/${pluginId}/invoke`, { method: 'POST', body: JSON.stringify({ command, args }) }),
  pluginsAudit: (sceneId: string, limit = 100, pluginId?: string) =>
    api<{ entries: PluginAuditEntry[]; chain: { ok: boolean; entries: number; error?: string } }>(
      `/api/scenes/${sceneId}/plugins/audit?limit=${limit}${pluginId ? `&plugin_id=${encodeURIComponent(pluginId)}` : ''}`,
    ),
  pluginsScriptNodeDefs: (sceneId: string) =>
    api<{ defs: PluginNodeDef[] }>(`/api/scenes/${sceneId}/plugins/script-nodes`),
  externalToolsDiscover: (sceneId: string) =>
    api<{ ok: boolean; discovered?: string[]; errors?: string[]; tools?: ExternalToolInfo[] }>(`/api/scenes/${sceneId}/external-tools/discover`, { method: 'POST', body: '{}' }),
  externalToolsRegister: (sceneId: string, definition: Record<string, unknown>) =>
    api<{ ok: boolean; tool?: ExternalToolInfo; errorCode?: string; error?: string }>(`/api/scenes/${sceneId}/external-tools/register`, { method: 'POST', body: JSON.stringify({ definition }) }),
  externalToolsProbe: (sceneId: string, toolId?: string) =>
    api<{ ok: boolean; tools?: ExternalToolInfo[]; error?: string }>(`/api/scenes/${sceneId}/external-tools/probe`, { method: 'POST', body: JSON.stringify(toolId ? { toolId } : {}) }),
  externalToolsSetEnabled: (sceneId: string, toolId: string, enabled: boolean) =>
    api<{ ok: boolean; tool?: ExternalToolInfo; error?: string }>(`/api/scenes/${sceneId}/external-tools/${toolId}/enabled`, { method: 'POST', body: JSON.stringify({ enabled }) }),
  externalToolTasks: (sceneId: string) =>
    api<{ tasks: ToolTaskInfo[]; error: string | null }>(`/api/scenes/${sceneId}/external-tools/tasks`),
  externalToolTaskCreate: (sceneId: string, body: Record<string, unknown>) =>
    api<{ ok: boolean; task?: ToolTaskInfo; duplicate?: boolean; errorCode?: string; error?: string }>(`/api/scenes/${sceneId}/external-tools/tasks`, { method: 'POST', body: JSON.stringify(body) }),
  externalToolTaskCancel: (sceneId: string, taskId: string) =>
    api<{ ok: boolean }>(`/api/scenes/${sceneId}/external-tools/tasks/${taskId}/cancel`, { method: 'POST', body: '{}' }),
  externalToolTaskRetry: (sceneId: string, taskId: string) =>
    api<{ ok: boolean }>(`/api/scenes/${sceneId}/external-tools/tasks/${taskId}/retry`, { method: 'POST', body: '{}' }),
  externalToolApproveSuggestion: (sceneId: string, taskId: string, index: number) =>
    api<{ ok: boolean; error?: string; errorCode?: string }>(`/api/scenes/${sceneId}/external-tools/tasks/${taskId}/approve-suggestion`, { method: 'POST', body: JSON.stringify({ index }) }),
  perfPresets: (sceneId: string) =>
    api<PerfPresetsResult>(`/api/scenes/${sceneId}/perf/presets`),
  perfSetPreset: (sceneId: string, preset: string, custom?: Partial<QualitySettingsInfo>) =>
    api<PerfPresetSetResult>(`/api/scenes/${sceneId}/perf/preset`, { method: 'POST', body: JSON.stringify(custom ? { preset, custom } : { preset }) }),
  perfRun: (sceneId: string, body: PerfRunBody = {}) =>
    api<PerfRunResult>(`/api/scenes/${sceneId}/perf/run`, { method: 'POST', body: JSON.stringify(body) }),
  perfReport: (sceneId: string) =>
    api<PerfRunResult>(`/api/scenes/${sceneId}/perf/report`),
  exportDisposition: (sceneId: string, body: { commercial: boolean; waivers?: ExportWaiverInput[] }) =>
    api<{ ok: boolean; disposition: ExportDispositionReport }>(`/api/scenes/${sceneId}/export/disposition`, { method: 'POST', body: JSON.stringify(body) }),
  exportBuild: (sceneId: string, body: { target: string; commercial: boolean; waivers?: ExportWaiverInput[] }) =>
    api<ExportBuildResult>(`/api/scenes/${sceneId}/export/build`, { method: 'POST', body: JSON.stringify(body) }),
  exportStates: (sceneId: string, buildId: string) =>
    api<{ ok: boolean; states: { state: string; at: string }[] }>(`/api/scenes/${sceneId}/export/states?buildId=${encodeURIComponent(buildId)}`),
  exportForgeax: (sceneId: string, body: { commercial: boolean; runSdk: boolean; waivers?: ExportWaiverInput[] }) =>
    api<ExportForgeaxResult>(`/api/scenes/${sceneId}/export/forgeax`, { method: 'POST', body: JSON.stringify(body) }),
  mpStart: (sceneId: string, body: MpStartBody) =>
    api<{ ok: boolean; status: MpStatus }>(`/api/scenes/${sceneId}/multiplayer/start`, { method: 'POST', body: JSON.stringify(body) }),
  mpStop: (sceneId: string) =>
    api<{ ok: boolean; status: MpStatus }>(`/api/scenes/${sceneId}/multiplayer/stop`, { method: 'POST', body: '{}' }),
  mpStatus: (sceneId: string) =>
    api<{ ok: boolean; status: MpStatus }>(`/api/scenes/${sceneId}/multiplayer/status`),
  mpKick: (sceneId: string, sessionId: string, reason?: string) =>
    api<{ ok: boolean }>(`/api/scenes/${sceneId}/multiplayer/kick`, { method: 'POST', body: JSON.stringify({ sessionId, ...(reason ? { reason } : {}) }) }),
  mpSetRole: (sceneId: string, sessionId: string, role: string) =>
    api<{ ok: boolean }>(`/api/scenes/${sceneId}/multiplayer/role`, { method: 'POST', body: JSON.stringify({ sessionId, role }) }),
  mpRevoke: (sceneId: string, sessionId: string) =>
    api<{ ok: boolean }>(`/api/scenes/${sceneId}/multiplayer/revoke`, { method: 'POST', body: JSON.stringify({ sessionId }) }),
  mpLog: (sceneId: string, limit = 100) =>
    api<{ ok: boolean; entries: MpAuditEntry[] }>(`/api/scenes/${sceneId}/multiplayer/log?limit=${limit}`),
  mpAnticheat: (sceneId: string) =>
    api<{ ok: boolean; anticheat: AnticheatStatus }>(`/api/scenes/${sceneId}/multiplayer/anticheat`),
  mpAnticheatEvidence: (sceneId: string, limit = 100) =>
    api<{ ok: boolean; entries: AnticheatEvidenceEntry[] }>(`/api/scenes/${sceneId}/multiplayer/anticheat/evidence?limit=${limit}`),
  mpAnticheatExport: (sceneId: string, playerId: string) =>
    api<{ ok: boolean; package: unknown }>(`/api/scenes/${sceneId}/multiplayer/anticheat/export`, { method: 'POST', body: JSON.stringify({ playerId }) }),
  mpAnticheatConfirmBan: (sceneId: string, playerId: string) =>
    api<{ ok: boolean }>(`/api/scenes/${sceneId}/multiplayer/anticheat/confirm-ban`, { method: 'POST', body: JSON.stringify({ playerId }) }),
  mpAnticheatOverturn: (sceneId: string, playerId: string, note?: string) =>
    api<{ ok: boolean }>(`/api/scenes/${sceneId}/multiplayer/anticheat/overturn`, { method: 'POST', body: JSON.stringify({ playerId, ...(note ? { note } : {}) }) }),
};

export interface AnticheatDisposition {
  playerId: string | null;
  acId: string;
  name: string;
  level: string;
  banned: boolean;
  pendingReview: boolean;
  online: boolean;
}

export interface AnticheatStatus {
  enabled: boolean;
  health?: string;
  competitiveAllowed?: boolean;
  competitive?: boolean;
  ruleSetVersion?: string | null;
  errors?: string[];
  evidenceRecords?: number;
  evidenceChainOk?: boolean;
  bannedNames?: string[];
  dispositions?: AnticheatDisposition[];
}

export interface AnticheatEvidenceEntry {
  id: string;
  atMs: number;
  playerId: string;
  kind: string;
  verdict: string;
  ruleSetVersion: string;
  metrics?: Record<string, unknown>;
}

export interface MpStartBody {
  tcpPort?: number;
  wsPort?: number;
  host?: string;
  maxPlayers?: number;
  hostPlayerName?: string;
  transports?: string[];
  anticheatCompetitive?: boolean;
  anticheatViewRadius?: number;
  anticheatRules?: Record<string, unknown>;
}

export interface MpPlayerInfo {
  sessionId: string;
  playerId: string;
  name: string;
  role: string;
  connected: boolean;
}

export interface MpStatus {
  running: boolean;
  sceneId?: string;
  revision?: number;
  fencingEpoch?: number;
  tick?: number;
  win?: boolean;
  players?: MpPlayerInfo[];
  intentsApplied?: number;
  intentsRejected?: number;
  tickMsP95?: number;
  tcp?: { host: string; port: number } | null;
  ws?: { host: string; port: number } | null;
  addresses?: { tcp?: string; ws?: string };
}

export interface MpAuditEntry {
  at: string;
  sessionId?: string;
  playerId?: string;
  actor?: string;
  kind: string;
  detail: string;
  result: string;
  revision?: number;
}

export interface ExportWaiverInput {
  ruleId: string;
  issueId?: string;
  reason: string;
}

export interface DispositionFinding {
  ruleId: string;
  issueType?: string;
  severity: string;
  disposition: 'allow' | 'warn' | 'block';
  core: boolean;
  category: string;
  sceneId: string;
  objectId?: string;
  issueId?: string;
  position?: { x: number; y: number; z: number };
  message: string;
  waived: boolean;
  waiver?: { ruleId: string; issueId?: string; operator: string; reason: string; at: string };
}

export interface ExportDispositionReport {
  policyVersion: string;
  rulesVersion: string;
  commercial: boolean;
  findings: DispositionFinding[];
  blocking: DispositionFinding[];
  warnings: DispositionFinding[];
  waiversApplied: { ruleId: string; issueId?: string; operator: string; reason: string; at: string }[];
  waiversRejected: { waiver: { ruleId: string; operator: string; reason: string }; reason: string }[];
  verdict: 'pass' | 'blocked';
  reportHash: string;
}

export interface ExportBuildResult {
  ok: boolean;
  buildId: string;
  stage: string;
  errors: string[];
  outputDir?: string;
  manifest?: {
    reproducibilityHash: string; files: number;
    qaDisposition?: { policyVersion: string; rulesVersion: string; reportHash: string; verdict: string; blockingCount: number; warningCount: number };
  };
  disposition?: ExportDispositionReport;
}

export interface ExportForgeaxResult {
  ok: boolean;
  stage: string;
  errors: string[];
  publishDir?: string;
  report?: {
    gates: { G1: string; G2: string; G3: string; G4: string; G5: string };
    structureCoverage: { entitiesTotal: number; entitiesMapped: number; ratio: number };
    assetCoverage: { assetsTotal: number; assetsMapped: number; ratio: number };
    graphCoverage: { graphId: string; byCount: number; byImportance: number }[];
    degraded: { graphId: string; nodeId: string; type: string; note: string }[];
    hostCompatibility: string;
  };
}

export interface QualitySettingsInfo {
  pixelRatio: number;
  shadows: boolean;
  shadowType: 'basic' | 'pcf' | 'pcf-soft';
  shadowMapSize: number;
  terrainLodDistanceScale: number;
  anisotropy: number;
  toneExposure: number;
}

export interface PerfPresetsResult {
  ok: boolean;
  presets: Record<string, QualitySettingsInfo>;
  current: { preset: string; settings: QualitySettingsInfo };
}

export interface PerfPresetSetResult {
  ok: boolean;
  current?: { preset: string; settings: QualitySettingsInfo };
  error?: string;
}

export interface PerfRunBody {
  worldgen?: boolean;
  legacyDryRun?: boolean;
  preview?: boolean;
  terrain?: boolean;
  measuredFrames?: number;
  warmupFrames?: number;
  scaleTierIds?: string[];
}

export interface PerfFrameStatsInfo {
  count: number; min: number; max: number; mean: number;
  p50: number; p95: number; p99: number; fpsFromMean: number; fpsFromP95: number;
}

export interface PerfReportInfo {
  reportVersion: number;
  createdAt: string;
  reportHash: string;
  configHash: string;
  environment: {
    fingerprintHash: string;
    evidenceClass: string;
    gpuStatus: string;
    gpuNote: string;
    cpuModel: string;
    cpuCount: number;
    totalMemoryMiB: number;
    nodeVersion: string;
    platform: string;
    arch: string;
    renderer: { backend: string; api: string; rendererString?: string; softwareRenderer: boolean };
  };
  config: { warmupFrames: number; measuredFrames: number; scaleTiers: string[]; presetsCompared: string[] };
  scenes: {
    sceneId: string; sceneName: string; sceneHash: string; entityCount: number;
    terrainCells: number | null; loadMs: number;
    coldFrame: PerfFrameStatsInfo; warmFrame: PerfFrameStatsInfo;
    memoryDeltaMiB: number; playerTravelMeters: number;
    renderEstimate: { drawCalls: number; triangles: number; textureMemoryBytes: number; kind: string };
  }[];
  scaling: { tier: string; entities: number; terrainCells: number; loadMs: number; frame: PerfFrameStatsInfo; memoryDeltaMiB: number; drawCallsEstimate: number; trianglesEstimate: number }[];
  presets: { preset: string; drawCallsEstimate: number; trianglesEstimate: number; shadowMapBytes: number; framebufferBytes: number; textureMemoryBytes: number }[];
  worldgen: { blueprintId: string; entityCount: number; commandCount: number; totalMs: number; stagesMs: Record<string, number>; stageShares: { stage: string; ms: number; sharePct: number }[]; qualityIssues: number } | null;
  previewFrames: { entityCount: number; framesMeasured: number; fullFrameBytes: number; deltaFrameBytes: PerfFrameStatsInfo; legacyFullBytesPerFrame: number; meanSavingPct: number; frameBuildMs: PerfFrameStatsInfo } | null;
  terrainPatch: { gridCells: number; patchMs: number; terrainPatched: boolean; fullReload: boolean; legacyReloadMs: number; speedup: number; playerYBefore: number; playerYAfter: number; expectedGroundY: number; statePreserved: boolean } | null;
  terrainScale: { cells: number; vertices: number; gridBytes: number; chunkCount: number; chunkTriangles: number; chunkBuildMs: number; heightfieldBuildMs: number; runtimeLoadMs: number; frameStats: PerfFrameStatsInfo }[];
  bottlenecks: { id: string; title: string; method: string; evidence: string; disposition: string }[];
  methodologyHash?: string;
  classification?: { classification: string; reasons: string[] };
  load?: {
    telemetry: string; parallelTaskState: string;
    summary: {
      meanExternalCpuRatio: number; maxExternalCpuRatio: number;
      meanLoadAvgPerCore: number; minFreeMemoryMiB: number;
      measuredAvailability: number | null; minMeasuredAvailability: number | null;
    } | null;
  };
}

export interface PerfRunResult {
  ok: boolean;
  report?: PerfReportInfo | null;
  error?: string;
}

// ---- M27 plugins -------------------------------------------------------------
export interface PluginPermissionInfo { id: string; title: string; description: string; risk: string }
export interface PluginStatusInfo {
  id: string; name: string; version: string; state: string;
  declaredPermissions: string[]; grantedPermissions: string[];
  compatibility: { status: string; reasons: string[]; disabledFeatures: string[] };
  blockedReason?: string; license: string; dependencies: Record<string, string>;
  commands: { name: string; title: string }[];
  scriptNodeTypes: string[]; panels: { id: string; title: string }[];
  crashCount: number; error?: { code: string; message: string };
}
export interface PluginManifestInfo {
  id: string; name: string; version: string; sdk: string; entry: string;
  license?: { spdx?: string; text?: string };
  permissions: { id: string; reason?: string }[];
  dependencies?: Record<string, string>;
  commands?: { name: string; title: string }[];
  scriptNodes?: { type: string; title: string; kind: string; capability?: string }[];
  panels?: { id: string; title: string; blocks: ({ kind: 'text'; text: string } | { kind: 'command'; command: string; label: string })[] }[];
  [key: string]: unknown;
}
export interface PluginsListResult {
  plugins: PluginStatusInfo[]; error: string | null;
  sdkVersion: string; permissionCatalog: PluginPermissionInfo[];
}
export interface PluginBundle { manifest: unknown; files: Record<string, string> }
export interface PluginSample { dir: string; manifest: PluginManifestInfo; files: Record<string, string> }
export interface PluginActionResult { ok: boolean; status?: PluginStatusInfo; errorCode?: string; error?: string }
export interface PluginAuditEntry {
  seq: number; ts: string; pluginId: string; event: string;
  detail: Record<string, unknown>; hash: string;
}
export interface PluginNodeDef {
  type: string; category: string; title: string; kind: string;
  capability?: string; description?: string;
  inputs: { name: string; type: string }[]; outputs: { name: string; type: string }[];
  params: { name: string; type: string; default?: unknown }[];
}

export interface ExternalToolInfo {
  definition: {
    id: string;
    displayName: string;
    transport: string;
    supportLevel: string;
    executable?: string;
    endpoint?: string;
    dropDir?: string;
    declaredLicenseId?: string;
    notes?: string;
    operations: { id: string; description: string; inputKinds: string[]; outputKinds: string[]; defaultOutputName?: string }[];
  };
  status: string;
  version?: string;
  capabilities: string[];
  probeDetail?: string;
  lastProbeAt?: string;
  enabled: boolean;
  source: string;
}

export interface ToolTaskInfo {
  taskId: string;
  toolId: string;
  operationId: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  errorCode?: string;
  error?: string;
  outputs: { assetId: string; contentHash: string; menu: string; name: string }[];
  stagedOutputs: { name: string; byteLength: number; sha256: string }[];
  suggestedCommands: { text: string; approved: boolean }[];
  evidenceClass: string;
  log?: string;
  createdAt: string;
}

export interface ProviderInfo {
  id: string;
  displayName: string;
  verification: string;
  credentialRef?: string;
  credentialConfigured: boolean;
  models: { modelId: string; displayName: string }[];
  capabilities: { kind: string; formats: string[]; params: string[]; acceptsInputs: boolean; limits: string }[];
}

export interface GenerationTaskInfo {
  taskId: string;
  kind: string;
  providerId: string;
  modelId: string;
  snapshot: { prompt: string; versionHash: string; params: Record<string, unknown> };
  status: string;
  attempts: number;
  errorCode?: string;
  error?: string;
  outputs: { assetId: string; contentHash: string; menu: string }[];
  textOutput?: string;
  testFixture: boolean;
  createdAt: string;
}

export interface ModelingGeneratorInfo {
  id: string;
  displayName: string;
  category: string;
  description: string;
  params: { name: string; kind: 'number' | 'enum' | 'boolean'; label: string; default: number | string | boolean; min?: number; max?: number; options?: string[] }[];
}

export interface ModelingQualityInfo {
  ok: boolean;
  errors?: string[];
  warnings?: string[];
  parseError?: string | null;
  report?: {
    verdict: string;
    reportHash: string;
    algorithmVersion?: string;
    thresholds?: { mode: string; maxUvOverlapAtlas: number; partIntersectionSeverity: string };
    waivers?: { id: string; issueType: string; reason: string }[];
    effectiveWaivers?: string[];
    issues: {
      id: string; type: string; severity: string; message: string;
      waived?: boolean; waiverId?: string;
      evidence?: { method?: string; affectedBounds?: { minU: number; minV: number; maxU: number; maxV: number } };
      measured?: Record<string, number>;
    }[];
    metrics: {
      triangles: number; vertices: number; boundaryEdges: number; selfIntersections: number;
      partIntersections?: number; uvOverlapRatio: number; uvOverlapTotalRatio?: number;
      uvOverlapIntentionalRatio?: number; uvOverlapAccidentalRatio?: number; uvCoverage: number;
      uvOverlapDetails?: {
        material: string; mode: string; intent: string; totalRatio: number; intentionalRatio: number; accidentalRatio: number;
        affectedBounds?: { minU: number; minV: number; maxU: number; maxV: number }; method: string;
      }[];
    };
  } | null;
}

export interface ModelingLodInfo {
  ok: boolean;
  error?: string;
  faces?: number;
  budget?: { faces: number; vertices: number; textureMemoryBytes: number; drawCalls: number; ok: boolean; violations: string[] };
  lod?: { faces: number; maxError: number; cellSize: number }[];
  collision?: { hullPoints: number; trimeshFaces: number };
}

export interface LibraryEntryInfo {
  assetId: string;
  name: string;
  format: string;
  kind: string;
  contentHash: string;
  byteLength: number;
  sourceKind: string;
  sourceDetail: string;
  license: {
    asset: { licenseId: string; licenseName: string; licenseUrl?: string; verification: string; verificationNote?: string };
    author: string;
    sourceUrl: string;
    attributionText?: string;
  };
  tags: string[];
  category: string;
  menu: 'commercial' | 'noncommercial' | 'unverified';
  integrityError?: string;
  importedAt: string;
}

export interface LibraryListResult {
  entries: LibraryEntryInfo[];
  counts: { commercial: number; noncommercial: number; unverified: number };
  staged: { assetId: string; originalName?: string; stagedAt: string }[];
}

export interface AssetReferenceInfo {
  assetId: string;
  kind: string;
  sceneId?: string;
  entityId?: string;
  entityName?: string;
  component?: string;
  field?: string;
  prefabId?: string;
  localId?: string;
  graphId?: string;
  nodeId?: string;
  param?: string;
  fromAssetId?: string;
  path?: string;
  staleHash?: boolean;
  missing?: boolean;
}

export interface LibraryReferencesResult {
  report: {
    byAsset: Record<string, AssetReferenceInfo[]>;
    dangling: AssetReferenceInfo[];
    totalReferences: number;
    scannedScenes: string[];
  };
  guard?: { assetId: string; referenced: boolean; referenceCount: number; locations: string[] };
}

export interface DuplicateMemberInfo {
  assetId: string;
  name: string;
  contentHash: string;
  byteLength: number;
  format: string;
  kind: string;
  menu: string;
  licenseId: string;
  integrityError?: string;
}

export interface LibraryDuplicatesResult {
  duplicates: {
    exactGroups: { contentHash: string; members: DuplicateMemberInfo[]; licenseConflict: boolean; conflictDetail?: string }[];
    nearCandidates: { a: DuplicateMemberInfo; b: DuplicateMemberInfo; reasons: string[]; licenseConflict: boolean }[];
    totalAssets: number;
  };
  impact: {
    keepAssetId: string;
    removeAssetIds: string[];
    repoint: { fromAssetId: string; locations: string[] }[];
    totalRepointReferences: number;
    licenseConsequence: string;
    licenseConflict: boolean;
    stateNotes: string[];
    reportOnly: true;
  } | null;
}

export interface LibraryImportResult {
  ok: boolean;
  name: string;
  duplicate?: boolean;
  error?: string;
  validationErrors?: string[];
  entry?: LibraryEntryInfo;
}

export interface RemoteAssetInfo {
  provider: string;
  remoteId: string;
  name: string;
  author: string;
  pageUrl: string;
  downloadUrl: string;
  format: string;
  category: string;
  tags: string[];
  license: LibraryEntryInfo['license'];
}

export interface ExportCheckInfo {
  ok: boolean;
  commercial: boolean;
  blocked: { assetId: string; name: string; menu: string; reasons: string[] }[];
  qualityWarnings?: {
    assetId: string; name: string; reportHash?: string;
    warnings: { type: string; message: string; severity?: string }[];
    waivers: { id: string; issueType: string; reason: string }[];
  }[];
  licensesManifest: string;
  missing: { assetId: string; reason: string }[];
  referencedCount: number;
}

export interface AssetInfo {
  assetId: string;
  name: string;
  format: string;
  kind: string;
  contentHash: string;
  byteLength: number;
  metadata: Record<string, unknown>;
  dependencies: string[];
  missingDependencies: string[];
  duplicate: boolean;
  importedAt: string;
  source: string;
}

export interface ImportAssetResult {
  ok: boolean;
  format: string;
  errors: string[];
  warnings: string[];
  asset: AssetInfo | null;
}

export function currentActor(): string {
  return actor;
}


// ---- M5 AI world building ----
export interface WorldBlueprintIssue { code: string; severity: string; message: string; refId?: string }
export interface WorldPlanResult {
  ok: boolean; blueprint?: unknown; trace?: { rule: string; detail: string }[];
  warnings?: string[]; planner?: string; error?: string; errorCode?: string; issues?: WorldBlueprintIssue[];
}
export interface WorldPresetInfo {
  id: string; name: string; nameZh: string; description: string; terrainPreset: string; defaultSize: number;
}
export interface WorldVariantResult {
  ok: boolean; seed?: number; blueprint?: unknown; issues?: WorldBlueprintIssue[]; source?: string; error?: string; errorCode?: string;
}
export interface HistoryTimelineEntry {
  seq: number; kind: string; commandId?: string; transactionId?: string; actor: string; type?: string;
  revision?: number; baseRevision?: number; status: 'committed' | 'rejected' | 'undone';
  code?: string; message?: string; ts: number | null; replayed: boolean;
  undoOf?: string; redoOf?: string; resultingStateHash?: string;
  permission?: { action: string; capability: string; epoch: number }; commandTypes?: string[];
}
export interface HistoryTimelineResult { entries: HistoryTimelineEntry[]; total: number; revision: number }

// M18 version management types (mirror @aether/versioning shapes).
export interface VersionInfoResult {
  engine: string;
  sdk: string;
  versionRule: {
    scheme: string;
    featureDigit: number;
    patchDigit: number;
    current: string;
    nextFeature: string;
    nextPatch: string;
    compatibility: {
      sameFeatureLine: string;
      olderFeatureLine: string;
      newerFeatureLine: string;
    };
    rule: string;
  };
  dbSchema: { version: number; supportedVersion: number };
  formats: { formatId: string; domain: string; currentVersion: number; minReadableVersion: number }[];
}
export interface ProjectOpenAssessmentInfo {
  verdict: 'COMPATIBLE' | 'MIGRATION_REQUIRED' | 'INCOMPATIBLE' | 'UNKNOWN_FORMAT';
  basis: string;
  engineLine: {
    verdict: string;
    foundEngineVersion: string | null;
    runningEngineVersion: string;
    foundLine: string | null;
    runningLine: string | null;
    bump: string;
    reason: string;
  } | null;
  sceneFormats: { sceneId: string; assessment: { verdict: string; reason: string } }[];
  reason: string;
}
export interface VersionManifestInfo {
  version: number;
  snapshotId: string;
  label: string;
  kind: string;
  createdAt: string;
  actor: string;
  engineVersion: string;
  parentVersion: number | null;
  scenes: { sceneId: string; stateHash: string; formatVersion: number; revision: number }[];
  assetCount: number;
}
export interface ProjectDiffInfo {
  fromVersion: number;
  toVersion: number;
  scenesAdded: string[];
  scenesRemoved: string[];
  scenesChanged: {
    sceneId: string;
    entitiesAdded: string[];
    entitiesRemoved: string[];
    entitiesChanged: { entityId: string; changedComponents: string[] }[];
    settingsChanged: string[];
    terrainChanged: boolean;
  }[];
  assetsChanged: { logicalName: string; from: { version: number }; to: { version: number } }[];
  identical: boolean;
}
export interface VersionAuditRecord {
  seq: number;
  ts: string;
  actor: string;
  action: string;
  subject: string;
  fromVersion: string | number | null;
  toVersion: string | number | null;
  basis: string;
}
export interface RollbackResultInfo {
  ok: boolean;
  targetVersion: number;
  preservedVersion: number;
  resultVersion?: number;
  restoredScenes: string[];
  failedScenes: { sceneId: string; code: string; message: string }[];
  message: string;
}
export interface BackupManifestInfo {
  backupId: string;
  backupNumber: number;
  kind: 'full' | 'pre-restore';
  label: string;
  createdAt: string;
  actor: string;
  engineVersion: string;
  partial: boolean;
  skippedScenes: { sceneId: string; reason: string }[];
  versionRef: { version: number; snapshotId: string } | null;
  scenes: { sceneId: string; revision: number; stateHash: string; permissionEpoch: number }[];
  auditChain: { count: number; headHash: string };
  logicalBytes: number;
  storedBytes: number;
  dedupedBytes: number;
}
export interface BackupListEntryInfo {
  backupId: string;
  manifest?: BackupManifestInfo;
  corrupt?: string;
}
export interface RestoreJournalInfo {
  restoreId: string;
  backupId: string;
  actor: string;
  phase: string;
  startedAt: string;
}
export interface BackupVerifyInfo {
  ok: boolean;
  backupId: string;
  errors: string[];
  scenes: { sceneId: string; ok: boolean; revision?: number; stateHash?: string; errors: string[] }[];
  auditChainOk: boolean;
  compat: ProjectOpenAssessmentInfo | null;
}
export interface BackupSceneOutcomeInfo {
  sceneId: string;
  status: 'restored' | 'failed' | 'skipped-verified';
  revision?: number;
  stateHash?: string;
  permissionEpochBefore?: number;
  permissionEpochAfter?: number;
  tombstonesApplied: { actor: string; capability: string; epoch: number }[];
  grantsAfterBackupNotRestored: { actor: string; capability: string }[];
  error?: string;
}
export interface BackupRestoreInfo {
  ok: boolean;
  backupId: string;
  restoreId: string;
  mode: 'in-place' | 'fresh';
  recoveryPointBackupId: string | null;
  recoveryPointSkipped: { sceneId: string; reason: string }[];
  scenes: BackupSceneOutcomeInfo[];
  scenesNotInBackup: string[];
  resultVersion?: number;
  message: string;
}
export interface BackupDrillInfo {
  ok: boolean;
  backupId: string;
  verify: BackupVerifyInfo;
  scenes: { sceneId: string; ok: boolean; revision?: number; stateHash?: string; error?: string }[];
  message: string;
}
export interface BackupPruneInfo {
  ok: boolean;
  deletedBackups: string[];
  keptBackups: string[];
  gcBlobs: number;
  freedBytes: number;
  message: string;
}
export interface WorldValidateResult { ok: boolean; issues: WorldBlueprintIssue[]; error?: string }
export interface WorldAssetReport {
  generated: { assetId: string; generator: string; name: string }[];
  libraryUsed: { assetId: string; name: string; menu: string }[];
  excluded: { assetId: string; name: string; menu: string; reason: string }[];
  fallbacks: string[];
  qualityRejected: { subject: string; errors: string[] }[];
}
export interface WorldGenerationReport {
  blueprintId: string; blueprintVersion: number; blueprintHash: string; transactionId: string;
  revision: number; sceneHash: string; commandCount: number; entityCount: number;
  counts: { buildings: number; vegetation: number; rocks: number; roads: number; bridges: number; pois: number };
  assetReport: WorldAssetReport; warnings: string[];
}
export interface WorldGenerateResult { ok: boolean; report?: WorldGenerationReport; error?: string; errorCode?: string; issues?: WorldBlueprintIssue[] }
export interface WorldQualityIssue {
  issueId: string; type: string; severity: string; objectId: string;
  measured: Record<string, number>; evidence: string;
  fix: { kind: string; autoFixable: boolean; description: string };
}
export interface WorldQualityResult {
  ok: boolean;
  report: {
    revision: number; sceneHash: string; issueCount: number;
    byType: Record<string, number>; bySeverity: Record<string, number>; fixableCount: number;
    config: Record<string, number>; diagnosticsHash: string; reportHash: string;
    issues: WorldQualityIssue[];
  };
}
export interface WorldRepairResult {
  ok: boolean; authorized: boolean; fixedCount: number;
  rejected: { issueId: string; code: string; reason: string }[];
  before: { issueCount: number; reportHash: string }; after: { issueCount: number; reportHash: string };
  revision: number; sceneHash: string;
}
export interface WorldBlueprintInfo { blueprintId: string; version: number; name: string; contentHash: string; savedAt: string }
export interface WorldAgentManifest { requirementId: string; text: string; seed: number; mode: string; requestHash: string; createdAt: string }
