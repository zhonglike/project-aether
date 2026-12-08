import { describe, expect, it } from 'vitest';
import {
  beatToUs, chartEndUs, judgeChart, validateRhythmChart, validateRhythmDatabase,
  validateRhythmWorld, emptyRhythmWorld, setRhythmDatabase, startRhythmPlay,
  applyRhythmSessionStep, abandonRhythmPlay, upsertRhythmChart, deleteRhythmChart,
  judgementHash, type RhythmChart, type RhythmDatabase, type RhythmInput,
} from '../src/rhythm.js';

const RULES = {
  perfectUs: 50000, greatUs: 100000, goodUs: 150000,
  scores: { perfect: 300, great: 200, good: 100 },
  health: { start: 100, max: 100, missPenalty: 8, perfectGain: 2, greatGain: 1, goodGain: 0 },
};

function chart(over: Partial<RhythmChart> = {}): RhythmChart {
  return {
    id: 'test-chart', title: 'Test', lanes: 4,
    timing: [{ beatMilli: 0, bpmMilli: 120000 }],
    stops: [],
    notes: [
      { id: 'n1', lane: 0, beatMilli: 1000, kind: 'tap' },
      { id: 'n2', lane: 1, beatMilli: 2000, kind: 'tap' },
      { id: 'n3', lane: 2, beatMilli: 3000, kind: 'hold', endBeatMilli: 5000 },
      { id: 'n4', lane: 3, beatMilli: 6000, kind: 'tap' },
    ],
    lengthBeatMilli: 8000, difficulty: 'normal', musicKind: 'procedural-synth', musicSeed: 42,
    ...over,
  };
}
function db(c: RhythmChart = chart()): RhythmDatabase { return { charts: [c], rules: structuredClone(RULES) }; }
const down = (tUs: number, lane: number): RhythmInput => ({ tUs, lane, kind: 'down' });
const up = (tUs: number, lane: number): RhythmInput => ({ tUs, lane, kind: 'up' });

describe('beat mapping', () => {
  it('maps beats at 120 BPM to 500ms per beat', () => {
    const c = chart();
    expect(beatToUs(c, 0)).toBe(0);
    expect(beatToUs(c, 1000)).toBe(500000);
    expect(beatToUs(c, 2000)).toBe(1000000);
    expect(chartEndUs(c)).toBe(4000000);
  });
  it('handles BPM change segments', () => {
    const c = chart({ timing: [{ beatMilli: 0, bpmMilli: 120000 }, { beatMilli: 4000, bpmMilli: 60000 }] });
    expect(beatToUs(c, 4000)).toBe(2000000);
    expect(beatToUs(c, 5000)).toBe(3000000); // 60 BPM: 1s per beat
    expect(beatToUs(c, 6000)).toBe(4000000);
  });
  it('stop segments pause the clock after their beat', () => {
    const c = chart({ stops: [{ beatMilli: 2000, durationUs: 1000000 }] });
    expect(beatToUs(c, 2000)).toBe(1000000); // note at stop beat: pre-stop time
    expect(beatToUs(c, 3000)).toBe(2500000); // +1s stop
  });
  it('fractional BPM rounds deterministically', () => {
    const c = chart({ timing: [{ beatMilli: 0, bpmMilli: 128500 }] });
    // 60e6/128.5 = 466926.07... per beat
    expect(beatToUs(c, 1000)).toBe(466926);
    expect(beatToUs(c, 2000)).toBe(933852);
  });
});

describe('judgement windows', () => {
  const c = chart();
  const end = chartEndUs(c) + RULES.goodUs;
  it('perfect hit at exact time, early/late direction recorded', () => {
    const o = judgeChart(c, RULES, [down(500000, 0), down(950000, 1)], 0, end);
    const j1 = o.judgements.find((j) => j.noteId === 'n1')!;
    const j2 = o.judgements.find((j) => j.noteId === 'n2')!;
    expect(j1.grade).toBe('perfect'); expect(j1.deltaUs).toBe(0);
    expect(j2.grade).toBe('perfect'); expect(j2.deltaUs).toBe(-50000); // early
  });
  it('window boundaries: ±1us around each window edge', () => {
    const cases: [number, string][] = [
      [50000, 'perfect'], [50001, 'great'], [100000, 'great'], [100001, 'good'],
      [150000, 'good'], [150001, 'miss'], [-50000, 'perfect'], [-50001, 'great'], [-150000, 'good'], [-150001, 'miss'],
    ];
    for (const [delta, grade] of cases) {
      const o = judgeChart(c, RULES, [down(500000 + delta, 0)], 0, end);
      const j = o.judgements.find((x) => x.noteId === 'n1')!;
      expect(j.grade, `delta ${delta}`).toBe(grade);
      if (grade !== 'miss') expect(j.deltaUs).toBe(delta);
    }
  });
  it('miss when no input; combo resets', () => {
    const o = judgeChart(c, RULES, [down(500000, 0), down(3000000, 3)], 0, end);
    expect(o.judgements.map((j) => j.grade)).toEqual(['perfect', 'miss', 'miss', 'miss', 'perfect']);
    expect(o.maxCombo).toBe(1);
    expect(o.counts.miss).toBe(3);
  });
  it('nearest down wins among candidates', () => {
    const o = judgeChart(c, RULES, [down(400000, 0), down(510000, 0)], 0, end);
    const j = o.judgements.find((x) => x.noteId === 'n1')!;
    expect(j.grade).toBe('perfect');
    expect(j.deltaUs).toBe(10000);
    expect(o.strayInputs).toBe(1);
  });
  it('calibration offset shifts judgement exactly', () => {
    const raw = [down(560000, 0)];
    const plain = judgeChart(c, RULES, raw, 0, end).judgements.find((j) => j.noteId === 'n1')!;
    const cal = judgeChart(c, RULES, raw, -60000, end).judgements.find((j) => j.noteId === 'n1')!;
    expect(plain.grade).toBe('great');
    expect(cal.grade).toBe('perfect');
    expect(cal.deltaUs).toBe(0);
  });
});

describe('hold judgement', () => {
  const c = chart(); // n3 hold: 1500000..2500000 lane 2
  const end = chartEndUs(c) + RULES.goodUs;
  it('held through: head+tail perfect', () => {
    const o = judgeChart(c, RULES, [down(1500000, 2)], 0, end);
    const head = o.judgements.find((j) => j.noteId === 'n3' && j.part === 'head')!;
    const tail = o.judgements.find((j) => j.noteId === 'n3' && j.part === 'tail')!;
    expect(head.grade).toBe('perfect');
    expect(tail.grade).toBe('perfect');
    expect(tail.judgeTimeUs).toBe(2500000);
  });
  it('early release: tail miss at release time', () => {
    const o = judgeChart(c, RULES, [down(1500000, 2), up(2000000, 2)], 0, end);
    const tail = o.judgements.find((j) => j.noteId === 'n3' && j.part === 'tail')!;
    expect(tail.grade).toBe('miss');
    expect(tail.judgeTimeUs).toBe(2000000);
  });
  it('release near end judged by window', () => {
    const o = judgeChart(c, RULES, [down(1500000, 2), up(2580000, 2)], 0, end);
    const tail = o.judgements.find((j) => j.noteId === 'n3' && j.part === 'tail')!;
    expect(tail.grade).toBe('great');
    expect(tail.deltaUs).toBe(80000);
  });
  it('head miss makes tail miss', () => {
    const o = judgeChart(c, RULES, [], 0, end);
    const tail = o.judgements.find((j) => j.noteId === 'n3' && j.part === 'tail')!;
    expect(tail.grade).toBe('miss');
  });
});

describe('health / fail / clear', () => {
  it('health depletion fails the play and truncates judgements', () => {
    const rules = structuredClone(RULES);
    rules.health.missPenalty = 60;
    const o = judgeChart(chart(), rules, [], 0, chartEndUs(chart()) + RULES.goodUs);
    expect(o.status).toBe('failed');
    expect(o.judgements.length).toBe(2); // 100-60-60 <= 0 at second miss
  });
  it('all hit clears with S grade inputs', () => {
    const inputs = [down(500000, 0), down(1000000, 1), down(1500000, 2), down(3000000, 3)];
    const o = judgeChart(chart(), RULES, inputs, 0, chartEndUs(chart()) + RULES.goodUs);
    expect(o.status).toBe('cleared');
    expect(o.score).toBe(1500);
    expect(o.maxCombo).toBe(5);
  });
  it('horizon gates finalization: pending notes excluded', () => {
    const o = judgeChart(chart(), RULES, [down(500000, 0)], 0, 600000);
    expect(o.judgements.length).toBe(0); // n1 window closes at 650000
    const o2 = judgeChart(chart(), RULES, [down(500000, 0)], 0, 650000);
    expect(o2.judgements.length).toBe(1);
  });
  it('replay determinism: same inputs, same hash', () => {
    const inputs = [down(500100, 0), down(999000, 1), down(1502000, 2), up(2490000, 2), down(3100000, 3)];
    const h1 = judgementHash(judgeChart(chart(), RULES, inputs, 0, 99999999).judgements);
    const h2 = judgementHash(judgeChart(chart(), structuredClone(RULES), structuredClone(inputs), 0, 99999999).judgements);
    expect(h1).toBe(h2);
  });
});

describe('validation', () => {
  it('rejects overlapping same-lane notes and bad holds', () => {
    const bad = chart({ notes: [
      { id: 'a', lane: 0, beatMilli: 1000, kind: 'hold', endBeatMilli: 3000 },
      { id: 'b', lane: 0, beatMilli: 2000, kind: 'tap' },
    ] });
    expect(validateRhythmChart(bad).join()).toContain('overlap');
    const bad2 = chart({ notes: [{ id: 'a', lane: 0, beatMilli: 1000, kind: 'hold', endBeatMilli: 1000 }] });
    expect(validateRhythmChart(bad2).length).toBeGreaterThan(0);
  });
  it('rejects duplicate ids, bad windows, non-synth music', () => {
    expect(validateRhythmDatabase(db(chart({ notes: [
      { id: 'x', lane: 0, beatMilli: 0, kind: 'tap' }, { id: 'x', lane: 1, beatMilli: 1000, kind: 'tap' },
    ] }))).join()).toContain('duplicate');
    const badRules = db(); badRules.rules.perfectUs = 200000;
    expect(validateRhythmDatabase(badRules).length).toBeGreaterThan(0);
    const badMusic = chart(); (badMusic as unknown as Record<string, unknown>)['musicKind'] = 'recorded';
    expect(validateRhythmChart(badMusic).length).toBeGreaterThan(0);
  });
});

describe('world operations', () => {
  it('full play: start, steps, settlement exactly once', () => {
    const world = emptyRhythmWorld();
    expect(setRhythmDatabase(world, db(), true).ok).toBe(true);
    const started = startRhythmPlay(world, 'test-chart', 0);
    expect(started.ok).toBe(true);
    const inputs = [down(500000, 0), down(1000000, 1), down(1500000, 2), down(3000000, 3)];
    const r1 = applyRhythmSessionStep(world, { step: 1, horizonUs: 2000000, inputs: inputs.slice(0, 3) });
    expect(r1.ok).toBe(true);
    const r2 = applyRhythmSessionStep(world, { step: 2, horizonUs: 4150000, inputs: inputs.slice(3) });
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.value.status).toBe('cleared');
      expect(r2.value.settlement?.grade).toBe('S');
      expect(world.settlements.length).toBe(1);
    }
    const r3 = applyRhythmSessionStep(world, { step: 3, horizonUs: 4200000, inputs: [] });
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.code).toBe('RHY_PLAY_FINISHED');
    expect(validateRhythmWorld(world)).toEqual([]);
  });
  it('stale step, future input, out-of-order input rejected', () => {
    const world = emptyRhythmWorld();
    setRhythmDatabase(world, db(), true);
    startRhythmPlay(world, 'test-chart', 0);
    expect(applyRhythmSessionStep(world, { step: 1, horizonUs: 1000000, inputs: [down(500000, 0)] }).ok).toBe(true);
    const stale = applyRhythmSessionStep(world, { step: 1, horizonUs: 1100000, inputs: [] });
    expect(stale.ok).toBe(false);
    const future = applyRhythmSessionStep(world, { step: 2, horizonUs: 1100000, inputs: [down(1200000, 1)] });
    expect(future.ok).toBe(false);
    if (!future.ok) expect(future.code).toBe('RHY_INPUT_FUTURE');
    const order = applyRhythmSessionStep(world, { step: 2, horizonUs: 1100000, inputs: [down(400000, 1)] });
    expect(order.ok).toBe(false);
    if (!order.ok) expect(order.code).toBe('RHY_INPUT_ORDER');
  });
  it('forged judgements and settlement fail deep validation', () => {
    const world = emptyRhythmWorld();
    setRhythmDatabase(world, db(), true);
    startRhythmPlay(world, 'test-chart', 0);
    applyRhythmSessionStep(world, { step: 1, horizonUs: 4150000, inputs: [down(500000, 0)] });
    const forged = structuredClone(world);
    forged.play!.score = 999999;
    expect(validateRhythmWorld(forged).join()).toContain('RHY_STATE_FORGED');
    const forged2 = structuredClone(world);
    forged2.play!.settlement!.score = 1;
    expect(validateRhythmWorld(forged2).join()).toContain('RHY_SETTLEMENT_FORGED');
  });
  it('chart edit/delete guards during active play; abandon works', () => {
    const world = emptyRhythmWorld();
    setRhythmDatabase(world, db(), true);
    startRhythmPlay(world, 'test-chart', 0);
    expect(upsertRhythmChart(world, chart({ title: 'New' })).ok).toBe(false);
    expect(deleteRhythmChart(world, 'test-chart').ok).toBe(false);
    expect(abandonRhythmPlay(world).ok).toBe(true);
    expect(upsertRhythmChart(world, chart({ title: 'New' })).ok).toBe(true);
    expect(world.database!.charts[0]!.title).toBe('New');
  });
  it('incremental steps equal one-shot replay', () => {
    const inputs = [down(500100, 0), down(999000, 1), down(1502000, 2), up(2490000, 2), down(3100000, 3)];
    const w1 = emptyRhythmWorld(); setRhythmDatabase(w1, db(), true); startRhythmPlay(w1, 'test-chart', 0);
    applyRhythmSessionStep(w1, { step: 1, horizonUs: 99999999, inputs });
    const w2 = emptyRhythmWorld(); setRhythmDatabase(w2, db(), true); startRhythmPlay(w2, 'test-chart', 0);
    let step = 0;
    for (let h = 250000; h <= 4250000; h += 250000) {
      step += 1;
      const batch = inputs.filter((i) => i.tUs <= h && i.tUs > h - 250000);
      applyRhythmSessionStep(w2, { step, horizonUs: h, inputs: batch });
    }
    expect(judgementHash(w2.play!.judgements)).toBe(judgementHash(w1.play!.judgements));
    expect(w2.play!.settlement?.settlementId).toBe(w1.play!.settlement?.settlementId);
  });
});
