# P0_DECISIONS.md — P0 决策清单（需用户确认）

以下决策分三类：A 类需用户拍板（影响产品方向或外部条件）；B 类我已给出推荐方案、用户可否决；C 类纯技术细节（我已定，记录在案，用户可查）。不把所有选择都默认替用户决定——A 类未确认前，相关模块不启动。

## A 类：需用户确认

| # | 决策 | 选项 | 我的推荐 | 影响 |
|---|---|---|---|---|
| A1 | DLSS/光追在 Web 不可用：架构预留原生后端槽位，Web 端以 WebGPU 时域超分（FSR 类）评估替代 | ①接受预留方案 ②要求原生桌面版优先（大改路线） | ① | 选②则 M17 桌面路线提前、周期显著拉长 |
| A2 | 导出目标顺序（联合审查已定版）：**Windows → Web → Linux → macOS → Android/iOS**；WebGL2 保留为开发期渲染验证基线 | 已按审查推荐定版（ADR-011）；用户可推翻 | — | Windows 构建/验证经用户 PC；优先级不删除后续平台 |
| A3 | AI 生成 Provider：M4/M36 真生成需云端凭据（3D 生成服务如 Meshy/Tripo 类、图片服务等） | ①到 M4 时你提供账号/Key ②只做程序化生成、AI 生成降级 | ①（到时再给，不提前） | 选②则 M36 核心卖点缺失 |
| A4 | 世界规划 LLM：M5/M7 用哪家 | ①DeepSeek（你已有 API 路线）②其他 | ① | 影响 Provider 适配器首批实现 |
| A5 | 你的 PC 参与方式：Host Bridge 配对（我经授权连你的 PC 做真机验证/Windows 构建） | ①配对授权（到 M12 时）②不配对，Windows 项只出接口与说明、你手动验证 | ① | 选②则 WIN 类验收全部转为你手动，周期拉长 |
| A6 | Blender 路径：本机尝试安装（snap/tarball）vs 用你 PC 的 Blender | ①本机先试，失败再走 PC ②直接走 PC | ① | 影响 M2 转换格式与 M38 验收地点 |
| A7 | 资产源接入顺序：Poly Haven/ambientCG（公开 API）先行，Sketchfab（需认证）后置 | ①同意 ②Sketchfab 优先（需你账号） | ① | M16 首批适配器 |
| A8 | 发布分期：Foundation（P2–P3 可用产品）→ AI-Native（P4–P5）→ Advanced（P6–P8） | ①同意分期 ②要求某高级能力提前 | ① | 决定何时有可玩成品 |

## B 类：推荐方案（可否决）

| # | 决策 | 推荐 | 否决后果 |
|---|---|---|---|
| B1 | 编辑器 UI 风格：专业深色编辑器风（M30 规格）+ Grok 式黑白简约克制（你的审美偏好）融合 | 采用 | 改走其他视觉方向需 M30 重做 |
| B2 | 脚本语言：TypeScript 为游戏脚本主语言（与引擎同栈） | 采用 | 换语言需运行时重构 |
| B3 | 多人同步模型：服务器权威+命令流同步（M34） | 采用 | P2P 模型需另行设计 |
| B4 | 地形 LOD：M1 实测后在 clipmap/分块 LOD 间定 | 实测决定 | — |
| B5 | E2E 框架：Playwright（M0 评估后定） | 评估决定 | — |
| B6 | 桌面打包：Tauri 优先评估（体积小），不行用 Electron | M17 评估 | — |

## C 类：已定技术细节（记录在案）

- 包管理 pnpm workspaces；TS 严格模式（含 noUncheckedIndexedAccess）；后端 FastAPI+SQLite；物理 Rapier 固定步长 60Hz；场景格式版本化 JSON；资产规范格式 glTF/GLB；ID 用 UUIDv4+SHA-256；文件标识 aether://；沙箱 L1 起步；导出优先级 Windows→Web→Linux→macOS→Android/iOS（ADR-011，联合审查定版）。依据见 ARCHITECTURE_DECISIONS.md（ADR-001…011）。

## 确认方式

用户逐项回复 A 类（可全选推荐），或在联合审查中与 ChatGPT 讨论后给出结论。A 类未确认的模块在 TASK_LEDGER 标 BLOCKED 并注明等待项，不阻塞无依赖模块的推进（但 P0 整体批准前 M0 不启动）。
