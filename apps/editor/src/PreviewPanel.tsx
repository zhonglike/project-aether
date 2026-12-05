// M15 Live Preview panel: renders the Worker-hosted preview sandbox and
// forwards input to it. Scripts and physics run ONLY in the preview
// Worker (preview-worker.ts); this panel never executes game logic and
// never writes authoritative state — scene edits keep flowing through
// the M0 command pipeline, and the panel merely forwards mirror
// snapshots into the sandbox.
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  Button, t, useI18n,
} from '@aether/editor-ui';
import { ThreeBackend } from '@aether/renderer';
import {
  PreviewClient,
  type PreviewFrame, type PreviewInput, type PreviewStatus,
} from '@aether/preview';
import type { SceneData } from '@aether/engine-core';
import { useEditor } from './store.js';
import { apiClient } from './api.js';
import { createBrowserPreviewTransport } from './previewTransport.js';
import { previewBus } from './previewBus.js';
import { PREVIEW_BINDINGS as BINDINGS } from './shortcutsCatalog.js';

interface FrameSummary {
  tick: number;
  objective: string;
  inventory: Record<string, number>;
  playerPos: string;
  errors: { graphId: string; code: string; message: string; nodeId?: string }[];
}

export function PreviewPanel() {
  useI18n(); // M35: re-render on locale change
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const backendRef = useRef<ThreeBackend | null>(null);
  const clientRef = useRef<PreviewClient | null>(null);
  const baseSceneRef = useRef<SceneData | null>(null);
  const frameRef = useRef<PreviewFrame | null>(null);
  const syncingRef = useRef(false);
  const syncQueuedRef = useRef(false);
  const keysRef = useRef({ held: new Set<string>(), pressed: new Set<string>(), lookYaw: 0, lookPitch: 0 });
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const awaitingRef = useRef(false);
  const assetCache = useRef(new Map<string, Uint8Array>());
  const [status, setStatus] = useState<PreviewStatus | null>(null);
  const [summary, setSummary] = useState<FrameSummary | null>(null);
  const [cameraMode, setCameraMode] = useState<'game' | 'overview'>('game');
  const [message, setMessage] = useState('');
  const mirror = useEditor((s) => s.mirror);
  const sceneId = useEditor((s) => s.sceneId);
  const revision = useEditor((s) => s.revision);
  const cameraModeRef = useRef(cameraMode);
  cameraModeRef.current = cameraMode;

  // Backend init (own canvas; the main Viewport keeps its own).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const backend = new ThreeBackend();
    backendRef.current = backend;
    let raf = 0;
    let disposed = false;
    void (async () => {
      await backend.init(canvas);
      const cam = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 500);
      cam.rotation.order = 'YXZ';
      cam.position.set(7, 6, 9);
      backend.editorCamera = cam;
      let lastRender = 0;
      const loop = (t: number) => {
        if (disposed) return;
        // ~20fps preview render: leaves CPU for the Worker + main viewport.
        if (t - lastRender >= 50) { backend.render(); lastRender = t; }
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    })();
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      backend.dispose();
      backendRef.current = null;
    };
  }, []);

  const resolveAsset = async (assetId: string): Promise<Uint8Array | null> => {
    if (!assetId) return null;
    const sid = useEditor.getState().sceneId;
    if (!sid) return null;
    const cached = assetCache.current.get(assetId);
    if (cached) return cached;
    try {
      const { base64 } = await apiClient.assetBytes(sid, assetId);
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      assetCache.current.set(assetId, bytes);
      return bytes;
    } catch {
      return null;
    }
  };

  // Base scene (editor mirror + player avatar) is synced into the
  // renderer once per mirror change; per-frame updates only move the
  // existing THREE groups (syncScene per frame would rebuild shaders).
  const syncBase = () => {
    const backend = backendRef.current;
    const base = baseSceneRef.current;
    if (!backend || !base) return;
    if (syncingRef.current) { syncQueuedRef.current = true; return; }
    const scene = structuredClone(base);
    if (!scene.entities['__player']) {
      scene.entities['__player'] = {
        id: '__player', name: 'Player', parentId: null, children: [], locked: false, visible: true, tags: [],
        components: {
          Transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          MeshRenderer: { mesh: { assetId: '' }, primitive: 'capsule', material: 'default' },
        },
      } as SceneData['entities'][string];
    }
    syncingRef.current = true;
    void backend.syncScene(scene, resolveAsset).finally(() => {
      syncingRef.current = false;
      if (frameRef.current) applyFrameTransforms(frameRef.current);
      if (syncQueuedRef.current) { syncQueuedRef.current = false; syncBase(); }
    });
  };

  const applyFrameTransforms = (frame: PreviewFrame) => {
    const backend = backendRef.current;
    if (!backend) return;
    let missing = false;
    for (const fe of frame.entities) {
      if (fe.id === '__camera') continue;
      const obj = backend.entityObject(fe.id);
      if (!obj) { missing = true; continue; }
      obj.position.set(fe.position.x, fe.position.y, fe.position.z);
      obj.rotation.set(
        THREE.MathUtils.degToRad(fe.rotation.x),
        THREE.MathUtils.degToRad(fe.rotation.y),
        THREE.MathUtils.degToRad(fe.rotation.z),
      );
      obj.scale.set(fe.scale.x, fe.scale.y, fe.scale.z);
      obj.visible = fe.visible;
    }
    if (missing) syncBase();
    const cam = backend.editorCamera;
    if (cam) {
      if (cameraModeRef.current === 'game' && frame.camera) {
        cam.position.set(frame.camera.position.x, frame.camera.position.y, frame.camera.position.z);
        cam.rotation.set(
          THREE.MathUtils.degToRad(frame.camera.rotationDeg.x),
          THREE.MathUtils.degToRad(frame.camera.rotationDeg.y),
          THREE.MathUtils.degToRad(frame.camera.rotationDeg.z),
        );
      } else {
        cam.position.set(7, 6, 9);
        cam.lookAt(0, 0.5, 0);
      }
    }
  };

  const ensureClient = (): PreviewClient => {
    if (!clientRef.current) {
      const client = new PreviewClient(() => createBrowserPreviewTransport(), { readyTimeoutMs: 30000, reloadTimeoutMs: 30000 });
      client.onStatus((s) => setStatus({ ...s }));
      client.onFrame((f) => {
        frameRef.current = f;
        awaitingRef.current = false;
        applyFrameTransforms(f);
        setSummary({
          tick: f.tick,
          objective: f.objective,
          inventory: f.inventory,
          playerPos: f.player ? `(${f.player.position.x.toFixed(1)}, ${f.player.position.y.toFixed(1)}, ${f.player.position.z.toFixed(1)})` : '-',
          errors: f.scriptReports.flatMap((r) => r.errors.map((e) => ({ graphId: r.graphId, ...e }))),
        });
      });
      clientRef.current = client;
    }
    return clientRef.current;
  };

  const start = async () => {
    const existing = clientRef.current;
    if (existing && (existing.isRunning || existing.status.state === 'starting')) return;
    const m = useEditor.getState().mirror;
    if (!m) { setMessage(t('ed.previewpanel.bb301b')); return; }
    baseSceneRef.current = structuredClone(m);
    syncBase();
    const client = ensureClient();
    try {
      await client.start(structuredClone(m));
      setMessage(t('ed.previewpanel.fd40a8', { a0: client.status.planVersion }));
    } catch (e) {
      setMessage(t('ed.previewpanel.e27856', { a0: e instanceof Error ? e.message : String(e) }));
    }
  };

  // Mirror edits flow into the sandbox as incremental patches.
  useEffect(() => {
    if (!mirror) return;
    baseSceneRef.current = structuredClone(mirror);
    const client = clientRef.current;
    if (client?.isRunning) client.patchScene(mirror);
    syncBase();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mirror]);

  // Hot-reload requests from ScriptPanel (draft or saved).
  useEffect(() => previewBus.onHotReload((graphs, source) => {
    const client = clientRef.current;
    if (!client?.isRunning) { setMessage(t('ed.previewpanel.b45a08')); return; }
    void client.hotReload(graphs).then((report) => {
      setMessage(report.ok
        ? t('ed.previewpanel.2189f6', { a0: source === 'draft' ? t('ed.previewpanel.0f4368') : t('ed.previewpanel.cdfab9'), a1: report.planVersion, a2: report.pendingEventsFlushed })
        : t('ed.previewpanel.88e5af', { a0: report.rejected.map((r) => r.code).join(', ') || report.diagnostics.map((d) => d.graphId).join(', ') }));
    }).catch((e) => setMessage(t('ed.previewpanel.a475d8', { a0: e instanceof Error ? e.message : String(e) })));
  }), []);

  // Input loop: forward held keys / look deltas to the Worker each rAF.
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const client = clientRef.current;
      if (!client?.isRunning || awaitingRef.current) return;
      const k = keysRef.current;
      const input: PreviewInput = {
        held: [...k.held], pressed: [...k.pressed], lookYaw: k.lookYaw, lookPitch: k.lookPitch,
      };
      k.pressed.clear();
      k.lookYaw = 0;
      k.lookPitch = 0;
      awaitingRef.current = true;
      client.step(input);
      // Safety: never wedge the loop if a frame is lost.
      setTimeout(() => { awaitingRef.current = false; }, 250);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, []);

  // Auto-start for deep links / E2E: ?preview=auto
  useEffect(() => {
    if (new URLSearchParams(location.search).get('preview') !== 'auto') return;
    if (!mirror || clientRef.current?.isRunning) return;
    void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mirror]);

  // E2E / automation hooks.
  useEffect(() => {
    const wrap = (a: number) => {
      while (a > Math.PI) a -= Math.PI * 2;
      while (a < -Math.PI) a += Math.PI * 2;
      return a;
    };
    const hooks = {
      start,
      stop: () => clientRef.current?.stop(),
      state: () => ({
        status: clientRef.current?.status ?? null,
        frame: frameRef.current,
        revision: useEditor.getState().revision,
        counters: clientRef.current?.counters ?? null,
      }),
      hotReload: (graphs: Record<string, unknown>) => ensureClient().hotReload(graphs),
      injectCrash: (mode: 'startup' | 'execution' | 'preCommit' | 'postCommit') => clientRef.current?.injectCrash(mode),
      recover: () => ensureClient().recover(),
      step: (input: PreviewInput) => ensureClient().stepAndWait(input),
      walkTo: async (x: number, z: number) => {
        const client = ensureClient();
        let f = frameRef.current!;
        for (let i = 0; i < 60 * 15; i++) {
          const p = f.player!;
          const dx = x - p.position.x, dz = z - p.position.z;
          if (Math.hypot(dx, dz) <= 1.2) return f;
          const lookYaw = wrap(p.yaw - Math.atan2(-dx, -dz));
          for (let attempt = 0; ; attempt++) {
            try {
              f = await client.stepAndWait({ held: ['moveForward'], pressed: [], lookYaw, lookPitch: 0 });
              break;
            } catch (e) {
              if (attempt >= 2) throw e;
            }
          }
        }
        return f;
      },
      interact: () => ensureClient().stepAndWait({ held: [], pressed: ['interact'], lookYaw: 0, lookPitch: 0 }),
      saveGraph: async (graph: Record<string, unknown>) => {
        const r = await useEditor.getState().submit('graph.save', { graphId: graph['graphId'], graph });
        if (r.status === 'committed') {
          const m = useEditor.getState().mirror;
          const graphs = { ...((m?.settings['graphs'] ?? {}) as Record<string, unknown>), [String(graph['graphId'])]: graph };
          previewBus.emitHotReload(graphs, 'saved');
        }
        return r;
      },
    };
    (window as unknown as { __aetherPreview: typeof hooks }).__aetherPreview = hooks;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => { clientRef.current?.stop(); }, []);

  const st = status;
  const crashed = st?.state === 'crashed';
  const running = st?.state === 'running' || st?.state === 'paused';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%' }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {!running && !crashed && <Button onClick={() => void start()} disabled={!mirror}>{t('ed.previewpanel.dcb338')}</Button>}
        {running && <Button onClick={() => clientRef.current?.stop()}>{t('ed.previewpanel.a17f70')}</Button>}
        {st?.state === 'running' && <Button onClick={() => clientRef.current?.pause()}>{t('ed.previewpanel.130448')}</Button>}
        {st?.state === 'paused' && <Button onClick={() => clientRef.current?.resume()}>{t('ed.previewpanel.1fc1af')}</Button>}
        {running && <Button onClick={() => void clientRef.current?.stepOnceAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 })}>{t('ed.previewpanel.175a1d')}</Button>}
        {running && <Button onClick={() => void clientRef.current?.restartFresh()}>{t('ed.previewpanel.4caa11')}</Button>}
        {crashed && <Button onClick={() => void clientRef.current?.recover()}>{t('ed.previewpanel.6ac117')}</Button>}
        {running && (
          <Button onClick={() => {
            const m = useEditor.getState().mirror;
            if (m) previewBus.emitHotReload((m.settings['graphs'] ?? {}) as Record<string, unknown>, 'saved');
          }}>{t('ed.previewpanel.cbf03c')}</Button>
        )}
        <Button onClick={() => setCameraMode(cameraMode === 'game' ? 'overview' : 'game')}>
          {cameraMode === 'game' ? t('ed.previewpanel.229486') : t('ed.previewpanel.68e312')}
        </Button>
        <span style={{ fontSize: 12, opacity: 0.8 }}>
          {st ? t('ed.previewpanel.dede52', { a0: st.state, a1: st.planVersion, a2: summary?.tick ?? st.tick }) : t('ed.previewpanel.5464ac')} {t('ed.previewpanel.66a816')} {revision}
        </span>
      </div>
      {crashed && (
        <div style={{ background: 'rgba(200,40,40,0.15)', border: '1px solid rgba(200,40,40,0.5)', padding: 6, fontSize: 12 }}>
          {t('ed.previewpanel.a97e2e')}{st?.crashInfo?.message ?? `code ${st?.crashInfo?.code ?? '?'}`}{t('ed.previewpanel.85d1f0')}
        </div>
      )}
      {message && <div style={{ fontSize: 12 }}>{message}</div>}
      <div
        tabIndex={0}
        style={{ flex: 1, minHeight: 240, outline: 'none', position: 'relative' }}
        onKeyDown={(e) => {
          const a = BINDINGS[e.code];
          if (!a) return;
          e.preventDefault();
          const k = keysRef.current;
          if (!k.held.has(a)) k.pressed.add(a);
          k.held.add(a);
        }}
        onKeyUp={(e) => {
          const a = BINDINGS[e.code];
          if (a) keysRef.current.held.delete(a);
        }}
        onPointerDown={(e) => { dragRef.current = { x: e.clientX, y: e.clientY }; }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (!d) return;
          keysRef.current.lookYaw += (e.clientX - d.x) * 0.004;
          keysRef.current.lookPitch += (e.clientY - d.y) * 0.004;
          dragRef.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={() => { dragRef.current = null; }}
        onPointerLeave={() => { dragRef.current = null; keysRef.current.held.clear(); }}
      >
        <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
      </div>
      <div style={{ fontSize: 12, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <span>{t('ed.previewpanel.e7c319')} {summary?.playerPos ?? '-'}</span>
        <span>{t('ed.previewpanel.941f08')} {summary?.objective || '-'}</span>
        <span>{t('ed.previewpanel.ff3d08')} {summary ? Object.entries(summary.inventory).map(([k, v]) => `${k}×${v}`).join(' ') || t('ed.previewpanel.empty') : '-'}</span>
        <span>{t('ed.previewpanel.583193')}</span>
      </div>
      {st?.lastSwap && (
        <div style={{ fontSize: 12 }}>
          {t('ed.previewpanel.lastSwap')}{st.lastSwap.ok ? t('ed.previewpanel.338b6d', { a0: st.lastSwap.planVersion }) : t('ed.previewpanel.230c5b')}
          {st.lastSwap.migrations.map((m) => t('ed.previewpanel.4a2457', { a0: m.graphId, a1: m.migratedVars.join(','), a2: m.addedVars.join(','), a3: m.droppedVars.join(',') })).join('')}
          {st.lastSwap.rejected.map((r) => t('ed.previewpanel.245af8', { a0: r.graphId, a1: r.code })).join('')}
        </div>
      )}
      {summary && summary.errors.length > 0 && (
        <div style={{ fontSize: 12 }}>
          {t('ed.previewpanel.00cd21')}
          {summary.errors.map((e, i) => (
            <button
              key={i}
              style={{ marginLeft: 6 }}
              onClick={() => { if (e.nodeId) previewBus.emitSelectNode(e.graphId, e.nodeId); }}
            >
              {e.graphId} {e.code} {e.nodeId ?? ''}
            </button>
          ))}
        </div>
      )}
      {!sceneId && <div style={{ fontSize: 12 }}>{t('ed.previewpanel.218158')}</div>}
    </div>
  );
}
