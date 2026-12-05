// Aether Player shell (M6): standalone runtime host. Loads bundled scene
// JSON, runs GameRuntime + ThreeBackend, DOM HUD, keyboard/mouse input,
// localStorage saves, scene switching. No editor/backend dependency.
import { ThreeBackend } from '@aether/renderer';
import {
  GameRuntime, InputSource, AudioEngine,
  type InputFrame, type SaveStorage,
} from '@aether/runtime';
import type { SceneData } from '@aether/engine-core';
import { captureScreenshot, downloadBytes, type ScreenshotResult } from './screenshot.js';
import { PlayerMultiplayer, mountJoinUi } from './multiplayer.js';

const ITEM_NAMES: Record<string, string> = { crystal: '水晶', medal: '徽章' };

class LocalSaveStorage implements SaveStorage {
  read(slot: string): string | null { return localStorage.getItem(`aether-save-${slot}`); }
  write(slot: string, data: string): void { localStorage.setItem(`aether-save-${slot}`, data); }
  remove(slot: string): void { localStorage.removeItem(`aether-save-${slot}`); }
}

const $ = (id: string) => document.getElementById(id)!;

async function fetchScene(id: string): Promise<SceneData> {
  const res = await fetch(`scenes/${id}.json`);
  if (!res.ok) throw new Error(`scene ${id}: HTTP ${res.status}`);
  return (await res.json()) as SceneData;
}

async function main(): Promise<void> {
  const container = $('game');
  const canvas = document.createElement('canvas');
  container.appendChild(canvas);

  const backend = new ThreeBackend();
  await backend.init(canvas);
  const resize = () => backend.resize(window.innerWidth, window.innerHeight);
  window.addEventListener('resize', resize);
  resize();

  const runtime = new GameRuntime();
  const storage = new LocalSaveStorage();
  const input = new InputSource();
  const sceneCache = new Map<string, SceneData>();
  const loadSceneById = async (id: string, keepState: boolean) => {
    let scene = sceneCache.get(id);
    if (!scene) {
      scene = await fetchScene(id);
      sceneCache.set(id, scene);
    }
    await runtime.load(structuredClone(scene), { keepState });
  };
  await loadSceneById('scene1', false);
  $('loading').style.display = 'none';

  // M34: multiplayer join-by-address (WebSocket to a Core Host session).
  // toast is defined below; the closure resolves it at call time.
  const mp = new PlayerMultiplayer(runtime, (text) => toast(text));
  mountJoinUi((address, name) => mp.join(address, name));

  // Audio: init on first user gesture (browser policy).
  let audioReady = false;
  const initAudio = () => {
    if (audioReady) return;
    audioReady = true;
    try {
      const engine = new AudioEngine();
      engine.init();
      runtime.audio = engine;
    } catch { /* audio unavailable: gameplay continues silently */ }
  };
  window.addEventListener('pointerdown', initAudio, { once: false });
  window.addEventListener('keydown', initAudio, { once: false });

  // Input: keyboard + mouse drag look + pointer lock on canvas click.
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') e.preventDefault();
    input.keyDown(e.code);
  });
  window.addEventListener('keyup', (e) => input.keyUp(e.code));
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    if (runtime.phase === 'running' && document.pointerLockElement !== canvas) {
      canvas.requestPointerLock?.();
    }
  });
  window.addEventListener('pointerup', () => { dragging = false; });
  window.addEventListener('pointermove', (e) => {
    const sens = 0.0028;
    if (document.pointerLockElement === canvas) {
      input.addLook(e.movementX * sens, e.movementY * sens);
    } else if (dragging) {
      input.addLook((e.clientX - lastX) * sens, (e.clientY - lastY) * sens);
      lastX = e.clientX;
      lastY = e.clientY;
    }
  });

  // Pause menu.
  const pauseEl = $('pause');
  const showPause = (show: boolean) => { pauseEl.style.display = show ? 'flex' : 'none'; };
  $('btn-resume').addEventListener('click', () => { runtime.resume(); showPause(false); });
  $('btn-save').addEventListener('click', () => {
    try { runtime.save(storage); toast('进度已保存'); }
    catch (err) { toast(`保存失败：${err instanceof Error ? err.message : String(err)}`); }
  });
  $('btn-load').addEventListener('click', async () => {
    try {
      const raw = storage.read('slot1') ?? storage.read('slot1.tmp');
      if (!raw) { toast('没有存档'); return; }
      const sceneId = (JSON.parse(raw) as { sceneId: string }).sceneId;
      if (sceneId !== runtime.sceneId) await loadSceneById(sceneId, false);
      runtime.loadSave(storage);
      runtime.resume();
      showPause(false);
      toast('进度已读取');
    } catch (err) {
      toast(`读取失败：${err instanceof Error ? err.message : String(err)}`);
    }
  });
  $('btn-restart').addEventListener('click', async () => {
    await runtime.restart();
    showPause(false);
    toast('已重新开始');
  });

  // F9 screenshot export (pause menu button + F2).
  const takenNames = new Set<string>();
  let lastScreenshot: ScreenshotResult | null = null;
  const takeScreenshot = (capture: () => string = () => backend.screenshot()): ScreenshotResult => {
    const result = captureScreenshot(capture, runtime.sceneId, takenNames, downloadBytes);
    lastScreenshot = result;
    if (result.ok) toast(`截图已保存：${result.filename}（${result.width}×${result.height}）`);
    else toast(`截图失败：${result.error}`);
    return result;
  };
  $('btn-screenshot').addEventListener('click', () => takeScreenshot());
  window.addEventListener('keydown', (e) => {
    if (e.code === 'F2') { e.preventDefault(); takeScreenshot(); }
  });
  (window as unknown as Record<string, unknown>)['__aetherPlayerScreenshot'] = {
    capture: () => takeScreenshot(),
    captureBroken: () => takeScreenshot(() => ''),
    last: () => lastScreenshot,
  };

  let toastTimer = 0;
  function toast(text: string): void {
    const el = $('toast');
    el.textContent = text;
    el.style.display = 'block';
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { el.style.display = 'none'; }, 3200);
  }

  // ?auto=1: scripted demo walk (headless verification / attract mode).
  // ?speed=N multiplies simulated time (headless SwiftShader renders few
  // frames; speed lets the auto walk complete within the time budget).
  const qs = new URLSearchParams(location.search);
  const auto = qs.get('auto') === '1';
  const speed = Math.max(1, Math.min(30, Number(qs.get('speed') ?? 1) || 1));
  const autoTarget = { x: 10, z: 5 }; // crystal-2
  let autoInteracted = false;

  let last = performance.now();
  let switching = false;
  const loop = (now: number) => {
    requestAnimationFrame(loop);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;

    let frameInput: InputFrame = input.poll();
    if (auto && runtime.player) {
      // Deterministic attract mode: fixed sim steps per rAF frame so
      // headless verification (few rendered frames) still completes the walk.
      for (let i = 0; i < 300; i++) {
        const p = runtime.player.position;
        const dist = Math.hypot(autoTarget.x - p.x, autoTarget.z - p.z);
        let stepInput: InputFrame;
        if (dist > 1.6) {
          const desired = Math.atan2(-(autoTarget.x - p.x), -(autoTarget.z - p.z));
          let diff = runtime.player.yaw - desired;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          stepInput = { held: new Set(['moveForward']), pressed: new Set(), lookYaw: diff, lookPitch: 0 };
        } else if (!autoInteracted) {
          autoInteracted = true;
          stepInput = { held: new Set(['interact']), pressed: new Set(['interact']), lookYaw: 0, lookPitch: 0 };
        } else {
          stepInput = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
        }
        runtime.step(1 / 60, stepInput);
      }
      frameInput = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
    }

    for (let i = 0; i < speed; i++) {
      runtime.step(dt, i === 0 ? frameInput : { ...frameInput, pressed: new Set(), lookYaw: 0, lookPitch: 0 });
    }
    mp.afterStep(frameInput);
    if (runtime.phase === 'paused') showPause(true);

    // Events → HUD toasts.
    for (const ev of runtime.events.splice(0)) {
      if (ev.type === 'pickup') toast(`获得 ${ITEM_NAMES[ev.itemId] ?? ev.itemId} ×${ev.count}`);
      else if (ev.type === 'questComplete') toast(`任务完成：${ev.title}`);
      else if (ev.type === 'message') toast(ev.text);
      else if (ev.type === 'npcTalk') toast(`${ev.displayName}：桥对岸有颗水晶，小心河边的路。`);
    }

    // Scene switch.
    if (runtime.pendingSceneSwitch && !switching) {
      switching = true;
      const target = runtime.pendingSceneSwitch;
      void loadSceneById(target, true).then(() => { switching = false; });
    }

    updateHud();
    if (runtime.renderScene) {
      void backend.syncScene(runtime.renderScene, async () => null).then(() => backend.render());
    }
  };

  function updateHud(): void {
    const mpHud = mp.hud();
    if (mpHud) {
      $('quest-list').innerHTML = mpHud.quests.map((q) =>
        `<div class="quest${q.complete ? ' done' : ''}"><span>${q.title}</span><span class="prog">${q.progress}/${q.count}</span></div>`,
      ).join('') || '<div class="quest">无</div>';
      const inv = Object.entries(mpHud.inventory).map(([id, n]) => `${ITEM_NAMES[id] ?? id} ×${n}`).join(' · ');
      $('inventory').textContent = `共享背包：${inv || '空'}`;
      const prompt = $('prompt');
      if (mpHud.prompt) { prompt.innerHTML = `<b>E</b> ${mpHud.prompt}`; prompt.style.display = 'block'; }
      else prompt.style.display = 'none';
      const objectiveEl = $('objective');
      objectiveEl.textContent = mpHud.win ? '合作通关！' : `联机中 · ${mpHud.players.filter((p) => p.connected).length} 人在线`;
      objectiveEl.style.display = 'block';
      const stats = backend.stats();
      $('status').innerHTML = `${runtime.renderScene?.name || runtime.sceneId} · 联机<br/>${stats.fps} fps · ${stats.drawCalls} draws`;
      return;
    }
    const quests = [...runtime.state.quests.values()];
    $('quest-list').innerHTML = quests.map((q) => {
      const done = q.status === 'complete';
      return `<div class="quest${done ? ' done' : ''}"><span>${q.def.title}</span><span class="prog">${q.progress}/${q.def.count}</span></div>`;
    }).join('') || '<div class="quest">无</div>';
    const inv = [...runtime.state.inventory.entries()]
      .map(([id, n]) => `${ITEM_NAMES[id] ?? id} ×${n}`).join(' · ');
    $('inventory').textContent = `背包：${inv || '空'}`;
    const target = runtime.phase === 'running' ? runtime.currentInteractTarget() : null;
    const prompt = $('prompt');
    if (target) {
      prompt.innerHTML = `<b>E</b> ${target.prompt}`;
      prompt.style.display = 'block';
    } else {
      prompt.style.display = 'none';
    }
    const objectiveEl = $('objective');
    if (runtime.objective) {
      objectiveEl.textContent = runtime.objective;
      objectiveEl.style.display = 'block';
    } else {
      objectiveEl.style.display = 'none';
    }
    const stats = backend.stats();
    const mins = Math.floor(runtime.state.playTimeSec / 60);
    const secs = Math.floor(runtime.state.playTimeSec % 60);
    const sceneName = runtime.renderScene?.name || runtime.sceneId;
    $('status').innerHTML =
      `${sceneName} · ${runtime.player?.cameraMode === 'first' ? '第一人称' : '第三人称'}<br/>` +
      `${stats.fps} fps · ${stats.drawCalls} draws · ${mins}:${String(secs).padStart(2, '0')}`;
  }

  requestAnimationFrame(loop);
}

main().catch((err) => {
  $('loading').textContent = `加载失败：${err instanceof Error ? err.message : String(err)}`;
  console.error(err);
});
