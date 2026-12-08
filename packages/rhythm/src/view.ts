// G10 rhythm HUD view model (2.3.0 U3): derived from the
// authoritative play state + chart. The player HUD renders
// exclusively from this structure.
//
// Isolation contract (tested): the view carries no
// authoritative internals beyond public results — no input
// log, no judgement hash chain, no settlement id/hash
// bindings. It is a read-only derivation; inputs are never
// mutated.
import {
  timedNotes,
  type RhythmChart, type RhythmGrade, type RhythmJudgement, type RhythmPlayState,
} from '@aether/engine-core';

export interface RhythmViewNote {
  noteId: string;
  lane: number;
  kind: 'tap' | 'hold';
  /** 0 at the judgement line, 1 at spawn distance. */
  progress: number;
  holdProgress: number | null;
  judged: RhythmGrade | null;
}

export interface RhythmHudView {
  chartId: string;
  title: string;
  lanes: number;
  timeUs: number;
  status: RhythmPlayState['status'] | 'idle';
  score: number;
  combo: number;
  maxCombo: number;
  health: number;
  healthMax: number;
  counts: { perfect: number; great: number; good: number; miss: number };
  lastJudgement: { grade: RhythmGrade; deltaUs: number | null; judgeTimeUs: number } | null;
  laneHeld: boolean[];
  notes: RhythmViewNote[];
  progressPermille: number;
  settlement: { cleared: boolean; grade: string; accuracyPermille: number; score: number; maxCombo: number } | null;
}

export const RHYTHM_APPROACH_US = 1600000;

export function buildRhythmView(
  chart: RhythmChart,
  play: RhythmPlayState | null,
  timeUs: number,
  healthMax: number,
  approachUs: number = RHYTHM_APPROACH_US,
): RhythmHudView {
  const judgedByNote = new Map<string, RhythmJudgement[]>();
  if (play) {
    for (const j of play.judgements) {
      const list = judgedByNote.get(j.noteId) ?? [];
      list.push(j);
      judgedByNote.set(j.noteId, list);
    }
  }
  const laneHeld = new Array<boolean>(chart.lanes).fill(false);
  if (play) {
    for (const inp of play.inputs) {
      if (inp.tUs > timeUs) break;
      laneHeld[inp.lane] = inp.kind === 'down';
    }
  }
  const notes: RhythmViewNote[] = [];
  for (const note of timedNotes(chart)) {
    const judged = judgedByNote.get(note.def.id);
    const headJudged = judged?.find((j) => j.part !== 'tail');
    if (note.tUs - timeUs > approachUs) continue;
    if (note.endUs < timeUs - 200000 && headJudged) continue;
    if (note.tUs < timeUs - 200000 && note.def.kind === 'tap' && headJudged) continue;
    notes.push({
      noteId: note.def.id,
      lane: note.def.lane,
      kind: note.def.kind,
      progress: Math.max(0, Math.min(1, (note.tUs - timeUs) / approachUs)),
      holdProgress: note.def.kind === 'hold'
        ? Math.max(0, Math.min(1, (note.endUs - timeUs) / approachUs))
        : null,
      judged: headJudged?.grade ?? null,
    });
  }
  const last = play && play.judgements.length > 0 ? play.judgements[play.judgements.length - 1]! : null;
  const endUs = Math.max(1, ...timedNotes(chart).map((n) => n.endUs));
  return {
    chartId: chart.id,
    title: chart.title,
    lanes: chart.lanes,
    timeUs,
    status: play?.status ?? 'idle',
    score: play?.score ?? 0,
    combo: play?.combo ?? 0,
    maxCombo: play?.maxCombo ?? 0,
    health: Math.max(0, play?.health ?? healthMax),
    healthMax,
    counts: play ? { ...play.counts } : { perfect: 0, great: 0, good: 0, miss: 0 },
    lastJudgement: last ? { grade: last.grade, deltaUs: last.deltaUs, judgeTimeUs: last.judgeTimeUs } : null,
    laneHeld,
    notes,
    progressPermille: Math.max(0, Math.min(1000, Math.floor((timeUs / endUs) * 1000))),
    settlement: play?.settlement
      ? {
        cleared: play.settlement.cleared, grade: play.settlement.grade,
        accuracyPermille: play.settlement.accuracyPermille,
        score: play.settlement.score, maxCombo: play.settlement.maxCombo,
      }
      : null,
  };
}
