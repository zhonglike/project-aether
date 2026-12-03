// Editor store: read-only mirror of authoritative scene state.
// The mirror applies server deltas; it never writes project files directly.
import { create } from 'zustand';
import { applyDelta, emptyScene, newUuid, type SceneData } from '@aether/engine-core';
import { apiClient, currentActor, type AssetInfo, type Project, type SceneInfo, type SubmitResult } from './api.js';

interface EditorState {
  ready: boolean;
  projects: Project[];
  scenes: SceneInfo[];
  projectId: string | null;
  sceneId: string | null;
  mirror: SceneData | null;
  revision: number;
  writeBlocked: boolean;
  writeBlockedReason: string;
  lastResult: string;
  selectedEntityId: string | null;
  assets: AssetInfo[];
  brush: { enabled: boolean; mode: string; radius: number; strength: number; paintLayer: number; painting: boolean };

  init: () => Promise<void>;
  createProject: (name: string) => Promise<void>;
  selectProject: (id: string) => Promise<void>;
  createScene: (name: string) => Promise<void>;
  openScene: (id: string) => Promise<void>;
  closeScene: () => Promise<void>;
  syncMirror: () => Promise<void>;
  submit: (type: string, params: Record<string, unknown>) => Promise<SubmitResult>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  selectEntity: (id: string | null) => void;
  refreshAssets: () => Promise<void>;
  importAssetFile: (file: File) => Promise<void>;
  placeAsset: (asset: AssetInfo) => Promise<void>;
  setBrush: (patch: Partial<EditorState['brush']>) => void;
  scatterVegetation: (seed: number) => Promise<number>;
}

export const useEditor = create<EditorState>((set, get) => ({
  ready: false,
  projects: [],
  scenes: [],
  projectId: null,
  sceneId: null,
  mirror: null,
  revision: 0,
  writeBlocked: false,
  writeBlockedReason: '',
  lastResult: '',
  selectedEntityId: null,
  assets: [],
  brush: { enabled: false, mode: 'raise', radius: 10, strength: 2, paintLayer: 0, painting: false },

  init: async () => {
    const { projects } = await apiClient.listProjects();
    set({ projects, ready: true });
  },
  createProject: async (name) => {
    const p = await apiClient.createProject(name);
    set({ projects: [...get().projects, p] });
    await get().selectProject(p.id);
  },
  selectProject: async (id) => {
    const { scenes } = await apiClient.listScenes(id);
    set({ projectId: id, scenes, sceneId: null, mirror: null });
  },
  createScene: async (name) => {
    const pid = get().projectId;
    if (!pid) return;
    const s = await apiClient.createScene(pid, name);
    await get().selectProject(pid);
    await get().openScene(s.id);
  },
  openScene: async (id) => {
    const status = await apiClient.openScene(id);
    const { state, revision } = await apiClient.state(id);
    set({
      sceneId: id,
      mirror: state as SceneData,
      revision,
      writeBlocked: Boolean(status['writeBlocked']),
      writeBlockedReason: String(status['writeBlockedReason'] ?? ''),
      lastResult: `已打开场景（修订 ${revision}）`,
    });
    await get().refreshAssets().catch(() => undefined);
  },
  closeScene: async () => {
    const id = get().sceneId;
    if (!id) return;
    await apiClient.checkpoint(id).catch(() => undefined);
    await apiClient.closeScene(id);
    set({ sceneId: null, mirror: null, revision: 0, lastResult: '场景已保存并关闭' });
  },
  syncMirror: async () => {
    const { sceneId, revision, mirror } = get();
    if (!sceneId || !mirror) return;
    const res = await apiClient.changes(sceneId, revision);
    if (res.resyncRequired && res.state) {
      set({ mirror: res.state as SceneData, revision: res.revision });
      return;
    }
    let next = mirror;
    for (const c of res.changes) next = applyDelta(next, c.delta as never);
    if (res.changes.length > 0) set({ mirror: next, revision: res.revision });
    const status = await apiClient.status(sceneId).catch(() => null);
    if (status) {
      set({ writeBlocked: Boolean(status['writeBlocked']), writeBlockedReason: String(status['writeBlockedReason'] ?? '') });
    }
  },
  submit: async (type, params) => {
    const { sceneId, revision } = get();
    if (!sceneId) throw new Error('no scene open');
    const command = { commandId: newUuid(), actor: currentActor(), baseRevision: revision, type, params };
    let result = await apiClient.submit(sceneId, command);
    if (result.status === 'rejected' && result.code === 'RESYNC_REQUIRED') {
      await get().syncMirror();
      result = await apiClient.submit(sceneId, { ...command, baseRevision: get().revision });
    }
    set({ lastResult: result.status === 'committed' ? `已提交（修订 ${result.revision}）` : `已拒绝：${result.code} ${result.message ?? ''}` });
    await get().syncMirror();
    return result;
  },
  undo: async () => {
    const { sceneId } = get();
    if (!sceneId) return;
    const r = await apiClient.undo(sceneId);
    set({ lastResult: r.status === 'committed' ? '撤销成功' : `撤销被拒：${r.code}` });
    await get().syncMirror();
  },
  redo: async () => {
    const { sceneId } = get();
    if (!sceneId) return;
    const r = await apiClient.redo(sceneId);
    set({ lastResult: r.status === 'committed' ? '重做成功' : `重做被拒：${r.code}` });
    await get().syncMirror();
  },
  selectEntity: (id) => set({ selectedEntityId: id }),

  refreshAssets: async () => {
    const { sceneId } = get();
    if (!sceneId) return;
    const { assets } = await apiClient.listAssets(sceneId);
    set({ assets });
  },

  importAssetFile: async (file) => {
    const { sceneId } = get();
    if (!sceneId) return;
    const buf = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < buf.length; i += CHUNK) {
      binary += String.fromCharCode(...buf.subarray(i, i + CHUNK));
    }
    const result = await apiClient.importAsset(sceneId, file.name, btoa(binary));
    if (result.ok && result.asset) {
      set({ lastResult: `资产已导入：${result.asset.name}（${result.format}${result.asset.duplicate ? '，重复内容' : ''}）` });
      await get().refreshAssets();
    } else {
      set({ lastResult: `资产导入被拒：${result.errors.join('；')}` });
    }
  },

  placeAsset: async (asset) => {
    const { selectedEntityId } = get();
    if (!selectedEntityId) {
      set({ lastResult: '先在层级里选中一个实体再放置资产' });
      return;
    }
    await get().submit('asset.place', { entityId: selectedEntityId, assetId: asset.assetId, contentHash: asset.contentHash });
  },
  setBrush: (patch) => set({ brush: { ...get().brush, ...patch } }),
  scatterVegetation: async (seed) => {
    const { mirror, sceneId, revision } = get();
    const grid = mirror?.terrain.grid;
    if (!grid || !sceneId) return 0;
    const { scatter } = await import('@aether/terrain/browser');
    const placements = scatter(grid, seed);
    if (placements.length === 0) return 0;
    // One atomic transaction: all placements commit or none do; a single
    // Undo removes the whole scatter.
    const commands: Record<string, unknown>[] = [];
    placements.forEach((p, i) => {
      const id = newUuid();
      commands.push({ type: 'entity.create', params: { entityId: id, name: `${p.kind}-${i}` } });
      commands.push({
        type: 'component.set',
        params: {
          entityId: id, componentType: 'Transform',
          fields: { position: { x: p.x, y: p.y, z: p.z }, rotation: { x: 0, y: (p.rotationY * 180) / Math.PI, z: 0 }, scale: { x: p.scale, y: p.scale, z: p.scale } },
        },
      });
      commands.push({
        type: 'component.set',
        params: { entityId: id, componentType: 'MeshRenderer', fields: { primitive: p.kind, material: p.kind === 'rock' ? 'stone' : 'default' } },
      });
      commands.push({
        type: 'component.set',
        params: { entityId: id, componentType: 'Collider', fields: { shape: p.kind === 'tree' ? 'capsule' : 'sphere', size: { x: 0.6, y: p.kind === 'tree' ? 2.4 : 0.8, z: 0.6 } } },
      });
    });
    const result = await apiClient.submitTransaction(sceneId, {
      transactionId: newUuid(), actor: currentActor(), baseRevision: revision, commands,
    });
    set({ lastResult: result.status === 'committed' ? `散布 ${placements.length} 个物件（修订 ${result.revision}）` : `散布被拒：${result.code}` });
    await get().syncMirror();
    return result.status === 'committed' ? placements.length : 0;
  },
}));

export function blankSceneForTest(): SceneData {
  return emptyScene('x', 'x');
}
