// M34 multiplayer panel: start/stop the authoritative session host
// (embedded in the Core Host), show join addresses, connected clients
// with roles, kick/revoke/role controls, and the session audit log.
// All scene writes by clients go through M0 on the server; this panel
// only administers sessions.
import { useEffect, useState } from 'react';
import { Badge, Button, Checkbox, SectionTitle, useToast } from '@aether/editor-ui';
import { apiClient, type MpAuditEntry, type MpStatus } from './api.js';
import { useEditor } from './store.js';

const mono: React.CSSProperties = { fontFamily: 'ui-monospace, monospace', fontSize: 11, wordBreak: 'break-all' };
const selectStyle: React.CSSProperties = {
  background: 'var(--surface-2, #1c1c1c)', color: 'inherit', border: '1px solid #333',
  borderRadius: 6, padding: '4px 8px', fontSize: 12,
};
const inputStyle: React.CSSProperties = { ...selectStyle, width: 160 };

export function MultiplayerPanel(): React.JSX.Element {
  const sceneId = useEditor((s) => s.sceneId);
  const toast = useToast();
  const [status, setStatus] = useState<MpStatus | null>(null);
  const [entries, setEntries] = useState<MpAuditEntry[]>([]);
  const [hostName, setHostName] = useState('Host');
  const [lan, setLan] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async (): Promise<void> => {
    if (!sceneId) return;
    try {
      const r = await apiClient.mpStatus(sceneId);
      setStatus(r.status);
      if (r.status.running) {
        const log = await apiClient.mpLog(sceneId, 60);
        setEntries(log.entries);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    void refresh();
    const t = setInterval(() => { void refresh(); }, 2000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId]);

  const act = async (fn: () => Promise<unknown>, okMsg?: string): Promise<void> => {
    if (!sceneId) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (okMsg) toast.push(okMsg, 'success');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const start = (): Promise<void> => act(async () => {
    const r = await apiClient.mpStart(sceneId!, {
      hostPlayerName: hostName.trim() || 'Host',
      host: lan ? '0.0.0.0' : '127.0.0.1',
    });
    setStatus(r.status);
  }, '联机主机已启动');

  const stop = (): Promise<void> => act(async () => {
    const r = await apiClient.mpStop(sceneId!);
    setStatus(r.status);
    setEntries([]);
  }, '联机主机已停止');

  if (!sceneId) return <div style={{ color: 'var(--aether-text-muted)' }}>先打开一个场景</div>;

  return (
    <div style={{ overflowY: 'auto', height: '100%', paddingRight: 4 }}>
      <SectionTitle>联机（权威服务器）</SectionTitle>
      <div style={{ fontSize: 12, color: 'var(--aether-text-muted)', marginBottom: 8 }}>
        服务器运行在 Core Host 内，是场景的唯一权威。客户端只提交意图，场景修改一律经 M0 命令管线提交；断线重连、幂等与权限吊销由服务器强制执行。
      </div>
      {error && <div style={{ color: '#f87171', fontSize: 12, marginBottom: 8 }}>{error}</div>}

      {!status?.running ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label style={{ fontSize: 12 }}>
            房主玩家名（以此名字加入的客户端获得 host 角色）
            <input style={{ ...inputStyle, marginLeft: 8 }} value={hostName} onChange={(e) => setHostName(e.target.value)} />
          </label>
          <Checkbox checked={lan} onChange={setLan} label="局域网开放（绑定 0.0.0.0；默认仅本机 127.0.0.1）" />
          <div>
            <Button variant="primary" disabled={busy} onClick={() => void start()}>启动联机主机</Button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Badge>运行中</Badge>
            <Badge>tick {status.tick ?? 0}</Badge>
            <Badge>revision {status.revision ?? 0}</Badge>
            <Badge>epoch {status.fencingEpoch ?? 0}</Badge>
            <Badge>意图 {status.intentsApplied ?? 0} 成功 / {status.intentsRejected ?? 0} 拒绝</Badge>
            <Badge>tick p95 {status.tickMsP95 ?? 0}ms</Badge>
            {status.win && <Badge>已通关</Badge>}
            <Button variant="danger" disabled={busy} onClick={() => void stop()}>停止主机</Button>
          </div>
          <div style={mono}>
            {status.addresses?.tcp && <div>TCP（原生/无头客户端）：{status.addresses.tcp}</div>}
            {status.addresses?.ws && <div>WebSocket（浏览器/导出游戏）：{status.addresses.ws}</div>}
          </div>

          <SectionTitle>已连接客户端</SectionTitle>
          {(status.players ?? []).length === 0 && <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>暂无客户端</div>}
          {(status.players ?? []).map((p) => (
            <div key={p.sessionId} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
              <span style={{ minWidth: 120 }}>{p.name}</span>
              <Badge>{p.connected ? '在线' : '离线'}</Badge>
              <select
                style={selectStyle}
                value={p.role}
                onChange={(e) => void act(() => apiClient.mpSetRole(sceneId, p.sessionId, e.target.value), '角色已更新')}
              >
                <option value="host">host</option>
                <option value="player">player</option>
                <option value="spectator">spectator</option>
              </select>
              <Button disabled={busy} onClick={() => void act(() => apiClient.mpRevoke(sceneId, p.sessionId), '写权限已吊销')}>吊销写权限</Button>
              <Button variant="danger" disabled={busy} onClick={() => void act(() => apiClient.mpKick(sceneId, p.sessionId, 'kicked by host'), '已踢出')}>踢出</Button>
              <span style={mono}>{p.playerId}</span>
            </div>
          ))}

          <SectionTitle>会话日志（审计）</SectionTitle>
          <div style={{ ...mono, maxHeight: 220, overflowY: 'auto', border: '1px solid var(--aether-border, #333)', borderRadius: 6, padding: 8 }}>
            {entries.length === 0 && <div>（空）</div>}
            {entries.slice().reverse().map((e, i) => (
              <div key={i}>{e.at.slice(11, 19)} [{e.kind}] {e.detail} → {e.result}{e.revision !== undefined ? ` @r${e.revision}` : ''}{e.playerId ? ` (${e.playerId.slice(-6)})` : ''}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
