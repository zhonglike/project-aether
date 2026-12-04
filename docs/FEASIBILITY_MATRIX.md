# FEASIBILITY_MATRIX.md — 可行性分级（P0 实测结论）

分级：VM-OK（本机可实现并验证）/ CLOUD（需云端 Provider 凭据）/ GPU（需真机 GPU 验收）/ WIN（需用户 Windows PC）/ EXT（需第三方账号/认证）。状态以实测为准，推进中逐项更新。

## 环境实测（2026-12-03，证据 docs/evidence/p0/）

- Node v24.22.1、pnpm 12.25.1、Python 3.12.3、git 2.43.0、ffmpeg 8.1.2、SQLite 3.45.1；npm/PyPI 可达；持久盘 126G 空闲。
- pnpm 装 three@0.187.0 + rapier3d-compat@0.21.0：7.2s。
- Rapier WASM：init+120 步 204ms，小球正确静止 y=1.000。
- Three.js WebGL2 headless 渲染（PBR+阴影）成功；需 `--enable-unsafe-swiftshader --use-angle=swiftshader`（`--use-gl=swiftshader` 出空白帧，已记录）。
- Blender 未安装；FastAPI 未装（M0 用 venv 装）。
- CPU 配额约 1.5 核、内存约 6GB、无 GPU、WebGPU 不可用。

## 模块可行性

| 模块 | 分级 | 说明 |
|---|---|---|
| M0 Core | VM-OK | 全栈本地可验 |
| M30 Design System | VM-OK | React UI；图标需原创设计（SVG 自绘，不用 Emoji） |
| M2 Asset Pipeline | VM-OK（GLB/OBJ/STL/图片/音频）；FBX/BLEND/USD 转换依赖 Blender/转换器 → WIN 或本机装 Blender 后 | 转换器可用性 M38 实测 |
| M31 Engine Systems | VM-OK（WebGL2 子集）；GPU（WebGPU 后端、光追、时域超分真机验收） | DLSS 在 Web 不可用（专有原生），架构预留原生槽位 |
| M33 Material/Shader | VM-OK | Shader Graph 编译到 WebGL2 可验 |
| M1 Terrain | VM-OK | 程序化地形本地可跑；大世界流式性能真机校准 |
| M3 World Builder | VM-OK | 规则+几何校验本地可验 |
| M6 Runtime | VM-OK | 完整 Demo 本地可验 |
| M9 Editor | VM-OK | |
| M14 Visual Scripting | VM-OK；自然语言生成节点图 CLOUD（LLM） | |
| M15 Hot Reload | VM-OK | |
| M13 AI Debugger | VM-OK（几何检测+截图）；视觉理解 CLOUD（视觉模型）或由开发 Agent 读截图 | 产品内视觉模型走 Provider |
| M16 Asset Library | VM-OK + EXT（各资产源 API/条款逐个实测；Sketchfab 需认证） | Poly Haven/ambientCG 公开 API 优先 |
| M4 AI Asset Gen | CLOUD（需 Provider 凭据）；程序化生成 VM-OK | 无凭据时 PARTIALLY VERIFIED |
| M36 AI 3D Studio | CLOUD（真 AI 生成）；后处理（验证/LOD/碰撞/绑骨基础）VM-OK | |
| M38 External Tools | 本机：FFmpeg/Git/Node/Python VM-OK；Blender 待安装实测；其余专业工具 WIN | 经 Host Bridge 在用户 PC 验证 |
| M5 AI World Builder | CLOUD（LLM 规划）+ VM-OK（构建执行） | 用户已有 DeepSeek API 路线 |
| M7 One-Prompt | 同 M5+M4+M6+M32+M8 | 复合验收 |
| M26 Perf Lab | VM-OK（软件渲染口径）；GPU 指标 GPU | |
| M32 QA Lab | VM-OK | 自动玩家本地可跑 |
| M8 Export | VM-OK（Web 导出全流程可验）；Windows 导出为第一优先级、经用户 PC 构建验证 | |
| M17 Multi-Platform | Web VM-OK；Windows WIN（用户 PC 构建或 Tauri 交叉评估）；Linux VM-OK；macOS/iOS 需 Apple 硬件（EXT，无则架构+诚实标注）；Android 需 SDK/真机（EXT/WIN） | 平台支持以实测为准 |
| M34 Multiplayer | VM-OK（localhost 多客户端+专用服务器本地验证）；公网部署 EXT | |
| M35 Localization/A11y | VM-OK；AI 翻译 CLOUD | |
| M27 Plugin SDK | VM-OK | |
| M18/M28 Versioning/Backup | VM-OK | |
| M22 Universal FS | VM-OK（本地）；网络共享/远程部分随 M12 | |
| M23 Env Manager | VM-OK | 不改全局环境变量（需批准） |
| M10 WSL | WIN | 本机是 Linux，无 WSL 可测；接口先行 |
| M12 Remote Host | VM-OK（本机回环 SSH）；真机 WIN（用户 PC 配对后） | 需用户授权配对 |
| M29 Sandbox | VM-OK（L1 进程隔离）；L3 容器评估；Windows 侧 WIN | 安全等级如实标注 |
| M11 Agent Integration | VM-OK（Gateway/CLI/MCP 接口）；Muse 插件本地访问能力待实测 | 不假设插件可达 127.0.0.1 |
| M20 Browser Automation | VM-OK（本机 Chrome）；用户浏览器 WIN/EXT | 需用户授权连接方式 |
| M21 Desktop Automation | WIN | Windows 桌面专属 |
| M19 Workflow | VM-OK | |
| M24 AI Memory | VM-OK | |
| M25 Multi-Agent | VM-OK（注册/冲突架构）；默认单 Agent | |
| M37 Documentation | VM-OK | 截图来自真实运行界面 |

## 需要用户提供的外部条件（到对应阶段时索取，不提前阻塞）

1. AI Provider 凭据（3D 生成/图片/视觉等）— M4/M36/M5 阶段。
2. 用户 PC 配对授权（Host Bridge）— M12/M10/M21/真机渲染验收阶段。
3. Sketchfab 等需认证资产源账号 — M16 阶段（可选，公开源先行）。
4. macOS/iOS 构建环境 — M17 阶段（无则该平台保持「架构设计」状态）。

## 主要风险

| 风险 | 影响 | 对策 |
|---|---|---|
| 1.5 核构建慢 | Vite/TS 构建与测试耗时 | 增量构建、缓存、分包、选择性测试；构建命令全带超时 |
| SwiftShader 帧率低 | 视口交互验证受限 | 功能验证用低分辨率/静态帧断言；流畅度真机验收 |
| Blender 装不上（apt 源问题） | FBX/BLEND 转换与 M38 本机验收受阻 | 试 snap/官方 tarball；备选用户 PC Blender 经 Host Bridge |
| Provider 条款/费用变化 | M4/M36 能力波动 | 适配器隔离、能力如实标注、程序化路径兜底 |
| 规格体量大、周期长 | 中途上下文/会话中断 | PART 9 连续性体系 + 每 M 落盘状态 + P 检查点 |
| Web 平台高级渲染上限 | 光追/DLSS 无法在 Web 兑现 | 架构预留原生后端槽位；能力表诚实分级，不假装 |
