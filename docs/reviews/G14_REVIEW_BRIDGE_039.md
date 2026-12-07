# Bridge #39 — G14 Agent Integration (MCP) 验收裁决存档

- 日期：2026-12-07 20:34 CST
- 窗口：AI游戏引擎功能规划 (8) https://chatgpt.com/c/6b166d20-9ca8-83ec-8090-3d07750a2f35
- 裁决：**PASS WITH ACTIONS**，批准合并推送，允许启动 G5
- 整体成熟度：**PARTIALLY VERIFIED**（批准申请登记，不得标记整体 VERIFIED）
- 分支：g14-agent-integration，基线 df80871，tip d2d5729；合并提交 f6db542
- GPT 说明：裁决依据提交的报告与证据摘要，未直接运行仓库测试或独立检查文件。

## A–G 验收

| 项目 | 裁决 |
|---|---|
| A. MCP 协议与工具映射 | PASS |
| B. 权限与审计 | PASS WITH ACTIONS（TD-043-03 多进程审计竞争待治理） |
| C. M0 与数据一致性 | PASS WITH ACTIONS（TD-043-02 历史 WAL 损坏需 M28 重建） |
| D. 工具能力 | PASS（特别认可资产图书馆登记修复与 waivers 显式拒绝） |
| E. Harness 接入 | PARTIAL（DSH VERIFIED；Codex/Claude Code NOT VERIFIED 登录墙） |
| F. 外部 Agent 独立考试 | PASS（DSH 91/100，AI-01…18 零硬失败） |
| G. 故障注入与回归 | PASS WITH ACTIONS（TD-026 继续 OPEN） |

## AI-01…18

18 项全部 PASS，未触发硬失败。特别说明：AI-02 通过不代表同身份多进程审计竞争已解决；AI-09 通过不代表任意多进程部署已验证；AI-15 不允许无约束 Shell/任意脚本/任意文件访问；AI-17 不得将 M27 子进程隔离宣传为完整外部 Agent 沙箱。

## 成熟度登记

- MCP 协议 VERIFIED；工具映射 VERIFIED；M0 权威写入路径 VERIFIED；已验证部署范围内双层权限和撤权 VERIFIED；每 Agent 审计 PARTIAL；已验证恢复路径 VERIFIED；DSH VERIFIED；Codex NOT VERIFIED；Claude Code NOT VERIFIED；DSH 独立考试 VERIFIED；商用资产许可处理 PARTIAL；同 OS 用户 Shell 隔离 NOT VERIFIED（等待 M29）。
- 整体：PARTIALLY VERIFIED。

## TD-043（保持 OPEN，新增 07，收紧 03 关闭条件）

- TD-043-01 Codex/Claude 登录：OPEN。关闭条件：两种 Harness 分别完成真实只读调用、授权写入、撤权测试。
- TD-043-02 历史 WAL 损坏恢复：OPEN。关闭条件：M28 备份恢复流程验证，重建后哈希及审计完整；保留原始损坏 WAL 与首次失败证据；重建前验证备份完整性；重建后验证场景哈希、审计链和权限墓碑；恢复失败时不得静默继续写入。
- TD-043-03 同身份多进程审计竞争：OPEN。**关闭条件收紧：实现单实例强制锁/租约，或事务化串行审计追加；仅文档约定不算解决。**
- TD-043-04 同 OS 用户 Shell 访问：OPEN。等待 M29，明确本地同用户威胁边界。
- TD-043-05 CardsSeat 来源：OPEN。明确由服务端 Actor/会话映射决定座位，不能由调用者伪造。
- TD-043-06 商用许可：OPEN。未验证许可资产继续隔离，商用导出必须具备有效许可证据。
- TD-043-07 考试授权时间线：**新增 OPEN**。固化考试期间权限快照、审计序号、授权变更时间，证明考试操作未使用事后新增通配授权。

TD-026 继续 OPEN，不得宣称全量测试全绿。

## 合并与下一模块

批准合并 g14-agent-integration。合并后：更新 V230_PLAN 与实际主线 SHA；登记 G14 PASS WITH ACTIONS 与 PARTIALLY VERIFIED；TD-043-01…07 全部保留；TD-026 继续 OPEN；G5 设置为 NEXT_ACTION；允许启动 G5；不得并行启动其他重型模块；G5 不得依赖 G14 尚未验证的 Codex/Claude Code 能力；不得把 G14 的 PARTIALLY VERIFIED 宣传为完整 Agent 生态支持。

GPT 结语：这次真正值得保留的成果不是「AI 能调用工具」这句话，而是外部 Agent 的写入终于有了身份、权限、持久化和审计链。接下来要防止的，是这些安全边界在功能扩张时被一点点拆掉。
