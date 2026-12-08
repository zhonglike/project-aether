// G10 rhythm player HUD (2.3.0 U5): falling-note lanes over a
// judgement line, combo/score/health readouts, last-judgement
// grade with early/late direction, chart select + start, and
// the settlement screen. Renders exclusively from
// GameRuntime.rhythmHudView() (buildRhythmView) — never reads
// core play state directly. Keyboard (D F G H J K L ;) and
// pointer input go through runtime.rhythmInput, which stamps
// the session logical clock; the WebAudio synth below is a
// presentation layer scheduled from the same logical timeline
// (musicSchedule) and never feeds judgement (bridge #29 clock
// separation). Music is procedurally synthesized and labelled
// as such in the UI.
import type { GameRuntime } from '@aether/runtime';
import type { RhythmHudView } from '@aether/rhythm';
import type { TranslateFn } from './rpg-ui.js';

const CSS = `
#rhythm-ui { position: fixed; inset: 0; pointer-events: none; font-family: system-ui, sans-serif; color: #f2f2f2; z-index: 40; }
#rhythm-ui .panel { background: rgba(12,12,14,.88); border: 1px solid #3a3a40; border-radius: 10px; padding: 8px 12px; pointer-events: auto; }
#rhythm-top { position: absolute; top: 10px; left: 50%; transform: translateX(-50%); display: flex; gap: 18px; align-items: center; min-width: 420px; justify-content: space-between; }
#rhythm-title { font-size: 15px; font-weight: 700; }
#rhythm-score { font-size: 15px; font-weight: 700; font-variant-numeric: tabular-nums; }
#rhythm-combo { font-size: 20px; font-weight: 800; color: #ffd34d; min-width: 90px; text-align: center; }
#rhythm-health { width: 180px; }
#rhythm-health .bar { height: 8px; background: #2a2a30; border-radius: 4px; overflow: hidden; }
#rhythm-health .fill { height: 100%; background: #57d977; transition: width .12s linear; }
#rhythm-health .lbl { font-size: 11px; color: #c9c9cf; margin-bottom: 2px; }
#rhythm-stage { position: absolute; left: 50%; top: 84px; transform: translateX(-50%); width: min(560px, 92vw); height: calc(100vh - 190px); min-height: 320px; background: rgba(10,10,12,.72); border: 1px solid #3a3a40; border-radius: 12px; overflow: hidden; pointer-events: auto; }
.rhythm-lane { position: absolute; top: 0; bottom: 0; border-left: 1px solid rgba(255,255,255,.06); }
.rhythm-lane.held { background: rgba(255,211,77,.10); }
#rhythm-line { position: absolute; left: 0; right: 0; height: 3px; background: #ffd34d; box-shadow: 0 0 10px rgba(255,211,77,.7); }
.rhythm-note { position: absolute; height: 16px; border-radius: 8px; background: #6db3f2; border: 1px solid rgba(255,255,255,.5); }
.rhythm-note.hold { background: #b48cf2; }
.rhythm-note.perfect { background: #57d977; }
.rhythm-note.great { background: #9fe8ae; }
.rhythm-note.good { background: #e3d18b; }
.rhythm-note.miss { background: #5a3a3a; }
#rhythm-judgement { position: absolute; left: 50%; top: 38%; transform: translate(-50%,-50%); font-size: 34px; font-weight: 800; text-align: center; text-shadow: 0 2px 10px rgba(0,0,0,.8); pointer-events: none; }
#rhythm-judgement .dir { font-size: 13px; font-weight: 600; color: #c9c9cf; }
#rhythm-judgement.perfect { color: #57d977; }
#rhythm-judgement.great { color: #9fe8ae; }
#rhythm-judgement.good { color: #e3d18b; }
#rhythm-judgement.miss { color: #ff8a8a; }
#rhythm-controls { position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%); display: flex; gap: 8px; align-items: center; }
#rhythm-ui button { background: #1c1c20; color: #f2f2f2; border: 1px solid #4a4a52; border-radius: 7px; padding: 7px 12px; cursor: pointer; font-size: 13px; pointer-events: auto; }
#rhythm-ui button:hover:not(:disabled) { background: #2c2c32; }
#rhythm-ui button:disabled { opacity: .45; cursor: default; }
#rhythm-ui select { background: #1c1c20; color: #f2f2f2; border: 1px solid #4a4a52; border-radius: 7px; padding: 6px 8px; font-size: 13px; pointer-events: auto; }
#rhythm-keys { font-size: 11px; color: #c9c9cf; }
#rhythm-error { position: absolute; left: 50%; transform: translateX(-50%); bottom: 58px; color: #ffb3b3; font-size: 13px; max-width: 80vw; text-align: center; }
#rhythm-settlement { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); min-width: 380px; max-width: 92vw; text-align: center; background: #15151d; }
#rhythm-settlement .grade { font-size: 56px; font-weight: 900; color: #ffd34d; line-height: 1.1; }
#rhythm-settlement .title { font-size: 20px; font-weight: 700; margin-bottom: 6px; }
#rhythm-settlement .row { display: flex; justify-content: space-between; gap: 20px; font-size: 13px; padding: 2px 0; }
#rhythm-settlement .lbl { color: #c9c9cf; }
#rhythm-progress { position: absolute; left: 50%; transform: translateX(-50%); bottom: 46px; width: min(560px, 92vw); height: 5px; background: #2a2a30; border-radius: 3px; overflow: hidden; }
#rhythm-progress .fill { height: 100%; background: #6db3f2; }
`;

export interface RhythmUi {
  update(view: RhythmHudView): void;
  dispose(): void;
}

const LANE_KEYS = ['d', 'f', 'g', 'h', 'j', 'k', 'l', ';'];
const LINE_FROM_BOTTOM_PX = 56;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function mountRhythmUi(runtime: GameRuntime, t: TranslateFn): RhythmUi {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const hiddenShell: { el: HTMLElement; display: string }[] = [];
  const hideShell = (el: HTMLElement | null): void => {
    if (!el) return;
    hiddenShell.push({ el, display: el.style.display });
    el.style.display = 'none';
  };
  for (const id of ['quests', 'inventory', 'status', 'help', 'prompt', 'objective', 'crosshair', 'toast']) {
    hideShell(document.getElementById(id));
  }
  const joinBtn = document.getElementById('mp-join');
  let joinPanel: HTMLElement | null = joinBtn;
  while (joinPanel && joinPanel.parentElement !== document.body) joinPanel = joinPanel.parentElement;
  hideShell(joinPanel);

  const root = document.createElement('div');
  root.id = 'rhythm-ui';
  root.innerHTML = `
    <div id="rhythm-top" class="panel">
      <div id="rhythm-title"></div>
      <div id="rhythm-combo"></div>
      <div>
        <div id="rhythm-score"></div>
        <div id="rhythm-health"><div class="lbl"></div><div class="bar"><div class="fill"></div></div></div>
      </div>
    </div>
    <div id="rhythm-stage"></div>
    <div id="rhythm-judgement"></div>
    <div id="rhythm-progress"><div class="fill"></div></div>
    <div id="rhythm-error" role="alert"></div>
    <div id="rhythm-controls" class="panel">
      <select id="rhythm-chart"></select>
      <button id="rhythm-start">${t('rhythm.start')}</button>
      <span id="rhythm-keys"></span>
    </div>
    <div id="rhythm-settlement" class="panel" style="display:none"></div>`;
  document.body.appendChild(root);
  const $ = <E extends HTMLElement = HTMLElement>(id: string): E => root.querySelector(`#${id}`) as E;

  const state = runtime.rhythmState();
  const chartSelect = $('rhythm-chart') as HTMLSelectElement;
  if (state) {
    chartSelect.innerHTML = state.charts
      .map((c) => `<option value="${esc(c.id)}">${esc(c.title)} · ${esc(c.difficulty)}</option>`)
      .join('');
  }
  $('rhythm-keys').textContent = t('rhythm.keys');

  // --- WebAudio synth (presentation only) -------------------------------------
  let audioCtx: AudioContext | null = null;
  let audioNodes: AudioScheduledSourceNode[] = [];
  const stopAudio = (): void => {
    for (const n of audioNodes) {
      try { n.stop(); } catch { /* already stopped */ }
    }
    audioNodes = [];
  };
  const startAudio = (chartId: string): void => {
    stopAudio();
    const music = runtime.rhythmMusic(chartId);
    if (!music) return;
    try {
      audioCtx ??= new AudioContext();
      void audioCtx.resume();
      const t0 = audioCtx.currentTime + 0.08;
      const master = audioCtx.createGain();
      master.gain.value = 0.5;
      master.connect(audioCtx.destination);
      for (const ev of music.events) {
        const at = t0 + ev.tUs / 1000000;
        const dur = Math.max(0.03, ev.durUs / 1000000);
        if (ev.kind === 'hat') {
          const len = Math.floor(audioCtx.sampleRate * dur);
          const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
          const data = buf.getChannelData(0);
          for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
          const src = audioCtx.createBufferSource();
          src.buffer = buf;
          const g = audioCtx.createGain();
          g.gain.value = ev.velocity * 0.4;
          src.connect(g).connect(master);
          src.start(at);
          audioNodes.push(src);
        } else {
          const osc = audioCtx.createOscillator();
          osc.type = ev.kind === 'bass' ? 'triangle' : 'sine';
          osc.frequency.value = 440 * Math.pow(2, (ev.midi - 69) / 12);
          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0, at);
          g.gain.linearRampToValueAtTime(ev.velocity * (ev.kind === 'bass' ? 0.5 : 0.35), at + 0.01);
          g.gain.exponentialRampToValueAtTime(0.001, at + dur);
          osc.connect(g).connect(master);
          osc.start(at);
          osc.stop(at + dur + 0.05);
          audioNodes.push(osc);
        }
      }
    } catch {
      // Audio unavailable (headless/no device): the game remains
      // fully playable; judgement never depends on audio.
    }
  };

  let starting = false;
  $('rhythm-start').addEventListener('click', () => {
    if (starting) return;
    starting = true;
    const chartId = chartSelect.value;
    void runtime.rhythmStart(chartId).then((err) => {
      starting = false;
      if (err) {
        $('rhythm-error').textContent = err;
      } else {
        $('rhythm-error').textContent = '';
        startAudio(chartId);
      }
    });
  });

  const laneForKey = (key: string): number => LANE_KEYS.indexOf(key.toLowerCase());
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    const lane = laneForKey(e.key);
    if (lane >= 0) runtime.rhythmInput(lane, 'down');
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    const lane = laneForKey(e.key);
    if (lane >= 0) runtime.rhythmInput(lane, 'up');
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  const stage = $('rhythm-stage');
  const pointerLane = (e: PointerEvent): number => {
    const rect = stage.getBoundingClientRect();
    const view = runtime.rhythmHudView();
    const lanes = view?.lanes ?? 4;
    const lane = Math.floor(((e.clientX - rect.left) / rect.width) * lanes);
    return Math.max(0, Math.min(lanes - 1, lane));
  };
  const onPointerDown = (e: PointerEvent): void => runtime.rhythmInput(pointerLane(e), 'down');
  const onPointerUp = (e: PointerEvent): void => runtime.rhythmInput(pointerLane(e), 'up');
  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointerup', onPointerUp);

  let lastStatus = '';
  const update = (view: RhythmHudView): void => {
    $('rhythm-title').textContent = `${view.title} · ${t('rhythm.synthMusic')}`;
    $('rhythm-score').textContent = `${t('rhythm.score')} ${view.score}`;
    $('rhythm-combo').textContent = view.combo > 1 ? `${view.combo} ${t('rhythm.combo')}` : '';
    const healthPct = view.healthMax > 0 ? Math.max(0, Math.min(100, (view.health / view.healthMax) * 100)) : 0;
    ($('rhythm-health').querySelector('.fill') as HTMLElement).style.width = `${healthPct}%`;
    ($('rhythm-health').querySelector('.lbl') as HTMLElement).textContent = `${t('rhythm.health')} ${view.health}/${view.healthMax}`;
    ($('rhythm-progress').querySelector('.fill') as HTMLElement).style.width = `${view.progressPermille / 10}%`;

    const jEl = $('rhythm-judgement');
    if (view.lastJudgement) {
      const j = view.lastJudgement;
      const dir = j.deltaUs === null ? '' : j.deltaUs < 0 ? t('rhythm.early') : j.deltaUs > 0 ? t('rhythm.late') : '';
      const ms = j.deltaUs === null ? '' : ` ${Math.abs(Math.round(j.deltaUs / 1000))}ms`;
      jEl.className = j.grade;
      jEl.innerHTML = `${t(`rhythm.grade.${j.grade}`)}<div class="dir">${dir}${ms}</div>`;
    } else {
      jEl.textContent = '';
    }

    const laneW = 100 / view.lanes;
    const stageH = stage.clientHeight || 400;
    const lineY = stageH - LINE_FROM_BOTTOM_PX;
    let html = '';
    for (let lane = 0; lane < view.lanes; lane++) {
      html += `<div class="rhythm-lane${view.laneHeld[lane] ? ' held' : ''}" style="left:${lane * laneW}%;width:${laneW}%"></div>`;
    }
    const span = lineY - 8;
    for (const note of view.notes) {
      const headY = lineY - note.progress * span;
      const tailY = note.kind === 'hold' && note.holdProgress !== null
        ? lineY - note.holdProgress * span
        : headY;
      const height = Math.max(16, headY - tailY + 16);
      const cls = `rhythm-note${note.kind === 'hold' ? ' hold' : ''}${note.judged ? ` ${note.judged}` : ''}`;
      html += `<div class="${cls}" style="left:calc(${note.lane * laneW}% + 4px);width:calc(${laneW}% - 8px);top:${Math.round(tailY)}px;height:${Math.round(height)}px"></div>`;
    }
    html += `<div id="rhythm-line" style="top:${lineY}px"></div>`;
    stage.innerHTML = html;

    const settlementEl = $('rhythm-settlement');
    jEl.style.display = view.settlement ? 'none' : '';
    if (view.settlement) {
      const s = view.settlement;
      settlementEl.style.display = '';
      settlementEl.innerHTML = `
        <div class="title">${s.cleared ? t('rhythm.cleared') : t('rhythm.failed')}</div>
        <div class="grade">${esc(s.grade)}</div>
        <div class="row"><span class="lbl">${t('rhythm.score')}</span><span>${s.score}</span></div>
        <div class="row"><span class="lbl">${t('rhythm.maxCombo')}</span><span>${s.maxCombo}</span></div>
        <div class="row"><span class="lbl">${t('rhythm.accuracy')}</span><span>${(s.accuracyPermille / 10).toFixed(1)}%</span></div>
        <div class="row"><span class="lbl">${t('rhythm.grade.perfect')}</span><span>${view.counts.perfect}</span></div>
        <div class="row"><span class="lbl">${t('rhythm.grade.great')}</span><span>${view.counts.great}</span></div>
        <div class="row"><span class="lbl">${t('rhythm.grade.good')}</span><span>${view.counts.good}</span></div>
        <div class="row"><span class="lbl">${t('rhythm.grade.miss')}</span><span>${view.counts.miss}</span></div>`;
      if (lastStatus === 'playing') stopAudio();
    } else {
      settlementEl.style.display = 'none';
    }
    lastStatus = view.status;
    ($('rhythm-start') as HTMLButtonElement).disabled = view.status === 'playing';
  };

  return {
    update,
    dispose: () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      stopAudio();
      if (audioCtx) void audioCtx.close().catch(() => undefined);
      root.remove();
      style.remove();
      for (const h of hiddenShell) h.el.style.display = h.display;
    },
  };
}
