// M9 Prefab panel: define from selection, instantiate, inspect overrides,
// revert overrides, propagate updates, delete (detach).
import { useMemo, useState } from 'react';
import {
  Button, TextInput, t, useI18n,
} from '@aether/editor-ui';
import { useEditor } from './store.js';

interface PrefabDefView { name: string; version: number; rootLocalId: string; template: { localId: string; name: string }[] }

export function PrefabPanel() {
  useI18n(); // M35: re-render on locale change
  const mirror = useEditor((s) => s.mirror);
  const selectedIds = useEditor((s) => s.selectedIds);
  const mode = useEditor((s) => s.mode);
  const st = useEditor;
  const [name, setName] = useState('');
  const prefabs = useMemo(() => {
    const p = mirror?.settings['prefabs'];
    return (p && typeof p === 'object' ? p : {}) as Record<string, PrefabDefView>;
  }, [mirror]);
  const instances = useMemo(() => {
    if (!mirror) return [];
    return Object.values(mirror.entities).filter((e) => e.components['PrefabInstance']);
  }, [mirror]);
  if (!mirror) return null;
  const dev = mode === 'developer';
  const primary = selectedIds.length > 0 ? mirror.entities[selectedIds[selectedIds.length - 1]!] : null;
  const primaryInstance = primary?.components['PrefabInstance']
    ? primary
    : primary?.components['PrefabMember']
      ? mirror.entities[primary.components['PrefabMember']['instanceId'] as string]
      : null;
  return (
    <div>
      {dev && primary && (
        <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
          <TextInput value={name} onChange={setName} placeholder={t('ed.prefabpanel.710b98', { a0: primary.name })} />
          <Button onClick={() => void st.getState().definePrefab(primary.id, name.trim() || primary.name)}>{t('ed.prefabpanel.7666f8')}</Button>
        </div>
      )}
      {Object.entries(prefabs).length === 0 && (
        <div style={{ color: 'var(--aether-text-muted)', fontSize: 13 }}>{t('ed.prefabpanel.0a1bf5')}</div>
      )}
      {Object.entries(prefabs).map(([prefabId, def]) => (
        <div key={prefabId} style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10, marginBottom: 8 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <span style={{ fontWeight: 600, flex: 1 }}>{def.name} <span style={{ color: 'var(--aether-text-faint)', fontSize: 11 }}>v{def.version} · {def.template.length} {t('ed.prefabpanel.e840cd')}</span></span>
            {dev && <Button onClick={() => void st.getState().instantiatePrefab(prefabId)}>{t('ed.prefabpanel.d4c2ab')}</Button>}
            {dev && primary && <Button onClick={() => void st.getState().updatePrefab(prefabId, primary.id)}>{t('ed.prefabpanel.53316a')}</Button>}
            {dev && <Button variant="danger" onClick={() => void st.getState().deletePrefab(prefabId)}>{t('ed.prefabpanel.3755f5')}</Button>}
          </div>
          <div style={{ fontSize: 12, color: 'var(--aether-text-muted)', marginTop: 4 }}>
            {t('ed.prefabpanel.c16164')}{instances.filter((i) => i.components['PrefabInstance']!['prefabId'] === prefabId).map((i) => i.name).join('、') || t('ed.prefabpanel.720777')}
          </div>
        </div>
      ))}
      {primaryInstance && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>{t('ed.prefabpanel.ad6122')}{primaryInstance.name}</div>
          {(() => {
            const overrides = (primaryInstance.components['PrefabInstance']!['overrides'] ?? {}) as Record<string, Record<string, Record<string, unknown>>>;
            const entries = Object.entries(overrides).flatMap(([localId, comps]) =>
              Object.entries(comps).flatMap(([type, fields]) =>
                Object.entries(fields).map(([field, value]) => ({ localId, type, field, value }))));
            if (entries.length === 0) return <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('ed.prefabpanel.fb5705')}</div>;
            return entries.map(({ localId, type, field, value }) => (
              <div key={`${localId}-${type}-${field}`} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, padding: '2px 0' }}>
                <span style={{ flex: 1, fontFamily: 'ui-monospace, monospace' }}>{localId}.{type}.{field} = {JSON.stringify(value)}</span>
                {dev && <Button onClick={() => void st.getState().revertPrefabOverride(primaryInstance.id, localId, type, field)}>{t('ed.prefabpanel.457d44')}</Button>}
              </div>
            ));
          })()}
        </div>
      )}
    </div>
  );
}
