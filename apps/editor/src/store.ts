// Editor store: read-only mirror of authoritative scene state.
// The mirror applies server deltas; it never writes project files directly.
import { create } from 'zustand';
import { t, useI18n } from '@aether/editor-ui';
import { applyDelta, builtinRegistry, emptyScene, newUuid, type SceneData } from '@aether/engine-core';
import { apiClient, currentActor, type AssetInfo, type Project, type SceneInfo, type SubmitResult } from './api.js';
import { applyToPoint, compose, decompose, hasShear, invert, multiply, snapValue, worldMatrixOf } from './transformMath.js';
import { describeBatchDelete, planBatchDelete, type BatchDeleteReport } from './batchDelete.js';

export type WorldTool = 'road' | 'river' | 'bridge' | 'lake' | null;
export type GizmoMode = 'translate' | 'rotate' | 'scale';
export type EditorMode = 'developer' | 'player';
export interface TransformValue { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number } }

export function entityTransform(e: { components: Record<string, Record<string, unknown>> }): TransformValue {
  const t = e.components['Transform'] ?? {};
  const v = (k: string, d: { x: number; y: number; z: number }) => {
    const o = t[k] as { x?: number; y?: number; z?: number } | undefined;
    return { x: o?.x ?? d.x, y: o?.y ?? d.y, z: o?.z ?? d.z };
  };
  return { position: v('position', { x: 0, y: 0, z: 0 }), rotation: v('rotation', { x: 0, y: 0, z: 0 }), scale: v('scale', { x: 1, y: 1, z: 1 }) };
}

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
  /** True when lastResult reports a rejection (structured; UI must not sniff message text). */
  lastResultRejected: boolean;
  /** Structured report of the last batch delete (M9-T36): deleted/skipped/failed kept distinct. */
  lastBatchDelete: BatchDeleteReport | null;
  selectedEntityId: string | null;
  selectedIds: string[];
  mode: EditorMode;
  gizmoMode: GizmoMode;
  gizmoSpace: 'world' | 'local';
  gizmoPivot: 'center' | 'pivot';
  gizmoWarning: string | null;
  snap: { enabled: boolean; grid: number; angle: number; scale: number };
  gizmoPreview: Record<string, TransformValue> | null;
  hiddenLayers: string[];
  assets: AssetInfo[];
  brush: { enabled: boolean; mode: string; radius: number; strength: number; paintLayer: number; painting: boolean };
  worldTool: { tool: WorldTool; points: { x: number; z: number }[]; width: number; surface: string };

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
  selectEntity: (id: string | null, additive?: boolean) => void;
  setSelection: (ids: string[]) => void;
  setMode: (m: EditorMode) => void;
  setGizmoMode: (m: GizmoMode) => void;
  setGizmoSpace: (s: 'world' | 'local') => void;
  setGizmoPivot: (p: 'center' | 'pivot') => void;
  setSnap: (patch: Partial<EditorState['snap']>) => void;
  submitTransaction: (commands: { type: string; params: Record<string, unknown> }[]) => Promise<SubmitResult>;
  commitTransforms: (items: { entityId: string; transform: TransformValue }[]) => Promise<SubmitResult>;
  beginGizmo: () => void;
  updateGizmo: (preview: Record<string, TransformValue>) => void;
  cancelGizmo: () => void;
  commitGizmo: () => Promise<SubmitResult | null>;
  setEntityFlags: (ids: string[], flags: { visible?: boolean; locked?: boolean; layer?: string }) => Promise<SubmitResult>;
  groupSelected: (name?: string) => Promise<SubmitResult | null>;
  ungroupSelected: () => Promise<SubmitResult | null>;
  reparentSelected: (parentId: string | null) => Promise<SubmitResult>;
  toggleLayerView: (layer: string) => void;
  setComponentField: (ids: string[], componentType: string, field: string, value: unknown) => Promise<SubmitResult>;
  addComponent: (ids: string[], componentType: string) => Promise<SubmitResult>;
  removeComponent: (ids: string[], componentType: string) => Promise<SubmitResult>;
  duplicateSelected: () => Promise<SubmitResult | null>;
  deleteSelected: () => Promise<SubmitResult | null>;
  alignSelected: (axis: 'x' | 'y' | 'z', mode: 'min' | 'center' | 'max') => Promise<SubmitResult | null>;
  definePrefab: (sourceEntityId: string, name: string) => Promise<SubmitResult>;
  instantiatePrefab: (prefabId: string) => Promise<SubmitResult>;
  updatePrefab: (prefabId: string, sourceEntityId: string) => Promise<SubmitResult>;
  deletePrefab: (prefabId: string) => Promise<SubmitResult>;
  revertPrefabOverride: (instanceId: string, localId: string, componentType?: string, field?: string) => Promise<SubmitResult>;
  setSceneSetting: (key: string, value: unknown) => Promise<SubmitResult>;
  savePreset: (name: string) => Promise<SubmitResult>;
  applyPreset: (presetId: string) => Promise<SubmitResult>;
  deletePreset: (presetId: string) => Promise<SubmitResult>;
  importSceneConfig: (config: { settings?: unknown; entities?: unknown }) => Promise<SubmitResult>;
  installMod: (manifest: Record<string, unknown>) => Promise<SubmitResult>;
  setModEnabled: (modId: string, enabled: boolean) => Promise<SubmitResult>;
  uninstallMod: (modId: string) => Promise<SubmitResult>;
  instantiateModTemplate: (modId: string, templateName: string) => Promise<SubmitResult>;
  refreshAssets: () => Promise<void>;
  importAssetFile: (file: File) => Promise<void>;
  placeAsset: (asset: AssetInfo) => Promise<void>;
  setBrush: (patch: Partial<EditorState['brush']>) => void;
  setWorldTool: (patch: Partial<EditorState['worldTool']>) => void;
  addWorldPoint: (p: { x: number; z: number }) => void;
  finishWorldPath: () => Promise<boolean>;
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
  lastResultRejected: false,
  lastBatchDelete: null,
  selectedEntityId: null,
  selectedIds: [],
  mode: 'developer',
  gizmoMode: 'translate',
  gizmoSpace: 'world',
  gizmoPivot: 'center',
  gizmoWarning: null,
  snap: { enabled: true, grid: 0.5, angle: 15, scale: 0.1 },
  gizmoPreview: null,
  hiddenLayers: [],
  assets: [],
  brush: { enabled: false, mode: 'raise', radius: 10, strength: 2, paintLayer: 0, painting: false },
  worldTool: { tool: null, points: [], width: 5, surface: 'dirt' },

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
      selectedEntityId: null,
      selectedIds: [],
      gizmoPreview: null,
      lastResult: t('ed.storets.eb2f70', { a0: revision }),
    });
    await get().refreshAssets().catch(() => undefined);
  },
  closeScene: async () => {
    const id = get().sceneId;
    if (!id) return;
    await apiClient.checkpoint(id).catch(() => undefined);
    await apiClient.closeScene(id);
    set({ sceneId: null, mirror: null, revision: 0, lastResult: t('ed.storets.49f867') });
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
    if (get().mode === 'player') {
      const rejected: SubmitResult = { status: 'rejected', code: 'PLAYER_MODE', message: 'player mode cannot reach edit commands', commandId: '' };
      set({ lastResult: t('ed.storets.069a75'), lastResultRejected: true });
      return rejected;
    }
    const command = { commandId: newUuid(), actor: currentActor(), baseRevision: revision, type, params };
    let result = await apiClient.submit(sceneId, command);
    if (result.status === 'rejected' && result.code === 'RESYNC_REQUIRED' || result.code === 'CONFLICT') {
      await get().syncMirror();
      result = await apiClient.submit(sceneId, { ...command, baseRevision: get().revision });
    }
    set({ lastResult: result.status === 'committed' ? t('ed.storets.b9ccab', { a0: result.revision }) : t('ed.storets.9999ff', { a0: result.code, a1: result.message ?? '' }), lastResultRejected: result.status !== 'committed' });
    await get().syncMirror();
    return result;
  },
  undo: async () => {
    if (get().mode === 'player') { set({ lastResult: t('ed.storets.82ae39'), lastResultRejected: true }); return; }
    const { sceneId } = get();
    if (!sceneId) return;
    const r = await apiClient.undo(sceneId);
    set({ lastResult: r.status === 'committed' ? t('ed.storets.9656a4') : t('ed.storets.19b827', { a0: r.code }), lastResultRejected: r.status !== 'committed' });
    await get().syncMirror();
  },
  redo: async () => {
    if (get().mode === 'player') { set({ lastResult: t('ed.storets.cd6d6c'), lastResultRejected: true }); return; }
    const { sceneId } = get();
    if (!sceneId) return;
    const r = await apiClient.redo(sceneId);
    set({ lastResult: r.status === 'committed' ? t('ed.storets.110aac') : t('ed.storets.640447', { a0: r.code }), lastResultRejected: r.status !== 'committed' });
    await get().syncMirror();
  },
  selectEntity: (id, additive = false) => {
    if (id === null) { set({ selectedEntityId: null, selectedIds: [] }); return; }
    if (additive) {
      const cur = get().selectedIds;
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
      set({ selectedIds: next, selectedEntityId: next.length > 0 ? next[next.length - 1]! : null });
    } else {
      set({ selectedEntityId: id, selectedIds: [id] });
    }
  },
  setSelection: (ids) => set({ selectedIds: [...ids], selectedEntityId: ids.length > 0 ? ids[ids.length - 1]! : null }),
  setMode: (m) => set({ mode: m, gizmoPreview: null, lastResult: m === 'player' ? t('ed.storets.349c82') : t('ed.storets.8426d2') }),
  setGizmoMode: (m) => set({ gizmoMode: m }),
  setGizmoSpace: (gizmoSpace) => set({ gizmoSpace }),
  setGizmoPivot: (gizmoPivot) => set({ gizmoPivot }),
  setSnap: (patch) => set({ snap: { ...get().snap, ...patch } }),
  submitTransaction: async (commands) => {
    const { sceneId, revision } = get();
    if (!sceneId) throw new Error('no scene open');
    if (get().mode === 'player') {
      const rejected: SubmitResult = { status: 'rejected', code: 'PLAYER_MODE', message: 'player mode cannot reach edit commands', commandId: '' };
      set({ lastResult: t('ed.storets.069a75'), lastResultRejected: true });
      return rejected;
    }
    let result = await apiClient.submitTransaction(sceneId, {
      transactionId: newUuid(), actor: currentActor(), baseRevision: revision, commands,
    });
    if (result.status === 'rejected' && result.code === 'RESYNC_REQUIRED' || result.code === 'CONFLICT') {
      await get().syncMirror();
      result = await apiClient.submitTransaction(sceneId, {
        transactionId: newUuid(), actor: currentActor(), baseRevision: get().revision, commands,
      });
    }
    set({ lastResult: result.status === 'committed' ? t('ed.storets.d113f6', { a0: result.revision }) : t('ed.storets.56920a', { a0: result.code, a1: result.message ?? '' }), lastResultRejected: result.status !== 'committed' });
    await get().syncMirror();
    return result;
  },
  commitTransforms: async (items) => {
    const mirror = get().mirror;
    const usable = items.filter((i) => mirror?.entities[i.entityId] && mirror.entities[i.entityId]!['locked'] !== true);
    const skipped = items.length - usable.length;
    if (usable.length === 0) {
      const rejected: SubmitResult = { status: 'rejected', code: 'VALIDATION', message: 'no editable entities (locked or missing)', commandId: '' };
      set({ lastResult: t('ed.storets.72df10'), lastResultRejected: true });
      return rejected;
    }
    // World-geometry entities (Road/River/Bridge) keep geometry in component
    // world coordinates; Transform is an anchor. A gizmo/align move therefore
    // translates the component geometry by the world delta (same transaction),
    // keeping renderer, audit and terrain pads consistent.
    const cmds: { type: string; params: Record<string, unknown> }[] = [];
    for (const i of usable) {
      const e = mirror!.entities[i.entityId]!;
      const pathComp = e.components['Bridge'] ? 'Bridge' : e.components['Road'] ? 'Road' : e.components['River'] ? 'River' : null;
      if (!pathComp) {
        cmds.push({ type: 'component.set', params: { entityId: i.entityId, componentType: 'Transform', fields: { position: i.transform.position, rotation: i.transform.rotation, scale: i.transform.scale } } });
        continue;
      }
      const oldWorld = worldMatrixOf(i.entityId, mirror!.entities, entityTransform);
      const parentWorld = e.parentId ? worldMatrixOf(e.parentId, mirror!.entities, entityTransform) : null;
      const newWorld = parentWorld ? multiply(parentWorld, compose(i.transform)) : compose(i.transform);
      const delta = multiply(newWorld, invert(oldWorld));
      const movePt = (p: { x: number; z: number }) => { const w = applyToPoint(delta, { x: p.x, y: 0, z: p.z }); return { x: w.x, z: w.z }; };
      const comp = e.components[pathComp]!;
      if (pathComp === 'Bridge') {
        const from = comp['from'] as { x: number; z: number };
        const to = comp['to'] as { x: number; z: number };
        const deck = comp['deckHeight'] as number;
        const deckY = applyToPoint(delta, { x: from.x, y: deck, z: from.z }).y;
        cmds.push({ type: 'component.set', params: { entityId: i.entityId, componentType: 'Bridge', fields: { from: movePt(from), to: movePt(to), deckHeight: deckY } } });
      } else {
        const pts = (comp['points'] ?? []) as { x: number; z: number }[];
        cmds.push({ type: 'component.set', params: { entityId: i.entityId, componentType: pathComp, fields: { points: pts.map(movePt) } } });
      }
      cmds.push({ type: 'component.set', params: { entityId: i.entityId, componentType: 'Transform', fields: { position: i.transform.position, rotation: i.transform.rotation, scale: i.transform.scale } } });
    }
    const r = await get().submitTransaction(cmds);
    if (skipped > 0 && r.status === 'committed') set({ lastResult: t('ed.storets.f454ae', { a0: skipped, a1: r.revision }) });
    return r;
  },
  beginGizmo: () => set({ gizmoPreview: {} }),
  updateGizmo: (preview) => set({ gizmoPreview: preview }),
  cancelGizmo: () => set({ gizmoPreview: null, lastResult: t('ed.storets.dfa76e') }),
  setEntityFlags: async (ids, flags) => {
    const usable = ids.filter((id) => get().mirror?.entities[id]);
    if (usable.length === 0) return { status: 'rejected', code: 'VALIDATION', message: 'no entities', commandId: '' };
    if (usable.length === 1) return get().submit('entity.setFlags', { entityId: usable[0], ...flags });
    return get().submitTransaction(usable.map((id) => ({ type: 'entity.setFlags', params: { entityId: id, ...flags } })));
  },
  groupSelected: async (name = 'Group') => {
    const { selectedIds, mirror } = get();
    if (!mirror || selectedIds.length === 0) return null;
    const groupId = newUuid();
    const parentId = mirror.entities[selectedIds[0]!]?.parentId ?? null;
    const commands: { type: string; params: Record<string, unknown> }[] = [
      { type: 'entity.create', params: { entityId: groupId, name, parentId, tags: ['group'] } },
      ...selectedIds.map((id) => ({ type: 'entity.setParent', params: { entityId: id, parentId: groupId } })),
    ];
    const r = await get().submitTransaction(commands);
    if (r.status === 'committed') get().setSelection([groupId]);
    return r;
  },
  ungroupSelected: async () => {
    const { selectedIds, mirror } = get();
    if (!mirror || selectedIds.length === 0) return null;
    const commands: { type: string; params: Record<string, unknown> }[] = [];
    for (const id of selectedIds) {
      const e = mirror.entities[id];
      if (!e) continue;
      const children = Object.values(mirror.entities).filter((c) => c.parentId === id);
      for (const c of children) commands.push({ type: 'entity.setParent', params: { entityId: c.id, parentId: e.parentId } });
      commands.push({ type: 'entity.delete', params: { entityId: id } });
    }
    if (commands.length === 0) return null;
    const r = await get().submitTransaction(commands);
    if (r.status === 'committed') get().setSelection([]);
    return r;
  },
  reparentSelected: async (parentId) => {
    const { selectedIds } = get();
    if (selectedIds.length === 0) return { status: 'rejected', code: 'VALIDATION', message: 'no selection', commandId: '' };
    if (selectedIds.length === 1) return get().submit('entity.setParent', { entityId: selectedIds[0], parentId });
    return get().submitTransaction(selectedIds.map((id) => ({ type: 'entity.setParent', params: { entityId: id, parentId } })));
  },
  setComponentField: async (ids, componentType, field, value) => {
    // Local schema validation first: invalid values never reach the pipeline.
    const errors = builtinRegistry().validate(componentType, { [field]: value });
    if (errors.length > 0) {
      const rejected: SubmitResult = { status: 'rejected', code: 'VALIDATION', message: errors.join('; '), commandId: '' };
      set({ lastResult: t('ed.storets.d9c93e', { a0: errors.join('; ') }), lastResultRejected: true });
      return rejected;
    }
    const usable = ids.filter((id) => get().mirror?.entities[id]);
    if (usable.length === 0) return { status: 'rejected', code: 'VALIDATION', message: 'no entities', commandId: '' };
    // Prefab members edit through prefab.setOverride so overrides are recorded.
    const toCommand = (id: string): { type: string; params: Record<string, unknown> } => {
      const pm = get().mirror!.entities[id]!.components['PrefabMember'];
      if (pm) return { type: 'prefab.setOverride', params: { instanceId: pm['instanceId'], localId: pm['localId'], componentType, field, value } };
      return { type: 'component.set', params: { entityId: id, componentType, fields: { [field]: value } } };
    };
    if (usable.length === 1) { const c = toCommand(usable[0]!); return get().submit(c.type, c.params); }
    return get().submitTransaction(usable.map(toCommand));
  },
  addComponent: async (ids, componentType) => {
    const usable = ids.filter((id) => get().mirror?.entities[id] && !get().mirror!.entities[id]!.components[componentType]);
    if (usable.length === 0) return { status: 'rejected', code: 'VALIDATION', message: 'component already present or no entities', commandId: '' };
    const fields = builtinRegistry().create(componentType);
    if (usable.length === 1) return get().submit('component.set', { entityId: usable[0], componentType, fields });
    return get().submitTransaction(usable.map((id) => ({ type: 'component.set', params: { entityId: id, componentType, fields } })));
  },
  removeComponent: async (ids, componentType) => {
    const usable = ids.filter((id) => get().mirror?.entities[id]?.components[componentType]);
    if (usable.length === 0) return { status: 'rejected', code: 'VALIDATION', message: 'component absent', commandId: '' };
    if (usable.length === 1) return get().submit('component.remove', { entityId: usable[0], componentType });
    return get().submitTransaction(usable.map((id) => ({ type: 'component.remove', params: { entityId: id, componentType } })));
  },
  duplicateSelected: async () => {
    const { selectedIds, mirror } = get();
    if (!mirror || selectedIds.length === 0) return null;
    const selected = new Set(selectedIds);
    // Roots only: skip entities whose ancestor is also selected.
    const isDescendantOfSelected = (id: string): boolean => {
      let cur = mirror.entities[id]?.parentId ?? null;
      while (cur) { if (selected.has(cur)) return true; cur = mirror.entities[cur]?.parentId ?? null; }
      return false;
    };
    const roots = selectedIds.filter((id) => mirror.entities[id] && !isDescendantOfSelected(id));
    const commands: { type: string; params: Record<string, unknown> }[] = [];
    const newRoots: string[] = [];
    const cloneSubtree = (srcId: string, newParentId: string | null, isRoot: boolean) => {
      const src = mirror.entities[srcId]!;
      const newId = newUuid();
      if (isRoot) newRoots.push(newId);
      const components = structuredClone(src.components);
      if (isRoot && components['Transform']) {
        const tr = components['Transform'] as { position?: { x: number; y: number; z: number } };
        if (tr.position) tr.position = { ...tr.position, x: tr.position.x + 1 };
      }
      commands.push({
        type: 'entity.create',
        params: { entityId: newId, name: isRoot ? t('ed.storets.eb9de5', { a0: src.name }) : src.name, parentId: newParentId, tags: [...src.tags], components },
      });
      for (const child of Object.values(mirror.entities)) {
        if (child.parentId === srcId) cloneSubtree(child.id, newId, false);
      }
    };
    for (const id of roots) cloneSubtree(id, mirror.entities[id]!.parentId, true);
    const r = await get().submitTransaction(commands);
    if (r.status === 'committed') get().setSelection(newRoots);
    return r;
  },
  deleteSelected: async () => {
    const { selectedIds, mirror } = get();
    if (!mirror || selectedIds.length === 0) return null;
    // M9-T36 five rules: locked objects are filtered before the transaction
    // is built and reported per id with reason; the rest go in ONE atomic
    // transaction; any failure rolls back everything; the report keeps
    // deleted / skipped / failed distinct; Undo restores only the deleted.
    const plan = planBatchDelete(selectedIds, mirror.entities);
    if (plan.deleteIds.length === 0) {
      const report: BatchDeleteReport = { deleted: [], skipped: plan.skipped };
      set({ lastBatchDelete: report, lastResult: describeBatchDelete(report), lastResultRejected: !!report.failed });
      return { status: 'rejected', code: 'VALIDATION', message: 'all selected skipped (locked/missing/blocked)', commandId: '' };
    }
    const r = await get().submitTransaction(plan.deleteIds.map((id) => ({ type: 'entity.delete', params: { entityId: id } })));
    if (r.status === 'committed') {
      const report: BatchDeleteReport = { deleted: plan.deleteIds, skipped: plan.skipped };
      get().setSelection([]);
      set({ lastBatchDelete: report, lastResult: describeBatchDelete(report), lastResultRejected: !!report.failed });
    } else {
      const report: BatchDeleteReport = {
        deleted: [], skipped: plan.skipped,
        failed: { code: r.code ?? 'UNKNOWN', message: r.message ?? '' },
      };
      set({ lastBatchDelete: report, lastResult: describeBatchDelete(report), lastResultRejected: !!report.failed });
    }
    return r;
  },
  alignSelected: async (axis, mode) => {
    const { selectedIds, mirror, snap } = get();
    if (!mirror || selectedIds.length < 2) return null;
    const usable = selectedIds.filter((id) => mirror.entities[id] && mirror.entities[id]!['locked'] !== true);
    if (usable.length < 2) return null;
    const worldPos = new Map<string, { x: number; y: number; z: number }>();
    for (const id of usable) {
      const m = worldMatrixOf(id, mirror.entities, entityTransform);
      worldPos.set(id, { x: m[12]!, y: m[13]!, z: m[14]! });
    }
    const values = usable.map((id) => worldPos.get(id)![axis]);
    const target = mode === 'min' ? Math.min(...values) : mode === 'max' ? Math.max(...values)
      : values.reduce((a, b) => a + b, 0) / values.length;
    const snapped = snap.enabled ? snapValue(target, snap.grid) : target;
    const items = usable.map((id) => {
      const e = mirror.entities[id]!;
      const world = worldMatrixOf(id, mirror.entities, entityTransform);
      const delta = snapped - worldPos.get(id)![axis];
      const shifted = [...world];
      const idx = axis === 'x' ? 12 : axis === 'y' ? 13 : 14;
      shifted[idx] = shifted[idx]! + delta;
      const parentWorld = e.parentId ? worldMatrixOf(e.parentId, mirror.entities, entityTransform) : null;
      const local = parentWorld ? decompose(multiply(invert(parentWorld), shifted)) : decompose(shifted);
      return { entityId: id, transform: local };
    });
    return get().commitTransforms(items);
  },
  definePrefab: async (sourceEntityId, name) => {
    const prefabId = `pf-${newUuid().slice(0, 8)}`;
    return get().submit('prefab.define', { prefabId, name, sourceEntityId });
  },
  instantiatePrefab: async (prefabId) => {
    const instanceId = `inst-${newUuid().slice(0, 8)}`;
    const sel = get().selectedEntityId;
    const pos = sel && get().mirror?.entities[sel] ? entityTransform(get().mirror!.entities[sel]!).position : { x: 0, y: 0, z: 0 };
    const r = await get().submit('prefab.instantiate', { prefabId, instanceId, position: { x: pos.x + 2, y: pos.y, z: pos.z } });
    if (r.status === 'committed') get().setSelection([instanceId]);
    return r;
  },
  updatePrefab: async (prefabId, sourceEntityId) => get().submit('prefab.update', { prefabId, sourceEntityId }),
  deletePrefab: async (prefabId) => get().submit('prefab.delete', { prefabId }),
  revertPrefabOverride: async (instanceId, localId, componentType, field) =>
    get().submit('prefab.revertOverride', { instanceId, localId, ...(componentType ? { componentType } : {}), ...(field ? { field } : {}) }),
  setSceneSetting: async (key, value) => get().submit('scene.setSetting', { key, value }),
  savePreset: async (name) => get().submit('preset.save', { presetId: `preset-${newUuid().slice(0, 8)}`, name }),
  applyPreset: async (presetId) => get().submit('preset.apply', { presetId }),
  deletePreset: async (presetId) => get().submit('preset.delete', { presetId }),
  importSceneConfig: async (config) => get().submit('scene.importConfig', { config }),
  installMod: async (manifest) => get().submit('mod.install', { manifest }),
  setModEnabled: async (modId, enabled) => get().submit('mod.setEnabled', { modId, enabled }),
  uninstallMod: async (modId) => get().submit('mod.uninstall', { modId }),
  instantiateModTemplate: async (modId, templateName) => {
    const entityId = `mod-${newUuid().slice(0, 8)}`;
    const sel = get().selectedEntityId;
    const pos = sel && get().mirror?.entities[sel] ? entityTransform(get().mirror!.entities[sel]!).position : { x: 0, y: 0, z: 0 };
    const r = await get().submit('mod.instantiateTemplate', { modId, templateName, entityId, position: { x: pos.x + 2, y: pos.y, z: pos.z } });
    if (r.status === 'committed') get().setSelection([entityId]);
    return r;
  },
  toggleLayerView: (layer) => {
    const cur = get().hiddenLayers;
    set({ hiddenLayers: cur.includes(layer) ? cur.filter((l) => l !== layer) : [...cur, layer] });
  },
  commitGizmo: async () => {
    const preview = get().gizmoPreview;
    if (!preview || Object.keys(preview).length === 0) { set({ gizmoPreview: null }); return null; }
    const items = Object.entries(preview).map(([entityId, transform]) => ({ entityId, transform }));
    set({ gizmoPreview: null });
    return get().commitTransforms(items);
  },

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
      set({ lastResult: t('ed.storets.ebe59a', { a0: result.asset.name, a1: result.format, a2: result.asset.duplicate ? t('ed.storets.c973b8') : '' }) });
      await get().refreshAssets();
    } else {
      set({ lastResult: t('ed.storets.62ccd2', { a0: result.errors.join('；') }) });
    }
  },

  placeAsset: async (asset) => {
    const { selectedEntityId } = get();
    if (!selectedEntityId) {
      set({ lastResult: t('ed.storets.6c743d') });
      return;
    }
    await get().submit('asset.place', { entityId: selectedEntityId, assetId: asset.assetId, contentHash: asset.contentHash });
  },
  setBrush: (patch) => set({ brush: { ...get().brush, ...patch } }),
  setWorldTool: (patch) => set({ worldTool: { ...get().worldTool, ...patch } }),
  addWorldPoint: (p) => set({ worldTool: { ...get().worldTool, points: [...get().worldTool.points, p] } }),
  finishWorldPath: async () => {
    const { tool, points, width, surface } = get().worldTool;
    if (!tool) return false;
    const id = `${tool}-${newUuid().slice(0, 8)}`;
    let r;
    if (tool === 'road') r = await get().submit('world.buildRoad', { entityId: id, points, width, surface });
    else if (tool === 'river') r = await get().submit('world.buildRiver', { entityId: id, points, width });
    else if (tool === 'bridge') {
      if (points.length < 2) return false;
      r = await get().submit('world.buildBridge', { entityId: id, from: points[0], to: points[points.length - 1], width });
    } else {
      if (points.length < 1) return false;
      r = await get().submit('world.buildLake', { entityId: id, cx: points[0]!.x, cz: points[0]!.z, radius: Math.max(8, width * 3) });
    }
    if (r.status === 'committed') set({ worldTool: { ...get().worldTool, points: [] } });
    return r.status === 'committed';
  },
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
    set({ lastResult: result.status === 'committed' ? t('ed.storets.42fd43', { a0: placements.length, a1: result.revision }) : t('ed.storets.5be9a5', { a0: result.code }), lastResultRejected: result.status !== 'committed' });
    await get().syncMirror();
    return result.status === 'committed' ? placements.length : 0;
  },
}));

export function blankSceneForTest(): SceneData {
  return emptyScene('x', 'x');
}
