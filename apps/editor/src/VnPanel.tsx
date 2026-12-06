// Visual novel authoring panel: story/scene/line/choice editor with
// textKey-bound zh/en fields, live validation (the same validator the
// player runs), an embedded runtime preview, and story-bundle export.
// The full static web package is built by tools/vn-export.mts (M8 path).
import { useMemo, useRef, useState } from 'react';
import { Badge, Button, SectionTitle, TextInput, useToast, t as tr, useI18n, StatusBadge } from '@aether/editor-ui';
import {
  VnRuntime, validateStory, storyAssetRefs,
  type VnStory, type VnScene, type VnView,
} from '@aether/visual-novel';
import sampleStoryJson from '../../../samples/vn-letters-of-the-tide/story.json';
import sampleZhJson from '../../../samples/vn-letters-of-the-tide/locales/zh-CN.json';
import sampleEnJson from '../../../samples/vn-letters-of-the-tide/locales/en.json';
import bgInterior from '../../../samples/vn-letters-of-the-tide/art/bg-lighthouse-interior.webp?url';
import bgStreet from '../../../samples/vn-letters-of-the-tide/art/bg-harbor-street.webp?url';
import bgDusk from '../../../samples/vn-letters-of-the-tide/art/bg-harbor-dusk.webp?url';
import cgLamp from '../../../samples/vn-letters-of-the-tide/art/cg-lighthouse-letter.webp?url';
import linxiNormal from '../../../samples/vn-letters-of-the-tide/art/linxi-normal.webp?url';
import linxiSmile from '../../../samples/vn-letters-of-the-tide/art/linxi-smile.webp?url';
import chenyuNormal from '../../../samples/vn-letters-of-the-tide/art/chenyu-normal.webp?url';

const ASSET_URLS: Record<string, string> = {
  'art/bg-lighthouse-interior.webp': bgInterior,
  'art/bg-harbor-street.webp': bgStreet,
  'art/bg-harbor-dusk.webp': bgDusk,
  'art/cg-lighthouse-letter.webp': cgLamp,
  'art/linxi-normal.webp': linxiNormal,
  'art/linxi-smile.webp': linxiSmile,
  'art/chenyu-normal.webp': chenyuNormal,
};

type LocaleEntries = Record<string, string>;

function blankStory(): VnStory {
  return {
    formatVersion: 1, id: 'my-vn', titleKey: 'vn.my.title', version: '0.1.0', startScene: 'scene1',
    characters: [{ id: 'hero', nameKey: 'vn.my.hero', expressions: { normal: 'art/hero.webp' } }],
    scenes: [{ id: 'scene1', lines: [{ speaker: 'hero', textKey: 'vn.my.scene1.0' }], ending: 'end1' }],
    endings: [{ id: 'end1', titleKey: 'vn.my.end1', kind: 'normal' }],
    cgs: [],
  };
}

export function VnPanel() {
  useI18n();
  const toast = useToast();
  const [story, setStory] = useState<VnStory>(() => structuredClone(sampleStoryJson) as unknown as VnStory);
  const [zh, setZh] = useState<LocaleEntries>(() => ({ ...(sampleZhJson as { entries: LocaleEntries }).entries }));
  const [en, setEn] = useState<LocaleEntries>(() => ({ ...(sampleEnJson as { entries: LocaleEntries }).entries }));
  const [sceneIdx, setSceneIdx] = useState(0);
  const [previewTick, setPreviewTick] = useState(0);
  const runtimeRef = useRef<VnRuntime | null>(null);
  const [previewView, setPreviewView] = useState<VnView | null>(null);

  const validation = useMemo(() => validateStory(story, {
    localeKeys: { 'zh-CN': new Set(Object.keys(zh)), en: new Set(Object.keys(en)) },
    knownAssets: new Set(storyAssetRefs(story)),
  }), [story, zh, en]);

  const scene: VnScene | undefined = story.scenes[sceneIdx];
  const assets = useMemo(() => storyAssetRefs(story), [story]);

  const mutate = (fn: (s: VnStory) => void) => {
    setStory((prev) => {
      const next = structuredClone(prev);
      fn(next);
      return next;
    });
  };

  const setText = (locale: 'zh' | 'en', key: string, value: string) => {
    if (locale === 'zh') setZh((p) => ({ ...p, [key]: value }));
    else setEn((p) => ({ ...p, [key]: value }));
  };

  const loadSample = () => {
    setStory(structuredClone(sampleStoryJson) as unknown as VnStory);
    setZh({ ...(sampleZhJson as { entries: LocaleEntries }).entries });
    setEn({ ...(sampleEnJson as { entries: LocaleEntries }).entries });
    setSceneIdx(0);
    runtimeRef.current = null;
    setPreviewView(null);
  };

  const newStory = () => {
    const s = blankStory();
    setStory(s);
    setZh({ 'vn.my.title': '我的故事', 'vn.my.hero': '主角', 'vn.my.scene1.0': '故事从这里开始。', 'vn.my.end1': '结局' });
    setEn({ 'vn.my.title': 'My Story', 'vn.my.hero': 'Hero', 'vn.my.scene1.0': 'The story begins here.', 'vn.my.end1': 'Ending' });
    setSceneIdx(0);
    runtimeRef.current = null;
    setPreviewView(null);
  };

  const addScene = () => {
    mutate((s) => {
      const id = `scene${s.scenes.length + 1}`;
      const scene: VnScene = { id, lines: [{ textKey: `vn.${s.id}.${id}.0` }] };
      const firstEnding = s.endings[0]?.id;
      if (firstEnding) scene.ending = firstEnding;
      s.scenes.push(scene);
    });
    setSceneIdx(story.scenes.length);
  };

  const addLine = () => {
    if (!scene) return;
    const key = `vn.${story.id}.${scene.id}.${scene.lines.length}`;
    mutate((s) => { s.scenes[sceneIdx]?.lines.push({ textKey: key }); });
    setText('zh', key, '新台词');
    setText('en', key, 'New line');
  };

  const addChoice = () => {
    if (!scene) return;
    const key = `vn.${story.id}.${scene.id}.choice${(scene.choices ?? []).length}`;
    mutate((s) => {
      const sc = s.scenes[sceneIdx];
      if (!sc) return;
      sc.choices = [...(sc.choices ?? []), { textKey: key, target: s.startScene }];
      delete sc.next;
      delete sc.ending;
    });
    setText('zh', key, '选项');
    setText('en', key, 'Choice');
  };

  const startPreview = () => {
    if (!validation.ok || !validation.story) { toast.push('validation failed', 'danger'); return; }
    const rt = new VnRuntime(validation.story);
    runtimeRef.current = rt;
    rt.start();
    setPreviewView(rt.view());
    setPreviewTick((n) => n + 1);
  };

  const previewAdvance = () => {
    const rt = runtimeRef.current;
    if (!rt) return;
    rt.advance();
    setPreviewView(rt.view());
  };

  const previewChoose = (i: number) => {
    const rt = runtimeRef.current;
    if (!rt) return;
    rt.choose(i);
    setPreviewView(rt.view());
  };

  const [platform, setPlatform] = useState<'web' | 'windows' | 'android'>('web');

  const exportBundle = () => {
    const bundle = {
      kind: 'aether-vn-bundle', formatVersion: 1, exportedAt: new Date().toISOString(),
      targetPlatform: platform,
      exportCommand: `./node_modules/.bin/tsx tools/vn-export.mts <storyDir> --platform ${platform}`,
      story, locales: { 'zh-CN': { locale: 'zh-CN', entries: zh }, en: { locale: 'en', entries: en } },
      validation: { ok: validation.ok, issues: validation.issues },
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${story.id}.aether-vn.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.push(tr('vn.exportBundle'), 'success');
  };

  const previewText = (key: string) => zh[key] ?? en[key] ?? key;
  const pv = previewView;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, height: '100%', overflowY: 'auto', paddingRight: 4 }}>
      <SectionTitle>{tr('panel.vn')}</SectionTitle>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button onClick={loadSample}>{tr('vn.loadSample')}</Button>
        <Button onClick={newStory}>{tr('vn.newStory')}</Button>
        <Button onClick={exportBundle}>{tr('vn.exportBundle')}</Button>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          {tr('vn.platform')}
          <select value={platform} onChange={(e) => setPlatform(e.target.value as 'web' | 'windows' | 'android')} data-testid="vn-platform">
            <option value="web">{tr('vn.platformWeb')}</option>
            <option value="windows">{tr('vn.platformWindows')}</option>
            <option value="android">{tr('vn.platformAndroid')}</option>
          </select>
        </label>
        <StatusBadge status={validation.ok ? 'ok' : 'error'}>{validation.ok ? tr('vn.valid') : `${validation.issues.filter((i) => i.severity === 'error').length} errors`}</StatusBadge>
      </div>
      <div style={{ fontSize: 12, opacity: 0.75 }}>{tr('vn.exportNote')}</div>
      <code style={{ fontSize: 12, display: 'block', padding: '6px 8px', background: 'rgba(127,127,127,0.12)', borderRadius: 6 }} data-testid="vn-export-command">
        ./node_modules/.bin/tsx tools/vn-export.mts &lt;storyDir&gt; --platform {platform}
      </code>

      <SectionTitle>{tr('vn.scenes')} ({story.scenes.length})</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {story.scenes.map((s, i) => (
          <Button key={s.id} onClick={() => setSceneIdx(i)}>{i === sceneIdx ? '▶ ' : ''}{s.id}</Button>
        ))}
        <Button onClick={addScene}>+ {tr('vn.addScene')}</Button>
      </div>

      {scene && (
        <div style={{ border: '1px solid rgba(128,128,128,.35)', borderRadius: 10, padding: 12 }}>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <label>{tr('vn.background')}
              <select value={scene.background ?? ''} onChange={(e) => mutate((s) => { const sc = s.scenes[sceneIdx]; if (sc) if (e.target.value) sc.background = e.target.value; else delete sc.background; })}>
                <option value="">{tr('vn.none')}</option>
                {assets.filter((a) => a.startsWith('art/')).map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
            </label>
            <label>BGM
              <select value={scene.bgm ?? ''} onChange={(e) => mutate((s) => { const sc = s.scenes[sceneIdx]; if (sc) if (e.target.value) sc.bgm = e.target.value; else delete sc.bgm; })}>
                <option value="">{tr('vn.none')}</option>
                <option value="tide-day">tide-day</option>
                <option value="tide-dusk">tide-dusk</option>
                <option value="tide-night">tide-night</option>
              </select>
            </label>
            <label>{tr('vn.next')}
              <select value={scene.next ?? ''} onChange={(e) => mutate((s) => { const sc = s.scenes[sceneIdx]; if (sc) { if (e.target.value) sc.next = e.target.value; else delete sc.next; if (sc.next) { delete sc.choices; delete sc.ending; } } })}>
                <option value="">{tr('vn.none')}</option>
                {story.scenes.map((s) => <option key={s.id} value={s.id}>{s.id}</option>)}
              </select>
            </label>
            <label>{tr('vn.ending')}
              <select value={scene.ending ?? ''} onChange={(e) => mutate((s) => { const sc = s.scenes[sceneIdx]; if (sc) { if (e.target.value) sc.ending = e.target.value; else delete sc.ending; if (sc.ending) { delete sc.choices; delete sc.next; } } })}>
                <option value="">{tr('vn.none')}</option>
                {story.endings.map((e2) => <option key={e2.id} value={e2.id}>{e2.id}</option>)}
              </select>
            </label>
          </div>

          <SectionTitle>{tr('vn.lines')} ({scene.lines.length})</SectionTitle>
          {scene.lines.map((line, li) => (
            <div key={li} style={{ display: 'flex', gap: 6, marginBottom: 6, alignItems: 'center' }}>
              <select value={line.speaker ?? ''} onChange={(e) => mutate((s) => { const l = s.scenes[sceneIdx]?.lines[li]; if (l) l.speaker = e.target.value || null; })}>
                <option value="">{tr('vn.narrator')}</option>
                {story.characters.map((c) => <option key={c.id} value={c.id}>{c.id}</option>)}
              </select>
              <TextInput value={zh[line.textKey] ?? ''} onChange={(v) => setText('zh', line.textKey, v)} ariaLabel={`zh ${line.textKey}`} />
              <TextInput value={en[line.textKey] ?? ''} onChange={(v) => setText('en', line.textKey, v)} ariaLabel={`en ${line.textKey}`} />
              <Button onClick={() => mutate((s) => { s.scenes[sceneIdx]?.lines.splice(li, 1); })}>✕</Button>
            </div>
          ))}
          <Button onClick={addLine}>+ {tr('vn.addLine')}</Button>

          <SectionTitle>{tr('vn.choices')}</SectionTitle>
          {(scene.choices ?? []).map((ch, ci) => (
            <div key={ci} style={{ display: 'flex', gap: 6, marginBottom: 6, alignItems: 'center' }}>
              <TextInput value={zh[ch.textKey] ?? ''} onChange={(v) => setText('zh', ch.textKey, v)} ariaLabel={`choice zh ${ci}`} />
              <TextInput value={en[ch.textKey] ?? ''} onChange={(v) => setText('en', ch.textKey, v)} ariaLabel={`choice en ${ci}`} />
              <select value={ch.target} onChange={(e) => mutate((s) => { const c = s.scenes[sceneIdx]?.choices?.[ci]; if (c) c.target = e.target.value; })}>
                {story.scenes.map((s) => <option key={s.id} value={s.id}>{s.id}</option>)}
              </select>
              <Button onClick={() => mutate((s) => { s.scenes[sceneIdx]?.choices?.splice(ci, 1); })}>✕</Button>
            </div>
          ))}
          <Button onClick={addChoice}>+ {tr('vn.choices')}</Button>
        </div>
      )}

      <SectionTitle>{tr('vn.validation')}</SectionTitle>
      <div style={{ fontSize: 13 }}>
        {validation.issues.length === 0 && <Badge tone="success">{tr('vn.valid')}</Badge>}
        {validation.issues.map((i, n) => (
          <div key={n} style={{ margin: '4px 0' }}>
            <StatusBadge status={i.severity === 'error' ? 'error' : 'warning'}>{i.code}</StatusBadge> {i.path} — {i.message}
          </div>
        ))}
      </div>

      <SectionTitle>{tr('vn.preview')}</SectionTitle>
      <div style={{ display: 'flex', gap: 8 }}>
        <Button onClick={startPreview}>{tr('vn.restartPreview')}</Button>
        <Button onClick={previewAdvance}>{tr('vn.advance')}</Button>
      </div>
      {pv && (
        <div key={previewTick} style={{ position: 'relative', borderRadius: 12, overflow: 'hidden', border: '1px solid rgba(128,128,128,.4)', aspectRatio: '16/9', background: '#0a0e14' }}>
          {pv.background && ASSET_URLS[pv.background] && (
            <img src={ASSET_URLS[pv.background]} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
          )}
          {pv.sprites.map((sp, i) => {
            const ch = story.characters.find((c) => c.id === sp.character);
            const url = ch ? ASSET_URLS[ch.expressions[sp.expression] ?? ''] : undefined;
            if (!url) return null;
            const pos = sp.position === 'left' ? { left: '4%' } : sp.position === 'right' ? { right: '4%' } : { left: '50%', transform: 'translateX(-50%)' };
            return <img key={i} src={url} alt={sp.character} style={{ position: 'absolute', bottom: 0, height: '92%', objectFit: 'contain', ...pos }} />;
          })}
          <div style={{ position: 'absolute', left: '3%', right: '3%', bottom: '3%', background: 'rgba(8,12,20,.85)', borderRadius: 10, padding: '10px 14px', color: '#f4f6fa' }}>
            {pv.line?.speaker && <div style={{ fontWeight: 700, fontSize: 13 }}>{previewText(story.characters.find((c) => c.id === pv.line?.speaker)?.nameKey ?? '')}</div>}
            <div style={{ fontSize: 14 }}>{pv.finished ? `— ${previewText(story.endings.find((e) => e.id === pv.endingId)?.titleKey ?? '')} —` : pv.line ? previewText(pv.line.textKey) : ''}</div>
          </div>
          {pv.choices && (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, background: 'rgba(4,8,14,.4)' }}>
              {pv.choices.map((vc, i) => (
                <Button key={vc.index} onClick={() => previewChoose(i)}>{previewText(vc.choice.textKey)}</Button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
