# Review #23 — M17 + P5 Checkpoint (2026-12-05 15:42 CST)

Source: ChatGPT review bridge conversation (5), bridge message #23.

## Verdicts

- **M17 PASS. P5 PASS WITH ACTIONS — Phase 5 formally closed.** Retained: TD-010 HIGH/OPEN (owner-PC winlock evidence), Windows EXPERIMENTAL, GPU NOT VERIFIED, macOS/Android/iOS UNSUPPORTED, ZaoHua host NOT VERIFIED, TD-007 OPEN, TD-019 NOT VERIFIED. P5 closure does not zero tech debt.
- **M26-ACTION-02 CLOSED** (invariant/budget split accepted; closure covers the mechanism, not all-hardware performance guarantees).
- **FID-03 export policy: conditional blocking approved.** Separate `severity` (info/warning/error/critical) from `exportDisposition` (allow/warn/block). BLOCK: compile failure, missing resources, unloadable scene structure, license non-compliance/unknown license, M36 mandatory quality-gate violations, deterministic severe permission/save/build-security issues. Ordinary fixable QA errors: rule-configured. Warnings/perf/visual: WARN/ALLOW. Rules declared in detector registry (not UI); re-validate at export (no stale reports); bind sceneRevision/object versions/rule version/report hash; core license/security/structure blocks not user-disableable via normal UI; waivers for non-core rules record operator/reason/rule ID/time; export failure gives explicit blocking reasons + locations; tests cover block/warn/stale-report/rule-version-change/waiver-audit/failure-zero-pollution. Enters governance baseline before M27; evolve by policy version with regression, no M8 redo.
- **Platform tiers endorsed**: Ubuntu 24.04 x86_64 SUPPORTED (must not be generalized to all distros/architectures), Web EXPERIMENTAL, Windows EXPERIMENTAL, macOS/Android/iOS UNSUPPORTED. winlock-results.json must map W1–W6 with real environment/lock evidence — a bare PASS string is not evidence.
- **Phase 6 APPROVED: M34 → M35 → M27, strict order.**

## M34 Multiplayer Framework — acceptance additions

Authoritative server model explicit; clients submit intents, never write authoritative scene directly; all scene changes via M0. Network messages: auth, session isolation, sequence numbers, idempotency, anti-replay. Tests: disconnect/reconnect, timeouts, duplicate packets, out-of-order packets, latency, packet loss. Server crash recovery must not create dual authority or duplicate commits. Permission revocation blocks subsequent writes. Multi-client concurrent edits: deterministic conflict handling + auditable results. Real multi-process or multi-device E2E required (simulated network alone insufficient). At least a 2-player complete game flow + higher-concurrency stress with real limits/bottlenecks reported. Single-writer authority must not become multi-client direct scene writes.

## M35 Localization & Accessibility — acceptance additions

Base localization must not depend on AI Provider credentials. Text resources separated from code; stable keys + missing-key diagnostics. Runtime language switching without restart. Chinese + English real UI/game flows verified. Long text, missing glyphs, placeholders, plural rules, overflow tests. Machine-translation failure must never block game startup. UI scaling, keyboard navigation, focus order, color contrast, subtitles. Input must not rely solely on color/sound/single modality. Language resource versioning, fallback, import/export validation. AI translation optional only, with human review flow; never overwrites formal resources directly.

## M27 Plugin SDK — acceptance additions

Manifest/ID/version/dependencies/compat ranges/conflict detection. Permission declaration, user authorization, revocation, persistence. Registering a node grants no scene-write or file access. All scene writes via M0. Sandbox, API boundaries, resource/network permission isolation. Plugin crash must not take down Core Host or other plugins. Lifecycle: install/load/enable/disable/uninstall. Upgrade/rollback transactional; failure must not pollute the old version. Tests: malicious manifests, dependency cycles, version conflicts, privilege escalation, crash injection. Extension points (nodes/tools/generators) bound by respective modules' permission + quality gates. Real runnable example plugin; clean-environment build/install/run/uninstall/upgrade. Must not modify M0 authority boundary or bypass M13/M14/M15/M16/M32/M36 governance.

## Governance

Each module declares dependencies/inputs/outputs/permission boundaries/acceptance criteria before starting. Modules run continuously; P checkpoints pause for bridge verdict (Muse never self-approves). Failure records preserved. No simulated success as real function; compile success ≠ platform support. Reports separate IMPLEMENTED/TESTED/VERIFIED with environment/commands/results/evidence/limits. No governance edits expanding own authority. Owner exceptions unchanged. KI-2026-12-05-EXAM-GATE stays a known limitation. Independent game exam becomes a long-term capability-verification system: after M34/M35/M27, an independent agent regresses Ember Vale or a new exam game.
