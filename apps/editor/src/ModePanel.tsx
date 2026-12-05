// M9 presets & modes panel: scene presets, runtime parameters (authored in
// developer mode, consumed by the game runtime), player configuration, and
// the developer/player mode switch. Player mode cannot reach edit commands
// (store guard + core permission); its config controls are session-local.
import { useMemo, useState } from 'react';
import {
  Button, TextInput, t, useI18n,
} from '@aether/editor-ui';
import { useEditor } from './store.js';

interface PresetView { name: string; settings: Record<string, unknown>; transforms: Record<string, unknown> }

function NumField({ label, value, onCommit }: { label: string; value: number; onCommit: (n: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '2px 0' }}>
      <span style={{ width: 130, fontSize: 12, color: 'var(--aether-text-muted)' }}>{label}</span>
      <input type="number" step="0.1" value={draft ?? value}
        style={{ flex: 1, background: 'var(--aether-input-bg)', color: 'var(--aether-text)', border: '1px solid var(--aether-border)', borderRadius: 5, padding: '3px 6px', fontSize: 12 }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => { const n = Number(draft); if (draft !== null && Number.isFinite(n)) onCommit(n); setDraft(null); }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
    </div>
  );
}

export function ModePanel() {
  useI18n(); // M35: re-render on locale change
  const mirror = useEditor((s) => s.mirror);
  const mode = useEditor((s) => s.mode);
  const st = useEditor;
  const [presetName, setPresetName] = useState('');
  const [localSensitivity, setLocalSensitivity] = useState(1);
  const [localQuality, setLocalQuality] = useState('high');
  const presets = useMemo(() => {
    const p = mirror?.settings['presets'];
    return (p && typeof p === 'object' ? p : {}) as Record<string, PresetView>;
  }, [mirror]);
  if (!mirror) return null;
  const runtime = (mirror.settings['runtime'] ?? {}) as Record<string, number>;
  const playerConfig = (mirror.settings['playerConfig'] ?? {}) as Record<string, unknown>;
  const dev = mode === 'developer';
  const setRuntime = (key: string, n: number) => void st.getState().setSceneSetting('runtime', { ...runtime, [key]: n });
  const setPlayerConfig = (key: string, v: unknown) => void st.getState().setSceneSetting('playerConfig', { ...playerConfig, [key]: v });
  return (
    <div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
        <Button variant={dev ? 'primary' : 'default'} onClick={() => st.getState().setMode('developer')}>{t('ed.modepanel.16ab0c')}</Button>
        <Button variant={!dev ? 'primary' : 'default'} onClick={() => st.getState().setMode('player')}>{t('ed.modepanel.a5f7ad')}</Button>
      </div>
      {!dev && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>{t('ed.modepanel.7d3425')}</div>
          <NumField label={t('ed.modepanel.13096e')} value={localSensitivity} onCommit={setLocalSensitivity} />
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '2px 0' }}>
            <span style={{ width: 130, fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('ed.modepanel.878081')}</span>
            <select value={localQuality} onChange={(e) => setLocalQuality(e.target.value)}
              style={{ flex: 1, background: 'var(--aether-input-bg)', color: 'var(--aether-text)', border: '1px solid var(--aether-border)', borderRadius: 5, padding: '3px 6px' }}>
              <option value="low">{t('ed.modepanel.b9ee25')}</option><option value="medium">{t('ed.modepanel.086907')}</option><option value="high">{t('ed.modepanel.b096b3')}</option>
            </select>
          </div>
          <div style={{ fontSize: 12, color: 'var(--aether-text-muted)', marginTop: 6 }}>
            {t('ed.modepanel.51e657')}
          </div>
        </div>
      )}
      {dev && (
        <>
          <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>{t('ed.modepanel.5e2bae')}</div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
              <TextInput value={presetName} onChange={setPresetName} placeholder={t('ed.modepanel.82e2ac')} />
              <Button onClick={() => { if (presetName.trim()) void st.getState().savePreset(presetName.trim()); }}>{t('ed.modepanel.ce1351')}</Button>
            </div>
            {Object.entries(presets).map(([id, p]) => (
              <div key={id} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '3px 0' }}>
                <span style={{ flex: 1, fontSize: 13 }}>{p.name} <span style={{ color: 'var(--aether-text-faint)', fontSize: 11 }}>{Object.keys(p.transforms).length} {t('ed.modepanel.d94aa9')}</span></span>
                <Button onClick={() => void st.getState().applyPreset(id)}>{t('ed.modepanel.456202')}</Button>
                <Button variant="danger" onClick={() => void st.getState().deletePreset(id)}>{t('ed.modepanel.3755f5')}</Button>
              </div>
            ))}
            {Object.keys(presets).length === 0 && <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('ed.modepanel.1715e6')}</div>}
          </div>
          <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>{t('ed.modepanel.673dbf')}</div>
            <NumField label={t('ed.modepanel.9a7614')} value={runtime['walkSpeed'] ?? 4.5} onCommit={(n) => setRuntime('walkSpeed', n)} />
            <NumField label={t('ed.modepanel.e03ad8')} value={runtime['sprintMultiplier'] ?? 1.8} onCommit={(n) => setRuntime('sprintMultiplier', n)} />
            <NumField label={t('ed.modepanel.1951c2')} value={runtime['eyeHeight'] ?? 0.72} onCommit={(n) => setRuntime('eyeHeight', n)} />
            <NumField label={t('ed.modepanel.eebba9')} value={runtime['thirdPersonDistance'] ?? 5.5} onCommit={(n) => setRuntime('thirdPersonDistance', n)} />
          </div>
          <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>{t('ed.modepanel.a7d766')}</div>
            <NumField label={t('ed.modepanel.13096e')} value={typeof playerConfig['sensitivity'] === 'number' ? playerConfig['sensitivity'] : 1}
              onCommit={(n) => setPlayerConfig('sensitivity', n)} />
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '2px 0' }}>
              <span style={{ width: 130, fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('ed.modepanel.6e16df')}</span>
              <select value={typeof playerConfig['quality'] === 'string' ? playerConfig['quality'] : 'high'}
                onChange={(e) => setPlayerConfig('quality', e.target.value)}
                style={{ flex: 1, background: 'var(--aether-input-bg)', color: 'var(--aether-text)', border: '1px solid var(--aether-border)', borderRadius: 5, padding: '3px 6px' }}>
                <option value="low">{t('ed.modepanel.b9ee25')}</option><option value="medium">{t('ed.modepanel.086907')}</option><option value="high">{t('ed.modepanel.b096b3')}</option>
              </select>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '2px 0' }}>
              <span style={{ width: 130, fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('ed.modepanel.ba617a')}</span>
              <input type="checkbox" checked={playerConfig['showHud'] !== false} onChange={(e) => setPlayerConfig('showHud', e.target.checked)} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
