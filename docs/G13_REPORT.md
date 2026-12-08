# G13 Report — Self-Built Anti-Cheat (2.3.0 module 9)

Design-first per bridge #44: `docs/G13_PLAN.md` (threat model
T-A…T-K, system boundary, server-authority interface, input
integrity protocol, visibility-culling model, detection-rule
interface, evidence format, disposition/appeal flow, attack
matrix AC-T01…T28) landed before implementation. G13 reuses the
M34 Core Host authority model; no second authority network was
built. Branch `g13-anticheat` on baseline `b78f294` (G6 merged,
#44 PASS WITH ACTIONS). Evidence: `docs/evidence/g13/`.

## Capability claim (Core and Detection registered separately, per #29)

- **G13-Core VERIFIED** (software path): server-authoritative
  recomputation (movement speed/accel/teleport bounds with
  borderline flagging; shot fire-rate gate, bounded rewind,
  geometric hit test, server-table damage, server-derived
  spread), input integrity (replay/reorder/expiry/authorization/
  rate-limit with evidence), pre-send visibility culling with
  deep leak scans, hash-chained evidence with independent appeal
  replay (per-record self-hash + verdict recomputation),
  fail-closed health (invalid rules / stale heartbeat ⇒
  DEGRADED, competitive closed), identity-bound disposition
  surviving reconnects and restarts.
- **G13-Detection VERIFIED within stated synthetic metrics**:
  aimbot sample detection 20/20 flagged; pro-player sample
  false-ban 0/20, false-kick 0/20 (AC-T14/T15). Detection and
  punishment are separate; statistical risk caps at kick; bans
  require deterministic counts or admin confirmation of a
  multi-class pending-review case. These metrics describe the
  constructed samples, not arbitrary real cheat tools.
- **Competitive integration (LAN-host scope)**: G4 Ember Duel
  online match completed under the gate (server-entropy seed,
  forged/replayed intents rejected with zero state change, 58
  projection leak scans clean); G5 Harbor Loop online race
  completed under the gate (forged finish/replay/amplified input
  rejected, server-derived standings). G4/G5 competitive
  maturity is registered at this integration level only.
- **NOT VERIFIED**: public-internet deployment (TLS, NAT,
  matchmaking, cross-server bans, account identity), RTS/voxel
  competitive integration samples, ML detection, spectator
  delay, GPU/real-device performance, high-concurrency load.
  Kernel-level protection is not provided and not claimed.
  Soft-lock on visible targets is handled statistically with
  graded disposition; no claim of eliminating aim assistance is
  made anywhere in code, docs, or UI copy.

## What was built

### `@aether/anticheat` (new package, pure TS)

- `rules.ts` — versioned `RuleSet` (`g13-rules-1.0.0` default:
  movement/fire/input/aim/hitRate/disposition/honeypot),
  `canonicalJson`, `ruleSetHash`, `validateRuleSet` (domain +
  monotonicity), `generateCompetitiveSeed()` (crypto entropy,
  fail-closed).
- `authority-check.ts` — `validateMovement` (AC_TELEPORT /
  AC_SPEED / AC_ACCEL rejects, AC_BORDERLINE_SPEED flag),
  `PositionHistory` bounded rewind buffer, `validateShot`
  (AC_FIRE_RATE, bounded AC_REWIND, AC_FORGED_HIT, AC_HIT_MISS,
  AC_UNKNOWN_WEAPON, AC_DAMAGE_CLAIM flag; damage always from
  the server table), deterministic `serverSpread`.
- `input-integrity.ts` — `InputIntegrityTracker`: role-kind
  authorization, expiry, idempotency-key duplicate convergence,
  replay rejection, bounded reorder, token-bucket rate limits
  (count + bytes).
- `culling.ts` — `cullEntities` (hidden omitted, partial
  field-whitelisted), `cullFrame`, `scanForLeaks` deep scan.
- `evidence.ts` — `EvidenceChain`: append-only SHA-256 chain;
  records bind rule version+hash, input seq range, authoritative
  state hash, metrics, verdict, optional replay payload;
  `verify`, `fromLines` (throws on chain break),
  `exportPackage`, `replayEvidencePackage` (self-hash +
  monotonic-id verification, then independent verdict
  recomputation).
- `detection.ts` — `DetectionTracker`: deterministic/integrity/
  honeypot counters, borderline-move ratio, snap-hit detection,
  aim angular-velocity p95, hit-rate z-test; weighted
  multi-class risk with explainable findings.
- `disposition.ts` — `DispositionEngine`: observe → warn →
  rate-limit → kick → ban-pending-review → ban; every action
  evidence-bound; `confirmBan` (admin, pending-only),
  `overturn` (appeal), `rebindEvidence` for restarts.
- `health.ts` — `AntiCheatHealth`: invalid rules or stale
  heartbeat (>5 s) ⇒ DEGRADED, `competitiveAllowed=false`.
- `engine.ts` — `AntiCheatEngine` facade (`checkIntent`,
  `preCheckIntent` for M34-owned sequencing,
  `recordIntegrityViolation`, `recordDeterministicViolation`,
  `checkMovement` with fixed-dt audit, `checkShot`,
  `recordAim`, `recordHoneypot`, `cullForViewer`, `sweep`,
  `drainActions`, evidence export/replay, confirm/overturn,
  restore). Disposition decisions carry a signature watermark:
  unchanged detection signatures are not re-decided (prevents
  warning/evidence spam and the rejoin-instant-rekick loop that
  would block cumulative escalation).

### M34 integration (`@aether/multiplayer` + Core Host)

- Anti-cheat enabled by default on `mpStart` (competitive mode
  and view radius opt-in; versioned rules pass through
  `anticheatRules`).
- Identity bound to player name (`name:<name>`); banned names
  refused at hello (`AC_BANNED`); competitive + DEGRADED
  refused (`AC_DEGRADED`). Terminal errors flush before close
  (`sendAndClose` grace); kicked sessions cannot apply intents
  during the close window.
- Intent gate: `preCheckIntent` (ban/authorization/expiry) in
  front of M34 sequencing; duplicate-without-outcome recorded
  as `AC_REPLAY`; amplified move input (>1.001 magnitude)
  deterministically rejected `AC_SPEED` with evidence; yaw
  feeds aim detection; per-tick displacement audit at fixed dt.
- Culling: distance culling (`anticheatViewRadius`, own avatar
  always visible) + game-registered `entityVisibilityOf`;
  frames, scene-delta ops and snapshots all culled pre-send.
- Disposition execution on tick: generic `AC_WARN` (no
  detection details), kick, identity-bound ban persisted
  independently of live sessions; every action audited with its
  evidence id. Evidence/rulesets/bans persist beside the scene
  and restore on start; a broken chain starts DEGRADED.
- Core Host IPC `mpAnticheat`, `mpAnticheatEvidence`,
  `mpAnticheatExport`, `mpAnticheatConfirmBan`,
  `mpAnticheatOverturn` (all `scene.admin`); backend routes
  under `/multiplayer/anticheat`; status dispositions include
  offline identities (appeals stay administrable).

### Editor / player

- `AnticheatPanel` (tab 反作弊 / Anti-Cheat, zh/en parity):
  health + competitive admission, rule-set version, evidence
  count + chain integrity, per-identity dispositions with
  confirm-ban / overturn / export-evidence actions, latest
  evidence log. Rules apply at session start; the panel never
  edits live rules silently.
- Player notices (`MultiplayerClient.onError/onKicked` +
  player mapping): generic wording only — warn recorded, kick
  appealable, banned identity stops reconnect, degraded closes
  competitive. No thresholds, metrics, or reason classes reach
  clients.

### Guide / manifest

- Guide chapter 25 (`docs/ai-authoring/25-anticheat.md`) +
  index row; capability manifest `anticheat` section
  (registry-generated, `--check` green: 111 commands, 34
  components, 122 backend routes).

## Verification evidence

- Unit: `@aether/anticheat` **28/28** (rules validation,
  movement/shot authority, integrity replay/reorder/expiry/
  unauthorized/rate, culling + leak scan, evidence tamper +
  replay, aimbot-vs-pro, single-signal no-ban, pending-review
  confirm, DEGRADED health, teleport→kick→ban escalation,
  legal play zero findings, disposition watermark).
- M34 integration: `@aether/multiplayer` **36/36** (28
  pre-existing + 8 G13: AC-T01 amplified move, AC-T05 replay,
  AC-T07 expiry, AC-T11 hidden-entity wire scan, AC-T19
  degraded competitive block, AC-T09/T24 kick→rejoin→ban +
  restart persistence, honest co-op unaffected, M34 revocation
  precedence — failure record 12).
- E2E `tests/e2e-g13-anticheat.mts` **ALL PASS**
  (`docs/evidence/g13/e2e-g13-anticheat.json`): AC-T01…T13
  deterministic matrix (zero authoritative change on rejects),
  AC-T14/T15 dual metrics (20/20 vs 0/20), AC-T17 ladder
  warn→kick→ban evidence-bound, AC-T18 appeal replay +
  overturn, AC-T19 DEGRADED (bad rules + stale heartbeat),
  AC-T20 rule-version binding, AC-T23 perf baseline (accepted
  path: intent 106 ms/10k, movement 12 ms/10k, cull 80 ms/
  100×500; shared VM, load uncontrolled, order-of-magnitude
  only), AC-T24 M28 backup/restore evidence integrity,
  AC-T25 G4 online (winner p2, 58 actions, 58 leak checks,
  2/2 cheats rejected), AC-T26 G5 online (1736 steps, winner
  ai-mira, 224 movement audits, 3/3 cheats rejected).
- Browser `tests/e2e-g13-browser.mts` (AC-T27, SwiftShader):
  competitive host HEALTHY; cheat warned (generic) → kicked →
  cumulative identity-bound ban; honest client unaffected;
  exported package replays (12 conclusions); browser player
  under banned name refused `AC_BANNED`; panel shows
  disposition + evidence; panel overturn lifts the ban; player
  rejoins. Screenshots `docs/evidence/g13/g13-0*.png`.
- Regressions (final sweep, 2026-12-08): anticheat 28/28,
  multiplayer 36/36, G13 E2E ALL PASS re-run after all fixes;
  module E2Es green — G1, G2, G3, G4 (CARD-16 scoped guard),
  G5 racing + continuity, G6 voxel (VOX-14 attempts classified
  CONTAMINATED under shared-VM load; TD-007 stays OPEN), G8
  RTS, M34 multiplayer, M18 versioning, G14 MCP 64/64, VN
  galgame + export. Three regression findings fixed en route
  (failure records 12–14). Typechecks clean (anticheat,
  multiplayer, core-host, editor, player); backend routes
  compile; manifest `--check` green (111 commands, 34
  components, 64 nodes, 122 routes).

## Bridge #29/#44 requirements, item by item

- **AC-01…13 (hard failures)**: client never decides position/
  damage/fire-rate/hit (recomputed; AC-T01…T04, T21/T22);
  known replay/forged/unauthorized inputs reject (T05…T08);
  deterministic violations reject + audit with zero state
  change (T01/T25/T26 hash assertions); culling removes data,
  not just visuals (T11 + T25 wire scans); every punishment
  binds event/rule/state via evidence id + rule hash (T17/T20);
  auto-ban only via deterministic count with full chain, or
  admin-confirmed pending review (T17 + unit); evidence is
  server-side append-only, client tamper breaks self-hash
  (T12); reconnect/replay/session-switch cannot bypass
  (identity binding, T09/T24/T27); rate-limit/ban execution
  stays inside M34 permission paths (no authority bypass);
  detector failure reports DEGRADED, never healthy (T19);
  AC-11 false-positive threshold: pro sample 0/20 bans, 0/20
  kicks (T15); AC-12 appeal reconstructs basis by independent
  replay (T18/T27); AC-13 old evidence retains its rule
  version + embedded rule-set snapshot (T20).
- **AC-14…19**: competitive samples run through the gate, no
  client-authority acceptance (T25/T26); single implementation
  (`@aether/anticheat` + M34 integration, no second authority);
  gate cannot be silently disabled in competitive mode
  (DEGRADED closes joins, T19); specialized security tests are
  the AC-T matrix itself; detection→punishment subjects are
  the same identity key end-to-end; competitive maturity claims
  are scoped to the integration evidence (this report, TD-047).
- **AC-20…28**: no hidden-entity data on the wire (T11/T25);
  forged hits rejected (T04); illegal-history/excess rewind
  rejected (T22); single aim metric never bans (unit +
  T15; ban paths are deterministic-count or multi-class
  admin-confirmed); client spread/recoil never consulted
  (server-derived spread, damage table); honeypot is auxiliary
  only, capped at warn, with its own evidence records (T13);
  no soft-lock-elimination claim anywhere (docs/UI copy
  audited); detection, punishment and appeal share one
  evidence chain (T17/T18/T27).
- **Aimbot three defenses (#29)**: wallhack-fed lock-on cut by
  culling (T11/T25); visible-target soft-lock handled by
  statistical detection with graded disposition only (T14/T15);
  forged hits recomputed (T04). Lag compensation bounded
  (T22). Honeypot experimental-auxiliary (T13).
- **#44 G13 specials**: design-first plan landed before code;
  M34 authority reused; Core/Detection separately accepted;
  competitive maturity ≤ G13 integration maturity (G4/G5
  registered at LAN integration level; G8/G6 competitive stays
  NOT VERIFIED pending their own integration samples);
  health self-check fail-closed; evidence + appeal on one
  chain; browser E2E with cheat injection + screenshots.

## Failure records (kept, not hidden)

1. **Displacement-audit false positives (U3)**: wall-clock dt
   (≈1 ms between ticks under test) made legal movement read as
   AC_ACCEL. Fixed by auditing at fixed tick dt; sim walk/sprint
   speeds verified under the cap. No assertion weakened.
2. **Terminal-error drop (U3)**: send+immediate-close dropped
   AC_BANNED/kick messages on the in-process transport
   (microtask vs close race). Fixed with `sendAndClose` flush
   grace; also applied to `kick()`.
3. **Sweep evidence spam (U3)**: sweep appended observe evidence
   every tick. Fixed by zero-finding gating (later generalized
   by the signature watermark, item 7).
4. **Ban lost after kick (U3)**: ban execution depended on a
   live session; a prior kick removed it first. Fixed:
   identity-bound ban execution independent of sessions.
5. **Tick scope bug (U3)**: `s is not defined` in the tick
   audit path, caught by integration tests; fixed by hoisting
   the session lookup.
6. **Evidence replay did not verify hashes (U4)**: appeal
   replay recomputed verdicts but a tampered `metrics` field
   still passed. Fixed in product: `replayEvidencePackage` now
   verifies per-record self-hashes + id monotonicity before
   recomputation (AC-T12 tamper case).
7. **Sweep re-decision loop (U5, found by browser E2E)**:
   sweep re-decided the same disposition every tick — warn-level
   players would receive warning/evidence spam, and a kicked
   identity rejoining was re-kicked by the sweep before it
   could commit a new violation, so cumulative escalation to
   the ban threshold could never happen over real WS (the
   in-process test masked it). Fixed with a detection-signature
   watermark in `maybeDispose`; regression unit test added
   (28th test). Browser E2E then showed ban at session 4.
8. **Offline overturn did not clear the ban (U5)**: overturn
   only removed `bannedNames` when a live session existed, so
   an offline identity stayed banned after a successful appeal.
   Fixed: identity-bound clearing regardless of session.
9. **AC_WARN leaked the reason code (U5)**: warning message
   embedded `reasonCode`. Replaced with generic wording;
   reason codes remain server-side in evidence/audit.
10. **Test-design failures (U4, corrected without weakening
    assertions)**: pro-player simulation shot every 100 ms —
    below the 120 ms fire-rate floor — legitimately accruing
    deterministic violations (cadence corrected to 150 ms);
    perf loops initially ran the reject path (instant-accel
    movement, over-bucket intent rate) — reworked to measure
    the accepted path with zero-reject assertions, reject-path
    cost recorded separately in this report.
11. **Browser E2E cold-start (U5)**: first run failed scene
    open (core host readiness >20 s under load); retry loop
    added (same pattern as G6 browser E2E).
12. **Revocation error-code precedence (U6 regression)**: M34
    revocation demotes a session to spectator; the anticheat
    gate then rejected its edits as `AC_UNAUTHORIZED` before
    M34 could surface `MP_PERMISSION_REVOKED` (rejection and
    zero state change were correct; the code changed). Found
    by `tests/e2e-m34-multiplayer.mts`. Fixed: the gate is
    skipped for revoked non-move intents so `applyIntent`
    rejects with M34 semantics; regression unit test added
    (multiplayer 36/36) and the M34 E2E passes again.
13. **Competitive-guard boundary evolution (U6 regression)**:
    CARD-16/RACE-16/RTS-17/VOX-15 asserted "no competitive
    VERIFIED claim anywhere (G13 pending)". With AC-T25/T26
    LAN-host integration evidence earned, the blanket ban no
    longer matched the registration. Guards were rewritten to
    the scoped boundary — every competitive/networked VERIFIED
    mention must be LAN/AC-T scoped, public competitive areas
    must stay NOT VERIFIED, LAN integration areas must be
    registered — preserving the hard-failure intent (no
    unscoped/public competitive claim) at the new boundary.
    Manifest registrations updated to match (cards/racing LAN
    areas VERIFIED, public areas NOT VERIFIED, anticheat
    Core/Detection/public areas added; RTS/voxel competitive
    unchanged NOT VERIFIED).
14. **Pre-existing stale G14 assert (U6 regression)**: G14 E2E
    A2 hardcoded 87 manifest commands; counts reached 111 in
    earlier module regens (baseline already 111 before G13).
    A2 now asserts exact equality against the manifest counts
    file instead of a frozen number. Also recorded: the G6
    regression run hit the 1200 s harness timeout inside
    VOX-14 under shared-VM load (no failures before the
    timeout); re-run with a longer budget.

## Residuals (TD-047)

Public-internet deployment, account identity, cross-server
bans, ML detection, spectator delay, rule hot-update, evidence
rotation/capacity governance, real-device + concurrency
performance: all OPEN in TD-047. TD-042(1)/TD-044(1) narrowed to
LAN-integration-verified with public deployment still open;
TD-045(1)/TD-046(1) remain NOT VERIFIED pending RTS/voxel
competitive integration samples.

## Maturity registration recommendation

- G13-Core: **VERIFIED** (software path; AC-T01…T13/T17…T24,
  M34 integration, browser AC-T27).
- G13-Detection: **VERIFIED within stated synthetic metrics**
  (AC-T14/T15); real-cheat-sample metrics remain TD-047(2).
- G4 competitive: **integration-verified (LAN host scope)**;
  public competitive NOT VERIFIED (TD-047).
- G5 competitive: **integration-verified (LAN host scope)**;
  public competitive NOT VERIFIED (TD-047).
- G8/G6 competitive: **NOT VERIFIED** (no integration samples
  yet; must not borrow G4/G5 evidence).
- GPU/real-device: NOT VERIFIED. Next module per 2.3.0 order:
  **G10 rhythm**, then G15-A native kernel foundation, then the
  2.3.0 release gate.
