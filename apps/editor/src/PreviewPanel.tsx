// M15 Live Preview panel: renders the Worker-hosted preview sandbox and
// forwards input to it. Scripts and physics run ONLY in the preview
// Worker (preview-worker.ts); this panel never executes game logic and
// never writes authoritative state — scene edits keep flowing through
// the M0 command pipeline, and the panel merely forwards mirror
// snapshots into the sandbox.
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Button } from '@aether/editor-ui';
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

const BINDINGS: Record<string, string> = {
  KeyW: 'moveForward', ArrowUp: 'moveForward',
  KeyS: 'moveBack', ArrowDown: 'moveBack',
  KeyA: 'moveLeft', ArrowLeft: 'moveLeft',
  KeyD: 'moveRight', ArrowRight: 'moveRight',
  Space: 'jump', ShiftLeft: 'sprint', ShiftRight: 'sprint',
  KeyE: 'interact', KeyF: 'interact', KeyC: 'cameraToggle',
};

interface FrameSummary {
  tick: number;
  objective: string;
  inventory: Record<string, number>;
  playerPos: string;
  errors: { graphId: string; code: string; message: string; nodeId?: string }[];
}

export function PreviewPanel() {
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
    if (!m) { setMessage('先打开场景'); return; }
    baseSceneRef.current = structuredClone(m);
    syncBase();
    const client = ensureClient();
    try {
      await client.start(structuredClone(m));
      setMessage(`预览已启动（计划 v${client.status.planVersion}，Worker 隔离）`);
    } catch (e) {
      setMessage(`启动失败：${e instanceof Error ? e.message : String(e)}`);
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
    if (!client?.isRunning) { setMessage('预览未运行，热重载已忽略'); return; }
    void client.hotReload(graphs).then((report) => {
      setMessage(report.ok
        ? `热重载成功（${source === 'draft' ? '草稿' : '已保存'}，计划 v${report.planVersion}，排队事件 ${report.pendingEventsFlushed}）`
        : `热重载被拒：${report.rejected.map((r) => r.code).join(', ') || report.diagnostics.map((d) => d.graphId).join(', ')}（旧计划继续运行）`);
    }).catch((e) => setMessage(`热重载失败：${e instanceof Error ? e.message : String(e)}`));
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
        {!running && !crashed && <Button onClick={() => void start()} disabled={!mirror}>启动预览</Button>}
        {running && <Button onClick={() => clientRef.current?.stop()}>停止</Button>}
        {st?.state === 'running' && <Button onClick={() => clientRef.current?.pause()}>暂停</Button>}
        {st?.state === 'paused' && <Button onClick={() => clientRef.current?.resume()}>继续</Button>}
        {running && <Button onClick={() => void clientRef.current?.stepOnceAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 })}>单步</Button>}
        {running && <Button onClick={() => void clientRef.current?.restartFresh()}>重启预览</Button>}
        {crashed && <Button onClick={() => void clientRef.current?.recover()}>从检查点恢复</Button>}
        {running && (
          <Button onClick={() => {
            const m = useEditor.getState().mirror;
            if (m) previewBus.emitHotReload((m.settings['graphs'] ?? {}) as Record<string, unknown>, 'saved');
          }}>热重载已保存脚本</Button>
        )}
        <Button onClick={() => setCameraMode(cameraMode === 'game' ? 'overview' : 'game')}>
          {cameraMode === 'game' ? '总览视角' : '游戏视角'}
        </Button>
        <span style={{ fontSize: 12, opacity: 0.8 }}>
          {st ? `状态 ${st.state} · 计划 v${st.planVersion} · tick ${summary?.tick ?? st.tick}` : '未启动'} · 权威修订 {revision}
        </span>
      </div>
      {crashed && (
        <div style={{ background: 'rgba(200,40,40,0.15)', border: '1px solid rgba(200,40,40,0.5)', padding: 6, fontSize: 12 }}>
          预览 Worker 已崩溃（{st?.crashInfo?.message ?? `code ${st?.crashInfo?.code ?? '?'}`}）。编辑器与权威场景不受影响；点「从检查点恢复」回到最后有效版本。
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
        <span>玩家 {summary?.playerPos ?? '-'}</span>
        <span>目标 {summary?.objective || '-'}</span>
        <span>背包 {summary ? Object.entries(summary.inventory).map(([k, v]) => `${k}×${v}`).join(' ') || '空' : '-'}</span>
        <span>操作：点画布后 WASD 移动 · E 互动 · 拖拽转视角 · C 切视角</span>
      </div>
      {st?.lastSwap && (
        <div style={{ fontSize: 12 }}>
          最近切换：{st.lastSwap.ok ? `成功 v${st.lastSwap.planVersion}` : '被拒'}
          {st.lastSwap.migrations.map((m) => ` · ${m.graphId} 迁移[${m.migratedVars.join(',')}] 新增[${m.addedVars.join(',')}] 丢弃[${m.droppedVars.join(',')}]`).join('')}
          {st.lastSwap.rejected.map((r) => ` · 拒绝 ${r.graphId}: ${r.code}`).join('')}
        </div>
      )}
      {summary && summary.errors.length > 0 && (
        <div style={{ fontSize: 12 }}>
          脚本错误（点定位到节点）：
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
      {!sceneId && <div style={{ fontSize: 12 }}>先打开一个场景再启动预览。</div>}
    </div>
  );
}
