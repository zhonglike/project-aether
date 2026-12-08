# G15-A vendor 分发策略（TD-049 推进件）

状态：A2 成文。适用 `native/vendor/`（cargo vendor 离线依赖树）与 `native/Cargo.lock`。

## 1. 供应链

- 依赖唯一来源：crates.io 官方注册表，经 `cargo vendor` 生成 `native/vendor/`，`Cargo.lock` 入库锁定版本与校验和。
- 新增/升级依赖须：(1) `cargo audit` 无未处理漏洞（allowed warning 须登记 TD 并注明上游状态，如 paste RUSTSEC-2024-0436）；(2) 许可证在允许集内（MIT / Apache-2.0 / BSD / ISC / Zlib / Unicode-DFS；GPL 类不进原生分发）；(3) 重新 vendor 后干净离线重建通过。
- 禁止 git 依赖与 path 依赖指向仓库外；禁止构建脚本下载网络资源（build.rs 网络访问视为供应链违规，审计时 grep 排查）。

## 2. 许可证

- vendor 内每个 crate 保留其原始 LICENSE 文件（cargo vendor 默认行为，不删改）。
- 分发二进制时附第三方许可证清单（由 Cargo.lock 生成：crate 名/版本/许可证），随发布包提供；清单生成脚本在发版门（A5）落地，A2 先登记要求。
- paste（unmaintained）跟踪：wgpu 链传递依赖，无修复版本；每次 wgpu 升级时复查是否已脱离 paste 链，复查记录入当阶段报告（TD-049(5)）。

## 3. 体积与分发（A3 定版，TD-049(6) 关闭证据）

- vendor 目录不入库（.gitignore，A1 实测 423MB）；分发形态定版为双通道：
  1. **在线通道**：`native/tools/bootstrap.sh` 在有网环境执行 `cargo vendor` 按入库的 `Cargo.lock` 重新生成 vendor（校验和由 lock 固定，生成结果与 lock 一致即等价）；
  2. **离线通道**：发版时把 vendor 目录打包为 tarball 随 GitHub Release 附件分发（文件名含 Cargo.lock 哈希前 12 位），离线环境解包到 `native/vendor/` 后 `cargo build --offline` 直接可用。tarball 生成与校验脚本在 A5 发版门落地并实测（解包→离线构建 exit 0）后，TD-049(6) 按此定版关闭；A3 先定版形态与验收标准。
- 体积以当前 Cargo.lock 为准（A1：137 依赖）；新增大依赖（如 cosmic-text/cpal/rapier 链）须在引入报告中登记 vendor 体积增量与二进制体积影响。
- 不 vendor 与三切片无关的可选特性：依赖特性最小化（default-features 按需关闭），以 Cargo.toml 注释登记每项特性理由。
- 第三方许可证清单由 `native/tools/third-party-licenses.py` 从 Cargo.lock+vendor 元数据生成到 `docs/g15a/THIRD_PARTY_LICENSES.md`，许可证不在允许集内或缺失时脚本 exit 1；随每个阶段报告重新生成并核对。

## 4. 离线重建

- 离线重建路径：`native/tools/bootstrap.sh`（工具链恢复）+ `cargo build --offline`（vendor 源替换，配置见 `.cargo/config.toml` 若存在则以其为准）。
- 重建验收：干净 target 两次构建，产物哈希比对（见 §5 可复现配置）；CI（`native/tools/ci.sh`）含离线构建步骤。
- VM 替换恢复：bootstrap 幂等重跑 + 离线重建即恢复（A1 已验两次 exit 0）；新 VM 全新恢复未实测项登记 R-01，不宣称。

## 5. 字节级可复现（TD-049(4) A2 推进结论）

根因（A2 定位，证据 `docs/evidence/g15a-a2/td049-repro-investigation.log`）：两次干净构建的 `.o` 内容与 `lib.rmeta` 逐字相同，差异仅在 rlib 成员名中的随机临时后缀（增量编译 codegen-unit 工作文件命名，如 `...e4oc2eieq5kqz0os82a1xw9hx.1kfmlj0.rcgu.o` vs `...1188004.rcgu.o`）及 `lib.rmeta-link` 内嵌的该成员名。即差异来源分类：**构建系统临时命名随机性，非代码/时间戳/路径嵌入**。

修复配置（实测两次干净构建 rlib SHA-256 逐字相等）：

- `CARGO_INCREMENTAL=0`
- `-C codegen-units=1`
- `--remap-path-prefix=$HOME=. -C debuginfo=0`（路径与调试信息无关性）

落地：workspace `[profile.dev]` 固定 `incremental = false`、`codegen-units = 1`；ci.sh 可复现检查改用上述配置做单 crate 双干净构建比对 + 全 workspace 增量稳定性比对。release profile 在 A5 发版门以同一配置复验（LTO 场景另行登记）。TD-049(4) 由「根因不明」收窄为「dev 配置已可复现，release 待 A5 复验」，不提前关闭。
