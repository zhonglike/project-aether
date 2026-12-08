// A4 VN 金标/存档对照工具（TS 侧）：与 native/crates/aether-vn 的
// vn_tool 同驱动规则、同记录格式，逐步比对剧情权威状态。
// 对照脚本（不改 TS 产品代码）。
//
// 驱动规则（双侧逐字一致）：start 后循环——finished 停；moviePending
// → endMovie；有选项 → choose(script.choices[cursor++])；
// useRegionOnce 且未用过且 regions 非空 → activateRegion(0)；否则
// advance。每步记录 {step, action, events, sceneId, lineIndex, flags,
// choicesVisible, finished, endingId, backlogLen, readCount, cgs,
// sprites, bgm, storyHash}。storyHash = sha256(canonical(投影))，投影
// = snapshot 权威字段 + finished/endingId（音频状态不在内）。
//
// 模式：
//   run <story.json> <script.json> [out.jsonl]
//   save-write <story.json> <script.json> <out-save.json>
//   save-read <story.json> <save.json> <script.json> [out-save.json]
//   validate <story.json>
import * as fs from 'node:fs';

import { VnRuntime, validateStory, type VnEvent, type VnStory } from '../../packages/visual-novel/src/index.js';
import { canonicalJson, sha256Hex } from '../../packages/visual-novel/src/hash.js';

interface Script {
  choices?: number[];
  useRegionOnce?: boolean;
  maxSteps?: number;
  saveRestoreAtStep?: number;
  stopAtFirstChoices?: boolean;
  now?: string;
}

function readJson(path: string): unknown {
  return JSON.parse(fs.readFileSync(path, 'utf8'));
}

function encodeEvent(e: VnEvent): string {
  switch (e.type) {
    case 'scene': return `scene:${e.sceneId}`;
    case 'line': return `line:${e.sceneId}:${e.lineIndex}`;
    case 'choices': return `choices:${e.sceneId}:[${e.choices.map((c) => c.index).join(',')}]`;
    case 'cg': return `cg:${e.cgId}`;
    case 'ending': return `ending:${e.endingId}`;
    case 'stuck': return `stuck:${e.sceneId}:${e.reason}`;
    case 'skip-capped': return `skip-capped:${e.sceneId}`;
  }
}

function storyHash(rt: VnRuntime): string {
  const save = rt.snapshot();
  const view = rt.view();
  const projection = {
    sceneId: save.sceneId,
    lineIndex: save.lineIndex,
    flags: save.flags,
    backlog: save.backlog,
    readLines: save.readLines,
    unlockedCgs: save.unlockedCgs,
    visitedEndings: save.visitedEndings,
    choicesPending: save.choicesPending ?? false,
    callStack: save.callStack ?? [],
    moviePending: save.moviePending ?? false,
    finished: view.finished,
    endingId: view.endingId,
  };
  return sha256Hex(canonicalJson(projection));
}

function record(rt: VnRuntime, step: number, action: string, events: VnEvent[]): Record<string, unknown> {
  const view = rt.view();
  return {
    step,
    action,
    events: events.map(encodeEvent),
    sceneId: view.sceneId,
    lineIndex: view.lineIndex,
    flags: rt.getFlags(),
    choicesVisible: view.choices ? view.choices.map((c) => c.index) : null,
    finished: view.finished,
    endingId: view.endingId,
    backlogLen: rt.getBacklog().length,
    readCount: rt.getReadLines().length,
    cgs: rt.getUnlockedCgs(),
    sprites: view.sprites.map((s) => ({
      character: s.character, expression: s.expression, position: s.position, dress: s.dress ?? null,
    })),
    bgm: view.bgm === undefined ? '<keep>' : view.bgm,
    storyHash: storyHash(rt),
  };
}

function makeRuntime(story: VnStory, script: Script): VnRuntime {
  const now = script.now ?? '2026-12-09T00:00:00.000Z';
  return new VnRuntime(story, { now: () => now });
}

function drive(story: VnStory, script: Script, rt: VnRuntime, startEvents: VnEvent[], startAction: string) {
  const choices = script.choices ?? [];
  const maxSteps = script.maxSteps ?? 500;
  const records: Record<string, unknown>[] = [record(rt, 0, startAction, startEvents)];
  let step = 0;
  let choiceCursor = 0;
  let regionUsed = false;
  let saveRestored = false;
  let stoppedAtChoices = false;
  for (;;) {
    const view = rt.view();
    if (view.finished || step >= maxSteps) break;
    if (script.stopAtFirstChoices && view.choices) {
      stoppedAtChoices = true;
      break;
    }
    let action: string;
    let events: VnEvent[];
    if (view.moviePending) {
      action = 'endMovie';
      events = rt.endMovie();
    } else if (view.choices) {
      const idx = choices[choiceCursor++];
      if (idx === undefined) throw new Error(`script choices exhausted at step ${step}`);
      action = `choose:${idx}`;
      events = rt.choose(idx);
    } else if (script.useRegionOnce && !regionUsed && view.regions.length > 0) {
      regionUsed = true;
      action = 'region:0';
      events = rt.activateRegion(0);
    } else {
      action = 'advance';
      events = rt.advance();
    }
    step++;
    records.push(record(rt, step, action, events));
    if (events.some((e) => e.type === 'stuck')) break;
    if (!saveRestored && script.saveRestoreAtStep === step) {
      saveRestored = true;
      const save = rt.snapshot();
      const fresh = makeRuntime(story, script);
      const restoreEvents = fresh.restore(save);
      rt = fresh;
      step++;
      records.push(record(rt, step, 'save-restore', restoreEvents));
    }
  }
  return { records, runtime: rt, stoppedAtChoices };
}

const mode = process.argv[2];
if (mode === 'run') {
  const story = readJson(process.argv[3]!) as VnStory;
  const script = readJson(process.argv[4]!) as Script;
  const rt = makeRuntime(story, script);
  const result = drive(story, script, rt, rt.start(), 'start');
  const text = result.records.map((r) => canonicalJson(r)).join('\n') + '\n';
  if (process.argv[5]) fs.writeFileSync(process.argv[5], text);
  else process.stdout.write(text);
} else if (mode === 'save-write') {
  const story = readJson(process.argv[3]!) as VnStory;
  const script = readJson(process.argv[4]!) as Script;
  const rt = makeRuntime(story, script);
  const result = drive(story, script, rt, rt.start(), 'start');
  const save = result.runtime.snapshot();
  fs.writeFileSync(process.argv[5]!, JSON.stringify(save, null, 2));
  console.log(JSON.stringify({
    stoppedAtChoices: result.stoppedAtChoices,
    sceneId: result.runtime.view().sceneId,
    lineIndex: result.runtime.view().lineIndex,
    storyHash: storyHash(result.runtime),
    integrity: save.integrity,
  }));
} else if (mode === 'save-read') {
  const story = readJson(process.argv[3]!) as VnStory;
  const save = readJson(process.argv[4]!);
  const script = readJson(process.argv[5]!) as Script;
  const rt = makeRuntime(story, script);
  try {
    const events = rt.restore(save as never);
    const result = drive(story, script, rt, events, 'restore');
    if (process.argv[6]) {
      fs.writeFileSync(process.argv[6], JSON.stringify(result.runtime.snapshot(), null, 2));
    }
    console.log(JSON.stringify({
      ok: true,
      endingId: result.runtime.view().endingId,
      finished: result.runtime.view().finished,
      storyHash: storyHash(result.runtime),
      steps: result.records.length,
    }));
  } catch (e) {
    const err = e as { code?: string; message: string };
    console.log(JSON.stringify({ ok: false, code: err.code ?? 'UNKNOWN', message: err.message }));
    process.exit(2);
  }
} else if (mode === 'validate') {
  const story = readJson(process.argv[3]!);
  const result = validateStory(story);
  console.log(JSON.stringify({ ok: result.ok, issues: result.issues }, null, 2));
  process.exit(result.ok ? 0 : 1);
} else {
  console.error('usage: vn-golden.mts run|save-write|save-read|validate ...');
  process.exit(64);
}
