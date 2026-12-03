# RC-P1-01 单写者不变量：提交调用链与线性化论证

（回应桥接审查 #3 的 P2-R1/R3 与审查 #4 的 R3 最终整改；状态保持 BLOCKED 待复审裁决，本文为整改证据）

## 锁持有范围

- 权威锁 = 内核 flock(2)，由 Host 的 watchdog 子进程持有整个 Host 生命周期：
  `flock -n -x authority.lock -c '<watchdog loop>'`。watchdog 每 200ms 校验 Host 的 pid+启动时间；Host 死亡 → watchdog 退出 → 内核关闭 fd → 锁释放。Host 存活期间 flock 不可能被他人获得（flock 语义：锁绑定 open file description，进程暂停不释放——LOCK-T13 以 /proc/locks 证据证明）。
- 获得 flock 后（仍在锁内）：递增 `authority.epoch`（fsync 文件+目录），发布 `authority.lock.json`。epoch 单调递增，旧 epoch 永久失效。接管顺序固定：flock → epoch++ → WAL 恢复（executor.recover）→ 才监听 IPC（main.ts 顺序保证）；接管者不可能在恢复完成前接受新命令，也不可能在 epoch++ 前写 WAL。
- 锁丢失的唯一路径：(a) Host 进程死亡（此时它无法再写）；(b) flock watchdog 被外部杀死（Host 通过子进程 exit 事件 + 每次写前 verifyOwnership 检出；verifyOwnership 同时校验 epoch 文件与 lock.json 的 hostInstanceId）。
- **WAL 临界区锁（审查 #4 R3）**：`wal/wal.lock` 上的第二把内核 flock，由每个 Host 的常驻 python3 辅助进程（fcntl.flock）按需持有——只在单次 append / 恢复 / checkpoint 的临界区内持有，不跨提交持有。辅助进程与 Host 同生共死：Host 死亡 → 请求 FIFO EOF → 辅助进程退出 → flock 释放；辅助进程死亡或协议超时 → Host 视为锁丢失走 exit 4，绝不无锁写入。机制标签：`python-fcntl`（Linux 生产路径，status 接口 `walLockMechanism` 可查）；python3 不可用时 `flock-cli`（`flock -w` 持有者）；两者皆无（Windows）`none-degraded` 显式降级（平台 NOT VERIFIED）。

## 提交调用链（写命令，含 fence #3）

```
IPC submit
→ main.ts: lock.assertOwned()              // 写前权威校验（epoch 文件 + watchdog 存活 + 实例匹配）
→ executor.submit → commitRecord
  → store.append(record)
    → wal.append(record)
      → [wal flock 临界区开始]             // 辅助进程 fcntl.flock(LOCK_EX)
      → epochCheck() = fenceCheck()        // ① 临界区内权威复检（epoch 文件 + watchdog 存活 + 实例）
      → fstat 校验 size == expectedOffset   // 外部写入检测（WAL_EXTERNAL_CHANGE）
      → writeAllSync(frame)                 // O_APPEND 单次整帧写；短写续写（仅 ENOSPC/RLIMIT）
      → fsync
      → [wal flock 临界区结束]             // 释放 flock
    → fenceCheck()                          // ② append 后复检
      → 失败：帧保留耐久，抛 WAL_EXTERNAL_CHANGE（不 ACK；Host exit 4 清洁重启）
  → apply draft（内存交换 state/revision/history，无外部副作用）
  → fenceCheck()                            // ③ apply 后、terminal 记录与 ACK 前复检（P2-R1）
    → 失败：不记录 terminal、不 ACK，返回 AUTHORITY_LOCK_LOST；Host exit 4
  → 记录 terminal result → 返回 committed
→ main: maybeCheckpoint（checkpoint 全程 fence 且在 wal 临界区内，见下）→ IPC 响应（ACK）
```

事务（submitTransaction）、决策记录（recordDecision）、权限变更（grant/revoke）走同一三段 fence：③ 在 terminal/权限状态应用与 ACK 之前。WAL_EXTERNAL_CHANGE 与 AUTHORITY_LOCK_LOST 均触发 Host exit 4，后端重生干净 Host，恢复重放有效前缀。

### fence #2 失败为何保留帧（不回滚）

旧设计在 ② 失败时 ftruncate 回滚自身帧。P2-R3 分析发现回滚存在 ACKed-loss 隐患：writeSync 后帧字节已对其他进程可见（不待 fsync），接管 Host 的恢复扫描可能已读到该帧并据此重建 terminal、ACK 同 commandId 重试；此后旧 Host 回滚删帧会使已 ACK 提交从 WAL 消失。「epoch 仍为 mine 才回滚」亦不可证——接管者的 epoch++ 与其恢复扫描读帧可落在旧 Host 的检查与 truncate 之间。整改：② 失败保留耐久帧、抛 WAL_EXTERNAL_CHANGE、exit 4。帧完整则成为历史（旧 Host 未 ACK，重试经 terminal 重建恰好一次）；帧不完整（短写）由恢复 INCOMPLETE_TAIL 截断（从未 ACK，无损）。`rollbackLastFrame` 已删除。

## 线性化论证（P2-R1）

**提交的线性化点 = WAL 帧 fsync 完成且 fence #2 通过的时刻。** ACK 只是通知：其丢失是安全的，因为 terminal 结果表在恢复时由 WAL 重建（executor.restoreFromRecords 从 commit/decision 记录重建 terminal，checkpoint 前的由 executor-state.json 补），客户端以同 commandId+fingerprint 重试必返回 committed 且不产生第二帧（恰好一次）。

**ACK 语义（审查 #4 R1 追加明确）**：安全性不建立在「ACK 前最后一次检查来得及」上。fence #3 通过之后、terminal 记录或 ACK 发出之前权威丢失（LOCK-T18 定向验证）：提交已在线性化点完成（帧耐久 + fence #2 通过），此后 ACK 发出与否不改变提交结果——若 ACK 发出，其内容（committed + revision）必属实（接管者恢复必然包含该帧）；若 ACK 丢失，客户端同 commandId 重试由接管者重建的 terminal 返回原结果。旧 Host 在失去权威后不得产生新场景修改：其后续提交在 assertOwned / 临界区 epoch 检查被拒（AUTHORITY_LOCK_LOST + exit 4），已提交命令不产生重复副作用（terminal 单条、revision 总增量 1）。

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

## WAL 跨进程互斥论证（P2-R3 + 审查 #4 R3 最终整改）

审查 #4 的核心反例：watchdog 持权威 flock、业务 Host 写 WAL，两者无真实互斥——A 在写入边界暂停 → watchdog 被杀 → B 接管 epoch=2、恢复、提交并 ACK → A 恢复执行迟到 writeSync 追加 epoch=1 帧 → 恢复截断可能连带截掉 B 已 ACK 的 epoch=2 帧（ACKed-loss）。整改采用**方案 A（写入进程持内核排他锁）与方案 B（提交授权在锁内校验）的结合**，写入者与锁的实际关系如下：

- **flock 由谁持有**：两把。权威 flock 由 watchdog 子进程持有（决定 epoch 推进权）；WAL 临界区 flock（`wal/wal.lock`）由每个 Host 自己的常驻 python3 辅助进程（fcntl.flock）持有，仅在单次 append / 恢复 / checkpoint 临界区内。任一时刻至多一个 Host 的辅助进程持有 WAL flock。
- **writeSync 由谁执行**：业务 Host 本人，在 WAL flock 临界区内执行。临界区顺序固定：获取 flock → **临界区内 epoch 检查**（读 authority.epoch 必须等于本 Host epoch 且 watchdog 存活，即 assertOwned 语义）→ fstat offset 校验 → 整帧 writeSync → fsync → 释放 flock。
- **watchdog 死亡后旧 Host 为何无法写入**：watchdog 死亡使接管者得以推进 epoch。旧 Host 的下一次 append 无论何时获取 WAL flock，临界区内 epoch 检查必然失败（epoch 文件已推进）→ **零字节中止**（文件大小不变），抛 AUTHORITY_LOCK_LOST，Host exit 4。旧 Host 在 epoch 推进前已写入的帧属于其线性化点内提交：接管恢复包含它，旧 Host 不 ACK（fence #2/#3），重试恰好一次——既有语义不变。
- **epoch 检查与 writeSync 的竞态如何消除**：检查与写入在同一 flock 临界区内串行化。接管者的恢复（扫描+截断/excision+打开 WalWriter）同样全程在 WAL flock 临界区内完成并复核文件大小与 hash 链尾与恢复结果一致后才接受命令。于是「A 检查通过 → B 接管恢复 → A 写入」不可能交错：要么 A 的临界区先完成（帧在 B 恢复前落盘，B 恢复包含它），要么 B 的恢复临界区先完成（A 随后进临界区，epoch 检查失败零字节）。fstat 检查与 writeSync 之间亦无窗口（同临界区）。
- **辅助进程故障语义**：辅助进程死亡/协议超时/获取超时（有界，append 6s、恢复 15s）→ 视为锁丢失，Host 走 exit 4 路径，绝不无锁写入。Host 退出（正常/SIGKILL）→ FIFO EOF → 辅助进程退出释放 flock；测试已验证无进程泄漏。残余 liveness 边界（诚实记录）：Host 在临界区中途被外部 SIGSTOP 且 watchdog 同时被杀时，接管者恢复获取 WAL flock 将有界等待后失败退出、由后端重生重试——接管者在恢复完成前不 ACK 任何命令，故无 ACKed-loss；Host 恢复运行后其帧或被恢复包含（未 ACK、重试恰好一次）或被 epoch 检查拒绝。

**恢复 excision 防御（纵深，非事后替代）**：预防层（临界区）使新写入不可能产生「过期帧在接管帧之前」的交错；excision 处理已落盘的此类交错（旧版本 WAL、非合作写入者、临界区上线前的历史数据）。扫描遇过期 epoch 帧时同段内前瞻：后续帧链到已接受前缀（接管者未构建其上）→ 剔除过期帧（分类 STALE_EPOCH_EXCISED，物理重写段并复扫）；后续帧链在过期帧上（接管者恢复时包含它）→ 作为历史接受并记录；否则按既有链断裂分类。铁律：epoch >= floor、哈希有效、链到已接受前缀的帧永不被截断——接管者已 ACK 的帧在任何恢复路径下存活。EP-T08/T09/T10 覆盖绕链剔除、链上接受、剔除后 hash 链与 revision/stateHash 一致。

保留的既有层（明确不声称任何单层足够）：

1. **权威 flock 排他**：任一时刻至多一个 Host 持有权威 flock 并完成 epoch++；写路径三段 fence 保证失去权威者不能完成提交（LOCK-T15/T16）。
2. **WAL flock 临界区 + 临界区内 epoch 检查**（本轮新增，预防层）：见上。
3. **O_APPEND 单写原子性**：WAL fd 以 O_APPEND 打开，整帧一次 writeSync 落在当前 EOF，帧内字节不会交错；writeAllSync 仅在短写（ENOSPC/RLIMIT）时续写，产物是不完整尾而非交错帧。
4. **epoch 单调恢复 + excision**（纵深）：每帧携带写入者 authority epoch 并纳入 recordHash。恢复要求 epoch 单调非递减（下限 = manifest.authorityEpoch；无 epoch 旧帧仅作前缀、视为 0）；过期帧按上段 excision/历史接受/截断处理。哈希无效的回退帧仍 CORRUPTED_RECORD 阻塞写（不静默丢弃可疑数据）。
5. **fstat offset 校验**（临界区内）：append 前 size != expectedOffset → WAL_EXTERNAL_CHANGE 拒绝追加。
6. **保留帧 + exit 4**：② 失败不回滚（见上），WAL_EXTERNAL_CHANGE 触发清洁重启，恢复重放有效前缀；恢复打开 WalWriter 时 fsync 已恢复前缀，使「恢复后据 terminal ACK 的重试」在掉电下亦耐久。

**LOCK-T17（审查 #4 反例逐字场景）**：钩子 AETHER_TEST_PAUSE_BEFORE_WAL_WRITE 在 WalWriter.append 入口（临界区获取前、真实写入边界）暂停 A；杀 A 的 watchdog；B 接管 epoch=2、恢复、提交并 ACK；放行 A；A 获取 WAL flock 后临界区内 epoch 检查失败 → 零字节追加（WAL 大小与 hash 链不含 A 的 epoch1 帧）、返回 AUTHORITY_LOCK_LOST 并 exit 4；重启 B 再次恢复 → B 已 ACK 命令仍在，revision/stateHash/hash chain/terminal 一致。证据：docs/evidence/p2-remediation/LOCK-T17.log（时间线、epoch、PID、WAL offset、commandId）。

LOCK-T16 制造僵尸与接管者同 commandId 并发重叠：僵尸写帧后失去 flock 并轮询等待接管，接管恢复（含僵尸帧）后同 commandId 提交与僵尸的 fsync/② 并发。断言：僵尸不 ACK 且 exit 4；WAL 扫描无损坏、无交错帧、epoch 单调 [1,2]、恰好一帧提交；重启后 revision/stateHash 一致。EP-T01..T05（engine-core）覆盖 epoch 回退截断、旧格式前缀、旧格式后置、哈希无效不截断、链断裂分类。

## 证据

- LOCK-T13：SIGSTOP 期间 /proc/locks 仍有 FLOCK 行（inode 匹配），B 被拒 exit 3；SIGCONT 后 A 正常提交；SIGKILL 后 B 接管 epoch+1。
- LOCK-T11（准确重述）：Host 暂停期间其 flock watchdog 被杀（锁持有者死亡）→ B 接管 → SIGCONT 后 A 的写在提交边界被拒（AUTHORITY_LOCK_LOST）。SIGSTOP 本身不释放锁（T13 证明）。
- LOCK-T14：写后 fsync 前杀锁持有者 + B 中途接管 → A 不 ACK；最终恰好一次提交（revision 1，值一致）。钩子改为轮询接管 epoch 就绪（根因见 docs/evidence/p2-remediation/LOCK-T14_ROOT_CAUSE.md）。
- LOCK-T15（P2-R1）：② 通过后杀 watchdog + 接管 → A 返回 AUTHORITY_LOCK_LOST 并 exit 4；B 恢复 revision 1；重试 committed revision 1；WAL 恰一帧（epoch = A 的 epoch）。
- LOCK-T16（P2-R3）：僵尸/接管同 commandId 并发 → 僵尸不 ACK、exit 4；WAL 有效前缀、epoch [1,2]、恰一帧；重启哈希一致。
- LOCK-T17（审查 #4 R3 反例）：A 在 WAL 写入边界暂停 → watchdog 被杀 → B 接管 epoch=2 提交并 ACK（walOffset 778）→ A 放行后临界区内 epoch 检查失败、零字节中止、exit 4 → B 重启恢复 ACKed 帧完好（stateHash/hash 链不变）。证据 LOCK-T17.log。
- LOCK-T18（审查 #4 R1 追加）：fence #3 通过后杀 watchdog + 接管 → A 的 ACK 属实（committed rev1，线性化先于 ACK）；B 重试恰好一次（revision 总增量 1、WAL 恰一帧）；A 后续提交被拒、exit 4。证据 LOCK-T18.log。
- WL-T01..T03（engine-core）：双 WalLock 互斥、辅助进程死亡毒化锁（拒绝无锁写入）、临界区内 epoch 检查失败零字节且锁释放。
- EP-T01..T07（engine-core）：epoch 回退截断/旧格式兼容/分类保持；fence #2 保留帧恢复恰好一次；fence #3 不记 terminal、僵尸重试 WRITE_BLOCKED、恢复重试 committed。
- EP-T08..T10（审查 #4 R3 纵深）：绕链剔除（STALE_EPOCH_EXCISED、物理复扫干净）、链上接受为历史、剔除后 revision/stateHash/hash 链与接管者提交一致（僵尸 k=99 永不生效）。
- LOCK-T09：真实短写（RLIMIT_FSIZE）：提交被拒、revision 不变、恢复后 stateHash 与崩溃前逐字节一致。
- L8 补充：后端+Host 同时死亡后重启 → 单一权威、epoch+1、状态保留；重复 open 重连同一 Host。
- core-host 26/26、engine-core 97/97（2026-12-04 审查 #4 整改后；全量回归见 docs/evidence/p2-remediation/regression-final.log）。

## 平台范围

本论证的内核 flock 保证仅适用于 Linux。Windows O_EXCL+heartbeat 为显式降级模式，不宣称等价，见 docs/PLATFORM_SUPPORT.md（P2-R4）。
