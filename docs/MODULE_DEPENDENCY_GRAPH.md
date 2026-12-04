# MODULE_DEPENDENCY_GRAPH.md — 模块依赖（P0 定版）

## 依赖原则

- M0 是所有模块的地基：统一资源 ID、场景序列化、资产元数据、任务状态、权限接口、快照接口、Agent Tool Gateway、外部工具适配接口、Provider Adapter、项目版本接口——全部在 M0 预留（规格 PART 1 依赖规则）。
- 箭头 A → B 表示 A 依赖 B（B 须先就绪到可用程度）。

## 依赖表

| 模块 | 直接依赖 | 说明 |
|---|---|---|
| M0 Core Foundation | — | 地基：项目/ECS/序列化/SQLite/FastAPI/任务/日志/权限与网关接口 |
| M30 Design System | M0 | 编辑器 UI 骨架与主题 |
| M2 Asset Pipeline | M0 | 资产模型与导入管线 |
| M31 Advanced Engine | M0, M2 | 渲染/动画/物理/NPC/音频/模板；需要资产才能验 |
| M33 Material & Shader | M31(渲染), M2 | 材质编辑在渲染与管线上 |
| M1 Terrain | M31, M33 | 地形渲染与材质混合 |
| M3 World Builder | M1, M2, M31(物理) | 道路/建筑贴合地形与碰撞 |
| M6 Game Runtime | M31, M1/M3(场景), M0 | 控制器/NPC/交互跑在引擎系统上 |
| M9 Editor | M30, M0(Command), M31 | 可视化编辑器 |
| M14 Visual Scripting | M6(运行时逻辑模型), M9 | 节点图编译到运行时组件 |
| M15 Live Preview | M9, M6, M2(热加载) | 运行/编辑状态隔离 |
| M13 AI Visual Debugger | M32(检测), M15, 11.5 视觉管线 | 调试 UI 在 QA 检测之上 |
| M16 Asset Library | M2, M0(DB/许可) | 资产中心与开源接入 |
| M4 AI Asset Generator | Provider Adapter(M0), M2, M16 | 生成产物进管线与资产库 |
| M36 AI 3D Studio | M4, M2, M38(Blender 处理) | 3D 生成全管线 |
| M38 External Tools | M0(权限), M2 | 路径绑定与工具自动化 |
| M5 AI World Builder | M16, M4, M36, M3, M1 | 编排资产+世界构建 |
| M7 One-Prompt Game | M5, M6, M14, M32, M8 | 复合工作流，非独立引擎 |
| M26 Perf Lab | M31, M6 | 性能数据来自渲染与运行时 |
| M32 QA Lab | M6, M3, M31 | 自动玩家/碰撞/导航测试 |
| M8 Export | M0, M2, M6 | 构建管线与依赖检查 |
| M17 Multi-Platform | M8 | 平台适配层 |
| M34 Multiplayer | M6, M0(Command 同步基础) | 状态同步复用命令管线 |
| M35 Localization/A11y | M30, M6(UI) | 字符串表与无障碍 |
| M27 Plugin SDK | M0(插件注册接口) | 插件生命周期与权限 |
| M18 Versioning | M0(快照接口/DB) | 快照/Diff/回滚 |
| M28 Backup/DR | M18 | 备份策略在版本存储之上 |
| M22 Universal FS | M0(文件抽象接口) | 统一文件标识与路径映射 |
| M23 Env Manager | M22 | 工具链检测与环境配置 |
| M10 WSL | M22, M23 | WSL 路径与工具发现 |
| M12 Remote Host | M22, M0(权限) | SSH/Host Agent 传输 |
| M29 Sandbox | M0(权限), M18(快照), M22 | 隔离与 Diff-Apply 流 |
| M11 Agent Integration | M0(Agent Gateway 接口), M29 | 工具网关落地 |
| M20 Browser Automation | M11 | 作为网关工具提供者 |
| M21 Desktop Automation | M11, M29, M12 | 桌面控制经权限与沙箱 |
| M19 AI Workflow | M0(任务), M11, M38 | 任务编排与审批节点 |
| M24 AI Memory | M0(DB), PART 9 文件体系 | 项目知识库 |
| M25 Multi-Agent | M11, M19 | Agent 注册与冲突检测 |
| M37 Documentation | 全部（随实现同步更新） | 最终在 P8 验收，过程持续更新 |

## 关键路径

M0 → M31 → M6 → M32/M8 是「能做出可玩游戏并导出」的关键路径；M16/M4/M36 是 AI 资产生态关键路径；M11/M29 是自动化平台关键路径。M0 的接口预留决定后期是否需要返工——P0 审查重点。

## 已识别的重复/重叠（去重口径）

| 重叠 | 口径 |
|---|---|
| PART 11 两版 | 第二版（Unified）为正典；第一版独有细节（11.9 任务队列字段）并入追溯矩阵 |
| PART 12 两版 | 内容不同：12A=Release Engineering，12B=Real Game Validation，均保留 |
| M7 vs M5/M6/M32 | M7 是编排工作流，不重复建引擎功能 |
| M31 vs M6 | M31=引擎子系统框架；M6=其上组装的游戏运行时玩法系统 |
| M33 vs M2 | M2=管线（导入/验证/登记）；M33=创作（材质/着色器编辑） |
| M24 vs PART 9 vs 11.14 | 同一个项目知识存储；PART 9 文件是开发过程实例，M24 是产品内功能 |
| M11 vs M25 vs 11.11 | 一个 Agent Gateway + 一个任务系统；M25 在其上加多 Agent 注册 |
| M13 vs M32 vs 11.5 | M32=检测与测试引擎；M13=AI 调试体验层（调用 M32+视觉管线） |
| M18 vs M28 | M18=版本/快照/Diff 机制；M28=备份与灾难恢复策略 |
| M22 vs M12 vs M10 | M22=文件抽象；M12=远程传输；M10=WSL 适配 |
| M20 vs M11 | M20 是网关的工具提供者，不是第二套网关 |
| M26 vs 11.27 | M26 是性能实验室实现；11.27 是度量口径 |
| M27 vs 11.18/12.4 | 同一插件系统，M27 为实现模块 |
