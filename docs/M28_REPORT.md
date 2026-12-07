# M28 报告 — 灾备（Disaster Recovery）

- 模块：M28（Phase 7 第二模块，依赖 M18 版本管理）
- 分支：aether-m28 worktree（main 基线 2c1c0a6 = M18 合并后主线）
- 状态：IMPLEMENTED + TESTED（待桥接 #31 裁决；未推送、未发布）
- 裁决依据：桥接 #27（Phase 7 验收增补 M28 条目）、#30（M18 裁决 M28 约束）、#29（2.3.0 顺序 M18→M28→2.3.0）

## 1. 交付内容

### 1.1 备份核心（@aether/versioning BackupStore）

- 内容寻址 blob 存储（`.aether/backups/blobs/<sha256>`）：每个备份逻辑全量（逐文件 sha256 清单），存储增量（未变文件去重共享）；清单报告 logicalBytes/storedBytes/dedupedBytes。
- 逐场景「已验证切点」：复制后物化到临时目录并经真实 SceneStore 加载，清单记录状态哈希/修订号/格式版本/权限 epoch/授权摘要/checkpoint 代数/WAL 切点（segmentId/logSeq/哈希链锚）。复制品加载失败则备份不发布。
- 备份点锚定 M18 快照（versionRef），并把版本/审计存储整份复制进 blob（新位置恢复自包含）；不另建第二套版本权威。
- 两种模式：`offline`（拒绝活宿主，加载+checkpoint 后复制）与 `checkpointed`（后端先经 Core Host checkpoint 再复制，复制品验证兜底一致性）。
- 排除清单显式记录：权威锁/host 描述/资产 staging/WAL 锁文件与锁助手 FIFO 管道（非普通文件永不读取，见 §4 失败记录 F1）。
- 失败不发布半成品；`backup.create ok:false` 入审计（best-effort）。

### 1.2 恢复

- 预检：先完整验证（清单/格式/逐文件哈希/逐场景加载比对/审计链副本/兼容判定）；损坏拒绝（`backup.restore ok:false phase=preflight-verify` 审计），不兼容拒绝（`compat.reject` 审计，复用 M18 assessProjectOpen），活数据零改动。
- 恢复点：原位恢复前自动创建 `pre-restore` 备份（allowPartial：灾难场景下不可加载的场景显式跳过并记录，其目录仍在 swap 时进 trash 保全）；恢复点创建整体失败则恢复在任何改动前中止。
- 日志化逐场景 swap：stage→验证暂存哈希→原子换入（活目录→`trash-<restoreId>`、暂存→活目录）→权限对账→终验（状态哈希==切点、授权==备份授权减墓碑、epoch 不变量）→journal `verified`。
- 权限墓碑（无复活）：备份点后被撤销的授权以 WAL revoke 记录重放，epoch 严格大于恢复前活 epoch；备份点后新增授权显式报告为未恢复。重复恢复结果幂等（状态哈希与授权一致，epoch 单调前进）。
- 中断安全：journal（prepared→restoring→verified/rolled-back）显式留存；同备份恢复可续跑（已验证场景跳过），`rollbackRestore` 可把 trash 原目录换回；未完成恢复期间其他备份操作显式拒绝。真 kill -9 证据见 E2E。
- 部分失败显式报告：逐场景 restored/failed/skipped-verified，整体 ok:false，journal 留存待续跑或回退（呼应 TD-037）。
- 备份外活场景：不动、显式报告（scenesNotInBackup），沿 M18 非破坏先例。
- 新位置恢复：空目标守卫、projectId 不符拒绝；物化场景+版本存储，审计链自备份链头续写，响应明示权限为备份点时点状态。
- 事务幂等：备份点前 commandId 在恢复后重试返回原始已提交结果（不双写），有测试覆盖。

### 1.3 验证 / 演练 / 保留策略

- verify：清单与格式校验、逐文件哈希、逐场景物化加载比对（哈希/修订/epoch/授权摘要/WAL 锚）、审计链副本验证与链头/计数比对、兼容判定报告。篡改/截断/缺失 blob 均拒绝。
- drill：verify + 干净临时目录试恢复 + 逐场景哈希比对 + `backup.drill` 审计。
- prune：keepLast≥1 强制；删除前验证保留的最新备份（不过则整体中止、零删除）；删除旧清单、GC 无引用 blob、清理 trash 目录、审计。永不删除最后一个可用备份。

### 1.4 审计

backup.create/restore/verify/drill/prune/recover 全部进入 M18 哈希链审计。原位恢复保留并延长活链（永不以备份旧链替换），恢复前后链可验证；新位置恢复自备份链头续写。

### 1.5 表面

- CLI：`aether backup create|list|verify|restore|restore-new|rollback-restore|drill|prune`（离线路径，拒绝活宿主）。
- 后端：`GET/POST /api/projects/{project_id}/backups`、`POST .../backups/{backup_id}/verify|drill|restore|restore-new`、`POST .../backups/prune`、`POST .../backups/rollback-restore`；写路径经 tools/backup-op.mts 单一 TS 实现；create 先经 Core Host checkpoint；恢复类操作要求 actor 对项目每个场景持有 scene.admin（活宿主权限快照校验，默认拒绝），恢复前关闭场景宿主。
- 编辑器：Backups 页签（列表/创建/验证/演练/恢复确认含恢复点说明/逐场景结果/未完成恢复横幅含续跑与回退/保留策略清理），zh/en 键对等（1299 键）。
- 指南第 16 章 + 能力清单重生（backups 节 + backup CLI 命令）+ verify-agent-guide 通过。

### 1.6 engine-core 权限持久化修复（M28 范围内）

发现 checkpoint 锚点之前的 WAL 权限记录在恢复时不重放，授权会在 checkpoint+重启后静默丢失（fail-closed 但不保真，且会使备份切点授权快照失真）。修复：权限状态（epoch/grants/everGranted）纳入 CheckpointExecutorState 持久化，恢复时先播种再重放锚点后记录；旧 executor-state 文件无此字段时保持旧行为。新增 engine-core 测试覆盖 checkpoint+重启后授权与撤销均保真。

## 2. 验收逐条对照（#27 M28 条目 + #30 约束 + 硬门）

| 验收项 | 结果 | 证据 |
| --- | --- | --- |
| 全量+增量备份 | PASS | 内容寻址去重；dedup 测试（第二备份 dedupedBytes>0、storedBytes<logicalBytes） |
| WAL/清单/checkpoint 一致性 | PASS | 已验证切点（物化加载比对）；walCut 记录 segment/logSeq/锚哈希；权限 checkpoint 持久化修复 |
| 校验和与损坏检测 | PASS | 篡改/截断/缺失 blob 测试均验证拒绝；E2E 篡改→verify 拒绝、restore 拒绝、活数据不变 |
| 恢复到有效 checkpoint | PASS | 恢复终验状态哈希==切点；恢复点可再恢复回恢复前哈希 |
| 崩溃/磁盘满/中断注入 | PASS | kill -9（真 SIGKILL，E2E）后 journal 显式、续跑完成、回退完成；磁盘满注入（beforeBlobWrite）无半成品发布、失败审计 |
| 恢复后无权限复活 | PASS | 墓碑测试：撤销保持 PERMISSION_REVOKED、epoch>活 epoch、备份后授权不恢复；后端 E2E 同断言 |
| 幂等/事务一致性 | PASS | 重复恢复状态与授权一致；备份点前 commandId 重试返回原结果不双写 |
| ≥1 次端到端恢复演练 | PASS | drill 测试 + E2E drill + 编辑器面板演练 |
| 备份→篡改→验证拒绝（硬门） | PASS | 单元+E2E |
| 备份→改活数据→恢复→哈希一致（硬门） | PASS | 单元+后端+E2E |
| kill -9→状态明确可完成或回退（硬门） | PASS | 单元（hook 注入）+ E2E（真 SIGKILL） |
| 不兼容备份拒绝且活数据不变（硬门） | PASS | 单元（engineVersion 2.3.0 清单）+ compat.reject 审计断言 |
| 重复恢复幂等（硬门） | PASS | 单元 |
| 审计链恢复前后可验证（硬门） | PASS | 单元（逐条哈希比对）+ E2E + 后端 |
| 清理不删最后可用备份（硬门） | PASS | prune 测试（含保留备份验证失败时整体中止） |
| 备份引用 M18 版本记录、不复制权威（#30） | PASS | versionRef 锚定快照；恢复结果记 restore-result 版本 |
| 部分失败显式报告（TD-037 呼应） | PASS | 双场景一成一败测试：ok:false、逐场景状态、续跑完成 |

硬失败类（权限复活、已提交事务丢失、双写、权威分叉、确认数据丢失、恢复静默损坏、绕过 M0/第二写者、部分恢复冒充整体成功）：**均未触发**。恢复路径为离线目录 swap（宿主关闭后），场景数据权威仍为 SceneStore/WAL/M0 管线；备份/恢复写实现单一（BackupStore，经 backup-op/CLI/后端共用）。

## 3. 测试证据

- `pnpm --filter @aether/versioning test`：43/43（M18 23 + M28 20；含 FIFO 回归）。失败记录：两轮出现 vitest-worker RPC `Timeout calling "onTaskUpdate"`（VM 负载类，测试全过、exit 1）；第三轮 exit 0。TD-026 仍 OPEN，未宣称全量套件全绿。
- `pnpm --filter @aether/engine-core test`：250/250 exit 0（249 基线 + 权限 checkpoint 持久化新测试）。
- 后端 `pytest tests/test_m28_backups.py`：3/3（全流程含墓碑、403 门、恢复点再恢复、prune、审计链）。
- `tests/e2e-m28-backup.mts`：PASS，31 项检查（真 CLI/backup-op 子进程 + 真 SIGKILL 中断恢复 + 篡改拒绝 + drill/prune/restore-new + 审计链）；证据 docs/evidence/m28/e2e-m28-backup.json。
- `tests/e2e-m28-editor.mts`：PASS（真实编辑器构建 + 后端 + 无头 Chrome 驱动 Backups 页签：创建/验证/演练/恢复确认/逐场景结果）；截图 docs/evidence/m28/m28-01-editor-backups.png。
- 能力清单重生 + verify-agent-guide：OK（18 文件/47 命令/64 节点/110 路由）。
- typecheck：editor、cli、versioning 均通过。

## 4. 失败记录（如实保留）

- F1（已修复）：后端测试首跑 backup-op create 永久挂起——WAL 锁助手 FIFO 管道 `wal/.wal-lockctl-*/req|resp` 被文件枚举读入，readFileSync 在 FIFO 上阻塞。修复：walkFiles 仅收集普通文件、非普通文件记入 excludedFiles，WAL_RUNTIME 显式排除 lockctl 目录；回归测试覆盖。根因属 M28 实现缺陷，单元测试未覆盖活宿主场景目录形态，后端真机形态测试捕获。
- F2（测试问题，已修正）：墓碑首测用 initialGrants 给 alice 授权（非 WAL 记录），切点授权不含 alice；改走 grantPermission 真实路径后暴露 §1.6 的 checkpoint 权限丢失问题并修复。幂等断言初版要求第二次恢复零墓碑，与文件 swap 语义不符（swap 后必须再撤销），修正为状态/授权一致 + epoch 单调。
- F3（测试问题，已修正）：E2E kill 断言初版经 tsx 包装进程观测不到 SIGKILL 信号；改 node --import tsx 直跑后信号可观测。
- F4（环境）：服务重启后 pnpm 丢失（AGENTS.md 已知），npm i -g pnpm 重装 12.26.0；worktree 无后端 .venv，新建并按 pyproject 锁定版本安装。
- F5（已知类）：vitest RPC onTaskUpdate 超时两轮（测试全过）；TD-026（M38-T11 计时）OPEN，基线对照归主 Agent，本报告不宣称全量套件全绿。

## 5. 残留与 TD

- TD-037 保持 OPEN：(1) 跨场景恢复仍为逐场景原子、非跨场景单事务（M28 以 journal/trash/恢复点/显式部分失败缓解，未关闭）；(2) M18 快照存储仍全量副本，M28 备份层已内容寻址去重（快照 JSON 体积小，备份 blob 承担大字节去重）——(2) 记为部分关闭待裁决。
- TD-038（新登记）：(1) 后端 restore-new 场景 id 冲突 409、无 id 重映射（CLI 目录恢复可用）；(2) checkpointed 模式复制窗口内宿主新提交可能使切点滞后于 checkpoint 时刻（切点经验证自洽且修订号入清单，属已文档化语义）；(3) 备份范围为项目目录，后端 SQLite 注册表（aether.db）不在备份内——restore-new 由端点重建注册行，整机级 DR 需另行备份 data 目录；(4) Windows 路径 NOT VERIFIED（TD-010 家族）；(5) 备份加密/异地副本未实现（本地内容寻址存储）。
- TD-026 OPEN（不变）；TD-010 NOT VERIFIED（不变）。

## 6. 提交

- c57428a M28 U1+U2：备份核心 + 恢复与中断安全（含 engine-core 权限持久化修复）
- fcfced5 M28 U3+U4：后端端点 + CLI + 编辑器备份面板（含 F1 修复）
- （U5/U6 提交见 git log）

未推送、未发桥接、未发布——待主 Agent 送桥接 #31 裁决。
