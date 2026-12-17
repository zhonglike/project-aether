# G15-A A5 报告 — 三切片全流程 / M18-M28 恢复 / 回退 / 性能平台 / 能力登记 / 发版建议

- 阶段：A5（桥接 #51 APPROVED 准入；A4 PASS WITH ACTIONS）
- 分支：g15-native-design，基线 41f9d5d（A5 切片全流程提交）+ 本报告提交
- 状态：IMPLEMENTED + 软件路径验证完成，待桥接 #52 裁决；
  **Rust 独立权威租约 NOT APPROVED**，TS Core Host 唯一权威写入者
- 证据：docs/evidence/g15a-a5/（PROGRESS / HF_11_24_CHECKLIST /
  CAPABILITY_STATUS / PERF_Q07 + perf-raw.json /
  td049-4-release-repro.log / td049-6-vendor-tarball.log /
  native-produced-state.json / recovery-fallback.json）

## 1. 范围与完成情况

A5 出口范围（#47/#51）：三切片全流程、金标、M18/M28 恢复涉及
native 产出状态、HF-11…24 全量复核、性能平台（Q-07）、回退验证
（Q-08）、能力登记、发版建议；另含 TD-049(4) release 可复现与
TD-049(6) vendor tarball 通道实测（发版门项）。

| 项 | 结果 | 证据 |
|---|---|---|
| 三切片 load→play→save→restore→continue→settle/end | VERIFIED（headless 软件路径） | a5_integration 4/4 |
| native 产出状态 TS 接管 + M18/M28 恢复 + 回退 | VERIFIED | recovery-fallback.json，脚本 5/5 PASS |
| TD-049(4) release 双 clean-build 字节可复现 | PASS（两次独立跑） | td049-4-release-repro.log |
| TD-049(6) vendor tarball 通道实测 | PASS（两次独立跑，未对外发布） | td049-6-vendor-tarball.log |
| Q-07 性能 | CPU 分量实测完成；GPU 帧 NOT VERIFIED/不可评估 | PERF_Q07.md + perf-raw.json |
| HF-11…24 | 全部未触发 | HF_11_24_CHECKLIST.md |
| 能力登记 | 已更新；manifest 无需重生（无新命令/节点/路由） | CAPABILITY_STATUS.md |
| 发版建议 | native EXPERIMENTAL 可选、TS 默认（Q-08），待 #52 裁决 | §8 |

## 2. 三切片全流程（a5_integration 4/4）

每切片 load（深校验）→ play inputs（M0 命令）→ save（SceneStore
WAL 落盘）→ restore（重开 store + restore_from_records）→
continue → settle/end；终局 state_hash 与不间断参照跑逐字一致，
恢复点哈希与 revision 双断言：

- A 冒险：终局哈希 20bc1229…（与 TS 同命令流双侧一致，见 §3）。
- B Harbor Loop：终局哈希 8744d530…，racing 顺序检查点+结算全流程。
- C VN《潮汐信》：双结局中途 snapshot→restore 续跑，好结局
  1c397ec8… / 普通结局 813d638f…，与 A4 金标逐字一致。
- 故障隔离 + native 产出状态 fixture（revision 3，哈希
  f5c8fbe3…）供 TS 侧脚本消费。

全部权威写入经 Executor::submit + WAL，无第二写入者（HF-11/13）。

## 3. M18/M28 恢复、TS 接管与回退（脚本 5/5 PASS，复跑 exit 0）

native/tools/a5-recovery-fallback.mts 消费 Rust 产出状态，经 TS
权威路径（M0/WAL only）验证：

- 跨运行时哈希连续：Rust=TS=f5c8fbe3…（revision 3）。
- TS 接管继续结算：TS 终局=20bc1229…=Rust 终局（gems 3，settled）。
- M18 版本恢复：rollback 回到 native 哈希 f5c8fbe3…，新编辑
  preserved 逐字保留（20bc1229…）。
- M28 备份恢复：backup→edit→restore 回到 cut 哈希 f5c8fbe3…，
  verify/restore 均 ok。
- 回退：native spawn 失败显式记录、TS 路径全可用且哈希连续；
  native 未接线进 TS 导出/播放器（源码扫描 0 命中），
  EXPERIMENTAL、永不默认。M28 权限墓碑语义由 versioning 既有
  测试覆盖，A5 脚本未重复墓碑断言（如实登记）。

## 4. TD-049(4) release 可复现：PASS

配置（VENDOR_POLICY §5）：CARGO_INCREMENTAL=0、
RUSTFLAGS='--remap-path-prefix=$HOME=. -C debuginfo=0
-C codegen-units=1'，`cargo build --release --offline --lib --bins`
自有 crate 集（core-types/scene/authority/ipc/golden，与 CI dev
口径同集）。每跑前 `cargo clean --release -p <集>` 并验证自有
rlib 清零；5 个 rlib SHA-256 双跑逐字一致（日志全文）。
首跑 139s/127s；重启接管后独立复跑 71s/93s，diff clean，
且复跑前盘上 rlib 与日志哈希逐字对上。默认 release profile
（codegen-units=16）不宣称字节可复现。
**申请 #52 关闭 TD-049(4)**（dev 构型 A2 已达成 + release A5 复验）。

## 5. TD-049(6) vendor tarball 通道：PASS

native/tools/a5-vendor-tarball.sh：tarball（文件名含 Cargo.lock
哈希前缀 89a0f6a3242d，124M，SHA-256 dc2ebb8b…）→ 干净 native
树（无 target/vendor）解包（866M）→ `cargo build --offline`
（core-types/scene/authority）exit 0。首跑 tar 54s/解包 32s/
构建 34s；独立复跑 38s/13s/15s，exit 0。tarball 只留 .tmp/，
**未对外发布任何产物**（随 Release 附件分发为发版时动作，
归所有者/发版门）。**申请 #52 关闭 TD-049(6)**（双通道定版 +
离线通道实测达成 VENDOR_POLICY §3 关闭标准）。

## 6. Q-07 性能：CPU 实测完成，GPU 不可评估

全文见 PERF_Q07.md，原始样本 perf-raw.json（不挑样本）。
环境 1.5 核 VM、无 GPU、release。预登记目标原文保留：
1080p P95 ≤16.7ms / 最低 ≤33.3ms（GPU 帧目标）——
**GPU 帧 NOT VERIFIED、无 GPU 主机不可评估**（非未达标证明）。

CPU 分量要点（mean/p95 ms）：冒险加载 0.270/0.343、CPU 帧
（镜像+lease+RenderScene 全量构建）1.228/1.326、物理步
（100 动态探针）0.098/0.490；Harbor（321 实体）加载
3.912/3.991、CPU 帧全量构建 18.651/20.493、物理步（180 静态
body）≈0；VN 加载校验 0.913/1.023、帧（start+10 步+哈希）
1.699/1.930、文本 shaping 0.014/0.011。RSS 峰值 21028KB。

诚实 caveat：cpuFrame 为每帧全量重建上界口径（增量镜像未测），
Harbor 全量重建在本 VM 单 CPU 分量即超 16.7ms，如实登记不宣称
达标；冒险资产占位注册不含 glTF 解码；物理步为静置/静态口径，
车辆动态口径 NOT VERIFIED；冷启动/资源上传/场景切换/显存/
长跑内存增长 NOT VERIFIED。阈值未事后修改（HF-23 未触发）。

## 7. HF-11…24 与能力登记

HF_11_24_CHECKLIST.md 全量复核：14 项全部未触发（权威单写者、
哈希连续、回退安全、软件渲染不冒充 GPU、无平台升格、性能
预登记口径等逐项附 A5 证据）。
CAPABILITY_STATUS.md 登记 A5 新增已验证与 NOT VERIFIED 清单。
能力清单 manifest：A5 未新增/变更命令、节点、路由（native
未接线产品路径），无需重生；--check OK（117 命令/34 组件/
64 节点/122 路由），verify-agent-guide OK（28 文件）。
native 能力以能力清单 + 平台矩阵登记，不进 AI 创作指南 API 面。

## 8. 发版建议（Q-08 口径，待 #52 裁决）

功能正确、数据安全、无 HF 硬失败；GPU 性能未评估（非已证明
未达标）；回退安全已实测。建议：

- 2.3.0 以 **TS 路径为唯一默认/导出路径**发版；
- native 登记为**可选 EXPERIMENTAL 后端**（未接线、永不默认、
  永不替代已验证 TS Runtime）；
- 任一权威不一致/存档损坏/权限绕过/HF 硬失败出现即禁止纳入
  正式发版（Q-08 硬线）；
- 两项许可证（LLVM-exception 白名单、self_cell OR-选举）
  **PENDING OWNER APPROVAL**，不随发版自动批准，对外许可
  声明不改；Rust 独立权威租约 **NOT APPROVED** 不变。

## 9. 验证（本轮实跑，2026-12-17）

- native/tools/ci.sh 全量 **PASS**（exit 0）：fmt --check、
  clippy --workspace --all-targets -D warnings、
  **cargo test --workspace --offline 255 passed / 0 failed**
  （含 a5_integration 4/4）、check-deps PASS、serde_json 文本
  解析禁令 PASS、cargo audit --no-fetch 12 allowed warnings、
  drift-check / command-matrix / 金标 / TD-050 金标 /
  validation-matrix / load-gap 金标全 PASS、dev 双 clean build
  可复现 PASS。
- engine-core 测试：**28 文件 550 passed / 0 failed**（vitest）。
- manifest --check OK（117/34/64/122）；verify-agent-guide OK。
- a5-recovery-fallback.mts 复跑 5/5 PASS exit 0。
- TD-049(4)/(6) 独立复跑均 PASS（§4/§5）；perf 示例复跑 exit 0。

## 10. 失败记录（保留，不删改）

- a5 集成测试首跑 3 处参数形状拒绝（componentType/fields、
  racing.settle atStep），按真实 API 修正。
- 回退脚本源码扫描假阳性（localStorage key），正则收紧。
- TD-049(4) 前两次尝试无效：`cargo clean -p` 无 --release 只清
  dev 构型，第二跑为 2s no-op，其 PASS 已作废；两次并发跑还
  在构建锁上互斥。根因定位后顺序复跑并加清零验证。
- **worker 被重启中断**：A5 中途未提交证据（PROGRESS 修改 +
  CAPABILITY/HF 清单 + 两份 TD 日志 + perf 示例 + tarball 脚本）
  遗留工作区；接管后逐项独立复跑验证（日志哈希与盘上实物
  逐字核对、TD 两项与回退脚本全量复跑），不采信未验声明。
- perf 示例首跑 panic exit 101：样本资产 hero/robot 未注册
  ASSET_MISSING；改为占位字节注册（口径明示）后复跑 exit 0。
  release 首编译 25m28s（wasmtime/cranelift 链，1.5 核）。
- CI 首跑 FAIL 两项：a5_perf.rs fmt 差异 + 已提交
  a5_integration.rs clippy ptr_arg（&PathBuf→&Path）；
  逐项修复（未用 allow 掩盖）后 CI 全量复跑 PASS。

## 11. 边界与 NOT VERIFIED（不变）

真实 GPU 渲染（L3）/1080p 帧性能（L4/Q-07 GPU 目标）、真实
窗口/surface、真实输入设备、真实音频设备、Android 构建与
最低启动：NOT VERIFIED。Windows 整体 EXPERIMENTAL：F2（第二机
远程拒绝）/F6（休眠恢复）PARTIAL OPEN，authority flock 等价
未独立验证；TD-010 仅限定 Win32 WAL helper transport/rebind/
fencing path CLOSED。VN 原生表现层、glTF/PNG/WebP 解码、法线
贴图/graph/地形 splat、MiSans 接入、WASM stdio 字节级写入：
NOT VERIFIED。命令层深校验 NOT PORTED/OPEN（加载层
TD-050(3) 已 CLOSED）。TD-050(2) 熵 fail-closed
IMPLEMENTED+TESTED，待 #52 关闭裁决。

## 12. 桥接 #52 申请事项（精确清单）

1. **A5 验收**：三切片全流程/M18-M28 恢复/回退/HF-11…24/
   能力登记是否 PASS（或 PASS WITH ACTIONS）。
2. **TD-050(2) 关闭**：熵 fail-closed 已实施+测试（迁移说明、
   故障/重试/幂等/重放/并发/SIGKILL 覆盖、TS/Rust 金标
   t015–t020 逐字一致、旧样本保留），申请 CLOSED。
3. **TD-049(4) 关闭**：release 构型双 clean-build 字节可复现
   两次独立 PASS（§4）。
4. **TD-049(6) 关闭**：vendor tarball 离线通道实测两次 PASS
   （§5；对外发布仍归发版门/所有者）。
5. **2.3.0 发版门准入**：按 §8 建议——TS 唯一默认/导出路径、
   native 可选 EXPERIMENTAL 登记、许可证两项与 Rust 租约
   不随发版自动批准；是否准入 2.3.0 发版门。
