# RC-P1-01 单写者不变量：提交调用链与线性化论证

（回应桥接审查 #3 的 P2-R1/R3；状态保持 BLOCKED 待复审裁决，本文为整改证据）

## 锁持有范围

- 权威锁 = 内核 flock(2)，由 Host 的 watchdog 子进程持有整个 Host 生命周期：
  `flock -n -x authority.lock -c '<watchdog loop>'`。watchdog 每 200ms 校验 Host 的 pid+启动时间；Host 死亡 → watchdog 退出 → 内核关闭 fd → 锁释放。Host 存活期间 flock 不可能被他人获得（flock 语义：锁绑定 open file description，进程暂停不释放——LOCK-T13 以 /proc/locks 证据证明）。
- 获得 flock 后（仍在锁内）：递增 `authority.epoch`（fsync 文件+目录），发布 `authority.lock.json`。epoch 单调递增，旧 epoch 永久失效。接管顺序固定：flock → epoch++ → WAL 恢复（executor.recover）→ 才监听 IPC（main.ts 顺序保证）；接管者不可能在恢复完成前接受新命令，也不可能在 epoch++ 前写 WAL。
- 锁丢失的唯一路径：(a) Host 进程死亡（此时它无法再写）；(b) flock watchdog 被外部杀死（Host 通过子进程 exit 事件 + 每次写前 verifyOwnership 检出；verifyOwnership 同时校验 epoch 文件与 lock.json 的 hostInstanceId）。

## 提交调用链（写命令，含 fence #3）

```
IPC submit
→ main.ts: lock.assertOwned()              // 写前权威校验（epoch 文件 + watchdog 存活 + 实例匹配）
→ executor.submit → commitRecord
  → store.append(record)
    → fenceCheck()                          // ① append 前复检
    → wal.append(record)
      → fstat 校验 size == expectedOffset   // 外部写入检测（WAL_EXTERNAL_CHANGE）
      → writeAllSync(frame)                 // O_APPEND 单次整帧写；短写续写（仅 ENOSPC/RLIMIT）
      → fsync
    → fenceCheck()                          // ② append 后复检
      → 失败：帧保留耐久，抛 WAL_EXTERNAL_CHANGE（不 ACK；Host exit 4 清洁重启）
  → apply draft（内存交换 state/revision/history，无外部副作用）
  → fenceCheck()                            // ③ apply 后、terminal 记录与 ACK 前复检（P2-R1）
    → 失败：不记录 terminal、不 ACK，返回 AUTHORITY_LOCK_LOST；Host exit 4
  → 记录 terminal result → 返回 committed
→ main: maybeCheckpoint（checkpoint 全程 fence，见下）→ IPC 响应（ACK）
```

事务（submitTransaction）、决策记录（recordDecision）、权限变更（grant/revoke）走同一三段 fence：③ 在 terminal/权限状态应用与 ACK 之前。WAL_EXTERNAL_CHANGE 与 AUTHORITY_LOCK_LOST 均触发 Host exit 4，后端重生干净 Host，恢复重放有效前缀。

### fence #2 失败为何保留帧（不回滚）

旧设计在 ② 失败时 ftruncate 回滚自身帧。P2-R3 分析发现回滚存在 ACKed-loss 隐患：writeSync 后帧字节已对其他进程可见（不待 fsync），接管 Host 的恢复扫描可能已读到该帧并据此重建 terminal、ACK 同 commandId 重试；此后旧 Host 回滚删帧会使已 ACK 提交从 WAL 消失。「epoch 仍为 mine 才回滚」亦不可证——接管者的 epoch++ 与其恢复扫描读帧可落在旧 Host 的检查与 truncate 之间。整改：② 失败保留耐久帧、抛 WAL_EXTERNAL_CHANGE、exit 4。帧完整则成为历史（旧 Host 未 ACK，重试经 terminal 重建恰好一次）；帧不完整（短写）由恢复 INCOMPLETE_TAIL 截断（从未 ACK，无损）。`rollbackLastFrame` 已删除。

## 线性化论证（P2-R1）

**提交的线性化点 = WAL 帧 fsync 完成且 fence #2 通过的时刻。** ACK 只是通知：其丢失是安全的，因为 terminal 结果表在恢复时由 WAL 重建（executor.restoreFromRecords 从 commit/decision 记录重建 terminal，checkpoint 前的由 executor-state.json 补），客户端以同 commandId+fingerprint 重试必返回 committed 且不产生第二帧（恰好一次）。

审查 #3 的质疑场景逐点回应：

1. **「第二次 fenceCheck 通过后、apply/ACK 前 watchdog 死亡被接管」**：apply 是纯内存交换（state/revision/history/deltaIndex 均为进程内结构），随进程死亡丢弃，不产生任何外部可见副作用；revision 只随耐久帧推进（恢复的 revision 由帧的 record.revision 决定）。③ 在 terminal 记录与 ACK 前复检：失败则不记录 terminal、不 ACK、exit 4。LOCK-T15 以故障钩子 `AETHER_TEST_FLOCK_KILL_AFTER_FENCE2` 在 ② 通过后杀 watchdog 并轮询等待接管 epoch++，证明旧 Host 不 ACK（AUTHORITY_LOCK_LOST + exit 4）、接管 Host 恢复包含该帧、同 commandId 重试 committed 且 revision/stateHash 一致、WAL 中恰好一帧。
2. **「锁持有者死亡、epoch 更新、旧 Host 停止提交的同步关系」**：接管者必须先获得 flock（要求旧 watchdog 已死）并在锁内 epoch++（fsync）后才恢复与监听。旧 Host 的每一次写路径都复检 epoch 文件：epoch 一旦被接管者推进，旧 Host 的 ①②③ 任一检查必然失败；epoch 推进前旧 Host 的提交线性化点仍在其权威有效期内（帧 fsync+② 通过），接管恢复必然包含该帧。线性化边界即上述线性化点：点前接管 → 帧完整则入史（重试恰好一次）或不完整被截断（重试新鲜提交）；点后接管 → 帧已是耐久历史，ACK 内容属实。
3. **「接管恢复发现旧 Host 完整帧时同 commandId 处理 / 双重副作用」**：恢复从 WAL 重建 terminal（commit→committed+revision，decision→原拒绝），重试命中 terminal 直接返回，不重执行、不重广播。提交路径的全部外部可见副作用审计如下，③ 失败时无一发生：

| 副作用 | 位置 | ③ 失败时 |
|---|---|---|
| IPC 响应（ACK） | main socket.write（handleMethod 返回后） | 不发出 committed；返回 AUTHORITY_LOCK_LOST 后 exit 4 |
| terminal 记录 | executor.terminal.set | 不记录（③ 在其之前） |
| revision 推进 | 内存交换；耐久 revision 由 WAL 帧决定 | 内存随进程死亡丢弃；恢复 revision 与帧一致 |
| 镜像轮询（getState/getChanges/status） | IPC 只读方法 | 僵尸在 exit 4 前的极短窗口内可能读到已交换的内存状态，该状态与接管恢复状态逐字节一致（帧耐久），不产生分叉 |
| checkpoint（snapshot/manifest/executor-state/WAL 退役） | main maybeCheckpoint（executor 返回后、响应前） | 仅 committed 路径触发；checkpoint 在 executor-state rename 前与 manifest 发布前各 fence 一次，失败抛错不发布；③ 已通过后 checkpoint 失败不撤销 ACK（帧耐久，checkpoint 仅快照优化），改为 exit 4 |
| 事件/审计 | audits 内存数组（onAudit） | 进程内状态，随进程死亡丢弃；无跨进程广播通道 |
| 资产写（stage/publish/import） | IPC 方法 | 已纳入 isWrite fence 列表，写前 assertOwned；资产内容寻址不可变 |

## WAL 跨进程互斥论证（P2-R3）

明确声明：**fstat(size==offset) 单独不足以证明互斥**，它只是五层机制之一：

1. **权威 flock 排他**：任一时刻至多一个 Host 持有 flock 并完成 epoch++；写路径三段 fence 保证失去权威者不能完成提交（LOCK-T15/T16）。
2. **O_APPEND 单写原子性**：WAL fd 以 O_APPEND 打开，整帧一次 writeSync 落在当前 EOF，帧内字节不会交错；writeAllSync 仅在短写（ENOSPC/RLIMIT）时续写，产物是不完整尾而非交错帧。
3. **epoch 单调恢复截断**：每帧携带写入者 authority epoch 并纳入 recordHash。恢复要求 epoch 单调非递减（下限 = manifest.authorityEpoch；无 epoch 旧帧仅作前缀、视为 0）；首个回退帧分类 STALE_EPOCH_TAIL 截断，其后帧一律不接受。哈希无效的回退帧仍 CORRUPTED_RECORD 阻塞写（不静默丢弃可疑数据）。非末段回退不可安全截断 → CHAIN_OR_SEQUENCE_BREAK 阻塞写。
4. **fstat offset 校验**：append 前 size != expectedOffset → WAL_EXTERNAL_CHANGE 拒绝追加（接管者恢复后写入者 offset 与僵尸帧冲突时在此检出）。
5. **保留帧 + exit 4**：② 失败不回滚（见上），WAL_EXTERNAL_CHANGE 触发清洁重启，恢复重放有效前缀；恢复打开 WalWriter 时 fsync 已恢复前缀，使「恢复后据 terminal ACK 的重试」在掉电下亦耐久。

LOCK-T16 制造僵尸与接管者同 commandId 并发重叠：僵尸写帧后失去 flock 并轮询等待接管，接管恢复（含僵尸帧）后同 commandId 提交与僵尸的 fsync/② 并发。断言：僵尸不 ACK 且 exit 4；WAL 扫描无损坏、无交错帧、epoch 单调 [1,2]、恰好一帧提交；重启后 revision/stateHash 一致。EP-T01..T05（engine-core）覆盖 epoch 回退截断、旧格式前缀、旧格式后置、哈希无效不截断、链断裂分类。

## 证据

- LOCK-T13：SIGSTOP 期间 /proc/locks 仍有 FLOCK 行（inode 匹配），B 被拒 exit 3；SIGCONT 后 A 正常提交；SIGKILL 后 B 接管 epoch+1。
- LOCK-T11（准确重述）：Host 暂停期间其 flock watchdog 被杀（锁持有者死亡）→ B 接管 → SIGCONT 后 A 的写在提交边界被拒（AUTHORITY_LOCK_LOST）。SIGSTOP 本身不释放锁（T13 证明）。
- LOCK-T14：写后 fsync 前杀锁持有者 + B 中途接管 → A 不 ACK；最终恰好一次提交（revision 1，值一致）。钩子改为轮询接管 epoch 就绪（根因见 docs/evidence/p2-remediation/LOCK-T14_ROOT_CAUSE.md）。
- LOCK-T15（P2-R1）：② 通过后杀 watchdog + 接管 → A 返回 AUTHORITY_LOCK_LOST 并 exit 4；B 恢复 revision 1；重试 committed revision 1；WAL 恰一帧（epoch = A 的 epoch）。
- LOCK-T16（P2-R3）：僵尸/接管同 commandId 并发 → 僵尸不 ACK、exit 4；WAL 有效前缀、epoch [1,2]、恰一帧；重启哈希一致。
- EP-T01..T07（engine-core）：epoch 回退截断/旧格式兼容/分类保持；fence #2 保留帧恢复恰好一次；fence #3 不记 terminal、僵尸重试 WRITE_BLOCKED、恢复重试 committed。
- LOCK-T09：真实短写（RLIMIT_FSIZE）：提交被拒、revision 不变、恢复后 stateHash 与崩溃前逐字节一致。
- L8 补充：后端+Host 同时死亡后重启 → 单一权威、epoch+1、状态保留；重复 open 重连同一 Host。
- core-host 24/24、engine-core 91/91（2026-12-04 P2 整改后）。

## 平台范围

本论证的内核 flock 保证仅适用于 Linux。Windows O_EXCL+heartbeat 为显式降级模式，不宣称等价，见 docs/PLATFORM_SUPPORT.md（P2-R4）。
