// 3D viewport: ThreeBackend + orbit editor camera + picking + stats.
import { useEffect, useRef, useState } from 'react';
import { t, useI18n } from '@aether/editor-ui';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { compose, hasShear } from './transformMath.js';
import { entityTransform, type TransformValue } from './store.js';
import { ThreeBackend, type RenderStats } from '@aether/renderer';
import { useEditor } from './store.js';
import { apiClient } from './api.js';
import { VIEWPORT_KEY_ACTIONS } from './shortcutsCatalog.js';

export function Viewport() {
  useI18n(); // M35: re-render on locale change
  useI18n();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const backendRef = useRef<ThreeBackend | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const gizmoRef = useRef<TransformControls | null>(null);
  const proxyRef = useRef<THREE.Object3D | null>(null);
  const dragStart = useRef<{ proxyMatrix: THREE.Matrix4; worlds: Map<string, THREE.Matrix4> } | null>(null);
  const [boxRect, setBoxRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const boxStart = useRef<{ x: number; y: number } | null>(null);
  const [stats, setStats] = useState<RenderStats | null>(null);
  const mirror = useEditor((s) => s.mirror);
  const sceneId = useEditor((s) => s.sceneId);
  const selectEntity = useEditor((s) => s.selectEntity);
  const assetCache = useRef(new Map<string, Uint8Array>());

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const backend = new ThreeBackend();
    backendRef.current = backend;
    // G3: animation panel bridge (read-only info + local preview control).
    (window as unknown as Record<string, unknown>)['__aetherAnimation'] = {
      info: (entityId: string) => backend.animationInfo(entityId),
      setPreview: (entityId: string, preview: unknown) => backend.setAnimationPreview(entityId, preview as never),
      stats: () => backend.animationStats(),
    };
    // G2: 2D panel bridge (info/stats + local camera override + sprite preview).
    (window as unknown as Record<string, unknown>)['__aetherTwoD'] = {
      info: (entityId: string) => backend.twoDInfo(entityId),
      setSpritePreview: (entityId: string, preview: unknown) => backend.setSpritePreview(entityId, preview as never),
      stats: () => backend.twoDStats(),
      setCameraOverride: (override: unknown) => backend.setTwoDCameraOverride(override as never),
      active: () => backend.twoDActive(),
      cameraState: () => backend.twoDCameraState(),
    };
    let raf = 0;
    let disposed = false;
    void (async () => {
      await backend.init(canvas);
      const cam = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 500);
      cam.position.set(7, 6, 9);
      backend.editorCamera = cam;
      const controls = new OrbitControls(cam, canvas);
      controlsRef.current = controls;
      controls.target.set(0, 0.5, 0);
      // Deep-link camera override (screenshots / shared views): ?cam=x,y,z&target=x,y,z
      const qs = new URLSearchParams(location.search);
      const parseVec = (v: string | null) => {
        if (!v) return null;
        const parts = v.split(',').map(Number);
        return parts.length === 3 && parts.every((n) => Number.isFinite(n)) ? parts : null;
      };
      const camPos = parseVec(qs.get('cam'));
      const camTarget = parseVec(qs.get('target'));
      if (camPos) cam.position.set(camPos[0]!, camPos[1]!, camPos[2]!);
      if (camTarget) controls.target.set(camTarget[0]!, camTarget[1]!, camTarget[2]!);
      controls.enableDamping = true;
      // G2: 2D viewport navigation — wheel zooms, Alt/middle-drag pans
      // (writes the local camera override; never scene data).
      const onWheel2D = (ev: WheelEvent) => {
        if (!backend.twoDActive()) return;
        ev.preventDefault();
        const cam = backend.twoDCameraState();
        const zoom = Math.min(16, Math.max(0.1, cam.zoom * Math.exp(-ev.deltaY * 0.0012)));
        backend.setTwoDCameraOverride({ x: cam.x, y: cam.y, zoom, viewHeight: cam.viewHeight });
      };
      let panStart: { px: number; py: number; camX: number; camY: number; wpp: number } | null = null;
      const onPointerDown2D = (ev: PointerEvent) => {
        if (!backend.twoDActive()) return;
        if (!(ev.button === 1 || (ev.button === 0 && ev.altKey))) return;
        const cam = backend.twoDCameraState();
        panStart = {
          px: ev.clientX, py: ev.clientY, camX: cam.x, camY: cam.y,
          wpp: (cam.viewHeight / cam.zoom) / Math.max(1, canvas.clientHeight),
        };
        canvas.setPointerCapture(ev.pointerId);
      };
      const onPointerMove2D = (ev: PointerEvent) => {
        if (!panStart) return;
        const cam = backend.twoDCameraState();
        backend.setTwoDCameraOverride({
          x: panStart.camX - (ev.clientX - panStart.px) * panStart.wpp,
          y: panStart.camY + (ev.clientY - panStart.py) * panStart.wpp,
          zoom: cam.zoom, viewHeight: cam.viewHeight,
        });
      };
      const onPointerUp2D = () => { panStart = null; };
      canvas.addEventListener('wheel', onWheel2D, { passive: false });
      canvas.addEventListener('pointerdown', onPointerDown2D);
      canvas.addEventListener('pointermove', onPointerMove2D);
      canvas.addEventListener('pointerup', onPointerUp2D);
      // M9 gizmo: TransformControls on a proxy at the selection centroid.
      // Drag = local preview only; release commits one transaction; Esc cancels.
      const proxy = new THREE.Object3D();
      proxyRef.current = proxy;
      backend.threeScene.add(proxy);
      const gizmo = new TransformControls(cam, canvas);
      gizmoRef.current = gizmo;
      backend.threeScene.add(gizmo.getHelper());
      gizmo.setSpace('world');
      const computePreview = (): Record<string, TransformValue> | null => {
        const start = dragStart.current;
        if (!start) return null;
        proxy.updateMatrix();
        const delta = proxy.matrix.clone().multiply(start.proxyMatrix.clone().invert());
        const out: Record<string, TransformValue> = {};
        const tmpM = new THREE.Matrix4();
        const pos = new THREE.Vector3(); const quat = new THREE.Quaternion(); const scl = new THREE.Vector3();
        for (const [id, world0] of start.worlds) {
          const obj = backend.entityObject(id);
          if (!obj) continue;
          const world = delta.clone().multiply(world0);
          const parentWorld = obj.parent && obj.parent !== backend.threeScene
            ? (obj.parent.updateWorldMatrix(true, false), obj.parent.matrixWorld.clone())
            : new THREE.Matrix4();
          tmpM.copy(parentWorld.invert()).multiply(world);
          tmpM.decompose(pos, quat, scl);
          const eul = new THREE.Euler().setFromQuaternion(quat, 'XYZ');
          out[id] = {
            position: { x: pos.x, y: pos.y, z: pos.z },
            rotation: { x: THREE.MathUtils.radToDeg(eul.x), y: THREE.MathUtils.radToDeg(eul.y), z: THREE.MathUtils.radToDeg(eul.z) },
            scale: { x: scl.x, y: scl.y, z: scl.z },
          };
        }
        return out;
      };
      gizmo.addEventListener('dragging-changed', (ev) => {
        const dragging = Boolean((ev as unknown as { value: boolean }).value);
        controls.enabled = !dragging && !useEditor.getState().brush.enabled && !useEditor.getState().worldTool.tool;
        const st = useEditor.getState();
        if (dragging) {
          const worlds = new Map<string, THREE.Matrix4>();
          for (const id of st.selectedIds) {
            const obj = backend.entityObject(id);
            if (obj) { obj.updateWorldMatrix(true, false); worlds.set(id, obj.matrixWorld.clone()); }
          }
          proxy.updateMatrix();
          dragStart.current = { proxyMatrix: proxy.matrix.clone(), worlds };
          st.beginGizmo();
        } else if (dragStart.current) {
          const preview = computePreview();
          dragStart.current = null;
          if (preview && Object.keys(preview).length > 0) {
            st.updateGizmo(preview);
            void st.commitGizmo();
          } else {
            st.cancelGizmo();
          }
          backend.setPreviewTransforms(null);
        }
      });
      gizmo.addEventListener('objectChange', () => {
        if (!dragStart.current) return;
        const preview = computePreview();
        if (!preview) return;
        useEditor.getState().updateGizmo(preview);
        const sheared = Object.values(preview).some((tv) => hasShear(compose(tv)));
        useEditor.setState({ gizmoWarning: sheared ? t('ed.viewport.0d3a3c') : null });
        backend.setPreviewTransforms(new Map(Object.entries(preview)));
      });
      const resize = () => {
        const parent = canvas.parentElement;
        if (parent) backend.resize(parent.clientWidth, parent.clientHeight);
      };
      resize();
      const ro = new ResizeObserver(resize);
      if (canvas.parentElement) ro.observe(canvas.parentElement);
      let lastStats = 0;
      let wasTwoD = false;
      const loop = () => {
        if (disposed) return;
        // G2: in 2D scenes the ortho camera owns the view; orbit off.
        const twoD = backend.twoDActive();
        if (twoD) controls.enabled = false;
        else if (wasTwoD) controls.enabled = true;
        wasTwoD = twoD;
        controls.update();
        backend.render();
        const now = performance.now();
        if (now - lastStats > 500) {
          lastStats = now;
          setStats(backend.stats());
        }
        raf = requestAnimationFrame(loop);
      };
      loop();
      (backend as unknown as { __cleanup?: () => void }).__cleanup = () => {
        ro.disconnect();
        gizmo.dispose();
        controls.dispose();
        canvas.removeEventListener('wheel', onWheel2D);
        canvas.removeEventListener('pointerdown', onPointerDown2D);
        canvas.removeEventListener('pointermove', onPointerMove2D);
        canvas.removeEventListener('pointerup', onPointerUp2D);
      };
    })();
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      (backend as unknown as { __cleanup?: () => void }).__cleanup?.();
      backend.dispose();
      backendRef.current = null;
    };
  }, []);

  useEffect(() => {
    const backend = backendRef.current;
    if (!backend || !mirror || !sceneId) return;
    const resolve = async (assetId: string): Promise<Uint8Array | null> => {
      const cached = assetCache.current.get(assetId);
      if (cached) return cached;
      try {
        const { base64 } = await apiClient.assetBytes(sceneId, assetId);
        const bin = atob(base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        assetCache.current.set(assetId, bytes);
        return bytes;
      } catch {
        return null;
      }
    };
    void backend.syncScene(mirror, resolve);
  }, [mirror, sceneId]);

  const selectedIds = useEditor((s) => s.selectedIds);
  const hiddenLayers = useEditor((s) => s.hiddenLayers);
  useEffect(() => { backendRef.current?.setHiddenLayers(hiddenLayers); }, [hiddenLayers, mirror]);
  const gizmoMode = useEditor((s) => s.gizmoMode);
  const gizmoSpace = useEditor((s) => s.gizmoSpace);
  const gizmoPivot = useEditor((s) => s.gizmoPivot);
  const gizmoWarning = useEditor((s) => s.gizmoWarning);
  const snap = useEditor((s) => s.snap);
  const mode = useEditor((s) => s.mode);
  useEffect(() => {
    const backend = backendRef.current;
    const gizmo = gizmoRef.current;
    const proxy = proxyRef.current;
    if (!backend || !gizmo || !proxy) return;
    backend.setSelection(selectedIds);
    if (selectedIds.length === 0 || mode === 'player') { gizmo.detach(); return; }
    const center = new THREE.Vector3();
    let n = 0;
    for (const id of selectedIds) {
      const obj = backend.entityObject(id);
      if (obj) { const v = new THREE.Vector3(); obj.getWorldPosition(v); center.add(v); n++; }
    }
    if (n === 0) { gizmo.detach(); return; }
    center.divideScalar(n);
    if (gizmoPivot === 'pivot') {
      const primary = selectedIds[selectedIds.length - 1];
      const obj = primary ? backend.entityObject(primary) : null;
      if (obj) obj.getWorldPosition(center);
    }
    proxy.position.copy(center);
    proxy.quaternion.identity();
    proxy.scale.set(1, 1, 1);
    proxy.updateMatrix();
    gizmo.attach(proxy);
    gizmo.setMode(gizmoMode);
    gizmo.translationSnap = snap.enabled ? snap.grid : null;
    gizmo.space = gizmoSpace;
    gizmo.rotationSnap = snap.enabled ? THREE.MathUtils.degToRad(snap.angle) : null;
    gizmo.scaleSnap = snap.enabled ? snap.scale : null;
  }, [selectedIds, gizmoMode, gizmoSpace, gizmoPivot, snap, mode, mirror]);

  // Keyboard: W/E/R gizmo mode, Esc cancel drag, F focus selection.
  // Dispatch table is the F3 catalog (shortcutsCatalog.ts) — the
  // cheatsheet renders the same constants.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const st = useEditor.getState();
      const action = VIEWPORT_KEY_ACTIONS[e.key.toLowerCase()];
      if (action === 'viewport.cancelDrag' && dragStart.current) {
        dragStart.current = null;
        st.cancelGizmo();
        backendRef.current?.setPreviewTransforms(null);
        const proxy = proxyRef.current;
        const gizmo = gizmoRef.current;
        if (proxy && gizmo) { gizmo.detach(); gizmo.attach(proxy); }
        return;
      }
      if (action === 'gizmo.translate') st.setGizmoMode('translate');
      else if (action === 'gizmo.rotate') st.setGizmoMode('rotate');
      else if (action === 'gizmo.scale') st.setGizmoMode('scale');
      else if (action === 'viewport.focusSelection' && st.selectedIds.length > 0) {
        const backend = backendRef.current;
        const controls = controlsRef.current;
        if (backend && controls) {
          const center = new THREE.Vector3(); let n = 0;
          for (const id of st.selectedIds) {
            const obj = backend.entityObject(id);
            if (obj) { const v = new THREE.Vector3(); obj.getWorldPosition(v); center.add(v); n++; }
          }
          if (n > 0) controls.target.copy(center.divideScalar(n));
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const backend = backendRef.current;
    const canvas = canvasRef.current;
    if (!backend || !canvas) return;
    if (useEditor.getState().brush.enabled) return; // brushing handles pointer
    const rect = canvas.getBoundingClientRect();
    const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    // M3: world builder path tools collect terrain points on click
    if (useEditor.getState().worldTool.tool) {
      const hit = backend.pickPoint(ndcX, ndcY);
      if (hit) useEditor.getState().addWorldPoint({ x: hit.point.x, z: hit.point.z });
      return;
    }
    if (dragStart.current) return;
    const id = backend.pick(ndcX, ndcY);
    if (id) selectEntity(id, e.ctrlKey || e.metaKey);
    else if (!e.ctrlKey && !e.metaKey) selectEntity(null);
  };

  const brushing = useRef(false);
  const lastBrushAt = useRef(0);
  const brush = useEditor((s) => s.brush);
  const worldToolKind = useEditor((s) => s.worldTool.tool);

  useEffect(() => {
    if (controlsRef.current) controlsRef.current.enabled = !brush.enabled && !worldToolKind;
  }, [brush.enabled, worldToolKind]);

  const applyBrushAt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const backend = backendRef.current;
    const canvas = canvasRef.current;
    if (!backend || !canvas) return;
    const now = performance.now();
    if (now - lastBrushAt.current < 110) return;
    lastBrushAt.current = now;
    const rect = canvas.getBoundingClientRect();
    const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    const hit = backend.pickPoint(ndcX, ndcY);
    if (!hit || !hit.terrain) return;
    const b = useEditor.getState().brush;
    const submit = useEditor.getState().submit;
    if (b.painting) {
      void submit('terrain.paint', { layer: b.paintLayer, cx: hit.point.x, cz: hit.point.z, radius: b.radius, strength: Math.min(1, b.strength / 5) });
    } else {
      void submit('terrain.brush', { mode: b.mode, cx: hit.point.x, cz: hit.point.z, radius: b.radius, strength: b.strength });
    }
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (useEditor.getState().brush.enabled) {
      brushing.current = true;
      lastBrushAt.current = 0;
      applyBrushAt(e);
      return;
    }
    // Shift+drag: box select (M9).
    if (e.shiftKey && !useEditor.getState().worldTool.tool) {
      const rect = canvasRef.current!.getBoundingClientRect();
      boxStart.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      setBoxRect({ x0: boxStart.current.x, y0: boxStart.current.y, x1: boxStart.current.x, y1: boxStart.current.y });
      if (controlsRef.current) controlsRef.current.enabled = false;
    }
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (brushing.current) applyBrushAt(e);
    if (boxStart.current) {
      const rect = canvasRef.current!.getBoundingClientRect();
      setBoxRect({ x0: boxStart.current.x, y0: boxStart.current.y, x1: e.clientX - rect.left, y1: e.clientY - rect.top });
    }
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    brushing.current = false;
    if (boxStart.current && boxRect) {
      const backend = backendRef.current;
      const rect = canvasRef.current!.getBoundingClientRect();
      if (backend) {
        const toNdc = (x: number, y: number) => ({ x: (x / rect.width) * 2 - 1, y: -((y / rect.height) * 2 - 1) });
        const a = toNdc(boxRect.x0, boxRect.y0);
        const b = toNdc(boxRect.x1, boxRect.y1);
        const ids = backend.pickRect(a.x, a.y, b.x, b.y);
        const st = useEditor.getState();
        st.setSelection(e.ctrlKey || e.metaKey ? [...new Set([...st.selectedIds, ...ids])] : ids);
      }
      boxStart.current = null;
      setBoxRect(null);
      if (controlsRef.current) controlsRef.current.enabled = true;
    }
  };

  return (
    <div style={{ position: 'relative', flex: 1, minHeight: 240, background: '#101318' }}>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={t('ed.localization.viewportLabel')}
        tabIndex={0}
        onClick={onClick}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
        style={{ width: '100%', height: '100%', display: 'block', cursor: brush.enabled ? 'crosshair' : 'default', touchAction: brush.enabled ? 'none' : 'auto' }}
      />
      {boxRect && (
        <div style={{
          position: 'absolute',
          left: Math.min(boxRect.x0, boxRect.x1), top: Math.min(boxRect.y0, boxRect.y1),
          width: Math.abs(boxRect.x1 - boxRect.x0), height: Math.abs(boxRect.y1 - boxRect.y0),
          border: '1px solid #ffb020', background: 'rgba(255,176,32,0.12)', pointerEvents: 'none',
        }} />
      )}
      {mode === 'developer' && mirror && (
        <div style={{
          position: 'absolute', left: 8, bottom: 8, display: 'flex', gap: 4,
          background: 'rgba(10,10,10,0.65)', padding: 4, borderRadius: 6,
        }}>
          {(['translate', 'rotate', 'scale'] as const).map((m) => (
            <button key={m} onClick={() => useEditor.getState().setGizmoMode(m)}
              style={{
                fontSize: 11, padding: '3px 8px', borderRadius: 4, cursor: 'pointer',
                border: '1px solid ' + (gizmoMode === m ? '#ffb020' : '#444'),
                background: gizmoMode === m ? 'rgba(255,176,32,0.2)' : 'transparent', color: '#e8e8e8',
              }}>
              {m === 'translate' ? t('ed.viewport.2b4035') : m === 'rotate' ? t('ed.viewport.bb2cf2') : t('ed.viewport.da648a')}
            </button>
          ))}
          <span style={{ fontSize: 11, color: '#a3a3a3', alignSelf: 'center', marginLeft: 4 }}>
            {t('ed.viewport.f24ddc')}  {selectedIds.length} {t('ed.viewport.76189e')}
          </span>
        </div>
      )}
      {mode === 'developer' && mirror && selectedIds.length > 0 && (
        <div style={{
          position: 'absolute', right: 8, bottom: 8, display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap',
          background: 'rgba(10,10,10,0.65)', padding: 4, borderRadius: 6, maxWidth: 460,
        }}>
          <button style={{ fontSize: 11, padding: '3px 8px', borderRadius: 4, cursor: 'pointer', border: '1px solid #444', background: 'transparent', color: '#e8e8e8' }}
            onClick={() => void useEditor.getState().duplicateSelected()}>{t('ed.viewport.4edd1d')}</button>
          <button style={{ fontSize: 11, padding: '3px 8px', borderRadius: 4, cursor: 'pointer', border: '1px solid #444', background: 'transparent', color: '#e8e8e8' }}
            onClick={() => void useEditor.getState().deleteSelected()}>{t('ed.viewport.3755f5')}</button>
          {(['x', 'y', 'z'] as const).map((axis) => (
            <span key={axis} style={{ display: 'flex', gap: 2, alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: '#a3a3a3' }}>{axis.toUpperCase()}</span>
              {(['min', 'center', 'max'] as const).map((m) => (
                <button key={m} title={t('ed.viewport.87b3d3', { a0: axis, a1: m })} disabled={selectedIds.length < 2}
                  style={{ fontSize: 11, padding: '3px 5px', borderRadius: 4, cursor: 'pointer', border: '1px solid #444', background: 'transparent', color: '#e8e8e8' }}
                  onClick={() => void useEditor.getState().alignSelected(axis, m)}>
                  {m === 'min' ? '◧' : m === 'center' ? '◩' : '◨'}
                </button>
              ))}
            </span>
          ))}
          <label style={{ fontSize: 11, color: '#e8e8e8', display: 'flex', gap: 3, alignItems: 'center' }}>
            <input type="checkbox" checked={snap.enabled} onChange={(e) => useEditor.getState().setSnap({ enabled: e.target.checked })} />
            {t('ed.viewport.990e5f')}
          </label>
          <input type="number" step="0.1" min="0.05" value={snap.grid} title={t('ed.viewport.979a2f')}
            style={{ width: 52, fontSize: 11, background: 'rgba(255,255,255,0.08)', color: '#e8e8e8', border: '1px solid #444', borderRadius: 4, padding: '2px 4px' }}
            onChange={(e) => useEditor.getState().setSnap({ grid: Math.max(0.05, Number(e.target.value) || 0.5) })} />
          <input type="number" step="1" min="1" value={snap.angle} title={t('ed.viewport.3a8fc7')}
            style={{ width: 44, fontSize: 11, background: 'rgba(255,255,255,0.08)', color: '#e8e8e8', border: '1px solid #444', borderRadius: 4, padding: '2px 4px' }}
            onChange={(e) => useEditor.getState().setSnap({ angle: Math.max(1, Number(e.target.value) || 15) })} />
        </div>
      )}
      {brush.enabled && (
        <div style={{
          position: 'absolute', right: 8, top: 8, fontSize: 11, color: '#d8d8d8',
          background: 'rgba(10,10,10,0.65)', padding: '4px 8px', borderRadius: 6,
        }}>
          {t('ed.viewport.981f79')}{brush.painting ? t('ed.viewport.d08839', { a0: brush.paintLayer }) : brush.mode} {t('ed.viewport.d5e686')} {brush.radius}{t('ed.viewport.f4d7e3')}
        </div>
      )}
      {stats && (
        <div data-testid="viewport-stats" style={{
          position: 'absolute', left: 8, top: 8, fontSize: 11, color: '#a3a3a3',
          background: 'rgba(10,10,10,0.65)', padding: '4px 8px', borderRadius: 6, fontFamily: 'ui-monospace, monospace',
        }}>
          {stats.fps} fps · {stats.frameMs} ms · {stats.drawCalls} draws · {stats.triangles} tris · {stats.entities} entities
          <br />quality {stats.qualityPreset} · pr {stats.pixelRatio} · shadow {stats.shadowsEnabled ? stats.shadowMapSize : 'off'} · tex {(stats.textureMemoryBytes / 1048576).toFixed(1)} MiB · {stats.textures} textures
        </div>
      )}
      {!mirror && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#6b6b6b', fontSize: 13 }}>
          {t('ed.viewport.9ae80f')}
        </div>
      )}
    </div>
  );
}
