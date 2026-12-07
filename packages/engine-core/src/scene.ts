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
  // ---- G2 2D pipeline (2.3.0) -------------------------------------------
  r.register({
    type: 'SpriteRenderer',
    fields: {
      texture: { type: 'assetRef', default: { assetId: '' } },
      // SpriteSheetDef (see two-d.ts) or null for a single-frame sprite.
      sheet: { type: 'any', default: null },
      // Current sheet animation name ('' = static frame).
      animation: { type: 'string', default: '' },
      frame: { type: 'number', default: 0, min: 0 },
      flipX: { type: 'boolean', default: false },
      flipY: { type: 'boolean', default: false },
      // Render layer name; order comes from settings.twoD.layers.
      layer: { type: 'string', default: 'Default' },
      orderInLayer: { type: 'number', default: 0 },
      // Sort by world Y within the layer (lower Y draws on top).
      ySort: { type: 'boolean', default: false },
      pivotX: { type: 'number', default: 0.5, min: 0, max: 1 },
      pivotY: { type: 'number', default: 0.5, min: 0, max: 1 },
      playing: { type: 'boolean', default: true },
      speed: { type: 'number', default: 1, min: 0 },
      color: { type: 'color', default: '#ffffff' },
    },
  });
  r.register({
    type: 'Tilemap',
    fields: {
      // TilesetDef (see two-d.ts) or null until authored.
      tileset: { type: 'any', default: null },
      // Tileset texture asset; empty = untextured (palette-colored tiles).
      texture: { type: 'assetRef', default: { assetId: '' } },
      width: { type: 'number', default: 1, min: 1 },
      height: { type: 'number', default: 1, min: 1 },
      tileSize: { type: 'number', default: 1, min: 0.01 },
      layers: { type: 'any', default: [{ name: 'ground', collision: true, tiles: [0] }] },
    },
  });
  r.register({
    type: 'Camera2D',
    fields: {
      zoom: { type: 'number', default: 1, min: 0.01 },
      // World units visible vertically at zoom 1.
      viewHeight: { type: 'number', default: 12, min: 0.1 },
      followEntityId: { type: 'string', default: '' },
      // 0 = instant follow, 1 = never catches up (lerp factor per second-ish).
      smoothing: { type: 'number', default: 0.12, min: 0, max: 1 },
      bounds: { type: 'any', default: null },
      offsetX: { type: 'number', default: 0 },
      offsetY: { type: 'number', default: 0 },
    },
  });
  r.register({
    type: 'Collider2D',
    fields: {
      shape: { type: 'string', default: 'aabb' }, // aabb|circle
      sizeX: { type: 'number', default: 1, min: 0.01 },
      sizeY: { type: 'number', default: 1, min: 0.01 },
      radius: { type: 'number', default: 0.5, min: 0.01 },
      offsetX: { type: 'number', default: 0 },
      offsetY: { type: 'number', default: 0 },
      isTrigger: { type: 'boolean', default: false },
    },
  });
  r.register({
    type: 'CharacterController2D',
    fields: {
      moveSpeed: { type: 'number', default: 6, min: 0 },
      jumpSpeed: { type: 'number', default: 13, min: 0 },
      gravity: { type: 'number', default: 30, min: 0 },
      maxFallSpeed: { type: 'number', default: 22, min: 0 },
      coyoteTime: { type: 'number', default: 0.1, min: 0 },
      jumpBufferTime: { type: 'number', default: 0.12, min: 0 },
    },
  });
  r.register({
    type: 'MovingPlatform2D',
    fields: {
      // Waypoints [{x,y}] in world space; platform moves between them.
      points: { type: 'any', default: [] },
      speed: { type: 'number', default: 2, min: 0 },
      pingpong: { type: 'boolean', default: true },
    },
  });
  // ---- G1 RPG framework (2.3.0) ------------------------------------------
  // Item instances live in the settings.rpg registry (single
  // ownership authority); RpgActor holds progression state only.
  r.register({
    type: 'RpgActor',
    fields: {
      classId: { type: 'string', default: '' },
      level: { type: 'number', default: 1, min: 1 },
      xp: { type: 'number', default: 0, min: 0 },
      hp: { type: 'number', default: 1, min: 0 },
      mp: { type: 'number', default: 0, min: 0 },
      gold: { type: 'number', default: 0, min: 0 },
      capacity: { type: 'number', default: 20, min: 1 },
      storageCapacity: { type: 'number', default: 50, min: 0 },
      skillPoints: { type: 'number', default: 0, min: 0 },
      learnedSkills: { type: 'any', default: [] },
      quests: { type: 'any', default: {} },
      flags: { type: 'any', default: {} },
      statusEffects: { type: 'any', default: [] },
      battleSeq: { type: 'number', default: 0, min: 0 },
    },
  });
  r.register({
    type: 'RpgBattle',
    fields: {
      active: { type: 'boolean', default: false },
      encounterId: { type: 'string', default: '' },
      seed: { type: 'number', default: 0, min: 0 },
      rngState: { type: 'number', default: 0, min: 0 },
      round: { type: 'number', default: 1, min: 1 },
      turnIndex: { type: 'number', default: 0, min: 0 },
      turnOrder: { type: 'any', default: [] },
      combatants: { type: 'any', default: [] },
      phase: { type: 'string', default: 'idle' },
      settled: { type: 'boolean', default: false },
      settleTxId: { type: 'string', default: '' },
      kills: { type: 'any', default: [] },
      enemyEntityIds: { type: 'any', default: [] },
      fleeAllowed: { type: 'boolean', default: true },
      log: { type: 'any', default: [] },
    },
  });
  r.register({
    type: 'RpgNpc',
    fields: {
      dialogueId: { type: 'string', default: '' },
      shopId: { type: 'string', default: '' },
      displayName: { type: 'string', default: 'NPC' },
      // Gold cost of a full rest at this NPC (0 = no inn service).
      innCost: { type: 'number', default: 0, min: 0 },
    },
  });
  r.register({
    type: 'RpgEnemy',
    fields: {
      enemyDefId: { type: 'string', default: '' },
      groupId: { type: 'string', default: '' },
      behavior: { type: 'string', default: 'patrol' }, // patrol|chase|idle
      senseRange: { type: 'number', default: 5, min: 0 },
      speed: { type: 'number', default: 1.2, min: 0 },
      patrolPoints: { type: 'any', default: [] },
      respawn: { type: 'boolean', default: false },
      fleeAllowed: { type: 'boolean', default: true },
    },
  });
  // ---- G4 Card/board framework (2.3.0) -----------------------------------
  // Match state lives in settings.cards (single zone authority);
  // CardsSeat anchors a player seat + deck choice in the scene.
  r.register({
    type: 'CardsSeat',
    fields: {
      playerId: { type: 'string', default: '' },
      deckId: { type: 'string', default: '' },
      isAi: { type: 'boolean', default: false },
      displayName: { type: 'string', default: 'Player' },
    },
  });
  // ---- G5 Racing framework (2.3.0) ---------------------------------------
  // Race state lives in settings.racing (single authority);
  // RacingEntry anchors a racer + vehicle choice in the scene.
  r.register({
    type: 'RacingEntry',
    fields: {
      racerId: { type: 'string', default: '' },
      vehicleId: { type: 'string', default: '' },
      isAi: { type: 'boolean', default: false },
      displayName: { type: 'string', default: 'Racer' },
    },
  });
  // ---- G8 RTS / tower-defense framework (2.3.0) ---------------------------
  // The RtsMatch component on one anchor entity carries the RTS
  // database and the authoritative match state (single authority;
  // deep-validated on scene load, see serialize.ts). A fresh
  // anchor has database/match null until rts.setDatabase runs.
  r.register({
    type: 'RtsMatch',
    fields: {
      database: { type: 'any', default: null },
      match: { type: 'any', default: null },
      enabled: { type: 'boolean', default: true },
    },
  });
  // ---- G6 Voxel streaming framework (2.3.0) -------------------------------
  // The VoxelWorld component on one anchor entity carries the
  // authoritative voxel world (database + edited chunk records
  // + session ledger; deep-validated on scene load, see
  // serialize.ts). A fresh anchor has world null until
  // voxel.setWorld runs.
  r.register({
    type: 'VoxelWorld',
    fields: {
      world: { type: 'any', default: null },
      enabled: { type: 'boolean', default: true },
    },
  });
  return r;
}
