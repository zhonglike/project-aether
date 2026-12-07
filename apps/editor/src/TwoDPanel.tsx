// G2 2D level panel: scene 2D settings, tilemap creation + tileset
// editor + layer management + paint canvas, sprite sheet editor,
// camera controls. Every author-state change goes through M0
// commands (twod.*, scene.setSetting, animation.setStateMachine);
// viewport camera override + sprite preview are local-only.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, Checkbox, NumberInput, SectionTitle, Select, Slider, TextInput, t, useI18n, useToast } from '@aether/editor-ui';
import { useEditor } from './store.js';

interface TwoDInfo {
  entityId: string;
  kind: 'sprite' | 'tilemap';
  frame: number;
  animation: string;
  state: string | null;
  renderOrder: number;
  textureOk: boolean;
  errors: string[];
}
interface TwoDBridge {
  info: (entityId: string) => TwoDInfo | null;
  setSpritePreview: (entityId: string, preview: unknown) => void;
  stats: () => { active: boolean; sprites: number; tilemaps: number; tileQuads: number; textures: number; errors: { entityId: string; message: string }[] };
  setCameraOverride: (override: { x: number; y: number; zoom: number; viewHeight?: number } | null) => void;
  active: () => boolean;
}
function bridge(): TwoDBridge | null {
  return ((window as unknown as Record<string, unknown>)['__aetherTwoD'] as TwoDBridge | undefined) ?? null;
}

const TILE_COLORS = ['#6db04c', '#8c623a', '#8c8e96', '#ac7c46', '#e8f4ff', '#4c8c42', '#b25442', '#e2cc8c', '#7a6cc8', '#c86ca0', '#4cb0a8', '#b0a84c'];
function tileColor(id: number): string {
  return id === 0 ? 'transparent' : TILE_COLORS[(id - 1) % TILE_COLORS.length]!;
}

interface TilesetShape { name: string; tileWidth: number; tileHeight: number; columns: number; tiles: { id: number; solid?: boolean; name?: string }[] }
interface LayerShape { name: string; collision: boolean; tiles: number[] }
interface SheetShape { frameWidth: number; frameHeight: number; columns: number; rows?: number; animations: { name: string; frames: number[]; fps: number; loop: boolean }[] }

export function TwoDPanel() {
  useI18n();
  const toast = useToast();
  const selectedId = useEditor((s) => s.selectedEntityId);
  const mirror = useEditor((s) => s.mirror);
  const assets = useEditor((s) => s.assets);
  const submit = useEditor((s) => s.submit);
  const selectEntity = useEditor((s) => s.selectEntity);
  const [stats, setStats] = useState<ReturnType<TwoDBridge['stats']> | null>(null);
  const [info, setInfo] = useState<TwoDInfo | null>(null);

  const entity = selectedId ? mirror?.entities[selectedId] : undefined;
  const settings = (mirror?.settings?.['twoD'] ?? {}) as Record<string, unknown>;
  const twoDEnabled = settings['enabled'] === true;
  const layerNames = Array.isArray(settings['layers']) ? (settings['layers'] as string[]) : ['Background', 'Default', 'Foreground', 'UI'];
  const imageAssets = assets.filter((a) => ['png', 'jpeg', 'webp'].includes(a.format) || a.kind === 'image');

  useEffect(() => {
    const tick = () => {
      setStats(bridge()?.stats() ?? null);
      setInfo(selectedId ? bridge()?.info(selectedId) ?? null : null);
    };
    tick();
    const timer = window.setInterval(tick, 400);
    return () => window.clearInterval(timer);
  }, [selectedId]);

  const authored = async (type: string, params: Record<string, unknown>): Promise<boolean> => {
    const r = await submit(type, params);
    if (r.status !== 'committed') toast.push(r.message ?? t('twod.rejected'));
    return r.status === 'committed';
  };

  return (
    <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <SectionTitle>{t('panel.twod')}</SectionTitle>
      {stats && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Badge tone={stats.active ? 'success' : 'default'}>{stats.active ? t('twod.active') : t('twod.inactive')}</Badge>
          <Badge>{t('twod.sprites')}: {stats.sprites}</Badge>
          <Badge>{t('twod.tilemaps')}: {stats.tilemaps}</Badge>
          <Badge>{t('twod.quads')}: {stats.tileQuads}</Badge>
          {stats.errors.length > 0 && <Badge tone="danger">{t('twod.errors')}: {stats.errors.length}</Badge>}
        </div>
      )}
      <SceneSection enabled={twoDEnabled} settings={settings} authored={authored} />
      <TilemapSection
        entity={entity}
        selectedId={selectedId}
        imageAssets={imageAssets}
        authored={authored}
        selectEntity={selectEntity}
      />
      <SpriteSection
        entity={entity}
        selectedId={selectedId}
        imageAssets={imageAssets}
        layerNames={layerNames}
        authored={authored}
        info={info}
      />
      <CameraSection
        entity={entity}
        selectedId={selectedId}
        mirror={mirror}
        authored={authored}
      />
      {info && info.errors.length > 0 && (
        <div>
          <strong>{t('twod.errors')}</strong>
          {info.errors.map((e, i) => <div key={i} style={{ color: 'var(--aether-danger, #c0392b)' }}>{e}</div>)}
        </div>
      )}
    </div>
  );
}

type Authored = (type: string, params: Record<string, unknown>) => Promise<boolean>;

function SceneSection({ enabled, settings, authored }: { enabled: boolean; settings: Record<string, unknown>; authored: Authored }) {
  const [ppu, setPpu] = useState(typeof settings['pixelsPerUnit'] === 'number' ? settings['pixelsPerUnit'] as number : 32);
  const [bg, setBg] = useState(typeof settings['background'] === 'string' ? settings['background'] as string : '#101318');
  const [layersCsv, setLayersCsv] = useState(Array.isArray(settings['layers']) ? (settings['layers'] as string[]).join(', ') : 'Background, Default, Foreground, UI');
  useEffect(() => {
    setPpu(typeof settings['pixelsPerUnit'] === 'number' ? settings['pixelsPerUnit'] as number : 32);
    setBg(typeof settings['background'] === 'string' ? settings['background'] as string : '#101318');
    setLayersCsv(Array.isArray(settings['layers']) ? (settings['layers'] as string[]).join(', ') : 'Background, Default, Foreground, UI');
  }, [settings]);
  const apply = (nextEnabled: boolean) => void authored('scene.setSetting', {
    key: 'twoD',
    value: {
      enabled: nextEnabled,
      pixelsPerUnit: Math.max(1, Math.round(ppu)),
      background: bg,
      layers: layersCsv.split(',').map((s) => s.trim()).filter(Boolean),
    },
  });
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <strong>{t('twod.scene')}</strong>
      <Checkbox checked={enabled} onChange={apply} label={t('twod.enabled')} />
      <label>{t('twod.pixelsPerUnit')} <NumberInput value={ppu} onChange={setPpu} min={1} max={512} step={1} /></label>
      <label>{t('twod.background')} <TextInput value={bg} onChange={setBg} placeholder="#101318" /></label>
      <label>{t('twod.layers')} <TextInput value={layersCsv} onChange={setLayersCsv} /></label>
      <Button onClick={() => apply(enabled)}>{t('twod.applyScene')}</Button>
    </div>
  );
}

function TilemapSection({ entity, selectedId, imageAssets, authored, selectEntity }: {
  entity: { components: Record<string, Record<string, unknown>> } | undefined;
  selectedId: string | null;
  imageAssets: { assetId: string; name: string }[];
  authored: Authored;
  selectEntity: (id: string | null) => void;
}) {
  const tm = entity?.components['Tilemap'];
  const [w, setW] = useState(24);
  const [h, setH] = useState(12);
  const [texId, setTexId] = useState('');
  const [activeLayer, setActiveLayer] = useState(0);
  const [tool, setTool] = useState<'paint' | 'erase' | 'rect'>('paint');
  const [tileId, setTileId] = useState(1);
  const [showCollision, setShowCollision] = useState(true);
  const [hover, setHover] = useState<string>('');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokeRef = useRef<Map<string, { layer: string; x: number; y: number; tile: number }> | null>(null);
  const rectStartRef = useRef<{ x: number; y: number } | null>(null);
  const [preview, setPreview] = useState<Map<string, number>>(new Map());

  const tileset = (tm?.['tileset'] ?? null) as TilesetShape | null;
  const layers = (tm?.['layers'] ?? []) as LayerShape[];
  const width = typeof tm?.['width'] === 'number' ? tm['width'] as number : 0;
  const height = typeof tm?.['height'] === 'number' ? tm['height'] as number : 0;
  const tileSize = typeof tm?.['tileSize'] === 'number' ? tm['tileSize'] as number : 1;
  const origin = useMemo(() => {
    const p = entity?.components['Transform']?.['position'] as { x?: number; y?: number } | undefined;
    return { x: p?.x ?? 0, y: p?.y ?? 0 };
  }, [entity]);
  const maxTileId = tileset ? Math.max(0, ...tileset.tiles.map((x) => x.id)) : 0;
  const cell = width > 0 ? Math.max(4, Math.min(22, Math.floor(440 / width))) : 16;

  // Draw paint canvas (ty=0 at bottom -> canvas row flipped).
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !tm || width === 0) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, cv.width, cv.height);
    const layer = layers[Math.min(activeLayer, layers.length - 1)];
    const solidAt = (x: number, y: number): boolean => {
      if (!tileset) return false;
      const solid = new Map(tileset.tiles.map((x2) => [x2.id, x2.solid !== false]));
      return layers.some((l) => l.collision && (l.tiles[y * width + x] ?? 0) !== 0 && solid.get(l.tiles[y * width + x]!));
    };
    for (let ty = 0; ty < height; ty++) {
      for (let tx = 0; tx < width; tx++) {
        const cx = tx * cell;
        const cy = (height - 1 - ty) * cell;
        const key = `${tx},${ty}`;
        const id = preview.get(key) ?? layer?.tiles[ty * width + tx] ?? 0;
        if (id !== 0) {
          ctx.fillStyle = tileColor(id);
          ctx.fillRect(cx, cy, cell, cell);
          if (cell >= 12) {
            ctx.fillStyle = 'rgba(0,0,0,0.65)';
            ctx.font = `${Math.min(11, cell - 2)}px monospace`;
            ctx.fillText(String(id), cx + 2, cy + cell - 3);
          }
        }
        if (showCollision && solidAt(tx, ty)) {
          ctx.strokeStyle = 'rgba(220,40,40,0.8)';
          ctx.strokeRect(cx + 0.5, cy + 0.5, cell - 1, cell - 1);
        }
      }
    }
    ctx.strokeStyle = 'rgba(128,128,128,0.35)';
    for (let x = 0; x <= width; x++) { ctx.beginPath(); ctx.moveTo(x * cell + 0.5, 0); ctx.lineTo(x * cell + 0.5, height * cell); ctx.stroke(); }
    for (let y = 0; y <= height; y++) { ctx.beginPath(); ctx.moveTo(0, y * cell + 0.5); ctx.lineTo(width * cell, y * cell + 0.5); ctx.stroke(); }
  }, [tm, layers, activeLayer, preview, showCollision, width, height, cell, tileset]);

  const cellOf = (ev: React.PointerEvent): { x: number; y: number } | null => {
    const cv = canvasRef.current;
    if (!cv) return null;
    const rect = cv.getBoundingClientRect();
    const px = (ev.clientX - rect.left) * (cv.width / rect.width);
    const py = (ev.clientY - rect.top) * (cv.height / rect.height);
    const x = Math.floor(px / cell);
    const y = height - 1 - Math.floor(py / cell);
    if (x < 0 || y < 0 || x >= width || y >= height) return null;
    return { x, y };
  };

  const commitStroke = async () => {
    const stroke = strokeRef.current;
    strokeRef.current = null;
    setPreview(new Map());
    if (!stroke || stroke.size === 0 || !selectedId) return;
    await authored('twod.paintTiles', { entityId: selectedId, edits: [...stroke.values()] });
  };

  const onPointer = (ev: React.PointerEvent, phase: 'down' | 'move' | 'up') => {
    const c = cellOf(ev);
    if (c) setHover(`tile (${c.x}, ${c.y}) · world (${(origin.x + (c.x + 0.5) * tileSize).toFixed(2)}, ${(origin.y + (c.y + 0.5) * tileSize).toFixed(2)})`);
    if (phase === 'up') { void commitStroke(); rectStartRef.current = null; return; }
    if (!c || !layers[activeLayer]) return;
    const layerName = layers[activeLayer]!.name;
    if (phase === 'down') {
      strokeRef.current = new Map();
      rectStartRef.current = c;
      (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
    }
    if (!strokeRef.current) return;
    const value = tool === 'erase' ? 0 : tileId;
    const next = new Map(preview);
    const put = (x: number, y: number) => {
      strokeRef.current!.set(`${x},${y}`, { layer: layerName, x, y, tile: value });
      next.set(`${x},${y}`, value);
    };
    if (tool === 'rect' && rectStartRef.current) {
      const s = rectStartRef.current;
      for (let y = Math.min(s.y, c.y); y <= Math.max(s.y, c.y); y++) {
        for (let x = Math.min(s.x, c.x); x <= Math.max(s.x, c.x); x++) put(x, y);
      }
    } else {
      put(c.x, c.y);
    }
    setPreview(next);
  };

  const createTilemap = async () => {
    const id = `tilemap-${Date.now().toString(36)}`;
    if (!await authored('entity.create', { entityId: id, name: 'Tilemap' })) return;
    const tiles = new Array(Math.max(1, Math.round(w)) * Math.max(1, Math.round(h))).fill(0);
    const ok = await authored('twod.setTilemap', {
      entityId: id,
      tileset: { name: 'tileset', tileWidth: 32, tileHeight: 32, columns: 4, tiles: [1, 2, 3, 4, 5, 6, 7, 8].map((tid) => ({ id: tid, solid: tid !== 5 && tid !== 6 })) },
      ...(texId ? { texture: { assetId: texId } } : {}),
      width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)), tileSize: 1,
      layers: [{ name: 'ground', collision: true, tiles }],
    });
    if (ok) selectEntity(id);
  };

  const applyTilemap = async (nextTileset: TilesetShape, nextLayers: LayerShape[], texture?: string) => {
    if (!selectedId || !tm) return;
    await authored('twod.setTilemap', {
      entityId: selectedId,
      tileset: nextTileset,
      ...(texture !== undefined ? { texture: texture ? { assetId: texture } : null } : {}),
      width, height, tileSize, layers: nextLayers,
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <strong>{t('twod.tilemap')}</strong>
      {!tm && (
        <>
          <p>{t('twod.noTilemap')}</p>
          <label>{t('twod.width')} <NumberInput value={w} onChange={setW} min={1} max={512} step={1} /></label>
          <label>{t('twod.height')} <NumberInput value={h} onChange={setH} min={1} max={512} step={1} /></label>
          <label>{t('twod.tilesetTexture')} <Select value={texId} onChange={setTexId} options={[{ value: '', label: t('twod.none') }, ...imageAssets.map((a) => ({ value: a.assetId, label: a.name }))]} /></label>
          <Button onClick={() => void createTilemap()}>{t('twod.createTilemap')}</Button>
        </>
      )}
      {tm && tileset && (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <Badge>{width}×{height}</Badge>
            <Badge>{t('twod.tileSize')}: {tileSize}</Badge>
            <Select value={String(activeLayer)} onChange={(v) => setActiveLayer(Number(v))} options={layers.map((l, i) => ({ value: String(i), label: l.name }))} ariaLabel={t('twod.activeLayer')} />
            <Checkbox checked={layers[activeLayer]?.collision ?? false} label={t('twod.collisionLayer')} onChange={(v) => {
              const next = layers.map((l, i) => (i === activeLayer ? { ...l, collision: v } : l));
              void applyTilemap(tileset, next);
            }} />
            <Button onClick={() => void applyTilemap(tileset, [...layers, { name: `layer${layers.length + 1}`, collision: false, tiles: new Array(width * height).fill(0) }])}>{t('twod.addLayer')}</Button>
            {layers.length > 1 && <Button variant="danger" onClick={() => void applyTilemap(tileset, layers.filter((_, i) => i !== activeLayer))}>{t('twod.removeLayer')}</Button>}
          </div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
            {(['paint', 'erase', 'rect'] as const).map((tl) => (
              <Button key={tl} variant={tool === tl ? 'primary' : 'default'} onClick={() => setTool(tl)}>{t(`twod.tool.${tl}`)}</Button>
            ))}
            <Checkbox checked={showCollision} onChange={setShowCollision} label={t('twod.showCollision')} />
          </div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {Array.from({ length: maxTileId + 1 }, (_, id) => (
              <button key={id} title={id === 0 ? t('twod.empty') : `tile ${id}`}
                onClick={() => { setTileId(id); setTool(id === 0 ? 'erase' : 'paint'); }}
                style={{
                  width: 26, height: 26, border: tileId === id && tool !== 'erase' ? '2px solid var(--aether-accent, #2f6fed)' : '1px solid var(--aether-border, #888)',
                  background: id === 0 ? 'repeating-conic-gradient(#999 0 25%, #ccc 0 50%) 0 0/8px 8px' : tileColor(id),
                  color: '#111', fontSize: 11, cursor: 'pointer',
                }}>{id === 0 ? '∅' : id}</button>
            ))}
          </div>
          <canvas
            ref={canvasRef}
            width={width * cell}
            height={height * cell}
            style={{ width: width * cell, height: height * cell, border: '1px solid var(--aether-border, #888)', touchAction: 'none', cursor: 'crosshair', background: 'var(--aether-input-bg, #222)' }}
            onPointerDown={(ev) => onPointer(ev, 'down')}
            onPointerMove={(ev) => onPointer(ev, 'move')}
            onPointerUp={(ev) => onPointer(ev, 'up')}
          />
          <span>{hover}</span>
          <TilesetEditor tileset={tileset} onApply={(ts) => void applyTilemap(ts, layers)} />
        </>
      )}
    </div>
  );
}

function TilesetEditor({ tileset, onApply }: { tileset: TilesetShape; onApply: (ts: TilesetShape) => void }) {
  const [tw, setTw] = useState(tileset.tileWidth);
  const [th, setTh] = useState(tileset.tileHeight);
  const [cols, setCols] = useState(tileset.columns);
  const [solid, setSolid] = useState<Record<number, boolean>>(() => Object.fromEntries(tileset.tiles.map((x) => [x.id, x.solid !== false])));
  useEffect(() => {
    setTw(tileset.tileWidth); setTh(tileset.tileHeight); setCols(tileset.columns);
    setSolid(Object.fromEntries(tileset.tiles.map((x) => [x.id, x.solid !== false])));
  }, [tileset]);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <strong>{t('twod.tileset')}</strong>
      <label>{t('twod.tilePx')} <NumberInput value={tw} onChange={setTw} min={1} max={1024} step={1} /> × <NumberInput value={th} onChange={setTh} min={1} max={1024} step={1} /></label>
      <label>{t('twod.columns')} <NumberInput value={cols} onChange={setCols} min={1} max={256} step={1} /></label>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {tileset.tiles.map((tile) => (
          <Checkbox key={tile.id} checked={solid[tile.id] ?? true} label={`#${tile.id} ${t('twod.solid')}`}
            onChange={(v) => setSolid((s) => ({ ...s, [tile.id]: v }))} />
        ))}
      </div>
      <Button onClick={() => onApply({
        name: tileset.name, tileWidth: Math.round(tw), tileHeight: Math.round(th), columns: Math.round(cols),
        tiles: tileset.tiles.map((tile) => ({ ...tile, solid: solid[tile.id] ?? true })),
      })}>{t('twod.applyTileset')}</Button>
    </div>
  );
}

function SpriteSection({ entity, selectedId, imageAssets, layerNames, authored, info }: {
  entity: { components: Record<string, Record<string, unknown>> } | undefined;
  selectedId: string | null;
  imageAssets: { assetId: string; name: string }[];
  layerNames: string[];
  authored: Authored;
  info: TwoDInfo | null;
}) {
  const sr = entity?.components['SpriteRenderer'];
  const [texId, setTexId] = useState('');
  const [fw, setFw] = useState(32);
  const [fh, setFh] = useState(32);
  const [cols, setCols] = useState(4);
  const [rows, setRows] = useState(1);
  const [anims, setAnims] = useState<{ name: string; frames: string; fps: number; loop: boolean }[]>([{ name: 'idle', frames: '0', fps: 8, loop: true }]);
  const [previewPlaying, setPreviewPlaying] = useState(true);

  useEffect(() => {
    const tex = sr?.['texture'] as { assetId?: string } | undefined;
    setTexId(tex?.assetId ?? '');
    const sheet = sr?.['sheet'] as SheetShape | null | undefined;
    if (sheet) {
      setFw(sheet.frameWidth); setFh(sheet.frameHeight); setCols(sheet.columns); setRows(sheet.rows ?? 1);
      setAnims(sheet.animations.map((a) => ({ name: a.name, frames: a.frames.join(','), fps: a.fps, loop: a.loop })));
    }
  }, [sr, selectedId]);

  if (!selectedId || !entity) return null;

  const buildSheet = (): SheetShape => ({
    frameWidth: Math.round(fw), frameHeight: Math.round(fh), columns: Math.round(cols), rows: Math.round(rows),
    animations: anims.filter((a) => a.name.trim() !== '').map((a) => ({
      name: a.name.trim(),
      frames: a.frames.split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n)),
      fps: a.fps, loop: a.loop,
    })),
  });

  const applySprite = async (extra: Record<string, unknown> = {}) => {
    await authored('twod.setSprite', {
      entityId: selectedId,
      texture: texId ? { assetId: texId } : { assetId: '' },
      sheet: buildSheet(),
      animation: anims[0]?.name ?? '',
      ...extra,
    });
  };

  const buildPlatformerSm = async () => {
    const sheet = buildSheet();
    const names = new Set(sheet.animations.map((a) => a.name));
    const runName = names.has('run') ? 'run' : names.has('walk') ? 'walk' : null;
    const states = sheet.animations.map((a) => ({ name: a.name, clip: a.name, loop: a.loop, blendIn: 0 }));
    const transitions: Record<string, unknown>[] = [];
    if (names.has('idle') && runName) {
      transitions.push({ from: 'idle', to: runName, conditions: [{ param: 'speed', op: '>', value: 0.1 }, { param: 'grounded', op: '==', value: true }] });
      transitions.push({ from: runName, to: 'idle', conditions: [{ param: 'speed', op: '<=', value: 0.1 }] });
    }
    if (names.has('jump')) {
      transitions.push({ from: '*', to: 'jump', conditions: [{ param: 'jump', op: '==', value: true }] });
      if (names.has('fall')) transitions.push({ from: 'jump', to: 'fall', conditions: [{ param: 'verticalVelocity', op: '<=', value: 0.5 }, { param: 'grounded', op: '==', value: false }] });
      if (names.has('idle')) transitions.push({ from: 'jump', to: 'idle', conditions: [{ param: 'grounded', op: '==', value: true }], exitTime: 0.8 });
    }
    if (names.has('fall') && names.has('idle')) {
      transitions.push({ from: 'fall', to: 'idle', conditions: [{ param: 'grounded', op: '==', value: true }] });
    }
    const machine = {
      initialState: names.has('idle') ? 'idle' : states[0]?.name ?? '',
      parameters: [
        { name: 'speed', type: 'float', default: 0 },
        { name: 'grounded', type: 'bool', default: true },
        { name: 'verticalVelocity', type: 'float', default: 0 },
        { name: 'jump', type: 'trigger', default: false },
      ],
      states, transitions,
    };
    await authored('animation.setStateMachine', { entityId: selectedId, stateMachine: machine });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <strong>{t('twod.sprite')}</strong>
      {info?.kind === 'sprite' && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Badge>{t('twod.frame')}: {info.frame}</Badge>
          <Badge>{t('twod.state')}: {info.state ?? info.animation ?? '—'}</Badge>
          <Badge tone={info.textureOk ? 'success' : 'danger'}>{info.textureOk ? t('twod.textureOk') : t('twod.textureMissing')}</Badge>
        </div>
      )}
      <label>{t('twod.texture')} <Select value={texId} onChange={setTexId} options={[{ value: '', label: t('twod.none') }, ...imageAssets.map((a) => ({ value: a.assetId, label: a.name }))]} /></label>
      <label>{t('twod.framePx')} <NumberInput value={fw} onChange={setFw} min={1} max={1024} step={1} /> × <NumberInput value={fh} onChange={setFh} min={1} max={1024} step={1} /></label>
      <label>{t('twod.columns')} <NumberInput value={cols} onChange={setCols} min={1} max={256} step={1} /> {t('twod.rows')} <NumberInput value={rows} onChange={setRows} min={1} max={256} step={1} /></label>
      <strong>{t('twod.animations')}</strong>
      {anims.map((a, i) => (
        <div key={i} style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
          <TextInput value={a.name} onChange={(v) => setAnims((xs) => xs.map((x, j) => (j === i ? { ...x, name: v } : x)))} placeholder={t('twod.animName')} />
          <TextInput value={a.frames} onChange={(v) => setAnims((xs) => xs.map((x, j) => (j === i ? { ...x, frames: v } : x)))} placeholder="0,1,2" />
          <NumberInput value={a.fps} onChange={(v) => setAnims((xs) => xs.map((x, j) => (j === i ? { ...x, fps: v } : x)))} min={1} max={60} step={1} />
          <Checkbox checked={a.loop} label={t('twod.loop')} onChange={(v) => setAnims((xs) => xs.map((x, j) => (j === i ? { ...x, loop: v } : x)))} />
          <Button variant="danger" onClick={() => setAnims((xs) => xs.filter((_, j) => j !== i))}>×</Button>
        </div>
      ))}
      <Button onClick={() => setAnims((xs) => [...xs, { name: `anim${xs.length + 1}`, frames: '0', fps: 8, loop: true }])}>{t('twod.addAnim')}</Button>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button onClick={() => void applySprite()}>{t('twod.applySprite')}</Button>
        <Button onClick={() => void buildPlatformerSm()}>{t('twod.buildSm')}</Button>
      </div>
      {sr && (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Checkbox checked={sr['flipX'] === true} label={t('twod.flipX')} onChange={(v) => void applySprite({ flipX: v })} />
            <Checkbox checked={sr['flipY'] === true} label={t('twod.flipY')} onChange={(v) => void applySprite({ flipY: v })} />
            <Checkbox checked={sr['ySort'] === true} label={t('twod.ySort')} onChange={(v) => void applySprite({ ySort: v })} />
            <Checkbox checked={sr['playing'] !== false} label={t('twod.playing')} onChange={(v) => void applySprite({ playing: v })} />
          </div>
          <label>{t('twod.sortLayer')} <Select value={typeof sr['layer'] === 'string' ? sr['layer'] as string : 'Default'} onChange={(v) => void applySprite({ layer: v })} options={layerNames.map((l) => ({ value: l, label: l }))} /></label>
          <label>{t('twod.orderInLayer')} <NumberInput value={typeof sr['orderInLayer'] === 'number' ? sr['orderInLayer'] as number : 0} onChange={(v) => void applySprite({ orderInLayer: Math.round(v) })} step={1} /></label>
          <label>{t('twod.frame')} <Slider value={typeof sr['frame'] === 'number' ? sr['frame'] as number : 0} min={0} max={Math.max(0, Math.round(cols) * Math.round(rows) - 1)} step={1} onChange={(v) => void applySprite({ frame: Math.round(v), playing: false })} /></label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span>{t('twod.preview')}:</span>
            {anims.map((a) => (
              <Button key={a.name} onClick={() => bridge()?.setSpritePreview(selectedId, { forceState: a.name, playing: true })}>{a.name}</Button>
            ))}
            <Button onClick={() => { setPreviewPlaying(!previewPlaying); bridge()?.setSpritePreview(selectedId, { playing: !previewPlaying }); }}>{previewPlaying ? t('twod.pausePreview') : t('twod.playPreview')}</Button>
            <Button onClick={() => bridge()?.setSpritePreview(selectedId, null)}>{t('twod.resetPreview')}</Button>
          </div>
        </>
      )}
    </div>
  );
}

function CameraSection({ entity, selectedId, mirror, authored }: {
  entity: { components: Record<string, Record<string, unknown>> } | undefined;
  selectedId: string | null;
  mirror: { entities: Record<string, { id: string; name: string; components: Record<string, unknown> }> } | null;
  authored: Authored;
}) {
  const cam = entity?.components['Camera2D'];
  const [zoom, setZoom] = useState(1);
  const [viewHeight, setViewHeight] = useState(12);
  const [follow, setFollow] = useState('');
  const [smoothing, setSmoothing] = useState(0.12);
  const [ovX, setOvX] = useState(0);
  const [ovY, setOvY] = useState(0);
  const [ovZoom, setOvZoom] = useState(1);
  useEffect(() => {
    if (!cam) return;
    setZoom(typeof cam['zoom'] === 'number' ? cam['zoom'] as number : 1);
    setViewHeight(typeof cam['viewHeight'] === 'number' ? cam['viewHeight'] as number : 12);
    setFollow(typeof cam['followEntityId'] === 'string' ? cam['followEntityId'] as string : '');
    setSmoothing(typeof cam['smoothing'] === 'number' ? cam['smoothing'] as number : 0.12);
  }, [cam]);

  const fit = () => {
    if (!mirror) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const e of Object.values(mirror.entities)) {
      const tm = e.components['Tilemap'] as Record<string, unknown> | undefined;
      if (!tm) continue;
      const p = (e.components['Transform'] as Record<string, unknown> | undefined)?.['position'] as { x?: number; y?: number } | undefined;
      const ts = typeof tm['tileSize'] === 'number' ? tm['tileSize'] as number : 1;
      minX = Math.min(minX, p?.x ?? 0); minY = Math.min(minY, p?.y ?? 0);
      maxX = Math.max(maxX, (p?.x ?? 0) + (tm['width'] as number) * ts);
      maxY = Math.max(maxY, (p?.y ?? 0) + (tm['height'] as number) * ts);
    }
    if (!Number.isFinite(minX)) return;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const vh = Math.max(2, maxY - minY);
    setOvX(cx); setOvY(cy); setOvZoom(1);
    bridge()?.setCameraOverride({ x: cx, y: cy, zoom: 1, viewHeight: vh });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <strong>{t('twod.camera')}</strong>
      {cam && selectedId ? (
        <>
          <label>{t('twod.zoom')} <NumberInput value={zoom} onChange={setZoom} min={0.1} max={16} step={0.1} /></label>
          <label>{t('twod.viewHeight')} <NumberInput value={viewHeight} onChange={setViewHeight} min={1} max={200} step={0.5} /></label>
          <label>{t('twod.smoothing')} <NumberInput value={smoothing} onChange={setSmoothing} min={0} max={1} step={0.02} /></label>
          <label>{t('twod.follow')} <Select value={follow} onChange={setFollow} options={[
            { value: '', label: t('twod.none') },
            { value: '__player', label: t('twod.player') },
            ...(mirror ? Object.values(mirror.entities).map((e) => ({ value: e.id, label: e.name })) : []),
          ]} /></label>
          <Button onClick={() => void authored('twod.setCamera', { entityId: selectedId, zoom, viewHeight, smoothing, followEntityId: follow })}>{t('twod.applyCamera')}</Button>
        </>
      ) : (
        <p>{t('twod.noCamera')}</p>
      )}
      <strong>{t('twod.viewportOverride')}</strong>
      <label>X <Slider value={ovX} min={-50} max={100} step={0.5} onChange={(v) => { setOvX(v); bridge()?.setCameraOverride({ x: v, y: ovY, zoom: ovZoom }); }} /></label>
      <label>Y <Slider value={ovY} min={-20} max={60} step={0.5} onChange={(v) => { setOvY(v); bridge()?.setCameraOverride({ x: ovX, y: v, zoom: ovZoom }); }} /></label>
      <label>{t('twod.zoom')} <Slider value={ovZoom} min={0.2} max={4} step={0.05} onChange={(v) => { setOvZoom(v); bridge()?.setCameraOverride({ x: ovX, y: ovY, zoom: v }); }} /></label>
      <div style={{ display: 'flex', gap: 6 }}>
        <Button onClick={fit}>{t('twod.fit')}</Button>
        <Button onClick={() => bridge()?.setCameraOverride(null)}>{t('twod.clearOverride')}</Button>
      </div>
    </div>
  );
}
