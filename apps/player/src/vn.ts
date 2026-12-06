// Visual novel (galgame) player mode — Kirikiri2/KAG feature surface.
//
// Activated with ?vn=<storyId> (loads vn/<storyId>/story.json + locales).
// Presentation only: story logic lives in @aether/visual-novel's
// deterministic runtime. Features: transitions (crossfade / universal
// rule-image / scroll / mosaic, double-buffered), layer motion + filters,
// layered characters with blink, weather particles, movie layer, ruby +
// inline text effects, separate name window, hide-UI, voice-aware auto,
// Ctrl-hold skip, wheel backlog with voice replay, BGM/SE/Voice channels
// with crossfades and loop points, 12 save slots with thumbnails + quick
// save/load, persistent system variables, CG gallery + scene
// recollection, image buttons, clickable regions, full keyboard map.
// BGM procedural tracks are synthesized ambience (labeled in settings);
// file tracks play as audio assets. Sample voices are local TTS.

import {
  VnRuntime, validateStory, voiceFor, autoDelayMs,
  type VnEvent, type VnSaveData, type VnStory, type VnView, type SkipMode,
  type VnFilter, type VnMotion, type VnScene, type VnTransition,
} from '@aether/visual-novel';
import { StringTableSet, translate as coreTranslate, type LocaleTable } from '@aether/localization';

interface VnSettings {
  locale: string;
  textSpeed: number;
  autoDelayBase: number;
  autoPerChar: number;
  skipMode: SkipMode;
  skipUnread: boolean;
  voiceVolume: number;
  bgmVolume: number;
  seVolume: number;
  bgmMuted: boolean;
  windowOpacity: number;
  reducedMotion: boolean;
}

const SAVE_SLOTS = 12;
const QUICK_SLOT = 12;

const UI: Record<string, Record<string, string>> = {
  'zh-CN': {
    newGame: '新的故事', continue: '继续', gallery: 'CG 鉴赏', settings: '设置',
    backlog: '回想', save: '存档', load: '读档', title: '标题', auto: '自动', skip: '快进',
    empty: '（空）', slot: '存档位', saved: '已存档', loaded: '已读档', noSave: '没有存档',
    textSpeed: '文字速度', autoDelay: '自动间隔', voiceVol: '语音音量', bgmVol: '背景音量', seVol: '音效音量',
    bgmMute: '背景音静音', bgmNote: '背景音为程序化合成的环境音（海浪/氛围垫），非录制音乐；文件音轨按资产播放。',
    voiceNote: '示例语音为本地 TTS 合成（espeak-ng），非真人配音。',
    language: '语言', reducedMotion: '减少动态效果', skipMode: '快进模式', skipUnread: '快进未读文本',
    skipOff: '关闭', skipRead: '仅已读', skipAll: '全部',
    endingReached: '— 完 —', backToTitle: '回到标题', cgLocked: '未解锁',
    loadFailed: '读档失败', storyFailed: '故事加载失败', clickToContinue: '点击继续',
    quickSave: '快速存档', quickLoad: '快速读档', close: '关闭',
    menu: '菜单', hideUi: '隐藏界面', windowOpacity: '消息窗不透明度', fullscreen: '全屏',
    recollection: '场景回想', scenes: '场景', cgTab: 'CG', lockedScene: '未解锁',
    choiceMade: '选择', replayVoice: '重播语音', skipMovie: '跳过', recollectionDone: '回想结束',
    quickSaved: '已快速存档', quickLoaded: '已快速读档',
  },
  en: {
    newGame: 'New Story', continue: 'Continue', gallery: 'CG Gallery', settings: 'Settings',
    backlog: 'Backlog', save: 'Save', load: 'Load', title: 'Title', auto: 'Auto', skip: 'Skip',
    empty: '(empty)', slot: 'Slot', saved: 'Saved', loaded: 'Loaded', noSave: 'No save data',
    textSpeed: 'Text speed', autoDelay: 'Auto delay', voiceVol: 'Voice volume', bgmVol: 'BGM volume', seVol: 'SE volume',
    bgmMute: 'Mute BGM', bgmNote: 'Procedural BGM is synthesized ambience (waves/pad), not recorded music; file tracks play as assets.',
    voiceNote: 'Sample voices are local TTS (espeak-ng), not human acting.',
    language: 'Language', reducedMotion: 'Reduced motion', skipMode: 'Skip mode', skipUnread: 'Skip unread text',
    skipOff: 'Off', skipRead: 'Read only', skipAll: 'All',
    endingReached: '— End —', backToTitle: 'Back to Title', cgLocked: 'Locked',
    loadFailed: 'Load failed', storyFailed: 'Failed to load story', clickToContinue: 'Click to continue',
    quickSave: 'Quick Save', quickLoad: 'Quick Load', close: 'Close',
    menu: 'Menu', hideUi: 'Hide UI', windowOpacity: 'Message window opacity', fullscreen: 'Fullscreen',
    recollection: 'Scene Recollection', scenes: 'Scenes', cgTab: 'CG', lockedScene: 'Locked',
    choiceMade: 'Choice', replayVoice: 'Replay voice', skipMovie: 'Skip', recollectionDone: 'Recollection ended',
    quickSaved: 'Quick saved', quickLoaded: 'Quick loaded',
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
    skipUnread: stored.skipUnread ?? false,
    voiceVolume: stored.voiceVolume ?? 0.9,
    bgmVolume: stored.bgmVolume ?? 0.35,
    seVolume: stored.seVolume ?? 0.8,
    bgmMuted: stored.bgmMuted ?? false,
    windowOpacity: stored.windowOpacity ?? 0.82,
    reducedMotion: stored.reducedMotion ?? false,
  };
}

// ---- text markup: ruby [base|ruby], [color=#hex], [size=1.3], [b],
// [shake], [wait=ms], [speed=cps] ----
interface TextSegment { text: string; ruby?: string | undefined; color?: string | undefined; size?: number | undefined; bold?: boolean | undefined; shake?: boolean | undefined; waitMs?: number | undefined; speed?: number | undefined }
function parseMarkup(raw: string): TextSegment[] {
  const segs: TextSegment[] = [];
  const stack: { color?: string | undefined; size?: number | undefined; bold?: boolean | undefined; shake?: boolean | undefined } = {};
  let i = 0;
  const pushText = (text: string) => {
    if (!text) return;
    segs.push({ text, color: stack.color, size: stack.size, bold: stack.bold, shake: stack.shake });
  };
  while (i < raw.length) {
    const open = raw.indexOf('[', i);
    if (open < 0) { pushText(raw.slice(i)); break; }
    if (open > i) pushText(raw.slice(i, open));
    const close = raw.indexOf(']', open);
    if (close < 0) { pushText(raw.slice(open)); break; }
    const tag = raw.slice(open + 1, close);
    if (tag.includes('|')) {
      const [base, ruby] = tag.split('|');
      segs.push({ text: base ?? '', ruby: ruby ?? '', color: stack.color, size: stack.size, bold: stack.bold, shake: stack.shake });
    } else if (tag.startsWith('color=')) stack.color = tag.slice(6);
    else if (tag === '/color') delete stack.color;
    else if (tag.startsWith('size=')) stack.size = Number(tag.slice(5)) || undefined;
    else if (tag === '/size') delete stack.size;
    else if (tag === 'b') stack.bold = true;
    else if (tag === '/b') delete stack.bold;
    else if (tag === 'shake') stack.shake = true;
    else if (tag === '/shake') delete stack.shake;
    else if (tag.startsWith('wait=')) segs.push({ text: '', waitMs: Number(tag.slice(5)) || 0 });
    else if (tag.startsWith('speed=')) segs.push({ text: '', speed: Number(tag.slice(6)) || undefined });
    else pushText(raw.slice(open, close + 1));
    i = close + 1;
  }
  return segs;
}
function plainText(raw: string): string {
  return parseMarkup(raw).map((s) => s.text).join('');
}

// ---- BGM: procedural WebAudio ambience + file tracks, crossfaded ----
class BgmPlayer {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private procNodes: AudioNode[] = [];
  private fileAudio: HTMLAudioElement | null = null;
  private fileFadeTimer: number | null = null;
  private current: string | null = null;
  private loopStart = 0;
  private loopEnd = 0;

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
    if (this.fileAudio) this.fileAudio.volume = muted ? 0 : v;
  }

  play(track: string | null | undefined, base: string, volume: number, muted: boolean, fadeMs = 800, loop?: { start: number; end: number }): void {
    if (track === undefined) return;
    if (track === this.current) { this.setVolume(volume, muted); return; }
    const isFile = !!track && (track.includes('/') || /\.(ogg|mp3|wav|m4a)$/.test(track));
    const fadeOut = () => {
      if (this.master && this.ctx) this.master.gain.setTargetAtTime(0, this.ctx.currentTime, fadeMs / 3000);
      if (this.fileAudio) {
        const a = this.fileAudio;
        const step = a.volume / Math.max(1, fadeMs / 50);
        if (this.fileFadeTimer) window.clearInterval(this.fileFadeTimer);
        this.fileFadeTimer = window.setInterval(() => {
          a.volume = Math.max(0, a.volume - step);
          if (a.volume <= 0.01) { a.pause(); if (this.fileFadeTimer) window.clearInterval(this.fileFadeTimer); }
        }, 50);
      }
    };
    fadeOut();
    const startNew = () => {
      this.stopProc();
      if (this.fileAudio) { this.fileAudio.pause(); this.fileAudio = null; }
      this.current = track;
      if (!track) return;
      if (isFile) {
        const a = new Audio(base + track);
        a.loop = !loop;
        a.volume = 0;
        this.loopStart = loop?.start ?? 0;
        this.loopEnd = loop?.end ?? 0;
        if (loop) {
          a.addEventListener('timeupdate', () => {
            if (this.loopEnd > 0 && a.currentTime >= this.loopEnd) a.currentTime = this.loopStart;
          });
        }
        this.fileAudio = a;
        void a.play().catch(() => { /* gesture unlocks */ });
        const target = muted ? 0 : volume;
        const step = target / Math.max(1, fadeMs / 50);
        if (this.fileFadeTimer) window.clearInterval(this.fileFadeTimer);
        this.fileFadeTimer = window.setInterval(() => {
          a.volume = Math.min(target, a.volume + step);
          if (a.volume >= target - 0.001 && this.fileFadeTimer) window.clearInterval(this.fileFadeTimer);
        }, 50);
        return;
      }
      const ctx = this.ensure();
      void ctx.resume();
      this.master!.gain.setTargetAtTime(muted ? 0 : volume, ctx.currentTime, fadeMs / 3000);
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
      this.procNodes.push(noise, lfo);
      const root = track === 'tide-night' ? 110 : track === 'tide-dusk' ? 130.81 : 146.83;
      for (const mult of [1, 1.5, 2]) {
        const osc = ctx.createOscillator(); osc.type = 'sine'; osc.frequency.value = root * mult;
        const g = ctx.createGain(); g.gain.value = mult === 1 ? 0.05 : 0.025;
        osc.connect(g); g.connect(this.master!);
        osc.start();
        this.procNodes.push(osc);
      }
    };
    window.setTimeout(startNew, Math.min(fadeMs, 1200) / 2);
  }

  private stopProc(): void {
    for (const n of this.procNodes) { try { (n as OscillatorNode).stop?.(); } catch { /* stopped */ } try { n.disconnect(); } catch { /* noop */ } }
    this.procNodes = [];
  }
}

function filterCss(f?: VnFilter): string {
  if (!f) return '';
  const parts: string[] = [];
  if (f.grayscale) parts.push(`grayscale(${f.grayscale})`);
  if (f.sepia) parts.push(`sepia(${f.sepia})`);
  if (f.blurPx) parts.push(`blur(${f.blurPx}px)`);
  if (f.brightness !== undefined) parts.push(`brightness(${f.brightness})`);
  return parts.join(' ');
}

const EASING_CSS: Record<string, string> = {
  linear: 'linear', 'ease-in': 'cubic-bezier(.42,0,1,1)', 'ease-out': 'cubic-bezier(0,0,.58,1)', 'ease-in-out': 'cubic-bezier(.42,0,.58,1)',
};

export async function mountVn(storyId: string): Promise<void> {
  const base = `vn/${storyId}/`;
  const settings = loadSettings();
  const ui = (k: string) => UI[settings.locale]?.[k] ?? UI['en']?.[k] ?? k;
  const saveSettings = () => { try { localStorage.setItem('aether-vn-settings', JSON.stringify(settings)); } catch { /* noop */ } };
  const effectiveSkip = (): SkipMode => settings.skipMode === 'off' ? 'off' : settings.skipUnread ? 'all' : 'read';

  const root = document.getElementById('game')!;
  root.innerHTML = '';
  document.querySelectorAll('.hud').forEach((el) => ((el as HTMLElement).style.display = 'none'));

  const style = document.createElement('style');
  style.textContent = `
    #vn { position: fixed; inset: 0; background: #0a0e14; overflow: hidden; font-family: system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; }
    #vn .stage { position: absolute; inset: 0; }
    #vn .stage.quake { animation: vnquake .08s linear infinite; }
    @keyframes vnquake { 0%{transform:translate(calc(var(--qx,6px)*-1),0)} 25%{transform:translate(var(--qx,6px),var(--qy,4px))} 50%{transform:translate(calc(var(--qx,6px)*-.6),calc(var(--qy,4px)*-1))} 75%{transform:translate(var(--qx,6px),0)} 100%{transform:translate(0,calc(var(--qy,4px)*-.6))} }
    #vn .bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    #vn .bg-front { z-index: 1; }
    #vn .bg-mosaic { position: absolute; inset: 0; width: 100%; height: 100%; z-index: 2; image-rendering: pixelated; }
    #vn .particles { position: absolute; inset: 0; z-index: 3; pointer-events: none; }
    #vn .sprites { position: absolute; inset: 0; pointer-events: none; z-index: 2; }
    #vn .sprite { position: absolute; bottom: 0; height: 92%; width: auto; }
    #vn .sprite img.layer { position: absolute; inset: 0; height: 100%; width: auto; object-fit: contain; }
    #vn .sprite img.single { height: 100%; object-fit: contain; filter: drop-shadow(0 6px 18px rgba(0,0,0,.45)); }
    #vn .sprite.left { left: 4%; } #vn .sprite.center { left: 50%; transform: translateX(-50%); } #vn .sprite.right { right: 4%; }
    #vn .sprite.dim { filter: brightness(.62); }
    #vn .sprite .tint { position: absolute; inset: 0; mix-blend-mode: multiply; pointer-events: none; }
    #vn .regions { position: absolute; inset: 0; z-index: 3; }
    #vn .region { position: absolute; background: transparent; border: 2px solid transparent; cursor: pointer; padding: 0; }
    #vn .region:hover { border-color: rgba(127,212,255,.8); background: rgba(127,212,255,.12); }
    #vn .flash { position: absolute; inset: 0; z-index: 4; pointer-events: none; opacity: 0; }
    #vn .movie { position: absolute; inset: 0; z-index: 5; background: #000; display: flex; align-items: center; justify-content: center; }
    #vn .movie video { width: 100%; height: 100%; object-fit: contain; }
    #vn .movie .skip-movie { position: absolute; right: 16px; bottom: 16px; }
    #vn .name-window { position: absolute; left: calc(50% - min(530px,47vw) + 18px); bottom: calc(3.5% + 118px); z-index: 6; background: rgba(8,12,20,.92); border: 1px solid rgba(255,255,255,.3); border-radius: 10px; padding: 6px 18px; font-size: 16px; font-weight: 700; letter-spacing: .05em; min-width: 90px; text-align: center; }
    #vn .dialogue { position: absolute; left: 50%; transform: translateX(-50%); bottom: 3.5%; width: min(1060px, 94vw); background: rgba(8,12,20,var(--vn-window-opacity,.82)); border: 1px solid rgba(255,255,255,.22); border-radius: 14px; padding: 18px 24px 12px; cursor: pointer; backdrop-filter: blur(4px); z-index: 6; }
    #vn .text { font-size: 19px; line-height: 1.65; min-height: 62px; color: #f4f6fa; }
    #vn .text ruby rt { font-size: .52em; color: #cfe0f4; }
    #vn .text .shake-text { display: inline-block; animation: vnshake .18s linear infinite; }
    @keyframes vnshake { 0%{transform:translate(0,0)} 25%{transform:translate(1px,-1px)} 50%{transform:translate(-1px,1px)} 75%{transform:translate(1px,1px)} 100%{transform:translate(0,0)} }
    #vn .hint { text-align: right; color: #9fb4cc; font-size: 12px; margin-top: 4px; display: flex; justify-content: space-between; align-items: center; }
    #vn .hint button { background: transparent; border: 1px solid rgba(255,255,255,.3); color: #cfe0f4; border-radius: 6px; padding: 2px 9px; font-size: 12px; cursor: pointer; }
    #vn .toolbar { position: absolute; top: 12px; right: 12px; display: flex; gap: 8px; z-index: 7; flex-wrap: wrap; justify-content: flex-end; }
    #vn .toolbar button, #vn .panel button, #vn .movie button { background: rgba(10,16,26,.85); color: #eef3fa; border: 1px solid rgba(255,255,255,.3); border-radius: 8px; padding: 7px 13px; font-size: 14px; cursor: pointer; }
    #vn .toolbar button.on { background: #2b6cb0; border-color: #7fd4ff; }
    #vn .toolbar button:focus-visible, #vn .panel button:focus-visible, #vn .choice:focus-visible { outline: 3px solid #7fd4ff; outline-offset: 2px; }
    #vn .choices { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; background: rgba(4,8,14,.45); z-index: 8; }
    #vn .choice { min-width: min(520px, 86vw); padding: 15px 22px; font-size: 18px; background: rgba(10,18,30,.92); color: #f4f6fa; border: 1px solid rgba(255,255,255,.4); border-radius: 12px; cursor: pointer; }
    #vn .choice:hover, #vn .choice.selected { border-color: #7fd4ff; background: rgba(20,38,60,.97); box-shadow: 0 0 0 2px rgba(127,212,255,.35); }
    #vn .choice:active { transform: scale(.985); }
    #vn .choice .num { color: #7fd4ff; margin-right: 10px; font-size: 14px; }
    #vn .choice-img { background: transparent; border: none; padding: 0; cursor: pointer; }
    #vn .choice-img img { width: min(520px, 86vw); display: block; }
    #vn .choice-img.selected img { filter: drop-shadow(0 0 10px rgba(127,212,255,.8)); }
    #vn .screen { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px; background: rgba(5,9,16,.72); z-index: 9; padding: 20px; overflow-y: auto; }
    #vn .screen h1 { font-size: clamp(30px, 6vw, 54px); letter-spacing: .18em; color: #fff; text-shadow: 0 2px 18px rgba(0,0,0,.7); }
    #vn .screen .menu button { display: block; width: min(320px, 80vw); margin: 8px auto; padding: 13px; font-size: 17px; background: rgba(12,20,34,.9); color: #f4f6fa; border: 1px solid rgba(255,255,255,.35); border-radius: 10px; cursor: pointer; }
    #vn .panel { background: rgba(10,16,26,.96); border: 1px solid rgba(255,255,255,.25); border-radius: 14px; padding: 22px; width: min(720px, 94vw); max-height: 86vh; overflow-y: auto; color: #eef3fa; }
    #vn .panel h2 { margin-bottom: 14px; font-size: 19px; }
    #vn .slot { display: flex; justify-content: space-between; align-items: center; gap: 12px; border: 1px solid rgba(255,255,255,.18); border-radius: 10px; padding: 10px 14px; margin: 8px 0; }
    #vn .slot img.thumb { width: 112px; height: 63px; object-fit: cover; border-radius: 6px; border: 1px solid rgba(255,255,255,.2); }
    #vn .slot .meta { font-size: 13px; color: #b9c9dd; overflow-wrap: anywhere; }
    #vn .backlog-entry { margin: 10px 0; font-size: 15px; line-height: 1.6; }
    #vn .backlog-entry b { margin-right: 8px; }
    #vn .backlog-entry.choice-entry { color: #ffd9a0; }
    #vn .backlog-entry button { margin-left: 10px; font-size: 12px; padding: 2px 9px; }
    #vn .row { display: flex; justify-content: space-between; align-items: center; gap: 14px; margin: 10px 0; font-size: 15px; }
    #vn .row select, #vn .row input[type=range] { accent-color: #7fd4ff; }
    #vn .row select { background: #16233a; color: #eef3fa; border: 1px solid rgba(255,255,255,.3); border-radius: 6px; padding: 5px 8px; }
    #vn .note { font-size: 12px; color: #93a9c4; line-height: 1.6; margin-top: 10px; }
    #vn .gallery-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 12px; }
    #vn .gallery-item img { width: 100%; border-radius: 10px; border: 1px solid rgba(255,255,255,.25); cursor: zoom-in; }
    #vn .gallery-item .locked { aspect-ratio: 16/9; display: flex; align-items: center; justify-content: center; background: #131d2e; border-radius: 10px; color: #7d93b3; border: 1px solid rgba(255,255,255,.18); }
    #vn .cg-full { position: absolute; inset: 0; z-index: 10; background: #000; display: flex; align-items: center; justify-content: center; cursor: zoom-out; }
    #vn .cg-full img { max-width: 100%; max-height: 100%; object-fit: contain; }
    #vn .scene-item { display: flex; justify-content: space-between; align-items: center; border: 1px solid rgba(255,255,255,.18); border-radius: 10px; padding: 9px 14px; margin: 7px 0; font-size: 14px; }
    #vn .toast { position: absolute; top: 14%; left: 50%; transform: translateX(-50%); background: rgba(8,14,24,.92); border: 1px solid rgba(255,255,255,.35); padding: 10px 22px; border-radius: 999px; z-index: 11; font-size: 15px; color: #eef3fa; }
    #vn.ui-hidden .dialogue, #vn.ui-hidden .toolbar, #vn.ui-hidden .name-window { display: none !important; }
    #vn.reduced .sprite { transition: none !important; }
    @media (max-width: 640px) { #vn .text { font-size: 16px; } #vn .sprite { height: 78%; } #vn .name-window { bottom: calc(3.5% + 104px); } }
  `;
  document.head.appendChild(style);

  const el = document.createElement('div');
  el.id = 'vn';
  if (settings.reducedMotion) el.classList.add('reduced');
  el.style.setProperty('--vn-window-opacity', String(settings.windowOpacity));
  el.innerHTML = `
    <div class="stage">
      <img class="bg bg-back" alt="" />
      <img class="bg bg-front" alt="" style="opacity:0" />
      <canvas class="bg-mosaic" style="display:none"></canvas>
      <div class="sprites"></div>
      <canvas class="particles"></canvas>
      <div class="regions"></div>
      <div class="flash"></div>
      <div class="movie" style="display:none"></div>
    </div>
    <div class="toolbar"></div>
    <div class="name-window" style="display:none"></div>
    <div class="dialogue" role="button" tabindex="0" aria-live="polite">
      <div class="text"></div>
      <div class="hint"><span class="replay-slot"></span><span class="hint-text"></span></div>
    </div>
    <div class="overlay"></div>`;
  root.appendChild(el);
  const stage = el.querySelector('.stage') as HTMLDivElement;
  const bgBack = el.querySelector('.bg-back') as HTMLImageElement;
  const bgFront = el.querySelector('.bg-front') as HTMLImageElement;
  const mosaicCanvas = el.querySelector('.bg-mosaic') as HTMLCanvasElement;
  const spritesEl = el.querySelector('.sprites') as HTMLDivElement;
  const particlesCanvas = el.querySelector('.particles') as HTMLCanvasElement;
  const regionsEl = el.querySelector('.regions') as HTMLDivElement;
  const flashEl = el.querySelector('.flash') as HTMLDivElement;
  const movieEl = el.querySelector('.movie') as HTMLDivElement;
  const toolbar = el.querySelector('.toolbar') as HTMLDivElement;
  const nameWindow = el.querySelector('.name-window') as HTMLDivElement;
  const dialogue = el.querySelector('.dialogue') as HTMLDivElement;
  const textEl = el.querySelector('.text') as HTMLDivElement;
  const hintText = el.querySelector('.hint-text') as HTMLSpanElement;
  const replaySlot = el.querySelector('.replay-slot') as HTMLSpanElement;
  const overlay = el.querySelector('.overlay') as HTMLDivElement;

  // ---- load story + locales (inline data first: file:// exports embed
  // story+locales in vn-data.js because fetch() cannot read file:// JSON) ----
  let story: VnStory;
  const tables = new StringTableSet('en');
  try {
    const inline = (window as unknown as { __VN_INLINE__?: Record<string, { story: VnStory; locales: Record<string, LocaleTable> }> }).__VN_INLINE__?.[storyId];
    let raw: VnStory;
    let zh: LocaleTable;
    let en: LocaleTable;
    if (inline) {
      raw = inline.story;
      zh = inline.locales['zh-CN']!;
      en = inline.locales['en']!;
    } else {
      const [storyRes, zhRes, enRes] = await Promise.all([
        fetch(`${base}story.json`), fetch(`${base}locales/zh-CN.json`), fetch(`${base}locales/en.json`),
      ]);
      if (!storyRes.ok) throw new Error(`story HTTP ${storyRes.status}`);
      raw = (await storyRes.json()) as VnStory;
      zh = (await zhRes.json()) as LocaleTable;
      en = (await enRes.json()) as LocaleTable;
    }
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

  // ---- persistent system variables (separate from slot saves) ----
  const systemKey = `aether-vn-system-${story.id}`;
  interface SystemVars { cgs: string[]; endings: string[]; readLines: string[]; scenesVisited: string[] }
  const loadSystem = (): SystemVars => {
    try {
      const v = JSON.parse(localStorage.getItem(systemKey) ?? '{}') as Partial<SystemVars>;
      return { cgs: v.cgs ?? [], endings: v.endings ?? [], readLines: v.readLines ?? [], scenesVisited: v.scenesVisited ?? [] };
    } catch { return { cgs: [], endings: [], readLines: [], scenesVisited: [] }; }
  };
  const system = loadSystem();
  const persistSystem = () => {
    const view = runtime.view();
    system.cgs = [...new Set([...system.cgs, ...runtime.getUnlockedCgs()])];
    system.endings = [...new Set([...system.endings, ...runtime.getVisitedEndings()])];
    system.readLines = runtime.getReadLines();
    if (view.sceneId && !system.scenesVisited.includes(view.sceneId)) system.scenesVisited.push(view.sceneId);
    try { localStorage.setItem(systemKey, JSON.stringify(system)); } catch { /* noop */ }
  };

  const runtime = new VnRuntime(story, { initialReadLines: system.readLines, initialCgs: system.cgs });
  runtime.skipMode = effectiveSkip();
  const bgm = new BgmPlayer();
  const voiceAudio = new Audio();
  voiceAudio.preload = 'auto';
  const seAudio = new Audio();
  const seLoopAudio = new Audio();
  seLoopAudio.loop = true;

  let typeTimer: number | null = null;
  let autoTimer: number | null = null;
  let typing = false;
  let fullText = '';
  let autoMode = false;
  let started = false;
  let uiHidden = false;
  let ctrlSkipTimer: number | null = null;
  let recollectionScene: string | null = null;
  let currentBg = '';
  let transitionBusy = false;
  const blinkTimers: number[] = [];

  const toast = (msg: string) => {
    const d = document.createElement('div');
    d.className = 'toast'; d.textContent = msg;
    el.appendChild(d);
    setTimeout(() => d.remove(), 1800);
  };

  const charById = (id: string | null | undefined) => story.characters.find((c) => c.id === id);

  // ---- transitions (fore/back double buffer) ----
  function makeRuleCanvas(kind: string): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = 640; c.height = 360;
    const g = c.getContext('2d')!;
    const img = g.createImageData(640, 360);
    for (let y = 0; y < 360; y++) {
      for (let x = 0; x < 640; x++) {
        let v = 0;
        if (kind === 'gradient-down') v = (y / 360) * 255;
        else if (kind === 'gradient-right') v = (x / 640) * 255;
        else if (kind === 'blinds') v = ((y % 45) / 45) * 255;
        else if (kind === 'circle') {
          const dx = (x - 320) / 320; const dy = (y - 180) / 180;
          v = Math.min(1, Math.sqrt(dx * dx + dy * dy)) * 255;
        }
        const i = (y * 640 + x) * 4;
        img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v; img.data[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  function ruleMaskFrames(rule: string, vague: number): Promise<string[]> {
    return new Promise((resolve) => {
      const finish = (src: HTMLCanvasElement) => {
        const frames: string[] = [];
        const g = src.getContext('2d')!;
        const data = g.getImageData(0, 0, src.width, src.height);
        const steps = 14;
        for (let s = 0; s <= steps; s++) {
          const threshold = (s / steps) * (255 + vague);
          const out = document.createElement('canvas');
          out.width = src.width; out.height = src.height;
          const og = out.getContext('2d')!;
          const oimg = og.createImageData(src.width, src.height);
          for (let i = 0; i < data.data.length; i += 4) {
            const v = data.data[i]!;
            const a = Math.max(0, Math.min(255, ((threshold - v) / Math.max(1, vague)) * 255));
            oimg.data[i] = 255; oimg.data[i + 1] = 255; oimg.data[i + 2] = 255; oimg.data[i + 3] = a;
          }
          og.putImageData(oimg, 0, 0);
          frames.push(out.toDataURL());
        }
        resolve(frames);
      };
      if (['gradient-down', 'gradient-right', 'blinds', 'circle'].includes(rule)) {
        finish(makeRuleCanvas(rule));
      } else {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = 640; c.height = 360;
          c.getContext('2d')!.drawImage(img, 0, 0, 640, 360);
          finish(c);
        };
        img.onerror = () => finish(makeRuleCanvas('gradient-down'));
        img.src = base + rule;
      }
    });
  }

  async function runTransition(scene: VnScene | null, newBg: string): Promise<void> {
    const tr: VnTransition = scene?.transition ?? { kind: 'crossfade', timeMs: 600 };
    const timeMs = settings.reducedMotion ? 0 : (tr.timeMs ?? 700);
    bgFront.style.transition = 'none';
    bgFront.style.opacity = '0';
    bgFront.style.transform = '';
    bgFront.style.maskImage = '';
    (bgFront.style as unknown as Record<string, string>).webkitMaskImage = '';
    mosaicCanvas.style.display = 'none';
    if (!newBg || newBg === currentBg || timeMs <= 0 || tr.kind === 'none') {
      bgBack.src = newBg ? base + newBg : bgBack.src;
      bgFront.style.opacity = '0';
      currentBg = newBg;
      el.dataset.transitionDone = tr.kind;
      return;
    }
    transitionBusy = true;
    bgFront.src = base + newBg;
    await new Promise<void>((r) => {
      if (bgFront.complete) r();
      else { bgFront.onload = () => r(); bgFront.onerror = () => r(); }
    });
    if (tr.kind === 'crossfade') {
      bgFront.style.transition = `opacity ${timeMs}ms ease`;
      requestAnimationFrame(() => { bgFront.style.opacity = '1'; });
      await new Promise((r) => setTimeout(r, timeMs));
    } else if (tr.kind === 'scroll') {
      const dir = tr.direction ?? 'left';
      const from = dir === 'left' ? 'translateX(100%)' : dir === 'right' ? 'translateX(-100%)' : dir === 'up' ? 'translateY(100%)' : 'translateY(-100%)';
      bgFront.style.opacity = '1';
      bgFront.style.transform = from;
      bgFront.style.transition = `transform ${timeMs}ms ease`;
      requestAnimationFrame(() => { bgFront.style.transform = 'translate(0,0)'; });
      await new Promise((r) => setTimeout(r, timeMs));
    } else if (tr.kind === 'universal') {
      const frames = await ruleMaskFrames(tr.rule ?? 'gradient-down', tr.vague ?? 64);
      bgFront.style.opacity = '1';
      const per = timeMs / frames.length;
      for (const f of frames) {
        bgFront.style.maskImage = `url(${f})`;
        (bgFront.style as unknown as Record<string, string>).webkitMaskImage = `url(${f})`;
        bgFront.style.maskSize = '100% 100%';
        await new Promise((r) => setTimeout(r, per));
      }
      bgFront.style.maskImage = '';
      (bgFront.style as unknown as Record<string, string>).webkitMaskImage = '';
    } else if (tr.kind === 'mosaic') {
      mosaicCanvas.style.display = 'block';
      mosaicCanvas.width = 1280; mosaicCanvas.height = 720;
      const g = mosaicCanvas.getContext('2d')!;
      const blocks = [64, 48, 36, 27, 20, 15, 11, 8, 6, 4, 3, 2, 1];
      const per = timeMs / blocks.length;
      for (const b of blocks) {
        const small = document.createElement('canvas');
        small.width = Math.max(1, Math.round(1280 / b)); small.height = Math.max(1, Math.round(720 / b));
        small.getContext('2d')!.drawImage(bgFront, 0, 0, small.width, small.height);
        g.imageSmoothingEnabled = false;
        g.clearRect(0, 0, 1280, 720);
        g.drawImage(small, 0, 0, 1280, 720);
        await new Promise((r) => setTimeout(r, per));
      }
      mosaicCanvas.style.display = 'none';
      bgFront.style.opacity = '1';
    }
    bgBack.src = base + newBg;
    bgFront.style.opacity = '0';
    bgFront.style.transition = 'none';
    bgFront.style.transform = '';
    currentBg = newBg;
    transitionBusy = false;
    el.dataset.transitionDone = tr.kind;
  }

  // ---- particles ----
  let particleRaf: number | null = null;
  function runParticles(scene: VnScene | null): void {
    if (particleRaf) { cancelAnimationFrame(particleRaf); particleRaf = null; }
    const p = scene?.particles;
    const g = particlesCanvas.getContext('2d')!;
    if (!p) { g.clearRect(0, 0, particlesCanvas.width, particlesCanvas.height); return; }
    particlesCanvas.width = el.clientWidth; particlesCanvas.height = el.clientHeight;
    const count = p.count ?? 40;
    const speed = p.speed ?? 1;
    interface P { x: number; y: number; s: number; v: number; sway: number; rot: number }
    const parts: P[] = Array.from({ length: count }, () => ({
      x: Math.random() * particlesCanvas.width, y: Math.random() * particlesCanvas.height,
      s: 2 + Math.random() * 4, v: (0.5 + Math.random()) * speed, sway: Math.random() * Math.PI * 2, rot: Math.random() * Math.PI,
    }));
    const tick = () => {
      g.clearRect(0, 0, particlesCanvas.width, particlesCanvas.height);
      for (const pt of parts) {
        pt.sway += 0.02; pt.rot += 0.03;
        if (p.kind === 'rain') {
          pt.y += pt.v * 9; pt.x += pt.v * 2;
          g.strokeStyle = 'rgba(170,200,235,.55)'; g.lineWidth = 1.4;
          g.beginPath(); g.moveTo(pt.x, pt.y); g.lineTo(pt.x - 3, pt.y + 14); g.stroke();
        } else if (p.kind === 'snow') {
          pt.y += pt.v * 1.6; pt.x += Math.sin(pt.sway) * 0.8;
          g.fillStyle = 'rgba(255,255,255,.9)';
          g.beginPath(); g.arc(pt.x, pt.y, pt.s, 0, Math.PI * 2); g.fill();
        } else {
          pt.y += pt.v * 1.8; pt.x += Math.sin(pt.sway) * 1.4;
          g.save(); g.translate(pt.x, pt.y); g.rotate(pt.rot);
          g.fillStyle = 'rgba(255,183,213,.85)';
          g.beginPath(); g.ellipse(0, 0, pt.s * 1.4, pt.s * 0.8, 0, 0, Math.PI * 2); g.fill();
          g.restore();
        }
        if (pt.y > particlesCanvas.height + 20) { pt.y = -20; pt.x = Math.random() * particlesCanvas.width; }
        if (pt.x > particlesCanvas.width + 20) pt.x = -20;
      }
      particleRaf = requestAnimationFrame(tick);
    };
    tick();
  }

  // ---- quake / flash ----
  function runQuake(q?: { x: number; y: number; durationMs: number }): void {
    if (!q || settings.reducedMotion) return;
    stage.style.setProperty('--qx', `${q.x}px`);
    stage.style.setProperty('--qy', `${q.y}px`);
    stage.classList.add('quake');
    el.dataset.quake = 'on';
    setTimeout(() => { stage.classList.remove('quake'); el.dataset.quake = 'off'; }, q.durationMs);
  }
  function runFlash(f?: { color: string; durationMs: number }): void {
    if (!f) return;
    flashEl.style.background = f.color;
    flashEl.style.transition = 'none';
    flashEl.style.opacity = '0.85';
    requestAnimationFrame(() => {
      flashEl.style.transition = `opacity ${f.durationMs}ms ease`;
      flashEl.style.opacity = '0';
    });
  }

  // ---- sprites (layered / motion / filters) ----
  function motionStyle(m?: VnMotion): { transform: string; opacity: string; transition: string } {
    if (!m) return { transform: '', opacity: '1', transition: 'opacity .45s ease, transform .45s ease' };
    const parts: string[] = [];
    if (m.moveX || m.moveY) parts.push(`translate(${m.moveX ?? 0}%, ${m.moveY ?? 0}%)`);
    if (m.zoom) parts.push(`scale(${m.zoom})`);
    if (m.rotateDeg) parts.push(`rotate(${m.rotateDeg}deg)`);
    return {
      transform: parts.join(' '),
      opacity: String(m.fadeTo ?? 1),
      transition: `transform ${m.durationMs}ms ${EASING_CSS[m.easing ?? 'ease-in-out']}, opacity ${m.durationMs}ms ${EASING_CSS[m.easing ?? 'ease-in-out']}`,
    };
  }

  function renderSprites(view: VnView): void {
    for (const tId of blinkTimers) window.clearInterval(tId);
    blinkTimers.length = 0;
    spritesEl.innerHTML = '';
    for (const sp of view.sprites) {
      const ch = charById(sp.character);
      if (!ch) continue;
      const wrap = document.createElement('div');
      wrap.className = `sprite ${sp.position}`;
      wrap.dataset.character = sp.character;
      wrap.dataset.expression = sp.expression;
      const ms = motionStyle(sp.motion);
      const baseTransform = sp.position === 'center' ? 'translateX(-50%) ' : '';
      wrap.style.transition = ms.transition;
      wrap.style.opacity = ms.opacity;
      wrap.style.transform = baseTransform + ms.transform;
      const fcss = filterCss(sp.filter);
      if (ch.layered) {
        const mkLayer = (src: string, cls: string) => {
          const img = document.createElement('img');
          img.className = `layer ${cls}`;
          img.src = base + src;
          img.alt = '';
          if (fcss) img.style.filter = fcss;
          wrap.appendChild(img);
          return img;
        };
        mkLayer(ch.layered.base, 'base');
        const dressSrc = sp.dress ?? ch.layered.dress;
        if (dressSrc) mkLayer(dressSrc, 'dress');
        const face = mkLayer(ch.layered.faces[sp.expression] ?? ch.layered.faces['normal'] ?? ch.layered.base, 'face');
        face.alt = t(ch.nameKey);
        if (ch.layered.blinkFace && ch.layered.blinkEveryMs) {
          const normalFace = face.src;
          const blinkSrc = base + ch.layered.blinkFace;
          const timer = window.setInterval(() => {
            face.src = blinkSrc;
            setTimeout(() => { face.src = normalFace; }, 150);
          }, ch.layered.blinkEveryMs);
          blinkTimers.push(timer);
        }
      } else {
        const img = document.createElement('img');
        img.className = 'single';
        img.src = base + (ch.expressions[sp.expression] ?? '');
        img.alt = t(ch.nameKey);
        if (fcss) img.style.filter = `${fcss} drop-shadow(0 6px 18px rgba(0,0,0,.45))`;
        wrap.appendChild(img);
        if (sp.filter?.tint) {
          const tint = document.createElement('div');
          tint.className = 'tint';
          tint.style.background = sp.filter.tint;
          tint.style.opacity = String(sp.filter.tintOpacity ?? 0.35);
          tint.style.maskImage = `url(${img.src})`;
          (tint.style as unknown as Record<string, string>).webkitMaskImage = `url(${img.src})`;
          tint.style.maskSize = 'contain';
          tint.style.maskRepeat = 'no-repeat';
          wrap.appendChild(tint);
        }
      }
      if (view.line?.speaker && view.line.speaker !== sp.character) wrap.classList.add('dim');
      spritesEl.appendChild(wrap);
    }
  }

  // ---- regions ----
  function renderRegions(view: VnView): void {
    regionsEl.innerHTML = '';
    if (view.choices || view.moviePending || view.finished) return;
    view.regions.forEach((r, i) => {
      const b = document.createElement('button');
      b.className = 'region';
      b.dataset.region = String(i);
      b.style.left = `${r.x}%`; b.style.top = `${r.y}%`;
      b.style.width = `${r.w}%`; b.style.height = `${r.h}%`;
      b.setAttribute('aria-label', `region ${i + 1}`);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        applyEvents(runtime.activateRegion(i));
      });
      regionsEl.appendChild(b);
    });
  }

  // ---- movie layer ----
  function renderMovie(view: VnView): void {
    if (!view.moviePending || !view.scene?.movie) {
      movieEl.style.display = 'none';
      movieEl.innerHTML = '';
      return;
    }
    if (movieEl.querySelector('video')) return;
    movieEl.style.display = 'flex';
    const video = document.createElement('video');
    video.src = base + view.scene.movie.src;
    video.autoplay = true;
    video.playsInline = true;
    const done = () => { applyEvents(runtime.endMovie()); };
    video.addEventListener('ended', done);
    video.addEventListener('error', done);
    movieEl.appendChild(video);
    if (view.scene.movie.skippable !== false) {
      const skip = document.createElement('button');
      skip.className = 'skip-movie';
      skip.textContent = ui('skipMovie');
      skip.addEventListener('click', done);
      movieEl.appendChild(skip);
    }
    void video.play().catch(() => { /* muted autoplay fallback below */ video.muted = true; void video.play().catch(() => done()); });
  }

  // ---- audio: voice + SE ----
  let voiceEndedAt = 0;
  voiceAudio.addEventListener('ended', () => { voiceEndedAt = Date.now(); scheduleAuto(); });
  function playVoiceRef(ref: string | undefined): void {
    voiceAudio.pause();
    if (!ref) return;
    voiceAudio.src = base + ref;
    voiceAudio.volume = settings.voiceVolume;
    void voiceAudio.play().catch(() => { /* gesture unlocks */ });
  }
  function playVoice(view: VnView): void {
    if (!view.line) { voiceAudio.pause(); return; }
    playVoiceRef(voiceFor(view.line, settings.locale));
  }
  function playSe(view: VnView): void {
    const line = view.line;
    if (!line) return;
    const se = line.se ?? (line.sfx && (line.sfx.includes('/') || line.sfx.includes('.')) ? { src: line.sfx } : undefined);
    if (!se) return;
    if (se.loop) {
      seLoopAudio.src = base + se.src;
      seLoopAudio.volume = settings.seVolume;
      void seLoopAudio.play().catch(() => { /* noop */ });
    } else {
      seAudio.src = base + se.src;
      seAudio.volume = settings.seVolume;
      void seAudio.play().catch(() => { /* noop */ });
    }
  }

  // ---- text rendering with markup + typewriter ----
  interface FlatChar { ch: string; seg: TextSegment; rubyIndex?: number | undefined }
  function flatten(segs: TextSegment[]): { chars: FlatChar[]; waits: Map<number, number>; speeds: Map<number, number> } {
    const chars: FlatChar[] = [];
    const waits = new Map<number, number>();
    const speeds = new Map<number, number>();
    for (const seg of segs) {
      if (seg.waitMs) { waits.set(chars.length, seg.waitMs); continue; }
      if (seg.speed) { speeds.set(chars.length, seg.speed); continue; }
      [...seg.text].forEach((ch, idx) => chars.push({ ch, seg, rubyIndex: seg.ruby ? idx : undefined }));
    }
    return { chars, waits, speeds };
  }

  function renderTextUpTo(chars: FlatChar[], n: number): void {
    textEl.innerHTML = '';
    let i = 0;
    while (i < n) {
      const fc = chars[i]!;
      if (fc.seg.ruby) {
        const ruby = document.createElement('ruby');
        let baseText = '';
        let j = i;
        while (j < n && chars[j]!.seg === fc.seg) { baseText += chars[j]!.ch; j++; }
        ruby.textContent = baseText;
        const rt = document.createElement('rt');
        rt.textContent = fc.seg.ruby;
        ruby.appendChild(rt);
        styleSeg(ruby, fc.seg);
        textEl.appendChild(ruby);
        i = j;
      } else {
        const span = document.createElement('span');
        let txt = '';
        let j = i;
        while (j < n && chars[j]!.seg === fc.seg) { txt += chars[j]!.ch; j++; }
        span.textContent = txt;
        styleSeg(span, fc.seg);
        textEl.appendChild(span);
        i = j;
      }
    }
  }
  function styleSeg(node: HTMLElement, seg: TextSegment): void {
    if (seg.color) node.style.color = seg.color;
    if (seg.size) node.style.fontSize = `${seg.size}em`;
    if (seg.bold) node.style.fontWeight = '700';
    if (seg.shake) node.classList.add('shake-text');
  }

  function showLine(view: VnView): void {
    renderSprites(view);
    renderRegions(view);
    renderMovie(view);
    const line = view.line;
    if (!line) {
      nameWindow.style.display = 'none';
      textEl.textContent = '';
      replaySlot.innerHTML = '';
      return;
    }
    const ch = charById(line.speaker);
    if (ch) {
      nameWindow.style.display = '';
      nameWindow.textContent = t(ch.nameKey);
      nameWindow.style.color = ch.color ?? '#ffd9a0';
    } else {
      nameWindow.style.display = 'none';
    }
    const rawText = line.text ?? t(line.textKey);
    fullText = plainText(rawText);
    hintText.textContent = ui('clickToContinue');
    const vref = voiceFor(line, settings.locale);
    replaySlot.innerHTML = '';
    if (vref) {
      const rb = document.createElement('button');
      rb.textContent = `↻ ${ui('replayVoice')}`;
      rb.addEventListener('click', (e) => { e.stopPropagation(); playVoiceRef(vref); });
      replaySlot.appendChild(rb);
    }
    runQuake(line.quake ?? view.scene?.quake);
    runFlash(line.flash ?? view.scene?.flash);
    playVoice(view);
    playSe(view);
    if (typeTimer) window.clearInterval(typeTimer);
    typing = true;
    const { chars, waits, speeds } = flatten(parseMarkup(rawText));
    let shown = 0;
    let speed = line.speed ?? settings.textSpeed;
    renderTextUpTo(chars, 0);
    const tick = () => {
      if (waits.has(shown)) {
        const w = waits.get(shown)!;
        waits.delete(shown);
        typeTimer = window.setTimeout(tick, w) as unknown as number;
        return;
      }
      if (speeds.has(shown)) speed = speeds.get(shown)!;
      shown += 1;
      renderTextUpTo(chars, shown);
      if (shown >= chars.length) { finishTyping(); return; }
      typeTimer = window.setTimeout(tick, Math.max(4, Math.round(1000 / speed))) as unknown as number;
    };
    if (chars.length === 0) { finishTyping(); return; }
    typeTimer = window.setTimeout(tick, Math.max(4, Math.round(1000 / speed))) as unknown as number;
    scheduleAuto();
  }

  function finishTyping(): void {
    if (typeTimer) { window.clearTimeout(typeTimer); typeTimer = null; }
    typing = false;
    const view = runtime.view();
    if (view.line) {
      const { chars } = flatten(parseMarkup(view.line.text ?? t(view.line.textKey)));
      renderTextUpTo(chars, chars.length);
    }
    scheduleAuto();
  }

  function scheduleAuto(): void {
    if (autoTimer) { window.clearTimeout(autoTimer); autoTimer = null; }
    if (!autoMode || typing) return;
    const view = runtime.view();
    if (view.choices || view.finished || view.moviePending) return;
    let delay = autoDelayMs(fullText, settings.autoDelayBase, settings.autoPerChar);
    // Voice-aware: never advance before the voice line ends.
    if (view.line && voiceFor(view.line, settings.locale) && !voiceAudio.ended && voiceAudio.duration > 0) {
      const remaining = Math.max(0, (voiceAudio.duration - voiceAudio.currentTime) * 1000);
      delay = Math.max(delay, remaining + 150);
    }
    autoTimer = window.setTimeout(() => { applyEvents(runtime.advance()); }, delay);
  }

  // ---- choices ----
  function choiceImageFor(choice: { image?: unknown }): { normal: string; hover?: string; pressed?: string } | null {
    const img = choice.image as Record<string, unknown> | undefined;
    if (!img) return null;
    if (typeof img.normal === 'string') return img as { normal: string; hover?: string; pressed?: string };
    const per = img[settings.locale] as { normal: string; hover?: string; pressed?: string } | undefined;
    return per ?? null;
  }

  function showChoices(view: VnView): void {
    if (!view.choices) return;
    const wrap = document.createElement('div');
    wrap.className = 'choices';
    view.choices.forEach((vc, i) => {
      const imgSet = choiceImageFor(vc.choice);
      const pick = () => { overlay.innerHTML = ''; applyEvents(runtime.choose(i)); };
      if (imgSet) {
        const b = document.createElement('button');
        b.className = 'choice-img';
        b.dataset.choiceIndex = String(i);
        const img = document.createElement('img');
        img.src = base + imgSet.normal;
        img.alt = vc.choice.text ?? t(vc.choice.textKey);
        b.appendChild(img);
        b.addEventListener('mouseenter', () => { if (imgSet.hover) img.src = base + imgSet.hover; b.classList.add('selected'); });
        b.addEventListener('mouseleave', () => { img.src = base + imgSet.normal; b.classList.remove('selected'); });
        b.addEventListener('mousedown', () => { if (imgSet.pressed) img.src = base + imgSet.pressed; });
        b.addEventListener('click', pick);
        wrap.appendChild(b);
      } else {
        const b = document.createElement('button');
        b.className = 'choice';
        b.dataset.choiceIndex = String(i);
        b.innerHTML = `<span class="num">${i + 1}</span>`;
        b.appendChild(document.createTextNode(vc.choice.text ?? t(vc.choice.textKey)));
        b.addEventListener('mouseenter', () => b.classList.add('selected'));
        b.addEventListener('mouseleave', () => b.classList.remove('selected'));
        b.addEventListener('click', pick);
        wrap.appendChild(b);
      }
    });
    overlay.innerHTML = '';
    overlay.appendChild(wrap);
    (wrap.querySelector('button') as HTMLButtonElement | null)?.focus();
  }

  function showEnding(view: VnView): void {
    persistSystem();
    const ending = story.endings.find((e) => e.id === view.endingId);
    overlay.innerHTML = `<div class="screen">
      <h1>${ending ? t(ending.titleKey) : ''}</h1>
      <div>${ui('endingReached')}</div>
      <div class="menu"><button id="vn-back-title">${ui('backToTitle')}</button></div></div>`;
    document.getElementById('vn-back-title')?.addEventListener('click', () => showTitle());
  }

  function applyEvents(events: VnEvent[]): void {
    let sceneChanged: VnScene | null = null;
    for (const ev of events) {
      if (ev.type === 'scene') {
        sceneChanged = story.scenes.find((s) => s.id === ev.sceneId) ?? null;
        if (recollectionScene && ev.sceneId !== recollectionScene) {
          recollectionScene = null;
          toast(ui('recollectionDone'));
          showGallery('scenes');
          persistSystem();
          return;
        }
        void runTransition(sceneChanged, ev.background ?? currentBg);
        bgm.play(ev.bgm, base, settings.bgmVolume, settings.bgmMuted, sceneChanged?.bgmFadeMs ?? 800, sceneChanged?.bgmLoop);
        runParticles(sceneChanged);
      } else if (ev.type === 'cg') {
        persistSystem();
        const cg = story.cgs.find((c) => c.id === ev.cgId);
        if (cg) toast(`CG: ${t(cg.titleKey)}`);
      } else if (ev.type === 'stuck') {
        toast(`⚠ ${ev.reason}`);
      }
    }
    const view = runtime.view();
    persistSystem();
    if (view.finished) { showEnding(view); return; }
    if (view.choices) { renderSprites(view); renderRegions(view); showChoices(view); return; }
    showLine(view);
  }

  function advanceUi(): void {
    if (!started || transitionBusy) return;
    const view = runtime.view();
    if (view.choices || view.finished || view.moviePending) return;
    if (typing) { finishTyping(); return; }
    applyEvents(runtime.advance());
  }

  function setUiHidden(hidden: boolean): void {
    uiHidden = hidden;
    el.classList.toggle('ui-hidden', hidden);
  }

  // ---- input ----
  dialogue.addEventListener('click', advanceUi);
  el.addEventListener('click', (e) => {
    if (uiHidden) { setUiHidden(false); return; }
    if ((e.target as HTMLElement).closest('.toolbar,.panel,.screen,.choices,.region,.movie')) return;
    if (e.target === bgBack || e.target === bgFront || e.target === spritesEl || e.target === stage) advanceUi();
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!started) return;
    if (overlay.querySelector('.screen,.panel')) { closeOverlay(); return; }
    showSystemMenu();
  });
  el.addEventListener('wheel', (e) => {
    if (!started || overlay.querySelector('.screen,.panel,.choices')) return;
    if (e.deltaY < 0) showBacklog();
  }, { passive: true });

  function startCtrlSkip(): void {
    if (ctrlSkipTimer) return;
    ctrlSkipTimer = window.setInterval(() => {
      const view = runtime.view();
      if (!started || view.choices || view.finished || view.moviePending) return;
      if (typing) { finishTyping(); return; }
      const prev = runtime.skipMode;
      runtime.skipMode = effectiveSkip() === 'off' ? 'all' : effectiveSkip();
      applyEvents(runtime.advance());
      runtime.skipMode = prev;
    }, 40);
  }
  function stopCtrlSkip(): void {
    if (ctrlSkipTimer) { window.clearInterval(ctrlSkipTimer); ctrlSkipTimer = null; }
  }

  window.addEventListener('keydown', (e) => {
    if (!started) return;
    const view = runtime.view();
    if (view.choices && /^[1-9]$/.test(e.key)) {
      const idx = Number(e.key) - 1;
      if (idx < view.choices.length) { overlay.innerHTML = ''; applyEvents(runtime.choose(idx)); }
      return;
    }
    if (e.code === 'ControlLeft' || e.code === 'ControlRight') { startCtrlSkip(); return; }
    if (overlay.querySelector('.screen,.panel')) {
      if (e.code === 'Escape') closeOverlay();
      return;
    }
    switch (e.code) {
      case 'Space': case 'Enter':
        if (!view.choices) { e.preventDefault(); advanceUi(); }
        break;
      case 'KeyA': autoMode = !autoMode; buildToolbar(); scheduleAuto(); break;
      case 'KeyB': showBacklog(); break;
      case 'KeyS': showSlots('save'); break;
      case 'KeyL': showSlots('load'); break;
      case 'KeyH': setUiHidden(!uiHidden); break;
      case 'KeyR': playVoice(view); break;
      case 'Escape': showSystemMenu(); break;
      case 'F5': e.preventDefault(); quickSave(); break;
      case 'F9': e.preventDefault(); quickLoad(); break;
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'ControlLeft' || e.code === 'ControlRight') stopCtrlSkip();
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
    mk(`${ui('skip')}: ${settings.skipMode === 'off' ? ui('skipOff') : settings.skipUnread ? ui('skipAll') : ui('skipRead')}`, () => {
      settings.skipMode = settings.skipMode === 'off' ? 'read' : settings.skipMode === 'read' ? 'all' : 'off';
      settings.skipUnread = settings.skipMode === 'all';
      runtime.skipMode = effectiveSkip();
      saveSettings(); buildToolbar();
    }, settings.skipMode !== 'off');
    mk(ui('settings'), showSettings);
    mk(ui('menu'), showSystemMenu);
    mk(ui('title'), showTitle);
  }

  function closeOverlay(): void { overlay.innerHTML = ''; }

  function panel(html: string): HTMLDivElement {
    overlay.innerHTML = `<div class="screen"><div class="panel">${html}</div></div>`;
    return overlay.querySelector('.panel') as HTMLDivElement;
  }

  function showSystemMenu(): void {
    const p = panel(`<h2>${ui('menu')}</h2><div class="menu">
      <button data-act="backlog">${ui('backlog')}</button>
      <button data-act="save">${ui('save')}</button>
      <button data-act="load">${ui('load')}</button>
      <button data-act="qsave">${ui('quickSave')} (F5)</button>
      <button data-act="qload">${ui('quickLoad')} (F9)</button>
      <button data-act="auto">${ui('auto')}: ${autoMode ? 'ON' : 'OFF'}</button>
      <button data-act="gallery">${ui('gallery')} / ${ui('recollection')}</button>
      <button data-act="settings">${ui('settings')}</button>
      <button data-act="hide">${ui('hideUi')} (H)</button>
      <button data-act="title">${ui('title')}</button>
      <button data-act="close">${ui('close')}</button></div>`);
    p.querySelectorAll('button[data-act]').forEach((b) => b.addEventListener('click', () => {
      const act = (b as HTMLButtonElement).dataset.act;
      if (act === 'backlog') showBacklog();
      else if (act === 'save') showSlots('save');
      else if (act === 'load') showSlots('load');
      else if (act === 'qsave') { quickSave(); closeOverlay(); }
      else if (act === 'qload') quickLoad();
      else if (act === 'auto') { autoMode = !autoMode; buildToolbar(); scheduleAuto(); closeOverlay(); }
      else if (act === 'gallery') showGallery('cg');
      else if (act === 'settings') showSettings();
      else if (act === 'hide') { closeOverlay(); setUiHidden(true); }
      else if (act === 'title') showTitle();
      else closeOverlay();
    }));
  }

  function showBacklog(): void {
    const entries = runtime.getBacklog();
    const p = panel(`<h2>${ui('backlog')}</h2><div>${entries.map((b, i) => {
      if (b.kind === 'choice') {
        return `<div class="backlog-entry choice-entry">▸ ${ui('choiceMade')}：${plainText(b.text ?? t(b.textKey))}</div>`;
      }
      const ch = charById(b.speaker);
      const scene = story.scenes.find((s) => s.id === b.sceneId);
      const line = scene?.lines[b.lineIndex];
      const vref = line ? voiceFor(line, settings.locale) : undefined;
      return `<div class="backlog-entry">${ch ? `<b style="color:${ch.color ?? '#ffd9a0'}">${t(ch.nameKey)}</b>` : ''}${plainText(b.text ?? t(b.textKey))}${vref ? `<button data-voice="${i}">↻</button>` : ''}</div>`;
    }).join('') || ui('empty')}</div><button id="vn-close">${ui('close')}</button>`);
    p.querySelector('#vn-close')?.addEventListener('click', closeOverlay);
    p.querySelectorAll('button[data-voice]').forEach((btn) => btn.addEventListener('click', () => {
      const b = entries[Number((btn as HTMLButtonElement).dataset.voice)]!;
      const scene = story.scenes.find((s) => s.id === b.sceneId);
      const line = scene?.lines[b.lineIndex];
      if (line) playVoiceRef(voiceFor(line, settings.locale));
    }));
    p.scrollTop = p.scrollHeight;
  }

  // ---- saves: 12 slots + quick slot, thumbnails, chapter labels ----
  interface SlotRecord { save: VnSaveData; thumbnail?: string | undefined; chapter?: string | undefined; preview?: string | undefined }
  const slotKey = (slot: number) => `aether-vn-save-${story.id}-${slot}`;
  function readSlot(slot: number): SlotRecord | null {
    try {
      const raw = localStorage.getItem(slotKey(slot));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as SlotRecord | VnSaveData;
      if ((parsed as SlotRecord).save) return parsed as SlotRecord;
      return { save: parsed as VnSaveData };
    } catch { return null; }
  }
  function captureThumbnail(): string | undefined {
    try {
      const c = document.createElement('canvas');
      c.width = 320; c.height = 180;
      const g = c.getContext('2d')!;
      g.fillStyle = '#0a0e14'; g.fillRect(0, 0, 320, 180);
      if (bgBack.complete && bgBack.naturalWidth) g.drawImage(bgBack, 0, 0, 320, 180);
      spritesEl.querySelectorAll('img').forEach((img) => {
        const elImg = img as HTMLImageElement;
        if (!elImg.complete || !elImg.naturalWidth) return;
        const wrap = elImg.closest('.sprite') as HTMLElement | null;
        const wr = wrap?.getBoundingClientRect();
        const sr = stage.getBoundingClientRect();
        if (!wr) return;
        const x = ((wr.left - sr.left) / sr.width) * 320;
        const y = ((wr.top - sr.top) / sr.height) * 180;
        const w = (wr.width / sr.width) * 320;
        const h = (wr.height / sr.height) * 180;
        g.drawImage(elImg, x, y, w, h);
      });
      return c.toDataURL('image/jpeg', 0.55);
    } catch { return undefined; }
  }
  function writeSlot(slot: number): boolean {
    try {
      const view = runtime.view();
      const rec: SlotRecord = {
        save: runtime.snapshot(),
        thumbnail: captureThumbnail(),
        chapter: view.scene?.chapterKey ? t(view.scene.chapterKey) : view.sceneId,
        preview: view.line ? plainText(view.line.text ?? t(view.line.textKey)) : '',
      };
      localStorage.setItem(slotKey(slot), JSON.stringify(rec));
      return true;
    } catch { return false; }
  }
  function loadSlot(slot: number): boolean {
    const rec = readSlot(slot);
    if (!rec) { toast(ui('noSave')); return false; }
    try {
      started = true;
      dialogue.style.display = ''; toolbar.style.display = '';
      buildToolbar();
      closeOverlay();
      applyEvents(runtime.restore(rec.save));
      return true;
    } catch (e) {
      toast(`${ui('loadFailed')}: ${(e as Error).message}`);
      return false;
    }
  }
  function quickSave(): void { toast(writeSlot(QUICK_SLOT) ? ui('quickSaved') : ui('loadFailed')); }
  function quickLoad(): void { if (loadSlot(QUICK_SLOT)) toast(ui('quickLoaded')); }

  function showSlots(mode: 'save' | 'load'): void {
    const rows: string[] = [];
    const rowFor = (s: number, label: string) => {
      const rec = readSlot(s);
      const meta = rec ? `${rec.chapter ?? rec.save.sceneId} · ${rec.save.savedAt.slice(0, 19).replace('T', ' ')}<br/>${(rec.preview ?? '').slice(0, 60)}` : ui('empty');
      return `<div class="slot">${rec?.thumbnail ? `<img class="thumb" src="${rec.thumbnail}" alt="" />` : ''}<div style="flex:1"><div>${label}</div><div class="meta">${meta}</div></div><button data-slot="${s}">${mode === 'save' ? ui('save') : ui('load')}</button></div>`;
    };
    rows.push(rowFor(QUICK_SLOT, ui('quickSave')));
    for (let s = 0; s < SAVE_SLOTS; s++) rows.push(rowFor(s, `${ui('slot')} ${s + 1}`));
    const p = panel(`<h2>${mode === 'save' ? ui('save') : ui('load')}</h2>${rows.join('')}<button id="vn-close">${ui('close')}</button>`);
    p.querySelector('#vn-close')?.addEventListener('click', closeOverlay);
    p.querySelectorAll('button[data-slot]').forEach((b) => b.addEventListener('click', () => {
      const slot = Number((b as HTMLButtonElement).dataset.slot);
      if (mode === 'save') {
        toast(writeSlot(slot) ? ui('saved') : ui('loadFailed'));
        showSlots('save');
      } else if (loadSlot(slot)) {
        toast(ui('loaded'));
      }
    }));
  }

  // ---- gallery: CG fullscreen + scene recollection ----
  function showGallery(tab: 'cg' | 'scenes'): void {
    const cgItems = story.cgs.map((cg) => {
      const unlocked = system.cgs.includes(cg.id);
      return `<div class="gallery-item">${unlocked ? `<img data-cg="${cg.id}" src="${base + cg.asset}" alt="${t(cg.titleKey)}" />` : `<div class="locked">${ui('cgLocked')}</div>`}<div class="note">${unlocked ? t(cg.titleKey) : '???'}</div></div>`;
    }).join('');
    const endings = story.endings.map((e) => `<div class="backlog-entry">${system.endings.includes(e.id) ? '✓' : '·'} ${t(e.titleKey)}</div>`).join('');
    const sceneItems = story.scenes.map((sc) => {
      const unlocked = system.scenesVisited.includes(sc.id);
      const label = sc.chapterKey ? `${t(sc.chapterKey)} · ${sc.id}` : sc.id;
      return `<div class="scene-item"><span>${unlocked ? label : `??? (${ui('lockedScene')})`}</span>${unlocked ? `<button data-scene="${sc.id}">${ui('recollection')}</button>` : ''}</div>`;
    }).join('');
    const p = panel(`<h2>${ui('gallery')}</h2>
      <div style="display:flex;gap:8px;margin-bottom:12px">
        <button data-tab="cg" class="${tab === 'cg' ? 'on' : ''}">${ui('cgTab')}</button>
        <button data-tab="scenes" class="${tab === 'scenes' ? 'on' : ''}">${ui('scenes')}</button>
      </div>
      ${tab === 'cg' ? `<div class="gallery-grid">${cgItems}</div>${endings}` : sceneItems}
      <button id="vn-close">${ui('close')}</button>`);
    p.querySelector('#vn-close')?.addEventListener('click', () => showTitle());
    p.querySelectorAll('button[data-tab]').forEach((b) => b.addEventListener('click', () => showGallery((b as HTMLButtonElement).dataset.tab as 'cg' | 'scenes')));
    p.querySelectorAll('img[data-cg]').forEach((img) => img.addEventListener('click', () => {
      const cg = story.cgs.find((c) => c.id === (img as HTMLImageElement).dataset.cg);
      if (!cg) return;
      const full = document.createElement('div');
      full.className = 'cg-full';
      full.innerHTML = `<img src="${base + cg.asset}" alt="${t(cg.titleKey)}" />`;
      full.addEventListener('click', () => full.remove());
      el.appendChild(full);
    }));
    p.querySelectorAll('button[data-scene]').forEach((b) => b.addEventListener('click', () => {
      const sceneId = (b as HTMLButtonElement).dataset.scene!;
      recollectionScene = sceneId;
      started = true;
      dialogue.style.display = ''; toolbar.style.display = '';
      buildToolbar();
      closeOverlay();
      applyEvents(runtime.startAt(sceneId));
    }));
  }

  function showSettings(): void {
    const p = panel(`<h2>${ui('settings')}</h2>
      <div class="row"><label>${ui('language')}</label><select id="s-locale"><option value="zh-CN">中文</option><option value="en">English</option></select></div>
      <div class="row"><label>${ui('textSpeed')}</label><input id="s-speed" type="range" min="10" max="120" step="5" value="${settings.textSpeed}" /></div>
      <div class="row"><label>${ui('autoDelay')}</label><input id="s-auto" type="range" min="200" max="3000" step="100" value="${settings.autoDelayBase}" /></div>
      <div class="row"><label>${ui('skipMode')}</label><select id="s-skip"><option value="off">${ui('skipOff')}</option><option value="read">${ui('skipRead')}</option><option value="all">${ui('skipAll')}</option></select></div>
      <div class="row"><label>${ui('skipUnread')}</label><input id="s-skipunread" type="checkbox" ${settings.skipUnread ? 'checked' : ''} /></div>
      <div class="row"><label>${ui('voiceVol')}</label><input id="s-voice" type="range" min="0" max="1" step="0.05" value="${settings.voiceVolume}" /></div>
      <div class="row"><label>${ui('bgmVol')}</label><input id="s-bgm" type="range" min="0" max="1" step="0.05" value="${settings.bgmVolume}" /></div>
      <div class="row"><label>${ui('seVol')}</label><input id="s-se" type="range" min="0" max="1" step="0.05" value="${settings.seVolume}" /></div>
      <div class="row"><label>${ui('bgmMute')}</label><input id="s-mute" type="checkbox" ${settings.bgmMuted ? 'checked' : ''} /></div>
      <div class="row"><label>${ui('windowOpacity')}</label><input id="s-opacity" type="range" min="0.2" max="1" step="0.02" value="${settings.windowOpacity}" /></div>
      <div class="row"><label>${ui('reducedMotion')}</label><input id="s-motion" type="checkbox" ${settings.reducedMotion ? 'checked' : ''} /></div>
      <div class="row"><label>${ui('fullscreen')}</label><button id="s-fs">${ui('fullscreen')}</button></div>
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
    skipSel.addEventListener('change', () => { settings.skipMode = skipSel.value as SkipMode; runtime.skipMode = effectiveSkip(); saveSettings(); buildToolbar(); });
    (p.querySelector('#s-skipunread') as HTMLInputElement).addEventListener('change', (e) => { settings.skipUnread = (e.target as HTMLInputElement).checked; runtime.skipMode = effectiveSkip(); saveSettings(); buildToolbar(); });
    (p.querySelector('#s-voice') as HTMLInputElement).addEventListener('input', (e) => { settings.voiceVolume = Number((e.target as HTMLInputElement).value); voiceAudio.volume = settings.voiceVolume; saveSettings(); });
    (p.querySelector('#s-bgm') as HTMLInputElement).addEventListener('input', (e) => { settings.bgmVolume = Number((e.target as HTMLInputElement).value); bgm.setVolume(settings.bgmVolume, settings.bgmMuted); saveSettings(); });
    (p.querySelector('#s-se') as HTMLInputElement).addEventListener('input', (e) => { settings.seVolume = Number((e.target as HTMLInputElement).value); seAudio.volume = settings.seVolume; seLoopAudio.volume = settings.seVolume; saveSettings(); });
    (p.querySelector('#s-mute') as HTMLInputElement).addEventListener('change', (e) => { settings.bgmMuted = (e.target as HTMLInputElement).checked; bgm.setVolume(settings.bgmVolume, settings.bgmMuted); saveSettings(); });
    (p.querySelector('#s-opacity') as HTMLInputElement).addEventListener('input', (e) => { settings.windowOpacity = Number((e.target as HTMLInputElement).value); el.style.setProperty('--vn-window-opacity', String(settings.windowOpacity)); saveSettings(); });
    (p.querySelector('#s-motion') as HTMLInputElement).addEventListener('change', (e) => { settings.reducedMotion = (e.target as HTMLInputElement).checked; el.classList.toggle('reduced', settings.reducedMotion); saveSettings(); });
    (p.querySelector('#s-fs') as HTMLButtonElement).addEventListener('click', () => {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => { /* noop */ });
      else void el.requestFullscreen().catch(() => { /* noop */ });
    });
    p.querySelector('#vn-close')?.addEventListener('click', () => { if (started) closeOverlay(); else showTitle(); });
  }

  function showTitle(): void {
    started = false;
    autoMode = false;
    recollectionScene = null;
    stopCtrlSkip();
    if (autoTimer) window.clearTimeout(autoTimer);
    voiceAudio.pause();
    seLoopAudio.pause();
    void runTransition(null, story.scenes[0]?.background ?? '');
    spritesEl.innerHTML = '';
    regionsEl.innerHTML = '';
    runParticles(null);
    dialogue.style.display = 'none';
    nameWindow.style.display = 'none';
    toolbar.style.display = 'none';
    const hasSave = Array.from({ length: SAVE_SLOTS + 1 }, (_, s) => readSlot(s)).some(Boolean);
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
    document.getElementById('vn-gallery')?.addEventListener('click', () => showGallery('cg'));
    document.getElementById('vn-settings')?.addEventListener('click', showSettings);
  }

  buildToolbar();
  showTitle();

  // ---- E2E hooks ----
  const w = window as unknown as Record<string, unknown>;
  w.__vn = { runtime, story, settings, system };
  const vnauto = new URLSearchParams(location.search).get('vnauto');
  if (vnauto === 'good' || vnauto === 'normal') {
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
          choiceEntries: runtime.getBacklog().filter((b) => b.kind === 'choice').map((b) => b.textKey),
          savedRestored, locale: settings.locale,
        };
        return;
      }
      if (guard++ > 800) { w.__vnResult = { error: 'guard-exceeded' }; return; }
      if (view.moviePending) { applyEvents(runtime.endMovie()); setTimeout(step, 5); return; }
      if (transitionBusy) { setTimeout(step, 30); return; }
      if (!savedRestored && runtime.getBacklog().length >= 20) {
        const snap = runtime.snapshot();
        const fresh = new VnRuntime(story);
        fresh.skipMode = runtime.skipMode;
        fresh.restore(snap);
        savedRestored = fresh.view().sceneId === view.sceneId && fresh.view().lineIndex === view.lineIndex;
        applyEvents(runtime.restore(snap));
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
