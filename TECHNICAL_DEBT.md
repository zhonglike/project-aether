# TECHNICAL_DEBT.md — 技术债务登记

格式：ID / 描述 / 影响模块 / 根因 / 用户影响 / 风险 / 临时方案 / 建议解法 / 优先级 / 状态。分级：CRITICAL/HIGH/MEDIUM/LOW。不删记录掩盖债务。

| ID | 描述 | 模块 | 风险 | 临时方案 | 建议解法 | 优先级 | 状态 |
|---|---|---|---|---|---|---|---|
| TD-001 | P0 文档为架构级定版，API 仅契约骨架，端点级 schema 待 M0 落地时细化 | M0 | 文档与实现漂移 | M0 实现时同步补全 API_REFERENCE | M0 验收含文档一致性检查 | MEDIUM | OPEN |
| TD-002 | headless 渲染验证依赖 SwiftShader 专用 Chrome 参数（--enable-unsafe-swiftshader） | M31/M32 | Chrome 升级可能改参数 | 参数记录于 TEST_RESULTS | M32 测试框架统一封装启动参数 | LOW | OPEN |
| TD-003 | 探针代码在 /tmp/aether-probe（临时盘），已复制关键件到 docs/evidence/p0/ | — | 临时盘文件丢失 | 证据已归档 | 无需处理 | LOW | CLOSED |
| TD-004 | 混合 LOD 相邻分块接缝未测（LOD1 邻 LOD4、四分块交汇不同 LOD） | M1 | 远景裂缝/法线突变 | 裙边遮盖 | 补混合 LOD 接缝测试（桥接 #2 非阻塞项） | MEDIUM | OPEN |
| TD-005 | 分块边界编辑双侧同步、卸载重载边界一致未专项测 | M1 | 边界高度不一致 | 共享边界顶点 | 补边界编辑测试 | MEDIUM | OPEN |
| TD-006 | 地形编辑后碰撞失效、角色跨分块移动、站立角色下地形变更未测 | M1/M6 | 穿透/卡住 | 高度场重建 | M6 角色测试时覆盖 | MEDIUM | OPEN |
| TD-007 | 地形全图常驻内存；M26 已测 65²→513² 基线（网格 84.5KB→5.26MB、块构建 20→222ms、高度场 1→51ms、加载 56→565ms、帧 P95<0.1ms；docs/evidence/m26/perf-report.json terrainScale），流式进出未实现。**G6 更新（2026-12-08）**：体素流式已实现并功能验证（16³ 区块半径 2/4/6=125/729/2197 驻留、派生内存 4.97/9.37/21.44MiB、卸载/重载逐字一致、预算耗尽不销毁、SIGKILL 恢复、M18/M28 精确恢复；VOX-05/06/07/14，docs/evidence/g6/）；但流式计时样本在本 VM 类别下全部 CONTAMINATED（M26 口径 32 次尝试无 VALID：availability 0.18–0.37 对 0.70 地板、pause 帧 1.67–30.0% 对 0.5% 预算、external 41.7–62.5%；全成本边界步结构性超暂停阈值+异步让出压低 availability+并行负载并存；预算切片档另有 r4/r6 松弛步界失败记录），按 G6_PLAN §10 与「无 VALID 不宣称关闭」口径保持 OPEN，缺口收窄为计时证据一项 | M1/G6 | 大地图内存增长（流式已解）；帧时无干净样本 | 流式实现+功能证据齐备，计时样本全量保留标注 | 安静负载或所有者 PC 复跑基线取得至少一档 VALID 后关闭（同 M26 口径、全尝试保留；见 docs/G6_REPORT.md TD-007 节与 TD-046(3)） | MEDIUM | OPEN（流式已实现+功能验证；缺 VALID 计时样本） |
| TD-008 | 地形色彩偏淡（雪线过低+环境光） | M1 | 视觉质量 | — | 调色：雪线按高度比例、splat 权重调优 | LOW | OPEN |
| TD-009 | M3 建筑为程序化盒体、道路无贴图、桥无拱形结构 | M3 | 视觉真实感 | 程序化生成 | M16 资产库接入后替换；道路贴图 M33 材质扩展 | LOW | OPEN |
| TD-010 | Windows 单写者 LockFileEx 未真机验证 | M0/M8 | Windows 并发保证未证 | M8 已交付 LockFileEx 持有器+验证夹具（tools/winlock/，W1–W5）+ fail-closed（未验证时并发分配拒绝）；Linux 路径已验证。**2026-12-05 windows-fix 5/6**：win32 永不尝试 mkfifo/python3-fcntl/flock（WL-T08）。**设计修正（桥接审查 #22 裁决，覆盖原简报 item 6）**：Windows 辅助进程**只持 OS LockFileEx 锁**，不执行 WAL 变更、不写权威状态（与 Linux 持锁写入不同）；初版「辅助进程执行 WAL 变更」草稿未提交即按裁决返工为 lock-only。定版：`tools/winlock/winlock-helper.ps1`（PowerShell + .NET FileStream.Lock；协议仅 READY 身份（pid+starttime）/ACQUIRE 绑定 epoch/STATUS attestation/RELEASE/QUIT）；TS Host 提交写意图并自校验 epoch，仅当辅助进程存活、attestation 一致、append 前后 fencing 全过时才自写 WAL；辅助进程死亡/断连立即丧失写资格（LOCK_LOST、无无锁回退）；wal-lock.ts win32 路径经 powershell 探活 spawn、机制 `win32-lockfile`，不可用时 `none-degraded` 且并发分配继续 fail-closed（build-export 门未动）；Linux 侧 mock 协议测试 WL-W01..W10（单 acquire/双竞争恰一胜/强杀失格零字节/IPC 断连/epoch 变更/PID 复用身份翻转/Host 崩溃无残留权威/并发提交线性化哈希链/辅助进程从不收到写操作）+ LOCK 套件全绿（证据 docs/evidence/windows-fix/）。PowerShell 脚本仅静态检查（本 VM 无 pwsh），真实管道同步 IO 与 LockFileEx 语义未证 | 所有者 PC 验证步骤：① `cd tools\winlock` ② `powershell -NoProfile -ExecutionPolicy Bypass -File .\run-winlock-tests.ps1`（W1 单 acquire+双竞争/W2 正常退出+强杀接管/W3 Host 崩溃+IPC 断连/W4 辅助进程崩溃失格+epoch 变更/W5 WAL 线性化哈希链+PID 复用/W6 Job Object 孤儿防护），回传 winlock-results.json ③ `node verify-winlock.mjs`（M8 分配持有器夹具）回传其结果（同名文件先改名保存）④ Windows 启动引擎后查 status `walLockMechanism` 应为 `win32-lockfile` 并回报；W1–W6 全绿+复审后才可关闭 | HIGH | **真机证据已齐，申请关闭待桥接 #52 裁决**：2026-12-09 tongyong（Windows Server 2025）W1–W6 全 PASS（PowerShell 套件 allPass + Node verify-winlock allPass）；第 4 步首跑 FAIL 抓出真机 bug（win32 管道无数字 fd 致传输降级 + 接管顺序 epoch 绑定缺陷），修复 dbd44cc（worker 线程异步桥）+0a6812a（epoch REBIND）+bafa5e6（夹具修复入库）后复验 PASS：status walLockMechanism=win32-lockfile、助手强杀后提交 AUTHORITY_LOCK_LOST 零字节、重开 epoch 1→2 哈希连续（证据 docs/evidence/td010/）；Linux 回归 engine-core 533/533（WL-W11/W12/W13 新增）。边界保留：权威 flock 仍 oxcl-fallback（与 WAL 锁为不同机制）、Windows 平台整体仍 EXPERIMENTAL、win-fixture F2/F6 PARTIAL | **#51 裁决（2026-12-17）：TD-010 CLOSED — Win32 WAL helper transport / rebind / fencing path（限定范围）；不含 Windows authority flock 等价、F6 睡眠恢复、F2 远程拒绝、Windows 全平台/GPU/窗口/音频 VERIFIED。** |
| TD-011 | M3 极端地形测试未补：陡坡/急弯/窄路/跨 LOD 分块道路、河流汇湖/穿路/穿桥/分块边缘、桥两端高差/坡面桥墩/连接角异常（桥接审查 #3 M3 行动项） | M3 | 边界地形下审计漏检/误检 | 现有 WB-T01..T10 常规地形覆盖 | 补极端地形 WB 测试集 | MEDIUM | CLOSED（M32：极端地形夹具 T80–T84；湖岸河道豁免修复真实 FP，阳性对照保留） |
| TD-012 | M3 空间审计器合法接触误报未专项测（桥墩-地面、建筑地基-地形、道路-桥梁合法接触不得判重叠）；大规模实体审计复杂度未测（现基线 318 实体） | M3 | 误报噪声/大世界审计变慢 | OBB SAT + 接近区豁免（桥引道 4m） | 补合法接触误报测试 + 实体规模性能测量 | MEDIUM | CLOSED（M32：合法接触零 FP T85；散布基底改世界 AABB 修 FP；支撑查找空间哈希，diagnoseScene 55.8s→1.1s@20k；规模证据 audit-scale.json） |
| TD-013 | M3 自动修复事务原子性 | M3 | 修复中途失败留半成品 | 一键修复改单事务（WorldPanel fixIssue→submitTransaction）；M9-T07 失败注入全回滚、M9-T08 Undo 恢复修复前状态逐字节 | 已闭环（M9 U5，2026-12-04） | MEDIUM | CLOSED |
| TD-014 | M6 生命周期边界未补：快速连续场景切换、sceneSwitch 中途失败半切换、restart 监听器/物理对象清理、暂停期 NPC/触发器/计时器全冻结专项断言（桥接审查 #3 M6 行动项） | M6 | 重复创建 Player/NPC、半切换状态 | RT-T08/T10 基础覆盖 | 补生命周期边界测试集 | MEDIUM | CLOSED（M32：T90–T93；NaN 碰撞容忍分支实测+非有限尺寸消毒） |
| TD-015 | M6 重复事件幂等未专项测：talk/pickup/questComplete 重复触发、已完成任务重复交互不重复发奖（现 pickup once + 任务状态机部分覆盖） | M6 | 重复发奖/重复副作用（M14 脚本化后风险放大） | once 标记 + 任务 complete 终态 | 补事件幂等测试；M14 执行预算/幂等策略前置 | MEDIUM | CLOSED（2026-12-04 M14：执行器 eventId 去重+适配器幂等键+运行时稳定 ID 派发与存档持久化；M14-T17/T30/T40/T41；seenEvents 有界 10000 已由 M14-T42 闭环（持久事件/持久键永不淘汰+随存档）） |
| TD-016 | M6 玩家物理边界未补：斜坡/台阶/窄门洞/低天花板/悬崖边缘、动态刚体堆叠/移动平台、站立地形被抬高/降低时碰撞更新（与 TD-006 关联）（桥接审查 #3 M6 行动项） | M6 | 穿透/悬空/陷入地面 | 扇形射线+扫掠钳制（CC-T01/T02） | 补玩家物理边界测试集 | MEDIUM | CLOSED（M32：T100–T105；天花板钳制+KCC 精确胶囊扫掠；移动平台机制不存在已声明） |
| TD-017 | M6 NPC 边界未补：寻路目标不可达/动态阻挡/场景切换后目标消失、追击中暂停-恢复-存档-读档（桥接审查 #3 M6 行动项） | M6 | NPC 卡死/状态不一致 | A* 无路径时停留（未专项断言） | 补 NPC 边界测试集 | LOW | CLOSED（M32：T110–T112；不可达直走穿墙/patchScene 导航重建/不可达冷却三修复） |
| TD-018 | M6 双 Player 实例同写一存档未处理：localStorage 后写覆盖先写，无跨实例协调 | M6 | 存档互相覆盖 | 单实例假设（桌面单窗口） | 评估 BroadcastChannel/存储事件协调或明确单实例声明 | LOW | NOT STARTED |
| TD-019 | flock-cli WAL 回退路径未做与 python-fcntl 同等级故障注入（shell 持锁父进程与 dd 等写入子进程关系未证，审查 #6 标 NOT VERIFIED） | M0 | 回退路径被误认为已验证等价 | PLATFORM_SUPPORT 显式标 NOT VERIFIED、不作受支持路径启用 | 补 T19 级故障注入（持锁父进程死亡/子进程写入时序/接管竞态）并复审后才可升级标注 | MEDIUM | NOT STARTED |
| TD-020 | M15 预览帧每帧发送全实体变换列表（PreviewFrame.entities 全量），大场景带宽/CPU 浪费。影响模块：M15 预览（packages/preview protocol/host-core buildFrame、编辑器 PreviewPanel 渲染）。触发条件：实体数百级以上场景开启预览并持续步进。风险等级：LOW——仅性能（帧序列化与传输开销随实体数线性增长，SwiftShader 下叠加帧延迟）；不影响数据完整性、权限与安全，稳定性影响限于预览帧率下降。临时规避：小场景足够（M15 实测 7 实体）；大场景可降低预览步进频率。关闭条件：增量帧（仅变化实体）+ 帧合并落地，并以 ≥500 实体场景预览测试验证帧体积/延迟预算 | M15 | 大场景预览帧延迟 | 小场景足够（实测 7 实体） | 增量帧（仅变化实体）+ 帧合并 | LOW | CLOSED（M26：协议 v2 精确 diff 增量帧+客户端合并；813 实体实测全帧 158571B→增量均值 1823B，节省 98.9%；M26-T10/T16+E2E） |
| TD-021 | M15 预览地形变更走保状态全量重载（checkpoint→load→restore），非地形增量 patch。影响模块：M15 预览（runtime patchScene fullReload 信号、preview host-core scenePatch）。触发条件：预览运行中编辑地形（笔刷/生成/导入）。风险等级：LOW——重载期间预览短暂中断（状态经 checkpoint 保留，M15-T12 覆盖）；不影响数据完整性（权威场景不经预览回写）、权限与安全。临时规避：保状态重载（玩家位姿/背包/脚本状态保留）。关闭条件：地形网格增量更新（高度场局部重建+碰撞局部刷新）落地，并以测试验证地形编辑不触发 fullReload 且状态保留 | M15 | 地形编辑时预览短暂重载 | checkpoint 保状态重载 | 地形网格增量更新（高度场局部重建） | LOW | CLOSED（M26：同拓扑增量补丁+玩家抬升防穿透；129² 实测 33ms vs 旧重载 73ms、状态保留；边界：拓扑变更仍走保状态重载、桥面高度不随地形重算） |
| TD-022 | Kenney/Quaternius 适配器目录为录制包索引样本（逐包许可声明），非实时目录同步。影响模块：M16 资产库（packages/asset-library adapters）。触发条件：用户搜索这两源的全量目录。风险等级：LOW——仅覆盖面（样本外资产搜不到）；不影响许可判定正确性（无证据一律隔离）、数据完整性与安全。临时规避：样本包可搜索下载，其余经本地导入+许可表单入库。关闭条件：接入站点目录同步（合规频率、逐项许可核实）并以真实目录回归搜索/下载/判定 | M16 | 两源目录覆盖不全 | 录制样本+本地导入 | 目录同步+真实目录回归 | LOW | OPEN |
| TD-023 | zip 资产包按单文件登记，未展开包内多文件逐项登记。影响模块：M16 资产库导入。触发条件：导入含多文件（模型+纹理+动画）的 zip 包。风险等级：LOW——包内文件不可单独引用/放置；不影响许可门控（整包按包许可判定）与数据完整性。临时规避：解包后逐文件导入（依赖经 availableFiles 报告）。关闭条件：导入展开多文件并逐文件登记依赖关系后回归。**2026-12-04 已关闭（M16-ACTION-02）**：受控解包（穿越/符号链接/重复/炸弹防护）+ 逐文件 staging 治理登记 + 包内依赖解析，测试 M16-T40..T46 与真实 ambientCG zip 实测（7 文件登记） | M16 | zip 包内文件不可单独引用 | 解包逐文件导入 | 展开登记+依赖回归 | LOW | CLOSED |
| TD-024 | M4 生成队列为进程内调度（packages/providers queue.ts：单进程并发上限+任务持久化+重启恢复语义），未做多 Host/多场景并发压测。**问题描述**：同一 Core Host 进程内多场景/多任务并发时，队列按进程内并发上限调度，任务间可能相互抢占 CPU 与 Provider 配额；多 Host 进程（多场景各一 Host）之间无跨进程配额协调。**影响范围**：M4 生成吞吐与公平性；不影响任务正确性（幂等键、状态机、恢复语义 M4-T04/T05 已测）、许可治理与数据完整性。**复现条件**：同进程并发提交 ≥2 个场景的长耗时生成任务并观察完成时序/抢占；或双 Host 同时跑生成任务观察 Provider 侧限流。**验收标准**：完成多场景并发生成压测（≥2 场景×并发上限任务），记录吞吐/尾延迟/抢占证据；据结果评估独立调度器（跨 Host 配额+公平队列）或维持现状并定版。风险等级：LOW | M4 | 队列进程内调度 | 重启恢复语义 | 并发压测评估 | LOW | OPEN（定义已按审查 #15 补全：问题/影响/复现/验收四要素齐全） |
| TD-025 | LOD 为顶点聚类简化（误差界=簇半径），非边折叠 QEM；LOD 视觉质量待真机评估。影响模块：M36（packages/modeling lod.ts）。风险等级：LOW——仅视觉质量/误差界保守性，不影响数据完整性与安全。关闭条件：QEM 简化落地并以误差/面数回归验证 | M36 | LOD 视觉质量 | 顶点聚类+误差界 | QEM 简化 | LOW | PARTIALLY CLOSED（M38 前置段：保边保缝聚类+表面/轮廓误差回归 M38-T07..T10；QEM 与真机视觉评估仍开放） |
| TD-026 | 质量套件自交/内部面检查对大网格（>50k 面）耗时未做预算测试（自交有空间哈希，内部面逐面射线 O(T²) 级）。影响模块：M36（quality.ts）。风险等级：LOW——生成器产物面数小；外部大 GLB 入库检查可能慢。关闭条件：大网格基准测试 + 射线加速结构（BVH）或采样策略定版 | M36 | 大网格质量检查耗时 | 生成器小面数 | BVH/采样+基准 | LOW | CLOSED（BVH 部分，M38 前置段）+ OPEN（M38-T11 计时稳定性，桥接 #30 A01：2026-12-07 基线 cb0ac45 与合并版 2c1c0a6 同环境全量对照，M38-T11 两边均 PASS、此前超预算未复现、无 M18 回归；负载下贴近 8000ms 预算的抖动未根除，不弱化断言） |
| TD-027 | GLB reader 仅导入第一个 mesh（多 mesh 给警告），非骨骼节点层级变换未烘焙进几何，外部 GLB 节点变换不计入质量分析。影响模块：M36（gltf.ts）。风险等级：LOW——本项目生成 GLB 为单 mesh；外部多 mesh GLB 的质量结论可能不完整（已警告）。关闭条件：多 mesh 合并 + 节点变换烘焙并回归 | M36 | 外部 GLB 分析完整性 | 警告明示 | 多 mesh 合并+变换烘焙 | LOW | CLOSED（M38 前置段：场景图遍历/TRS+matrix 烘焙/负缩放绕序/法线逆转置/strip·fan/多皮肤合并，M38-T12/T13；morph targets 与稀疏 accessor 显式 unsupported 警告） |
| TD-028 | Blender 适配器真实执行未验：本环境未安装 Blender，探测如实 unavailable；无头导出脚本（blender_export.py）与 CLI/文件交换路径已实现。影响模块：M38（external-tools registry blender）。风险等级：LOW——未安装时任务明确失败不拖垮编辑器；FBX 转换路径依赖此项。关闭条件：安装 Blender 后跑 export-glb 全链（治理+放置+导出）并补 E2E | M38 | Blender 真实执行未验 | 探测+文件交换路径 | 安装后全链验收 | LOW | OPEN |
| TD-029 | OBJ MTL 材质参数不求值（导入仅警告，材质走默认）。影响模块：M38 前置段（modeling mesh-import）。风险等级：LOW——几何/UV 正常，材质保真度受限且明示。关闭条件：实现 MTL 解析（Kd/map_Kd 等）并补往返回归。**2026-12-20 每日小更新已实现**：`parseMtl` 求值 Kd/d/Tr/Ke/Ns（Ns→roughness `sqrt(2/(Ns+2))`）/map_Kd（依赖图供图时登记 textures、source `mtl-import`），`parseObj`/`importModelBytes`/`gateModelBytes` 经 dependencies 传入 MTL 库；未供库/贴图仍具名警告走默认、未被 OBJ 引用的 MTL 材质不入表、畸形数值忽略不中断导入。验证：m38-quality 新增 TD-029 用例（含 GLB 往返保 baseColor/alpha/贴图）、modeling 全套 55/55、typecheck 干净。Ka/Ks/illum 与 map 选项无 MaterialSlot 对应项、仍不求值（明示，非静默） | M38 | OBJ 材质保真 | 警告明示 | MTL 解析+回归 | LOW | CLOSED（2026-12-20） |
| TD-030 | 第三方 MCP 服务器与真实远程 HTTP 工具端到端未验：本地 MCP 服务器与本地 HTTP 服务器已真实验证（local-real），远程批准门/HTTPS 强制已实现。影响模块：M38。风险等级：LOW——远程默认拒绝，不构成安全面。关闭条件：所有者提供端点/服务器+数据共享批准后跑验收并标注 remote-real 证据 | M38 | 远程/MCP 第三方未验 | 默认拒绝+本地验证 | 端点验收 | LOW | OPEN |
| TD-031 | M38 工具任务为单泵顺序调度（packages/external-tools service.ts pump()：一次只跑一个任务、按创建时间顺序、退避重试上限 30s）。**问题描述**：长任务阻塞后续任务（队头阻塞），无并发上限配置、无优先级/公平队列；与 TD-024（M4 生成队列进程内并发调度）是两套独立调度语义，审查 #15 定版暂不合并、各自登记。**影响范围**：M38 工具任务吞吐与交互延迟；不影响任务正确性（幂等/取消/恢复/回调去重已测）、治理链与数据完整性。**复现条件**：连续提交一个长耗时工具任务（如大文件转码）与一个短任务，短任务须等长任务结束。**验收标准**：评估有界并发泵（并发上限+同工具串行化可选）并以压测验证无状态竞态（任务状态机/治理导入/回调去重在并发下仍正确）；或与 TD-024 统一调度评估后定版。风险等级：LOW | M38 | 顺序泵队头阻塞 | 单泵顺序执行 | 有界并发泵评估 | LOW | OPEN |
| TD-032 | M5 世界生成延迟：演示世界（138 实体/267 命令）本机无浏览器负载约 2.4s、浏览器负载下约 26s（1.5 核 VM 实测）。**问题描述**：生成耗时随实体/命令数增长，瓶颈未剖析（候选：事务足迹冲突检查、WAL 写入、编辑器 /changes 同步与 SwiftShader 渲染争抢 CPU）。**影响范围**：世界生成交互延迟；不影响正确性（单事务原子、幂等、零污染已测）；IPC 已给生成/修复 300s 预算防超时失步。**复现条件**：编辑器打开场景时经面板生成演示世界并计时。**验收标准**：分段计时剖析（规划/资产/事务提交/同步）入生成报告或日志；以 ≥500 实体世界压测给出耗时预算；用户 PC 实测记录。风险等级：LOW | M5 | 生成延迟未剖析 | IPC 长预算 | 分段计时+压测 | LOW | CLOSED（M26：分段计时入生成报告；剖析定因 asset-sourcing 90%→纹理噪声每像素字符串键查找，位精确优化 5–8× + dry-run 改 opt-in；演示世界 7928→2285ms、842 实体世界 8664→2789ms（复用 1838ms）；浏览器 26s 定因为 CPU 争抢。用户 PC 实测归真机边界，见 M26_REPORT） |

## M26-ACTION-01 — Benchmark Load Contamination Control（审查 #19，非阻塞）

基准运行记录 CPU/可用内存/并行任务/采样窗口；结果分 VALID/CONTAMINATED/INVALID，超阈值标记污染不丢弃；固定预热/采样/次数/容差口径；保留全部样本；正式基准至少三次独立进程有效运行；容差阈值须有测量噪声依据。关闭前报告标注「受控环境下可复现，负载污染控制尚待加固」。状态：CLOSED（审查 #20 关闭；保留限制：宿主 CPU steal 未直接测量，后续改采样/阈值/指纹格式须更新 methodologyHash 并重新验证）。

## M32-ACTION-01 — Clean-Environment Matrix Timing Verification（审查 #21 新增，2026-12-05）

- 状态：EVIDENCE SUBMITTED（2026-12-05；关闭待桥接 #22 确认）。v1 两次安静重跑全 CONTAMINATED 的根因已定位：v1 门复用 perf-lab 可用率分类，测的是矩阵 runner 自身（availability 0.00），套件 CPU 被算作外部负载——对子进程套件永不可过。已实施 qa-matrix-v2-external-load：/proc/stat steal 门（<3%）+ 外部 CPU 份额门（套件树 cgroup 精确计量，/proc 轮询交叉校验；采样失败 INVALID）；阈值经标定 external <15%（安静带 ≤10.9%、双 burner 带 ≥24.9%，标定见 docs/evidence/m32/action01-calibration.md）。最终安静运行 7/7 VALID（matrix-report.json，sha256 f8f4c4a1…）；burner 正对照 7/7 CONTAMINATED（24.6–29.9%）。v1 两份 CONTAMINATED 报告与 10% 门标定运行全部保留。
- 内容：安静环境重跑七套件矩阵取 VALID 计时：每套件独立有效计时；环境指纹/CPU 可用率/内存/并行任务/执行时间/报告哈希齐全；正确性与计时分开记录；仍污染标 CONTAMINATED 不强行升级；不得靠提高超时/删测试/放宽断言过关；重跑出现正确性失败必须重开相关问题。
- 关闭条件：VALID 计时证据提交并经桥接确认（证据已提交，待 #22）。
- 附带发现：perf-lab M26-T11 单样本计时断言（patchMs<legacyReloadMs，~70ms 量级）在污染环境下失败一次、VALID 环境三次全过——判定负载敏感抖动非正确性回归；断言硬化（中位数采样）属 perf-lab 范围，已在标定文档 §6 标记待 #22 定夺，未在本行动项内改动。

## M26-ACTION-02 — Performance Assertion Hardening for M26-T11（审查 #22 新增，2026-12-05）

- 状态：EVIDENCE SUBMITTED（2026-12-05 M17 实施完成，关闭待桥接确认；M26-T11 性能结论在关闭前仍为条件可信）。
- 内容：区分功能不变量（污染下也必须成立）与性能预算（仅 VALID 环境裁决；污染结果保留但不入基线）。固定预热/采样窗口；报告 P50/P95/P99/max/样本数。禁止无限重试、剔除离群、放宽容差、降低目标。先核查 M26-T11 原断言是否实为正确性断言——若是，不得以污染为由豁免。
- 实施（提交 6723efc）：T11-A1..A4 功能不变量、A5 性能预算（核查结论：A5 非正确性断言，正确性由 A1-A4 承载，负载翻转分类成立）；硬化协议热身 2 + 交错测量 9/路径、P50 对 P50、ACTION-01 classifyRun 门、污染运行 append-only 记录（docs/evidence/m26/t11-runs.jsonl）、INVALID 即测试失败。证据：安静 VALID/pass（patch P50 42.84 < legacy 90.11）、双 burner CONTAMINATED/recorded-contaminated（不变量全绿）；详见 docs/evidence/m26/action02-hardening.md。
- 关闭条件：硬化方案实施 ✓ + VALID 环境证据 ✓ + 桥接确认（待）。


## TD-033 — M34 联机已知限制（2026-12-05 登记）

- 状态：OPEN（已文档化限制，非缺陷）。
- 内容：(1) 对话（talk）任务进度为会话态，服务器重启清零（拾取/开门经济由场景派生、重启一致）；(2) 会话结果缓存（幂等 outcome）为内存态 4096 FIFO，跨重启仅 M0 commandId 去重保障场景变更恰好一次；(3) 恢复会话化身重生于 PlayerStart（位置不持久化）；(4) 共享合作背包（无每玩家背包）；(5) 游戏碰撞为 AABB 近似（非 Rapier 复刻）；(6) 无 TLS/NAT 穿透/公共匹配——localhost/LAN 信任模型，端口不得公网暴露；(7) 一场景一房间，无跨场景会话。
- 关闭条件：按需逐项实施并补测试（talk 进度可经场景计数器持久化；TLS 需证书管理设计；NAT 需中继/打洞设计与真机证据）。

## TD-034 — M35 本地化/无障碍已知限制（2026-12-05 登记）

- 状态：OPEN（已文档化限制，非缺陷）。
- 内容：(1) AI 翻译 PARTIALLY VERIFIED——接口+审核队列已实现并测试，无 Provider 凭据故无真实 MT 产出经审；(2) RTL 布局镜像未验——dir 切换已实现、RTL 检测已测，无 RTL 语言包出厂；(3) 3D 视口非屏幕阅读器可玩（控件/面板/字幕区有标签与 live region）；(4) 编辑器部分键为 JSX 句子片段（抽取产物，渲染对等已测，翻译上下文可优化）；(5) 编辑器游戏表编辑为会话内生效+可导出，不回写捆绑 player JSON；(6) 后端诊断消息仍为中文数据串（编辑器外壳已本地化）；(7) 运行时不复验 locale 键（编辑器编译期警告+测试覆盖，运行时回退兜底）。
- 关闭条件：(1) 所有者凭据接入后跑真实 MT→审核→应用全链；(2) 出厂一个 RTL 语言包并做镜像布局 E2E；(4) 按面板重组键粒度并保持对等测试。

## TD-035 — M27 插件已知限制（2026-12-05 登记）

- 状态：OPEN（已文档化限制，非缺陷）。
- 内容：(1) 插件脚本节点在导出玩家/预览 Worker 无宿主桥——明确以 UNSUPPORTED_NODE 拒绝（不静默改变行为）；预览 Worker 桥接未实现；(2) 沙箱为进程级隔离（Node --permission+模块白名单），非内核/容器隔离，深度加固属 M29；(3) Windows 插件沙箱 NOT VERIFIED（待所有者 PC 真机）；(4) 原生/二进制插件不支持（仅 .mjs/.js）；(5) 插件按场景安装，无跨场景注册表；(6) 插件节点显示名不本地化（插件提供标题原样渲染）；(7) 插件面板为声明式描述符，无富 UI 渲染。
- 关闭条件：(1) 预览 Worker 桥接插件节点并补等价测试后关闭；(3) 所有者 PC 真机跑插件生命周期+安全矩阵子集后关闭。

## TD-036 — VN 视觉小说已知限制（2026-12-07 登记）

- 状态：OPEN（已文档化限制，非缺陷）。
- 内容：(1) 立绘透明提取要求纯白背景（边框洪泛键控），任意背景抠图不支持；(2) 陈屿仅单表情立绘（林汐已分层）；(3) 眨眼为两帧切换（绘制眼睑帧），非多帧眼睑动画；(4) 编辑器 VN 预览不渲染转场/粒子/影片/滤镜等呈现效果（播放器独有）；(5) BGM 循环点仅文件音轨支持，程序化环境循环无循环点；(6) 故事格式 v1 单故事包、无多故事合集；(7) 编辑器 VN 面板无故事文件导入 UI（载入示例/新建/导出包）；(8) Windows 便携包真实运行 NOT VERIFIED；Android APK 构建 NOT VERIFIED（生成环境无 SDK）；(9) 真机/GPU 性能 NOT VERIFIED（无头 Chrome 证据）。
- 关闭条件：(8) 所有者 PC 跑 Windows 便携包通关 + 有 SDK 机器构建 APK 并真机通关后关闭对应项；(4) 预览接入播放器呈现层或明确降级说明保留。

## TD-037 — M18 版本管理已知限制（2026-12-07 登记）

- 状态：OPEN（已文档化限制，非缺陷）。桥接 #31 部分关闭裁决（2026-12-07）：(2) 的「备份存储层内容寻址去重」子项关闭（BackupStore blob 内容寻址+引用保护+校验+安全 GC 已验）；以下子项保持 OPEN 并独立追踪——(2a) M18 快照 JSON 全量存储；(1) 跨场景原子恢复（逐场景 journal/trash/恢复点不等于原子事务，部分恢复继续报 ok:false，未来跨场景事务须单独设计验收）。
- 内容：(1) 多场景回滚逐场景 M0 提交、非跨场景单事务；中途失败已恢复场景保留，结果显式报告 restored/failed，恢复路径为 pre-rollback 版本再回滚；(2) 快照存场景全量副本、无增量/去重存储（M28 范围；资产字节内容寻址不重复）；(3) 资产逻辑名分组以 originalName 为准，无名资产以 assetId 为键（各自 v1）；(4) 编辑器 diff 仅对上一版，任意 from/to 走 CLI/API；(5) 后端 VERSION_FORMATS/VERSION_RULE 镜像 TS 注册表常量（同步风险；后端测试断言 engine/SDK/DB 与版本号规则字段，格式表仅展示）；(6) CLI 快照/回滚要求场景关闭（权威锁守卫），活场景走后端/编辑器；(7) Windows 真实路径未验（TD-010 家族）；真机/GPU NOT VERIFIED。
- 关闭条件：(1) 跨场景事务协调设计+故障注入验收后关闭；(2) M28 灾备落地时评估增量存储；(5) 后端改为读取 version-op info 输出后关闭。

## TD-038 — M28 灾备已知限制（2026-12-07 登记）

- 状态：OPEN（已文档化限制，非缺陷）。
- 内容：(1) 后端 restore-new 场景 id 冲突返回 409、无 id 重映射（CLI restore-new 到目录可用）；(2) checkpointed 模式复制窗口内宿主新提交可能使备份切点滞后于 checkpoint 时刻（切点经物化加载验证自洽、修订号入清单，属已文档化语义）；(3) 备份范围为项目目录，后端 SQLite 注册表（aether.db）不在备份内（restore-new 由端点重建注册行；整机级 DR 需另行备份 data 目录）；(4) Windows 真实路径 NOT VERIFIED（TD-010 家族）；(5) 备份加密与异地副本未实现（本地内容寻址存储）；(6) TD-037(2) 快照去重：M28 备份层已内容寻址去重，M18 快照存储仍全量 JSON 副本（体积小），(2) 部分关闭待桥接裁决确认。
- 关闭条件：(1) 场景 id 重映射设计（状态 id 改写与哈希重算路径）+ 故障注入验收后关闭；(3) 整机备份（含 DB 一致性快照）纳入范围后关闭；(4) 所有者 PC 真机跑备份/恢复全链后关闭。

## TD-039 — G3 骨骼动画已知限制（2026-12-07 登记）

- 状态：OPEN（已文档化限制，非缺陷）。
- 内容：(1) GPU 真机渲染 NOT VERIFIED（仅 SwiftShader 软件渲染证据）；(2) 状态机混合不覆盖 morph target 权重通道（直接片段模式经 Three mixer 播放）；(3) 根轨道取首个骨骼关节的平移通道，多皮肤多根轨道资产取首个检出轨道；(4) 无重定向/IK/叠加层（G3 范围外）；(5) 根运动驱动钳制 0.25–3× 为调参界，非物理根运动位移；(6) 编辑器预览根运动偏移累积（seek 复位），不影响权威场景。
- 关闭条件：(1) 所有者 PC 真机跑 G3 示例+性能基线后关闭；(2)(3) 后续动画增强模块实现并故障注入验收后关闭。

## TD-040 — G2 2D 管线已知限制（2026-12-07 登记）

- 状态：OPEN（已文档化限制，非缺陷）。
- 内容：(1) GPU 真机渲染 NOT VERIFIED（仅 SwiftShader 软件渲染证据）；(2) 会话静态集中的圆形静态碰撞体以其 AABB 边界近似（圆形移动体走真圆形碰撞）；(3) 渲染层以自有 FrameAnimator 镜像运行时帧动画（同一确定性模型、预览覆盖仅本地），属呈现重复非第二权威；(4) 范围外未宣称：2D 骨骼/网格变形、2D 光照/阴影、等距/六角 tilemap、物理关节、世界内文本渲染；(5) 编辑器变换 gizmo 仍为透视系，2D 实体定位经检查器/面板+平移缩放导航（本模块无正交 gizmo）。
- 关闭条件：(1) 所有者 PC 真机跑 G2 示例+性能基线后关闭；(2)(5) 后续 2D 增强模块实现并故障注入验收后关闭。

## TD-041 — G1 RPG 已知限制（2026-12-07 登记）

- 状态：OPEN（已文档化限制，非缺陷）。
- 内容：(1) GPU 真机渲染与真机帧率 NOT VERIFIED（仅 SwiftShader 软件渲染基线 avg 11.37ms/p95 61.3ms，含共享 VM 负载噪声）；(2) 单队长主导战斗模型，多人队伍战斗作者面超出队长模型未实现；(3) 无即时战斗、网格战术、制作/合成系统（G1 范围外）；(4) 编辑器对话编辑为每选项单效果，多效果对话经 JSON/Agent 作者（面板保结构不丢数据）；(5) RPG 状态为单人会话状态，不经 M34 联机同步（M34 回归通过，无 RPG 联机宣称）；(6) 账本上限 1000 条（ledgerPruned 计数），终态实例记录不设上限，长会话实例注册表单调增长（审计取舍）；(7) Windows/Android 真机跑导出 RPG 玩家 NOT VERIFIED。
- 关闭条件：(1)(7) 所有者 PC/真机跑 G1 示例+性能基线后关闭；(2)(4)(6) 后续 RPG 增强模块实现并故障注入验收后关闭；(3)(5) 立项后按模块门验收。

## TD-042 — G4 卡牌/桌游已知限制（2026-12-07 登记）

- 状态：OPEN（已文档化限制，非缺陷）。
- 内容：(1) 联网竞技已按 G13 集成口径验证（2026-12-08，G13 AC-T25：Ember Duel 全局在反作弊门下完成、服务端熵种子、伪造对手牌/重放意图零状态变化拒绝、58 次投影泄漏扫描零泄漏；AC-T01…T24 攻击矩阵覆盖种子不可预测与客户端篡改面）；仍 NOT VERIFIED：公网部署面（TLS/NAT/匹配/账号身份/跨服封禁，见 TD-047）、串通（collusion）与时序旁路的专项对抗未单独建模；竞技成熟度=LAN 宿主集成口径，不得表述为公网竞技成熟；(2) GPU 真机渲染与真机帧率 NOT VERIFIED（仅 SwiftShader 基线 avg 3.07ms/p95 11.1ms（终跑证据值；四跑 p95 11.1–64.5 随共享 VM 负载浮动），核心模拟 5312 actions/s，1.5 核 VM）；(3) 无触发器/响应窗/连锁/嵌套结算模型（v1 显式边界），无复制/变形效果；(4) 仅 2 人对局，回合序由 playerId 排序决定；(5) 公开日志/结算记录各上限 200 条（pruned 计数保留，完整审计靠 WAL/快照保留）；(6) admin 投影（含种子/RNG）仅限本地工具，未来网络层必须永不序列化给客户端（现靠约定+指南，无传输层强制）；(7) 示例平衡后手优势（p2 18/20 模拟胜），卡图为程序化示例美术；(8) Windows/Android 真机跑导出玩家 NOT VERIFIED。
- 关闭条件：(1) G13 集成+专项攻击测试通过后按竞技口径关闭；(2)(8) 所有者 PC/真机跑 G4 示例+性能基线后关闭；(3)(4) 后续卡牌增强模块设计触发/连锁模型并故障注入验收后关闭；(6) 联机模块以传输层强制（仅投影序列化）验收后关闭。

## TD-043 — G14 Agent Integration (MCP) 已知限制（2026-12-07 登记）

- 状态：OPEN（已文档化限制，非缺陷；成熟度 PARTIALLY VERIFIED）。
- 内容：(1) Codex / Claude Code 真实模型会话 NOT VERIFIED——VM 内两者均卡在账号登录（Codex HTTP 401、Claude Code "Not logged in"），登录属所有者凭据动作；配置层已验证（codex mcp list/get、claude mcp list/get 解析往返），协议层由官方 SDK 客户端等价验证（E2E 64/64）；DSH 已真实连通验证（读+授权写+审计）；(2) G14 故障注入修复前的 WAL 帧（无 baseRevision 命令写出的帧，哈希含 JSON 无法复现的 undefined 键）仍不可校验，此类场景恢复为 write-blocked CORRUPTED_RECORD，无自动修复（哈希输入不可逆）；修复后新帧可校验（回归测试覆盖）；(3) MCP 审计按 Agent 身份分链文件，同一身份多进程并发仍有小竞态窗（append 前重读尾部缩小但不消除），运维约定为每身份单进程；(4) MCP 权限边界只治理工具调用权限，同 OS 用户带 Shell 的 harness 进程可读用户文件，OS 级隔离待 M29（M27 进程隔离非 Agent 沙箱）；(5) 能力清单参数提取未表达 cards.startMatch 的 seats 来自 CardsSeat 组件（指南第 20 章已文档化，执行器深校验兜底）；(6) MCP 导入资产以 unverified 许可登记（隔离）：非商用导出可用，商用导出须人工经 librarySetLicense 记录真实许可后解锁。
- 关闭条件：(1) 所有者完成 Codex/Claude Code 登录后各跑一次读+授权写实连并留证据；(2) 场景迁移工具对受影响场景做快照重建后逐个关闭（无通用自动修复）；(3) 审计写入加跨进程文件锁并故障注入验收；(4) M29 沙箱验收后关闭；(5) 清单生成器支持组件派生参数标注后关闭。
- 桥接 #39 增补（2026-12-07 PASS WITH ACTIONS）：(7) **考试授权时间线**——固化考试期间权限快照、审计序号与授权变更时间，证明 DSH 考试操作未使用考试后新增的通配授权（考试开始/结束授权快照 + 变更审计作为独立证据保存）。收紧 (3) 关闭条件：须实现单实例强制锁/租约或事务化串行审计追加，**仅文档约定（每身份单进程）不算解决**。(2) 增补要求：保留原始损坏 WAL 与首次失败证据；经 M28 备份恢复路径重建（不允许直接丢弃 WAL）；重建前验证备份完整性；重建后验证场景哈希、审计链与权限墓碑；恢复失败时不得静默继续写入。(5) 增补：座位身份须由服务端 Actor/会话映射决定，不得由 MCP 调用者指定。存档：docs/reviews/G14_REVIEW_BRIDGE_039.md。

## TD-044 — G5 竞速已知限制（2026-12-07 登记）

- 状态：OPEN（已文档化限制，非缺陷）。
- 内容：(1) 联网竞速已按 G13 集成口径验证（2026-12-08，G13 AC-T26：Harbor Loop 全程在反作弊门下完成、伪造完赛声明/重放输入批/放大输入全部拒绝、名次服务端物理导出；移动审计在竞速规则集下以提高 maxSpeed 为准，默认步行规则集对车辆的 AC_SPEED 记录为预期行为）；仍 NOT VERIFIED：公网部署面（TD-047）与真机帧率（见 (2)）；竞技成熟度=LAN 宿主集成口径；(2) GPU 真机渲染与真机帧率 NOT VERIFIED（仅 SwiftShader 基线 avg 74.92ms/p95 131.4ms/132 draws，40 样本，软件渲染基线非性能通过；模拟步基线 Harbor 4 车 mean 3.584ms/step、p95 5.305ms 为 VM 纯模拟成本）；(3) 空气阻力为车辆模型常数（二次阻力、随质量缩放），非 VehicleTuning 字段——无阻力时 raycast 模型加速无界（探针实测约 165 m/s），调校面不含极速/阻力控制；(4) snapshot/restore 与不间断运行存在浮点级差异——Rapier 不暴露轮悬挂/转速内部状态、接触缓存不恢复，车身状态（位置/四元数/线角速度）精确恢复；同一快照双恢复同输入逐字一致（RACE-08），与不间断运行的逐字一致不宣称；(5) AI 驾驶员强度/拟人上限——纯追踪+刹车曲线+卡住倒车脱困，无防守/超车策略、无橡皮筋，skill 仅缩放目标速度/转向锐度/噪声；(6) 车辆与赛道美术为程序化低模（原语几何+斜接偏置墙），非 3A 资产；(7) 比赛事件日志上限 512 条（prunedEvents 计数保留）——事件日志为比赛日志非审计链，完整审计靠 M0 WAL/快照保留；(8) M0 submit 在大场景的摊销成本——executor.getState() 深克隆整个场景，会话读路径已以 revision 键缓存缓解（321 实体 Harbor 场景缓存前约 40ms/step），但每次 submit 仍付全场景克隆/校验成本，executor 层优化未做。
- 关闭条件：(1) G13 集成+专项攻击测试通过后按竞技口径关闭；(2) 所有者 PC/真机跑 G5 示例+性能基线后关闭；(3) 阻力升为 tuning 字段并故障注入验收后关闭；(4) 物理层暴露可恢复的轮/接触状态或等价确定性恢复方案验收后关闭；(5) 后续竞速增强模块实现策略层 AI 并验收后关闭；(8) executor 增量状态/校验优化落地并以大场景基准验收后关闭。
- **TD-044(4) 连续性验证结果（2026-12-08，桥接 #40 前置要求，tests/e2e-g5-continuity.mts，证据 docs/evidence/g5/continuity-prefix.json，修复前负结果原文保留）：权威结果不一致，升级登记。** 方法：路径 A 不间断 AI 驱动并录制逐字输入日志；路径 B 同一输入逐字回放、在两个快照点（第 1 圈中段、检查点通过后 5 步）snapshot+restore 后继续同一输入（开环主测）及 AI 闭环续跑（补充）。Harbor Loop（2946 步）与 Dune Sprint（2982 步）共 8 条恢复路径全部与路径 A 权威结果不一致：检查点事件步数偏移 ±1–9 步、圈速差 1–17 步、raceHash 全异；Dune S2 开环胜者翻转（A: ai-rune 2787 步胜；B: you 2785 步胜，ai-rune 2787 步第二）；双赛道 S1 开环恢复后在录制输入内未完赛（轨迹发散 157.5m/168.2m）。闭环续跑均完赛且胜者/名次不变，但圈速仍差 1–15 步。浮点偏差：恢复后由接触缓存丢失引起的微小差异经千步放大，最大位置偏差 Harbor 闭环 3.13m/开环 S2 0.71m（0.71m 已足以翻转检查点步）、Dune 闭环 9.45m，速度偏差最大 14.85 m/s（开环发散段 29.62 m/s），远超浮点带（0.10m/0.25 m/s）。定性：从零回放确定性（RACE-02/03）与同快照双恢复一致性（RACE-08）不受影响；**中途存档/恢复不保持权威结果连续性**——恢复改变圈速、且在接近的完赛差距下可改变胜负。此结果触发 HF-03（重启/恢复一致性）/HF-05 重新评估，须送桥接裁决；TD-044(4) 保持 OPEN 并升级为 G8 前置裁决项。关闭条件更新：实现权威结果保持型恢复（Rapier 世界级快照含接触图/轮状态序列化，或等价确定性恢复方案），且本连续性测试（tests/e2e-g5-continuity.mts）双赛道双快照点权威结果逐字一致后关闭；在此之前，单机竞速成熟度登记须注明「中途恢复不保证与不间断运行结果一致」。
- **TD-044(4) 修复与关闭（2026-12-08，G8 前置修复）**：方案 = Rapier 世界级快照恢复。PhysicsWorld.takePhysicsSnapshot() 保存 world.takeSnapshot() 字节（含接触图/暖启动流形/岛状态）与刚体/碰撞体句柄簿记；restorePhysicsSnapshot() 以 World.restoreSnapshot 还原整个世界（全部句柄先验后换，失败时活世界不动）；RaycastVehicle.rebind() 在恢复的刚体上重建车辆控制器（Rapier 0.21 控制器为 JS 层对象、每步输出由刚体状态重算，探针与连续性测试证实新鲜控制器逐字等价）。RacingSession.snapshot() 保存物理字节（base64，样本赛道约 123–140KB）+句柄簿记+会话边沿检测状态（inside/strandedSteps/cmdSeq/pendingControls）；restore() 校验恢复后车身状态与快照声明逐字相等，不符以 RACING_RESTORE_VEHICLE_STATE_MISMATCH 具名拒绝且活状态不动；无物理字节的旧快照走具名 legacy-rebuild 降级路径（session.lastRestoreMode 显式暴露，不宣称连续性）；存档切片 SHA-256 完整性不变，物理载荷 32MiB 上限为完整性校验前资源守卫。复测（tests/e2e-g5-continuity.mts，证据 docs/evidence/g5/continuity.json）：双赛道 × 双快照点 × 开环/闭环共 8 条恢复路径权威结果与不间断运行**逐字一致**（检查点事件步数、圈速、名次、胜者、raceHash 全等），最大位置/速度偏差均为 **0**（精确零，非容差内）。TD-044(4) 关闭。仍存边界：逐字等价以同一 Rapier 构建/同一平台为范围（跨 CPU/跨引擎构建的字节级确定性未验证）；legacy-rebuild 旧快照无连续性保证；物理字节伪造在重算切片哈希前提下由比赛状态校验+车身状态逐字校验兜底，不宣称抗伪造。TD-044 其余子项（1)(2)(3)(5)(6)(7)(8）保持 OPEN。

## TD-045 — G8 RTS/塔防已知限制（2026-12-08 登记）

- 状态：OPEN（已文档化限制，非缺陷）。
- 内容：(1) 联网竞技 NOT VERIFIED——G13-Core+G13-Detection 已交付（2026-12-08），但 RTS 竞技专项集成样本（命令意图门、战争迷雾裁剪、作弊客户端拒绝）尚未建立，竞技成熟度不得高于 G13 集成成熟度且不得借用 G4/G5 的集成证据；(2) GPU 真机渲染与真机帧率 NOT VERIFIED（仅 SwiftShader 基线 avg 105.47ms/p95 334.9ms/1013 draws，20 样本，软件渲染基线非性能通过；模拟步基线 100 存活敌人 CPU 中位 16.3ms/步、300 存活 59.8ms/步为 VM 纯模拟成本）；(3) M0 提交成本随比赛状态/场景规模线性增长——300 存活敌人步时主导项为 M0 管线提交（全状态哈希+delta/undo），非 session 模拟计算；增量哈希/数组元素级 delta 为后续专项，在此之前不宣称 60fps、不宣称 100–1000 单位寻路成熟；(4) 高级塔效 UNSUPPORTED——减速/溅射/连锁等效果未实现，塔为单体目标+等级表属性覆盖；(5) 大规模编队/编队寻路、战争迷雾、复杂经济（市场/贸易/科技树）、空军/海军不在范围、未宣称；(6) 塔/敌人/地图美术为程序化低模（原语几何），非 3A 资产；(7) session 事件日志在单场比赛内无上限（HUD 视图仅暴露最近 50 条）——事件日志为会话日志非审计链，完整审计靠 M0 WAL/快照保留，其增长不影响 WAL/审计/结算/M18/M28 数据；(8) 敌人分离为纵向硬间隔队列模型（侧向偏移仅影响渲染位置、不影响核心进度与索敌），无侧向绕行寻路，卡住脱困为有界窗口内忽略分离的策略，能力边界如实登记。
- 关闭条件：(1) G13 集成+专项攻击测试通过后按竞技口径关闭；(2) 所有者 PC/真机跑 G8 示例+性能基线后关闭；(3) executor 增量哈希/数组元素级 delta 优化落地并以 300 敌人档位基准验收后关闭；(4)(5) 后续 RTS 增强模块实现并故障注入验收后关闭；(7) 事件日志加上限+pruned 计数（类 racing 512 先例）并验收其不影响 WAL/审计/结算后关闭；(8) 编队级移动模型立项验收后关闭。
- 桥接 #43 增补（2026-12-08）：300 敌人规模性能登记为 **PARTIAL**（59.83ms/步不描述为 60Hz 达标）；(3) 关闭须含：分单位数量 M0 提交成本记录、命令校验/WAL/哈希/状态应用/事件广播/场景同步耗时分离、100/300/500/1000 规模测试、优化前后同输入权威结果/恢复/审计对拍，且优化不得绕过 M0/WAL/fsync/权限/哈希链；(7) 关闭须含：三类数据区分（权威 WAL/哈希链、回放输入事件、诊断日志）、回放裁剪以可验证快照为新起点、诊断轮转显式标记截断/归档、长跑/超大波次/异常退出/恢复续跑容量测试，不得静默丢弃结算或恢复所需事件。

## TD-046 — G6 体素流式已知限制（2026-12-08 登记）

- 状态：OPEN（已文档化限制，非缺陷）。
- 内容：(1) 联网竞技 NOT VERIFIED——G13-Core+G13-Detection 已交付（2026-12-08），但体素竞技专项集成样本（区块流式裁剪、编辑意图门、作弊客户端拒绝）尚未建立；单人流式与 M34 合作回归不升级此登记；(2) GPU 真机渲染与真机帧率 NOT VERIFIED（仅 SwiftShader 基线 Ember avg 5.98ms/p95 10.4ms/195 驻留区块/28 draws，57 样本，软件渲染基线非性能通过；Node 流式计时样本全为 CONTAMINATED 标注，见 TD-007 条）；(3) 流式计时证据缺口——本 VM 类别下无 VALID 帧时样本（M26 污染口径：availability 0.18–0.33 对 0.70 地板、pause 帧 3.75–14.58% 对 0.5% 预算；全成本步的边界重网格步结构性超暂停阈值、异步让出压低 availability、并行负载真实存在，三因素并存）；(4) 合并四边形 UV 拉伸——贪心合并的 UV 铺满图块图集格（拉伸非平铺），为顶点数取舍；逐块平铺需未合并面或着色器侧平铺；(5) appliedEdits 账本增长——每次已应用的会话编辑保留一条回执至世界终生（恰一次语义与目标重算的权威依据），长寿世界账本随编辑数线性增长；账本为权威状态非诊断日志，严禁静默裁剪；(6) 观察者飞行移动无方块碰撞——飞行控制穿块而过，无重力/碰撞玩家控制器（mine/place 射线目标正确）；(7) 网格数组为 JS 普通 number 数组——上传时转换，radius 6+ 下 GC 压力未优化（派生内存公式不含 JS 对象开销，已在基线登记）；(8) 跨构建字节确定性——生成为纯整数构造、Node↔浏览器双样本逐字相等已测，跨 CPU/跨引擎构建字节确定性未宣称；(9) 流体模拟/光照传播/红石类逻辑/方块物理/实体战斗/背包合成 UNSUPPORTED——水为静态透明块、无逐块光照模型、无电路与重力系统；(10) 样本美术为程序化生成（地形+图集），非 3A 资产。
- 关闭条件：(1) G13 集成+专项攻击测试通过后按竞技口径关闭；(2) 所有者 PC/真机跑 G6 示例+性能基线后关闭；(3) 安静负载或所有者 PC 复跑流式基线取得至少一档 VALID 计时样本（同 M26 口径、全尝试保留）后关闭，并同步 TD-007 裁决；(4) 着色器平铺或未合并面路径落地并以视觉回归验收后关闭；(5) 快照锚定回执压缩（保留恰一次语义跨恢复）落地并以长跑+恢复对拍验收后关闭，压缩不得静默丢弃恢复/结算所需回执；(6) 碰撞玩家控制器立项验收后关闭；(7) 类型数组+缓冲复用落地并以 radius 6 基准对拍（网格哈希不变）后关闭；(8) 跨 CPU/构建确定性矩阵实测后关闭；(9) 后续体素增强模块实现并故障注入验收后关闭。
- 桥接 #44 增补（2026-12-08）：TD-007 关闭须满足四项——保留原始样本/环境信息/负载指标/测试档位/有效性判定；VALID 满足 M26 availability、pause 帧预算与并行负载要求；达到预登记样本数与步界要求（不得只挑最快一次）；未取得有效样本档位继续 NOT VERIFIED。关闭 TD-007 只代表有效性能基线建立，不代表性能达标或 GPU 真机验证完成；全部 CONTAMINATED 样本与失败尝试保留、不得选择性删除；缺口不得在后续版本被遗忘或悄悄关闭。TD-046(8) 跨构建确定性须独立验证（同构造一致不替代）；派生网格缓存不得成为第二权威数据源。

## TD-048 — G10 音乐节奏已知限制（2026-12-08 登记，随 G10 验收送桥接 #46）

- 状态：OPEN（已文档化限制，非缺陷）。G10 单人运行时/自动演示/编辑器/HUD 按软件路径申请 VERIFIED；联网竞技节奏与 GPU 性能 NOT VERIFIED。
- 内容：(1) 联网/竞技节奏 NOT VERIFIED——G13 集成样本未做（竞技成熟度≤G13 集成成熟度，不得借用 G4/G5 的 AC-T25/T26 证据）；(2) 仅程序化合成音乐（musicKind='procedural-synth'，种子确定性合成）——录制音频谱面（MP3/WAV 对拍）不支持，不得冒充真人/商用音频；(3) 判定模型边界——无长按中段逐拍判定（hold-body ticks）、无雷/擦盘音符、无段内 BPM 渐变（ramp），长按仅头尾两段判定；(4) 输入延迟校准仅显式声明偏移（calibrationUs 登记入输入日志），设备实测触控/音频延迟校准流程 NOT VERIFIED；(5) 性能基线为共享 VM 数量级数据（RHY-16 validity=CONTAMINATED），判定重算与会话步耗时不作帧率/生产性能声明，sessionStep 每次 M0 提交付全场景哈希成本（executor 层优化未做，同 TD-044(8) 类）；(6) 编辑器谱面网格为半拍（500 milli-beat）粒度、长按固定 2 拍长度，更细粒度与可变长按编辑未做。
- 关闭条件：(1) G13 节奏集成样本（服务端重算判定+输入完整性+泄漏扫描）通过后按竞技口径关闭；(2) 录制音频谱面管线（音频资产许可登记+对拍数据模型）落地并验收后关闭；(3) 后续节奏增强模块设计中段判定/新音符类型并故障注入验收后关闭；(4) 真机延迟实测校准流程验收后关闭；(5) 所有者 PC 真机基线（VALID 样本）后关闭；(6) 编辑器网格粒度升级并 E2E 验收后关闭。

## TD-047 — G13 反作弊已知限制（2026-12-08 登记，桥接 #45 确认八项 OPEN）

- 状态：OPEN（已文档化限制，非缺陷）。G13-Detection 成熟度按 #45 登记为 **PARTIAL**（合成指标 20/20 检出、0/20 误封误踢仅为指定样本集结果，不得外推真实玩家环境；G13_REPORT 原「VERIFIED within synthetic metrics」申请被 #45 修正为 PARTIAL）。
- 内容：(1) 公网部署未验证——TLS/NAT/匹配/跨服封禁/账号身份均须单独验证；(2) 合成指标范围——真实玩家样本、预登记误报阈值、多场次与不同网络条件观察未做；(3) 无内核/ML 检测与观战延迟（设计内边界，非缺陷）；(4) 规则需重启会话生效、无热更新（不得宣称支持热更新）；(5) 证据文件线性增长、无轮转/容量治理；(6) 性能真机/并发未验证（共享 VM 数量级数据不作生产承载证明）；(7) 处置水位线语义（升级/降级/撤销/恢复）需明确；(8) 蜜罐仅辅助信号。
- 桥接 #45 强制行动 A–D：(A) 身份绑定核查——处置身份 `name:<name>` 须确认只是已认证身份展示别名而非权威身份，权威身份须绑服务器认证稳定主体，处理重名/改名/名称复用/会话轮换/重连/跨会话封禁关联，核查完成前不得宣传跨会话永久身份治理全面成熟；(B) 检测证据补强——保留合成结果不覆盖不删除，补真实玩家样本/预登记误报阈值/不同网络条件/多场次观察，单指标不永封；(C) 证据容量治理——未来归档/分层须保证权威审计证据不可静默删除、哈希链可验证、处罚与原始证据可关联、申诉可重建处罚依据、归档与访问行为可审计；(D) 公网与性能边界维持 NOT VERIFIED。
- 关闭条件：(1) 公网部署专项验证（TLS/NAT/匹配/跨服封禁/账号身份逐项证据）后关闭；(2) 真实玩家样本+预登记误报阈值+多场次观察+独立复核后按 Detection 口径关闭；(4) 规则热更新落地并以规则切换一致性验收后关闭；(5) 证据归档/分层治理落地并以完整性+申诉重建验收后关闭；(6) 真机并发压测后关闭；(7) 水位线语义文档化+恢复对拍验收后关闭；(A) 身份绑定核查报告+稳定主体绑定落地后关闭。TD-042(1)/TD-044(1) 收窄登记接受，原债务不删除不隐式关闭；TD-045(1)/TD-046(1) 维持 NOT VERIFIED。

## TD-049 — G15-A A1 原生地基已知限制（2026-12-08 登记，随 A1 验收送桥接 #48）

- 状态：OPEN（已文档化限制，非缺陷）。A1 只做工具链与 workspace 地基，不实现完整权威内核；A2–A5 逐级送审准入（#47）。
- 内容：(1) Windows/Android 原生构建 NOT VERIFIED——A1 仅 Linux 本机实测；Windows 验证路径为所有者 PC 装锁定工具链后构建+真机门，Android 为 SDK/NDK 锁定后 arm64 构建+最低启动，不得借用 Linux 证据；(2) winit 窗口未验证——VM 无显示环境，A1 走 headless 冒烟，窗口创建/呈现登记 NOT VERIFIED；(3) GPU NOT VERIFIED——软件冒烟经 SwiftShader Vulkan ICD（device_type=Cpu）建 device/queue 并清屏一帧，永不作 GPU 证据（HF-16）；VM 无系统 Vulkan ICD（apt 源在本机不可用，记录见 A1 报告）；(4) 产物字节级可复现——A2 已定位根因（rlib 成员名随机临时后缀，内容逐字节相同）并以 workspace profile（incremental=false+codegen-units=1）修复，CI 双 clean build 哈希相等；收窄为 dev 构型可复现、release 构型 A5 复验后关闭（证据 docs/evidence/g15a-a2/td049-repro-investigation.log）；(5) 依赖审计 1 条 allowed warning——paste 1.0.15 unmaintained（RUSTSEC-2024-0436，wgpu 依赖链传递引入，无修复版本）；cargo audit 本体 0.23.0 预编译版执行（源码安装 900s 超时失败记录保留）；(6) vendor 分发策略 A3 定版双通道（在线 bootstrap 按 lock 再生 / 离线 vendor tarball 随 Release 附件，文件名含 lock 哈希）；第三方许可证清单已生成（186 包，允许集 PASS）；tarball 解包→离线构建实测在 A5 发版门，实测后关闭；(7) 音频/文本 A2 尖峰续行（docs/g15a/A2_AUDIO_TEXT_SPIKE.md）：VM 无音频设备 cpal 枚举 NOT VERIFIED 待真机，CJK 字体离线覆盖已验、回退链必需，候选未定版；(8) 权威边界占位已于 A2 转真实测试全过（NAT-L1-10/41/42/43），本项关闭。
- 关闭条件：(1) Windows 真机门/A5 与 Android 最低启动证据后按平台口径关闭；(2) 真机窗口冒烟后关闭；(3) A5 真 GPU 报告后关闭；(4) release 构型双 clean build 哈希一致后关闭（dev 构型 A2 已达成）；(5) paste 上游修复或依赖链移除后关闭；(6) vendor 分发策略定版（Release 附件或缓存镜像）后关闭；(7) A2 尖峰定版后关闭；(8) A2 契约测试启用并全绿后关闭。

- A5 更新（2026-12-17，报告 docs/G15A_A5_REPORT.md）：(4) release 构型双 clean-build 字节可复现两次独立 PASS（§5 可复现配置、自有 crate 集 5 rlib 哈希逐字一致，证据 docs/evidence/g15a-a5/td049-4-release-repro.log，含前两次无效尝试失败记录）；(6) vendor tarball 离线通道实测两次 PASS（打包→干净目录解包→离线构建 exit 0，未对外发布，证据 td049-6-vendor-tarball.log）。(4)/(6) 关闭条件证据已齐，**申请桥接 #52 关闭，未自批 CLOSED**；(1)(2)(3)(5)(7) 不变（Windows/Android/窗口/GPU NOT VERIFIED、paste allowed warning、音频/文本真机项）。
- #51 更新（2026-12-17，存档 docs/reviews/G15A_A4_BRIDGE_051.md）：(3) 加载层 CLOSED（命令层 NOT PORTED/OPEN）；(2) 熵残余已实施+测试，IMPLEMENTED+TESTED 待 #52 关闭裁决。
- #52 更新（2026-12-17，存档 docs/reviews/G15A_A5_BRIDGE_052.md）：(4) **CLOSED**（release 双 clean-build 5 rlib SHA-256 逐字一致，保留哈希/日志/工具链记录，工具链变化重评）；(6) **CLOSED**（124MB vendor tarball 干净目录两次离线构建 exit 0；非公开分发许可、两项依赖许可仍 PENDING OWNER）；(1)(2)(3)(5)(7) 不变 OPEN。

## TD-050 — G15-A A2 协议对等登记差异与限制（2026-12-09 登记，随 A2 验收送桥接 #49）

- 状态：PARTIALLY CLOSED（2026-12-09 TD-050 修复子任务，报告 docs/G15A_TD050_REPORT.md）：(1) CLOSED、(2) CLOSED、(4) 定版永久 fail-closed 后 CLOSED；(3) 矩阵成文、移植项仍 OPEN；(7)(8) 维持 OPEN；新增残留 (9)。(5) CLOSED（2026-12-18 每日小更新：precondition 对象等值改 JS `JSON.stringify` 键序敏感形——aether-core-types 新增 `js_json_stringify`（下标键数值升序在前、其余插入序，Node 实测向量锁定），`js_json_equal` 不再用 canonical 排序形；core-types 24/24、authority 52+9、golden 4/4 全过）。(6) CLOSED（2026-12-17 每日小更新：checkpoint `createdAt` 与 lease `acquiredAt` 改写 ISO 8601 UTC 毫秒形，与 TS `toISOString()` 同形；共享格式化函数+已知向量单测，aether-authority 51+9 全过；元数据不入哈希、旧 `unix:<secs>` 值仍按不透明字符串可读）。
- #51 实施更新（2026-12-17）：(2) 熵残余 TS fail-closed 已实施+测试（删 `Math.random` fallback；单命令/事务/非 string/undo/redo 瞬时 `PERSISTENCE_FAULT`、零 WAL、不入账本、可重试、audit 事件；覆盖熵成功/失败/重试/幂等/重放/并发/SIGKILL 共 engine-core 17 例 + runtime 模板 1 例；td050 金标 t015–t020 熵步双侧逐字一致、旧 t001–t014 保留；迁移说明 docs/g15a/ENTROPY_FAILCLOSED_MIGRATION.md）。状态 IMPLEMENTED+TESTED；**#52 裁决 CLOSED — ENTROPY FAILURE SEMANTICS UNIFIED TO FAIL-CLOSED**（2026-12-17）。runtime 全量测试失败独立保留为 TD-051，不随本项关闭。编辑器 https/file:// 冒烟与导出 HTML file:// 冒烟 NOT VERIFIED（见迁移说明 §6）。
- A4 更新（2026-12-09，报告 docs/G15A_A4_REPORT.md，待桥接 #51 裁决）：(3) 加载层 LOAD GAP 已全移植关闭（676 项校验矩阵 + 37 例双侧逐字一致 + 拒绝零污染，VERIFIED 金标锁定口径；命令层深校验仍 NOT PORTED，独立租约前须评估）；(2) 熵失败残余：Rust 注入测试已补（fail-closed 具名拒绝），TS fallback 改 fail-closed 提案成文（docs/g15a/ENTROPY_FAILCLOSED_PROPOSAL.md），未改 TS，残余 OPEN 待裁定；(7)(8) 不变（Windows 真机证据未到、租约未批准）。
- 内容：(1) serde_json 浮点解析非正确舍入（1.5e-300 等差 1 ulp），权威 JSON 文本入口必须走 aether-core-types `parse_json`（JS 语义），禁止 serde_json::from_str/from_slice 进入权威路径【已关闭：入口全量审计（WAL/checkpoint/场景/金标/checkpoint_tool 全走 parse_json，grep 零命中）+ CI grep 守卫 + td050 浮点金标 62 向量/16 拒绝/23 位级；溢出文本 Value 域映射 Null 达成解析→canonical→哈希三一致】；(2) entity.create 缺 entityId 注入【已关闭：Rust 与 TS 同语义注入 UUID v4（非 string 触发、指纹按原始 params、WAL 存 canonical params、重放不重注入；OS 随机源 fail-closed，协议 §2.2 定版；td050 金标覆盖缺省/显式/重复/非 string/幂等/事务/重放/崩溃恢复）】；(3) 深校验矩阵限制【矩阵已成文 docs/g15a/DEEP_VALIDATION_MATRIX.md：Animator 全移植；SpriteRenderer/Camera2D/Collider2D/Tilemap/Rpg 四组件命令层具名拒绝；scene.setSetting rpg/cards 整包具名拒绝；**加载层五域（RPG/Cards/RTS/Voxel/Rhythm）+ Racing 深重算为 LOAD GAP，A3 独立租约前必须关闭或具名拒绝 fail-closed**】；(4) Value 域孤代理【定版永久 fail-closed 后关闭：文本 canonical 路径逐字保真（与 TS 同输出），Value 路径具名拒绝（废止旧 U+FFFD 静默替换），WAL 帧含孤代理判 CORRUPTED_RECORD；td050 金标 10 向量 + TS 编码帧向量锁定】；(5) precondition 对象等值键序不敏感【已关闭 2026-12-18：改键序敏感形与 TS 对齐，见状态行】；(6) checkpoint createdAt 写 `unix:{secs}`（元数据不入哈希）；(7) Windows fencing/Named Pipe 真机证据未到（win-fixture 待所有者 PC 回传），Q-04 口径下 Windows 原生独立形态 NOT VERIFIED；(8) 租约代码为协议对等实现，生产权威仍由 TS Core Host 持有，Rust 独立租约须 A3 另行批准；(9) 溢出算术残留（2026-12-09 新登记）：scene.incrementCounter 对溢出设置（Infinity）的后续步 TS 继续提交、Rust 以 not-a-number 拒绝；溢出步本身 canonical/哈希等价。关闭须 Value 域 Infinity 表示或命令层溢出具名拒绝（与 TS 兼容性提案一并评审）。
- 关闭条件：(1) 已达成（审计+CI 守卫+金标）；(2) 已达成（策略定版+金标）；(3) 随命令移植逐项关闭，加载层 LOAD GAP 关闭为 A3 租约前置；(4) 已达成（永久 fail-closed 登记，Value 域改 UTF-16 承载时重开）；(5) 金标覆盖键序敏感样本并对齐后关闭；(6) ISO 格式化落地后关闭；(7) win-fixture 真机结果回传并 PASS 后关闭；(8) A3 租约批准后按新口径登记；(9) 溢出语义定版+金标覆盖后关闭。

## TD-051 — runtime 全量测试失败独立债务（2026-12-17 登记，桥接 #52 强制行动）

- 状态：OPEN。A5 期间 runtime 全量两跑出现 rhythm-session 超时与 vitest RPC（Timeout calling "onTaskUpdate"）已知类失败，原始记录保留于 docs/G15A_A5_REPORT.md 失败记录与 docs/evidence/g15a-a5/。
- 根因/影响（待证）：无证据表明破坏 A5 三切片验收；RPC 类为并行负载下测试基础设施超时（历史同类：G10 runtime 143/143 但 exit 1）；rhythm-session 超时须区分基础设施负载与真实运行时问题，未定性前不宣称全绿。
- 2026-12-19 每日小更新进展：rhythm-session 类已定性为真实运行时读路径成本、非判定问题——`RhythmSession.world()` 每次 `play()` 深克隆整场景（谱面库+增长的判定日志），`tick()` 每 5ms tick 读数次，整曲 advance 付数千次整场景克隆；单跑即 47.2s（bot 10.1s/snapshot 续跑 17.0s/replay 17.6s，60s 上限），并行全量下必然超时。已按 racing/rpg 先例加 revision 键读缓存（restore 时失效，返回只读），同文件 8/8 过、测试时长 47.2s→5.2s、判定/play 哈希不变，新增 restore 覆盖已缓存会话的回归测试。RPC 类未动、全量回归确认未跑，TD-051 维持 OPEN。
- 2026-12-19 五天周期全量确认：runtime 全套件两跑均 exit 0（改动前 14 文件 145/145、Duration 62.85s；CardsSession 读缓存后 146/146、57.44s），rhythm-session 8/8、无 `onTaskUpdate` RPC 错误。rhythm 类全量确认达成；RPC 类两跑未复现但无根因修复证据，TD-051 维持 OPEN（仅 RPC 类）。同周期排查同类热点：CardsSession 为唯一未加 revision 读缓存的会话，已按先例修复（cards 文件 3.6s→0.57s，新增 import 覆盖已缓存会话回归测试）。报告 docs/FIVE_DAY_CYCLE_2026-12-19.md。
- 关闭条件：分别登记两类故障根因与影响范围；后续全量回归以修复证明关闭，不以单纯重试覆盖；发版门清单如实列示。

## Q-07 性能债务（2026-12-17，桥接 #52 保留 OPEN）

- Harbor 321 实体 CPU 帧全量构建 mean 18.651ms/p95 20.493ms，超 16.7ms 单 CPU 分量参考线（1.5 核 VM release，原始样本 docs/evidence/g15a-a5/perf-raw.json）；预登记 1080p GPU 帧 P95≤16.7ms 目标 NOT VERIFIED（无 GPU 主机不可评估，非达标亦非未达标证明）；L4 性能不得升级 VERIFIED。关闭须真 GPU 主机实测+CPU 分量优化证据。
