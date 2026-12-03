# AI_3D_GENERATION.md — AI 生成（M4/M36，P0 定版）

## 1. Provider Adapter 架构

所有 AI 能力经统一适配器接入，核心代码不绑单一服务。适配器接口：

- `capabilities()`：实际支持的能力（text/image/3d/audio/video/embedding…）、格式、限制、费用口径（可获得时）
- `submit(request)` / `poll(taskId)` / `cancel(taskId)`：异步任务，超时与重试策略、限流处理、错误归一化
- `health()`：可用性检查；失败不损坏项目、不销毁已生成资产，保留中间产物
- 用量计量：请求数、token（可获得时）、费用（Provider 暴露才记，不编造）

Provider 切换不静默降级：回退到弱模型时明确告知能力/质量变化。

## 2. 本机可实现与云端依赖（诚实分级）

| 能力 | 本机（无 GPU） | 云端 Provider |
|---|---|---|
| 程序化 3D（地形/建筑/道具的规则生成、体素生成） | ✅ 本地实现 | — |
| 材质/纹理程序化生成（噪声/规则 PBR） | ✅ 本地实现 | AI 纹理可选 |
| Text-to-3D / Image-to-3D 真 AI 生成 | ❌ 无本地大模型 | ✅ 需用户提供 Provider 账号/API Key |
| 2D 图片生成 | ❌ | ✅ 需 Provider |
| 音效/环境音生成 | 程序化合成（基础） | ✅ 需 Provider |
| 文本/代码/世界规划（M5/M7 大脑） | ❌ | ✅ LLM Provider（用户已有 DeepSeek API 路线） |
| 骨骼生成/蒙皮/动画生成 | 规则化自动绑骨（基础） | ✅ 高级需 Provider/工具 |

M4/M36 的真实 AI 生成验收依赖用户提供的 Provider 凭据；无凭据时模块状态为 PARTIALLY VERIFIED（管线与程序化路径验证，云端路径待凭据），不假装生成成功。

## 3. 3D 生成管线（M36）

Prompt/Image → AI Planning → Provider → Geometry → Mesh Validation → Retopology → UV → Material → Texture → Rigging → Animation → Collision → LOD → Validation → Asset Library → Scene。
按资产类型选步骤；不声称所有 Provider 支持全部步骤。本地可承担的后处理：网格验证（破面/非流形/法线/UV/比例）、重拓扑（基础）、UV 展开（基础）、碰撞体生成、LOD、Blender headless 处理（M38 可用时）。

角色要求：A/T-pose、多视图、骨骼、蒙皮、面部动画、重定向。载具要求：独立部件、车轮、悬挂、车门、车辆物理接口。质量验证清单逐项报告，不把图片贴方块冒充 3D 模型。

## 4. 通用资产生成（M4）

3D/2D/材质/纹理/音效/环境音/描述/变体/风格一致性/批量/修复请求。UI 必须显示：Provider、模型、能力、生成状态、费用（可获得时）、格式限制、质量限制、失败原因。

## 5. 成本治理（11.12）

按任务/项目/Provider/日/月可配限额；贵操作前警告；可取消；结果缓存复用；不无意义重复调用云端生成。本地 VM 资源（构建/渲染时长）同样计量。

## 6. 密钥

Provider API Key 只存后端安全存储（本地加密文件，权限 600），永不进前端包、日志、项目打包、Git。用户在设置界面录入；Agent 不接触明文。
