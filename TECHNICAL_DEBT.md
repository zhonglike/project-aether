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
| TD-007 | 地形全图常驻内存；M26 已测 65²→513² 基线（网格 84.5KB→5.26MB、块构建 20→222ms、高度场 1→51ms、加载 56→565ms、帧 P95<0.1ms；docs/evidence/m26/perf-report.json terrainScale），流式进出未实现 | M1 | 大地图内存增长 | 明确标注实测边界（513² 实测可用） | 流式加载排期（基线供定容） | MEDIUM | OPEN（M26 基线已测，流式仍开放） |
| TD-008 | 地形色彩偏淡（雪线过低+环境光） | M1 | 视觉质量 | — | 调色：雪线按高度比例、splat 权重调优 | LOW | OPEN |
| TD-009 | M3 建筑为程序化盒体、道路无贴图、桥无拱形结构 | M3 | 视觉真实感 | 程序化生成 | M16 资产库接入后替换；道路贴图 M33 材质扩展 | LOW | OPEN |
| TD-010 | Windows 单写者 LockFileEx 未真机验证 | M0/M8 | Windows 并发保证未证 | M8 已交付 LockFileEx 持有器+验证夹具（tools/winlock/，W1–W5）+ fail-closed（未验证时并发分配拒绝）；Linux 路径已验证。**2026-12-05 windows-fix 5/6**：win32 永不尝试 mkfifo/python3-fcntl/flock（WL-T08）。**设计修正（桥接审查 #22 裁决，覆盖原简报 item 6）**：Windows 辅助进程**只持 OS LockFileEx 锁**，不执行 WAL 变更、不写权威状态（与 Linux 持锁写入不同）；初版「辅助进程执行 WAL 变更」草稿未提交即按裁决返工为 lock-only。定版：`tools/winlock/winlock-helper.ps1`（PowerShell + .NET FileStream.Lock；协议仅 READY 身份（pid+starttime）/ACQUIRE 绑定 epoch/STATUS attestation/RELEASE/QUIT）；TS Host 提交写意图并自校验 epoch，仅当辅助进程存活、attestation 一致、append 前后 fencing 全过时才自写 WAL；辅助进程死亡/断连立即丧失写资格（LOCK_LOST、无无锁回退）；wal-lock.ts win32 路径经 powershell 探活 spawn、机制 `win32-lockfile`，不可用时 `none-degraded` 且并发分配继续 fail-closed（build-export 门未动）；Linux 侧 mock 协议测试 WL-W01..W10（单 acquire/双竞争恰一胜/强杀失格零字节/IPC 断连/epoch 变更/PID 复用身份翻转/Host 崩溃无残留权威/并发提交线性化哈希链/辅助进程从不收到写操作）+ LOCK 套件全绿（证据 docs/evidence/windows-fix/）。PowerShell 脚本仅静态检查（本 VM 无 pwsh），真实管道同步 IO 与 LockFileEx 语义未证 | 所有者 PC 验证步骤：① `cd tools\winlock` ② `powershell -NoProfile -ExecutionPolicy Bypass -File .\run-winlock-tests.ps1`（W1 单 acquire+双竞争/W2 正常退出+强杀接管/W3 Host 崩溃+IPC 断连/W4 辅助进程崩溃失格+epoch 变更/W5 WAL 线性化哈希链+PID 复用/W6 Job Object 孤儿防护），回传 winlock-results.json ③ `node verify-winlock.mjs`（M8 分配持有器夹具）回传其结果（同名文件先改名保存）④ Windows 启动引擎后查 status `walLockMechanism` 应为 `win32-lockfile` 并回报；W1–W6 全绿+复审后才可关闭 | HIGH | OPEN（NOT VERIFIED；辅助进程 IMPLEMENTED，真机证据待所有者 PC） |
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
| TD-029 | OBJ MTL 材质参数不求值（导入仅警告，材质走默认）。影响模块：M38 前置段（modeling mesh-import）。风险等级：LOW——几何/UV 正常，材质保真度受限且明示。关闭条件：实现 MTL 解析（Kd/map_Kd 等）并补往返回归 | M38 | OBJ 材质保真 | 警告明示 | MTL 解析+回归 | LOW | OPEN |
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
