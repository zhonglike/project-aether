// Command definitions: canonical footprint derivation, validation, application.
// Apply functions mutate a draft state; the executor diffs drafts into deltas.
import { AetherError, ERR } from './errors.js';
import type { ComponentRegistry, EntityData, SceneData } from './scene.js';
import { emptyEntity } from './scene.js';
import type { Footprint, Scope } from './footprints.js';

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
  return state.terrain.heights[`${Math.floor(x)},${Math.floor(z)}`] ?? 0;
}

function mustEntity(state: SceneData, id: string): EntityData {
  const e = state.entities[id];
  if (!e) throw new AetherError(ERR.UNKNOWN_ENTITY, `entity ${id} does not exist`, { entityId: id });
  return e;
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
    validate: (params, state) => { mustEntity(state, str(params, 'entityId')); },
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
    validate: (params, state) => { mustEntity(state, str(params, 'entityId')); str(params, 'name'); },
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
      mustEntity(state, id);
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
      mustEntity(state, str(params, 'entityId'));
      const type = str(params, 'componentType');
      const fields = params['fields'];
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new AetherError(ERR.VALIDATION, 'fields must be an object');
      const errors = ctx.registry.validate(type, fields as Record<string, unknown>);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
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
    validate: (params, state) => { mustEntity(state, str(params, 'entityId')); str(params, 'componentType'); },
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
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) state.terrain.heights[`${x},${z}`] = h;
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
