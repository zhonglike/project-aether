// M9 presets & modes panel: scene presets, runtime parameters (authored in
// developer mode, consumed by the game runtime), player configuration, and
// the developer/player mode switch. Player mode cannot reach edit commands
// (store guard + core permission); its config controls are session-local.
import { useMemo, useState } from 'react';
import { Button, TextInput } from '@aether/editor-ui';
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
        <Button variant={dev ? 'primary' : 'default'} onClick={() => st.getState().setMode('developer')}>开发者模式</Button>
        <Button variant={!dev ? 'primary' : 'default'} onClick={() => st.getState().setMode('player')}>玩家模式</Button>
      </div>
      {!dev && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>玩家配置（本地预览，不写场景）</div>
          <NumField label="视角灵敏度" value={localSensitivity} onCommit={setLocalSensitivity} />
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '2px 0' }}>
            <span style={{ width: 130, fontSize: 12, color: 'var(--aether-text-muted)' }}>画质</span>
            <select value={localQuality} onChange={(e) => setLocalQuality(e.target.value)}
              style={{ flex: 1, background: 'var(--aether-input-bg)', color: 'var(--aether-text)', border: '1px solid var(--aether-border)', borderRadius: 5, padding: '3px 6px' }}>
              <option value="low">低</option><option value="medium">中</option><option value="high">高</option>
            </select>
          </div>
          <div style={{ fontSize: 12, color: 'var(--aether-text-muted)', marginTop: 6 }}>
            玩家模式下编辑命令不可达（提交将被 PLAYER_MODE 拒绝）；场景的玩家默认配置在开发者模式下编写。
          </div>
        </div>
      )}
      {dev && (
        <>
          <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>场景预设</div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
              <TextInput value={presetName} onChange={setPresetName} placeholder="预设名（快照设置+变换）" />
              <Button onClick={() => { if (presetName.trim()) void st.getState().savePreset(presetName.trim()); }}>保存预设</Button>
            </div>
            {Object.entries(presets).map(([id, p]) => (
              <div key={id} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '3px 0' }}>
                <span style={{ flex: 1, fontSize: 13 }}>{p.name} <span style={{ color: 'var(--aether-text-faint)', fontSize: 11 }}>{Object.keys(p.transforms).length} 变换</span></span>
                <Button onClick={() => void st.getState().applyPreset(id)}>应用</Button>
                <Button variant="danger" onClick={() => void st.getState().deletePreset(id)}>删除</Button>
              </div>
            ))}
            {Object.keys(presets).length === 0 && <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>尚无预设</div>}
          </div>
          <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>运行时参数（settings.runtime，游戏运行时读取）</div>
            <NumField label="行走速度 m/s" value={runtime['walkSpeed'] ?? 4.5} onCommit={(n) => setRuntime('walkSpeed', n)} />
            <NumField label="疾跑倍率" value={runtime['sprintMultiplier'] ?? 1.8} onCommit={(n) => setRuntime('sprintMultiplier', n)} />
            <NumField label="眼高 m" value={runtime['eyeHeight'] ?? 0.72} onCommit={(n) => setRuntime('eyeHeight', n)} />
            <NumField label="第三人称距离 m" value={runtime['thirdPersonDistance'] ?? 5.5} onCommit={(n) => setRuntime('thirdPersonDistance', n)} />
          </div>
          <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>玩家默认配置（settings.playerConfig）</div>
            <NumField label="视角灵敏度" value={typeof playerConfig['sensitivity'] === 'number' ? playerConfig['sensitivity'] : 1}
              onCommit={(n) => setPlayerConfig('sensitivity', n)} />
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '2px 0' }}>
              <span style={{ width: 130, fontSize: 12, color: 'var(--aether-text-muted)' }}>默认画质</span>
              <select value={typeof playerConfig['quality'] === 'string' ? playerConfig['quality'] : 'high'}
                onChange={(e) => setPlayerConfig('quality', e.target.value)}
                style={{ flex: 1, background: 'var(--aether-input-bg)', color: 'var(--aether-text)', border: '1px solid var(--aether-border)', borderRadius: 5, padding: '3px 6px' }}>
                <option value="low">低</option><option value="medium">中</option><option value="high">高</option>
              </select>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '2px 0' }}>
              <span style={{ width: 130, fontSize: 12, color: 'var(--aether-text-muted)' }}>显示 HUD</span>
              <input type="checkbox" checked={playerConfig['showHud'] !== false} onChange={(e) => setPlayerConfig('showHud', e.target.checked)} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
