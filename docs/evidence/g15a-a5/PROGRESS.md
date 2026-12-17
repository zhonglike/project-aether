# A5 progress checkpoint (2026-12-17, restart takeover completed)

- [x] Read AGENTS iron rules / bridge #51 / design A5 Q-07 Q-08 / A4 report /
      capability / TD-049/050
- [x] A5 integration tests 4/4 (commit 41f9d5d) + M18/M28/fallback script
      5/5 PASS (re-run 2026-12-17 exit 0)
- [x] TD-049(4) release double clean-build PASS + independent re-run PASS
      (td049-4-release-repro.log)
- [x] TD-049(6) vendor tarball live test PASS + independent re-run PASS
      (td049-6-vendor-tarball.log; nothing published externally)
- [x] Q-07 perf CPU measurement (PERF_Q07.md + perf-raw.json raw samples;
      GPU frame NOT VERIFIED / not assessable without GPU host)
- [x] HF-11..24 checklist + capability status (HF_11_24_CHECKLIST.md,
      CAPABILITY_STATUS.md)
- [x] Native CI + engine-core tests + manifest/guide check (counts in
      docs/G15A_A5_REPORT.md)
- [x] A5 report + PROJECT_STATE/NEXT_ACTIONS/TECHNICAL_DEBT sync + commits
      (no push)

Failures retained: a5 test first run 3 param-shape rejections
(componentType/fields, racing.settle atStep) fixed per real API; fallback
scan false positive (localStorage key) regex tightened; TD-049(4) first
two attempts invalid (cargo clean without --release = dev-only, 2s no-op
PASS discarded; concurrent runs contended on build lock); worker
interrupted by restart mid-A5 (uncommitted evidence recovered and
independently re-verified, not trusted as claimed); perf example first
run ASSET_MISSING panic (unregistered hero/robot) fixed by placeholder
registration; CI first runs FAIL on a5_perf.rs fmt + a5_integration.rs
clippy ptr_arg (&PathBuf), both fixed and CI re-run.
Boundaries: GPU/Windows/Android/audio-device/real-window NOT VERIFIED;
Rust standalone lease NOT APPROVED; licenses LLVM-exception/self_cell
PENDING OWNER APPROVAL; F2/F6 PARTIAL OPEN; native EXPERIMENTAL,
never default, TS default.
