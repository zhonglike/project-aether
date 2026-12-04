// M14 node-graph editor panel. Edits happen on a local draft; Save submits
// graph.save through the M0 command pipeline (undoable, version bumped by
// core). Compile runs on every draft change — a graph with errors cannot
// be saved, and diagnostics point at the offending node/port.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, Checkbox, NumberInput, SectionTitle, Select, TextInput } from '@aether/editor-ui';
import {
  ALL_CAPABILITIES, NODE_DEFS, NODE_DEF_BY_TYPE, parseGraph, persistenceLabel, searchNodes, serializeGraph,
  type GraphDocument, type NodeCategory,
} from '@aether/scripting';
import { useEditor } from './store.js';
import { previewBus } from './previewBus.js';
import {
  addGroup, addNode, addVariable, compileSummary, connectPorts, createDraftGraph,
  moveNode, removeEdge, removeNode, removeVariable, requiredCapabilities,
  setNodeGroup, setNodeParam, setVariableInitial, togglePermission,
} from './scriptGraph.js';

const CATEGORY_COLORS: Record<string, string> = {
  event: '#b58900', condition: '#268bd2', variable: '#2aa198', function: '#6c71c4',
  loop: '#268bd2', math: '#859900', physics: '#cb4b16', animation: '#d33682',
  npc: '#6c71c4', ui: '#2aa198', input: '#b58900', audio: '#d33682',
  network: '#657b83', debug: '#dc322f', game: '#859900', scene: '#cb4b16',
};

const NODE_W = 190;

interface PendingPort { node: string; port: string; kind: 'in' | 'out' }

export function ScriptPanel() {
  const mirror = useEditor((s) => s.mirror);
  const mode = useEditor((s) => s.mode);
  const st = useEditor;
  const dev = mode === 'developer';

  const savedGraphs = useMemo(() => {
    const raw = (mirror?.settings['graphs'] ?? {}) as Record<string, unknown>;
    const out: Record<string, GraphDocument> = {};
    for (const [id, v] of Object.entries(raw)) {
      const { graph } = parseGraph(v);
      if (graph) out[id] = graph;
    }
    return out;
  }, [mirror]);

  const [draft, setDraft] = useState<GraphDocument | null>(null);
  const [savedVersion, setSavedVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingPort | null>(null);
  const [connectError, setConnectError] = useState('');
  const [addCategory, setAddCategory] = useState<NodeCategory>('event');
  const [addType, setAddType] = useState('event.onStart');
  const [nodeQuery, setNodeQuery] = useState('');
  const [newVarName, setNewVarName] = useState('');
  const [newVarType, setNewVarType] = useState<'number' | 'bool' | 'string' | 'vec3' | 'entity' | 'any'>('number');
  const [importText, setImportText] = useState('');
  const [message, setMessage] = useState('');
  const dragRef = useRef<{ nodeId: string; startX: number; startY: number; nodeX: number; nodeY: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  // Load the first saved graph (or resync after external changes when clean).
  useEffect(() => {
    if (!draft) {
      const first = Object.values(savedGraphs)[0];
      if (first) { setDraft(structuredClone(first)); setSavedVersion(first.version); setDirty(false); }
      return;
    }
    const saved = savedGraphs[draft.graphId];
    if (saved && saved.version !== savedVersion && !dirty) {
      setDraft(structuredClone(saved));
      setSavedVersion(saved.version);
    }
  }, [savedGraphs, draft, savedVersion, dirty]);

  const summary = useMemo(
    () => (draft ? compileSummary(draft, { ...savedGraphs, [draft.graphId]: draft }) : null),
    [draft, savedGraphs],
  );
  const required = useMemo(() => (draft ? requiredCapabilities(draft) : []), [draft]);

  // M15: preview script errors navigate here (graph + node selection).
  useEffect(() => previewBus.onSelectNode((graphId, nodeId) => {
    if (draft?.graphId !== graphId) openGraph(graphId);
    setSelectedNode(nodeId);
  }), [draft, savedGraphs]);

  if (!mirror) return null;

  const update = (g: GraphDocument) => { setDraft(g); setDirty(true); };

  const save = async () => {
    if (!draft || !summary?.ok) return;
    const r = await st.getState().submit('graph.save', { graphId: draft.graphId, graph: draft });
    if (r.status === 'committed') {
      setDirty(false);
      setMessage(`已保存（修订 ${r.revision}，计划 ${summary.planHash?.slice(0, 12)}…）`);
      // M15: saved graphs hot-swap into the running preview (sandbox only).
      previewBus.emitHotReload({ ...savedGraphs, [draft.graphId]: draft }, 'saved');
    } else {
      setMessage(`保存被拒：${r.code} ${r.message ?? ''}`);
    }
  };

  const openGraph = (graphId: string) => {
    const g = savedGraphs[graphId];
    if (g) { setDraft(structuredClone(g)); setSavedVersion(g.version); setDirty(false); setSelectedNode(null); }
  };

  const newGraph = () => {
    const g = createDraftGraph(Object.keys(savedGraphs));
    setDraft(g); setSavedVersion(0); setDirty(true); setSelectedNode(null);
  };

  const duplicateGraph = () => {
    if (!draft) return;
    const id = createDraftGraph(Object.keys(savedGraphs)).graphId;
    update({ ...structuredClone(draft), graphId: id, name: `${draft.name} copy`, version: 1 });
    setSavedVersion(0);
  };

  const deleteGraph = async () => {
    if (!draft) return;
    const r = await st.getState().submit('graph.delete', { graphId: draft.graphId });
    setMessage(r.status === 'committed' ? '已删除图' : `删除被拒：${r.code}`);
    if (r.status === 'committed') { setDraft(null); setDirty(false); }
  };

  const exportGraph = () => {
    if (!draft) return;
    const blob = new Blob([serializeGraph(draft)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${draft.graphId}.graph.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importGraph = () => {
    try {
      const { graph, diagnostics } = parseGraph(JSON.parse(importText));
      if (!graph) { setMessage(`导入失败：${diagnostics.map((d) => d.message).join('; ')}`); return; }
      setDraft(graph); setSavedVersion(savedGraphs[graph.graphId]?.version ?? 0); setDirty(true);
      setImportText('');
      setMessage('已导入为草稿（保存后生效）');
    } catch {
      setMessage('导入失败：JSON 无效');
    }
  };

  const onPortClick = (node: string, port: string, kind: 'in' | 'out') => {
    if (!draft || !dev) return;
    setConnectError('');
    if (!pending) { setPending({ node, port, kind }); return; }
    if (pending.node === node && pending.port === port && pending.kind === kind) { setPending(null); return; }
    const from = pending.kind === 'out' ? pending : { node, port };
    const to = pending.kind === 'out' ? { node, port } : pending;
    if (pending.kind === kind) { setPending({ node, port, kind }); return; }
    const r = connectPorts(draft, from, to);
    if (r.error) setConnectError(r.error);
    else update(r.graph);
    setPending(null);
  };

  const onNodePointerDown = (e: React.PointerEvent, nodeId: string) => {
    setSelectedNode(nodeId);
    if (!dev) return;
    const node = draft?.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    dragRef.current = { nodeId, startX: e.clientX, startY: e.clientY, nodeX: node.x, nodeY: node.y };
  };

  const onCanvasPointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current || !draft) return;
    const { nodeId, startX, startY, nodeX, nodeY } = dragRef.current;
    setDraft(moveNode(draft, nodeId, nodeX + (e.clientX - startX), nodeY + (e.clientY - startY)));
    setDirty(true);
  };

  const nodePos = (id: string) => draft?.nodes.find((n) => n.id === id) ?? { x: 0, y: 0 };
  const portY = (nodeId: string, port: string, kind: 'in' | 'out'): number => {
    const node = draft?.nodes.find((n) => n.id === nodeId);
    const def = node ? NODE_DEF_BY_TYPE.get(node.type) : undefined;
    const ports = kind === 'in' ? def?.inputs ?? [] : def?.outputs ?? [];
    const idx = Math.max(0, ports.findIndex((p) => p.name === port));
    return (node?.y ?? 0) + 34 + idx * 20;
  };

  const categories = [...new Set(NODE_DEFS.map((d) => d.category))];
  const addable = NODE_DEFS.filter((d) => d.category === addCategory);
  const selNode = draft?.nodes.find((n) => n.id === selectedNode) ?? null;
  const selDef = selNode ? NODE_DEF_BY_TYPE.get(selNode.type) : undefined;
  const entities = Object.values(mirror.entities);

  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Select
          value={draft?.graphId ?? ''}
          onChange={(v) => openGraph(v)}
          options={Object.values(savedGraphs).map((g) => ({ value: g.graphId, label: `${g.name} (v${g.version})` }))}
        />
        {dev && <Button onClick={newGraph}>新建图</Button>}
        {dev && draft && <Button onClick={duplicateGraph}>复制</Button>}
        {dev && draft && savedGraphs[draft.graphId] && <Button variant="danger" onClick={() => void deleteGraph()}>删除图</Button>}
        {draft && <Button onClick={exportGraph}>导出 JSON</Button>}
        {dev && draft && (
          <Button disabled={!summary?.ok} onClick={() => previewBus.emitHotReload({ ...savedGraphs, [draft.graphId]: draft }, 'draft')}>
            热重载草稿到预览
          </Button>
        )}
        {dev && draft && (
          <Button variant="primary" disabled={!summary?.ok || !dirty} onClick={() => void save()}>
            保存图（M0 命令）
          </Button>
        )}
        {draft && <Badge tone={summary?.ok ? 'success' : 'danger'}>{summary?.ok ? `编译通过 ${summary.planHash?.slice(0, 10)}` : `编译错误 ${summary?.errors.length ?? 0}`}</Badge>}
        {dirty && <Badge tone="warning">未保存更改</Badge>}
        {draft && <span style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>{draft.graphId} · v{draft.version} · {draft.nodes.length} 节点 · {draft.edges.length} 连线</span>}
      </div>
      {message && <div style={{ marginTop: 8, fontSize: 13 }}>{message}</div>}
      {connectError && <div style={{ marginTop: 8, fontSize: 13, color: 'var(--aether-danger)' }}>{connectError}</div>}

      {!draft ? (
        <div style={{ color: 'var(--aether-text-muted)', marginTop: 12 }}>场景暂无脚本图。点击「新建图」创建。</div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
            <TextInput value={draft.name} onChange={(v) => dev && update({ ...draft, name: v })} placeholder="图名称" />
            <span style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>点击输出端口再点击输入端口连线；点击连线删除；拖动节点标题移动。</span>
          </div>

          <div
            ref={canvasRef}
            onPointerMove={onCanvasPointerMove}
            onPointerUp={() => { dragRef.current = null; }}
            onPointerDown={() => { setSelectedNode(null); setPending(null); }}
            style={{
              position: 'relative', height: 460, marginTop: 10, overflow: 'hidden',
              background: 'var(--aether-input-bg)', border: '1px solid var(--aether-border)', borderRadius: 6,
            }}
          >
            {draft.groups.map((gr) => {
              const ids = (gr['nodeIds'] as string[] | undefined) ?? [];
              const members = ids.map((id) => nodePos(id));
              if (members.length === 0) return null;
              const minX = Math.min(...members.map((m) => m.x)) - 12;
              const minY = Math.min(...members.map((m) => m.y)) - 26;
              const maxX = Math.max(...members.map((m) => m.x)) + NODE_W + 12;
              const maxY = Math.max(...members.map((m) => m.y)) + 120;
              return (
                <div key={gr.id} style={{
                  position: 'absolute', left: minX, top: minY, width: maxX - minX, height: maxY - minY,
                  border: '1px dashed var(--aether-border)', borderRadius: 8, background: 'rgba(128,128,128,0.08)',
                }}>
                  <span style={{ fontSize: 11, color: 'var(--aether-text-muted)', padding: 4 }}>{gr.title}</span>
                </div>
              );
            })}
            <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}>
              {draft.edges.map((e) => {
                const x1 = nodePos(e.from.node).x + NODE_W;
                const y1 = portY(e.from.node, e.from.port, 'out');
                const x2 = nodePos(e.to.node).x;
                const y2 = portY(e.to.node, e.to.port, 'in');
                const mid = Math.max(30, Math.abs(x2 - x1) / 2);
                return (
                  <path
                    key={e.id}
                    d={`M ${x1} ${y1} C ${x1 + mid} ${y1}, ${x2 - mid} ${y2}, ${x2} ${y2}`}
                    fill="none" stroke="var(--aether-text-muted)" strokeWidth={2}
                    style={{ cursor: dev ? 'pointer' : 'default', pointerEvents: 'stroke' }}
                    onPointerDown={(ev) => { ev.stopPropagation(); if (dev) update(removeEdge(draft, e.id)); }}
                  >
                    <title>{`${e.from.node}.${e.from.port} → ${e.to.node}.${e.to.port}（点击删除）`}</title>
                  </path>
                );
              })}
            </svg>
            {draft.nodes.map((n) => {
              const def = NODE_DEF_BY_TYPE.get(n.type);
              const color = CATEGORY_COLORS[def?.category ?? ''] ?? '#888';
              const hasError = summary?.errors.some((d) => d.nodeId === n.id);
              return (
                <div
                  key={n.id}
                  onPointerDown={(e) => { e.stopPropagation(); onNodePointerDown(e, n.id); }}
                  style={{
                    position: 'absolute', left: n.x, top: n.y, width: NODE_W,
                    background: 'var(--aether-panel-bg, var(--aether-input-bg))',
                    border: `1px solid ${hasError ? 'var(--aether-danger)' : selectedNode === n.id ? color : 'var(--aether-border)'}`,
                    borderRadius: 6, fontSize: 12, userSelect: 'none',
                  }}
                >
                  <div style={{ background: color, color: '#fff', padding: '3px 8px', borderRadius: '5px 5px 0 0', cursor: dev ? 'grab' : 'default', whiteSpace: 'nowrap', overflow: 'hidden' }}>
                    {def?.title ?? n.type}
                  </div>
                  <div style={{ padding: '4px 8px', color: 'var(--aether-text-muted)', fontSize: 11 }}>{n.id} · {n.type}</div>
                  {def?.persistence && (
                    <div style={{ padding: '0 8px 4px', fontSize: 11, color: def.persistence === 'persistent' ? 'var(--aether-success, #859900)' : 'var(--aether-warning, #b58900)' }}>
                      {persistenceLabel(def)}{def.external ? ' · 外部副作用（不可回滚）' : ''}
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0 4px 6px' }}>
                    <div>
                      {(def?.inputs ?? []).map((p) => (
                        <div key={p.name} style={{ height: 20, display: 'flex', alignItems: 'center', gap: 4 }}>
                          <button
                            title={`${p.name}: ${p.type}`}
                            onPointerDown={(e) => { e.stopPropagation(); onPortClick(n.id, p.name, 'in'); }}
                            style={{
                              width: 10, height: 10, borderRadius: '50%', padding: 0,
                              background: pending?.node === n.id && pending.port === p.name && pending.kind === 'in' ? color : 'var(--aether-input-bg)',
                              border: `2px solid ${color}`, cursor: 'pointer',
                            }}
                          />
                          <span>{p.name}</span>
                        </div>
                      ))}
                    </div>
                    <div>
                      {(def?.outputs ?? []).map((p) => (
                        <div key={p.name} style={{ height: 20, display: 'flex', alignItems: 'center', gap: 4, justifyContent: 'flex-end' }}>
                          <span>{p.name}</span>
                          <button
                            title={`${p.name}: ${p.type}`}
                            onPointerDown={(e) => { e.stopPropagation(); onPortClick(n.id, p.name, 'out'); }}
                            style={{
                              width: 10, height: 10, borderRadius: '50%', padding: 0,
                              background: pending?.node === n.id && pending.port === p.name && pending.kind === 'out' ? color : 'var(--aether-input-bg)',
                              border: `2px solid ${color}`, cursor: 'pointer',
                            }}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {dev && (
            <div style={{ marginTop: 10 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12 }}>搜索节点</span>
                <span data-testid="node-search"><TextInput value={nodeQuery} onChange={setNodeQuery} placeholder="名称 / 分类 / 关键词，如 sfx、quest、audio" /></span>
                <Select value={addCategory} onChange={(v) => { setAddCategory(v as NodeCategory); setAddType(NODE_DEFS.find((d) => d.category === v)?.type ?? ''); }} options={categories.map((c) => ({ value: c, label: c }))} />
                <Select value={addType} onChange={setAddType} options={addable.map((d) => ({ value: d.type, label: `${d.title} (${d.type})` }))} />
                <Button onClick={() => update(addNode(draft, addType))}>添加节点</Button>
                <Button onClick={() => update(addGroup(draft, `注释组 ${draft.groups.length + 1}`, selectedNode ? [selectedNode] : []))}>添加注释组</Button>
              </div>
              {nodeQuery.trim() && (
                <div data-testid="node-search-results" style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
                  {searchNodes(nodeQuery, { permissions: draft.permissions, limit: 12 }).map((r) => (
                    <div key={r.def.type} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                      <Button
                        onClick={() => {
                          let g = addNode(draft, r.def.type);
                          if (!r.permissionOk && r.missingCapability) {
                            g = { ...g, permissions: [...new Set([...g.permissions, r.missingCapability])].sort() };
                            setMessage(`已插入 ${r.def.title}，并添加所需权限 ${r.missingCapability}（保存时生效）`);
                          }
                          update(g);
                        }}
                      >插入</Button>
                      <span>{r.def.title}</span>
                      <span style={{ color: 'var(--aether-text-muted)' }}>{r.def.type} · {r.def.category}</span>
                      {r.permissionOk ? <Badge>可用</Badge> : <Badge tone="warning">需权限 {r.missingCapability}</Badge>}
                      {r.def.description && <span style={{ color: 'var(--aether-text-muted)' }}>{r.def.description}</span>}
                    </div>
                  ))}
                  {searchNodes(nodeQuery, { permissions: draft.permissions }).length === 0 && (
                    <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>无匹配节点（注册表共 {NODE_DEFS.length} 个）</div>
                  )}
                </div>
              )}
            </div>
          )}

          {selNode && selDef && (
            <div style={{ marginTop: 12, border: '1px solid var(--aether-border)', borderRadius: 6, padding: 10 }}>
              <SectionTitle>{selDef.title}（{selNode.id}）</SectionTitle>
              {selDef.persistence && (
                <div style={{ fontSize: 12, marginTop: 4, color: selDef.persistence === 'persistent' ? 'var(--aether-success, #859900)' : 'var(--aether-warning, #b58900)' }}>
                  持久化语义：{persistenceLabel(selDef)}{selDef.external ? '；外部副作用不可回滚，不得进入原子块' : ''}
                </div>
              )}
              {selDef.description && <div style={{ fontSize: 12, color: 'var(--aether-text-muted)', marginTop: 2 }}>{selDef.description}</div>}
              {selDef.params.map((p) => {
                const val = selNode.params[p.name] ?? p.default;
                return (
                  <div key={p.name} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
                    <span style={{ width: 110, fontSize: 12 }}>{p.name}</span>
                    {p.type === 'bool' ? (
                      <Checkbox checked={val === true} onChange={(v) => dev && update(setNodeParam(draft, selNode.id, p.name, v))} />
                    ) : p.type === 'number' ? (
                      <NumberInput value={typeof val === 'number' ? val : 0} onChange={(v) => dev && update(setNodeParam(draft, selNode.id, p.name, v))} />
                    ) : p.type === 'enum' ? (
                      <Select value={String(val ?? '')} onChange={(v) => dev && update(setNodeParam(draft, selNode.id, p.name, v))} options={(p.options ?? []).map((o) => ({ value: o, label: o }))} />
                    ) : p.type === 'entity' ? (
                      <Select value={String(val ?? '')} onChange={(v) => dev && update(setNodeParam(draft, selNode.id, p.name, v))} options={[{ value: '', label: '(无)' }, ...entities.map((e) => ({ value: e.id, label: `${e.name} (${e.id})` }))]} />
                    ) : p.name === 'variableId' ? (
                      <Select value={String(val ?? '')} onChange={(v) => dev && update(setNodeParam(draft, selNode.id, p.name, v))} options={draft.variables.map((v) => ({ value: v.id, label: `${v.name} (${v.id})` }))} />
                    ) : p.type === 'vec3' ? (
                      <span style={{ display: 'flex', gap: 4 }}>
                        {(['x', 'y', 'z'] as const).map((k) => (
                          <NumberInput
                            key={k}
                            value={typeof (val as Record<string, unknown>)?.[k] === 'number' ? ((val as Record<string, number>)[k] ?? 0) : 0}
                            onChange={(v) => dev && update(setNodeParam(draft, selNode.id, p.name, { ...((val as object) ?? { x: 0, y: 0, z: 0 }), [k]: v }))}
                          />
                        ))}
                      </span>
                    ) : (
                      <TextInput value={String(val ?? '')} onChange={(v) => dev && update(setNodeParam(draft, selNode.id, p.name, v))} />
                    )}
                  </div>
                );
              })}
              <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 12 }}>注释组</span>
                <Select
                  value={draft.groups.find((gr) => ((gr['nodeIds'] as string[] | undefined) ?? []).includes(selNode.id))?.id ?? ''}
                  onChange={(v) => dev && update(setNodeGroup(draft, selNode.id, v || null))}
                  options={[{ value: '', label: '(无)' }, ...draft.groups.map((gr) => ({ value: gr.id, label: gr.title }))]}
                />
                {dev && <Button variant="danger" onClick={() => { update(removeNode(draft, selNode.id)); setSelectedNode(null); }}>删除节点</Button>}
              </div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 }}>
            <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 10 }}>
              <SectionTitle>变量</SectionTitle>
              {draft.variables.map((v) => (
                <div key={v.id} style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6, fontSize: 12 }}>
                  <span style={{ flex: 1 }}>{v.name} <span style={{ color: 'var(--aether-text-muted)' }}>({v.id} · {v.type})</span></span>
                  {v.type === 'number' && <NumberInput value={typeof v.initial === 'number' ? v.initial : 0} onChange={(nv) => dev && update(setVariableInitial(draft, v.id, nv))} />}
                  {v.type === 'bool' && <Checkbox checked={v.initial === true} onChange={(nv) => dev && update(setVariableInitial(draft, v.id, nv))} />}
                  {v.type === 'string' && <TextInput value={String(v.initial ?? '')} onChange={(nv) => dev && update(setVariableInitial(draft, v.id, nv))} />}
                  {dev && <Button variant="danger" onClick={() => update(removeVariable(draft, v.id))}>删</Button>}
                </div>
              ))}
              {dev && (
                <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                  <TextInput value={newVarName} onChange={setNewVarName} placeholder="变量名" />
                  <Select value={newVarType} onChange={(v) => setNewVarType(v as typeof newVarType)} options={['number', 'bool', 'string', 'vec3', 'entity', 'any'].map((t) => ({ value: t, label: t }))} />
                  <Button onClick={() => { update(addVariable(draft, newVarName, newVarType)); setNewVarName(''); }}>添加变量</Button>
                </div>
              )}
            </div>
            <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 10 }}>
              <SectionTitle>权限（能力授予）</SectionTitle>
              <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>
                本图节点需要：{required.length ? required.join(', ') : '（无）'}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {ALL_CAPABILITIES.map((cap) => (
                  <Checkbox
                    key={cap} label={cap}
                    checked={draft.permissions.includes(cap)}
                    onChange={(v) => dev && update(togglePermission(draft, cap, v))}
                  />
                ))}
              </div>
              {dev && required.some((c) => !draft.permissions.includes(c)) && (
                <Button onClick={() => update({ ...draft, permissions: [...new Set([...draft.permissions, ...required])].sort() })}>
                  授予全部所需权限
                </Button>
              )}
            </div>
          </div>

          <div style={{ marginTop: 12, border: '1px solid var(--aether-border)', borderRadius: 6, padding: 10 }}>
            <SectionTitle>编译诊断</SectionTitle>
            {summary?.ok && <div style={{ fontSize: 12 }}>计划哈希 {summary.planHash} · {summary.nodeCount} 节点</div>}
            {[...(summary?.errors ?? []), ...(summary?.warnings ?? [])].map((d, i) => (
              <div
                key={i}
                onClick={() => d.nodeId && setSelectedNode(d.nodeId)}
                style={{ fontSize: 12, marginTop: 4, cursor: d.nodeId ? 'pointer' : 'default', color: d.severity === 'error' ? 'var(--aether-danger)' : 'var(--aether-text-muted)' }}
              >
                [{d.severity}] {d.code}{d.nodeId ? ` @${d.nodeId}` : ''}{d.port ? `.${d.port}` : ''} — {d.message}
              </div>
            ))}
            {summary?.ok && summary.warnings.length === 0 && <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>无诊断。</div>}
          </div>

          {dev && (
            <div style={{ marginTop: 12 }}>
              <SectionTitle>导入图 JSON</SectionTitle>
              <textarea
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                rows={4}
                style={{ width: '100%', background: 'var(--aether-input-bg)', color: 'var(--aether-text)', border: '1px solid var(--aether-border)', borderRadius: 6 }}
                placeholder="粘贴 aether-graph JSON…"
              />
              <Button onClick={importGraph}>导入为草稿</Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
