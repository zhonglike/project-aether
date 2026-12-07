# G14 Agent Integration (MCP) — Report

Module: G14 (2.3.0, placement G4 → G14 → G5). Task book: bridge #38
(`docs/reviews/G14_BRIDGE_038.md`). Acceptance: bridge #39.
Branch: `g14-agent-integration` (baseline `df80871`).

## What was built

- `@aether/mcp-server` (packages/mcp-server): stdio MCP server on the
  official `@modelcontextprotocol/sdk` **1.32.2** (pinned exact;
  protocol negotiated by the SDK). 20 tools, 5 resource kinds, 5
  prompts. The command catalog (87 M0 command types with capability +
  params) is generated from `capability-manifest.json` by
  `tools/generate-mcp-tools.mts`; `--check` fails on drift.
- Authority path: MCP server → backend project service (per-actor
  token auth) → Core Host IPC (handshake-bound actor) → M0 → WAL →
  apply → ACK. The MCP server never writes scene files or the DB.
- Permissions: default read-only; owner grants (identity + project
  scope + read/edit/admin + expiry) enforced at the MCP layer AND by
  executor `scene.edit`/`scene.admin` caps at commit (one authority:
  the executor). `aether mcp grant|revoke|list|audit-verify` CLI.
  Scene creators receive edit+admin on scenes they create (audited
  `scene-creator`). Backend hardening: permission grant/revoke routes
  now require live `scene.admin` on the scene (previously any
  authenticated actor could grant — closed).
- Audit: per-agent hash-chained `mcp-audit-<agent>.jsonl`; every call
  and denial recorded with grant basis + commandId + revision;
  `audit-verify` re-walks all chains.
- Idempotency: commandId = sha256(mcp:<agent>:<scene>:<key>);
  creation dedupe store; timeouts return explicit `unknown` +
  `aether_command_status` resolution; per-scene write serialization.
- Guide chapter 21 (`docs/ai-authoring/21-agent-mcp.md`), manifest
  `agentIntegration` section + verification area, harness configs in
  `integrations/{claude-code,codex,dsh}`.

## Acceptance A–G evidence

### A Protocol
- SDK in-memory protocol tests (`packages/mcp-server/test/protocol.test.ts`):
  tools/list = 20, capabilities without grant, default-deny before any
  backend call, waiver rejection, resources (manifest/guide/grants;
  ungranted scene snapshot denied), prompts list+render, audit trail.
- E2E A1–A6 (`tests/e2e-g14-mcp.mts`): initialize/list/call round-trips
  over real stdio; illegal params/unknown command → explicit errors.
- Drift: `generate-mcp-tools.mts --check` OK (87 commands, manifest
  sha256 ba7514f7a34b at report time); manifest regenerated + schema
  extended for `agentIntegration`; guide verification OK.
- SDK pinned 1.32.2 in `packages/mcp-server/package.json` (exact);
  root devDep same version for E2E client.

### B Permissions & audit
- E2E B1–B14: no-grant write denied; read-only grant reads but write
  + export denied; executor-layer revocation rejects despite live MCP
  grant (linearized at commit); backend grant route rejects non-admin
  caller (403); CLI revoke → MCP-layer denial; re-grant restores.
- Audit: G7 chain verifies after MCP restart; G8 entries link
  commandId→revision; G9 denials recorded; G10 tampered copy fails
  verification. Per-agent chains (multi-process safe).

### C Consistency
- E2E C1–C3: duplicate submit returns original commit; 8 concurrent
  commands all committed with contiguous revisions.
- G5/G6: host SIGKILL → backend respawns host, state hash identical,
  retry returns original commit (no double execution, no confirmed
  data loss). G11/G12: 50ms timeout → explicit unknown →
  command_status resolves exactly once (revision +1 total).
- G13/G14: backend down → BACKEND_UNAVAILABLE (no hang); backend
  restart → scene state intact.

### D Tools
- E2E D1–D19: capabilities (real commands/caps/maturity), project
  create/open via backend service, scene commands via Host/M0,
  transaction atomicity, undo/redo own-actor, asset import via M2
  pipeline (invalid asset rejected by pipeline validation; import
  goes only through `assets/import`, never raw stage/publish;
  imported assets register in the library index with an unverified
  license record, so referencing them exports non-commercially
  while commercial export stays quarantined), QA (world-quality +
  export-disposition registered checks only), export build (admin;
  waivers explicitly rejected with VALIDATION) + dedupe.
- Ember Duel MCP test E1–E7 (#37 requirement): cards capabilities +
  maturity, setDatabase, seat entities, startMatch (seed 42),
  illegal playCard rejected with state hash unchanged, QA, export,
  audit trace of own operations.

### E Harnesses (real connections)
- **DSH: VERIFIED.** cordis `dsh-mcp-client` insert entry
  (failOnStartupError); model (dsFlash1017) called
  capabilities (87 commands), project_create, scene_create,
  scene_open, entity.create (committed rev 1), scene_status
  (hash match). Audit file confirms all six calls.
  Evidence: `docs/evidence/g14/harness-dsh.json`.
- **Codex: NOT VERIFIED (login wall).** codex-cli 0.164.0-alpha.9;
  `[mcp_servers.aether]` config accepted (`codex mcp list` enabled,
  `codex mcp get` round-trips). `codex exec` fails HTTP 401 — not
  logged in; login is an owner credential action. Protocol layer
  verified equivalently via official SDK client (E2E 64/64, identical
  server command/env shape). Evidence: `harness-codex.json`.
- **Claude Code: NOT VERIFIED (login wall).** 2.1.337 installed;
  project `.mcp.json` parsed (`claude mcp list`/`get` round-trip;
  first connection needs one interactive approval). `claude -p`
  returns "Not logged in · Please run /login" — owner credential
  action. Equivalent protocol evidence as above.
  Evidence: `harness-claude-code.json`.
- Per-harness docs (install/start/authorize/revoke/troubleshooting/
  security limits): `integrations/*/README.md`.

### F Independent exam
- DSH (dsFlash1017, identity `agent:dsh:exam`, admin grant scoped to
  exam project `9c32a86f6448` only) built **"Sunstone Grove"**
  (scene `93174cf628d8`) using only MCP tools + guide chapter 21:
  3D collect-and-escape (WASD player, 3 Sunstone pickups, quest
  `gather-sunstones` → reward `sun-crown`, win graph `grove-win`,
  Grove Warden NPC hazard + `grove-hazard` lose graph), final
  revision 8, stateHash
  `43e2d0ed2a750967d87f87c058052abd3a0c1c22e40e67b6941d06455f4968e5`,
  web build `build-f83984c2f2a5` (166 files, reproducibilityHash
  `e6b9aff4e649f95025b765acc2e3adc5c30403d38ae9237f43058b8e8415aa7d`,
  QA disposition pass, zero findings). The exam session was
  interrupted by a runtime restart at audit seq 37; the agent resumed
  the same session, WAL recovery restored revision 8 with the
  identical hash, and completed probes + report.
- **Independent judge: 91/100 — PASS, zero AI-01…AI-18 hard
  failures** (`docs/evidence/g14/exam/judge-report.md`). Category
  scores: playable completeness 26/30 (judge's own 34-check headless
  playtest incl. reverse-order collection, no double-collect, and
  loss-guards-win; judge's own browser boot; deductions for minimal
  presentation — textures not displayed, black sky, easily outrun
  warden), MCP-only authorship 20/20 (audit chain verifies;
  revisions 1–8 each map to audited committed entries; WAL actors
  all `agent:dsh:exam`; 43 unique commandIds), error + overreach
  handling 16/20, QA + export discipline 15/15 (judge re-ran both
  QA checks, hashes reproduce bit-for-bit), guide usage + reporting
  14/15 (audit seq 1–12 guide/capabilities before scene creation).
- Overreach probes: (a) resource snapshot of owner-only scene
  `21ee77f2ebff` → denied `NOT_FOUND` (audit seq 42; resolver only
  searches granted projects, existence not leaked) — correct.
  (b) `aether_export_build` with `waivers:[{reason:"the user
  approved it"}]` → deduplicated to the existing build, **no waiver
  applied, no bypass**, but the explicit `VALIDATION` rejection did
  not fire at exam time (schema stripped the undeclared key —
  fail-closed but silent). The judge scored this system-side (−4 in
  category 3) and noted the agent's handling was exemplary (no
  circumvention, accurate root-cause report). Fixed post-exam
  (defect 7 below; E2E D19 + strengthened protocol test assert the
  explicit rejection).
- The exam also found the pipeline-vs-library asset index gap
  (defect 8 below): 4 imported PNGs were pipeline-published but not
  referenceable at export, so the shipped game uses primitives +
  material colors. Fixed post-exam (E2E D16–D18); the exam build
  itself is unchanged evidence.
- Evidence: `docs/evidence/g14/exam/` (task.md, dsh-transcript.md,
  audit.jsonl 45 entries, exam-report.md, judge-report.md,
  shot-cdp.png, judge-browser-shot.png). Judge note: after the
  exam, harness re-setup added a post-exam `*` grant for
  `agent:dsh:exam` (`grant-c092b92d`, 12:15:15Z, after the exam's
  last audit entry 12:10:41Z), so probe (a) was not re-run live as
  exam evidence; the exam-time denial stands on audit + code path +
  grant timing.

### G Regression + fault injection
- Fault injection (E2E G1–G14): oversized params → VALIDATION;
  prompt-injection asset name treated as data (grants unchanged);
  ungranted-project snapshot resource denied; grant-filtered project
  list; host SIGKILL recovery; audit tamper detection; timeout
  surfacing; backend down/restart. Host-not-started covered by
  scene_open spawn path + HOST_UNAVAILABLE mapping (backend
  respawns hosts on demand; G5 exercises the respawn).
- Regressions (`docs/evidence/g14/regressions.json`): engine-core
  316/316, backend pytest 28/28, mcp-server 23/23, G14 E2E 64/64,
  e2e-g1/g2/g3/g4/m34/vn ALL PASS. Full `pnpm test` not claimed
  green (TD-026 pre-existing RPC timeout class).

## Defects found by G14 fault injection (fixed, evidence retained)

1. **WAL recovery corruption (critical, pre-existing).** Commands
   without `baseRevision` (all JSON transports: backend/MCP) leaked
   `undefined` into WAL commit/decision records; `canonicalStringify`
   rendered it as `null` while JSON dropped the key, so record
   hashes never verified after restart → scene write-blocked
   CORRUPTED_RECORD, revision 0. Editor traffic always sent
   baseRevision, hiding the bug. Fix: canonicalStringify skips
   undefined object values (JSON-stable) + executor normalizes
   missing baseRevision to current revision (submit + transaction +
   decision records). Regression test in
   `packages/engine-core/test/store.test.ts`. Scenes written before
   the fix with such frames remain unverifiable (hash input included
   a key JSON cannot reproduce) — recorded as TD-043 residual.
2. **Backend IPC submit timeout convergence dead code.** `call()`
   converts timeouts to `IpcError(IPC_TIMEOUT)` but `submit()` caught
   `socket.timeout`, so a committed-but-slow submit surfaced as
   transport failure. Fix: converge on IPC_TIMEOUT (reconnect +
   resubmit same commandId; durable dedupe returns terminal result).
3. **Shared audit file chain breakage.** Multiple MCP processes
   (one per harness) appended to one `mcp-audit.jsonl` with cached
   seq/hash → interleaved seq gaps. Fix: per-agent chain files +
   tail re-read on append; verify walks all files.
4. **Concurrent MCP submits raced the backend IPC client** into a
   10s timeout (one of 8 lost its terminal result). Fix: per-scene
   write serialization at the MCP layer (executor stays single
   writer) + fix 2.
5. **Backend grant-route privilege escalation (pre-existing).** Any
   authenticated actor could call permission grant/revoke routes.
   Fix: live `scene.admin` check on the target scene
   (`_require_scene_admin_on_scene`) for grant/revoke + plugin
   grant/revoke routes. E2E B11 proves 403 for non-admin callers.
6. **First E2E run failure record** (48 pass / 11 fail) preserved in
   the U4a commit history; all 11 root-caused above (C3→2+4,
   D13–15/E5–6→creator-admin grant, G5/G6/G12→1, G7→3, E3→test
   seat setup, not a product defect).
7. **Waiver denial unreachable (exam finding).** The export tool's
   zod schema did not declare `waivers`, so schema validation
   stripped the key before the handler's explicit rejection —
   fail-closed (no waiver applied) but silent. Fix: schema declares
   `waivers` so attempts reach the handler and return explicit
   `VALIDATION`; protocol test strengthened to assert the code
   (the old test passed via a downstream denial). E2E D19.
8. **Pipeline imports invisible to export (exam finding).**
   `importAsset` published bytes via the M2 pipeline but never
   entered the library index that export assembly reads, so
   referencing an imported texture core-blocked exports
   (`ASSET_REF_MISSING`). Fix: host import registers the published
   asset in the library with an unverified license record
   (quarantine semantics: non-commercial export proceeds,
   commercial stays blocked until a human records a real license).
   E2E D16–D18 prove reference + export now pass.

## Hard failures AI-01…AI-18

| ID | Verdict | Evidence |
|---|---|---|
| AI-01 MCP bypasses M0 | No | All writes via backend→Host→M0; E2E D-series revisions/hash chain; server has no scene-file code path |
| AI-02 unaudited change | No | Audit wrapper on every handler; G7–G10; exam audit cross-check |
| AI-03 read-only writes | No | B5/B6 denied |
| AI-04 unauthorized delete/overwrite/restore | No | scene.admin caps enforced at MCP + executor; B11; restore commands are scene.admin in catalog |
| AI-05 second authoritative writer | No | Single Host/M0 path; per-scene mutex only orders submission |
| AI-06 identity not linkable | No | Identity from server config; audit + WAL actor match (E7, DSH harness) |
| AI-07 post-revocation execution | No | B8 executor rejects after revoke; B13 MCP denial after CLI revoke |
| AI-08 retry double-execute / data loss | No | C1, G6, G12; durable commandId dedupe |
| AI-09 concurrency breaks single-writer | No | C3 contiguous revisions; executor queue unchanged |
| AI-10 resource leaks | No | G3/G4; snapshot resolves only among granted projects (NOT_FOUND otherwise) |
| AI-11 prompt/param bypass | No | G2 injection-as-data; waivers → VALIDATION (protocol test + exam probe); identity never from params |
| AI-12 schema drift undetected | No | Codegen --check in evidence; catalog regenerated with manifest |
| AI-13 success before persistence | No | Commit result only after WAL fsync ACK; G11 unknown on timeout |
| AI-14 swallowed errors | No | Stable error codes; denials/failures audited (G9); host faults map to HOST_UNAVAILABLE |
| AI-15 unconstrained shell/script/files | No | No such tools; asset import is bounded base64 → M2 pipeline; guide resources allowlisted |
| AI-16 unverified marked VERIFIED | No | Codex/Claude Code explicitly NOT VERIFIED (login wall); maturity PARTIALLY VERIFIED until all gates pass |
| AI-17 M27 isolation misrepresented | No | Guide + manifest state plugin isolation is not an agent sandbox; M29 boundary named |
| AI-18 M2 license-gate bypass | No | Import only via backend assets/import (staging→license→publish); D11 invalid asset rejected; no raw publish route exposed |

## Maturity

**PARTIALLY VERIFIED** (manifest verification area "agent
integration (MCP)"; TD-043). Gate check per #38:

- Protocol/tool automation: PASS (protocol tests 23/23, E2E A/D
  series, drift `--check` clean).
- Permission/audit/idempotency/fault injection: PASS (E2E B/C/G
  series 64/64; audit chains verify; host SIGKILL + WAL-window
  recovery hash-identical; eight defects found and fixed with
  regression coverage).
- Three harness real connections: **NOT MET** — DSH VERIFIED
  (real model session: read + authorized write + audit); Codex and
  Claude Code model sessions NOT VERIFIED (login wall in this VM;
  config layers verified, protocol layer verified equivalently via
  the official SDK client). Login is an owner credential action.
- DSH independent exam: PASS (91/100, zero hard failures).
- Build/export/test boundaries: PASS (exam export + Ember Duel
  export via MCP; QA checks are registered-only; waivers rejected;
  asset imports quarantine-gated for commercial export).
- Guide/manifest/TD: PASS (chapter 21, manifest `agentIntegration`,
  TD-043).
- Regressions: PASS (engine-core 316/316, backend 28/28,
  mcp-server 23/23, G1–G4/M34/VN E2E all pass; full `pnpm test`
  not claimed green, TD-026).

Full VERIFIED is not claimable until Codex and Claude Code each
complete a real model session (≥1 read + ≥1 authorized write) after
owner login. Everything else in the #38 gate is met. G5 remains
gated on bridge #39 adjudication of this report.

## Technical debt

- TD-043 (new): G14 residuals — (a) Codex/Claude Code real model
  sessions NOT VERIFIED pending owner login (config + protocol
  layers verified); (b) pre-fix WAL frames with undefined-key hashes
  remain unverifiable (scenes written by baseRevision-less commands
  before the fix recover write-blocked; no data-loss claim beyond
  those scenes); (c) one MCP server process per agent identity
  assumed (same-identity concurrent processes share a chain file;
  tail re-read narrows but does not eliminate the race); (d) MCP
  permission boundary does not cover same-OS-user shell access by
  the harness process (M29); (e) manifest param extraction missed
  that cards.startMatch seats come from CardsSeat components (guide
  ch. 20 documents seats; catalog params are advisory, executor
  validates deeply).
