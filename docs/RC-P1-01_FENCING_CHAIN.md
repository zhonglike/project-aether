# RC-P1-01 单写者不变量：提交调用链与线性化论证

（回应桥接审查 #2 的 BLOCKED 整改要求；状态保持 BLOCKED 直至审查 #3 裁决）

## 锁持有范围

- 权威锁 = 内核 flock(2)，由 Host 的 watchdog 子进程持有整个 Host 生命周期：
  `flock -n -x authority.lock -c '<watchdog loop>'`。watchdog 每 200ms 校验 Host 的 pid+启动时间；Host 死亡 → watchdog 退出 → 内核关闭 fd → 锁释放。Host 存活期间 flock 不可能被他人获得（flock 语义：锁绑定 open file description，进程暂停不释放——LOCK-T13 以 /proc/locks 证据证明）。
- 获得 flock 后（仍在锁内）：递增 `authority.epoch`（fsync 文件+目录），发布 `authority.lock.json`。epoch 单调递增，旧 epoch 永久失效。
- 锁丢失的唯一路径：(a) Host 进程死亡（此时它无法再写）；(b) flock watchdog 被外部杀死（Host 通过子进程 exit 事件 + 每次写前 verifyOwnership 检出）。

## 提交调用链（写命令）

```
IPC submit
→ main.ts: lock.assertOwned()           // 写前权威校验（epoch 文件 + watchdog 存活）
→ executor.submit → commitRecord
  → store.append(record)
    → fenceCheck()                       // ① append 前复检
    → wal.append(record)
      → fstat 校验 size == expectedOffset // 外部写入检测（WAL_EXTERNAL_CHANGE）
      → writeAllSync(frame)              // 全量写或抛错（短写循环续写剩余字节）
      → fsync
    → fenceCheck()                       // ② append 后复检（关闭 TOCTOU 窗口）
      → 失败且文件未被续写：ftruncate 回滚自身帧 + 抛 AUTHORITY_LOCK_LOST（不 ACK）
      → 失败且已被续写：抛 WAL_EXTERNAL_CHANGE
→ executor 应用 draft、记录 terminal result → ACK
```

WAL_EXTERNAL_CHANGE 时 Host 响应后以 exit 4 退出，后端重生干净 Host，恢复重放有效前缀。

## 线性化论证

提交的线性化点 = WAL 帧 fsync 完成且 ② 复检通过的时刻。

- 若接管发生在 fsync 之前：新 Host 必须先获得 flock（要求旧 watchdog 已死），恢复时扫描 WAL：旧帧要么完整有效（成为历史的一部分——它确实在旧权威下完成写入；旧 Host 因 ② 失败不 ACK，客户端以同 commandId 重试，新 Host 的 terminal 记录返回 committed，恰好一次），要么不完整（INCOMPLETE_TAIL 被截断；旧 Host ② 失败后回滚或新 Host 已截断，帧消失；重试时新鲜提交，恰好一次）。
- 若接管发生在 ② 通过之后、ACK 之前：帧已是耐久历史，新 Host 恢复必然包含它；ACK 内容属实（提交确实在旧权威有效期内完成）。
- 双写交错不可能：任何一方的 append 前都 fstat 校验 size==offset；对方帧落地后本方校验失败 → WAL_EXTERNAL_CHANGE → 退出重生，不产生交错帧。O_APPEND 保证单次 writeSync 的偏移原子性；短写只发生在 ENOSPC/RLIMIT，此时帧不完整 → 恢复截断 → 不 ACK。
- 恢复顺序：新 Host 在 `executor.recover()`（WAL 重放 + 权限恢复）完成前不监听 IPC（main.ts 顺序保证），接管者不可能在恢复完成前接受新命令。

## 证据

- LOCK-T13：SIGSTOP 期间 /proc/locks 仍有 FLOCK 行（inode 匹配），B 被拒 exit 3；SIGCONT 后 A 正常提交；SIGKILL 后 B 接管 epoch+1。
- LOCK-T11（准确重述）：Host 暂停期间其 flock watchdog 被杀（锁持有者死亡）→ B 接管 → SIGCONT 后 A 的写在提交边界被拒（AUTHORITY_LOCK_LOST）。SIGSTOP 本身不释放锁（T13 证明）。
- LOCK-T14：写后 fsync 前杀锁持有者 + B 中途接管 → A 不 ACK；最终恰好一次提交（revision 1，值一致）。
- LOCK-T09：真实短写（RLIMIT_FSIZE）：提交被拒、revision 不变、恢复后 stateHash 与崩溃前逐字节一致。
- L8 补充：后端+Host 同时死亡后重启 → 单一权威、epoch+1、状态保留；重复 open 重连同一 Host。
- core-host 22/22、backend 5/5、engine-core 84/84（2026-12-03 22:10）。
