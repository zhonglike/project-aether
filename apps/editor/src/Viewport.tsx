// 3D viewport: ThreeBackend + orbit editor camera + picking + stats.
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ThreeBackend, type RenderStats } from '@aether/renderer';
import { useEditor } from './store.js';
import { apiClient } from './api.js';

export function Viewport() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const backendRef = useRef<ThreeBackend | null>(null);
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
    let raf = 0;
    let disposed = false;
    void (async () => {
      await backend.init(canvas);
      const cam = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 500);
      cam.position.set(7, 6, 9);
      backend.editorCamera = cam;
      const controls = new OrbitControls(cam, canvas);
      controls.target.set(0, 0.5, 0);
      controls.enableDamping = true;
      const resize = () => {
        const parent = canvas.parentElement;
        if (parent) backend.resize(parent.clientWidth, parent.clientHeight);
      };
      resize();
      const ro = new ResizeObserver(resize);
      if (canvas.parentElement) ro.observe(canvas.parentElement);
      let lastStats = 0;
      const loop = () => {
        if (disposed) return;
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
        controls.dispose();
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

  const onClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const backend = backendRef.current;
    const canvas = canvasRef.current;
    if (!backend || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    const id = backend.pick(ndcX, ndcY);
    if (id) selectEntity(id);
  };

  return (
    <div style={{ position: 'relative', flex: 1, minHeight: 240, background: '#101318' }}>
      <canvas ref={canvasRef} onClick={onClick} style={{ width: '100%', height: '100%', display: 'block' }} />
      {stats && (
        <div style={{
          position: 'absolute', left: 8, top: 8, fontSize: 11, color: '#a3a3a3',
          background: 'rgba(10,10,10,0.65)', padding: '4px 8px', borderRadius: 6, fontFamily: 'ui-monospace, monospace',
        }}>
          {stats.fps} fps · {stats.frameMs} ms · {stats.drawCalls} draws · {stats.triangles} tris · {stats.entities} entities
        </div>
      )}
      {!mirror && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#6b6b6b', fontSize: 13 }}>
          打开场景后显示 3D 视口
        </div>
      )}
    </div>
  );
}
