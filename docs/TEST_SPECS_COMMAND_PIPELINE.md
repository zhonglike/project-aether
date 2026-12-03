# TEST_SPECS_COMMAND_PIPELINE.md — 命令管线测试规格（M0 验收基线）

实现未获批准前以规格形式提交；M0 实施时逐条转成自动化测试（Vitest+故障注入 harness）。每条含：前置、动作、断言。全部通过才可标 M0 VERIFIED。

## A. 崩溃注入（提交边界）

| ID | 注入点 | 动作 | 断言 |
|---|---|---|---|
| CP-T01 | 写日志前 kill -9 | 提交命令 C1（已 ack），提交 C2 时在写日志前杀 Core Host | 重启后状态含 C1 不含 C2；C2 提交者以同 commandId 重试成功且只应用一次 |
| CP-T02 | 日志记录中段（写一半字节）kill | 故障注入截断记录 | 恢复扫描在该记录处停止并截断尾部；状态=C1；审计有截断事件；C2 重试收敛 |
| CP-T03 | 记录写完、fsync 前 kill | 注入延迟 fsync 后杀进程 | 恢复后 C2 存在或不存在均可，但若存在必须完整（CRC 通过）；重试返回确定结果（已应用则返回原修订号） |
| CP-T04 | fsync 后、应用前 kill | 杀进程 | 恢复重放日志后 C2 存在（已持久化必恢复）；镜像重同步后哈希一致 |
| CP-T05 | 应用后、ack 前 kill | 杀进程 | C2 存在；提交者未收到 ack，重试同 commandId 返回原修订号、不重复应用 |
| CP-T06 | 快照临时文件写中 kill | 触发检查点后杀进程 | 旧快照完好；恢复用旧快照+日志重放，哈希一致 |
| CP-T07 | 快照 rename 后、目录 fsync 前 kill | 杀进程 | 恢复后快照为新或旧均可，但 (revision, logOffset, stateHash) 三者自洽；重放后哈希链连续 |
| CP-T08 | 日志轮转中 kill | 杀进程 | 不丢已 ack 命令；轮转后日志与快照修订衔接正确 |
| CP-T09 | fsync 持续失败（注入 IO 错误） | 提交命令 | 命令被拒 PERSISTENCE_FAULT；内存状态未变；场景进入写阻塞态；读请求正常；故障解除+自动恢复验证通过后解除阻塞 |
| CP-T10 | 快照哈希被篡改 | 改快照一字节后重启 | 哈希校验失败 → 写阻塞态；不自动解除；提示从备份恢复 |

## B. 冲突与重定基

| ID | 场景 | 断言 |
|---|---|---|
| CP-T11 | 安全 rebase：C1 改 A 材质（r129），C2（base r128）改 B 位置，read/write 集不交 | C2 直接应用为 r130 |
| CP-T12 | 过期读（可重验）：C2 桥墩高度由 r128 地形采样，r129 雕刻该区域；命令类型支持重验 | C2 以新高度重算应用，标记 rebasedWithRevalidation；最终高度=新地形高度 |
| CP-T13 | 过期读（不可重验）：同上但 params 写死高度且 precondition terrainHeight==h | C2 被拒，返回过期字段与改动者信息 |
| CP-T14 | 读-改-写丢失更新：两命令都读 counter=5 后提交 set 6（precondition counter==5） | 先到者应用；后到者 precondition 失败被拒；counter=6 不被重复 +1 逻辑覆盖 |
| CP-T15 | 未来 baseRevision（r999，当前 r130） | 拒绝 INVALID_REVISION |
| CP-T16 | writeSet 交集：两命令同改实体 A 位置 | 后到者被拒并返回冲突字段与当前值 |

## C. Undo/Redo（多 actor）

| ID | 场景 | 断言 |
|---|---|---|
| CP-T17 | 单 actor：C1 改 A 颜色 红→蓝，Undo | A=红；Undo 本身是新修订；Redo 后 A=蓝 |
| CP-T18 | 多 actor 冲突：用户 C1 改 A 颜色→蓝；Agent C2 改 A 颜色→绿；用户 Undo C1 | inversionPrecondition（当前==蓝）不成立 → 拒绝并说明 C2 改动；A 保持绿 |
| CP-T19 | 显式冲突解决：CP-T18 后用户确认 force-undo | A=红；记录 force-undo 审计（操作者、被覆盖命令 C2） |
| CP-T20 | Undo 他人命令未确认 | 拒绝并要求显式确认（显示原 actor 与影响） |
| CP-T21 | Redo 前置条件破坏：Undo C1 后 Agent 改 A 颜色→黄，Redo C1 | Redo 前置条件（当前==红）不成立 → 拒绝 |
| CP-T22 | 事务 Undo：事务 T（含 3 命令）整体 Undo | 三命令逆操作原子应用，单修订递增；中途注入失败则整体不应用 |

## D. 幂等与权限竞态

| ID | 场景 | 断言 |
|---|---|---|
| CP-T23 | 网络重试：同一 commandId 提交两次（第二次在第一次 ack 后） | 第二次返回原修订号；状态只应用一次 |
| CP-T24 | 超时重发：ack 丢失后同 commandId 重发 | 返回原结果；无重复应用（与 CP-T05 联动） |
| CP-T25 | 事务重试：同 transactionId 重发 | 返回原事务结果；无部分重复应用 |
| CP-T26 | 排队中撤销：命令入队后、执行前撤销 actor 权限 | 执行时复验失败 → 拒绝 PERMISSION_REVOKED；状态未变；审计有记录 |
| CP-T27 | 撤销传播：撤销能力后队列中有 3 条该能力命令 | 3 条全部取消并逐条返回拒绝；其他能力命令不受影响 |
| CP-T28 | 提交顺序：两客户端并发提交 20 条命令 | 修订号严格按服务器 commitSeq 递增；两镜像最终哈希一致 |

## E. 镜像一致性

| ID | 场景 | 断言 |
|---|---|---|
| CP-T29 | 镜像丢弃一条广播（模拟跳号） | 镜像检测跳号 → 全量重同步 → 哈希与权威一致 |
| CP-T30 | 镜像哈希比对注入不一致 | 触发重同步并记录事件；不继续以错误镜像提交命令（提交时 baseRevision 校验兜底） |

## F. 权限线性化（R21-01）

| ID | 前置 | 动作 | 断言 |
|---|---|---|---|
| CP-T31 | 命令 C 已入队未执行 | 在 C 的提交位置之前插入撤销事件（撤销 C 的能力） | C 在其轮次复验失败 → PERMISSION_REVOKED；未落 WAL；修订号未增 |
| CP-T32 | C 已通过校验、未到提交点 | 撤销事件排在 C 提交之前到达排序器 | 同 CP-T31：以新 permissionEpoch 复验拒绝；WAL 无 C 记录 |
| CP-T33 | C 已提交（ack 已发） | 随后撤销 C 所用能力 | C 保持已提交（修订号不变）；撤销不回滚历史；后续同能力命令被拒 |
| CP-T34 | 队列中有 3 条同能力命令 | 撤销该能力 | 3 条按排序逐条返回 PERMISSION_REVOKED；其他能力命令正常提交；WAL 中已提交记录的 permissionEpoch 与撤销前一致 |

## G. 服务端权威足迹（R21-02）

| ID | 前置 | 动作 | 断言 |
|---|---|---|---|
| CP-T35 | 客户端声明 readSet 为空（欠声明） | 提交依赖地形高度采样的命令（canonical readSet 含地形区域） | 拒绝 FOOTPRINT_INCOMPLETE 并返回 canonical 足迹；命令未应用 |
| CP-T36 | 客户端完全不声明足迹 | 提交与中间命令冲突的命令 | 服务器以 canonical 足迹检出冲突并拒绝；省略声明不能绕过冲突检测 |
| CP-T37 | 客户端过度声明（超集） | 提交命令 | 正常处理（决策用 canonical）；不因过度声明误拒 |
| CP-T38 | 幻影冲突：C1 谓词读「区域 R 无 tag=bridge 实体」并据此放置；C2 在 R 内创建 bridge 实体后 C1 才提交 | 提交 C1 | 谓词读冲突检出 → 拒绝或重验；不产生重复桥 |
| CP-T39 | 删除/存在性：C1 依赖实体 E 存在（existence 读），期间 E 被删除 | 提交 C1 | 存在性冲突拒绝；不引用已删实体 |
| CP-T40 | 动态足迹：命令重验后 params 改变（新位置） | 触发 revalidation | 足迹按新 params 重算并重跑冲突检查；新位置冲突时拒绝 |

## H. WAL 损坏分类与检查点（R21-03/08）

| ID | 前置 | 动作 | 断言 |
|---|---|---|---|
| CP-T41 | WAL 尾部帧被截断（字节不足） | 重启恢复 | 分类 INCOMPLETE_TAIL；截断尾部；已 ack 命令全在；审计有截断事件 |
| CP-T42 | WAL 中间一条完整帧 CRC 损坏 | 重启恢复 | 分类 CORRUPTED_RECORD；进入写阻塞；不自动丢弃该记录之后已 ack 命令；提示备份恢复 |
| CP-T43 | WAL 缺一条 logSeq | 重启恢复 | 分类 CHAIN_OR_SEQUENCE_BREAK；写阻塞；不自动修复 |
| CP-T44 | 篡改一条记录 payload（哈希链断裂） | 重启恢复 | recordHash/prevHash 校验失败 → 写阻塞；篡改点被定位报告 |
| CP-T45 | 已 ack 记录事后损坏（完整帧 CRC 失败） | 重启恢复 | 不按撕裂尾处理；写阻塞；保全其余已 ack 记录并要求备份恢复 |
| CP-T46 | 检查点：快照临时写中 kill | 重启 | 旧快照+旧 WAL 链可恢复；新检查点未发布；状态哈希一致 |
| CP-T47 | 检查点元数据落盘失败（注入） | 触发检查点 | 旧 WAL 段未被退役；恢复用上一代检查点成功 |
| CP-T48 | WAL 轮转中 kill（新检查点已验证、旧段退役一半） | 重启 | 以新检查点恢复；未退役旧段不影响恢复；已 ack 命令不丢 |

## I. 权威锁、应用失败、镜像与幂等（R21-04/05/06/07/09）

| ID | 前置 | 动作 | 断言 |
|---|---|---|---|
| CP-T49 | Core Host A 持锁运行 | 启动 Core Host B 打开同场景 | B 无法成为权威（锁冲突报错）；A 状态不受影响 |
| CP-T50 | A 进程被 kill -9（锁文件残留、PID 已死） | 启动 B | B 获取 OS 锁成功（stale 锁文件不阻挡）；fencing epoch 递增；从 WAL 恢复 |
| CP-T51 | PID 复用模拟：锁文件 PID 被无关进程占用 | 启动 B | 以 OS 锁为准（非 PID）；B 正确获取或拒绝，不误判 A 存活 |
| CP-T52 | A 运行中锁被外部释放/失效（注入） | A 尝试提交 | A 校验锁失败 → 立即停写进写阻塞；不产生新修订 |
| CP-T53 | Backend 重启、Core Host 仍在运行 | Backend 启动 | Backend 经发现文件重连既有 Core Host；不产生第二权威；修订连续 |
| CP-T54 | WAL fsync 成功后注入内存应用失败 | 提交命令 | 不 ack；进入 AUTHORITY_RECOVERY_REQUIRED；丢弃内存状态重构；校验通过后命令存在（WAL 中）且重试返回已提交结果；校验失败则保持阻塞 |
| CP-T55 | 镜像收到 ack 后断连，期间提交 5 条命令 | 镜像重连 | 镜像以 appliedRevision 检测落后 → 快照+WAL 尾重同步 → 哈希一致；断连期间 ack 语义不受影响（已提交命令不回滚） |
| CP-T56 | 同 commandId、不同 payload 重试 | 提交 | 拒绝 IDEMPOTENCY_KEY_REUSE；原命令结果不变 |
| CP-T57 | 同 commandId、不同 actor 重试 | 提交 | 拒绝 IDEMPOTENCY_KEY_REUSE |
| CP-T58 | 同 commandId 并发提交两次 | 并发提交 | 单飞：只执行一次；两请求得同一结果（同修订号） |
| CP-T59 | 事务提交后进程重启 | 以同 transactionId 重试 | 返回完整原事务结果；事务内命令全映射同一原子结果；无重复应用 |
| CP-T60 | 拒绝结果重试：冲突被拒的命令以同 commandId 重发（状态未变） | 重发 | 返回同一拒绝结果（终局缓存）；以新 commandId 提交则按新状态重新判定 |
| CP-T61 | RESULT_RECORDED 命令（AI 生成资产放置）已提交 | 杀进程后恢复 | 重放使用记录的资产 ID/增量；不调用 AI Provider；状态哈希与崩溃前一致 |
| CP-T62 | Redo 失效：Undo C1 后，C2 改同一字段 | 尝试 Redo C1 | 返回 REDO_INVALIDATED 并说明 C2 触及字段；状态保持 C2 结果 |
| CP-T63 | Agent 身份尝试 force-undo（未授予 scene.force-undo） | 提交 force-undo | 拒绝（能力缺失）；状态不变；审计记录尝试 |
| CP-T64 | 用户 force-undo（已确认清单） | 确认并执行 | 覆盖指定字段；审计含被覆盖命令与字段清单；结果为新修订 |
