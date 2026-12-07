// Command definitions: canonical footprint derivation, validation, application.
// Apply functions mutate a draft state; the executor diffs drafts into deltas.
import { AetherError, ERR } from './errors.js';
import type { ComponentRegistry, EntityData, SceneData } from './scene.js';
import { emptyEntity } from './scene.js';
import {
  terrainHeightAt, applyBrush, paintSplat, carveChannel, flattenPath, flattenBasin,
  gridFromArray, gridWorldRect, setVertex, worldToVertex, flattenRect, rectCornerHeights, sampleHeight,
  type BrushMode, type PathPoint,
} from './terrain.js';
import { riverWaterLevel, bridgeDeckHeight, planTown, type BuildingPlan } from './world-plan.js';
import { generateTerrain, terrainFromDescription, type TerrainPreset } from './terrain-gen.js';
import type { Footprint, Scope } from './footprints.js';
import { stateHash, validateSceneData } from './serialize.js';
import {
  validateStateMachine, validateAnimatorComponent, normalizeStateMachine,
  defaultAnimParameters, type AnimStateMachineDef,
} from './animation.js';
import {
  validateTileset, validateTilemapData, validateSpriteRenderer,
  validateCamera2D, validateCollider2D, validatePaintEdits,
  type TilemapData, type TilesetDef, type PaintEdit,
} from './two-d.js';

export interface AssetRef { assetId: string; contentHash?: string | undefined }

export type Precondition =
  | { kind: 'fieldEquals'; entityId: string; componentType: string; field: string; value: unknown }
  | { kind: 'entityExists'; entityId: string }
  | { kind: 'entityAbsent'; entityId: string }
  | { kind: 'settingEquals'; key: string; value: unknown }
  | { kind: 'terrainHeightEquals'; x: number; z: number; value: number };

export interface CommandContext {
  registry: ComponentRegistry;
}

export interface CommandDef {
  type: string;
  capability: string;
  determinism: 'DETERMINISTIC' | 'RESULT_RECORDED';
  /** Resolve params that must be canonical before footprinting (e.g. generated IDs). */
  canonicalize?: (params: Record<string, unknown>, state: SceneData) => Record<string, unknown>;
  footprint: (params: Record<string, unknown>, state: SceneData) => Footprint;
  validate: (params: Record<string, unknown>, state: SceneData, ctx: CommandContext) => void;
  apply: (params: Record<string, unknown>, state: SceneData, ctx: CommandContext) => void;
  /** Recompute params against current state for rebase; return null if impossible. */
  revalidate?: (params: Record<string, unknown>, state: SceneData) => Record<string, unknown> | null;
  assetRefs?: (params: Record<string, unknown>) => AssetRef[];
}

export function checkPrecondition(p: Precondition, state: SceneData): boolean {
  switch (p.kind) {
    case 'entityExists': return p.entityId in state.entities;
    case 'entityAbsent': return !(p.entityId in state.entities);
    case 'settingEquals': return JSON.stringify(state.settings[p.key]) === JSON.stringify(p.value);
    case 'terrainHeightEquals': return terrainHeight(state, p.x, p.z) === p.value;
    case 'fieldEquals': {
      const e = state.entities[p.entityId];
      if (!e) return false;
      const v = p.componentType === '@entity'
        ? (e as unknown as Record<string, unknown>)[p.field]
        : e.components[p.componentType]?.[p.field];
      return JSON.stringify(v) === JSON.stringify(p.value);
    }
  }
}

export function terrainHeight(state: SceneData, x: number, z: number): number {
  return terrainHeightAt(state.terrain, x, z);
}

function mustEntity(state: SceneData, id: string): EntityData {
  const e = state.entities[id];
  if (!e) throw new AetherError(ERR.UNKNOWN_ENTITY, `entity ${id} does not exist`, { entityId: id });
  return e;
}

/** M9 lock guard: locked entities reject edits (Undo applies deltas directly, unaffected). */
function mustUnlocked(state: SceneData, id: string): void {
  const e = mustEntity(state, id);
  if (e.locked === true) throw new AetherError(ERR.VALIDATION, `entity ${id} is locked`, { entityId: id });
}

function str(params: Record<string, unknown>, key: string): string {
  const v = params[key];
  if (typeof v !== 'string' || v.length === 0) throw new AetherError(ERR.VALIDATION, `param ${key} must be a non-empty string`);
  return v;
}
function num(params: Record<string, unknown>, key: string): number {
  const v = params[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new AetherError(ERR.VALIDATION, `param ${key} must be a finite number`);
  return v;
}

const cell = (x: number, z: number) => ({ x0: Math.floor(x), z0: Math.floor(z), x1: Math.floor(x), z1: Math.floor(z) });

function pathPoints(params: Record<string, unknown>): PathPoint[] {
  const raw = params['points'];
  if (!Array.isArray(raw)) throw new AetherError(ERR.VALIDATION, 'param points must be an array of {x,z}');
  return raw.map((p, i) => {
    const r = p as Record<string, unknown>;
    if (typeof r?.['x'] !== 'number' || typeof r?.['z'] !== 'number') {
      throw new AetherError(ERR.VALIDATION, `points[${i}] must have numeric x and z`);
    }
    return { x: r['x'] as number, z: r['z'] as number };
  });
}

function mustAbsent(state: SceneData, id: string): void {
  if (state.entities[id]) throw new AetherError(ERR.VALIDATION, `entity ${id} already exists`);
}

function pointParam(params: Record<string, unknown>, key: string): PathPoint {
  const r = params[key] as Record<string, unknown> | undefined;
  if (!r || typeof r['x'] !== 'number' || typeof r['z'] !== 'number') {
    throw new AetherError(ERR.VALIDATION, `param ${key} must be {x,z}`);
  }
  return { x: r['x'] as number, z: r['z'] as number };
}

/** Place a building: flatten its pad, sink a foundation to the lowest corner. */
function applyBuilding(state: SceneData, ctx: CommandContext, entityId: string, plan: BuildingPlan, name: string): void {
  const grid = state.terrain.grid!;
  const rotRad = (plan.rotationY * Math.PI) / 180;
  const cornersBefore = rectCornerHeights(grid, plan.x, plan.z, plan.width / 2, plan.depth / 2, rotRad);
  const target = sampleHeight(grid, plan.x, plan.z);
  flattenRect(grid, plan.x, plan.z, plan.width / 2 + 2.0, plan.depth / 2 + 2.0, rotRad, target, 3);
  const foundationDepth = Math.max(0.5, target - Math.min(...cornersBefore) + 0.5);
  const e = emptyEntity(entityId, name);
  e.components['Transform'] = ctx.registry.create('Transform', {
    position: { x: plan.x, y: target, z: plan.z },
    rotation: { x: 0, y: plan.rotationY, z: 0 },
  });
  e.components['Building'] = ctx.registry.create('Building', {
    width: plan.width, depth: plan.depth, height: plan.height, foundationDepth,
    roofStyle: plan.roofStyle, wallColor: plan.wallColor, roofColor: plan.roofColor,
  });
  e.components['Collider'] = ctx.registry.create('Collider', {
    shape: 'box', size: { x: plan.width, y: plan.height, z: plan.depth },
  });
  state.entities[e.id] = e;
}


// ---- M9 Prefab -------------------------------------------------------------
export interface PrefabTemplateNode {
  localId: string;
  name: string;
  parentLocalId: string | null;
  tags: string[];
  visible?: boolean;
  layer?: string;
  components: Record<string, Record<string, unknown>>;
}
export interface PrefabDef {
  name: string;
  version: number;
  rootLocalId: string;
  template: PrefabTemplateNode[];
}
export type PrefabOverrides = Record<string, Record<string, Record<string, unknown>>>;

function prefabsOf(state: SceneData): Record<string, PrefabDef> {
  const p = state.settings['prefabs'];
  return (p && typeof p === 'object' ? p : {}) as Record<string, PrefabDef>;
}
function mustPrefab(state: SceneData, prefabId: string): PrefabDef {
  const def = prefabsOf(state)[prefabId];
  if (!def) throw new AetherError(ERR.VALIDATION, `prefab ${prefabId} not found`, { prefabId });
  return def;
}
function snapshotTemplate(state: SceneData, sourceId: string): PrefabTemplateNode[] {
  const nodes: PrefabTemplateNode[] = [];
  const walk = (id: string, parentLocalId: string | null) => {
    const e = mustEntity(state, id);
    const components: Record<string, Record<string, unknown>> = {};
    for (const [type, data] of Object.entries(e.components)) {
      if (type === 'PrefabInstance' || type === 'PrefabMember') continue; // flatten nested instances
      components[type] = structuredClone(data);
    }
    const node: PrefabTemplateNode = {
      localId: id, name: e.name, parentLocalId, tags: [...e.tags], components,
    };
    if (e.visible !== undefined) node.visible = e.visible;
    if (e.layer !== undefined) node.layer = e.layer;
    nodes.push(node);
    for (const child of Object.values(state.entities)) {
      if (child.parentId === id) walk(child.id, id);
    }
  };
  walk(sourceId, null);
  return nodes;
}
function memberIdOf(instanceId: string, rootLocalId: string, localId: string): string {
  return localId === rootLocalId ? instanceId : `${instanceId}:${localId}`;
}
function buildMemberComponents(
  node: PrefabTemplateNode,
  overrides: PrefabOverrides,
  ctx: CommandContext,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  const ov = overrides[node.localId] ?? {};
  const types = new Set([...Object.keys(node.components), ...Object.keys(ov)]);
  for (const type of types) {
    const base = node.components[type] ? structuredClone(node.components[type]) : ctx.registry.create(type);
    const fields = ov[type] ?? {};
    for (const [f, v] of Object.entries(fields)) base[f] = structuredClone(v);
    out[type] = base;
  }
  return out;
}
function prefabFootprint(params: Record<string, unknown>, state: SceneData, extra: Scope[] = []): Footprint {
  const write: Scope[] = [
    { kind: 'sceneSetting', key: 'prefabs' },
    { kind: 'collection', name: 'scene.entities' },
    ...extra,
  ];
  const prefabId = typeof params['prefabId'] === 'string' ? params['prefabId'] : '';
  const def = prefabsOf(state)[prefabId];
  if (def) {
    for (const e of Object.values(state.entities)) {
      const pi = e.components['PrefabInstance'];
      if (pi && pi['prefabId'] === prefabId) {
        const members = (pi['members'] ?? {}) as Record<string, string>;
        for (const mid of Object.values(members)) write.push({ kind: 'existence', entityId: mid });
      }
    }
  }
  return { read: [{ kind: 'sceneSetting', key: 'prefabs' }], write };
}
function mustInstance(state: SceneData, instanceId: string): { root: EntityData; def: PrefabDef; members: Record<string, string>; overrides: PrefabOverrides } {
  const root = mustEntity(state, instanceId);
  const pi = root.components['PrefabInstance'];
  if (!pi || typeof pi['prefabId'] !== 'string') throw new AetherError(ERR.VALIDATION, `entity ${instanceId} is not a prefab instance`, { entityId: instanceId });
  const def = mustPrefab(state, pi['prefabId'] as string);
  return {
    root, def,
    members: (pi['members'] ?? {}) as Record<string, string>,
    overrides: (pi['overrides'] ?? {}) as PrefabOverrides,
  };
}

export const BUILTIN_COMMANDS: CommandDef[] = [
  {
    type: 'entity.create',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    canonicalize: (params) => {
      // entityId must be canonical before footprinting; executor injects it when absent.
      return params;
    },
    footprint: (params) => {
      const id = str(params, 'entityId');
      const write: Scope[] = [{ kind: 'existence', entityId: id }, { kind: 'collection', name: 'scene.entities' }];
      const read: Scope[] = [];
      const parentId = params['parentId'];
      if (typeof parentId === 'string') {
        write.push({ kind: 'hierarchy', entityId: parentId });
        read.push({ kind: 'existence', entityId: parentId });
      }
      const tags = Array.isArray(params['tags']) ? (params['tags'] as string[]) : [];
      for (const t of tags) write.push({ kind: 'collection', name: `tag:${t}` });
      return { read, write };
    },
    validate: (params, state) => {
      const id = str(params, 'entityId');
      if (id in state.entities) throw new AetherError(ERR.ENTITY_EXISTS, `entity ${id} already exists`, { entityId: id });
      str(params, 'name');
      const parentId = params['parentId'];
      if (typeof parentId === 'string') mustEntity(state, parentId);
    },
    apply: (params, state, ctx) => {
      const id = str(params, 'entityId');
      const e = emptyEntity(id, str(params, 'name'), typeof params['parentId'] === 'string' ? params['parentId'] : null);
      if (Array.isArray(params['tags'])) e.tags = [...(params['tags'] as string[])];
      const comps = params['components'];
      if (comps && typeof comps === 'object') {
        for (const [type, data] of Object.entries(comps as Record<string, Record<string, unknown>>)) {
          e.components[type] = ctx.registry.create(type, data ?? {});
        }
      }
      if (!e.components['Transform']) e.components['Transform'] = ctx.registry.create('Transform');
      state.entities[id] = e;
    },
  },
  {
    type: 'entity.delete',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const id = str(params, 'entityId');
      const write: Scope[] = [
        { kind: 'existence', entityId: id },
        { kind: 'collection', name: 'scene.entities' },
        { kind: 'hierarchy', entityId: id },
      ];
      const e = state.entities[id];
      if (e?.parentId) write.push({ kind: 'hierarchy', entityId: e.parentId });
      for (const child of Object.values(state.entities)) {
        if (child.parentId === id) {
          write.push({ kind: 'field', entityId: child.id, componentType: '@entity', field: 'parentId' });
        }
      }
      return { read: [{ kind: 'existence', entityId: id }], write };
    },
    validate: (params, state) => { mustUnlocked(state, str(params, 'entityId')); },
    apply: (params, state) => {
      const id = str(params, 'entityId');
      const e = mustEntity(state, id);
      // Children are reparented to the deleted entity's parent (no silent subtree loss).
      for (const child of Object.values(state.entities)) {
        if (child.parentId === id) child.parentId = e.parentId;
      }
      delete state.entities[id];
    },
  },
  {
    type: 'entity.rename',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const id = str(params, 'entityId');
      return {
        read: [{ kind: 'existence', entityId: id }],
        write: [{ kind: 'field', entityId: id, componentType: '@entity', field: 'name' }],
      };
    },
    validate: (params, state) => { mustUnlocked(state, str(params, 'entityId')); str(params, 'name'); },
    apply: (params, state) => { mustEntity(state, str(params, 'entityId')).name = str(params, 'name'); },
  },
  {
    type: 'entity.setParent',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const id = str(params, 'entityId');
      const write: Scope[] = [
        { kind: 'field', entityId: id, componentType: '@entity', field: 'parentId' },
        { kind: 'hierarchy', entityId: id },
      ];
      const oldParent = state.entities[id]?.parentId;
      if (oldParent) write.push({ kind: 'hierarchy', entityId: oldParent });
      const newParent = params['parentId'];
      if (typeof newParent === 'string') write.push({ kind: 'hierarchy', entityId: newParent });
      return { read: [{ kind: 'existence', entityId: id }], write };
    },
    validate: (params, state) => {
      const id = str(params, 'entityId');
      mustUnlocked(state, id);
      const parentId = params['parentId'];
      if (parentId !== null && typeof parentId !== 'string') throw new AetherError(ERR.VALIDATION, 'parentId must be string|null');
      if (typeof parentId === 'string') {
        mustEntity(state, parentId);
        // cycle check
        let cur: string | null = parentId;
        while (cur) {
          if (cur === id) throw new AetherError(ERR.VALIDATION, 'parent cycle');
          cur = state.entities[cur]?.parentId ?? null;
        }
      }
    },
    apply: (params, state) => {
      mustEntity(state, str(params, 'entityId')).parentId = (params['parentId'] as string | null) ?? null;
    },
  },
  {
    type: 'entity.setTags',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const id = str(params, 'entityId');
      const write: Scope[] = [{ kind: 'field', entityId: id, componentType: '@entity', field: 'tags' }];
      const oldTags = state.entities[id]?.tags ?? [];
      const newTags = Array.isArray(params['tags']) ? (params['tags'] as string[]) : [];
      for (const t of new Set([...oldTags, ...newTags])) write.push({ kind: 'collection', name: `tag:${t}` });
      return { read: [{ kind: 'existence', entityId: id }], write };
    },
    validate: (params, state) => {
      mustEntity(state, str(params, 'entityId'));
      if (!Array.isArray(params['tags']) || !(params['tags'] as unknown[]).every((t) => typeof t === 'string')) {
        throw new AetherError(ERR.VALIDATION, 'tags must be string[]');
      }
    },
    apply: (params, state) => { mustEntity(state, str(params, 'entityId')).tags = [...(params['tags'] as string[])]; },
  },
  {
    type: 'entity.setFlags',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const id = str(params, 'entityId');
      const write: Scope[] = [];
      if (typeof params['visible'] === 'boolean') write.push({ kind: 'field', entityId: id, componentType: '@entity', field: 'visible' });
      if (typeof params['locked'] === 'boolean') write.push({ kind: 'field', entityId: id, componentType: '@entity', field: 'locked' });
      if (typeof params['layer'] === 'string') write.push({ kind: 'field', entityId: id, componentType: '@entity', field: 'layer' });
      return { read: [{ kind: 'existence', entityId: id }], write };
    },
    validate: (params, state) => {
      mustEntity(state, str(params, 'entityId'));
      if (params['visible'] !== undefined && typeof params['visible'] !== 'boolean') throw new AetherError(ERR.VALIDATION, 'visible must be boolean');
      if (params['locked'] !== undefined && typeof params['locked'] !== 'boolean') throw new AetherError(ERR.VALIDATION, 'locked must be boolean');
      if (params['layer'] !== undefined && (typeof params['layer'] !== 'string' || (params['layer'] as string).length === 0)) throw new AetherError(ERR.VALIDATION, 'layer must be a non-empty string');
      if (params['visible'] === undefined && params['locked'] === undefined && params['layer'] === undefined) throw new AetherError(ERR.VALIDATION, 'setFlags requires at least one of visible/locked/layer');
    },
    apply: (params, state) => {
      const e = mustEntity(state, str(params, 'entityId'));
      if (typeof params['visible'] === 'boolean') e.visible = params['visible'];
      if (typeof params['locked'] === 'boolean') e.locked = params['locked'];
      if (typeof params['layer'] === 'string') e.layer = params['layer'];
    },
  },
  {
    type: 'component.set',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const id = str(params, 'entityId');
      const type = str(params, 'componentType');
      const fields = params['fields'] && typeof params['fields'] === 'object' ? Object.keys(params['fields'] as object) : [];
      return {
        read: [{ kind: 'existence', entityId: id }],
        write: fields.length > 0
          ? fields.map((f) => ({ kind: 'field', entityId: id, componentType: type, field: f } as Scope))
          : [{ kind: 'component', entityId: id, componentType: type }],
      };
    },
    validate: (params, state, ctx) => {
      mustUnlocked(state, str(params, 'entityId'));
      const type = str(params, 'componentType');
      const fields = params['fields'];
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new AetherError(ERR.VALIDATION, 'fields must be an object');
      const errors = ctx.registry.validate(type, fields as Record<string, unknown>);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
      // G2: deep validation for components whose payloads carry nested
      // definitions (schema types alone cannot check them). The merged
      // component must stay valid, so component.set cannot bypass the
      // dedicated twod.*/animation.* validation.
      const e = mustEntity(state, str(params, 'entityId'));
      const merged = { ...(e.components[type] ?? ctx.registry.create(type)), ...(fields as Record<string, unknown>) };
      const deep: string[] = [];
      if (type === 'Animator') deep.push(...validateAnimatorComponent(merged));
      else if (type === 'SpriteRenderer') deep.push(...validateSpriteRenderer(merged));
      else if (type === 'Camera2D') deep.push(...validateCamera2D(merged));
      else if (type === 'Collider2D') deep.push(...validateCollider2D(merged));
      else if (type === 'Tilemap') {
        const tileset = merged['tileset'] as TilesetDef | null;
        if (tileset !== null && tileset !== undefined) deep.push(...validateTileset(tileset));
        deep.push(...validateTilemapData(merged, tileset ?? undefined));
      }
      if (deep.length > 0) throw new AetherError(ERR.VALIDATION, deep.join('; '), { errors: deep });
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const type = str(params, 'componentType');
      const existing = e.components[type] ?? ctx.registry.create(type);
      e.components[type] = { ...existing, ...structuredClone(params['fields'] as Record<string, unknown>) };
    },
  },
  {
    type: 'component.remove',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const id = str(params, 'entityId');
      return {
        read: [{ kind: 'existence', entityId: id }],
        write: [{ kind: 'component', entityId: id, componentType: str(params, 'componentType') }],
      };
    },
    validate: (params, state) => { mustUnlocked(state, str(params, 'entityId')); str(params, 'componentType'); },
    apply: (params, state) => {
      const e = mustEntity(state, str(params, 'entityId'));
      delete e.components[str(params, 'componentType')];
    },
  },
  {
    type: 'scene.setSetting',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({ read: [], write: [{ kind: 'sceneSetting', key: str(params, 'key') }] }),
    validate: (params) => { str(params, 'key'); },
    apply: (params, state) => { state.settings[str(params, 'key')] = structuredClone(params['value']); },
  },
  {
    // M14: script graphs live in settings.graphs, edited only via M0 commands.
    // Core performs light structural validation; full compile validation is
    // @aether/scripting's job (editor blocks save on compile errors, runtime
    // disables invalid graphs). Stored version is bumped authoritatively.
    type: 'graph.save',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({ read: [{ kind: 'sceneSetting', key: 'graphs' }], write: [{ kind: 'sceneSetting', key: 'graphs' }] }),
    validate: (params) => {
      const graphId = str(params, 'graphId');
      const g = params['graph'];
      if (!g || typeof g !== 'object' || Array.isArray(g)) throw new AetherError(ERR.VALIDATION, 'graph must be an object');
      const doc = g as Record<string, unknown>;
      if (doc['format'] !== 'aether-graph') throw new AetherError(ERR.VALIDATION, 'graph format must be aether-graph');
      if (doc['graphId'] !== graphId) throw new AetherError(ERR.VALIDATION, 'graphId mismatch');
      if (!Array.isArray(doc['nodes']) || !Array.isArray(doc['edges']) || !Array.isArray(doc['variables'])) {
        throw new AetherError(ERR.VALIDATION, 'graph nodes/edges/variables must be arrays');
      }
      if ((doc['nodes'] as unknown[]).length > 2000 || (doc['edges'] as unknown[]).length > 8000) {
        throw new AetherError(ERR.VALIDATION, 'graph too large');
      }
      const ids = new Set<string>();
      for (const n of doc['nodes'] as Record<string, unknown>[]) {
        if (!n || typeof n['id'] !== 'string' || typeof n['type'] !== 'string') throw new AetherError(ERR.VALIDATION, 'graph node missing id/type');
        if (ids.has(n['id'])) throw new AetherError(ERR.VALIDATION, `duplicate graph node id ${n['id']}`);
        ids.add(n['id']);
      }
    },
    apply: (params, state) => {
      const graphId = str(params, 'graphId');
      const graphs = (state.settings['graphs'] ??= {}) as Record<string, Record<string, unknown>>;
      const prev = graphs[graphId];
      const prevVersion = typeof prev?.['version'] === 'number' ? (prev['version'] as number) : 0;
      graphs[graphId] = { ...structuredClone(params['graph'] as Record<string, unknown>), version: prevVersion + 1 };
    },
  },
  {
    type: 'graph.delete',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [{ kind: 'sceneSetting', key: 'graphs' }], write: [{ kind: 'sceneSetting', key: 'graphs' }] }),
    validate: (params, state) => {
      const graphId = str(params, 'graphId');
      const graphs = state.settings['graphs'] as Record<string, unknown> | undefined;
      if (!graphs || !(graphId in graphs)) throw new AetherError(ERR.VALIDATION, `graph ${graphId} not found`);
    },
    apply: (params, state) => {
      const graphs = state.settings['graphs'] as Record<string, unknown>;
      delete graphs[str(params, 'graphId')];
    },
  },
  {
    type: 'scene.incrementCounter',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const key = str(params, 'key');
      return { read: [{ kind: 'sceneSetting', key }], write: [{ kind: 'sceneSetting', key }] };
    },
    validate: (params, state) => {
      const key = str(params, 'key');
      const cur = state.settings[key];
      if (cur !== undefined && typeof cur !== 'number') throw new AetherError(ERR.VALIDATION, `setting ${key} is not a number`);
    },
    apply: (params, state) => {
      const key = str(params, 'key');
      const by = typeof params['by'] === 'number' ? params['by'] : 1;
      state.settings[key] = ((state.settings[key] as number | undefined) ?? 0) + by;
    },
    // No revalidate: incrementing from a stale read would lose updates; the
    // executor rejects stale-read increments (CP-T13) unless preconditions pass.
  },
  {
    type: 'terrain.setHeight',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const rect = { x0: num(params, 'x0'), z0: num(params, 'z0'), x1: num(params, 'x1'), z1: num(params, 'z1') };
      return { read: [], write: [{ kind: 'terrainRegion', rect }] };
    },
    validate: (params) => { num(params, 'height'); },
    apply: (params, state) => {
      const x0 = Math.floor(num(params, 'x0')), z0 = Math.floor(num(params, 'z0'));
      const x1 = Math.floor(num(params, 'x1')), z1 = Math.floor(num(params, 'z1'));
      const h = num(params, 'height');
      if (state.terrain.grid) {
        const grid = state.terrain.grid;
        const a = worldToVertex(grid, x0, z0), b = worldToVertex(grid, x1, z1);
        for (let z = Math.floor(Math.min(a.z, b.z)); z <= Math.ceil(Math.max(a.z, b.z)); z++) {
          for (let x = Math.floor(Math.min(a.x, b.x)); x <= Math.ceil(Math.max(a.x, b.x)); x++) setVertex(grid, x, z, h);
        }
      } else {
        for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) state.terrain.heights[`${x},${z}`] = h;
      }
    },
  },
  {
    type: 'terrain.generate',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const width = num(params, 'width'), depth = num(params, 'depth'), cellSize = num(params, 'cellSize');
      const ox = typeof params['originX'] === 'number' ? params['originX'] : 0;
      const oz = typeof params['originZ'] === 'number' ? params['originZ'] : 0;
      const rect = { x0: ox, z0: oz, x1: ox + (width - 1) * cellSize, z1: oz + (depth - 1) * cellSize };
      void state;
      return { read: [], write: [{ kind: 'terrainRegion', rect }] };
    },
    validate: (params) => {
      const width = num(params, 'width'), depth = num(params, 'depth');
      if (width < 2 || depth < 2 || width > 1025 || depth > 1025) throw new AetherError(ERR.VALIDATION, 'terrain dimensions out of range (2..1025)');
      num(params, 'seed'); num(params, 'cellSize'); num(params, 'amplitude');
      const preset = str(params, 'preset');
      if (!['plains', 'hills', 'mountains', 'canyon', 'island', 'valley'].includes(preset)) {
        throw new AetherError(ERR.VALIDATION, `unknown terrain preset ${preset}`);
      }
    },
    apply: (params, state) => {
      state.terrain.grid = generateTerrain({
        seed: num(params, 'seed'),
        preset: str(params, 'preset') as TerrainPreset,
        width: num(params, 'width'),
        depth: num(params, 'depth'),
        cellSize: num(params, 'cellSize'),
        amplitude: num(params, 'amplitude'),
        originX: typeof params['originX'] === 'number' ? params['originX'] : 0,
        originZ: typeof params['originZ'] === 'number' ? params['originZ'] : 0,
        ...(typeof params['waterLevel'] === 'number' ? { waterLevel: params['waterLevel'] } : {}),
        ...(typeof params['erosionIterations'] === 'number' ? { erosionIterations: params['erosionIterations'] } : {}),
      });
      state.terrain.heights = {};
    },
  },
  {
    type: 'terrain.generateFromDescription',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const { params: gp } = terrainFromDescription(str(params, 'description'));
      const rect = { x0: gp.originX ?? 0, z0: gp.originZ ?? 0, x1: (gp.originX ?? 0) + (gp.width - 1) * gp.cellSize, z1: (gp.originZ ?? 0) + (gp.depth - 1) * gp.cellSize };
      return { read: [], write: [{ kind: 'terrainRegion', rect }] };
    },
    validate: (params) => { str(params, 'description'); },
    apply: (params, state) => {
      const { params: gp } = terrainFromDescription(str(params, 'description'));
      state.terrain.grid = generateTerrain(gp);
      state.terrain.heights = {};
    },
  },
  {
    type: 'terrain.brush',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const cx = num(params, 'cx'), cz = num(params, 'cz'), r = num(params, 'radius');
      return { read: [], write: [{ kind: 'terrainRegion', rect: { x0: cx - r, z0: cz - r, x1: cx + r, z1: cz + r } }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid to sculpt (generate terrain first)');
      const mode = str(params, 'mode');
      if (!['raise', 'lower', 'smooth', 'flatten', 'cut'].includes(mode)) throw new AetherError(ERR.VALIDATION, `unknown brush mode ${mode}`);
      num(params, 'cx'); num(params, 'cz'); num(params, 'radius'); num(params, 'strength');
    },
    apply: (params, state) => {
      applyBrush(state.terrain.grid!, {
        mode: str(params, 'mode') as BrushMode,
        cx: num(params, 'cx'), cz: num(params, 'cz'),
        radius: num(params, 'radius'), strength: num(params, 'strength'),
        ...(typeof params['targetHeight'] === 'number' ? { targetHeight: params['targetHeight'] } : {}),
      });
    },
  },
  {
    type: 'terrain.paint',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const cx = num(params, 'cx'), cz = num(params, 'cz'), r = num(params, 'radius');
      return { read: [], write: [{ kind: 'terrainRegion', rect: { x0: cx - r, z0: cz - r, x1: cx + r, z1: cz + r } }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid to paint');
      const layer = num(params, 'layer');
      if (layer < 0 || layer > 3) throw new AetherError(ERR.VALIDATION, 'splat layer out of range (0..3)');
    },
    apply: (params, state) => {
      paintSplat(state.terrain.grid!, num(params, 'layer'), num(params, 'cx'), num(params, 'cz'), num(params, 'radius'), num(params, 'strength'));
    },
  },
  {
    type: 'terrain.setWaterLevel',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (_params, state) => ({
      read: [],
      write: [{ kind: 'terrainRegion', rect: state.terrain.grid ? gridWorldRect(state.terrain.grid) : { x0: 0, z0: 0, x1: 0, z1: 0 } }],
    }),
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid');
    },
    apply: (params, state) => {
      const level = params['level'];
      if (typeof level === 'number') state.terrain.grid!.waterLevel = level;
      else delete state.terrain.grid!.waterLevel;
    },
  },
  {
    type: 'terrain.import',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const width = num(params, 'width'), depth = num(params, 'depth'), cellSize = num(params, 'cellSize');
      const ox = typeof params['originX'] === 'number' ? params['originX'] : 0;
      const oz = typeof params['originZ'] === 'number' ? params['originZ'] : 0;
      return { read: [], write: [{ kind: 'terrainRegion', rect: { x0: ox, z0: oz, x1: ox + (width - 1) * cellSize, z1: oz + (depth - 1) * cellSize } }] };
    },
    validate: (params) => {
      const width = num(params, 'width'), depth = num(params, 'depth');
      if (width < 2 || depth < 2 || width > 1025 || depth > 1025) throw new AetherError(ERR.VALIDATION, 'terrain dimensions out of range (2..1025)');
      const heights = params['heights'];
      if (!Array.isArray(heights) || heights.length !== width * depth) {
        throw new AetherError(ERR.VALIDATION, `heights must be an array of ${width * depth} numbers`);
      }
      if (!heights.every((h) => typeof h === 'number' && Number.isFinite(h))) {
        throw new AetherError(ERR.VALIDATION, 'heights must be finite numbers');
      }
    },
    apply: (params, state) => {
      state.terrain.grid = gridFromArray(
        num(params, 'width'), num(params, 'depth'), num(params, 'cellSize'),
        typeof params['originX'] === 'number' ? params['originX'] : 0,
        typeof params['originZ'] === 'number' ? params['originZ'] : 0,
        params['heights'] as number[],
      );
      state.terrain.heights = {};
    },
  },
  {
    type: 'terrain.carveChannel',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const pts = pathPoints(params);
      const w = num(params, 'width') * 1.6;
      const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
      return { read: [], write: [{ kind: 'terrainRegion', rect: { x0: Math.min(...xs) - w, z0: Math.min(...zs) - w, x1: Math.max(...xs) + w, z1: Math.max(...zs) + w } }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid');
      if (pathPoints(params).length < 2) throw new AetherError(ERR.VALIDATION, 'channel needs at least 2 points');
    },
    apply: (params, state) => {
      carveChannel(state.terrain.grid!, pathPoints(params), num(params, 'width'), num(params, 'depth'));
    },
  },
  {
    type: 'terrain.flattenPath',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const pts = pathPoints(params);
      const w = num(params, 'width') * 1.8;
      const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
      return { read: [], write: [{ kind: 'terrainRegion', rect: { x0: Math.min(...xs) - w, z0: Math.min(...zs) - w, x1: Math.max(...xs) + w, z1: Math.max(...zs) + w } }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid');
      if (pathPoints(params).length < 2) throw new AetherError(ERR.VALIDATION, 'path needs at least 2 points');
    },
    apply: (params, state) => {
      flattenPath(state.terrain.grid!, pathPoints(params), num(params, 'width'), typeof params['blend'] === 'number' ? params['blend'] : 1);
    },
  },
  {
    type: 'terrain.flattenBasin',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const cx = num(params, 'cx'), cz = num(params, 'cz'), r = num(params, 'radius');
      return { read: [], write: [{ kind: 'terrainRegion', rect: { x0: cx - r, z0: cz - r, x1: cx + r, z1: cz + r } }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid');
    },
    apply: (params, state) => {
      flattenBasin(state.terrain.grid!, num(params, 'cx'), num(params, 'cz'), num(params, 'radius'), num(params, 'targetHeight'), typeof params['blend'] === 'number' ? params['blend'] : 1);
    },
  },
  // ---- M3 World Builder -------------------------------------------------
  {
    type: 'world.buildRoad',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const pts = pathPoints(params);
      const w = num(params, 'width') * 2 + 4;
      const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
      const rect = { x0: Math.min(...xs) - w, z0: Math.min(...zs) - w, x1: Math.max(...xs) + w, z1: Math.max(...zs) + w };
      return { read: [{ kind: 'terrainRegion', rect }], write: [{ kind: 'terrainRegion', rect }, { kind: 'collection', name: 'scene.entities' }, { kind: 'spatial', rect }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid (generate terrain first)');
      if (pathPoints(params).length < 2) throw new AetherError(ERR.VALIDATION, 'road needs at least 2 points');
      mustAbsent(state, str(params, 'entityId'));
    },
    apply: (params, state, ctx) => {
      const grid = state.terrain.grid!;
      const pts = pathPoints(params);
      const width = num(params, 'width');
      flattenPath(grid, pts, width, Math.max(1, width * 0.6));
      const e = emptyEntity(str(params, 'entityId'), typeof params['name'] === 'string' ? params['name'] : 'Road');
      e.components['Transform'] = ctx.registry.create('Transform', { position: { x: pts[0]!.x, y: sampleHeight(grid, pts[0]!.x, pts[0]!.z), z: pts[0]!.z } });
      e.components['Road'] = ctx.registry.create('Road', { points: pts, width, surface: typeof params['surface'] === 'string' ? params['surface'] : 'dirt' });
      state.entities[e.id] = e;
    },
  },
  {
    type: 'world.buildRiver',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const pts = pathPoints(params);
      const w = num(params, 'width') * 2 + 6;
      const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
      const rect = { x0: Math.min(...xs) - w, z0: Math.min(...zs) - w, x1: Math.max(...xs) + w, z1: Math.max(...zs) + w };
      return { read: [{ kind: 'terrainRegion', rect }], write: [{ kind: 'terrainRegion', rect }, { kind: 'collection', name: 'scene.entities' }, { kind: 'spatial', rect }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid (generate terrain first)');
      if (pathPoints(params).length < 2) throw new AetherError(ERR.VALIDATION, 'river needs at least 2 points');
      mustAbsent(state, str(params, 'entityId'));
    },
    apply: (params, state, ctx) => {
      const grid = state.terrain.grid!;
      const pts = pathPoints(params);
      const width = num(params, 'width');
      const depth = typeof params['depth'] === 'number' ? params['depth'] : 2.2;
      carveChannel(grid, pts, width, depth);
      const waterLevel = riverWaterLevel(grid, pts, width);
      const e = emptyEntity(str(params, 'entityId'), typeof params['name'] === 'string' ? params['name'] : 'River');
      e.components['Transform'] = ctx.registry.create('Transform', { position: { x: pts[0]!.x, y: waterLevel, z: pts[0]!.z } });
      e.components['River'] = ctx.registry.create('River', { points: pts, width, waterLevel });
      state.entities[e.id] = e;
    },
  },
  {
    type: 'world.buildLake',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const cx = num(params, 'cx'), cz = num(params, 'cz'), r = num(params, 'radius') + 4;
      const rect = { x0: cx - r, z0: cz - r, x1: cx + r, z1: cz + r };
      return { read: [{ kind: 'terrainRegion', rect }], write: [{ kind: 'terrainRegion', rect }, { kind: 'collection', name: 'scene.entities' }, { kind: 'spatial', rect }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid (generate terrain first)');
      mustAbsent(state, str(params, 'entityId'));
    },
    apply: (params, state, ctx) => {
      const grid = state.terrain.grid!;
      const cx = num(params, 'cx'), cz = num(params, 'cz'), radius = num(params, 'radius');
      const depth = typeof params['depth'] === 'number' ? params['depth'] : 2.5;
      const floor = sampleHeight(grid, cx, cz) - depth;
      flattenBasin(grid, cx, cz, radius, floor, 1);
      let rimMin = Infinity;
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        rimMin = Math.min(rimMin, sampleHeight(grid, cx + Math.cos(a) * radius, cz + Math.sin(a) * radius));
      }
      const waterLevel = Math.min(floor + depth * 0.55, rimMin - 0.35);
      const e = emptyEntity(str(params, 'entityId'), typeof params['name'] === 'string' ? params['name'] : 'Lake');
      e.components['Transform'] = ctx.registry.create('Transform', { position: { x: cx, y: waterLevel, z: cz } });
      e.components['WaterBody'] = ctx.registry.create('WaterBody', { radius, waterLevel });
      state.entities[e.id] = e;
    },
  },
  {
    type: 'world.buildBridge',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const from = pointParam(params, 'from'), to = pointParam(params, 'to');
      const rect = { x0: Math.min(from.x, to.x) - 6, z0: Math.min(from.z, to.z) - 6, x1: Math.max(from.x, to.x) + 6, z1: Math.max(from.z, to.z) + 6 };
      return { read: [{ kind: 'terrainRegion', rect }], write: [{ kind: 'collection', name: 'scene.entities' }, { kind: 'spatial', rect }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid (generate terrain first)');
      mustAbsent(state, str(params, 'entityId'));
    },
    apply: (params, state, ctx) => {
      const grid = state.terrain.grid!;
      const from = pointParam(params, 'from'), to = pointParam(params, 'to');
      const width = num(params, 'width');
      const deckHeight = bridgeDeckHeight(grid, from, to);
      // Approach ramps: deck-level pads at both ends, then grade-limited
      // paths outward so the deck actually connects to terrain.
      const len = Math.hypot(to.x - from.x, to.z - from.z) || 1;
      const dx = (to.x - from.x) / len, dz = (to.z - from.z) / len;
      const rot = Math.atan2(dx, dz);
      flattenPath(grid, [{ x: from.x - dx * 14, z: from.z - dz * 14 }, from], width + 1, 2);
      flattenPath(grid, [to, { x: to.x + dx * 14, z: to.z + dz * 14 }], width + 1, 2);
      // Pads sit mostly OUTSIDE the span so they don't raise mid-span terrain.
      flattenRect(grid, from.x - dx * 2, from.z - dz * 2, width / 2 + 0.5, 2.5, rot, deckHeight - 0.05, 5);
      flattenRect(grid, to.x + dx * 2, to.z + dz * 2, width / 2 + 0.5, 2.5, rot, deckHeight - 0.05, 5);
      const e = emptyEntity(str(params, 'entityId'), typeof params['name'] === 'string' ? params['name'] : 'Bridge');
      e.components['Transform'] = ctx.registry.create('Transform', { position: { x: from.x, y: deckHeight, z: from.z } });
      e.components['Bridge'] = ctx.registry.create('Bridge', { from, to, width, deckHeight, pierSpacing: typeof params['pierSpacing'] === 'number' ? params['pierSpacing'] : 8 });
      state.entities[e.id] = e;
    },
  },
  {
    type: 'world.placeBuilding',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const x = num(params, 'x'), z = num(params, 'z');
      const r = Math.hypot(num(params, 'width'), num(params, 'depth')) / 2 + 4;
      const rect = { x0: x - r, z0: z - r, x1: x + r, z1: z + r };
      return { read: [{ kind: 'terrainRegion', rect }, { kind: 'spatial', rect }], write: [{ kind: 'terrainRegion', rect }, { kind: 'collection', name: 'scene.entities' }, { kind: 'spatial', rect }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid (generate terrain first)');
      mustAbsent(state, str(params, 'entityId'));
    },
    apply: (params, state, ctx) => {
      applyBuilding(state, ctx, str(params, 'entityId'), {
        x: num(params, 'x'), z: num(params, 'z'),
        rotationY: typeof params['rotationY'] === 'number' ? params['rotationY'] : 0,
        width: num(params, 'width'), depth: num(params, 'depth'), height: num(params, 'height'),
        roofStyle: typeof params['roofStyle'] === 'string' ? params['roofStyle'] : 'gable',
        wallColor: typeof params['wallColor'] === 'string' ? params['wallColor'] : '#cbb59a',
        roofColor: typeof params['roofColor'] === 'string' ? params['roofColor'] : '#7a4a35',
      }, typeof params['name'] === 'string' ? params['name'] : 'Building');
    },
  },
  {
    type: 'world.generateTown',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const cx = num(params, 'cx'), cz = num(params, 'cz'), r = num(params, 'radius') + 6;
      const rect = { x0: cx - r, z0: cz - r, x1: cx + r, z1: cz + r };
      return { read: [{ kind: 'terrainRegion', rect }, { kind: 'spatial', rect }], write: [{ kind: 'terrainRegion', rect }, { kind: 'collection', name: 'scene.entities' }, { kind: 'spatial', rect }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid (generate terrain first)');
      const prefix = str(params, 'prefix');
      if (Object.keys(state.entities).some((id) => id.startsWith(prefix))) {
        throw new AetherError(ERR.VALIDATION, `town prefix ${prefix} already in use`);
      }
    },
    apply: (params, state, ctx) => {
      const grid = state.terrain.grid!;
      const prefix = str(params, 'prefix');
      const plan = planTown(grid, num(params, 'cx'), num(params, 'cz'), num(params, 'radius'), num(params, 'seed'), typeof params['buildingCount'] === 'number' ? params['buildingCount'] : 8);
      flattenPath(grid, plan.roadPoints, 4.5, 2.5);
      const road = emptyEntity(`${prefix}-road`, 'Town Road');
      road.components['Transform'] = ctx.registry.create('Transform', { position: { x: plan.roadPoints[0]!.x, y: sampleHeight(grid, plan.roadPoints[0]!.x, plan.roadPoints[0]!.z), z: plan.roadPoints[0]!.z } });
      road.components['Road'] = ctx.registry.create('Road', { points: plan.roadPoints, width: 4.5, surface: 'stone' });
      state.entities[road.id] = road;
      plan.buildings.forEach((b, i) => applyBuilding(state, ctx, `${prefix}-b${i}`, b, `House ${i + 1}`));
    },
  },
  {
    type: 'entity.placeOnTerrain',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const id = str(params, 'entityId');
      const x = num(params, 'x'), z = num(params, 'z');
      return {
        read: [{ kind: 'existence', entityId: id }, { kind: 'terrainRegion', rect: cell(x, z) }],
        write: [
          { kind: 'field', entityId: id, componentType: 'Transform', field: 'position' },
          { kind: 'spatial', rect: cell(x, z) },
        ],
      };
    },
    validate: (params, state) => { mustEntity(state, str(params, 'entityId')); },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const x = num(params, 'x'), z = num(params, 'z');
      const y = terrainHeight(state, x, z);
      const t = e.components['Transform'] ?? ctx.registry.create('Transform');
      t['position'] = { x, y, z };
      e.components['Transform'] = t;
    },
    // Revalidation: position is re-derived from current terrain, so a stale
    // terrain read can be safely rebased by recomputation (CP-T14 safe case).
    revalidate: (params) => ({ ...params }),
  },
  {
    type: 'asset.place',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const id = str(params, 'entityId');
      return {
        read: [{ kind: 'existence', entityId: id }],
        write: [{ kind: 'field', entityId: id, componentType: 'MeshRenderer', field: 'mesh' }],
      };
    },
    validate: (params, state) => { mustEntity(state, str(params, 'entityId')); str(params, 'assetId'); },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const mr = e.components['MeshRenderer'] ?? ctx.registry.create('MeshRenderer');
      mr['mesh'] = { assetId: str(params, 'assetId'), contentHash: typeof params['contentHash'] === 'string' ? params['contentHash'] : '' };
      e.components['MeshRenderer'] = mr;
    },
    assetRefs: (params) => [{ assetId: str(params, 'assetId'), contentHash: typeof params['contentHash'] === 'string' ? params['contentHash'] : undefined }],
  },
  {
    type: 'ai.generatePlace',
    capability: 'scene.edit',
    determinism: 'RESULT_RECORDED',
    footprint: (params) => {
      const id = str(params, 'entityId');
      return {
        read: [{ kind: 'existence', entityId: id }],
        write: [
          { kind: 'field', entityId: id, componentType: 'MeshRenderer', field: 'mesh' },
          { kind: 'field', entityId: id, componentType: 'Transform', field: 'position' },
        ],
      };
    },
    validate: (params, state) => {
      mustEntity(state, str(params, 'entityId'));
      const result = params['result'] as { assetId?: unknown } | undefined;
      if (!result || typeof result.assetId !== 'string') throw new AetherError(ERR.VALIDATION, 'result.assetId required (recorded AI output)');
    },
    apply: (params, state, ctx) => {
      // Applies the RECORDED result verbatim; recovery never re-runs generation.
      const e = mustEntity(state, str(params, 'entityId'));
      const result = params['result'] as { assetId: string; contentHash?: string; position?: { x: number; y: number; z: number } };
      const mr = e.components['MeshRenderer'] ?? ctx.registry.create('MeshRenderer');
      mr['mesh'] = { assetId: result.assetId, contentHash: result.contentHash ?? '' };
      e.components['MeshRenderer'] = mr;
      if (result.position) {
        const t = e.components['Transform'] ?? ctx.registry.create('Transform');
        t['position'] = { ...result.position };
        e.components['Transform'] = t;
      }
    },
    assetRefs: (params) => {
      const result = params['result'] as { assetId: string; contentHash?: string };
      return [{ assetId: result.assetId, contentHash: result.contentHash }];
    },
  },
  {
    type: 'prefab.define',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => prefabFootprint(params, state),
    validate: (params, state) => {
      const prefabId = str(params, 'prefabId');
      if (prefabsOf(state)[prefabId]) throw new AetherError(ERR.VALIDATION, `prefab ${prefabId} already exists`, { prefabId });
      mustEntity(state, str(params, 'sourceEntityId'));
    },
    apply: (params, state) => {
      const prefabId = str(params, 'prefabId');
      const sourceId = str(params, 'sourceEntityId');
      const prefabs = prefabsOf(state);
      prefabs[prefabId] = {
        name: typeof params['name'] === 'string' ? params['name'] : mustEntity(state, sourceId).name,
        version: 1,
        rootLocalId: sourceId,
        template: snapshotTemplate(state, sourceId),
      };
      state.settings['prefabs'] = prefabs;
    },
  },
  {
    type: 'prefab.instantiate',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const def = prefabsOf(state)[typeof params['prefabId'] === 'string' ? params['prefabId'] : ''];
      const extra: Scope[] = [];
      const instanceId = typeof params['instanceId'] === 'string' ? params['instanceId'] : '';
      if (def && instanceId) for (const n of def.template) extra.push({ kind: 'existence', entityId: memberIdOf(instanceId, def.rootLocalId, n.localId) });
      return prefabFootprint(params, state, extra);
    },
    validate: (params, state) => {
      const def = mustPrefab(state, str(params, 'prefabId'));
      const instanceId = str(params, 'instanceId');
      for (const n of def.template) mustAbsent(state, memberIdOf(instanceId, def.rootLocalId, n.localId));
      const parentId = params['parentId'];
      if (parentId !== undefined && parentId !== null && typeof parentId !== 'string') throw new AetherError(ERR.VALIDATION, 'parentId must be string|null');
      if (typeof parentId === 'string') mustEntity(state, parentId);
    },
    apply: (params, state, ctx) => {
      const def = mustPrefab(state, str(params, 'prefabId'));
      const instanceId = str(params, 'instanceId');
      const overrides: PrefabOverrides = {};
      const pos = params['position'] as { x: number; y: number; z: number } | undefined;
      if (pos && typeof pos.x === 'number' && typeof pos.y === 'number' && typeof pos.z === 'number') {
        overrides[def.rootLocalId] = { Transform: { position: { x: pos.x, y: pos.y, z: pos.z } } };
      }
      const members: Record<string, string> = {};
      for (const node of def.template) {
        const mid = memberIdOf(instanceId, def.rootLocalId, node.localId);
        members[node.localId] = mid;
        const e = emptyEntity(mid, node.localId === def.rootLocalId && typeof params['name'] === 'string' ? params['name'] : node.name,
          node.parentLocalId === null
            ? (typeof params['parentId'] === 'string' ? params['parentId'] : null)
            : memberIdOf(instanceId, def.rootLocalId, node.parentLocalId));
        e.tags = [...node.tags];
        if (node.visible !== undefined) e.visible = node.visible;
        if (node.layer !== undefined) e.layer = node.layer;
        e.components = buildMemberComponents(node, overrides, ctx);
        e.components['PrefabMember'] = ctx.registry.create('PrefabMember', { instanceId, localId: node.localId });
        state.entities[mid] = e;
      }
      const root = state.entities[instanceId]!;
      root.components['PrefabInstance'] = ctx.registry.create('PrefabInstance', {
        prefabId: str(params, 'prefabId'), version: def.version, members, overrides,
      });
    },
  },
  {
    type: 'prefab.setOverride',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const extra: Scope[] = [];
      try {
        const { members } = mustInstance(state, str(params, 'instanceId'));
        const mid = members[str(params, 'localId')];
        if (mid) extra.push({ kind: 'field', entityId: mid, componentType: str(params, 'componentType'), field: str(params, 'field') });
      } catch { /* validate reports */ }
      return prefabFootprint(params, state, extra);
    },
    validate: (params, state, ctx) => {
      const { members } = mustInstance(state, str(params, 'instanceId'));
      const localId = str(params, 'localId');
      const mid = members[localId];
      if (!mid || !state.entities[mid]) throw new AetherError(ERR.VALIDATION, `prefab member ${localId} not found`, { localId });
      mustUnlocked(state, mid);
      const errors = ctx.registry.validate(str(params, 'componentType'), { [str(params, 'field')]: params['value'] });
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
    },
    apply: (params, state, ctx) => {
      const { root, members, overrides } = mustInstance(state, str(params, 'instanceId'));
      const localId = str(params, 'localId');
      const type = str(params, 'componentType');
      const field = str(params, 'field');
      const member = mustEntity(state, members[localId]!);
      const comp = member.components[type] ?? ctx.registry.create(type);
      comp[field] = structuredClone(params['value']);
      member.components[type] = comp;
      overrides[localId] = overrides[localId] ?? {};
      overrides[localId]![type] = overrides[localId]![type] ?? {};
      overrides[localId]![type]![field] = structuredClone(params['value']);
      root.components['PrefabInstance']!['overrides'] = overrides;
    },
  },
  {
    type: 'prefab.revertOverride',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => prefabFootprint(params, state),
    validate: (params, state) => {
      const { members } = mustInstance(state, str(params, 'instanceId'));
      const mid = members[str(params, 'localId')];
      if (!mid || !state.entities[mid]) throw new AetherError(ERR.VALIDATION, 'prefab member not found');
      mustUnlocked(state, mid);
    },
    apply: (params, state, ctx) => {
      const { root, def, members, overrides } = mustInstance(state, str(params, 'instanceId'));
      const localId = str(params, 'localId');
      const type = typeof params['componentType'] === 'string' ? params['componentType'] : undefined;
      const field = typeof params['field'] === 'string' ? params['field'] : undefined;
      if (type && field) {
        if (overrides[localId]?.[type]) {
          delete overrides[localId]![type]![field];
          if (Object.keys(overrides[localId]![type]!).length === 0) delete overrides[localId]![type];
          if (Object.keys(overrides[localId]!).length === 0) delete overrides[localId];
        }
      } else if (type) {
        if (overrides[localId]) { delete overrides[localId]![type]; if (Object.keys(overrides[localId]!).length === 0) delete overrides[localId]; }
      } else {
        delete overrides[localId];
      }
      const node = def.template.find((n) => n.localId === localId)!;
      const member = mustEntity(state, members[localId]!);
      const rebuilt = buildMemberComponents(node, overrides, ctx);
      rebuilt['PrefabMember'] = member.components['PrefabMember']!;
      if (localId === def.rootLocalId) rebuilt['PrefabInstance'] = root.components['PrefabInstance']!;
      member.components = rebuilt;
      root.components['PrefabInstance']!['overrides'] = overrides;
    },
  },
  {
    type: 'prefab.update',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => prefabFootprint(params, state),
    validate: (params, state) => {
      const pf = mustPrefab(state, str(params, 'prefabId'));
      const expected = params['expectedVersion'];
      if (expected !== undefined && expected !== pf.version) {
        throw new AetherError(ERR.VALIDATION, `prefab version conflict: expected ${String(expected)}, current ${pf.version}`, { reason: 'VERSION_CONFLICT', currentVersion: pf.version });
      }
      mustEntity(state, str(params, 'sourceEntityId'));
      // Atomic propagation refuses to touch locked members.
      for (const e of Object.values(state.entities)) {
        const pi = e.components['PrefabInstance'];
        if (pi && pi['prefabId'] === str(params, 'prefabId')) {
          const members = (pi['members'] ?? {}) as Record<string, string>;
          for (const mid of Object.values(members)) {
            if (state.entities[mid]?.locked === true) throw new AetherError(ERR.VALIDATION, `prefab member ${mid} is locked; update refused`, { entityId: mid });
          }
        }
      }
    },
    apply: (params, state, ctx) => {
      const prefabId = str(params, 'prefabId');
      const sourceId = str(params, 'sourceEntityId');
      const prefabs = prefabsOf(state);
      const old = prefabs[prefabId]!;
      const template = snapshotTemplate(state, sourceId);
      const def: PrefabDef = { name: old.name, version: old.version + 1, rootLocalId: sourceId, template };
      prefabs[prefabId] = def;
      state.settings['prefabs'] = prefabs;
      const newLocalIds = new Set(template.map((n) => n.localId));
      for (const root of Object.values(state.entities)) {
        const pi = root.components['PrefabInstance'];
        if (!pi || pi['prefabId'] !== prefabId) continue;
        const instanceId = root.id;
        const oldMembers = (pi['members'] ?? {}) as Record<string, string>;
        const overrides = (pi['overrides'] ?? {}) as PrefabOverrides;
        for (const localId of Object.keys(overrides)) if (!newLocalIds.has(localId)) delete overrides[localId];
        // Remove members dropped from the template.
        for (const [localId, mid] of Object.entries(oldMembers)) {
          if (!newLocalIds.has(localId) && mid !== instanceId) delete state.entities[mid];
        }
        const members: Record<string, string> = {};
        for (const node of template) {
          const mid = memberIdOf(instanceId, def.rootLocalId, node.localId);
          members[node.localId] = mid;
          const existing = state.entities[mid];
          const parentId = node.parentLocalId === null
            ? (existing ? existing.parentId : null)
            : memberIdOf(instanceId, def.rootLocalId, node.parentLocalId);
          const e = existing ?? emptyEntity(mid, node.name, parentId);
          e.parentId = parentId;
          e.tags = [...node.tags];
          if (node.visible !== undefined) e.visible = node.visible; else delete e.visible;
          if (node.layer !== undefined) e.layer = node.layer; else delete e.layer;
          const rebuilt = buildMemberComponents(node, overrides, ctx);
          rebuilt['PrefabMember'] = ctx.registry.create('PrefabMember', { instanceId, localId: node.localId });
          e.components = rebuilt;
          state.entities[mid] = e;
        }
        root.components['PrefabInstance'] = ctx.registry.create('PrefabInstance', {
          prefabId, version: def.version, members, overrides,
        });
      }
    },
  },
  {
    type: 'prefab.delete',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => prefabFootprint(params, state),
    validate: (params, state) => { mustPrefab(state, str(params, 'prefabId')); },
    apply: (params, state) => {
      const prefabId = str(params, 'prefabId');
      const prefabs = prefabsOf(state);
      delete prefabs[prefabId];
      state.settings['prefabs'] = prefabs;
      // Instances detach: entities stay, prefab linkage removed.
      for (const e of Object.values(state.entities)) {
        const pi = e.components['PrefabInstance'];
        if (pi && pi['prefabId'] === prefabId) delete e.components['PrefabInstance'];
        const pm = e.components['PrefabMember'];
        if (pm) {
          const root = state.entities[pm['instanceId'] as string];
          if (!root || !root.components['PrefabInstance']) delete e.components['PrefabMember'];
        }
      }
    },
  },
  {
    type: 'preset.save',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [], write: [{ kind: 'sceneSetting', key: 'presets' }] }),
    validate: (params, state) => {
      const presetId = str(params, 'presetId');
      const presets = (state.settings['presets'] ?? {}) as Record<string, unknown>;
      if (presets[presetId]) throw new AetherError(ERR.VALIDATION, `preset ${presetId} already exists`, { presetId });
    },
    apply: (params, state, ctx) => {
      const presetId = str(params, 'presetId');
      const settings: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(state.settings)) {
        if (k === 'presets' || k === 'prefabs' || k === 'mods') continue;
        settings[k] = structuredClone(v);
      }
      const transforms: Record<string, unknown> = {};
      for (const e of Object.values(state.entities)) {
        if (e.components['Transform']) transforms[e.id] = structuredClone(e.components['Transform']);
      }
      const presets = { ...((state.settings['presets'] ?? {}) as Record<string, unknown>) };
      presets[presetId] = {
        name: typeof params['name'] === 'string' ? params['name'] : presetId,
        settings, transforms,
      };
      state.settings['presets'] = presets;
      void ctx;
    },
  },
  {
    type: 'preset.apply',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const write: Scope[] = [{ kind: 'sceneSetting', key: 'presets' }];
      const preset = ((state.settings['presets'] ?? {}) as Record<string, { settings?: Record<string, unknown>; transforms?: Record<string, unknown> }>)[typeof params['presetId'] === 'string' ? params['presetId'] : ''];
      if (preset) {
        for (const k of Object.keys(preset.settings ?? {})) write.push({ kind: 'sceneSetting', key: k });
        for (const id of Object.keys(preset.transforms ?? {})) write.push({ kind: 'component', entityId: id, componentType: 'Transform' });
      }
      return { read: [{ kind: 'sceneSetting', key: 'presets' }], write };
    },
    validate: (params, state) => {
      const presetId = str(params, 'presetId');
      const preset = ((state.settings['presets'] ?? {}) as Record<string, { transforms?: Record<string, unknown> }>)[presetId];
      if (!preset) throw new AetherError(ERR.VALIDATION, `preset ${presetId} not found`, { presetId });
      for (const id of Object.keys(preset.transforms ?? {})) {
        if (state.entities[id]?.locked === true) throw new AetherError(ERR.VALIDATION, `entity ${id} is locked; preset apply refused`, { entityId: id });
      }
    },
    apply: (params, state, ctx) => {
      const preset = ((state.settings['presets'] ?? {}) as Record<string, { settings: Record<string, unknown>; transforms: Record<string, Record<string, unknown>> }>)[str(params, 'presetId')]!;
      for (const [k, v] of Object.entries(preset.settings ?? {})) state.settings[k] = structuredClone(v);
      for (const [id, transform] of Object.entries(preset.transforms ?? {})) {
        const e = state.entities[id];
        if (!e) continue;
        e.components['Transform'] = ctx.registry.create('Transform', structuredClone(transform));
      }
    },
  },
  {
    type: 'preset.delete',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [], write: [{ kind: 'sceneSetting', key: 'presets' }] }),
    validate: (params, state) => {
      const presetId = str(params, 'presetId');
      if (!((state.settings['presets'] ?? {}) as Record<string, unknown>)[presetId]) throw new AetherError(ERR.VALIDATION, `preset ${presetId} not found`, { presetId });
    },
    apply: (params, state) => {
      const presets = { ...((state.settings['presets'] ?? {}) as Record<string, unknown>) };
      delete presets[str(params, 'presetId')];
      state.settings['presets'] = presets;
    },
  },
  {
    type: 'scene.importConfig',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const config = (params['config'] ?? {}) as { settings?: Record<string, unknown>; entities?: { id?: unknown }[] };
      const write: Scope[] = [{ kind: 'collection', name: 'scene.entities' }];
      for (const k of Object.keys(config.settings ?? {})) write.push({ kind: 'sceneSetting', key: k });
      for (const e of config.entities ?? []) if (typeof e.id === 'string') write.push({ kind: 'existence', entityId: e.id });
      return { read: [], write };
    },
    validate: (params, state, ctx) => {
      const config = params['config'] as { settings?: unknown; entities?: unknown; version?: unknown; format?: unknown } | undefined;
      if (!config || typeof config !== 'object') throw new AetherError(ERR.VALIDATION, 'config object required');
      if (config.format !== undefined && config.format !== 'aether-scene-config') {
        throw new AetherError(ERR.VALIDATION, `unsupported config format: ${String(config.format)}`);
      }
      if (config.version !== undefined) {
        if (typeof config.version !== 'number' || !Number.isInteger(config.version) || config.version < 0) {
          throw new AetherError(ERR.VALIDATION, 'config.version must be a non-negative integer');
        }
        if (config.version > 1) throw new AetherError(ERR.VALIDATION, `config version ${config.version} newer than supported 1 (migration unavailable)`);
      }
      // Hostile-input guards: bounded depth + prototype-pollution keys.
      const scan = (v: unknown, depth: number): void => {
        if (depth > 40) throw new AetherError(ERR.VALIDATION, 'config nesting too deep (>40)');
        if (Array.isArray(v)) { for (const x of v) scan(x, depth + 1); return; }
        if (v && typeof v === 'object') {
          for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
              throw new AetherError(ERR.VALIDATION, `forbidden key in config: ${k}`);
            }
            scan(x, depth + 1);
          }
        }
      };
      scan(config, 0);
      if (config.settings !== undefined && (typeof config.settings !== 'object' || config.settings === null || Array.isArray(config.settings))) {
        throw new AetherError(ERR.VALIDATION, 'config.settings must be an object');
      }
      if (config.entities !== undefined) {
        if (!Array.isArray(config.entities)) throw new AetherError(ERR.VALIDATION, 'config.entities must be an array');
        const ids = new Set<string>();
        for (const raw of config.entities as Record<string, unknown>[]) {
          if (!raw || typeof raw !== 'object') throw new AetherError(ERR.VALIDATION, 'entity entries must be objects');
          const id = raw['id'];
          if (typeof id !== 'string' || id.length === 0) throw new AetherError(ERR.VALIDATION, 'entity.id must be a non-empty string');
          if (id.includes(':')) throw new AetherError(ERR.VALIDATION, `entity.id must not contain ":": ${id}`);
          if (ids.has(id)) throw new AetherError(ERR.VALIDATION, `duplicate entity id in import: ${id}`);
          ids.add(id);
          if (state.entities[id]?.locked === true) throw new AetherError(ERR.VALIDATION, `entity ${id} is locked; import refused`, { entityId: id });
          const comps = raw['components'];
          if (comps !== undefined) {
            if (typeof comps !== 'object' || comps === null || Array.isArray(comps)) throw new AetherError(ERR.VALIDATION, `entity ${id} components must be an object`);
            for (const [type, data] of Object.entries(comps as Record<string, Record<string, unknown>>)) {
              const errors = ctx.registry.validate(type, data ?? {});
              if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
            }
          }
        }
        // Parent references must resolve (in state or in the import itself), no cycles.
        for (const raw of config.entities as Record<string, unknown>[]) {
          const parentId = raw['parentId'];
          if (parentId !== undefined && parentId !== null && typeof parentId !== 'string') throw new AetherError(ERR.VALIDATION, 'parentId must be string|null');
          if (typeof parentId === 'string' && !state.entities[parentId] && !ids.has(parentId)) {
            throw new AetherError(ERR.VALIDATION, `parent ${parentId} not found for entity ${String(raw['id'])}`);
          }
        }
      }
    },
    apply: (params, state, ctx) => {
      const config = params['config'] as { settings?: Record<string, unknown>; entities?: Record<string, unknown>[] };
      for (const [k, v] of Object.entries(config.settings ?? {})) state.settings[k] = structuredClone(v);
      for (const raw of config.entities ?? []) {
        const id = raw['id'] as string;
        const existing = state.entities[id];
        const e: EntityData = existing ?? emptyEntity(id, typeof raw['name'] === 'string' ? raw['name'] : id);
        // Merge: known fields replaced when present; unknown keys preserved
        // from both sides (imported unknown keys win, existing kept otherwise).
        for (const [k, v] of Object.entries(raw)) {
          if (k === 'components') continue;
          (e as Record<string, unknown>)[k] = structuredClone(v);
        }
        if (typeof raw['name'] !== 'string') e.name = existing?.name ?? id;
        if (!Array.isArray(e.tags)) e.tags = [];
        if (raw['components'] && typeof raw['components'] === 'object') {
          const comps: Record<string, Record<string, unknown>> = {};
          for (const [type, data] of Object.entries(raw['components'] as Record<string, Record<string, unknown>>)) {
            comps[type] = ctx.registry.create(type, data ?? {});
          }
          e.components = comps;
        }
        if (!e.components['Transform']) e.components['Transform'] = ctx.registry.create('Transform');
        state.entities[id] = e;
      }
      // Cycle check on the merged hierarchy.
      for (const e of Object.values(state.entities)) {
        let cur: string | null = e.parentId;
        const seen = new Set<string>([e.id]);
        while (cur) {
          if (seen.has(cur)) throw new AetherError(ERR.VALIDATION, `parent cycle at ${e.id}`);
          seen.add(cur);
          cur = state.entities[cur]?.parentId ?? null;
        }
      }
    },
  },
  {
    type: 'mod.install',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [], write: [{ kind: 'sceneSetting', key: 'mods' }] }),
    validate: (params, state, ctx) => {
      const m = params['manifest'] as Record<string, unknown> | undefined;
      if (!m || typeof m !== 'object') throw new AetherError(ERR.VALIDATION, 'manifest object required');
      const id = m['id'];
      if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-_]*$/.test(id)) throw new AetherError(ERR.VALIDATION, 'manifest.id must be a slug (a-z0-9-_)');
      if (typeof m['name'] !== 'string' || m['name'].length === 0) throw new AetherError(ERR.VALIDATION, 'manifest.name required');
      if (typeof m['version'] !== 'string' || !/^\d+\.\d+\.\d+$/.test(m['version'])) throw new AetherError(ERR.VALIDATION, 'manifest.version must be x.y.z');
      const mods = (state.settings['mods'] ?? {}) as Record<string, unknown>;
      if (mods[id]) throw new AetherError(ERR.VALIDATION, `mod ${id} already installed (uninstall first)`, { modId: id });
      if (m['settings'] !== undefined && (typeof m['settings'] !== 'object' || m['settings'] === null || Array.isArray(m['settings']))) {
        throw new AetherError(ERR.VALIDATION, 'manifest.settings must be an object');
      }
      if (m['templates'] !== undefined) {
        if (!Array.isArray(m['templates'])) throw new AetherError(ERR.VALIDATION, 'manifest.templates must be an array');
        for (const tpl of m['templates'] as Record<string, unknown>[]) {
          if (!tpl || typeof tpl['name'] !== 'string') throw new AetherError(ERR.VALIDATION, 'template.name required');
          const comps = (tpl['components'] ?? {}) as Record<string, Record<string, unknown>>;
          for (const [type, data] of Object.entries(comps)) {
            const errors = ctx.registry.validate(type, data ?? {});
            if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
          }
        }
      }
    },
    apply: (params, state) => {
      const m = params['manifest'] as Record<string, unknown>;
      const mods = { ...((state.settings['mods'] ?? {}) as Record<string, unknown>) };
      mods[m['id'] as string] = {
        id: m['id'], name: m['name'], version: m['version'],
        ...(typeof m['description'] === 'string' ? { description: m['description'] } : {}),
        settings: structuredClone((m['settings'] ?? {}) as Record<string, unknown>),
        templates: structuredClone((m['templates'] ?? []) as unknown[]),
        enabled: true,
      };
      state.settings['mods'] = mods;
    },
  },
  {
    type: 'mod.setEnabled',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [], write: [{ kind: 'sceneSetting', key: 'mods' }] }),
    validate: (params, state) => {
      const mods = (state.settings['mods'] ?? {}) as Record<string, unknown>;
      if (!mods[str(params, 'modId')]) throw new AetherError(ERR.VALIDATION, `mod ${str(params, 'modId')} not installed`);
      if (typeof params['enabled'] !== 'boolean') throw new AetherError(ERR.VALIDATION, 'enabled must be boolean');
    },
    apply: (params, state) => {
      const mods = { ...((state.settings['mods'] ?? {}) as Record<string, Record<string, unknown>>) };
      mods[str(params, 'modId')] = { ...mods[str(params, 'modId')], enabled: params['enabled'] };
      state.settings['mods'] = mods;
    },
  },
  {
    type: 'mod.setSetting',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [], write: [{ kind: 'sceneSetting', key: 'mods' }] }),
    validate: (params, state) => {
      const mods = (state.settings['mods'] ?? {}) as Record<string, unknown>;
      if (!mods[str(params, 'modId')]) throw new AetherError(ERR.VALIDATION, `mod ${str(params, 'modId')} not installed`);
      str(params, 'key');
    },
    apply: (params, state) => {
      const mods = { ...((state.settings['mods'] ?? {}) as Record<string, Record<string, unknown>>) };
      const mod = { ...mods[str(params, 'modId')]! };
      const settings = { ...((mod['settings'] ?? {}) as Record<string, unknown>) };
      settings[str(params, 'key')] = structuredClone(params['value']);
      mod['settings'] = settings;
      mods[str(params, 'modId')] = mod;
      state.settings['mods'] = mods;
    },
  },
  {
    type: 'mod.uninstall',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [], write: [{ kind: 'sceneSetting', key: 'mods' }] }),
    validate: (params, state) => {
      const mods = (state.settings['mods'] ?? {}) as Record<string, unknown>;
      if (!mods[str(params, 'modId')]) throw new AetherError(ERR.VALIDATION, `mod ${str(params, 'modId')} not installed`);
    },
    apply: (params, state) => {
      const mods = { ...((state.settings['mods'] ?? {}) as Record<string, unknown>) };
      delete mods[str(params, 'modId')];
      state.settings['mods'] = mods;
    },
  },
  {
    type: 'mod.instantiateTemplate',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'sceneSetting', key: 'mods' }],
      write: [{ kind: 'existence', entityId: str(params, 'entityId') }, { kind: 'collection', name: 'scene.entities' }],
    }),
    validate: (params, state) => {
      const mods = (state.settings['mods'] ?? {}) as Record<string, { enabled?: boolean; templates?: { name: string }[] }>;
      const mod = mods[str(params, 'modId')];
      if (!mod) throw new AetherError(ERR.VALIDATION, `mod ${str(params, 'modId')} not installed`);
      if (mod.enabled !== true) throw new AetherError(ERR.VALIDATION, `mod ${str(params, 'modId')} is disabled`);
      if (!(mod.templates ?? []).some((t) => t.name === str(params, 'templateName'))) {
        throw new AetherError(ERR.VALIDATION, `template ${str(params, 'templateName')} not found in mod`);
      }
      mustAbsent(state, str(params, 'entityId'));
    },
    apply: (params, state, ctx) => {
      const mods = (state.settings['mods'] ?? {}) as Record<string, { templates?: { name: string; components?: Record<string, Record<string, unknown>> }[] }>;
      const tpl = mods[str(params, 'modId')]!.templates!.find((t) => t.name === str(params, 'templateName'))!;
      const e = emptyEntity(str(params, 'entityId'), typeof params['name'] === 'string' ? params['name'] : tpl.name);
      for (const [type, data] of Object.entries(tpl.components ?? {})) {
        e.components[type] = ctx.registry.create(type, data ?? {});
      }
      if (!e.components['Transform']) e.components['Transform'] = ctx.registry.create('Transform');
      const pos = params['position'] as { x: number; y: number; z: number } | undefined;
      if (pos && typeof pos.x === 'number') e.components['Transform']!['position'] = { x: pos.x, y: pos.y ?? 0, z: pos.z ?? 0 };
      state.entities[e.id] = e;
    },
  },
  // ---- G3 skeletal animation (2.3.0) -------------------------------------
  // Authoritative animation state changes. Playback clocks stay
  // presentation-local; what M0 owns is the definition + commanded
  // state/parameters/playback flags, all WAL-committed and undoable.
  {
    type: 'animation.setStateMachine',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'component', entityId: str(params, 'entityId'), componentType: 'Animator' }],
    }),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const sm = params['stateMachine'];
      if (sm !== null) {
        const errors = validateStateMachine(sm);
        if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
      }
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const existing = e.components['Animator'] ?? ctx.registry.create('Animator');
      const sm = params['stateMachine'];
      if (sm === null) {
        e.components['Animator'] = { ...existing, stateMachine: null, currentState: '' };
      } else {
        const def = normalizeStateMachine(structuredClone(sm) as AnimStateMachineDef);
        e.components['Animator'] = {
          ...existing,
          stateMachine: def,
          currentState: def.initialState,
          parameters: defaultAnimParameters(def),
        };
      }
    },
  },
  {
    type: 'animation.setState',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'field', entityId: str(params, 'entityId'), componentType: 'Animator', field: 'currentState' }],
    }),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const e = mustEntity(state, str(params, 'entityId'));
      const anim = e.components['Animator'];
      if (!anim) throw new AetherError(ERR.VALIDATION, `entity ${str(params, 'entityId')} has no Animator component`);
      const target = str(params, 'state');
      const sm = anim['stateMachine'] as AnimStateMachineDef | null;
      if (sm) {
        if (!sm.states.some((s) => s.name === target)) {
          throw new AetherError(ERR.VALIDATION, `state '${target}' is not defined in the entity's state machine`);
        }
      } else if (typeof anim['clip'] !== 'string' || anim['clip'] === '') {
        throw new AetherError(ERR.VALIDATION, 'entity Animator has neither a state machine nor a direct clip');
      }
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const existing = e.components['Animator'] ?? ctx.registry.create('Animator');
      const sm = existing['stateMachine'] as AnimStateMachineDef | null;
      e.components['Animator'] = sm
        ? { ...existing, currentState: str(params, 'state') }
        : { ...existing, clip: str(params, 'state') };
    },
  },
  {
    type: 'animation.setParameter',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'field', entityId: str(params, 'entityId'), componentType: 'Animator', field: 'parameters' }],
    }),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const e = mustEntity(state, str(params, 'entityId'));
      const anim = e.components['Animator'];
      if (!anim) throw new AetherError(ERR.VALIDATION, `entity ${str(params, 'entityId')} has no Animator component`);
      const name = str(params, 'name');
      const value = params['value'];
      if (typeof value !== 'number' && typeof value !== 'boolean') {
        throw new AetherError(ERR.VALIDATION, 'param value must be a number or boolean');
      }
      if (typeof value === 'number' && !Number.isFinite(value)) throw new AetherError(ERR.VALIDATION, 'param value must be finite');
      const sm = anim['stateMachine'] as AnimStateMachineDef | null;
      if (sm) {
        const pdef = sm.parameters.find((p) => p.name === name);
        if (!pdef) throw new AetherError(ERR.VALIDATION, `parameter '${name}' is not defined in the entity's state machine`);
        if (pdef.type === 'float' && typeof value !== 'number') throw new AetherError(ERR.VALIDATION, `parameter '${name}' is float; value must be a number`);
        if (pdef.type !== 'float' && typeof value !== 'boolean') throw new AetherError(ERR.VALIDATION, `parameter '${name}' is ${pdef.type}; value must be a boolean`);
      }
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const existing = e.components['Animator'] ?? ctx.registry.create('Animator');
      const parameters = { ...((existing['parameters'] ?? {}) as Record<string, unknown>) };
      parameters[str(params, 'name')] = params['value'];
      e.components['Animator'] = { ...existing, parameters };
    },
  },
  {
    type: 'animation.setPlayback',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'component', entityId: str(params, 'entityId'), componentType: 'Animator' }],
    }),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const e = mustEntity(state, str(params, 'entityId'));
      if (!e.components['Animator']) throw new AetherError(ERR.VALIDATION, `entity ${str(params, 'entityId')} has no Animator component`);
      const merged = { ...e.components['Animator'] };
      if (params['playing'] !== undefined) merged['playing'] = params['playing'];
      if (params['speed'] !== undefined) merged['speed'] = params['speed'];
      if (params['rootMotion'] !== undefined) merged['rootMotion'] = params['rootMotion'];
      if (params['clip'] !== undefined) merged['clip'] = params['clip'];
      const errors = validateAnimatorComponent(merged);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const existing = e.components['Animator'] ?? ctx.registry.create('Animator');
      const next = { ...existing };
      if (params['playing'] !== undefined) next['playing'] = params['playing'];
      if (params['speed'] !== undefined) next['speed'] = params['speed'];
      if (params['rootMotion'] !== undefined) next['rootMotion'] = params['rootMotion'];
      if (params['clip'] !== undefined) next['clip'] = params['clip'];
      e.components['Animator'] = next;
    },
  },
  // ---- G2 2D pipeline (2.3.0) --------------------------------------------
  // Authoritative 2D authoring: tilemap replacement, atomic tile
  // painting, sprite and 2D camera setup. Deep validation names the
  // concrete defect (layer, coordinates, tile id); a paint batch is
  // all-or-nothing so a bad edit can never half-apply.
  {
    type: 'twod.setTilemap',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'component', entityId: str(params, 'entityId'), componentType: 'Tilemap' }],
    }),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      mustEntity(state, str(params, 'entityId'));
      const errors: string[] = [];
      errors.push(...validateTileset(params['tileset']));
      if (errors.length === 0) {
        errors.push(...validateTilemapData(
          { width: params['width'], height: params['height'], tileSize: params['tileSize'], layers: params['layers'] },
          params['tileset'] as TilesetDef,
        ));
      }
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const existing = e.components['Tilemap'] ?? ctx.registry.create('Tilemap');
      e.components['Tilemap'] = {
        ...existing,
        tileset: structuredClone(params['tileset']),
        width: params['width'],
        height: params['height'],
        tileSize: params['tileSize'],
        layers: structuredClone(params['layers']),
        ...(params['texture'] !== undefined ? { texture: structuredClone(params['texture']) } : {}),
      };
    },
    assetRefs: (params) => {
      const tex = params['texture'] as { assetId?: unknown; contentHash?: string } | undefined;
      return tex && typeof tex.assetId === 'string' && tex.assetId !== ''
        ? [{ assetId: tex.assetId, contentHash: tex.contentHash }]
        : [];
    },
  },
  {
    type: 'twod.paintTiles',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'field', entityId: str(params, 'entityId'), componentType: 'Tilemap', field: 'layers' }],
    }),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const e = mustEntity(state, str(params, 'entityId'));
      const tm = e.components['Tilemap'];
      if (!tm) throw new AetherError(ERR.VALIDATION, `entity ${str(params, 'entityId')} has no Tilemap component`);
      const tileset = tm['tileset'] as TilesetDef | null;
      if (!tileset) throw new AetherError(ERR.VALIDATION, 'tilemap has no tileset; set one with twod.setTilemap first');
      const tilemap: TilemapData = {
        width: tm['width'] as number, height: tm['height'] as number,
        tileSize: tm['tileSize'] as number, layers: tm['layers'] as TilemapData['layers'],
      };
      const errors = validatePaintEdits(params['edits'], tilemap, tileset);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
    },
    apply: (params, state) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const tm = e.components['Tilemap']!;
      const layers = structuredClone(tm['layers']) as TilemapData['layers'];
      const byName = new Map(layers.map((l) => [l.name, l]));
      const width = tm['width'] as number;
      for (const edit of params['edits'] as PaintEdit[]) {
        byName.get(edit.layer)!.tiles[edit.y * width + edit.x] = edit.tile;
      }
      e.components['Tilemap'] = { ...tm, layers };
    },
  },
  {
    type: 'twod.setSprite',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'component', entityId: str(params, 'entityId'), componentType: 'SpriteRenderer' }],
    }),
    validate: (params, state, ctx) => {
      mustUnlocked(state, str(params, 'entityId'));
      const e = mustEntity(state, str(params, 'entityId'));
      const merged = { ...(e.components['SpriteRenderer'] ?? ctx.registry.create('SpriteRenderer')) };
      for (const f of ['texture', 'sheet', 'animation', 'frame', 'flipX', 'flipY', 'layer', 'orderInLayer', 'ySort', 'pivotX', 'pivotY', 'playing', 'speed', 'color']) {
        if (params[f] !== undefined) merged[f] = params[f];
      }
      const errors = validateSpriteRenderer(merged);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const next = { ...(e.components['SpriteRenderer'] ?? ctx.registry.create('SpriteRenderer')) };
      for (const f of ['texture', 'sheet', 'animation', 'frame', 'flipX', 'flipY', 'layer', 'orderInLayer', 'ySort', 'pivotX', 'pivotY', 'playing', 'speed', 'color']) {
        if (params[f] !== undefined) next[f] = structuredClone(params[f]);
      }
      e.components['SpriteRenderer'] = next;
    },
    assetRefs: (params) => {
      const tex = params['texture'] as { assetId?: unknown; contentHash?: string } | undefined;
      return tex && typeof tex.assetId === 'string' && tex.assetId !== ''
        ? [{ assetId: tex.assetId, contentHash: tex.contentHash }]
        : [];
    },
  },
  {
    type: 'twod.setCamera',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'component', entityId: str(params, 'entityId'), componentType: 'Camera2D' }],
    }),
    validate: (params, state, ctx) => {
      mustUnlocked(state, str(params, 'entityId'));
      const e = mustEntity(state, str(params, 'entityId'));
      const merged = { ...(e.components['Camera2D'] ?? ctx.registry.create('Camera2D')) };
      for (const f of ['zoom', 'viewHeight', 'followEntityId', 'smoothing', 'bounds', 'offsetX', 'offsetY']) {
        if (params[f] !== undefined) merged[f] = params[f];
      }
      const errors = validateCamera2D(merged);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
      const follow = merged['followEntityId'];
      if (typeof follow === 'string' && follow !== '' && follow !== '__player' && !state.entities[follow]) {
        throw new AetherError(ERR.VALIDATION, `followEntityId '${follow}' does not exist in the scene`);
      }
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const next = { ...(e.components['Camera2D'] ?? ctx.registry.create('Camera2D')) };
      for (const f of ['zoom', 'viewHeight', 'followEntityId', 'smoothing', 'bounds', 'offsetX', 'offsetY']) {
        if (params[f] !== undefined) next[f] = structuredClone(params[f]);
      }
      e.components['Camera2D'] = next;
    },
  },
  {
    // M18: restore a full scene state from a version snapshot. This is the
    // ONLY authority path for rollback/migration application: the payload is
    // validated (and format-migrated) before apply, the whole replacement is
    // one WAL-committed, undoable command, and `expectedCurrentHash` gives
    // optimistic concurrency so a stale restore can never silently overwrite
    // newer edits. Capability scene.admin: owner-held by default; plugins
    // (scene.edit only via the M27 gate) can never restore.
    type: 'scene.restoreVersion',
    capability: 'scene.admin',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const write: Scope[] = [{ kind: 'collection', name: 'scene.entities' }];
      const scene = (params['scene'] ?? {}) as { entities?: Record<string, unknown>; settings?: Record<string, unknown> };
      const ids = new Set([...Object.keys(state.entities), ...Object.keys(scene.entities ?? {})]);
      for (const id of ids) write.push({ kind: 'existence', entityId: id });
      const keys = new Set([...Object.keys(state.settings), ...Object.keys(scene.settings ?? {})]);
      for (const k of keys) write.push({ kind: 'sceneSetting', key: k });
      write.push({ kind: 'terrainRegion', rect: { x0: -1_000_000, z0: -1_000_000, x1: 1_000_000, z1: 1_000_000 } });
      return { read: [{ kind: 'collection', name: 'scene.entities' }], write };
    },
    validate: (params, state) => {
      const scene = params['scene'];
      if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
        throw new AetherError(ERR.VALIDATION, 'param scene must be a scene object');
      }
      // Full structural validation + format migration; throws on newer or
      // malformed formats (never guesses).
      const restored = validateSceneData(structuredClone(scene));
      if (restored.sceneId !== state.sceneId) {
        throw new AetherError(ERR.VALIDATION, `restore payload sceneId ${restored.sceneId} does not match current scene ${state.sceneId}`);
      }
      const expected = params['expectedCurrentHash'];
      if (expected !== undefined) {
        if (typeof expected !== 'string') throw new AetherError(ERR.VALIDATION, 'expectedCurrentHash must be a string');
        const actual = stateHash(state);
        if (actual !== expected) {
          throw new AetherError(ERR.CONFLICT, 'scene changed since the restore was prepared (expectedCurrentHash mismatch); refusing to overwrite newer edits', { expected, actual });
        }
      }
      if (params['sourceVersion'] !== undefined && typeof params['sourceVersion'] !== 'number') {
        throw new AetherError(ERR.VALIDATION, 'sourceVersion must be a number');
      }
    },
    assetRefs: (params) => {
      const refs: AssetRef[] = [];
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) { v.forEach(walk); return; }
        if (v && typeof v === 'object') {
          const o = v as Record<string, unknown>;
          if (typeof o['assetId'] === 'string' && o['assetId'] !== '') {
            refs.push({ assetId: o['assetId'], contentHash: typeof o['contentHash'] === 'string' ? o['contentHash'] : undefined });
          }
          Object.values(o).forEach(walk);
        }
      };
      walk((params['scene'] as { entities?: unknown } | undefined)?.entities);
      return refs;
    },
    apply: (params, state) => {
      const restored = validateSceneData(structuredClone(params['scene']));
      const target = state as unknown as Record<string, unknown>;
      const src = restored as unknown as Record<string, unknown>;
      for (const k of Object.keys(target)) delete target[k];
      for (const [k, v] of Object.entries(src)) target[k] = structuredClone(v);
    },
  },
];

export class CommandRegistry {
  private defs = new Map<string, CommandDef>();
  constructor(defs: CommandDef[] = BUILTIN_COMMANDS) {
    for (const d of defs) this.defs.set(d.type, d);
  }
  get(type: string): CommandDef | undefined { return this.defs.get(type); }
  register(def: CommandDef): void { this.defs.set(def.type, def); }
  types(): string[] { return [...this.defs.keys()]; }
}
