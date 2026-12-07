// Canonical scene data model (formatVersion 2) + component registry.
// SceneData is plain JSON. Unknown keys at scene/entity/component level are
// preserved through round-trips (AGENTS.md rule 6 / ADR-002).

export interface Vec3 { x: number; y: number; z: number }

export interface EntityData {
  id: string;
  name: string;
  parentId: string | null;
  tags: string[];
  /** M9 editor flags (entity.setFlags). visible=false hides in renderers. */
  visible?: boolean;
  /** locked=true rejects edit commands (component/rename/delete/reparent). */
  locked?: boolean;
  /** Editor layer name (default 'Default'); view filtering is editor-local. */
  layer?: string;
  components: Record<string, Record<string, unknown>>;
  [unknownKey: string]: unknown;
}

export interface TerrainGrid {
  width: number;        // vertices along X
  depth: number;        // vertices along Z
  cellSize: number;     // meters per cell
  originX: number;      // world X of vertex (0,0)
  originZ: number;      // world Z of vertex (0,0)
  tileSize: number;     // vertices per tile edge (delta granularity)
  tiles: Record<string, number[]>;        // "tx,tz" -> heights (meters), row-major
  splatTiles?: Record<string, number[]>;  // "tx,tz" -> 4 material weights per vertex
  waterLevel?: number;  // meters; water plane height when set
  [unknownKey: string]: unknown;
}

export interface TerrainData {
  // Legacy sparse heightfield (formatVersion 1): key "x,z" -> height.
  // Migrated into grid at formatVersion 2 when non-empty.
  heights: Record<string, number>;
  grid?: TerrainGrid;
  [unknownKey: string]: unknown;
}

export interface SceneData {
  formatVersion: number;
  sceneId: string;
  name: string;
  settings: Record<string, unknown>;
  entities: Record<string, EntityData>;
  terrain: TerrainData;
  [unknownKey: string]: unknown;
}

export const CURRENT_FORMAT_VERSION = 2;

export function emptyScene(sceneId: string, name: string): SceneData {
  return {
    formatVersion: CURRENT_FORMAT_VERSION,
    sceneId,
    name,
    settings: {},
    entities: {},
    terrain: { heights: {} },
  };
}

export function emptyEntity(id: string, name: string, parentId: string | null = null): EntityData {
  return { id, name, parentId, tags: [], components: {} };
}

// ---- Component registry ----------------------------------------------------

export type FieldType = 'number' | 'string' | 'boolean' | 'vec3' | 'color' | 'assetRef' | 'any';

export interface FieldSchema {
  type: FieldType;
  default: unknown;
  min?: number;
  max?: number;
}

export interface ComponentSchema {
  type: string;
  fields: Record<string, FieldSchema>;
}

export class ComponentRegistry {
  private schemas = new Map<string, ComponentSchema>();

  register(schema: ComponentSchema): void {
    this.schemas.set(schema.type, schema);
  }
  has(type: string): boolean { return this.schemas.has(type); }
  get(type: string): ComponentSchema | undefined { return this.schemas.get(type); }
  types(): string[] { return [...this.schemas.keys()]; }

  /** Create component data with schema defaults, merging provided fields. Unknown provided fields are preserved. */
  create(type: string, provided: Record<string, unknown> = {}): Record<string, unknown> {
    const schema = this.schemas.get(type);
    const out: Record<string, unknown> = {};
    if (schema) {
      for (const [field, fs] of Object.entries(schema.fields)) {
        out[field] = structuredClone(fs.default);
      }
    }
    for (const [k, v] of Object.entries(provided)) out[k] = structuredClone(v);
    return out;
  }

  /** Validate known fields' types/ranges. Unknown fields pass (preserved). Returns error strings. */
  validate(type: string, data: Record<string, unknown>): string[] {
    const schema = this.schemas.get(type);
    if (!schema) return []; // unknown component type: preserved as-is
    const errors: string[] = [];
    for (const [field, fs] of Object.entries(schema.fields)) {
      if (!(field in data)) continue;
      const v = data[field];
      switch (fs.type) {
        case 'number':
          if (typeof v !== 'number' || !Number.isFinite(v)) errors.push(`${type}.${field} must be a finite number`);
          else {
            if (fs.min !== undefined && v < fs.min) errors.push(`${type}.${field} below min ${fs.min}`);
            if (fs.max !== undefined && v > fs.max) errors.push(`${type}.${field} above max ${fs.max}`);
          }
          break;
        case 'string':
          if (typeof v !== 'string') errors.push(`${type}.${field} must be a string`);
          break;
        case 'boolean':
          if (typeof v !== 'boolean') errors.push(`${type}.${field} must be a boolean`);
          break;
        case 'vec3': {
          const o = v as Partial<Vec3> | null;
          if (!o || typeof o !== 'object' || typeof o.x !== 'number' || typeof o.y !== 'number' || typeof o.z !== 'number') {
            errors.push(`${type}.${field} must be a vec3 {x,y,z}`);
          }
          break;
        }
        case 'color':
          if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(v)) errors.push(`${type}.${field} must be a #rrggbb color`);
          break;
        case 'assetRef': {
          const o = v as { assetId?: unknown; contentHash?: unknown } | null;
          if (!o || typeof o !== 'object' || typeof o.assetId !== 'string') errors.push(`${type}.${field} must be an assetRef {assetId, contentHash?}`);
          break;
        }
        case 'any':
          break;
      }
    }
    return errors;
  }
}

/** M0 built-in component set. Later modules extend the registry. */
export function builtinRegistry(): ComponentRegistry {
  const r = new ComponentRegistry();
  r.register({
    type: 'Transform',
    fields: {
      position: { type: 'vec3', default: { x: 0, y: 0, z: 0 } },
      rotation: { type: 'vec3', default: { x: 0, y: 0, z: 0 } }, // euler degrees
      scale: { type: 'vec3', default: { x: 1, y: 1, z: 1 } },
    },
  });
  r.register({
    type: 'MeshRenderer',
    fields: {
      mesh: { type: 'assetRef', default: { assetId: '' } },
      // Built-in primitive used when mesh.assetId is empty:
      // box | sphere | cone | cylinder | rock | tree | bush
      primitive: { type: 'string', default: '' },
      material: { type: 'string', default: 'default' },
      castShadow: { type: 'boolean', default: true },
      receiveShadow: { type: 'boolean', default: true },
    },
  });
  r.register({
    type: 'Light',
    fields: {
      kind: { type: 'string', default: 'point' }, // directional|point|spot
      color: { type: 'color', default: '#ffffff' },
      intensity: { type: 'number', default: 1, min: 0 },
    },
  });
  r.register({
    type: 'Camera',
    fields: {
      fov: { type: 'number', default: 60, min: 1, max: 179 },
      near: { type: 'number', default: 0.1, min: 0.001 },
      far: { type: 'number', default: 1000, min: 0.01 },
    },
  });
  r.register({
    type: 'Collider',
    fields: {
      shape: { type: 'string', default: 'box' }, // box|sphere|capsule|mesh
      size: { type: 'vec3', default: { x: 1, y: 1, z: 1 } },
      // Local offset of the collider center from the entity origin. Bottom-
      // origin meshes (M36 production spec) use offset.y = height/2 so the
      // collider rests on the ground while the mesh origin sits on it (M5).
      offset: { type: 'vec3', default: { x: 0, y: 0, z: 0 } },
      isTrigger: { type: 'boolean', default: false },
    },
  });
  r.register({
    type: 'Rigidbody',
    fields: {
      mass: { type: 'number', default: 1, min: 0 },
      kinematic: { type: 'boolean', default: false },
    },
  });
  // ---- M9 Prefab components ---------------------------------------------
  r.register({
    type: 'PrefabInstance',
    fields: {
      prefabId: { type: 'string', default: '' },
      version: { type: 'number', default: 1, min: 1 },
      members: { type: 'any', default: {} },   // localId -> entityId
      overrides: { type: 'any', default: {} }, // localId -> componentType -> field -> value
    },
  });
  r.register({
    type: 'PrefabMember',
    fields: {
      instanceId: { type: 'string', default: '' },
      localId: { type: 'string', default: '' },
    },
  });
  // ---- M3 World Builder components -------------------------------------
  r.register({
    type: 'Road',
    fields: {
      points: { type: 'any', default: [] }, // [{x,z}] centerline
      width: { type: 'number', default: 4, min: 0.5 },
      surface: { type: 'string', default: 'dirt' }, // dirt|stone|asphalt
    },
  });
  r.register({
    type: 'River',
    fields: {
      points: { type: 'any', default: [] },
      width: { type: 'number', default: 5, min: 0.5 },
      waterLevel: { type: 'number', default: 0 },
    },
  });
  r.register({
    type: 'Bridge',
    fields: {
      from: { type: 'any', default: { x: 0, z: 0 } },
      to: { type: 'any', default: { x: 10, z: 0 } },
      width: { type: 'number', default: 4, min: 0.5 },
      deckHeight: { type: 'number', default: 0 }, // world Y of deck top
      pierSpacing: { type: 'number', default: 8, min: 2 },
    },
  });
  r.register({
    type: 'Building',
    fields: {
      width: { type: 'number', default: 6, min: 1 },
      depth: { type: 'number', default: 5, min: 1 },
      height: { type: 'number', default: 3.2, min: 1 },
      foundationDepth: { type: 'number', default: 0.6, min: 0 },
      roofStyle: { type: 'string', default: 'gable' }, // gable|flat|hip
      wallColor: { type: 'color', default: '#cbb59a' },
      roofColor: { type: 'color', default: '#7a4a35' },
    },
  });
  r.register({
    type: 'WaterBody',
    fields: {
      radius: { type: 'number', default: 10, min: 1 },
      waterLevel: { type: 'number', default: 0 },
    },
  });
  // ---- M6 Game Runtime components ----------------------------------------
  r.register({
    type: 'PlayerStart',
    fields: {
      yaw: { type: 'number', default: 0 }, // spawn facing, degrees
    },
  });
  r.register({
    type: 'Interactable',
    fields: {
      kind: { type: 'string', default: 'pickup' }, // pickup|use|talk
      itemId: { type: 'string', default: '' }, // granted item (pickup)
      prompt: { type: 'string', default: 'Interact' },
      range: { type: 'number', default: 2.5, min: 0.1 },
      once: { type: 'boolean', default: true },
    },
  });
  r.register({
    type: 'Item',
    fields: {
      itemId: { type: 'string', default: '' },
      displayName: { type: 'string', default: 'Item' },
    },
  });
  r.register({
    type: 'Npc',
    fields: {
      behavior: { type: 'string', default: 'patrol' }, // patrol|wander|idle
      speed: { type: 'number', default: 2, min: 0 },
      senseRange: { type: 'number', default: 12, min: 0 },
      patrolPoints: { type: 'any', default: [] }, // [{x,z}]
      displayName: { type: 'string', default: 'NPC' },
    },
  });
  r.register({
    type: 'Quest',
    fields: {
      questId: { type: 'string', default: '' },
      title: { type: 'string', default: 'Quest' },
      objectiveKind: { type: 'string', default: 'collect' }, // collect|reach|talk
      targetId: { type: 'string', default: '' }, // itemId | entityId | npc entityId
      count: { type: 'number', default: 1, min: 1 },
      rewardItemId: { type: 'string', default: '' },
    },
  });
  r.register({
    type: 'Trigger',
    fields: {
      action: { type: 'string', default: 'message' }, // message|questComplete|sceneSwitch
      message: { type: 'string', default: '' },
      questId: { type: 'string', default: '' },
      targetScene: { type: 'string', default: '' },
      radius: { type: 'number', default: 3, min: 0.1 },
      once: { type: 'boolean', default: true },
    },
  });
  // ---- G3 skeletal animation (2.3.0) ------------------------------------
  r.register({
    type: 'Animator',
    fields: {
      // AnimStateMachineDef (see animation.ts) or null for direct clip.
      stateMachine: { type: 'any', default: null },
      // Direct clip playback when stateMachine is null.
      clip: { type: 'string', default: '' },
      // Authored current state (runtime playback state is presentation).
      currentState: { type: 'string', default: '' },
      // Parameter values by name (float|bool|trigger).
      parameters: { type: 'any', default: {} },
      playing: { type: 'boolean', default: true },
      speed: { type: 'number', default: 1, min: 0 },
      rootMotion: { type: 'boolean', default: false },
    },
  });
  return r;
}
