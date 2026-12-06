# Review Bridge #28 — VN/Galgame 2.2.0 (PASS WITH ACTIONS)

- Date: 2026-12-07 03:36 CST
- Bridge conversation: 「AI游戏引擎功能规划 (7)」 https://chatgpt.com/c/6b151e7f-5cd8-83ec-81cb-12dea81d57bd
- Subject: VN/galgame support as engine 2.2.0 (owner-sequenced before Phase 7)
- Verdict basis HEAD: `0ec6f3072bebdcee05f6c36da98b7ad6e79d050f`
- Evidence hashes at submission: VN_REPORT.md `c3289985…`, VN_KIRIKIRI_PARITY.md `4f44873d…`, RELEASE_NOTES_2.2.0.md (draft) `948f4b6e…`

## Verdict summary

**PASS WITH ACTIONS.** VN functional unit accepted; push to mainline
approved; release preparation approved. Public GitHub Release and
online-preview refresh remain owner-approved actions (GPT does not
substitute for the owner).

Answers to the three questions:
1. VN 2.2.0: PASS WITH ACTIONS (VN-A01…A06 below).
2. Android APK NOT VERIFIED: accepted for EXPERIMENTAL release;
   wording table mandated (Web VERIFIED / Windows EXPERIMENTAL /
   Android EXPERIMENTAL); forbidden phrasings listed.
3. Phase 7 order maintained: M18 → M28 → M22 → M23 → M10 → M12 →
   M29 → M11 → M20 → M21 → M19 → M24 → M25; M18 starts after the
   2.2.0 release flow completes; M27 reused, not re-accepted; open
   TDs (TD-010/019/033/034/035…) not auto-closed by this release.

## Pre-release actions (VN-A01…A06)

| ID | Action | Closure |
|---|---|---|
| VN-A01 | Mainline HEAD matches `0ec6f30…` | Verified at merge (fast-forward to vn-galgame tip incl. 8dae20c) |
| VN-A02 | Post-merge regression: VN unit, engine-core, VN E2E, full typecheck | VN 42/42, engine-core 249/249, e2e-vn-galgame PASS (2026-12-07 03:28–03:32); full typecheck run recorded in dev log |
| VN-A03 | Release notes distinguish VERIFIED/EXPERIMENTAL/NOT VERIFIED; espeak-ng disclosure; limitations (white-edge extraction, two-frame blink, male-lead single expression, editor preview Partial) kept | RELEASE_NOTES_2.2.0.md updated with platform-status table + limitation lines (EN+zh) |
| VN-A04 | 24/24 asset registrations traceable; commercial license gate still effective | Registration records in sample asset registry; `--commercial` export exits 2 (blocked) — re-verified at release prep |
| VN-A05 | SHA-256 manifest for actual release files | `SHA256SUMS` generated with the release package |
| VN-A06 | No "full Kirikiri compatibility" claims; no TJS2/XP3/TLG/Live2D/native-plugin claims | Release notes state parity mapping ≠ compatibility; exclusions listed |

## Boundaries restated by the verdict

- Web static + `file://`: VERIFIED (sample scope).
- Windows portable: EXPERIMENTAL; real Windows run NOT VERIFIED.
- Android: EXPERIMENTAL; APK build + real-device run NOT VERIFIED.
- Structure verification must never be described as APK/device success.
- Preparation complete ≠ public release complete.

## Follow-ups

- Owner PC: Windows portable real run.
- Android SDK environment: separate APK build-verification task.
- Phase 7 starts at M18 after 2.2.0 release completes.
