// M14 runtime scripting bridge: the CommandSink + ScriptHost the script
// executor talks to inside the player runtime. All scene/game mutation
// goes through RuntimeScriptBridge (implemented by GameRuntime); the sink
// itself holds no scene state. Transactions snapshot bridge state and
// restore it wholesale on failure (true atomicity at runtime level).

import { EXTERNAL_INTENT_TYPES, type CommandIntent, type CommandSink, type ScriptHost, type SinkResult } from '@aether/scripting';

export interface Vec3Like { x: number; y: number; z: number }

export interface RuntimeScriptBridge {
  setEntityTransform(entityId: string, fields: { position?: Vec3Like; rotation?: Vec3Like; scale?: Vec3Like }): boolean;
  setEntityVisible(entityId: string, visible: boolean): boolean;
  setComponentField(entityId: string, componentType: string, field: string, value: unknown): boolean;
  /** Persistent component-field override: saved + reapplied on load (M14-ACTION-03). */
  setPersistentField(entityId: string, componentType: string, field: string, value: unknown): boolean;
  giveItem(itemId: string, count: number): void;
  setFlag(flag: string, value: boolean): void;
  completeQuest(questId: string): void;
  switchScene(sceneId: string): void;
  applyImpulse(entityId: string, impulse: Vec3Like): boolean;
  setAnimation(entityId: string, patch: { clip?: string; speed?: number; playing?: boolean }): boolean;
  npcTalk(entityId: string): boolean;
  npcSetBehavior(entityId: string, behavior: string): boolean;
  npcMoveTo(entityId: string, target: Vec3Like): boolean;
  showMessage(text: string): void;
  setObjective(text: string): void;
  playSfx(name: string): void;
  sendLocal(channel: string, payload: unknown): void;
  // Queries
  /** Simulation clock in ms (deterministic; drives executor time budgets). */
  nowMs(): number;
  getPosition(entityId: string): Vec3Like | null;
  itemCount(itemId: string): number;
  getFlag(flag: string): boolean;
  /** Quest status + progress (executor maps both to game.getQuestStatus outputs). */
  questStatus(questId: string): { status: string; progress: number };
  isPressed(action: string): boolean;
  raycast(origin: Vec3Like, direction: Vec3Like, maxDistance: number): { hit: boolean; entity: string; distance: number };
  // Transaction support
  snapshot(): unknown;
  restore(snapshot: unknown): void;
}

function vec3(v: unknown): Vec3Like | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const x = o['x'], y = o['y'], z = o['z'];
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null;
  return { x, y, z };
}

const fail = (code: string, message: string): SinkResult => ({ ok: false, code, message });

export class RuntimeCommandSink implements CommandSink {
  constructor(private bridge: RuntimeScriptBridge) {}

  execute(intent: CommandIntent): SinkResult {
    const p = intent.params;
    const b = this.bridge;
    switch (intent.type) {
      case 'scene.setTransform': {
        const fields: { position?: Vec3Like; rotation?: Vec3Like; scale?: Vec3Like } = {};
        for (const k of ['position', 'rotation', 'scale'] as const) {
          if (p[k] !== undefined && p[k] !== null) {
            const v = vec3(p[k]);
            if (!v) return fail('BAD_PARAM', `${k} must be a vec3`);
            fields[k] = v;
          }
        }
        return b.setEntityTransform(String(p['entityId']), fields)
          ? { ok: true }
          : fail('ENTITY_NOT_FOUND', `entity ${String(p['entityId'])} not found`);
      }
      case 'scene.setVisible':
        return b.setEntityVisible(String(p['entityId']), p['visible'] === true)
          ? { ok: true }
          : fail('ENTITY_NOT_FOUND', `entity ${String(p['entityId'])} not found`);
      case 'scene.setComponentField':
        return b.setComponentField(String(p['entityId']), String(p['componentType']), String(p['field']), p['value'])
          ? { ok: true }
          : fail('ENTITY_NOT_FOUND', `entity ${String(p['entityId'])} not found`);
      case 'scene.setPersistentField':
        return b.setPersistentField(String(p['entityId']), String(p['componentType']), String(p['field']), p['value'])
          ? { ok: true }
          : fail('ENTITY_NOT_FOUND', `entity ${String(p['entityId'])} not found`);
      case 'game.giveItem': {
        const count = typeof p['count'] === 'number' ? Math.floor(p['count']) : 1;
        if (count <= 0) return fail('BAD_PARAM', 'count must be positive');
        b.giveItem(String(p['itemId']), count);
        return { ok: true };
      }
      case 'game.setFlag':
        b.setFlag(String(p['flag']), p['value'] === true);
        return { ok: true };
      case 'game.completeQuest':
        b.completeQuest(String(p['questId']));
        return { ok: true };
      case 'game.switchScene':
        b.switchScene(String(p['sceneId']));
        return { ok: true };
      case 'physics.applyImpulse': {
        const impulse = vec3(p['impulse']);
        if (!impulse) return fail('BAD_PARAM', 'impulse must be a vec3');
        return b.applyImpulse(String(p['entityId']), impulse)
          ? { ok: true }
          : fail('NO_DYNAMIC_BODY', `entity ${String(p['entityId'])} has no dynamic body`);
      }
      case 'anim.play':
        return b.setAnimation(String(p['entityId']), { clip: String(p['clip'] ?? ''), playing: true })
          ? { ok: true }
          : fail('ENTITY_NOT_FOUND', `entity ${String(p['entityId'])} not found`);
      case 'anim.setSpeed':
        return b.setAnimation(String(p['entityId']), { speed: typeof p['speed'] === 'number' ? p['speed'] : 1 })
          ? { ok: true }
          : fail('ENTITY_NOT_FOUND', `entity ${String(p['entityId'])} not found`);
      case 'npc.talk':
        return b.npcTalk(String(p['entityId']))
          ? { ok: true }
          : fail('NPC_NOT_FOUND', `npc ${String(p['entityId'])} not found`);
      case 'npc.setBehavior':
        return b.npcSetBehavior(String(p['entityId']), String(p['behavior']))
          ? { ok: true }
          : fail('NPC_NOT_FOUND', `npc ${String(p['entityId'])} not found`);
      case 'npc.moveTo': {
        const target = vec3(p['target']);
        if (!target) return fail('BAD_PARAM', 'target must be a vec3');
        return b.npcMoveTo(String(p['entityId']), target)
          ? { ok: true }
          : fail('NPC_NOT_FOUND', `npc ${String(p['entityId'])} not found`);
      }
      case 'ui.showMessage':
        b.showMessage(String(p['text'] ?? ''));
        return { ok: true };
      case 'ui.setObjective':
        b.setObjective(String(p['text'] ?? ''));
        return { ok: true };
      case 'audio.playSfx':
        b.playSfx(String(p['name'] ?? ''));
        return { ok: true };
      case 'net.sendLocal':
        b.sendLocal(String(p['channel'] ?? ''), p['payload']);
        return { ok: true };
      default:
        return fail('UNSUPPORTED_INTENT', `runtime sink does not implement ${intent.type}`);
    }
  }

  executeTransaction(intents: CommandIntent[]): SinkResult {
    // Defense in depth: external effects never enter a rollback domain.
    for (const intent of intents) {
      if (EXTERNAL_INTENT_TYPES.has(intent.type)) {
        return { ok: false, code: 'EXTERNAL_IN_ATOMIC', message: `intent ${intent.type} cannot run inside an atomic transaction`, applied: 0 };
      }
    }
    const snap = this.bridge.snapshot();
    for (let i = 0; i < intents.length; i++) {
      const r = this.execute(intents[i]!);
      if (!r.ok) {
        this.bridge.restore(snap);
        return { ok: false, code: r.code ?? 'SINK_FAILED', message: r.message ?? 'sink failed', applied: 0 };
      }
    }
    return { ok: true, applied: intents.length };
  }
}

export function createRuntimeHost(bridge: RuntimeScriptBridge): ScriptHost {
  return {
    // Deterministic simulation clock: wall-clock budgets would make script
    // outcomes depend on machine load. Sim time is frozen during a dispatch,
    // so the node-count budget is the binding limit in the runtime.
    now: () => bridge.nowMs(),
    query(kind: string, params: Record<string, unknown>): unknown {
      switch (kind) {
        case 'scene.getPosition': {
          const pos = bridge.getPosition(String(params['entityId'] ?? ''));
          return pos ?? { x: 0, y: 0, z: 0 };
        }
        case 'game.getItemCount':
          return bridge.itemCount(String(params['itemId'] ?? ''));
        case 'game.getFlag':
          return bridge.getFlag(String(params['flag'] ?? ''));
        case 'game.getQuestStatus':
          return bridge.questStatus(String(params['questId'] ?? ''));
        case 'input.isPressed':
          return bridge.isPressed(String(params['action'] ?? ''));
        case 'physics.raycast': {
          const origin = vec3(params['origin']) ?? { x: 0, y: 0, z: 0 };
          const direction = vec3(params['direction']) ?? { x: 0, y: 0, z: 1 };
          const maxDistance = typeof params['maxDistance'] === 'number' ? params['maxDistance'] : 100;
          return bridge.raycast(origin, direction, maxDistance);
        }
        default:
          return undefined;
      }
    },
  };
}
