// G10 Rhythm framework core (2.3.0): serializable beatmap
// definitions, deterministic judgement over a logical song
// timeline, exactly-once settlement, and replay. Zero
// DOM/Three deps.
//
// Clock model (bridge #29): judgement depends ONLY on the
// chart timeline and the recorded input log (logical
// timestamps in integer microseconds). Audio playback is a
// presentation layer and never feeds judgement, so Node and
// browser runs produce byte-identical judgement sequences.
// Input calibration is an explicit per-play offset
// (judgedT = rawT + calibrationUs) recorded in play state.
//
// Beat mapping: charts are authored in beats (beatMilli =
// beat*1000) with BPM segments (bpmMilli) and stop segments;
// beat->microsecond conversion uses BigInt rational
// arithmetic with deterministic half-up rounding, identical
// on every runtime.
//
// Authority model: authoritative state lives in
// settings.rhythm (M0-governed, same discipline as cards).
// A play accumulates inputs through rhythm.sessionStep
// batches; judgements are recomputed wholesale from the
// input log at the current logical horizon (only finalized
// judgements — window closed — enter authoritative state),
// so incremental play and offline replay agree by
// construction. Settlement is computed once when the play
// finishes; its id binds chart+playSeq+inputHash, and scene
// load recomputes judgements and settlement end to end
// (forged state fails closed). Competitive maturity is NOT
// VERIFIED (no G13 rhythm integration sample yet).
import { sha256Hex } from './hash.js';

export type RhythmNoteKind = 'tap' | 'hold';
export type RhythmGrade = 'perfect' | 'great' | 'good' | 'miss';
export type RhythmPlayStatus = 'playing' | 'cleared' | 'failed' | 'abandoned';

export interface RhythmTimingSegment { beatMilli: number; bpmMilli: number }
export interface RhythmStopSegment { beatMilli: number; durationUs: number }

export interface RhythmNoteDef {
  id: string;
  lane: number;
  beatMilli: number;
  kind: RhythmNoteKind;
  /** hold only; must be > beatMilli. */
  endBeatMilli?: number;
}

export interface RhythmChart {
  id: string;
  title: string;
  lanes: number;
  timing: RhythmTimingSegment[];
  stops: RhythmStopSegment[];
  notes: RhythmNoteDef[];
  lengthBeatMilli: number;
  difficulty: string;
  /** Music is always procedurally synthesized in G10 samples. */
  musicKind: 'procedural-synth';
  musicSeed: number;
}

export interface RhythmRules {
  perfectUs: number;
  greatUs: number;
  goodUs: number;
  scores: { perfect: number; great: number; good: number };
  health: { start: number; max: number; missPenalty: number; perfectGain: number; greatGain: number; goodGain: number };
}

export interface RhythmDatabase { charts: RhythmChart[]; rules: RhythmRules }

export interface RhythmInput { tUs: number; lane: number; kind: 'down' | 'up' }

export interface RhythmJudgement {
  noteId: string;
  part: 'tap' | 'head' | 'tail';
  grade: RhythmGrade;
  /** judged input time minus note time (signed); null on miss. */
  deltaUs: number | null;
  judgeTimeUs: number;
  comboAfter: number;
  scoreAfter: number;
  healthAfter: number;
}

export interface RhythmCounts { perfect: number; great: number; good: number; miss: number }

export interface RhythmSettlement {
  settlementId: string;
  chartId: string;
  playSeq: number;
  cleared: boolean;
  score: number;
  maxCombo: number;
  counts: RhythmCounts;
  accuracyPermille: number;
  grade: 'S' | 'A' | 'B' | 'C' | 'D' | 'F';
  inputHash: string;
  judgementHash: string;
}

export interface RhythmPlayState {
  playSeq: number;
  chartId: string;
  calibrationUs: number;
  inputs: RhythmInput[];
  judgements: RhythmJudgement[];
  score: number;
  combo: number;
  maxCombo: number;
  health: number;
  counts: RhythmCounts;
  status: RhythmPlayStatus;
  lastStep: number;
  horizonUs: number;
  settlement: RhythmSettlement | null;
}

export interface RhythmWorldState {
  enabled: boolean;
  database: RhythmDatabase | null;
  playSeq: number;
  play: RhythmPlayState | null;
  settlements: RhythmSettlement[];
}

export const RHY_ERR = {
  NOT_INITIALIZED: 'RHY_NOT_INITIALIZED',
  CHART_NOT_FOUND: 'RHY_CHART_NOT_FOUND',
  CHART_INVALID: 'RHY_CHART_INVALID',
  DATABASE_INVALID: 'RHY_DATABASE_INVALID',
  PLAY_ACTIVE: 'RHY_PLAY_ACTIVE',
  NO_PLAY: 'RHY_NO_PLAY',
  PLAY_FINISHED: 'RHY_PLAY_FINISHED',
  STALE_STEP: 'RHY_STALE_STEP',
  INPUT_ORDER: 'RHY_INPUT_ORDER',
  INPUT_FUTURE: 'RHY_INPUT_FUTURE',
  INPUT_INVALID: 'RHY_INPUT_INVALID',
  CALIBRATION_INVALID: 'RHY_CALIBRATION_INVALID',
  SETTLEMENT_FORGED: 'RHY_SETTLEMENT_FORGED',
  STATE_FORGED: 'RHY_STATE_FORGED',
} as const;

export type RhythmResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string };
function ok<T>(value: T): RhythmResult<T> { return { ok: true, value }; }
function fail<T>(code: string, message: string): RhythmResult<T> { return { ok: false, code, message }; }

export const MAX_RHYTHM_CHARTS = 64;
export const MAX_RHYTHM_NOTES = 4096;
export const MAX_RHYTHM_INPUTS = 65536;
export const MAX_RHYTHM_SETTLEMENTS = 200;
export const MAX_RHYTHM_LANES = 8;
export const MIN_BPM_MILLI = 20000;
export const MAX_BPM_MILLI = 400000;
export const MAX_CALIBRATION_US = 500000;

export function emptyRhythmWorld(): RhythmWorldState {
  return { enabled: true, database: null, playSeq: 0, play: null, settlements: [] };
}

export function rhythmWorldOfScene(scene: { settings: Record<string, unknown> }): RhythmWorldState | null {
  const w = scene.settings['rhythm'];
  return w && typeof w === 'object' ? (w as RhythmWorldState) : null;
}

export function chartOf(db: RhythmDatabase, chartId: string): RhythmChart | undefined {
  return db.charts.find((c) => c.id === chartId);
}

// ---- beat -> microsecond mapping (BigInt, deterministic) ----

function divRoundHalfUp(num: bigint, den: bigint): bigint {
  return (2n * num + den) / (2n * den);
}

/** Segment start times (us) for each timing segment, stops excluded. */
function segmentBaseUs(chart: RhythmChart): number[] {
  const bases: number[] = [0];
  for (let i = 1; i < chart.timing.length; i++) {
    const prev = chart.timing[i - 1]!;
    const cur = chart.timing[i]!;
    const diffMilli = BigInt(cur.beatMilli - prev.beatMilli);
    const segUs = divRoundHalfUp(diffMilli * 60000000n, BigInt(prev.bpmMilli));
    bases.push(bases[i - 1]! + Number(segUs));
  }
  return bases;
}

/** Logical time (us) of a beat position; stops strictly before the beat add their duration. */
export function beatToUs(chart: RhythmChart, beatMilli: number): number {
  const bases = segmentBaseUs(chart);
  let seg = 0;
  for (let i = 0; i < chart.timing.length; i++) {
    if (chart.timing[i]!.beatMilli <= beatMilli) seg = i; else break;
  }
  const s = chart.timing[seg]!;
  const diffMilli = BigInt(beatMilli - s.beatMilli);
  const within = Number(divRoundHalfUp(diffMilli * 60000000n, BigInt(s.bpmMilli)));
  let stopUs = 0;
  for (const st of chart.stops) if (st.beatMilli < beatMilli) stopUs += st.durationUs;
  return bases[seg]! + within + stopUs;
}

export function chartEndUs(chart: RhythmChart): number {
  return beatToUs(chart, chart.lengthBeatMilli);
}

export interface TimedNote { def: RhythmNoteDef; tUs: number; endUs: number }

export function timedNotes(chart: RhythmChart): TimedNote[] {
  return chart.notes
    .map((def) => ({
      def,
      tUs: beatToUs(chart, def.beatMilli),
      endUs: def.kind === 'hold' ? beatToUs(chart, def.endBeatMilli!) : beatToUs(chart, def.beatMilli),
    }))
    .sort((a, b) => a.tUs - b.tUs || (a.def.id < b.def.id ? -1 : 1));
}

// ---- validation ----

function isInt(v: unknown): v is number { return typeof v === 'number' && Number.isInteger(v); }

export function validateRhythmChart(raw: unknown): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') return [`${RHY_ERR.CHART_INVALID}: chart must be an object`];
  const c = raw as Record<string, unknown>;
  if (typeof c['id'] !== 'string' || c['id'] === '') errors.push(`${RHY_ERR.CHART_INVALID}: chart.id must be a non-empty string`);
  if (typeof c['title'] !== 'string') errors.push(`${RHY_ERR.CHART_INVALID}: chart.title must be a string`);
  if (!isInt(c['lanes']) || (c['lanes'] as number) < 1 || (c['lanes'] as number) > MAX_RHYTHM_LANES) {
    errors.push(`${RHY_ERR.CHART_INVALID}: chart.lanes must be an integer in 1..${MAX_RHYTHM_LANES}`);
  }
  const lanes = isInt(c['lanes']) ? (c['lanes'] as number) : 0;
  if (!isInt(c['lengthBeatMilli']) || (c['lengthBeatMilli'] as number) <= 0) {
    errors.push(`${RHY_ERR.CHART_INVALID}: chart.lengthBeatMilli must be a positive integer`);
  }
  const length = isInt(c['lengthBeatMilli']) ? (c['lengthBeatMilli'] as number) : 0;
  if (c['musicKind'] !== 'procedural-synth') errors.push(`${RHY_ERR.CHART_INVALID}: chart.musicKind must be 'procedural-synth'`);
  if (!isInt(c['musicSeed']) || (c['musicSeed'] as number) < 0 || (c['musicSeed'] as number) > 0xffffffff) {
    errors.push(`${RHY_ERR.CHART_INVALID}: chart.musicSeed must be a uint32`);
  }
  const timing = c['timing'];
  if (!Array.isArray(timing) || timing.length === 0) {
    errors.push(`${RHY_ERR.CHART_INVALID}: chart.timing must be a non-empty array`);
  } else {
    let prevBeat = -1;
    timing.forEach((seg, i) => {
      const s = seg as Record<string, unknown>;
      if (!isInt(s['beatMilli']) || !isInt(s['bpmMilli'])) { errors.push(`${RHY_ERR.CHART_INVALID}: timing[${i}] needs integer beatMilli/bpmMilli`); return; }
      if (i === 0 && s['beatMilli'] !== 0) errors.push(`${RHY_ERR.CHART_INVALID}: timing[0].beatMilli must be 0`);
      if ((s['beatMilli'] as number) <= prevBeat) errors.push(`${RHY_ERR.CHART_INVALID}: timing segments must strictly increase (index ${i})`);
      prevBeat = s['beatMilli'] as number;
      if ((s['bpmMilli'] as number) < MIN_BPM_MILLI || (s['bpmMilli'] as number) > MAX_BPM_MILLI) {
        errors.push(`${RHY_ERR.CHART_INVALID}: timing[${i}].bpmMilli out of range ${MIN_BPM_MILLI}..${MAX_BPM_MILLI}`);
      }
      if ((s['beatMilli'] as number) > length) errors.push(`${RHY_ERR.CHART_INVALID}: timing[${i}] beyond chart length`);
    });
  }
  const stops = c['stops'];
  if (!Array.isArray(stops)) {
    errors.push(`${RHY_ERR.CHART_INVALID}: chart.stops must be an array`);
  } else {
    let prevBeat = -1;
    stops.forEach((st, i) => {
      const s = st as Record<string, unknown>;
      if (!isInt(s['beatMilli']) || !isInt(s['durationUs'])) { errors.push(`${RHY_ERR.CHART_INVALID}: stops[${i}] needs integer beatMilli/durationUs`); return; }
      if ((s['beatMilli'] as number) <= prevBeat) errors.push(`${RHY_ERR.CHART_INVALID}: stops must strictly increase (index ${i})`);
      prevBeat = s['beatMilli'] as number;
      if ((s['durationUs'] as number) <= 0 || (s['durationUs'] as number) > 60000000) errors.push(`${RHY_ERR.CHART_INVALID}: stops[${i}].durationUs out of range`);
      if ((s['beatMilli'] as number) < 0 || (s['beatMilli'] as number) > length) errors.push(`${RHY_ERR.CHART_INVALID}: stops[${i}] outside chart`);
    });
  }
  const notes = c['notes'];
  if (!Array.isArray(notes)) {
    errors.push(`${RHY_ERR.CHART_INVALID}: chart.notes must be an array`);
  } else {
    if (notes.length > MAX_RHYTHM_NOTES) errors.push(`${RHY_ERR.CHART_INVALID}: too many notes (${notes.length} > ${MAX_RHYTHM_NOTES})`);
    const ids = new Set<string>();
    const laneSpans: { lane: number; from: number; to: number; id: string }[] = [];
    notes.forEach((n, i) => {
      const d = n as Record<string, unknown>;
      if (typeof d['id'] !== 'string' || d['id'] === '') { errors.push(`${RHY_ERR.CHART_INVALID}: notes[${i}].id must be a non-empty string`); return; }
      if (ids.has(d['id'] as string)) errors.push(`${RHY_ERR.CHART_INVALID}: duplicate note id '${d['id'] as string}'`);
      ids.add(d['id'] as string);
      if (!isInt(d['lane']) || (d['lane'] as number) < 0 || (d['lane'] as number) >= lanes) {
        errors.push(`${RHY_ERR.CHART_INVALID}: notes[${i}].lane out of range`);
      }
      if (!isInt(d['beatMilli']) || (d['beatMilli'] as number) < 0 || (d['beatMilli'] as number) > length) {
        errors.push(`${RHY_ERR.CHART_INVALID}: notes[${i}].beatMilli outside chart`);
      }
      if (d['kind'] !== 'tap' && d['kind'] !== 'hold') {
        errors.push(`${RHY_ERR.CHART_INVALID}: notes[${i}].kind must be tap|hold`);
      } else if (d['kind'] === 'hold') {
        if (!isInt(d['endBeatMilli']) || (d['endBeatMilli'] as number) <= (d['beatMilli'] as number) || (d['endBeatMilli'] as number) > length) {
          errors.push(`${RHY_ERR.CHART_INVALID}: notes[${i}] hold needs endBeatMilli in (beatMilli, length]`);
        } else {
          laneSpans.push({ lane: d['lane'] as number, from: d['beatMilli'] as number, to: d['endBeatMilli'] as number, id: d['id'] as string });
        }
      } else {
        laneSpans.push({ lane: d['lane'] as number, from: d['beatMilli'] as number, to: d['beatMilli'] as number, id: d['id'] as string });
      }
    });
    // Same-lane overlaps: a hold span may not contain another note start in its lane;
    // two taps may not share lane+beat.
    laneSpans.sort((a, b) => a.lane - b.lane || a.from - b.from);
    for (let i = 1; i < laneSpans.length; i++) {
      const a = laneSpans[i - 1]!;
      const b = laneSpans[i]!;
      if (a.lane === b.lane && b.from <= a.to && !(a.from === a.to && b.from === b.to && a.from !== b.from)) {
        if (a.from === b.from || b.from < a.to || (a.to > a.from && b.from === a.to)) {
          errors.push(`${RHY_ERR.CHART_INVALID}: notes '${a.id}' and '${b.id}' overlap in lane ${a.lane}`);
        }
      }
    }
  }
  return errors;
}

export function validateRhythmRules(raw: unknown): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') return [`${RHY_ERR.DATABASE_INVALID}: rules must be an object`];
  const r = raw as Record<string, unknown>;
  const p = r['perfectUs'], g = r['greatUs'], gd = r['goodUs'];
  if (!isInt(p) || !isInt(g) || !isInt(gd) || (p as number) <= 0 || (g as number) <= (p as number) || (gd as number) <= (g as number) || (gd as number) > 1000000) {
    errors.push(`${RHY_ERR.DATABASE_INVALID}: judgement windows must satisfy 0 < perfect < great < good <= 1000000`);
  }
  const scores = r['scores'] as Record<string, unknown> | undefined;
  if (!scores || !isInt(scores['perfect']) || !isInt(scores['great']) || !isInt(scores['good'])
    || (scores['perfect'] as number) < 0 || (scores['great'] as number) < 0 || (scores['good'] as number) < 0) {
    errors.push(`${RHY_ERR.DATABASE_INVALID}: scores must be non-negative integers`);
  }
  const health = r['health'] as Record<string, unknown> | undefined;
  if (!health || !isInt(health['start']) || !isInt(health['max']) || !isInt(health['missPenalty'])
    || !isInt(health['perfectGain']) || !isInt(health['greatGain']) || !isInt(health['goodGain'])
    || (health['start'] as number) <= 0 || (health['max'] as number) < (health['start'] as number)
    || (health['missPenalty'] as number) < 0) {
    errors.push(`${RHY_ERR.DATABASE_INVALID}: health config invalid`);
  }
  return errors;
}

export function validateRhythmDatabase(raw: unknown): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') return [`${RHY_ERR.DATABASE_INVALID}: database must be an object`];
  const db = raw as Record<string, unknown>;
  if (!Array.isArray(db['charts'])) {
    errors.push(`${RHY_ERR.DATABASE_INVALID}: database.charts must be an array`);
  } else {
    if ((db['charts'] as unknown[]).length > MAX_RHYTHM_CHARTS) errors.push(`${RHY_ERR.DATABASE_INVALID}: too many charts`);
    const ids = new Set<string>();
    for (const ch of db['charts'] as unknown[]) {
      errors.push(...validateRhythmChart(ch));
      const id = (ch as Record<string, unknown>)['id'];
      if (typeof id === 'string') {
        if (ids.has(id)) errors.push(`${RHY_ERR.DATABASE_INVALID}: duplicate chart id '${id}'`);
        ids.add(id);
      }
    }
  }
  errors.push(...validateRhythmRules(db['rules']));
  return errors;
}

// ---- judgement engine ----

export interface JudgeOutcome {
  judgements: RhythmJudgement[];
  score: number;
  combo: number;
  maxCombo: number;
  health: number;
  counts: RhythmCounts;
  status: 'playing' | 'cleared' | 'failed';
  strayInputs: number;
  totalJudgements: number;
}

function gradeFor(rules: RhythmRules, absDelta: number): RhythmGrade {
  if (absDelta <= rules.perfectUs) return 'perfect';
  if (absDelta <= rules.greatUs) return 'great';
  return 'good';
}

interface RawJudgement {
  noteId: string;
  part: 'tap' | 'head' | 'tail';
  grade: RhythmGrade;
  deltaUs: number | null;
  judgeTimeUs: number;
}

/**
 * Deterministic judgement over the logical timeline.
 * Only finalized judgements (window closed at horizonUs) are
 * returned; recomputing with a larger horizon extends the
 * sequence monotonically in determination terms (score/combo
 * are always recomputed from the full finalized set).
 */
export function judgeChart(
  chart: RhythmChart,
  rules: RhythmRules,
  inputs: RhythmInput[],
  calibrationUs: number,
  horizonUs: number,
): JudgeOutcome {
  const notes = timedNotes(chart);
  const good = rules.goodUs;
  // Adjusted inputs per lane, stable order.
  const adj = inputs.map((inp, idx) => ({ t: inp.tUs + calibrationUs, lane: inp.lane, kind: inp.kind, idx }));
  const downsByLane = new Map<number, typeof adj>();
  const upsByLane = new Map<number, typeof adj>();
  for (const a of adj) {
    const map = a.kind === 'down' ? downsByLane : upsByLane;
    const list = map.get(a.lane) ?? [];
    list.push(a);
    map.set(a.lane, list);
  }
  for (const list of [...downsByLane.values(), ...upsByLane.values()]) {
    list.sort((x, y) => x.t - y.t || x.idx - y.idx);
  }
  const usedDown = new Set<number>();
  const usedUp = new Set<number>();
  const raw: RawJudgement[] = [];
  let totalJudgements = 0;

  for (const note of notes) {
    const lane = note.def.lane;
    const downs = downsByLane.get(lane) ?? [];
    // Head/tap matching: nearest unmatched down within window.
    let best: (typeof adj)[number] | null = null;
    let bestAbs = Infinity;
    for (const d of downs) {
      if (usedDown.has(d.idx)) continue;
      if (d.t < note.tUs - good) continue;
      if (d.t > note.tUs + good) break;
      const abs = Math.abs(d.t - note.tUs);
      if (abs < bestAbs || (abs === bestAbs && best !== null && d.t < best.t)) { best = d; bestAbs = abs; }
    }
    const headPart: 'tap' | 'head' = note.def.kind === 'hold' ? 'head' : 'tap';
    totalJudgements += note.def.kind === 'hold' ? 2 : 1;
    let headHit = false;
    let headDownT = 0;
    if (best !== null) {
      if (horizonUs >= note.tUs + good) {
        usedDown.add(best.idx);
        headHit = true;
        headDownT = best.t;
        raw.push({
          noteId: note.def.id, part: headPart, grade: gradeFor(rules, bestAbs),
          deltaUs: best.t - note.tUs, judgeTimeUs: best.t,
        });
      } else {
        // Window not closed yet: reserve the down so later notes
        // cannot steal it provisionally, but emit nothing.
        usedDown.add(best.idx);
        headHit = true;
        headDownT = best.t;
      }
    } else if (horizonUs >= note.tUs + good) {
      raw.push({ noteId: note.def.id, part: headPart, grade: 'miss', deltaUs: null, judgeTimeUs: note.tUs + good });
    }

    if (note.def.kind === 'hold') {
      const endT = note.endUs;
      if (!headHit) {
        if (horizonUs >= note.tUs + good && horizonUs >= endT + good) {
          raw.push({ noteId: note.def.id, part: 'tail', grade: 'miss', deltaUs: null, judgeTimeUs: endT + good });
        }
      } else {
        const ups = upsByLane.get(lane) ?? [];
        const up = ups.find((u) => !usedUp.has(u.idx) && u.t > headDownT);
        if (up !== undefined && up.t <= horizonUs) {
          if (up.t < endT - good) {
            usedUp.add(up.idx);
            raw.push({ noteId: note.def.id, part: 'tail', grade: 'miss', deltaUs: null, judgeTimeUs: up.t });
          } else if (up.t <= endT + good) {
            usedUp.add(up.idx);
            raw.push({
              noteId: note.def.id, part: 'tail', grade: gradeFor(rules, Math.abs(up.t - endT)),
              deltaUs: up.t - endT, judgeTimeUs: up.t,
            });
          } else if (horizonUs >= endT + good) {
            usedUp.add(up.idx);
            raw.push({ noteId: note.def.id, part: 'tail', grade: 'perfect', deltaUs: 0, judgeTimeUs: endT });
          }
        } else if (horizonUs >= endT + good) {
          raw.push({ noteId: note.def.id, part: 'tail', grade: 'perfect', deltaUs: 0, judgeTimeUs: endT });
        }
      }
    }
  }

  raw.sort((a, b) =>
    a.judgeTimeUs - b.judgeTimeUs
    || (a.noteId < b.noteId ? -1 : a.noteId > b.noteId ? 1 : 0)
    || (a.part === b.part ? 0 : a.part === 'head' ? -1 : 1));

  const judgements: RhythmJudgement[] = [];
  let score = 0, combo = 0, maxCombo = 0, health = rules.health.start;
  const counts: RhythmCounts = { perfect: 0, great: 0, good: 0, miss: 0 };
  let status: JudgeOutcome['status'] = 'playing';
  for (const r of raw) {
    counts[r.grade] += 1;
    if (r.grade === 'miss') {
      combo = 0;
      health -= rules.health.missPenalty;
    } else {
      combo += 1;
      maxCombo = Math.max(maxCombo, combo);
      score += rules.scores[r.grade];
      const gain = r.grade === 'perfect' ? rules.health.perfectGain : r.grade === 'great' ? rules.health.greatGain : rules.health.goodGain;
      health = Math.min(rules.health.max, health + gain);
    }
    judgements.push({ ...r, comboAfter: combo, scoreAfter: score, healthAfter: health });
    if (health <= 0) { status = 'failed'; break; }
  }
  if (status !== 'failed' && judgements.length === totalJudgements && horizonUs >= chartEndUs(chart) + good) {
    status = 'cleared';
  }
  const strayInputs = adj.filter((a) => a.kind === 'down' && !usedDown.has(a.idx) && a.t + good <= horizonUs).length;
  return { judgements, score, combo, maxCombo, health, counts, status, strayInputs, totalJudgements };
}

export function inputLogHash(inputs: RhythmInput[]): string {
  return sha256Hex(JSON.stringify(inputs.map((i) => [i.tUs, i.lane, i.kind])));
}

export function judgementHash(judgements: RhythmJudgement[]): string {
  return sha256Hex(JSON.stringify(judgements.map((j) => [j.noteId, j.part, j.grade, j.deltaUs, j.judgeTimeUs, j.comboAfter, j.scoreAfter, j.healthAfter])));
}

export function gradeOf(accuracyPermille: number, cleared: boolean): RhythmSettlement['grade'] {
  if (!cleared) return 'F';
  if (accuracyPermille >= 950) return 'S';
  if (accuracyPermille >= 900) return 'A';
  if (accuracyPermille >= 800) return 'B';
  if (accuracyPermille >= 700) return 'C';
  return 'D';
}

function buildSettlement(play: RhythmPlayState, outcome: JudgeOutcome): RhythmSettlement {
  const total = outcome.totalJudgements;
  const weighted = outcome.counts.perfect * 1000 + outcome.counts.great * 700 + outcome.counts.good * 400;
  const accuracyPermille = total === 0 ? 1000 : Math.floor(weighted / total);
  const cleared = outcome.status === 'cleared';
  const ih = inputLogHash(play.inputs);
  return {
    settlementId: sha256Hex(`${play.chartId}|${play.playSeq}|${ih}`),
    chartId: play.chartId,
    playSeq: play.playSeq,
    cleared,
    score: outcome.score,
    maxCombo: outcome.maxCombo,
    counts: { ...outcome.counts },
    accuracyPermille,
    grade: gradeOf(accuracyPermille, cleared),
    inputHash: ih,
    judgementHash: judgementHash(outcome.judgements),
  };
}

// ---- world operations (pure; mutate a cloned world) ----

export function setRhythmDatabase(world: RhythmWorldState, database: RhythmDatabase, enabled: boolean): RhythmResult<void> {
  const errors = validateRhythmDatabase(database);
  if (errors.length > 0) return fail(RHY_ERR.DATABASE_INVALID, errors.join('; '));
  if (world.play && world.play.status === 'playing') {
    return fail(RHY_ERR.PLAY_ACTIVE, 'cannot replace the rhythm database during an active play');
  }
  world.database = structuredClone(database);
  world.enabled = enabled;
  world.play = null;
  return ok(undefined);
}

export function upsertRhythmChart(world: RhythmWorldState, chart: RhythmChart): RhythmResult<void> {
  if (!world.database) return fail(RHY_ERR.NOT_INITIALIZED, 'rhythm database is not set; run rhythm.setDatabase first');
  const errors = validateRhythmChart(chart);
  if (errors.length > 0) return fail(RHY_ERR.CHART_INVALID, errors.join('; '));
  if (world.play && world.play.status === 'playing' && world.play.chartId === chart.id) {
    return fail(RHY_ERR.PLAY_ACTIVE, `cannot edit chart '${chart.id}' during an active play`);
  }
  const idx = world.database.charts.findIndex((c) => c.id === chart.id);
  if (idx >= 0) world.database.charts[idx] = structuredClone(chart);
  else {
    if (world.database.charts.length >= MAX_RHYTHM_CHARTS) return fail(RHY_ERR.DATABASE_INVALID, 'too many charts');
    world.database.charts.push(structuredClone(chart));
  }
  return ok(undefined);
}

export function deleteRhythmChart(world: RhythmWorldState, chartId: string): RhythmResult<void> {
  if (!world.database) return fail(RHY_ERR.NOT_INITIALIZED, 'rhythm database is not set; run rhythm.setDatabase first');
  const idx = world.database.charts.findIndex((c) => c.id === chartId);
  if (idx < 0) return fail(RHY_ERR.CHART_NOT_FOUND, `chart '${chartId}' not found`);
  if (world.play && world.play.status === 'playing' && world.play.chartId === chartId) {
    return fail(RHY_ERR.PLAY_ACTIVE, `cannot delete chart '${chartId}' during an active play`);
  }
  world.database.charts.splice(idx, 1);
  return ok(undefined);
}

export function startRhythmPlay(world: RhythmWorldState, chartId: string, calibrationUs: number): RhythmResult<RhythmPlayState> {
  if (!world.database) return fail(RHY_ERR.NOT_INITIALIZED, 'rhythm database is not set; run rhythm.setDatabase first');
  if (!Number.isInteger(calibrationUs) || Math.abs(calibrationUs) > MAX_CALIBRATION_US) {
    return fail(RHY_ERR.CALIBRATION_INVALID, `calibrationUs must be an integer within ±${MAX_CALIBRATION_US}`);
  }
  const chart = chartOf(world.database, chartId);
  if (!chart) return fail(RHY_ERR.CHART_NOT_FOUND, `chart '${chartId}' not found`);
  if (world.play && world.play.status === 'playing') {
    return fail(RHY_ERR.PLAY_ACTIVE, 'a play is already active; finish or abandon it first');
  }
  world.playSeq += 1;
  const play: RhythmPlayState = {
    playSeq: world.playSeq,
    chartId,
    calibrationUs,
    inputs: [],
    judgements: [],
    score: 0, combo: 0, maxCombo: 0,
    health: world.database.rules.health.start,
    counts: { perfect: 0, great: 0, good: 0, miss: 0 },
    status: 'playing',
    lastStep: 0,
    horizonUs: 0,
    settlement: null,
  };
  world.play = play;
  return ok(play);
}

export interface RhythmStepBatch { step: number; horizonUs: number; inputs: RhythmInput[] }

export function applyRhythmSessionStep(world: RhythmWorldState, batch: RhythmStepBatch): RhythmResult<RhythmPlayState> {
  if (!world.database) return fail(RHY_ERR.NOT_INITIALIZED, 'rhythm database is not set; run rhythm.setDatabase first');
  const play = world.play;
  if (!play) return fail(RHY_ERR.NO_PLAY, 'no play has been started; run rhythm.startPlay first');
  if (play.status !== 'playing') return fail(RHY_ERR.PLAY_FINISHED, `play already finished with status '${play.status}'`);
  if (!Number.isInteger(batch.step) || batch.step <= play.lastStep) {
    return fail(RHY_ERR.STALE_STEP, `step ${batch.step} is not after last step ${play.lastStep}`);
  }
  if (!Number.isInteger(batch.horizonUs) || batch.horizonUs < play.horizonUs) {
    return fail(RHY_ERR.INPUT_ORDER, 'horizonUs must be a non-decreasing integer');
  }
  const chart = chartOf(world.database, play.chartId);
  if (!chart) return fail(RHY_ERR.CHART_NOT_FOUND, `chart '${play.chartId}' not found`);
  if (play.inputs.length + batch.inputs.length > MAX_RHYTHM_INPUTS) {
    return fail(RHY_ERR.INPUT_INVALID, 'input log exceeds capacity');
  }
  let prevT = play.inputs.length > 0 ? play.inputs[play.inputs.length - 1]!.tUs : -1;
  for (const inp of batch.inputs) {
    if (!Number.isInteger(inp.tUs) || inp.tUs < 0 || !Number.isInteger(inp.lane) || inp.lane < 0 || inp.lane >= chart.lanes
      || (inp.kind !== 'down' && inp.kind !== 'up')) {
      return fail(RHY_ERR.INPUT_INVALID, `invalid input ${JSON.stringify(inp)}`);
    }
    if (inp.tUs < prevT) return fail(RHY_ERR.INPUT_ORDER, 'inputs must be non-decreasing in tUs');
    if (inp.tUs > batch.horizonUs) return fail(RHY_ERR.INPUT_FUTURE, `input at ${inp.tUs} is beyond horizon ${batch.horizonUs}`);
    prevT = inp.tUs;
  }
  play.inputs.push(...batch.inputs.map((i) => ({ ...i })));
  play.lastStep = batch.step;
  play.horizonUs = batch.horizonUs;
  const outcome = judgeChart(chart, world.database.rules, play.inputs, play.calibrationUs, batch.horizonUs);
  play.judgements = outcome.judgements;
  play.score = outcome.score;
  play.combo = outcome.combo;
  play.maxCombo = outcome.maxCombo;
  play.health = outcome.health;
  play.counts = outcome.counts;
  if (outcome.status !== 'playing') {
    play.status = outcome.status;
    const settlement = buildSettlement(play, outcome);
    play.settlement = settlement;
    world.settlements.push(settlement);
    if (world.settlements.length > MAX_RHYTHM_SETTLEMENTS) {
      world.settlements.splice(0, world.settlements.length - MAX_RHYTHM_SETTLEMENTS);
    }
  }
  return ok(play);
}

export function abandonRhythmPlay(world: RhythmWorldState): RhythmResult<void> {
  const play = world.play;
  if (!play) return fail(RHY_ERR.NO_PLAY, 'no play has been started; run rhythm.startPlay first');
  if (play.status !== 'playing') return fail(RHY_ERR.PLAY_FINISHED, `play already finished with status '${play.status}'`);
  play.status = 'abandoned';
  return ok(undefined);
}

// ---- deep validation (scene load, fail-closed) ----

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const obj = value as Record<string, unknown>;
  return '{' + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k])).join(',') + '}';
}

export function validateRhythmWorld(world: RhythmWorldState): string[] {
  const errors: string[] = [];
  if (typeof world.enabled !== 'boolean') errors.push(`${RHY_ERR.STATE_FORGED}: enabled must be boolean`);
  if (!Number.isInteger(world.playSeq) || world.playSeq < 0) errors.push(`${RHY_ERR.STATE_FORGED}: playSeq invalid`);
  if (!Array.isArray(world.settlements)) errors.push(`${RHY_ERR.STATE_FORGED}: settlements must be an array`);
  if (world.database === null) {
    if (world.play !== null) errors.push(`${RHY_ERR.STATE_FORGED}: play present without database`);
    return errors;
  }
  errors.push(...validateRhythmDatabase(world.database));
  if (errors.length > 0) return errors;
  const db = world.database;
  const seenSettlements = new Set<string>();
  for (const s of world.settlements ?? []) {
    if (seenSettlements.has(s.settlementId)) errors.push(`${RHY_ERR.SETTLEMENT_FORGED}: duplicate settlement '${s.settlementId}'`);
    seenSettlements.add(s.settlementId);
    if (s.settlementId !== sha256Hex(`${s.chartId}|${s.playSeq}|${s.inputHash}`)) {
      errors.push(`${RHY_ERR.SETTLEMENT_FORGED}: settlement '${s.settlementId}' id does not bind chart/playSeq/inputHash`);
    }
  }
  const play = world.play;
  if (play) {
    const chart = chartOf(db, play.chartId);
    if (!chart) {
      errors.push(`${RHY_ERR.STATE_FORGED}: play references missing chart '${play.chartId}'`);
      return errors;
    }
    if (!Number.isInteger(play.calibrationUs) || Math.abs(play.calibrationUs) > MAX_CALIBRATION_US) {
      errors.push(`${RHY_ERR.STATE_FORGED}: play calibrationUs invalid`);
    }
    let prevT = -1;
    for (const inp of play.inputs) {
      if (!Number.isInteger(inp.tUs) || inp.tUs < prevT || inp.tUs > play.horizonUs || inp.lane < 0 || inp.lane >= chart.lanes) {
        errors.push(`${RHY_ERR.STATE_FORGED}: play input log invalid at tUs=${inp.tUs}`);
        break;
      }
      prevT = inp.tUs;
    }
    const outcome = judgeChart(chart, db.rules, play.inputs, play.calibrationUs, play.horizonUs);
    const expectedStatus = play.status === 'abandoned' ? 'playing' : outcome.status;
    if (play.status !== 'abandoned' && play.status !== expectedStatus) {
      errors.push(`${RHY_ERR.STATE_FORGED}: play status '${play.status}' != recomputed '${outcome.status}'`);
    }
    if (judgementHash(play.judgements) !== judgementHash(outcome.judgements)
      || play.score !== outcome.score || play.combo !== outcome.combo || play.maxCombo !== outcome.maxCombo
      || play.health !== outcome.health
      || play.counts.perfect !== outcome.counts.perfect || play.counts.great !== outcome.counts.great
      || play.counts.good !== outcome.counts.good || play.counts.miss !== outcome.counts.miss) {
      errors.push(`${RHY_ERR.STATE_FORGED}: play judgements/score do not recompute from the input log`);
    }
    if (play.status === 'cleared' || play.status === 'failed') {
      if (!play.settlement) {
        errors.push(`${RHY_ERR.SETTLEMENT_FORGED}: finished play has no settlement`);
      } else {
        const expected = buildSettlement(play, outcome);
        if (canonicalJson(play.settlement) !== canonicalJson(expected)) {
          errors.push(`${RHY_ERR.SETTLEMENT_FORGED}: settlement does not recompute from the input log`);
        }
        if (!world.settlements.some((s) => s.settlementId === play.settlement!.settlementId)) {
          errors.push(`${RHY_ERR.SETTLEMENT_FORGED}: settlement missing from world settlements`);
        }
      }
    } else if (play.settlement !== null) {
      errors.push(`${RHY_ERR.SETTLEMENT_FORGED}: unfinished play carries a settlement`);
    }
  }
  return errors;
}

export function rhythmPlayHash(play: RhythmPlayState): string {
  // Canonical (sorted-key) serialization: the hash must survive
  // JSON round-trips (scene serialize/deserialize, save slices)
  // where nested key order is not preserved.
  return sha256Hex(canonicalJson({
    chartId: play.chartId, playSeq: play.playSeq, calibrationUs: play.calibrationUs,
    inputs: play.inputs, judgements: play.judgements, score: play.score,
    combo: play.combo, maxCombo: play.maxCombo, health: play.health,
    counts: play.counts, status: play.status, horizonUs: play.horizonUs,
    settlement: play.settlement,
  }));
}
