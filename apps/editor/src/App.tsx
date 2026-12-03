import { useEffect, useMemo, useState } from 'react';
import {
  Button, CommandPalette, DropdownMenu, Icon, IconButton, Panel, SectionTitle,
  SplitPane, StatusBar, Tabs, TextInput, TreeView, useI18n, useTheme, useToast,
  registerCommand, useShortcuts, Badge, type TreeNode,
} from '@aether/editor-ui';
import { useEditor } from './store.js';
import type { EntityData } from '@aether/engine-core';

function buildTree(entities: Record<string, EntityData>): TreeNode[] {
  const byParent = new Map<string | null, EntityData[]>();
  for (const e of Object.values(entities)) {
    const list = byParent.get(e.parentId) ?? [];
    list.push(e);
    byParent.set(e.parentId, list);
  }
  const build = (parentId: string | null): TreeNode[] =>
    (byParent.get(parentId) ?? [])
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => ({ id: e.id, label: e.name, icon: 'cube' as const, children: build(e.id) }));
  return build(null);
}

export function App() {
  const s = useEditor();
  const { t, locale, setLocale } = useI18n();
  const { theme, toggle } = useTheme();
  const toast = useToast();
  const [projectName, setProjectName] = useState('');
  const [sceneName, setSceneName] = useState('');
  const [entityName, setEntityName] = useState('');
  const [rename, setRename] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState('components');

  useEffect(() => {
    void s.init();
    const timer = setInterval(() => void s.syncMirror(), 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (s.lastResult) toast.push(s.lastResult, s.lastResult.includes('拒绝') || s.lastResult.includes('Rejected') ? 'danger' : 'info');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.lastResult]);

  useShortcuts();
  useEffect(() => {
    const disposers = [
      registerCommand({ id: 'edit.undo', title: t('action.undo'), shortcut: 'ctrl+z', run: () => void useEditor.getState().undo() }),
      registerCommand({ id: 'edit.redo', title: t('action.redo'), shortcut: 'ctrl+shift+z', run: () => void useEditor.getState().redo() }),
      registerCommand({ id: 'scene.saveClose', title: t('action.saveClose'), shortcut: 'ctrl+s', run: () => void useEditor.getState().closeScene() }),
      registerCommand({ id: 'palette.open', title: t('placeholder.searchCommands'), shortcut: 'ctrl+k', run: () => setPaletteOpen(true) }),
      registerCommand({
        id: 'entity.delete', title: t('action.delete'), shortcut: 'delete',
        run: () => {
          const st = useEditor.getState();
          if (st.selectedEntityId) void st.submit('entity.delete', { entityId: st.selectedEntityId });
        },
      }),
      registerCommand({ id: 'theme.toggle', title: theme === 'dark' ? t('theme.light') : t('theme.dark'), run: toggle }),
    ];
    return () => disposers.forEach((d) => d());
  }, [t, theme, toggle]);

  const tree = useMemo(() => (s.mirror ? buildTree(s.mirror.entities) : []), [s.mirror]);
  const selected = s.selectedEntityId && s.mirror ? s.mirror.entities[s.selectedEntityId] : null;
  const entityCount = s.mirror ? Object.keys(s.mirror.entities).length : 0;

  const left = (
    <Panel>
      <div style={{ fontSize: 18, fontWeight: 600 }}>{t('app.title')}</div>
      <div style={{ color: 'var(--aether-text-faint)', fontSize: 12 }}>{t('app.subtitle')}</div>

      <SectionTitle>{t('panel.projects')}</SectionTitle>
      {s.projects.map((p) => (
        <div
          key={p.id} onClick={() => void s.selectProject(p.id)}
          style={{ padding: '6px 8px', borderRadius: 6, cursor: 'pointer', background: p.id === s.projectId ? 'var(--aether-bg-active)' : 'transparent', display: 'flex', gap: 6, alignItems: 'center' }}
        >
          <Icon name="folder" size={14} /> {p.name}
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <TextInput value={projectName} onChange={setProjectName} placeholder={t('placeholder.projectName')} onEnter={() => { if (projectName) void s.createProject(projectName); }} />
        <Button onClick={() => { if (projectName) void s.createProject(projectName); }}>{t('action.new')}</Button>
      </div>

      {s.projectId && (
        <>
          <SectionTitle>{t('panel.scenes')}</SectionTitle>
          {s.scenes.map((sc) => (
            <div
              key={sc.id} onClick={() => void s.openScene(sc.id)}
              style={{ padding: '6px 8px', borderRadius: 6, cursor: 'pointer', background: sc.id === s.sceneId ? 'var(--aether-bg-active)' : 'transparent', display: 'flex', gap: 6, alignItems: 'center' }}
            >
              <Icon name="layers" size={14} /> {sc.name}
            </div>
          ))}
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <TextInput value={sceneName} onChange={setSceneName} placeholder={t('placeholder.sceneName')} onEnter={() => { if (sceneName) void s.createScene(sceneName); }} />
            <Button onClick={() => { if (sceneName) void s.createScene(sceneName); }}>{t('action.new')}</Button>
          </div>
        </>
      )}

      {s.sceneId && (
        <>
          <SectionTitle>{t('panel.hierarchy')} ({entityCount})</SectionTitle>
          <TreeView nodes={tree} selectedId={s.selectedEntityId} onSelect={(id) => s.selectEntity(id)} />
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <TextInput value={entityName} onChange={setEntityName} placeholder={t('placeholder.entityName')} onEnter={() => { if (entityName) void s.submit('entity.create', { name: entityName }); }} />
            <Button onClick={() => { if (entityName) void s.submit('entity.create', { name: entityName }); }}>
              <Icon name="plus" size={14} /> {t('action.addEntity')}
            </Button>
          </div>
        </>
      )}
    </Panel>
  );

  const right = (
    <Panel>
      {s.writeBlocked && (
        <div style={{ background: 'var(--aether-danger-bg)', border: '1px solid var(--aether-danger)', borderRadius: 6, padding: '8px 12px', marginBottom: 12, display: 'flex', gap: 8, alignItems: 'center' }}>
          <Icon name="warning" size={15} /> {t('status.writeBlocked')}：{s.writeBlockedReason}
        </div>
      )}
      {s.sceneId ? (
        <>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <Badge>{t('status.revision')} {s.revision}</Badge>
            <Button onClick={() => void s.undo()}><Icon name="undo" size={14} /> {t('action.undo')}</Button>
            <Button onClick={() => void s.redo()}><Icon name="redo" size={14} /> {t('action.redo')}</Button>
            <Button variant="primary" onClick={() => void s.closeScene()}><Icon name="save" size={14} /> {t('action.saveClose')}</Button>
          </div>
          {selected ? (
            <div style={{ marginTop: 16 }}>
              <Tabs
                tabs={[{ id: 'components', label: t('panel.inspector') }, { id: 'json', label: 'JSON' }]}
                active={inspectorTab} onChange={setInspectorTab}
              />
              <div style={{ display: 'flex', gap: 8, maxWidth: 520, marginTop: 12 }}>
                <TextInput value={rename} onChange={setRename} placeholder={selected.name} onEnter={() => { if (rename) void s.submit('entity.rename', { entityId: selected.id, name: rename }); }} />
                <Button onClick={() => { if (rename) void s.submit('entity.rename', { entityId: selected.id, name: rename }); }}>{t('action.rename')}</Button>
                <Button variant="danger" onClick={() => void s.submit('entity.delete', { entityId: selected.id })}>
                  <Icon name="trash" size={14} /> {t('action.delete')}
                </Button>
              </div>
              {inspectorTab === 'components' ? (
                <div style={{ marginTop: 12 }}>
                  {Object.entries(selected.components).map(([type, data]) => (
                    <div key={type} style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10, marginBottom: 8 }}>
                      <div style={{ fontWeight: 600, marginBottom: 6 }}>{type}</div>
                      {Object.entries(data).map(([field, value]) => (
                        <div key={field} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '2px 0' }}>
                          <span style={{ color: 'var(--aether-text-muted)' }}>{field}</span>
                          <span style={{ fontFamily: 'ui-monospace, monospace' }}>{JSON.stringify(value)}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              ) : (
                <pre style={{ background: 'var(--aether-input-bg)', border: '1px solid var(--aether-border)', borderRadius: 6, padding: 12, overflowX: 'auto', marginTop: 12 }}>
                  {JSON.stringify(selected, null, 2)}
                </pre>
              )}
            </div>
          ) : (
            <div style={{ color: 'var(--aether-text-muted)', marginTop: 16 }}>{t('status.selectEntity')}</div>
          )}
        </>
      ) : (
        <div style={{ color: 'var(--aether-text-muted)' }}>{s.ready ? t('status.pickProject') : t('status.connecting')}</div>
      )}
    </Panel>
  );

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px', borderBottom: '1px solid var(--aether-border)', background: 'var(--aether-bg-elevated)' }}>
        <strong style={{ fontSize: 14 }}>{t('app.title')}</strong>
        <span style={{ flex: 1 }} />
        <IconButton icon="search" title={t('placeholder.searchCommands')} onClick={() => setPaletteOpen(true)} />
        <DropdownMenu
          trigger={<IconButton icon="settings" title="Settings" />}
          items={[
            { id: 'theme', label: theme === 'dark' ? t('theme.light') : t('theme.dark'), icon: theme === 'dark' ? 'sun' : 'moon', onClick: toggle },
            { id: 'locale', label: locale === 'zh' ? 'English' : '中文', icon: 'globe', onClick: () => setLocale(locale === 'zh' ? 'en' : 'zh') },
          ]}
        />
      </div>
      <SplitPane id="main" left={left} right={right} defaultSize={300} />
      <StatusBar
        left={<span>{s.sceneId ? `${t('status.revision')} ${s.revision} · ${entityCount} entities` : '—'}</span>}
        right={<span>{s.lastResult}</span>}
      />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </>
  );
}
