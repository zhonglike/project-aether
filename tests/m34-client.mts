// M34 E2E client process: a standalone OS process running the
// multiplayer client SDK over a real socket. Driven by the E2E
// orchestrator via JSON lines on stdin/stdout.
import * as fs from 'node:fs';
import { createInterface } from 'node:readline';
import {
  MultiplayerClient, connectTcp, connectWs,
} from '../packages/multiplayer/src/index.js';

const argv = process.argv.slice(2);
const arg = (flag: string): string | undefined => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};
const host = arg('--host') ?? '127.0.0.1';
const port = Number(arg('--port'));
const name = arg('--name') ?? 'Player';
const useWs = argv.includes('--ws');
const tokenFile = arg('--resume-token-file');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function connect(): Promise<MultiplayerClient> {
  const resumeToken = tokenFile && fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8').trim() : undefined;
  const socket = useWs ? await connectWs(`ws://${host}:${port}/`) : await connectTcp(host, port);
  const client = await MultiplayerClient.join(socket, { name, ...(resumeToken ? { resumeToken } : {}) });
  if (tokenFile) fs.writeFileSync(tokenFile, client.resumeToken);
  return client;
}

const client = await connect();

function state(): Record<string, unknown> {
  const door = client.scene?.entities['door']?.components['Interactable'] as { open?: boolean } | undefined;
  const self = client.session?.avatars.find((a) => a.playerId === client.playerId);
  return {
    revision: client.revision,
    sceneHash: client.sceneHash(),
    playerId: client.playerId,
    role: client.role,
    resumed: client.welcome?.resumed ?? false,
    players: client.players,
    quests: client.quests,
    inventory: client.session?.inventory ?? {},
    win: client.win,
    doorOpen: door?.open === true,
    pos: self?.pos ?? null,
    kickedReason: client.kickedReason,
    lastError: client.lastError,
    closed: client.isClosed,
  };
}

async function walk(tx: number, tz: number, timeoutMs = 25000): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const self = client.session?.avatars.find((a) => a.playerId === client.playerId);
    if (!self) break;
    const dx = tx - self.pos.x, dz = tz - self.pos.z;
    if (Math.hypot(dx, dz) < 0.4) break;
    client.move(dx, dz);
    await sleep(50);
  }
  client.move(0, 0);
  return state();
}

console.log(JSON.stringify({ ready: true, name, ...state() }));

const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const cmd = JSON.parse(line) as { id: number; cmd: string; [k: string]: unknown };
  const reply = (obj: Record<string, unknown>): void => {
    console.log(JSON.stringify({ id: cmd.id, ...obj }));
  };
  try {
    switch (cmd.cmd) {
      case 'state':
        reply({ ok: true, ...state() });
        break;
      case 'walk':
        reply({ ok: true, ...(await walk(Number(cmd['x']), Number(cmd['z']), typeof cmd['timeoutMs'] === 'number' ? cmd['timeoutMs'] : undefined)) });
        break;
      case 'interact': {
        const r = await client.interact(String(cmd['entityId']));
        reply({ ok: r.status === 'committed', result: r, ...state() });
        break;
      }
      case 'edit': {
        const r = await client.edit(String(cmd['commandType']), cmd['params'] as Record<string, unknown>);
        reply({ ok: r.status === 'committed', result: r, ...state() });
        break;
      }
      case 'rpc': {
        const r = await client.rpc(String(cmd['name']));
        reply({ ok: r.status === 'committed', result: r, ...state() });
        break;
      }
      case 'reconnect': {
        const socket = useWs ? await connectWs(`ws://${host}:${port}/`) : await connectTcp(host, port);
        await client.reconnect(socket);
        if (tokenFile) fs.writeFileSync(tokenFile, client.resumeToken);
        reply({ ok: true, ...state() });
        break;
      }
      case 'flood': {
        const count = typeof cmd['count'] === 'number' ? cmd['count'] : 500;
        for (let i = 0; i < count; i++) client.move(1, 0);
        await sleep(800);
        reply({ ok: true, ...state() });
        break;
      }
      case 'crashInteract': {
        // Transmit the intent, then die before the result can be read:
        // the server must apply it at most once across the resume.
        void client.interact(String(cmd['entityId'])).catch(() => undefined);
        setTimeout(() => process.exit(0), 15);
        break;
      }
      case 'quit':
        reply({ ok: true });
        process.exit(0);
        break;
      default:
        reply({ ok: false, error: `unknown cmd ${cmd.cmd}` });
    }
  } catch (e) {
    reply({ ok: false, error: e instanceof Error ? e.message : String(e), ...state() });
  }
}
