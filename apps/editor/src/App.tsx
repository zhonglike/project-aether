import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button, CommandPalette, DropdownMenu, Icon, IconButton, Panel, SectionTitle, SplitPane, StatusBar, StatusBadge, Tabs, TextInput, TreeView, useI18n, useTheme, useToast, registerCommand, useShortcuts, Badge, type TreeNode, t,
} from '@aether/editor-ui';
import { useEditor } from './store.js';
import { apiClient, type AssetInfo } from './api.js';
import { Viewport } from './Viewport.js';
import { MaterialPanel } from './MaterialPanel.js';
import { TerrainPanel } from './TerrainPanel.js';
import { WorldPanel } from './WorldPanel.js';
import { HierarchyPanel } from './HierarchyPanel.js';
import { InspectorPanel } from './InspectorPanel.js';
import { PrefabPanel } from './PrefabPanel.js';
import { ModePanel } from './ModePanel.js';
import { ConfigPanel } from './ConfigPanel.js';
import { ScriptPanel } from './ScriptPanel.js';
import { PreviewPanel } from './PreviewPanel.js';
import { DiagnosticsPanel } from './DiagnosticsPanel.js';
import { AssetLibraryPanel } from './AssetLibraryPanel.js';
import { GenerationPanel } from './GenerationPanel.js';
import { ModelingPanel } from './ModelingPanel.js';
import { ExternalToolsPanel } from './ExternalToolsPanel.js';
import { PluginPanel } from './PluginPanel.js';
import { VnPanel } from './VnPanel.js';
import { WorldBuilderPanel } from './WorldBuilderPanel.js';
import { PerfPanel } from './PerfPanel.js';
import { ExportPanel } from './ExportPanel.js';
import { MultiplayerPanel } from './MultiplayerPanel.js';
import { HistoryPanel } from './HistoryPanel.js';
import { VersionPanel } from './VersionPanel.js';
import { BackupPanel } from './BackupPanel.js';
import { AnimationPanel } from './AnimationPanel.js';
import { TwoDPanel } from './TwoDPanel.js';
import { RpgPanel } from './RpgPanel.js';
import { CardsPanel } from './CardsPanel.js';
import { RacingPanel } from './RacingPanel.js';
import { RtsPanel } from './RtsPanel.js';
import { VoxelPanel } from './VoxelPanel.js';
import { RhythmPanel } from './RhythmPanel.js';
import { AnticheatPanel } from './AnticheatPanel.js';
import { ShortcutsPanel } from './ShortcutsPanel.js';
import { LocalizationPanel } from './LocalizationPanel.js';
import { UpdateBanner } from './UpdateBanner.js';
import { previewBus } from './previewBus.js';
import type { EntityData } from '@aether/engine-core';

function AssetCard({ asset, sceneId, onPlace }: { asset: AssetInfo; sceneId: string; onPlace: () => void }) {
  useI18n(); // M35: re-render on locale change
  const [thumb, setThumb] = useState<string>('');
  useEffect(() => {
    let alive = true;
    apiClient.assetThumbnail(sceneId, asset.assetId)
      .then((t) => { if (alive) setThumb(`data:${t.mime};base64,${t.base64}`); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [sceneId, asset.assetId]);
  const meta = asset.metadata;
  const summary = asset.kind === 'model'
    ? `${String(meta['vertices'] ?? '?')} verts · ${String(meta['triangles'] ?? meta['faces'] ?? '?')} tris`
    : asset.kind === 'image'
      ? `${String(meta['width'] ?? '?')}×${String(meta['height'] ?? '?')}`
      : `${String(meta['durationSec'] ?? '?')}s`;
  return (
    <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 8, display: 'flex', gap: 10 }}>
      {thumb
        ? <img src={thumb} alt="" style={{ width: 72, height: 48, objectFit: 'cover', borderRadius: 6, background: '#141414' }} />
        : <div style={{ width: 72, height: 48, borderRadius: 6, background: 'var(--aether-bg-active)' }} />}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <span style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{asset.name}</span>
          <Badge>{asset.format}</Badge>
          {asset.duplicate && <StatusBadge status="warning">{t('ed.app.6e708b')}</StatusBadge>}
        </div>
        <div style={{ fontSize: 12, color: 'var(--aether-text-muted)', marginTop: 2 }}>{summary} · {(asset.byteLength / 1024).toFixed(1)} KB</div>
        {asset.missingDependencies.length > 0 && (
          <div style={{ fontSize: 12, marginTop: 2, display: 'flex', gap: 6, alignItems: 'center' }}>
            <StatusBadge status="warning">{t('ed.app.1db2d6')}</StatusBadge>
            <span>{asset.missingDependencies.join(', ')}</span>
          </div>
        )}
        {asset.kind === 'model' && (
          <div style={{ marginTop: 6 }}>
            <Button onClick={onPlace}>{t('ed.app.26a87f')}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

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
  const uploadRef = useRef<HTMLInputElement>(null);
  const [inspectorTab, setInspectorTab] = useState('components');

  useEffect(() => {
    void (async () => {
      await s.init();
      // Deep link: ?project=<id>&scene=<id> opens directly (dev + sharing).
      const params = new URLSearchParams(window.location.search);
      const pid = params.get('project');
      const sid = params.get('scene');
      if (pid) {
        await useEditor.getState().selectProject(pid);
        if (sid) await useEditor.getState().openScene(sid);
      }
      const sel = params.get('select');
      if (sel) useEditor.getState().setSelection(sel.split(',').filter(Boolean));
      const tab = params.get('tab');
      if (tab) setInspectorTab(tab);
      if (params.get('mode') === 'player') useEditor.getState().setMode('player');
    })();
    const timer = setInterval(() => void s.syncMirror(), 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => previewBus.onOpenScriptTab(() => setInspectorTab('script')), []);

  useEffect(() => {
    if (s.lastResult) toast.push(s.lastResult, s.lastResultRejected ? 'danger' : 'info');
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
        run: () => void useEditor.getState().deleteSelected(),
      }),
      registerCommand({
        id: 'entity.duplicate', title: t('ed.app.349bfc'), shortcut: 'ctrl+d',
        run: () => void useEditor.getState().duplicateSelected(),
      }),
      registerCommand({
        id: 'entity.group', title: t('ed.app.d2ea06'), shortcut: 'ctrl+g',
        run: () => void useEditor.getState().groupSelected(),
      }),
      registerCommand({ id: 'theme.toggle', title: theme === 'dark' ? t('theme.light') : t('theme.dark'), run: toggle }),
    ];
    return () => disposers.forEach((d) => d());
  }, [t, theme, toggle]);

  const tree = useMemo(() => (s.mirror ? buildTree(s.mirror.entities) : []), [s.mirror]);
  const selected = s.selectedEntityId && s.mirror ? s.mirror.entities[s.selectedEntityId] : null;
  const entityCount = s.mirror ? Object.keys(s.mirror.entities).length : 0;

  const left = (
    <Panel ariaLabel={t('panel.projects')}>
      <div style={{ fontSize: 18, fontWeight: 600 }}>{t('app.title')}</div>
      <div style={{ color: 'var(--aether-text-faint)', fontSize: 12 }}>{t('app.subtitle')}</div>

      <SectionTitle>{t('panel.projects')}</SectionTitle>
      {s.projects.map((p) => (
        <button
          key={p.id} type="button" onClick={() => void s.selectProject(p.id)} aria-current={p.id === s.projectId ? 'true' : undefined}
          style={{ padding: '6px 8px', borderRadius: 6, cursor: 'pointer', background: p.id === s.projectId ? 'var(--aether-bg-active)' : 'transparent', display: 'flex', gap: 6, alignItems: 'center', border: 'none', color: 'inherit', width: '100%', textAlign: 'left', fontSize: 13 }}
        >
          <Icon name="folder" size={14} /> {p.name}
        </button>
      ))}
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <TextInput value={projectName} onChange={setProjectName} placeholder={t('placeholder.projectName')} onEnter={() => { if (projectName) void s.createProject(projectName); }} />
        <Button onClick={() => { if (projectName) void s.createProject(projectName); }}>{t('action.new')}</Button>
      </div>

      {s.projectId && (
        <>
          <SectionTitle>{t('panel.scenes')}</SectionTitle>
          {s.scenes.map((sc) => (
            <button
              key={sc.id} type="button" onClick={() => void s.openScene(sc.id)} aria-current={sc.id === s.sceneId ? 'true' : undefined}
              style={{ padding: '6px 8px', borderRadius: 6, cursor: 'pointer', background: sc.id === s.sceneId ? 'var(--aether-bg-active)' : 'transparent', display: 'flex', gap: 6, alignItems: 'center', border: 'none', color: 'inherit', width: '100%', textAlign: 'left', fontSize: 13 }}
            >
              <Icon name="layers" size={14} /> {sc.name}
            </button>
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
          <HierarchyPanel />
          {s.mode === 'developer' && (
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <TextInput value={entityName} onChange={setEntityName} placeholder={t('placeholder.entityName')} onEnter={() => { if (entityName) void s.submit('entity.create', { name: entityName }); }} />
            <Button onClick={() => { if (entityName) void s.submit('entity.create', { name: entityName }); }}>
              <Icon name="plus" size={14} /> {t('action.addEntity')}
            </Button>
          </div>
          )}

          <SectionTitle>{t('panel.assets')} ({s.assets.length})</SectionTitle>
          {s.mode === 'developer' && (
          <>
          <Button onClick={() => uploadRef.current?.click()} style={{ width: '100%', justifyContent: 'center', borderStyle: 'dashed', padding: 10 }}>
            {t('ed.app.69833f')}
          </Button>
          <input
            ref={uploadRef}
            type="file" multiple style={{ display: 'none' }} aria-hidden="true" tabIndex={-1}
            onChange={(e) => {
              const files = e.target.files;
              if (files) for (const f of Array.from(files)) void s.importAssetFile(f);
              e.target.value = '';
            }}
          />
          </>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
            {s.assets.map((a) => (
              <AssetCard key={a.assetId} asset={a} sceneId={s.sceneId!} onPlace={() => void s.placeAsset(a)} />
            ))}
          </div>
        </>
      )}
    </Panel>
  );

  const right = (
    <Panel ariaLabel={t('panel.inspector')}>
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
                tabs={[{ id: 'components', label: t('panel.inspector') }, { id: 'prefab', label: 'Prefab' }, { id: 'mode', label: t('ed.app.6359b1') }, { id: 'material', label: t('ed.app.4e6cca') }, { id: 'terrain', label: t('ed.app.2f5646') }, { id: 'world', label: t('ed.app.cf1656') }, { id: 'diagnostics', label: t('ed.app.e0b478') }, { id: 'library', label: t('ed.app.597b70') }, { id: 'generation', label: t('ed.app.a901d9') }, { id: 'modeling', label: t('ed.app.5074be') }, { id: 'tools', label: t('ed.app.1a818f') }, { id: 'plugins', label: t('panel.plugins') }, { id: 'vn', label: t('panel.vn') }, { id: 'worldbuilder', label: t('ed.app.a27d62') }, { id: 'perf', label: t('ed.app.cb1df6') }, { id: 'export', label: t('ed.app.482fb5') }, { id: 'multiplayer', label: t('ed.app.1d5e43') }, { id: 'config', label: t('ed.app.ff396d') }, { id: 'script', label: t('ed.app.064fcd') }, { id: 'history', label: t('ed.app.be78b2') }, { id: 'versions', label: t('panel.versions') }, { id: 'backups', label: t('panel.backups') }, { id: 'animation', label: t('panel.animation') }, { id: 'twod', label: t('panel.twod') }, { id: 'rpg', label: t('panel.rpg') }, { id: 'cards', label: t('panel.cards') }, { id: 'racing', label: t('panel.racing') }, { id: 'rts', label: t('panel.rts') }, { id: 'voxel', label: t('panel.voxel') }, { id: 'rhythm', label: t('panel.rhythm') }, { id: 'anticheat', label: t('panel.anticheat') }, { id: 'shortcuts', label: t('ed.app.31e331') }, { id: 'localization', label: t('panel.localization') }, { id: 'preview', label: t('ed.app.f95aac') }, { id: 'json', label: 'JSON' }]}
                active={inspectorTab} onChange={setInspectorTab}
              />
              {s.mode === 'developer' && (<div style={{ display: 'flex', gap: 8, maxWidth: 520, marginTop: 12 }}>
                <TextInput value={rename} onChange={setRename} placeholder={selected.name} onEnter={() => { if (rename) void s.submit('entity.rename', { entityId: selected.id, name: rename }); }} />
                <Button onClick={() => { if (rename) void s.submit('entity.rename', { entityId: selected.id, name: rename }); }}>{t('action.rename')}</Button>
                <Button variant="danger" onClick={() => void s.submit('entity.delete', { entityId: selected.id })}>
                  <Icon name="trash" size={14} /> {t('action.delete')}
                </Button>
              </div>)}
              {inspectorTab === 'preview' ? (
                <div style={{ marginTop: 12, height: 520 }}><PreviewPanel /></div>
              ) : inspectorTab === 'library' ? (
                <div style={{ marginTop: 12, height: 620 }}><AssetLibraryPanel /></div>
              ) : inspectorTab === 'generation' ? (
                <div style={{ marginTop: 12, height: 620 }}><GenerationPanel /></div>
              ) : inspectorTab === 'modeling' ? (
                <div style={{ marginTop: 12, height: 620 }}><ModelingPanel /></div>
              ) : inspectorTab === 'tools' ? (
                <div style={{ marginTop: 12, height: 620 }}><ExternalToolsPanel /></div>
              ) : inspectorTab === 'plugins' ? (
                <div style={{ marginTop: 12, height: 620 }}><PluginPanel /></div>
              ) : inspectorTab === 'vn' ? (
                <div style={{ marginTop: 12, height: 620 }}><VnPanel /></div>
              ) : inspectorTab === 'worldbuilder' ? (
                <div style={{ marginTop: 12, height: 620 }}><WorldBuilderPanel /></div>
              ) : inspectorTab === 'perf' ? (
                <div style={{ marginTop: 12, height: 620 }}><PerfPanel /></div>
              ) : inspectorTab === 'multiplayer' ? (
                <div style={{ marginTop: 12, height: 620 }}><MultiplayerPanel /></div>
              ) : inspectorTab === 'diagnostics' ? (
                <DiagnosticsPanel />
              ) : inspectorTab === 'script' ? (
                <ScriptPanel />
              ) : inspectorTab === 'history' ? (
                <HistoryPanel />
              ) : inspectorTab === 'versions' ? (
                <VersionPanel />
              ) : inspectorTab === 'backups' ? (
                <BackupPanel />
              ) : inspectorTab === 'animation' ? (
                <AnimationPanel />
              ) : inspectorTab === 'twod' ? (
                <TwoDPanel />
              ) : inspectorTab === 'rpg' ? (
                <RpgPanel />
              ) : inspectorTab === 'cards' ? (
                <CardsPanel />
              ) : inspectorTab === 'racing' ? (
                <RacingPanel />
              ) : inspectorTab === 'rts' ? (
                <RtsPanel />
              ) : inspectorTab === 'voxel' ? (
                <VoxelPanel />
              ) : inspectorTab === 'rhythm' ? (
                <RhythmPanel />
              ) : inspectorTab === 'anticheat' ? (
                <AnticheatPanel />
              ) : inspectorTab === 'shortcuts' ? (
                <ShortcutsPanel />
              ) : inspectorTab === 'localization' ? (
                <LocalizationPanel />
              ) : inspectorTab === 'config' ? (
                <div style={{ marginTop: 12 }}><ConfigPanel /></div>
              ) : inspectorTab === 'mode' ? (
                <div style={{ marginTop: 12 }}><ModePanel /></div>
              ) : inspectorTab === 'prefab' ? (
                <div style={{ marginTop: 12 }}><PrefabPanel /></div>
              ) : inspectorTab === 'material' ? (
                <MaterialPanel />
              ) : inspectorTab === 'terrain' ? (
                <TerrainPanel />
              ) : inspectorTab === 'world' ? (
                <WorldPanel />
              ) : inspectorTab === 'components' ? (
                <div style={{ marginTop: 12 }}><InspectorPanel /></div>
              ) : (
                <pre style={{ background: 'var(--aether-input-bg)', border: '1px solid var(--aether-border)', borderRadius: 6, padding: 12, overflowX: 'auto', marginTop: 12 }}>
                  {JSON.stringify(selected, null, 2)}
                </pre>
              )}
            </div>
          ) : (
            <div style={{ marginTop: 16 }}>
              <Tabs
                tabs={[{ id: 'terrain', label: t('ed.app.2f5646') }, { id: 'world', label: t('ed.app.cf1656') }, { id: 'diagnostics', label: t('ed.app.e0b478') }, { id: 'library', label: t('ed.app.597b70') }, { id: 'generation', label: t('ed.app.a901d9') }, { id: 'modeling', label: t('ed.app.5074be') }, { id: 'tools', label: t('ed.app.1a818f') }, { id: 'plugins', label: t('panel.plugins') }, { id: 'vn', label: t('panel.vn') }, { id: 'worldbuilder', label: t('ed.app.a27d62') }, { id: 'perf', label: t('ed.app.cb1df6') }, { id: 'export', label: t('ed.app.482fb5') }, { id: 'multiplayer', label: t('ed.app.1d5e43') }, { id: 'material', label: t('ed.app.4e6cca') }, { id: 'script', label: t('ed.app.064fcd') }, { id: 'history', label: t('ed.app.be78b2') }, { id: 'versions', label: t('panel.versions') }, { id: 'backups', label: t('panel.backups') }, { id: 'twod', label: t('panel.twod') }, { id: 'rpg', label: t('panel.rpg') }, { id: 'cards', label: t('panel.cards') }, { id: 'racing', label: t('panel.racing') }, { id: 'rts', label: t('panel.rts') }, { id: 'voxel', label: t('panel.voxel') }, { id: 'rhythm', label: t('panel.rhythm') }, { id: 'anticheat', label: t('panel.anticheat') }, { id: 'shortcuts', label: t('ed.app.31e331') }, { id: 'localization', label: t('panel.localization') }, { id: 'preview', label: t('ed.app.f95aac') }]}
                active={inspectorTab === 'material' || inspectorTab === 'world' || inspectorTab === 'script' || inspectorTab === 'preview' || inspectorTab === 'diagnostics' || inspectorTab === 'generation' || inspectorTab === 'modeling' || inspectorTab === 'tools' || inspectorTab === 'plugins' || inspectorTab === 'vn' || inspectorTab === 'worldbuilder' || inspectorTab === 'perf' || inspectorTab === 'library' || inspectorTab === 'history' || inspectorTab === 'versions' || inspectorTab === 'backups' || inspectorTab === 'shortcuts' || inspectorTab === 'localization' || inspectorTab === 'multiplayer' || inspectorTab === 'export' || inspectorTab === 'racing' || inspectorTab === 'rts' || inspectorTab === 'voxel' || inspectorTab === 'rhythm' || inspectorTab === 'anticheat' || inspectorTab === 'cards' || inspectorTab === 'rpg' || inspectorTab === 'twod' || inspectorTab === 'animation' ? inspectorTab : 'terrain'} onChange={setInspectorTab}
              />
              {inspectorTab === 'preview' ? <div style={{ height: 520 }}><PreviewPanel /></div> : inspectorTab === 'library' ? <div style={{ height: 620 }}><AssetLibraryPanel /></div> : inspectorTab === 'generation' ? <div style={{ height: 620 }}><GenerationPanel /></div> : inspectorTab === 'modeling' ? <div style={{ height: 620 }}><ModelingPanel /></div> : inspectorTab === 'tools' ? <div style={{ height: 620 }}><ExternalToolsPanel /></div> : inspectorTab === 'plugins' ? <div style={{ height: 620 }}><PluginPanel /></div> : inspectorTab === 'vn' ? <div style={{ height: 620 }}><VnPanel /></div> : inspectorTab === 'worldbuilder' ? <div style={{ height: 620 }}><WorldBuilderPanel /></div> : inspectorTab === 'perf' ? <div style={{ height: 620 }}><PerfPanel /></div> : inspectorTab === 'export' ? <div style={{ height: 620 }}><ExportPanel /></div> : inspectorTab === 'multiplayer' ? <div style={{ height: 620 }}><MultiplayerPanel /></div> : inspectorTab === 'diagnostics' ? <DiagnosticsPanel /> : inspectorTab === 'script' ? <ScriptPanel /> : inspectorTab === 'history' ? <HistoryPanel /> : inspectorTab === 'versions' ? <VersionPanel /> : inspectorTab === 'backups' ? <BackupPanel /> : inspectorTab === 'animation' ? <AnimationPanel /> : inspectorTab === 'twod' ? <TwoDPanel /> : inspectorTab === 'rpg' ? <RpgPanel /> : inspectorTab === 'cards' ? <CardsPanel /> : inspectorTab === 'racing' ? <RacingPanel /> : inspectorTab === 'rts' ? <RtsPanel /> : inspectorTab === 'voxel' ? <VoxelPanel /> : inspectorTab === 'rhythm' ? <RhythmPanel /> : inspectorTab === 'anticheat' ? <AnticheatPanel /> : inspectorTab === 'shortcuts' ? <ShortcutsPanel /> : inspectorTab === 'localization' ? <LocalizationPanel /> : inspectorTab === 'material' ? <MaterialPanel /> : inspectorTab === 'world' ? <WorldPanel /> : <TerrainPanel />}
              <div style={{ color: 'var(--aether-text-muted)', marginTop: 12 }}>{t('status.selectEntity')}</div>
            </div>
          )}
        </>
      ) : (
        <div style={{ color: 'var(--aether-text-muted)' }}>{s.ready ? t('status.pickProject') : t('status.connecting')}</div>
      )}
    </Panel>
  );

  return (
    <>
      <UpdateBanner />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px', borderBottom: '1px solid var(--aether-border)', background: 'var(--aether-bg-elevated)' }}>
        <strong style={{ fontSize: 14 }}>{t('app.title')}</strong>
        <StatusBadge status={s.mode === 'player' ? 'warning' : 'info'}>{s.mode === 'player' ? t('ed.app.a5f7ad') : t('ed.app.16ab0c')}</StatusBadge>
        <span style={{ flex: 1 }} />
        <IconButton icon="search" title={t('placeholder.searchCommands')} onClick={() => setPaletteOpen(true)} />
        <DropdownMenu
          trigger={<IconButton icon="settings" title={t('action.settings')} />}
          items={[
            { id: 'theme', label: theme === 'dark' ? t('theme.light') : t('theme.dark'), icon: theme === 'dark' ? 'sun' : 'moon', onClick: toggle },
            { id: 'locale', label: locale === 'zh-CN' ? 'English' : t('ed.app.7be2d2'), icon: 'globe', onClick: () => setLocale(locale === 'zh-CN' ? 'en' : 'zh-CN') },
          ]}
        />
      </div>
      <SplitPane
        id="main" left={left} defaultSize={300}
        right={(
          <SplitPane
            id="right" direction="vertical" defaultSize={420}
            left={<Viewport />}
            right={right}
          />
        )}
      />
      <StatusBar
        left={<span>{s.sceneId ? `${t('status.revision')} ${s.revision} · ${entityCount} entities` : '—'}</span>}
        right={<span>{s.lastResult}</span>}
      />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </>
  );
}
