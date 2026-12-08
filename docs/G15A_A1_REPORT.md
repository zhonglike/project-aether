# G15-A A1 报告 — Toolchain & Workspace Foundation

状态：IMPLEMENTED + TESTED（A1 地基范围）；待桥接 #48 验收。基线 `ea534cf` → 设计基线提交 `01cc29b` → A1 实现（本报告随提交落盘，哈希见 git log）。
裁决依据：`docs/reviews/G15A_DESIGN_BRIDGE_047.md`（PASS WITH ACTIONS，A1 准入）。

## 1. 设计基线落地（第一步）

- `docs/G15A_DESIGN.md` §16 改为 #47 裁定结论（Q-01…Q-10 逐条），§14 新增 R-11 协议漂移、R-12 租约分裂脑、R-13 原生资产与资源生命周期、R-14 回退数据兼容（全 OPEN，含关闭条件），头部状态改为基线已批准。
- 附属同步：`GOLDEN_TESTS.md` 新增 canonical 浮点共享规范（NaN/Infinity/负零/次正规数/溢出/舍入、容差绑定单位/方法/范围/版本、L0/L1/L2 分层）；`M0_WAL_PROTOCOL.md` 新增 fencing token 要求（单调令牌、过期不只靠本地时钟、休眠/重启/时钟变更测试范围、NAT-L1-13 双向兼容硬条件）；`PLATFORM_MATRIX.md` 新增 Q-07 八项指标口径。
- 独立提交 `01cc29b`。

## 2. 工具链

- 安装前实测：cargo/rustc/rustup 均 not-found（`docs/evidence/g15a/a1-toolchain-precheck.txt`）。
- 来源：rustup 官方源 `https://sh.rustup.rs`（脚本 sha256 `d890e2fef6fa991b19cde2e608199bc1dca4e37f41f884edf8849ff693048de6`，下载时记录）；rustup 校验其下载的工具链组件（rustup 内置校验）。
- 锁定版本：**rustc 1.100.1 (20ddd0171 2026-11-25)、cargo 1.100.1、rustfmt 1.11.0-stable、clippy 0.1.100、rustup 1.29.3**。`native/rust-toolchain.toml` 锁定 channel="1.100.1" + components rustfmt/clippy；`native/Cargo.lock` 入库。
- 安装证据：`a1-rustup-install.log`（首次安装 exit 0）；bootstrap 复跑 exit 0（`a1-bootstrap-rerun.log`，幂等）。
- bootstrap：`native/tools/bootstrap.sh`（幂等、版本检查、失败非零退出、带超时）；新 VM 一键恢复同脚本。离线策略：`cargo vendor`（实测 423MB，`a1-vendor.log`）+ `.cargo/config.toml` 指向 vendor，`cargo build --offline` 干净重建实测通过（见 §5）；vendor/ 不入库（.gitignore），bootstrap 可重新生成。
- 失败记录：首次全量构建被运行时重启打断（naga 编译中途），增量续跑完成（`a1-cargo-build.log` + `a1-cargo-build2.log`）；cargo-audit 源码安装 900s 超时 exit 124（`a1-cargo-audit-install.log`），改用官方预编译 0.23.0 后审计完成；0.21.2 版因 CVSS 4.0 解析失败 exit 1（记录保留于报告，日志被 0.23.0 成功日志覆盖前已在会话中留痕——见失败记录节）。

## 3. Workspace（15 crate）

仓库根 `native/`，Cargo workspace，15 crate 与设计 §2.1 一致：core-types/scene/ecs/authority/assets/physics/render/audio/input/vn/racing/script/ipc/player/golden。每 crate 最小 lib.rs + 职责文档注释 + 依赖边界说明；player 含 headless 冒烟 main.rs。

依赖图（`cargo metadata` 实测，`a1-dependency-graph.txt`）：core-types 无内部依赖；scene→core-types；ecs→core-types,scene；authority→core-types,scene,ecs（不依赖 render/audio/player/script）；assets→core-types；physics→core-types,ecs；render→core-types,ecs,assets（不依赖 authority）；audio/input→core-types；vn→core-types,scene；racing→core-types,physics；script→core-types,authority（仅命令提交接口）；ipc→core-types,authority；player→其余 13；golden→core-types,scene,authority,vn,racing。

自动检查：`native/tools/check-deps.py`（允许表+禁令表，违规 exit 1）实测 PASS；`cargo tree --depth 1` 存 `a1-cargo-tree.txt`。无 C++ Engine Core（workspace 纯 Rust，唯一外部依赖 wgpu 0.20）；无第二权威写入者（authority 唯一命令提交接口占位，render/script 无 authority 写路径，依赖图+API 面证据）。

## 4. 构建与 CI（本地等效）

`native/tools/ci.sh`：fmt --check、clippy -D warnings、cargo test、依赖方向检查、cargo audit、增量可重复检查。实测（`a1-ci.log`）：fmt PASS；clippy PASS（0 warning；过程中修复 manual_noop_waker、needless_borrow 两处真实 lint，失败记录保留于会话与日志历史）；cargo test PASS（31 组 test result ok；authority 边界骨架 1 passed + 3 ignored 占位）；依赖方向 PASS；cargo audit PASS（见 §6）。

## 5. 出口条件逐项证据（#47 A1）

| 出口条件 | 证据 | 判定 |
|---|---|---|
| 干净环境可重建 | 删 target 后 `cargo build --workspace --offline`（vendor）两次均 exit 0（`a1-clean-offline-build.log` 3m39s、`a1-clean-offline-build2.log`）；bootstrap 复跑 exit 0 | 达成（Linux） |
| 锁文件与工具链版本可复现 | rust-toolchain.toml 锁定 1.100.1；Cargo.lock 入库；bootstrap 版本检查强制 | 达成 |
| 15 crate 依赖图符合设计（自动检查） | check-deps.py PASS + cargo metadata 依赖图存档 | 达成 |
| 无 C++ Engine Core/第二权威写入者 | 纯 Rust workspace；authority 仅命令提交占位接口（具名拒绝 NAT_NOT_IMPLEMENTED_A1）；render 不依赖 authority、script 仅经 authority 接口；依赖图自动检查含禁令表 | 达成（结构层；行为层 A2） |
| 工具链/构建失败如实保留 | 构建打断、clippy 两次失败、cargo-audit 源码安装超时、0.21.2 解析失败、apt ICD 不可用、产物哈希不可复现——全部登记（本报告+TD-049） | 达成 |

可重复构建补充：两次干净构建 rlib 哈希比对 DIFF（默认组 `a1-artifact-hashes.txt` vs `-2.txt`；remap+debuginfo=0 组 `a1-repro-remap-hashes-1/2.txt` 亦 DIFF）。登记为不可复现项 TD-049(4)，不宣称字节级可复现。

## 6. 依赖审计

cargo-audit 0.23.0（官方预编译）：扫描 Cargo.lock 137 个依赖，exit 0，1 条 allowed warning：paste 1.0.15 unmaintained（RUSTSEC-2024-0436，wgpu 链传递，无修复版本）→ TD-049(5)。日志 `a1-cargo-audit.log`。源码安装路径 900s 超时失败如实保留。

## 7. 软件渲染冒烟（HF-16）

- 无 ICD 环境：适配器枚举 none（`a1-smoke.log`，VM 无系统 Vulkan ICD、无 EGL；apt 安装 mesa-vulkan-drivers 因 apt 源/锁不可用失败，记录保留）。
- SwiftShader 路径：`VK_ICD_FILENAMES` 指向 Chrome 自带 `vk_swiftshader_icd.json` 后，枚举到 SwiftShader Device (Subzero)、device_type=Cpu、backend=Vulkan；device/queue 创建 OK、离屏 64×64 清屏一帧 OK（`a1-smoke-swiftshader.log`）。**软件路径，GPU: NOT VERIFIED，永不作 GPU 证据。**
- winit 窗口：无显示环境未创建，登记 NOT VERIFIED；headless 固定步骨架 60 步 OK。

## 8. 权威边界测试骨架

`crates/aether-authority/tests/boundary_skeleton.rs`：NAT-L1-40（部分）可运行断言（占位提交具名拒绝）；NAT-L1-10/41/42 为 #[ignore] 占位并登记启用条件（A2）。结构约束另由 check-deps.py 禁令表强制（render↛authority、authority↛render/script 等）。占位不写成已通过。

## 9. 平台状态

Linux：构建/测试/冒烟已实测（软件渲染明示）。Windows：NOT VERIFIED（未构建；验证路径：所有者 PC 装锁定工具链后构建+真机门）。Android：NOT VERIFIED（未构建；SDK/NDK 锁定后 arm64 构建+最低启动）。不借用彼此证据。登记表 `docs/g15a/PLATFORM_MATRIX.md` 已同步。

## 10. TS Runtime 未受影响

本阶段未修改 packages/、apps/、services/ 任何 TS 代码（git diff 为空）。TS 冒烟：pnpm install --frozen-lockfile exit 0；capability manifest --check OK（117/34/64/122）；engine-core 测试 530/530 PASS（`a1-ts-*.log`）。

## 11. 音频/文本尖峰

`docs/g15a/A1_AUDIO_TEXT_SPIKE.md`：cpal 类/cosmic-text 类为 A2 尖峰首选候选（许可证/维护/依赖树只读核查）；未定版、未引入依赖；设备/字体行为验证登记 A2 待办。

## 12. 失败记录与未解决风险

失败记录：(1) 首次构建运行时重启打断→续跑完成；(2) clippy manual_noop_waker/needless_borrow→修复后 PASS；(3) wgpu 0.20 DeviceDescriptor 无 memory_hints 编译失败→按 0.20 API 修正；(4) cargo-audit 源码安装 900s 超时→官方预编译 0.23.0；(5) cargo-audit 0.21.2 CVSS 4.0 解析失败→升级 0.23.0；(6) apt mesa-vulkan-drivers 不可用（源无候选+并行 apt 锁）→SwiftShader ICD 路径；(7) rlib 字节不可复现（两组尝试）→TD-049(4)。
未解决风险：R-01…R-14 全 OPEN（R-01 工具链已建立但 VM 替换恢复仅 bootstrap 脚本+复跑证据，新 VM 全新恢复未实测）；TD-049 八项 OPEN。A2 未准入（等 #48）。
