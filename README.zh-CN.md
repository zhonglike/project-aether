# Project Aether 2.0

[English](README.md) | **简体中文**

**AI 原生 3D 游戏开发平台——让 AI 能做出完整游戏，也让每一步都可验证。**

Project Aether 2.0 是从零为 AI 驱动开发设计的游戏引擎与工具链：自研 ECS 引擎与事务式命令管线、完整编辑器、可视化脚本、AI 资产生成、许可治理资产管理、AI 世界构建与可玩运行时，全部在本地浏览器运行，游戏导出在路线图上。

**▶ [在线预览](https://zhonglike.tech/aether/)** — 可玩演示 + 编辑器界面预览。

![AI 世界构建——一句话需求生成的演示世界](docs/images/world-building.svg)

*AI 世界构建：村庄+河流+桥+道路网+森林的演示世界由一句话自然语言需求生成，带几何质量检查与可视化脚本玩法。*

![Aether Studio 编辑器](docs/images/editor.svg)

*Aether Studio 编辑器：带 Gizmo 的视口、层级树、模式驱动的检查器。*

![可视化脚本](docs/images/script-graph.svg)

*可视化脚本：开门与任务逻辑节点图，编译为确定性执行计划。*

![可玩运行时](docs/images/gameplay.svg)

*可玩运行时：演示世界中的任务 HUD——收集水晶、与村民对话、打开大门。*

## 为什么做 Aether

多数引擎假设由人点击编辑器。Aether 假设由 AI Agent 构建——因此每次编辑都是可序列化、可撤销的**命令（Command）**；每个 AI 输出在通过校验前都视为**不可信输入**；每项资产都带**机器可查的许可数据**；每个「完成」宣称都有可复现的测试支撑。结果是：AI 可以生成世界、脚本或模型，而系统能证明它做了什么、能回滚、能把未授权内容挡在商用构建之外。

## 功能

- **自研 ECS 引擎核心** — `engine-core` 零 DOM/Three.js 依赖；版本化规范场景 JSON，未知字段保留，迁移链完整。
- **事务式命令管线** — 所有编辑都是命令；WAL + fsync 后才应用/确认，哈希链提交，崩溃恢复，带 fencing epoch 的单写者权威。
- **完整编辑器** — 选择与 Gizmo（预览/提交分离）、层级树、模式驱动检查器、带覆写的 Prefab、带恶意输入防护的 JSON/MOD 配置导入。
- **可视化脚本** — 55 节点图 → 确定性编译器 → 带预算执行器；三层事件幂等（持久化键永不淘汰）；节点级诊断与可复现轨迹哈希。
- **实时预览** — 游戏运行时在隔离 Worker 中运行；热重载走 准备 → 静默 → 原子切换，带提交记录恢复；泄漏计数与五场景崩溃矩阵。
- **AI 视觉调试器** — 确定性几何检测器（悬空/穿地/道路与桥梁连通/越界），反例集零误报，授权后单事务批量修复带 Undo。
- **许可治理资产库** — 许可是一等数据：四层判定（资产/模型权重/模型代码/生成结果）、商用与不可商用双菜单、License Unverified 隔离区、带 LICENSES 清单的导出门控。
- **AI 资产生成** — Provider 任务模型（队列/取消/超时/重试/恢复）、入库许可继承、Agent 中介通道（连接的 AI Agent 经哈希校验文件通道履约生成任务）。
- **专业 3D** — 几何质量套件（流形/法线/UV/自交检测带缺陷夹具）、参数化生成器、PBR、LOD、Rapier 验证碰撞体、GLB 往返。
- **外部工具集成** — CLI / HTTP / 文件投递 / MCP 四通道隔离，脚本哈希登记强制，治理链导入；外部工具永远不能直接写权威场景。
- **插件** — 本地 JavaScript 插件在子进程沙箱中运行，位于默认拒绝的权限门之后：逐权限显式授予（带风险等级）、撤销与在途编辑线性化且跨重启持久、哈希链审计日志。插件只能经命令管线编辑场景、经许可/质量门导入资产、以能力徽章注册脚本节点、贡献声明式编辑器面板；事务化安装/升级/回滚与依赖解析；附两个示例插件。仅本地——无市场、无自动更新。
- **AI 世界构建** — World Blueprint 规划与执行分离，确定性单事务世界生成，地形感知装配，几何质量闭环，以及完整可玩演示世界（村庄+河流+桥+道路网+森林+山地），玩法由可视化脚本驱动。
- **地形与世界构建器** — 分块高度场地形带 LOD，道路/河流/桥梁/建筑，带结构化修复建议的世界审计。
- **游戏运行时** — 固定步长模拟、角色控制器、NPC 导航、任务/交互、存档/读档；独立 Player 外壳。
- **性能实验室** — 可复现基准套件带负载污染控制：每次运行分类 VALID/CONTAMINATED/INVALID，正式结论需 ≥3 次独立进程 VALID 运行，污染样本永不混入通过声明。
- **QA 实验室** — 六类只读检测器（碰撞、导航、资产、流程、运行时、界面）带可复现报告绑定与授权单事务修复；环境指纹、证据四类标注、append-only 失败记录、污染感知性能预算、跨包集成矩阵与真实进程故障注入套件。
- **创作辅助** — `aether doctor` 健康检查；资产引用报告与删除守卫；重复资产查找（许可冲突标记）；Blueprint 预设画廊（海岛/峡谷/港口/平原）与种子变体（先预览再提交）；脚本图节点搜索；层级树过滤；基于 WAL 记录的只读 Undo 历史时间线；单一事实源快捷键速查；Player PNG 截图导出。

## 架构

```
apps/editor        React + TypeScript + Vite 编辑器（localhost）
apps/player        独立运行时外壳（导出目标）
packages/
  engine-core      ECS、场景模型、序列化、命令、诊断、许可模型
  renderer         渲染抽象 + Three.js WebGL2 后端
  physics          Rapier 物理封装（固定 60 Hz）
  runtime          游戏运行时（控制器/NPC/任务/存档）
  terrain          分块地形几何、LOD、散布
  scripting        可视化脚本图 → 编译器 → 执行器
  preview          Worker 隔离实时预览与热重载
  asset-pipeline   导入/校验/登记
  asset-library    许可治理资产库与来源适配器
  providers        AI 生成 Provider 框架与任务队列
  modeling         3D 质量套件、生成器、GLB IO、LOD/碰撞体
  external-tools   外部工具注册表与通道隔离
  plugin-sdk       插件清单、权限目录、类型化 API
  plugin-host      沙箱插件运行时与能力门
  world-builder    World Blueprint、规划、生成执行器
  core-host        权威宿主进程（单写者、WAL、IPC）
  editor-ui        设计系统组件
  agent-tools      Agent 工具定义（Gateway / CLI / MCP）
services/backend   Python FastAPI + SQLite
tests/             跨包集成与 E2E 测试
docs/              规格、模块报告、审查存档、证据
```

设计不变量：后端 Core Host 持有唯一权威场景状态（编辑器是只读镜像）；命令管线是唯一场景写路径；AI 输出校验前不可信；未知许可永不默认商用。

## 快速开始

要求：Node.js 24+、pnpm 12+、Python 3.12+。

```bash
pnpm install

# 后端（Core Host + API）
AETHER_DEV=1 AETHER_DATA_DIR=./data services/backend/.venv/bin/uvicorn app.main:app \
  --app-dir services/backend --host 127.0.0.1 --port 8000

# 编辑器
pnpm --filter @aether/editor dev   # http://127.0.0.1:5173
```

运行测试：

```bash
pnpm test                                  # 全部包
pnpm --filter @aether/engine-core test     # 单个包
cd services/backend && .venv/bin/python -m pytest tests/ -q
npx tsx tests/e2e-m5-world.mts             # 端到端（需 CHROME 环境变量指向无头 Chrome）
```

## 用 AI Agent 做游戏

用 Aether 做完整游戏的 Agent 请从 [AI 游戏创作指南](docs/AI_GAME_AUTHORING_GUIDE.md) 开始：场景构建、玩法逻辑、诊断与修复、经验证的导出，附可运行示例与由真实注册表生成的能力清单。

## 在 Ubuntu 服务器上部署

Aether 可在 Ubuntu 上运行（在 Ubuntu 24.04 上开发与验证）：Python 后端 + Node Core Host 作为服务，编辑器与 Player 为静态站点。部署包（安装脚本、systemd 服务、nginx 示例、更新脚本）在 `deploy/ubuntu/`；见 [docs/DEPLOY_UBUNTU.md](docs/DEPLOY_UBUNTU.md)。

```bash
git clone https://github.com/zhonglike/project-aether.git
cd project-aether
sudo bash deploy/ubuntu/install.sh
```

**启动更新检查：** 每次启动引擎都会检查 GitHub 是否有新版本，有新版时明确提示（编辑器内有可关闭的提醒）。是否更新由你决定——检查永不阻塞启动，也永不自动更新。

Aether 是本地优先、单写者设计：服务默认只绑本机回环。如需公网访问，请放在带 TLS 与认证的反向代理之后；目前还没有多用户账号系统。

## 在 Windows 上部署

脚本式 Windows 部署包（PowerShell 安装脚本、启停/状态脚本、计划任务服务模式、带回滚点的更新脚本）在 `deploy/windows/`；见 [docs/DEPLOY_WINDOWS.md](docs/DEPLOY_WINDOWS.md)。每次启动同样运行更新检查。

```powershell
git clone https://github.com/zhonglike/project-aether.git
cd project-aether
powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1
```

如实说明：这是脚本包，不是 NSIS/MSI 安装器。首次真机部署已以降级模式跑通引擎；报告的问题（依赖钉版、fsync、IPC 传输、关场景进程清理、锁助手）已修复并在 Linux 回归验证，指南内含 Windows 复核清单请在你的机器上逐项确认。Windows 文件锁并发行为在锁测试套件真机通过前保持 fail-closed。修复报告见 `docs/WINDOWS_REMEDIATION_REPORT.md`。

## 平台支持

平台状态遵循一条严格规则：只有安装、启动、进程间通信、文件系统行为、持久化与崩溃恢复、生命周期、编辑器、运行时、资产、构建与安全全部在真实硬件或真实浏览器上有证据验证过，才称为支持。编译成功不等于支持。逐域证据表见 [docs/PLATFORM_MATRIX.md](docs/PLATFORM_MATRIX.md)。

- **Linux（Ubuntu 24.04，x86_64）— 支持。** 开发与验证平台：单写者锁、预写日志崩溃恢复、本地进程通信、编辑器、实时预览与导出路径均有自动化证据，并于 2026-12-05 全域复核通过（见 `docs/evidence/m17-linux/`）。边界：验证环境图形走软件渲染，真实 GPU 渲染性能尚未验证；支持指功能行为，不含帧率宣称。其他发行版与 CPU 架构未单独验证。
- **Web（浏览器）— 实验性。** 2026-12-05 已在真实浏览器会话中端到端验证生产编辑器与导出游戏：哈希校验的撤销/重做、实时预览游玩、导出游戏在无后端运行的纯静态服务器上完成任务（见 `docs/evidence/m17-web/`）。保持实验性的原因：该证据使用无头 Chromium 加软件渲染，不是真实 GPU 硬件，且仅单一浏览器引擎；Firefox 与 Safari 未测。
- **Windows 10/11（x64）— 实验性。** 首次真机部署以降级模式跑通；报告的问题已修复并在 Linux 回归验证，复核清单与文件锁测试套件已备好待在真实 Windows 机器上重跑。在该证据出现前，Windows 文件锁并发按设计保持 fail-closed。
- **macOS — 不支持。** 尚未验证；基于 POSIX 的代码路径需在真实 macOS 硬件上测试后才能宣称。
- **Android / iOS — 不支持。** 尚无移动运行时目标。

## 项目状态

Aether 按阶段带硬审查检查点开发；每个子系统都带测试证据与明确的验证状态。当前状态：

- **核心平台已完成**：引擎核心与命令管线、地形/世界/运行时、编辑器与可视化脚本与实时预览与视觉调试器，以及完整资产生态（资产库、AI 生成、3D 建模、外部工具、AI 世界构建）。
- **当前进展**：性能实验室、十项创作辅助功能、QA 实验室（六类检测器、故障注入套件、边界加固）与构建导出（可复现事务构建、许可/质量双门、ForgeAX/天工导出适配器五道等价门验证）已完成；联机（局域网权威合作）、本地化与无障碍（zh-CN/en/de、翻译审核队列、键盘导航、对比度审计主题）与插件 SDK（权限门后的沙箱本地插件）已实现并测试，待独立审查。多平台验证：Linux 支持、Web 与 Windows 实验性，见上文平台支持。
- 诚实边界：真实 AI Provider 端到端路径需要用户自己的 Provider 凭据（接口与离线管线已验证；无凭据时真实调用为 PARTIALLY VERIFIED）。GPU 性能与 Windows 原生验证需要真实硬件，作为开放项跟踪、不宣称已完成。

开发文档、模块报告与审查存档在 `docs/`。模块定版见 `docs/MODULE_MAPPING.md`，当前状态见 `PROJECT_STATE.md`。

## 许可证

Project Aether 2.0 采用 **Apache License, Version 2.0**。全文见 [LICENSE](LICENSE)。

- 你可以在 Apache-2.0 条款下使用、修改与再分发 Aether，包括商用（保留许可证与署名声明；标注改动文件）。
- **用 Aether 做的游戏归你自己。** 引擎许可证不索取你的游戏内容、资产或代码。（导入游戏的资产保留其自身许可证——Aether 资产库会跟踪并把未授权内容挡在商用导出之外。）
- 第三方依赖（Three.js、Rapier、React、FastAPI 等）保留其自身许可证；见 [NOTICE](NOTICE)。
- `samples/` 下的样本资产是开发夹具。生成条款未能核实的 AI 生成样本在资产库中标为 License Unverified，**未获商用许可**。

## 参与贡献

欢迎提交 Issue 与 Pull Request。请保持本项目的证据纪律：共享子系统改动需要回归测试，状态宣称必须与实际验证一致。本仓库的开发规则见 `AGENTS.md`。

---

*Project Aether 2.0 — 让 AI 能做出完整游戏，也让每一步都可验证、可回滚。*
