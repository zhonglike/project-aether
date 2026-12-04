// M9 Hierarchy: multi-select tree with visibility/lock toggles, inline
// rename, grouping, reparenting and layer assignment. All mutations go
// through the M0 command pipeline via the editor store.
import { useMemo, useState } from 'react';
import { Button, Icon, TextInput } from '@aether/editor-ui';
import { useEditor } from './store.js';
import { filterHierarchy } from './hierarchyFilter.js';

export function HierarchyPanel() {
  const mirror = useEditor((s) => s.mirror);
  const selectedIds = useEditor((s) => s.selectedIds);
  const hiddenLayers = useEditor((s) => s.hiddenLayers);
  const mode = useEditor((s) => s.mode);
  const st = useEditor;
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [layerText, setLayerText] = useState('');
  const [filterQuery, setFilterQuery] = useState('');
  const rows = useMemo(() => (mirror ? filterHierarchy(mirror.entities, filterQuery) : []), [mirror, filterQuery]);
  const matchCount = rows.filter((r) => r.matched).length;
  const layers = useMemo(() => {
    const set = new Set<string>(['Default']);
    if (mirror) for (const e of Object.values(mirror.entities)) set.add(e.layer ?? 'Default');
    return [...set].sort();
  }, [mirror]);
  if (!mirror) return null;
  const dev = mode === 'developer';
  const commitRename = (id: string) => {
    if (renameText.trim()) void st.getState().submit('entity.rename', { entityId: id, name: renameText.trim() });
    setRenamingId(null);
  };
  return (
    <div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
        <span data-testid="hierarchy-filter" style={{ flex: 1 }}>
          <TextInput value={filterQuery} onChange={setFilterQuery} placeholder="过滤：名称 / 组件 / 标签 / 图层" />
        </span>
        {filterQuery && (
          <>
            <span style={{ fontSize: 11, color: 'var(--aether-text-muted)' }}>{matchCount} 命中</span>
            <Button onClick={() => setFilterQuery('')}>清除</Button>
          </>
        )}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
        {layers.map((l) => (
          <button key={l} onClick={() => st.getState().toggleLayerView(l)}
            title="切换图层视图可见性（本地视图，不改场景数据）"
            style={{
              fontSize: 11, padding: '2px 7px', borderRadius: 10, cursor: 'pointer',
              border: '1px solid var(--aether-border)',
              background: hiddenLayers.includes(l) ? 'transparent' : 'var(--aether-bg-active)',
              color: hiddenLayers.includes(l) ? 'var(--aether-text-faint)' : 'var(--aether-text)',
              textDecoration: hiddenLayers.includes(l) ? 'line-through' : 'none',
            }}>
            {l}
          </button>
        ))}
      </div>
      <div data-testid="hierarchy-list" style={{ maxHeight: 320, overflowY: 'auto' }}>
        {rows.map(({ entity: e, depth, matched }) => {
          const selected = selectedIds.includes(e.id);
          const isGroup = e.tags.includes('group');
          const isPrefab = Boolean(e.components['PrefabInstance']);
          return (
            <div key={e.id}
              onClick={(ev) => st.getState().selectEntity(e.id, ev.ctrlKey || ev.metaKey)}
              onDoubleClick={() => { if (dev) { setRenamingId(e.id); setRenameText(e.name); } }}
              style={{
                display: 'flex', alignItems: 'center', gap: 4, padding: '3px 6px', borderRadius: 5,
                marginLeft: depth * 14, cursor: 'pointer', fontSize: 13,
                background: selected ? 'var(--aether-bg-active)' : 'transparent',
                opacity: e.visible === false ? 0.45 : matched ? 1 : 0.55,
              }}>
              <Icon name={isGroup ? 'folder' : 'cube'} size={13} />
              {renamingId === e.id ? (
                <TextInput value={renameText} onChange={setRenameText}
                  onEnter={() => commitRename(e.id)} />
              ) : (
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {e.name}{isPrefab ? ' ⧉' : ''}{e.locked ? ' 🔒' : ''}
                </span>
              )}
              <span style={{ fontSize: 10, color: 'var(--aether-text-faint)' }}>{e.layer ?? 'Default'}</span>
              {dev && (
                <>
                  <button title={e.visible === false ? '显示' : '隐藏'}
                    onClick={(ev) => { ev.stopPropagation(); void st.getState().setEntityFlags([e.id], { visible: e.visible === false }); }}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--aether-text-muted)', fontSize: 12 }}>
                    {e.visible === false ? '◌' : '◉'}
                  </button>
                  <button title={e.locked ? '解锁' : '锁定'}
                    onClick={(ev) => { ev.stopPropagation(); void st.getState().setEntityFlags([e.id], { locked: !e.locked }); }}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--aether-text-muted)', fontSize: 12 }}>
                    {e.locked ? '🔒' : '🔓'}
                  </button>
                </>
              )}
            </div>
          );
        })}
      </div>
      {dev && selectedIds.length > 0 && (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <Button onClick={() => void st.getState().groupSelected()}>分组所选</Button>
            <Button onClick={() => void st.getState().ungroupSelected()}>解组</Button>
            <Button onClick={() => void st.getState().reparentSelected(null)}>移到根级</Button>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>父级</span>
            <select
              style={{ flex: 1, background: 'var(--aether-input-bg)', color: 'var(--aether-text)', border: '1px solid var(--aether-border)', borderRadius: 5, padding: '4px 6px' }}
              defaultValue=""
              onChange={(ev) => { void st.getState().reparentSelected(ev.target.value || null); ev.target.value = ''; }}>
              <option value="">选择父级…</option>
              <option value="">（根级）</option>
              {rows.filter(({ entity: e }) => !selectedIds.includes(e.id)).map(({ entity: e }) => (
                <option key={e.id} value={e.id}>{e.name}</option>
              ))}
            </select>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <TextInput value={layerText} onChange={setLayerText} placeholder="图层名"
              onEnter={() => { if (layerText.trim()) void st.getState().setEntityFlags(selectedIds, { layer: layerText.trim() }); }} />
            <Button onClick={() => { if (layerText.trim()) void st.getState().setEntityFlags(selectedIds, { layer: layerText.trim() }); }}>设图层</Button>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <Button onClick={() => void st.getState().setEntityFlags(selectedIds, { visible: false })}>隐藏所选</Button>
            <Button onClick={() => void st.getState().setEntityFlags(selectedIds, { visible: true })}>显示所选</Button>
            <Button onClick={() => void st.getState().setEntityFlags(selectedIds, { locked: true })}>锁定所选</Button>
            <Button onClick={() => void st.getState().setEntityFlags(selectedIds, { locked: false })}>解锁所选</Button>
          </div>
        </div>
      )}
    </div>
  );
}
