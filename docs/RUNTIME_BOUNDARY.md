# RUNTIME_BOUNDARY.md — 运行时独立边界（P0 审查修复 2）

定义六大系统的精确边界、导出游戏的最小依赖、导出依赖清单（manifest）设计。依赖图来自仓库真实 package.json（证据：docs/evidence/p0/dependency-evidence.txt）。

## 1. 六大系统边界

| 系统 | 包/进程 | 职责 | 禁止依赖 |
|---|---|---|---|
| Engine Core | `packages/engine-core`（纯 TS 库） | ECS、组件注册表、场景数据模型、序列化/迁移、命令执行器、事件 | DOM、Three、React、Node API、任何外部包（当前依赖数 = 0） |
| Game Runtime | `packages/runtime` | 控制器、相机、交互、NPC 系统组装、任务、存档、游戏 UI、场景切换 | React、Editor 代码、Backend、asset-pipeline |
| Rendering Backend | `packages/renderer` | IRenderBackend 接口 + Three.js WebGL2 实现（WebGPU 预留） | Editor UI、Backend；Three 类型不得泄漏到接口外 |
| Player Shell | `apps/player` | 导出游戏的独立外壳：加载 manifest+场景+资产，启动 Runtime | React、Editor、Backend、开发服务器 |
| Editor | `apps/editor` + `packages/editor-ui` | 编辑 UI、镜像实例、命令提交、预览 | 直接写项目文件、绕过命令队列改场景 |
| Backend Service | `services/backend`（FastAPI）+ Core Host（Node） | 项目/任务/权限/持久化编排；Core Host 持权威场景状态 | 把场景语义写进 Python（语义只在 engine-core） |

辅助包：`packages/physics`（Rapier 封装，依赖 core）、`packages/asset-pipeline`（构建期工具，导出包不含）、`packages/agent-tools`/`packages/providers`/`tools/cli`（开发期工具，导出包不含）。

## 2. 真实依赖图（11 包，源自 package.json 实测）

```mermaid
flowchart TD
  core["@aether/engine-core<br/>deps: none"]
  renderer["@aether/renderer<br/>three@0.187"] --> core
  physics["@aether/physics<br/>rapier3d-compat@0.21"] --> core
  runtime["@aether/runtime"] --> core
  runtime --> renderer
  runtime --> physics
  player["@aether/player"] --> runtime
  pipeline["@aether/asset-pipeline"] --> core
  agenttools["@aether/agent-tools"] --> core
  cli["@aether/cli"] --> agenttools
  editorui["@aether/editor-ui<br/>react@19"] 
  editor["@aether/editor<br/>react/react-dom/zustand"] --> core
  editor --> renderer
  editor --> editorui
  providers["@aether/providers<br/>deps: none"]
```

实测结论（pnpm why + 锁文件，见证据文件）：
- `three` 仅被 `@aether/renderer` 依赖；`react` 仅被 `@aether/editor` 与 `@aether/editor-ui` 依赖。
- `@aether/engine-core` 在锁文件中的 importer 条目为 `{}`——**零直接、零传递依赖**，无 React/Three/DOM。
- `@aether/player` 的传递闭包 = {runtime, engine-core, renderer, physics}，外部包仅 three + rapier3d-compat。

依赖方向由 CI 强制：core 包出现任何外部 import、runtime/player 出现 react/editor/backend 引用、renderer 接口泄漏 Three 类型，均构建失败（M0 落地检查脚本）。

## 3. 导出游戏的最小依赖

导出包只含以下内容，缺一不可、多一即违规：

| 类别 | 内容 |
|---|---|
| 外壳 | Player Shell（Web：静态 HTML/JS；Windows：桌面包装同一 Player；Linux/macOS 同理） |
| 引擎运行时 | @aether/runtime + @aether/engine-core + @aether/renderer + @aether/physics（打包产物） |
| 第三方运行时库 | three、@dimforge/rapier3d-compat（版本锁定于 manifest） |
| 游戏数据 | export-manifest.json、场景文件（规范格式）、处理后资产（GLB/纹理/音频）、字符串表、存档 schema、游戏配置 |
| 明确排除 | React、Editor、editor-ui、FastAPI 后端、Core Host、asset-pipeline、agent-tools、providers、CLI、原始未处理资产、任何密钥 |

验收（M8）：导出包在**干净环境**（新目录、无开发服务器、无后端进程）解包后直接运行并通过自动游玩测试；包内文件清单与 manifest 逐项一致；包内无密钥扫描通过。

## 4. 导出依赖清单设计（export-manifest.json）

术语：**runtimeDependencies** = 导出包运行时必需的包；**developmentDependencies** = 开发期包，导出时必须排除（构建断言清单）。两者不得混称。

```json
{
  "manifestVersion": 1,
  "game": { "name": "...", "version": "1.0.0", "buildId": "..." },
  "runtimeCompatibility": {
    "engineVersion": "0.1.0",
    "sceneFormatVersion": 1,
    "minPlayerVersion": "0.1.0",
    "saveFormatVersion": 1
  },
  "platform": "windows | web | linux | macos | android | ios",
  "entry": "index.html",
  "requiredCapabilities": ["webgl2", "physics.rapier", "audio.webaudio", "input.keyboard", "input.mouse"],
  "runtimeDependencies": [
    { "name": "@aether/runtime", "version": "0.1.0", "integrity": "sha256-..." },
    { "name": "@aether/engine-core", "version": "0.1.0", "integrity": "sha256-..." },
    { "name": "@aether/renderer", "version": "0.1.0", "integrity": "sha256-..." },
    { "name": "@aether/physics", "version": "0.1.0", "integrity": "sha256-..." },
    { "name": "three", "version": "0.187.0", "integrity": "sha256-..." },
    { "name": "@dimforge/rapier3d-compat", "version": "0.21.0", "integrity": "sha256-..." }
  ],
  "developmentDependencies": ["react", "react-dom", "zustand", "@aether/editor", "@aether/editor-ui", "aether-backend", "@aether/asset-pipeline", "@aether/agent-tools", "@aether/providers", "@aether/cli"],
  "scenes": [ { "id": "...", "path": "scenes/main.scene.json", "integrity": "sha256-..." } ],
  "assets": [ { "assetId": "...", "path": "assets/...", "integrity": "sha256-...", "licenseClass": "commercial" } ],
  "assetDependencyGraph": {
    "asset:mat-001": ["asset:tex-001", "asset:tex-002"],
    "asset:scene-main": ["asset:mat-001", "asset:mesh-007"]
  },
  "stringTables": [ "localization/zh.json", "localization/en.json" ],
  "licenseManifest": [
    { "subject": "three", "license": "MIT", "source": "npm" },
    { "subject": "asset:mesh-007", "license": "CC0-1.0", "source": "Poly Haven", "sourceUrl": "..." }
  ],
  "integrityAlgorithm": "sha256",
  "signature": { "algorithm": "ed25519", "publicKeyFingerprint": "...", "value": "..." },
  "build": { "config": "release", "sourceRevision": "...", "builtAt": "...", "toolVersions": {} }
}
```

字段说明与规则：
- **runtimeCompatibility**：Player 启动时校验引擎/场景格式/存档格式版本；不兼容则明确报错不启动。
- **requiredCapabilities**：游戏所需能力集（渲染后端、物理、音频、输入）；Player 在当前设备能力不足时给出具体缺项（如「需要 WebGPU，本设备仅 WebGL2」），不静默降级。
- **assetDependencyGraph**：资产间依赖（材质→纹理、场景→资产）；构建校验闭包完整（任一被引用资产缺失即构建失败）；Player 可据此做按需加载。
- **licenseManifest**：包级与资产级许可全清单（与 M16 许可数据库一致）；正式包只允许 commercial 类资产，清单供复核与随包分发。
- **integrityAlgorithm + integrity**：每文件 SHA-256；Player 加载时校验，失败报错不启动。
- **signature**（可选但推荐）：构建时以构建密钥对 manifest 规范化哈希做 Ed25519 签名；Player 有内置公钥时验签，验签失败拒绝启动；无签名时 manifest 标记 `unsigned` 并在构建报告明示。构建私钥只存后端安全存储。
- **最终构建验证看真实包图，不看文件名**：构建后解析打包器产物图（bundler metafile/模块图），断言：① 包图中每个模块的来源包 ⊆ runtimeDependencies；② developmentDependencies 中任一包的代码出现在包图即构建失败；③ runtimeDependencies 中声明的包确在包图中；④ assetDependencyGraph 闭包与包内资产一致；⑤ 全部 integrity 校验通过。文件名扫描仅作辅助，不作结论依据。
- 同源同环境构建可复现：manifest 记录 sourceRevision 与工具版本（R-X23）。

## 5. 平台优先级（审查修复 4 同步）

导出目标优先级：**Windows → Web → Linux → macOS → Android/iOS**。WebGL2 是开发期与渲染验证基线（编辑器与 Player 的 Web 构建全程可验），平台优先级不删除后续平台支持。Windows 包 = Player Shell 的桌面包装（Tauri 优先评估），构建与真机验证经用户 PC（Host Bridge 构建主机或手动），未实测不宣称支持。详见 ADR-011。
