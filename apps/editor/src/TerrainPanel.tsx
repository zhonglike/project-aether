// Terrain panel (M1): generation, sculpting brushes, splat painting,
// vegetation scatter, heightmap import/export. All edits go through the
// M0 command pipeline (terrain.* commands) — no direct state writes.
import { useRef, useState } from 'react';
import { Button, NumberInput, SectionTitle, Select, Slider, TextInput, useToast } from '@aether/editor-ui';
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
  { value: 'plains', label: '平原' },
  { value: 'hills', label: '丘陵' },
  { value: 'mountains', label: '山脉' },
  { value: 'canyon', label: '峡谷' },
  { value: 'island', label: '岛屿' },
  { value: 'valley', label: '山谷' },
];

const BRUSH_MODES = [
  { value: 'raise', label: '抬升' },
  { value: 'lower', label: '降低' },
  { value: 'smooth', label: '平滑' },
  { value: 'flatten', label: '整平' },
  { value: 'cut', label: '切割' },
];

const LAYERS = [
  { value: '0', label: '草地' },
  { value: '1', label: '岩石' },
  { value: '2', label: '沙地' },
  { value: '3', label: '雪地' },
];

export function TerrainPanel() {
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
    toast.push(r.status === 'committed' ? '地形已生成' : `生成被拒：${r.code}`, r.status === 'committed' ? 'success' : 'danger');
  };

  const generateFromText = async () => {
    if (!description.trim()) return;
    setBusy(true);
    const r = await submit('terrain.generateFromDescription', { description });
    setBusy(false);
    toast.push(r.status === 'committed' ? '已按描述生成地形' : `被拒：${r.code}`, r.status === 'committed' ? 'success' : 'danger');
  };

  const applyWater = async () => {
    await submit('terrain.setWaterLevel', useWater ? { level: water } : {});
  };

  const doScatter = async () => {
    setBusy(true);
    const n = await scatterVegetation(seed);
    setBusy(false);
    toast.push(n > 0 ? `已散布 ${n} 个物件（一次撤销可全部移除）` : '散布失败（需先生成地形）', n > 0 ? 'success' : 'danger');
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
      if (data['aetherHeightmap'] !== 1) throw new Error('不是 Aether 高度图 JSON');
      const r = await submit('terrain.import', {
        width: data['width'], depth: data['depth'], cellSize: data['cellSize'],
        originX: data['originX'], originZ: data['originZ'], heights: data['heights'],
      });
      toast.push(r.status === 'committed' ? '高度图已导入' : `导入被拒：${r.code}`, r.status === 'committed' ? 'success' : 'danger');
    } catch (e) {
      toast.push(`导入失败：${(e as Error).message}`, 'danger');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 10, overflowY: 'auto' }}>
      <SectionTitle>地形生成</SectionTitle>
      {grid ? (
        <div style={{ fontSize: 12, opacity: 0.75 }}>
          当前地形：{grid.width}×{grid.depth} 顶点 · 格距 {grid.cellSize}m
          {grid.waterLevel !== undefined ? ` · 水位 ${grid.waterLevel}m` : ' · 无水面'}
        </div>
      ) : (
        <div style={{ fontSize: 12, opacity: 0.75 }}>尚无地形，生成后即可雕刻。</div>
      )}
      <Field label="预设"><Select value={preset} options={PRESETS} onChange={setPreset} /></Field>
      <div style={{ display: 'flex', gap: 8 }}>
        <Field label="种子"><NumberInput value={seed} onChange={setSeed} step={1} /></Field>
        <Field label="尺寸"><Select value={size} options={[{ value: '65', label: '65×65' }, { value: '129', label: '129×129' }, { value: '257', label: '257×257' }]} onChange={setSize} /></Field>
      </div>
      <Field label={`高度幅度 ${amplitude}m`}><Slider value={amplitude} min={2} max={80} step={1} onChange={setAmplitude} /></Field>
      <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}>
        <Field label="水位 (m)"><NumberInput value={water} onChange={setWater} /></Field>
        <Button variant={useWater ? 'primary' : 'ghost'} onClick={() => setUseWater(!useWater)}>{useWater ? '含水面' : '无水面'}</Button>
        <Button onClick={applyWater} disabled={!grid}>应用水位</Button>
      </div>
      <Button variant="primary" onClick={generate} disabled={busy}>生成地形</Button>
      <Field label="自然语言描述（程序化生成）"><TextInput value={description} onChange={setDescription} placeholder="例如：雪山、森林、山谷和河流" /></Field>
      <Button onClick={generateFromText} disabled={busy || !description.trim()}>按描述生成</Button>

      <SectionTitle>雕刻笔刷</SectionTitle>
      <Button variant={brush.enabled ? 'primary' : 'ghost'} onClick={() => setBrush({ enabled: !brush.enabled })} disabled={!grid}>
        {brush.enabled ? '笔刷已启用（在视口拖拽雕刻）' : '启用笔刷'}
      </Button>
      <Field label="模式"><Select value={brush.mode} options={BRUSH_MODES} onChange={(v) => setBrush({ mode: v, painting: false })} /></Field>
      <Field label={`半径 ${brush.radius}m`}><Slider value={brush.radius} min={2} max={60} step={1} onChange={(v) => setBrush({ radius: v })} /></Field>
      <Field label={`强度 ${brush.strength}`}><Slider value={brush.strength} min={0.1} max={10} step={0.1} onChange={(v) => setBrush({ strength: v })} /></Field>
      <Field label="材质涂抹层"><Select value={String(brush.paintLayer)} options={LAYERS} onChange={(v) => setBrush({ paintLayer: parseInt(v, 10), painting: true })} /></Field>
      <div style={{ fontSize: 11, opacity: 0.65 }}>选择材质层后笔刷切换为涂抹；选择雕刻模式后切回雕刻。所有笔刷操作走命令管线，可撤销。</div>

      <SectionTitle>生态散布</SectionTitle>
      <Button onClick={doScatter} disabled={busy || !grid}>散布植被与岩石</Button>

      <SectionTitle>高度图导入导出</SectionTitle>
      <div style={{ display: 'flex', gap: 8 }}>
        <Button onClick={exportJson} disabled={!grid}>导出 JSON</Button>
        <Button onClick={() => fileRef.current?.click()}>导入 JSON</Button>
        <input ref={fileRef} type="file" accept=".json" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }} />
      </div>
    </div>
  );
}
