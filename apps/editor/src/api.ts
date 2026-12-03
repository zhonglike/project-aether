// Backend API client. Token comes from the dev session endpoint (localhost
// dev only); actor is bound server-side from the authenticated session.
export interface Project { id: string; name: string }
export interface SceneInfo { id: string; project_id: string; name: string }
export interface SubmitResult { status: string; revision?: number; code?: string; message?: string; commandId: string }

let token = '';
let actor = 'owner';

export async function initSession(): Promise<void> {
  const res = await fetch('/api/dev/session');
  if (!res.ok) throw new Error('无法获取开发会话（后端未启动？）');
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
};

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
