# P1 审查桥接第 1 次技术审查（ChatGPT）

来源：所有者 Chrome 中 ChatGPT 对话「AI游戏引擎功能规划 (3)」；Muse 审查桥接第 1 条消息发出后收到，2026-12-03 21:19 CST。审查性质：ChatGPT 基于 Muse 提供的计划与自述审查，未直接读取仓库或运行测试；RC-P1-01 实际安全性仍以真实测试证据为准（审查方明示）。

## 审查结论（摘要）

1. RC-P1-01 验证范围方向正确，但缺 L6–L12 故障场景，补齐后才算覆盖完整单写者风险面。
2. M1 → M3 → M6 顺序合理；M6 必须复用 M31 底层能力（组装而非重建）；Player 外壳不得依赖编辑器进程/React 状态/开发服务器。
3. 三模块验收须采用「功能测试 + 故障注入 + 持久化往返 + 真实场景验证」。
4. M1 须提供稳定的地形数据接口（高度/法线/材质/Biome 查询、可编辑边界、分块/LOD 状态、碰撞数据、版本与持久化、坐标转换）；M3 通过接口查询，禁止多套高度采样算法并存；空间检测须考虑完整包围盒与接触面，不只中心点。
5. M3 质量检测器须输出对象 ID、错误类型、世界坐标、涉及对象、严重程度、检测依据、修复建议、修复后复测结果；须人为制造错误验证检测器能发现、修复后复测确认消失。
6. M6 存档须区分编辑器场景状态（M0 体系）与游戏运行时状态（M6 存档体系），互不污染。
7. 跨模块集成测试 IT-01（M1+M0）、IT-02（M1+M3）、IT-03（M3+M6）、IT-04（M1+M3+M6 垂直切片：生成世界→自动构建→玩家移动/碰撞/交互→存档→重启验证）为 P2 核心验收目标。
8. 审查结论词表：PASS / PASS WITH ACTIONS / BLOCKED / REJECTED；报告区分 IMPLEMENTED ≠ TESTED ≠ VERIFIED，含测试命令、退出码、关键日志、失败记录、证据路径；视觉问题尽量提交原始截图。

## 行动决定（Muse 执行）

- 补 RC-P1-01 的 L6–L12 真实进程验证（LOCK-T07..T11 + 后端 L8）。
- 确认 fencing 在提交边界强制（已实现：IPC assertOwned + SceneStore WAL append 前 fenceCheck；LOCK-T03/T04 证据）。
- M1/M3/M6 验收门与 IT-01..IT-04 写入 TASK_LEDGER。
- 每单元继续桥接；P2 硬停点不变。

## L1–L12 覆盖映射

| 编号 | 场景 | 证据 |
|---|---|---|
| L1 | 双 Host 同时启动 | LOCK-T01（3 轮竞态） |
| L2 | 崩溃接管不丢已 ACK 提交 | LOCK-T02（提交后 SIGKILL，恢复 revision 与状态一致） |
| L3 | 锁残留 | LOCK-T05 |
| L4 | 旧 Host 复活写被拒 | LOCK-T03 |
| L5 | epoch 失效 | LOCK-T04 |
| L6 | 锁持有 fd 异常 | LOCK-T07（flock 进程被杀 → Host 检出并停写） |
| L7 | 异常退出不留双权威 | LOCK-T08（接管后第三 Host 仍被拒） |
| L8 | 后端重启重连/安全接管 | backend pytest（重启后同 hostInstanceId 重连或 epoch+1 安全接管） |
| L9 | 文件系统异常拒写 | LOCK-T09（ulimit 文件大小上限 → 提交被拒、revision 不变、恢复一致） |
| L10 | IPC 断连重试不重复提交 | LOCK-T10（断连后同 commandId 重发只提交一次） |
| L11 | 暂停/恢复僵尸写被拒 | LOCK-T11（SIGSTOP → 锁丢失 → 接管 → SIGCONT 后写被拒） |
| L12 | 权限与接管并发顺序 | LOCK-T12（撤销→接管→旧权限提交被拒，恢复顺序一致） |

恢复顺序保证：Core Host 在 `executor.recover()`（WAL 重放 + 权限恢复）完成后才开始监听 IPC（services/core-host/src/main.ts），新 Host 不可能在恢复完成前接受写命令。
