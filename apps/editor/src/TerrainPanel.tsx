// Terrain panel (M1): generation, sculpting brushes, splat painting,
// vegetation scatter, heightmap import/export. All edits go through the
// M0 command pipeline (terrain.* commands) — no direct state writes.
import { useRef, useState } from 'react';
import {
  Button, NumberInput, SectionTitle, Select, Slider, TextInput, useToast, t, useI18n,
} from '@aether/editor-ui';
import { gridToArray } from '@aether/engine-core';
import { useEditor } from './store.js';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
      <span style={{ opacity: 0.75 }}>{label}</span>
      {children}
    </label>
  );
}

const PRESETS = [
  { value: 'plains', label: t('ed.terrainpanel.f785eb') },
  { value: 'hills', label: t('ed.terrainpanel.47087e') },
  { value: 'mountains', label: t('ed.terrainpanel.b19cd1') },
  { value: 'canyon', label: t('ed.terrainpanel.ace6d5') },
  { value: 'island', label: t('ed.terrainpanel.8d924d') },
  { value: 'valley', label: t('ed.terrainpanel.d64e2f') },
];

const BRUSH_MODES = [
  { value: 'raise', label: t('ed.terrainpanel.c244f8') },
  { value: 'lower', label: t('ed.terrainpanel.9d4ed2') },
  { value: 'smooth', label: t('ed.terrainpanel.ab2222') },
  { value: 'flatten', label: t('ed.terrainpanel.dd1b1c') },
  { value: 'cut', label: t('ed.terrainpanel.48fab5') },
];

const LAYERS = [
  { value: '0', label: t('ed.terrainpanel.e9247f') },
  { value: '1', label: t('ed.terrainpanel.30dbe6') },
  { value: '2', label: t('ed.terrainpanel.921c78') },
  { value: '3', label: t('ed.terrainpanel.c04c09') },
];

export function TerrainPanel() {
  useI18n(); // M35: re-render on locale change
  const mirror = useEditor((s) => s.mirror);
  const submit = useEditor((s) => s.submit);
  const brush = useEditor((s) => s.brush);
  const setBrush = useEditor((s) => s.setBrush);
  const scatterVegetation = useEditor((s) => s.scatterVegetation);
  const toast = useToast();
  const [preset, setPreset] = useState('mountains');
  const [seed, setSeed] = useState(42);
  const [size, setSize] = useState('129');
  const [amplitude, setAmplitude] = useState(30);
  const [water, setWater] = useState(3);
  const [useWater, setUseWater] = useState(true);
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const grid = mirror?.terrain.grid;
  const cellSize = 2;

  const generate = async () => {
    const n = parseInt(size, 10);
    setBusy(true);
    const r = await submit('terrain.generate', {
      seed, preset, width: n, depth: n, cellSize, amplitude,
      originX: -((n - 1) * cellSize) / 2, originZ: -((n - 1) * cellSize) / 2,
      ...(useWater ? { waterLevel: water } : {}),
    });
    setBusy(false);
    toast.push(r.status === 'committed' ? t('ed.terrainpanel.c6f1a4') : t('ed.terrainpanel.7771c8', { a0: r.code }), r.status === 'committed' ? 'success' : 'danger');
  };

  const generateFromText = async () => {
    if (!description.trim()) return;
    setBusy(true);
    const r = await submit('terrain.generateFromDescription', { description });
    setBusy(false);
    toast.push(r.status === 'committed' ? t('ed.terrainpanel.75f526') : t('ed.terrainpanel.9d15c2', { a0: r.code }), r.status === 'committed' ? 'success' : 'danger');
  };

  const applyWater = async () => {
    await submit('terrain.setWaterLevel', useWater ? { level: water } : {});
  };

  const doScatter = async () => {
    setBusy(true);
    const n = await scatterVegetation(seed);
    setBusy(false);
    toast.push(n > 0 ? t('ed.terrainpanel.c18cbf', { a0: n }) : t('ed.terrainpanel.5c4d8a'), n > 0 ? 'success' : 'danger');
  };

  const exportJson = () => {
    if (!grid) return;
    const data = {
      aetherHeightmap: 1, width: grid.width, depth: grid.depth, cellSize: grid.cellSize,
      originX: grid.originX, originZ: grid.originZ, heights: gridToArray(grid),
    };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'heightmap.aether.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const importFile = async (file: File) => {
    const text = await file.text();
    try {
      const data = JSON.parse(text) as Record<string, unknown>;
      if (data['aetherHeightmap'] !== 1) throw new Error(t('ed.terrainpanel.c3c939'));
      const r = await submit('terrain.import', {
        width: data['width'], depth: data['depth'], cellSize: data['cellSize'],
        originX: data['originX'], originZ: data['originZ'], heights: data['heights'],
      });
      toast.push(r.status === 'committed' ? t('ed.terrainpanel.6e5952') : t('ed.terrainpanel.1ba74b', { a0: r.code }), r.status === 'committed' ? 'success' : 'danger');
    } catch (e) {
      toast.push(t('ed.terrainpanel.21f6f3', { a0: (e as Error).message }), 'danger');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 10, overflowY: 'auto' }}>
      <SectionTitle>{t('ed.terrainpanel.4acb52')}</SectionTitle>
      {grid ? (
        <div style={{ fontSize: 12, opacity: 0.75 }}>
          {t('ed.terrainpanel.57c87d')}{grid.width}×{grid.depth} {t('ed.terrainpanel.f809d3')} {grid.cellSize}m
          {grid.waterLevel !== undefined ? t('ed.terrainpanel.4dd226', { a0: grid.waterLevel }) : t('ed.terrainpanel.5ccbeb')}
        </div>
      ) : (
        <div style={{ fontSize: 12, opacity: 0.75 }}>{t('ed.terrainpanel.809226')}</div>
      )}
      <Field label={t('ed.terrainpanel.9a0158')}><Select value={preset} options={PRESETS} onChange={setPreset} /></Field>
      <div style={{ display: 'flex', gap: 8 }}>
        <Field label={t('ed.terrainpanel.49e809')}><NumberInput value={seed} onChange={setSeed} step={1} /></Field>
        <Field label={t('ed.terrainpanel.94a671')}><Select value={size} options={[{ value: '65', label: '65×65' }, { value: '129', label: '129×129' }, { value: '257', label: '257×257' }]} onChange={setSize} /></Field>
      </div>
      <Field label={t('ed.terrainpanel.f25414', { a0: amplitude })}><Slider value={amplitude} min={2} max={80} step={1} onChange={setAmplitude} /></Field>
      <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}>
        <Field label={t('ed.terrainpanel.53a809')}><NumberInput value={water} onChange={setWater} /></Field>
        <Button variant={useWater ? 'primary' : 'ghost'} onClick={() => setUseWater(!useWater)}>{useWater ? t('ed.terrainpanel.14bea2') : t('ed.terrainpanel.49c5a0')}</Button>
        <Button onClick={applyWater} disabled={!grid}>{t('ed.terrainpanel.df6f49')}</Button>
      </div>
      <Button variant="primary" onClick={generate} disabled={busy}>{t('ed.terrainpanel.cce713')}</Button>
      <Field label={t('ed.terrainpanel.da12f5')}><TextInput value={description} onChange={setDescription} placeholder={t('ed.terrainpanel.4cb146')} /></Field>
      <Button onClick={generateFromText} disabled={busy || !description.trim()}>{t('ed.terrainpanel.f275e8')}</Button>

      <SectionTitle>{t('ed.terrainpanel.c706ae')}</SectionTitle>
      <Button variant={brush.enabled ? 'primary' : 'ghost'} onClick={() => setBrush({ enabled: !brush.enabled })} disabled={!grid}>
        {brush.enabled ? t('ed.terrainpanel.217106') : t('ed.terrainpanel.fa7e58')}
      </Button>
      <Field label={t('ed.terrainpanel.ed0eea')}><Select value={brush.mode} options={BRUSH_MODES} onChange={(v) => setBrush({ mode: v, painting: false })} /></Field>
      <Field label={t('ed.terrainpanel.088c30', { a0: brush.radius })}><Slider value={brush.radius} min={2} max={60} step={1} onChange={(v) => setBrush({ radius: v })} /></Field>
      <Field label={t('ed.terrainpanel.5167e6', { a0: brush.strength })}><Slider value={brush.strength} min={0.1} max={10} step={0.1} onChange={(v) => setBrush({ strength: v })} /></Field>
      <Field label={t('ed.terrainpanel.9c2e9d')}><Select value={String(brush.paintLayer)} options={LAYERS} onChange={(v) => setBrush({ paintLayer: parseInt(v, 10), painting: true })} /></Field>
      <div style={{ fontSize: 11, opacity: 0.65 }}>{t('ed.terrainpanel.029ab8')}</div>

      <SectionTitle>{t('ed.terrainpanel.a339ea')}</SectionTitle>
      <Button onClick={doScatter} disabled={busy || !grid}>{t('ed.terrainpanel.c7e75d')}</Button>

      <SectionTitle>{t('ed.terrainpanel.cd7419')}</SectionTitle>
      <div style={{ display: 'flex', gap: 8 }}>
        <Button onClick={exportJson} disabled={!grid}>{t('ed.terrainpanel.3b9ec1')}</Button>
        <Button onClick={() => fileRef.current?.click()}>{t('ed.terrainpanel.d2045d')}</Button>
        <input ref={fileRef} type="file" accept=".json" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }} />
      </div>
    </div>
  );
}
