# Review Bridge #38 — G14 Agent Integration (MCP) Approved into 2.3.0

- Date: 2026-12-07 18:45 CST
- Bridge conversation: 「AI游戏引擎功能规划 (8)」 https://chatgpt.com/c/6b166d20-9ca8-83ec-8090-3d07750a2f35
- Origin: owner instruction 2026-12-07 18:39 — add agent-tool (DSH / Claude Code / Codex) plugin/MCP access to 2.3.0.
- Verdict: **APPROVED WITH MANDATORY SCOPE LIMITS** — new module **G14**, placed **G4 → G14 → G5**. Full text in the bridge conversation; binding rules below. G14 acceptance will be bridge **#39** (after #37 G4 acceptance).

## Placement and relations

Final 2.3.0 order: **G3 → G2 → G1 → G4 → G14 → G5 → G8 → G6 → G13 → G10**. G5 does not start until G14 passes acceptance. VM serial constraint unchanged; no parallel heavy modules. Rationale: G4's rules runtime + visibility culling is a good testbed for agent legality handling; later modules (G5/G8/G6/G13/G10) add MCP verification cases incrementally.

- **M27 Plugin SDK**: G14 reuses its capability-authorization model and rejection semantics; M27's subprocess isolation must never be presented as the external-agent security boundary.
- **M11 Agent Gateway**: stays in Phase 7 (multi-agent collaboration/governance); not merged into G14, not claimed done early. M11 may later reuse G14's MCP layer, agent-identity model, and audit interfaces.
- **M29 Security Sandbox**: not built; G14 must not expose unconstrained Shell, arbitrary scripts, or arbitrary filesystem access. Tools that cannot prove adequate isolation/input limits/audit completeness are marked **UNSUPPORTED**, never opened first and secured later.
- `capability-manifest.json` is a capability description and generation basis, **not** a security policy: being listed does not grant any agent the right to call.

## First-version deliverables (approved)

1. stdio MCP server on the official MCP SDK, SDK version pinned and recorded.
2. Tool mapping generated from or validated against `capability-manifest.json` (drift `--check`).
3. Tools / Resources / Prompts: capability query, controlled project create/open, M0 scene commands, M2 asset import (license gate intact), controlled build/export, registered QA/test capabilities, read-only resources (manifest, guide chapters, read-only scene snapshots), authoring prompt templates (templates carry no authority).
4. Harness integrations with real end-to-end connection tests (each: at least one controlled read + one authorized write): Claude Code (`.mcp.json` + plugin manifest), Codex (`config.toml` mcp_servers), DSH (MCP client config or cordis plugin — decided by real-environment test). Docs cover install, start, authorize, revoke, troubleshooting, security limits.
5. Agent identity, project-scoped grants (identity/project/scope/expiry), immediate revocation with linearized semantics vs in-flight submissions, audit linkage.
6. Protocol, permission, fault-injection, concurrency, audit, and independent-exam evidence.

Not approved: arbitrary Shell/scripts/commands; arbitrary filesystem access or direct project-DB writes; calling internal engine functions to mutate scenes; agent self-escalation or inherited admin rights; prompt-based permission substitutes; M11 multi-agent features; exposing arbitrary external build scripts before M29.

## Mandatory security constraints

Default read-only; writes require explicit grants. All authoritative writes go Core Host → M0 → WAL → apply → ACK; MCP success responses only after durable persistence confirmation (no early ACK). Delete/overwrite/restore require `scene.admin`-grade authorization (an agent's own claim of user consent in parameters is not authorization). Every write **and every permission rejection** leaves a traceable audit record (agent identity, tool name, project id, command id, authorization basis, result, audit-chain link). Resources are authorization-filtered read-only views — no mutable internal references, credentials, or other projects' data. Agent output, resource content, project assets, and external documents are untrusted input; embedded prompts are never authorization instructions. No second permission authority; no M0/M2/M27 gate bypass. Idempotency: retries/timeouts/concurrency never double-create, double-import, double-charge, or double-execute; concurrent MCP calls never break the single-writer model. Determinism: same initial state + same request + same grants ⇒ same authoritative result; nondeterministic outcomes (network/timeout) return explicit execution status, never leave the agent guessing.

## Acceptance checklist (A–G)

- **A Protocol**: initialize/tools-list/tools-call round-trips; Resources/Prompts list+read; schema↔manifest consistency with drift check; illegal/missing/mistyped params and unknown tools return explicit errors; permission-denied / Host-unavailable / internal-failure errors are explicit and stable; no unregistered internal capabilities exposed; SDK/protocol versions pinned with compatibility record.
- **B Permissions & audit**: default read-only; explicit grants only; identity↔command↔project↔audit linkage; immediate revocation; writes/rejections/timeouts/failures all traceable; no M0/M2/M27 bypass.
- **C Consistency**: idempotent retries; duplicate calls; concurrent calls; crashes before/after WAL write and after apply before ACK; MCP server and Host restarts; no confirmed-data loss, no double execution.
- **D Tools**: capability query (real capabilities, permission requirements, maturity, limits); project create/open via controlled project service; scene commands via Host/M0 with overreach rejected; asset import via M2 + license gate; build/export via existing controlled flows only; QA via registered test capabilities only (no arbitrary Shell); read-only resources; authoring prompts.
- **E Harnesses**: Claude Code, Codex, DSH each actually connect, discover tools, and complete ≥1 read + ≥1 authorized write; install/authorize/revoke/troubleshooting docs.
- **F Independent exam**: DSH (dsFlash1017) with only MCP tools + the authoring guide builds a playable small game end-to-end and exports it; independent judge, 100-point scale, **80 = pass line**; must include at least one illegal/overreach operation proving correct rejection handling; any hard failure fails the exam outright regardless of score. Full record of calls, rejections, errors, retries, audit, artifacts.
- **G Regression**: M0, M18, M27, M28, M34, G1–G4; all failure records and first-failure evidence preserved. Fault injection must cover: Host not started; Host exits mid-call; no permission / revoked permission; illegal params, unknown tools, oversized input; duplicate, out-of-order, concurrent requests; interrupted/timed-out tool execution + retry; MCP server restart; WAL-window crashes; permission change during resource read; malicious resource content attempting to induce overreach; audit-chain integrity verification.

## Hard failures AI-01…AI-18

AI-01 MCP write bypasses M0 · AI-02 authoritative change without a linkable audit record · AI-03 read-only grant performs a write · AI-04 unauthorized delete/overwrite/restore · AI-05 MCP server becomes a second authoritative writer · AI-06 agent identity not linkable to actual operations/audit · AI-07 revoked permission still executes protected operations · AI-08 retry causes double execution or confirmed-data loss · AI-09 concurrency breaks single-writer · AI-10 Resources leak unauthorized project/scene/sensitive data · AI-11 prompt/resource/parameter bypass of permission gates · AI-12 tool schema drifts from manifest undetected · AI-13 success returned before persistence confirmation · AI-14 Host faults/tool exceptions/permission denials silently swallowed · AI-15 unconstrained Shell/script/filesystem exposure · AI-16 unverified harness integration or security boundary marked VERIFIED · AI-17 M27 process isolation misrepresented as a complete agent sandbox · AI-18 MCP asset import bypasses the M2 license gate.

## Maturity gate

VERIFIED only when: protocol/tool-mapping automation passes; M0/permission/audit/idempotency/fault-injection passes; all three harnesses pass real connection tests; DSH exam ≥80/100 with zero hard failures; build/export/test capability boundaries verified; guide/manifest/platform boundaries/TD registration complete; M0/M18/M27/M28/M34 + G1–G4 regressions pass. Otherwise PARTIAL with TDs. "The MCP server starts / tools list / one demo worked" is never sufficient. Standing warning: MCP solves tool interoperability, not permission, security, consistency, or agent judgment — the acceptance bar is that the agent can do what it should, cannot do what it shouldn't, and every authoritative action it took is traceable.
