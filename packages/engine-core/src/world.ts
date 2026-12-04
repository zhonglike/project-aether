// Runtime ECS: uint32 runtime IDs <-> persistent UUIDs, component stores,
// queries. The runtime World is built from SceneData; the editor mirror works
// on SceneData directly. M0 keeps the ECS deliberately small but real.
import type { SceneData } from './scene.js';

export type RuntimeId = number;

export class World {
  private nextId = 1;
  private uuidToRuntime = new Map<string, RuntimeId>();
  private runtimeToUuid = new Map<RuntimeId, string>();
  private stores = new Map<string, Map<RuntimeId, Record<string, unknown>>>();
  private tags = new Map<RuntimeId, Set<string>>();
  private parents = new Map<RuntimeId, RuntimeId | null>();
  private names = new Map<RuntimeId, string>();

  static fromScene(scene: SceneData): World {
    const w = new World();
    for (const e of Object.values(scene.entities)) {
      const rid = w.allocate(e.id);
      w.names.set(rid, e.name);
      w.tags.set(rid, new Set(e.tags));
      for (const [type, data] of Object.entries(e.components)) {
        w.setComponent(rid, type, structuredClone(data));
      }
    }
    for (const e of Object.values(scene.entities)) {
      const rid = w.uuidToRuntime.get(e.id)!;
      w.parents.set(rid, e.parentId ? (w.uuidToRuntime.get(e.parentId) ?? null) : null);
    }
    return w;
  }

  private allocate(uuid: string): RuntimeId {
    const existing = this.uuidToRuntime.get(uuid);
    if (existing !== undefined) return existing;
    const rid = this.nextId++;
    this.uuidToRuntime.set(uuid, rid);
    this.runtimeToUuid.set(rid, uuid);
    return rid;
  }

  runtimeId(uuid: string): RuntimeId | undefined { return this.uuidToRuntime.get(uuid); }
  uuid(rid: RuntimeId): string | undefined { return this.runtimeToUuid.get(rid); }
  name(rid: RuntimeId): string | undefined { return this.names.get(rid); }
  parent(rid: RuntimeId): RuntimeId | null { return this.parents.get(rid) ?? null; }
  entityCount(): number { return this.runtimeToUuid.size; }

  getComponent(rid: RuntimeId, type: string): Record<string, unknown> | undefined {
    return this.stores.get(type)?.get(rid);
  }
  setComponent(rid: RuntimeId, type: string, data: Record<string, unknown>): void {
    let store = this.stores.get(type);
    if (!store) { store = new Map(); this.stores.set(type, store); }
    store.set(rid, data);
  }
  removeComponent(rid: RuntimeId, type: string): void {
    this.stores.get(type)?.delete(rid);
  }
  hasComponent(rid: RuntimeId, type: string): boolean {
    return this.stores.get(type)?.has(rid) ?? false;
  }

  /** All entities having every listed component type. */
  query(componentTypes: string[]): RuntimeId[] {
    if (componentTypes.length === 0) return [...this.runtimeToUuid.keys()];
    let result: RuntimeId[] | null = null;
    for (const type of componentTypes) {
      const ids = new Set(this.stores.get(type)?.keys() ?? []);
      result = result === null ? [...ids] : result.filter((id) => ids.has(id));
      if (result.length === 0) break;
    }
    return result ?? [];
  }

  queryByTag(tag: string): RuntimeId[] {
    const out: RuntimeId[] = [];
    for (const [rid, set] of this.tags) if (set.has(tag)) out.push(rid);
    return out;
  }

  children(rid: RuntimeId): RuntimeId[] {
    const out: RuntimeId[] = [];
    for (const [child, p] of this.parents) if (p === rid) out.push(child);
    return out;
  }

  /** Write runtime component state back into a SceneData copy. */
  applyToScene(scene: SceneData): SceneData {
    const out = structuredClone(scene);
    for (const [rid, uuid] of this.runtimeToUuid) {
      const e = out.entities[uuid];
      if (!e) continue;
      for (const [type, store] of this.stores) {
        const data = store.get(rid);
        if (data) e.components[type] = structuredClone(data);
        else delete e.components[type];
      }
    }
    return out;
  }
}
