# M5 AI World Building 报告（桥接第 17 条待发稿 · P4 送审）

> 审查 #15 批准开工（Phase 4 最后模块）。核心命题：把地形、资产、AI 规划、质量检测、场景事务真正串成一个能工作的世界构建系统；截图不代替运行验证。职责边界（P0 审计定版）：M5 只拥有世界构建；玩法逻辑向 M14 请求（生成 M14 图，不自带脚本系统）；自然语言→节点图归 M14 独占。本报告含前置段：审查 #15 三项行动（脚本哈希登记、许可三状态、TD-031/TD-024）。

## 模块边界

- 新增包 `@aether/world-builder`：World Blueprint 模型与校验、版本存储、规划层（规则规划器/LLM 适配器/Agent 通道）、确定性生成执行器、M13 质量闭环、演示世界。Core Host 持有 BlueprintStore 与 Agent 通道（单写权威不变）；编辑器新增「AI 世界构建」面板；后端新增 12 条 `/world/*` 路由。
- **规划与执行分离**：Blueprint 是数据。规划层（规则/LLM/Agent）只产出 Blueprint；唯一写路径是生成执行器提交的单个 M0 命令事务。架构断言测试（M5-T03）静态扫描规划模块源码，确认无 SceneStore/CommandExecutor/submitTransaction 引用；AI/LLM 永不直写 SceneStore。
- **生成全有全无**：执行器先在克隆当前场景的草稿执行器上完整预演事务，拒绝则真实执行器零触碰；正式提交为单个 M0 事务（一次 Undo 整世界撤销）。事务 ID 与实体 ID 由 Blueprint 内容哈希派生：同 Blueprint+同种子→同场景哈希；重复提交经 M0 幂等去重返回既有提交，不复制世界。
- **资产全经治理**：世界资产只经 M16 获取（许可判定）+ M36 质量门（复杂模型）；程序化生成资产以 Aether-Procedural-1.0 许可登记（四层 verified + VERIFIED 声明证据）；商用模式自动排除非商用与许可不明资产并逐项报告原因；无合格资产库资产时回退 M36 生成器，再不行回退 M3 程序化建筑——回退永不绕过许可门与质量门。
- **玩法经 M14**：生成器产出 M14 图（拉杆→开门、任务完成→发奖+消息），经 `graph.save` 入场景；M5 不发明脚本系统。任务奖励由图独占发放（Quest 组件 rewardItemId 为空，避免双发）。
- 支撑扩展：`Collider.offset`（底面原点网格的碰撞体偏移，场景 schema+物理+M13 边界三处，默认零、旧场景不受影响）——M36 生产规范网格为底面中心原点，放置时碰撞体需落在地面。
- 不做：LLM 真实调用（无所有者凭据，PARTIALLY VERIFIED，适配器拒绝伪造输出）；多场景世界图；任意自然语言空间理解（规则规划器为关键词/模板级，表达力路径是 Agent 通道与可编辑 Blueprint）；GPU 性能结论（SwiftShader）。

## 状态（分开标注）

| 能力 | 状态 | 证据 |
|---|---|---|
| World Blueprint 模型（schema v1、未知字段保留、512KiB 上限、计数上限） | VERIFIED | M5-T01 |
| Blueprint 校验器（越界/水系冲突/桥连通/道路网连通含任务可达/POI 一致性）+ 地形感知层（坡度/水位） | VERIFIED | M5-T01（含陡坡定点拒绝） |
| Blueprint 版本管理（完整性保护、结构 diff、回退为新版本、篡改拒绝） | VERIFIED | M5-T02 + E2E v1→v2→回退 v3 哈希一致 |
| 规则规划器（确定性、中文/英文关键词、规划轨迹、如实标注非 LLM） | VERIFIED | M5-T03（两次规划同哈希）+ E2E |
| LLM 规划适配器（凭据引用+不可信输入门） | PARTIALLY VERIFIED | 无凭据明确拒绝 CREDENTIALS_MISSING（M5-T03）；真实模型调用待所有者凭据 |
| Agent 中介规划通道（文件投递+回执哈希校验+同一校验门） | VERIFIED | M5-T03（回执篡改拒绝）+ E2E 全链（需求→履约→收取→生成） |
| 生成执行器（确定性、单事务原子、预演零污染、幂等重提交、整世界 Undo/Redo） | VERIFIED | M5-T04 + E2E |
| 地形感知放置（地形镜像同序变异、显式桥消费道路交叉、足迹最高点接地→M13 基线零问题） | VERIFIED | M5-T04/T06 + E2E（生成后诊断 0 问题） |
| 许可门控资产来源（商用排除+报告、非商用可用、许可不明永不放置、M36 质量门） | VERIFIED | M5-T05 + E2E 商用场景 |
| 质量闭环（M13 诊断+阈值入报告哈希、未授权零命令、授权单事务修复、过期诊断拒绝、Undo 恢复） | VERIFIED | M5-T06 + E2E 破坏→修复全链 |
| 演示世界可玩链（村庄+河流+桥+道路网+森林+山地；拉杆→开门→过桥→3 水晶→任务→奖励一次） | VERIFIED | M5-T07 真实 GameRuntime 实玩 + E2E 持久化世界实玩 + M15 预览运行 |
| 编辑器「AI 世界构建」面板 + 后端/Host 全链 | VERIFIED | E2E UI 生成（138 实体、质量 0 问题）+ 截图 `docs/evidence/m5/`（SwiftShader，非 GPU 证据） |
| 保存→关闭→重开世界一致性 | VERIFIED | E2E 哈希逐字一致 |
| 审查 #15 行动项（脚本哈希登记/许可三状态/TD-031+TD-024） | VERIFIED | 前置段 12dcef7；M5-PRE-T01..T08（external-tools 38/38、engine-core 179/179） |
| 世界生成延迟（本 VM 浏览器负载下约 26s/演示世界） | PARTIALLY VERIFIED（性能） | 实测记录；TD-032 登记剖析（事务足迹检查/编辑器同步开销），用户 PC 未测 |

## 前置段：审查 #15 行动项落地（提交 12dcef7）

- **脚本哈希登记（强制）**：`ScriptRegistry` 注册算 SHA-256，登记版本/入口点/来源/依赖/声明能力权限；执行前复验哈希；内容变化自动登记为**未授权**新版本（旧授权不沿用）；执行日志记脚本哈希/任务 ID/输入输出哈希/实际沙箱权限（拒绝也记）。哈希一致不放松沙箱（环境白名单/进程组超时杀/输出收集不变，测试断言）。内置脚本启动自动登记授权，自定义脚本存 `<scene>/external-tools/scripts/custom/` 默认未授权，授权需 scene.admin。错误码 SCRIPT_UNREGISTERED/SCRIPT_CHANGED/SCRIPT_UNAUTHORIZED。
- **许可三状态**：`LicenseRecord.declaration` 状态固定 DECLARED/VERIFIED/CONFLICTED，声明与证据分别保存；`applyToolDeclaration` 永不覆盖证据、永不自验（与证据冲突→CONFLICTED，证据与层保留）；`verifyDeclaration` 为唯一 VERIFIED 路径；judgeLicense 对 CONFLICTED、VERIFIED 无匹配证据、已验证层仅靠声明支撑一律隔离。治理链接入：重复内容导入时冲突的工具声明使条目转 CONFLICTED 并隔离。
- **技术债**：TD-031 新登记（M38 顺序泵队头阻塞，与 TD-024 分开）；TD-024 补全问题描述/影响范围/复现条件/验收标准（按 M4 代码实际定义）。

## 世界构建设计（定版）

- **Blueprint**（`aether-world-blueprint` v1）：world（尺寸/地形预设/振幅/水位）、regions、waterways（河/湖）、roads、bridges、settlements、vegetation、pois（playerStart/crystal/lever/gate/npc/signpost/quest）、gameplay（收集任务+拉杆/门引用）、assetPolicy（商用/非商用、生成建筑开关、资产库开关）、constraints、seed。未知字段全程保留；上限：512KiB、区域≤64、道路≤128、POI≤512、路径点≤256。
- **校验两层**：静态层（边界、水系冲突、桥跨水、道路网连通——聚落与任务水晶须经道路/桥可达玩家起点、恰一个 playerStart、任务引用合法）+ 地形层（对执行器将生成的确切地形网格验聚落坡度/水位、道路坡度警告、POI 水上）。任一 error 拒绝执行，零污染。
- **执行器地形镜像**：执行器本地复演命令将执行的地形变异（生成→聚落垫整平→河道开挖→湖盆→道路整平→桥引道整平，同序同函数），放置高度取足迹内最高地形减允许下沉量——生成世界 M13 基线零问题（悬空/穿地/断路/桥连通/越界全类）。
- **道路-桥组合**：道路在河流交叉处分段并自动插桥；显式桥在交叉附近时消费该交叉（道路端点精确接桥端，无重复桥）。桥端连接满足 M13 BRIDGE_DISCONNECTED 审计。
- **确定性**：实体 ID `wb-<blueprintHash8>-…`、事务 ID `world-<hash16>`、全部随机由种子派生 PRNG（mulberry32）驱动；同输入同命令序列同场景哈希（测试断言）。溯源：`worldBlueprint` 场景设置记录 blueprintId/version/hash/seed。
- **质量报告**：M13 诊断配置（阈值）随报告保存并入 reportHash；阈值变更只能经显式配置且在报告中可见——不放宽阈值变绿。修复只经授权（scene.admin）单事务，过期诊断（STALE_DIAGNOSIS）拒绝不应用。
- **演示世界**：256m 丘陵、北南河流、西部村庄（6 栋 M36 生成房屋）、主路+北路、桥、东部森林、北部岩石山地；可玩链：玩家起点→拉杆→门升起→过桥→3 水晶→任务完成→奖励 star 恰一次（TD-015 重复事件去重在实玩中复验）。Blueprint 归档 `docs/evidence/m5/demo-blueprint.json`（哈希 b55d0a5d…），生成全过程可复现。

## 测试证据（按类别标注）

### 真实生成/执行（local-real）
- `packages/world-builder/test/world-builder.test.ts` M5-T01..T06（18 项）：解析/未知字段/上限/NaN 拒绝；校验器五类拒绝（聚落入河、任务不可达、聚落断连、无起点、任务水晶不足）；地形层陡坡定点拒绝；版本/diff/回退/篡改完整性拒绝；规则规划器确定性（两次同哈希）+中文需求；LLM 无凭据拒绝；不可信 JSON 拒绝；Agent 通道回执篡改拒绝；架构断言规划模块无写路径；生成确定性（双执行器同哈希）+幂等重提交；整世界 Undo/Redo 哈希往返；预演拒绝零污染（预占实体 ID）；非法 Blueprint 不触执行器；生成图经 M14 编译无错误；商用排除 NC+许可不明并报告、非商用可用 NC；质量闭环（未授权零命令、授权修复、过期诊断拒绝、Undo 恢复）。
- `test/playthrough.test.ts` M5-T07（2 项）：真实 GameRuntime（Rapier+M14 图）实玩演示世界全链（门阻挡→拉杆→门升起→过桥→3 水晶→任务完成→奖励一次→重复事件去重）；规则规划世界生成后 Runtime 可玩（玩家出生点断言）。
- world-builder 合计 20/20。

### 真实端到端（backend+Core Host+编辑器+Runtime）
- `tests/e2e-m5-world.mts` PASS（35 项检查）：NL 规划→校验；越界 Blueprint 拒绝零污染；版本 v1→v2→回退 v3；API 生成演示世界（138 实体/267 命令）；M13 零问题+阈值记录；checkpoint→关闭→重开哈希一致；整世界 Undo/Redo；破坏（抬升建筑）→未授权修复零命令→授权修复→复检干净→Undo 恢复破坏态；商用场景排除 NC+许可不明；Agent 通道需求→履约→收取→生成；持久化世界 Runtime 实玩全链；浏览器面板 UI 生成+质量报告；M15 预览 Worker 运行生成世界。截图 4 张 `docs/evidence/m5/`（SwiftShader 软件渲染，非 GPU 证据）+ `e2e-summary.json` + 演示 Blueprint 归档。

### 合成夹具（synthetic fixtures）
- 非法/恶意 Blueprint（越界 POI、NaN 坐标、超限体积、聚落入河、陡坡聚落）用于拒绝路径；许可夹具（CC-BY-NC 已验证、CC-BY 未验证房屋 GLB）用于商用排除断言。类别在测试注释中标注。

### Mock
- 无。LLM 适配器无凭据时拒绝输出（不以 mock 冒充）；规则规划器为真实本地实现并如实标注非 LLM。

### 回归
- 全量包测试（逐包串行）：engine-core 179、asset-pipeline 19、asset-library 24（3 跳过）、physics 10、runtime 39、scripting 43、preview 23、providers 17、modeling 54、external-tools 38、world-builder 20、terrain 15、renderer 12、core-host 30、backend 5，合计 528 通过；`pnpm typecheck` 全仓绿。
- 并行跑 `pnpm test` 时 scripting M14-T35 曾一次 'timeout'（1.5 核并行负载下执行预算超时），单独重跑 43/43 通过——判定为负载抖动而非回归（M5 未改 scripting），记录保留。
- E2E 回归：e2e-world PASS、e2e-m13-diagnostics PASS、e2e-m14-gameplay PASS、e2e-m38-external-tools PASS（覆盖 IPC 超时处理改动）。

### 失败记录（保留）
- E2E 首跑浏览器 UI 生成超时：后端 IPC 默认 10s 超时小于生成耗时（本 VM 浏览器负载下约 26s），且 socket.timeout 未被 ipc_or_502 捕获→500 且响应流失步。修复：IPC 超时关闭失步 socket 并以 IPC_TIMEOUT（502）上报；世界长操作显式预算（生成/修复 300s、质量 120s、校验 60s）。修复后 E2E 全 PASS。生成延迟本身登记 TD-032。

## 数据安全

- Blueprint 为项目数据：版本存储完整性保护（哈希校验，篡改拒绝执行）；未知字段往返保留；回退不删历史（新版本）。
- 不可信输入（LLM 输出、Agent 文件、面板编辑 JSON）统一过 parse+校验门：体积/计数上限、有限数检查、空间校验、执行前地形校验；拒绝整单、零污染。
- 凭据：LLM 规划器只持凭据引用（credentialRef），无凭据拒绝；凭据不进 Blueprint/日志/前端。生成事务经 M0 权限（scene.edit），修复授权需 scene.admin；后端路由全经 authenticate+审计。
- 许可安全：许可不明资产永不被世界生成放置；商用模式排除非商用资产；排除逐项进生成报告（资产 ID/名称/菜单/原因），不静默。
- IPC 超时失步修复：超时后关闭 socket 防陈旧帧误读（数据完整性面）。

## 跨模块联动

- M1 地形：生成/整平/开挖/整平路径命令 + 地形镜像复演同序变异。
- M3 世界构建：道路/河流/湖/桥/建筑命令为生成原语；显式桥消费交叉规则与 M13 桥审计对齐。
- M0：全部写入单事务（预演→提交→Undo/Redo/幂等）；溯源设置入场景。
- M16：资产获取唯一入口（菜单判定+排除报告）；生成资产以程序化许可登记；M4/M38 产物经资产库同路可达。
- M36：生成器（房屋/植被/岩石）+ 质量门（生成与资产库模型放置前双过门）；碰撞体尺寸由网格包围盒派生。
- M14：玩法图生成与编译验证；奖励幂等（TD-015）在实玩中复验。
- M13：生成后诊断（五类）+ 授权批量修复单事务 + 复检；阈值入报告哈希。
- M15：生成世界在实时预览 Worker 中运行（E2E 实证）。
- M6 Runtime：持久化世界实玩全链（移动/交互/任务/奖励）。
- M38 前置段：脚本哈希登记与许可三状态供 M38 工具产物进世界时沿用同一治理语义。

## 技术债

- 新增 TD-032：世界生成延迟剖析（本 VM 浏览器负载下演示世界约 26s；剖析事务足迹检查、WAL 写入与编辑器同步开销；验收：生成耗时预算与分段计时报告，用户 PC 实测）。
- TD-031（M38 顺序泵）、TD-024（M4 队列）按审查 #15 定版维持 OPEN。
- 既有开放项不变：TD-004..009（M1/M3）、TD-010（HIGH，Windows 锁）、TD-011/012/014/016/017/018（NOT STARTED 测试集）、TD-019、TD-020/021、TD-022、TD-025（PARTIALLY CLOSED）、TD-028/029/030。详见 TECHNICAL_DEBT.md 与 P4 报告全清单。

## 已知限制

- LLM 规划 PARTIALLY VERIFIED：无所有者凭据，真实模型→Blueprint 端到端未验；规则规划器关键词覆盖有限（村庄/河流/桥/森林/山地/湖泊/任务/水晶/机关等中英文关键词），复杂空间语言需经 Agent 通道或手编 Blueprint。
- 世界为单场景、方形、≤1024m（Blueprint 上限）；多场景世界图与流式大世界不在 M5 范围（TD-007 关联）。
- 玩法模板为一条收集任务链（+可选拉杆/门）；更丰富玩法由 M14 编辑器图表达（M5 请求 M14，不自创逻辑系统）。
- 散布接地取足迹最高点：陡坡上植被下坡侧可能视觉悬空（在 M13 容差内；超 maxSlope 位置直接拒绝放置）。
- 生成延迟见 TD-032；GPU 渲染与 Windows 仍 NOT VERIFIED（全局边界，SwiftShader/TD-010）。
- 演示世界地形为丘陵预设；极端地形（峡谷/岛屿）生成已实现但未做完整实玩验收（校验层覆盖坡度/水位拒绝）。

## 待审查问题

1. M5 状态分开标注与证据类别是否接受（LLM 规划 PARTIALLY VERIFIED 的边界是否恰当）？
2. 规划-执行分离与单事务原子性设计是否满足审查 #15「真正串成系统」命题？
3. 商用排除语义（许可不明在任何模式永不放置、非商用资产仅非商用世界）是否接受？
4. 演示世界实玩链与 M15 预览证据是否足够支撑「可运行演示世界」验收？
5. TD-032（生成延迟）登记与验收标准是否恰当？
6. P4 是否可批准关闭、Phase 5 按 M26→M32→M8→M17 启动？
