# native/ — G15-A 原生后端 workspace（A1 地基）

Rust workspace（仓库根 `native/`，桥接 #47 Q-01 裁定）。15 crate 见 `docs/G15A_DESIGN.md` §2.1；依赖方向由 `tools/check-deps.py` 自动检查。

- 工具链：`rust-toolchain.toml` 锁定（channel + rustfmt/clippy）；新 VM 一键恢复：`bash tools/bootstrap.sh`（幂等、版本检查、失败非零退出）。
- 构建/CI 本地等效：`bash tools/ci.sh`（fmt/clippy/test/依赖方向/依赖审计/可重复构建检查）。
- 离线策略：`cargo vendor` 生成 `vendor/` 后以 `--offline` 重建（见 bootstrap 说明与 `docs/evidence/g15a/` 记录）。
- 边界：A1 只做地基，不实现完整权威内核；软件渲染冒烟永不作 GPU 证据（HF-16）；TS Runtime 不受本目录影响。
