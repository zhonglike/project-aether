# RECOVERY_GUIDE.md — 恢复与续作指南

## 恢复协议（新会话/重启/中断后，写代码前必做）

1. 读 AGENTS.md（铁律与工作流）
2. 读 PROJECT_STATE.md（当前位置）
3. 读 TASK_LEDGER.md（模块状态）
4. 读 NEXT_ACTIONS.md（精确下一步）
5. 读 DEVELOPMENT_LOG.md 最新条目
6. 读 ARCHITECTURE_DECISIONS.md 相关 ADR
7. 读 KNOWN_ISSUES.md 未决项
8. 读 TEST_RESULTS.md 最新证据
9. 查 git status 与工作区实际代码
10. 核对文档进度与实际代码是否一致；不一致时调查对齐，不自动信任何一方
11. 识别未完成/未提交/部分应用的变更
12. 定下确切的下一个安全动作，从最后验证状态继续

## 中断处理

- 判断哪些变更已成功应用、哪些是半成品、数据是否损坏；必要时从已验证快照恢复。
- 任务状态区分 NOT_STARTED/IN_PROGRESS/BLOCKED/IMPLEMENTED/TESTING/VERIFIED/FAILED/DEFERRED；只有 VERIFIED 算完成。
- 重启后不盲目重跑破坏性命令；先查状态再决定。
- 写入尽量原子化（临时文件+安全替换）；里程碑打 Git 提交；DB 迁移前备份。

## 环境恢复

- VM 被替换后：项目在 ~/workspace/project-aether（持久盘）；pnpm 若丢失用 `npm i -g pnpm` 重装并验证 `pnpm --version`；后端 venv 在 services/backend/.venv，重建命令见该目录 README（M0 时建立）；node_modules 用 `pnpm install` 恢复（带超时）。
- 服务端口与启动命令以 NEXT_ACTIONS.md / 各服务 README 为准，不凭记忆。

## 交接

需要停/换会话时更新 HANDOFF.md（身份/已验证进度/当前工作/技术上下文/已知问题/精确下一步/限制），新 Agent 只靠项目文件即可续作。
