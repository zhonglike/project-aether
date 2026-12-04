# API_REFERENCE.md — 接口契约（P0 定版，M0 落地时细化到端点级）

本文档定义三套接口的契约骨架；M0 实现时逐端点补全请求/响应 schema，并与代码同步维护（11.28）。

## 1. Backend REST API（FastAPI，localhost）

基础：`http://127.0.0.1:<port>/api/v1`。JSON；错误统一格式 `{error:{code,message,details}}`；长操作返回 taskId 并经 WebSocket 推送进度。

| 域 | 端点（骨架） | 说明 |
|---|---|---|
| 项目 | POST/GET /projects；GET/PATCH/DELETE /projects/{id}；POST /projects/{id}/open·close·save | 项目 CRUD 与生命周期 |
| 场景 | GET/PUT /projects/{id}/scenes/{sceneId}；POST .../commands | 场景读写；编辑走 Command 管线（可撤销） |
| 资产 | POST /assets/import；GET /assets；GET /assets/{id}；POST /assets/{id}/reprocess | 导入管线与资产查询 |
| 许可 | GET/PUT /assets/{id}/license；POST /projects/{id}/license-scan | 许可记录与构建前扫描 |
| 任务 | GET /tasks；POST /tasks/{id}/cancel·retry；WS /ws/tasks | 任务队列与进度 |
| 快照 | POST/GET /projects/{id}/snapshots；POST /snapshots/{id}/restore·diff | 版本与恢复 |
| 权限 | GET /permissions/pending；POST /permissions/{id}/approve·deny；GET /audit | 审批与审计 |
| Provider | GET /providers；PUT /providers/{id}/config；POST /providers/{id}/health | AI/资产源适配器管理（密钥只写不读） |
| 工具 | GET/POST /tools；POST /tools/{id}/verify·launch | 外部工具绑定（M38） |
| 构建 | POST /projects/{id}/build；GET /builds/{id} | 构建与导出（M8/M17） |
| 系统 | GET /health；GET /system/info | 健康与环境信息 |

## 2. Agent Gateway（M11）

工具调用协议：请求 `{tool, params, taskId?}` → 权限检查 → 执行 → `{ok, result|error, evidence?}`。同一份工具定义（packages/agent-tools）供三种传输共用：

- HTTP/WebSocket（本地服务）
- MCP-compatible 接口（供外部 Agent 以 MCP 方式接入）
- CLI（`aether tool <name> --params ...`）

首批工具（随模块增长）：`scene.get_state`、`scene.apply_command`、`scene.screenshot`、`asset.search`、`asset.import`、`asset.generate`、`world.build`、`runtime.run`、`runtime.stop`、`test.run`、`build.export`、`project.snapshot`、`project.restore`、`debug.inspect`。每工具声明：参数 schema、权限等级、超时、是否可取消、证据产出（截图/日志/报告）。

不依赖未验证的 Muse 私有协议；Muse Chrome 插件本地访问能力在 M11 阶段实测后决定是否接入 Native Messaging。

## 3. 引擎 API（engine-core，供编辑器/运行时/脚本）

- ECS：`createEntity()`、`addComponent(e, type, data)`、`query(with, without)`、`registerComponent(schema)`
- 场景：`loadScene(json)`、`serializeScene()`、`applyCommand(cmd)`、`undo()`/`redo()`
- 系统：`registerSystem(name, phase, fn)`、固定步长 `step(dt)`
- 资产：`resolveAsset(id)`、`loadAsset(id)`（运行时）
- 事件：`on(event, fn)`、`emit(event, payload)`

脚本 API 是引擎 API 的受控子集（白名单），版本化并随 M37 文档同步。

## 4. 版本与兼容

API 带版本前缀；破坏性变更升版本并提供迁移说明。插件/扩展声明所需引擎版本与 API 兼容范围，不兼容在加载前检出（12.4）。
