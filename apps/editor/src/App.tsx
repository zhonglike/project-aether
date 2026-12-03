import { useEffect, useState } from 'react';
import { useEditor } from './store.js';

const styles = {
  app: { display: 'flex', height: '100vh', background: '#0a0a0a', color: '#e8e8e8', fontFamily: 'system-ui, sans-serif', fontSize: 14 } as const,
  sidebar: { width: 280, borderRight: '1px solid #222', padding: 16, overflowY: 'auto' as const },
  main: { flex: 1, padding: 16, overflowY: 'auto' as const },
  h: { fontSize: 13, letterSpacing: 2, color: '#888', margin: '16px 0 8px', textTransform: 'uppercase' as const },
  btn: { background: '#161616', color: '#e8e8e8', border: '1px solid #333', borderRadius: 6, padding: '6px 12px', cursor: 'pointer' } as const,
  input: { background: '#111', color: '#e8e8e8', border: '1px solid #333', borderRadius: 6, padding: '6px 8px', width: '100%', boxSizing: 'border-box' as const },
  item: (active: boolean) => ({ padding: '6px 8px', borderRadius: 6, cursor: 'pointer', background: active ? '#1f1f1f' : 'transparent' }) as const,
  banner: { background: '#3a1414', border: '1px solid #7a2a2a', borderRadius: 6, padding: '8px 12px', marginBottom: 12 } as const,
  status: { color: '#999', fontSize: 12, marginTop: 8 } as const,
};

export function App() {
  const s = useEditor();
  const [projectName, setProjectName] = useState('');
  const [sceneName, setSceneName] = useState('');
  const [entityName, setEntityName] = useState('');
  const [rename, setRename] = useState('');

  useEffect(() => {
    void s.init();
    const t = setInterval(() => void s.syncMirror(), 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const entities = s.mirror ? Object.values(s.mirror.entities) : [];
  const selected = s.selectedEntityId && s.mirror ? s.mirror.entities[s.selectedEntityId] : null;

  return (
    <div style={styles.app}>
      <div style={styles.sidebar}>
        <div style={{ fontSize: 18, fontWeight: 600 }}>Aether Studio</div>
        <div style={styles.status}>M0 骨架 · 权威 Core Host 镜像</div>

        <div style={styles.h}>项目</div>
        {s.projects.map((p) => (
          <div key={p.id} style={styles.item(p.id === s.projectId)} onClick={() => void s.selectProject(p.id)}>{p.name}</div>
        ))}
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <input style={styles.input} placeholder="新项目名" value={projectName} onChange={(e) => setProjectName(e.target.value)} />
          <button style={styles.btn} onClick={() => { if (projectName) void s.createProject(projectName); }}>新建</button>
        </div>

        {s.projectId && (
          <>
            <div style={styles.h}>场景</div>
            {s.scenes.map((sc) => (
              <div key={sc.id} style={styles.item(sc.id === s.sceneId)} onClick={() => void s.openScene(sc.id)}>{sc.name}</div>
            ))}
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <input style={styles.input} placeholder="新场景名" value={sceneName} onChange={(e) => setSceneName(e.target.value)} />
              <button style={styles.btn} onClick={() => { if (sceneName) void s.createScene(sceneName); }}>新建</button>
            </div>
          </>
        )}

        {s.sceneId && (
          <>
            <div style={styles.h}>实体（{entities.length}）</div>
            {entities.map((e) => (
              <div key={e.id} style={styles.item(e.id === s.selectedEntityId)} onClick={() => s.selectEntity(e.id)}>
                {e.name}
                <span style={{ color: '#666' }}> · {Object.keys(e.components).join(', ')}</span>
              </div>
            ))}
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <input style={styles.input} placeholder="实体名" value={entityName} onChange={(e) => setEntityName(e.target.value)} />
              <button style={styles.btn} onClick={() => { if (entityName) void s.submit('entity.create', { name: entityName }); }}>添加</button>
            </div>
          </>
        )}
      </div>

      <div style={styles.main}>
        {s.writeBlocked && <div style={styles.banner}>场景写阻塞：{s.writeBlockedReason}（恢复验证通过后解除）</div>}
        {s.sceneId ? (
          <>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <strong>修订 {s.revision}</strong>
              <button style={styles.btn} onClick={() => void s.undo()}>撤销</button>
              <button style={styles.btn} onClick={() => void s.redo()}>重做</button>
              <button style={styles.btn} onClick={() => void s.closeScene()}>保存并关闭</button>
            </div>
            <div style={styles.status}>{s.lastResult}</div>
            {selected ? (
              <div style={{ marginTop: 16 }}>
                <div style={styles.h}>已选实体</div>
                <div style={{ display: 'flex', gap: 8, maxWidth: 480 }}>
                  <input style={styles.input} value={rename} placeholder={selected.name} onChange={(e) => setRename(e.target.value)} />
                  <button style={styles.btn} onClick={() => { if (rename) void s.submit('entity.rename', { entityId: selected.id, name: rename }); }}>重命名</button>
                  <button style={styles.btn} onClick={() => void s.submit('entity.delete', { entityId: selected.id })}>删除</button>
                </div>
                <pre style={{ background: '#111', border: '1px solid #222', borderRadius: 6, padding: 12, overflowX: 'auto' }}>
                  {JSON.stringify(selected, null, 2)}
                </pre>
              </div>
            ) : (
              <div style={styles.status}>在左侧选择一个实体查看组件。</div>
            )}
          </>
        ) : (
          <div style={styles.status}>{s.ready ? '选择或新建项目与场景开始。' : '正在连接后端…'}</div>
        )}
      </div>
    </div>
  );
}
