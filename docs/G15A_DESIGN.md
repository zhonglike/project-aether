# G15-A 设计 — 原生内核基础（Rust 原生执行后端）

状态：**设计基线（桥接 #47 PASS WITH ACTIONS 已裁定，2026-12-08）**。本文件是技术设计与实施计划，不是实现证据；文中所有「将/计划/拟」均未实现，不得据此宣称任何能力 VERIFIED。#47 准入：A1 工具链与 workspace 批准开工；A2–A5 逐级送审、逐级准入。Q-01…Q-10 裁定见 §16；风险 R-01…R-14 全 OPEN（§14）。裁决存档 `docs/reviews/G15A_DESIGN_BRIDGE_047.md`。

基线：`ee2e5aa`（G10 已合并，桥接 #46 PASS WITH ACTIONS）。
裁决依据：`docs/reviews/G15_BRIDGE_042.md`（G15-A 范围/技术路线/三切片/
分层金标/IPC 与脚本安全/HF-11…24/A1→A5 顺序）、
`docs/reviews/G10_REVIEW_BRIDGE_046.md`（设计先行批准与设计包必备材料
清单）、`docs/V230_PLAN.md` G15-A 条目、提案
`~/workspace/goals/project-aether-2-0-ai/files/g15-native-runtime-proposal.md`
（所有者 2026-12-08「不止步于 H5 内核，做到更高」）。

附属规格（与本文件同送 #47）：

| 文件 | 内容 |
|---|---|
| `docs/g15a/M0_WAL_PROTOCOL.md` | 跨运行时命令/事务/WAL 协议细则（信封、幂等、租约 fencing、失败语义） |
| `docs/g15a/PREVIEW_IPC.md` | Core Host ↔ Native Preview IPC 细则（传输、会话、消息、审计） |
| `docs/g15a/GOLDEN_TESTS.md` | 分层金标规范（数据生成、比对、容差预登记、测试 ID） |
| `docs/g15a/HF11_24_TEST_MAP.md` | HF-11…24 逐项防护机制与自动化测试映射 |
| `docs/g15a/PLATFORM_MATRIX.md` | 平台验证矩阵与性能阈值预登记模板 |

## 0. 环境事实（实测，非假设）

- 本 VM：Ubuntu 24.04.5 x86_64、约 1.5 核、约 6GB 内存、**无 GPU、
  WebGPU 不可用**（AGENTS.md 环境事实）。wgpu 在本机只能走软件适配器
  （lavapipe/SwiftShader 类），其帧数据**永不**作为 GPU 证据（HF-16）。
- **Rust 工具链尚未建立**：2026-12-08 本阶段实测 `cargo`/`rustc`
  均为 `command not found`。本设计给出可复现的工具链建立方案
  （§14 R-01），但在 A1 实际建立并跑通前，工具链状态登记为
  NOT_STARTED，不得假装已验证。
- 现有 TS 侧事实（已读代码核对，引用逐字）：
  - 场景格式：`SceneData`（`packages/engine-core/src/scene.ts`），
    `CURRENT_FORMAT_VERSION = 2`；字段 `formatVersion / sceneId / name /
    settings / entities / terrain`，`EntityData` 含
    `id / name / parentId / tags / visible? / locked? / layer? /
    components`；场景/实体/组件三级未知键均以 `[unknownKey: string]:
    unknown` 保留往返（ADR-002）。
  - M0 信封：`CommandEnvelope { commandId, transactionId?, actor,
    baseRevision, type, params, declaredReadSet?, declaredWriteSet?,
    preconditions? }`，`TransactionEnvelope { transactionId, actor,
    baseRevision, commands[] }`，结果 `SubmitResult` 为
    `committed { revision, commandId, rebased? }` 或
    `rejected { code, message, commandId, details? }`
    （`packages/engine-core/src/executor.ts`）。
  - 命令定义：`CommandDef { type, capability, determinism:
    'DETERMINISTIC' | 'RESULT_RECORDED', canonicalize?, footprint,
    validate, apply, revalidate?, assetRefs? }`
    （`packages/engine-core/src/commands.ts`）。能力清单现为 117 条命令
    / 34 组件 / 64 节点 / 122 路由（`docs/ai-authoring/
    capability-manifest.json`，G10 合并时点）。
  - WAL：长度前缀 CRC32 帧 + SHA-256 哈希链；`WalFrame { logSeq,
    prevHash, recordHash, epoch?, ts?, record }`，`GENESIS_HASH` 为
    64 个 `0`；`computeRecordHash` 对带 epoch 帧以
    `sha256Hex(prevHash:logSeq:e<epoch>:canonicalStringify(record))`
    绑定写者 epoch；`stateHash(scene) = sha256Hex(canonicalStringify
    (scene))`（`packages/engine-core/src/wal.ts`、`serialize.ts`、
    `hash.ts` 纯 TS SHA-256/CRC32，Node 与浏览器同实现）。
  - 权威锁：Linux 以 flock 看门狗子进程持锁、锁内递增
    `authority.epoch` 并 fsync、每次写前复验 fence；Windows 现走
    `oxcl-fallback` 降级路径，LockFileEx 助手未完成（TD-010 OPEN）
    （`services/core-host/src/lock.ts`）。Core Host IPC 现状：Linux
    Unix socket、win32 为 127.0.0.1 TCP 临时端口 + 每宿主随机令牌
    （`services/core-host/src/transport.ts`）——这是**既有** Core Host
    传输事实；G15-A 的 Native Preview IPC 是新增通道，按 #42 要求
    使用 ACL Named Pipe / UDS，不得默认公网 TCP（见
    `docs/g15a/PREVIEW_IPC.md`，与既有传输的衔接列为未决问题 Q-03）。
  - 物理：TS 侧 `@dimforge/rapier3d-compat ^0.21.0`
    （`packages/physics/package.json`）；`PhysicsWorld.
    takePhysicsSnapshot()` / `restorePhysicsSnapshot()` 为
    validate-then-swap（先反序列化并逐一验证
    `entityBodies`/`terrainCollider`/`groundBody` 句柄可解析，全过
    才替换活世界）；`RaycastVehicle.rebind()` 在恢复后重建控制器
    （`packages/physics/src/world.ts`、`vehicle.ts`）。
  - G5 会话快照：`RacingSession.snapshot()` 携带
    `world / vehicles / physStep / mirrorStep / inputsLogLength /
    rejectionsLength / eventsLength / paused / settled / trackId /
    physicsSnapshot / physicsMeta / inside / strandedSteps / cmdSeq /
    pendingControls`；恢复两模式 `world-snapshot`（世界字节恢复 +
    车身状态逐分量 `===` 校验，失配具名拒绝）与 `legacy-rebuild`
    （无连续性保证）（`packages/runtime/src/racing-session.ts`）。
    TD-044(4) 已于桥接 #41 以「同一 Rapier 构建与平台下权威结果
    保持型恢复」口径关闭。
  - VN 运行时：`VnRuntime`（`packages/visual-novel/src/runtime.ts`）
    确定性事件机；存档 `formatVersion: 1`，恢复校验
    `SAVE_FORMAT / SAVE_STORY_MISMATCH / SAVE_INTEGRITY /
    SAVE_SCENE / SAVE_LINE` 具名拒绝；存档含
    `flags / backlog / readLines / unlockedCgs / visitedEndings /
    callStack / choicesPending / moviePending / savedAt`。
  - M18/M28：`@aether/versioning` 四域版本注册、快照 +
    `scene.restoreVersion`（scene.admin 门）、`BackupStore`
    内容寻址备份、恢复预检 + 恢复点 + 日志化 swap + 权限墓碑
    （撤销授权不复活）+ 部分失败显式报告
    （`packages/versioning/src/backup.ts`）。

## 1. 总体架构与定位

### 1.1 定位：执行后端，不是第二引擎内核

G15-A 在 Aether 现有权威状态与持久化治理之下增加**真正的原生执行
后端**（#42 定位原文）。原生 Player 负责：原生窗口、原生 GPU 渲染、
原生物理步进、原生输入、原生音频时钟、固定步主循环、原生 UI/HUD
呈现。它**不**拥有：场景权威状态的定义权、命令语义的定义权、
WAL/哈希链/权限的定义权、存档格式的定义权——这些继续由 TS
Engine Core 与 Core Host 定义，Rust 侧以镜像 + 协议客户端身份消费。

明确禁止的形态（出现即设计违约，实现期触发 HF-11/HF-13）：

1. Rust 侧自建一套场景权威存储并绕过 M0 直接落盘。
2. Rust 侧与 TS Core Host 同时持有同一场景的写权限（双主）。
3. 把 TS 代码逐字翻译成 Rust 并宣称「对等」而无金标证据。
4. 以 WebView/H5 壳冒充原生内核（所有者已否决该方向为目标，
   仅可作过渡交付手段）。

### 1.2 关系图

```text
┌──────────────────────── 创作与治理面（既有，不变） ────────────────────────┐
│  Editor (React/TS) ──HTTP──> Backend (FastAPI) ──IPC──> Core Host (TS)     │
│  MCP Server (G14) ─────────> Backend 项目服务 ──IPC──> Core Host          │
│  Core Host = M0 CommandExecutor 唯一宿主：命令校验/足迹/权限/WAL/哈希链    │
│  持久化：场景 JSON (formatVersion 2) + WAL 分段 + checkpoint + M18/M28    │
└──────────────────────────────┬────────────────────────────────────────────┘
                               │ 权威命令协议（§4 / M0_WAL_PROTOCOL.md）
                               │ 单写者租约 + fencing epoch
┌──────────────────────────────┴────────────────────────────────────────────┐
│  执行面（二选一持有租约，永不同时写）                                        │
│  ├─ TS Runtime（既有：Three.js/WebGL + Rapier JS/WASM + 会话层）            │
│  └─ Native Player（G15-A 新增：Rust + winit + wgpu + Rapier Rust）          │
│       ├─ ECS 镜像（只读投影 + 本地模拟态，非权威）                          │
│       ├─ 固定步模拟（物理/输入边沿/动画采样）                               │
│       ├─ 渲染与 HUD（呈现层）                                              │
│       └─ 意图提交：模拟结果 → 权威命令 → 租约持有者裁决 → ACK 后生效        │
└────────────────────────────────────────────────────────────────────────────┘
        ▲ Native Preview IPC（§5，仅预览会话，永不直写权威）
        └─ Editor ──预览会话──> Native Player（只读镜像 + 经 M0 的修改请求）
```

两种运行形态（设计须同时支持，验收口径不同）：

- **形态 N1（原生独立运行，导出 Player）**：Native Player 独占启动，
  经租约取得该项目/场景的权威写资格后，自身充当 M0 语义的执行者
  （Rust 侧实现同一套命令语义与 WAL 协议，见 §4.6「Rust 权威接管」
  的准入条件）。此形态是 G15-A 三切片的验收形态。
- **形态 N2（原生预览，编辑器驱动）**：Core Host 持有租约，Native
  Player 只做镜像模拟与呈现；一切修改请求经 Preview IPC 转交
  Core Host 走 M0，Player 本地模拟结果永不直接成为权威。

N1 与 N2 共用同一 Rust 代码基，差异仅在租约持有者与命令提交通道。
**任一时刻同一 (projectId, sceneId, sessionId) 只有一个租约持有者**
（HF-13）。TS Runtime 在 G15-A 期间保持为可用执行路径；原生后端
失败时回退 TS 路径（§12.4），不得为迁就新后端削弱已有功能（#42）。

### 1.3 单写者权威模型

- 权威写入者集合 = { TS Core Host, Rust Native Host（N1 形态） }，
  以租约互斥：租约 = (projectId, sceneId, sessionId, holderId,
  fencingEpoch, expiresAt)。fencingEpoch 单调递增且写入 WAL 帧
  （沿用既有 epoch 绑定哈希公式，见 §4.4）。
- 非持有者只能：读镜像、做本地模拟、提交**意图**（命令信封）给
  持有者裁决。意图被拒时本地模拟态必须回滚到 ACK 权威态
  （§6.4 模拟-权威对账）。
- 租约获取失败 = 具名拒绝（沿用 `AUTHORITY_LOCK_HELD` 语义），
  不得排队静默等待超过调用方超时（铁律 1：所有等待带超时）。

## 2. Rust Workspace 与 Crate 划分

仓库位置（拟）：`native/` 目录（与 pnpm monorepo 并列，Cargo
workspace 根 `native/Cargo.toml`）。选择独立目录而非塞进
`packages/` 的理由：Cargo 与 pnpm 构建图互不干扰；`native/` 可被
`.gitignore` 精确管理构建产物；CI/真机脚本路径稳定。此为设计
决定，列入未决问题 Q-01 请 #47 确认（备选：`packages/native-*`）。

### 2.1 Crate 清单（拟，A1 落地时以实际 `cargo metadata` 为准登记）

| Crate | 职责 | 依赖方向 | 可独立测试 |
|---|---|---|---|
| `aether-core-types` | 场景/命令/信封的 Rust 类型镜像 + canonical 序列化 + SHA-256/CRC32（与 TS `hash.ts`/`serialize.ts` 逐字等价实现） | 无内部依赖 | 是（纯函数，金标向量） |
| `aether-scene` | `SceneData` 加载/深校验/迁移（formatVersion 0→1→2 纯函数链镜像）、未知字段保留、组件注册表镜像 | core-types | 是 |
| `aether-ecs` | Aether 自有 ECS 镜像（实体句柄簿记、组件存储、层级、变更追踪） | core-types, scene | 是 |
| `aether-authority` | M0 命令语义执行器（Rust 侧）：足迹/校验/应用/重基、幂等账本、权限 epoch、WAL 读写与哈希链校验、租约 fencing | core-types, scene, ecs | 是（协议契约测试主场） |
| `aether-assets` | 资产包加载（glTF/KTX2/OGG/WAV/字体子集）、句柄簿记、引用计数、卸载与悬空防护 | core-types | 是 |
| `aether-physics` | Rapier Rust 封装：固定步世界、车辆控制器、世界快照/恢复、句柄映射校验 | core-types, ecs | 是 |
| `aether-render` | wgpu 渲染：PBR、GPU 骨骼蒙皮、2D 批渲染、文本/HUD、后处理基础 | core-types, ecs, assets | 部分（无 GPU 时仅逻辑层测试，见 §14 R-02） |
| `aether-audio` | 原生音频后端封装、音频时钟（与逻辑时钟分离） | core-types | 是（时钟逻辑） |
| `aether-input` | winit 输入归一化、输入边沿状态、输入日志录制/回放 | core-types | 是 |
| `aether-vn` | VN 运行时 Rust 镜像（事件机、存档校验、双结局路径） | core-types, scene | 是（金标主场） |
| `aether-racing` | G5 竞速权威逻辑 Rust 镜像（检查点/圈速/结算/会话快照） | core-types, physics | 是（金标主场） |
| `aether-script` | WASM Component 宿主 + Rhai 条件宿主（预算强制） | core-types, authority（仅命令提交接口） | 是（沙箱逃逸测试） |
| `aether-ipc` | Preview IPC 服务端/客户端、会话与防重放、审计 | core-types, authority | 是 |
| `aether-player` | 二进制：窗口/主循环/切片装配/N1-N2 形态切换/崩溃报告 | 全部 | E2E |
| `aether-golden` | 金标数据生成与比对工具（dev-only，不进发行包） | core-types, scene, authority, vn, racing | 是 |

依赖方向规则：下层 crate 不得依赖上层；`aether-authority` 不得
依赖 render/audio/player；`aether-script` 只能经 authority 的
命令提交接口影响世界，不得持有场景可变引用。违反依赖方向 =
A1 架构断言测试失败（仿既有 M27/M34 架构断言做法）。

### 2.2 语言与第三方边界

- Rust 为唯一主实现语言（#42）。C++ 仅经显式第三方库边界接入
  （例如未来某编解码库只有 C++ 实现时以 FFI crate 隔离），
  **禁止建立并行 C++ Engine Core**；任何 C++ 边界须在引入时
  登记：库名/版本/许可证/FFI 面/安全评审（走既有 M16/M38 治理）。
- 第三方 ECS（如 bevy_ecs、hecs）**不得**成为权威状态源；
  `aether-ecs` 为 Aether 自有实现。允许在渲染层内部使用第三方
  数据结构，但其状态不得回写权威镜像。
- wgpu 为首选渲染抽象（#42）；winit 窗口输入；Rapier Rust 物理；
  音频后端候选 cpal 系（A3 前以最小尖峰验证，见 Q-05）；
  文本渲染候选 cosmic-text 类（#42 提案提及，A3 定版）。
  以上候选在 A1/A3 尖峰验证前均为「拟」，不得写成已选定事实。

### 2.3 工具链与可复现构建（设计，A1 执行）

- 工具链锁定：`native/rust-toolchain.toml` 固定 channel 与
  components（rustfmt/clippy），`Cargo.lock` 入库；构建脚本
  记录 `rustc --version`、目标三元组、依赖树哈希到构建清单。
- VM 建立路径（R-01 缓解）：rustup 最小安装 → `cargo fetch`
  离线缓存入工作区 → 无网络复构建验证。VM 替换会丢工具链
  （同 pnpm 前例），恢复脚本 `native/tools/bootstrap.sh`
  须幂等且带超时。
- Windows 构建：所有者 PC 或 Windows 构建机执行同一锁定工具链；
  构建清单（工具链版本/三元组/产物哈希）随真机证据归档。
  「能编译」不等于可交付（#42）；平台状态按 §11 矩阵登记。

## 3. TS Engine Core 与 Rust Native Backend 职责边界

### 3.1 职责划分表

| 域 | TS 侧（定义权） | Rust 侧（执行/镜像） |
|---|---|---|
| 场景格式 | `SceneData` formatVersion 2、迁移链、深校验规则 | 逐字镜像加载/校验/迁移；未知字段保留；新格式拒绝具名（`MIGRATION_FAILED` 等价） |
| 命令语义 | 117 条 `CommandDef`（type/capability/determinism/footprint/validate/apply） | G15-A 范围内子集的等价实现（§3.3）；未移植命令具名拒绝 `UNKNOWN_COMMAND`，不得静默忽略 |
| 权限 | capability 模型（`scene.edit`/`scene.admin` 等）、permissionEpoch 线性化 | 同一 capability 判定与 epoch 复查；grant/revoke 经同一 `PermissionRecord` 语义 |
| WAL/哈希链 | 帧格式、`computeRecordHash`、恢复分类（INCOMPLETE_TAIL 等） | 逐字等价读写与校验（§4.4） |
| ECS | TS 运行时实体/组件访问（runtime 会话层） | 自有镜像：句柄簿记 + 组件存储 + 变更追踪；镜像永不自称权威 |
| 物理 | Rapier JS/WASM 封装语义（固定步、快照、rebind） | Rapier Rust 同语义封装（§7）；版本对齐登记（R-04） |
| 玩法核心 | G1/G2/G4/G8/G10 等 TS 核心（G15-A 不移植） | 仅竞速（G5 切片所需）与 VN 两核心镜像；其余归 G16 |
| 渲染 | Three.js/WebGL2 后端 | wgpu 后端；呈现层，不回写权威 |
| 存档 | SaveData 切片语义、M18 快照、M28 备份 | 同格式读写（§6.3）；Rapier 字节仅作快照内嵌件 |
| 脚本 | M14 图/M27 插件既有边界 | WASM/Rhai 受限宿主（§8），经命令提交 |

### 3.2 ECS 镜像设计

- 实体标识：权威侧以 `EntityData.id`（字符串 UUID）为唯一身份；
  Rust 镜像分配本地 `EntityHandle(u32)` 仅作索引，句柄表维护
  id ↔ handle 双向映射。句柄永不进权威数据（存档/WAL/金标均用 id）。
- 组件存储：按组件类型分列存储镜像数据；镜像数据来源只有两条：
  (a) 场景加载/权威快照同步；(b) 本地模拟产生的**派生量**
  （变换插值、动画采样、物理位姿）——派生量单独存放、明确标注
  非权威，永不经命令回写时冒充权威值。
- 变更追踪：镜像维护 per-entity 脏标记与 revision 水位
  （最后同步的权威 revision）；渲染/物理消费镜像时记录水位，
  对账失败（水位倒退、id 缺失）具名报错并触发重同步，
  不得静默继续（HF-22 防护，§6.4）。
- 层级：`parentId` 链镜像；删除/重挂时镜像先做悬空扫描，
  发现子引用指向已删 id 时拒绝应用该镜像批次并上报，
  而不是产生悬空引用（§6.2）。

### 3.3 命令语义等价性定义

两运行时对同一命令信封的执行结果等价，当且仅当：

1. **接受/拒绝一致**：同为 committed 或同为 rejected，且 rejected
   的 `code` 逐字相等（沿用既有 ERR 代码表与各模块具名代码）。
2. **权威结果一致**：committed 后 `resultingStateHash` 逐字相等
   （canonical 序列化 + SHA-256 两侧同算法同字节序）。
3. **足迹一致**：footprint 读/写集等价（重基/冲突判定结果一致：
   同一 baseRevision 下的 rebase 成功/失败与 `rebased` 标记一致）。
4. **幂等一致**：同 commandId 同指纹重试返回同一终局结果；
   同 commandId 异指纹返回 `IDEMPOTENCY_KEY_REUSE`。
5. **权限一致**：capability 缺失/已撤销的拒绝点与 epoch 记录一致。

G15-A 移植命令子集（拟，A2 定版清单并送 #47 复核，见 Q-02）：
场景基础编辑（entity/component/scene 设置类）、竞速 `racing.*`
7 条、VN 相关场景设置命令、以及三切片所需的会话步命令
（`racing.sessionStep` 类步批语义）。未移植命令在 Rust 权威
模式下返回 `UNKNOWN_COMMAND` 并审计——这是诚实边界，
不得以「忽略未知命令」冒充兼容。

`determinism` 字段语义沿用：`DETERMINISTIC` 命令两侧必须逐字
等价；`RESULT_RECORDED` 命令以 WAL 记录结果为准，Rust 侧重放
时不得重算出不同结果（重算不一致 = HF-12）。

## 4. M0/WAL 跨运行时命令与事务协议（摘要）

细则见 `docs/g15a/M0_WAL_PROTOCOL.md`。要点：

- **信封**：Rust 侧直接采用既有 `CommandEnvelope` /
  `TransactionEnvelope` / `SubmitResult` 字段集（逐字），序列化
  为 canonical JSON（与 `canonicalStringify` 同规则：键排序、
  数组保序、undefined 不入帧——G14 已修复的 undefined 泄漏
  教训在 Rust 侧以「可选字段缺省即不序列化」同等执行）。
- **幂等**：commandId/transactionId 为幂等键；指纹 =
  既有 `commandFingerprint`/`transactionFingerprint` 的 Rust
  等价实现（同输入同指纹由金标向量锁定）。终局账本随 checkpoint
  持久化（`CheckpointExecutorState.idempotency` 等价结构）。
- **事务**：`TransactionEnvelope` 原子提交：全部命令校验通过
  才产生单个 `TransactionRecord` 帧；任一失败整批拒绝零变化。
- **ACK 语义**：committed 仅在 WAL 帧 fsync 成功后返回
  （ADR-012 提交原子性）；WAL 已落盘但 ACK 前崩溃 → 恢复后
  同 commandId 重试返回 committed（既有
  `AUTHORITY_RECOVERY_REQUIRED` 收敛语义照搬）。
- **哈希链**：帧格式、`GENESIS_HASH`、`computeRecordHash`
  公式、损坏分类四类（INCOMPLETE_TAIL / CORRUPTED_RECORD /
  CHAIN_OR_SEQUENCE_BREAK / STALE_EPOCH_TAIL）与截断规则
  逐字沿用；Rust 侧恢复逻辑须通过与 TS 侧同一组损坏注入
  向量（金标 L0，见 GOLDEN_TESTS.md）。
- **租约与 fencing**：租约持有者递增 authority epoch 并 fsync
  后方可写；每帧绑定 epoch；写前 fence 复验（epoch 文件 ==
  我的 epoch 且持有证明有效）；被取代写者的帧即使链上自洽
  也不得成为历史（既有 excision 语义）。Linux 沿用 flock
  语义；Windows 须以 LockFileEx 助手语义对齐（TD-010 的
  Rust 侧对应物，见 R-03/Q-04）。
- **失败与重试**：拒绝分三类——终局拒绝（入 DecisionRecord，
  重试返回同拒绝）、瞬时拒绝（`RESYNC_REQUIRED` 类，不入
  终局账本，镜像重同步后同 commandId 可重试）、持久化故障
  （`PERSISTENCE_FAULT`/`AUTHORITY_RECOVERY_REQUIRED`，命令
  未承诺，恢复后重试收敛）。重试一律同 commandId 同指纹；
  换指纹重试 = `IDEMPOTENCY_KEY_REUSE`。
- **Rust 权威接管准入**（N1 形态）：Rust 执行器须先通过
  协议契约测试全集（信封/幂等/事务/重基/权限/WAL 恢复/
  fencing，见 HF 映射表）才允许持有租约；未通过前 Rust
  只能以 N2 预览形态运行。此准入是 A2 的出口门。

## 5. Core Host ↔ Native Preview IPC（摘要）

细则见 `docs/g15a/PREVIEW_IPC.md`。要点（#42 全量要求）：

- 传输：Windows ACL 保护 Named Pipe；Linux/macOS 权限受控
  Unix Domain Socket（0600 + 属主校验）；**无默认公网 TCP**；
  本地回环 TCP 不作为预览通道（与既有 Core Host win32 TCP
  传输的区别与衔接见 Q-03）。
- 会话：绑定 (projectId, sceneId, actor, scope, expiry)；
  令牌经受控发现文件传递、永不入普通日志；会话建立需
  Core Host 签发，预览进程不得自签。
- 防重放：requestId + 单调 sequence + 服务端随机 challenge
  三件套；重复 requestId 幂等返回原结果；sequence 回退/跳变
  超窗具名拒绝。
- 校验：每条消息做协议版本/Schema/长度上限/字段范围/权限
  五重校验；未知命令/未登记能力/旧协议一律具名拒绝，
  不得静默降级宽松模式。
- 文件访问：仅经授权 assetId 或受控句柄；禁止任意系统路径；
  路径穿越/符号链接逃逸/超大消息/恶意资源包/异常断连/
  IPC 重启均有具名处理。
- 吊销：撤权立即阻断在途与后续请求；预览崩溃重启不得恢复
  已撤销授权（重启须重新走会话签发）。
- 权威隔离：预览永不打开 SQLite、永不改 WAL、永不写场景
  文件、永不绕过 Core Host；修改请求一律转 M0 信封提交。
- 审计：每条请求记录 (actor, sessionId, requestId, op, result,
  correlationId)，不记录令牌/私密资产内容/敏感路径。

## 6. 场景/资产/资源生命周期与存档恢复

### 6.1 加载

加载流水线（任一步失败整批拒绝、活世界不变，validate-then-swap
同物理恢复纪律）：

1. 读取场景字节 → JSON 解析（大小上限、深度上限具名拒绝）。
2. `formatVersion` 判定：>2 拒绝（`MIGRATION_FAILED` 等价）；
   <2 走迁移链纯函数升级并记录迁移轨迹；缺失拒绝。
3. 深校验：实体/组件结构、单权威锚点约束（沿用 TS 侧
   RtsMatch/VoxelWorld 类「恰一权威」校验模式，竞速世界
   `validateRacingWorld` 等价）、资产引用可解析性。
4. 资产预载：按 assetId 清单经资产管线登记表解析；缺失资产
   具名拒绝或按既有降级策略登记（不得静默以占位冒充，
   渲染缺失沿用既有「洋红 + 具名错误」口径）。
5. 镜像构建 + 物理世界构建（静态碰撞体/地形）→ 全部成功后
   原子切换为活世界；失败保留旧活世界并审计。

### 6.2 卸载/切换与悬空防护

- 资源句柄簿记：`aether-assets` 维护 handle → (assetId,
  contentHash, refCount, generation)；generation 在卸载时
  递增，旧 generation 句柄使用 = 具名拒绝（use-after-free
  的逻辑等价防护，HF-22）。
- 场景切换顺序：冻结输入 → 停固定步 → 结算/保存会话态 →
  卸载物理与渲染资源（按依赖逆序）→ 句柄 generation 递增 →
  加载新场景（§6.1）→ 恢复会话或新会话。任一步失败：
  保持旧场景可恢复态（旧世界未被破坏前不得释放其资源）。
- 悬空扫描：卸载后与恢复后各跑一次引用完整性扫描
  （实体→资产、实体→父实体、控制器→刚体句柄、HUD→视图
  模型）；扫描发现悬空 = 具名错误 + 阻断进入可玩态，
  不得带悬空继续运行。
- 重复卸载/重复加载幂等：同场景重复 load 返回已加载结果；
  未加载场景 unload 为具名无操作成功（审计记录）。

### 6.3 存档兼容

- 永久存档格式 = 既有 TS 格式：场景 JSON（formatVersion 2）+
  会话存档切片（各模块 SaveData 切片语义，如竞速切片、
  VN `VnSaveData` formatVersion 1）+ M18 快照/M28 备份外层。
  Rust 侧读写同一格式；未知字段保留；新版本存档拒绝具名
  （`SAVE_FORMAT` 等价），不得静默丢字段后继续（HF-14）。
- Rapier 二进制快照**永不**作永久存档格式（#42）：它只作为
  会话快照的内嵌件出现，外层由 Aether 存档信封管理
  （含版本/指纹/校验和，见 §7.2）。跨 Rapier 版本/构建的
  快照不可恢复时走具名降级（`legacy-rebuild` 等价模式，
  无连续性保证并明示），不得静默重建后宣称恢复成功。
- 存档写入原子性：写临时文件 → fsync → 原子改名 → 目录
  fsync（Windows 等价 FlushFileBuffers 纪律，沿用
  `fsyncFileDurable` 的「EPERM 不得无成功 fsync 而吞掉」
  规则）；崩溃后旧存档完好或新存档完整，二者必居其一。
- M18/M28 语义不变：快照恢复走 `scene.restoreVersion`
  权威路径；备份恢复的预检/恢复点/墓碑/部分失败报告由
  既有 BackupStore 语义定义，Rust 侧只消费恢复结果，
  不另建备份体系。

### 6.4 模拟-权威对账

- 本地模拟（物理步进、输入边沿）产生候选事件（检查点通过、
  结算触发等）→ 转权威命令提交 → ACK 后镜像确认；
  NACK（拒绝）时镜像回滚到 ACK 水位并记录拒绝（沿用
  RacingSession「拒绝记录不吞」纪律）。
- 对账周期：每固定步批次末尾比对镜像 revision 水位与
  权威 revision；不一致触发重同步（全量镜像重建），
  重同步期间输入冻结并明示状态，不得以过期镜像继续判定。

## 7. Rapier 物理状态与快照恢复

### 7.1 固定步与确定性边界

- 固定步长：与 TS 侧一致 1/60s（竞速 `stepFixed` 语义）；
  累加器有上限（防螺旋死亡），超限丢弃时间量须计数登记，
  不得静默改变模拟速度。
- 确定性声明边界：Rapier 确定性以「同一 Rapier 版本 + 同一
  构建 + 同一平台浮点环境」为范围（TD-044(4) 关闭口径
  沿用）。TS 侧 `@dimforge/rapier3d-compat ^0.21.0` 与
  Rust 侧 rapier3d 的版本对齐与浮点差异登记为 R-04；
  跨运行时物理内部字节不要求相等（金标物理层独立记录），
  但权威事件（检查点/圈速/胜负）必须一致。

### 7.2 快照信封（Aether 外层）

会话物理快照 = Aether 信封，字段（拟）：

```text
PhysicsSnapshotEnvelope {
  envelopeVersion: 1,
  sceneId, sceneFormatVersion,           // 场景绑定
  physicsLib: "rapier3d", physicsVersion, // 物理库版本
  buildFingerprint,                       // 构建指纹（工具链+三元组+依赖哈希）
  fixedStepUs: 16667 (1/60s),             // 固定步参数（整数微秒表示）
  stepIndex,                              // 快照所在步
  worldBytes: <Rapier snapshot bytes>,    // 内嵌件，非永久格式
  entityBodies: { entityId -> { body, collider, kinematic } },
  terrainCollider, groundBody,            // 沿用 TS PhysicsSnapshotData 字段名
  vehicleBodies: { racerId -> bodyHandle },
  appState: {                             // 应用层状态（HF-15 必备）
    controllers: [...],                   // 车辆控制器参数与内部态
    eventHandlers: [...],                 // 事件处理器注册态
    inputEdges: {...},                    // 输入边沿状态（按下/释放边沿、闩锁）
    inside, strandedSteps,                // 竞速会话态（沿用 RacingSnapshot 字段）
    pendingControls, cmdSeq
  },
  authority: { revision, stateHash },     // 快照时权威水位
  checksum: sha256(...)                   // 信封完整性
}
```

字段名 `entityBodies / terrainCollider / groundBody /
vehicleBodies / inside / strandedSteps / pendingControls /
cmdSeq` 逐字沿用 TS 侧 `PhysicsSnapshotData` /
`RacingSnapshot`（已读代码核对），降低跨运行时比对成本。

### 7.3 恢复流程（validate-then-swap）

1. 信封校验：checksum、envelopeVersion、sceneId 绑定、
   physicsVersion 与 buildFingerprint 与当前构建比对；
   版本/指纹不匹配 → 具名拒绝或具名降级（§6.3），不得
   尝试反序列化异构字节后碰运气。
2. 世界反序列化到**新**世界实例；逐一验证 entityBodies /
   terrainCollider / groundBody / vehicleBodies 句柄可
   解析（同 TS `restorePhysicsSnapshot` 纪律）。
3. 应用层重建：车辆控制器 rebind（同 `RaycastVehicle.
   rebind` 语义）、事件处理器重注册、输入边沿状态恢复、
   inside/strandedSteps/pendingControls/cmdSeq 恢复。
4. 恢复后校验：恢复车身状态与快照声明的车辆状态逐分量
   比对（同 TS 侧 `===` 校验语义；Rust 侧以位模式相等
   为准）；权威水位与场景 stateHash 比对。任一失配 →
   具名拒绝、活世界不变（HF-15）。
5. 全部通过才 swap 活世界；`lastRestoreMode` 等价标记
   记录 `world-snapshot` 或 `legacy-rebuild`，供证据与
   UI 明示连续性保证等级。

### 7.4 同构建恢复可复现的定义与验证

- 定义：同一构建指纹下，任一步快照恢复后继续运行 N 步，
  其权威事件序列与不间断运行逐字一致，且连续量（车身
  位姿/速度）逐位一致（Rust 侧同构建目标；若实测只能
  达到容差级，须如实登记并送桥复核，不得改口径）。
- 验证方法：复刻 G5 连续性测试形态（双赛道 × 多恢复点，
  TS 基线 8/8 路径逐字一致、偏差精确 0）；原生侧独立
  重跑全量（#42：不得直接继承 G5 PASS）。失败记录保留
  负结果文件（同 `continuity-prefix.json` 先例）。

## 8. 脚本安全边界

- **WASM Component Model 首选**（#42）：宿主默认无 FS/网络/
  Shell/进程/环境变量；WASI 能力逐项 allowlist 授予；
  fuel（指令预算）、内存上限、栈深度、执行时限、并发配额
  五项齐备；超时/陷阱/越界/内存耗尽 → 终止该组件实例 +
  审计 + 向调用方返回具名错误（不得静默吞掉，HF-21）。
  组件版本/签名哈希/依赖/权限声明进资产与插件登记
  （M27/M38 治理衔接）。
- **Rhai 条件使用**：必须显式 `set_max_operations` 等预算
  配置 + Host API 白名单；禁止 unchecked 类取消限制的
  配置；Rhai 脚本同样只能经结构化 Host API 提交命令。
  是否在 G15-A 启用 Rhai 列为 Q-06（默认只做 WASM，
  Rhai 仅留接口位，待 #47 定夺）。
- **Lua 延后**；**原生 DLL/任意 Rust 插件禁止**（HF-19）。
- 脚本影响世界的唯一通道：结构化 Host API → 命令信封 →
  权威裁决。脚本不得持有场景可变引用、不得直读未授权
  资产字节、不得绕过权限 epoch（脚本 actor 绑定会话
  actor，权限判定与普通命令同一路径）。
- 不可信脚本隔离：优先受限 WASM 沙箱内执行；超出 WASM
  能力需求的脚本走独立低权限进程（M29 边界未建前，
  此类脚本在 G15-A 内一律拒绝并具名登记）。

## 9. 三切片实施计划（A1→A5）

顺序与出口门（每阶段出口门不过不进下一阶段；阶段内失败
记录保留、断言不弱化）：

### A1 原生构建与窗口地基

- 内容：Rust workspace 建立（§2）、工具链锁定与 bootstrap、
  winit 窗口、wgpu 设备初始化（软件适配器可跑通冒烟并
  明示）、日志与崩溃报告（本地文件、含构建指纹）、资源
  管理骨架、固定步主循环骨架、Windows 与 Linux 可重复
  构建脚本。
- 出口门：两平台构建清单齐备（工具链版本/三元组/产物
  哈希）；窗口冒烟在 Linux VM（软件适配器，明示非 GPU
  证据）与 Windows 真机各跑通一次；架构断言（依赖方向）
  测试绿。**「能编译」不算出口**——须有可运行的窗口 +
  固定步循环 + 崩溃报告实证。

### A2 场景与权威协议

- 内容：`aether-scene` 加载/迁移/深校验、`aether-ecs`
  镜像、`aether-authority` 命令子集执行器 + WAL 读写 +
  租约 fencing、Preview IPC 服务端（N2 形态先行）。
- 出口门：协议契约测试全集绿（M0_WAL_PROTOCOL.md §7
  清单）；金标 L0/L1 向量两侧逐字一致（GOLDEN_TESTS.md）；
  N2 预览会话跑通「编辑器改场景 → M0 提交 → 原生镜像
  更新」全链且预览直写被拒实证。**A2 出口后 Rust 才
  具备 N1 租约准入资格**（§4）。

### A3 渲染/输入/物理/音频

- 内容：wgpu PBR 渲染、GPU 骨骼蒙皮、2D 批渲染、文本/
  HUD 层；winit 输入归一化 + 输入日志；Rapier Rust 固定
  步 + 车辆控制器 + 快照恢复（§7）；原生音频后端 +
  音频时钟（与逻辑时钟分离，沿用 G10 纪律：音频时钟
  仅表现层，永不作权威判定钟）。
- 出口门：渲染逻辑层测试绿（无 GPU 环境）；物理连续性
  测试（§7.4）在 Linux 构建绿；输入日志回放逐字一致；
  音频时钟漂移测量登记（真机听感 NOT VERIFIED 明示）。

### A4 三切片

每切片：自动化测试 + 可重复输入序列 + 可验证通关结果 +
失败记录（#42）。输入序列以输入日志文件形式入库
（步索引 + 输入边沿），回放结果以权威哈希断言。

**切片 S-A：3D 冒险。** 验收：场景加载（§6.1 全链）、
PBR 材质呈现、骨骼动画播放、输入驱动移动、碰撞阻挡、
通关判定（到达目标/收集结算经权威命令）、存档-读档
恢复后继续通关。静态漫游不接受（#42）。样本场景：
复用既有 3D 冒险示例场景数据（同一场景 JSON 双运行时
加载，金标比对通关哈希）。

**切片 S-B：G5 Harbor Loop。** 验收：原生物理车辆控制、
顺序检查点（乱序具名拒绝）、圈速只追加、胜负结算、
世界快照中途恢复后权威结果与不间断运行一致（§7.4
全量重跑）、输入日志回放 raceHash 等价物逐字一致。
只展示能开动不接受（#42）。

**切片 S-C：VN《潮汐信》。** 验收：文本推进、选项分支
（4 选项点、1 决定结局、1 信任门控）、语音播放（音频
设备状态不入剧情权威哈希）、12 存档位等价语义、双
结局可达、存档恢复后剧情状态逐字一致。视频/固定演示
不接受（#42）。剧情权威哈希 = 分支/选择/文本事件/结局
序列哈希（音频时钟另行验证）。

### A5 跨运行时金标与真机门

- 内容：金标全集双运行时执行（GOLDEN_TESTS.md）、
  Windows 真机真 GPU 全切片性能报告（§11）、Linux
  自动化全量、Android 最低启动验证（§11）。
- 出口门：金标三层判定全过或差异逐项登记送桥；真机
  性能达预登记阈值或如实登记未达（HF-23：未达不得
  宣称档位通过）；平台状态按矩阵登记（HF-17）。

## 10. 跨运行时金标一致性规范（摘要）

细则见 `docs/g15a/GOLDEN_TESTS.md`。三层（#42）：

- **权威语义层逐字相等**：命令接受/拒绝与代码、实体 ID、
  库存/任务/检查点事件、圈数与圈速结算、胜者、剧情
  选择与结局、stateHash/settlementId 类内容绑定标识。
- **连续模拟层预登记容差**：位置/速度等连续量按预登记
  精度/容差/固定点规范比较；影响权威事件时事件结果
  仍须一致。浮点误差**永不**放宽胜负/结算/事件顺序。
- **物理内部层独立记录**：快照字节/求解器数据/GPU 句柄
  不要求跨运行时相等；同原生构建恢复须可复现且不改变
  权威结果（§7.4）。

金标数据生成：由 TS 侧以固定种子/固定输入日志生成
「金标包」（初始场景 + 命令序列 + 输入日志 + 期望权威
事件序列 + 期望哈希），Rust 侧独立执行比对；金标包
版本化入库，生成脚本可复现。G5 8/8 仅为 TS 基线，
原生侧重跑完整测试，不得继承 PASS（#42）。

## 11. 平台验证矩阵（摘要）

细则见 `docs/g15a/PLATFORM_MATRIX.md`。

| 平台 | G15-A 目标状态 | 验证内容 |
|---|---|---|
| Windows（所有者真机） | 真 GPU 全切片验证后才可标 SUPPORTED（原生 Player 范围） | 三切片通关、1080p 性能报告（avg/P95/P99 帧时间、GPU/CPU 分解、启动/加载、内存/显存峰值、长跑增长/卡顿）、构建可复现清单 |
| Linux | 构建/启动/切片自动化 VERIFIED（软件渲染明示） | cargo 构建、窗口冒烟（软件适配器）、三切片逻辑层 E2E、金标全集 |
| Android | EXPERIMENTAL 上限（真机前不标 SUPPORTED） | SDK/NDK 构建 + 最低启动（窗口创建 + 空场景帧），无真机证据不升格 |
| macOS/iOS | 不承诺（UNSUPPORTED 登记） | 无 |

性能阈值**测试前登记**（预登记模板见 PLATFORM_MATRIX.md
§3），测后改目标 = 违规；未达阈值如实登记 PARTIAL/
NOT VERIFIED（HF-23）。软件渲染/VM/CI 数据与真 GPU
数据分开登记、永不混称（HF-16）。编译通过 ≠ 可交付。

## 12. 性能目标、测试方案、失败处理与回滚

### 12.1 性能目标（预登记方法）

- 指标集：帧时间 avg/P95/P99（1080p）、GPU/CPU 帧时间
  分解、启动时间、场景加载时间、内存峰值、显存峰值、
  场景切换峰值、长跑（≥30 分钟）内存增长与卡顿计数
  （>50ms 帧数）。
- 阈值预登记：A5 开始前将每切片每指标阈值写入
  PLATFORM_MATRIX.md 预登记表并提交（git 历史为证），
  此后只许以新登记表 supersede 并说明理由，不得静默
  改数。阈值数值本身列为 Q-07 请 #47 定夺量级（设计
  建议：冒险切片 1080p P95 ≤ 16.7ms 为目标档、≤33.3ms
  为最低可交付档；竞速同；VN 以文本帧 P99 ≤ 33.3ms
  为准——均为建议值，未经真机标定）。
- 污染纪律：沿用 M26/G6 口径，负载污染样本标
  CONTAMINATED 保留、不作正式基线；VALID 判定须满足
  环境/负载/样本数预登记要求。

### 12.2 测试分层

| 层 | 内容 | 运行环境 |
|---|---|---|
| L0 crate 单元 | 纯函数/类型/序列化/哈希向量 | Linux VM |
| L1 协议契约 | M0 信封/幂等/事务/WAL 损坏注入/fencing/IPC 攻击面 | Linux VM |
| L2 金标 | 三层金标双运行时比对 | Linux VM（TS+原生） |
| L3 切片 E2E | 三切片输入日志回放通关 + 故障注入（SIGKILL/损坏存档/断连） | Linux VM（软件渲染） |
| L4 真机门 | Windows 真 GPU 全切片 + 性能报告 | 所有者 PC |
| 回归 | 既有 TS 全套（engine-core/runtime/E2E g1–g10/vn/m34）不因 G15-A 改动而退化；Rust 侧不改 TS 语义，回归以 TS 套件全绿为门 | Linux VM |

测试 ID 命名：`NAT-<层>-<序号>`（如 NAT-L1-03），HF
映射见 HF11_24_TEST_MAP.md。所有等待带超时；失败记录
保留负结果；断言不弱化（铁律）。

### 12.3 失败处理

- 运行时失败分类沿用既有 ERR 代码表 + 新增 NAT_* 具名
  代码（A2 定版并入能力清单 errors 段）；一切拒绝具名、
  零变化、可审计。
- 崩溃处理：panic 捕获于主循环边界 → 崩溃报告落盘
  （构建指纹/场景 id/revision/最后命令 id）→ 权威态以
  WAL 为准恢复；崩溃不得写坏存档（§6.3 原子写）。
- 预览/IPC 失败：具名错误返回编辑器，编辑器明示状态；
  静默吞掉 = HF-21。

### 12.4 回滚与回退

- **运行时回退**：原生后端任一阶段失败时，TS Runtime
  保持为可用执行路径（场景/存档格式未分叉，回退无需
  数据迁移）；导出物在原生未过 A5 前默认仍出 TS 路径，
  原生导出为显式选项并标注 EXPERIMENTAL。
- **设计回滚**：本设计若在 #47 被 BLOCKED，按裁决清单
  修订设计后重送，不进入实现；设计版本以 git 提交为
  准，修订保留历史。
- **实现回滚**：A1–A5 每阶段独立分支/提交；阶段失败
  回滚到上一阶段出口状态，失败证据保留在
  `docs/evidence/g15a/`，不得删改。

### 12.5 设计变更的版本与兼容策略

- 协议版本：M0 跨运行时协议与 Preview IPC 各有独立
  protocolVersion；旧协议具名拒绝（§5），不静默降级。
- 格式版本：场景 formatVersion 变更走既有 M18 迁移
  纪律（纯函数迁移链、新线拒绝、旧线迁移）；原生侧
  不得单方面升 formatVersion。
- 存档版本：信封 envelopeVersion 独立演进；旧信封
  可读或具名拒绝，二者必居其一并登记。

## 13. HF-11…24 防护设计（摘要）

逐项机制 + 测试映射见 `docs/g15a/HF11_24_TEST_MAP.md`。
设计层总则：每项 HF 至少有一个**结构性**防护（类型/
边界/协议层面使违规不可表达或必被拒绝）+ 一个
**自动化测试**（故障注入或攻击用例）+ 一条**登记
纪律**（违规发生时如何记录与上报）。口号式防护不
接受（任务书要求）。

## 14. 风险登记

| ID | 风险 | 缓解与验证路径 | 状态 |
|---|---|---|---|
| R-01 | Rust 工具链未建立；VM 替换丢失；离线构建不可复现 | A1 首任务：rustup 锁定安装 + `rust-toolchain.toml` + `Cargo.lock` 入库 + bootstrap 幂等脚本 + 无网络复构建验证；构建清单随证据归档 | OPEN（设计期未验证） |
| R-02 | VM 无 GPU：wgpu 渲染正确性/性能在本机不可验证，软件适配器与真 GPU 行为差异（驱动/格式/时序） | 渲染逻辑与 GPU 资源管理分层：逻辑层 VM 可测；GPU 层只在真机门（A5）验收；软件数据明示非 GPU 证据（HF-16）；着色器以 wgpu 校验层 + 快照比对在 VM 做静态验证 | OPEN |
| R-03 | Windows 构建与锁语义：LockFileEx 助手（TD-010）在 Rust 侧的对应实现未验证；MSVC 工具链在所有者 PC 的可用性未知 | A1 在所有者 PC 做构建尖峰（工具链清单先行）；fencing 以 epoch 文件 + OS 锁双证设计，oxcl 类降级路径在原生侧**不接受**为 SUPPORTED 证据；TD-010 关闭仍以既有 W1–W6 为准，原生侧另加 NAT-L1 fencing 用例 | OPEN |
| R-04 | Rapier 版本对齐：TS `@dimforge/rapier3d-compat ^0.21.0`（WASM）与 Rust rapier3d 版本线/浮点行为差异可能致权威事件分叉 | A3 前做版本对齐尖峰：同场景同输入双运行时物理事件比对；差异登记容差表（金标连续层）；权威事件分叉 = HF-12 阻断，须以固定步参数/求解器设置对齐或登记为已知边界送桥 | OPEN |
| R-05 | 命令子集移植范围膨胀：117 条命令全量移植不可行，子集边界不清会致切片中途发现缺命令 | A2 先定版移植清单（Q-02）；切片所需命令在 A4 前以清单核对；未移植命令具名拒绝并在切片验收中明示 | OPEN |
| R-06 | canonical 序列化逐字等价：浮点格式化（JS Number → 字符串 vs Rust f64 格式化）在边界值（-0、1e21、非整数）可能分叉，致 stateHash 全面不一致 | L0 金标向量专测浮点格式化边界；Rust 侧实现 JS 兼容的 Number→字符串规则（ECMAScript Number::toString 等价）；向量不过 A2 不出口 | OPEN |
| R-07 | 音频后端与时钟：原生音频设备在 VM 不存在，时钟漂移/延迟只能真机测 | 音频时钟逻辑 VM 可测（单调钟 + 漂移计数）；真机听感与延迟登记 NOT VERIFIED 至 A5；VN 切片以「音频状态不入剧情哈希」隔离风险 | OPEN |
| R-08 | 资产格式覆盖：glTF 骨骼/材质子集、KTX2/Basis 解码在 Rust 生态的成熟度 | A3 尖峰以三切片实际资产清单为范围验证；超出子集的资产具名拒绝 + 登记 UNSUPPORTED，不静默降级画质冒充 | OPEN |
| R-09 | 单 Agent 串行 + VM 1.5 核：Rust 全量构建耗时可能挤压迭代 | 增量构建、sccache 类缓存（本地）、crate 分层使单 crate 测试快速；重构建串行排期（既有纪律） | OPEN |
| R-10 | G15-A 挤占 2.3.0 发版门：原生范围若失控将拖延发版 | A1–A5 出口门逐级把关；A5 未达标时发版门以「原生 EXPERIMENTAL 登记」选项送桥裁定（Q-08），不默认拖延 | OPEN |
| R-11 | Rust/TS 协议漂移：字段/枚举/拒绝码/哈希算法/canonical 化可能分叉 | 协议版本化（m0ProtocolVersion 独立演进）+ 自动化一致性检查（L0 向量、指纹向量、能力矩阵 --check）；漂移检出即阻断对应出口门。关闭条件：A2 协议契约测试全集绿 + 能力矩阵机器可读且 --check 防漂移实证 | OPEN（#47 新增） |
| R-12 | 租约分裂脑：Core Host 与 Native Player 在崩溃/休眠/超时/重启后可能同时自认持有权威 | 单调 fencing token（epoch 绑定 WAL 帧）+ append 前临界区复验 + 过期持有者提交必拒（不依赖本地时钟单独判定过期）；多进程竞争/崩溃/句柄残留/休眠恢复/时钟变更全入测试。关闭条件：A2 租约出口门含 fencing 证据（NAT-L1-10/42/43）+ Windows 真机 fencing 用例绿 | OPEN（#47 新增） |
| R-13 | 原生资产与资源生命周期：GPU 资源、异步加载、句柄回收、场景切换可能产生悬空引用或释放竞态 | 句柄 generation 簿记 + 卸载/恢复后悬空扫描阻断可玩态 + 镜像 revision 水位对账（§6.2/§6.4）。关闭条件：NAT-L1-56、NAT-L3-45/46 绿 + 场景切换往返悬空扫描零命中证据 | OPEN（#47 新增） |
| R-14 | 原生回退数据兼容：Rust 产出的状态/资产引用/快照可能阻断 TS 安全接管 | 存档格式同源（TS 格式为永久格式）+ 跨运行时回退测试（Rust 写 → TS 读接管 → 继续运行哈希连续）。关闭条件：A5 回退路径实测验证（TS 接管 Rust 产出存档全链）+ checkpoint 双向兼容（Q-10）绿 | OPEN（#47 新增） |

## 15. 「不做」清单（G15-A 范围外）

1. G1 RPG / G2 2D / G4 卡牌 / G8 RTS / G10 节奏核心的
   Rust 对等移植（归 G16，2.4.0）。
2. 编辑器 Rust 重写（编辑器保持 TS/React）。
3. 全量渲染特性对等（后处理全套、光追、DLSS 类
   超分——原生槽位可预留接口，不在 G15-A 验收内）。
4. G6 体素流式、G13 反作弊的原生深度集成（G16；
   G15-A 内竞技成熟度不因原生而提升）。
5. 移动商店包（Android 仅最低启动验证，iOS 不承诺）。
6. 原生预览双向同步（G15-A 预览为镜像 + 经 M0 修改；
   双向实时同步归 G16）。
7. M29 安全沙箱本体（脚本边界按 §8 的 G15-A 子集
   执行，M29 仍在 Phase 7 序内另行推进）。
8. 造化/ForgeAX 原生导出路径（M8-FX 既有边界不变）。

## 16. 桥接 #47 裁定（设计基线，2026-12-08）

裁决：**PASS WITH ACTIONS**。设计批准为 G15-A 架构基线；A1 批准开工，A2–A5 逐级送审准入；能力验证授予：无。存档 `docs/reviews/G15A_DESIGN_BRIDGE_047.md`。以下 Q-01…Q-10 为裁定结论（原「未决问题」已关闭为基线，后续变更须新送桥）。

| ID | 裁定结论 |
|---|---|
| Q-01 | Rust workspace 位于仓库根 `native/`；允许只读工具链尖峰与锁定版本工具链建立；尖峰名义下不得提前实现功能。 |
| Q-02 | A2 移植边界 = 三切片命令子集；须建机器可读命令能力矩阵（已移植+金标通过 → 接受；未移植 → `UNKNOWN_COMMAND`；非法参数 → TS 语义拒绝；权限不足 → epoch/权限拒绝；版本不兼容 → 显式拒绝，永不近似执行）。接受/拒绝、结果状态哈希、幂等、权限 epoch、足迹/重基必须全一致。 |
| Q-03 | Native Preview IPC 与既有 Core Host TCP 通道独立并存；不新增公网 TCP；Named Pipe ACL / UDS 权限 + 对端校验；HMAC 握手、challenge、requestId、sequence、会话绑定、吊销保留；预览永不触碰 SQLite/WAL/场景文件。两通道不得成为两个写权威。 |
| Q-04 | Windows fencing 真机门批准，TD-010 W1–W6 口径不变。租约过期不得仅依赖本地时钟；持有者切换须单调 fencing token 或等价机制；过期持有者恢复后提交仍须被拒；多进程竞争、崩溃、句柄残留、休眠/恢复、时钟变更全入测试范围；Windows 管道/锁行为须真机证据。A2 租约出口门须含 fencing 证据；该门通过前 Windows 原生独立形态不得登记 VERIFIED。 |
| Q-05 | 音频/文本尖峰批准、不提前定版（cpal 类 / cosmic-text 类仅候选）。A1/A2 最小尖峰范围：设备枚举/切换、缓冲与时钟行为、设备丢失/重连/错误、字体加载/中文/回退、字体资源生命周期与渲染接口、Windows/Linux 兼容、许可证/维护/依赖树。选型以证据定。 |
| Q-06 | G15-A 仅启用受限 WASM Component（默认零能力、显式 WASI allowlist、五项配额强制、Host API → M0）。Rhai 仅留接口位；Lua 延后。若 WASM 隔离/配额不可验证，禁用脚本而非回退 Rhai。 |
| Q-07 | 1080p P95 ≤16.7ms / 最低 ≤33.3ms 批准为预登记初始目标（非验收结果）。须分开记录八项口径：CPU 主线程帧时间、GPU 帧时间、渲染提交与同步等待、场景加载与资源上传、物理固定步成本、资产内存与显存峰值、1% low/P95/P99、冷/热启动与场景切换时间。须写明目标硬件、分辨率、画质档、场景规模、预登记样本数。A5 修订目标须保留原目标、实测与修订理由。 |
| Q-08 | 修正批准：A5 若性能未达标但功能正确、数据安全、无硬失败，原生可作可选 EXPERIMENTAL 后端且 TS 路径保持全可用。任一权威不一致、存档损坏、权限绕过或 HF-11…24 硬失败即禁止纳入正式发版。无安全回退的不稳定原生不得作为用户可选后端发布。EXPERIMENTAL 永不作默认路径、永不替代已验证 TS Runtime。 |
| Q-09 | L0/L1/L2 分层金标 + 按量类容差表。L0 权威语义逐字（接受/拒绝、状态哈希、幂等、权限、事件、结算）。L1 连续量：按量类预登记容差，失败后永不放宽。L2 物理内部：独立层，须写明同构建/跨构建/平台边界。NaN/Infinity/负零/次正规数/溢出/舍入规则须显式；canonical 浮点编码由共享规范定义，不由 Rust/JS 默认格式化决定。容差内连续量不得掩盖权威事件或结算分叉。每项容差绑定单位、比对方法、测试范围、批准版本。 |
| Q-10 | TS/Rust checkpoint 双向兼容为 A2 出口硬条件：TS 写 checkpoint 可被 Rust 读、反之亦然且权威语义一致；恢复后权威状态哈希、权限 epoch、事务水位、审计连续性一致；未知字段/版本不兼容/损坏/部分写 fail-closed；不静默丢字段、不猜格式、不以默认值掩盖。该项通过前 Rust 不得持有独立权威租约。 |

逐级准入（#47）：A1 工具链与 workspace 已批准（出口：干净环境可重建、锁文件与工具链版本可复现、15 crate 依赖图符合设计且自动检查、无 C++ Engine Core/第二权威写入者、工具链/构建失败如实保留；A1 不得提前实现完整权威内核）→ A2 权威与协议对等（等 A1 验收；出口：NAT-L1-01…14 与 NAT-L1-20…31 全过、租约竞争与过期持有者拒绝、TS/Rust checkpoint 双向兼容、全部权威写入经单一 M0/WAL 路径）→ A3 原生运行时与物理（等 A2）→ A4 渲染/音频/脚本（等 A3）→ A5 三切片集成与发版门（等 A4；切片须可实际游玩含存读全流程，静态漫游/仅能开动/固定演示不接受）。

## 17. 验收对照（#46 设计包材料清单）

| #46 要求材料 | 本设计包落点 |
|---|---|
| 技术总体架构 | §1 |
| Rust workspace/crate 划分 | §2 |
| TS Core 与 Rust 后端职责边界 | §3 |
| M0/WAL 跨运行时命令与事务协议 | §4 + `g15a/M0_WAL_PROTOCOL.md` |
| Core Host ↔ Native Preview IPC | §5 + `g15a/PREVIEW_IPC.md` |
| 场景/资产/资源生命周期与存档恢复 | §6 |
| Rapier 物理快照恢复 | §7 |
| WASM/Rhai 脚本安全边界 | §8 |
| 三切片实施计划 | §9 |
| 跨运行时金标（#42） | §10 + `g15a/GOLDEN_TESTS.md` |
| 平台验证矩阵 | §11 + `g15a/PLATFORM_MATRIX.md` |
| 性能目标/测试/失败处理/回滚 | §12 |
| HF-11…24 逐项防护 | §13 + `g15a/HF11_24_TEST_MAP.md` |
| 风险登记（任务书） | §14 |
| 「不做」清单（任务书） | §15 |

状态登记：G15-A 设计 = 基线已批准（#47 PASS WITH ACTIONS）；A1 = 批准开工；A2–A5 = 逐级送审（未准入前不得开工对应范围）；实现状态以 PROJECT_STATE/TEST_RESULTS 为准。
