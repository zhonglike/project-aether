# TRACEABILITY_MATRIX.md — 需求追溯矩阵（P0 建，随每 M 更新）

每条需求：ID / 来源 / 归口模块 / 实现位置 / 测试 / 状态。状态词同 ACCEPTANCE_CRITERIA.md。P0 阶段全部 NOT STARTED（规格已归口，实现未开始）；进入各 M 时逐条细化子需求并更新。

## M 模块主需求

| ID | 需求 | 模块 | 实现位置（计划） | 验收方式 | 状态 |
|---|---|---|---|---|---|
| R-M0 | 项目创建/打开/保存/关闭、目录结构、场景模型、ECS 基础、统一资源 ID、SQLite、FastAPI、React 编辑器骨架、任务队列、日志、错误处理、配置、插件/Provider/Agent/权限/文件/快照接口预留、序列化、迁移 | M0 | packages/engine-core、services/backend、apps/editor | 创建→保存→关闭→重开一致性测试 | NOT STARTED |
| R-M1 | 高度图/程序化地形、多层材质、雕刻笔刷、平滑/切割/拼接、分块 LOD、流式加载、Biome、植被/岩石分布、河湖适配、地形碰撞、导入导出、预设、AI 生成接口 | M1 | packages/engine-core(terrain)、renderer | 地形生成/编辑/持久化/碰撞测试 | NOT STARTED |
| R-M2 | 16 格式导入导出、索引/元数据/依赖、验证、压缩、LOD、缩略图、预览、版本、重复/缺失检测、热加载、批量导入、原件保留 | M2 | packages/asset-pipeline | 格式矩阵往返测试 | NOT STARTED |
| R-M3 | 道路/河流/湖泊/桥梁/隧道、建筑/植被/岩石放置、地形贴合、城镇/村庄/城市生成、室内外、空间约束、碰撞检查、蓝图、自动布景、空间质量检测 | M3 | packages/engine-core(world) | 空间规则自动检测报告 | NOT STARTED |
| R-M4 | AI 资产生成（3D/2D/材质/纹理/音效/描述/变体/批量/修复）、Provider 适配、能力与费用展示 | M4 | packages/providers、backend | Provider 实测 + 程序化路径 | NOT STARTED |
| R-M5 | 自然语言世界构建：蓝图→地形/道路/建筑/生态规划→资产选择→构建→验证→修复→多轮修改→版本 | M5 | agent-tools + M3/M16 编排 | 示例世界生成端到端 | NOT STARTED |
| R-M6 | 运行时：第一/三人称、移动跳跃冲刺、相机、物理、触发器、骨骼动画、NPC AI、导航寻路、交互、物品、任务、状态、存档、输入映射、游戏 UI/音频、场景切换、启停 | M6 | packages/runtime | 完整 Demo 独立运行 | NOT STARTED |
| R-M7 | 一句话游戏全流程（解析→设计→场景→资产→逻辑→UI→音频→测试→修复→可运行），10 类游戏，可改结果，进度与真实完成情况 | M7（复合） | M19 工作流编排 | 12.13 验收门 | NOT STARTED |
| R-M8 | 构建：打包、依赖检查、Debug/Release、日志、缓存、失败诊断、打包验证、导出报告 | M8 | tools/cli、backend | 构建→启动验证 | NOT STARTED |
| R-M9 | 编辑器：Scene View/Hierarchy/Inspector/Gizmo、变换、复制删除隐藏锁定分组图层、组件属性、Undo/Redo、多选、对齐吸附、Prefab、预设、运行时参数、玩家配置、开发者/玩家模式、JSON 配置、MOD 接口 | M9 | apps/editor、editor-ui | 编辑工作流 E2E | NOT STARTED |
| R-M10 | WSL 检测/路径映射/工具发现/终端/文件桥接/项目运行/环境检测/依赖辅助/任务/进程 | M10 | backend、tools | 用户 PC 实测 | NOT STARTED |
| R-M11 | Agent Gateway：标准化工具调用、任务/状态/上下文、文件/场景/资产操作、引擎控制、调试、结果回传；Local Bridge/CLI/MCP/HTTP-WS；插件能力实测 | M11 | packages/agent-tools、backend | 工具调用端到端 | NOT STARTED |
| R-M12 | SSH/远程文件/远程构建/任务/资产处理、断点续传、哈希、主机识别、设备授权 | M12 | backend、tools | 回环+真机配对 | NOT STARTED |
| R-M13 | AI 可视化调试：错误识别、截图、结构分析、定位、材质/碰撞/穿插/漂浮/地形/路径检测、性能分析、修复建议与可控修复、前后对比 | M13 | editor + M32 | 注入问题检出测试 | NOT STARTED |
| R-M14 | 可视化脚本：节点编辑器、事件/条件/变量/函数/循环/数学/物理/动画/NPC/UI/输入/音频/网络/调试节点、注释分组、保存复用导出版本、自然语言生成节点图 | M14 | editor、runtime | 节点图运行测试 | NOT STARTED |
| R-M15 | 实时预览、资源/材质/脚本/参数热更新、运行状态、暂停单步重启、错误回滚、状态隔离 | M15 | editor、runtime | 热更新隔离测试 | NOT STARTED |
| R-M16 | 资产中心：双主菜单、待核验、12 来源接入、统一搜索、结果展示、3D 预览、下载导入流、AI 资产助手、库组织、许可数据库、构建扫描、离线能力 | M16 | backend、editor、providers | 搜索→预览→导入→构建扫描 | NOT STARTED |
| R-M17 | 平台适配：Windows/Linux/macOS/Web/Android/iOS 架构、构建配置、图形后端、打包、输入/音频、分辨率、压缩、限制检测、日志 | M17 | tools/cli | 逐平台实测 | NOT STARTED |
| R-M18 | 版本：快照、场景/资产/DB 版本、Diff、回滚、对比、自动保存、恢复历史与验证 | M18 | backend | 快照恢复往返 | NOT STARTED |
| R-M19 | AI 工作流：编排、条件循环、依赖、队列、重试、失败处理、审批节点、模板、版本、日志、结果验证 | M19 | backend、agent-tools | 示例流水线 | NOT STARTED |
| R-M20 | 浏览器自动化：连接、标签页、页面信息、元素定位、点击输入、上传下载、截图、人工接管/恢复 | M20 | agent-tools | 本机 Chrome 实测 | NOT STARTED |
| R-M21 | 桌面自动化：窗口识别、鼠标键盘、UI Automation、应用启动/操作、截图、三态控制、敏感审批 | M21 | Host Agent（用户 PC） | 用户 PC 实测 | NOT STARTED |
| R-M22 | 统一文件系统：多源浏览搜索、复制移动删除重命名、传输续传、哈希、权限、路径映射、版本、授权目录 | M22 | backend | 路径与权限测试 | NOT STARTED |
| R-M23 | 环境管理：Python/Node/npm/Git/CMake/Blender/FFmpeg/SDK 检测、版本、安装辅助、环境变量、工具路径、项目环境配置 | M23 | backend、tools | 检测实测 | NOT STARTED |
| R-M24 | 项目 AI 记忆：规范/结构/资产说明/决策/需求/已知错误/已完成模块/限制/进度；三类记忆区分；可查改删；不跨项目混密 | M24 | backend | 记忆往返 | NOT STARTED |
| R-M25 | 多 Agent：注册、能力声明、工具权限、任务分配/状态/回传、身份、日志、冲突检测；默认单 Agent | M25 | backend | 双 Agent 冲突测试 | NOT STARTED |
| R-M26 | 性能实验室：FPS/帧时/CPU/GPU/内存/显存/draw calls/三角数/纹理内存/着色器成本/复杂度/LOD/加载、报告、瓶颈分析、五档质量 | M26 | editor、renderer | 实测报告 | NOT STARTED |
| R-M27 | 插件 SDK：注册/安装/卸载/更新/权限/配置/生命周期/API/事件/UI/调试/兼容检查 | M27 | engine-core、backend | 示例插件往返 | NOT STARTED |
| R-M28 | 备份灾备：自动/手动/定时备份、校验、数据/资产/项目/DB 恢复、远程备份、历史、清理策略 | M28 | backend | 恢复实测 | NOT STARTED |
| R-M29 | 沙箱：三模式、隔离、Diff→验证→审批→Apply、多沙箱、快照恢复、桥接、安全等级标注 | M29 | backend | 越界拦截测试 | NOT STARTED |
| R-M30 | 设计系统：专业编辑器视觉、圆角规范、深浅主题、可停靠面板、多工作区、统一控件、快捷键、命令搜索、布局保存、原创图标（禁 Emoji） | M30 | packages/editor-ui | UI 一致性检查 | NOT STARTED |
| R-M31 | 高级引擎：渲染（Forward/Deferred/Forward+/PBR/HDR/Bloom/SSAO/SSR/TAA/MSAA/阴影/体积/后处理/动态分辨率；光追/DLSS/FSR/XeSS 分级）、动画、物理、NPC AI、音频、游戏 UI、10 类模板 | M31 | renderer、physics、runtime | 分级验收 | NOT STARTED |
| R-M32 | QA 实验室：自动玩家、场景/碰撞/导航/NPC/物理/UI/性能/资产/流程测试、截图、报告、回归、复现 | M32 | tools、runtime | 测试报告 | NOT STARTED |
| R-M33 | 材质着色器：PBR、Shader Graph、节点、通道、实例、预设、预览、编译诊断、导入导出、AI 材质 | M33 | editor、renderer | 材质往返 | NOT STARTED |
| R-M34 | 多人：Client-Server、同步、RPC、网络对象、大厅、匹配接口、身份、服务器权威、延迟/丢包模拟、重连、插值预测、专用服务器 | M34 | runtime、services | 双客户端同步测试 | NOT STARTED |
| R-M35 | 本地化无障碍：多语言、字符串表、字幕、字体缩放、色盲、键位重映射、手柄触屏、屏幕阅读接口、AI 翻译、中英 | M35 | runtime、editor | 游戏内语言切换 | NOT STARTED |
| R-M36 | AI 3D 工作室：Text/Image/Sketch-to-3D、多视图重建、程序化 3D、局部修改、风格转换、补全、重拓扑、UV、材质纹理、骨骼蒙皮、动画、LOD、质量验证 | M36 | providers、asset-pipeline | 生成→验证→入场景 | NOT STARTED |
| R-M37 | 文档：TO_AI 16 件、TO_HUMAN 双语、双教程（真实截图）、API 同步 | M37 | docs/to-ai、docs/to-human | P8 验收 | NOT STARTED |
| R-M38 | 外部工具：注册表、路径绑定、能力分级、Blender/Blockbench 深度集成、管线衔接、远程工具、UI、安全、17 项验收 | M38 | backend、editor | 17 项逐项 | NOT STARTED |

## 横切需求（PART 3/9/10/11/12）

| ID | 需求 | 归口 | 状态 |
|---|---|---|---|
| R-X1 | 四级权限+审批+审计+完全访问模式（PART 3） | M0 接口 → 全模块执行；PERMISSIONS.md | NOT STARTED |
| R-X2 | 快照与恢复贯穿（3.3） | M0 接口 → M18 | NOT STARTED |
| R-X3 | 连续性：持久记忆文件、每 M 落盘、恢复协议、崩溃恢复、Git、交接（PART 9） | 根目录文件集（P0 已建） | IN PROGRESS（P0 建档） |
| R-X4 | 防假完成、垂直切片、回归、债务登记、依赖清单、诚实报告（PART 10） | TESTING.md、TECHNICAL_DEBT.md、AGENTS.md | IN PROGRESS（P0 定规） |
| R-X5 | 项目知识图谱与结构化理解（11.1） | M24 + engine-core 查询 API | NOT STARTED |
| R-X6 | 自主开发闭环 OBSERVE→…→SAVE（11.2） | M19 + M11 + M32 | NOT STARTED |
| R-X7 | 需求追溯系统（11.3） | 本文件 + TASK_LEDGER | IN PROGRESS（P0 建） |
| R-X8 | 空间推理与几何验证（11.4） | M3/M32/M13 | NOT STARTED |
| R-X9 | 视觉检查管线（11.5） | M13/M32 + renderer 截图 | NOT STARTED |
| R-X10 | AI 游戏逻辑开发与受控执行（11.6） | M14/M6 + 脚本沙箱 | NOT STARTED |
| R-X11 | AI 重构维护（11.7） | M24/M32 工具 | NOT STARTED |
| R-X12 | 人类接管与冲突管理（11.8/11.9） | M9/M11 任务锁 | NOT STARTED |
| R-X13 | Provider 独立与能力透明（11.10/11.15） | M0 Adapter → M4 | NOT STARTED |
| R-X14 | 任务队列与调度（11.11） | M0 → M19 | NOT STARTED |
| R-X15 | 成本与资源治理（11.12） | backend 计量 | NOT STARTED |
| R-X16 | 离线降级运行（11.13） | 架构原则（SYSTEM_ARCHITECTURE §4.4） | NOT STARTED |
| R-X17 | 项目知识学习（11.14） | M24 | NOT STARTED |
| R-X18 | 资产溯源与内容安全（11.16） | M2/M16 | NOT STARTED |
| R-X19 | 项目可移植与可复现（11.17） | M0 清单 → M8 | NOT STARTED |
| R-X20 | 插件生态兼容（11.18） | M27 | NOT STARTED |
| R-X21 | 可观测与诊断（11.19） | M0 日志 → M26 | NOT STARTED |
| R-X22 | AI 端到端验收（11.20） | M7/P5 | NOT STARTED |
| R-X23 | 发布渠道/可复现构建/安装更新卸载/迁移/崩溃诊断（11.21–11.25） | M8/M17/M28 | NOT STARTED |
| R-X24 | 度量体系（11.27） | M26 | NOT STARTED |
| R-X25 | 文档同步（11.28） | DOCUMENTATION_PLAN.md | IN PROGRESS（P0 定规） |
| R-X26 | 完整游戏要求与编辑器/运行时分离（12.1/12.2） | 架构 + M6 | NOT STARTED |
| R-X27 | 规范项目格式（12.3） | DATA_MODEL.md（P0 定版） | IN PROGRESS |
| R-X28 | 参考游戏与全玩法测试（12.4/12.5） | M32 + P2/P5 | NOT STARTED |
| R-X29 | 编辑器-导出一致性（12.6） | M8/M32 | NOT STARTED |
| R-X30 | 平台支持矩阵（12.7） | FEASIBILITY_MATRIX.md（P0 建） | IN PROGRESS |
| R-X31 | 输入设备兼容（12.8） | M6/M31 | NOT STARTED |
| R-X32 | 无障碍与本地化验证（12.9） | M35 | NOT STARTED |
| R-X33 | 性能分档（12.10） | PERFORMANCE_TARGETS.md | IN PROGRESS（P0 定法） |
| R-X34 | 模板（12.11） | M31 | NOT STARTED |
| R-X35 | 发布分期（12.12） | MASTER_ROADMAP.md | IN PROGRESS（P0 定） |
| R-X36 | 真实游戏验收门（12.13） | P5 | NOT STARTED |

## 缺失任务（P0 新识别，归入相应 M）

| ID | 任务 | 归口 |
|---|---|---|
| R-N1 | CI/测试基础设施（本地脚本化：lint/typecheck/unit/e2e 一键跑） | M0 |
| R-N2 | 编辑器自身中英双语（规格 M35 主指游戏；编辑器 UI 双语归 M30+M35） | M30/M35 |
| R-N3 | 遥测开关与透明说明（10.9） | M0 设置 |
| R-N4 | 崩溃报告收集与导出（11.25） | M26/M28 |
| R-N5 | Undo 命令管线核心（M9 需要，接口须在 M0 预留） | M0 |
| R-N6 | 参考游戏选题与排期（12.4） | P2 起 |
| R-N7 | 依赖许可清单（10.12） | M0 建、每 M 更新 |
| R-N8 | 图标系统原创 SVG 图标集（M30 禁 Emoji） | M30 |
