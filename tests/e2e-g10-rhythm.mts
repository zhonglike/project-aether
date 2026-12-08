// G10 rhythm E2E (2.3.0 U4): bridge #29 special tests
// RHY-01..16 — judgement-window boundaries at +-1us, early/late
// direction, hold head/tail three-part judgement, dense streams
// + BPM-change segments, stop-segment clock shift, input-log
// replay verbatim (incremental == one-shot == replay),
// settlement exactly-once + forged settlement/judgement
// rejection, chart forgery deep-validation zero-change,
// calibration offset equivalence, dual-sample bot clears,
// health-fail truncation, M18/M28 exact restore, SIGKILL WAL
// recovery, save-slice tamper refusals, HUD view isolation,
// and the judgement perf baseline (pollution marked, M26).
// Cross-runtime (browser judgement hash == Node) is RHY-17 in
// tests/e2e-g10-browser.mts (U5); maturity registration RHY-18
// lands with the U6 manifest/guide.
//
//   TMPDIR=$PWD/.tmp ./node_modules/.bin/tsx tests/e2e-g10-rhythm.mts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence,
  serializeScene, deserializeScene, stateHash, canonicalStringify, sha256Hex,
  judgeChart, beatToUs, chartEndUs, judgementHash, rhythmPlayHash,
  rhythmWorldOfScene, validateRhythmWorld, RHY_ERR,
  type CommandEnvelope, type RhythmChart, type RhythmDatabase,
  type RhythmInput, type RhythmRules, type SceneData,
} from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';
import { BackupStore } from '../packages/versioning/src/index.js';
import { RhythmSession, runRhythmBot } from '../packages/runtime/src/index.js';
import {
  rhythmSampleDatabase, emberBeatChart, frostWaltzChart, botInputs,
  buildRhythmView, encodeRhythmSaveSlice, decodeRhythmSaveSlice,
  RHYTHM_SAVE_ERR, musicPcmHash,
} from '../packages/rhythm/src/index.js';

const evidence: Record<string, Record<string, unknown>> = {};
const notes: string[] = [];
let failures = 0;
function assert(cond: boolean, label: string): void {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.error(`  ✗ FAIL: ${label}`); }
}
async function section(id: string, title: string, fn: () => Promise<void>): Promise<void> {
  console.log(`\n== ${id}: ${title} ==`);
  const before = failures;
  try {
    await fn();
  } catch (err) {
    failures++;
    console.error(`  ✗ FAIL: ${id} threw: ${(err as Error).message}`);
    evidence[id] = { ...(evidence[id] ?? {}), error: (err as Error).message };
  }
  evidence[id] = { ...(evidence[id] ?? {}), pass: failures === before };
}

// ---- shared helpers -------------------------------------------------------------

let seq = 0;
function cmd(ex: CommandExecutor, type: string, params: Record<string, unknown>, actor = 'player'): CommandEnvelope {
  return { commandId: `g10-${++seq}`, actor, baseRevision: ex.currentRevision, type, params };
}
function makeMemoryExecutor(sceneId = 'g10-m0'): CommandExecutor {
  const scene = emptyScene(sceneId, 'G10 M0');
  return new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene),
    initialGrants: { player: ['scene.edit', 'scene.admin', 'scene.force-undo'] },
  });
}
async function mustCommit(ex: CommandExecutor, type: string, params: Record<string, unknown>, label: string): Promise<void> {
  const r = await ex.submit(cmd(ex, type, params));
  assert(r.status === 'committed', `${label} committed (${r.status === 'rejected' ? r.message : r.status})`);
}
async function mustReject(
  ex: CommandExecutor, type: string, params: Record<string, unknown>, code: string, label: string,
): Promise<string> {
  const hashBefore = ex.getStateHash();
  const r = await ex.submit(cmd(ex, type, params));
  assert(r.status === 'rejected' && r.message.includes(code), `${label} rejected ${code} (${r.status === 'rejected' ? r.message : r.status})`);
  assert(ex.getStateHash() === hashBefore, `${label}: scene hash unchanged (zero state change)`);
  return r.status === 'rejected' ? r.message : r.status;
}
async function rhythmSceneViaM0(sceneId = 'g10-scene'): Promise<SceneData> {
  const ex = makeMemoryExecutor(sceneId);
  await mustCommit(ex, 'rhythm.setDatabase', { database: rhythmSampleDatabase() }, 'seed rhythm.setDatabase');
  return ex.getState();
}

const RULES: RhythmRules = rhythmSampleDatabase().rules; // perfect 50ms / great 100ms / good 150ms

/** 120 BPM chart (1 beat = 500000us), 4 lanes, notes given as [id, lane, beatMilli, kind?, endBeatMilli?]. */
function testChart(
  id: string,
  notes: Array<[string, number, number, ('tap' | 'hold')?, number?]>,
  extra: Partial<RhythmChart> = {},
): RhythmChart {
  return {
    id, title: `E2E ${id}`, lanes: 4,
    timing: [{ beatMilli: 0, bpmMilli: 120000 }],
    stops: [],
    notes: notes.map(([nid, lane, beatMilli, kind, endBeatMilli]) => ({
      id: nid, lane, beatMilli, kind: kind ?? 'tap',
      ...(kind === 'hold' ? { endBeatMilli: endBeatMilli! } : {}),
    })),
    lengthBeatMilli: 128000,
    difficulty: 'E2E', musicKind: 'procedural-synth', musicSeed: 42,
    ...extra,
  };
}
function down(tUs: number, lane: number): RhythmInput { return { tUs, lane, kind: 'down' }; }
function up(tUs: number, lane: number): RhythmInput { return { tUs, lane, kind: 'up' }; }
function judgeAll(chart: RhythmChart, inputs: RhythmInput[], calibrationUs = 0) {
  return judgeChart(chart, RULES, inputs, calibrationUs, chartEndUs(chart) + RULES.goodUs + 1);
}

// ---- RHY-01: window boundaries ---------------------------------------------------

await section('RHY-01', '判定窗边界：±1us 处 Perfect/Great/Good/Miss 正确（早晚两侧）', async () => {
  const cases: Array<[number, string]> = [
    [-150001, 'miss'], [-150000, 'good'], [-100001, 'good'], [-100000, 'great'],
    [-50001, 'great'], [-50000, 'perfect'], [0, 'perfect'], [50000, 'perfect'],
    [50001, 'great'], [100000, 'great'], [100001, 'good'], [150000, 'good'], [150001, 'miss'],
  ];
  const notes: Array<[string, number, number]> = cases.map((_, i) => [`b${i}`, i % 4, 4000 + i * 4000]);
  const chart = testChart('bounds', notes);
  const inputs = cases.map(([delta], i) => down(beatToUs(chart, 4000 + i * 4000) + delta, i % 4));
  const out = judgeAll(chart, inputs);
  assert(out.judgements.length === cases.length, `RHY-01: ${cases.length} judgements emitted (got ${out.judgements.length})`);
  const byNote = new Map(out.judgements.map((j) => [j.noteId, j]));
  const results: Record<string, string> = {};
  for (const [i, [delta, grade]] of cases.entries()) {
    const j = byNote.get(`b${i}`);
    results[String(delta)] = j?.grade ?? 'none';
    assert(j?.grade === grade, `RHY-01: delta ${delta}us -> ${grade} (got ${j?.grade})`);
    if (grade !== 'miss') {
      assert(j?.deltaUs === delta, `RHY-01: delta ${delta}us recorded verbatim (got ${j?.deltaUs})`);
    } else {
      assert(j?.deltaUs === null, `RHY-01: miss at ${delta}us carries null delta`);
    }
  }
  // Nearest-match tie-break: two downs equidistant -> earlier wins.
  const tie = testChart('tie', [['t0', 0, 8000]]);
  const tieOut = judgeAll(tie, [down(beatToUs(tie, 8000) + 30000, 0), down(beatToUs(tie, 8000) - 30000, 0)]);
  assert(tieOut.judgements[0]?.deltaUs === -30000, `RHY-01: equidistant tie picks the earlier down (got ${tieOut.judgements[0]?.deltaUs})`);
  evidence['RHY-01'] = { windowsUs: { perfect: RULES.perfectUs, great: RULES.greatUs, good: RULES.goodUs }, results, tieDeltaUs: tieOut.judgements[0]?.deltaUs };
});

// ---- RHY-02: early/late direction + combo/score/health sequencing -----------------

await section('RHY-02', '早晚方向与连击/分数/血量序列', async () => {
  const chart = testChart('dir', [['d0', 0, 4000], ['d1', 1, 8000], ['d2', 2, 12000], ['d3', 3, 16000], ['d4', 0, 20000]]);
  const t = (b: number) => beatToUs(chart, b);
  const out = judgeAll(chart, [
    down(t(4000) - 20000, 0),   // early perfect
    down(t(8000) + 20000, 1),   // late perfect
    down(t(12000) - 75000, 2),  // early great
    // d3 missed entirely
    down(t(20000) + 120000, 0), // late good
  ]);
  const js = out.judgements;
  assert(js[0]?.deltaUs === -20000 && js[0]?.grade === 'perfect', 'RHY-02: early hit carries negative delta');
  assert(js[1]?.deltaUs === 20000 && js[1]?.grade === 'perfect', 'RHY-02: late hit carries positive delta');
  assert(js[2]?.deltaUs === -75000 && js[2]?.grade === 'great', 'RHY-02: early great direction');
  assert(js[3]?.grade === 'miss' && js[3]?.comboAfter === 0, 'RHY-02: miss resets combo to 0');
  assert(js[4]?.deltaUs === 120000 && js[4]?.grade === 'good' && js[4]?.comboAfter === 1, 'RHY-02: combo restarts after miss');
  assert(out.maxCombo === 3, `RHY-02: maxCombo 3 (got ${out.maxCombo})`);
  assert(out.score === 300 + 300 + 200 + 100, `RHY-02: score = 900 (got ${out.score})`);
  assert(out.health === 100 - RULES.health.missPenalty, `RHY-02: health 100 - missPenalty (gains capped at max) (got ${out.health})`);
  assert(out.status === 'cleared', `RHY-02: chart clears with one miss (got ${out.status})`);
  evidence['RHY-02'] = { score: out.score, maxCombo: out.maxCombo, health: out.health, deltas: js.map((j) => j.deltaUs) };
});

// ---- RHY-03: hold three-part judgement ----------------------------------------------

await section('RHY-03', '长按三段判定：头/保持/尾（提前松开、窗内松开、按满）', async () => {
  const chart = testChart('holds', [
    ['h-full', 0, 4000, 'hold', 8000],
    ['h-early', 1, 12000, 'hold', 16000],
    ['h-window', 2, 20000, 'hold', 24000],
    ['h-nohead', 3, 28000, 'hold', 32000],
    ['h-latehead', 0, 36000, 'hold', 40000],
  ]);
  const t = (b: number) => beatToUs(chart, b);
  const out = judgeAll(chart, [
    down(t(4000), 0), up(t(8000) + 200000, 0),          // held through -> tail perfect
    down(t(12000), 1), up(t(14000), 1),                  // released mid-hold -> tail miss at release
    down(t(20000), 2), up(t(24000) - 75000, 2),          // released inside window -> great, delta -75000
    // h-nohead: no input at all -> head miss + tail miss
    down(t(36000) + 80000, 0), up(t(40000), 0),          // head great (+80ms), tail perfect
  ]);
  const byKey = new Map(out.judgements.map((j) => [`${j.noteId}:${j.part}`, j]));
  assert(byKey.get('h-full:head')?.grade === 'perfect', 'RHY-03: full hold head perfect');
  assert(byKey.get('h-full:tail')?.grade === 'perfect' && byKey.get('h-full:tail')?.deltaUs === 0, 'RHY-03: held-through tail perfect delta 0');
  assert(byKey.get('h-early:tail')?.grade === 'miss' && byKey.get('h-early:tail')?.judgeTimeUs === t(14000), 'RHY-03: early release tail miss judged at release time');
  assert(byKey.get('h-window:tail')?.grade === 'great' && byKey.get('h-window:tail')?.deltaUs === -75000, 'RHY-03: in-window release tail great with signed delta');
  assert(byKey.get('h-nohead:head')?.grade === 'miss' && byKey.get('h-nohead:tail')?.grade === 'miss', 'RHY-03: no head input -> head+tail both miss');
  assert(byKey.get('h-latehead:head')?.grade === 'great' && byKey.get('h-latehead:tail')?.grade === 'perfect', 'RHY-03: late head still allows tail judgement');
  assert(out.totalJudgements === 10, `RHY-03: 5 holds = 10 judgements (got ${out.totalJudgements})`);
  evidence['RHY-03'] = {
    full: byKey.get('h-full:tail')?.grade, early: byKey.get('h-early:tail')?.grade,
    window: byKey.get('h-window:tail')?.grade, nohead: [byKey.get('h-nohead:head')?.grade, byKey.get('h-nohead:tail')?.grade],
  };
});

// ---- RHY-04: streams + BPM change -----------------------------------------------------

await section('RHY-04', '连打流与速度变化段（BPM 提升后按新拍速判定）', async () => {
  // Dense 16th-note stream at 120 BPM (125ms apart), alternating lanes.
  const streamNotes: Array<[string, number, number]> = [];
  for (let i = 0; i < 32; i++) streamNotes.push([`s${i}`, i % 4, 4000 + i * 250]);
  const stream = testChart('stream', streamNotes);
  const streamInputs = streamNotes.map(([, lane, b]) => down(beatToUs(stream, b) + 10000, lane));
  const sOut = judgeAll(stream, streamInputs);
  assert(sOut.counts.perfect === 32 && sOut.maxCombo === 32, `RHY-04: 32-note stream all perfect, combo 32 (got ${JSON.stringify(sOut.counts)} maxCombo ${sOut.maxCombo})`);
  // Same-lane rapid repeats 125ms apart: each down matches its own note, none stolen.
  const sameLane = testChart('samelane', [['a0', 0, 4000], ['a1', 0, 4250], ['a2', 0, 4500], ['a3', 0, 4750]]);
  const slOut = judgeAll(sameLane, [0, 1, 2, 3].map((i) => down(beatToUs(sameLane, 4000 + i * 250) + 60000, 0)));
  assert(slOut.judgements.every((j) => j.deltaUs === 60000), 'RHY-04: same-lane stream keeps per-note matching (all delta +60000)');
  // BPM change: 120 -> 240 at beat 16. Note at beat 20 must sit at 16*500000 + 4*250000.
  const bpmChart = testChart('bpm', [['p0', 0, 20000], ['p1', 1, 24000]], {
    timing: [{ beatMilli: 0, bpmMilli: 120000 }, { beatMilli: 16000, bpmMilli: 240000 }],
  });
  assert(beatToUs(bpmChart, 16000) === 8000000, `RHY-04: beat 16 at 8.0s (got ${beatToUs(bpmChart, 16000)})`);
  assert(beatToUs(bpmChart, 20000) === 9000000, `RHY-04: beat 20 at 9.0s under 240 BPM (got ${beatToUs(bpmChart, 20000)})`);
  const bpmOut = judgeAll(bpmChart, [down(9000000, 0), down(10000000, 1)]);
  assert(bpmOut.counts.perfect === 2, 'RHY-04: post-lift notes judged perfect at new-tempo times');
  const wrongTempo = judgeAll(bpmChart, [down(10000000, 0), down(12000000, 1)]);
  assert(wrongTempo.counts.miss === 2, 'RHY-04: old-tempo times miss after the lift (tempo really applied)');
  // Ember Beat sample carries a 140->152 lift; verify its mapping moves.
  const ember = emberBeatChart();
  const lift = ember.timing[1]!;
  const beforeLift = beatToUs(ember, lift.beatMilli - 1000);
  const atLift = beatToUs(ember, lift.beatMilli);
  const afterLift = beatToUs(ember, lift.beatMilli + 1000);
  assert(afterLift - atLift < atLift - beforeLift, 'RHY-04: Ember Beat lift shortens the beat interval after the lift point');
  evidence['RHY-04'] = { streamPerfect: sOut.counts.perfect, bpmBeat20Us: beatToUs(bpmChart, 20000), emberLiftBeatMilli: lift.beatMilli };
});

// ---- RHY-05: stop segment ---------------------------------------------------------------

await section('RHY-05', '停顿段时钟：停顿后音符整体后移停顿长', async () => {
  const chart = testChart('stop', [['q0', 0, 4000], ['q1', 1, 16000], ['q2', 2, 20000]], {
    stops: [{ beatMilli: 8000, durationUs: 1500000 }],
  });
  assert(beatToUs(chart, 8000) === 4000000, 'RHY-05: note exactly at stop beat is not shifted');
  assert(beatToUs(chart, 16000) === 8000000 + 1500000, `RHY-05: beat 16 shifted by 1.5s stop (got ${beatToUs(chart, 16000)})`);
  const shifted = judgeAll(chart, [down(2000000, 0), down(9500000, 1), down(11500000, 2)]);
  assert(shifted.counts.perfect === 3, 'RHY-05: shifted times judge perfect');
  const unshifted = judgeAll(chart, [down(2000000, 0), down(8000000, 1), down(10000000, 2)]);
  assert(unshifted.counts.miss === 2 && unshifted.counts.perfect === 1, 'RHY-05: unshifted times miss after the stop');
  const frost = frostWaltzChart();
  const stop = frost.stops[0]!;
  const postStop = frost.notes.find((n) => n.beatMilli > stop.beatMilli)!;
  const noStop = { ...frost, stops: [] };
  assert(beatToUs(frost, postStop.beatMilli) - beatToUs(noStop, postStop.beatMilli) === stop.durationUs,
    'RHY-05: Frost Waltz post-stop note shifted by exactly the stop duration');
  evidence['RHY-05'] = { stopBeatMilli: stop.beatMilli, stopDurationUs: stop.durationUs, shiftedPerfect: shifted.counts.perfect };
});

// ---- RHY-06: replay verbatim --------------------------------------------------------------

await section('RHY-06', '回放逐字一致：增量步进 == 一次性判定 == 输入日志回放', async () => {
  const scene = await rhythmSceneViaM0();
  const chart = frostWaltzChart();
  const inputs = botInputs(chart, { seed: 21, jitterUs: 45000 });
  const live = new RhythmSession(scene);
  const result = await runRhythmBot(live, chart.id, inputs, 12000);
  assert(result.cleared, 'RHY-06: live bot run clears Frost Waltz');
  const livePlay = live.play()!;
  const liveHash = rhythmPlayHash(livePlay);
  // One-shot pure judgement over the same log.
  const oneShot = judgeAll(chart, livePlay.inputs, 12000);
  assert(judgementHash(oneShot.judgements) === livePlay.settlement!.judgementHash,
    'RHY-06: one-shot judgement hash == live incremental judgement hash');
  assert(JSON.stringify(oneShot.judgements) === JSON.stringify(livePlay.judgements),
    'RHY-06: judgement sequence verbatim identical (incremental == one-shot)');
  // Replay from the recorded input log on a fresh session.
  const replayHash = await RhythmSession.replay(scene, chart.id, 12000, livePlay.inputs);
  assert(replayHash === liveHash, 'RHY-06: replay playHash == live playHash');
  // Horizon monotonicity: judgements at an intermediate horizon are a prefix-stable subset.
  const mid = judgeChart(chart, RULES, livePlay.inputs, 12000, 8000000);
  const fullByKey = new Map(livePlay.judgements.map((j) => [`${j.noteId}:${j.part}`, j]));
  assert(mid.judgements.every((j) => {
    const f = fullByKey.get(`${j.noteId}:${j.part}`);
    return f !== undefined && f.grade === j.grade && f.deltaUs === j.deltaUs;
  }), 'RHY-06: intermediate-horizon judgements agree with final (no retroactive change)');
  evidence['RHY-06'] = { liveHash, replayHash, judgementHash: livePlay.settlement!.judgementHash, judgements: livePlay.judgements.length };
});

// ---- RHY-07: settlement exactly-once + forgery rejection -------------------------------------

await section('RHY-07', '结算恰好一次；伪造结算/判定在加载与命令路径被拒', async () => {
  const ex = makeMemoryExecutor();
  await mustCommit(ex, 'rhythm.setDatabase', { database: rhythmSampleDatabase() }, 'RHY-07 setDatabase');
  const chart = emberBeatChart();
  await mustCommit(ex, 'rhythm.startPlay', { chartId: chart.id, calibrationUs: 0 }, 'RHY-07 startPlay');
  const inputs = botInputs(chart, { seed: 3, jitterUs: 15000 });
  const endUs = chartEndUs(chart) + RULES.goodUs + 5000;
  await mustCommit(ex, 'rhythm.sessionStep', { step: 1, horizonUs: endUs, inputs }, 'RHY-07 finishing step');
  const world = rhythmWorldOfScene(ex.getState())!;
  assert(world.play?.status === 'cleared', `RHY-07: play cleared (got ${world.play?.status})`);
  assert(world.settlements.length === 1, `RHY-07: exactly one settlement recorded (got ${world.settlements.length})`);
  const settlementId = world.settlements[0]!.settlementId;
  // A further step on a finished play is rejected; settlement count stays 1.
  await mustReject(ex, 'rhythm.sessionStep', { step: 2, horizonUs: endUs + 5000, inputs: [] }, RHY_ERR.PLAY_FINISHED, 'RHY-07 step-after-finish');
  assert(rhythmWorldOfScene(ex.getState())!.settlements.length === 1, 'RHY-07: settlement still exactly one after rejected step');
  // Scene round-trip: serialize -> deserialize keeps the settlement (recompute agrees).
  const roundTripped = deserializeScene(serializeScene(ex.getState()), builtinRegistry());
  assert(stateHash(roundTripped) === ex.getStateHash(), 'RHY-07: scene round-trip hash identical');
  // Forged settlement score in serialized scene -> load refuses.
  const forgedScene = structuredClone(ex.getState());
  const fw = rhythmWorldOfScene(forgedScene)!;
  fw.settlements[0]!.score += 9999;
  fw.play!.settlement!.score += 9999;
  let forgedRefused = false;
  try {
    deserializeScene(serializeScene(forgedScene), builtinRegistry());
  } catch (err) {
    forgedRefused = (err as Error).message.includes(RHY_ERR.SETTLEMENT_FORGED) || (err as Error).message.includes(RHY_ERR.STATE_FORGED);
  }
  assert(forgedRefused, 'RHY-07: forged settlement score refused at scene load (recompute mismatch)');
  // Forged judgement grade -> load refuses.
  const forged2 = structuredClone(ex.getState());
  rhythmWorldOfScene(forged2)!.play!.judgements[0]!.grade = 'miss';
  let forged2Refused = false;
  try {
    deserializeScene(serializeScene(forged2), builtinRegistry());
  } catch (err) {
    forged2Refused = (err as Error).message.includes(RHY_ERR.STATE_FORGED) || (err as Error).message.includes(RHY_ERR.SETTLEMENT_FORGED);
  }
  assert(forged2Refused, 'RHY-07: forged judgement grade refused at scene load');
  // validateRhythmWorld names the forgery directly.
  const issues = validateRhythmWorld(rhythmWorldOfScene(forged2)!);
  assert(issues.length > 0, `RHY-07: validateRhythmWorld reports forgery (${issues[0] ?? 'none'})`);
  evidence['RHY-07'] = { settlementId, settlements: world.settlements.length, forgedRefused, forged2Refused };
});

// ---- RHY-08: chart forgery zero-change ----------------------------------------------------------

await section('RHY-08', '谱面伪造深校验拒绝且零变化（重叠/坏时序/越界/重复 id）', async () => {
  const ex = makeMemoryExecutor();
  await mustCommit(ex, 'rhythm.setDatabase', { database: rhythmSampleDatabase() }, 'RHY-08 setDatabase');
  const base = emberBeatChart();
  const overlap = structuredClone(base);
  overlap.id = 'forged-overlap';
  overlap.notes.push({ id: 'fx-overlap', lane: overlap.notes[0]!.lane, beatMilli: overlap.notes[0]!.beatMilli, kind: 'tap' });
  await mustReject(ex, 'rhythm.upsertChart', { chart: overlap }, RHY_ERR.CHART_INVALID, 'RHY-08 same-lane overlap');
  const badTiming = structuredClone(base);
  badTiming.id = 'forged-timing';
  badTiming.timing = [{ beatMilli: 1000, bpmMilli: 140000 }];
  await mustReject(ex, 'rhythm.upsertChart', { chart: badTiming }, RHY_ERR.CHART_INVALID, 'RHY-08 timing not starting at beat 0');
  const badHold = structuredClone(base);
  badHold.id = 'forged-hold';
  badHold.notes = [{ id: 'fh', lane: 0, beatMilli: 4000, kind: 'hold', endBeatMilli: 4000 }];
  await mustReject(ex, 'rhythm.upsertChart', { chart: badHold }, RHY_ERR.CHART_INVALID, 'RHY-08 hold end <= start');
  const badLane = structuredClone(base);
  badLane.id = 'forged-lane';
  badLane.notes = [{ id: 'fl', lane: 9, beatMilli: 4000, kind: 'tap' }];
  await mustReject(ex, 'rhythm.upsertChart', { chart: badLane }, RHY_ERR.CHART_INVALID, 'RHY-08 lane out of range');
  const dupId = structuredClone(base);
  dupId.id = 'forged-dup';
  dupId.notes = [
    { id: 'same', lane: 0, beatMilli: 4000, kind: 'tap' },
    { id: 'same', lane: 1, beatMilli: 8000, kind: 'tap' },
  ];
  await mustReject(ex, 'rhythm.upsertChart', { chart: dupId }, RHY_ERR.CHART_INVALID, 'RHY-08 duplicate note id');
  const badDb = rhythmSampleDatabase();
  badDb.rules = { ...badDb.rules, perfectUs: 200000, greatUs: 100000 };
  await mustReject(ex, 'rhythm.setDatabase', { database: badDb }, RHY_ERR.DATABASE_INVALID, 'RHY-08 inverted judgement windows');
  // A valid upsert still commits after the refusals (no wedged state).
  const good = structuredClone(base);
  good.id = 'e2e-extra-chart';
  good.notes = good.notes.map((n) => ({ ...n, id: `x-${n.id}` }));
  await mustCommit(ex, 'rhythm.upsertChart', { chart: good }, 'RHY-08 valid upsert after refusals');
  assert(rhythmWorldOfScene(ex.getState())!.database!.charts.length === 3, 'RHY-08: database holds 3 charts after valid upsert');
  evidence['RHY-08'] = { charts: rhythmWorldOfScene(ex.getState())!.database!.charts.map((c) => c.id) };
});

// ---- RHY-09: calibration ---------------------------------------------------------------------------

await section('RHY-09', '音频延迟校准：注入已知偏移后判定偏移量与校准值一致', async () => {
  const chart = testChart('cal', [['c0', 0, 4000], ['c1', 1, 8000], ['c2', 2, 12000], ['c3', 3, 16000]]);
  const t = (b: number) => beatToUs(chart, b);
  const clean = [down(t(4000), 0), down(t(8000), 1), down(t(12000), 2), down(t(16000), 3)];
  const baseOut = judgeAll(chart, clean, 0);
  assert(baseOut.counts.perfect === 4, 'RHY-09: baseline all perfect');
  // Device reports inputs 40ms late; calibration -40000us must restore identical judgements.
  const late = clean.map((i) => ({ ...i, tUs: i.tUs + 40000 }));
  const calibrated = judgeAll(chart, late, -40000);
  assert(JSON.stringify(calibrated.judgements) === JSON.stringify(baseOut.judgements),
    'RHY-09: +40ms device lag with -40ms calibration == baseline judgements verbatim');
  // Without calibration the same inputs read as +40000 deltas (still perfect window, shifted).
  const uncalibrated = judgeAll(chart, late, 0);
  assert(uncalibrated.judgements.every((j) => j.deltaUs === 40000), 'RHY-09: uncalibrated deltas read exactly +40000');
  // Calibration shifts deltas by exactly the calibration amount.
  const shifted = judgeAll(chart, clean, 25000);
  assert(shifted.judgements.every((j) => j.deltaUs === 25000), 'RHY-09: calibration +25000 shifts every delta by +25000');
  // Session-level: bot inputs delayed 60ms + calibration -60000 clears with baseline hash.
  const scene = await rhythmSceneViaM0();
  const ember = emberBeatChart();
  const bot = botInputs(ember, { seed: 8, jitterUs: 10000 });
  const s1 = new RhythmSession(scene);
  const r1 = await runRhythmBot(s1, ember.id, bot, 0);
  const delayed = bot.map((i) => ({ ...i, tUs: i.tUs + 60000 }));
  const s2 = new RhythmSession(scene);
  const r2 = await runRhythmBot(s2, ember.id, delayed, -60000);
  assert(r1.cleared && r2.cleared, 'RHY-09: both session runs clear');
  assert(r1.judgementHash === r2.judgementHash, 'RHY-09: session judgement hash identical under compensated delay');
  evidence['RHY-09'] = { judgementHash: r1.judgementHash, calibrationUs: -60000, injectedDelayUs: 60000 };
});

// ---- RHY-10: dual-sample clear ------------------------------------------------------------------------

await section('RHY-10', '双样本通关（零共享 id、程序化音乐如实标注）', async () => {
  const db = rhythmSampleDatabase();
  const [ember, frost] = [db.charts[0]!, db.charts[1]!];
  const emberIds = new Set([ember.id, ...ember.notes.map((n) => n.id)]);
  assert(!emberIds.has(frost.id) && frost.notes.every((n) => !emberIds.has(n.id)), 'RHY-10: samples share zero ids');
  assert(ember.musicKind === 'procedural-synth' && frost.musicKind === 'procedural-synth', 'RHY-10: music labelled procedural-synth (not recorded audio)');
  const scene = await rhythmSceneViaM0();
  const results: Record<string, unknown> = {};
  for (const chart of [ember, frost]) {
    const session = new RhythmSession(scene);
    const r = await runRhythmBot(session, chart.id, botInputs(chart, { seed: 5, jitterUs: 25000 }));
    assert(r.cleared, `RHY-10: ${chart.id} cleared (grade ${r.grade}, score ${r.score})`);
    assert(session.rejections.length === 0, `RHY-10: ${chart.id} zero M0 rejections`);
    const play = session.play()!;
    assert(play.settlement!.counts.miss === 0, `RHY-10: ${chart.id} zero misses at 25ms jitter`);
    results[chart.id] = {
      grade: r.grade, score: r.score, maxCombo: r.maxCombo,
      judgementHash: r.judgementHash, notes: chart.notes.length,
      musicPcmHash: musicPcmHash(chart),
    };
  }
  assert(musicPcmHash(ember) !== musicPcmHash(frost), 'RHY-10: two samples render distinct procedural music');
  evidence['RHY-10'] = results;
});

// ---- RHY-11: health fail --------------------------------------------------------------------------------

await section('RHY-11', '血量耗尽失败：判定截断、结算 cleared=false', async () => {
  const scene = await rhythmSceneViaM0();
  const chart = emberBeatChart();
  const session = new RhythmSession(scene);
  // Miss-everything bot: no inputs at all.
  const r = await runRhythmBot(session, chart.id, []);
  const play = session.play()!;
  assert(!r.cleared && play.status === 'failed', `RHY-11: no-input run fails (got ${play.status})`);
  assert(play.settlement?.cleared === false && play.settlement?.grade === 'F', 'RHY-11: settlement records cleared=false grade F');
  const missesToFail = Math.ceil(RULES.health.start / RULES.health.missPenalty);
  assert(play.judgements.length === missesToFail, `RHY-11: judgements truncate at fail point (${missesToFail} misses, got ${play.judgements.length})`);
  assert(play.judgements.every((j) => j.grade === 'miss'), 'RHY-11: all judgements before fail are misses');
  assert(play.health <= 0, `RHY-11: health <= 0 at fail (got ${play.health})`);
  const world = rhythmWorldOfScene(deserializeScene(serializeScene((() => {
    const s = structuredClone(scene);
    s.settings['rhythm'] = structuredClone(session.world()) as unknown as Record<string, unknown>;
    return s;
  })()), builtinRegistry()))!;
  assert(world.settlements.length === 1 && world.settlements[0]!.cleared === false, 'RHY-11: failed settlement survives scene round-trip recompute');
  evidence['RHY-11'] = { judgements: play.judgements.length, health: play.health, settlementId: play.settlement?.settlementId };
});

// ---- RHY-12: M18/M28 exact restore --------------------------------------------------------------------------

await section('RHY-12', 'M18/M28 精确恢复：restoreVersion 与 restore-new 后继续判定一致', async () => {
  const details: Record<string, unknown> = {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g10-m18-'));
  const openStore = async (): Promise<{ store: SceneStore; ex: CommandExecutor }> => {
    const store = new SceneStore(dir);
    if (!store.exists()) store.create(emptyScene('g10-m18', 'G10 M18'));
    const ex = new CommandExecutor({
      initialScene: emptyScene('g10-m18', 'G10 M18'), registry: builtinRegistry(),
      persistence: store, initialGrants: { player: ['scene.edit', 'scene.admin', 'scene.force-undo'] },
    });
    await ex.recover();
    return { store, ex };
  };
  let { store, ex } = await openStore();
  await mustCommit(ex, 'rhythm.setDatabase', { database: rhythmSampleDatabase() }, 'RHY-12 M18 setDatabase');
  const chart = frostWaltzChart();
  await mustCommit(ex, 'rhythm.startPlay', { chartId: chart.id, calibrationUs: 5000 }, 'RHY-12 M18 startPlay');
  const inputs = botInputs(chart, { seed: 13, jitterUs: 20000 });
  const midInputs = inputs.filter((i) => i.tUs <= 6000000);
  await mustCommit(ex, 'rhythm.sessionStep', { step: 1, horizonUs: 6000000, inputs: midInputs }, 'RHY-12 M18 mid step');
  const snapshot = deserializeScene(serializeScene(ex.getState()), builtinRegistry());
  const hashAtSnapshot = ex.getStateHash();
  const playHashAtSnapshot = rhythmPlayHash(rhythmWorldOfScene(ex.getState())!.play!);
  const restInputs = inputs.filter((i) => i.tUs > 6000000);
  const endUs = chartEndUs(chart) + RULES.goodUs + 5000;
  await mustCommit(ex, 'rhythm.sessionStep', { step: 2, horizonUs: endUs, inputs: restInputs }, 'RHY-12 M18 finish (move on)');
  const finalHashMovedOn = rhythmPlayHash(rhythmWorldOfScene(ex.getState())!.play!);
  const hashMovedOn = ex.getStateHash();
  store.close();
  ({ store, ex } = await openStore());
  assert(ex.getStateHash() === hashMovedOn, 'RHY-12: SceneStore reopen recovers exact hash (WAL replay)');
  const rr = await ex.submit(cmd(ex, 'scene.restoreVersion', { scene: snapshot, expectedCurrentHash: ex.getStateHash() }));
  assert(rr.status === 'committed', 'RHY-12 M18: scene.restoreVersion committed');
  assert(ex.getStateHash() === hashAtSnapshot, 'RHY-12 M18: restored scene hash equals snapshot-time hash');
  assert(rhythmPlayHash(rhythmWorldOfScene(ex.getState())!.play!) === playHashAtSnapshot, 'RHY-12 M18: restored playHash equals snapshot-time playHash');
  // Continue the restored play: must reach the identical final hash as the moved-on run.
  await mustCommit(ex, 'rhythm.sessionStep', { step: 2, horizonUs: endUs, inputs: restInputs }, 'RHY-12 M18 continue after restore');
  assert(rhythmPlayHash(rhythmWorldOfScene(ex.getState())!.play!) === finalHashMovedOn,
    'RHY-12 M18: restored continuation reaches identical final playHash');
  store.close();
  details['m18'] = { hashAtSnapshot, playHashAtSnapshot, finalHashMovedOn };

  // M28: backup mid-play + restore-new.
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g10-m28-'));
  const sceneDir = path.join(projectDir, 'scenes', 'main');
  fs.mkdirSync(sceneDir, { recursive: true });
  const store28 = new SceneStore(sceneDir);
  const seedScene = await rhythmSceneViaM0('scene1');
  store28.create(seedScene);
  const ex28 = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store28,
    initialGrants: { player: ['scene.edit', 'scene.admin'] },
  });
  await ex28.recover();
  await mustCommit(ex28, 'rhythm.startPlay', { chartId: chart.id, calibrationUs: 5000 }, 'RHY-12 M28 startPlay');
  await mustCommit(ex28, 'rhythm.sessionStep', { step: 1, horizonUs: 6000000, inputs: midInputs }, 'RHY-12 M28 mid step');
  const cutHash = ex28.getStateHash();
  const cutPlayHash = rhythmPlayHash(rhythmWorldOfScene(ex28.getState())!.play!);
  store28.close();
  const backups = new BackupStore(projectDir, 'g10-demo');
  const manifest = await backups.createBackup({ actor: 'player', label: 'g10-mid-play' });
  assert(manifest.scenes[0]!.stateHash === cutHash, 'RHY-12 M28: backup cut hash matches live scene hash');
  const targetDir = path.join(projectDir, 'restored');
  const restoreResult = await backups.restoreToNewProject(manifest.backupId, targetDir, { actor: 'player' });
  assert(restoreResult.ok, 'RHY-12 M28: restore-new ok');
  const store28b = new SceneStore(path.join(targetDir, 'scenes', 'main'));
  const ex28b = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store28b,
    initialGrants: { player: ['scene.edit', 'scene.admin'] },
  });
  await ex28b.recover();
  assert(ex28b.getStateHash() === cutHash, 'RHY-12 M28: restored-new scene hash equals backup cut');
  assert(rhythmPlayHash(rhythmWorldOfScene(ex28b.getState())!.play!) === cutPlayHash, 'RHY-12 M28: restored-new playHash equals backup-time playHash');
  // Restore-new starts a clean permission epoch by design (M28:
  // no permission resurrection); the new project owner re-grants
  // before play continues. This is the legitimate M0 path.
  await ex28b.grantPermission('player', 'scene.edit');
  await mustCommit(ex28b, 'rhythm.sessionStep', { step: 2, horizonUs: endUs, inputs: restInputs }, 'RHY-12 M28 continue after restore-new');
  assert(rhythmPlayHash(rhythmWorldOfScene(ex28b.getState())!.play!) === finalHashMovedOn,
    'RHY-12 M28: restore-new continuation reaches identical final playHash');
  store28b.close();
  details['m28'] = { cutHash, cutPlayHash };
  evidence['RHY-12'] = details;
});

// ---- RHY-13: SIGKILL WAL recovery ---------------------------------------------------------------------------------

await section('RHY-13', 'SIGKILL 后 WAL 重开恢复并继续到结算', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g10-sigkill-'));
  const readyFile = path.join(dir, 'ready.json');
  const childScript = path.join(dir, 'child.mts');
  const chart = frostWaltzChart();
  const inputs = botInputs(chart, { seed: 17, jitterUs: 20000 });
  const midInputs = inputs.filter((i) => i.tUs <= 7000000);
  fs.writeFileSync(childScript, `
import * as fs from 'node:fs';
import { builtinRegistry, emptyScene, CommandExecutor, rhythmPlayHash, rhythmWorldOfScene } from ${JSON.stringify(path.resolve('packages/engine-core/src/index.js'))};
import { SceneStore } from ${JSON.stringify(path.resolve('packages/engine-core/src/node.js'))};
import { rhythmSampleDatabase, botInputs, frostWaltzChart } from ${JSON.stringify(path.resolve('packages/rhythm/src/index.js'))};
const dir = ${JSON.stringify(dir)};
const store = new SceneStore(dir);
if (!store.exists()) store.create(emptyScene('g10-sigkill', 'G10 SIGKILL'));
const ex = new CommandExecutor({ initialScene: emptyScene('g10-sigkill', 'G10 SIGKILL'), registry: builtinRegistry(), persistence: store, initialGrants: { player: ['scene.edit'] } });
await ex.recover();
let seq = 0;
const submit = async (type, params) => {
  const r = await ex.submit({ commandId: 'child-' + (++seq), actor: 'player', baseRevision: ex.currentRevision, type, params });
  if (r.status !== 'committed') { console.error('child commit failed', type, r.message); process.exit(2); }
};
await submit('rhythm.setDatabase', { database: rhythmSampleDatabase() });
await submit('rhythm.startPlay', { chartId: 'frost-waltz', calibrationUs: 0 });
const inputs = botInputs(frostWaltzChart(), { seed: 17, jitterUs: 20000 }).filter((i) => i.tUs <= 7000000);
await submit('rhythm.sessionStep', { step: 1, horizonUs: 7000000, inputs });
const play = rhythmWorldOfScene(ex.getState()).play;
fs.writeFileSync(${JSON.stringify(readyFile)}, JSON.stringify({ stateHash: ex.getStateHash(), playHash: rhythmPlayHash(play), judgements: play.judgements.length }));
setInterval(() => {}, 1000);
`);
  const child: ChildProcess = spawn('./node_modules/.bin/tsx', [childScript], {
    cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: path.join(process.cwd(), '.tmp') },
  });
  let childStderr = '';
  child.stderr?.on('data', (d) => { childStderr += String(d); });
  const deadline = Date.now() + 60000;
  while (!fs.existsSync(readyFile) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
  }
  assert(fs.existsSync(readyFile), `RHY-13 setup: child committed and signalled ready (stderr: ${childStderr.slice(0, 300)})`);
  const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8')) as { stateHash: string; playHash: string; judgements: number };
  child.kill('SIGKILL');
  await new Promise((r) => child.on('exit', r));
  const store = new SceneStore(dir);
  const ex = new CommandExecutor({
    initialScene: emptyScene('g10-sigkill', 'G10 SIGKILL'), registry: builtinRegistry(),
    persistence: store, initialGrants: { player: ['scene.edit'] },
  });
  await ex.recover();
  assert(ex.getStateHash() === ready.stateHash, 'RHY-13: WAL reopen recovers exact pre-kill scene hash');
  const play = rhythmWorldOfScene(ex.getState())!.play!;
  assert(rhythmPlayHash(play) === ready.playHash, 'RHY-13: recovered playHash equals pre-kill playHash');
  assert(play.judgements.length === ready.judgements, 'RHY-13: recovered judgement count exact');
  const restInputs = inputs.filter((i) => i.tUs > 7000000);
  const endUs = chartEndUs(chart) + RULES.goodUs + 5000;
  await mustCommit(ex, 'rhythm.sessionStep', { step: 2, horizonUs: endUs, inputs: restInputs }, 'RHY-13 continue after SIGKILL');
  const finalPlay = rhythmWorldOfScene(ex.getState())!.play!;
  assert(finalPlay.status === 'cleared', `RHY-13: recovered play continues to clear (got ${finalPlay.status})`);
  const reference = judgeAll(chart, inputs, 0);
  assert(judgementHash(reference.judgements) === finalPlay.settlement!.judgementHash,
    'RHY-13: post-recovery judgement hash == uninterrupted reference');
  store.close();
  evidence['RHY-13'] = { preKillPlayHash: ready.playHash, judgements: ready.judgements, finalJudgementHash: finalPlay.settlement!.judgementHash };
});

// ---- RHY-14: save slice ------------------------------------------------------------------------------------------------

await section('RHY-14', '存档切片往返与篡改具名拒绝', async () => {
  const scene = await rhythmSceneViaM0();
  const chart = emberBeatChart();
  const session = new RhythmSession(scene);
  await session.startPlay(chart.id, 0);
  for (const inp of botInputs(chart, { seed: 9, jitterUs: 10000 })) session.scheduleInput(inp);
  await session.advanceTo(5000000);
  const snap = session.snapshot();
  const slice = encodeRhythmSaveSlice(snap);
  const decoded = decodeRhythmSaveSlice(JSON.stringify(slice), session.database);
  assert(decoded.ok, `RHY-14: slice round-trips (${decoded.ok ? 'ok' : decoded.error})`);
  if (decoded.ok) {
    const restored = new RhythmSession(scene);
    assert(restored.restore(decoded.slice.snapshot) === null, 'RHY-14: decoded snapshot restores into a fresh session');
    assert(rhythmPlayHash(restored.play()!) === rhythmPlayHash(session.play()!), 'RHY-14: restored playHash identical');
  }
  const tampered = structuredClone(slice);
  tampered.snapshot.world.play!.score = 777777;
  const t1 = decodeRhythmSaveSlice(JSON.stringify(tampered), session.database);
  assert(!t1.ok && t1.error.includes(RHYTHM_SAVE_ERR.INTEGRITY_MISMATCH), `RHY-14: tampered score refused INTEGRITY_MISMATCH (got ${t1.ok ? 'ok' : t1.error})`);
  const wrongDb: RhythmDatabase = { ...session.database, rules: { ...session.database.rules, perfectUs: 40000 } };
  const t2 = decodeRhythmSaveSlice(JSON.stringify(slice), wrongDb);
  assert(!t2.ok && t2.error.includes(RHYTHM_SAVE_ERR.DATABASE_MISMATCH), `RHY-14: wrong-database slice refused DATABASE_MISMATCH (got ${t2.ok ? 'ok' : t2.error})`);
  const t3 = decodeRhythmSaveSlice('{not json', session.database);
  assert(!t3.ok && t3.error.includes(RHYTHM_SAVE_ERR.BAD_JSON), 'RHY-14: malformed JSON refused BAD_JSON');
  const incoherent = structuredClone(slice);
  incoherent.snapshot.session.inputLog = [];
  // Re-sign both hashes so the payload/integrity layers pass and
  // the deeper log/play coherence check is what refuses it.
  const { hash: _oldHash, ...payload } = incoherent.snapshot;
  incoherent.snapshot.hash = sha256Hex(canonicalStringify(payload));
  incoherent.integrity = encodeRhythmSaveSlice(incoherent.snapshot).integrity;
  const t4 = decodeRhythmSaveSlice(JSON.stringify(incoherent), session.database);
  assert(!t4.ok && t4.error.includes(RHYTHM_SAVE_ERR.INCOHERENT), `RHY-14: log/play incoherence refused INCOHERENT (got ${t4.ok ? 'ok' : t4.error})`);
  evidence['RHY-14'] = { playHash: rhythmPlayHash(session.play()!), refusals: [RHYTHM_SAVE_ERR.INTEGRITY_MISMATCH, RHYTHM_SAVE_ERR.DATABASE_MISMATCH, RHYTHM_SAVE_ERR.BAD_JSON, RHYTHM_SAVE_ERR.INCOHERENT] };
});

// ---- RHY-15: view isolation -----------------------------------------------------------------------------------------------

await section('RHY-15', 'HUD 视图隔离：不携带权威内部字段；结算屏字段完整', async () => {
  const scene = await rhythmSceneViaM0();
  const chart = emberBeatChart();
  const session = new RhythmSession(scene);
  const r = await runRhythmBot(session, chart.id, botInputs(chart, { seed: 6, jitterUs: 20000 }));
  const play = session.play()!;
  const view = buildRhythmView(chart, play, session.currentTimeUs, RULES.health.max);
  const viewJson = JSON.stringify(view);
  for (const forbidden of ['judgementHash', 'settlementId', 'inputHash', 'playHash']) {
    assert(!viewJson.includes(forbidden), `RHY-15: view carries no ${forbidden}`);
  }
  assert(view.settlement !== null && view.settlement.cleared === true, 'RHY-15: settlement screen shows cleared');
  assert(view.settlement!.grade === r.grade && view.settlement!.score === r.score, 'RHY-15: settlement grade/score match authoritative settlement');
  assert(view.counts.perfect === play.counts.perfect && view.counts.miss === play.counts.miss, 'RHY-15: view counts match authoritative counts');
  const midView = buildRhythmView(chart, null, 3000000, RULES.health.max);
  assert(midView.settlement === null && midView.notes.length > 0, 'RHY-15: pre-play view shows approaching notes, no settlement');
  evidence['RHY-15'] = { grade: r.grade, viewNotesAt3s: midView.notes.length };
});

// ---- RHY-16: perf baseline ----------------------------------------------------------------------------------------------------

await section('RHY-16', '判定性能基线（原始样本+环境+污染标注，不宣称达标）', async () => {
  const chart = emberBeatChart();
  const inputs = botInputs(chart, { seed: 2, jitterUs: 20000 });
  const endUs = chartEndUs(chart) + RULES.goodUs + 1;
  // Pure judgement recompute over a full song (the per-step cost driver).
  const samples: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    judgeChart(chart, RULES, inputs, 0, endUs);
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)]!;
  const p95 = samples[Math.floor(samples.length * 0.95)]!;
  // Session step submit cost (M0 batch incl. WAL append in-process).
  const scene = await rhythmSceneViaM0();
  const session = new RhythmSession(scene);
  await session.startPlay(chart.id, 0);
  for (const inp of inputs) session.scheduleInput(inp);
  const stepSamples: number[] = [];
  let guard = 0;
  while (session.currentTimeUs < endUs && guard < 100000) {
    const t0 = performance.now();
    await session.tick();
    stepSamples.push(performance.now() - t0);
    guard++;
    if (session.play()?.status !== 'playing') break;
  }
  stepSamples.sort((a, b) => a - b);
  const stepMedian = stepSamples[Math.floor(stepSamples.length / 2)]!;
  const load = os.loadavg();
  const cpus = os.cpus().length;
  // M26 honesty: shared-VM load above the CPU quota marks the baseline CONTAMINATED.
  const availability = Math.max(0, 1 - load[0]! / Math.max(cpus, 1));
  const validity = availability >= 0.7 ? 'VALID' : 'CONTAMINATED';
  assert(samples.length === 20 && stepSamples.length > 0, 'RHY-16: raw samples recorded');
  assert(session.play()?.status === 'cleared', 'RHY-16: perf run itself clears (correctness not traded for speed)');
  notes.push(`RHY-16 perf baseline validity=${validity} (load1=${load[0]!.toFixed(2)} cpus=${cpus} availability=${availability.toFixed(2)}); numbers are order-of-magnitude on a shared VM, not a production performance claim.`);
  evidence['RHY-16'] = {
    judgeRecomputeMs: { median, p95, samples },
    sessionTickMs: { median: stepMedian, ticks: stepSamples.length },
    env: { loadavg: load, cpus, platform: process.platform, node: process.version },
    validity,
    note: 'Baseline only: full-song judgeChart recompute per M0 batch. No 60Hz/frame-rate claim; GPU NOT VERIFIED.',
  };
  console.log(`  RHY-16: judge recompute median ${median.toFixed(3)}ms p95 ${p95.toFixed(3)}ms; session tick median ${stepMedian.toFixed(3)}ms; validity=${validity}`);
});

// ---- RHY-18: maturity registration ------------------------------------------------------------------------------
// The capability manifest and guide chapter 26 must register
// rhythm honestly: single-player runtime/autoBot/editor/HUD
// VERIFIED (software path), networked/competitive rhythm and
// GPU NOT VERIFIED, procedural-synth music labelled as such.
// Per bridge #45 the anticheat detection area must read
// PARTIALLY VERIFIED (downgraded), never VERIFIED.

await section('RHY-18', 'maturity registration (manifest + guide ch.26)', async () => {
  const manifest = JSON.parse(fs.readFileSync('docs/ai-authoring/capability-manifest.json', 'utf8')) as {
    rhythm?: { package?: string; music?: string; notes?: string };
    verification: { areas: { area: string; status: string }[] };
    commands: { type: string }[];
  };
  assert(!!manifest.rhythm, 'RHY-18: manifest carries a rhythm section');
  assert((manifest.rhythm?.music ?? '').includes('procedural'), 'RHY-18: manifest labels music procedural-synth');
  const areas = manifest.verification.areas;
  const find = (needle: string) => areas.find((a) => a.area.toLowerCase().includes(needle));
  assert(find('rhythm single-player runtime')?.status === 'VERIFIED', 'RHY-18: single-player runtime VERIFIED');
  assert(find('rhythm local autobot')?.status === 'VERIFIED', 'RHY-18: autoBot VERIFIED');
  assert(find('rhythm editor')?.status === 'VERIFIED', 'RHY-18: editor VERIFIED');
  assert(find('rhythm player hud')?.status === 'VERIFIED', 'RHY-18: player HUD VERIFIED');
  assert(find('rhythm networked/competitive')?.status === 'NOT VERIFIED', 'RHY-18: competitive rhythm NOT VERIFIED');
  assert(find('rhythm gpu')?.status === 'NOT VERIFIED', 'RHY-18: GPU NOT VERIFIED');
  assert(find('anticheat detection')?.status === 'PARTIALLY VERIFIED', 'RHY-18: anticheat detection PARTIALLY VERIFIED per #45');
  const rhythmCmds = manifest.commands.filter((c) => c.type.startsWith('rhythm.')).map((c) => c.type);
  assert(rhythmCmds.length === 6, `RHY-18: 6 rhythm commands registered (${rhythmCmds.length})`);
  const guide = fs.readFileSync('docs/ai-authoring/26-rhythm.md', 'utf8');
  assert(guide.includes('NOT VERIFIED — networked/competitive rhythm'), 'RHY-18: guide registers competitive NOT VERIFIED');
  assert(guide.includes('GPU/real-device NOT VERIFIED'), 'RHY-18: guide registers GPU NOT VERIFIED');
  assert(guide.includes('procedural-synth'), 'RHY-18: guide labels music procedural-synth');
  assert(guide.includes('RHY-17'), 'RHY-18: guide cites cross-runtime evidence RHY-17');
  evidence['RHY-18'] = {
    rhythmSection: !!manifest.rhythm,
    areas: Object.fromEntries(areas.filter((a) => a.area.toLowerCase().includes('rhythm') || a.area.toLowerCase().includes('anticheat detection')).map((a) => [a.area, a.status])),
    rhythmCommands: rhythmCmds,
  };
});

// ---- evidence ---------------------------------------------------------------------------------------------------------------

fs.mkdirSync('docs/evidence/g10', { recursive: true });
fs.writeFileSync('docs/evidence/g10/e2e-g10-rhythm.json', JSON.stringify({ failures, notes, evidence }, null, 2));
console.log(failures === 0 ? '\nALL G10 E2E CHECKS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
