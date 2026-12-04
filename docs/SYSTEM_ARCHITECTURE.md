# SYSTEM_ARCHITECTURE.md — Project Aether 2.0 系统架构（P0 定版，待 P0 批准）

## 1. 总体形态

Aether 是 localhost 运行的本地系统：浏览器里的编辑器（React）+ 本地后端服务（FastAPI）+ 引擎核心（TypeScript 包）+ 独立游戏运行时。AI 通过 Agent Gateway 以工具调用方式操作同一套引擎 API，人类通过编辑器操作同一套数据模型——人与 AI 共用一个工程体系。

```
┌──────────────────────────── 用户机器 ────────────────────────────┐
│  浏览器                                                          │
│  ┌────────────────────┐   ┌──────────────────────────────────┐  │
│  │ Editor (React)     │   │ Player (独立运行时外壳)            │  │
│  │ apps/editor        │   │ apps/player                      │  │
│  └─────────┬──────────┘   └──────────────┬───────────────────┘  │
│            │ HTTP/WS                       │ 静态资源/本地文件    │
│  ┌─────────▼───────────────────────────────▼──────────────────┐  │
│  │ Backend (FastAPI, services/backend)                         │  │
│  │  项目/资产/许可/任务/快照/权限/审计/Provider 网关/Agent 网关  │  │
│  │  SQLite 元数据 + 项目目录文件                               │  │
│  └─────────▲──────────────────────────────────────────────────┘  │
│            │ Agent Gateway（工具调用，权限检查+审计）              │
│  ┌─────────┴──────────┐   ┌──────────────────────────────────┐  │
│  │ AI Agent (Muse 等) │   │ aether CLI (tools/cli)           │  │
│  └────────────────────┘   └──────────────────────────────────┘  │
│  外部：Blender/Blockbench（M38）· AI Provider（M4/M36）· 资产源（M16）│
│        远程主机/WSL（M12/M10，经 Host Bridge）                     │
└──────────────────────────────────────────────────────────────────┘
```

## 2. 分层与包边界

| 包 | 职责 | 依赖规则 |
|---|---|---|
| `packages/engine-core` | ECS、场景数据模型、序列化/迁移、数学、事件、组件注册表、场景操作命令（Command，支撑 Undo 与 AI 操作同源） | 零 DOM、零 Three、零 React 依赖；纯 TS，可在 Node 测试 |
| `packages/renderer` | 渲染抽象 `IRenderBackend` + Three.js WebGL2 实现；场景投影（ECS→渲染对象）、材质、光照、阴影、后处理 | 依赖 engine-core 的数据模型；Three 类型不泄漏到 engine-core |
| `packages/physics` | Rapier 封装：世界、刚体、碰撞体、角色控制器、射线检测、固定步长 | 依赖 engine-core 组件定义 |
| `packages/runtime` | 游戏运行时：玩家控制器、相机、NPC、交互、物品/任务、存档、场景切换、游戏 UI 运行时 | 依赖 engine-core + renderer + physics；不依赖编辑器 |
| `packages/asset-pipeline` | 导入/验证/优化/登记、格式转换、缩略图、依赖与重复检测 | 依赖 engine-core 资产模型；转换器可调用外部工具（M38 接口） |
| `packages/editor-ui` | M30 设计系统：主题、面板、控件、图标 | 纯 UI，不含引擎逻辑 |
| `packages/agent-tools` | 工具定义（JSON Schema 参数）：场景/资产/构建/测试/调试工具 | 被 Agent Gateway、CLI、MCP 接口共用同一份定义 |
| `packages/providers` | AI Provider 适配器（文本/视觉/图像/3D/音频）+ 资产源适配器（Poly Haven 等） | 统一接口：能力声明、超时、重试、费用、健康检查 |
| `apps/editor` | 编辑器应用：视口、层级、检查器、资产库、脚本编辑器、调试面板 | 只通过 engine-core API 与后端 API 操作数据 |
| `apps/player` | 独立运行时外壳：加载项目导出包并运行 | 只依赖 runtime + 导出数据格式 |
| `services/backend` | FastAPI：项目 CRUD、资产与许可库、任务队列、快照、权限/审批、审计、Provider 网关、Agent 网关、文件服务 | SQLite 存元数据；文件存项目目录；密钥只存后端安全存储 |
| `tools/cli` | aether CLI：new/build/export/test/asset/agent 工具的命令行入口 | 调后端 API 或本地包，与 Agent 工具同源 |

## 3. 核心数据流

- **编辑流**：Editor → engine-core Command（可撤销）→ ECS 状态变更 → renderer 投影刷新 → 后端保存（场景 JSON + DB 索引）。
- **AI 操作流**：Agent → Agent Gateway（权限检查→审计）→ 同一套 Command/工具 → 结果回传（结构化状态 + 截图 + 验证报告）。AI 与人类走同一条命令管线，Undo/快照/冲突检测统一生效。
- **运行流**：Runtime 加载场景 → ECS + 物理固定步长模拟 → 输入→逻辑→渲染；编辑预览与独立运行共用 runtime，编辑状态与运行状态隔离（运行用场景副本）。
- **资产流**：来源（本地/AI 生成/开源库/外部工具）→ 导入管线（验证→优化→登记→许可记录）→ 资产库 → 场景引用（稳定 ID+哈希）→ 构建时依赖收集与许可扫描。
- **构建流**：项目 → 依赖检查（含许可扫描）→ 资产打包 → 运行时 + 数据组装 → 平台包 → 启动验证（M8/M17）。

## 4. 关键架构决策（详见 ARCHITECTURE_DECISIONS.md）

1. **引擎自有数据模型**：场景/ECS/序列化自研，Three.js 仅作渲染后端（规格 0.1.5/0.1.6）。
2. **命令管线统一人机操作**：所有场景修改都是可序列化 Command，支撑 Undo/Redo、AI 操作审计、快照 Diff、多人同步（M34 复用）。
3. **规范场景格式**：版本化 JSON（见 DATA_MODEL.md），前端状态不是权威表示。
4. **本地优先、离线可用**：编辑器核心功能不依赖任何外部 AI API；AI 不可用时降级为纯手动引擎（11.13）。
5. **Provider 全部适配器化**：AI 服务、资产源、外部工具都经适配器 + 能力声明接入，核心不绑单一服务。
6. **权限贯穿**：四级权限（低自动/中策略/高审批/管理员 broker），Agent 工具调用逐个过权限检查并写审计。
7. **单机单 Agent 起步**：任务系统支持并发与锁的架构，但默认单 Agent 串行（环境约束 + 规格 11.9）。
8. **导出优先级 Windows → Web → Linux → macOS → Android/iOS**（ADR-011）：Windows 为第一导出目标（Player 桌面包装，构建与真机验证经用户 PC）；WebGL2 是开发期与渲染验证基线，Web 导出全程可验；各平台逐个真实构建验证后才宣称支持（12.7）；优先级不删除后续平台。

## 5. 环境约束与对策

| 约束 | 对策 |
|---|---|
| CPU 1.5 核 / 内存 6GB | 增量构建、懒加载、分块加载、InstancedMesh、Frustum Culling、LOD、缓存、限并发、可恢复任务队列 |
| 无 GPU / SwiftShader | WebGL2 基线渲染在本机验证；WebGPU/光追等高级后端只做接口预留，真机（用户 PC）验收 |
| 无本地大模型 | AI 生成走云端 Provider 适配器；程序化生成（地形/材质/几何）本地可跑 |
| VM 会被替换 | 全部项目数据在持久盘；状态文件 + Git 双恢复层（PART 9） |
| Windows 专属能力（WSL/桌面自动化/UAC） | 架构与接口先行，验证经用户 PC + Host Bridge（M12） |

## 6. 安全架构摘要

详见 PERMISSIONS.md / SANDBOX.md / HOST_BRIDGE.md。要点：权限四级 + 审批窗口（来源/设备/命令/影响范围，超时拒绝、可撤销、紧急停止、审计日志）；沙箱三模式（Real/Isolated/Hybrid），成果进入真实项目必须 Diff→Validation→Approval→Apply；路径访问限授权目录并防穿越；导入文件先验证、不可信脚本不自动执行；密钥只进后端安全存储，永不进前端包/日志/Git。
