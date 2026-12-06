import { describe, expect, it } from 'vitest';
import {
  VnRuntime, VnError, validateStory, storyTextKeys, storyAssetRefs,
  evalCondition, applyEffects, sha256Hex, canonicalJson, voiceFor,
  autoDelayMs, type VnStory, type FlagStore, type VnFlagValue,
} from '../src/index.js';

function miniStory(): VnStory {
  return {
    formatVersion: 1, id: 'mini', titleKey: 'mini.title', version: '1.0.0',
    startScene: 's1',
    characters: [
      { id: 'a', nameKey: 'char.a', expressions: { normal: 'art/a.png', smile: 'art/a-smile.png' } },
      { id: 'b', nameKey: 'char.b', expressions: { normal: 'art/b.png' } },
    ],
    scenes: [
      {
        id: 's1', background: 'art/bg.png', sprites: [{ character: 'a', expression: 'normal', position: 'left' }],
        lines: [
          { speaker: null, textKey: 's1.1' },
          { speaker: 'a', textKey: 's1.2', voice: { 'zh-CN': 'voice/a1.ogg', en: 'voice/a1-en.ogg' }, effects: [{ flag: 'met', op: 'set', value: true }] },
          { speaker: 'b', textKey: 's1.3', sprites: [{ character: 'a', expression: 'smile', position: 'left' }, { character: 'b', expression: 'normal', position: 'right' }], unlockCg: 'cg1' },
        ],
        choices: [
          { textKey: 'c.trust', target: 'sGood', effects: [{ flag: 'trust', op: 'add', value: 1 }] },
          { textKey: 'c.leave', target: 'sNormal' },
          { textKey: 'c.secret', target: 'sGood', condition: { flag: 'met', op: 'truthy' } },
        ],
      },
      { id: 'sGood', lines: [{ speaker: 'a', textKey: 'good.1' }], ending: 'good' },
      { id: 'sNormal', lines: [{ speaker: null, textKey: 'normal.1' }], ending: 'normal' },
    ],
    endings: [
      { id: 'good', titleKey: 'end.good', kind: 'good' },
      { id: 'normal', titleKey: 'end.normal', kind: 'normal' },
    ],
    cgs: [{ id: 'cg1', titleKey: 'cg.1', asset: 'art/cg1.png' }],
  };
}

const FIXED_NOW = () => '2026-12-07T00:00:00.000Z';

describe('VN-T01 hash', () => {
  it('sha256 matches FIPS vector', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
  it('canonicalJson is key-order independent', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
  });
  it('canonicalJson matches JSON round-trip semantics (undefined dropped)', () => {
    const obj = { a: 1, text: undefined, nested: { b: undefined, c: [undefined, 2] } };
    expect(canonicalJson(obj)).toBe(canonicalJson(JSON.parse(JSON.stringify(obj))));
  });
});

describe('VN-T02 flags', () => {
  it('condition truth table', () => {
    const flags: FlagStore = new Map<string, VnFlagValue>([['n', 3], ['s', 'x'], ['t', true], ['z', 0]]);
    expect(evalCondition({ flag: 'n', op: 'gt', value: 2 }, flags)).toBe(true);
    expect(evalCondition({ flag: 'n', op: 'lt', value: 2 }, flags)).toBe(false);
    expect(evalCondition({ flag: 'n', op: 'eq', value: '3' }, flags)).toBe(false); // strict type
    expect(evalCondition({ flag: 'missing', op: 'unset' }, flags)).toBe(true);
    expect(evalCondition({ flag: 'z', op: 'truthy' }, flags)).toBe(false);
    expect(evalCondition({ flag: 's', op: 'gt', value: 1 }, flags)).toBe(false); // non-numeric
    expect(evalCondition({ all: [{ flag: 't', op: 'truthy' }, { not: { flag: 'z', op: 'truthy' } }] }, flags)).toBe(true);
    expect(evalCondition({ any: [{ flag: 'z', op: 'truthy' }, { flag: 'n', op: 'gte', value: 3 }] }, flags)).toBe(true);
  });
  it('effects set/add', () => {
    const flags: FlagStore = new Map();
    applyEffects([{ flag: 'x', op: 'add', value: 2 }, { flag: 'x', op: 'add', value: 3 }, { flag: 'y', op: 'set', value: 'a' }], flags);
    expect(flags.get('x')).toBe(5);
    expect(flags.get('y')).toBe('a');
  });
});

describe('VN-T03 validator', () => {
  it('accepts the mini story', () => {
    const r = validateStory(miniStory());
    expect(r.ok).toBe(true);
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
  });
  it('rejects dangling choice target with location', () => {
    const s = miniStory();
    s.scenes[0]!.choices![0]!.target = 'nowhere';
    const r = validateStory(s);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === 'CHOICE_TARGET' && i.path === '$.scenes[0].choices[0].target')).toBe(true);
  });
  it('rejects duplicate scene ids and dead ends', () => {
    const s = miniStory();
    s.scenes.push({ id: 'sGood', lines: [{ textKey: 'x' }] });
    const r = validateStory(s);
    expect(r.issues.some((i) => i.code === 'DUPLICATE_SCENE')).toBe(true);
    expect(r.issues.some((i) => i.code === 'SCENE_DEAD_END')).toBe(true);
  });
  it('rejects unknown speaker/expression/cg', () => {
    const s = miniStory();
    s.scenes[0]!.lines[0]!.speaker = 'ghost';
    s.scenes[0]!.lines[1]!.sprites = [{ character: 'a', expression: 'angry', position: 'left' }];
    s.scenes[0]!.lines[2]!.unlockCg = 'nope';
    const r = validateStory(s);
    expect(r.issues.some((i) => i.code === 'LINE_SPEAKER')).toBe(true);
    expect(r.issues.some((i) => i.code === 'SPRITE_EXPRESSION')).toBe(true);
    expect(r.issues.some((i) => i.code === 'LINE_CG')).toBe(true);
  });
  it('warns on missing locale keys and assets without failing', () => {
    const r = validateStory(miniStory(), {
      localeKeys: { en: new Set(['mini.title']) },
      knownAssets: new Set(['art/a.png']),
    });
    expect(r.ok).toBe(true);
    expect(r.issues.some((i) => i.code === 'KEY_MISSING' && i.severity === 'warning')).toBe(true);
    expect(r.issues.some((i) => i.code === 'ASSET_MISSING' && i.severity === 'warning')).toBe(true);
  });
  it('preserves unknown fields and rejects non-JSON', () => {
    const s = miniStory() as unknown as Record<string, unknown>;
    s.futureField = { x: 1 };
    const r = validateStory(s);
    expect(r.ok).toBe(true);
    expect((r.story as unknown as Record<string, unknown>).futureField).toEqual({ x: 1 });
    expect(validateStory('{not json').ok).toBe(false);
  });
  it('collects keys and asset refs', () => {
    const s = miniStory();
    expect(storyTextKeys(s)).toContain('s1.2');
    expect(storyTextKeys(s)).toContain('c.secret');
    expect(storyAssetRefs(s)).toContain('voice/a1.ogg');
    expect(storyAssetRefs(s)).toContain('art/cg1.png');
  });
});

describe('VN-T04 runtime flow', () => {
  it('plays to the good ending with cg unlock and flags', () => {
    const rt = new VnRuntime(miniStory(), { now: FIXED_NOW });
    const ev0 = rt.start();
    expect(ev0[0]!.type).toBe('scene');
    expect(rt.view().line?.textKey).toBe('s1.1');
    rt.advance();
    expect(rt.view().line?.textKey).toBe('s1.2');
    expect(rt.getFlags().met).toBe(true);
    const ev2 = rt.advance();
    expect(ev2.some((e) => e.type === 'cg')).toBe(true);
    expect(rt.getUnlockedCgs()).toEqual(['cg1']);
    expect(rt.view().sprites).toHaveLength(2);
    const ev3 = rt.advance();
    expect(ev3[0]!.type).toBe('choices');
    const view = rt.view();
    expect(view.choices).toHaveLength(3); // secret visible: met=true
    rt.choose(0);
    expect(rt.getFlags().trust).toBe(1);
    const evEnd = rt.advance();
    expect(evEnd.some((e) => e.type === 'ending' && e.endingId === 'good')).toBe(true);
    expect(rt.view().finished).toBe(true);
    expect(rt.getVisitedEndings()).toEqual(['good']);
  });
  it('plays to the normal ending', () => {
    const rt = new VnRuntime(miniStory(), { now: FIXED_NOW });
    rt.start();
    rt.advance(); rt.advance(); rt.advance();
    rt.choose(1);
    rt.advance();
    expect(rt.view().endingId).toBe('normal');
  });
  it('backlog records lines in order', () => {
    const rt = new VnRuntime(miniStory(), { now: FIXED_NOW });
    rt.start();
    rt.advance(); rt.advance();
    expect(rt.getBacklog().map((b) => b.textKey)).toEqual(['s1.1', 's1.2', 's1.3']);
  });
  it('is deterministic: same actions, same events and snapshot hash', () => {
    const run = () => {
      const rt = new VnRuntime(miniStory(), { now: FIXED_NOW });
      const evs = [...rt.start(), ...rt.advance(), ...rt.advance(), ...rt.advance(), ...rt.choose(0), ...rt.advance()];
      return { evs: JSON.stringify(evs), snap: rt.snapshot() };
    };
    const a = run();
    const b = run();
    expect(a.evs).toBe(b.evs);
    expect(a.snap.integrity).toBe(b.snap.integrity);
  });
});

describe('VN-T05 save/restore', () => {
  it('mid-game save restores exactly and continues to ending', () => {
    const rt = new VnRuntime(miniStory(), { now: FIXED_NOW });
    rt.start();
    rt.advance(); // s1.2, met=true
    const save = rt.snapshot();
    const rt2 = new VnRuntime(miniStory(), { now: FIXED_NOW });
    rt2.restore(save);
    expect(rt2.view().line?.textKey).toBe('s1.2');
    expect(rt2.getFlags().met).toBe(true);
    expect(rt2.getBacklog().map((b) => b.textKey)).toEqual(['s1.1', 's1.2']);
    rt2.advance(); rt2.advance();
    rt2.choose(0);
    rt2.advance();
    expect(rt2.view().endingId).toBe('good');
  });
  it('tampered save is rejected', () => {
    const rt = new VnRuntime(miniStory(), { now: FIXED_NOW });
    rt.start();
    const save = rt.snapshot();
    const tampered = { ...save, flags: { met: true, trust: 99 } };
    const rt2 = new VnRuntime(miniStory(), { now: FIXED_NOW });
    expect(() => rt2.restore(tampered)).toThrowError(VnError);
    try { rt2.restore(tampered); } catch (e) { expect((e as VnError).code).toBe('SAVE_INTEGRITY'); }
  });
  it('save integrity survives JSON round-trip (localStorage path)', () => {
    const rt0 = new VnRuntime(miniStory(), { now: FIXED_NOW });
    rt0.start(); rt0.advance();
    const roundTripped = JSON.parse(JSON.stringify(rt0.snapshot())) as ReturnType<VnRuntime['snapshot']>;
    const rtR = new VnRuntime(miniStory(), { now: FIXED_NOW });
    rtR.restore(roundTripped); // must not throw
    expect(rtR.view().line?.textKey).toBe('s1.2');
  });
  it('wrong-story save is rejected', () => {
    const rt = new VnRuntime(miniStory(), { now: FIXED_NOW });
    rt.start();
    const save = rt.snapshot();
    const other = miniStory();
    other.id = 'other';
    const rt2 = new VnRuntime(other, { now: FIXED_NOW });
    try { rt2.restore(save); expect.unreachable(); } catch (e) { expect((e as VnError).code).toBe('SAVE_STORY_MISMATCH'); }
  });
  it('restore does not re-apply line effects', () => {
    const s = miniStory();
    s.scenes[0]!.lines[0]!.effects = [{ flag: 'count', op: 'add', value: 1 }];
    const rt = new VnRuntime(s, { now: FIXED_NOW });
    rt.start(); // count=1
    const save = rt.snapshot();
    const rt2 = new VnRuntime(s, { now: FIXED_NOW });
    rt2.restore(save);
    expect(rt2.getFlags().count).toBe(1); // not 2
  });
});

describe('VN-T06 skip modes', () => {
  it('skip-all jumps to choices', () => {
    const rt = new VnRuntime(miniStory(), { now: FIXED_NOW });
    rt.start();
    rt.skipMode = 'all';
    const evs = rt.advance();
    expect(evs.some((e) => e.type === 'choices')).toBe(true);
    expect(rt.view().choices).not.toBeNull();
  });
  it('skip-read stops at unread lines', () => {
    const rt = new VnRuntime(miniStory(), { now: FIXED_NOW });
    rt.start();
    rt.advance(); // read s1.1, s1.2
    const save = rt.snapshot();
    const rt2 = new VnRuntime(miniStory(), { now: FIXED_NOW });
    rt2.restore(save);
    rt2.skipMode = 'read';
    rt2.advance(); // current line s1.2 is read → moves to s1.3 (unread) and stops
    expect(rt2.view().line?.textKey).toBe('s1.3');
    expect(rt2.view().choices).toBeNull();
  });
  it('cyclic story skip is capped, not infinite', () => {
    const s = miniStory();
    s.scenes = [
      { id: 's1', lines: [{ textKey: 'a' }], next: 's2' },
      { id: 's2', lines: [{ textKey: 'b' }], next: 's1' },
    ];
    s.startScene = 's1';
    const rt = new VnRuntime(s, { now: FIXED_NOW });
    rt.start();
    rt.skipMode = 'all';
    const evs = rt.advance();
    expect(evs.some((e) => e.type === 'skip-capped')).toBe(true);
  });
});

describe('VN-T07 helpers', () => {
  it('voiceFor resolves locale fallbacks', () => {
    const line = miniStory().scenes[0]!.lines[1]!;
    expect(voiceFor(line, 'zh-CN')).toBe('voice/a1.ogg');
    expect(voiceFor(line, 'zh-TW')).toBe('voice/a1.ogg');
    expect(voiceFor(line, 'en')).toBe('voice/a1-en.ogg');
    expect(voiceFor(line, 'de')).toBeUndefined();
    expect(voiceFor({ textKey: 'x', voice: 'v.ogg' }, 'de')).toBe('v.ogg');
  });
  it('autoDelayMs is deterministic and clamped', () => {
    expect(autoDelayMs('你好', 800, 60)).toBe(920);
    expect(autoDelayMs('', 100, 60)).toBe(400);
    expect(autoDelayMs('x'.repeat(1000), 800, 60)).toBe(12000);
  });
  it('choose without choices throws typed error', () => {
    const rt = new VnRuntime(miniStory(), { now: FIXED_NOW });
    rt.start();
    try { rt.choose(0); expect.unreachable(); } catch (e) { expect((e as VnError).code).toBe('NO_CHOICES'); }
  });
});
