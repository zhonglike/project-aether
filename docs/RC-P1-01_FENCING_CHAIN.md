# RC-P1-01 单写者不变量：提交调用链与线性化论证

（回应桥接审查 #3 的 P2-R1/R3、审查 #4 的 R3 整改与审查 #5 的最终两项验证 T19/T20；状态保持 BLOCKED 待复审裁决，本文为整改证据）

## 锁持有范围

- 权威锁 = 内核 flock(2)，由 Host 的 watchdog 子进程持有整个 Host 生命周期：
  `flock -n -x authority.lock -c '<watchdog loop>'`。watchdog 每 200ms 校验 Host 的 pid+启动时间；Host 死亡 → watchdog 退出 → 内核关闭 fd → 锁释放。Host 存活期间 flock 不可能被他人获得（flock 语义：锁绑定 open file description，进程暂停不释放——LOCK-T13 以 /proc/locks 证据证明）。
- **接管顺序（审查 #5 T20）**：取得权威 flock → **取得 WAL flock** → epoch++（递增 `authority.epoch`，fsync 文件+目录，发布 `authority.lock.json`）→ WAL 恢复（扫描/截断/excision/打开 writer）→ 复核文件大小与 hash 链尾 → 释放 WAL 临界区 → 才监听 IPC（main.ts 顺序保证）。epoch 推进被 WAL 临界区串行化：前任写入者若已在临界区内（epoch 检查已过、帧未写），接管者的 epoch++ 必然等其临界区结束——不存在「epoch 已推进而旧帧随后写入」的交错。首次启动（无前任）同序。
- 锁丢失的唯一路径：(a) Host 进程死亡（此时它无法再写）；(b) flock watchdog 被外部杀死（Host 通过子进程 exit 事件 + 每次写前 verifyOwnership 检出；verifyOwnership 同步校验 /proc 中 watchdog 进程状态（僵尸 Z 视为已死，不依赖事件循环投递 exit 事件）、epoch 文件与 lock.json 的 hostInstanceId）。
- **WAL 临界区锁与持锁写入（审查 #4 R3 + 审查 #5 T19）**：`wal/wal.lock` 上的第二把内核 flock，由每个 Host 的常驻辅助进程持有——只在单次 append / 恢复 / checkpoint / 接管临界区内持有，不跨提交持有。**全部 WAL 变更由持锁辅助进程执行**（append/truncate/rewrite/fsync/unlink 经协议下发，辅助进程内做 epoch 文件检查 + fstat 校验 + 写入 + fsync），业务 Host 没有任何 WAL 写路径：持锁者==写入者。辅助进程与 Host 同生共死：Host 死亡 → 请求 FIFO EOF → 辅助进程退出 → flock 释放；辅助进程死亡或协议超时 → Host 视为锁丢失走 exit 4，绝不无锁写入（其 append 得不到 OK 即不 ACK；中途死亡至多留下部分帧，恢复截断）。机制标签：`python-fcntl`（python3 fcntl.flock，Linux 生产路径，status 接口 `walLockMechanism`/`walHelperPid` 可查）；python3 不可用时 `flock-cli`（常驻 sh 持锁进程，util-linux flock fd 锁 + shell 工具执行变更，同样持锁者==写入者，WL-T07 覆盖）；两者皆无（Windows）`none-degraded` 显式降级（平台 NOT VERIFIED）。

## 提交调用链（写命令，含 fence #3）

```
IPC submit
→ main.ts: lock.assertOwned()              // 写前权威校验（epoch 文件 + watchdog 存活 + 实例匹配）
→ executor.submit → commitRecord
  → store.append(record)
    → wal.append(record)
      → [wal flock 临界区开始]             // 辅助进程 fcntl.flock(LOCK_EX)
      → epochCheck() = fenceCheck()        // ① 临界区内权威复检（epoch 文件 + watchdog 同步存活 + 实例）
      → APPEND 下发持锁辅助进程             // 帧字节经 FIFO 全量传输（读满才写）
        → 辅助进程读 authority.epoch 校验 == 本 Host epoch（不符零字节 ERR STALE_EPOCH）
        → 辅助进程 fstat 校验 size == expectedOffset（不符 ERR OFFSET → WAL_EXTERNAL_CHANGE）
        → 辅助进程整帧 write + fsync → 回 OK+newSize
      → [wal flock 临界区结束]             // 释放 flock
    → fenceCheck()                          // ② append 后复检
      → 失败：帧保留耐久，抛 WAL_EXTERNAL_CHANGE（不 ACK；Host exit 4 清洁重启）
  → apply draft（内存交换 state/revision/history，无外部副作用）
  → fenceCheck()                            // ③ apply 后、terminal 记录与 ACK 前复检（P2-R1）
    → 失败：不记录 terminal、不 ACK，返回 AUTHORITY_LOCK_LOST；Host exit 4
  → 记录 terminal result → 返回 committed
→ main: maybeCheckpoint（checkpoint 全程 fence 且在 wal 临界区内，段退役 unlink 经持锁者，见下）→ IPC 响应（ACK）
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

## WAL 跨进程互斥论证（P2-R3 + 审查 #4 R3 + 审查 #5 T19/T20）

审查 #4 的核心反例：watchdog 持权威 flock、业务 Host 写 WAL，两者无真实互斥——A 在写入边界暂停 → watchdog 被杀 → B 接管 epoch=2、恢复、提交并 ACK → A 恢复执行迟到 writeSync 追加 epoch=1 帧 → 恢复截断可能连带截掉 B 已 ACK 的 epoch=2 帧（ACKed-loss）。审查 #5 在此基础上指出两个残余时序缺口：(a) epoch++ 在 WAL 临界区之外时，A 已入临界区且 epoch 检查通过、尚未写入的窗口；(b) 持锁辅助进程在写入中途死亡时，业务 Host 的同步 writeSync 可能在 flock 释放后继续。最终协议与写入者/锁的实际关系如下：

- **flock 由谁持有**：两把。权威 flock 由 watchdog 子进程持有（决定 epoch 推进权）；WAL 临界区 flock（`wal/wal.lock`）由每个 Host 自己的常驻辅助进程持有（python-fcntl 或 flock-cli sh 持锁进程），仅在单次 append / 恢复 / checkpoint / 接管临界区内。任一时刻至多一个 Host 的辅助进程持有 WAL flock。
- **WAL 写入由谁执行**：持锁辅助进程本人（持锁者==写入者）。业务 Host 把帧字节经 FIFO 全量传给辅助进程（读满才写，短传输零字节）；辅助进程在临界区内顺序执行：读 `authority.epoch` 文件校验 == 发送者 epoch（不符零字节 ERR STALE_EPOCH）→ fstat 校验 size == expectedOffset（不符 ERR OFFSET）→ 整帧 write → fsync → 回 OK+newSize。截断（TRUNCATE）、excision 重写（REWRITE：tmp+fsync+rename+目录 fsync）、前缀 fsync（FSYNC）、段退役（UNLINK）同样全部由持锁者执行。业务 Host 不打开 WAL 写 fd，没有任何 WAL 写路径。
- **epoch 检查与写入的竞态如何消除**：检查（Host 侧 fence #1 + 辅助进程 epoch 文件校验）与写入在同一 flock 临界区内串行化；且 **epoch++ 本身也在 WAL 临界区内**（接管顺序：权威 flock → WAL flock → epoch++ → 恢复 → 复核 → 释放）。于是「A 检查通过 → B 推进 epoch → A 写入」不可能交错：A 在临界区内时 B 的 epoch++ 必须等 A 的临界区结束（LOCK-T20 以轮询观测证明暂停期间 epoch 文件不变、B 未开始服务）；A 临界区结束时其帧已耐久（epoch 仍为当前值时写入，属线性化点内提交）或已零字节中止；此后 B epoch++ 并恢复，必然包含 A 的耐久帧（A 不 ACK——fence #2 同步检出 watchdog 死亡——重试经 terminal 重建恰好一次）。A 在 epoch++ 后进临界区则 epoch 文件校验必然失败，零字节中止（LOCK-T17）。
- **辅助进程死亡为何不可能产生锁外写入或 ACKed-loss（T19）**：锁的释放（辅助进程死亡→内核关 fd）与写入能力同属一个进程：辅助进程死后没有任何进程能执行 WAL 写入——业务 Host 只能下发 APPEND 并等待 OK，死辅助进程永不回 OK，Host 走 LOCK_LOST + exit 4，永不 ACK。死亡时点分三段（LOCK-T19a/b/c）：(a) 临界区内、APPEND 前死亡：Host 下发得 EOF/超时，零字节，exit 4；接管者只能在辅助进程死亡释放 flock 后取得 WAL flock（证据日志记录 helper PID/死亡时刻/接管时刻）。(b) APPEND 中途死亡：至多部分帧落盘（辅助进程写半帧后自杀模拟），Host 得不到 OK 不 ACK；恢复分类 INCOMPLETE_TAIL 截断，帧从未 ACK 无损。(c) APPEND 已回 OK 后死亡：帧已在锁内 fsync 耐久，ACK 属实（线性化先于死亡）；后续写入因无持锁者被拒；接管恢复包含该帧恰好一次。不存在「锁已释放而写入者仍可能写入」的窗口：写入者即持锁者，其死亡同时终止写入能力与锁持有，且 ACK 以 OK 回复为前提。
- **watchdog 死亡后旧 Host 为何无法写入**：watchdog 死亡使接管者得以推进 epoch（在 WAL 临界区内）。旧 Host 的下一次 append 无论何时获取 WAL flock，临界区内 epoch 检查（Host fence #1 同步检出 watchdog 死亡；辅助进程 epoch 文件校验）必然失败 → **零字节中止**（文件大小不变），抛 AUTHORITY_LOCK_LOST，Host exit 4。旧 Host 在 epoch 推进前已写入的帧属于其线性化点内提交：接管恢复包含它，旧 Host 不 ACK（fence #2/#3），重试恰好一次——既有语义不变。
- **辅助进程故障语义**：辅助进程死亡/协议超时/获取超时（有界，append 6s、接管/恢复 15s、APPEND 回复 10s）→ 视为锁丢失，Host 走 exit 4 路径，绝不无锁写入；存活检查为 /proc 状态感知（僵尸 Z 视为已死，不依赖事件循环）。Host 退出（正常/SIGKILL）→ FIFO EOF → 辅助进程退出释放 flock；测试已验证无进程泄漏。残余 liveness 边界（诚实记录）：Host 在临界区中途被外部 SIGSTOP 且 watchdog 同时被杀时，接管者 WAL flock 获取有界等待后失败退出、由后端重生重试——接管者在恢复完成前不 ACK 任何命令，故无 ACKed-loss；Host 恢复运行后其帧或被恢复包含（未 ACK、重试恰好一次）或被 epoch 检查拒绝。

**恢复 epoch 规则与已 ACK 帧永不截断的证明**：扫描以**运行最大值**（已接受帧 epoch 的最大值，初始 0）判过期，manifest floor 不单独截断任何帧。帧被接受 iff 哈希有效、链到已接受前缀（prevHash/logSeq 连续）、且 epoch >= 运行最大值（或为 epoch 帧出现前的 legacy 前缀）。已 ACK 帧的写入时刻其 epoch 必为当时权威 epoch；其后任何帧的 epoch >= 它（epoch 单调推进、写入者 epoch 检查保证）；恢复扫描按物理顺序处理时，该帧到达时运行最大值 <= 其 epoch（此前接受的帧 epoch 均 <= 它），且其 prevHash/logSeq 链到前缀（写入时 fstat 校验保证连续性）→ 必被接受。epoch < manifest floor 但满足上述条件的帧记为 acceptedStaleHistory（EP-T11 覆盖）。过期判定的唯一情形是 epoch < 运行最大值（真回归）或 legacy 帧出现在 epoch 帧之后；此类帧从未被 ACK（其写入者写入时 epoch 已被超越，fence/持锁校验本应阻止其落盘；落盘者为历史/非合作写入），截断/excise 无损。

**恢复 excision 防御（纵深，非事后替代）**：预防层（临界区 + epoch++ 入临界区 + 持锁写入）使新写入不可能产生「过期帧在接管帧之前」的交错；excision 处理已落盘的此类交错（旧版本 WAL、非合作写入者、临界区上线前的历史数据）。扫描遇过期/被绕链帧时同段内前瞻：后续帧链到已接受前缀且 epoch 高于全部中间帧（接管者未构建其上）→ 剔除中间帧（分类 STALE_EPOCH_EXCISED，持锁者物理重写段并复扫）——含 floor=0 时中间帧尚不「过期」但被接管帧绕链的形状（EP-T12）；后续帧链在过期帧上（接管者恢复时包含它）→ 作为历史接受并记录；否则按既有链断裂分类。铁律：哈希有效、链到已接受前缀、epoch 单调的帧永不被截断——接管者已 ACK 的帧在任何恢复路径下存活。EP-T08/T09/T10/T11/T12 覆盖绕链剔除、链上接受、剔除后一致性、floor 历史、floor-0 绕链。

保留的既有层（明确不声称任何单层足够）：

1. **权威 flock 排他**：任一时刻至多一个 Host 持有权威 flock；写路径三段 fence 保证失去权威者不能完成提交（LOCK-T15/T16）。
2. **WAL flock 临界区 + epoch++ 入临界区 + 持锁写入**（预防层）：见上（LOCK-T17/T19/T20）。
3. **整帧原子性**：持锁者以 O_APPEND 整帧 write 后 fsync；短写（ENOSPC/RLIMIT）产物是不完整尾而非交错帧（LOCK-T09/LOCK-T19b）。
4. **epoch 单调恢复 + excision**（纵深）：每帧携带写入者 authority epoch 并纳入 recordHash；运行最大值判过期，floor 不截断链有效历史帧。哈希无效的回退帧仍 CORRUPTED_RECORD 阻塞写（不静默丢弃可疑数据）。
5. **fstat offset 校验**（持锁者临界区内）：append 前 size != expectedOffset → WAL_EXTERNAL_CHANGE 拒绝追加。
6. **保留帧 + exit 4**：② 失败不回滚（见上），WAL_EXTERNAL_CHANGE 触发清洁重启，恢复重放有效前缀；恢复打开 writer 时经持锁者 fsync 已恢复前缀，使「恢复后据 terminal ACK 的重试」在掉电下亦耐久。

**LOCK-T17（审查 #4 反例逐字场景）**：钩子 AETHER_TEST_PAUSE_BEFORE_WAL_WRITE 在 WalWriter.append 入口（临界区获取前、真实写入边界）暂停 A；杀 A 的 watchdog；B 接管 epoch=2、恢复、提交并 ACK；放行 A；A 获取 WAL flock 后临界区内 epoch 检查失败 → 零字节追加（WAL 大小与 hash 链不含 A 的 epoch1 帧）、返回 AUTHORITY_LOCK_LOST 并 exit 4；重启 B 再次恢复 → B 已 ACK 命令仍在，revision/stateHash/hash chain/terminal 一致。证据：docs/evidence/p2-remediation/LOCK-T17.log（时间线、epoch、PID、WAL offset、commandId）。

**LOCK-T19（审查 #5 辅助进程死亡）**：(a) 钩子在临界区内 epoch 检查通过后、APPEND 下发前暂停 A；杀 WAL 辅助进程 + watchdog；B 接管（只能在辅助进程死亡释放 flock 后取得 WAL flock）提交并 ACK；放行 A → 无持锁者可写，LOCK_LOST + exit 4，零字节；重启 B ACKed 帧完好。(b) 辅助进程写半帧后自杀（AETHER_TEST_HELPER_DIE_MID_APPEND）：A 不 ACK、exit 4，WAL 仅部分帧（INCOMPLETE_TAIL）；B 恢复截断后提交，重启完好。(c) APPEND 已回 OK 后杀辅助进程（AETHER_TEST_KILL_WAL_HELPER_AFTER_APPEND）：A 的 ACK 属实（帧先耐久）；A 下一次写被拒 exit 4；B 恢复该帧恰好一次并继续提交，重启完好。证据：LOCK-T19a/b/c.log（helper PID、死亡/接管时刻、WAL offset、exit 码）。

**LOCK-T20（审查 #5 epoch 排序）**：钩子 AETHER_TEST_PAUSE_IN_WAL_CS 在临界区内 epoch 检查通过后暂停 A；杀 watchdog；启动 B 并轮询观测 2.5s：authority.epoch 始终为 1、discovery 仍为 A、B 存活未服务——epoch++ 未发生（B 阻塞于 WAL flock）。放行 A：epoch 仍为 1，持锁者 epoch 校验通过、帧耐久；fence #2 同步检出 watchdog 死亡 → 不 ACK、exit 4。B 随后在临界区内 epoch++→2，恢复包含 A 的 epoch-1 帧（历史，不截断），同 commandId 重试恰好一次，B 自身提交 ACK；重启 B 两帧完好、hash 一致。证据：LOCK-T20.log。

LOCK-T16 制造僵尸与接管者同 commandId 并发重叠：僵尸写帧后失去 flock 并轮询等待接管，接管恢复（含僵尸帧）后同 commandId 提交与僵尸的 fsync/② 并发。断言：僵尸不 ACK 且 exit 4；WAL 扫描无损坏、无交错帧、epoch 单调 [1,2]、恰好一帧提交；重启后 revision/stateHash 一致。EP-T01..T05（engine-core）覆盖 epoch 回退截断、旧格式前缀、旧格式后置、哈希无效不截断、链断裂分类。

## 证据

- LOCK-T13：SIGSTOP 期间 /proc/locks 仍有 FLOCK 行（inode 匹配），B 被拒 exit 3；SIGCONT 后 A 正常提交；SIGKILL 后 B 接管 epoch+1。
- LOCK-T11（准确重述）：Host 暂停期间其 flock watchdog 被杀（锁持有者死亡）→ B 接管 → SIGCONT 后 A 的写在提交边界被拒（AUTHORITY_LOCK_LOST）。SIGSTOP 本身不释放锁（T13 证明）。
- LOCK-T14：写后 fsync 前杀锁持有者 + B 中途接管 → A 不 ACK；最终恰好一次提交（revision 1，值一致）。钩子改为轮询接管 epoch 就绪（根因见 docs/evidence/p2-remediation/LOCK-T14_ROOT_CAUSE.md）。
- LOCK-T15（P2-R1）：② 通过后杀 watchdog + 接管 → A 返回 AUTHORITY_LOCK_LOST 并 exit 4；B 恢复 revision 1；重试 committed revision 1；WAL 恰一帧（epoch = A 的 epoch）。
- LOCK-T16（P2-R3）：僵尸/接管同 commandId 并发 → 僵尸不 ACK、exit 4；WAL 有效前缀、epoch [1,2]、恰一帧；重启哈希一致。
- LOCK-T17（审查 #4 R3 反例）：A 在 WAL 写入边界暂停 → watchdog 被杀 → B 接管 epoch=2 提交并 ACK（walOffset 778）→ A 放行后临界区内 epoch 检查失败、零字节中止、exit 4 → B 重启恢复 ACKed 帧完好（stateHash/hash 链不变）。证据 LOCK-T17.log。
- LOCK-T18（审查 #4 R1 追加）：fence #3 通过后杀 watchdog + 接管 → A 的 ACK 属实（committed rev1，线性化先于 ACK）；B 重试恰好一次（revision 总增量 1、WAL 恰一帧）；A 后续提交被拒、exit 4。证据 LOCK-T18.log。
- LOCK-T19a（审查 #5）：临界区内杀 WAL 辅助进程 + watchdog → B 在辅助进程死亡后取得 WAL flock 并提交 ACK；A 放行后无持锁者可写、零字节、exit 4；重启 B ACKed 帧完好。证据 LOCK-T19a.log（helper PID/死亡与接管时刻）。
- LOCK-T19b（审查 #5）：辅助进程写半帧后自杀 → A 不 ACK、exit 4，WAL 仅部分帧（INCOMPLETE_TAIL）；B 恢复截断、提交、重启完好。证据 LOCK-T19b.log。
- LOCK-T19c（审查 #5）：APPEND 已回 OK 后杀辅助进程 → A 的 ACK 属实；A 下一次写被拒 exit 4；B 恢复该帧恰好一次，重启完好。证据 LOCK-T19c.log。
- LOCK-T20（审查 #5）：A 临界区内暂停期间轮询观测 epoch 文件恒为 1、B 未服务（epoch++ 未发生）；A 放行后帧耐久、ACK 被拒、exit 4；B epoch++→2 恢复包含 epoch-1 帧（历史不截断）、重试恰好一次、重启完好。证据 LOCK-T20.log。
- WL-T01..T03（engine-core）：双 WalLock 互斥、辅助进程死亡毒化锁（拒绝无锁写入）、临界区内 epoch 检查失败零字节且锁释放。
- WL-T04..T07（审查 #5）：持锁者 epoch 文件校验零字节拒绝；辅助进程中途死亡 → LOCK_LOST + 部分帧 INCOMPLETE_TAIL；truncate/rewrite/fsync/unlink 经持锁者；flock-cli 持锁写入 + epoch 校验 + 互斥。
- EP-T01..T07（engine-core）：epoch 回退截断/旧格式兼容/分类保持；fence #2 保留帧恢复恰好一次；fence #3 不记 terminal、僵尸重试 WRITE_BLOCKED、恢复重试 committed。
- EP-T08..T10（审查 #4 R3 纵深）：绕链剔除（STALE_EPOCH_EXCISED、物理复扫干净）、链上接受为历史、剔除后 revision/stateHash/hash 链与接管者提交一致（僵尸 k=99 永不生效）。
- EP-T11/T12（审查 #5 floor 修正）：floor=2 下链有效 epoch-1 历史帧不截断（acceptedStaleHistory）；floor=0 时接管帧绕链剔除被超越帧、接管提交存活。
- LOCK-T09：真实短写（RLIMIT_FSIZE）：提交被拒、revision 不变、恢复后 stateHash 与崩溃前逐字节一致。
- L8 补充：后端+Host 同时死亡后重启 → 单一权威、epoch+1、状态保留；重复 open 重连同一 Host。
- core-host 30/30、engine-core 103/103（2026-12-04 审查 #5 整改后；全量回归见 docs/evidence/p2-remediation/regression-final-006.log）。

## 平台范围

本论证的内核 flock 保证仅适用于 Linux。Windows O_EXCL+heartbeat 为显式降级模式，不宣称等价，见 docs/PLATFORM_SUPPORT.md（P2-R4）。
