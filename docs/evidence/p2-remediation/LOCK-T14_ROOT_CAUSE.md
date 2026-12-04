# LOCK-T14 偶发失败根因结论（P2-R2）

日期：2026-12-04。状态：根因已判定为**测试钩子同步缺陷**（非提交协议竞态）；修复后 13 次连续干净运行（证据见下）。按审查 #3 要求，KI-2026-12-03-D 在此结论与运行统计记录后更新措辞；若未来出现双写/旧 ACK（epoch 已被取代后）/revision 分叉/已 ACK 丢失任一现象，立即升级为关键阻塞。

## 原始失败记录（保留）

- 2026-12-03 22:15 全量回归并行负载下 LOCK-T14 失败 1 次，单独重跑通过（P2 报告与 KI-2026-12-03-D 原始记录，未删除）。
- 失败形态：A 报告 committed（测试断言 `aCommitted === false` 不成立）。未观察到双写、revision 分叉或已 ACK 丢失；最终状态仍恰好一次提交。

## 机制分析

旧故障钩子（services/core-host/src/main.ts，修复前）：WAL 写后 fsync 前杀 flock 树，随后 `Atomics.wait(..., 1200)` 固定睡眠，意图让 B 在窗口内接管。两个缺陷叠加：

1. **固定睡眠与接管延迟竞态**：B 的接管需完成 npx/tsx 冷启动、flock 获取、epoch 写+fsync。VM CPU 配额约 1.5 核，全套测试并行时该链路可超过 1200ms。窗口内 epoch 尚未被 B 推进时，A 的 fence #2 校验（epoch 文件 == 我的 epoch）通过。
2. **Atomics.wait 阻塞事件循环**：睡眠期间 Node 事件循环被阻塞，flockChild 的 `exit` 事件无法投递，`flockChild.exitCode` 保持 null；`verifyOwnership` 的 flock 存活检查（exitCode !== null）因此在 fence #2 时刻亦未触发。两项检查同时未检出 → A 完成 fsync 并 ACK committed。

判定：A 的 ACK 发生在**其 epoch 仍为当前 epoch** 时，帧已 fsync，线性化点有效；B 随后恢复该帧，恰好一次不变量未被破坏。失败的是测试的更强断言「watchdog 中途死亡 ⇒ 不 ACK」——该断言要求「权威已被取代」在 fence #2 前成立，而旧钩子只保证「watchdog 已死 + 固定等待」，不保证取代顺序。故为测试同步问题，不是协议竞态。

## 修复（断言不变）

钩子改为轮询接管就绪信号：杀 flock 树后以 25ms 切片轮询 `authority.epoch` 文件，直到 epoch > 我的 epoch（20s 超时）。同步文件读取在事件循环阻塞时仍可工作。轮询退出后 fence #2 必然检出 epoch 已取代 → WAL_EXTERNAL_CHANGE、不 ACK、exit 4。LOCK-T15/T16 共用同一 `killAndWaitTakeover` 钩子。

## 运行统计（修复后）

证据：`docs/evidence/p2-remediation/LOCK-T14-loop.log`（2026-12-03T23:21:55Z 起，2 个 CPU 燃烧进程并行，loadavg 峰值 2.85，VM 配额约 1.5 核）。

- LOCK-T14 单测循环：**10/10 PASS**（每轮 7–10s）。
- lock-supplement 全套（含 T07–T16）：**3/3 轮 PASS**（每轮 10/10，53–62s）。
- 合计 LOCK-T14 执行 13 次，失败 0 次（失败率 0/13，负载条件下）。

## 结论

- 根因：测试钩子固定睡眠 + 事件循环阻塞导致的同步竞态；已修复为接管就绪轮询。
- 协议侧：未发现真实竞态证据（无双写/旧 ACK/revision 分叉/已 ACK 丢失）。fence #3（P2-R1）进一步把 ACK 门移到 apply 后复检，LOCK-T15 覆盖「② 通过后接管」窗口。
- 残余风险：轮询超时（20s）路径下若 B 永不接管，A 的 fence #2 仍可能在 epoch 未取代时通过并 ACK——该 ACK 线性化有效（权威未被取代），不构成安全问题；测试环境中 B 必然启动。
