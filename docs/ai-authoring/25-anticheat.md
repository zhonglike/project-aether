# 25 · Anti-Cheat for Networked & Competitive Play (Server Authority, Detection, Evidence)

Aether's anti-cheat is a **server-side** system for games built on
the M34 authoritative multiplayer host (chapter 11): server-side
recomputation of movement and shots, input-integrity checks,
visibility culling before anything is sent, statistical anomaly
detection, graded disposition, and hash-chained evidence that
supports independent appeal replay. It is **not** a kernel-level
anti-cheat and it does not inspect the player's machine. Clients
submit intent only; every authoritative outcome is recomputed on
the server. Soft-lock aim assistance on visible targets can be
detected statistically and dispositioned in grades, but no
server-side system can promise to eliminate every form of aim
assistance — Aether's design removes the information that
wallhack-fed lock-on needs, recomputes every claimed hit, and
treats residual statistical signals as graded risk, never as
automatic permanent bans.

## When to use it

- Any networked game on the M34 host gets the gate by default
  (the Core Host enables anti-cheat on `mpStart`).
- Competitive modes additionally set `anticheatCompetitive: true`
  at start: joins fail closed while anti-cheat health is
  DEGRADED, and competitive seeds come from server entropy.
- Register game-specific visibility with `entityVisibilityOf`
  (server option) so hidden entities never reach the wire.
- Tune the versioned rule set (movement caps, fire intervals,
  detection thresholds, disposition ladder) per game — a racing
  game raises `movement.maxSpeed`; a shooter tightens aim
  thresholds. Rule changes are new versions, applied at session
  start; evidence always binds the version that produced it.

## Core model (binding)

- **One authority.** The M34 Core Host remains the only authority
  (M0 scene writes + authoritative simulation). Anti-cheat adds
  no second network or state authority; it gates intents before
  they reach the simulation and audits outcomes after.
- **Identity-bound disposition.** Disposition state binds to the
  player identity (`name:<name>` on the LAN host), not the
  connection, so reconnecting cannot whitewash a ban. Account
  systems beyond the host's identity binding are out of scope.
- **Detection ≠ punishment.** Detectors produce findings and a
  risk score; the disposition engine alone decides actions.
  Statistical risk caps at kick; a ban requires either repeated
  deterministic violations or an admin confirming a
  pending-review case (multi-class risk ≥ threshold). A single
  signal — including a very high hit rate — never permanently
  bans by itself.
- **Evidence for every action.** Every reject, flag and
  disposition appends a hash-chained evidence record binding the
  rule-set version + hash, input sequence range, authoritative
  state hash, metrics and verdict. Movement/shot records carry a
  replay payload so an appeal can recompute the verdict
  independently (`replayEvidencePackage`); tampering with any
  field breaks the record's self-hash and the chain.
- **Fail closed.** Invalid rules or a stale health heartbeat put
  the system in DEGRADED: competitive joins are refused with
  `AC_DEGRADED` and health never reports HEALTHY on bad rules.
- **Clients learn dispositions, not detectors.** Player-facing
  notices are generic ("abnormal behavior recorded; continued
  violations escalate"). Reason codes, thresholds and metrics
  stay server-side in evidence and audit.

## The six subsystems

1. **Server-authoritative recomputation.** Movement claims are
   validated against the authoritative baseline (speed,
   acceleration, teleport bounds; borderline speed is flagged,
   not rejected). Shots are recomputed with bounded lag
   compensation (`fire.maxRewindMs`): fire-rate gate, rewind to
   the client's timestamp against recorded position history,
   geometric hit test, damage from the server table only —
   client-claimed damage is ignored and flagged. Spread is
   server-derived.
2. **Input integrity.** Per-player sequence tracking with
   idempotency keys: replays converge as duplicates (never
   re-applied) or reject as `AC_REPLAY` when a sequence repeats
   under a forged key; bounded reorder buffers and releases in
   order; expired timestamps (`AC_EXPIRED`), unauthorized kinds
   per role (`AC_UNAUTHORIZED`), and token-bucket rate limits
   (`AC_RATE_LIMITED`) reject with evidence. On the M34 host,
   transport sequencing stays with M34; the gate pre-checks
   ban/authorization/expiry and records integrity violations
   (e.g. duplicate-without-outcome → `AC_REPLAY`).
3. **Visibility culling.** Frames and snapshots are culled per
   viewer before send: hidden entities are omitted entirely,
   partial entities keep only whitelisted fields. The host
   applies distance culling (`anticheatViewRadius`) plus the
   game's `entityVisibilityOf` registration, filters scene-delta
   ops for hidden entities, and strips hidden entities from
   snapshots. `scanForLeaks` deep-scans any outbound payload for
   forbidden ids/fields/values — use it in your own tests.
4. **Anomaly detection.** Deterministic violation counters,
   integrity counters, borderline-move ratio, aim snap detection
   (large angle jump + hit within a short window), aim
   angular-velocity p95, and a hit-rate z-test against a
   configured baseline. Findings carry signal classes
   (deterministic / aim / hitrate / movement / integrity /
   honeypot) and severities; the risk score weights classes
   (deterministic 40, aim 25, integrity 20, hitrate 15, movement
   10, honeypot 5 by default). Honeypots are an auxiliary
   experimental signal only — they never escalate beyond warn by
   themselves.
5. **Graded disposition.** Ladder: observe → warn → rate-limit →
   kick → ban-pending-review → ban. Deterministic counts drive
   kick (default ≥3) and ban (default ≥6); risk drives warn
   (≥30) and kick (≥60); ban-pending-review needs risk ≥90
   across ≥2 signal classes and an admin `confirmBan`. Every
   action executes with an evidence id and an audit entry.
   `overturn` lifts a ban on appeal and is itself chained.
6. **Health self-check.** Rule-set validation (domains +
   monotonicity) and a heartbeat: invalid rules or a heartbeat
   older than 5 s ⇒ DEGRADED, `competitiveAllowed: false`.

## Competitive seeds

Competitive match seeds must come from server entropy, never
from the client and never from a weak PRNG:
`generateCompetitiveSeed()` (crypto `getRandomValues`, uint32)
fails closed when no cryptographic source exists. Seeds and RNG
state are server-side only; projections and wire payloads must
never carry them (the G4 integration test leak-scans every
projection for seed/RNG fields and opponent hand/deck ids).

## Authoring (editor)

The **Anti-Cheat** panel shows health, competitive admission,
the active rule-set version, evidence count + chain integrity,
per-identity dispositions (including offline banned identities),
and the latest evidence records. Admins can confirm a
pending-review ban, overturn a ban (appeal), and export a
player's evidence package (JSON) for independent replay. Rules
are supplied at session start (`anticheatRules` in the mpStart
body, alongside `anticheatCompetitive` / `anticheatViewRadius`);
the panel never edits live rules silently.

## Player notices

The exported player maps server codes to generic notices:
`AC_WARN` (recorded, escalation warning), kick (removed,
appealable), `AC_BANNED` (identity banned, reconnect stops),
`AC_DEGRADED` (competitive closed). No detection details are
shown.

## Samples

- **G4 Ember Duel online** (`tests/e2e-g13-anticheat.mts`
  AC-T25): two seats play a full match through the gate with a
  server-entropy seed; forged opponent-card plays and replayed
  intents reject with zero state change; every projection is
  leak-scanned (58 checks, zero leaks).
- **G5 Harbor Loop online** (AC-T26): a full race under input
  gating; forged finish claims, replayed input batches and
  amplified inputs reject; standings are server-derived.
- **Browser** (`tests/e2e-g13-browser.mts` AC-T27): cheat client
  warned → kicked → banned; browser player refused with
  `AC_BANNED`; panel overturn; player rejoins.

## Fault semantics

- Rejected intents never change authoritative state; the
  rejection itself is evidence.
- A broken evidence chain at startup puts the host in DEGRADED
  (competitive closed) and audits `anticheat.evidence-broken`;
  evidence files persist next to the scene
  (`anticheat-evidence.jsonl`, `anticheat-rulesets.json`,
  `anticheat-bans.json`) and survive M28 backup/restore.
- Kicked sessions cannot apply intents during the close grace
  window; terminal errors flush before close.

## Performance baseline (read before quoting numbers)

AC-T23 on the shared VM (accepted path, load uncontrolled —
order-of-magnitude only): 10k intent checks ≈ 106 ms, 10k
movement checks ≈ 12 ms, culling 100×500 entities ≈ 80 ms.
Reject paths cost more (evidence append + disposition decide).
GPU/real-device numbers are NOT VERIFIED.

## Verified scope & boundaries

- **G13-Core VERIFIED** (server recomputation, input integrity,
  culling + leak scans, evidence chain + appeal replay, health
  fail-closed): AC-T01…T13, T17…T24, M34 integration tests,
  browser AC-T27 (software path, SwiftShader).
- **G13-Detection VERIFIED within stated metrics**: aimbot
  sample detection 20/20 flagged; pro-player sample false-ban
  0/20 and false-kick 0/20 (AC-T14/T15). These are synthetic
  sample metrics, not a claim about arbitrary real cheats.
- **Competitive integration**: G4 card competitive and G5 racing
  competitive are verified at the integration level above
  (gate + culling + server-derived outcomes on LAN host scope).
  Public-internet deployment (TLS, NAT traversal, matchmaking,
  cross-server ban lists, account identity) is NOT VERIFIED —
  see TD-047.
- Not provided: kernel-level protection, client-machine
  inspection, ML-based detection, spectator-delay systems.
  Claims of eliminating aim assistance entirely are not made
  and must not be made by games built on this module.
