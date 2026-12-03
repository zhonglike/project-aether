# NEXT_ACTIONS.md — 下一步动作（精确）

更新：2026-12-03（P0 报告已出）

## 立即（等用户 P0 审查）

1. 用户审查 docs/P0_REPORT.md（可转交 ChatGPT 联合审查，PART 8.6）。
2. 用户批准 P0（或给出修改意见）→ 记录批准到 P_CHECKPOINTS.md → 开始 M0。

## P0 批准后 M0 的精确起步顺序

1. pnpm workspace 初始化：根 package.json、pnpm-workspace.yaml、tsconfig 基座、.gitignore。
2. packages/engine-core：组件注册表、ECS（实体/组件/查询/系统）、场景序列化+迁移、Command 管线（apply/undo/redo）、事件总线；Vitest 单元测试（序列化往返、未知字段保留、命令撤销）。
3. services/backend：Python venv + FastAPI + SQLite；projects/scenes/assets/tasks/snapshots/permissions/audit 表与迁移；项目 CRUD API；任务队列骨架；权限检查中间件；pytest。
4. apps/editor：Vite+React 骨架，能连后端、建项目、开场景、显示实体列表（M30 完整 UI 在 Phase 1）。
5. 接口预留落地：Provider Adapter 接口、Agent Gateway 工具注册表、快照接口、文件抽象接口、插件注册接口（类型+空实现+测试）。
6. 验收：创建项目→保存→关闭→重开数据一致（自动化测试）；更新状态文件；进 M30。

## 悬而未决（不阻塞 M0）

- Blender 本机安装方式（M38 前实测 snap/tarball）。
- E2E 框架选型（M0/M9 评估）。
- AI Provider 凭据（M4 前向用户索取）。
- 用户 PC Host Bridge 配对（M12 前）。
