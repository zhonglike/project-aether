// F8 node search tests: correctness over the real registry, no
// phantom nodes, permission flagging, insertion validity.
import { describe, it, expect } from 'vitest';
import { NODE_DEFS, NODE_DEF_BY_TYPE, emptyGraph, parseGraph } from '../src/graph.js';
import { compileGraph } from '../src/compiler.js';
import { searchNodes, nodeKeywords } from '../src/search.js';

describe('F8 node search', () => {
  it('F8-T01 registry size sanity (search covers the real registry)', () => {
    expect(NODE_DEFS.length).toBeGreaterThanOrEqual(55);
    const all = searchNodes('');
    expect(all.length).toBe(NODE_DEFS.length);
    for (const r of all) expect(NODE_DEF_BY_TYPE.has(r.def.type)).toBe(true);
  });

  it('F8-T02 name/type search hits and ranks exact type first', () => {
    const byType = searchNodes('audio.playSfx');
    expect(byType[0]!.def.type).toBe('audio.playSfx');
    expect(byType[0]!.matchedFields).toContain('type');
    const byTitle = searchNodes('play sfx');
    expect(byTitle.some((r) => r.def.type === 'audio.playSfx')).toBe(true);
    const interact = searchNodes('interact');
    expect(interact.some((r) => r.def.type === 'event.onInteract')).toBe(true);
  });

  it('F8-T03 category and keyword search; multi-token AND narrows', () => {
    const audio = searchNodes('audio');
    expect(audio.length).toBeGreaterThan(0);
    expect(audio.every((r) => r.def.category === 'audio' || nodeKeywords(r.def).some((k) => k.startsWith('audio')) || r.def.type.includes('audio'))).toBe(true);
    const catOnly = searchNodes('', { category: 'math' });
    expect(catOnly.length).toBeGreaterThan(0);
    expect(catOnly.every((r) => r.def.category === 'math')).toBe(true);
    const narrowed = searchNodes('on pickup');
    expect(narrowed.some((r) => r.def.type === 'event.onPickup')).toBe(true);
    expect(narrowed.every((r) => r.def.type !== 'event.onStart')).toBe(true);
  });

  it('F8-T04 no phantom nodes: nonsense query returns empty; results are registry members', () => {
    expect(searchNodes('zzqqxx-nonsense')).toEqual([]);
    for (const q of ['event', 'math', 'npc', 'quest', 'move', 'set']) {
      for (const r of searchNodes(q)) {
        expect(NODE_DEF_BY_TYPE.get(r.def.type)).toBe(r.def);
      }
    }
  });

  it('F8-T05 permission flagging respects graph permissions', () => {
    const sfx = NODE_DEFS.find((d) => d.type === 'audio.playSfx')!;
    expect(sfx.capability).toBeTruthy();
    const without = searchNodes('audio.playSfx', { permissions: [] })[0]!;
    expect(without.permissionOk).toBe(false);
    expect(without.missingCapability).toBe(sfx.capability);
    const withPerm = searchNodes('audio.playSfx', { permissions: [sfx.capability!] })[0]!;
    expect(withPerm.permissionOk).toBe(true);
    const free = searchNodes('math.add', { permissions: [] });
    if (free.length > 0 && !free[0]!.def.capability) expect(free[0]!.permissionOk).toBe(true);
  });

  it('F8-T06 insertion of a searched node yields a valid graph once wired', () => {
    const found = searchNodes('add', { category: 'math' });
    expect(found.length).toBeGreaterThan(0);
    const def = found[0]!.def;
    const g = emptyGraph('g-f8', 'F8');
    g.nodes.push({ id: 'onStart', type: 'event.onStart', x: 40, y: 40, params: {} });
    const params: Record<string, unknown> = {};
    for (const p of def.params) if (p.default !== undefined) params[p.name] = p.default;
    g.nodes.push({ id: 'inserted', type: def.type, x: 200, y: 80, params });
    // Wire required inputs from type-matched constant nodes found via search.
    const constFor = (type: string) => searchNodes('constant', { category: 'math' }).find((r) => r.def.outputs.some((o) => o.type === type))!.def;
    let ci = 0;
    for (const input of def.inputs) {
      if (input.type === 'exec') continue;
      const constDef = constFor(input.type);
      const cid = `const-${ci++}`;
      const cparams: Record<string, unknown> = {};
      for (const p of constDef.params) if (p.default !== undefined) cparams[p.name] = p.default;
      g.nodes.push({ id: cid, type: constDef.type, x: 60, y: 160 + ci * 40, params: cparams });
      const outPort = constDef.outputs.find((o) => o.type === input.type || o.type === 'any') ?? constDef.outputs[0]!;
      g.edges.push({ id: `e-${cid}`, from: { node: cid, port: outPort.name }, to: { node: 'inserted', port: input.name } });
    }
    const parsed = parseGraph(g);
    expect(parsed.graph, JSON.stringify(parsed.diagnostics)).not.toBeNull();
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const compiled = compileGraph(parsed.graph!);
    const errors = compiled.diagnostics.filter((d) => d.severity === 'error');
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });
});
