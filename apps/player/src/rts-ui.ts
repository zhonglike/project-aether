// G8 RTS player HUD (2.3.0 U5): gold / base HP / wave progress,
// tower menu, placement preview (board grid + 3D range ring,
// legality from the core-consistent preview in the HUD view
// model), start-wave / pause controls, tower upgrade/sell, and
// the settlement screen with ledger accounting. Plain DOM
// overlay (same pattern as racing-ui.ts); renders exclusively
// from GameRuntime.rtsHudView() — buildRtsHudView over the
// session rtsView — and never reads core match state directly.
// Player operations go through the runtime's player-command
// interface (rtsBuild/rtsSell/rtsUpgrade/rtsStartWave/
// rtsTogglePause), which submits M0 commands; rejections surface
// the core message verbatim.
import type { GameRuntime } from '@aether/runtime';
import type { RtsHudView } from '@aether/rts';
import type { TranslateFn } from './rpg-ui.js';

const CSS = `
#rts-ui { position: fixed; inset: 0; pointer-events: none; font-family: system-ui, sans-serif; color: #f2f2f2; z-index: 40; }
#rts-ui .panel { background: rgba(12,12,14,.88); border: 1px solid #3a3a40; border-radius: 10px; padding: 8px 12px; pointer-events: auto; }
#rts-main { position: absolute; top: 10px; left: 10px; min-width: 190px; }
#rts-gold { font-size: 24px; font-weight: 700; line-height: 1.15; }
#rts-basehp { font-size: 14px; color: #c9c9cf; }
#rts-hpbar { height: 8px; background: #2a2a30; border-radius: 4px; margin: 4px 0 6px; overflow: hidden; }
#rts-hpfill { height: 100%; background: #57d977; }
#rts-wave { font-size: 14px; font-weight: 600; }
#rts-meta { font-size: 11px; color: #c9c9cf; margin-top: 2px; }
#rts-next { position: absolute; top: 10px; right: 10px; min-width: 210px; font-size: 12px; }
#rts-next .title { font-weight: 600; font-size: 13px; margin-bottom: 4px; }
#rts-next .row { display: flex; justify-content: space-between; gap: 14px; }
#rts-menu { position: absolute; left: 10px; bottom: 10px; display: flex; flex-direction: column; gap: 6px; max-width: 300px; }
#rts-menu .title { font-weight: 600; font-size: 13px; }
.rts-tower-btn { text-align: left; }
.rts-tower-btn.selected { outline: 2px solid #ffd34d; }
.rts-tower-btn .cost { float: right; font-weight: 700; }
.rts-tower-btn .sub { display: block; font-size: 11px; color: #c9c9cf; font-weight: 400; }
#rts-board-wrap { position: absolute; left: 50%; bottom: 10px; transform: translateX(-50%); text-align: center; }
#rts-board { display: block; margin: 0 auto 6px; border: 1px solid #4a4a52; border-radius: 6px; cursor: pointer; background: #17171b; }
#rts-place { display: flex; gap: 6px; align-items: center; justify-content: center; font-size: 12px; }
#rts-place input { width: 52px; background: #1c1c20; color: #f2f2f2; border: 1px solid #4a4a52; border-radius: 6px; padding: 5px 6px; }
#rts-preview-text { font-size: 12px; margin-top: 4px; min-height: 15px; }
#rts-preview-text.bad { color: #ffb3b3; }
#rts-preview-text.ok { color: #9fe8ae; }
#rts-actions { position: absolute; right: 10px; bottom: 10px; display: flex; flex-direction: column; gap: 6px; min-width: 210px; }
#rts-selected { font-size: 12px; }
#rts-ui button { background: #1c1c20; color: #f2f2f2; border: 1px solid #4a4a52; border-radius: 7px; padding: 7px 12px; cursor: pointer; font-size: 13px; pointer-events: auto; }
#rts-ui button:hover:not(:disabled) { background: #2c2c32; }
#rts-ui button:disabled { opacity: .45; cursor: default; }
#rts-hint { font-size: 11px; color: #c9c9cf; text-align: right; }
#rts-paused { position: absolute; left: 50%; top: 18%; transform: translate(-50%,-50%); font-size: 26px; font-weight: 700; }
#rts-error { position: absolute; left: 50%; transform: translateX(-50%); bottom: 300px; color: #ffb3b3; font-size: 13px; max-width: 80vw; text-align: center; }
#rts-settlement { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); min-width: 380px; max-width: 92vw; }
#rts-settlement .title { font-size: 24px; font-weight: 700; text-align: center; margin-bottom: 6px; }
#rts-settlement .row { display: flex; justify-content: space-between; gap: 20px; font-size: 13px; padding: 2px 0; }
#rts-settlement .lbl { color: #c9c9cf; }
`;

export interface RtsUi {
  update(view: RtsHudView): void;
  dispose(): void;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const TOWER_COLORS = ['#d9a441', '#6b8fc2', '#7fc4d9', '#b07fc2', '#7fc28a', '#c26b6b'];

export function mountRtsUi(runtime: GameRuntime, t: TranslateFn): RtsUi {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  // The generic player-shell HUD (quests/status/help/join) is
  // meaningless in an RTS scene and overlaps the RTS panels;
  // hide it while the RTS HUD is mounted, restore on dispose.
  const hiddenShell: { el: HTMLElement; display: string }[] = [];
  const hideShell = (el: HTMLElement | null): void => {
    if (!el) return;
    hiddenShell.push({ el, display: el.style.display });
    el.style.display = 'none';
  };
  for (const id of ['quests', 'inventory', 'status', 'help', 'prompt', 'objective', 'crosshair']) {
    hideShell(document.getElementById(id));
  }
  const joinBtn = document.getElementById('mp-join');
  let joinPanel: HTMLElement | null = joinBtn;
  while (joinPanel && joinPanel.parentElement !== document.body) joinPanel = joinPanel.parentElement;
  hideShell(joinPanel);
  const root = document.createElement('div');
  root.id = 'rts-ui';
  root.innerHTML = `
    <div id="rts-main" class="panel">
      <div id="rts-gold"></div>
      <div id="rts-basehp"></div>
      <div id="rts-hpbar"><div id="rts-hpfill"></div></div>
      <div id="rts-wave"></div>
      <div id="rts-meta"></div>
    </div>
    <div id="rts-next" class="panel"></div>
    <div id="rts-menu" class="panel"></div>
    <div id="rts-board-wrap" class="panel">
      <canvas id="rts-board" width="380" height="266"></canvas>
      <div id="rts-place">
        <label>${t('rts.cellX')} <input id="rts-cell-x" type="number" value="0" /></label>
        <label>${t('rts.cellY')} <input id="rts-cell-y" type="number" value="0" /></label>
        <button id="rts-build-btn">${t('rts.build')}</button>
      </div>
      <div id="rts-preview-text"></div>
    </div>
    <div id="rts-actions" class="panel">
      <div id="rts-selected"></div>
      <button id="rts-upgrade-btn">${t('rts.upgrade')}</button>
      <button id="rts-sell-btn">${t('rts.sell')}</button>
      <button id="rts-start-wave">${t('rts.startWave')}</button>
      <button id="rts-pause-btn">${t('rts.pause')}</button>
      <div id="rts-hint">${t('rts.controls')}</div>
    </div>
    <div id="rts-paused" class="panel" style="display:none">${t('rts.paused')}</div>
    <div id="rts-error"></div>
    <div id="rts-settlement" class="panel" style="display:none"></div>`;
  document.body.appendChild(root);
  const $ = (id: string) => root.querySelector<HTMLElement>(`#${id}`)!;
  const board = root.querySelector<HTMLCanvasElement>('#rts-board')!;
  const ctx = board.getContext('2d')!;

  let errorText = '';
  let selectedDefId = '';
  let selectedCell = 0;
  let selectedTowerId = '';
  let lastView: RtsHudView | null = null;
  let lastMenuSig = '';
  let lastNextSig = '';
  let lastSettlementSig = '';
  let lastPreviewKey = '';

  const run = (p: Promise<string | null>): void => {
    void p.then((err) => { errorText = err ?? ''; }).catch((e) => { errorText = String(e); });
  };

  const cellXY = (view: RtsHudView, cell: number): { x: number; y: number } => ({
    x: cell % view.map.width,
    y: Math.floor(cell / view.map.width),
  });

  function syncPreview(): void {
    if (!lastView) return;
    const key = `${selectedDefId}|${selectedCell}|${selectedTowerId}|${lastView.gold}|${lastView.pathVersion}|${lastView.towers.length}`;
    if (key === lastPreviewKey) return;
    lastPreviewKey = key;
    const tower = lastView.towers.find((tw) => tw.instanceId === selectedTowerId);
    if (tower) {
      runtime.rtsSetPreview(null, tower.cell);
      runtime.rtsSetRangeRing({ cell: tower.cell, range: tower.range, ok: null });
    } else if (selectedDefId) {
      runtime.rtsSetPreview(selectedDefId, selectedCell);
      const pv = lastView.rangePreview;
      const entry = lastView.towerMenu.find((m) => m.defId === selectedDefId);
      runtime.rtsSetRangeRing({
        cell: selectedCell,
        range: entry?.range ?? 0,
        ok: pv && pv.defId === selectedDefId && pv.cell === selectedCell
          ? pv.buildable && pv.affordable
          : null,
      });
    } else {
      runtime.rtsSetPreview(null, selectedCell);
      runtime.rtsSetRangeRing(null);
    }
  }

  function selectCell(cell: number): void {
    if (!lastView) return;
    selectedCell = cell;
    const { x, y } = cellXY(lastView, cell);
    ($('rts-cell-x') as HTMLInputElement).value = String(x);
    ($('rts-cell-y') as HTMLInputElement).value = String(y);
    const tower = lastView.towers.find((tw) => tw.cell === cell);
    selectedTowerId = tower ? tower.instanceId : '';
    lastPreviewKey = '';
    syncPreview();
    drawBoard(lastView);
    updatePanels(lastView);
  }

  board.addEventListener('click', (ev) => {
    if (!lastView) return;
    const rect = board.getBoundingClientRect();
    const px = (ev.clientX - rect.left) * (board.width / rect.width);
    const py = (ev.clientY - rect.top) * (board.height / rect.height);
    const cw = board.width / lastView.map.width;
    const ch = board.height / lastView.map.height;
    const x = Math.floor(px / cw);
    const y = Math.floor(py / ch);
    if (x < 0 || y < 0 || x >= lastView.map.width || y >= lastView.map.height) return;
    selectCell(y * lastView.map.width + x);
  });

  const onCoordInput = (): void => {
    if (!lastView) return;
    const x = Number(($('rts-cell-x') as HTMLInputElement).value);
    const y = Number(($('rts-cell-y') as HTMLInputElement).value);
    if (!Number.isInteger(x) || !Number.isInteger(y)) return;
    selectedCell = y * lastView.map.width + x;
    const tower = lastView.towers.find((tw) => tw.cell === selectedCell);
    selectedTowerId = tower ? tower.instanceId : '';
    lastPreviewKey = '';
    syncPreview();
    drawBoard(lastView);
    updatePanels(lastView);
  };
  $('rts-cell-x').addEventListener('input', onCoordInput);
  $('rts-cell-y').addEventListener('input', onCoordInput);

  $('rts-build-btn').addEventListener('click', () => {
    if (!selectedDefId) return;
    run(runtime.rtsBuild(selectedDefId, selectedCell).then((err) => {
      if (!err && lastView) {
        const tower = lastView.towers.find((tw) => tw.cell === selectedCell);
        if (tower) selectedTowerId = tower.instanceId;
      }
      return err;
    }));
  });
  $('rts-sell-btn').addEventListener('click', () => {
    if (!selectedTowerId) return;
    run(runtime.rtsSell(selectedTowerId).then((err) => {
      if (!err) selectedTowerId = '';
      return err;
    }));
  });
  $('rts-upgrade-btn').addEventListener('click', () => {
    if (!selectedTowerId) return;
    run(runtime.rtsUpgrade(selectedTowerId));
  });
  $('rts-start-wave').addEventListener('click', () => run(runtime.rtsStartWave()));
  $('rts-pause-btn').addEventListener('click', () => run(runtime.rtsTogglePause()));

  function drawBoard(view: RtsHudView): void {
    const { width: w, height: h } = view.map;
    const cw = board.width / w;
    const ch = board.height / h;
    const blocked = new Set(view.map.blockedCells);
    const spawns = new Set(view.map.spawnCells);
    const bases = new Set(view.map.baseCells);
    const path = new Set(view.pathCells);
    const previewCells = new Set(view.rangePreview?.cells ?? []);
    const towerByCell = new Map(view.towers.map((tw) => [tw.cell, tw]));
    const defIndex = new Map(view.towerMenu.map((m, i) => [m.defId, i]));
    ctx.clearRect(0, 0, board.width, board.height);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const cell = y * w + x;
        let fill = (x + y) % 2 === 0 ? '#232329' : '#1d1d22';
        if (path.has(cell)) fill = '#4a4232';
        if (blocked.has(cell)) fill = '#0e0e11';
        if (spawns.has(cell)) fill = '#2e6b3e';
        if (bases.has(cell)) fill = '#8a6d1f';
        if (previewCells.has(cell)) fill = view.rangePreview!.buildable && view.rangePreview!.affordable ? '#2c5c38' : '#6b2c2c';
        ctx.fillStyle = fill;
        ctx.fillRect(x * cw, y * ch, cw, ch);
        ctx.strokeStyle = 'rgba(255,255,255,.06)';
        ctx.strokeRect(x * cw + 0.5, y * ch + 0.5, cw - 1, ch - 1);
        const tower = towerByCell.get(cell);
        if (tower) {
          ctx.fillStyle = TOWER_COLORS[(defIndex.get(tower.defId) ?? 0) % TOWER_COLORS.length]!;
          const pad = Math.min(cw, ch) * 0.18;
          ctx.fillRect(x * cw + pad, y * ch + pad, cw - pad * 2, ch - pad * 2);
          if (tower.level > 0) {
            ctx.fillStyle = '#fff';
            ctx.font = `bold ${Math.max(9, Math.min(cw, ch) * 0.5)}px system-ui`;
            ctx.textAlign = 'center';
            ctx.fillText(String(tower.level), x * cw + cw / 2, y * ch + ch / 2 + 4);
          }
        }
      }
    }
    for (const e of view.enemies) {
      if (e.state !== 'alive') continue;
      const cx = (e.x + 0.5) * cw;
      const cy = (e.y + 0.5) * ch;
      ctx.fillStyle = '#e05252';
      ctx.beginPath();
      ctx.arc(cx, cy, Math.min(cw, ch) * 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#57d977';
      ctx.fillRect(cx - cw * 0.35, cy - ch * 0.48, cw * 0.7 * e.hpFraction, 2.5);
    }
    // Selected cell outline.
    const sx = selectedCell % w;
    const sy = Math.floor(selectedCell / w);
    if (sx >= 0 && sy >= 0 && sy < h) {
      ctx.strokeStyle = '#ffd34d';
      ctx.lineWidth = 2;
      ctx.strokeRect(sx * cw + 1, sy * ch + 1, cw - 2, ch - 2);
      ctx.lineWidth = 1;
    }
  }

  function updatePanels(view: RtsHudView): void {
    // Tower menu.
    const menuSig = JSON.stringify(view.towerMenu.map((m) => [m.defId, m.affordable])) + selectedDefId + view.phase;
    if (menuSig !== lastMenuSig) {
      lastMenuSig = menuSig;
      const rows = view.towerMenu.map((m, i) => {
        const sel = m.defId === selectedDefId ? ' selected' : '';
        const dis = !m.affordable || !view.canBuild ? ' disabled' : '';
        return `<button class="rts-tower-btn${sel}" data-def="${esc(m.defId)}"${dis}>`
          + `<span style="color:${TOWER_COLORS[i % TOWER_COLORS.length]}">■</span> ${esc(m.name)}`
          + `<span class="cost">${m.cost}</span>`
          + `<span class="sub">${t('rts.damage')} ${m.damage} · ${t('rts.range')} ${m.range} · DPS ${m.dps.toFixed(1)} · ${t('rts.maxLevel')} ${m.maxLevel}${m.affordable ? '' : ` · ${t('rts.unaffordable')}`}</span></button>`;
      }).join('');
      $('rts-menu').innerHTML = `<div class="title">${t('rts.towerMenu')}</div>${rows}`;
      for (const btn of $('rts-menu').querySelectorAll<HTMLButtonElement>('.rts-tower-btn')) {
        btn.addEventListener('click', () => {
          selectedDefId = btn.dataset['def'] ?? '';
          selectedTowerId = '';
          lastMenuSig = '';
          lastPreviewKey = '';
          syncPreview();
          if (lastView) { drawBoard(lastView); updatePanels(lastView); }
        });
      }
    }
    // Next wave + progress.
    const w = view.wave;
    const nextSig = JSON.stringify([w, view.nextWave?.waveIndex, view.phase]);
    if (nextSig !== lastNextSig) {
      lastNextSig = nextSig;
      const groups = (view.nextWave?.groups ?? []).map((g) =>
        `<div class="row"><span>${esc(g.enemyId)} ×${g.count}</span><span>HP ${g.hp}</span></div>`).join('');
      $('rts-next').innerHTML = `<div class="title">${t('rts.waveProgress')}</div>`
        + `<div class="row"><span>${t('rts.alive')}</span><span>${w.alive}</span></div>`
        + `<div class="row"><span>${t('rts.killed')}</span><span>${w.killedThisWave}</span></div>`
        + `<div class="row"><span>${t('rts.leaked')}</span><span>${w.leakedThisWave}</span></div>`
        + `<div class="row"><span>${t('rts.remaining')}</span><span>${w.remaining ?? '—'}</span></div>`
        + (view.nextWave ? `<div class="title" style="margin-top:6px">${t('rts.nextWave')} ${view.nextWave.waveIndex + 1} (${view.nextWave.totalEnemies})</div>${groups}` : '');
    }
    // Selected tower + buttons.
    const tower = view.towers.find((tw) => tw.instanceId === selectedTowerId);
    $('rts-selected').innerHTML = tower
      ? `${esc(tower.defId)} · ${t('rts.level')} ${tower.level}/${tower.maxLevel} · ${t('rts.damage')} ${tower.damage} · ${t('rts.range')} ${tower.range}<br/>`
        + `${t('rts.upgradeCost')}: ${tower.upgradeCost ?? t('rts.maxLevel')} · ${t('rts.refund')}: ${tower.sellRefund}`
      : t('rts.noTowerSelected');
    const upgradeBtn = $('rts-upgrade-btn') as HTMLButtonElement;
    upgradeBtn.disabled = !tower || tower.upgradeCost === null || !tower.upgradeAffordable || !view.canBuild;
    upgradeBtn.textContent = tower && tower.upgradeCost !== null
      ? `${t('rts.upgrade')} (${tower.upgradeCost})`
      : t('rts.upgrade');
    const sellBtn = $('rts-sell-btn') as HTMLButtonElement;
    sellBtn.disabled = !tower || !view.canBuild;
    sellBtn.textContent = tower ? `${t('rts.sell')} (+${tower.sellRefund})` : t('rts.sell');
    ($('rts-start-wave') as HTMLButtonElement).disabled = !view.canStartWave;
    const pauseBtn = $('rts-pause-btn') as HTMLButtonElement;
    pauseBtn.textContent = view.phase === 'paused' ? t('rts.resume') : t('rts.pause');
    pauseBtn.disabled = view.phase === 'won' || view.phase === 'lost';
    // Placement preview text + build button.
    const pv = view.rangePreview;
    const previewEl = $('rts-preview-text');
    const buildBtn = $('rts-build-btn') as HTMLButtonElement;
    if (tower) {
      previewEl.textContent = '';
      previewEl.className = '';
      buildBtn.disabled = true;
    } else if (pv && pv.defId === selectedDefId && pv.cell === selectedCell) {
      if (!pv.buildable) {
        previewEl.textContent = pv.blockedReason ?? t('rts.previewBlocked');
        previewEl.className = 'bad';
        buildBtn.disabled = true;
      } else if (!pv.affordable) {
        previewEl.textContent = t('rts.unaffordable');
        previewEl.className = 'bad';
        buildBtn.disabled = true;
      } else {
        previewEl.textContent = `${t('rts.previewLegal')} · ${t('rts.range')} ${pv.range}`;
        previewEl.className = 'ok';
        buildBtn.disabled = !view.canBuild;
      }
    } else {
      previewEl.textContent = selectedDefId ? t('rts.selectCell') : '';
      previewEl.className = '';
      buildBtn.disabled = true;
    }
  }

  function update(view: RtsHudView): void {
    lastView = view;
    if (!selectedDefId && view.towerMenu[0]) {
      selectedDefId = view.towerMenu[0].defId;
      // Default placement cell: first buildable cell near the path.
      const pathSet = new Set(view.pathCells);
      const blocked = new Set([...view.map.blockedCells, ...view.map.spawnCells, ...view.map.baseCells]);
      const candidate = view.pathCells.find((c) => !blocked.has(c)) ?? 0;
      selectedCell = candidate;
      const { x, y } = cellXY(view, selectedCell);
      ($('rts-cell-x') as HTMLInputElement).value = String(x);
      ($('rts-cell-y') as HTMLInputElement).value = String(y);
      void pathSet;
    }
    if (selectedTowerId && !view.towers.some((tw) => tw.instanceId === selectedTowerId)) selectedTowerId = '';
    syncPreview();
    $('rts-error').textContent = errorText;
    $('rts-gold').textContent = `${t('rts.gold')} ${view.gold}`;
    $('rts-basehp').textContent = `${t('rts.baseHp')} ${view.baseHp}/${view.baseHpMax}`;
    ($('rts-hpfill') as HTMLElement).style.width = `${view.baseHpMax > 0 ? Math.max(0, Math.min(100, (view.baseHp / view.baseHpMax) * 100)) : 0}%`;
    $('rts-wave').textContent = `${t('rts.wave', { n: view.wave.waveNumber, total: view.wave.totalWaves })} · ${t(`rts.phase.${view.phase}`)}`;
    $('rts-meta').textContent = `${t('rts.step')} ${view.step} · ${t('rts.pathVersion')} ${view.pathVersion} · ${view.matchHash.slice(0, 8)}`;
    $('rts-paused').style.display = view.phase === 'paused' ? 'block' : 'none';
    drawBoard(view);
    updatePanels(view);
    // Settlement screen.
    const sEl = $('rts-settlement');
    if (view.settlement) {
      const s = view.settlement;
      const sig = JSON.stringify(s);
      if (sig !== lastSettlementSig) {
        lastSettlementSig = sig;
        const row = (lbl: string, val: string | number | null): string =>
          `<div class="row"><span class="lbl">${lbl}</span><span>${val ?? '—'}</span></div>`;
        sEl.innerHTML = `<div class="title">${s.outcome === 'won' ? t('rts.victory') : t('rts.defeat')}</div>`
          + row(t('rts.wavesCleared'), `${s.wavesCleared}/${s.totalWaves}`)
          + row(t('rts.kills'), s.kills)
          + row(t('rts.leaks'), s.leaks)
          + row(t('rts.killRewards'), s.killRewards)
          + row(t('rts.waveBonuses'), s.waveBonuses)
          + row(t('rts.buildSpend'), s.buildSpend)
          + row(t('rts.upgradeSpend'), s.upgradeSpend)
          + row(t('rts.sellRefunds'), s.sellRefunds)
          + row(t('rts.finalGold'), s.finalGold)
          + row(t('rts.baseHp'), `${s.baseHp}/${s.baseHpMax}`)
          + row(t('rts.towersStanding'), s.towersStanding)
          + row(t('rts.step'), s.stepsElapsed);
      }
      sEl.style.display = 'block';
    } else {
      sEl.style.display = 'none';
    }
  }

  return {
    update,
    dispose(): void {
      runtime.rtsSetPreview(null, 0);
      runtime.rtsSetRangeRing(null);
      for (const { el, display } of hiddenShell) el.style.display = display;
      root.remove();
      style.remove();
    },
  };
}
