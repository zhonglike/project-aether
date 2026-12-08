# G15-A A2 证据目录

- `ci-run.log` — A2 CI 全量运行（fmt/clippy/test/check-deps/audit/drift/matrix/golden/双 clean build 可复现，CI RESULT: PASS）
- `cp/` — checkpoint 双向实测：三切片 TS 写（`ts-*-write.json`）→ Rust 读（`ts-*-rustread.json`）→ Rust 发布 checkpoint（`ts-*-rustcheckpoint.json`）→ TS 读（`ts-*-tsread-after-rust.json`）；Rust 从零写金标全程（`rust-write.json`）→ TS 读（`rust-write-tsread.json`，finalStateHash d6d83cd9…/rev51/epoch2/logSeq92）；各 store 目录与 sidecar 原样保留
- `td049-repro-investigation.log` — TD-049(4) rlib 不可复现根因定位（差异仅随机临时成员名；修复配置双构建哈希相等，见 `docs/g15a/VENDOR_POLICY.md` §5）
- `audio-text-spike.log` — Q-05 音频/文本尖峰离线实测（CJK 覆盖、回退必需性、无音频设备环境事实）
- 金标包本体：`native/golden/a2-parity/`（manifest/initial-scene/vectors/expected）；比较器测试 `nat_l2_a2_parity_suite` 在 CI 日志内
- 报告：`docs/G15A_A2_REPORT.md`
