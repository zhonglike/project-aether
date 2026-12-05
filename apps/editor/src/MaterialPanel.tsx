// Material editor panel (M33): PBR params, shader graph, preview, diagnostics,
// import/export, procedural AI generation. Edits go through scene.setSetting.
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  MATERIAL_PRESETS, buildMaterial, compileShaderGraph, defaultMaterialDef,
  exportMaterial, generateMaterialFromDescription, importMaterial,
  type MaterialDef, type ShaderNode, type ShaderNodeType,
} from '@aether/renderer';
import {
  Button, SectionTitle, Select, Slider, TextInput, Badge, t, useI18n,
} from '@aether/editor-ui';
import { useEditor } from './store.js';
import { apiClient } from './api.js';

const NODE_TYPES: { type: ShaderNodeType; label: string; inputs: string[] }[] = [
  { type: 'constColor', label: t('ed.materialpanel.956e5f'), inputs: [] },
  { type: 'constFloat', label: t('ed.materialpanel.650043'), inputs: [] },
  { type: 'textureSample', label: t('ed.materialpanel.6ea546'), inputs: [] },
  { type: 'time', label: t('ed.materialpanel.89b4aa'), inputs: [] },
  { type: 'sin', label: 'Sin', inputs: ['in'] },
  { type: 'multiply', label: t('ed.materialpanel.96bcfc'), inputs: ['a', 'b'] },
  { type: 'add', label: t('ed.materialpanel.1bac1c'), inputs: ['a', 'b'] },
  { type: 'mix', label: t('ed.materialpanel.a4a06e'), inputs: ['a', 'b', 't'] },
  { type: 'fresnel', label: t('ed.materialpanel.3d9c40'), inputs: [] },
  { type: 'uvNoise', label: t('ed.materialpanel.2694a6'), inputs: [] },
  { type: 'output', label: t('ed.materialpanel.ded698'), inputs: ['color', 'roughness', 'emissive'] },
];

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
      <span style={{ width: 92, fontSize: 12, color: 'var(--aether-text-muted)', flexShrink: 0 }}>{label}</span>
      {children}
    </div>
  );
}

function MaterialPreview({ def, sceneId }: { def: MaterialDef; sceneId: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [diag, setDiag] = useState<string>('');
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(220, 160, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.debug.onShaderError = (gl, _p, _vs, fs) => {
      setDiag((gl.getShaderInfoLog(fs) ?? 'shader error').split('\n')[0] ?? 'shader error');
    };
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#14161a');
    const camera = new THREE.PerspectiveCamera(40, 220 / 160, 0.1, 50);
    camera.position.set(0, 0.6, 3.2);
    camera.lookAt(0, 0, 0);
    scene.add(new THREE.HemisphereLight('#dfeaff', '#241a12', 0.7));
    const key = new THREE.DirectionalLight('#fff2dd', 2.4);
    key.position.set(2, 3, 2);
    scene.add(key);
    let raf = 0;
    let built: Awaited<ReturnType<typeof buildMaterial>> | null = null;
    void (async () => {
      const resolve = async (assetId: string): Promise<Uint8Array | null> => {
        try {
          const { base64 } = await apiClient.assetBytes(sceneId, assetId);
          const bin = atob(base64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return bytes;
        } catch { return null; }
      };
      built = await buildMaterial(def, resolve);
      if (built.graphErrors.length > 0) {
        setDiag(built.graphErrors.map((e) => `${e.nodeId}: ${e.message}`).join('；'));
      } else {
        setDiag('');
      }
      const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), built.material);
      scene.add(sphere);
      const start = performance.now();
      const loop = () => {
        const t = (performance.now() - start) / 1000;
        sphere.rotation.y = t * 0.5;
        built?.tick(t);
        renderer.render(scene, camera);
        raf = requestAnimationFrame(loop);
      };
      loop();
    })();
    return () => {
      cancelAnimationFrame(raf);
      renderer.dispose();
    };
  }, [def, sceneId]);
  return (
    <div>
      <canvas ref={canvasRef} style={{ width: 220, height: 160, borderRadius: 8, border: '1px solid var(--aether-border)' }} />
      {diag && <div style={{ color: 'var(--aether-danger)', fontSize: 12, marginTop: 4 }}>{diag}</div>}
    </div>
  );
}

export function MaterialPanel() {
  useI18n(); // M35: re-render on locale change
  const s = useEditor();
  const [selected, setSelected] = useState<string>('default');
  const [newName, setNewName] = useState('');
  const [aiDesc, setAiDesc] = useState('');
  const materials: Record<string, MaterialDef> = (s.mirror?.settings['materials'] as Record<string, MaterialDef> | undefined) ?? {};
  const def: MaterialDef = materials[selected] ?? defaultMaterialDef(selected);
  const isSceneMaterial = selected in materials;

  const saveDef = (next: MaterialDef) => {
    const map = { ...materials, [next.name]: next };
    void s.submit('scene.setSetting', { key: 'materials', value: map });
  };

  const patch = (partial: Partial<MaterialDef>) => saveDef({ ...def, ...partial });

  const assignToSelected = () => {
    if (!s.selectedEntityId) return;
    void s.submit('component.set', { entityId: s.selectedEntityId, componentType: 'MeshRenderer', fields: { material: selected } });
  };

  const graph: ShaderNode[] = def.graph?.nodes ?? [];
  const setGraph = (nodes: ShaderNode[]) => patch({ graph: { nodes } });
  const compiled = def.graph ? compileShaderGraph(def.graph) : null;

  return (
    <div>
      <SectionTitle>{t('ed.materialpanel.4e6cca')}</SectionTitle>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Select
          value={selected}
          onChange={setSelected}
          options={[
            ...Object.keys(MATERIAL_PRESETS).map((n) => ({ value: n, label: t('ed.materialpanel.6fbddf', { a0: n }) })),
            ...Object.keys(materials).filter((n) => !(n in MATERIAL_PRESETS)).map((n) => ({ value: n, label: n })),
          ]}
        />
        {isSceneMaterial ? <Badge tone="success">{t('ed.materialpanel.2c815b')}</Badge> : <Badge>{t('ed.materialpanel.91ca81')}</Badge>}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <TextInput value={newName} onChange={setNewName} placeholder={t('ed.materialpanel.0dab7c')} />
        <Button onClick={() => { if (newName) { saveDef(defaultMaterialDef(newName)); setSelected(newName); setNewName(''); } }}>{t('ed.materialpanel.0cda8d')}</Button>
      </div>

      <div style={{ display: 'flex', gap: 16, marginTop: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 260 }}>
          <Row label={t('ed.materialpanel.492150')}>
            <input type="color" value={def.baseColor} onChange={(e) => patch({ baseColor: e.target.value })} style={{ width: 44, height: 26, border: 'none', background: 'none' }} />
            <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>{def.baseColor}</span>
          </Row>
          <Row label={t('ed.materialpanel.b17bed', { a0: def.metalness.toFixed(2) })}>
            <Slider value={def.metalness} min={0} max={1} onChange={(v) => patch({ metalness: v })} />
          </Row>
          <Row label={t('ed.materialpanel.e12390', { a0: def.roughness.toFixed(2) })}>
            <Slider value={def.roughness} min={0} max={1} onChange={(v) => patch({ roughness: v })} />
          </Row>
          <Row label={t('ed.materialpanel.aac623')}>
            <input type="color" value={def.emissive} onChange={(e) => patch({ emissive: e.target.value })} style={{ width: 44, height: 26, border: 'none', background: 'none' }} />
            <Slider value={def.emissiveIntensity} min={0} max={4} onChange={(v) => patch({ emissiveIntensity: v })} />
          </Row>
          <Row label={t('ed.materialpanel.e73733', { a0: def.opacity.toFixed(2) })}>
            <Slider value={def.opacity} min={0} max={1} onChange={(v) => patch({ opacity: v })} />
          </Row>
          <Row label={t('ed.materialpanel.0e11b3')}>
            <Select
              value={def.mapAssetId ?? ''}
              onChange={(v) => patch(v ? { mapAssetId: v } : { mapAssetId: '' })}
              options={[{ value: '', label: t('ed.materialpanel.720777') }, ...s.assets.filter((a) => a.kind === 'image').map((a) => ({ value: a.assetId, label: a.name }))]}
            />
          </Row>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <Button onClick={assignToSelected} disabled={!s.selectedEntityId}>{t('ed.materialpanel.989381')}</Button>
            <Button onClick={() => {
              const blob = new Blob([exportMaterial(def)], { type: 'application/json' });
              const a = document.createElement('a');
              a.href = URL.createObjectURL(blob);
              a.download = `${def.name}.aethermat.json`;
              a.click();
            }}>{t('ed.materialpanel.188896')}</Button>
            <label style={{ display: 'inline-flex' }}>
              <Button onClick={() => document.getElementById('mat-import')?.click()}>{t('ed.materialpanel.60e2bc')}</Button>
              <input
                id="mat-import" type="file" accept=".json" style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void f.text().then((text) => {
                    try {
                      const imported = importMaterial(text);
                      saveDef(imported);
                      setSelected(imported.name);
                    } catch { /* surfaced via toast in store */ }
                  });
                  e.target.value = '';
                }}
              />
            </label>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <TextInput value={aiDesc} onChange={setAiDesc} placeholder={t('ed.materialpanel.67384e')} />
            <Button onClick={() => { if (aiDesc) saveDef(generateMaterialFromDescription(aiDesc, selected)); }}>{t('ed.materialpanel.4aa230')}</Button>
          </div>
        </div>
        {s.sceneId && <MaterialPreview def={def} sceneId={s.sceneId} />}
      </div>

      <SectionTitle>Shader Graph</SectionTitle>
      {compiled && compiled.errors.length > 0 && (
        <div style={{ color: 'var(--aether-danger)', fontSize: 12, marginBottom: 8 }}>
          {compiled.errors.map((e, i) => <div key={i}>{t('ed.materialpanel.e840cd')} {e.nodeId || '—'}：{e.message}</div>)}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {graph.map((node) => (
          <div key={node.id} style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 8 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <Badge>{node.type}</Badge>
              <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>{node.id}</span>
              <span style={{ flex: 1 }} />
              <Button variant="ghost" onClick={() => setGraph(graph.filter((n) => n.id !== node.id))}>{t('ed.materialpanel.3755f5')}</Button>
            </div>
            {node.type === 'constColor' && (
              <Row label={t('ed.materialpanel.8ef488')}>
                <input type="color" value={String(node.params['value'] ?? '#ffffff')} onChange={(e) => setGraph(graph.map((n) => n.id === node.id ? { ...n, params: { ...n.params, value: e.target.value } } : n))} style={{ width: 44, height: 26, border: 'none', background: 'none' }} />
              </Row>
            )}
            {node.type === 'constFloat' && (
              <Row label={t('ed.materialpanel.521523')}>
                <Slider value={typeof node.params['value'] === 'number' ? node.params['value'] : 0} min={0} max={2} onChange={(v) => setGraph(graph.map((n) => n.id === node.id ? { ...n, params: { ...n.params, value: v } } : n))} />
              </Row>
            )}
            {node.type === 'textureSample' && (
              <Row label={t('ed.materialpanel.458bc3')}>
                <Select
                  value={String(node.params['assetId'] ?? '')}
                  onChange={(v) => setGraph(graph.map((n) => n.id === node.id ? { ...n, params: { ...n.params, assetId: v } } : n))}
                  options={[{ value: '', label: t('ed.materialpanel.e4f57f') }, ...s.assets.filter((a) => a.kind === 'image').map((a) => ({ value: a.assetId, label: a.name }))]}
                />
              </Row>
            )}
            {(NODE_TYPES.find((t) => t.type === node.type)?.inputs ?? []).map((port) => (
              <Row key={port} label={t('ed.materialpanel.b1e064', { a0: port })}>
                <Select
                  value={node.inputs[port] ?? ''}
                  onChange={(v) => setGraph(graph.map((n) => n.id === node.id ? { ...n, inputs: { ...n.inputs, ...(v ? { [port]: v } : {}) } } : n))}
                  options={[{ value: '', label: t('ed.materialpanel.f2f3e9') }, ...graph.filter((n) => n.id !== node.id && n.type !== 'output').map((n) => ({ value: n.id, label: `${n.id} (${n.type})` }))]}
                />
              </Row>
            ))}
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        {NODE_TYPES.map((t) => (
          <Button key={t.type} onClick={() => {
            const id = `${t.type}-${graph.length + 1}`;
            setGraph([...graph, { id, type: t.type, params: t.type === 'constColor' ? { value: '#ffffff' } : t.type === 'constFloat' ? { value: 0.5 } : {}, inputs: {} }]);
          }}>+ {t.label}</Button>
        ))}
      </div>
    </div>
  );
}
