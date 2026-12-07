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
  sha256 8ec115852791 at report time); manifest regenerated + schema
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
- E2E D1–D15: capabilities (real commands/caps/maturity), project
  create/open via backend service, scene commands via Host/M0,
  transaction atomicity, undo/redo own-actor, asset import via M2
  pipeline (invalid asset rejected by pipeline validation; import
  goes only through `assets/import`, never raw stage/publish),
  QA (world-quality + export-disposition registered checks only),
  export build (admin; waivers rejected) + dedupe.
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
  verified equivalently via official SDK client (E2E 60/60, identical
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
(Pending — DSH exam + independent judge; see
`docs/evidence/g14/exam/`.)

### G Regression + fault injection
- Fault injection (E2E G1–G14): oversized params → VALIDATION;
  prompt-injection asset name treated as data (grants unchanged);
  ungranted-project snapshot resource denied; grant-filtered project
  list; host SIGKILL recovery; audit tamper detection; timeout
  surfacing; backend down/restart. Host-not-started covered by
  scene_open spawn path + HOST_UNAVAILABLE mapping (backend
  respawns hosts on demand; G5 exercises the respawn).
- Regressions (`docs/evidence/g14/regressions.json`): engine-core
  316/316, backend pytest 28/28, mcp-server 23/23, G14 E2E 60/60,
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

(Pending exam outcome. Gate per #38: VERIFIED requires protocol/tool
automation + permission/audit/idempotency/fault injection + three
harness real connections + DSH exam ≥80 with zero hard failures +
build/export/test boundaries + guide/manifest/TD complete +
regressions. Codex/Claude Code model-layer connections are
login-walled in this environment, so full VERIFIED is not claimable
from this evidence alone; see TD-043.)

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
