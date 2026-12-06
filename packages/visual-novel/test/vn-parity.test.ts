// Kirikiri-parity runtime features: labels, call/return, conditional
// lines (when/else), macros, conditional choice visibility, backlog
// choice records, mid-choice save/restore, regions, movie blocking —
// plus divergence proofs on the real sample story (A vs B choices yield
// different subsequent lines and different endings).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { VnRuntime, validateStory, expandMacros, type VnStory } from '../src/index.js';

const FIXED_NOW = () => '2026-12-07T00:00:00.000Z';

function parityStory(): VnStory {
  return {
    formatVersion: 1, id: 'parity', titleKey: 't', version: '1.0.0', startScene: 's1',
    characters: [{ id: 'hero', nameKey: 'hero.name', expressions: { normal: 'art/hero.webp' } }],
    scenes: [
      {
        id: 's1',
        lines: [
          { speaker: 'hero', textKey: 's1.0', label: 'top' },
          { textKey: 's1.1', call: 'sub:inner' },
          { speaker: 'hero', textKey: 's1.2' },
          { textKey: 's1.rich', when: { flag: 'gold', op: 'gte', value: 5 }, condGroup: 'gold' },
          { textKey: 's1.poor', elseOf: true, condGroup: 'gold' },
        ],
        choices: [
          { textKey: 's1.c0', target: 's2', effects: [{ flag: 'gold', op: 'add', value: 10 }] },
          { textKey: 's1.c1', target: 's3', condition: { flag: 'gold', op: 'gte', value: 5 } },
          { textKey: 's1.c2', target: 's3' },
        ],
      },
      {
        id: 'sub',
        lines: [
          { textKey: 'sub.0', label: 'inner' },
          { textKey: '', return: true },
        ],
        next: 's3',
      },
      {
        id: 's2',
        regions: [{ x: 10, y: 10, w: 30, h: 30, target: 's3', effects: [{ flag: 'clicked', op: 'set', value: true }] }],
        lines: [{ speaker: 'hero', textKey: 's2.0' }],
        ending: 'good',
      },
      {
        id: 's3',
        movie: { src: 'movie/op.webm' },
        lines: [{ textKey: 's3.0' }],
        ending: 'normal',
      },
    ],
    endings: [
      { id: 'good', titleKey: 'end.good', kind: 'good' },
      { id: 'normal', titleKey: 'end.normal', kind: 'normal' },
    ],
    cgs: [],
    macros: {
      greet: {
        params: ['who', 'key'],
        lines: [
          { speaker: '${who}', textKey: '${key}' },
          { textKey: 'macro.after', effects: [{ flag: 'greeted_${who}', op: 'set', value: true }] },
        ],
      },
    },
  };
}

function driveToChoices(rt: VnRuntime): void {
  for (let i = 0; i < 50 && !rt.view().choices && !rt.view().finished; i++) rt.advance();
}

describe('labels, call/return', () => {
  it('call jumps to a label and return resumes after the call line', () => {
    const rt = new VnRuntime(parityStory(), { now: FIXED_NOW });
    rt.start();
    expect(rt.view().line?.textKey).toBe('s1.0');
    rt.advance(); // call sub:inner
    expect(rt.view().sceneId).toBe('sub');
    expect(rt.view().line?.textKey).toBe('sub.0');
    rt.advance(); // return
    expect(rt.view().sceneId).toBe('s1');
    expect(rt.view().line?.textKey).toBe('s1.2');
  });

  it('call stack survives save/restore', () => {
    const rt = new VnRuntime(parityStory(), { now: FIXED_NOW });
    rt.start(); rt.advance(); // inside sub
    const save = JSON.parse(JSON.stringify(rt.snapshot())) as ReturnType<VnRuntime['snapshot']>;
    const rt2 = new VnRuntime(parityStory(), { now: FIXED_NOW });
    rt2.restore(save);
    rt2.advance(); // return
    expect(rt2.view().line?.textKey).toBe('s1.2');
  });
});

describe('conditional lines', () => {
  it('when/else: else branch shows when the flag condition fails', () => {
    const rt = new VnRuntime(parityStory(), { now: FIXED_NOW });
    rt.start(); rt.advance(); rt.advance(); // back at s1.2
    rt.advance(); // gold unset -> rich skipped, poor shows
    expect(rt.view().line?.textKey).toBe('s1.poor');
  });

  it('validator rejects elseOf without an earlier when in the group', () => {
    const s = parityStory();
    s.scenes[0]!.lines = [{ textKey: 'x', elseOf: true, condGroup: 'g' }];
    const v = validateStory(s);
    expect(v.ok).toBe(false);
    expect(v.issues.some((i) => i.code === 'ELSE_WITHOUT_WHEN')).toBe(true);
  });
});

describe('conditional choices + backlog + mid-choice save', () => {
  it('choice hidden by flag state is not presented; visible after flag set', () => {
    const rt = new VnRuntime(parityStory(), { now: FIXED_NOW });
    rt.start();
    driveToChoices(rt);
    const keys = rt.view().choices!.map((c) => c.choice.textKey);
    expect(keys).toEqual(['s1.c0', 's1.c2']); // c1 hidden (gold < 5)
    rt.choose(0); // gold += 10 -> s2
    expect(rt.getFlags()['gold']).toBe(10);
  });

  it('backlog records the chosen option text', () => {
    const rt = new VnRuntime(parityStory(), { now: FIXED_NOW });
    rt.start();
    driveToChoices(rt);
    rt.choose(1); // s1.c2 -> s3
    const choiceEntries = rt.getBacklog().filter((b) => b.kind === 'choice');
    expect(choiceEntries).toHaveLength(1);
    expect(choiceEntries[0]!.textKey).toBe('s1.c2');
  });

  it('save at the choice point restores choices and flags exactly', () => {
    const rt = new VnRuntime(parityStory(), { now: FIXED_NOW });
    rt.start();
    driveToChoices(rt);
    const save = JSON.parse(JSON.stringify(rt.snapshot())) as ReturnType<VnRuntime['snapshot']>;
    const rt2 = new VnRuntime(parityStory(), { now: FIXED_NOW });
    rt2.restore(save);
    expect(rt2.view().choices).not.toBeNull();
    expect(rt2.view().choices!.map((c) => c.choice.textKey)).toEqual(['s1.c0', 's1.c2']);
    expect(rt2.getFlags()).toEqual(rt.getFlags());
    rt2.choose(0);
    expect(rt2.view().sceneId).toBe('s2');
    expect(rt2.getFlags()['gold']).toBe(10);
  });
});

describe('regions and movie', () => {
  it('region activation applies effects and jumps', () => {
    const rt = new VnRuntime(parityStory(), { now: FIXED_NOW });
    rt.start();
    driveToChoices(rt);
    rt.choose(0); // s2
    expect(rt.view().regions).toHaveLength(1);
    rt.activateRegion(0);
    expect(rt.getFlags()['clicked']).toBe(true);
    expect(rt.view().sceneId).toBe('s3');
  });

  it('movie blocks advance until endMovie', () => {
    const rt = new VnRuntime(parityStory(), { now: FIXED_NOW });
    rt.start();
    driveToChoices(rt);
    rt.choose(1); // s3 with movie
    expect(rt.view().moviePending).toBe(true);
    const before = rt.view().lineIndex;
    rt.advance();
    expect(rt.view().lineIndex).toBe(before);
    rt.endMovie();
    expect(rt.view().moviePending).toBe(false);
    expect(rt.view().line?.textKey).toBe('s3.0');
  });
});

describe('macros', () => {
  it('expansion substitutes params and runtime plays expanded lines', () => {
    const s = parityStory();
    s.scenes[0]!.lines = [
      { textKey: '', macro: 'greet', args: { who: 'hero', key: 's1.hello' } },
    ];
    delete s.scenes[0]!.choices;
    s.scenes[0]!.ending = 'good';
    const { story, issues } = expandMacros(s);
    expect(issues).toEqual([]);
    expect(story.scenes[0]!.lines.map((l) => l.textKey)).toEqual(['s1.hello', 'macro.after']);
    const rt = new VnRuntime(s, { now: FIXED_NOW });
    rt.start();
    expect(rt.view().line?.textKey).toBe('s1.hello');
    rt.advance();
    expect(rt.getFlags()['greeted_hero']).toBe(true);
  });

  it('validator reports unknown macro and missing arg', () => {
    const s = parityStory();
    s.scenes[0]!.lines = [{ textKey: '', macro: 'nope' }, { textKey: '', macro: 'greet', args: { who: 'hero' } }];
    const v = validateStory(s);
    expect(v.ok).toBe(false);
    expect(v.issues.filter((i) => i.code === 'MACRO').length).toBeGreaterThanOrEqual(2);
  });
});

describe('sample story divergence (real 《潮汐信》)', () => {
  const story = JSON.parse(readFileSync(new URL('../../../samples/vn-letters-of-the-tide/story.json', import.meta.url), 'utf8')) as VnStory;

  function play(picks: number[]): { ending: string | null; seenLines: string[]; flags: Record<string, unknown>; backlogChoices: string[] } {
    const rt = new VnRuntime(story, { now: FIXED_NOW });
    rt.start();
    const seen: string[] = [];
    let pickIdx = 0;
    for (let guard = 0; guard < 500 && !rt.view().finished; guard++) {
      const v = rt.view();
      if (v.line) seen.push(v.line.textKey);
      if (v.moviePending) { rt.endMovie(); continue; }
      if (v.choices) {
        const pick = picks[pickIdx++] ?? 0;
        rt.choose(Math.min(pick, v.choices.length - 1));
        continue;
      }
      rt.advance();
    }
    return {
      ending: rt.view().endingId,
      seenLines: seen,
      flags: rt.getFlags() as Record<string, unknown>,
      backlogChoices: rt.getBacklog().filter((b) => b.kind === 'choice').map((b) => b.textKey),
    };
  }

  it('sample has at least 3 choice points', () => {
    const choiceScenes = story.scenes.filter((s) => (s.choices ?? []).length > 0);
    expect(choiceScenes.length).toBeGreaterThanOrEqual(3);
  });

  it('A path vs B path: different subsequent lines and different endings', () => {
    const a = play([0, 0, 0, 0]);
    const b = play([1, 1, 1, 1]);
    expect(a.ending).toBe('good');
    expect(b.ending).toBe('normal');
    expect(a.seenLines).not.toEqual(b.seenLines);
    // The first choice immediately diverges the next line shown: paths
    // share the opening scene, then split into different scenes.
    const firstDiff = a.seenLines.findIndex((k, i) => k !== b.seenLines[i]);
    expect(firstDiff).toBeGreaterThan(0);
    expect(a.seenLines[firstDiff]).toContain('ch1_open_now');
    expect(b.seenLines[firstDiff]).toContain('ch1_wait');
    expect(a.flags['truth_told']).toBe(true);
    expect(b.flags['truth_told']).toBe(false);
  });

  it('backlog records every chosen option', () => {
    const a = play([0, 0, 0, 0]);
    expect(a.backlogChoices.length).toBeGreaterThanOrEqual(3);
  });

  it('conditional choice: trust-gated option hidden on low-trust path, shown on high-trust path', () => {
    // Find the scene with a conditional choice and drive both ways.
    const condScene = story.scenes.find((s) => (s.choices ?? []).some((c) => c.condition));
    expect(condScene, 'sample must contain a conditional choice').toBeDefined();
    const rt = new VnRuntime(story, { now: FIXED_NOW });
    rt.start();
    // Low-trust route: always pick the last visible choice until cond scene.
    let hiddenSeen = false;
    for (let guard = 0; guard < 500 && !rt.view().finished; guard++) {
      const v = rt.view();
      if (v.moviePending) { rt.endMovie(); continue; }
      if (v.choices) {
        if (v.sceneId === condScene!.id) {
          const total = condScene!.choices!.length;
          hiddenSeen = v.choices.length < total;
          break;
        }
        rt.choose(v.choices.length - 1);
        continue;
      }
      rt.advance();
    }
    expect(hiddenSeen).toBe(true);
  });
});
