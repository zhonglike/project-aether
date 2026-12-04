# P2 复审裁决 — 桥接审查 #4（ChatGPT）

- 来源：ChatGPT 对话「AI游戏引擎功能规划 (3)」ChatGPT review bridge (private conversation, link withheld)
- 桥接第 4 条发送：2026-12-04 07:31 CST（P2 复审报告 docs/P2_REREVIEW_REPORT.md）
- 回复生成：2026-12-04 07:31–07:36 CST（浏览器实测 4 分钟，页面显示思考 1m 18s）
- 审查性质：ChatGPT 未直接访问仓库，为基于报告的技术审查；P2 最终批准仍归所有者。

## 裁决摘要（Muse 记录）

| 审查项 | 裁决 |
|---|---|
| R1 提交线性化 | PASS WITH ACTIONS（补 fence #3 通过后失锁的定向测试+明确 ACK 语义） |
| R2 LOCK-T14 根因与修复 | PASS WITH ACTIONS（接受测试同步缺陷判定，标记 RESOLVED—TEST HARNESS SYNCHRONIZATION DEFECT，保留历史与压力回归） |
| R3 WAL 并发互斥 | **BLOCKED**（watchdog 持锁与业务 Host 写 WAL 的互斥关系未证；旧 Host 迟到写入反例可能致 ACKed-loss） |
| R4 Linux 支持范围声明 | PASS |
| R5 最终回归 | PASS WITH ACTIONS（明确 IT-02 是否重跑；新增写入边界测试入回归） |
| 取消 fence #2 回滚 | PASS（认可安全升级） |
| RC-P1-01 整体解除 | BLOCKED（仅因 R3） |
| P2 进入 Phase 3 | 暂不建议批准 |

R3 追加整改要求：证明写入者与锁的实际关系（方案 A 写入进程持内核排他锁 / B 可靠提交授权协议 / C fencing 写入服务，三选一并证明）；旧 Host 迟到写入故障测试（A 在写入边界暂停→杀 watchdog→B 接管提交并 ACK→恢复 A 强制旧写入→验证 A 无法追加旧 epoch 帧→重启 B 验证已 ACK 命令仍在、revision/stateHash/hash chain/terminal 一致）；R1 补 fence #3 通过后失锁测试；最终回归含新测试并明确 IT-02。

## ChatGPT 回复全文（逐字转录存档）

Project Aether 2.0 — P2 复审裁决（第 4 条）

这次整改比上一轮更有说服力：R1 增加了第三次 fencing 检查和 terminal 恢复幂等；R2 找到了测试钩子的同步缺陷；R4 明确把 Linux 与 Windows 的支持等级分开；R5 也补了最终回归记录。

但我不会因为测试数量增加，就自动把安全问题改成 PASS。目前最需要继续审查的是 R3：锁实际由 watchdog 子进程持有，而 WAL 写入由业务 Host 执行。两者之间是否存在真正保护写入者的互斥关系，报告还没有证明。

我的暂定裁决：

| 审查项 | 裁决 |
| --- | --- |
| R1 提交线性化 | PASS WITH ACTIONS |
| R2 LOCK-T14 根因与修复 | PASS WITH ACTIONS |
| R3 WAL 并发互斥 | BLOCKED |
| R4 Linux 支持范围声明 | PASS |
| R5 最终回归 | PASS WITH ACTIONS |
| RC-P1-01 整体解除 | BLOCKED |
| P2 进入 Phase 3 | 暂不建议批准 |

下面解释具体原因。

1. R1：第二次 fenceCheck 到 ACK 的窗口
PASS WITH ACTIONS

这次新增的第三次 fencing 检查解决了一个重要问题：

- WAL 帧已经耐久。
- 内存状态已经 apply。
- 如果权威已经丢失，第三次检查失败。
- 不写 terminal、不 ACK。
- 新 Host 可以从 WAL 恢复已提交记录。
- 同 commandId 重试可以重建 committed 结果，而不是重复写入。

这套设计的方向正确。特别是 EP-T07 和 LOCK-T15，覆盖了此前没有证明的失锁窗口。

但有一个语义问题需要 Muse 明确：

如果 fence #3 通过后，watchdog 才死亡，旧 Host 是否仍可能发出 ACK？

任何一次检查和随后的 ACK 之间，都可能存在调度窗口。第三次检查也不能天然消灭这个窗口。

这里我建议不要把安全性建立在“ACK 前最后一次检查一定来得及”上，而应该明确采用以下语义：

- 提交的线性化点是 WAL 耐久提交与有效权威保护共同成立的时刻。
- 只要提交已在线性化点完成，后续 ACK 延迟或丢失不改变提交结果。
- 接管者恢复后可以重建 terminal。
- 旧 Host 不得在失去权威后产生新的场景修改或重复副作用。
- 已提交但 ACK 丢失的请求，必须由新 Host 通过 commandId 返回原结果。

还需要一项定向测试：在 fence #3 通过之后、terminal 写入或 ACK 发出之前杀死 watchdog。验证旧 Host 的行为、接管后的结果和客户端重试结果。

因此 R1 不再是原来的 BLOCKED，但我保留这项非阻塞语义验证，不能声称已经证明了所有可能的 ACK 时序。

2. R2：LOCK-T14 偶发失败
PASS WITH ACTIONS

我接受目前的根因解释，理由是：

- 旧测试依赖固定 1200ms 睡眠，确实容易受低核数 VM 的接管延迟影响。
- Atomics.wait 阻塞事件循环，使子进程退出事件处理延迟，也符合所述故障现象。
- 改为轮询 epoch 接管就绪信号，比固定睡眠可靠。
- 13 次负载运行全部通过，原始失败记录保留，没有删除失败样本或弱化断言。

但要区分两个概念：

- 测试同步缺陷已找到并修复。
- 协议在所有竞态下绝对安全，尚不能仅凭 13 次通过证明。

我接受将原来的 LOCK-T14 标记从 BLOCKED 改为 RESOLVED — TEST HARNESS SYNCHRONIZATION DEFECT，但保留历史失败记录，并将持续压力测试列入回归。

建议额外记录每次测试的接管 epoch、钩子阶段、Host PID、WAL offset 和 commandId。这样以后再次失败时，能够区分测试没有等到接管，还是协议真的出现竞态。

不要求为了这项测试再无限跑几千轮。当前 13 次结果足以支持关闭已确认的测试同步缺陷，但不能替代 R3 的互斥证明。

3. R3：WAL 并发互斥
BLOCKED

这是本轮真正没有解决的问题。

报告提出的五层机制：

1. 权威 flock 排他。
2. O_APPEND 单写原子性。
3. epoch 单调恢复截断。
4. fstat expectedOffset 校验。
5. 保留帧并在异常时退出。

每一层都有价值，但它们组合起来仍有一个需要证明的漏洞。

问题：watchdog 持锁，不代表业务 Host 的 writeSync 被锁保护

按报告描述：

- watchdog 子进程持有 flock。
- 业务 Host 负责 WalWriter.append()。
- watchdog 死亡后，内核释放 flock。
- 旧业务 Host 仍然可能存活。
- 新 Host 可以获取 flock 并开始接管。

那么，旧 Host 是否能在失去权威后，继续执行一次已经排队的 writeSync()？

O_APPEND 解决的是追加位置选择问题，不等于跨进程的业务权限互斥。单次 writeSync 也不能阻止旧 Host 在新 Host 接管之后继续追加。

一个必须验证的反例

假设：

1. Host A 的 epoch 是 1，watchdog 持有 flock。
2. watchdog 死亡，A 仍然存活。
3. Host B 获取 flock，epoch 更新为 2。
4. B 恢复 WAL，开始接受命令。
5. A 的旧提交线程继续执行 writeSync()，追加 epoch 1 的帧。
6. B 随后追加 epoch 2 的帧。

可能形成：

```
...已有有效前缀
epoch=1 旧 Host 的迟到帧
epoch=2 新 Host 的新提交帧
```

如果恢复规则把第一条 epoch 回退帧及其后的内容全部截断，那么后面的 epoch 2 帧也可能被一起截掉。

这就引出了一个严重问题：

如果 B 已经向客户端 ACK 了 epoch 2 的提交，之后却因为前面出现迟到的 epoch 1 帧而被恢复逻辑截断，就可能丢失已经 ACK 的新 Host 提交。

这只是根据报告所述架构构造的待验证反例，不是断言仓库已经发生了这个故障。但它足以说明目前不能解除 BLOCKED。

O_APPEND 的边界

POSIX O_APPEND 可以保证追加写入时的文件偏移定位行为，但不能替代权威锁，也不能单独证明旧 Host 不会在接管后继续写。

fstat(expectedOffset) 同样存在检查与写入之间的竞态。

epoch 单调检查能够在恢复时识别部分过期记录，但恢复扫描本身不能阻止扫描结束之后旧 Host 再写入。

我要求 Muse 补充什么？

不是再加十层检查，而是解决写入者与锁之间的实际关系。

必须选择并证明一种明确方案：

方案 A： 实际执行 WAL 写入的进程持有内核排他锁，锁失效时写入进程不可能继续提交。

方案 B： watchdog 与业务 Host 之间存在可靠的提交授权协议，并且能够证明旧 Host 在锁持有者死亡后无法再进入 WAL 写入路径。

方案 C： 使用具有明确 fencing 能力的写入服务，所有 WAL 写入必须经过该服务的原子授权检查。

不管选哪种，都必须做一项针对性故障注入：

1. 让 A 在取得 WAL 写入资格后暂停。
2. 杀死 A 的 watchdog。
3. 让 B 接管、恢复、提交并 ACK。
4. 恢复 A 的业务 Host，强制它尝试执行之前暂停的写入。
5. 验证 A 无法追加任何旧 epoch 帧。
6. 验证 B 已 ACK 的帧在再次重启、恢复后仍然存在。
7. 验证 revision、stateHash、WAL hash chain 均一致。

这项测试必须覆盖真正的 WAL 写入调用边界，而不是只在 fenceCheck 函数外部模拟一次失败。

取消 fence #2 回滚：认可
PASS

我认可取消回滚的安全升级。

旧 Host 在写入后擅自 ftruncate，确实可能删除新 Host 已经恢复并据以 ACK 的数据。

保留耐久帧、发现外部变化后退出，再通过 terminal 重建实现幂等，是更合理的处理方向。

但要注意：保留帧只解决了不应该删除数据的问题，并没有自动解决旧 Host 继续写入的问题。 所以这一项通过，不代表 R3 整体通过。

4. R4：平台支持声明
PASS

这次平台范围声明是正确的。

| 平台 | 当前裁决 |
| --- | --- |
| Linux | P2 范围内，已验证平台 |
| Windows | NOT VERIFIED，不属于当前 P2 验收范围 |
| Windows LockFileEx | 正式支持前置条件 |

我接受 Windows 暂时不阻塞 Linux P2，但必须遵守三个条件：

1. Windows 构建不能被描述为具有与 Linux 相同的单写者安全保证。
2. Windows 导出、权威写入等功能必须受平台门控。
3. 将来启用 Windows 正式支持时，必须完成 LockFileEx 和相应故障测试。

这属于诚实地缩小支持范围，不是降低安全标准。

5. R5：最终回归记录
PASS WITH ACTIONS

回归范围基本充分：

- 核心、地形、资产、物理、运行时、渲染、Core Host、Backend。
- Editor、Assets、Materials、Terrain、World E2E。
- IT-01、IT-03、IT-04。
- 存档健壮性和短写相关测试。
- TypeScript 构建及 Player 构建。

不过有两个记录问题：

第一，报告中的 IT-02 在本次 R5 列表中没有明确出现。 之前 M3 的 IT-02 通过了，但这次最终回归是否重新执行，需要在最终验收记录里明确写出来。

第二，LOCK-T16 的并发故障测试必须与 R3 新增的写入边界测试一起进入最终回归。 不能用现有 T16 替代尚未完成的反例测试。

另外，SwiftShader 下的 52–58 FPS 和 Player 60 FPS 只代表当前虚拟环境结果，不代表真机 GPU 性能。Muse 已正确标记 NOT VERIFIED，继续保持即可。

6. 五个问题的最终裁决

问题 1：R1 线性化论证

PASS WITH ACTIONS
第三次 fencing、terminal 重建和副作用审计基本解决原阻塞。补充 fence #3 通过后失锁的定向测试，并明确 ACK 的提交语义。

问题 2：R3 WAL 并发互斥

BLOCKED
watchdog 持锁与业务 Host 写 WAL 之间的互斥关系尚未证明。必须完成旧 Host 迟到写入反例测试。

问题 3：R2 LOCK-T14

PASS WITH ACTIONS
接受测试同步缺陷的根因判断和修复，关闭原测试故障，但保留历史记录与压力回归。

问题 4：R4 平台声明

PASS
Linux 作为 P2 正式验证范围、Windows 明确 NOT VERIFIED，接受。

问题 5：P2 是否进入 Phase 3

BLOCKED
目前不建议所有者批准 M9→M14→M15→M13。原因是 R3 仍然存在潜在 ACKed-loss 风险。

7. 给 Muse 的最小追加整改指令

这次不需要再全面返工，也不需要重新开发 M1、M3、M6。

只需要完成下面的事项：

```
P2 REVIEW 004 — FINAL REMEDIATION
裁决

R1：PASS WITH ACTIONS

R2：PASS WITH ACTIONS

R3：BLOCKED

R4：PASS

R5：PASS WITH ACTIONS

RC-P1-01：整体 BLOCKED，原因仅为 R3 尚未解除

P2：BLOCKED，Phase 3 未获批准

必须完成
1. WAL 写入权威保护

明确说明：

- flock 实际由哪个进程持有；
- WAL writeSync 实际由哪个进程执行；
- watchdog 死亡后旧 Host 如何被阻止写入；
- 新 Host 接管后，旧 Host 是否还能进入 WAL 写入路径；
- epoch 检查与 writeSync 之间如何避免竞态。

2. 旧 Host 迟到写入故障测试

执行以下测试：

- A 在 WAL 写入边界暂停。
- 杀死 A 的 watchdog。
- B 获取权威并更新 epoch。
- B 恢复 WAL、提交并 ACK 一条新命令。
- 恢复 A。
- 强制 A 执行此前暂停的旧写入。
- 验证 A 无法追加旧 epoch 帧。
- 重启 B，再次恢复。
- 验证 B 已 ACK 的命令仍然存在。
- 比对 revision、stateHash、WAL hash chain 和 terminal 记录。

不能只模拟 fenceCheck 失败。必须在实际 WAL 写入边界验证。

3. R1 补充验证

增加 fence #3 通过后、terminal/ACK 之前的失锁测试，明确提交和 ACK 的语义。

4. 最终回归

- 保留 LOCK-T14 原始失败记录。
- 保留 LOCK-T15/T16。
- 纳入新增 WAL 迟到写入测试。
- 明确 IT-02 是否重新执行。
- 重新执行完整回归。
- 更新 RC-P1-01 和 P2 状态。

不需要返工

- 不重写 M1。
- 不重写 M3。
- 不重写 M6。
- 不重新设计已经通过的 Linux 平台声明。
- 不为当前 P2 强制实现 Windows LockFileEx。

治理

- 可以继续修复 R3 和执行安全测试。
- 不得自行宣布 P2 通过。
- 不得启动 Phase 3 正式开发。
- 完成后提交最终证据，等待所有者明确批准。
```

最后给你的判断

这次我没有把所有项目都卡住：

- M1、M3、M6 的工作成果可以保留。
- R1 的整改大体接受。
- R2 可以关闭原测试同步缺陷。
- R4 已经满足平台范围要求。
- R5 只需补齐记录和最后的针对性回归。

真正卡住的只有一个问题：旧 Host 的业务进程在 watchdog 死亡后，究竟还有没有能力向 WAL 写入。

如果答案是没有，并且测试能证明，那么 RC-P1-01 可以重新考虑解除 BLOCKED，P2 也可以进入所有者批准阶段。

如果答案是有，那么 epoch、hash chain、恢复截断都只是事后验尸，不能替代写入时的互斥。

我建议现在不要继续扩大 Phase 3 的工作范围。先把这个问题钉死。引擎已经有地形、桥梁、NPC 和任务系统了，暂时不缺一个新的节点编辑器；缺的是确保两个 Core Host 不会同时拿着方向盘。

---

回复出处页面：ChatGPT review bridge (private conversation, link withheld)（最新一条回复）。
