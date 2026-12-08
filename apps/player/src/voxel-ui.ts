// G6 voxel player HUD (2.3.0 U5): observer position/chunk,
// streaming residency (resident / loading / meshing counts),
// budget readouts (step ms, mesh mean/p95), raycast target
// info, objective progress (mine/place/reach), block palette
// hotbar (number keys / wheel / click), mine & place actions,
// and the settlement screen once every objective completes.
// Plain DOM overlay (same pattern as rts-ui.ts); renders
// exclusively from GameRuntime.voxelHudView() —
// buildVoxelHudView over the session voxelView — and never
// reads core world state directly. Mine/place go through the
// runtime's HUD command path (voxelMineTarget /
// voxelPlaceTarget → voxel.sessionStep M0 batch); block
// selection goes through voxelSetSelectedBlock (session
// state, not authoritative). Rejections surface the core
// message verbatim.
import type { GameRuntime } from '@aether/runtime';
import type { VoxelHudView } from '@aether/voxel';
import type { TranslateFn } from './rpg-ui.js';

const CSS = `
#toast { display: none !important; }
#voxel-ui { position: fixed; inset: 0; pointer-events: none; font-family: system-ui, sans-serif; color: #f2f2f2; z-index: 40; }
#voxel-ui .panel { background: rgba(12,12,14,.88); border: 1px solid #3a3a40; border-radius: 10px; padding: 8px 12px; pointer-events: auto; }
#voxel-main { position: absolute; top: 10px; left: 10px; min-width: 230px; }
#voxel-pos { font-size: 15px; font-weight: 700; line-height: 1.3; }
#voxel-chunk { font-size: 12px; color: #c9c9cf; }
#voxel-stream { font-size: 12px; margin-top: 4px; }
#voxel-budgets { font-size: 11px; color: #c9c9cf; margin-top: 2px; }
#voxel-objectives { position: absolute; top: 10px; right: 10px; min-width: 240px; font-size: 12px; }
#voxel-objectives .title { font-weight: 600; font-size: 13px; margin-bottom: 4px; }
.voxel-obj { margin: 4px 0; }
.voxel-obj .row { display: flex; justify-content: space-between; gap: 14px; }
.voxel-obj .bar { height: 6px; background: #2a2a30; border-radius: 3px; margin-top: 2px; overflow: hidden; }
.voxel-obj .fill { height: 100%; background: #57d977; }
.voxel-obj.done .lbl { color: #9fe8ae; }
#voxel-crosshair { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); font-size: 22px; font-weight: 300; color: rgba(255,255,255,.85); text-shadow: 0 0 4px rgba(0,0,0,.8); }
#voxel-target { position: absolute; left: 50%; top: calc(50% + 26px); transform: translateX(-50%); font-size: 12px; text-align: center; min-width: 200px; }
#voxel-target .name { font-size: 14px; font-weight: 700; }
#voxel-hotbar-wrap { position: absolute; left: 50%; bottom: 10px; transform: translateX(-50%); text-align: center; }
#voxel-hotbar { display: flex; gap: 4px; justify-content: center; }
.voxel-slot { width: 52px; padding: 4px 2px 3px; border: 1px solid #4a4a52; border-radius: 7px; background: #1c1c20; cursor: pointer; pointer-events: auto; }
.voxel-slot.selected { outline: 2px solid #ffd34d; }
.voxel-slot .swatch { width: 22px; height: 22px; margin: 0 auto 2px; border-radius: 4px; border: 1px solid rgba(255,255,255,.25); }
.voxel-slot .nm { font-size: 9px; line-height: 1.1; color: #c9c9cf; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.voxel-slot .key { font-size: 9px; color: #8a8a92; }
#voxel-actions { display: flex; gap: 6px; justify-content: center; margin-top: 6px; }
#voxel-ui button { background: #1c1c20; color: #f2f2f2; border: 1px solid #4a4a52; border-radius: 7px; padding: 7px 12px; cursor: pointer; font-size: 13px; pointer-events: auto; }
#voxel-ui button:hover:not(:disabled) { background: #2c2c32; }
#voxel-ui button:disabled { opacity: .45; cursor: default; }
#voxel-controls { font-size: 11px; color: #c9c9cf; margin-top: 4px; }
#voxel-error { position: absolute; left: 50%; transform: translateX(-50%); bottom: 150px; color: #ffb3b3; font-size: 13px; max-width: 80vw; text-align: center; }
#voxel-settlement { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); min-width: 380px; max-width: 92vw; }
#voxel-settlement .title { font-size: 24px; font-weight: 700; text-align: center; margin-bottom: 6px; }
#voxel-settlement .row { display: flex; justify-content: space-between; gap: 20px; font-size: 13px; padding: 2px 0; }
#voxel-settlement .lbl { color: #c9c9cf; }
`;

export interface VoxelUi {
  update(view: VoxelHudView): void;
  dispose(): void;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function mountVoxelUi(runtime: GameRuntime, t: TranslateFn): VoxelUi {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  // The generic player-shell HUD (quests/status/help/join) is
  // meaningless in a voxel scene and overlaps the voxel
  // panels; hide it while the voxel HUD is mounted, restore
  // on dispose (same pattern as rts-ui).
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
  root.id = 'voxel-ui';
  root.innerHTML = `
    <div id="voxel-main" class="panel">
      <div id="voxel-pos"></div>
      <div id="voxel-chunk"></div>
      <div id="voxel-stream"></div>
      <div id="voxel-budgets"></div>
    </div>
    <div id="voxel-objectives" class="panel"></div>
    <div id="voxel-crosshair">+</div>
    <div id="voxel-target" class="panel"></div>
    <div id="voxel-hotbar-wrap" class="panel">
      <div id="voxel-hotbar"></div>
      <div id="voxel-actions">
        <button id="voxel-mine-btn">${t('voxel.mine')}</button>
        <button id="voxel-place-btn">${t('voxel.place')}</button>
      </div>
      <div id="voxel-controls">${t('voxel.controls')}</div>
    </div>
    <div id="voxel-error"></div>
    <div id="voxel-settlement" class="panel" style="display:none"></div>`;
  document.body.appendChild(root);
  const $ = (id: string) => root.querySelector<HTMLElement>(`#${id}`)!;

  let errorText = '';
  let lastView: VoxelHudView | null = null;
  let lastHotbarSig = '';
  let lastObjectivesSig = '';
  let lastSettlementSig = '';

  const run = (p: Promise<string | null>): void => {
    void p.then((err) => { errorText = err ?? ''; }).catch((e) => { errorText = String(e); });
  };

  $('voxel-mine-btn').addEventListener('click', () => run(runtime.voxelMineTarget()));
  $('voxel-place-btn').addEventListener('click', () => run(runtime.voxelPlaceTarget()));

  const selectIndex = (index: number): void => {
    if (!lastView || lastView.palette.length === 0) return;
    const n = lastView.palette.length;
    const entry = lastView.palette[((index % n) + n) % n]!;
    runtime.voxelSetSelectedBlock(entry.id);
    lastHotbarSig = '';
  };
  const selectedIndex = (): number => {
    if (!lastView) return 0;
    const i = lastView.palette.findIndex((p) => p.selected);
    return i >= 0 ? i : 0;
  };
  const onKeyDown = (ev: KeyboardEvent): void => {
    if (!lastView || ev.repeat) return;
    const m = /^Digit([0-9])$/.exec(ev.code);
    if (!m) return;
    const digit = Number(m[1]);
    selectIndex(digit === 0 ? 9 : digit - 1);
  };
  const onWheel = (ev: WheelEvent): void => {
    if (!lastView || lastView.palette.length === 0) return;
    selectIndex(selectedIndex() + (ev.deltaY > 0 ? 1 : -1));
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('wheel', onWheel, { passive: true });

  function updateHotbar(view: VoxelHudView): void {
    const sig = view.palette.map((p) => `${p.id}:${p.selected ? 1 : 0}`).join('|');
    if (sig === lastHotbarSig) return;
    lastHotbarSig = sig;
    $('voxel-hotbar').innerHTML = view.palette.map((p, i) => `
      <button class="voxel-slot${p.selected ? ' selected' : ''}" data-block="${p.id}" title="${esc(p.name)}">
        <div class="swatch" style="background:${esc(p.color)}"></div>
        <div class="nm">${esc(p.name)}</div>
        <div class="key">${i < 9 ? i + 1 : i === 9 ? 0 : ''}</div>
      </button>`).join('');
    for (const btn of $('voxel-hotbar').querySelectorAll<HTMLButtonElement>('.voxel-slot')) {
      btn.addEventListener('click', () => {
        runtime.voxelSetSelectedBlock(Number(btn.dataset['block']));
        lastHotbarSig = '';
      });
    }
  }

  function updateObjectives(view: VoxelHudView): void {
    const sig = JSON.stringify(view.objectives.map((o) => [o.id, o.progress, o.done]));
    if (sig === lastObjectivesSig) return;
    lastObjectivesSig = sig;
    const rows = view.objectives.map((o) => {
      const extra = o.beacon
        ? `<div class="row"><span>${t('voxel.beacon', { x: o.beacon.x, y: o.beacon.y, z: o.beacon.z })}</span><span>${o.done && o.completedStep !== null ? t('voxel.completedAt', { n: o.completedStep }) : ''}</span></div>`
        : (o.done && o.completedStep !== null
          ? `<div class="row"><span></span><span>${t('voxel.completedAt', { n: o.completedStep })}</span></div>`
          : '');
      return `<div class="voxel-obj${o.done ? ' done' : ''}">`
        + `<div class="row"><span class="lbl">${esc(o.label)}</span><span>${o.progress}/${o.target}</span></div>`
        + `<div class="bar"><div class="fill" style="width:${Math.round(o.fraction * 100)}%"></div></div>${extra}</div>`;
    }).join('');
    $('voxel-objectives').innerHTML = `<div class="title">${t('voxel.objectives')} · ${t('voxel.objectivesDone', { done: view.objectivesComplete, total: view.objectivesTotal })}</div>${rows}`;
    $('voxel-objectives').style.display = view.objectivesTotal > 0 ? 'block' : 'none';
  }

  function update(view: VoxelHudView): void {
    lastView = view;
    const o = view.observer;
    $('voxel-pos').textContent = t('voxel.position', { x: o.blockX, y: o.blockY, z: o.blockZ });
    $('voxel-chunk').textContent = `${t('voxel.chunk', { cx: o.chunk.cx, cy: o.chunk.cy, cz: o.chunk.cz })} · ${t('voxel.step', { n: view.step })}`;
    const s = view.streaming;
    $('voxel-stream').textContent = `${t('voxel.streaming')}: ${t('voxel.resident')} ${s.residentChunks}`
      + ` · ${t('voxel.loading')} ${s.loadingChunks} · ${t('voxel.meshing')} ${s.meshingChunks}`
      + ` · ${t('voxel.meshed')} ${s.meshedChunks} · ${t('voxel.edited')} ${s.editedChunks} · ${t('voxel.faces')} ${s.totalFaces}`;
    const b = view.budgets;
    $('voxel-budgets').textContent = `${t('voxel.budgets')}: ${t('voxel.stepMs', { ms: b.lastStepMs === null ? '—' : b.lastStepMs.toFixed(2) })}`
      + ` · ${t('voxel.meshMs', { mean: b.meshMsMean.toFixed(2), p95: b.meshMsP95.toFixed(2) })}`;
    // Target info (the 3D highlight box is render-synced by
    // the session; this panel names what is highlighted).
    const tg = view.target;
    $('voxel-target').innerHTML = tg
      ? `<div class="name"><span style="color:${esc(tg.block.color)}">■</span> ${esc(tg.block.name)}</div>`
        + `<div>${t('voxel.target')} (${tg.x}, ${tg.y}, ${tg.z}) · ${t('voxel.distance', { d: tg.distance.toFixed(1) })}</div>`
        + `<div>${t('voxel.placeAt', { x: tg.placeX, y: tg.placeY, z: tg.placeZ })} · ${t('voxel.selected')} ${esc(view.selectedBlock.name)}</div>`
      : `<div>${t('voxel.noTarget')} · ${t('voxel.selected')} ${esc(view.selectedBlock.name)}</div>`;
    ($('voxel-mine-btn') as HTMLButtonElement).disabled = !tg;
    ($('voxel-place-btn') as HTMLButtonElement).disabled = !tg;
    $('voxel-error').textContent = errorText
      || (view.recentRejections.length > 0
        ? `${view.recentRejections[view.recentRejections.length - 1]!.code}: ${view.recentRejections[view.recentRejections.length - 1]!.message}`
        : '');
    updateHotbar(view);
    updateObjectives(view);
    // Settlement screen: shown once every objective completed
    // (view.settled latches in the tracker; the screen is a
    // pure function of the settled view).
    const sEl = $('voxel-settlement');
    // The settlement screen replaces the aiming aids: hide
    // the target panel and crosshair so they never overlap it.
    $('voxel-target').style.display = view.settled ? 'none' : 'block';
    $('voxel-crosshair').style.display = view.settled ? 'none' : 'block';
    if (view.settled) {
      const sig = JSON.stringify([view.settledStep, view.objectives.map((x) => [x.id, x.progress, x.completedStep])]);
      if (sig !== lastSettlementSig) {
        lastSettlementSig = sig;
        const row = (lbl: string, val: string): string =>
          `<div class="row"><span class="lbl">${lbl}</span><span>${val}</span></div>`;
        sEl.innerHTML = `<div class="title">${t('voxel.settledTitle')}</div>`
          + row(t('voxel.objectives'), t('voxel.objectivesDone', { done: view.objectivesComplete, total: view.objectivesTotal }))
          + row(t('voxel.settledStep', { n: view.settledStep ?? '—' }), '')
          + view.objectives.map((x) => row(esc(x.label), `${x.progress}/${x.target}${x.completedStep !== null ? ` · ${t('voxel.completedAt', { n: x.completedStep })}` : ''}`)).join('')
          + row(t('voxel.edited'), String(view.streaming.editedChunks))
          + row(t('voxel.step', { n: view.step }), '');
      }
      sEl.style.display = 'block';
    } else {
      sEl.style.display = 'none';
    }
  }

  return {
    update,
    dispose(): void {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', onWheel);
      for (const { el, display } of hiddenShell) el.style.display = display;
      root.remove();
      style.remove();
    },
  };
}
