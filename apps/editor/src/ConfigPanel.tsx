// M9 JSON config import/export + MOD (config-level extension) panel.
// Export serializes scene settings + entities; import goes through the
// scene.importConfig command (atomic, unknown fields preserved).
import { useMemo, useState } from 'react';
import { Button } from '@aether/editor-ui';
import { useEditor } from './store.js';

interface ModView {
  id: string; name: string; version: string; description?: string;
  settings: Record<string, unknown>;
  templates: { name: string }[];
  enabled: boolean;
}

export function ConfigPanel() {
  const mirror = useEditor((s) => s.mirror);
  const mode = useEditor((s) => s.mode);
  const st = useEditor;
  const [importText, setImportText] = useState('');
  const [modText, setModText] = useState('');
  const [error, setError] = useState('');
  const mods = useMemo(() => {
    const m = mirror?.settings['mods'];
    return (m && typeof m === 'object' ? m : {}) as Record<string, ModView>;
  }, [mirror]);
  if (!mirror) return null;
  const dev = mode === 'developer';

  const exportConfig = () => {
    const config = {
      format: 'aether-scene-config',
      version: 1,
      settings: mirror.settings,
      entities: Object.values(mirror.entities),
    };
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${mirror.name || 'scene'}-config.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const importConfig = async () => {
    try {
      const parsed = JSON.parse(importText) as { settings?: unknown; entities?: unknown };
      const r = await st.getState().importSceneConfig({ settings: parsed.settings, entities: parsed.entities });
      setError(r.status === 'committed' ? '' : `导入被拒：${r.code} ${r.message ?? ''}`);
      if (r.status === 'committed') setImportText('');
    } catch {
      setError('JSON 解析失败，未提交');
    }
  };
  const installMod = async () => {
    try {
      const manifest = JSON.parse(modText) as Record<string, unknown>;
      const r = await st.getState().installMod(manifest);
      setError(r.status === 'committed' ? '' : `MOD 安装被拒：${r.code} ${r.message ?? ''}`);
      if (r.status === 'committed') setModText('');
    } catch {
      setError('MOD manifest JSON 解析失败，未提交');
    }
  };
  const taStyle: React.CSSProperties = {
    width: '100%', minHeight: 90, background: 'var(--aether-input-bg)', color: 'var(--aether-text)',
    border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8,
    fontFamily: 'ui-monospace, monospace', fontSize: 12,
  };
  return (
    <div>
      <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>场景 JSON 配置</div>
        <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
          <Button onClick={exportConfig}>导出配置 JSON</Button>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: dev ? 'pointer' : 'not-allowed', color: 'var(--aether-text-muted)' }}>
            从文件导入
            <input type="file" accept=".json,application/json" disabled={!dev} style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void f.text().then(setImportText);
                e.target.value = '';
              }} />
          </label>
        </div>
        {dev && (
          <>
            <textarea style={taStyle} value={importText} onChange={(e) => setImportText(e.target.value)}
              placeholder='粘贴配置 JSON（{"settings":{...},"entities":[...]}），未知字段将保留' />
            <div style={{ marginTop: 6 }}><Button onClick={() => void importConfig()}>导入配置（单命令原子）</Button></div>
          </>
        )}
      </div>
      <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10 }}>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>MOD（配置级扩展，无代码执行）</div>
        {Object.values(mods).map((mod) => (
          <div key={mod.id} style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8, marginBottom: 6 }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span style={{ fontWeight: 600, flex: 1 }}>{mod.name} <span style={{ fontSize: 11, color: 'var(--aether-text-faint)' }}>{mod.id} v{mod.version}</span></span>
              {dev && (
                <label style={{ fontSize: 12, display: 'flex', gap: 3, alignItems: 'center' }}>
                  <input type="checkbox" checked={mod.enabled}
                    onChange={(e) => void st.getState().setModEnabled(mod.id, e.target.checked)} /> 启用
                </label>
              )}
              {dev && <Button variant="danger" onClick={() => void st.getState().uninstallMod(mod.id)}>卸载</Button>}
            </div>
            {mod.description && <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{mod.description}</div>}
            <div style={{ fontSize: 12, marginTop: 4 }}>
              设置：<span style={{ fontFamily: 'ui-monospace, monospace' }}>{JSON.stringify(mod.settings)}</span>
            </div>
            {dev && mod.enabled && mod.templates.length > 0 && (
              <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                {mod.templates.map((t) => (
                  <Button key={t.name} onClick={() => void st.getState().instantiateModTemplate(mod.id, t.name)}>放置 {t.name}</Button>
                ))}
              </div>
            )}
          </div>
        ))}
        {Object.keys(mods).length === 0 && <div style={{ fontSize: 12, color: 'var(--aether-text-muted)', marginBottom: 6 }}>尚无 MOD</div>}
        {dev && (
          <>
            <textarea style={taStyle} value={modText} onChange={(e) => setModText(e.target.value)}
              placeholder='MOD manifest JSON：{"id":"my-mod","name":"My Mod","version":"1.0.0","settings":{"runtime":{"walkSpeed":8}},"templates":[{"name":"Turret","components":{"MeshRenderer":{"primitive":"cylinder"}}}]}' />
            <div style={{ marginTop: 6 }}><Button onClick={() => void installMod()}>安装 MOD</Button></div>
          </>
        )}
      </div>
      {error && <div style={{ fontSize: 12, color: 'var(--aether-danger, #e5534b)', marginTop: 8 }}>{error}</div>}
    </div>
  );
}
