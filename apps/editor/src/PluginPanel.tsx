// M27 Plugin manager panel: installed plugins, manifest/permissions view
// with risk badges, grant/revoke controls, lifecycle actions, declarative
// plugin panels, command invocation, and the hash-chained audit log.
// All authority decisions happen in the Core Host gate; this panel only
// forwards authenticated management requests.
import { useEffect, useRef, useState } from 'react';
import {
  Badge, Button, SectionTitle, TextInput, useToast, t as tr, useI18n, StatusBadge,
} from '@aether/editor-ui';
import {
  apiClient, type PluginAuditEntry, type PluginBundle, type PluginManifestInfo,
  type PluginPermissionInfo, type PluginSample, type PluginStatusInfo,
} from './api.js';
import { useEditor } from './store.js';

const STATE_TONE: Record<string, 'ok' | 'error' | 'warning' | 'info'> = {
  active: 'ok', loaded: 'info', installed: 'info', inactive: 'warning',
  loading: 'info', error: 'error', blocked: 'error',
};
const RISK_TONE: Record<string, 'success' | 'warning' | 'danger'> = {
  low: 'success', medium: 'warning', high: 'danger',
};

export function PluginPanel() {
  useI18n(); // M35: re-render on locale change
  const sceneId = useEditor((s) => s.sceneId);
  const toast = useToast();
  const [plugins, setPlugins] = useState<PluginStatusInfo[]>([]);
  const [catalog, setCatalog] = useState<PluginPermissionInfo[]>([]);
  const [samples, setSamples] = useState<PluginSample[]>([]);
  const [manifests, setManifests] = useState<Record<string, PluginManifestInfo>>({});
  const [audit, setAudit] = useState<PluginAuditEntry[]>([]);
  const [chainOk, setChainOk] = useState<boolean | null>(null);
  const [hostError, setHostError] = useState<string | null>(null);
  const [sdkVersion, setSdkVersion] = useState('');
  const [busy, setBusy] = useState(false);
  const [argsText, setArgsText] = useState<Record<string, string>>({});
  const [lastResult, setLastResult] = useState<Record<string, string>>({});
  const fileRef = useRef<HTMLInputElement>(null);

  const catalogById = new Map(catalog.map((c) => [c.id, c]));

  const refresh = async (): Promise<void> => {
    if (!sceneId) return;
    try {
      const [list, auditRes] = await Promise.all([
        apiClient.pluginsList(sceneId),
        apiClient.pluginsAudit(sceneId, 60),
      ]);
      setPlugins(list.plugins);
      setCatalog(list.permissionCatalog);
      setSdkVersion(list.sdkVersion);
      setHostError(list.error);
      setAudit(auditRes.entries);
      setChainOk(auditRes.chain.ok);
      const loaded: Record<string, PluginManifestInfo> = {};
      for (const p of list.plugins) {
        try {
          const s = await apiClient.pluginsStatus(sceneId, p.id);
          if (s.manifest) loaded[p.id] = s.manifest;
        } catch { /* manifest optional in list view */ }
      }
      setManifests(loaded);
    } catch { /* retry next poll */ }
  };

  useEffect(() => {
    if (!sceneId) return;
    void refresh();
    void apiClient.pluginsSamples(sceneId).then((r) => setSamples(r.samples)).catch(() => undefined);
    const iv = setInterval(() => { void refresh(); }, 3000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId]);

  const act = async (fn: () => Promise<{ ok: boolean; errorCode?: string; error?: string }>, okMsg: string): Promise<void> => {
    setBusy(true);
    try {
      const r = await fn();
      if (!r.ok) toast.push(tr('ed.pluginpanel.actionFailed', { a0: r.errorCode ?? '', a1: r.error ?? '' }));
      else toast.push(okMsg);
    } catch (e) {
      toast.push(tr('ed.pluginpanel.actionFailed', { a0: '', a1: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  const installSample = (sample: PluginSample): Promise<void> => {
    if (!sceneId) return Promise.resolve();
    const bundle: PluginBundle = { manifest: sample.manifest, files: sample.files };
    const installed = plugins.some((p) => p.id === sample.manifest.id);
    return act(
      () => (installed ? apiClient.pluginsUpgrade(sceneId, bundle) : apiClient.pluginsInstall(sceneId, bundle)),
      tr('ed.pluginpanel.installed', { a0: sample.manifest.name }),
    );
  };

  const installFromFile = async (file: File): Promise<void> => {
    if (!sceneId) return;
    try {
      const bundle = JSON.parse(await file.text()) as PluginBundle;
      await act(() => apiClient.pluginsInstall(sceneId, bundle), tr('ed.pluginpanel.installed', { a0: file.name }));
    } catch (e) {
      toast.push(tr('ed.pluginpanel.actionFailed', { a0: 'PARSE', a1: e instanceof Error ? e.message : String(e) }));
    }
  };

  const invoke = async (pluginId: string, command: string): Promise<void> => {
    if (!sceneId) return;
    let args: Record<string, unknown> = {};
    const raw = argsText[`${pluginId}:${command}`];
    if (raw?.trim()) {
      try { args = JSON.parse(raw) as Record<string, unknown>; } catch {
        toast.push(tr('ed.pluginpanel.argsInvalid'));
        return;
      }
    }
    setBusy(true);
    try {
      const r = await apiClient.pluginsInvoke(sceneId, pluginId, command, args);
      setLastResult((m) => ({
        ...m,
        [`${pluginId}:${command}`]: r.ok ? JSON.stringify(r.result).slice(0, 300) : `${r.errorCode ?? ''} ${r.error ?? ''}`,
      }));
      if (!r.ok) toast.push(tr('ed.pluginpanel.actionFailed', { a0: r.errorCode ?? '', a1: r.error ?? '' }));
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  useEffect(() => {
    (window as unknown as { __aetherPlugins?: unknown }).__aetherPlugins = {
      plugins: plugins.map((p) => ({ id: p.id, version: p.version, state: p.state, granted: p.grantedPermissions })),
      samples: samples.map((s) => s.manifest.id),
      installSample: (dir: string) => {
        const s = samples.find((x) => x.dir === dir || x.manifest.id === dir);
        return s ? installSample(s) : Promise.reject(new Error(`sample ${dir} not found`));
      },
      grant: (id: string, perm: string) => (sceneId ? act(() => apiClient.pluginsGrant(sceneId, id, perm), 'granted') : Promise.resolve()),
      revoke: (id: string, perm: string) => (sceneId ? act(() => apiClient.pluginsRevoke(sceneId, id, perm), 'revoked') : Promise.resolve()),
      activate: (id: string) => (sceneId ? act(() => apiClient.pluginsActivate(sceneId, id), 'activated') : Promise.resolve()),
      deactivate: (id: string) => (sceneId ? act(() => apiClient.pluginsDeactivate(sceneId, id), 'deactivated') : Promise.resolve()),
      uninstall: (id: string) => (sceneId ? act(() => apiClient.pluginsUninstall(sceneId, id), 'uninstalled') : Promise.resolve()),
      invoke: (id: string, cmd: string, args?: Record<string, unknown>) => {
        if (!sceneId) return Promise.resolve();
        setArgsText((m) => ({ ...m, [`${id}:${cmd}`]: JSON.stringify(args ?? {}) }));
        return apiClient.pluginsInvoke(sceneId, id, cmd, args ?? {}).then(async (r) => {
          setLastResult((m) => ({ ...m, [`${id}:${cmd}`]: r.ok ? JSON.stringify(r.result).slice(0, 300) : `${r.errorCode ?? ''} ${r.error ?? ''}` }));
          await refresh();
          return r;
        });
      },
      refresh: () => refresh(),
      auditCount: audit.length,
      chainOk,
    };
  }, [plugins, samples, audit, chainOk, sceneId, argsText]);

  if (!sceneId) return <div style={{ fontSize: 12 }}>{tr('ed.pluginpanel.noScene')}</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto', height: '100%', paddingRight: 4 }}>
      <SectionTitle>{tr('panel.plugins')}</SectionTitle>
      <div style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>
        {tr('ed.pluginpanel.intro', { a0: sdkVersion || '1.0.0' })}
      </div>
      {hostError && (
        <div style={{ fontSize: 12, color: 'var(--aether-danger)' }}>{tr('ed.pluginpanel.hostError', { a0: hostError })}</div>
      )}

      <SectionTitle>{tr('ed.pluginpanel.samples')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {samples.map((s) => (
          <Button key={s.dir} disabled={busy} onClick={() => { void installSample(s); }}>
            {tr('ed.pluginpanel.installSample', { a0: `${s.manifest.name} v${s.manifest.version}` })}
          </Button>
        ))}
        <Button variant="ghost" disabled={busy} onClick={() => fileRef.current?.click()}>
          {tr('ed.pluginpanel.installFile')}
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void installFromFile(f);
            e.target.value = '';
          }}
        />
      </div>

      <SectionTitle>{tr('ed.pluginpanel.installedList')}</SectionTitle>
      {plugins.length === 0 && (
        <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{tr('ed.pluginpanel.noneInstalled')}</div>
      )}
      {plugins.map((p) => {
        const manifest = manifests[p.id];
        const reasonOf = (perm: string): string | undefined => manifest?.permissions.find((x) => x.id === perm)?.reason;
        return (
          <div key={p.id} style={{ fontSize: 12, border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }} data-testid={`plugin-${p.id}`}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <strong>{p.name}</strong>
              <StatusBadge status={STATE_TONE[p.state] ?? 'info'}>{tr(`ed.pluginpanel.state.${p.state}`)}</StatusBadge>
              <Badge>v{p.version}</Badge>
              <Badge>{p.license}</Badge>
              <Badge>{p.id}</Badge>
              {p.compatibility.status !== 'compatible' && (
                <Badge tone={p.compatibility.status === 'incompatible' ? 'danger' : 'warning'}>
                  {tr(`ed.pluginpanel.compat.${p.compatibility.status}`)}
                </Badge>
              )}
              {p.crashCount > 0 && <Badge tone="warning">{tr('ed.pluginpanel.crashes', { a0: p.crashCount })}</Badge>}
            </div>
            {p.compatibility.reasons.length > 0 && (
              <div style={{ color: 'var(--aether-text-muted)', marginTop: 2 }}>{p.compatibility.reasons.join('；')}</div>
            )}
            {p.blockedReason && <div style={{ color: 'var(--aether-danger)', marginTop: 2 }}>{p.blockedReason}</div>}
            {p.error && <div style={{ color: 'var(--aether-danger)', marginTop: 2 }}>{p.error.code}: {p.error.message}</div>}
            {Object.keys(p.dependencies).length > 0 && (
              <div style={{ color: 'var(--aether-text-muted)', marginTop: 2 }}>
                {tr('ed.pluginpanel.dependencies')}: {Object.entries(p.dependencies).map(([d, r]) => `${d}@${r}`).join(', ')}
              </div>
            )}
            {p.scriptNodeTypes.length > 0 && (
              <div style={{ marginTop: 2 }}>{tr('ed.pluginpanel.scriptNodes')}: {p.scriptNodeTypes.join(', ')}</div>
            )}

            <div style={{ marginTop: 6 }}>
              <strong>{tr('ed.pluginpanel.permissions')}</strong>
              {p.declaredPermissions.map((perm) => {
                const info = catalogById.get(perm);
                const granted = p.grantedPermissions.includes(perm);
                return (
                  <div key={perm} style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 3, flexWrap: 'wrap' }}>
                    <Badge tone={RISK_TONE[info?.risk ?? 'medium'] ?? 'warning'}>{info ? tr(`ed.pluginpanel.risk.${info.risk}`) : perm}</Badge>
                    <span>{info?.title ?? perm}</span>
                    <span style={{ color: 'var(--aether-text-muted)' }}>{perm}</span>
                    {reasonOf(perm) && <span style={{ color: 'var(--aether-text-muted)' }}>— {reasonOf(perm)}</span>}
                    <span style={{ marginLeft: 'auto' }}>
                      {granted ? (
                        <Button variant="ghost" disabled={busy} onClick={() => { void act(() => apiClient.pluginsRevoke(sceneId, p.id, perm), tr('ed.pluginpanel.revoked', { a0: perm })); }}>
                          {tr('ed.pluginpanel.revoke')}
                        </Button>
                      ) : (
                        <Button disabled={busy} onClick={() => { void act(() => apiClient.pluginsGrant(sceneId, p.id, perm), tr('ed.pluginpanel.granted', { a0: perm })); }}>
                          {tr('ed.pluginpanel.grant')}
                        </Button>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
              {p.state !== 'active' ? (
                <Button disabled={busy} onClick={() => { void act(() => apiClient.pluginsActivate(sceneId, p.id), tr('ed.pluginpanel.activated')); }}>
                  {tr('ed.pluginpanel.activate')}
                </Button>
              ) : (
                <Button variant="ghost" disabled={busy} onClick={() => { void act(() => apiClient.pluginsDeactivate(sceneId, p.id), tr('ed.pluginpanel.deactivated')); }}>
                  {tr('ed.pluginpanel.deactivate')}
                </Button>
              )}
              <Button variant="ghost" disabled={busy} onClick={() => { void act(() => apiClient.pluginsUnload(sceneId, p.id), tr('ed.pluginpanel.unloaded')); }}>
                {tr('ed.pluginpanel.unload')}
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => { void act(() => apiClient.pluginsRollback(sceneId, p.id), tr('ed.pluginpanel.rolledBack')); }}>
                {tr('ed.pluginpanel.rollback')}
              </Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(tr('ed.pluginpanel.uninstallConfirm', { a0: p.name }))) {
                    void act(() => apiClient.pluginsUninstall(sceneId, p.id), tr('ed.pluginpanel.uninstalled'));
                  }
                }}
              >
                {tr('ed.pluginpanel.uninstall')}
              </Button>
            </div>

            {p.commands.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <strong>{tr('ed.pluginpanel.commands')}</strong>
                {p.commands.map((c) => (
                  <div key={c.name} style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 3, flexWrap: 'wrap' }}>
                    <span>{c.title}</span>
                    <span style={{ color: 'var(--aether-text-muted)' }}>{c.name}</span>
                    <span style={{ width: 180 }}>
                      <TextInput
                        value={argsText[`${p.id}:${c.name}`] ?? ''}
                        onChange={(v) => setArgsText((m) => ({ ...m, [`${p.id}:${c.name}`]: v }))}
                        placeholder='{"count":8}'
                      />
                    </span>
                    <Button disabled={busy || p.state !== 'active'} onClick={() => { void invoke(p.id, c.name); }}>
                      {tr('ed.pluginpanel.run')}
                    </Button>
                    {lastResult[`${p.id}:${c.name}`] && (
                      <span style={{ color: 'var(--aether-text-muted)' }}>{lastResult[`${p.id}:${c.name}`]}</span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {(manifest?.panels ?? []).map((panel) => (
              <div key={panel.id} style={{ marginTop: 8, border: '1px dashed var(--aether-border)', borderRadius: 6, padding: 6 }}>
                <strong>{panel.title}</strong>
                {panel.blocks.map((b, i) => (b.kind === 'text' ? (
                  <div key={i} style={{ color: 'var(--aether-text-muted)', marginTop: 2 }}>{b.text}</div>
                ) : (
                  <div key={i} style={{ marginTop: 4 }}>
                    <Button disabled={busy || p.state !== 'active'} onClick={() => { void invoke(p.id, b.command); }}>{b.label}</Button>
                  </div>
                )))}
              </div>
            ))}
          </div>
        );
      })}

      <SectionTitle>{tr('ed.pluginpanel.auditLog')}</SectionTitle>
      <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>
        {chainOk === null ? '' : chainOk ? tr('ed.pluginpanel.chainOk') : tr('ed.pluginpanel.chainBroken')}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 260, overflowY: 'auto' }}>
        {[...audit].reverse().map((e) => (
          <div key={e.seq} style={{ fontSize: 11, color: 'var(--aether-text-muted)' }}>
            #{e.seq} {e.ts.slice(11, 19)} {e.pluginId} {e.event} {JSON.stringify(e.detail).slice(0, 140)}
          </div>
        ))}
      </div>
    </div>
  );
}
