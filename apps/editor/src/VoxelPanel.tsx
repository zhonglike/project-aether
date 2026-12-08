// G6 voxel world panel (2.3.0 U5): world parameter display
// with bounded draft editing (seed / generatorVersion /
// terrain parameters / block palette), chunk inspection
// (observer chunk, edited-chunk registry with checksum short
// codes, stored-vs-derived residency), and block editing —
// all driven through M0 commands (voxel.setWorld /
// voxel.setBlock / voxel.clearChunkEdits). The panel reads
// the mirror's VoxelWorld anchor and never writes scene
// objects directly. Drafts are validated live by the core
// validateVoxelDatabase: out-of-bounds or illegal fields are
// marked red immediately and block the save; a seed
// fingerprint change while edited chunks exist needs an
// explicit reset confirmation (without it the core rejects
// with VOX_WORLD_ACTIVE, shown verbatim). Core rejections
// always surface the core error message verbatim. Editor
// authoring capability and player runtime capability are
// registered separately (bridge #43 requirement).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, Checkbox, NumberInput, SectionTitle, Select, TextInput, t, useI18n, useToast } from '@aether/editor-ui';
import {
  SUPPORTED_GENERATOR_VERSIONS, VOXEL_BOUNDS, blockDefOf, chunkKey, getBlock,
  isValidWorldCoord, seedFingerprint, validateVoxelDatabase, voxelAnchorOfScene,
  voxelTerrainHeightAt, worldHash, worldToChunk,
  type VoxelWorld, type VoxelWorldDatabase,
} from '@aether/engine-core';
import { useEditor } from './store.js';

type Authored = (type: string, params: Record<string, unknown>) => Promise<boolean>;

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function starterDatabase(): VoxelWorldDatabase {
  return {
    seed: 12345, generatorVersion: 1,
    baseHeight: 12, amplitude: 8, seaLevel: 8, biomeScale: 16,
    blocks: [
      { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
      { id: 1, name: 'grass', solid: true, color: '#58a447' },
      { id: 2, name: 'dirt', solid: true, color: '#8a5a33' },
      { id: 3, name: 'stone', solid: true, color: '#7d7d7d' },
      { id: 4, name: 'sand', solid: true, color: '#e3d18b' },
      { id: 5, name: 'water', solid: false, transparent: true, color: '#3366cc' },
      { id: 6, name: 'wood', solid: true, color: '#7a4a21' },
      { id: 7, name: 'glass', solid: true, transparent: true, color: '#cfe8ef' },
    ],
  };
}

function intInvalid(v: number, bounds: { min: number; max: number }): boolean {
  return !Number.isInteger(v) || v < bounds.min || v > bounds.max;
}

export function VoxelPanel() {
  useI18n();
  const toast = useToast();
  const mirror = useEditor((s) => s.mirror);
  const revision = useEditor((s) => s.revision);
  const submit = useEditor((s) => s.submit);
  const [lastError, setLastError] = useState('');

  const anchor = useMemo(() => {
    if (!mirror) return null;
    try { return voxelAnchorOfScene(mirror); } catch { return null; }
  }, [mirror]);
  const world: VoxelWorld | null = anchor?.component.world ?? null;
  const db = world?.database ?? null;
  const entityId = anchor?.entityId ?? 'voxel-world';
  const editedCount = world ? Object.keys(world.chunks).length : 0;

  const authored: Authored = async (type, params) => {
    const r = await submit(type, params);
    if (r.status !== 'committed') {
      const message = r.message ?? t('voxel.rejected');
      toast.push(message);
      setLastError(message);
    } else {
      setLastError('');
    }
    return r.status === 'committed';
  };

  return (
    <div data-testid="voxel-panel" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <SectionTitle>{t('panel.voxel')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Badge tone={db ? 'success' : 'default'}>{db ? t('voxel.enabled') : t('voxel.disabled')}</Badge>
        <Badge>{t('voxel.revision')}: {revision}</Badge>
        {db && <Badge>{t('voxel.editedChunks')}: {editedCount}</Badge>}
        {db && <Badge>{t('voxel.fingerprint')}: {seedFingerprint(db).slice(0, 12)}…</Badge>}
      </div>
      {lastError && (
        <div data-testid="voxel-error" role="alert" style={{ fontSize: 12, color: 'var(--aether-danger, #ff8a8a)', border: '1px solid currentColor', borderRadius: 6, padding: '6px 8px' }}>
          {lastError}
        </div>
      )}
      {!db || !world ? (
        <div>
          <p style={{ fontSize: 13 }}>{t('voxel.noWorld')}</p>
          <Button onClick={() => void authored('voxel.setWorld', { entityId, database: starterDatabase() })}>{t('voxel.createStarter')}</Button>
        </div>
      ) : (
        <>
          <WorldSection db={db} world={world} entityId={entityId} authored={authored} />
          <ChunkSection world={world} entityId={entityId} authored={authored} />
          <BlockSection db={db} world={world} entityId={entityId} authored={authored} />
        </>
      )}
      <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('voxel.localOnly')}</div>
    </div>
  );
}

function NumField({ label, value, onChange, step = 1, invalid = false, testId }: {
  label: string; value: number; onChange: (v: number) => void; step?: number; invalid?: boolean; testId?: string;
}) {
  return (
    <label
      data-invalid={invalid ? 'true' : undefined}
      style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12,
        ...(invalid ? { color: 'var(--aether-danger, #ff8a8a)', outline: '1px solid var(--aether-danger, #ff8a8a)', borderRadius: 6, padding: '2px 4px' } : {}),
      }}
    >
      <span>{label}{invalid ? ` · ${t('voxel.outOfBounds')}` : ''}</span>
      <span data-testid={testId}><NumberInput value={value} onChange={onChange} step={step} /></span>
    </label>
  );
}

/** Seed field: uint32 needs a wider input than NumberInput's
 *  fixed 84px (8-10 digits would clip). Same commit-on-blur
 *  contract; unparseable text commits NaN so the core
 *  validator flags it by name. */
function SeedField({ value, onChange, invalid }: {
  value: number; onChange: (v: number) => void; invalid: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  const commit = (): void => {
    if (text !== null) {
      const n = Number(text);
      onChange(Number.isFinite(n) ? n : NaN);
    }
    setText(null);
  };
  return (
    <label
      data-invalid={invalid ? 'true' : undefined}
      style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12,
        ...(invalid ? { color: 'var(--aether-danger, #ff8a8a)', outline: '1px solid var(--aether-danger, #ff8a8a)', borderRadius: 6, padding: '2px 4px' } : {}),
      }}
    >
      <span>{t('voxel.seed')}{invalid ? ` · ${t('voxel.outOfBounds')}` : ''}</span>
      <span data-testid="voxel-seed">
        <input
          value={text ?? String(value)}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          style={{
            background: 'var(--aether-input-bg, #1c1c20)', color: 'inherit',
            border: '1px solid var(--aether-border)', borderRadius: 6,
            padding: '5px 8px', fontSize: 13, width: 150, boxSizing: 'border-box',
          }}
        />
      </span>
    </label>
  );
}

function WorldSection({ db, world, entityId, authored }: {
  db: VoxelWorldDatabase; world: VoxelWorld; entityId: string; authored: Authored;
}) {
  const [draft, setDraft] = useState<VoxelWorldDatabase>(() => structuredClone(db));
  const [dirty, setDirty] = useState(false);
  const [reset, setReset] = useState(false);
  // Reset the draft only when the database content actually
  // changes: mirror refreshes replace the db object identity
  // on resync, and an identity-keyed reset would wipe an
  // in-progress draft (and its validation state) mid-edit.
  const dbJson = JSON.stringify(db);
  const lastDbJson = useRef(dbJson);
  useEffect(() => {
    if (lastDbJson.current === dbJson) return;
    lastDbJson.current = dbJson;
    setDraft(structuredClone(db));
    setDirty(false);
    setReset(false);
  }, [db, dbJson]);

  const patch = (fn: (d: VoxelWorldDatabase) => void) => {
    setDraft((prev) => { const next = structuredClone(prev); fn(next); return next; });
    setDirty(true);
  };
  const errors = useMemo(() => validateVoxelDatabase(draft), [draft]);
  const fingerprintChanged = useMemo(
    () => errors.length === 0 && seedFingerprint(draft) !== seedFingerprint(db),
    [draft, db, errors],
  );
  const editedCount = Object.keys(world.chunks).length;
  const genInvalid = intInvalid(draft.generatorVersion, VOXEL_BOUNDS.generatorVersion)
    || !SUPPORTED_GENERATOR_VERSIONS.includes(draft.generatorVersion);

  const save = async (): Promise<void> => {
    const ok = await authored('voxel.setWorld', {
      entityId, database: draft, ...(reset ? { reset: true } : {}),
    });
    if (ok) setReset(false);
  };

  return (
    <div>
      <SectionTitle>{t('voxel.worldParams')}</SectionTitle>
      <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3, marginBottom: 8 }}>
        <div>{t('voxel.fingerprint')}: {seedFingerprint(db).slice(0, 16)}…</div>
        <div>{t('voxel.worldHash')}: {worldHash(world).slice(0, 16)}…</div>
        <div>{t('voxel.editedChunks')}: {editedCount}</div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <SeedField value={draft.seed}
          invalid={intInvalid(draft.seed, VOXEL_BOUNDS.seed)}
          onChange={(v) => patch((d) => { d.seed = v; })} />
        <NumField label={t('voxel.generatorVersion')} value={draft.generatorVersion} step={1}
          invalid={genInvalid} testId="voxel-generator-version"
          onChange={(v) => patch((d) => { d.generatorVersion = v; })} />
        <NumField label={t('voxel.baseHeight')} value={draft.baseHeight} step={1}
          invalid={intInvalid(draft.baseHeight, VOXEL_BOUNDS.baseHeight)} testId="voxel-base-height"
          onChange={(v) => patch((d) => { d.baseHeight = v; })} />
        <NumField label={t('voxel.amplitude')} value={draft.amplitude} step={1}
          invalid={intInvalid(draft.amplitude, VOXEL_BOUNDS.amplitude)} testId="voxel-amplitude"
          onChange={(v) => patch((d) => { d.amplitude = v; })} />
        <NumField label={t('voxel.seaLevel')} value={draft.seaLevel} step={1}
          invalid={intInvalid(draft.seaLevel, VOXEL_BOUNDS.seaLevel)} testId="voxel-sea-level"
          onChange={(v) => patch((d) => { d.seaLevel = v; })} />
        <NumField label={t('voxel.biomeScale')} value={draft.biomeScale} step={1}
          invalid={intInvalid(draft.biomeScale, VOXEL_BOUNDS.biomeScale)} testId="voxel-biome-scale"
          onChange={(v) => patch((d) => { d.biomeScale = v; })} />
      </div>

      <div style={{ fontSize: 12, marginTop: 10 }}>{t('voxel.palette')}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {draft.blocks.map((b, i) => {
          const colorInvalid = !COLOR_RE.test(b.color);
          const nameInvalid = b.name.length === 0 || b.name.length > 64;
          return (
            <div key={b.id} style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <span style={{ width: 14, height: 14, borderRadius: 3, background: colorInvalid ? 'transparent' : b.color, border: '1px solid var(--aether-border)', display: 'inline-block' }} />
                <span>#{b.id}</span>
                <span data-invalid={nameInvalid ? 'true' : undefined} style={nameInvalid ? { outline: '1px solid var(--aether-danger, #ff8a8a)', borderRadius: 6 } : undefined}>
                  <TextInput value={b.name} ariaLabel={`${t('voxel.blockName')} ${b.id}`}
                    onChange={(v) => patch((d) => { d.blocks[i]!.name = v; })} />
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                <span>{t('voxel.blockColor')}</span>
                <span data-invalid={colorInvalid ? 'true' : undefined} style={colorInvalid ? { outline: '1px solid var(--aether-danger, #ff8a8a)', borderRadius: 6 } : undefined}>
                  <TextInput value={b.color} ariaLabel={`${t('voxel.blockColor')} ${b.id}`}
                    onChange={(v) => patch((d) => { d.blocks[i]!.color = v; })} />
                </span>
              </div>
              <div style={{ display: 'flex', gap: 12, fontSize: 12 }}>
                {b.id === 0 ? (
                  <span style={{ color: 'var(--aether-text-muted)' }}>{t('voxel.airLocked')}</span>
                ) : (
                  <Checkbox checked={b.solid} label={t('voxel.solid')}
                    onChange={(v) => patch((d) => { d.blocks[i]!.solid = v; })} />
                )}
                <Checkbox checked={b.transparent === true} label={t('voxel.transparent')}
                  onChange={(v) => patch((d) => { d.blocks[i]!.transparent = v; })} />
              </div>
            </div>
          );
        })}
      </div>

      {dirty && errors.length > 0 && (
        <div data-testid="voxel-db-errors" style={{ fontSize: 12, color: 'var(--aether-danger, #ff8a8a)', marginTop: 8 }}>
          {t('voxel.invalidDatabase')}
          {errors.slice(0, 5).map((e, i) => <div key={i}>{e.code}: {e.message}</div>)}
        </div>
      )}
      {fingerprintChanged && editedCount > 0 && (
        <div data-testid="voxel-reset-hint" style={{ fontSize: 12, marginTop: 8, border: '1px solid var(--aether-border)', borderRadius: 6, padding: '6px 8px' }}>
          <div>{t('voxel.fingerprintChanged')}</div>
          <div style={{ color: 'var(--aether-text-muted)' }}>{t('voxel.resetHint')}</div>
          <div data-testid="voxel-reset">
            <Checkbox checked={reset} label={t('voxel.resetConfirm')} onChange={setReset} />
          </div>
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        <Button variant="primary" disabled={!dirty || errors.length > 0}
          onClick={() => void save()}>{t('voxel.saveWorld')}</Button>
        <Button disabled={!dirty} onClick={() => { setDraft(structuredClone(db)); setDirty(false); setReset(false); }}>{t('voxel.revert')}</Button>
      </div>
    </div>
  );
}

function ChunkSection({ world, entityId, authored }: {
  world: VoxelWorld; entityId: string; authored: Authored;
}) {
  const mirror = useEditor((s) => s.mirror);
  // Editor-side observer: the scene PlayerStart position when
  // present (the runtime observer starts there), else origin.
  const observer = useMemo(() => {
    const start = mirror
      ? Object.values(mirror.entities).find((e) => e.components['PlayerStart'])
      : undefined;
    const pos = start?.components['Transform']?.['position'] as { x?: number; y?: number; z?: number } | undefined;
    const x = Math.floor(pos?.x ?? 0.5);
    const y = Math.floor(pos?.y ?? (world.database ? voxelTerrainHeightAt(world.database, 0, 0) + 1 : 0));
    const z = Math.floor(pos?.z ?? 0.5);
    return { x, y, z, chunk: worldToChunk(x, y, z) };
  }, [mirror, world.database]);

  const [cx, setCx] = useState(observer.chunk.cx);
  const [cy, setCy] = useState(observer.chunk.cy);
  const [cz, setCz] = useState(observer.chunk.cz);
  useEffect(() => { setCx(observer.chunk.cx); setCy(observer.chunk.cy); setCz(observer.chunk.cz); }, [observer.chunk.cx, observer.chunk.cy, observer.chunk.cz]);

  const key = chunkKey(cx, cy, cz);
  const record = world.chunks[key];
  const editedKeys = Object.keys(world.chunks).sort();

  return (
    <div>
      <SectionTitle>{t('voxel.chunks')}</SectionTitle>
      <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div>{t('voxel.observer')}: ({observer.x}, {observer.y}, {observer.z})</div>
        <div>{t('voxel.observerChunk')}: ({observer.chunk.cx}, {observer.chunk.cy}, {observer.chunk.cz})</div>
        <div>{t('voxel.editedChunks')}: {editedKeys.length}</div>
      </div>
      <div style={{ fontSize: 12, marginTop: 8 }}>{t('voxel.inspectChunk')}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <NumField label="cx" value={cx} step={1} testId="voxel-chunk-cx" onChange={setCx} />
        <NumField label="cy" value={cy} step={1} testId="voxel-chunk-cy" onChange={setCy} />
        <NumField label="cz" value={cz} step={1} testId="voxel-chunk-cz" onChange={setCz} />
      </div>
      <div data-testid="voxel-chunk-state" style={{ fontSize: 12, marginTop: 6 }}>
        {t('voxel.chunkKey')} {key} · {record ? t('voxel.chunkEdited') : t('voxel.chunkDerived')}
        {record && <> · {t('voxel.checksum')} {record.checksum.slice(0, 8)} · {t('voxel.chunkPalette')} {record.palette.length}</>}
      </div>
      <div style={{ marginTop: 6 }}>
        <Button disabled={!record}
          onClick={() => void authored('voxel.clearChunkEdits', { entityId, cx, cy, cz })}>{t('voxel.clearChunkEdits')}</Button>
      </div>
      <div style={{ fontSize: 12, marginTop: 8 }}>{t('voxel.editedChunks')}</div>
      {editedKeys.length === 0 ? (
        <div style={{ fontSize: 12 }}>{t('voxel.noEditedChunks')}</div>
      ) : (
        <div data-testid="voxel-edited-list" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {editedKeys.map((k) => {
            const r = world.chunks[k]!;
            return (
              <button key={k} type="button" data-chunk-key={k}
                onClick={() => { setCx(r.cx); setCy(r.cy); setCz(r.cz); }}
                style={{
                  textAlign: 'left', fontSize: 12, padding: '4px 8px', borderRadius: 6, cursor: 'pointer',
                  border: k === key ? '1px solid #ffd34d' : '1px solid var(--aether-border)',
                  background: 'transparent', color: 'inherit',
                }}>
                {k} · {t('voxel.checksum')} {r.checksum.slice(0, 8)} · {t('voxel.chunkPalette')} {r.palette.length}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function BlockSection({ db, world, entityId, authored }: {
  db: VoxelWorldDatabase; world: VoxelWorld; entityId: string; authored: Authored;
}) {
  const [x, setX] = useState(0);
  const [y, setY] = useState(() => voxelTerrainHeightAt(db, 0, 0) + 1);
  const [z, setZ] = useState(0);
  const [blockId, setBlockId] = useState('');
  const currentBlockId = blockId !== '' && db.blocks.some((b) => String(b.id) === blockId)
    ? Number(blockId)
    : ([...db.blocks].sort((a, b) => a.id - b.id).find((b) => b.id !== 0 && b.solid)?.id ?? 0);
  const coordsValid = isValidWorldCoord(x, y, z);
  const current = coordsValid ? getBlock(world, x, y, z) : null;
  const currentDef = current !== null ? blockDefOf(db, current) : undefined;
  const targetChunk = coordsValid ? worldToChunk(x, y, z) : null;

  return (
    <div>
      <SectionTitle>{t('voxel.blockEdit')}</SectionTitle>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <NumField label={t('voxel.blockX')} value={x} step={1} invalid={!coordsValid} testId="voxel-block-x" onChange={setX} />
        <NumField label={t('voxel.blockY')} value={y} step={1} invalid={!coordsValid} testId="voxel-block-y" onChange={setY} />
        <NumField label={t('voxel.blockZ')} value={z} step={1} invalid={!coordsValid} testId="voxel-block-z" onChange={setZ} />
      </div>
      <div style={{ marginTop: 6 }}>
        <Select
          value={String(currentBlockId)}
          onChange={setBlockId}
          options={[...db.blocks].sort((a, b) => a.id - b.id).map((b) => ({ value: String(b.id), label: `#${b.id} ${b.name}` }))}
          ariaLabel={t('voxel.block')}
        />
      </div>
      <div data-testid="voxel-current-block" style={{ fontSize: 12, marginTop: 6 }}>
        {t('voxel.currentBlock')} ({x}, {y}, {z}): {current === null ? '—' : `#${current} ${currentDef?.name ?? ''}`}
        {targetChunk && <> · {t('voxel.targetChunk')} {chunkKey(targetChunk)}</>}
      </div>
      <div style={{ marginTop: 6 }}>
        <Button variant="primary" disabled={!coordsValid}
          onClick={() => void authored('voxel.setBlock', { entityId, x, y, z, block: currentBlockId })}>{t('voxel.setBlock')}</Button>
      </div>
    </div>
  );
}
