# 11 — Multiplayer

**When to use:** making a scene playable by 2+ players with an
authoritative server. **Inputs:** a scene with `PlayerStart` spawns,
`Interactable`/`Quest` gameplay, a running Core Host. **Outputs:** a
session clients can join by address, with shared quest progress and
auditable, exactly-once scene changes.

## The model (do not bypass)

The Core Host stays the **single scene authority**. Clients never write
scene state; they submit **intents** (`move`, `interact`, `edit`,
`rpc`). The server validates each intent (auth, sequence, idempotency,
rate limit, role, range/preconditions) and commits scene changes only
as M0 commands. Gameplay state that is not scene state — avatars, NPC
patrols, shared inventory, quest progress, win — lives in the
authoritative simulation and is broadcast as snapshot + delta frames.

Security invariants you can rely on:

- Per-session tokens are random; only sha256 hashes are stored. Resume
  rotates both tokens and kills the old connection binding.
- Every intent carries a sequence number and an idempotency key.
  Replays return the original outcome; M0-affecting intents derive
  their M0 `commandId` from the idempotency key, so retries are
  exactly-once even across a server crash.
- Out-of-order intents are held in a bounded reorder buffer; a gap
  beyond the window triggers a snapshot resync + sequence reset.
- Roles: `host` (the player whose name matches `hostPlayerName`),
  `player`, `spectator` (read-only). Revoking a session blocks writes
  immediately at both the session layer and the M0 capability layer.
- Edit intents are whitelisted (`component.set`,
  `scene.incrementCounter`); non-host players may only edit entities
  tagged `mp-editable` or carrying an `Interactable`.
- Malformed messages change zero state and are audit-logged; flooding
  sessions are kicked.

## Design a coop scene

Use the normal scene-building tools (chapter 02). The simulation reads:

- `PlayerStart` components — spawn points (round-robin).
- `Interactable` — `kind: 'pickup'` (with `itemId`, `once`), `kind:
  'use'` with `targetEntityId` pointing at a door, `kind: 'door'`
  (blocks movement while `open !== true`), `kind: 'talk'`. Pickup
  consumption and door state persist as scene flags via M0, so the
  economy survives restarts.
- `Quest` — `collect` (shared inventory count), `talk`, `reach`.
- Entities tagged `exit` — win requires all quests complete **and**
  every avatar at an exit (when exits exist).
- Entities tagged `solid` with a `Collider` — movement blocking
  (gameplay AABB approximation, not Rapier physics).
- `Npc` with `patrolPoints` — server-driven patrols.

## Host a session

Editor: open the **联机** tab, set the host player name, start the
host. The panel shows TCP and WebSocket addresses, connected clients
with role/kick/revoke controls, and the audit log.

API (backend routes, token auth):

```bash
curl -X POST -H "X-Aether-Token: <backend-token>" -H 'Content-Type: application/json' \
  -d '{"hostPlayerName":"Host"}' \
  http://127.0.0.1:8000/api/scenes/{scene_id}/multiplayer/start
curl -H "X-Aether-Token: <backend-token>" \
  http://127.0.0.1:8000/api/scenes/{scene_id}/multiplayer/status
```

Routes: `POST /api/scenes/{scene_id}/multiplayer/start`,
`POST /api/scenes/{scene_id}/multiplayer/stop`,
`GET /api/scenes/{scene_id}/multiplayer/status`,
`POST /api/scenes/{scene_id}/multiplayer/kick`,
`POST /api/scenes/{scene_id}/multiplayer/role`,
`POST /api/scenes/{scene_id}/multiplayer/revoke`,
`GET /api/scenes/{scene_id}/multiplayer/log`. Starting persists an
enabled config in the scene dir: if the Host restarts, multiplayer
re-listens on the same ports and clients resume. For a dedicated
server, run the Core Host with `AETHER_MP_AUTOSTART=1`
(`AETHER_MP_TCP_PORT`, `AETHER_MP_WS_PORT`, `AETHER_MP_HOST`,
`AETHER_MP_HOST_PLAYER` optional).

Bind scope is explicit: default `127.0.0.1` (this machine only);
pass `"host": "0.0.0.0"` for LAN. There is no TLS and no NAT
traversal — internet hosting is out of scope; do not expose the ports
to the public internet.

## Join from a client

Exported web games: open the player with
`?mp=host:port&name=YourName`, or use the join panel. Browsers join
over WebSocket and render remote avatars as capsules; movement is
server-authoritative with local prediction + reconciliation.

Programmatic clients (Node) use the SDK:

```ts
import { MultiplayerClient, connectTcp } from '@aether/multiplayer';

const client = await MultiplayerClient.join(await connectTcp('127.0.0.1', port), { name: 'Host' });
client.move(1, 0);                       // direction; SDK normalizes
const r = await client.interact('lever'); // {status:'committed', revision}
await client.edit('component.set', { entityId: 'editable', componentType: 'MeshRenderer', fields: { material: 'red' } });
console.log(client.quests, client.win, client.sceneHash());
```

Browser code imports `@aether/multiplayer/client` (no Node imports)
and passes `nativeWebSocketAdapter(new WebSocket(url))`. `join()`
resolves after the initial snapshot is applied. On disconnect,
`client.reconnect(newSocket)` resumes the session and resends unacked
intents with their original idempotency keys.

## Conflict semantics

Intents are operations re-based onto the current server revision at
apply time (not client-revision patches). M0-affecting intents are
serialized server-wide: concurrent edits resolve in M0 commit order
(last writer wins per field), precondition failures reject
deterministically, and every outcome is in the audit log
(`multiplayer/log`: who/when/what/result/revision). A pickup raced by
two players applies exactly once.

## Success checks

- Two client processes join; both mirrors hash-equal the host
  `stateHash` after intents settle.
- A lever/door/crystal/quest/win flow completes for both players
  (see `tests/e2e-m34-multiplayer.mts` for the reference flow).
- Kill the Host mid-session: after restart the fencing epoch
  increments, revision is unchanged, sessions resume, and the next
  intent commits exactly once.
- Stress: `tests/m34-stress.mts` (8/16 clients) reports ack
  percentiles and server tick p95; record the environment with the
  numbers — loopback numbers do not generalize to the internet.

## Limits (state them, do not hide them)

- Localhost/LAN only; no NAT traversal, no TLS termination, no
  internet matchmaking (rooms are per-scene hosts; discovery is the
  status endpoint).
- Exported static web builds cannot host — hosting requires a running
  Core Host. Browser players join over WebSocket; native/headless
  clients use TCP.
- Gameplay collision is an AABB approximation; movement speed is
  server-capped (walk 4.5 m/s, sprint ×1.8).
- Shared (co-op) inventory is the model; per-player inventories are
  not implemented. Talk-quest progress is session-only and resets on
  server restart; collect/reach progress derives from scene flags and
  survives.
- Windows multiplayer is NOT real-device verified (the transports use
  Node `net`, which is platform-neutral; evidence is Linux).
