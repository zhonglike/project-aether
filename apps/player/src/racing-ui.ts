// G5 racing player HUD (2.3.0 U5): countdown, speed, lap/position,
// lap timing, next-checkpoint direction arrow, live standings and
// the settlement screen. Plain DOM overlay (same pattern as
// cards-ui.ts); renders exclusively from GameRuntime.racingView()
// — the HUD view model — and never reads core race state directly.
// Pause goes through GameRuntime.racingTogglePause() (the same
// session pause/resume the keyboard 'pause' action drives);
// respawn goes through GameRuntime.racingRespawnHuman() (session
// respawn API). Driving input is the U2 mapping (WASD / arrows =
// throttle/steer actions) handled by the runtime input path.
import type { GameRuntime } from '@aether/runtime';
import type { TranslateFn } from './rpg-ui.js';

type RacingView = NonNullable<ReturnType<GameRuntime['racingView']>>;

const CSS = `
#racing-ui { position: fixed; inset: 0; pointer-events: none; font-family: system-ui, sans-serif; color: #f2f2f2; z-index: 40; }
#racing-ui .panel { background: rgba(12,12,14,.88); border: 1px solid #3a3a40; border-radius: 10px; padding: 8px 12px; pointer-events: auto; }
#racing-main { position: absolute; top: 10px; left: 10px; min-width: 170px; }
#racing-position { font-size: 30px; font-weight: 700; line-height: 1.1; }
#racing-lap { font-size: 14px; color: #c9c9cf; }
#racing-speed { font-size: 22px; font-weight: 600; margin-top: 4px; }
#racing-speed .unit { font-size: 12px; color: #c9c9cf; font-weight: 400; }
#racing-times { position: absolute; left: 10px; bottom: 10px; font-size: 13px; display: flex; flex-direction: column; gap: 2px; }
#racing-times .row { display: flex; justify-content: space-between; gap: 16px; }
#racing-times .lbl { color: #c9c9cf; }
#racing-times .val { font-variant-numeric: tabular-nums; font-weight: 600; }
#racing-standings { position: absolute; top: 10px; right: 10px; min-width: 210px; font-size: 12px; }
#racing-standings .title { font-weight: 600; font-size: 13px; margin-bottom: 4px; }
#racing-standings .srow { display: flex; gap: 8px; padding: 2px 4px; border-radius: 4px; }
#racing-standings .srow.me { background: rgba(242,242,242,.14); font-weight: 600; }
#racing-standings .spos { width: 26px; }
#racing-standings .sname { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#racing-standings .sgap { color: #c9c9cf; font-variant-numeric: tabular-nums; }
#racing-next { position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%); text-align: center; font-size: 12px; }
#racing-arrow { width: 34px; height: 34px; margin: 0 auto; transition: transform .12s linear; }
#racing-next-dist { font-variant-numeric: tabular-nums; font-weight: 600; font-size: 13px; }
#racing-next-name { color: #c9c9cf; }
#racing-actions { position: absolute; right: 296px; bottom: 10px; display: flex; flex-direction: column; gap: 6px; align-items: stretch; }
#racing-ui button { background: #1c1c20; color: #f2f2f2; border: 1px solid #4a4a52; border-radius: 7px; padding: 7px 14px; cursor: pointer; font-size: 13px; pointer-events: auto; }
#racing-ui button:hover:not(:disabled) { background: #2c2c32; }
#racing-ui button:disabled { opacity: .45; cursor: default; }
#racing-hint { font-size: 11px; color: #c9c9cf; text-align: right; }
#racing-countdown { position: absolute; left: 50%; top: 32%; transform: translate(-50%,-50%); font-size: 110px; font-weight: 800; text-shadow: 0 2px 18px rgba(0,0,0,.7); }
#racing-paused { position: absolute; left: 50%; top: 22%; transform: translate(-50%,-50%); font-size: 26px; font-weight: 700; }
#racing-error { position: absolute; left: 50%; transform: translateX(-50%); bottom: 96px; color: #ffb3b3; font-size: 13px; }
#racing-results { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); min-width: 420px; max-width: 92vw; }
#racing-results .title { font-size: 22px; font-weight: 700; text-align: center; margin-bottom: 2px; }
#racing-results .subtitle { text-align: center; color: #c9c9cf; font-size: 13px; margin-bottom: 8px; }
#racing-results table { border-collapse: collapse; width: 100%; font-size: 13px; }
#racing-results th, #racing-results td { padding: 4px 8px; text-align: left; font-variant-numeric: tabular-nums; }
#racing-results tr.me td { background: rgba(242,242,242,.14); font-weight: 600; }
#racing-results .laps { color: #c9c9cf; font-size: 11px; }
`;

export interface RacingUi {
  update(view: RacingView): void;
  dispose(): void;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** steps -> m:ss.mmm (or ss.mmm under a minute). */
function fmtTime(steps: number | null, stepsPerSecond: number): string {
  if (steps === null) return '—';
  const totalMs = Math.round((steps / stepsPerSecond) * 1000);
  const m = Math.floor(totalMs / 60000);
  const s = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  const ss = String(s).padStart(2, '0');
  const mmm = String(ms).padStart(3, '0');
  return m > 0 ? `${m}:${ss}.${mmm}` : `${s}.${mmm}`;
}

export function mountRacingUi(runtime: GameRuntime, t: TranslateFn): RacingUi {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const root = document.createElement('div');
  root.id = 'racing-ui';
  root.innerHTML = `
    <div id="racing-main" class="panel">
      <div id="racing-position"></div>
      <div id="racing-lap"></div>
      <div id="racing-speed"></div>
    </div>
    <div id="racing-standings" class="panel"></div>
    <div id="racing-times" class="panel">
      <div class="row"><span class="lbl">${t('racing.lapTime')}</span><span class="val" id="racing-laptime">—</span></div>
      <div class="row"><span class="lbl">${t('racing.lastLap')}</span><span class="val" id="racing-lastlap">—</span></div>
      <div class="row"><span class="lbl">${t('racing.bestLap')}</span><span class="val" id="racing-bestlap">—</span></div>
    </div>
    <div id="racing-next" class="panel">
      <svg id="racing-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 L19 20 L12 15 L5 20 Z" fill="#f2f2f2"/></svg>
      <div id="racing-next-dist"></div>
      <div id="racing-next-name"></div>
    </div>
    <div id="racing-actions">
      <button id="racing-pause-btn">${t('racing.pause')}</button>
      <button id="racing-respawn-btn">${t('racing.respawn')}</button>
      <div id="racing-hint">${t('racing.controls')}</div>
    </div>
    <div id="racing-countdown" style="display:none"></div>
    <div id="racing-paused" class="panel" style="display:none">${t('racing.paused')}</div>
    <div id="racing-error"></div>
    <div id="racing-results" class="panel" style="display:none"></div>`;
  document.body.appendChild(root);
  const $ = (id: string) => root.querySelector<HTMLElement>(`#${id}`)!;

  let errorText = '';
  let lastStandingsSig = '';
  let lastResultsSig = '';
  const lastText = new Map<string, string>();
  const setText = (id: string, text: string): void => {
    if (lastText.get(id) === text) return;
    lastText.set(id, text);
    $(id).textContent = text;
  };

  const run = (p: Promise<string | null>): void => {
    void p.then((err) => { errorText = err ?? ''; }).catch((e) => { errorText = String(e); });
  };
  $('racing-pause-btn').addEventListener('click', () => run(runtime.racingTogglePause()));
  $('racing-respawn-btn').addEventListener('click', () => run(runtime.racingRespawnHuman()));

  function update(view: RacingView): void {
    const sps = view.stepsPerSecond;
    setText('racing-error', errorText);
    setText('racing-position', t('racing.position', { pos: view.position, total: view.totalRacers }));
    setText('racing-lap', t('racing.lap', { lap: view.lap, total: view.lapsRequired }));
    const speedHtml = `${Math.round(view.speedKmh)} <span class="unit">km/h</span>`;
    if (lastText.get('racing-speed') !== speedHtml) {
      lastText.set('racing-speed', speedHtml);
      $('racing-speed').innerHTML = speedHtml;
    }
    setText('racing-laptime', fmtTime(view.lapTimeSteps, sps));
    setText('racing-lastlap', fmtTime(view.lastLapSteps, sps));
    setText('racing-bestlap', fmtTime(view.bestLapSteps, sps));

    // Countdown big number, then a one-second GO flash.
    const countdownEl = $('racing-countdown');
    if (view.phase === 'countdown' || (view.phase === 'paused' && view.countdownLeft > 0)) {
      countdownEl.style.display = 'block';
      setText('racing-countdown', String(Math.max(1, Math.ceil(view.countdownLeft / sps))));
    } else if (view.phase === 'running' && view.raceStep <= sps) {
      countdownEl.style.display = 'block';
      setText('racing-countdown', t('racing.go'));
    } else {
      countdownEl.style.display = 'none';
    }
    $('racing-paused').style.display = view.phase === 'paused' ? 'block' : 'none';

    // Next-checkpoint direction: arrow rotated by driver-relative
    // bearing (CSS clockwise = driver's right), distance in metres.
    const arrow = $('racing-arrow');
    if (view.nextCheckpointBearingDeg !== null) {
      arrow.style.transform = `rotate(${view.nextCheckpointBearingDeg.toFixed(1)}deg)`;
      arrow.style.opacity = '1';
    } else {
      arrow.style.opacity = '.3';
    }
    setText('racing-next-dist', view.nextCheckpointDistanceM !== null ? `${Math.round(view.nextCheckpointDistanceM)} m` : '—');
    setText('racing-next-name', view.nextCheckpointId
      ? `${t('racing.nextCheckpoint')}: ${view.nextCheckpointId}`
      : t('racing.nextCheckpoint'));

    // Buttons reflect phase; respawn is meaningless before the
    // green light and after settlement.
    const pauseBtn = $('racing-pause-btn') as HTMLButtonElement;
    pauseBtn.textContent = view.phase === 'paused' ? t('racing.resume') : t('racing.pause');
    pauseBtn.disabled = view.phase === 'finished';
    ($('racing-respawn-btn') as HTMLButtonElement).disabled =
      view.phase !== 'running' && view.phase !== 'paused';

    // Live standings (rebuilt only when the ordering/gaps change).
    const standingsSig = JSON.stringify(view.standings.map((s) => [s.racerId, s.position, s.lap, s.finished, s.gapSteps]));
    if (standingsSig !== lastStandingsSig) {
      lastStandingsSig = standingsSig;
      const rows = view.standings.map((s) => {
        const gap = s.position === 1 ? '—' : `+${(s.gapSteps / sps).toFixed(1)}s`;
        const fin = s.finished ? ' ✓' : '';
        const ai = s.isAi ? ' · AI' : '';
        return `<div class="srow${s.racerId === view.humanRacerId ? ' me' : ''}"><span class="spos">P${s.position}</span><span class="sname">${esc(s.displayName)}${ai}${fin}</span><span>${t('racing.lap', { lap: s.lap, total: view.lapsRequired })}</span><span class="sgap">${gap}</span></div>`;
      }).join('');
      $('racing-standings').innerHTML = `<div class="title">${t('racing.standings')}</div>${rows}`;
    }

    // Settlement screen once results exist.
    const resultsEl = $('racing-results');
    if (view.phase === 'finished' && view.results) {
      const sig = JSON.stringify(view.results);
      if (sig !== lastResultsSig) {
        lastResultsSig = sig;
        const mine = view.results.find((r) => r.racerId === view.humanRacerId);
        const subtitle = mine && mine.position === 1
          ? t('racing.victory')
          : mine ? t('racing.finishedPos', { pos: mine.position }) : '';
        const body = view.results.map((r) => {
          const name = view.displayNames[r.racerId] ?? r.racerId;
          const total = r.finished ? fmtTime(r.totalSteps, sps) : t('racing.dnf');
          const laps = r.lapTimesSteps.map((v) => fmtTime(v, sps)).join(' · ');
          return `<tr${r.racerId === view.humanRacerId ? ' class="me"' : ''}><td>P${r.position}</td><td>${esc(name)}</td><td>${total}</td><td>${fmtTime(r.bestLapSteps, sps)}</td><td class="laps">${laps}</td></tr>`;
        }).join('');
        resultsEl.innerHTML = `<div class="title">${t('racing.results')}</div><div class="subtitle">${subtitle}</div>`
          + `<table><tr><th></th><th></th><th>${t('racing.totalTime')}</th><th>${t('racing.bestLap')}</th><th>${t('racing.lapTimes')}</th></tr>${body}</table>`;
      }
      resultsEl.style.display = 'block';
    } else {
      resultsEl.style.display = 'none';
    }
  }

  return {
    update,
    dispose(): void {
      root.remove();
      style.remove();
    },
  };
}
