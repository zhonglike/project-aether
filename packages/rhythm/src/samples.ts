// G10 rhythm sample beatmaps + procedural music (2.3.0 U3).
// Two independent datasets (zero shared ids), both clearable
// by the deterministic autoBot. Music is procedurally
// synthesized from the chart itself (melody from notes, bass
// on beats) and labelled as such (musicKind
// 'procedural-synth'); it never masquerades as a recorded
// performance.
import {
  beatToUs, chartEndUs, timedNotes, sha256Hex,
  type RhythmChart, type RhythmDatabase, type RhythmNoteDef,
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

/** Ember Beat: 140 BPM electronic drive, BPM lift at bar 9, holds + streams. */
export function emberBeatChart(): RhythmChart {
  const notes: RhythmNoteDef[] = [];
  const rand = rng(0xe6be27);
  let n = 0;
  const tap = (lane: number, beatMilli: number) => notes.push({ id: `ember-n${++n}`, lane, beatMilli, kind: 'tap' });
  const hold = (lane: number, beatMilli: number, endBeatMilli: number) =>
    notes.push({ id: `ember-n${++n}`, lane, beatMilli, kind: 'hold', endBeatMilli });
  // 16 bars of 4 beats = 64 beats. Pattern per bar: quarter stream + offbeats.
  for (let bar = 0; bar < 16; bar++) {
    const base = bar * 4000;
    const laneA = bar % 4;
    const holdBar = bar % 4 === 3;
    tap(laneA, base);
    if (!holdBar) tap((laneA + 1) % 4, base + 1000);
    tap((laneA + 2) % 4, base + 2000);
    tap((laneA + 3) % 4, base + 3000);
    if (bar % 2 === 0) tap((laneA + 2) % 4, base + 1500);
    if (holdBar) hold((laneA + 1) % 4, base + 500, base + 2500);
    if (bar >= 8 && rand() < 0.6) {
      let lane = Math.floor(rand() * 4);
      if (holdBar && lane === (laneA + 1) % 4) lane = (lane + 1) % 4;
      tap(lane, base + 500);
    }
    if (bar >= 12) { tap((laneA + 3) % 4, base + 2500); tap(laneA, base + 3500); }
  }
  notes.sort((a, b) => a.beatMilli - b.beatMilli || a.lane - b.lane);
  notes.forEach((note, i) => { note.id = `ember-n${i + 1}`; });
  return {
    id: 'ember-beat', title: 'Ember Beat', lanes: 4,
    timing: [{ beatMilli: 0, bpmMilli: 140000 }, { beatMilli: 32000, bpmMilli: 152000 }],
    stops: [],
    notes, lengthBeatMilli: 64000, difficulty: 'normal',
    musicKind: 'procedural-synth', musicSeed: 0xe6be27,
  };
}

/** Frost Waltz: 90 BPM 3/4 waltz feel, one stop segment, long holds. */
export function frostWaltzChart(): RhythmChart {
  const notes: RhythmNoteDef[] = [];
  let n = 0;
  const tap = (lane: number, beatMilli: number) => notes.push({ id: `frost-n${++n}`, lane, beatMilli, kind: 'tap' });
  const hold = (lane: number, beatMilli: number, endBeatMilli: number) =>
    notes.push({ id: `frost-n${++n}`, lane, beatMilli, kind: 'hold', endBeatMilli });
  // 16 bars of 3 beats = 48 beats; stop of 1.5s after beat 24.
  for (let bar = 0; bar < 16; bar++) {
    const base = bar * 3000;
    tap(bar % 4, base);
    tap((bar + 2) % 4, base + 1000);
    if (bar % 2 === 0) hold((bar + 1) % 4, base + 2000, base + 2900);
    else tap((bar + 3) % 4, base + 2000);
    if (bar >= 10) tap((bar + 1) % 4, base + 1500);
  }
  notes.sort((a, b) => a.beatMilli - b.beatMilli || a.lane - b.lane);
  notes.forEach((note, i) => { note.id = `frost-n${i + 1}`; });
  return {
    id: 'frost-waltz', title: 'Frost Waltz', lanes: 4,
    timing: [{ beatMilli: 0, bpmMilli: 90000 }],
    stops: [{ beatMilli: 24000, durationUs: 1500000 }],
    notes, lengthBeatMilli: 48000, difficulty: 'easy',
    musicKind: 'procedural-synth', musicSeed: 0xf2057,
  };
}

export function rhythmSampleDatabase(): RhythmDatabase {
  return {
    charts: [emberBeatChart(), frostWaltzChart()],
    rules: {
      perfectUs: 50000, greatUs: 100000, goodUs: 150000,
      scores: { perfect: 300, great: 200, good: 100 },
      health: { start: 100, max: 100, missPenalty: 6, perfectGain: 2, greatGain: 1, goodGain: 0 },
    },
  };
}

// ---- procedural music synthesis ----

export interface MusicNoteEvent {
  tUs: number;
  durUs: number;
  /** MIDI note number. */
  midi: number;
  velocity: number;
  kind: 'melody' | 'bass' | 'hat';
}

const SCALE = [0, 2, 4, 7, 9, 12, 14, 16]; // major pentatonic-ish ladder

/** Deterministic music schedule derived from the chart. */
export function musicSchedule(chart: RhythmChart): MusicNoteEvent[] {
  const events: MusicNoteEvent[] = [];
  const rand = rng(chart.musicSeed);
  const root = 57; // A3
  for (const note of timedNotes(chart)) {
    const degree = SCALE[(note.def.lane + Math.floor(note.def.beatMilli / 4000)) % SCALE.length]!;
    events.push({
      tUs: note.tUs,
      durUs: note.def.kind === 'hold' ? Math.max(200000, note.endUs - note.tUs) : 220000,
      midi: root + 12 + degree,
      velocity: 0.7 + rand() * 0.2,
      kind: 'melody',
    });
  }
  const totalBeats = Math.floor(chart.lengthBeatMilli / 1000);
  for (let beat = 0; beat <= totalBeats; beat++) {
    events.push({
      tUs: beatToUs(chart, beat * 1000), durUs: 300000,
      midi: root - 12 + (Math.floor(beat / 4) % 2 === 0 ? 0 : 7),
      velocity: 0.55, kind: 'bass',
    });
    if (beat < totalBeats) {
      events.push({
        tUs: beatToUs(chart, beat * 1000 + 500), durUs: 60000,
        midi: 90, velocity: 0.25, kind: 'hat',
      });
    }
  }
  events.sort((a, b) => a.tUs - b.tUs || a.midi - b.midi);
  return events;
}

/** Render mono PCM (int16) for the chart music. Deterministic. */
export function renderMusicPcm(chart: RhythmChart, sampleRate = 22050): Int16Array {
  const durUs = chartEndUs(chart) + 1000000;
  const total = Math.ceil((durUs / 1000000) * sampleRate);
  const mix = new Float64Array(total);
  for (const ev of musicSchedule(chart)) {
    const start = Math.floor((ev.tUs / 1000000) * sampleRate);
    const len = Math.floor((ev.durUs / 1000000) * sampleRate);
    const freq = 440 * Math.pow(2, (ev.midi - 69) / 12);
    for (let i = 0; i < len && start + i < total; i++) {
      const t = i / sampleRate;
      const env = Math.min(1, i / (sampleRate * 0.01)) * Math.exp(-3 * t / (ev.durUs / 1000000));
      const wave = ev.kind === 'hat'
        ? Math.sin(2 * Math.PI * freq * t) * Math.sin(2 * Math.PI * freq * 1.7 * t)
        : Math.sin(2 * Math.PI * freq * t) + 0.3 * Math.sin(4 * Math.PI * freq * t);
      mix[start + i]! += wave * env * ev.velocity * 0.3;
    }
  }
  const pcm = new Int16Array(total);
  for (let i = 0; i < total; i++) {
    const v = Math.max(-1, Math.min(1, mix[i]!));
    pcm[i] = Math.round(v * 32767);
  }
  return pcm;
}

export function musicPcmHash(chart: RhythmChart, sampleRate = 22050): string {
  const pcm = renderMusicPcm(chart, sampleRate);
  // Browser-safe (no Node Buffer): hash the raw PCM bytes.
  return sha256Hex(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
}
