// G3 animation panel: clip list, playback preview (local-only),
// state-machine state display and authored M0 controls for the
// selected entity's Animator component.
import { useEffect, useState } from 'react';
import { Badge, Button, SectionTitle, t, useI18n, useToast } from '@aether/editor-ui';
import { useEditor } from './store.js';

interface AnimInfo {
  entityId: string;
  assetId: string;
  skinned: boolean;
  clips: { name: string; duration: number; hasRootMotion: boolean }[];
  skins: { joints: number; jointNames: string[] }[];
  state: string | null;
  stateTime: number;
  blends: { clip: string; weight: number; time: number }[];
  playing: boolean;
  speed: number;
  rootMotion: boolean;
  parameters: Record<string, number | boolean>;
  errors: string[];
}

interface AnimBridge {
  info: (entityId: string) => AnimInfo | null;
  setPreview: (entityId: string, preview: unknown) => void;
  stats: () => { animatedEntities: number; mixers: number; loadedAssets: number };
}

function bridge(): AnimBridge | null {
  return ((window as unknown as Record<string, unknown>)['__aetherAnimation'] as AnimBridge | undefined) ?? null;
}

export function AnimationPanel() {
  useI18n();
  const toast = useToast();
  const selectedId = useEditor((s) => s.selectedEntityId);
  const mirror = useEditor((s) => s.mirror);
  const submit = useEditor((s) => s.submit);
  const [info, setInfo] = useState<AnimInfo | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(true);
  const [previewSpeed, setPreviewSpeed] = useState(1);

  const entity = selectedId ? mirror?.entities[selectedId] : undefined;
  const animator = entity?.components['Animator'] as Record<string, unknown> | undefined;
  const sm = animator?.['stateMachine'] as {
    states?: { name: string; clip: string }[];
    parameters?: { name: string; type: string }[];
    transitions?: { from: string; to: string }[];
  } | null | undefined;

  useEffect(() => {
    setPreviewPlaying(true);
    setPreviewSpeed(1);
    if (!selectedId) { setInfo(null); return; }
    const tick = () => setInfo(bridge()?.info(selectedId) ?? null);
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [selectedId]);

  if (!selectedId || !entity) {
    return <div style={{ padding: 12 }}><SectionTitle>{t('panel.animation')}</SectionTitle><p>{t('anim.noSelection')}</p></div>;
  }

  const setPreview = (preview: Record<string, unknown> | null) => bridge()?.setPreview(selectedId, preview);

  const addAnimator = async () => {
    const firstClip = info?.clips[0]?.name ?? '';
    const r = await submit('component.set', {
      entityId: selectedId, componentType: 'Animator',
      fields: { clip: firstClip, playing: true, speed: 1, rootMotion: false, parameters: {}, currentState: '', stateMachine: null },
    });
    toast.push(r.status === 'committed' ? t('anim.added') : r.message ?? t('anim.rejected'));
  };

  const buildStateMachine = async () => {
    if (!info || info.clips.length === 0) return;
    const states = info.clips.map((c) => ({ name: c.name, clip: c.name, loop: c.name !== 'jump', blendIn: 0.15 }));
    const machine = {
      initialState: states[0]!.name,
      parameters: [{ name: 'speed', type: 'float', default: 0 }],
      states,
      transitions: states.slice(1).map((s) => ({
        from: states[0]!.name, to: s.name,
        conditions: [{ param: 'speed', op: '>', value: 0.1 }],
      })),
    };
    const r = await submit('animation.setStateMachine', { entityId: selectedId, stateMachine: machine });
    toast.push(r.status === 'committed' ? t('anim.smBuilt') : r.message ?? t('anim.rejected'));
  };

  const authored = async (type: string, params: Record<string, unknown>) => {
    const r = await submit(type, { entityId: selectedId, ...params });
    if (r.status !== 'committed') toast.push(r.message ?? t('anim.rejected'));
  };

  return (
    <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <SectionTitle>{t('panel.animation')}</SectionTitle>
      {!info && <p>{t('anim.noModel')}</p>}
      {info && (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Badge>{info.skinned ? t('anim.skinned') : t('anim.nodeAnim')}</Badge>
            {info.skins.map((s, i) => <Badge key={i}>{s.joints} {t('anim.joints')}</Badge>)}
            <Badge>{t('anim.state')}: {info.state ?? '—'}</Badge>
            <Badge>{info.stateTime.toFixed(2)}s</Badge>
          </div>
          <div>
            <strong>{t('anim.clips')}</strong>
            {info.clips.map((c) => (
              <div key={c.name} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span>{c.name} ({c.duration.toFixed(2)}s{c.hasRootMotion ? `, ${t('anim.rootMotion')}` : ''})</span>
                <Button onClick={() => setPreview({ forceState: c.name, playing: true })}>{t('anim.preview')}</Button>
                {!sm && <Button onClick={() => void authored('animation.setPlayback', { clip: c.name })}>{t('anim.setClip')}</Button>}
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <Button onClick={() => { const p = !previewPlaying; setPreviewPlaying(p); setPreview({ playing: p }); }}>
              {previewPlaying ? t('anim.pause') : t('anim.play')}
            </Button>
            <label>{t('anim.speed')}
              <input type="range" min={0} max={2} step={0.05} value={previewSpeed}
                onChange={(e) => { const v = Number(e.target.value); setPreviewSpeed(v); setPreview({ speed: v }); }} />
            </label>
            <span>{previewSpeed.toFixed(2)}×</span>
            <Button onClick={() => setPreview(null)}>{t('anim.resetPreview')}</Button>
          </div>
          <div>
            <strong>{t('anim.blends')}</strong>
            {info.blends.map((b) => (
              <div key={b.clip}>{b.clip}: {(b.weight * 100).toFixed(0)}% @ {b.time.toFixed(2)}s</div>
            ))}
          </div>
          {info.errors.length > 0 && (
            <div style={{ color: 'var(--danger, #c0392b)' }}>
              <strong>{t('anim.errors')}</strong>
              {info.errors.map((e, i) => <div key={i}>{e}</div>)}
            </div>
          )}
        </>
      )}
      {!animator && <Button onClick={() => void addAnimator()}>{t('anim.add')}</Button>}
      {animator && (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Button onClick={() => void authored('animation.setPlayback', { playing: animator['playing'] === false })}>
              {animator['playing'] === false ? t('anim.authoredPlay') : t('anim.authoredPause')}
            </Button>
            <Button onClick={() => void authored('animation.setPlayback', { rootMotion: animator['rootMotion'] !== true })}>
              {t('anim.rootMotion')}: {animator['rootMotion'] === true ? t('anim.on') : t('anim.off')}
            </Button>
            {info && info.clips.length > 0 && <Button onClick={() => void buildStateMachine()}>{t('anim.buildSm')}</Button>}
          </div>
          {sm?.states && (
            <div>
              <strong>{t('anim.states')}</strong>
              {sm.states.map((s) => (
                <div key={s.name} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span>{s.name} → {s.clip}{info?.state === s.name ? ' ●' : ''}</span>
                  <Button onClick={() => setPreview({ forceState: s.name, playing: true })}>{t('anim.preview')}</Button>
                  <Button onClick={() => void authored('animation.setState', { state: s.name })}>{t('anim.setState')}</Button>
                </div>
              ))}
              <div>{t('anim.transitions')}: {(sm.transitions ?? []).map((tr) => `${tr.from}→${tr.to}`).join(', ')}</div>
            </div>
          )}
          {sm?.parameters && (
            <div>
              <strong>{t('anim.parameters')}</strong>
              {sm.parameters.map((p) => {
                const value = info?.parameters[p.name];
                return (
                  <div key={p.name} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span>{p.name} ({p.type})</span>
                    {p.type === 'float' && (
                      <input type="range" min={0} max={5} step={0.1} value={typeof value === 'number' ? value : 0}
                        onChange={(e) => setPreview({ params: { [p.name]: Number(e.target.value) } })} />
                    )}
                    {p.type !== 'float' && (
                      <Button onClick={() => setPreview({ params: { [p.name]: value !== true } })}>{String(value ?? false)}</Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
