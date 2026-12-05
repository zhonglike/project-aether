# M34 Multiplayer Framework — Report

Date: 2026-12-05 · Phase 6 first module (M34 → M35 → M27) · Status:
**IMPLEMENTED + TESTED; VERIFIED within the stated scope** (localhost/LAN
authoritative multiplayer on Linux; see Boundaries). Includes the FID-03
export-disposition pre-segment (governance baseline, review #23).

## Boundary

In scope, delivered:

- Authoritative multiplayer server embedded in the Core Host (the
  single-writer authority). Clients submit intents; scene changes commit
  only as M0 commands. Clients never write authoritative scene state —
  enforced by an architecture assertion test, not by convention.
- Session management (join/leave/resume, per-scene rooms), presence,
  snapshot + delta state sync, server-authoritative simulation
  (movement, doors, NPC patrols, shared quests/inventory, win).
- Security: per-session tokens (hashed at rest, rotating on resume),
  sequence numbers + idempotency keys, anti-replay, bounded reorder
  buffer, per-session rate limiting with flood kick, role model
  (host/player/spectator) with immediate revocation at session and M0
  layers, strict payload validation (malformed = zero state change).
- Reliability: disconnect/reconnect with session resume, client
  retransmission of unacked intents, gap-too-large snapshot resync,
  host crash recovery (WAL + fencing epoch + config-persisted
  autostart), exactly-once M0 outcomes across crashes via durable
  commandId derivation.
- Deterministic conflict resolution (server serialization via M0
  order) with an auditable log.
- Transports: TCP (length-prefixed JSON) and RFC6455 WebSocket
  (zero-dependency implementation); in-process fault shim for tests
  (labeled simulated).
- Editor multiplayer panel; exported-player join-by-address over
  WebSocket; dedicated-server mode (`AETHER_MP_AUTOSTART=1`).
- FID-03 export disposition (see its own section below).

Out of scope (explicit):

- Internet-scale hosting: NAT traversal, TLS termination, public
  matchmaking/lobby services. Scope is localhost/LAN. Room discovery
  is the per-scene status endpoint; there is no cross-server directory.
- Per-player inventories (shared co-op inventory is the model),
  competitive modes, anti-cheat beyond server authority + validation.
- Rapier-grade physics replication: gameplay collision is an AABB
  approximation (documented simplification).
- Windows/macOS/mobile multiplayer verification (see Platform notes).

## Architecture

```
browser player ──WebSocket──┐
native/headless ──TCP───────┼─► MultiplayerServer (in Core Host process)
editor panel ──HTTP/IPC─────┘        │  intents (validated, sequenced)
                                     ▼
                          AuthorityAdapter ──► CommandExecutor (M0)
                                     │            WAL + fencing epoch
                          AuthoritativeSim (avatars/NPCs/quests @20Hz)
                                     │  snapshot + delta frames
                                     └──────────► clients (mirrors)
```

- `@aether/multiplayer` is a standalone package with **no** scene-store
  dependency. Its only path to scene state is
  `AuthorityAdapter.submitCommand(actor, type, params, commandId)`,
  implemented in `services/core-host/src/multiplayer-host.ts` over the
  real `CommandExecutor`. Architecture tests MP-T20..T22 fail if a
  store/WAL/executor import or a direct scene write appears in the
  package, and if the browser client SDK gains a Node import.
- Two state planes: (1) the authoritative scene (M0, persistent) —
  interact effects (pickup `consumed`, door `open`) commit as M0
  `component.set` commands and sync to clients as scene deltas;
  (2) session simulation state (avatars, NPCs, quests) in
  `AuthoritativeSim`. The economy is **scene-derived**: inventory and
  quest completion are recomputed from scene-persisted flags, so a
  server restart recovers a consistent economy from the authoritative
  scene alone (talk-quest counters are the one session-only exception).
- Avatars are session entities, not scene entities: leaving needs no
  scene cleanup, and the scene stays free of transient player objects.
- M0-affecting intents (interact/edit/rpc) are serialized server-wide
  so check → M0 commit → sim rebuild is atomic against other clients:
  concurrent edits resolve in M0 order, a raced pickup applies once.
- The Core Host embeds the server (`mpStart/mpStop/mpStatus/mpKick/
  mpSetRole/mpRevoke/mpLog` IPC, `scene.admin`-gated, write-gated by
  `lock.assertOwned()`), persists `multiplayer-config.json` +
  `multiplayer-sessions.json` + `multiplayer-audit.jsonl` in the scene
  dir, and re-listens after restart. M0 submits from multiplayer go
  through the same checkpoint-counting and authority-loss exit handling
  as IPC submits.

## Protocol (v1)

Client → server: `hello {name, resumeToken?, role?, freshSeq?}`,
`intent {seq, idemKey, kind: move|interact|edit|rpc, payload}`,
`ping`, `resync {haveRevision}`, `leave`. Server → client:
`welcome {sessionId, playerId, role, token, resumeToken, sceneId,
revision, fencingEpoch, tickRate, resumed}`, `snapshot {revision,
scene, session}`, `frame {tick, serverTimeMs, revision, sceneChanges[],
snapshotRequired?, avatars, npcs, inventory?, quests?, players?, win?,
events, ackSeq}`, `intentResult {seq, idemKey, status:
committed|rejected|duplicate, revision?, code?, message?, data?}`,
`pong`, `error`, `kicked`.

- Client messages are capped at 64 KiB and strictly validated per kind
  (move components bounded; the SDK normalizes direction vectors).
  Edit params are capped at 16 KiB.
- `ackSeq` in every frame confirms the highest contiguously applied
  intent seq per player; the SDK retransmits the oldest unacked intent
  after 250 ms (gap filler). Duplicate results resolve SDK promises
  with the original outcome.
- `join()` resolves only after the initial snapshot is applied.
  `reconnect()` preserves the sequence space and resends unacked
  intents; a fresh client instance resuming a session sets
  `freshSeq`, resetting the server's expected seq while retaining
  idempotency outcomes.
- Error codes: `MP_MALFORMED`, `MP_UNAUTHENTICATED`, `MP_BAD_TOKEN`,
  `MP_SEQ_GAP`, `MP_SEQ_REPLAY`, `MP_RATE_LIMITED`,
  `MP_PERMISSION_DENIED`, `MP_PERMISSION_REVOKED`, `MP_VALIDATION`,
  `MP_OUT_OF_RANGE`, `MP_NOT_FOUND`, `MP_SESSION_FULL`, `MP_VERSION`,
  `MP_INTERNAL`.

## Security model

- **Authentication:** join issues a random 32-byte connection token and
  resume token; only sha256 hashes are stored (memory + disk). Resume
  rotates both and kicks any stale connection bound to the session.
  Tokens are per-connection capabilities; there is no password system
  (LAN trust model — stated, not hidden).
- **Authorization:** roles `host` (name matches `hostPlayerName`),
  `player`, `spectator` (requested spectator always honored; host
  cannot be self-claimed). M0 capabilities per role: host
  `[scene.edit, mp.host]`, player `[scene.edit]`, spectator `[]`.
  The intent layer adds the fine gate: edit whitelist
  (`component.set`, `scene.incrementCounter`); non-host players may
  only `component.set` entities tagged `mp-editable` or carrying an
  `Interactable`. Revocation drops the session to spectator, sets the
  revoked flag (resume refused), and revokes M0 capabilities
  immediately — the next write fails at both layers (tested MP-T34).
- **Anti-replay / idempotency:** seq gate + outcome cache (FIFO 4096).
  Known idemKey → original outcome, never re-applied. M0 commandId =
  `mp-<sha256(sessionId:idemKey)[:32]>`, so the executor's durable
  idempotency store makes outcomes exactly-once across server crashes.
- **Rate limiting:** token bucket 30/s sustained, burst 60; >300
  rejections inside 10 s = flooding → kicked + disconnected.
  Malformed messages: error reply + audit; >50 per connection → close.
- **Movement authority:** input direction is normalized and speed
  capped server-side (walk 4.5 m/s, sprint ×1.8); positions integrate
  in the sim at fixed 20 Hz with AABB push-out against `solid`
  entities and closed doors. Teleport/speed cheating is structurally
  impossible beyond the documented interact range tolerance (+0.5 m).
- **Single-writer preservation:** the multiplayer server runs inside
  the lock-holding Host; `submitCommand` asserts lock ownership and
  the executor fence-checks every commit. A second Host cannot become
  authoritative (existing LOCK/CP suite), so dual authority cannot
  arise from the network layer.

## Conflict semantics

Intents are operations re-based onto the current server revision at
apply time (not client-revision patches). Serialization order is the
M0 commit order; per-field last-writer wins for `component.set`.
Precondition failures (range, consumed, whitelist, permission) reject
deterministically with a code. Every applied/rejected M0 intent is in
the audit log with actor, kind, detail, result, and revision
(`mpLog`, persisted append-only as `multiplayer-audit.jsonl`).

## Reliability semantics

- **Disconnect/resume:** session registry persists (hashes only);
  resume restores identity/role, sends a fresh snapshot, commits
  nothing by itself. Resumed avatars respawn at a `PlayerStart`
  (documented; scene/economy state is unaffected).
- **Duplicate/out-of-order packets:** reorder buffer (window 32)
  applies in seq order; duplicates return the recorded outcome;
  gap-too-large → `MP_SEQ_GAP` + snapshot + sequence reset, then the
  current intent applies. The fault-shim test (10% loss, 20% dup,
  reorder, jitter) converges with exactly one door toggle (MP-T39).
- **Server crash:** Host SIGKILL → WAL recovery (revision unchanged),
  fencing epoch +1, multiplayer autostarts on the same ports from
  config, sessions resume from the persisted registry, in-flight M0
  intents resolve to their original durable outcome (commandId
  dedupe). Verified in the multi-process E2E.
- **Client crash mid-intent:** transmit-then-die + token resume
  applies the intent exactly once (E2E audit count 1 → 2 across
  crash+resume, i.e. one new commit).

## Gameplay integration

Coop flow (E2E scene): two players spawn, P1 pulls a lever (`use` →
door `open` via M0), both observe the door delta, collect 3 crystals
(shared quest 3/3), both reach the exit → win event on both clients;
mirrors hash-equal the host `stateHash`. NPC patrols are
server-driven and broadcast. The exported player renders remote
avatars as capsules at interpolated positions (100 ms interpolation
delay), predicts the local avatar with server reconciliation (snap on
>1.5 m divergence), and reloads the runtime scene on revision changes
so door/pickup state stays in sync.

## Tests and evidence

| Suite | Result |
| --- | --- |
| `packages/multiplayer` unit/integration (MP-T01..T41) | 28/28 PASS |
| `tests/e2e-m34-multiplayer.mts` (multi-process: host + 2 TCP client processes + WS client + crash/flood phases) | PASS (`docs/evidence/m34/e2e-summary.json`) |
| `tests/m34-stress.mts` (8/16 clients, real TCP loopback) | PASS (`docs/evidence/m34/stress.json`) |
| `tests/e2e-m34-browser.mts` (editor panel + player join, headless Chrome/SwiftShader) | PASS (`docs/evidence/m34/browser-summary.json`, `m34-03-panel.png`, `m34-04-player-join.png`) |
| core-host suite (lock/IPC regression) | 41/41 PASS |
| backend pytest | 17/17 PASS |

Stress numbers (Node v24.22.1, Linux x64, VM quota ~1.5 cores, TCP
loopback, 20 Hz tick, 10 s runs): 8 clients — 792 moves, 32/32 edits
committed, ack p50 7 ms / p95 32 ms / p99 43 ms, server tick p95
1 ms, 0 disconnects. 16 clients — 1590 moves, 70/70 edits, ack p50
6 ms / p95 64 ms / p99 90 ms, tick p95 3 ms, 0 disconnects.
Bottleneck, honestly: the tick is single-threaded in the Host process
and edit acks are WAL-fsync-bound on this VM, not network-bound;
loopback numbers do not generalize to LAN/internet latency.

Failure records from development (preserved in git history, not
hidden): initial server tests exposed (1) an SDK defect — raw target
deltas exceeded the protocol's move bound and stalled the sequence
(fixed by SDK-side normalization), (2) open doors still blocking when
tagged `solid` (fixed in sim), (3) revocation reading the post-revoke
role so M0 capabilities survived (fixed), (4) concurrent edits racing
`baseRevision` (fixed by server-wide M0-intent serialization), (5)
join resolving before the snapshot applied over real TCP (fixed in
SDK). No assertion was weakened; one tautological hash assertion in
MP-T30 was replaced with a real convergence assertion.

## FID-03 export disposition (pre-segment)

Delivered per review #23's ruling, in three units + one fix:

- **Unit A (`5ab850d`)** — `export-disposition.ts`: severity/disposition
  separation; rule registry with core blocks (compile, missing
  resources, unloadable structure, license non-compliance/unknown,
  M36 mandatory, hash mismatch) and waivable gameplay blocks; unknown
  types default to warn. Reports bind sceneRevision + sceneHash +
  QA/M13 hashes + per-finding object versions; rules version is a
  content hash of the registry. `validateDispositionReport` rejects
  stale/tampered reports with explicit reasons. FID03-T01..T10.
- **Unit B (`ae7deea`)** — `qa-disposition` pipeline stage in build +
  ForgeAX converter: export-time revalidation, stale-report rejection
  + recompute, audited waivers, `qaDisposition` in the manifest,
  shipped `qa-disposition.json` (timestamps stripped for
  reproducibility), failure zero-pollution. FID03-B01..B06.
- **Unit C (`11b84b9`)** — `exportDisposition` IPC + backend route,
  waivers through build/ForgeAX with operator bound to the
  authenticated actor, editor disposition panel (core rules show a
  lock note, no waiver control). E2E PASS
  (`tests/e2e-fid03-disposition.mts`,
  `docs/evidence/m34/fid03-summary.json`).
- **Fix (`6e03ebb`)** — `computeBuildDisposition` extraction shared by
  pipeline and Host preview (missed in unit C's commit; caught by
  typecheck, regression green).

Disposition status: **VERIFIED** within scope (block/warn/stale/
rule-version/waiver-audit/zero-pollution all tested). Policy evolution
is by `EXPORT_POLICY_VERSION` bump + registry change (rules version
hash invalidates old reports automatically); no M8 redo was needed.

## Platform notes

- **Linux:** VERIFIED (multi-process E2E + stress + browser E2E on
  this VM).
- **Web:** player join verified in headless Chromium (SwiftShader
  labeled); real-GPU/browser-matrix evidence remains EXPERIMENTAL
  per the platform matrix. Browsers cannot host.
- **Windows:** EXPERIMENTAL — Node `net`/HTTP transports are
  platform-neutral and the M17 TCP lessons apply (loopback default,
  explicit LAN bind), but no real-Windows multiplayer run exists yet.
  TD-010 (LockFileEx) remains NOT VERIFIED and gates any Windows
  authority claim.
- macOS/Android/iOS: UNSUPPORTED (unchanged).

## Known limits

- No TLS: tokens and traffic are plaintext on the wire. LAN/localhost
  trust model only; do not expose ports publicly.
- Session outcome cache is in-memory (4096 FIFO); across a server
  restart, non-M0 outcomes (e.g. talk) rely on M0 dedupe only for
  scene mutations. Talk-quest progress resets on restart.
- Avatar respawn on resume (position is session state).
- One room per scene/host; no cross-scene sessions, no matchmaking.
- `maxPlayers` default 16 connected sessions (configurable; stress
  evidence covers 16).
- The in-process fault shim is a simulation; real-network evidence is
  the TCP/WS multi-process E2E on loopback. LAN latency/loss profiles
  are NOT VERIFIED.

## Commits

`5ab850d` FID-03 A · `ae7deea` FID-03 B · `11b84b9` FID-03 C ·
`6e03ebb` FID-03 fix · `703e886` M34 core package · `c586e70` host
embedding + backend · `48ce6a3` editor panel + player join ·
`fa5c9e7` E2E + stress · `8e04be3` browser E2E · `f7a406f` guide +
manifest. Bridge: completion report goes to review #24; M35 does not
start until the verdict.
