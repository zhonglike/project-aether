// Visual novel (galgame) player mode.
//
// Activated with ?vn=<storyId> (loads vn/<storyId>/story.json + locales).
// Presentation only: all story logic lives in @aether/visual-novel's
// deterministic runtime. Voice plays per-line audio assets when present;
// BGM is a procedural WebAudio ambience (honestly labeled in settings —
// it is synthesized waves/pad, not recorded music).

import {
  VnRuntime, validateStory, voiceFor, autoDelayMs, slotMeta,
  type VnEvent, type VnSaveData, type VnStory, type VnView, type SkipMode,
} from '@aether/visual-novel';
import { StringTableSet, translate as coreTranslate, type LocaleTable } from '@aether/localization';

interface VnSettings {
  locale: string;
  textSpeed: number; // chars per second
  autoDelayBase: number;
  autoPerChar: number;
  skipMode: SkipMode;
  voiceVolume: number;
  bgmVolume: number;
  bgmMuted: boolean;
  reducedMotion: boolean;
}

const SAVE_SLOTS = 6;

const UI: Record<string, Record<string, string>> = {
  'zh-CN': {
    newGame: '新的故事', continue: '继续', gallery: 'CG 鉴赏', settings: '设置',
    backlog: '回想', save: '存档', load: '读档', title: '标题', auto: '自动', skip: '快进',
    empty: '（空）', slot: '存档位', saved: '已存档', loaded: '已读档', noSave: '没有存档',
    textSpeed: '文字速度', autoDelay: '自动间隔', voiceVol: '语音音量', bgmVol: '背景音量',
    bgmMute: '背景音静音', bgmNote: '背景音为程序化合成的环境音（海浪/氛围垫），非录制音乐。',
    voiceNote: '示例语音为本地 TTS 合成（espeak-ng），非真人配音。',
    language: '语言', reducedMotion: '减少动态效果', skipMode: '快进模式',
    skipOff: '关闭', skipRead: '仅已读', skipAll: '全部',
    endingReached: '— 完 —', backToTitle: '回到标题', cgLocked: '未解锁',
    loadFailed: '读档失败', storyFailed: '故事加载失败', clickToContinue: '点击继续',
    quickSave: '快速存档', quickLoad: '快速读档', close: '关闭',
  },
  en: {
    newGame: 'New Story', continue: 'Continue', gallery: 'CG Gallery', settings: 'Settings',
    backlog: 'Backlog', save: 'Save', load: 'Load', title: 'Title', auto: 'Auto', skip: 'Skip',
    empty: '(empty)', slot: 'Slot', saved: 'Saved', loaded: 'Loaded', noSave: 'No save data',
    textSpeed: 'Text speed', autoDelay: 'Auto delay', voiceVol: 'Voice volume', bgmVol: 'BGM volume',
    bgmMute: 'Mute BGM', bgmNote: 'BGM is procedural synthesized ambience (waves/pad), not recorded music.',
    voiceNote: 'Sample voices are local TTS (espeak-ng), not human acting.',
    language: 'Language', reducedMotion: 'Reduced motion', skipMode: 'Skip mode',
    skipOff: 'Off', skipRead: 'Read only', skipAll: 'All',
    endingReached: '— End —', backToTitle: 'Back to Title', cgLocked: 'Locked',
    loadFailed: 'Load failed', storyFailed: 'Failed to load story', clickToContinue: 'Click to continue',
    quickSave: 'Quick Save', quickLoad: 'Quick Load', close: 'Close',
  },
};

function loadSettings(): VnSettings {
  let stored: Partial<VnSettings> = {};
  try { stored = JSON.parse(localStorage.getItem('aether-vn-settings') ?? '{}') as Partial<VnSettings>; } catch { stored = {}; }
  const qs = new URLSearchParams(location.search);
  return {
    locale: qs.get('locale') ?? stored.locale ?? 'zh-CN',
    textSpeed: stored.textSpeed ?? 45,
    autoDelayBase: stored.autoDelayBase ?? 900,
    autoPerChar: stored.autoPerChar ?? 45,
    skipMode: stored.skipMode ?? 'read',
    voiceVolume: stored.voiceVolume ?? 0.9,
    bgmVolume: stored.bgmVolume ?? 0.35,
    bgmMuted: stored.bgmMuted ?? false,
    reducedMotion: stored.reducedMotion ?? false,
  };
}

// ---- procedural BGM (WebAudio): filtered noise swell (waves) + soft pad ----
class ProceduralBgm {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private nodes: AudioNode[] = [];
  private current: string | null = null;

  private ensure(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  setVolume(v: number, muted: boolean): void {
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : v, this.ctx.currentTime, 0.2);
  }

  play(track: string | null | undefined, volume: number, muted: boolean): void {
    if (track === undefined) return;
    if (track === this.current) { this.setVolume(volume, muted); return; }
    this.stopNodes();
    this.current = track;
    if (!track) return;
    const ctx = this.ensure();
    void ctx.resume();
    this.master!.gain.value = muted ? 0 : volume;
    // Wave noise: looped noise buffer through a slowly sweeping lowpass.
    const len = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; data[i] = last * 3.2; }
    const noise = ctx.createBufferSource();
    noise.buffer = buf; noise.loop = true;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420;
    const swell = ctx.createGain(); swell.gain.value = 0.5;
    const lfo = ctx.createOscillator(); lfo.frequency.value = track === 'tide-night' ? 0.05 : 0.09;
    const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.3;
    lfo.connect(lfoGain); lfoGain.connect(swell.gain);
    noise.connect(lp); lp.connect(swell); swell.connect(this.master!);
    noise.start(); lfo.start();
    this.nodes.push(noise, lfo);
    // Pad: two detuned sines on a slow chord (root depends on track).
    const root = track === 'tide-night' ? 110 : track === 'tide-dusk' ? 130.81 : 146.83;
    for (const mult of [1, 1.5, 2]) {
      const osc = ctx.createOscillator(); osc.type = 'sine'; osc.frequency.value = root * mult;
      const g = ctx.createGain(); g.gain.value = mult === 1 ? 0.05 : 0.025;
      osc.connect(g); g.connect(this.master!);
      osc.start();
      this.nodes.push(osc);
    }
  }

  private stopNodes(): void {
    for (const n of this.nodes) { try { (n as OscillatorNode).stop?.(); } catch { /* already stopped */ } try { n.disconnect(); } catch { /* noop */ } }
    this.nodes = [];
  }
}

export async function mountVn(storyId: string): Promise<void> {
  const base = `vn/${storyId}/`;
  const settings = loadSettings();
  const ui = (k: string) => UI[settings.locale]?.[k] ?? UI['en']?.[k] ?? k;
  const saveSettings = () => { try { localStorage.setItem('aether-vn-settings', JSON.stringify(settings)); } catch { /* noop */ } };

  const root = document.getElementById('game')!;
  root.innerHTML = '';
  document.querySelectorAll('.hud').forEach((el) => ((el as HTMLElement).style.display = 'none'));

  const style = document.createElement('style');
  style.textContent = `
    #vn { position: fixed; inset: 0; background: #0a0e14; overflow: hidden; font-family: system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; }
    #vn .bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transition: opacity .6s ease; }
    #vn .sprites { position: absolute; inset: 0; pointer-events: none; }
    #vn .sprite { position: absolute; bottom: 0; height: 92%; object-fit: contain; transition: opacity .45s ease, transform .45s ease; filter: drop-shadow(0 6px 18px rgba(0,0,0,.45)); }
    #vn .sprite.left { left: 4%; } #vn .sprite.center { left: 50%; transform: translateX(-50%); } #vn .sprite.right { right: 4%; }
    #vn .sprite.dim { filter: brightness(.62) drop-shadow(0 6px 18px rgba(0,0,0,.45)); }
    #vn .dialogue { position: absolute; left: 50%; transform: translateX(-50%); bottom: 3.5%; width: min(1060px, 94vw); background: rgba(8,12,20,.82); border: 1px solid rgba(255,255,255,.22); border-radius: 14px; padding: 18px 24px 14px; cursor: pointer; backdrop-filter: blur(4px); }
    #vn .speaker { font-size: 16px; font-weight: 700; margin-bottom: 6px; letter-spacing: .04em; }
    #vn .text { font-size: 19px; line-height: 1.65; min-height: 62px; color: #f4f6fa; }
    #vn .hint { text-align: right; color: #9fb4cc; font-size: 12px; margin-top: 6px; }
    #vn .toolbar { position: absolute; top: 12px; right: 12px; display: flex; gap: 8px; z-index: 5; flex-wrap: wrap; justify-content: flex-end; }
    #vn .toolbar button, #vn .panel button { background: rgba(10,16,26,.85); color: #eef3fa; border: 1px solid rgba(255,255,255,.3); border-radius: 8px; padding: 7px 13px; font-size: 14px; cursor: pointer; }
    #vn .toolbar button.on { background: #2b6cb0; border-color: #7fd4ff; }
    #vn .toolbar button:focus-visible, #vn .panel button:focus-visible, #vn .choice:focus-visible { outline: 3px solid #7fd4ff; outline-offset: 2px; }
    #vn .choices { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; background: rgba(4,8,14,.45); z-index: 4; }
    #vn .choice { min-width: min(520px, 86vw); padding: 15px 22px; font-size: 18px; background: rgba(10,18,30,.92); color: #f4f6fa; border: 1px solid rgba(255,255,255,.4); border-radius: 12px; cursor: pointer; }
    #vn .choice:hover { border-color: #7fd4ff; background: rgba(20,38,60,.95); }
    #vn .screen { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px; background: rgba(5,9,16,.72); z-index: 6; padding: 20px; overflow-y: auto; }
    #vn .screen h1 { font-size: clamp(30px, 6vw, 54px); letter-spacing: .18em; color: #fff; text-shadow: 0 2px 18px rgba(0,0,0,.7); }
    #vn .screen .menu button { display: block; width: min(320px, 80vw); margin: 8px auto; padding: 13px; font-size: 17px; background: rgba(12,20,34,.9); color: #f4f6fa; border: 1px solid rgba(255,255,255,.35); border-radius: 10px; cursor: pointer; }
    #vn .panel { background: rgba(10,16,26,.96); border: 1px solid rgba(255,255,255,.25); border-radius: 14px; padding: 22px; width: min(680px, 94vw); max-height: 86vh; overflow-y: auto; color: #eef3fa; }
    #vn .panel h2 { margin-bottom: 14px; font-size: 19px; }
    #vn .slot { display: flex; justify-content: space-between; align-items: center; gap: 12px; border: 1px solid rgba(255,255,255,.18); border-radius: 10px; padding: 10px 14px; margin: 8px 0; }
    #vn .slot .meta { font-size: 13px; color: #b9c9dd; overflow-wrap: anywhere; }
    #vn .backlog-entry { margin: 10px 0; font-size: 15px; line-height: 1.6; }
    #vn .backlog-entry b { margin-right: 8px; }
    #vn .row { display: flex; justify-content: space-between; align-items: center; gap: 14px; margin: 10px 0; font-size: 15px; }
    #vn .row select, #vn .row input[type=range] { accent-color: #7fd4ff; }
    #vn .row select { background: #16233a; color: #eef3fa; border: 1px solid rgba(255,255,255,.3); border-radius: 6px; padding: 5px 8px; }
    #vn .note { font-size: 12px; color: #93a9c4; line-height: 1.6; margin-top: 10px; }
    #vn .gallery-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 12px; }
    #vn .gallery-item img { width: 100%; border-radius: 10px; border: 1px solid rgba(255,255,255,.25); }
    #vn .gallery-item .locked { aspect-ratio: 16/9; display: flex; align-items: center; justify-content: center; background: #131d2e; border-radius: 10px; color: #7d93b3; border: 1px solid rgba(255,255,255,.18); }
    #vn .toast { position: absolute; top: 14%; left: 50%; transform: translateX(-50%); background: rgba(8,14,24,.92); border: 1px solid rgba(255,255,255,.35); padding: 10px 22px; border-radius: 999px; z-index: 9; font-size: 15px; }
    #vn.reduced .bg, #vn.reduced .sprite { transition: none; }
    @media (max-width: 640px) { #vn .text { font-size: 16px; } #vn .sprite { height: 78%; } }
  `;
  document.head.appendChild(style);

  const el = document.createElement('div');
  el.id = 'vn';
  if (settings.reducedMotion) el.classList.add('reduced');
  el.innerHTML = `
    <img class="bg" alt="" />
    <div class="sprites"></div>
    <div class="toolbar"></div>
    <div class="dialogue" role="button" tabindex="0" aria-live="polite">
      <div class="speaker"></div><div class="text"></div><div class="hint"></div>
    </div>
    <div class="overlay"></div>`;
  root.appendChild(el);
  const bgImg = el.querySelector('.bg') as HTMLImageElement;
  const spritesEl = el.querySelector('.sprites') as HTMLDivElement;
  const toolbar = el.querySelector('.toolbar') as HTMLDivElement;
  const dialogue = el.querySelector('.dialogue') as HTMLDivElement;
  const speakerEl = el.querySelector('.speaker') as HTMLDivElement;
  const textEl = el.querySelector('.text') as HTMLDivElement;
  const hintEl = el.querySelector('.hint') as HTMLDivElement;
  const overlay = el.querySelector('.overlay') as HTMLDivElement;

  // ---- load story + locales ----
  let story: VnStory;
  const tables = new StringTableSet('en');
  try {
    const [storyRes, zhRes, enRes] = await Promise.all([
      fetch(`${base}story.json`), fetch(`${base}locales/zh-CN.json`), fetch(`${base}locales/en.json`),
    ]);
    if (!storyRes.ok) throw new Error(`story HTTP ${storyRes.status}`);
    const raw = (await storyRes.json()) as VnStory;
    const zh = (await zhRes.json()) as LocaleTable;
    const en = (await enRes.json()) as LocaleTable;
    tables.addTable(en); tables.addTable(zh);
    const result = validateStory(raw, {
      localeKeys: { 'zh-CN': new Set(Object.keys(zh.entries)), en: new Set(Object.keys(en.entries)) },
    });
    if (!result.ok || !result.story) throw new Error(result.issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    story = result.story;
  } catch (e) {
    overlay.innerHTML = `<div class="screen"><h1>${ui('storyFailed')}</h1><div class="note">${(e as Error).message}</div></div>`;
    return;
  }
  const t = (key: string) => coreTranslate(tables, settings.locale, key, {});
  document.title = `${t(story.titleKey)} — Aether`;

  const runtime = new VnRuntime(story);
  runtime.skipMode = settings.skipMode;
  const bgm = new ProceduralBgm();
  const voiceAudio = new Audio();
  voiceAudio.preload = 'auto';

  // persistent gallery (CGs + endings survive across runs)
  const galleryKey = `aether-vn-gallery-${story.id}`;
  const loadGallery = (): { cgs: string[]; endings: string[] } => {
    try { return JSON.parse(localStorage.getItem(galleryKey) ?? '{"cgs":[],"endings":[]}'); } catch { return { cgs: [], endings: [] }; }
  };
  const saveGallery = () => {
    const g = loadGallery();
    const cgs = new Set([...g.cgs, ...runtime.getUnlockedCgs()]);
    const endings = new Set([...g.endings, ...runtime.getVisitedEndings()]);
    try { localStorage.setItem(galleryKey, JSON.stringify({ cgs: [...cgs], endings: [...endings] })); } catch { /* noop */ }
  };

  let typeTimer: number | null = null;
  let autoTimer: number | null = null;
  let typing = false;
  let fullText = '';
  let autoMode = false;
  let started = false;

  const toast = (msg: string) => {
    const d = document.createElement('div');
    d.className = 'toast'; d.textContent = msg;
    el.appendChild(d);
    setTimeout(() => d.remove(), 1800);
  };

  const charById = (id: string | null | undefined) => story.characters.find((c) => c.id === id);

  function renderSprites(view: VnView): void {
    spritesEl.innerHTML = '';
    for (const sp of view.sprites) {
      const ch = charById(sp.character);
      if (!ch) continue;
      const img = document.createElement('img');
      img.className = `sprite ${sp.position}`;
      img.src = base + (ch.expressions[sp.expression] ?? '');
      img.alt = t(ch.nameKey);
      if (view.line?.speaker && view.line.speaker !== sp.character) img.classList.add('dim');
      spritesEl.appendChild(img);
    }
  }

  function playVoice(view: VnView): void {
    voiceAudio.pause();
    if (!view.line) return;
    const ref = voiceFor(view.line, settings.locale);
    if (!ref) return;
    voiceAudio.src = base + ref;
    voiceAudio.volume = settings.voiceVolume;
    void voiceAudio.play().catch(() => { /* autoplay policy: first gesture unlocks */ });
  }

  function showLine(view: VnView): void {
    renderSprites(view);
    const line = view.line;
    if (!line) { speakerEl.textContent = ''; textEl.textContent = ''; return; }
    const ch = charById(line.speaker);
    speakerEl.textContent = ch ? t(ch.nameKey) : '';
    speakerEl.style.color = ch?.color ?? '#ffd9a0';
    fullText = line.text ?? t(line.textKey);
    hintEl.textContent = ui('clickToContinue');
    playVoice(view);
    if (typeTimer) window.clearInterval(typeTimer);
    typing = true;
    let shown = 0;
    const chars = [...fullText];
    textEl.textContent = '';
    const stepMs = Math.max(8, Math.round(1000 / settings.textSpeed));
    typeTimer = window.setInterval(() => {
      shown += 1;
      textEl.textContent = chars.slice(0, shown).join('');
      if (shown >= chars.length) finishTyping();
    }, stepMs);
    scheduleAuto();
  }

  function finishTyping(): void {
    if (typeTimer) { window.clearInterval(typeTimer); typeTimer = null; }
    typing = false;
    textEl.textContent = fullText;
    scheduleAuto();
  }

  function scheduleAuto(): void {
    if (autoTimer) { window.clearTimeout(autoTimer); autoTimer = null; }
    if (!autoMode || typing) return;
    const view = runtime.view();
    if (view.choices || view.finished) return;
    const delay = autoDelayMs(fullText, settings.autoDelayBase, settings.autoPerChar);
    autoTimer = window.setTimeout(() => { applyEvents(runtime.advance()); }, delay);
  }

  function showChoices(view: VnView): void {
    if (!view.choices) return;
    const wrap = document.createElement('div');
    wrap.className = 'choices';
    view.choices.forEach((vc, i) => {
      const b = document.createElement('button');
      b.className = 'choice';
      b.textContent = vc.choice.text ?? t(vc.choice.textKey);
      b.addEventListener('click', () => { overlay.innerHTML = ''; applyEvents(runtime.choose(i)); });
      wrap.appendChild(b);
    });
    overlay.innerHTML = '';
    overlay.appendChild(wrap);
    (wrap.querySelector('.choice') as HTMLButtonElement | null)?.focus();
  }

  function showEnding(view: VnView): void {
    saveGallery();
    const ending = story.endings.find((e) => e.id === view.endingId);
    overlay.innerHTML = `<div class="screen">
      <h1>${ending ? t(ending.titleKey) : ''}</h1>
      <div>${ui('endingReached')}</div>
      <div class="menu"><button id="vn-back-title">${ui('backToTitle')}</button></div></div>`;
    document.getElementById('vn-back-title')?.addEventListener('click', () => showTitle());
  }

  function applyEvents(events: VnEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'scene') {
        if (ev.background) bgImg.src = base + ev.background;
        bgm.play(ev.bgm, settings.bgmVolume, settings.bgmMuted);
      } else if (ev.type === 'cg') {
        saveGallery();
        const cg = story.cgs.find((c) => c.id === ev.cgId);
        if (cg) toast(`CG: ${t(cg.titleKey)}`);
      } else if (ev.type === 'stuck') {
        toast(`⚠ ${ev.reason}`);
      }
    }
    const view = runtime.view();
    if (view.finished) { showEnding(view); return; }
    if (view.choices) { renderSprites(view); showChoices(view); return; }
    showLine(view);
  }

  function advanceUi(): void {
    if (!started) return;
    const view = runtime.view();
    if (view.choices || view.finished) return;
    if (typing) { finishTyping(); return; }
    applyEvents(runtime.advance());
  }

  dialogue.addEventListener('click', advanceUi);
  el.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('.toolbar,.panel,.screen,.choices')) return;
    if (e.target === bgImg || e.target === spritesEl) advanceUi();
  });
  window.addEventListener('keydown', (e) => {
    if (!started || overlay.querySelector('.screen,.panel')) return;
    if (e.code === 'Space' || e.code === 'Enter') {
      const view = runtime.view();
      if (!view.choices) { e.preventDefault(); advanceUi(); }
    } else if (e.code === 'KeyB') showBacklog();
    else if (e.code === 'Escape') showTitle();
  });

  // ---- toolbar ----
  function buildToolbar(): void {
    toolbar.innerHTML = '';
    const mk = (label: string, fn: () => void, on = false) => {
      const b = document.createElement('button');
      b.textContent = label;
      if (on) b.classList.add('on');
      b.addEventListener('click', fn);
      toolbar.appendChild(b);
      return b;
    };
    mk(ui('backlog'), showBacklog);
    mk(ui('save'), () => showSlots('save'));
    mk(ui('load'), () => showSlots('load'));
    mk(ui('auto'), () => { autoMode = !autoMode; buildToolbar(); scheduleAuto(); }, autoMode);
    mk(`${ui('skip')}: ${settings.skipMode === 'off' ? ui('skipOff') : settings.skipMode === 'read' ? ui('skipRead') : ui('skipAll')}`, () => {
      settings.skipMode = settings.skipMode === 'off' ? 'read' : settings.skipMode === 'read' ? 'all' : 'off';
      runtime.skipMode = settings.skipMode;
      saveSettings(); buildToolbar();
    }, settings.skipMode !== 'off');
    mk(ui('settings'), showSettings);
    mk(ui('title'), showTitle);
  }

  function closeOverlay(): void { overlay.innerHTML = ''; }

  function panel(html: string): HTMLDivElement {
    overlay.innerHTML = `<div class="screen"><div class="panel">${html}</div></div>`;
    return overlay.querySelector('.panel') as HTMLDivElement;
  }

  function showBacklog(): void {
    const entries = runtime.getBacklog();
    const p = panel(`<h2>${ui('backlog')}</h2><div>${entries.map((b) => {
      const ch = charById(b.speaker);
      return `<div class="backlog-entry">${ch ? `<b style="color:${ch.color ?? '#ffd9a0'}">${t(ch.nameKey)}</b>` : ''}${b.text ?? t(b.textKey)}</div>`;
    }).join('') || ui('empty')}</div><button id="vn-close">${ui('close')}</button>`);
    p.querySelector('#vn-close')?.addEventListener('click', closeOverlay);
    p.scrollTop = p.scrollHeight;
  }

  const slotKey = (slot: number) => `aether-vn-save-${story.id}-${slot}`;
  function readSlot(slot: number): VnSaveData | null {
    try {
      const raw = localStorage.getItem(slotKey(slot));
      return raw ? (JSON.parse(raw) as VnSaveData) : null;
    } catch { return null; }
  }

  function showSlots(mode: 'save' | 'load'): void {
    const rows: string[] = [];
    for (let s = 0; s < SAVE_SLOTS; s++) {
      const save = readSlot(s);
      const meta = save ? slotMeta(s, save) : null;
      rows.push(`<div class="slot"><div><div>${ui('slot')} ${s + 1}</div><div class="meta">${meta ? `${meta.sceneId} · ${meta.savedAt.slice(0, 19).replace('T', ' ')}<br/>${meta.previewKey ? t(meta.previewKey) : ''}` : ui('empty')}</div></div><button data-slot="${s}">${mode === 'save' ? ui('save') : ui('load')}</button></div>`);
    }
    const p = panel(`<h2>${mode === 'save' ? ui('save') : ui('load')}</h2>${rows.join('')}<button id="vn-close">${ui('close')}</button>`);
    p.querySelector('#vn-close')?.addEventListener('click', closeOverlay);
    p.querySelectorAll('button[data-slot]').forEach((b) => b.addEventListener('click', () => {
      const slot = Number((b as HTMLButtonElement).dataset.slot);
      if (mode === 'save') {
        try { localStorage.setItem(slotKey(slot), JSON.stringify(runtime.snapshot())); toast(ui('saved')); showSlots('save'); }
        catch { toast(ui('loadFailed')); }
      } else {
        const save = readSlot(slot);
        if (!save) { toast(ui('noSave')); return; }
        try {
          started = true;
          closeOverlay();
          applyEvents(runtime.restore(save));
          toast(ui('loaded'));
        } catch (e) { toast(`${ui('loadFailed')}: ${(e as Error).message}`); }
      }
    }));
  }

  function showGallery(): void {
    const g = loadGallery();
    const items = story.cgs.map((cg) => {
      const unlocked = g.cgs.includes(cg.id);
      return `<div class="gallery-item">${unlocked ? `<img src="${base + cg.asset}" alt="${t(cg.titleKey)}" />` : `<div class="locked">${ui('cgLocked')}</div>`}<div class="note">${unlocked ? t(cg.titleKey) : '???'}</div></div>`;
    }).join('');
    const endings = story.endings.map((e) => `<div class="backlog-entry">${g.endings.includes(e.id) ? '✓' : '·'} ${t(e.titleKey)}</div>`).join('');
    const p = panel(`<h2>${ui('gallery')}</h2><div class="gallery-grid">${items}</div>${endings}<button id="vn-close">${ui('close')}</button>`);
    p.querySelector('#vn-close')?.addEventListener('click', () => showTitle());
  }

  function showSettings(): void {
    const p = panel(`<h2>${ui('settings')}</h2>
      <div class="row"><label>${ui('language')}</label><select id="s-locale"><option value="zh-CN">中文</option><option value="en">English</option></select></div>
      <div class="row"><label>${ui('textSpeed')}</label><input id="s-speed" type="range" min="10" max="120" step="5" value="${settings.textSpeed}" /></div>
      <div class="row"><label>${ui('autoDelay')}</label><input id="s-auto" type="range" min="200" max="3000" step="100" value="${settings.autoDelayBase}" /></div>
      <div class="row"><label>${ui('skipMode')}</label><select id="s-skip"><option value="off">${ui('skipOff')}</option><option value="read">${ui('skipRead')}</option><option value="all">${ui('skipAll')}</option></select></div>
      <div class="row"><label>${ui('voiceVol')}</label><input id="s-voice" type="range" min="0" max="1" step="0.05" value="${settings.voiceVolume}" /></div>
      <div class="row"><label>${ui('bgmVol')}</label><input id="s-bgm" type="range" min="0" max="1" step="0.05" value="${settings.bgmVolume}" /></div>
      <div class="row"><label>${ui('bgmMute')}</label><input id="s-mute" type="checkbox" ${settings.bgmMuted ? 'checked' : ''} /></div>
      <div class="row"><label>${ui('reducedMotion')}</label><input id="s-motion" type="checkbox" ${settings.reducedMotion ? 'checked' : ''} /></div>
      <div class="note">${ui('bgmNote')}<br/>${ui('voiceNote')}</div>
      <button id="vn-close">${ui('close')}</button>`);
    const localeSel = p.querySelector('#s-locale') as HTMLSelectElement;
    localeSel.value = settings.locale;
    localeSel.addEventListener('change', () => {
      settings.locale = localeSel.value; saveSettings();
      document.title = `${t(story.titleKey)} — Aether`;
      buildToolbar();
      if (started) showLine(runtime.view());
      showSettings();
    });
    (p.querySelector('#s-speed') as HTMLInputElement).addEventListener('input', (e) => { settings.textSpeed = Number((e.target as HTMLInputElement).value); saveSettings(); });
    (p.querySelector('#s-auto') as HTMLInputElement).addEventListener('input', (e) => { settings.autoDelayBase = Number((e.target as HTMLInputElement).value); saveSettings(); });
    const skipSel = p.querySelector('#s-skip') as HTMLSelectElement;
    skipSel.value = settings.skipMode;
    skipSel.addEventListener('change', () => { settings.skipMode = skipSel.value as SkipMode; runtime.skipMode = settings.skipMode; saveSettings(); buildToolbar(); });
    (p.querySelector('#s-voice') as HTMLInputElement).addEventListener('input', (e) => { settings.voiceVolume = Number((e.target as HTMLInputElement).value); voiceAudio.volume = settings.voiceVolume; saveSettings(); });
    (p.querySelector('#s-bgm') as HTMLInputElement).addEventListener('input', (e) => { settings.bgmVolume = Number((e.target as HTMLInputElement).value); bgm.setVolume(settings.bgmVolume, settings.bgmMuted); saveSettings(); });
    (p.querySelector('#s-mute') as HTMLInputElement).addEventListener('change', (e) => { settings.bgmMuted = (e.target as HTMLInputElement).checked; bgm.setVolume(settings.bgmVolume, settings.bgmMuted); saveSettings(); });
    (p.querySelector('#s-motion') as HTMLInputElement).addEventListener('change', (e) => { settings.reducedMotion = (e.target as HTMLInputElement).checked; el.classList.toggle('reduced', settings.reducedMotion); saveSettings(); });
    p.querySelector('#vn-close')?.addEventListener('click', () => { if (started) closeOverlay(); else showTitle(); });
  }

  function showTitle(): void {
    started = false;
    autoMode = false;
    if (autoTimer) window.clearTimeout(autoTimer);
    voiceAudio.pause();
    bgImg.src = base + (story.scenes[0]?.background ?? '');
    spritesEl.innerHTML = '';
    dialogue.style.display = 'none';
    toolbar.style.display = 'none';
    const hasSave = Array.from({ length: SAVE_SLOTS }, (_, s) => readSlot(s)).some(Boolean);
    overlay.innerHTML = `<div class="screen">
      <h1>${t(story.titleKey)}</h1>
      <div class="menu">
        <button id="vn-new">${ui('newGame')}</button>
        ${hasSave ? `<button id="vn-continue">${ui('continue')}</button>` : ''}
        <button id="vn-gallery">${ui('gallery')}</button>
        <button id="vn-settings">${ui('settings')}</button>
      </div></div>`;
    document.getElementById('vn-new')?.addEventListener('click', () => {
      started = true;
      dialogue.style.display = ''; toolbar.style.display = '';
      closeOverlay();
      buildToolbar();
      applyEvents(runtime.start());
    });
    document.getElementById('vn-continue')?.addEventListener('click', () => {
      dialogue.style.display = ''; toolbar.style.display = '';
      buildToolbar();
      showSlots('load');
    });
    document.getElementById('vn-gallery')?.addEventListener('click', showGallery);
    document.getElementById('vn-settings')?.addEventListener('click', showSettings);
  }

  buildToolbar();
  showTitle();

  // ---- E2E hooks ----
  const w = window as unknown as Record<string, unknown>;
  w.__vn = { runtime, story, settings };
  const vnauto = new URLSearchParams(location.search).get('vnauto');
  if (vnauto === 'good' || vnauto === 'normal') {
    // Scripted playthrough: instant text, deterministic picks, mid-game
    // save -> fresh runtime -> restore -> continue to the ending.
    settings.textSpeed = 100000;
    const picks = vnauto === 'good' ? [0, 0, 0] : [1, 1, 1, 1];
    started = true;
    dialogue.style.display = ''; toolbar.style.display = '';
    closeOverlay();
    buildToolbar();
    applyEvents(runtime.start());
    let pi = 0;
    let savedRestored = false;
    let guard = 0;
    const step = () => {
      const view = runtime.view();
      if (view.finished) {
        w.__vnResult = {
          ending: view.endingId, cgs: runtime.getUnlockedCgs(),
          flags: runtime.getFlags(), lines: runtime.getBacklog().length,
          savedRestored, locale: settings.locale,
        };
        return;
      }
      if (guard++ > 600) { w.__vnResult = { error: 'guard-exceeded' }; return; }
      if (!savedRestored && runtime.getBacklog().length >= 20) {
        const snap = runtime.snapshot();
        const fresh = new VnRuntime(story);
        fresh.skipMode = runtime.skipMode;
        // swap in the restored runtime state via restore on same instance
        // is not enough to prove independence: verify hash + restore fresh.
        const evs = fresh.restore(snap);
        savedRestored = fresh.view().sceneId === view.sceneId && fresh.view().lineIndex === view.lineIndex;
        applyEvents(runtime.restore(snap));
        void evs;
        setTimeout(step, 5);
        return;
      }
      if (typing) { finishTyping(); setTimeout(step, 5); return; }
      if (view.choices) {
        overlay.innerHTML = '';
        applyEvents(runtime.choose(picks[Math.min(pi++, picks.length - 1)]!));
      } else {
        applyEvents(runtime.advance());
      }
      setTimeout(step, 5);
    };
    setTimeout(step, 50);
  }
}
