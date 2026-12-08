// M34 player multiplayer: join-by-address for exported games.
//
// The player connects to a Core Host multiplayer session over
// WebSocket (browsers cannot listen, so hosting always requires a
// running Host; see docs/M34_REPORT.md). The server is authoritative:
// local input becomes move/interact intents, the local player is
// teleported to the server-predicted position each frame, remote
// avatars render as capsules at interpolated positions, and scene
// deltas reload the runtime scene (door/pickup state stays in sync).
import { SceneGeometry } from '@aether/engine-core';
import type { GameRuntime, InputFrame } from '@aether/runtime';
import { MultiplayerClient, nativeWebSocketAdapter } from '@aether/multiplayer/client';

export interface MpHud {
  quests: { title: string; progress: number; count: number; complete: boolean }[];
  inventory: Record<string, number>;
  players: { name: string; role: string; connected: boolean }[];
  win: boolean;
  prompt: string | null;
}

function wsUrl(address: string): string {
  const a = address.trim();
  if (a.startsWith('ws://') || a.startsWith('wss://')) return a;
  return `ws://${a}/`;
}

async function openSocket(address: string): Promise<WebSocket> {
  const ws = new WebSocket(wsUrl(address));
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('连接超时')), 10000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('无法连接服务器')); }, { once: true });
  });
  return ws;
}

export class PlayerMultiplayer {
  client: MultiplayerClient | null = null;
  private address = '';
  private name = '';
  private loadedRevision = -1;
  private reloading = false;
  private reconnectTries = 0;
  private intentionalClose = false;

  constructor(private runtime: GameRuntime, private toast: (text: string) => void) {}

  get active(): boolean { return this.client !== null; }

  async join(address: string, name: string): Promise<void> {
    this.address = address;
    this.name = name || 'Player';
    this.intentionalClose = false;
    const ws = await openSocket(address);
    const client = await MultiplayerClient.join(nativeWebSocketAdapter(ws), { name: this.name });
    this.client = client;
    this.reconnectTries = 0;
    client.onEvent((e) => {
      if (e.kind === 'join') this.toast(`${e.detail === 'resumed' ? '玩家重连' : '玩家加入'}`);
      else if (e.kind === 'leave') this.toast('玩家离开');
      else if (e.kind === 'pickup') this.toast(`拾取 ${e.detail ?? ''}`);
      else if (e.kind === 'questComplete') this.toast(`任务完成：${e.detail ?? ''}`);
      else if (e.kind === 'win') this.toast('合作通关！');
      else if (e.kind === 'door') this.toast('门的状态变化了');
    });
    client.onError((e) => {
      // Anti-cheat disposition notices: deliberately generic wording.
      // The server never sends detection details; the player only
      // learns the disposition level and that evidence is recorded.
      if (e.code === 'AC_WARN') this.toast('服务器提示：检测到异常操作，已记录；继续违规将升级处置');
      else if (e.code === 'AC_BANNED') {
        this.intentionalClose = true;
        this.toast('该身份已被服务器封禁，无法加入');
      } else if (e.code === 'AC_DEGRADED') this.toast('服务器反作弊系统降级中，竞技模式暂时关闭');
      else if (e.code.startsWith('AC_')) this.toast('服务器拒绝了该操作（反作弊校验）');
    });
    client.onKicked(() => {
      this.intentionalClose = true;
      this.toast('你已被服务器移出对局（处置记录已保存，可向服主申诉）');
    });
    client.onClose(() => {
      if (!this.intentionalClose) void this.reconnect();
    });
    await this.loadScene(true);
    this.toast(`已加入联机（${client.role}）`);
  }

  private async reconnect(): Promise<void> {
    if (this.reconnectTries >= 5 || !this.client) {
      this.toast('联机连接已断开');
      return;
    }
    this.reconnectTries++;
    this.toast(`连接断开，正在重连（${this.reconnectTries}/5）…`);
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const ws = await openSocket(this.address);
      await this.client.reconnect(nativeWebSocketAdapter(ws));
      this.reconnectTries = 0;
      await this.loadScene(true);
      this.toast('已重连');
    } catch {
      void this.reconnect();
    }
  }

  leave(): void {
    this.intentionalClose = true;
    this.client?.close();
    this.client = null;
  }

  private async loadScene(force: boolean): Promise<void> {
    const client = this.client;
    if (!client?.scene || this.reloading) return;
    if (!force && client.revision === this.loadedRevision) return;
    this.reloading = true;
    try {
      await this.runtime.load(structuredClone(client.scene), { keepState: !force });
      this.loadedRevision = client.revision;
      this.teleportToServer();
    } finally {
      this.reloading = false;
    }
  }

  private teleportToServer(): void {
    const client = this.client;
    const player = this.runtime.player;
    if (!client || !player) return;
    const pos = client.predictedSelfPos();
    if (pos) player.teleport(pos, player.yaw, player.pitch);
  }

  /** Called every frame after runtime.step: intents out, authority in. */
  afterStep(input: InputFrame): void {
    const client = this.client;
    const player = this.runtime.player;
    if (!client || !player || this.runtime.phase !== 'running') return;

    // Movement intent from held keys relative to view yaw.
    const f = (input.held.has('moveForward') ? 1 : 0) - (input.held.has('moveBack') ? 1 : 0);
    const r = (input.held.has('moveRight') ? 1 : 0) - (input.held.has('moveLeft') ? 1 : 0);
    const yaw = player.yaw;
    const dirX = -Math.sin(yaw) * f + Math.cos(yaw) * r;
    const dirZ = -Math.cos(yaw) * f - Math.sin(yaw) * r;
    client.move(dirX, dirZ, input.held.has('sprint'), yaw);

    if (input.pressed.has('interact')) {
      const target = this.nearestInteractable();
      if (target) {
        void client.interact(target).then((res) => {
          if (res.status === 'rejected') this.toast(`交互被拒绝：${res.message ?? res.code ?? ''}`);
        }).catch(() => undefined);
      }
    }

    if (client.revision !== this.loadedRevision) void this.loadScene(false);
    this.teleportToServer();
    this.syncRemoteAvatars();
    this.syncNpcs();
  }

  private nearestInteractable(): string | null {
    const client = this.client;
    if (!client?.scene) return null;
    const self = client.predictedSelfPos();
    if (!self) return null;
    const geo = new SceneGeometry(client.scene);
    let best: string | null = null;
    let bestDist = Infinity;
    for (const e of Object.values(client.scene.entities)) {
      const inter = e.components['Interactable'];
      if (!inter || inter['consumed'] === true) continue;
      const p = geo.worldPosition(e.id);
      const d = Math.hypot(self.x - p.x, self.z - p.z);
      const range = (typeof inter['range'] === 'number' ? inter['range'] : 2.5) + 0.5;
      if (d <= range && d < bestDist) { best = e.id; bestDist = d; }
    }
    return best;
  }

  private syncRemoteAvatars(): void {
    const client = this.client;
    const scene = this.runtime.renderScene;
    if (!client || !scene) return;
    const seen = new Set<string>();
    for (const a of client.interpolatedAvatars()) {
      if (a.playerId === client.playerId) continue;
      const id = `__mp_${a.playerId}`;
      seen.add(id);
      let ent = scene.entities[id];
      if (!ent) {
        ent = {
          id, name: 'Remote Player', parentId: null, tags: ['mp-remote'],
          components: {
            Transform: { position: { x: a.pos.x, y: a.pos.y + 0.9, z: a.pos.z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
            MeshRenderer: { mesh: { assetId: '' }, primitive: 'capsule', material: 'default', castShadow: true, receiveShadow: false },
          },
        };
        scene.entities[id] = ent;
      }
      const t = ent.components['Transform'] as { position: { x: number; y: number; z: number } };
      t.position = { x: a.pos.x, y: a.pos.y + 0.9, z: a.pos.z };
    }
    for (const id of Object.keys(scene.entities)) {
      if (id.startsWith('__mp_') && !seen.has(id)) delete scene.entities[id];
    }
  }

  private syncNpcs(): void {
    const client = this.client;
    const scene = this.runtime.renderScene;
    if (!client || !scene) return;
    for (const npc of client.npcs) {
      const ent = scene.entities[npc.entityId];
      if (!ent) continue;
      const t = ent.components['Transform'] as { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number } } | undefined;
      if (t) {
        t.position = { ...npc.pos };
        t.rotation = { x: 0, y: (npc.yaw * 180) / Math.PI, z: 0 };
      }
    }
  }

  hud(): MpHud | null {
    const client = this.client;
    if (!client) return null;
    const target = this.nearestInteractable();
    let prompt: string | null = null;
    if (target && client.scene) {
      const inter = client.scene.entities[target]?.components['Interactable'];
      prompt = typeof inter?.['prompt'] === 'string' ? inter['prompt'] : '交互';
    }
    return {
      quests: client.quests,
      inventory: client.session?.inventory ?? {},
      players: client.players,
      win: client.win,
      prompt,
    };
  }
}

/** Join-by-address overlay; auto-joins when ?mp=host:port&name=X is present. */
export function mountJoinUi(onJoin: (address: string, name: string) => Promise<void>): void {
  const qs = new URLSearchParams(location.search);
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;right:16px;bottom:64px;z-index:20;background:rgba(10,10,10,.85);border:1px solid #444;border-radius:10px;padding:12px 14px;color:#f2f2f2;font-size:13px;width:280px;pointer-events:auto';
  panel.innerHTML = `
    <div style="font-weight:600;margin-bottom:8px">联机加入</div>
    <input id="mp-addr" placeholder="服务器地址 host:port" style="width:100%;margin-bottom:6px;padding:7px;border-radius:6px;border:1px solid #555;background:#1a1a1a;color:#eee" />
    <input id="mp-name" placeholder="玩家名" style="width:100%;margin-bottom:8px;padding:7px;border-radius:6px;border:1px solid #555;background:#1a1a1a;color:#eee" />
    <button id="mp-join" style="width:100%;padding:8px;border:none;border-radius:6px;background:#f2f2f2;color:#111;cursor:pointer">加入</button>
    <div id="mp-err" style="color:#f87171;margin-top:6px"></div>`;
  document.body.appendChild(panel);
  const addrEl = panel.querySelector('#mp-addr') as HTMLInputElement;
  const nameEl = panel.querySelector('#mp-name') as HTMLInputElement;
  const errEl = panel.querySelector('#mp-err') as HTMLDivElement;
  const join = async (): Promise<void> => {
    errEl.textContent = '';
    try {
      await onJoin(addrEl.value.trim(), nameEl.value.trim() || 'Player');
      panel.style.display = 'none';
    } catch (e) {
      errEl.textContent = e instanceof Error ? e.message : String(e);
    }
  };
  (panel.querySelector('#mp-join') as HTMLButtonElement).addEventListener('click', () => void join());
  const mp = qs.get('mp');
  if (mp) {
    addrEl.value = mp;
    nameEl.value = qs.get('name') ?? 'Player';
    void join();
  }
}
