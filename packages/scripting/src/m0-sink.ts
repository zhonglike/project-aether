// M0 CommandExecutor sink: the single sanctioned bridge from script
// intents to the authoritative M0 command pipeline. Used where a real
// CommandExecutor exists (editor-side tooling, tests). The player runtime
// uses its own sink against runtime state (packages/runtime). Intents map
// to M0 commands; transactions map to submitTransaction (true atomicity).
// The executor and adapter themselves never touch scene state.

import type { CommandExecutor } from '@aether/engine-core';
import type { CommandIntent, CommandSink, SinkResult } from './adapter.js';

let seq = 0;

function intentToCommand(intent: CommandIntent): { type: string; params: Record<string, unknown> } | null {
  const p = intent.params;
  switch (intent.type) {
    case 'scene.setTransform': {
      const fields: Record<string, unknown> = {};
      // Script vec3 values are {x,y,z}; engine Transform fields are [x,y,z].
      for (const k of ['position', 'rotation', 'scale']) {
        const v = p[k] as { x?: number; y?: number; z?: number } | number[] | undefined;
        if (v === undefined || v === null) continue;
        fields[k] = Array.isArray(v) ? v : [v.x ?? 0, v.y ?? 0, v.z ?? 0];
      }
      return { type: 'component.set', params: { entityId: p['entityId'], componentType: 'Transform', fields } };
    }
    case 'scene.setVisible':
      return { type: 'entity.setFlags', params: { entityId: p['entityId'], visible: p['visible'] === true } };
    case 'scene.setComponentField':
      // M0 tooling context: script intents become authoritative asset
      // commands (the "asset" path of SCRIPT_PERSISTENCE.md). In the player
      // runtime the same intent is a temporary override (runtime sink).
      return { type: 'component.set', params: { entityId: p['entityId'], componentType: p['componentType'], fields: { [String(p['field'])]: p['value'] } } };
    case 'scene.setPersistentField':
      return { type: 'component.set', params: { entityId: p['entityId'], componentType: p['componentType'], fields: { [String(p['field'])]: p['value'] } } };
    case 'game.setFlag':
      return { type: 'scene.setSetting', params: { key: `flag:${String(p['flag'])}`, value: p['value'] === true } };
    default:
      return null; // runtime-only intents (inventory/quests/ui/audio/...) have no M0 mapping
  }
}

export function createEngineCoreSink(executor: CommandExecutor, actor: string): CommandSink {
  return {
    async execute(intent: CommandIntent): Promise<SinkResult> {
      const cmd = intentToCommand(intent);
      if (!cmd) return { ok: false, code: 'UNSUPPORTED_INTENT', message: `intent ${intent.type} has no M0 mapping` };
      const r = await executor.submit({
        commandId: `script-${++seq}`, actor, baseRevision: executor.currentRevision,
        type: cmd.type, params: cmd.params,
      });
      return r.status === 'committed'
        ? { ok: true, outputs: {} }
        : { ok: false, code: r.code, message: r.message };
    },
    async executeTransaction(intents: CommandIntent[]): Promise<SinkResult> {
      const commands: { commandId: string; type: string; params: Record<string, unknown> }[] = [];
      for (const intent of intents) {
        const cmd = intentToCommand(intent);
        if (!cmd) return { ok: false, code: 'UNSUPPORTED_INTENT', message: `intent ${intent.type} has no M0 mapping`, applied: 0 };
        commands.push({ commandId: `script-${++seq}`, ...cmd });
      }
      const r = await executor.submitTransaction({
        transactionId: `script-tx-${++seq}`, actor, baseRevision: executor.currentRevision, commands,
      });
      return r.status === 'committed'
        ? { ok: true, applied: commands.length }
        : { ok: false, code: r.code, message: r.message, applied: 0 };
    },
  };
}
