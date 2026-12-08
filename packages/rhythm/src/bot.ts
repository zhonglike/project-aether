// G10 rhythm autoBot (2.3.0 U3): deterministic input-log
// generation for sample clears and judgement tests. The bot
// only produces inputs; judgement always runs through the
// core judgeChart / M0 sessionStep path.
import {
  timedNotes,
  type RhythmChart, type RhythmInput,
} from '@aether/engine-core';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface RhythmBotOptions {
  seed?: number;
  /** Max absolute timing jitter in us (seeded uniform). */
  jitterUs?: number;
  /** Probability of skipping a note entirely (seeded). */
  missRate?: number;
}

/** Generate a full input log that plays the chart. */
export function botInputs(chart: RhythmChart, opts: RhythmBotOptions = {}): RhythmInput[] {
  const rand = rng(opts.seed ?? 1);
  const jitterUs = opts.jitterUs ?? 20000;
  const missRate = opts.missRate ?? 0;
  const inputs: RhythmInput[] = [];
  for (const note of timedNotes(chart)) {
    if (rand() < missRate) continue;
    const jitter = Math.round((rand() * 2 - 1) * jitterUs);
    inputs.push({ tUs: Math.max(0, note.tUs + jitter), lane: note.def.lane, kind: 'down' });
    if (note.def.kind === 'hold') {
      const tailJitter = Math.round((rand() * 2 - 1) * jitterUs);
      inputs.push({ tUs: Math.max(0, note.endUs + tailJitter), lane: note.def.lane, kind: 'up' });
    }
  }
  inputs.sort((a, b) => a.tUs - b.tUs || a.lane - b.lane || (a.kind === b.kind ? 0 : a.kind === 'down' ? -1 : 1));
  return inputs;
}
