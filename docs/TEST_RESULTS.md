
## 2026-12-05 — AI 创作指南 + 考试游戏

| 命令 | 结果 | 证据 |
|---|---|---|
| `tools/verify-agent-guide.mts --run-examples` | OK：12 文件、46 命令、64 节点、74 路由路径；示例 01–05 全过 | docs/evidence/agent-guide/README.md |
| `tools/generate-capability-manifest.mts --check` | manifest 与注册表一致（schema 校验过） | docs/ai-authoring/capability-manifest.json |
| 考试 Stage A/B/C/D 脚本 | 15 + 10 + 60 + 27 + 18 项断言全过 | docs/evidence/agent-guide/ |
| `pnpm --filter @aether/engine-core run test` | 230 passed / 15 files（含 GUIDE-FIX-02/03） | — |
| `pnpm --filter @aether/runtime run test` | 53 passed / 4 files（含 GUIDE-FIX-01） | — |
| `pnpm --filter @aether/scripting run test` | 50 passed / 6 files | — |
| `pnpm --filter @aether/world-builder run test` | 35 passed / 4 files | — |
| `pnpm --filter @aether/build-export run test` | 13 passed / 1 file | — |
| `pnpm --filter @aether/qa-lab run test` | 23 passed / 2 files | — |
| `pnpm run typecheck`（全仓） | exit 0 | — |
| 备注：从仓库根直接跑 vitest 会因 cwd 相对路径与 5s 默认超时产生假失败，须用包脚本 | 已复核为调用方式问题，非代码回归 | — |
