import { describe, it, expect } from 'vitest';
import { emptyGraph, type GraphDocument, type GraphNode } from '../src/graph.js';
import { compileGraph } from '../src/compiler.js';
import { CommandAdapter, type CommandIntent, type CommandSink, type SinkResult } from '../src/adapter.js';
import { ScriptExecutor, type ScriptHost } from '../src/executor.js';

function node(id: string, type: string, params: Record<string, unknown> = {}): GraphNode {
  return { id, type, x: 0, y: 0, params };
}
function edge(id: string, fn: string, fp: string, tn: string, tp: string) {
  return { id, from: { node: fn, port: fp }, to: { node: tn, port: tp } };
}

class RecordingSink implements CommandSink {
  intents: CommandIntent[] = [];
  execute(intent: CommandIntent): SinkResult { this.intents.push(intent); return { ok: true, outputs: {} }; }
  executeTransaction(intents: CommandIntent[]): SinkResult {
    for (const i of intents) this.execute(i);
    return { ok: true, applied: intents.length };
  }
}


describe('M35 script text keys', () => {
  const graphWithKey = (textKey: string): GraphDocument => {
    const g = emptyGraph('g-locale', 'locale');
    g.permissions = ['ui.message'];
    g.nodes = [
      node('start', 'event.onStart'),
      node('msg', 'ui.showMessage', { text: '', textKey }),
    ];
    g.edges = [edge('e1', 'start', 'out', 'msg', 'in')];
    return g;
  };

  it('M35-T19: compiler warns (not errors) when a textKey is missing per locale', () => {
    const localeKeys = { base: 'en', byLocale: { en: new Set(['quest.crystals.title']), 'zh-CN': new Set(['quest.crystals.title']), de: new Set<string>() } };
    const r1 = compileGraph(graphWithKey('quest.crystals.title'), { localeKeys });
    expect(r1.plan).not.toBeNull();
    expect(r1.diagnostics.some((d) => d.code === 'LOCALE_KEY_MISSING' && d.severity === 'warning')).toBe(true);
    const r2 = compileGraph(graphWithKey('quest.unknown'), { localeKeys });
    expect(r2.plan).not.toBeNull();
    expect(r2.diagnostics.some((d) => d.code === 'LOCALE_KEY_MISSING_BASE' && d.severity === 'warning')).toBe(true);
    const r3 = compileGraph(graphWithKey('quest.crystals.title'));
    expect(r3.diagnostics.some((d) => d.code.startsWith('LOCALE_KEY'))).toBe(false);
  });

  it('M35-T20: ui.showMessage intent carries textKey to the runtime channel', async () => {
    const g = graphWithKey('quest.crystals.title');
    const compiled = compileGraph(g);
    expect(compiled.plan).not.toBeNull();
    const sink = new RecordingSink();
    const host: ScriptHost = { now: () => 0, query: () => null };
    const ex = new ScriptExecutor(compiled.plan!, new CommandAdapter(sink, new Set(g.permissions)), host);
    await ex.dispatch({ eventId: 'ev-locale-1', type: 'start', payload: {} });
    const msg = sink.intents.find((i) => i.type === 'ui.showMessage');
    expect(msg).toBeDefined();
    expect(msg!.params['textKey']).toBe('quest.crystals.title');
  });
});
