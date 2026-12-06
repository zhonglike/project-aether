// G4 behavior equivalence: run the same scripted input sequence through
// (a) the Aether ScriptExecutor with a recording sink and (b) the
// converted TypeScript (executed by tsx in a child process) with the
// RecordingHost, then compare normalized key-event sequences. Float
// positions compare with explicit tolerance; event order must match.
import { compileGraph, CommandAdapter, ScriptExecutor, type GraphDocument, type ScriptEvent } from '@aether/scripting';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { convertGraphToTs, COMPAT_TS, HOST_INTERFACE_TS } from './graph-ts.js';

export interface BehaviorEvent { kind: string; detail: Record<string, unknown> }

export interface BehaviorComparison {
  equivalent: boolean;
  aetherEvents: BehaviorEvent[];
  convertedEvents: BehaviorEvent[];
  mismatches: string[];
  tolerance: string;
}

const KEY_KINDS = new Set(['giveItem', 'completeQuest', 'setFlag', 'switchScene', 'setComponentField', 'setTransform', 'setPersistentField', 'setVisible', 'showMessage', 'setObjective', 'npcTalk']);

function normalize(events: BehaviorEvent[]): BehaviorEvent[] {
  return events
    .filter((e) => KEY_KINDS.has(e.kind))
    .map((e) => {
      const detail = { ...e.detail };
      delete detail.idempotencyKey;
      return { kind: e.kind, detail };
    });
}

export async function runAetherBehavior(graph: GraphDocument, events: ScriptEvent[]): Promise<BehaviorEvent[]> {
  const { plan } = compileGraph(graph);
  if (!plan) throw new Error('graph does not compile');
  const recorded: BehaviorEvent[] = [];
  const state = {
    flags: new Map<string, boolean>(),
    inventory: new Map<string, number>(),
    quests: new Map<string, string>(),
  };
  const sink = {
    execute(intent: { type: string; params: Record<string, unknown> }) {
      const p = intent.params;
      switch (intent.type) {
        case 'game.giveItem': {
          const itemId = String(p.itemId ?? ''); const count = Number(p.count ?? 1);
          state.inventory.set(itemId, (state.inventory.get(itemId) ?? 0) + count);
          recorded.push({ kind: 'giveItem', detail: { itemId, count } });
          break;
        }
        case 'game.completeQuest': {
          const questId = String(p.questId ?? '');
          state.quests.set(questId, 'complete');
          recorded.push({ kind: 'completeQuest', detail: { questId } });
          break;
        }
        case 'game.setFlag': {
          // C13 fix (2026-12-06): executor intent params carry `flag`;
          // reading `name` recorded every flag as '' and made G4 flag
          // comparison vacuous.
          const name = String(p.flag ?? p.name ?? ''); const value = Boolean(p.value ?? true);
          state.flags.set(name, value);
          recorded.push({ kind: 'setFlag', detail: { name, value } });
          break;
        }
        case 'game.switchScene': recorded.push({ kind: 'switchScene', detail: { sceneId: String(p.sceneId ?? '') } }); break;
        // C13 fix (2026-12-06): executor intent params carry
        // `componentType`; reading `component` recorded '' and made G4
        // report a false mismatch against the converted host.
        case 'scene.setComponentField': recorded.push({ kind: 'setComponentField', detail: { entityId: String(p.entityId ?? ''), component: String(p.componentType ?? p.component ?? ''), field: String(p.field ?? ''), value: p.value } }); break;
        case 'scene.setPersistentField': recorded.push({ kind: 'setPersistentField', detail: { entityId: String(p.entityId ?? ''), component: String(p.componentType ?? p.component ?? ''), field: String(p.field ?? ''), value: p.value } }); break;
        case 'scene.setVisible': recorded.push({ kind: 'setVisible', detail: { entityId: String(p.entityId ?? ''), visible: Boolean(p.visible ?? true) } }); break;
        // C13 fix (2026-12-06): setTransform intents fell into default
        // (kind 'scene.setTransform', filtered out), so G4 never compared
        // transforms. Record with the converted host's kind/detail shape.
        case 'scene.setTransform': recorded.push({ kind: 'setTransform', detail: { entityId: String(p.entityId ?? ''), pos: p.position } }); break;
        case 'ui.showMessage': recorded.push({ kind: 'showMessage', detail: { text: String(p.text ?? '') } }); break;
        case 'ui.setObjective': recorded.push({ kind: 'setObjective', detail: { text: String(p.text ?? '') } }); break;
        case 'npc.talk': recorded.push({ kind: 'npcTalk', detail: { npcId: String(p.npcId ?? ''), text: String(p.text ?? '') } }); break;
        default: recorded.push({ kind: intent.type, detail: { ...p } }); break;
      }
      return { ok: true };
    },
  };
  const adapter = new CommandAdapter(sink, new Set(plan.permissions));
  const host = {
    now: () => 0,
    query(kind: string, params: Record<string, unknown>): unknown {
      switch (kind) {
        case 'game.getFlag': return state.flags.get(String(params.flag ?? params.name ?? '')) ?? false;
        case 'game.getItemCount': return state.inventory.get(String(params.itemId ?? '')) ?? 0;
        case 'game.getQuestStatus': return state.quests.get(String(params.questId ?? '')) ?? 'active';
        case 'scene.getPosition': return { x: 0, y: 0, z: 0 };
        case 'input.isPressed': return false;
        case 'physics.raycast': return { hit: false };
        default: return null;
      }
    },
  };
  const executor = new ScriptExecutor(plan, adapter, host, { maxTimeMs: 5000 });
  for (const ev of events) await executor.dispatch(ev);
  return normalize(recorded);
}

export function runConvertedBehavior(graph: GraphDocument, events: ScriptEvent[], workDir: string, tsxBin: string): BehaviorEvent[] {
  mkdirSync(workDir, { recursive: true });
  const conv = convertGraphToTs(graph);
  writeFileSync(join(workDir, 'aether-host.ts'), HOST_INTERFACE_TS + `
export interface RecordedEvent { kind: string; detail: Record<string, unknown> }
export class RecordingHost implements AetherHost {
  flags = new Map<string, boolean>(); vars = new Map<string, unknown>();
  inventory = new Map<string, number>(); quests = new Map<string, string>();
  positions = new Map<string, { x: number; y: number; z: number }>();
  events: RecordedEvent[] = []; private seed = 42;
  private rec(kind: string, detail: Record<string, unknown>): void { this.events.push({ kind, detail }); }
  getFlag(name: string): boolean { return this.flags.get(name) ?? false; }
  setFlag(name: string, value: boolean): void { this.flags.set(name, value); this.rec('setFlag', { name, value }); }
  getVar(name: string): unknown { return this.vars.get(name); }
  setVar(name: string, value: unknown): void { this.vars.set(name, value); }
  giveItem(itemId: string, count: number): void { this.inventory.set(itemId, (this.inventory.get(itemId) ?? 0) + count); this.rec('giveItem', { itemId, count }); }
  getItemCount(itemId: string): number { return this.inventory.get(itemId) ?? 0; }
  completeQuest(questId: string): void { this.quests.set(questId, 'complete'); this.rec('completeQuest', { questId }); }
  getQuestStatus(questId: string): string { return this.quests.get(questId) ?? 'active'; }
  switchScene(sceneId: string): void { this.rec('switchScene', { sceneId }); }
  setComponentField(entityId: string, component: string, field: string, value: unknown): void { this.rec('setComponentField', { entityId, component, field, value }); }
  setPersistentField(entityId: string, component: string, field: string, value: unknown): void { this.rec('setPersistentField', { entityId, component, field, value }); }
  setTransform(entityId: string, pos: { x: number; y: number; z: number }): void { this.positions.set(entityId, pos); this.rec('setTransform', { entityId, pos }); }
  setVisible(entityId: string, visible: boolean): void { this.rec('setVisible', { entityId, visible }); }
  getPosition(entityId: string): { x: number; y: number; z: number } { return this.positions.get(entityId) ?? { x: 0, y: 0, z: 0 }; }
  showMessage(text: string): void { this.rec('showMessage', { text }); }
  setObjective(text: string): void { this.rec('setObjective', { text }); }
  playSfx(sfxId: string): void { this.rec('playSfx', { sfxId }); }
  playAudio(audioId: string): void { this.rec('playAudio', { audioId }); }
  npcTalk(npcId: string, text: string): void { this.rec('npcTalk', { npcId, text }); }
  applyImpulse(entityId: string, impulse: { x: number; y: number; z: number }): void { this.rec('applyImpulse', { entityId, impulse }); }
  emitCustom(channel: string, payload: unknown): void { this.rec('emitCustom', { channel, payload }); }
  log(message: string): void { this.rec('log', { message }); }
  random(): number { this.seed = (this.seed * 1103515245 + 12345) % 2147483648; return this.seed / 2147483648; }
}
`);
  writeFileSync(join(workDir, 'aether-compat.ts'), COMPAT_TS);
  writeFileSync(join(workDir, `graph.ts`), conv.tsSource.replace("'./aether-host.js'", "'./aether-host.ts'").replace("'./aether-compat.js'", "'./aether-compat.ts'"));
  const runner = `
import { RecordingHost } from './aether-host.ts';
import { handleEvent } from './graph.ts';
const host = new RecordingHost();
const events = ${JSON.stringify(events)};
for (const ev of events) {
  const p = ev.payload ?? {};
  const mapped =
    ev.type === 'start' ? { type: 'start' } :
    ev.type === 'interact' ? { type: 'interact', entityId: String(p.entityId ?? '') } :
    ev.type === 'pickup' ? { type: 'pickup', itemId: String(p.itemId ?? '') } :
    ev.type === 'questComplete' ? { type: 'questComplete', questId: String(p.questId ?? '') } :
    ev.type === 'trigger' ? { type: 'trigger', entityId: String(p.entityId ?? '') } :
    ev.type === 'tick' ? { type: 'tick', dt: Number(p.dt ?? 0) } :
    { type: 'custom', channel: String(p.channel ?? p.name ?? ''), payload: p.payload };
  handleEvent(host, mapped as never);
}
console.log(JSON.stringify(host.events));
`;
  writeFileSync(join(workDir, 'runner.mts'), runner);
  const r = spawnSync(tsxBin, [join(workDir, 'runner.mts')], { timeout: 120_000, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`converted behavior run failed: ${(r.stderr ?? '').slice(-1500)}`);
  const eventsOut = JSON.parse((r.stdout ?? '').trim().split('\n').pop() ?? '[]') as BehaviorEvent[];
  return normalize(eventsOut);
}

function deepClose(a: unknown, b: unknown, tol: number): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= tol;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepClose(x, b[i], tol));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as object).sort(); const kb = Object.keys(b as object).sort();
    if (JSON.stringify(ka) !== JSON.stringify(kb)) return false;
    return ka.every((k) => deepClose((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], tol));
  }
  return a === b;
}

export async function compareBehavior(graph: GraphDocument, events: ScriptEvent[], workDir: string, tsxBin: string): Promise<BehaviorComparison> {
  const aetherEvents = await runAetherBehavior(graph, events);
  const convertedEvents = runConvertedBehavior(graph, events, workDir, tsxBin);
  const mismatches: string[] = [];
  if (aetherEvents.length !== convertedEvents.length) {
    mismatches.push(`event count ${aetherEvents.length} (aether) != ${convertedEvents.length} (converted)`);
  }
  const n = Math.min(aetherEvents.length, convertedEvents.length);
  for (let i = 0; i < n; i++) {
    const a = aetherEvents[i]!, b = convertedEvents[i]!;
    if (a.kind !== b.kind) mismatches.push(`event ${i}: kind ${a.kind} != ${b.kind}`);
    else if (!deepClose(a.detail, b.detail, 1e-6)) mismatches.push(`event ${i} (${a.kind}): detail ${JSON.stringify(a.detail)} != ${JSON.stringify(b.detail)}`);
  }
  return {
    equivalent: mismatches.length === 0,
    aetherEvents,
    convertedEvents,
    mismatches,
    tolerance: 'key-event order exact; numeric fields within 1e-6; cosmetic effects (sfx/log) excluded from key events',
  };
}
