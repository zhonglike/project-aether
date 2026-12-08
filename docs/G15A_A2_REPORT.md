# G15-A A2 报告 — Authority & Protocol Parity

状态：IMPLEMENTED+TESTED（Linux 可完成项全过；Windows 真机项 NOT VERIFIED，见 §8 分开登记）。分支 `g15-native-design`，基线 `f07b182`（A1 经桥接 #48 PASS WITH ACTIONS）。本报告送桥接 #49 验收（由主聊发送）。A2 通过仅取得申请 A3 资格；Rust 在本阶段未取得独立权威租约、未开放原生提交通道、未绕 M0/WAL——所有权威写入仍经既有 Core Host/M0/WAL，Rust 侧实现只在测试与对照 harness 中运行。

## 1. 交付概览

- **命令能力矩阵**：`native/command-matrix.json`（机器可读）+ `native/tools/command-matrix.mts` 生成/校验。117 条 TS 命令全分类：**21 ported / 96 unported**；21 条移植命令 21/21 有金标对照覆盖（`command-matrix --check: PASS`）。
- **Rust 权威实现**：`aether-core-types`（canonical/SHA-256/CRC32/JS 数字格式化/delta/JS 语义 JSON 解析）、`aether-scene`（校验+迁移 0→1→2）、`aether-authority`（执行器/21 命令/racing/WAL/租约/checkpoint）、`aether-ipc`（Preview IPC 服务器+客户端）、`aether-golden`（金标对照比较器+checkpoint 双向工具）。
- **TS 对照 harness**（TS 产品代码零改动）：`native/tools/golden/generate.mts` 产出金标包 `native/golden/a2-parity/`；`native/tools/drift-check.mts`（R-11 漂移防护）；`native/tools/checkpoint-roundtrip.mts`（TS 侧 checkpoint 双向）。
- **Windows 真机夹具**：`native/tools/win-fixture/`（PowerShell 5.1 零构建，F1–F6，结果 JSON 回传）。

## 2. 金标对照（NAT-L2 / NAT-L1-01/02/14）

金标包由 TS 真实执行器双跑自检生成（`golden --check: PASS`）：96 步（90 命令+4 事务+2 权限；55 committed、41 rejected；finalRevision 51；finalStateHash `d6d83cd9ec8b52abaedd74a385bacd4fd01bc86286511d302d068b2446e8698b`）、38 条 canonical 向量、9 条哈希向量、5 条迁移向量。Rust 比较器 `nat_l2_a2_parity_suite` 逐项比对：每步 status/code/rebased、revisionAfter、resultingStateHash、permissionEpoch，及终局哈希/修订——**96/96 步逐字一致，全部向量通过，零差异**。`nat_l2_10_tampered_expectation_fails_and_locates` 证明篡改期望会被检出并定位（id+field）。

浮点共享规范 `docs/g15a/CANONICAL_FLOAT_SPEC.md`：NaN/±Inf→`null`、-0→`0`、次正规最短往返、溢出解析→`null`、JS Number::toString 阈值（1e21/1e-6）、>2^53 f64 舍入。Rust `js_number_to_string` 以精确格式化探最短位数+中点偶数修正实现 ECMAScript 语义（124 万随机 f64 与 Node `JSON.stringify` 逐字零差异，core-types 单元测试锁定）。

**关键缺陷与修复（失败记录保留）**：金标首跑 s094 起 4 处哈希差异，根因是 serde_json 浮点解析对部分长尾数差 1 ulp（如 `1.5e-300`→`1.4999999999999998e-300`、`999999999999999900000`→`1e+21`），与 JS 正确舍入解析不一致。修复：全部 JSON 文本入口（金标比较器、WAL 帧、checkpoint 快照/manifest）改走 core-types 的 JS 语义解析器 `parse_json`（Rust `str::parse::<f64>` 正确舍入）；数值读取改经 f64（serde_json 对 f64 存储的 `as_u64` 返回 None）；比较器数值等值改 canonical 形比较。修复后 96/96 全过。此差异登记 TD-050(1)：serde_json 解析不得用于权威路径。

## 3. NAT-L1-01…14 逐项结果（Linux）

| ID | 内容 | 结果 | 证据 |
|---|---|---|---|
| 01 | canonical 向量 | PASS | core-types 20 测试 + 金标 38 向量 |
| 02 | 指纹/哈希向量 | PASS | 金标 9 哈希向量（SHA/CRC/stateHash/GENESIS/段名/recordHash 双公式） |
| 03 | 幂等同指纹 | PASS | executor `nat_l1_03` + 金标重放步 |
| 04 | 幂等异指纹 | PASS | `IDEMPOTENCY_KEY_REUSE` 零变化 |
| 05 | 事务原子性 | PASS | 整批预演、失败零变化、单 TransactionRecord |
| 06 | 重基/冲突 | PASS | rebased 标记、CONFLICT、STALE_READ 与 TS 同优先级（写命中优先于读重叠） |
| 07 | 权限线性化 | PASS | grant/revoke epoch 1→2、PERMISSION_REVOKED、记录 epoch 一致 |
| 08 | WAL 损坏四类 | PASS | INCOMPLETE_TAIL/CORRUPTED_RECORD/CHAIN_OR_SEQUENCE_BREAK/STALE_EPOCH_TAIL + excision/built-upon/非末段 CHAIN |
| 09 | ACK 前崩溃收敛 | PASS | 真 SIGKILL：子进程帧落盘未 ACK 被杀，恢复后同 commandId 重试 committed、revision 恰 +1、哈希等于单提交哈希（boundary 测试） |
| 10 | fencing 双写者 | PASS（Linux） | 租约竞争 `AUTHORITY_LOCK_HELD`；陈旧 WAL 写者 `WAL_EXTERNAL_CHANGE` 零字节 |
| 11 | 未移植命令 | PASS | `UNKNOWN_COMMAND` 终局入账、零变化；96 条未移植全覆盖矩阵 |
| 12 | RESULT_RECORDED 重放 | PASS | delta 重放不重算、恢复后账本收敛 |
| 13 | checkpoint 双向 | PASS | §5 双向实测（三切片+金标全程） |
| 14 | 迁移链 | PASS | v0/v1/v2 canonical+hash 逐字一致；>2 `MIGRATION_FAILED` |

另：NAT-L1-40（写路径仅命令提交形状+镜像隔离）、41（伪造 WAL 帧绕过被复算拒绝 CORRUPTION）、42（双进程竞争恰一持有者+SIGKILL 后继任 epoch+1）、43（继承 fd 残留阻断接管、时钟跳变不影响裁决）均 PASS（`boundary_skeleton` 7/7 + lease 单元测试）。

## 4. 21 条移植命令与拒绝语义

entity.create/delete/rename/setParent/setTags/setFlags、component.set/remove、scene.setSetting、scene.incrementCounter、terrain.setHeight、animation.setState/setParameter/setPlayback、racing.setDatabase/startRace/checkpointPass/pause/resume/respawn/settle。每条覆盖接受路径、拒绝路径（非法参数/权限/版本）、幂等重放、足迹/重基（金标 96 步 + executor 单元测试逐条）。拒绝码与 TS 逐字一致（drift-check：49 个 ERR+RACING_ERR 码全在 Rust 表面；146 个未移植族领域码由矩阵豁免、Rust 统一答 UNKNOWN_COMMAND）。

登记差异（TD-050，均为具名拒绝或 canonical 等价，无近似执行）：
- `entity.create` 缺 entityId：TS 注入随机 UUID，Rust 具名 `VALIDATION_ERROR`（金标不覆盖此路径；A3 租约前须定版 UUID 注入策略）。
- component.set 深校验：Animator 全移植；Rpg/Cards 等深校验组件具名拒绝（矩阵限制），金标不覆盖。
- Value 域孤代理→U+FFFD（文本 canonical 路径逐字保真）；WAL 记录含孤代理字符串时哈希复算 fail-closed（CORRUPTION），不误收。
- precondition 对象等值：Rust canonical 比较（键序不敏感），TS JSON.stringify 键序敏感；标量一致。
- checkpoint `createdAt` 写 `unix:{secs}`（元数据不入哈希，TS 仅要求 string）。

## 5. Checkpoint 双向兼容（NAT-L1-13，A2 出口硬条件）

三切片（adventure/racing/vn）双向实测，证据 `docs/evidence/g15a-a2/cp/`：

- **TS 写→Rust 读**：三切片 stateHash/revision/permissionEpoch/logSeq 逐项相等（adventure `3617b457…` rev8 epoch1 seq9；racing `822e3d6b…` rev11；vn `98e41510…` rev7），终局命令重试 converged。
- **Rust 写 checkpoint→TS 读**：Rust 发布新一代 checkpoint 后 TS ts-read 字段全等、重试 converged。
- **Rust 从零写（金标 96 步经 SceneStore WAL）→TS 读**：TS 恢复出 finalStateHash `d6d83cd9…`、revision 51、permissionEpoch 2、logSeq 92，与金标终局逐字一致——Rust 写出的 WAL 帧/哈希链/executor-state 被 TS 原生恢复路径接受。
- 未知字段往返保留（`customUnknown`）、损坏快照 fail-closed+代际回退、未来 formatVersion 具名拒绝（authority 单元测试）。

## 6. Fencing（Linux 实测）

租约布局与 TS `services/core-host/src/lock.ts` 对齐（`authority.lock` flock 目标永不改名、`authority.epoch` 锁内递增+双 fsync、`authority.lock.json` LockInfo 字段对等），TS/Rust 持有者可在同一场景目录互 fence。机制 std `File::try_lock`，无 oxcl-fallback 降级路径，超时具名 `AUTHORITY_LOCK_HELD`。有效性=OS 锁存活+epoch 文件+hostInstanceId 三重复验，**不依赖本地时钟**（`verify_with_clock_offset` 注入 ±1h/±1d 跳变裁决不变）。

实测：双 fd 竞争恰一胜者；僵尸持有者接管后 verify 失败；多进程 SIGKILL 后继任 epoch+1；继承 fd 残留期间接管被拒、最后 fd 关闭后接管成功；陈旧 WAL 写者零字节中止。**本阶段租约代码仅作协议对等实现与测试，生产权威仍由 TS Core Host 持有；Rust 取得独立租约须 A3 另行批准。**

## 7. Preview IPC（NAT-L1-20…31）

Linux UDS 0600 + SO_PEERCRED 同 uid 复核；4 字节 BE 帧、1MiB 上限；HMAC-SHA256 握手（RFC 4231 向量锁定）；会话绑定 project/scene/actor/scope/expiry+fencing epoch/hostInstanceId（错 epoch/错 host→`IPC_EPOCH_MISMATCH`，与 TS CP-T77 对齐）；requestId 幂等重放原响应零重执行；sequence 回退→`IPC_REPLAY`、跳变>64→`IPC_SEQUENCE_GAP` 断开重握手；scope 越权→`IPC_SCOPE_DENIED`+审计；actor 伪造（请求级与信封级）→`IPC_ACTOR_MISMATCH` 零执行；吊销即时→`IPC_SESSION_REVOKED`，重启不恢复授权（会话仅内存）；令牌失败 5 次/分钟吊销；令牌桶限流；资产仅 assetId（路径字段/分隔符/`..`→`ASSET_PATH_FORBIDDEN`，只回 handleId）；资源包条目穿越/符号链接/超限拒绝。**18/18 测试 PASS**，含 NAT-L1-28 架构断言（ipc crate 无 rusqlite/aether-authority 依赖、submit 仅经注入 handler）+运行时实证。审计导出不含令牌（断言覆盖）。

## 8. Windows 真机待验（与 Linux 结果分开登记）

以下项目本机无 Windows 真机，**全部 NOT VERIFIED，不计入 A2 Linux 通过项**，夹具已就绪待所有者 PC 运行：

| 项 | 夹具 | 回传 |
|---|---|---|
| Named Pipe ACL（仅当前用户 SID） | `native/tools/win-fixture/run-win-fixture.ps1` F1 | `win-fixture-results.json` |
| PIPE_REJECT_REMOTE_CLIENTS | F2（远程拒绝需第二台机器，PARTIAL 起步+手动步骤） | 同上 |
| LockFileEx 跨进程独占/进程死亡释放 | F3/F4 | 同上 |
| fencing epoch 递增+旧持有者零字节拒绝 | F5 | 同上 |
| 时钟无关+睡眠/恢复 | F6（睡眠/恢复手动补测） | 同上 |
| TD-010 W1–W6（既有口径不变） | `tools/winlock/run-winlock-tests.ps1` | `winlock-results.json` |

运行方式：所有者 PC 上 `powershell -NoProfile -ExecutionPolicy Bypass -File .\run-win-fixture.ps1`（无需管理员、无需装 SDK/Rust），把生成的 `win-fixture-results.json` 发回即可。Q-04 出口口径：Windows fencing 真机证据到达前，Windows 原生独立形态不得登记 VERIFIED。

## 9. CI 与回归

`bash native/tools/ci.sh` **exit 0 / CI RESULT: PASS**（证据 `docs/evidence/g15a-a2/ci-run.log`）：fmt --check、clippy -D warnings、cargo test --workspace --offline（authority 41 + boundary 7 + core-types 20 + golden 2 + ipc 18 + scene 11，其余 crate 冒烟）、check-deps PASS、cargo audit（145 依赖，paste 1 条 allowed warning）、drift-check PASS、command-matrix --check PASS、golden --check PASS、双 clean build 可复现 PASS（`cfae2c69…` 两跑相等）。TS 回归：capability manifest --check OK（117/34/64/122）；engine-core **530/530 PASS**；TS 产品代码零改动（git diff 仅 native/ 与 docs/ 新增对照工具）。

## 10. TD-049 推进

- (4) 字节可复现：根因定位——差异仅 rlib 成员名随机临时后缀（增量 codegen-unit 命名）+ `lib.rmeta-link` 引用该名，`.o` 内容与 `lib.rmeta` 逐字节相同（构建系统临时命名随机，非代码/时间戳/路径嵌入）。修复落地 workspace `[profile.dev] incremental=false, codegen-units=1`；CI 双 clean build 哈希相等。TD-049(4) 收窄为「dev 构型可复现；release 构型 A5 复验后关闭」，不关闭。证据 `docs/evidence/g15a-a2/td049-repro-investigation.log`。
- (5) paste：跟踪记录入 `docs/g15a/VENDOR_POLICY.md`（wgpu 链传递、RUSTSEC-2024-0436、每次 wgpu 升级复查）。
- (6) vendor 策略成文：`docs/g15a/VENDOR_POLICY.md`（供应链/许可证白名单/体积核算/离线重建/可复现 §5）。vendor 已同步 serde 系（cargo vendor 重跑，Cargo.lock 更新）。
- (7) 音频/文本尖峰续行：`docs/g15a/A2_AUDIO_TEXT_SPIKE.md`——VM 无音频设备（/dev/snd 不存在）cpal 枚举不可测，登记 NOT VERIFIED 待 A3/A5 真机；Noto Sans CJK TTC 离线解析 OK（65535 字形、中文样本全覆盖），DejaVu 无 CJK→回退链必需。cpal/cosmic-text 仍为候选未定版。
- (8) 权威边界占位：NAT-L1-10/41/42 已转真实测试全过（§3），(8) 可关闭。

## 11. 失败记录（保留，不弱化断言）

1. serde_json 浮点解析 1-ulp 差异致金标 s094 起 4 处哈希差异→改走 JS 语义解析修复（§2）。
2. /tmp tmpfs 512M 写满致 authority 首跑 17 测试 StorageFull（环境失败非代码）→CI 固定工作区 TMPDIR。
3. SIGKILL 子进程就绪文件竞态（空读 ParseIntError）→等待可解析内容修复。
4. 比较器首跑 24 处字段名差异（`inputJson`/`code`）→对齐金标形状修复。
5. CI 首跑仅 fmt 差异（clippy --fix 引入格式变化）→cargo fmt 后全绿复跑。
6. pnpm 随 VM 替换丢失→`npm i -g pnpm` 重装后 TS 回归全绿。

## 12. 出口判定（分开登记）

- **Linux 可完成项：NAT-L1-01…14 + NAT-L1-20…31 + 40/41/42/43 全部 PASS**；能力矩阵 21/96；checkpoint 双向硬条件达成；IPC 攻击面全过；漂移防护入 CI。
- **Windows 真机项：NOT VERIFIED**（§8 夹具待所有者 PC 运行回传）；GPU/窗口/Android 同 A1 口径 NOT VERIFIED。
- 申请：A2 Linux 出口达成，申请桥接 #49 裁决是否准入 A3；Windows fencing 真机证据为 A3 租约相关工作的前置条件（Q-04），不以 Linux 证据替代。
