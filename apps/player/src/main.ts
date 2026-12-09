// Aether Player shell (M6 + M35): standalone runtime host. Loads bundled
// scene JSON, runs GameRuntime + ThreeBackend, DOM HUD, keyboard/mouse
// input, localStorage saves, scene switching. M35 adds runtime language
// switching (zh-CN/en/de), subtitles, HUD scaling, reduced motion and
// remappable keys — all persisted in localStorage and in saves.
import { ThreeBackend } from '@aether/renderer';
import {
  GameRuntime, InputSource, InputMap, DEFAULT_BINDINGS, AudioEngine,
  type ActionName, type InputFrame, type SaveStorage,
} from '@aether/runtime';
import type { SceneData, AnimClipInfo } from '@aether/engine-core';
import { inspectGltfAnimation } from '@aether/animation';
import {
  StringTableSet, SubtitleTrack, normalizeA11y, rebind, validateBindings,
  translate as coreTranslate, type LocaleTable,
} from '@aether/localization';
import gameZh from '@aether/localization/locales/game.zh-CN.json';
import gameEn from '@aether/localization/locales/game.en.json';
import gameDe from '@aether/localization/locales/game.de.json';
import { captureScreenshot, downloadBytes, type ScreenshotResult } from './screenshot.js';
import { PlayerMultiplayer, mountJoinUi } from './multiplayer.js';
import { mountRpgUi, type RpgUi } from './rpg-ui.js';
import { mountCardsUi, type CardsUi } from './cards-ui.js';
import { mountRacingUi, type RacingUi } from './racing-ui.js';
import { mountRtsUi, type RtsUi } from './rts-ui.js';
import { mountVoxelUi, type VoxelUi } from './voxel-ui.js';
import { mountRhythmUi, type RhythmUi } from './rhythm-ui.js';
import { chooseCardsAction } from '@aether/cards';

// ---------- M35 localization + settings ----------
const tables = new StringTableSet('en');
tables.addTable(gameEn as LocaleTable);
tables.addTable(gameZh as LocaleTable);
tables.addTable(gameDe as LocaleTable);

interface PlayerSettings {
  locale: string;
  hudScale: number;
  subtitles: boolean;
  subtitleScale: number;
  reducedMotion: boolean;
  bindings: Record<string, string>; // action -> code (primary binding)
}

const ACTIONS: ActionName[] = ['moveForward', 'moveBack', 'moveLeft', 'moveRight', 'jump', 'sprint', 'interact', 'pause', 'cameraToggle'];

function defaultPrimaryBindings(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [code, action] of Object.entries(DEFAULT_BINDINGS)) {
    if (!(action in out)) out[action] = code;
  }
  return out;
}

function loadSettings(): PlayerSettings {
  const qs = new URLSearchParams(location.search);
  let stored: Partial<PlayerSettings> = {};
  try { stored = JSON.parse(localStorage.getItem('aether-player-settings') ?? '{}') as Partial<PlayerSettings>; } catch { stored = {}; }
  const a11y = normalizeA11y({
    hudScale: stored.hudScale, subtitles: stored.subtitles,
    subtitleScale: stored.subtitleScale, reducedMotion: stored.reducedMotion,
  });
  return {
    locale: qs.get('locale') ?? stored.locale ?? 'zh-CN',
    hudScale: a11y.hudScale,
    subtitles: a11y.subtitles,
    subtitleScale: a11y.subtitleScale,
    reducedMotion: a11y.reducedMotion,
    bindings: { ...defaultPrimaryBindings(), ...(stored.bindings ?? {}) },
  };
}

const settings = loadSettings();

function saveSettings(): void {
  try { localStorage.setItem('aether-player-settings', JSON.stringify(settings)); } catch { /* noop */ }
}

function t(key: string, args?: Record<string, string | number | undefined>): string {
  return coreTranslate(tables, settings.locale, key, args ?? {});
}

/** Resolve a string that may be a localization key (known keys resolve;
 *  literals pass through unchanged — backward compatible with scenes and
 *  scripts that embed literal text). */
function resolveText(text: string): string {
  if (!text) return text;
  const { entry } = tables.resolveEntry(settings.locale, text);
  return entry !== undefined ? t(text) : text;
}

function itemName(itemId: string): string {
  const key = `item.${itemId}`;
  return tables.hasKey('en', key) ? t(key) : itemId;
}

function buildInputMap(): InputMap {
  const map = new InputMap({});
  for (const [code, action] of Object.entries(DEFAULT_BINDINGS)) map.bind(code, action);
  for (const [action, code] of Object.entries(settings.bindings)) {
    map.bind(code, action as ActionName);
  }
  return map;
}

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
  // VN (galgame) mode: ?vn=<storyId> mounts the visual-novel player and
  // skips the 3D runtime entirely. Exported VN packages inline exactly one
  // story (window.__VN_INLINE__); with no ?vn= param (double-clicked
  // index.html, static-host root) that single story is the game, so mount
  // it instead of falling through to the 3D runtime.
  const inlineVn = (window as unknown as { __VN_INLINE__?: Record<string, unknown> }).__VN_INLINE__;
  const inlineIds = inlineVn ? Object.keys(inlineVn) : [];
  const vnId = new URLSearchParams(location.search).get('vn')
    ?? (inlineIds.length === 1 ? inlineIds[0]! : null);
  if (vnId) {
    const { mountVn } = await import('./vn.js');
    await mountVn(vnId);
    return;
  }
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
  const input = new InputSource(buildInputMap());
  const sceneCache = new Map<string, SceneData>();
  const questTitleKeys = new Map<string, string>();
  const promptKeys = new Map<string, string>();
  const npcNameKeys = new Map<string, string>();
  const indexSceneKeys = (scene: SceneData) => {
    questTitleKeys.clear(); promptKeys.clear(); npcNameKeys.clear();
    for (const e of Object.values(scene.entities)) {
      const c = e.components as Record<string, Record<string, unknown>>;
      const q = c['Quest'];
      if (q && typeof q['questId'] === 'string' && typeof q['titleKey'] === 'string') questTitleKeys.set(q['questId'], q['titleKey']);
      const ia = c['Interactable'];
      if (ia && typeof ia['promptKey'] === 'string') promptKeys.set(e.id, ia['promptKey']);
      const npc = c['Npc'];
      if (npc && typeof npc['displayNameKey'] === 'string' && typeof npc['displayName'] === 'string') npcNameKeys.set(npc['displayName'], npc['displayNameKey']);
    }
  };
  // G3: asset resolution (exported games ship assets/index.json +
  // assets/<assetId>.<ext>). Bytes are cached; clip metadata is
  // registered with the runtime before load so animators can build.
  const assetBytesCache = new Map<string, Uint8Array | null>();
  let assetIndex: Record<string, string> | null = null;
  const resolveAsset = async (assetId: string): Promise<Uint8Array | null> => {
    if (assetBytesCache.has(assetId)) return assetBytesCache.get(assetId)!;
    if (!assetIndex) {
      try {
        const r = await fetch('assets/index.json');
        assetIndex = r.ok ? (await r.json()) as Record<string, string> : {};
      } catch { assetIndex = {}; }
    }
    const candidates = assetIndex[assetId]
      ? [`assets/${assetIndex[assetId]}`]
      : [`assets/${assetId}.glb`, `assets/${assetId}.gltf`, `assets/${assetId}.png`, `assets/${assetId}.webp`, `assets/${assetId}.jpg`];
    let bytes: Uint8Array | null = null;
    for (const url of candidates) {
      try {
        const r = await fetch(url);
        if (r.ok) { bytes = new Uint8Array(await r.arrayBuffer()); break; }
      } catch { /* try next candidate */ }
    }
    assetBytesCache.set(assetId, bytes);
    return bytes;
  };
  const collectAnimationClips = async (scene: SceneData): Promise<Map<string, AnimClipInfo[]>> => {
    const map = new Map<string, AnimClipInfo[]>();
    const assetIds = new Set<string>();
    for (const e of Object.values(scene.entities)) {
      const assetId = (e.components['MeshRenderer']?.['mesh'] as { assetId?: string } | undefined)?.assetId;
      if (assetId && e.components['Animator']) assetIds.add(assetId);
    }
    for (const assetId of assetIds) {
      const bytes = await resolveAsset(assetId);
      if (bytes) map.set(assetId, inspectGltfAnimation(bytes).clips);
    }
    return map;
  };
  const loadSceneById = async (id: string, keepState: boolean) => {
    let scene = sceneCache.get(id);
    if (!scene) {
      scene = await fetchScene(id);
      sceneCache.set(id, scene);
    }
    indexSceneKeys(scene);
    const animationClips = await collectAnimationClips(scene);
    await runtime.load(structuredClone(scene), { keepState, animationClips });
  };
  await loadSceneById('scene1', false);
  $('loading').style.display = 'none';

  // M34: multiplayer join-by-address (WebSocket to a Core Host session).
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

  // ---------- M35 settings UI ----------
  const subtitles = new SubtitleTrack();
  let captureAction: string | null = null;

  function applyStaticTexts(): void {
    document.documentElement.lang = settings.locale;
    document.documentElement.dir = /^(ar|he|fa|ur|ps|sd|yi)(-|$)/.test(settings.locale) ? 'rtl' : 'ltr';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', t('hud.canvasLabel'));
    $('quests-title').textContent = t('hud.quests');
    $('help').innerHTML = t('hud.help').replace(/\n/g, '<br/>');
    $('pause-title').textContent = t('pause.title');
    $('btn-resume').textContent = t('pause.resume');
    $('btn-save').textContent = t('pause.save');
    $('btn-load').textContent = t('pause.load');
    $('btn-restart').textContent = t('pause.restart');
    $('btn-screenshot').textContent = t('pause.screenshot');
    $('settings-title').textContent = t('settings.title');
    $('lbl-language').textContent = t('settings.language');
    $('lbl-hud-scale').textContent = t('settings.hudScale');
    $('lbl-subtitles').textContent = t('settings.subtitles');
    $('lbl-subtitle-scale').textContent = t('settings.subtitleScale');
    $('lbl-reduced-motion').textContent = t('settings.reducedMotion');
    $('lbl-keybindings').textContent = t('settings.keyBindings');
    $('btn-reset-bindings').textContent = t('settings.resetBindings');
    renderBindings();
  }

  function applySettings(): void {
    document.documentElement.style.setProperty('--hud-scale', String(settings.hudScale));
    document.documentElement.style.setProperty('--subtitle-scale', String(settings.subtitleScale));
    document.body.classList.toggle('reduced-motion', settings.reducedMotion);
    ($('set-language') as HTMLSelectElement).value = settings.locale;
    ($('set-hud-scale') as HTMLInputElement).value = String(settings.hudScale);
    ($('set-subtitles') as HTMLInputElement).checked = settings.subtitles;
    ($('set-subtitle-scale') as HTMLInputElement).value = String(settings.subtitleScale);
    ($('set-reduced-motion') as HTMLInputElement).checked = settings.reducedMotion;
    applyStaticTexts();
    saveSettings();
  }

  function renderBindings(): void {
    const host = $('bindings');
    host.innerHTML = '';
    for (const action of ACTIONS) {
      const row = document.createElement('div');
      row.className = 'bind';
      const label = document.createElement('span');
      label.textContent = t(`action.${action}`);
      const btn = document.createElement('button');
      btn.className = 'secondary';
      btn.dataset['action'] = action;
      btn.textContent = captureAction === action ? t('settings.pressKey') : (settings.bindings[action] ?? '');
      if (captureAction === action) btn.classList.add('capturing');
      btn.addEventListener('click', () => { captureAction = action; renderBindings(); });
      row.append(label, btn);
      host.appendChild(row);
    }
  }

  window.addEventListener('keydown', (e) => {
    if (!captureAction) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.code !== 'Escape') {
      const { bindings, stolenFrom } = rebind(settings.bindings, captureAction, e.code);
      settings.bindings = bindings;
      const { conflicts } = validateBindings(settings.bindings);
      $('binding-conflict').textContent = stolenFrom
        ? t('settings.bindingConflict', { code: e.code, action: t(`action.${stolenFrom}`) })
        : conflicts.length
          ? t('settings.bindingConflict', { code: conflicts[0]!.code, action: conflicts[0]!.actions.join('/') })
          : '';
      input.setMap(buildInputMap());
    }
    captureAction = null;
    renderBindings();
    saveSettings();
  }, true);

  ($('set-language') as HTMLSelectElement).addEventListener('change', (e) => {
    settings.locale = (e.target as HTMLSelectElement).value;
    applySettings();
  });
  ($('set-hud-scale') as HTMLInputElement).addEventListener('input', (e) => {
    settings.hudScale = Number((e.target as HTMLInputElement).value);
    applySettings();
  });
  ($('set-subtitles') as HTMLInputElement).addEventListener('change', (e) => {
    settings.subtitles = (e.target as HTMLInputElement).checked;
    applySettings();
  });
  ($('set-subtitle-scale') as HTMLInputElement).addEventListener('input', (e) => {
    settings.subtitleScale = Number((e.target as HTMLInputElement).value);
    applySettings();
  });
  ($('set-reduced-motion') as HTMLInputElement).addEventListener('change', (e) => {
    settings.reducedMotion = (e.target as HTMLInputElement).checked;
    applySettings();
  });
  $('btn-reset-bindings').addEventListener('click', () => {
    settings.bindings = defaultPrimaryBindings();
    input.setMap(buildInputMap());
    $('binding-conflict').textContent = '';
    renderBindings();
    saveSettings();
  });
  applySettings();

  // Pause menu (keyboard-operable: focusable controls, ArrowUp/Down
  // navigation, Enter/Space native activation, Esc resumes).
  const pauseEl = $('pause');
  const showPause = (show: boolean) => {
    pauseEl.style.display = show ? 'flex' : 'none';
    if (show) $('btn-resume').focus();
  };
  pauseEl.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const focusables = [...pauseEl.querySelectorAll<HTMLElement>('button, select, input')].filter((el) => !el.hasAttribute('disabled'));
    const idx = focusables.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? Math.min(focusables.length - 1, idx + 1) : Math.max(0, idx - 1);
    focusables[next]?.focus();
    e.preventDefault();
  });
  $('btn-resume').addEventListener('click', () => { runtime.resume(); showPause(false); });
  $('btn-save').addEventListener('click', () => {
    try {
      runtime.save(storage);
      const raw = storage.read('slot1');
      if (raw) {
        const data = JSON.parse(raw) as Record<string, unknown>;
        data['settings'] = { locale: settings.locale, hudScale: settings.hudScale, subtitles: settings.subtitles, reducedMotion: settings.reducedMotion };
        storage.write('slot1', JSON.stringify(data));
      }
      toast(t('toast.saved'));
    } catch (err) { toast(t('toast.saveFailed', { error: err instanceof Error ? err.message : String(err) })); }
  });
  $('btn-load').addEventListener('click', async () => {
    try {
      const raw = storage.read('slot1') ?? storage.read('slot1.tmp');
      if (!raw) { toast(t('toast.noSave')); return; }
      const parsed = JSON.parse(raw) as { sceneId: string; settings?: { locale?: string; hudScale?: number; subtitles?: boolean; reducedMotion?: boolean } };
      if (parsed.sceneId !== runtime.sceneId) await loadSceneById(parsed.sceneId, false);
      runtime.loadSave(storage);
      if (parsed.settings?.locale) {
        settings.locale = parsed.settings.locale;
        if (parsed.settings.hudScale) settings.hudScale = parsed.settings.hudScale;
        if (parsed.settings.subtitles !== undefined) settings.subtitles = parsed.settings.subtitles;
        if (parsed.settings.reducedMotion !== undefined) settings.reducedMotion = parsed.settings.reducedMotion;
        applySettings();
      }
      runtime.resume();
      showPause(false);
      toast(t('toast.loaded'));
    } catch (err) {
      toast(t('toast.loadFailed', { error: err instanceof Error ? err.message : String(err) }));
    }
  });
  $('btn-restart').addEventListener('click', async () => {
    await runtime.restart();
    showPause(false);
    toast(t('toast.restarted'));
  });

  // F9 screenshot export (pause menu button + F2).
  const takenNames = new Set<string>();
  let lastScreenshot: ScreenshotResult | null = null;
  const takeScreenshot = (capture: () => string = () => backend.screenshot()): ScreenshotResult => {
    const result = captureScreenshot(capture, runtime.sceneId, takenNames, downloadBytes);
    lastScreenshot = result;
    if (result.ok) toast(t('toast.screenshotSaved', { file: result.filename, w: result.width, h: result.height }));
    else toast(t('toast.screenshotFailed', { error: result.error }));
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

  function pushSubtitle(id: string, text: string, kind: 'sfx' | 'dialogue' | 'system', durationMs = 3200): void {
    subtitles.push({ id, textKey: text, kind, durationMs }, performance.now());
  }

  function renderSubtitles(): void {
    const host = $('subtitles');
    if (!settings.subtitles) { host.style.display = 'none'; return; }
    const cues = subtitles.current(performance.now());
    if (!cues.length) { host.style.display = 'none'; return; }
    host.style.display = 'flex';
    host.innerHTML = cues.map((c) => `<div class="cue">${resolveText(c.textKey)}</div>`).join('');
  }

  // ?auto=1: scripted demo walk. ?auto=win: full playthrough (3 crystals
  // + villager talk). ?speed=N multiplies simulated time.
  const qs = new URLSearchParams(location.search);
  const auto = qs.get('auto') === '1' || qs.get('auto') === 'win';
  const autoWin = qs.get('auto') === 'win';
  const speed = Math.max(1, Math.min(30, Number(qs.get('speed') ?? 1) || 1));
  // G3: scenes may declare their own auto-play targets (settings.autoTargets).
  const sceneTargets = runtime.renderScene?.settings?.['autoTargets'];
  const winTargets = Array.isArray(sceneTargets) && sceneTargets.length > 0
    ? (sceneTargets as { x: number; z: number }[])
    : [
      { x: 10, z: 5 },
      { x: -20, z: -8 },
      { x: 84, z: 4 },
    ];
  let winStage = 0;
  let autoInteracted = false;
  // G2: 2D scenes declare a deterministic auto-play script
  // (settings.autoScript: [{hold:[actions], frames, press?}]).
  const autoScriptRaw = runtime.renderScene?.settings?.['autoScript'];
  const autoScript = Array.isArray(autoScriptRaw)
    ? (autoScriptRaw as { hold?: string[]; press?: string[]; frames: number }[])
    : null;
  let autoScriptIdx = 0;
  let autoScriptLeft = 0;
  // G2: settings.autoBot='platformer' — a small deterministic demo bot:
  // run right, jump when blocked / enemy ahead / walked off an edge
  // (coyote jump), hold jump while rising.
  const autoBot = runtime.renderScene?.settings?.['autoBot'] === 'platformer';
  const autoBotTargetX = typeof runtime.renderScene?.settings?.['autoBotTargetX'] === 'number'
    ? (runtime.renderScene.settings['autoBotTargetX'] as number)
    : Number.POSITIVE_INFINITY;
  let botLastX = 0;
  let botStalled = 0;
  let botWasGrounded = true;

  (window as unknown as Record<string, unknown>)['__aetherPlayerState'] = () => ({
    locale: settings.locale,
    objective: resolveText(runtime.objective),
    objectiveRaw: runtime.objective,
    quests: [...runtime.state.quests.values()].map((q) => ({
      questId: q.def.questId,
      title: questTitleKeys.has(q.def.questId) ? t(questTitleKeys.get(q.def.questId)!) : q.def.title,
      status: q.status, progress: q.progress, count: q.def.count,
    })),
    win: [...runtime.state.quests.values()].every((q) => q.status === 'complete'),
    diagnostics: tables.getDiagnostics().map((d) => d.kind),
    // G3: skeletal animation evidence for tests/diagnostics.
    animation: {
      player: backend.animationInfo('__player'),
      stats: backend.animationStats(),
      runtimePlayer: runtime.animatorState('__player'),
      errors: runtime.animationErrors,
    },
    playerPos: runtime.player ? { ...runtime.player.position } : null,
    playerAnimState: runtime.player?.animState ?? null,
    // G2: 2D session evidence for tests/diagnostics.
    twoD: runtime.twoDState(),
    twoDRender: backend.twoDStats(),
    // G1: RPG session evidence for tests/diagnostics.
    rpg: runtime.rpgState(),
    rpgBot: { busy: rpgBotBusy, error: rpgBotError, target: rpgBotTarget },
    // G4: cards session evidence for tests/diagnostics.
    cards: runtime.cardsState(),
    // G5: racing session + HUD view evidence for tests/diagnostics.
    racing: runtime.racingState(),
    racingView: runtime.racingView(),
    // G8: RTS session + HUD view evidence for tests/diagnostics.
    rts: runtime.rtsState(),
    rtsView: runtime.rtsHudView(),
    // G6: voxel session + HUD view evidence for tests/diagnostics.
    voxel: runtime.voxelState(),
    voxelView: runtime.voxelHudView(),
    // G10: rhythm session + HUD view evidence for tests/diagnostics.
    rhythm: runtime.rhythmState(),
    rhythmView: runtime.rhythmHudView(),
    renderStats: backend.stats(),
  });

  // G1: RPG overlay UI (mounted lazily when an RPG scene loads).
  let rpgUi: RpgUi | null = null;
  const ensureRpgUi = () => {
    if (runtime.rpg && !rpgUi) rpgUi = mountRpgUi(runtime, (key, vars) => t(key, vars));
    if (!runtime.rpg && rpgUi) { rpgUi.dispose(); rpgUi = null; }
  };

  // G4: cards overlay UI (mounted lazily when a cards scene loads).
  let cardsUi: CardsUi | null = null;
  const ensureCardsUi = () => {
    if (runtime.cards && !cardsUi) cardsUi = mountCardsUi(runtime, (key, vars) => t(key, vars));
    if (!runtime.cards && cardsUi) { cardsUi.dispose(); cardsUi = null; }
  };

  // G5: racing HUD overlay (mounted lazily when a racing scene loads).
  let racingUi: RacingUi | null = null;
  const ensureRacingUi = () => {
    if (runtime.racing && !racingUi) racingUi = mountRacingUi(runtime, (key, vars) => t(key, vars));
    if (!runtime.racing && racingUi) { racingUi.dispose(); racingUi = null; }
  };

  // G8: RTS HUD overlay (mounted lazily when an RTS scene loads).
  let rtsUi: RtsUi | null = null;
  const ensureRtsUi = () => {
    if (runtime.rts && !rtsUi) rtsUi = mountRtsUi(runtime, (key, vars) => t(key, vars));
    if (!runtime.rts && rtsUi) { rtsUi.dispose(); rtsUi = null; }
  };

  // G6: voxel HUD overlay (mounted lazily when a voxel scene loads).
  let voxelUi: VoxelUi | null = null;
  const ensureVoxelUi = () => {
    if (runtime.voxel && !voxelUi) voxelUi = mountVoxelUi(runtime, (key, vars) => t(key, vars));
    if (!runtime.voxel && voxelUi) { voxelUi.dispose(); voxelUi = null; }
  };

  // G10: rhythm HUD overlay (mounted lazily when a rhythm scene loads).
  let rhythmUi: RhythmUi | null = null;
  const ensureRhythmUi = () => {
    if (runtime.rhythm && !rhythmUi) rhythmUi = mountRhythmUi(runtime, (key, vars) => t(key, vars));
    if (!runtime.rhythm && rhythmUi) { rhythmUi.dispose(); rhythmUi = null; }
  };
  // G10: timer-driven rhythm advance. The song clock must keep
  // real-time pace even when the rAF loop stalls (headless
  // compositor, occluded window); rhythmTimerTick advances to
  // the wall-anchored target and no-ops outside rhythm play.
  setInterval(() => runtime.rhythmTimerTick(), 50);

  // G4: settings.autoBot='cards' — drives the human seat with the
  // same projection-only AI the opponent uses (demo/test bot).
  let cardsBotBusy = false;
  let cardsBotCooldown = 0;
  const cardsBotTick = async (): Promise<void> => {
    if (cardsBotBusy || !runtime.cards) return;
    if (cardsBotCooldown > 0) { cardsBotCooldown--; return; }
    cardsBotBusy = true;
    try {
      const session = runtime.cards;
      // Both-AI scenes (perf) are driven by the session AI driver;
      // the bot only plays a human seat.
      if (session.seatList.find((s) => s.playerId === session.humanPlayerId)?.isAi) return;
      const m = session.match();
      if (!m || m.finished) return;
      const pid = session.humanPlayerId;
      const proj = session.projection(pid);
      if (!proj) return;
      const a = chooseCardsAction(session.database, proj, pid);
      if (a.kind === 'mulligan') await session.mulligan(a.instanceIds);
      else if (a.kind === 'play') await session.playCard(a.instanceId, a.target);
      else if (a.kind === 'attack') await session.attack(a.attackerInstanceId, a.target);
      else if (a.kind === 'endTurn') await session.endTurn();
      cardsBotCooldown = 20;
    } finally {
      cardsBotBusy = false;
    }
  };

  // G1: settings.autoBot='rpg' — deterministic data-driven demo bot.
  // It reads the RPG database from the scene (quests, dialogue
  // effects, shop stock) and plays: accept quest -> fight -> shop ->
  // boss -> turn in -> victory flag. No dataset-specific ids.
  let rpgBotBusy = false;
  let rpgBotError = '';
  let rpgBotTarget = '';
  let botStall = 0;
  let botLastPos = { x: 0, y: 0 };
  let botSlide = 0;
  let botSlideFlip = false;
  const rpgBotTick = async (): Promise<void> => {
    if (rpgBotBusy || !runtime.rpg) return;
    rpgBotBusy = true;
    try {
      const session = runtime.rpg;
      const s = runtime.rpgState()!;
      const db = (runtime.renderScene?.settings['rpg'] as { database?: unknown } | undefined)?.database as {
        items: { id: string; kind: string; slot?: string; price: number; effects?: { kind: string }[] }[];
        skills: { id: string; mpCost: number; kind: string; target: string }[];
        quests: { id: string; title: string; prereqQuestId?: string; objectives: { kind: string; targetId: string; count: number }[] }[];
        dialogues: { id: string; nodes: { id: string; choices?: { effects?: { kind: string; questId?: string; flag?: string; shopId?: string }[] }[] }[] }[];
        shops: { id: string; stock: { itemId: string }[] }[];
      } | undefined;
      if (!db) return;
      const itemDef = (id: string) => db.items.find((i) => i.id === id);
      const skillDef = (id: string) => db.skills.find((sk) => sk.id === id);
      const questDef = (id: string) => db.quests.find((q) => q.id === id);
      const questStatus = (qid: string) => s.quests.find((q) => q.questId === qid)?.status ?? 'notAccepted';
      const questIds = db.quests.map((q) => q.id);
      const currentQuest = questIds.find((qid) => questStatus(qid) !== 'turnedIn');
      const allTurnedIn = !currentQuest;
      const npcForEffect = (kind: string, match: (fx: { questId?: string; flag?: string }) => boolean): { x: number; y: number } | null => {
        for (const dlg of db.dialogues) {
          const did = dlg.id;
          const hit = dlg.nodes.some((n) => (n.choices ?? []).some((c) => (c.effects ?? []).some((fx) => fx.kind === kind && match(fx))));
          if (!hit) continue;
          for (const e of Object.values(runtime.renderScene!.entities)) {
            const npc = e.components['RpgNpc'] as { dialogueId?: string } | undefined;
            if (npc?.dialogueId === did) {
              const live = s.npcs.find((n) => n.entityId === e.id);
              const tr = e.components['Transform']?.['position'] as { x: number; y: number } | undefined;
              return live ?? (tr ? { x: tr.x, y: tr.y } : null);
            }
          }
        }
        return null;
      };
      const gatePos = (): { x: number; y: number } | null => {
        for (const e of Object.values(runtime.renderScene!.entities)) {
          const tr = e.components['Trigger'] as { targetScene?: string } | undefined;
          if (tr?.targetScene) {
            const pos = e.components['Transform']?.['position'] as { x: number; y: number } | undefined;
            if (pos) return pos;
          }
        }
        return null;
      };
      const walkBurst = (tx: number, ty: number, steps = 200): void => {
        for (let i = 0; i < steps; i++) {
          const p = runtime.rpgState()!.playerPos;
          const dx = tx - p.x; const dy = ty - p.y;
          if (Math.hypot(dx, dy) < 0.35) return;
          const held = new Set<string>();
          if (botSlide > 0) {
            botSlide--;
            // Slide perpendicular to the blocked axis; alternate the
            // slide direction on repeated stalls so a corner pocket
            // cannot trap the bot forever.
            const toward = Math.abs(dx) >= Math.abs(dy)
              ? (dy >= 0 ? 'moveForward' : 'moveBack')
              : (dx >= 0 ? 'moveRight' : 'moveLeft');
            const away = toward === 'moveForward' ? 'moveBack'
              : toward === 'moveBack' ? 'moveForward'
                : toward === 'moveRight' ? 'moveLeft' : 'moveRight';
            held.add(botSlideFlip ? away : toward);
          } else if (Math.abs(dx) >= Math.abs(dy)) held.add(dx > 0 ? 'moveRight' : 'moveLeft');
          else held.add(dy > 0 ? 'moveForward' : 'moveBack');
          runtime.step(1 / 60, { held: held as Set<never>, pressed: new Set<never>(), lookYaw: 0, lookPitch: 0 });
          const np = runtime.rpgState()!.playerPos;
          if (Math.hypot(np.x - botLastPos.x, np.y - botLastPos.y) < 0.002) {
            botStall++;
            if (botStall >= 12) { botSlide = 18; botStall = 0; botSlideFlip = !botSlideFlip; }
          } else botStall = 0;
          botLastPos = np;
        }
      };
      const interact = async (): Promise<void> => {
        runtime.step(1 / 60, { held: new Set(['interact']) as Set<never>, pressed: new Set(['interact']) as Set<never>, lookYaw: 0, lookPitch: 0 });
        await runtime.rpgPump();
      };

      if (s.dialogue) {
        const nodeId = s.dialogue.nodeId;
        let choiceEffects: { kind: string; questId?: string; flag?: string }[][] = [];
        const dlg = db.dialogues.find((d) => d.id === s.dialogue!.dialogueId);
        const node = dlg?.nodes.find((n) => n.id === nodeId);
        if (node) choiceEffects = (node.choices ?? []).map((c) => c.effects ?? []);
        const ownedKinds = new Set(s.inventory.items.map((i) => i.itemId));
        const wantsShop = db.items.some((d) => d.kind === 'equipment' && d.slot
          && !s.inventory.equipment[d.slot as 'weapon' | 'armor' | 'accessory']
          && !ownedKinds.has(d.id)
          && s.hud.gold >= d.price);
        const healCount = s.inventory.items.filter((i) => i.kind === 'consumable').reduce((n, i) => n + i.count, 0);
        let pick = -1;
        const findChoice = (pred: (fxs: { kind: string; questId?: string; flag?: string }[]) => boolean) => {
          const idx = choiceEffects.findIndex(pred);
          if (idx >= 0) {
            const view = s.dialogue!.choices.find((c) => c.index === idx);
            if (view) pick = idx;
          }
        };
        findChoice((fxs) => fxs.some((fx) => fx.kind === 'turnInQuest' && fx.questId && questStatus(fx.questId) === 'readyToTurnIn'));
        if (pick < 0) findChoice((fxs) => fxs.some((fx) => fx.kind === 'acceptQuest' && fx.questId && questStatus(fx.questId) === 'notAccepted'
          && (!questDef(fx.questId)?.prereqQuestId || questStatus(questDef(fx.questId)!.prereqQuestId!) === 'turnedIn')));
        if (pick < 0 && allTurnedIn) findChoice((fxs) => fxs.some((fx) => fx.kind === 'setFlag' && fx.flag === 'game-complete'));
        if (pick < 0 && (wantsShop || healCount < 2)) findChoice((fxs) => fxs.some((fx) => fx.kind === 'openShop'));
        if (pick < 0 && s.hud.hp < s.hud.maxHp * 0.5) findChoice((fxs) => fxs.some((fx) => fx.kind === 'rest'));
        if (pick < 0) {
          const leave = s.dialogue.choices[s.dialogue.choices.length - 1];
          if (leave) pick = leave.index;
        }
        if (s.dialogue.choices.length === 0) await session.advanceDialogue();
        else if (pick >= 0) await session.chooseDialogue(pick);
        await runtime.rpgPump();
        return;
      }
      if (s.shop) {
        const owned = new Set(s.inventory.items.map((i) => i.itemId));
        for (const entry of s.shop.entries) {
          const def = itemDef(entry.itemId);
          if (!def || def.kind !== 'equipment' || !def.slot) continue;
          const slot = def.slot as 'weapon' | 'armor' | 'accessory';
          if (s.inventory.equipment[slot] || owned.has(entry.itemId)) continue;
          if (entry.affordable && entry.stock !== 0) {
            await session.buy(entry.itemId, 1);
            const bought = runtime.rpgState()!.inventory.items.find((i) => i.itemId === entry.itemId);
            if (bought) await session.equip(bought.instanceId);
            return;
          }
        }
        const heal = s.shop.entries.find((e) => itemDef(e.itemId)?.kind === 'consumable'
          && (itemDef(e.itemId)?.effects ?? []).some((fx) => fx.kind === 'healHp'));
        const healOwned = runtime.rpgState()!.inventory.items.filter((i) => i.itemId === heal?.itemId).reduce((n, i) => n + i.count, 0);
        if (heal && healOwned < 3 && runtime.rpgState()!.hud.gold > heal.price * 2) {
          await session.buy(heal.itemId, 1);
          return;
        }
        session.closeShop();
        await runtime.rpgPump();
        return;
      }
      if (s.battle) {
        const b = s.battle;
        if (b.phase !== 'active') { await session.battleSettle(); await runtime.rpgPump(); return; }
        const cur = b.combatants.find((c) => c.isCurrent);
        if (!cur || cur.side !== 'party') { await runtime.rpgPump(); return; }
        const foe = b.combatants.filter((c) => c.side === 'enemy' && c.alive).sort((x, y) => x.hp - y.hp)[0];
        if (!foe) { await runtime.rpgPump(); return; }
        if (cur.hp < cur.maxHp * 0.35) {
          const healItem = s.inventory.items.find((i) => i.kind === 'consumable'
            && (itemDef(i.itemId)?.effects ?? []).some((fx) => fx.kind === 'healHp'));
          if (healItem) {
            await session.battleAction({ kind: 'item', actorCid: cur.cid, instanceId: healItem.instanceId, targetCid: cur.cid });
            await runtime.rpgPump();
            return;
          }
        }
        const actor = runtime.renderScene?.entities[Object.keys(runtime.renderScene.entities).find((id) => runtime.renderScene!.entities[id]!.components['RpgActor'])!]?.components['RpgActor'] as { learnedSkills?: string[] } | undefined;
        const dmgSkill = (actor?.learnedSkills ?? []).find((sid) => {
          const sk = skillDef(sid);
          return sk && sk.target === 'enemy' && sk.kind === 'damage' && cur.mp >= sk.mpCost;
        });
        if (dmgSkill && foe.hp > foe.maxHp * 0.35) {
          await session.battleAction({ kind: 'skill', actorCid: cur.cid, skillId: dmgSkill, targetCid: foe.cid });
        } else {
          await session.battleAction({ kind: 'attack', actorCid: cur.cid, targetCid: foe.cid });
        }
        await runtime.rpgPump();
        return;
      }
      // Overworld.
      if (s.hud.skillPoints > 0) {
        const actor = runtime.renderScene?.entities[Object.keys(runtime.renderScene.entities).find((id) => runtime.renderScene!.entities[id]!.components['RpgActor'])!]?.components['RpgActor'] as { learnedSkills?: string[] } | undefined;
        const known = new Set(actor?.learnedSkills ?? []);
        const learn = db.skills.find((sk) => !known.has(sk.id) && sk.kind === 'damage')
          ?? db.skills.find((sk) => !known.has(sk.id));
        if (learn) { await session.learnSkill(learn.id); await runtime.rpgPump(); return; }
      }
      let target: { x: number; y: number } | null = null;
      let talk = false;
      // NPCs may live in another scene: walk to the gate first,
      // the NPC becomes findable after the switch.
      const npcOrGate = (kind: string, match: (fx: { questId?: string; flag?: string }) => boolean): { x: number; y: number } | null => {
        const npc = npcForEffect(kind, match);
        if (npc) { talk = true; return npc; }
        return gatePos();
      };
      // Gear up before hard fights: while a quest is active, visit
      // the shop when an equipment slot is empty and affordable.
      const shopNeeded = currentQuest !== undefined && questStatus(currentQuest) === 'active' && db.items.some((d) => {
        if (d.kind !== 'equipment' || !d.slot) return false;
        if (s.inventory.equipment[d.slot as 'weapon' | 'armor' | 'accessory']) return false;
        if (s.inventory.items.some((i) => i.itemId === d.id)) return false;
        if (s.hud.gold < d.price) return false;
        return db.shops.some((sh) => sh.stock.some((st) => st.itemId === d.id));
      });
      if (shopNeeded) {
        target = npcOrGate('openShop', () => true);
      } else if (allTurnedIn) {
        target = npcOrGate('setFlag', (fx) => fx.flag === 'game-complete');
      } else if (currentQuest) {
        const status = questStatus(currentQuest);
        if (status === 'notAccepted') {
          if (s.groundDrops.length > 0) {
            const d = s.groundDrops[0]!;
            target = { x: d.x, y: d.y };
          } else {
            target = npcOrGate('acceptQuest', (fx) => fx.questId === currentQuest);
          }
        } else if (status === 'readyToTurnIn') {
          target = npcOrGate('turnInQuest', (fx) => fx.questId === currentQuest);
        } else {
          const qv = s.quests.find((q) => q.questId === currentQuest);
          const obj = qv?.objectives.find((o) => !o.done);
          const defObj = questDef(currentQuest)?.objectives[qv?.objectives.indexOf(obj!) ?? 0];
          if (obj?.kind === 'kill') {
            const foe = s.enemies.filter((e) => !e.defeated && e.defId === obj.targetId)
              .sort((a, b2) => Math.hypot(a.x - s.playerPos.x, a.y - s.playerPos.y) - Math.hypot(b2.x - s.playerPos.x, b2.y - s.playerPos.y))[0];
            target = foe ? { x: foe.x, y: foe.y } : gatePos();
          } else if (obj?.kind === 'collect') {
            const drop = s.groundDrops.find((d) => d.defId === obj.targetId);
            if (drop) target = { x: drop.x, y: drop.y };
            else target = npcOrGate('openShop', () => true);
          } else if (obj?.kind === 'talk') {
            const npc = s.npcs.find((n) => n.entityId === obj.targetId);
            if (npc) { target = npc; talk = true; }
            else target = npcOrGate('questProgress', () => true);
          } else if (obj?.kind === 'reach') {
            const ent = runtime.renderScene?.entities[obj.targetId];
            const pos = ent?.components['Transform']?.['position'] as { x: number; y: number } | undefined;
            if (pos) target = { x: pos.x, y: pos.y };
          }
        }
      }
      if (!target) { await runtime.rpgPump(); return; }
      rpgBotTarget = `${target.x.toFixed(1)},${target.y.toFixed(1)} talk=${talk} quest=${currentQuest ?? 'none'}`;
      const dist = Math.hypot(target.x - s.playerPos.x, target.y - s.playerPos.y);
      if (talk && dist < 1.5) await interact();
      else {
        walkBurst(target.x, target.y);
        await runtime.rpgPump();
        const s2 = runtime.rpgState()!;
        if (talk && Math.hypot(target.x - s2.playerPos.x, target.y - s2.playerPos.y) < 1.5) await interact();
      }
    } catch (err) {
      rpgBotError = err instanceof Error ? err.message : String(err);
    } finally {
      rpgBotBusy = false;
    }
  };

  // G5: racing autoBot stepper (busy-flagged like the cards bot).
  // Runs a burst of fixed steps per tick; stops once settled.
  let racingBotBusy = false;
  const racingBotTick = async (): Promise<void> => {
    if (racingBotBusy || !runtime.racing) return;
    racingBotBusy = true;
    try {
      const empty: InputFrame = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
      for (let i = 0; i < 90 && !runtime.racing.isSettled; i++) {
        runtime.step(1 / 60, empty);
        await runtime.racingPump();
      }
    } finally {
      racingBotBusy = false;
    }
  };

  let last = performance.now();
  let switching = false;
  let syncing = false;
  const loop = (now: number) => {
    requestAnimationFrame(loop);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;

    let frameInput: InputFrame = input.poll();
    if (auto && runtime.twoD && autoBot) {
      for (let i = 0; i < 600; i++) {
        const s = runtime.twoDState()!;
        const dir = s.playerPos.x < autoBotTargetX ? 1 : -1;
        const held = new Set<string>([dir > 0 ? 'moveRight' : 'moveLeft']);
        const pressed = new Set<string>();
        const enemyAhead = s.enemies.some((e) => (e.x - s.playerPos.x) * dir > 0.4 && (e.x - s.playerPos.x) * dir < 2.2 && Math.abs(e.y - s.playerPos.y) < 1.2);
        const walkedOff = botWasGrounded && !s.grounded && s.vy <= 0;
        if ((s.grounded && (botStalled >= 3 || enemyAhead)) || walkedOff) {
          pressed.add('jump');
          held.add('jump');
        } else if (!s.grounded && s.vy > 0) {
          held.add('jump');
        }
        botWasGrounded = s.grounded;
        runtime.step(1 / 60, { held: held as Set<never>, pressed: pressed as Set<never>, lookYaw: 0, lookPitch: 0 });
        const nx = runtime.twoDState()!.playerPos.x;
        botStalled = Math.abs(nx - botLastX) < 0.001 ? botStalled + 1 : 0;
        botLastX = nx;
      }
      frameInput = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
    } else if (auto && runtime.twoD && autoScript) {
      for (let i = 0; i < 600; i++) {
        const seg = autoScript[autoScriptIdx];
        if (!seg) break;
        if (autoScriptLeft <= 0) autoScriptLeft = Math.max(1, seg.frames);
        const held = new Set(seg.hold ?? []) as Set<never>;
        const pressed = autoScriptLeft === Math.max(1, seg.frames)
          ? new Set(seg.press ?? []) as Set<never>
          : new Set<never>();
        runtime.step(1 / 60, { held, pressed, lookYaw: 0, lookPitch: 0 });
        autoScriptLeft--;
        if (autoScriptLeft <= 0) autoScriptIdx++;
      }
      frameInput = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
    } else if (auto && runtime.cards && runtime.renderScene?.settings?.['autoBot'] === 'cards') {
      void cardsBotTick();
      frameInput = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
    } else if (auto && runtime.rpg && runtime.renderScene?.settings?.['autoBot'] === 'rpg') {
      void rpgBotTick();
      frameInput = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
    } else if (auto && runtime.racing && runtime.renderScene?.settings?.['autoBot'] === 'racing') {
      // G5: settings.autoBot='racing' — GameRuntime drives every
      // racer (human included) with the @aether/racing AI driver;
      // the bot just advances fixed steps as fast as physics
      // reporting allows (each step is async-chained).
      void racingBotTick();
      frameInput = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
    } else if (auto && runtime.player) {
      for (let i = 0; i < 300; i++) {
        const p = runtime.player.position;
        let target: { x: number; z: number } | null = null;
        let interactRange = 1.6;
        if (autoWin) {
          if (winStage < winTargets.length) {
            target = winTargets[winStage]!;
          } else {
            const npc = [...runtime.npcs.values()][0];
            target = npc ? { x: npc.position.x, z: npc.position.z } : null;
            interactRange = 2.2;
          }
        } else {
          target = { x: 10, z: 5 };
        }
        let stepInput: InputFrame;
        if (!target) {
          stepInput = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
        } else {
          const dist = Math.hypot(target.x - p.x, target.z - p.z);
          if (dist > interactRange) {
            const desired = Math.atan2(-(target.x - p.x), -(target.z - p.z));
            let diff = runtime.player.yaw - desired;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            stepInput = { held: new Set(['moveForward']), pressed: new Set(), lookYaw: diff, lookPitch: 0 };
          } else if (autoWin) {
            stepInput = { held: new Set(['interact']), pressed: new Set(['interact']), lookYaw: 0, lookPitch: 0 };
            if (winStage < winTargets.length) winStage++;
          } else if (!autoInteracted) {
            autoInteracted = true;
            stepInput = { held: new Set(['interact']), pressed: new Set(['interact']), lookYaw: 0, lookPitch: 0 };
          } else {
            stepInput = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
          }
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

    for (const ev of runtime.events.splice(0)) {
      if (ev.type === 'pickup') {
        toast(t('toast.pickup', { item: itemName(ev.itemId), count: ev.count }));
        pushSubtitle('sfx.pickup', 'sfx.pickup', 'sfx', 1800);
      } else if (ev.type === 'questComplete') {
        const title = questTitleKeys.has(ev.questId) ? t(questTitleKeys.get(ev.questId)!) : ev.title;
        toast(t('toast.questComplete', { title }));
        pushSubtitle('sfx.questComplete', 'sfx.questComplete', 'sfx', 2600);
        pushSubtitle(`quest.${ev.questId}`, t('toast.questComplete', { title }), 'system', 3200);
      } else if (ev.type === 'message') {
        toast(resolveText(ev.text));
        pushSubtitle('msg', resolveText(ev.text), 'dialogue', 3600);
      } else if (ev.type === 'playerRespawn') {
        toast(t('toast.respawn', { deaths: ev.deaths }));
        pushSubtitle('sfx.respawn', 'sfx.respawn', 'sfx', 1800);
      } else if (ev.type === 'npcTalk') {
        const name = npcNameKeys.has(ev.displayName) ? t(npcNameKeys.get(ev.displayName)!) : ev.displayName;
        const line = t('npc.villager.line');
        toast(`${name}：${line}`);
        pushSubtitle('npc.talk', `${name}：${line}`, 'dialogue', 4200);
      } else if (ev.type === 'rpg') {
        if (ev.kind === 'battleSettled' || ev.kind === 'questUpdated' || ev.kind === 'levelUp') {
          toast(ev.message ?? ev.kind);
        }
      }
    }

    if (runtime.pendingSceneSwitch && !switching) {
      switching = true;
      const target = runtime.pendingSceneSwitch;
      void loadSceneById(target, true).then(() => { switching = false; });
    }

    updateHud();
    renderSubtitles();
    ensureRpgUi();
    if (rpgUi && runtime.rpg) rpgUi.update(runtime.rpgState()!);
    ensureCardsUi();
    if (cardsUi && runtime.cards) cardsUi.update(runtime.cardsState()!);
    ensureRacingUi();
    if (racingUi && runtime.racing) {
      const view = runtime.racingView();
      if (view) racingUi.update(view);
    }
    ensureRtsUi();
    if (rtsUi && runtime.rts) {
      const view = runtime.rtsHudView();
      if (view) rtsUi.update(view);
    }
    ensureVoxelUi();
    if (voxelUi && runtime.voxel) {
      const view = runtime.voxelHudView();
      if (view) voxelUi.update(view);
    }
    ensureRhythmUi();
    if (rhythmUi && runtime.rhythm) {
      const view = runtime.rhythmHudView();
      if (view) rhythmUi.update(view);
    }
    if (runtime.renderScene) {
      // Guard against overlapping syncs: scene sync is async (asset
      // loads); launching one per frame piles up redundant work and
      // delays first complete sync. Render every frame with the
      // latest synced state.
      if (!syncing) {
        syncing = true;
        void backend.syncScene(runtime.renderScene, resolveAsset)
          .catch(() => { /* sync errors surface via backend stats */ })
          .finally(() => { syncing = false; });
      }
      backend.render();
    }
  };

  function questTitle(questId: string, fallback: string): string {
    return questTitleKeys.has(questId) ? t(questTitleKeys.get(questId)!) : fallback;
  }

  function updateHud(): void {
    if (runtime.cards) {
      const s = runtime.cardsState()!;
      const v = s.view;
      $('quest-list').innerHTML = v
        ? `<div class="quest"><span>${t('cards.turn', { n: v.turnNumber })}</span><span class="prog">${v.winLabel}</span></div>`
        : `<div class="quest">${t('hud.none')}</div>`;
      $('inventory').textContent = v
        ? `HP ${v.self.heroHp} · ${t('cards.resource')} ${v.self.resource}/${v.self.resourceMax} · ${t('cards.deck')} ${v.self.deckCount}`
        : '';
      $('prompt').style.display = 'none';
      const objectiveEl = $('objective');
      if (s.finished) {
        objectiveEl.textContent = s.winner === s.humanPlayerId ? t('cards.victory') : s.winner === null ? t('cards.draw') : t('cards.defeat');
        objectiveEl.style.display = 'block';
      } else {
        objectiveEl.style.display = 'none';
      }
      const stats = backend.stats();
      $('status').innerHTML = `${runtime.renderScene?.name || runtime.sceneId}<br/>${stats.fps} fps · ${stats.drawCalls} draws`;
      return;
    }
    if (runtime.rpg) {
      const s = runtime.rpgState()!;
      $('quest-list').innerHTML = s.quests.filter((q) => q.status !== 'turnedIn').map((q) => {
        const ready = q.status === 'readyToTurnIn';
        return `<div class="quest${ready ? ' done' : ''}"><span>${ready ? '✓ ' : ''}${q.title}</span><span class="prog">${q.objectives.map((o) => `${o.current}/${o.needed}`).join(' ')}</span></div>`;
      }).join('') || `<div class="quest">${t('hud.none')}</div>`;
      const inv = s.inventory.items.map((i) => `${i.name} ×${i.count}`).join(' · ');
      $('inventory').textContent = `${t('rpg.gold')} ${s.hud.gold} · ${inv || t('hud.inventoryEmpty')}`;
      const prompt = $('prompt');
      if (s.interact) {
        prompt.innerHTML = `<b>${settings.bindings['interact'] ?? 'E'}</b> ${t('rpg.talkTo', { name: s.interact.displayName })}`;
        prompt.style.display = 'block';
      } else {
        prompt.style.display = 'none';
      }
      const objectiveEl = $('objective');
      const current = s.quests.find((q) => q.status !== 'turnedIn');
      if (s.flags['game-complete']) {
        objectiveEl.textContent = t('rpg.victory');
        objectiveEl.style.display = 'block';
      } else if (current) {
        objectiveEl.textContent = t('rpg.objective', { title: current.title });
        objectiveEl.style.display = 'block';
      } else {
        objectiveEl.style.display = 'none';
      }
      const stats = backend.stats();
      $('status').innerHTML = `${runtime.renderScene?.name || runtime.sceneId}<br/>${stats.fps} fps · ${stats.drawCalls} draws`;
      return;
    }
    const mpHud = mp.hud();
    if (mpHud) {
      $('quest-list').innerHTML = mpHud.quests.map((q) =>
        `<div class="quest${q.complete ? ' done' : ''}"><span>${q.complete ? '✓ ' : ''}${resolveText(q.title)}</span><span class="prog">${q.progress}/${q.count}</span></div>`,
      ).join('') || `<div class="quest">${t('hud.none')}</div>`;
      const inv = Object.entries(mpHud.inventory).map(([id, n]) => `${itemName(id)} ×${n}`).join(' · ');
      $('inventory').textContent = t('hud.sharedInventory', { items: inv || t('hud.inventoryEmpty') });
      const prompt = $('prompt');
      if (mpHud.prompt) { prompt.innerHTML = `<b>E</b> ${resolveText(mpHud.prompt)}`; prompt.style.display = 'block'; }
      else prompt.style.display = 'none';
      const objectiveEl = $('objective');
      objectiveEl.textContent = mpHud.win ? t('hud.mpWin') : t('hud.mpOnline', { count: mpHud.players.filter((p) => p.connected).length });
      objectiveEl.style.display = 'block';
      const stats = backend.stats();
      $('status').innerHTML = `${runtime.renderScene?.name || runtime.sceneId} · ${t('hud.mpOnline', { count: mpHud.players.filter((p) => p.connected).length })}<br/>${stats.fps} fps · ${stats.drawCalls} draws`;
      return;
    }
    const quests = [...runtime.state.quests.values()];
    $('quest-list').innerHTML = quests.map((q) => {
      const done = q.status === 'complete';
      return `<div class="quest${done ? ' done' : ''}"><span>${done ? '✓ ' : ''}${questTitle(q.def.questId, q.def.title)}</span><span class="prog">${q.progress}/${q.def.count}</span></div>`;
    }).join('') || `<div class="quest">${t('hud.none')}</div>`;
    const inv = [...runtime.state.inventory.entries()]
      .map(([id, n]) => `${itemName(id)} ×${n}`).join(' · ');
    $('inventory').textContent = t('hud.inventory', { items: inv || t('hud.inventoryEmpty') });
    const target = runtime.phase === 'running' ? runtime.currentInteractTarget() : null;
    const prompt = $('prompt');
    if (target) {
      const promptText = promptKeys.has(target.entityId) ? t(promptKeys.get(target.entityId)!) : resolveText(target.prompt);
      prompt.innerHTML = `<b>${settings.bindings['interact'] ?? 'E'}</b> ${promptText}`;
      prompt.style.display = 'block';
    } else {
      prompt.style.display = 'none';
    }
    const objectiveEl = $('objective');
    const allDone = quests.length > 0 && quests.every((q) => q.status === 'complete');
    if (allDone) {
      objectiveEl.textContent = t('hud.win');
      objectiveEl.style.display = 'block';
    } else if (runtime.objective) {
      objectiveEl.textContent = resolveText(runtime.objective);
      objectiveEl.style.display = 'block';
    } else {
      objectiveEl.style.display = 'none';
    }
    const stats = backend.stats();
    const mins = Math.floor(runtime.state.playTimeSec / 60);
    const secs = Math.floor(runtime.state.playTimeSec % 60);
    const sceneName = runtime.renderScene?.name || runtime.sceneId;
    $('status').innerHTML =
      `${sceneName} · ${runtime.player?.cameraMode === 'first' ? t('hud.firstPerson') : t('hud.thirdPerson')}<br/>` +
      `${stats.fps} fps · ${stats.drawCalls} draws · ${mins}:${String(secs).padStart(2, '0')}`;
  }

  requestAnimationFrame(loop);
}

main().catch((err) => {
  $('loading').textContent = t('hud.loadFailed', { error: err instanceof Error ? err.message : String(err) });
  console.error(err);
});
