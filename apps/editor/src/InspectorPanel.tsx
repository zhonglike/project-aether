// M9 Inspector: schema-driven component field editing.
// Commit = component.set through the command pipeline (single entity) or one
// transaction (multi-select). Invalid values are rejected locally with a
// message and never submitted; the core registry re-validates server-side.
import { useMemo, useState } from 'react';
import {
  Button, Icon, t, useI18n,
} from '@aether/editor-ui';
import { builtinRegistry, type FieldSchema } from '@aether/engine-core';
import { useEditor } from './store.js';

const registry = builtinRegistry();

function FieldEditor({ entityIds, componentType, field, schema, value, mixed }: {
  entityIds: string[]; componentType: string; field: string; schema: FieldSchema; value: unknown; mixed: boolean;
}) {
  useI18n(); // M35: re-render on locale change
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const st = useEditor;
  const commit = async (v: unknown) => {
    const r = await st.getState().setComponentField(entityIds, componentType, field, v);
    if (r.status !== 'committed') setError(r.message ?? r.code ?? 'rejected');
    else setError('');
    setDraft(null);
  };
  const shown = draft ?? (mixed ? '' : schema.type === 'vec3'
    ? '' : schema.type === 'any' ? JSON.stringify(value) : String(value ?? ''));
  const inputStyle: React.CSSProperties = {
    background: 'var(--aether-input-bg)', color: 'var(--aether-text)',
    border: '1px solid var(--aether-border)', borderRadius: 5, padding: '3px 6px', fontSize: 12, width: '100%',
  };
  let editor: React.ReactNode;
  if (schema.type === 'boolean') {
    editor = (
      <input type="checkbox" checked={Boolean(value)} disabled={mixed}
        onChange={(e) => void commit(e.target.checked)} />
    );
  } else if (schema.type === 'vec3') {
    const v = (value ?? { x: 0, y: 0, z: 0 }) as { x: number; y: number; z: number };
    editor = (
      <div style={{ display: 'flex', gap: 4 }}>
        {(['x', 'y', 'z'] as const).map((axis) => (
          <input key={`${axis}-${mixed ? 'm' : v[axis]}`} type="number" step="0.1" style={inputStyle} placeholder={mixed ? '—' : axis}
            defaultValue={mixed ? '' : v[axis]}
            onBlur={(e) => {
              const n = Number(e.target.value);
              if (e.target.value === '' || !Number.isFinite(n)) { setError(t('ed.inspectorpanel.29f595', { a0: field, a1: axis })); return; }
              void commit({ ...v, [axis]: n });
            }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
        ))}
      </div>
    );
  } else if (schema.type === 'color') {
    editor = (
      <div style={{ display: 'flex', gap: 4 }}>
        <input type="color" value={typeof value === 'string' ? value : '#ffffff'}
          onChange={(e) => void commit(e.target.value)} style={{ width: 34, height: 24, padding: 0, border: 'none', background: 'none' }} />
        <input style={inputStyle} value={shown} placeholder={mixed ? '—' : '#rrggbb'}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => { if (draft !== null) void commit(draft); }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      </div>
    );
  } else if (schema.type === 'assetRef') {
    const ref = (value ?? {}) as { assetId?: string };
    editor = <span style={{ fontSize: 12, color: 'var(--aether-text-muted)', fontFamily: 'ui-monospace, monospace' }}>{mixed ? '—' : (ref.assetId || t('ed.inspectorpanel.9bb0da'))}</span>;
  } else if (schema.type === 'any') {
    editor = (
      <div>
        <textarea style={{ ...inputStyle, minHeight: 44, fontFamily: 'ui-monospace, monospace' }} value={shown}
          placeholder={mixed ? t('ed.inspectorpanel.debe4a') : 'JSON'}
          onChange={(e) => setDraft(e.target.value)} />
        <Button onClick={() => {
          try { void commit(JSON.parse(draft ?? 'null')); }
          catch { setError(t('ed.inspectorpanel.d0debb')); }
        }}>{t('ed.inspectorpanel.456202')}</Button>
      </div>
    );
  } else {
    editor = (
      <input style={inputStyle} type={schema.type === 'number' ? 'number' : 'text'} step="0.1"
        value={shown} placeholder={mixed ? '—' : ''}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft === null) return;
          if (schema.type === 'number') {
            const n = Number(draft);
            if (draft.trim() === '' || !Number.isFinite(n)) { setError(t('ed.inspectorpanel.87b126', { a0: field })); setDraft(null); return; }
            void commit(n);
          } else void commit(draft);
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
    );
  }
  return (
    <div style={{ padding: '3px 0' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <span style={{ width: 92, fontSize: 12, color: 'var(--aether-text-muted)', flexShrink: 0 }}>{field}</span>
        <div style={{ flex: 1 }}>{editor}</div>
      </div>
      {error && <div style={{ fontSize: 11, color: 'var(--aether-danger, #e5534b)', marginLeft: 100 }}>{error}</div>}
    </div>
  );
}

export function InspectorPanel() {
  useI18n(); // M35: re-render on locale change
  const mirror = useEditor((s) => s.mirror);
  const selectedIds = useEditor((s) => s.selectedIds);
  const mode = useEditor((s) => s.mode);
  const st = useEditor;
  const [addType, setAddType] = useState('');
  const entities = useMemo(
    () => (mirror ? selectedIds.map((id) => mirror.entities[id]).filter(Boolean) : []),
    [mirror, selectedIds],
  );
  if (!mirror || entities.length === 0) return <div style={{ color: 'var(--aether-text-muted)', fontSize: 13 }}>{t('ed.inspectorpanel.61992c')}</div>;
  const dev = mode === 'developer';
  const commonTypes = Object.keys(entities[0]!.components).filter((t) => entities.every((e) => t in e!.components));
  const primary = entities[entities.length - 1]!;
  const fieldValue = (type: string, field: string): { value: unknown; mixed: boolean } => {
    const first = entities[0]!.components[type]?.[field];
    const mixed = entities.some((e) => JSON.stringify(e!.components[type]?.[field]) !== JSON.stringify(first));
    return { value: first, mixed };
  };
  const addable = registry.types().filter((t) => !commonTypes.includes(t));
  return (
    <div>
      <div style={{ fontSize: 12, color: 'var(--aether-text-muted)', marginBottom: 6 }}>
        {entities.length === 1 ? primary.name : t('ed.inspectorpanel.798d1b', { a0: entities.length })}
        {primary.locked ? t('ed.inspectorpanel.28cd94') : ''}
      </div>
      {commonTypes.map((type) => {
        const schema = registry.get(type);
        const fields = schema ? Object.entries(schema.fields) : Object.keys(primary.components[type] ?? {}).map((f) => [f, { type: 'any', default: null } as FieldSchema] as const);
        return (
          <div key={type} style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 10, marginBottom: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 4 }}>
              <span style={{ fontWeight: 600, flex: 1 }}>{type}</span>
              {dev && type !== 'Transform' && (
                <Button variant="danger" onClick={() => void st.getState().removeComponent(selectedIds, type)}>
                  <Icon name="trash" size={12} /> {t('ed.inspectorpanel.2f752c')}
                </Button>
              )}
            </div>
            {dev ? fields.map(([field, fs]) => {
              const { value, mixed } = fieldValue(type, field);
              return <FieldEditor key={field} entityIds={selectedIds} componentType={type} field={field} schema={fs} value={value} mixed={mixed} />;
            }) : fields.map(([field]) => {
              const { value, mixed } = fieldValue(type, field);
              return (
                <div key={field} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '2px 0' }}>
                  <span style={{ color: 'var(--aether-text-muted)' }}>{field}</span>
                  <span style={{ fontFamily: 'ui-monospace, monospace' }}>{mixed ? '—' : JSON.stringify(value)}</span>
                </div>
              );
            })}
          </div>
        );
      })}
      {dev && (
        <div style={{ display: 'flex', gap: 6 }}>
          <select value={addType} onChange={(e) => setAddType(e.target.value)}
            style={{ flex: 1, background: 'var(--aether-input-bg)', color: 'var(--aether-text)', border: '1px solid var(--aether-border)', borderRadius: 5, padding: '4px 6px' }}>
            <option value="">{t('ed.inspectorpanel.8073b0')}</option>
            {addable.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <Button onClick={() => { if (addType) void st.getState().addComponent(selectedIds, addType); }}>{t('ed.inspectorpanel.94191c')}</Button>
        </div>
      )}
    </div>
  );
}
