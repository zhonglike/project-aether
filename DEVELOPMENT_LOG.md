# DEVELOPMENT_LOG.md — 开发日志（时间序）

## 2026-12-09 G15-A A2

- 协调结构：4 名并行工（core-types/scene、authority、ipc+租约+win-fixture、TS 对照 harness）+ 协调者集成（checkpoint 模块、金标比较器、双向工具、缺陷修复）。
- 核心交付：21 命令执行器+WAL 四类损坏+租约 fencing+checkpoint 双向+Preview IPC+能力矩阵+漂移防护入金标 CI。
- 关键缺陷：serde_json 浮点解析 1-ulp 致金标 s094 哈希分叉→全权威入口改 JS 语义 parse_json 修复，96/96 全过（TD-050(1)）。
- TD-049(4) 根因定位（rlib 临时成员名随机）+profile 修复双构建相等；(8) 占位转真实测试关闭；vendor 策略成文；Q-05 尖峰续行。
- 失败保留：/tmp 满假失败、SIGKILL 就绪竞态、比较器字段对齐、CI 首跑 fmt 差异、pnpm 丢失重装。
- Windows 真机 NOT VERIFIED（win-fixture 待回传）。报告 docs/G15A_A2_REPORT.md，待桥接 #49。

## 2026-12-08 G15-A A1

- 设计基线：#47 裁定落 G15A_DESIGN §16/§14（R-11…R-14）+ GOLDEN/M0/PLATFORM 同步，提交 01cc29b。
- 工具链：rustup 官方源安装锁定 1.100.1（rustfmt/clippy），bootstrap 幂等复跑 OK；vendor 423MB 离线干净重建两次 OK。
- Workspace：native/ 15 crate + 依赖方向自动检查 PASS + 权威边界骨架（1 passed/3 ignored）+ SwiftShader 软件冒烟（device/queue+清屏，GPU NOT VERIFIED）+ cargo audit 0.23.0（1 allowed warning）。
- 失败保留：构建打断续跑、clippy 两修复、wgpu 0.20 API 修正、cargo-audit 源码安装超时、apt ICD 不可用、rlib 字节不可复现（TD-049(4)）。
- TS 零改动，manifest --check + engine-core 530/530。报告 docs/G15A_A1_REPORT.md，待桥接 #48。


## 2026-12-08 — G10 音乐节奏（2.3.0 模块 11，桥接 #45 批准启动）

- U1：engine-core 节奏核心——整数微秒逻辑时间轴、BigInt 有理拍→µs 半上舍入（Node↔浏览器逐字相等）、BPM 段/停顿段、tap/hold 头尾判定、包含式判定窗+早晚 delta、纯函数 judgeChart（音频时钟分离）、calibrationUs 校准、伪造深校验具名拒绝。rhythm 24/24。失败记录：双样本初版同轨重叠（生成器修复）。
- U2：6 条 rhythm.* M0 命令+加载校验+结算恰好一次（内容绑定 settlementId、加载重算拒伪造）；结算重算比较改键序规范化。31/31。
- U3（dbe10e4）：@aether/rhythm（双样本程序化合成音乐、种子 autoBot、HUD 视图、存档切片）+ runtime RhythmSession（有界节奏 M0 批量、snapshot 携带 pending、回放逐字一致）+ GameRuntime 接线。失败记录：逐 tick 提交 148s 改有界批量；快照恢复测试双喂输入修复（快照携带 pending，断言更强）；存档切片测试 horizon 忽略返回值修复。
- U4（6b98a4e）：E2E RHY-01…16 ALL PASS（158 断言）+ rhythmPlayHash 键序规范化修复（RHY-12/14 发现）；RHY-16 基线 CONTAMINATED（判定重算中位 0.08ms、会话步中位 0.82ms）。
- U5：玩家节奏 HUD+编辑器 RhythmPanel+双样本场景+RHY-17 浏览器 E2E。手动键盘段多轮诊断修复（失败记录全保留，见报告 #8）：帧量化打点→墙钟锚点打点；歌曲时钟 frameDt 滞后→墙钟追赶推进+自适应提交节奏；headless rAF 停滞→50ms 定时推进（rhythmTimerTick）；setup 延迟 miss 耗尽血量致 play 提前失败→手动 fixture 提高血量（输入路径测试，失败平衡由 RHY-02 覆盖）；CDP 按键自适应提前量最终 8 命中（6 Perfect）。跨运行时哈希逐字相等（Ember 0be21933bf8a…、Frost 2257f37f2c4f…）；截图缺陷（结算/判定重叠、shell HUD 杂项、编辑器面板折叠下方、结算面板半透明、血量负数显示）逐项修复复拍。
- U6（本提交）：指南第 26 章+索引、能力清单 rhythm 段与验证区 6 条（117 命令，--check 干净；重生同时修正主线反作弊检测登记为 PARTIALLY VERIFIED #45 口径）、MCP 目录重生（117 命令，mcp-server 23/23）、verify OK（28 文件；校验器补 rhythm/anticheat 错误码段）、RHY-18 登记断言（首跑 3 项 needle 措辞失败对齐后全过）、TD-048 登记、G10_REPORT、状态文件同步。回归：engine-core 530/530、runtime 143/143（exit 1 为 vitest RPC 已知类）、E2E g1–g6/g8/g13/g14/m34/vn 全 PASS（G6 三次 VOX-14 尝试超时零失败后 G6_VOX14_ATTEMPTS=1 复跑全过；VN 首跑缺 CHROME 重跑过；一次回归环死于运行时重启后重跑）。成熟度分开登记：单机节奏运行时/autoBot/编辑器创作/玩家 HUD VERIFIED（软件路径）；联网竞技节奏 NOT VERIFIED 待 G13 集成样本；GPU 真机 NOT VERIFIED；录制音频谱面/长按中段判定/雷擦盘/段内渐变 UNSUPPORTED。待桥接 #46 裁决；未推送、未发布。

## 2026-12-08 — G6 体素流式（2.3.0 模块 10，#43 条件启动）

- U1：engine-core 体素核心——16³ 区块无界网格、floorDiv 坐标（含负数精确往返）、整数噪声种子地形生成（Node↔浏览器逐字相等）、规范调色板压缩编解码（encode→decode→encode 逐字）、已编辑区块 seedFingerprint+SHA-256 校验和绑定、伪造记录加载拒绝、种子/版本/坐标具名拒绝零变化。失败记录：仓内无 U1 失败条目（套件绿灯交付）。
- U2：5 条 voxel.* M0 命令（setWorld 为 scene.admin；setBlock/setBlocks 原子批/clearChunkEdits/sessionStep 恰一次回执，commandId 幂等、拒绝哈希不变）+ runtime VoxelSession（固定步 1/60、半径+滞回流式、loadPerStep/meshBudget 切片、预算耗尽只推迟不销毁、飞行移动无碰撞、DDA 射线 mine/place、拒绝记录不吞、snapshot/restore 同哈希）+ 网格化（面剔除+跨区块邻居、贪心合并、边界编辑双侧 stale、流式单位面集与独立非流式参考逐字相等；UV 拉伸取舍登记）。失败记录：mcp-server 两项陈旧常量失败（protocol 硬编码 87 命令数、AI-12 清单哈希），U6 修复（见下）。
- U3：@aether/voxel（mine/place/reach 目标追踪恰一次结算+账本重算校验、HUD 视图模型、存档切片 SHA-256+深校验、确定性目标 autoBot）+ 双样本 Ember Isles（settled 320、mine 3/place 5）+ Frost Hollow 复用（settled 310、mine 3/place 3、零共享 id）。失败记录：仓内无 U3 失败条目（套件绿灯交付）。
- U4（e59df83）：E2E VOX-01…15+VOX-17 回归。三跑全记录（docs/evidence/g6/failures.md）：run1 16 断言失败（5 测试 bug + 1 真缺陷：VoxelSession 构造器丢 VOX_DUPLICATE_WORLD 具名码，已修+回归）；run2 VM 重启中断 + VOX-07 shim 孤儿写者 harness 缺陷（改进程组强杀+静默断言）；run3 全过 715 断言。VOX-17 中 vn 首跑失败为本 worktree 缺 player dist，补构建后 PASS。流式基线 r2/4/6=125/729/2197 驻留、派生内存 4.97/9.37/21.44MiB，计时全部 CONTAMINATED 标注保留。
- U5（609e924）：玩家体素 HUD（位置/流式读数/调色板/目标/目标面板/闩锁结算，仅渲染 HUD 视图）+autoBot='voxel'；编辑器 VoxelPanel 全经 M0（setBlock revision 1→2、非法草稿与 VOX_WORLD_ACTIVE 原文拒绝 revision 不变、重置保存 2→3）；浏览器 E2E 74 项检查 0 失败（双样本导出玩家结算、跨运行时 worldHash 逐字相等、SwiftShader 帧基线 avg 5.98ms/p95 10.4ms，GPU NOT VERIFIED）。
- U6（本提交）：指南第 24 章+索引、能力清单 voxel 段与验证区 6 条（111 命令/34 组件，--check 干净；单机/autoBot/编辑器/HUD VERIFIED、竞技与 GPU NOT VERIFIED，竞技措辞按 G8 模式避开正则误报）、MCP 目录重生（111 命令，sha256 f1e2a887…；protocol 命令数改读清单动态值、AI-12 哈希随重生更新，mcp-server 23/23）、verify-agent-guide OK（26 files；首跑 39 项未知 token，校验器补 voxel 段后通过）、VOX-15 收紧为显式登记断言后 E2E 复跑 668 项检查 0 失败、TD-046 登记、G6_REPORT、状态文件同步。**TD-007 结论：保持 OPEN，缺口收窄为计时证据**——U6 基线复跑（全成本+预算切片两档，尝试追加不删）最终 32 次尝试（r2 11/r4 11/r6 10）全部 CONTAMINATED 无 VALID（availability 0.18–0.37、pause 1.67–30.0%、external 41.7–62.5%；三重结构性原因：异步让出压低 availability、全成本边界步结构性超暂停阈值、并行负载并存；切片档另有 5 次松弛步界失败已登记未弱化；复跑中一次 VM 重启中断已记录续跑）。流式功能证据齐备（驻留精确、卸载/重载逐字一致、预算耗尽保数据、SIGKILL 恢复、M18/M28 精确恢复）；关闭路径=安静负载或所有者 PC 复跑取至少一档 VALID（TD-046(3)）；TD-026 保持 OPEN。成熟度分开登记：单机体素流式运行时/autoBot/编辑器创作/玩家 HUD VERIFIED（软件路径）；联网竞技 NOT VERIFIED 待 G13（竞技成熟度 ≤ G13 集成成熟度）；GPU 真机 NOT VERIFIED；流体/光照传播/红石/方块物理/实体战斗/背包合成/观察者碰撞 UNSUPPORTED。待桥接 #44 裁决；未推送、未发布。

## 2026-12-08 — G8 RTS/塔防基础（2.3.0 模块 9，桥接 #41 批准启动）

- U1（2ceacbf）：engine-core RTS 核心——RtsDatabase（网格地图/塔等级表/敌人/波次/经济）全量校验、4 向 A* 确定性 tie-break（f→h→格索引）、堵路规则 RTS_PATH_WOULD_BLOCK、实例注册表单一生命周期权威、经济账本恰一次结算、事件驱动步寻址时钟、伪造状态深校验（注册表唯一/终局一致/账本重算/基地血核算）。失败记录：类型形状对齐与浮点进度边界处理（进度为浮点累积，重寻路映射与卡住 epsilon 1e-6 按此设计）。
- U2（a315a5f）：12 条 rts.* M0 命令 + runtime RtsSession 固定步模拟（纵向队列分离、卡住 90/脱困 30、核心索敌、弹道延迟、重寻路、输入日志回放、snapshot/restore）。性能：初版 1097ms/步→revision 键缓存+空间桶剪枝后约 58ms/步（索敌规则不变）。
- U3（022a9fe）：@aether/rts（HUD 视图模型、存档切片 SHA-256+深校验、数据驱动 autoBot）+ 双样本 Ember Defense/Frost Line（零共享 id，均 autoBot 胜）。失败记录：样本场景约 60.5ms/步（M0 提交主导，后 RTS-15 量化）；序列化 -0 归一化防哈希不稳定。
- U4（8a936e0）：E2E RTS-01…17 首跑全绿（0 failures）；回归 G1/G2/G3/G4/G5/M34 PASS；VN 既有失败 merge-base 复现登记（未弱化）；RTS-17 竞技登记记 PENDING_U6。
- U5（7e07079）：编辑器 RtsPanel + 玩家 HUD + 浏览器 E2E RTS-18。截图目检发现四缺陷（射程环/相机/HUD 重叠类），两轮 E2E 修复后全过：双样本导出玩家胜且 matchHash 与 Node 逐字相等、编辑器 revision 证据、堵路与 RTS_MATCH_ACTIVE 拒绝原文。runtime 全套 104/105（CARD-13 负载超时，隔离复跑过）。
- U6（本提交）：指南第 23 章+索引、能力清单 rts 段与验证区 6 条成熟度登记（单机/autoBot/编辑器/HUD VERIFIED、竞技与 GPU NOT VERIFIED）、schema 同步、RTS-17 断言收紧为显式登记存在（守卫不弱化，G5 否定式文案误报教训以措辞规避）、TD-045 登记、G8_REPORT、状态文件同步。成熟度分开登记：单机 RTS/TD 运行时/autoBot/编辑器/HUD VERIFIED（软件路径）；联网竞技 NOT VERIFIED 待 G13（竞技成熟度 ≤ G13 集成成熟度）；GPU 真机 NOT VERIFIED；减速/溅射/编队/迷雾 UNSUPPORTED。残留 TD-045。待桥接 #43 裁决；未推送、未发布。

## 2026-12-08 — TD-044(4) 连续性修复（桥接 #40 前置，G8 门）

- 验证（55cf171）：tests/e2e-g5-continuity.mts 双赛道 8 条恢复路径权威结果全不一致（Dune S2 胜者翻转、最大偏差 168.18m），根因 restore 重建物理世界丢接触缓存；负结果证据保留 docs/evidence/g5/continuity-prefix.json。
- 探针：Rapier 0.21 World.takeSnapshot/restoreSnapshot 可用；世界快照+控制器 rebind 后 600 步逐字一致（偏差 0），旧重建路径同探针 15503 处不一致（探针有效性对照）。
- 修复：PhysicsWorld.takePhysicsSnapshot/restorePhysicsSnapshot（句柄全验后换、失败活世界不动、腐败字节具名拒绝）；RaycastVehicle.rebind；RacingSnapshot 增物理字节（base64）+句柄簿记+会话边沿状态；restore 校验车身状态与物理字节逐字相等（RACING_RESTORE_VEHICLE_STATE_MISMATCH 拒绝）；无物理字节旧快照走具名 legacy-rebuild（lastRestoreMode 暴露）；存档切片 SHA-256 不变、32MiB 上限前置守卫。
- 复测：连续性 8/8 逐字一致、最大位置/速度偏差精确 0；闭环框架修正为驾驶员 feed 阶段锁步推进（状态在快照步精确对齐，断言不变）。回归：physics 21/21、racing 18/18、runtime 会话 16/16、engine-core racing 61/61、e2e-g5-racing 291 检查全过、g1/g2/g3/m34 全过、g4 修复清单误报后全过（CARD-16 误报源于 G5 清单 "(unverified)" 字样，措辞修正、守卫不变）；engine-core 全套 375/377（2 例 TD-026 类 5s 超时，隔离复跑通过）。清单重生 --check 干净、指南验证 OK。TD-044(4) 关闭（其余子项 OPEN）。未推送、未发桥接，待父 Agent 送桥接 #41 后启动 G8。

## 2026-12-07 — G1 RPG（2.3.0 模块 3，分支 g1-rpg，待桥接 #35）

- U1 核心（8eacade）：engine-core rpg.ts——定义/实例分离、全局唯一 instanceId、单一所有权结算路径（create/transfer/terminate/split）、终态审计账本（qr-/bs- 结算标识、1000 条上限+pruned 计数）、纯函数 deriveStats（基础+成长→装备平加→装备百分比→状态百分比→钳制，最终属性永不落盘）、任务状态机、确定性回合战斗（mulberry32 随机态入组件、回合原子存档点、结算分离恰一次）；25 条 rpg.* M0 命令+深校验（component.set/entity.create/scene.setSetting/scene 加载）；engine-core 293/293。
- U2 @aether/rpg（843090d）：对话运行器（条件门控不可强选、效果映射 rpg.* 命令、NPC 只提意图）、敌人/NPC 意图 AI、存档切片 format 1（SHA-256 完整性+深校验拒绝损坏存档）、纯视图模型；11/11。失败记录：core 缺 giveGold/questProgress 效果已补；测试参数序修正。
- U3 运行时（ee69953）：RpgSession（进程内执行器、命令队列在途守卫、敌人接触开战、地面掉落拾取、reach/talk 进度）、GameRuntime RPG 分支（carry 先验后弃、存档切片全有全无、#33 A04 复验）；runtime 72/72。失败记录：pump 异步 IIFE 竞态堵死队列、setActor 空组件崩溃、存档切片漏账本——均已修+回归。
- U4 示例+E2E（a71beca）：Ember Village（村庄+野外、两任务链、Boss）+Frost Harbor 复用（零共享 id）+性能场景（60 NPC/20 敌人）；tests/e2e-g1-rpg.mts 覆盖 RPG-01…12、崩溃窗口（WAL 前/后注入）、M18/M28 恢复、双通关×2 哈希一致；ALL PASS。失败记录：SceneStore 未 create、断言正则对齐真实错误名、M28 资产 stage/publish、性能 40ms/step→修订键缓存 0.834ms/step。
- U5 玩家/编辑器（1c4ef46）：玩家 RPG UI（HUD/任务/对话/商店/战斗含结算按钮/背包装备/胜利横幅）+数据驱动 bot（autoBot='rpg'，双数据集通关）；编辑器 RpgPanel 全经 M0（zh/en 1490 键对等，玩家 game 125 键三语）；浏览器 E2E PASS（Ember Lv5/Frost Lv4 通关、性能基线 avg 11.37ms SwiftShader、面板编辑 revision 3→4）。浏览器发现三缺陷已修：two-d moveAabb 拐角穿透卡死（并集面脱困+回归）、RpgSession 触发器出生重叠反弹（进入边沿初始化+回归）、bot 对话 nodeId 跨对话误配（DialogueView 加 dialogueId）。
- U6 收官：能力清单重生（80 命令/30 组件，新增 rpg 段+schema 声明）、指南验证 OK（21 文件）、VN/G3/M34 回归 PASS、docs/G1_REPORT.md（#34 六项+RPG-01…12 逐条、失败记录 11 条）、TD-041 登记。未推送、未发桥接，待父 Agent 送桥接 #35。

## 2026-12-07 — G2 2D 管线（2.3.0 模块 2）

- U1+U2（5b006eb）：@aether/two-d 新包（坐标/相机/排序/精灵帧动画/tilemap/扫掠碰撞/平台控制器/输入闩锁，零 DOM/Three）；engine-core 2D 模型校验+6 组件+4 条 twod.* M0 命令（paintTiles 原子、component.set 深校验无旁路）；two-d 27/27（修复浮点尘埃致地板误判为墙，回归测试入仓）、engine-core 269/269。
- U3（f34bfa8）：runtime TwoDSession 确定性固定步长平台模拟（敌人巡逻/移动平台/触碰拾取/触发器/相机跟随/重生，物理参数驱动 G3 AnimatorRuntime 帧动画）；renderer TwoDRenderer 正交路径（精灵 UV 帧切换/合并 tilemap 几何/排序/缺纹理洋红占位+具名错误）；资产管线精灵表切片校验；播放器 2D 自动通关（autoBot platformer）；runtime 64/64、renderer 20/20、asset-pipeline 21/21。
- U4（0498375）：程序化原创素材（英雄/敌人/机器人精灵表+双 tileset，SHA 清单）与三场景（Meadow Dash 通关、Night Yard 复用、200×60+300 精灵性能场）；e2e-g2-twod ALL PASS（M0 原子拒绝/M18+M28 恢复精确/1000 与 300 u/s 穿隧止步/坐标往返精确/输入无残留/故障注入）。
- U5（3159658）：编辑器 2D 面板（绘制/图层/精灵表/相机，全经 M0，zh/en 70 键对等）；视口正交导航（滚轮缩放、Alt/中键平移）。
- U6：浏览器 E2E PASS（导出玩家通关、SwiftShader 性能基线 avg≈16–24ms/p95≈70–78ms 105 draws、编辑器面板绘制 revision 8→9）；修复 ImageBitmap 忽略 UNPACK_FLIP_Y 致纹理上下颠倒（解码期翻转）、播放器 syncScene 重叠堆积；G3 回归（animation 18/18+e2e-g3 ALL PASS）、M34 回归（multiplayer 28/28+e2e-m34 PASS）；指南第 18 章；能力清单重生（55 命令/26 组件）；报告 docs/G2_REPORT.md，残留 TD-040。待桥接 #33，未推送。

## 2026-12-07 — G3 骨骼动画（2.3.0 模块 1）

- U1–U4（98fbdfe）：@aether/animation（AnimatorRuntime 状态机/混合/根运动、inspectGltfAnimation 蒙皮校验、CPU 蒙皮数值证据）；engine-core Animator 组件+4 条 M0 命令；renderer SkeletalAnimator 每实体独立 SkeletonUtils 克隆+mixer（修预存「克隆不动画/共享骨骼」缺陷）；M2 导入蒙皮校验；运行时参数驱动+根运动驱动；原创程序化示例英雄（16 关节）+机器人（12 关节四足）可玩通关与复用场景；E2E 全过（M18 快照恢复+M28 备份恢复动画状态一致、故障注入显式错误、卸载零悬空）。
- U5–U6：编辑器动画面板（zh/en 键对等）；指南第 17 章；能力清单重生（51 命令/20 组件）+指南验证 OK；浏览器 E2E（导出玩家通关、24 角色 SwiftShader 性能基线 avg 23.93ms/p95 69.8ms、编辑器预览参数驱动 idle→walk→run）PASS；修复预览参数被权威同步覆盖、权威状态重复应用、seek 复位根运动偏移、PlayerStart 标记模型重复渲染、AnimationPanel toast 调用类型错误。报告 docs/G3_REPORT.md，残留 TD-039。待桥接 #32，未推送。

## 2026-12-03

- 19:09 用户语音概述项目：AI 能做出完整游戏（含打包）的系统；只提炼 AI 做游戏必需的 Unity 类能力、单独做成系统；网页 localhost 运行。
- 19:10 用户打预防针：本 Agent 是「第二人」，第一任因等 PowerShell 响应无限挂起、无超时、沉默卡死被换掉。确立铁律：所有等待带超时、卡住杀掉诊断、不许沉默、阶段汇报。
- 19:34–19:35 用户在旁聊「AI 游戏引擎开发」上传主计划（4431 行，M0–M38/P0–P8/PART 9–12），指令「看吧，然后做」。
- 全量阅读计划完成（分 6 段读完 4431 行）。计划自身指令：P0 架构审查先行，批准后才大规模实现。
- 环境实测：Node v24.22.1 / pnpm 12.25.1 / Python 3.12.3 / git 2.43.0 / ffmpeg 8.1.2 / SQLite 3.45.1；npm 与 PyPI 可达；Blender 未装；FastAPI 未装。
- 技术探针：pnpm 装 three@0.187.0 + rapier3d-compat@0.21.0 用 7.2s；Rapier WASM init+120 步 204ms、小球静止 y=1.000；Three.js WebGL2 headless 渲染（PBR+阴影）成功（需 --enable-unsafe-swiftshader --use-angle=swiftshader）。证据：docs/evidence/p0/。
- 建仓 ~/workspace/project-aether（git init），归档计划原文 docs/MASTER_PLAN_SOURCE.md。
- 写主文档集 22 份（docs/）+ 连续性文件集（根目录）+ 追溯矩阵（含去重结论与 8 项新识别缺失任务）。
- 出 P0 报告 docs/P0_REPORT.md，停等用户审查批准。
- 19:46 用户转达 ChatGPT 联合审查要求：提交完整 P0 报告（10 项：架构图/M0–M38 映射/83 条追溯/8 项新任务/可行性/风险/安全恢复/资源预算/测试验收/决策清单）+ 可检查的文档/代码结构/配置/证据；三项环境限制修正原则上认可但 P0 未通过；提交后暂停。
- 补齐审查材料：monorepo 脚手架（11 包 package.json/tsconfig、后端 pyproject+venv）并实测（pnpm 丢失后 13s 重装恢复、install 56s、esbuild allowBuilds 修复、typecheck 通过、fastapi 0.165.0）；架构图 PNG+Mermaid；MODULE_MAPPING、追溯矩阵重写（验收标准+验证方式）、RISK_ANALYSIS、SECURITY_AND_RECOVERY、RESOURCE_BUDGET、TEST_AND_ACCEPTANCE_PLAN、P0_DECISIONS、P0_FULL_REPORT。
- 19:58 ChatGPT 第一轮审查反馈：方向可接受、P0 未批准；5 项 REQUIRED FIX + 8 项附加验证。
- 处理：新增 COMMAND_PIPELINE（Core Host 单写者权威、writeSet 冲突、修订/事务/日志先行、Undo 逆命令）、RUNTIME_BOUNDARY（六系统边界、真实依赖图证据、export-manifest）；HOST_BRIDGE 安全扩展+威胁模型；导出优先级统一 Windows→Web→Linux→macOS→移动（ADR-011 取代 ADR-006，全文档对账）；M5/M7/M14 职责审计（NL 脚本归 M14、M7 纯编排、AI 翻译可选）；ADR-010/011 定版。依赖证据：pnpm why 实证 three 仅 renderer、react 仅 editor/editor-ui、engine-core 锁文件 importer 为 {}。
- 20:05 Round 2 审查反馈：FIX2/4/5 原则接受；FIX1 需正确性保证（原子性/readSet/安全 Undo/幂等权限竞态）、FIX3 需威胁场景验证，另 manifest 精修与测试规格要求。
- 处理：COMMAND_PIPELINE 重写（五步原子提交 WAL+fsync、ack 语义、写阻塞恢复态、readSet+preconditions 三条件 rebase、安全 Undo、commandId 去重与执行时权限复验）；新增 TEST_SPECS_COMMAND_PIPELINE（CP-T01…T30）；RUNTIME_BOUNDARY manifest 精修（runtime/dev 依赖、licenseManifest、兼容/能力/资产图/完整性/签名、包图验证）；HOST_BRIDGE T1–T9 场景+终止/撤销语义；SECURITY/RISK/追溯/映射/验收同步；ADR-010 强化+ADR-012 定版。
- 20:14 Round 2.1 审查：FIX2/4/5 与 Round 2 原则保持；命令管线十项硬化（权限线性化、服务端足迹、WAL 三分类、单权威锁、应用失败恢复、ack 语义、幂等键、检查点协议、确定性恢复、测试扩展）。
- 处理：COMMAND_PIPELINE 重写至 Round 2.1 版；TEST_SPECS 扩展 CP-T31…T64（保留 T01–T30）；ADR-012 更新、新增 ADR-013；P0_REVIEW_ROUND_2_1 逐项回应（全部测试标 specified）；追溯/映射/验收/安全文档同步；一致性检索清除旧 ack 语义与旧截断表述。
- 20:24 Round 2.2 最终关闭指令：六项修正（权限持久化、幂等终局、资产一致性、检查点世代、事务语义、IPC 安全）+ CP-T65…T78 + 一致性审计 + 汇总报告。
- 处理：COMMAND_PIPELINE 增补 §2 权限持久化/§8 终局与保留/§10 世代清单/§12 资产一致性/§13 事务语义/§14 IPC 安全；TEST_SPECS 新增 T65–T78（七字段）；ADR-014 新增；一致性审计 11 项全过（ack 语义/WAL 截断/测试 ID 无冲突/83 条追溯全在册）；P0_FINAL_REPORT 汇总（分类、不变量核查、限制、平台验证、M0 就绪评估：设计就绪待批准）。
- 20:30 P0 FINAL REVIEW — APPROVED。ChatGPT+项目所有者批准 P0 设计，M0 授权启动。P0 设计阶段正式关闭（不再扩写命令管线设计，除非实现阻塞或确证架构缺陷）。M0 目标：权威 TS 引擎核心、序列化/迁移、命令执行器、WAL 持久化与恢复、单写者 Core Host、后端集成；CP-T01…T78 全部实现并报告真实证据。
- 20:30–20:47 M0 实施完成：engine-core（场景/序列化/ECS/命令执行器/WAL/检查点世代/资产注册表）、Core Host（权威锁+认证 IPC）、FastAPI 后端（SQLite/投影/审计）、编辑器骨架。测试：engine-core 74/74、core-host 8/8、backend 3/3、editor e2e 12 断言全过；CP-T01…T78 全部实现并通过。基线：提交 p50 3.45ms/p95 6.08ms（fsync）、1000 记录恢复 77ms、检查点后 15ms、1000 实体序列化 8ms。报告 docs/M0_ACCEPTANCE_REPORT.md。进入 Phase 1（M30）。
- M30 完成：editor-ui 设计系统（深/浅主题 tokens、20+ 组件：按钮/输入/选择/滑杆/面板/分栏布局持久化/标签/树/菜单/弹窗/Toast/命令面板/状态栏、35 个原创 SVG 图标、zh/en i18n、快捷键注册表）；编辑器全界面迁移（层级树/检视器组件卡/工具栏/状态栏/命令面板 Ctrl+K/Ctrl+Z/Y/S/Delete）；构建通过、e2e 全过、截图 docs/evidence/m0/editor-m30.png。
- M2 完成：asset-pipeline（GLB/glTF/OBJ/STL/PNG/JPEG/WAV/MP3/OGG 魔数检测+逐格式验证给具体拒绝原因+网格/图像/音频元数据+内容哈希去重+缺失依赖报告+批量导入+目录热重载+缩略图：图片真缩放/波形 SVG/模型 bounds 预览，3D 渲染缩略图随 M31）；Core Host 新增 importAsset/listAssets/assetBytes/assetThumbnail IPC；后端 4 条资产路由；编辑器资产面板（导入/缩略图/元数据/放置到实体）。测试：pipeline 19/19、M2 E2E 全过（导入→放置→关闭→重开持久）、engine-core 74/74 回归、core-host 回归、backend 3/3。engine-core AssetRegistry 新增 list()/read()。
- M31 完成（PARTIALLY VERIFIED）：renderer（IRenderBackend + Three WebGL2：场景同步/层级/GLB 加载/PBR 预设/三类光源+软阴影/ACES+环境光照/拾取/截图/性能计数/能力诚实标注：光追与 DLSS 类升级明确 unsupported）；编辑器 3D 视口（轨道相机/点击拾取/实时统计/深链 ?project&scene）；physics（Rapier 60Hz 固定步/场景建体/碰撞事件/射线/角色控制器：重力/地面/墙面滑动/跳跃）；animation（GLTF 播放 + 状态机）；runtime（音频总线/3D 声源/混响、NPC 感知/A* 导航/FSM/行为树/效用 AI、10 类模板、游戏 UI 模型）。证据：docs/evidence/m31/editor-viewport-3.png（金属反射/阴影/自发光/GLB 立方体）；测试 physics 5/5、runtime 11/11、renderer 3/3；e2e 回归全过。未验证：WebGPU/光追（待用户 PC）、音频真实播放（待浏览器实测）、骨骼动画混合细节（无带动画 GLB 样本）。
- M33 完成：场景级 PBR 材质（scene.settings.materials 走命令管线）+ 材质编辑器（参数/贴图槽/实时球体预览/应用到实体）+ Shader Graph（11 节点/拓扑编译/环检测/GLSL 注入/图级+GLSL 级诊断定位到节点）+ 材质导入导出 + 程序化 AI 材质生成（锈蚀/霓虹/熔岩等关键词）。测试：renderer 12/12、M33 E2E 全过（编辑→Undo/Redo→关闭→重开字节一致）；截图对比 docs/evidence/m33/（锈蚀噪声图真实渲染）。Phase 1 全部完成，P1 报告 docs/P1_REPORT.md，停等审查。
- P1 有条件批准（2026-12-03 21:09，用户+ChatGPT）：M30/M2/M33 接受，M31 保持 PARTIALLY VERIFIED，Phase 2 授权。修正要求：RC-P1-01 单写者锁须以证据证明或升级 OS 级锁；RC-P1-02 M3=World Builder（非脚本系统，M14 才是 Visual Scripting），已更正 P1 报告 §7（其余文档本就正确）；RC-P1-03 维持 M31 能力边界并澄清 M31/M6 分工。P2 报告须含测试 ID/命令/失败证据、真实截图、可复现项目状态、地形/道路/河流/湖泊/桥梁/地形感知放置、运行时启动与玩家交互、存档恢复、性能测量（标注环境）、M0/M2 回归证据。
- PART 13 下达（2026-12-03 21:15）：自主持续开发 + 每单元 A–F 验证门 + Chrome ChatGPT 审查桥（对话「AI游戏引擎功能规划」）。已写入 AGENTS.md。审查桥首条消息已发出（PART 13 采纳 + P1 状态 + 三个审查问题），等 ChatGPT 回复后存档 docs/reviews/ 并执行修正。Phase 2 继续：RC-P1-01 → M1 → M3 → M6 → P2 停。
- RC-P1-01 完成（2026-12-03 21:28）：内核 flock + 双层 fencing 校验；LOCK-T01..T06 全过；修复 flock+rename inode 缺陷（验证中实测发现）。RC-P1-02/03 已完成。进入 M1 地形系统。

## 2026-12-03 21:55 M1 地形 VERIFIED
- 场景格式 v2（TerrainGrid 分块存储 + v1 稀疏迁移）；程序化生成 6 预设 + 热侵蚀 + splat 多层材质 + 描述生成（关键词规则，真实 LLM 规划属 M5）；笔刷/涂抹/河道/道路整平/湖盆命令全部走 M0 命令管线（可 Undo/恢复/冲突检测）。
- 分块几何（共享边界顶点无接缝 + 裙边 + LOD 1/2/4/8）、Rapier 高度场碰撞、散布（树/岩/灌木图元，贴地校验）、高度图 PNG16/JSON 导入导出、编辑器地形面板 + 视口笔刷。
- 证据：TER 15/15、TER-P 2/2、e2e-terrain、IT-01、三视角截图 docs/evidence/m1/。已知限制：流式加载为分块+LOD 全图常驻（超大世界流式进出未做）；地形色彩偏淡（雪线+环境光，后续调色）。

## 2026-12-03 22:05 桥接审查 #2：RC-P1-01 BLOCKED、M1 PASS WITH ACTIONS
- 审查 #2（docs/reviews/P1_REVIEW_BRIDGE_002.md）：单元 A 暂不通过——L11 叙述（SIGSTOP→锁丢失）与 Linux flock 语义冲突（SIGSTOP 不释放 flock），且 fencing 检查与 WAL append 的原子性未证（TOCTOU）。单元 B（M1）PASS WITH ACTIONS：混合 LOD 接缝、四分块交汇、边界编辑双侧同步、碰撞失效、跨分块移动、站立角色下地形变更、大世界性能、257×257 规模文档为非阻塞债务。M3 获准开发，权威集成验收待锁安全闭环。

## 2026-12-03 22:10 RC-P1-01 整改（待桥接 #3 复审）
- L11 语义纠正：LOCK-T13 以 /proc/locks 证据证明 SIGSTOP 期间 flock 仍持有（inode 匹配）、B 被拒 exit 3、SIGCONT 后 A 正常写、SIGKILL 才释放；T11 重述为「暂停期间锁持有者（watchdog）被杀→接管→僵尸写被拒」。
- fencing 原子性：SceneStore.append 改为 append 前后双检；后检失败回滚自身帧（无外部续写时）或抛 WAL_EXTERNAL_CHANGE；WalWriter.append 前 fstat 校验 size==offset 检测外部写入；Host 遇 WAL_EXTERNAL_CHANGE 以 exit 4 清洁重启。LOCK-T14 竞态注入（写后 fsync 前杀锁持有者）→ A 不 ACK、最终恰好一次提交。
- 短写：LOCK-T09 增 stateHash 断言（恢复与崩溃前逐字节一致）；后端+Host 同时死亡重启→单权威 epoch+1（backend 5/5）。论证文档 docs/RC-P1-01_FENCING_CHAIN.md。core-host 22/22。

## 2026-12-03 22:20 M3 世界构建 VERIFIED
- 组件 Road/River/Bridge/Building/WaterBody；world-plan（道路剖面坡度限制、河流水位、桥墩、城镇规划）；world-audit 空间质量检测器（BUILDING_FLOATING/BURIED/UNEVEN_PAD/OVERLAP、DOOR_BLOCKED、ROAD_STEEP/PIERCE/TILT、RIVER_OVERFLOW/UPHILL/DRY、BRIDGE_END_*/PIER_BURIED、LAKE_OVERFLOW、OBJECT_FLOATING/BURIED、VEGETATION_IN_BUILDING；每项含对象ID/类型/严重度/坐标/关联/依据/修复建议）。
- 命令 world.buildRoad/buildRiver/buildLake/buildBridge/placeBuilding/generateTown 全部走 M0 命令管线（确定性、terrainRegion 足迹、Undo/恢复）。地形原语修复：flattenPath 坡度限制剖面、carveChannel 单调河床+强制通顺、flattenRect 分数边界 bug（原静默无效）。
- 渲染 world-mesh（道路贴地带/河流水面/湖面/桥面+栏杆+落地桥墩/建筑地基+墙+双坡顶+门窗）；桥面静态碰撞（WB-P01 球体静置桥面）；编辑器「世界」面板 + 视口路径点选工具 + 审计一键修复。
- 证据：WB-T01..T10 10/10（含 WB-T09=IT-02）、WB-P01、e2e-world PASS（城镇6建筑+河流+桥+路→审计0问题→注入悬空建筑被检出含依据/修复建议→删除重放修复→Undo/Redo→重开哈希一致）、三视角截图 docs/evidence/m3/（318 entities，SwiftShader 52-58fps）。
- 全量回归：engine-core 84、terrain 15、asset-pipeline 19、physics 8、runtime 11、renderer 12、core-host 22、backend 5；e2e-editor/assets/materials/terrain/world + IT-01 全 PASS。
- 限制：建筑程序化盒体（M16 后替换真实资产）；道路纯色无贴图；桥无拱形/缆索；地形色彩偏淡（M1 遗留调色项）。

## 2026-12-03 22:35 M6 游戏运行时 VERIFIED + IT-03/IT-04 PASS
- 组件：PlayerStart/Interactable/Item/Npc/Quest/Trigger 注册入场景格式。运行时组装（packages/runtime）：InputMap/InputSource/ScriptedInput（动作映射，脚本输入驱动自动化实玩）、PlayerController（组合 M31 CharacterController：一/三人称相机、疾跑、跳跃、动画状态 idle/walk/run/jump/fall、第三人称相机墙体回收）、GameState（背包/任务 collect·reach·talk/标记，版本化存档与编辑器状态隔离）、NpcAgent（NavGrid A*+Perception+FSM：巡逻→追击→返回→对话，地形贴高）、GameRuntime（固定步进、交互拾取、触发器、场景切换、暂停/重启、存档槽、程序化音效路由）。
- Player 外壳（apps/player）：独立 Vite 构建（5MB 包），静态托管即可玩（无编辑器/后端/Vite dev 依赖）；HUD（任务追踪/背包/交互提示/暂停菜单/存读档）；内置双场景 JSON（河畔小镇→对岸）。
- 集成发现并修复两个真实缺陷：① Rapier 高度场射线在顶点线（z=-4.6e-18）漏检 → 角色扇形射线+扫掠地面钳制（CC-T01/T02）；② 桥面碰撞体注册缺 entityId → 射线识别失败致过桥坠落（物理碰撞本身正常，WB-P01 未暴露）→ 补齐注册。另修复 engine-core store.ts exactOptionalPropertyTypes 类型错误（fenceCheck）。
- 证据：RT-T01..T12（runtime 23/23）、CC-T01/T02（physics 10/10）、IT03_PASS（过桥 minY 9.06 > 桥面 8.16）、IT04_PASS（存档→重启→读档→场景切换→继续收集）、docs/evidence/m6/player-auto.png（独立外壳自动实玩：拾取水晶、任务 1/3、背包更新）。
- 全量回归：engine-core 84、terrain 15、asset-pipeline 19、physics 10、runtime 23、renderer 12、core-host 22、backend 5；e2e 五件套+IT-01+IT-03/04 全 PASS。LOCK-T14 在全套并行负载下偶发失败一次（单独重跑通过），竞态测试时序敏感，已记录 KI-2026-12-03-D，未弱化断言。
- 限制：胶囊化身（骨骼动画待 GLTF 资产）；程序化提示音（真实音频待 M16）；NPC 2D 网格导航。

## 2026-12-04 07:14 P2 桥接审查 #3（所有者指示问 GPT）

- 所有者 07:08 指示「P2 让我看干嘛，去问 GPT」：桥接为本次审查重开，07:11 发出第 3 条（P2 报告+RC-P1-01 整改+M3/M6 证据），07:14 收到回复，存档 docs/reviews/P2_REVIEW_BRIDGE_003.md。
- 裁决：M3/M6 PASS WITH ACTIONS；RC-P1-01 维持 BLOCKED（L11 修正 PASS；剩余线性化证明、WAL 互斥、LOCK-T14 根因、Windows 声明）；P2 BLOCKED，暂不批准进入 Phase 3。
- 整改清单 P2-R1..R5 已入 NEXT_ACTIONS；LOCK-T14 标记 FLAKY/INVESTIGATING。Phase 3 顺序与架构约束获认可，暂不启动。

## 2026-12-04 P2 整改 R1/R3 设计核对（与任务设计假设的差异，实施前记录）

核对 lock.ts/main.ts/executor.ts/store.ts/wal.ts/checkpoint.ts 后，差异与调整（安全目标不降）：

1. **terminal 重建已存在**：executor.restoreFromRecords 已从 WAL commit/decision 记录重建 terminal 表（checkpoint 前的由 executor-state.json 补），R1「核实并保证」以 LOCK-T15 实测证明，不需补代码。
2. **maybeCheckpoint 是 ACK 前的外部副作用**：main 在 executor 返回后、IPC 响应写出前调用 checkpoint（写 snapshot/manifest/executor-state 并退役 WAL 段）。整改：checkpoint 全程加 fence（executor-state rename 前、manifest 发布前各检一次）；fence #3 已通过后 checkpoint 失败不撤销 ACK（帧已耐久，checkpoint 仅快照优化），改为 exit 4 清洁重启。
3. **资产写未入 fence 列表**：stageAsset/publishAsset/importAsset 不在 isWrite 列表、未 assertOwned。整改：纳入写路径 fence。
4. **fence #2 回滚存在 ACKed-loss 隐患（安全升级，偏离任务「保留回滚语义」字面要求）**：旧 Host 在 fence #2 失败时 ftruncate 回滚自身帧；若接管 Host 已在恢复扫描中读到该帧（writeSync 后字节已可见，不待 fsync）并据此重建 terminal、ACK 了同 commandId 重试，随后旧 Host 回滚删帧 → 已 ACK 提交从 WAL 消失（接管 Host 下次 append 虽会因 size 不符 exit 4，但 ACK 已发出）。「epoch 仍为 mine 才回滚」亦不可证：接管者 epoch++ 与其恢复扫描读帧可落在旧 Host 检查与 truncate 之间。整改：**取消回滚**，fence #2 失败保留耐久帧、抛 WAL_EXTERNAL_CHANGE、exit 4；接管恢复包含该帧，terminal 重建使重试恰好一次。短写不完整帧仍由恢复 INCOMPLETE_TAIL 截断（未 ACK，无损）。rollbackLastFrame 删除。
5. **LOCK-T14 钩子时序**：旧钩子 Atomics.wait(1200ms) 阻塞事件循环，flockChild exit 事件/exitCode 滞后，fence #2 可能在接管 epoch++ 前通过 → 偶发误 ACK。整改：改为轮询 epoch 文件等待接管就绪（带超时），断言不变（R2 详查）。
6. **epoch 恢复下限**：scanWal 以 manifest.authorityEpoch 为带 epoch 帧的下限；无 epoch 旧帧为前缀豁免（升级前 WAL 不因下限被截断），带 epoch 帧出现后旧格式帧视为回退。epoch 回退帧（CRC+哈希有效）分类 STALE_EPOCH_TAIL 截断；哈希无效仍 CORRUPTED_RECORD 阻塞写（不静默截断可疑数据）。

## 2026-12-04 P2 整改 R1–R5 完成（待复审）

- R1（commit 847286e）：fence #3 入 executor 全提交路径（commit/transaction/decision/grant/revoke）；checkpoint 双 fence（executor-state rename 前、manifest 发布前）；资产写入 fence 列表；LOCK-T15/EP-T07 证据。副作用审计入 docs/RC-P1-01_FENCING_CHAIN.md（重写：三段 fence 调用链、线性化点、五层互斥）。
- R3（同 commit）：WAL 帧 epoch+哈希绑定、恢复单调截断 STALE_EPOCH_TAIL、旧格式前缀兼容、恢复 fsync 前缀；取消 fence #2 回滚（ACKed-loss 分析见上条设计核对）；LOCK-T16/EP-T01..T05。
- R2：LOCK-T14 根因判定测试同步缺陷（固定睡眠+Atomics.wait 阻塞事件循环），钩子改轮询 epoch 接管就绪；负载 13 次干净（docs/evidence/p2-remediation/LOCK-T14_ROOT_CAUSE.md + loop.log）；KI-2026-12-03-D 更新。
- R4（commit 60807a0）：docs/PLATFORM_SUPPORT.md（Linux 已验证/Windows NOT VERIFIED，P2 范围=Linux，Windows 导出门控）；M3 坡度双阈值规格 docs/WORLD_BUILDER_SPEC.md；M6 存档两阶段写+parseSave 全校验+RT-T13..T16；TD-011..TD-018 入账。
- R5：全量回归 FAIL=0（engine-core 91、terrain 15、asset-pipeline 19、physics 10、runtime 27、renderer 12、core-host 24、backend 5、tsc 9 包、player build、e2e 五件套、IT-01/03/04），日志 docs/evidence/p2-remediation/R5-regression.log；复审报告 docs/P2_REREVIEW_REPORT.md（桥接 #4 待发）。RC-P1-01 仍待复审裁决，不自称 VERIFIED；Phase 3 未启动。

## 2026-12-04 07:36 P2 桥接审查 #4（复审裁决）

- 桥接 #4（复审报告）07:31 发出、07:36 回复，存档 docs/reviews/P2_REVIEW_BRIDGE_004.md。
- 裁决：R1/R2/R5 PASS WITH ACTIONS，R4 PASS，取消回滚 PASS；R3 BLOCKED——watchdog 持锁不等于业务 Host 的 writeSync 被保护，构造迟到写入反例（A 暂停→watchdog 死→B 接管 ACK→A 迟到追加 epoch1 帧→恢复截断可能连带 B 已 ACK 帧，ACKed-loss 风险）；P2 仍 BLOCKED。
- 追加整改：WAL append 临界区 flock（临界区内 epoch 检查，僵尸零字节中止）+恢复 excision 防御+LOCK-T17（迟到写入反例）+LOCK-T18（fence#3 后失锁语义）+IT-02 明示回归。已启动。

## 2026-12-04 07:49 所有者桥接口径（长期）

- 所有者指示：「有问题就问 GPT 就行，到 GPT 上下文了就按照他的指示开新聊天」。
- 落地：技术问题与审查裁决经桥接问 GPT 并按其技术指示执行整改；GPT 对话上下文满时按 GPT 指示开新对话续审（新对话首条带项目状态摘要续接，审查存档仍入 docs/reviews/ 并注明对话链接变更）；P 检查点跨越仍须所有者明确批准，GPT 裁决不替代所有者批准。
- 当前对话：AI游戏引擎功能规划 (3)（ChatGPT review bridge (private conversation, link withheld)），桥接已至第 4 条。

## 2026-12-04 P2 审查 #4 最终整改完成（待桥接 #5 复审）

- R3（commit c893a4a）：WAL append flock 临界区——WalLock 常驻 python3 fcntl 辅助进程（FIFO 同步协议，flock-cli 回退、none-degraded 显式降级）；WalWriter.append 临界区内 epoch 检查→fstat→writeSync→fsync，僵尸零字节中止；SceneStore 恢复（扫描/截断/excision/开写）与 checkpoint 全程临界区+大小/链尾复核。恢复 excision 纵深：绕链剔除 STALE_EPOCH_EXCISED、链上接受为历史、epoch>=floor 链到前缀帧永不截断（EP-T08..T10、WL-T01..T03）。设计核对差异：store fence #1 移入临界区（guard epochCheck），避免双重计数改变 EP-T06 注入语义；恢复复核初版误判写阻塞型损坏（CP-T42..T44 失败），改为与扫描物理大小+链尾比对后全绿，失败过程保留。
- R3 反例+R1（commit 07dc234）：LOCK-T17 PASS（A 写入边界暂停→watchdog 死→B epoch2 ACK→A 零字节中止 exit 4→B 重启 ACKed 帧完好，证据 LOCK-T17.log）；LOCK-T18 PASS（fence#3 后失锁：ACK 属实、重试恰好一次、僵尸后续被拒；ACK 语义写入 FENCING_CHAIN）。status 暴露 walLockMechanism。
- R2：LOCK-T14 标记 RESOLVED—TEST HARNESS SYNCHRONIZATION DEFECT（KI-2026-12-03-D，历史保留）；证据补字段（接管 epoch/钩子阶段/PID/WAL offset/commandId）；负载循环 5/5（LOCK-T14-loop2.log）。
- R5：最终回归 FAIL=0（docs/evidence/p2-remediation/regression-final.log）：engine-core 97、terrain 15、asset-pipeline 19、physics 10、runtime 27、renderer 12、core-host 26、backend 5；IT-02（WB-T09）显式重跑 PASS 单列；LOCK-T17/T18 显式重跑 PASS；tsc 9 包、player build、e2e 五件套、IT-01/03/04 全 PASS。无辅助进程/Host 泄漏。
- 最终报告 docs/P2_FINAL_REPORT.md（桥接 #5 待发稿，发送由主 Agent 执行）；FENCING_CHAIN R3 部分重写；PROJECT_STATE/TASK_LEDGER/NEXT_ACTIONS/HANDOFF/KNOWN_ISSUES 同步。RC-P1-01 不自称 VERIFIED，P2 不自批，Phase 3 未启动。

## 2026-12-04 P2 审查 #5 最后两项验证完成（待桥接 #6 复审）

- 审查 #5（07:56，存档 docs/reviews/P2_REVIEW_BRIDGE_005.md）：R1/R2/R4/R5 PASS；R3 PASS WITH ACTIONS，两场景未证——epoch++ 在 WAL 临界区外、WAL 辅助进程死亡时持锁者≠写入者。审查者倾向：T19/T20 通过则 RC-P1-01 PASS、建议批准 P2。
- 改造（commit 15165df）：(1) 接管顺序改为权威 flock → WAL flock → epoch++ → 恢复 → 复核 → 释放（AuthorityLock.beforeEpochAdvance 钩子 + SceneStore 接管临界区 API）；(2) WAL 全部变更改由持锁辅助进程执行（APPEND/TRUNCATE/REWRITE/FSYNC/UNLINK 协议，辅助进程内 epoch 文件校验+fstat+write+fsync；业务 Host 无 WAL 写路径；flock-cli 改常驻 sh 持锁进程同协议；none-degraded 不变）；(3) 恢复过期判定改运行最大值，manifest floor 不截断链有效历史帧 + floor-0 绕链 excision；(4) watchdog/辅助进程存活检查改 /proc 状态感知（僵尸 Z 视为已死，同步检出不依赖事件循环）；(5) T14/T16 kill-after-write 钩子位置随持锁写入移至帧耐久+临界区释放后（断言未改）。
- 测试（commit 2a0748e）：LOCK-T19a/b/c、LOCK-T20、WL-T04..T07、EP-T11/T12 全过；证据 docs/evidence/p2-remediation/LOCK-T19a/b/c.log、LOCK-T20.log。本轮真实缺陷：辅助进程存活检查对僵尸误判致 WL-T05 首跑超时 → /proc 状态感知修复（失败过程保留）。
- 最终回归 FAIL=0（docs/evidence/p2-remediation/regression-final-006.log）：engine-core 103、terrain 15、asset-pipeline 19、physics 10、runtime 27、renderer 12、core-host 30、backend 5；IT-02 与 LOCK-T17..T20 显式重跑 PASS；tsc 9 包、player build、e2e 五件套、IT-01/03/04 全 PASS。
- 最终报告 docs/P2_FINAL_REPORT_006.md（桥接 #6 待发稿，发送由主 Agent 执行）；FENCING_CHAIN 与 PLATFORM_SUPPORT 已更新；状态文档同步。RC-P1-01 不自称 VERIFIED，P2 不自批，Phase 3 未启动。

## 2026-12-04 08:19 审查 #6 裁决：RC-P1-01 PASS、P2 PASS WITH ACTIONS

- LOCK-T20/T19a/b/c 均 PASS（按报告证据）；RC-P1-01 PASS（Linux python-fcntl 路径）；P2 PASS WITH ACTIONS，审查者建议所有者批准 Phase 3（明确非代替签字）。
- 剩余行动：flock-cli 回退标 NOT VERIFIED（shell 持锁父进程与写入子进程关系未同等故障注入，不得作受支持路径）；Windows LockFileEx 未验证；保留全部失败/审查记录。PLATFORM_SUPPORT 已同步标注。
- Phase 3 约束（审查 #3/#4/#6）：M9→M14→M15→M13；命令管线/预览提交分离/Mirror 只读；Graph→Compile→Validate→Plan→Executor、执行预算与幂等；插件权限 M0 统一+崩溃注入测试；M13 只出结构化建议；新增：视觉脚本可诊断（节点错误/轨迹/资源/日志）、AI 批量修改事务化可撤销。
- 状态：待所有者批准 P2；批准前不启动 Phase 3。

## 2026-12-04 审查 #6 后状态对齐（文档一致性修正）

- 发现不一致：审查 #6 提交（af42d83）信息与裁决存档称 flock-cli 已在 PLATFORM_SUPPORT 与状态标注中降为 NOT VERIFIED，但该提交实际未修改 PLATFORM_SUPPORT/PROJECT_STATE/TASK_LEDGER/NEXT_ACTIONS/HANDOFF——PLATFORM_SUPPORT 仍把 flock-cli 写为「同样持锁者==写入者，WL-T07 覆盖」无 NOT VERIFIED 标注，状态文件仍记 RC-P1-01/P2 为 BLOCKED→待桥接 #6 复审，与审查 #6 裁决（RC-P1-01 PASS、P2 PASS WITH ACTIONS）矛盾。
- 修正：PLATFORM_SUPPORT 明确 flock-cli NOT VERIFIED（shell 持锁父进程与写入子进程未同等故障注入，TD-019 新登记）；PROJECT_STATE/TASK_LEDGER/NEXT_ACTIONS/HANDOFF/KNOWN_ISSUES 同步为审查 #6 裁决（PASS WITH ACTIONS、待所有者批准、批准前不启动 Phase 3）；新增 docs/PHASE3_KICKOFF.md（批准范围、模块正典口径 M9/M14/M15 Live Preview/M13 AI Visual Debugger、审查 #6 三条新增约束映射、M9 首批单元、TD-013/TD-015 闭环安排、NL 凭据边界）。
- 本修正只对齐文档与既有裁决，不改变任何代码与测试结论，不跨 P2 检查点。

## 2026-12-04 12:19 P2 APPROVED — Phase 3 启动

- 所有者批准 P2（选项确认「批准 P2，进入 Phase 3」）。批准范围与边界按 docs/PHASE3_KICKOFF.md：顺序 M9→M14→M15→M13→P3；RC-P1-01 按 Linux python-fcntl 路径 PASS；flock-cli NOT VERIFIED（TD-019）；Windows LockFileEx 未验证（TD-010）；模块正典口径以 docs/MODULE_MAPPING.md 为准（M15=Live Preview、M13=AI Visual Debugger，审查 #6 插件/CV 约束按 kickoff 映射落地）。
- 第一动作：状态文件更新、桥接 #7 开工确认、M9 单元 1 盘点对齐开工。

## 2026-12-04 Phase 3 启动：M9 单元 1 盘点对齐

- 所有者 12:19 批准 P2，Phase 3 启动（M9→M14→M15→M13→P3）。
- 单元 1 完成：逐文件盘点现有编辑器/命令/渲染/后端 API，差距表入 docs/evidence/m9/GAP_ANALYSIS.md（16 项：已有 9 类能力复用；缺口为多选/框选/Gizmo、Hierarchy 增强、Inspector 编辑、变换操作、Prefab、预设/模式、JSON 配置、MOD 接口、TD-013）。
- 设计定版：选择模型 selectedIds；Gizmo 预览/提交分离（松手单事务、Esc 零命令）；锁定核心守卫（validate 拒绝、Undo delta 不受影响）；Prefab 数据模型（settings.prefabs 模板 + PrefabInstance/Member + 确定性成员 id + 单命令传播）；玩家模式双层守卫（编辑器 PLAYER_MODE + 核心 PERMISSION_DENIED 断言）。

## 2026-12-04 12:22 所有者授权：批不批问 GPT

- 所有者指示：「批不批不要问我，问GPT」。即日起 P 检查点批准与技术 go/no-go 由 GPT 经桥接裁决代行：GPT PASS/建议批准→进入下一阶段；BLOCKED→按其清单整改循环。裁决结果回报所有者（只报结果、不请示）。
- 例外（GPT 无权代行）：凭据/API 密钥、花钱、PC 配对与设备访问、公开发布、删除所有者数据——仍须所有者决定。
- AGENTS.md 与 PHASE3_KICKOFF 已同步；下条桥接消息将向 GPT 明示此授权（其裁决即批准决定，请其按批准标准裁决而非仅建议）。

## 2026-12-04 M9 单元 2：选择与 Gizmo

- 选择模型：store.selectedIds 多选（Ctrl 切换、Shift+拖拽框选 pickRect 中心投影、空点清除）；渲染器选中高亮 BoxHelper。
- Gizmo：three TransformControls 挂质心代理（世界空间）；拖动仅本地预览（backend.setPreviewTransforms，不碰 Mirror/权威）；松手提交单事务（commitTransforms→submitTransaction，revision 恰 +1）；Esc 取消零命令；W/E/R 切模式、F 聚焦；吸附（网格 0.5/角度 15°/缩放 0.1，可开关，U5 完善 UI）。
- 玩家模式守卫先行落地：submit/submitTransaction 在 player 模式直接拒绝 PLAYER_MODE（U7 补模式 UI 与核心权限断言）。
- 验证：tests/e2e-editor-m9.mts 对活后端全过（取消零命令、提交恰一事务、Undo/Redo 恢复、玩家模式拒绝、保存重开一致）；editor/renderer tsc 通过。视觉截图在 U9 统一采集（深链 ?select= 已支持）。

## 2026-12-04 M9 单元 3：Hierarchy

- 核心：entity.setFlags 命令（visible/locked/layer，足迹字段级）；锁定守卫入 component.set/remove、entity.rename/delete/setParent 的 validate（锁定拒绝编辑，setFlags 可解锁；Undo 走 delta 直apply 不受影响）；EntityData 类型化 visible/locked/layer。
- 编辑器：HierarchyPanel（多选树、行内双击重命名、隐藏/锁定开关、分组/解组单事务、父级下拉、图层分配+图层视图过滤芯片）；渲染器 setHiddenLayers 本地视图过滤（不改场景数据）。
- 验证：engine-core 新增 M9-T01..T06（flags+Undo、锁定守卫、校验拒绝、分组事务原子、事务回滚、player actor PERMISSION_DENIED）全过（套件 109/109）；e2e-editor-m9 扩展分组/解组/锁定拒绝/图层断言全过。

## 2026-12-04 M9 单元 4：Inspector

- InspectorPanel：schema 驱动字段编辑器（number/vec3/boolean/color/string/assetRef 只读/any JSON），Enter/失焦提交 component.set；本地 schema 校验先行（非法值拒绝且不提交、revision 不变，核心注册表服务端复验）；增删组件（默认值/移除，Transform 不可移除）；多选共同组件批量编辑单事务、混合值显示 —；玩家模式只读展示。
- store：setComponentField/addComponent/removeComponent（单实体直提交、多实体单事务）。
- 验证：e2e-editor-m9 U4 断言全过（vec3 提交、fov 越界/非法颜色本地拒绝零提交、增删组件、Undo 恢复、多选单事务）；editor tsc 通过。

## 2026-12-04 M9 单元 5：变换操作 + TD-013

- 复制（子树克隆单事务、根 +1x 偏移、自动选中副本）、多选删除（单事务、锁定跳过并报告）、对齐（世界空间轴向 min/center/max，父级逆变换回本地，吸附网格取整）、吸附 UI（网格/角度数值 + 开关，Gizmo 已接）；快捷键 Ctrl+D/Ctrl+G/Delete 多选。
- transformMath.ts：纯 TS TRS 矩阵（compose/multiply/invert/decompose/worldMatrixOf/snap）。
- TD-013：WorldPanel 一键修复改单事务（delete+rebuild 原子提交）；核心测试 M9-T07（重建失败全回滚、原路与地形不变）、M9-T08（有效修复单事务、Undo 恢复修复前状态逐字节）、M9-T09（批量变换一员非法全回滚）全过（engine-core 112/112）。
- 验证：e2e-editor-m9 U5 断言全过（复制子树、对齐吸附 2.5、删除锁定跳过、Undo 恢复）。

## 2026-12-04 M9 单元 6：Prefab

- 核心命令：prefab.define（子树快照入 settings.prefabs，嵌套实例展平）、instantiate（确定性成员 id、位置记为覆写）、setOverride/revertOverride（字段级）、update（单命令原子传播：新成员创建/删除成员移除/覆写保留/版本+1，成员锁定则整单拒绝）、delete（实例分离保留实体）。组件 PrefabInstance/PrefabMember 入注册表。
- 编辑器：PrefabPanel（建/实例化/以所选更新/删除/覆写列表+还原）；Inspector 改成员字段自动路由 prefab.setOverride。
- 验证：M9-T10..T15 全过（实例化、覆写/还原、传播保覆写+Undo、锁定拒绝原子、删除分离、id 冲突拒绝；engine-core 118/118）；e2e-editor-m9 U6 断言全过。

## 2026-12-04 M9 单元 7：预设与模式

- 核心：preset.save/apply/delete（快照 settings[除 prefabs/presets/mods]+全部 Transform；apply 单命令原子、目标锁定整单拒绝）。
- 运行时参数：settings.runtime 经 playerConfigFromScene 接入 GameRuntime 玩家控制器（walkSpeed/sprintMultiplier/eyeHeight/thirdPersonDistance）；RT-T17 实测位移随参数变化（runtime 28/28）。
- 模式：ModePanel（预设管理、运行时参数、玩家默认配置、模式切换）；玩家模式编辑器全路径守卫（submit/事务/字段/预设/删除均 PLAYER_MODE 拒绝、revision 冻结，e2e 断言）；核心权限断言 M9-T06（无 grant actor PERMISSION_DENIED）；玩家模式 UI 隐藏创建/导入、Inspector 只读、Gizmo 分离、玩家配置为本地预览（不写场景）。
- 验证：M9-T16..T18（engine-core 121/121）、RT-T17、e2e-editor-m9 U7 断言全过。

## 2026-12-04 M9 单元 8：JSON 配置与 MOD 接口

- 核心：scene.importConfig（settings 合并+实体 upsert，未知字段双向保留、组件注册表校验、锁定目标整单拒绝、父级解析+环检，单命令原子）；MOD 命令组 mod.install/setEnabled/setSetting/uninstall/instantiateTemplate（manifest slug/版本/模板校验，停用拒实例化）。
- 运行时扩展点真实消费：playerConfigFromScene 合并启用 MOD 的 settings.runtime。
- 编辑器：ConfigPanel（导出下载、文件/粘贴导入、MOD 安装/启停/卸载/模板放置）；MOD 接口定版 docs/MOD_INTERFACE.md（配置级、无代码执行，M27 前置兼容）。
- 验证：M9-T19..T22（engine-core 125/125，含导出→导入往返、原子拒绝、MOD 生命周期）；e2e-editor-m9 U8 断言全过。

## 2026-12-04 M9 单元 9：验收（桥接 #7 验收门全量落实）

- Gizmo：World/Local 空间、Center/Pivot 枢轴、剪切检测+警告（位置精确/近似明示）；修复 transformMath.invert() 真 bug（余子式重写+单测 15 项）。
- 语义定版：删父=子节点提升重挂载；世界几何实体（路/河/桥）几何在组件坐标、Gizmo 平移几何；Prefab 冲突策略（覆写胜出、被删组件覆写保留、expectedVersion 冲突拒绝）；运行时参数仅开发者模式可写；导入版本/恶意输入守卫（v0/v1、原型污染键、深度、冒号 ID）。
- M3 新增 BRIDGE_DISCONNECTED 审计检查（桥端距路 >4m）；一键修复抽取 buildFixCommands（桥吸附路端重建）；跨模块专项 e2e-m9-crossmodule 全过（Gizmo→M0→审计→单事务修复→双 Undo→重启哈希一致），TD-013 闭环证据。
- 测试：M9-T23..T35（engine-core 138/138）、RT-T18 隔离、unit-transform-math、e2e 全套+IT-01/03/04 全绿；截图 6 张目检；全量回归日志 docs/evidence/m9/regression-2026-12-04.log。
- 报告：docs/M9_REPORT.md（逐项回应桥接 #7）。M9 九单元完成，待桥接审查裁决后进 M14（不自批）。

## 2026-12-04 13:16 审查 #8：M9 批准，M14 开工

- GPT 裁决（存档 docs/reviews/M9_REVIEW_BRIDGE_008.md）：M9 PASS WITH ACTIONS 批准、M14 批准开工；剪切定版与已知限制接受。
- 行动项 M9-T36：批量删除锁定语义统一（构建前筛选报告、剩余原子事务、任一异常全回滚、Undo 只恢复实删对象）+ 测试，先行闭环。
- M14 五验收门（Graph/Compiler-Validator/Executor/诊断/M0 权限）入实施；NL 核心先行、凭据归所有者。

## 2026-12-04 M9-T36 闭环（审查 #8 行动项）

- 核查差距：旧批量删除把锁定/子级/缺失混为一计数、拒绝路径丢跳过信息、锁定子孙未处理（删根会重挂载锁定子级）。
- 修正：新增纯计划函数 planBatchDelete（逐 id 原因：locked/missing/descendant-of-selected/locked-descendant；根含锁定子孙则整根跳过）；deleteSelected 统一单事务提交；结构化报告 lastBatchDelete 区分已删/跳过/失败，失败保留选择与跳过信息。
- 测试：M9-T36a（事务含锁定目标整单拒绝零变化）、T36b（缺失目标整单拒绝）、T36c（一事务删除+Undo 只恢复实删、锁定字节一致）、T36d（删父 Undo 精确恢复锁定子级）；unit-batch-delete 9 项；e2e-editor-m9 T36 断言。engine-core 142/142、editor tsc 绿、e2e PASS。

## 2026-12-04 M14 Visual Scripting 完成（待桥接审查裁决）

- 段 0 M9-T36 已闭环（见上条，commit dfac301）。
- 单元 1–5 核心（commit 080530b）：新包 @aether/scripting——GraphDocument v1 + 55 节点注册表（网络仅本地回环明示）；确定性编译器→版本化 ExecutionPlan（sha256 planHash，源序无关）；异步执行器（预算/循环上限/eventId 幂等/原子块/函数帧/种子随机/错误隔离/traceHash/snapshot）；CommandAdapter（能力校验/幂等去重/组事务）+ m0-sink 单桥（架构断言：仅该文件可引用 CommandExecutor）；graph.save/graph.delete M0 命令；NL 接口+不可信输入管线（规则夹具标注非 NL 证据）。测试 scripting 35/35、engine-core 144/144。
- 运行时集成（commit 91ec6d3）：GameRuntime load 编译 settings.graphs（非法图禁用+诊断）；事件稳定 ID 派发 + input/tick；确定性模拟时钟（墙钟预算曾致 M14-T39 间歇失败，已修）；RuntimeCommandSink 快照事务（场景/物理/NPC 回滚）；scriptState 入存档（vars/seenEvents/变换覆写重放）；TD-015 运行时级闭环（M14-T40/T41）。runtime 36/36。
- 单元 6–7（commit 77960dd）：编辑器脚本图面板（画布/连线/参数/变量/权限/注释组/实时诊断/导入导出，保存走 graph.save 可 Undo）；unit-script-graph 13 项；e2e-editor-m14（v1/v2/Undo/Redo/畸形拒绝/重开持久化）；e2e-m14-gameplay（M0 创作→实玩全链+图编辑/Undo 运行时生效）；截图 docs/evidence/m14/m14-01..03 + trace-sample.json。
- 全量回归（2026-12-04）：tsc 全仓绿；engine-core 144、scripting 35、physics 10、terrain 15、asset-pipeline 19、renderer 12、runtime 36、core-host 30、backend 5；E2E 九件套 + unit 三件 + IT-01/03/04 全 PASS；Player 构建成功。
- 修复真 bug（记录保留）：可选输入零值语义（PortDef.default 定版）、buildIntent 漏 await 致 Promise 入命令参数、原子回滚轨迹状态、墙钟预算不确定性、变量 initial null 填充。
- 状态：M14 IMPLEMENTED，docs/M14_REPORT.md 为桥接审查待发稿；NL 子路径 PARTIALLY VERIFIED（待所有者凭据，本段未索取）；未启动 M15。

## 2026-12-04 13:51 审查 #9：M14 批准，M15 开工（新桥接对话）

- 原桥接对话上下文满，按所有者指示点「新聊天」续审：新对话「AI游戏引擎功能规划 (4)」ChatGPT review bridge (private conversation, link withheld)（后续桥接走此对话）。
- GPT 裁决（存档 docs/reviews/M14_REVIEW_BRIDGE_009.md）：M9-T36 PASS 关闭；M14 PASS WITH ACTIONS 批准（A/B/D PASS，C/E PASS WITH ACTIONS）；M15 批准开工（五方面 + M15-T01 热重载原子切换）；M13 等待 M15；P3 未到达。
- M14 行动项（非阻塞）：M14-T42 seenEvents 淘汰与持久化幂等、ACTION-03 setComponentField 持久化边界、外部副作用原子块规则——先行闭环后 M15 实施。

## 2026-12-04 M15 开工（审查 #9 批准）

- 状态对齐：PROJECT_STATE/TASK_LEDGER/NEXT_ACTIONS/HANDOFF 同步审查 #9（M14 VERIFIED、M15 IN PROGRESS、桥接对话 (4)）。
- 架构定版 docs/M15_ARCHITECTURE.md：真实 Worker 隔离（@aether/preview host-core 双传输）、M15-T01 原子切换线性化点、场景增量 patch、崩溃真实终止+检查点恢复、资源计数；段 0 先闭环 M14 行动项（T42/ACTION-03/外部副作用）。

## 2026-12-04 M14-T42 闭环（审查 #9 行动项，M15 段 0 单元 1）

- 两层持久幂等：执行器持久事件集（questComplete/pickup+显式 durable+提交持久副作用晋升）永不淘汰、瞬时 FIFO 10000 插入序淘汰；适配器持久意图键（DURABLE_INTENT_TYPES）永不淘汰。两者随存档持久化（durableSeenEvents/durableEffectKeys/RNG 状态）；旧存档 seenEvents 迁移按持久处理。
- 测试：M14-T42（适配器键/执行器事件/运行时存档三层，>10000 瞬时洪泛后旧持久事件仍 duplicate、瞬时重放语义明示）、M14-T42b（interact 发奖晋升）。原运行时原子回滚测试改号 M14-T45（断言不变，T42 改配审查 #9）。
- 语义定版 docs/SCRIPT_PERSISTENCE.md；scripting 38/38、runtime 37/37。

## 2026-12-04 M14-ACTION-03 闭环（M15 段 0 单元 2）

- 三路持久化语义落地：临时（setComponentField 改名 Temporary、注册表 persistence:transient、UI 标注「临时 · 不入存档」）/ 持久进度（新增 scene.setPersistentField，能力 scene.persistent，覆写入 scriptState.persistentFields 并读档重放；变量/旗标/背包/任务同属持久通道）/ 资产（编辑器 M0 component.set；m0-sink 工具上下文映射明示）。原子块快照回滚覆盖持久字段记录。
- 全部效果节点在注册表声明 persistence（测试断言无静默默认）；节点数 55→56。语义正典 docs/SCRIPT_PERSISTENCE.md。
- 测试：M14-ACTION-03（注册表/UI 标签、执行器意图、运行时存档/读档+原子回滚）；scripting 40/40、runtime 38/38、editor tsc 绿。

## 2026-12-04 外部副作用原子块规则闭环（M15 段 0 单元 3）

- 定版：audio/net/ui.showMessage/physics.applyImpulse/npc.talk/game.switchScene 为不可回滚外部副作用（注册表 external:true），禁止进入 flow.atomic；提交点=节点执行时刻，应置于 committed 之后。编译期可达集检查（含 func.call 函数图）报 EXTERNAL_IN_ATOMIC 定位节点；嵌套原子报 NESTED_ATOMIC；适配器组内守卫+运行时事务守卫兜底；原子回滚截断 body 内排队自定义事件。
- 测试：M14-T46（编译三场景）、T47（自定义事件回滚截断）、T48（适配器守卫）、T49（运行时加载禁用+诊断）；scripting 43/43、runtime 39/39、engine-core 144/144。
- 段 0（M14 行动项）全部闭环：T42 + ACTION-03 + 外部副作用规则。语义正典 docs/SCRIPT_PERSISTENCE.md。

## 2026-12-04 M15 段 1 单元 1–6：预览核心（Worker 隔离/热重载/迁移/泄漏/崩溃矩阵）

- GameRuntime 新增：prepareScriptSwap/commitScriptSwap/discardPreparedSwap/swapScripts（M15-T01：quiesce→实例表原子替换线性化点→fence+dispose→排队事件冲刷）、变量迁移（同名同类型迁移、类型变化整单拒绝 MIGRATION_TYPE_MISMATCH、added/dropped 报告、halted 不迁移）、脚本生命周期计数、patchScene（增量替换实体/重建碰撞体与派生条目/重应用脚本覆盖与持久字段/NPC 保状态重建/地形变化报 fullReload）。
- 新包 @aether/preview：版本化协议（PREVIEW_PROTOCOL_VERSION=1）、PreviewHostCore（Worker 内沙箱 GameRuntime、Worker 本地 MemorySaveStorage 存档、300 步自动 checkpoint、热重载 ack 后 checkpoint）、PreviewClient（last-good 账本、未 ack 切换视为未提交、崩溃检测+checkpoint 恢复、资产 hash 断言、帧序数等待防竞态）、Node worker_threads 传输（真实 process.exit 崩溃注入）。
- 测试 M15-T01..T15（host 11 + worker 5）：原子切换、Prepare 失败旧实例续跑、迁移拒绝/接受、切换窗口排队恰一次、fence+持久去重跨切换、50 次热重载计数稳定（created 51/disposed 50/active 1、效果恰 50 次）、场景 patch、资产 hash 不变、暂停/单步/重启、架构断言；崩溃矩阵五场景全真实终止（启动/执行/提交前/提交后/连续×3），恢复均落 last-good、奖励不重复、正式 Runtime 不受影响。
- 修复记录：var.set 参数名 variableId/math.constNumber（测试图修正）；客户端帧等待改为序数目标（暂停 ack 帧曾抢答 step 等待者，T10/T14 失败根因）。

## 2026-12-04 M15 段 1 单元 7：编辑器集成与实玩 E2E

- 编辑器新增「实时预览」面板（PreviewPanel）：独立画布 + ThreeBackend（基础场景按镜像变更同步一次、每帧只更新变换组）、WASD/E/拖拽视角输入转发、启动/停止/暂停/单步/重启/检查点恢复、计划版本与切换报告、脚本错误点选定位到节点（previewBus → ScriptPanel 选图选节点并切页签）。浏览器 Worker 入口 preview-worker.ts（PreviewHostCore 只在此实例化）；ScriptPanel 保存成功自动热重载已保存图、新增「热重载草稿到预览」按钮（草稿不落 M0）。深链 ?tab=preview&preview=auto 自动启动；window.__aetherPreview 自动化钩子。
- E2E tests/e2e-m15-preview.mts（自包含：后端+vite+headless Chrome CDP）：预览实玩开门（权威修订不变）→草稿热重载行为改变（门 4.5→9、奖励 star→moon，修订不变）→M0 保存恰一修订且预览自动热切换 v3→真实 Worker 崩溃（编辑器存活+横幅）→检查点恢复 last-good v3→M0 移动拉杆实时 patch 进预览。截图 docs/evidence/m15/ 四张。
- 失败记录（保留）：①每帧 syncScene 全量重建拖垮主线程（帧超时）→基础场景单次同步+变换更新；②面板循环 fire-and-forget step 未计帧序号致 stepAndWait 被抢答→step() 计入 framesExpected；③浏览器崩溃注入同步 throw 被宿主 catch 吞、self.close() 不通知父级→异步未捕获抛错+延迟 close；④恢复后计划版本回退→客户端版本偏移保持单调；⑤VM 算力下帧延迟偶发超 15s→预览渲染节流 20fps+超时 30s+walkTo 重试。React StrictMode 开发双挂载会多 spawn 一个 Worker 后终止（生产构建无此行为）。
- 全量回归：engine-core 144、scripting 43、runtime 39、preview 17、physics 10、terrain 15、asset-pipeline 19、renderer 12、core-host 30、backend pytest 5；tsc 工作区绿；E2E 十一 + unit 三 + IT-01/03/04 全 PASS；editor/player 构建绿。

## 2026-12-04 M15 收尾：报告与状态更新

- docs/M15_REPORT.md 完成（五方面+M15-T01 证据、崩溃矩阵、泄漏计数、截图、限制、失败记录保留声明、段 0 闭环摘要）；M15 状态 IMPLEMENTED 待 GPT 桥接裁决，不自批、不启动 M13。
- 状态文件同步：PROJECT_STATE/NEXT_ACTIONS/TASK_LEDGER/HANDOFF 更新至 M15 待裁决；TECHNICAL_DEBT 新增 TD-020（帧全量变换）/TD-021（地形全量重载）；KNOWN_ISSUES 新增 KI-2026-12-04-M15。

## 2026-12-04 14:40 审查 #10：M15 批准，M13 开工（Phase 3 最后一站）

- GPT 裁决（存档 docs/reviews/M15_REVIEW_BRIDGE_010.md）：M14 三项行动全部 PASS 关闭；M15 PASS WITH ACTIONS 批准（五方面+M15-T01 通过）；M13 批准开工（几何检测+结构化诊断+受控批量修复）；M13 完成后停 P3。
- 行动项 M15-T50：Swap-ACK 崩溃窗口（generation/commit record 判定实际状态），先行闭环。
- TD-020/021 详情须补入 M13 开工记录（描述/影响/风险/规避/关闭条件）。
- durable 意图键永不淘汰（不得为压缩存档改 FIFO）。

## 2026-12-04 M13 开工记录 + 段 0：M15-T50 闭环与 TD-020/021 详情

- M13 AI Visual Debugger 开工（审查 #10 批准范围：几何检测子集——悬空/穿地/道路断连/桥梁连通/场景越界 + 结构化诊断 + 受控批量修复；检测≠修复、未授权零修改、批量修复单 M0 事务、误报反例零误报；不做完整 QA（M32）、不做视觉模型推理）。
- TD-020 详情（审查 #10 要求补齐）：M15 预览帧全量实体变换；影响 M15 预览；触发=实体数百级场景持续预览；风险 LOW（仅性能，不影响数据完整性/权限/安全）；规避=小场景足够；关闭=增量帧+帧合并并以 ≥500 实体测试验证帧预算。TD-021 详情：地形变更保状态全量重载；影响 M15 预览；触发=预览中编辑地形；风险 LOW（短暂重载，状态经 checkpoint 保留，不影响完整性/权限/安全）；规避=checkpoint 保状态重载；关闭=地形增量 patch 并以测试验证不触发 fullReload。全文见 TECHNICAL_DEBT.md。
- M15-T50 闭环：提交记录先行语义（swapCommitRecord→客户端持久化确认→原子替换→checkpoint→ACK 通知）；恢复以记录判定 generation 并重放窗口事件（去重恰一次、重放后落 checkpoint、记录消费一次）；记录拒绝/超时 abort 旧集继续。运行时拆分 quiesce/execute/abort 三阶段。原 M15-T10「未 ack 视为未提交」语义被审查 #10 取代，T10 按新语义重写（断言强度不降：generation 一致/窗口事件恰一次/fence/双恢复）。
- 失败记录（保留）：①同步 loopback 传输下 commitRecordAck 在 waiter 注册前重入到达致记录被误判拒绝→宿主先注册 waiter 再发记录；②恢复重放窗口事件后未落 checkpoint，二次崩溃恢复丢失重放效果（T50 初版失败）→重放后请求新 checkpoint。两项均有回归测试覆盖（T50a/T50）。
- 证据：preview 23/23（新增 T50/T50b/T50a/T50b-host/T50c/T50d）、runtime 39/39、preview typecheck 绿。

## 2026-12-04 M13 完成 + P3 检查点（停等裁决）

- M13 核心（e0561d9）：diagnostics.ts 只读五类确定性检测器（悬空支撑链/穿地占比门/道路并查集/桥梁四判/边界包含式）+ diagnostics-fix.ts 修复规划（STALE_DIAGNOSIS/STALE_OBJECT/OBJECT_MISSING/LOCKED/NOT_AUTO_FIXABLE、同对象合并、重建取代位置修复）+ 模板解释与数字溯源校验（LLM 层无凭据 PARTIALLY VERIFIED）。问题模型：稳定 ID、measured/threshold 证据、sceneRevision+objectVersion 绑定、resultHash 可复现。M3 auditWorld 未改动（WB 回归全绿）。
- M13 编辑器（827ac0a）：「诊断」页签面板（运行诊断/证据展开/点击定位高亮/勾选授权确认/单事务批量修复/自动重检对比/记录导出/玩家模式只读）；面板状态存模块级 store。E2E 坏场景全链 PASS（检出 6 问题→零写入断言→单事务修复→清零→Undo 重现）。
- 失败记录（保留）：①诊断面板状态在选中对象切换 App 布局分支重挂载时丢失（E2E 首次 authorizeFix 返回 null）→状态提升模块级 zustand store；②桥重建引道垫高 (0,0) 地形埋住落点在路口的悬空箱，检测器正确报新增 BURIED（introduced=1）→E2E 种子将悬空箱挪离引道，断言不变；③检测器 TS 回调赋值窄化为 never→holder 对象修复。未弱化任何断言。
- P3 时点全量回归：包测试 161/43/39/23/10/15/19/12/30、backend 5、typecheck 全绿、E2E 十二件+IT-01/03/04 全 PASS、editor/player 构建成功。
- 产出：docs/M13_REPORT.md、docs/P3_REPORT.md；状态文件更新为 P3 停等裁决。Phase 4 未启动。

## 2026-12-04 15:16 P3 复核：WB-T05 超时偶发（已根因修复）

- 主 Agent 独立复跑 engine-core 时 WB-T05 两次失败：默认 5000ms 测试超时（单独跑 3.2s 通过、全套并行负载下 5.9s 超时，1.5 核 VM）。断言本身无失败（确定性哈希与审计结论一致）。
- 修复：WB-T05 显式 30s 超时预算（注释留档），断言零改动；全套复跑 161/161 绿。同类于 LOCK-T14 的测试同步/预算缺陷，非产品缺陷；失败记录保留于此。

## 2026-12-04 15:21 审查 #11：P3 通过，Phase 3 收官，Phase 4 开工

- GPT 裁决（存档 docs/reviews/P3_REVIEW_BRIDGE_011.md）：P3 PASS；M15-T50 关闭；M13 PASS WITH ACTIONS（四项边界行动跟踪）；WB-T05 预算调整接受（提醒：预算不得掩盖死锁/退化，关键测试留独立性能上限）。
- Phase 4 批准唯一顺序 M16 → M4 → M36 → M38 → M5；M16 许可一等数据（双菜单、License Unverified 隔离、四层许可分开记录、先模型后批量导入）；Provider 凭据归所有者；M38 staging 边界；每模块必交材料清单（边界/状态/证据/数据安全/跨模块/技术债/限制）。
- commit record 版本兼容/损坏检测/恢复失败/存储治理纳入 Core Host 长期回归。

## 2026-12-04 M16 资产库完成（IMPLEMENTED，待桥接裁决）

- 许可模型（engine-core license.ts）：四层独立判定、未知默认隔离、作者/来源缺失隔离、判定可复现；导出门控（export-gate.ts）：商用拦截逐项给因+LICENSES 清单。
- 新包 @aether/asset-library：staging 治理导入、内容去重、批量逐项、索引完整性哈希（篡改隔离）、暂存采纳/丢弃恢复、四源适配器（Poly Haven/ambientCG API + Kenney/Quaternius 录制包索引，逐项许可证据）。
- Core Host IPC + 后端端点 + 编辑器「资产库」页签（可商用/不可商用双主菜单+隔离区、详情、许可表单导入、开源源搜索下载、导出检查）。
- 测试：license M16-T01..T16、library M16-T20..T36、e2e-m16-library 全链 PASS（截图 docs/evidence/m16/）。
- 失败记录：完整性哈希初版规范化缺陷（顶层键 replacer 过滤嵌套字段）被 M16-T27 抓出，已改递归稳定序列化。
- 技术债新增 TD-022（两源目录样本）、TD-023（zip 展开登记）。

## 2026-12-04 15:45 审查 #12：M16 批准，M4 开工

- GPT 裁决（存档 docs/reviews/M16_REVIEW_BRIDGE_012.md）：M16 PASS WITH ACTIONS（许可/双菜单/导入/导出 PASS，适配器 PASS WITH ACTIONS）；TD-022/023 接受；M4 批准开工（两层能力，无凭据先核心）。
- 行动项：M16-ACTION-01 真实网络集成验证、ACTION-02 ZIP 解包治理——先行闭环。
- M4 许可约束：生成资产不自动商用，逐次记录 Provider/模型/权重许可/输入来源/Prompt 版本/hash/判定证据，不明进隔离。

## 2026-12-04 M4 段 0：M16 行动项闭环（ACTION-01/02）

- ACTION-02 ZIP 治理：asset-library 新增 zip.ts（中央目录解析、穿越/符号链接/重复拒绝、条目数/单文件/总量/压缩比上限、声明与实际大小核验）；LibraryStore.importZip 逐文件走 staging 治理，包内依赖解析；外层许可不覆盖内层文件，包内 LICENSE 声明记录为 unverified 层（仍隔离、待人工核实）。测试 M16-T40..T46。TD-023 关闭。
- ACTION-01 真实网络：fetchWithRetry（UA、逐次超时、仅瞬时失败重试、trace 无凭据）；独立集成测试 test/network.integration.test.ts（AETHER_NET_TEST=1 才跑，常规回归跳过）。实跑通过：Poly Haven ArmChair_01 元数据+2155B 文件下载+CC0 商用登记；ambientCG Fabric087 10MB zip 下载→受控解包 7 文件全部隔离（包内无 LICENSE 声明，治理正确）；404 失败零污染。证据 docs/evidence/m4/network-integration.json。
- 真实 API 修正适配器两处（夹具假设错误）：Poly Haven authors 为对象、type 码 0/1/2=HDRI/纹理/模型；ambientCG 无逐资产 license 字段（站点 CC0 声明）、下载需 include=downloadData。M16-T33 按真实形状重写（理由留档，断言未弱化）。

## 2026-12-04 M4（AI Asset Generation，第一层 + Agent 中介路径）

- 段 0：M16-ACTION-01 真实网络集成实跑通过（Poly Haven CC0 登记、ambientCG zip 受控解包隔离、404 零污染），修正适配器两处夹具与真实 API 不一致；M16-ACTION-02 ZIP 受控解包治理（穿越/符号链接/炸弹防护，M16-T40..T46），TD-023 关闭。
- 段 1：@aether/providers —— 任务模型+Prompt 快照版本化、队列（并发/超时/重试退避/取消/重启恢复定版）、Provider 框架（诚实标签、凭据引用零落盘）、确定性 test-double、输出验证→许可继承→隔离→入库、输入许可必填、编辑器「AI 生成」面板、后端路由+审计、跨模块联动（M16/M0/M13/M14/导出门控）。
- Agent 中介路径（所有者 15:48 指令）：文件投递履约通道 + 3 张真实纹理样本全链入库（许可未核实→隔离，商用拦截/非商用放行）；样本 JSON 签名 URL 脱敏。口径：图片模态真实生成已验证（Agent 中介），API 端到端仍 PARTIALLY VERIFIED，交桥接裁决。
- 段 2：docs/M4_PROVIDER_ONBOARDING.md + 一键验收脚本（无凭据 BLOCKED）。
- 失败记录保留：队列取消/重试竞态（runSeq 修复）、恢复未泵送、超时码覆盖；WebP 格式支持新增（M2）。
- 状态：M4 第一层 IMPLEMENTED，docs/M4_REPORT.md 待桥接第 13 条裁决；裁决前不启动 M36。

## 2026-12-04 16:04 审查 #13：M4 批准，Agent 生图口径认可，M36 开工

- GPT 裁决（存档 docs/reviews/M4_REVIEW_BRIDGE_013.md）：M16-ACTION-01/02 关闭、TD-023 关闭（TD-022 跟踪）；M4 第一层 PASS WITH ACTIONS；Agent 中介图片模态 VERIFIED（限定通道与样本），API/3D 仍 PARTIALLY VERIFIED；纹理样本隔离正确、不得擅自解除。
- M36 批准：强制验收含拓扑/法线/UV/PBR、单位一致性、几何质量检测、LOD/碰撞体/预算、GLB 往返、M16/M2/M0 集成、失败零污染；「GLB 能加载」不算通过。

## 2026-12-04 M36（Professional 3D Generation）

- 单元 1：@aether/modeling 网格模型 + 几何质量套件（流形/边界边/退化/重复/法线翻转/UV 覆盖重叠拉伸/自交/内部面/部件穿插/生产规范/孤儿顶点），合成缺陷夹具 M36-T01..T15。
- 单元 2/3：参数化生成器 7 个（house/furniture/prop/vegetation/rock/banner/door，5 类），PBR 材质规范 + 程序化纹理（确定性 PNG），按材质 UV 重叠判定。
- 单元 4/5：LOD 顶点聚类（误差界+面数预算）、碰撞代理（盒/球/胶囊/凸包点集/简化网格，Rapier 真实验证）、GLB 写/读往返哈希相等、骨骼校验/CPU 蒙皮/程序化动画。
- 单元 6：程序化 3D Provider（aether-procedural-3d，VERIFIED 限定生成器范围）+ M4 管线质量门（两遍式全量过门后入库）+ Aether-Procedural-1.0 许可层（权重/代码核验标记）+ 编辑器「3D 生成」面板 + E2E 全链 PASS（双角度截图 docs/evidence/m36/）。
- 失败记录保留：自交相邻跳过/内部面奇偶性/圆柱绕序/桶箍开口/岩石噪声翻转/PNG 签名少字节/GLB reader 共享缓冲重复/weld 孤儿顶点/E2E 球滚落坡顶（物理正确）/测试预算抖动（显式 60s 预算）。
- 状态：M36 IMPLEMENTED，docs/M36_REPORT.md 待桥接第 13 条裁决；裁决前不启动 M38。神经 3D Provider PARTIALLY VERIFIED（接入清单 docs/M36_PROVIDER_ONBOARDING.md）。

## 2026-12-04 16:44 审查 #14：M36 批准，M38 开工

- GPT 裁决（存档 docs/reviews/M36_REVIEW_BRIDGE_014.md）：M36 PASS WITH ACTIONS；许可依据限定接受（Aether-Procedural-1.0 仅限已审查生成器）；质量门阈值接受附行动（有意重叠区分/豁免记录/警告可见/阈值入报告哈希）；TD-025/026/027 跟踪；GPU NOT VERIFIED、神经 Provider PARTIALLY VERIFIED。
- M38 批准：工具注册/发现/能力识别、四接入方式安全隔离、任务可靠性、治理链导入、禁绕 M0、安全隔离、工具不可用降级、证据类别区分（Mock/录制/本地真实/远程真实）。

## 2026-12-04 M38 前置段（审查 #14 质量门行动项）提交 7454e33

- UV 重叠区分意外/有意（material/group uvIntent：unique/mirrored/shared）；报告含实际比例、256×256 光栅口径、受影响 UV 区域（M38-T01/T02）。
- 豁免机制：QualityWaiver（id/issueType/原因/范围）；无效与不可豁免类型显式报错；透明/双面/装饰特殊网格声明降级并在报告可见（M38-T03/T04/T06）。
- 部件穿插：production 警告、strict 阻断；编辑器质量面板显示全部问题（移除 8 条截断）+ UV 明细 + 豁免；导出门 qualityWarnings 与 LICENSES 清单保留警告/豁免（M38-T16/T17）。
- 报告哈希：算法版本 m36-quality-v2 + 阈值 + 豁免 + 证据入哈希，可复现（M38-T05）。
- TD-025：LOD 聚类键含法线桶+UV 桶（保硬边/UV 接缝/薄片），新增表面误差与轮廓误差（M38-T07..T10）；QEM/真机视觉仍开放（TD-025 部分关闭）。
- TD-026 关闭：内部面 BVH + 自适应包围盒网格相交（修复大网格 Set 爆炸）；43k 面球体全检查约 2s（M38-T11）。
- TD-027 关闭：GLB 场景图遍历（多 mesh/多节点、TRS+matrix 烘焙、负缩放绕序翻转、法线逆转置、strip/fan、多皮肤合并）；新增 OBJ/STL/glTF 模型门（M38-T12..T15）。morph targets/稀疏 accessor 显式 unsupported。
- 质量摘要经 GenerationService 写入资产库 metadata，导出门可见；Core Host 模型门统一 gateModelBytes。
- 测试：modeling 54/54、engine-core 179/179、providers 17/17、asset-library 24/24（3 跳过）；tsc（modeling/engine-core/providers/asset-library/core-host/editor）全绿。证据类别：合成夹具 + 本地真实解析执行。

## 2026-12-04 M38 External Tool Integration 主体完成（待桥接裁决）

- @aether/external-tools（0245fd2）：注册表（发现/手动注册/真实版本探测/状态机/完整性保护持久化）；四通道（CLI argv 沙箱+环境白名单+进程组强杀；HTTP localhost 限定+幂等头+重定向约束+退避重试；文件投递回执哈希校验；MCP stdio JSON-RPC+录制模式）；任务可靠性（幂等键+请求哈希/取消/退避重试/回调去重/重启恢复）；治理链导入（staging→M2→M36 质量门→M16 隔离登记→元数据溯源，全有全无）；安全（路径穿越/符号链接/超大/凭据脱敏/建议命令永不执行）；架构断言无 SceneStore 写路径（M38-T49）。M2 新增 json/text 数据格式。
- 接线（8ac5539）：Core Host 10 IPC（写方法过锁+能力门，初始化失败降级不拖垮 Host）；后端 10 路由；编辑器「外部工具」面板（注册表/任务/治理状态/质量警告/放置/建议批准）。
- E2E（1e53218）：tests/e2e-m38-external-tools.mts PASS——真实 ffmpeg/python3/Node 执行全链（转换→隔离→放置→商用阻断→核验→商用通过）、穿插警告进导出报告与 LICENSES、故障注入四连零污染、面板 UI 任务、截图 docs/evidence/m38/（SwiftShader 非 GPU 证据）。证据类别 local-real；录制响应仅 T48（recorded）；无真实远程调用（PARTIALLY VERIFIED）。
- Blender 未安装：探测如实 unavailable，真实执行 PARTIALLY VERIFIED（TD-028）；Substance file-exchange、Blockbench launch-only 如实标注。
- 全量回归：pnpm test exit 0（engine-core 179/scripting 43/physics 10/terrain 15/asset-pipeline 19/renderer 12/asset-library 24+3 跳过/providers 17/runtime 39/modeling 54/preview 23/external-tools 30/core-host 30）；backend 5/5；pnpm typecheck exit 0；E2E m38/m36/m4/m16 全 PASS。
- 失败记录保留：43k 面自交 Set 爆炸（前置段修复）；脱敏顺序 bug；E2E 探测时序与面板闭包陈旧（已修）；并行负载下 T11 计时改两次取最小（断言不变）。
- 状态：M38 IMPLEMENTED，docs/M38_REPORT.md 待桥接第 15 条裁决；裁决前不启动 M5。

## 2026-12-04 17:30 审查 #15：M38 批准，M5 开工

- GPT 裁决（存档 docs/reviews/M38_REVIEW_BRIDGE_015.md）：M38 PASS WITH ACTIONS；许可三状态 DECLARED/VERIFIED/CONFLICTED；自定义脚本哈希登记强制（哈希≠安全）；顺序泵与 TD-024 暂不合并（顺序泵独立 TD、TD-024 补定义）；TD-028/029/030/025 跟踪。
- M5 批准（Phase 4 最后模块）：World Blueprint 规划/执行分离、世界生成、M13 闭环修复、M4/M16/M36/M38 集成、演示世界+一致性验证；完成出 P4 报告。

## 2026-12-04 M5 前置段：审查 #15 行动项闭环

- 脚本哈希登记（强制）：ScriptRegistry（注册算 SHA-256、登记版本/入口/来源/依赖/声明能力与权限；执行前复验哈希；内容变化自动登记新版本且未授权、旧授权不沿用；执行日志记脚本哈希/任务 ID/输入输出哈希/实际沙箱权限，拒绝亦入日志）。CLI 传输在 {script:…} 处强制校验；哈希一致不放宽沙箱（env 白名单/超时强杀/输出收集边界不变，M5-PRE-T06 实测）。内置脚本自动登记授权；自定义脚本注册后须 scene.admin 授权。接线：Core Host 3 IPC（toolScriptsList/toolScriptRegister/toolScriptAuthorize，写过锁+能力门）+ 后端 3 路由（审计）。
- 许可三状态：LicenseRecord.declaration（DECLARED/VERIFIED/CONFLICTED，声明与证据分别保存）；applyToolDeclaration 永不覆盖证据、冲突→CONFLICTED 隔离；verifyDeclaration 为唯一 VERIFIED 路径；judgeLicense 对 CONFLICTED/无证据 VERIFIED/声明自证 verified 层一律隔离。治理链接入：工具产物登记 DECLARED；重复内容冲突声明→CONFLICTED（证据保留，M5-PRE-T08）。
- 技术债：TD-031 独立登记任务顺序泵；TD-024 补全问题描述/影响范围/复现条件/验收标准。
- 测试：external-tools 38/38（新增 M5-PRE-T01..T08）、engine-core 179/179。证据类别：真实本地执行 + 合成攻击夹具 + 纯函数许可测试。

## 2026-12-04 18:03 审查 #16：ForgeAX 转换器提案裁决（CONCEPT APPROVED — IMPLEMENTATION DEFERRED）

- GPT 裁决（存档 docs/reviews/FORGEAX_PROPOSAL_BRIDGE_016.md）：路线 C 混合转换（静态原生化+M14 编译 TS/兼容解释器，路线 B 禁冒充原生）；等价性五道门 G1–G5（规范化语义表示）；事务式导出治理；路径 <SystemDrive>:\aether_game_build\gameN 单调递增不复用不覆盖；安装包分转换器/游戏两件、先便携后安装程序；归 Phase 5 M8 子模块 M8-FX（顺序 M26→M32→M8→M17）；zaohua-platform-sdk 宿主目标强制。
- 实施前置：M5 完成 → P4 通过 → GitHub 私人仓库存储 → Phase 5 顺序内启动。不得提前启动 M8-FX。

## 2026-12-04 M5 AI World Building 完成（IMPLEMENTED，待 P4 裁决）

- 前置段 12dcef7（审查 #15 行动项）后，M5 主体三提交：e2925f6 Collider.offset（底面原点网格碰撞体偏移：schema+物理+M13 边界）；e2131c6 @aether/world-builder（Blueprint 模型/两层校验/版本存储、规则规划器+LLM 适配器+Agent 通道、确定性单事务生成执行器、许可门控资产来源、M13 质量闭环、演示世界）；1dd0a3c 编辑器面板+Core Host IPC+后端 12 路由+E2E。
- 核心设计：规划与执行分离（Blueprint 是数据，规划模块无写路径架构断言）；生成先草稿执行器预演（零污染）再单 M0 事务提交（整世界 Undo）；实体/事务 ID 由 Blueprint 哈希派生（确定性+幂等）；地形镜像同序复演变异+足迹最高点接地（生成世界 M13 基线零问题）；显式桥消费道路交叉；资产全经 M16+M36 门（商用排除逐项报告）；玩法经 M14 图（拉杆开门、任务奖励一次）。
- 演示世界：256m 丘陵、村庄 6 栋、河流+桥+道路网、东森林、北岩石山地、9 兴趣点；真实 GameRuntime 实玩全链（门阻挡→拉杆→过桥→3 水晶→任务完成→奖励一次→TD-015 去重）；M15 预览运行；保存→关闭→重开哈希一致。Blueprint 归档 docs/evidence/m5/demo-blueprint.json。
- 失败记录：E2E 首跑 UI 生成超时——IPC 10s 默认超时小于生成耗时且 socket.timeout 未捕获致 500+响应流失步；修复 IPC 超时关 socket+IPC_TIMEOUT 502、世界长操作显式预算（生成/修复 300s）；生成延迟登记 TD-032。并行 pnpm test 一次 scripting M14-T35 负载抖动（单独 43/43）。
- 测试：world-builder 20/20；全量逐包 528 通过（engine-core 179、external-tools 38、modeling 54 等）；typecheck 全仓绿；backend 5/5；E2E m5/world/m13/m14-gameplay/m38 全 PASS。截图 docs/evidence/m5/（SwiftShader）。
- 状态：M5 IMPLEMENTED；docs/M5_REPORT.md + docs/P4_REPORT.md 待桥接第 17 条裁决（#16 为 ForgeAX 提案）；P4 通过后按所有者指令存 GitHub 私人仓库，再启动 Phase 5（M26→M32→M8→M17，含 M8-FX）。

## 2026-12-04 18:18 审查 #17：P4 PASS WITH ACTIONS — Phase 4 收官，Phase 5 有条件开工

- M5 PASS WITH ACTIONS 批准；P4 PASS WITH ACTIONS，Phase 4 正式收官（M16/M4/M36/M38 APPROVED，M5 PASS WITH ACTIONS）。裁决存档 docs/reviews/P4_REVIEW_BRIDGE_017.md。
- Phase 5 批准，固定顺序：GitHub 私人仓库存储与恢复验证 → M26 Perf Lab → M32 QA Lab → M8 Build & Export（含 M8-FX）→ M17 Multi-Platform。不得跳过/并行。
- 保留边界：Provider/LLM 端到端 PARTIALLY VERIFIED、TD-028/030、GPU NOT VERIFIED、TD-010 HIGH、TD-019；TD-032 交 M26 建基线；IPC 超时 502 语义持续回归。
- 立即执行：GitHub 私人仓库 zhonglike/project-aether 一次性快照存储（所有者指令）+ 恢复验证；通过后启动 M26。

## 2026-12-04 18:54 所有者决定开源（Apache-2.0）

- 所有者将 GitHub 存储由私人仓库改为**开源公开仓库**，许可证选定 **Apache-2.0**。LICENSE（全文，Copyright 2026 zhonglike）、NOTICE（第三方声明）、README.md（英文主+中文简介，含许可说明：用 Aether 做的游戏归作者、AI 样本许可未核实不商用）已写入；各 package.json license 字段统一 Apache-2.0。
- 公开前卫生处理（9b1172b）：私人桥接链接隐去、UA 域名更新、Chrome 路径环境变量化；密钥扫描干净。
- 存储仍为连接器快照推送（文本全进、二进制证据留本地）；仓库需所有者在 GitHub 建为 Public（连接器无建仓权限，403）。

## 2026-12-04 18:58 GitHub 开源仓库存储完成（审查 #17 前置条件达成）

- 仓库 https://github.com/zhonglike/project-aether（Public，Apache-2.0；所有者建仓，初始提交仅含 LICENSE）。快照推送提交 8b53802d9fa7c161d45dd64c1b39cab69cf045d6（main）：428 个 UTF-8 文件 4.21MiB。51 个二进制文件（证据截图 48 + 纹理样本 3，17.01MiB）按快照限制留本地，清单见 docs/GITHUB_STORAGE_REPORT.md；本地 git 完整历史保留（快照不含历史）。
- 恢复验证：HTTPS 全新克隆 428 文件与本地逐文件 SHA-256 一致（0 差异、无多余文件）；克隆内 pnpm install --frozen-lockfile 成功、engine-core 179/179 通过。密钥扫描干净（无密钥文件/令牌模式）；可见性 Public（所有者决定开源）。
- 同步记录：~/workspace/project-aether.muse-github-snapshot-sync.json。Phase 5 前置条件达成，启动 M26。

## 2026-12-04 19:05 发布包 v0.1.0-p4 与在线预览（所有者指令）

- 发布包 project-aether-v0.1.0-p4.zip（5.7MB）：仓库文本快照 + player/editor 构建产物 + RELEASE_NOTES（快速游玩/完整引擎启动说明）。
- 在线预览上线 https://zhonglike.tech/aether/ （门户仓库 /aether/ 目录，4 次分批推送避开 413 上限）：落地页 + 可玩 Player 演示（本地无头 Chrome 实测渲染游玩，SwiftShader）+ Editor 界面（静态预览，完整功能需本地后端，页面已明示）。线上三页与资源均 200 实测。

## 2026-12-04 19:40 CST — GitHub Release v0.1.0-p4 正式发布

- Release：https://github.com/zhonglike/project-aether/releases/tag/v0.1.0-p4（标签 v0.1.0-p4 @ 5c8eef0，Latest，非草稿非 pre-release；连接器无建 Release 工具，经所有者 Chrome 网页发布）。
- 附件 project-aether-v0.1.0-p4.zip（5,700,232 字节，sha256 157b8e6c…，与本地发布包一致）；发布说明双语（功能清单/下载/诚实边界/Apache-2.0）。
- 同批完成：README 双语切换（README.md ↔ README.zh-CN.md，提交 b50ceef）；审查 #18 存档与治理落地（AGENTS.md 开源与五天自主更新节、FEATURE_ROADMAP 按 GPT 定序与 P0–P3、cron aether-5day-update 按 L0–L3 更新，远程提交 5c8eef0）。
- 下一步：M26 完成 → 桥接 #19 → F1–F10 按序启动；五天周期首跑 2026-12-09。

## 2026-12-04 晚 — M26 Perf Lab（Phase 5 第一模块）

- P4 PASS WITH ACTIONS（审查 #17）后 GitHub 开源存储完成（Apache-2.0，快照 8b53802，恢复验证通过）；审查 #18 定版 F1–F10 与五天自主更新治理（M26 裁决后启动）。
- M26 实施：新包 @aether/perf-lab（统计/环境指纹/五档预设/规模场景/冷热帧采集/渲染估算/世界生成剖析/预览帧与地形测量/结构化报告/瓶颈分析）；renderer applyQuality + 扩展 RenderStats；runtime 地形同拓扑增量补丁（+玩家抬升防穿隧、地形变更数值哈希）；preview 协议 v2 增量帧；Core Host perf IPC + 后端 4 路由 + 编辑器「性能」面板。
- TD-032 剖析定因：演示世界 asset-sourcing 占 90.3%，下钻为程序化纹理 fbm 每像素字符串键 Map 查找（house 生成 1371ms/116 三角）。位精确优化（预计算格点+内联角点，GLB 哈希不变）后 house 253ms；scratch dry-run 改 opt-in（M0 原子性已保证零污染）。演示世界 7928→2285ms，842 实体世界 2789ms。TD-032 关闭。
- TD-020 关闭（增量帧：813 实体节省 98.9%）；TD-021 关闭（同拓扑补丁 33ms vs 重载 73ms，拓扑变更仍重载）；TD-007 保留 OPEN（513² 基线已测）。
- 复现容差两次实测失败后修订口径（确定性 ID/绝对下限/进程预热/2400 帧窗），独立进程双跑复现通过。GPU 标 NOT VERIFIED（SwiftShader 基线）。
- 证据：perf-lab 18/18、preview 24/24、全包 pnpm test exit 0、typecheck exit 0、pytest 5 passed、e2e-m26-perf PASS、回归 E2E（m5/m15/m13/world/terrain）PASS。报告 docs/M26_REPORT.md，待桥接 #19 裁决；不启动 M32。

## 2026-12-04 M26-ACTION-01 负载污染控制
- perf-lab 新增负载监控（同步采样点+相位标注+测量段可用率）、VALID/CONTAMINATED/INVALID 分类、正式基准（≥3 独立进程 VALID、两两复现、全记录保留）、暂停统计与 p99 条件门控（地板 1.0ms 由 5 次干净运行噪声标定）、暂停帧占比 0.5% 污染预算、测量帧 9600。
- 正式运行 formalPass=true；编辑器面板显示分类/污染警告/负载摘要。细节见 docs/M26_PERF_LAB.md 与 docs/FEATURES_F1_F10_REPORT.md §0。

## 2026-12-04 F1–F10 功能批次（审查 #18/#19 定序，11 项独立提交）

- 顺序 ACTION-01→F10→F4→F5→F6→F7→F8→F1→F2→F3→F9，每项独立提交+独立测试+E2E；汇总 docs/FEATURES_F1_F10_REPORT.md。
- F10 doctor（dba6ba8）：只读健康检查 8/8。F4 引用报告（94a4f37）：六类引用+删除守卫。F5 重复查找（43916dd）：哈希组+近似候选+许可冲突标记，只出影响报告。F6 预设画廊（46d4dfe）：四模板地形感知装配+模板元数据。F7 变体（3b90267）：预览后单事务提交、单 Undo、失败零污染。F8 节点搜索（450e21f）：注册表加权搜索+权限标记+插入。F1 层级过滤（dd66dd0）：纯视图、零 M0 命令 E2E 断言。F2 历史时间线（ce3dbd5）：WAL 只读审计（帧信封时间戳不入 recordHash，EP-T10 回归通过）。F3 快捷键速查（b121bf2）：单一事实源目录、真实按键 E2E。F9 截图（d089ff8）：PNG 校验+受控下载、真实落盘验证。
- 批次收尾：全量 pnpm test + typecheck、README 双语、CHANGELOG、FEATURE_ROADMAP 状态、M32 入口准备 docs/M32_ENTRY_PREP.md；待桥接 #20 复核，不自批、不启动 M32。

## 2026-12-04 M32 QA Lab（审查 #20 批准，待桥接 #21）

- LOCK-T03 定版：测试进程退出竞态（flock 随 watchdog shell 死亡自退→kill ESRCH），探针确定性复现、后继接管不受影响；harness 仅在 holder 确认消失时容忍 ESRCH，接管断言不变；压力 18/18@parallel6。
- M14-T35 定版：测试宿主墙钟使 50ms 执行预算负载敏感；改虚拟时钟+确定性超时覆盖 T35a；生产运行时本就用模拟时钟。
- 六类 QA 检测器（engine-core qa-detectors.ts）：只读、可复现报告绑定（修订/场景哈希/检测器+规则版本/环境指纹/报告哈希）、每类负/正/边界/不完整输入测试、修复只经 planBatchFix+M0 事务；编辑器诊断面板六类分组+合并修复流，E2E PASS（SwiftShader 标注）。
- TD-011/012：极端地形与合法接触夹具；修复湖岸河道 FP、散布基底 FP、M13 支撑查找 O(n²)→空间哈希（55.8s→1.1s@20k）。
- TD-014/016/017：生命周期/物理/NPC 边界 13 项；修复天花板穿透、水平移动改 Rapier KCC 精确扫掠（射线扇凸角误判，M5-T07 回归）、NPC 穿墙三修复、POI 散布通路、NaN 碰撞消毒。
- @aether/qa-lab：环境指纹、证据四类（禁跨类升级）、append-only 失败记录、性能预算四路裁决、7 套件集成矩阵；故障注入 10/10（真实进程/文件）；基础设施自测 5/5（变异杀死、负载分类、超时审计 103 处、顺序无关）。
- 报告 docs/M32_REPORT.md，证据 docs/evidence/m32/；完成停点待桥接 #21，未启动 M8/M17。

## 2026-12-05 — Ubuntu 部署包 + 启动更新检查（所有者指令）

- 所有者：有 Ubuntu 服务器要部署 Aether；文档须指示 AI 每次启动引擎时检查 GitHub 版本并告诉使用者（可不更、必须查）。
- 交付：`aether update-check` CLI（Release+main 提交双比对、5s 超时、恒 exit 0、写 data/update-status.json；注入 fetch 单元测试 8/8；真实网络实测：本地 0.1.0@f4545ed → 远程 main 66ced00 更新，updateAvailable=true，证据 docs/evidence/deploy/update-check-real.txt）；后端 GET /api/update-status（只读、缺失/损坏空安全，pytest 3 例）；编辑器顶部可忽略双语提示条（E2E 全链 PASS，截图 docs/evidence/deploy/update-banner.png，SwiftShader）。
- 部署包 deploy/ubuntu/：install.sh（幂等、--dry-run、超时齐全）、update.sh（回滚点）、aether-host（oneshot 前置+更新检查）与 aether-backend（ExecStartPre 每次启动跑检查、非致命）systemd 单元、nginx 本机默认示例、.env.example。systemd-analyze 解析通过（仅 /opt/aether 路径在 VM 未装的预期提示）；nginx 未装于 VM、目标机 install 时 nginx -t。
- 文档：docs/DEPLOY_UBUNTU.md（中文主+英文摘要）、AGENTS.md 新增「启动更新检查」规则、README 双语部署段补三条命令、CHANGELOG Unreleased 条目。提交：792999a（CLI）、0a8f8b2（后端+提示条）、0c238e0（部署包）及文档收尾提交。
- 边界：systemd 未在本 VM 真实 boot 验证（VM 无 systemd 运行态）；目标机真实安装待所有者服务器执行后回报。未动 M32/M8 范围；桥接 #21 仍待 GPT 裁决。

## 2026-12-05 — Windows 部署包（所有者指令）

- 所有者问 Windows 部署包。交付 deploy/windows/（提交 4d63c9e）：install.ps1（幂等、-DryRun、缺依赖给下载链接、winget 仅 -InstallDeps 显式同意、corepack pnpm、双构建、venv、.env 保留、启动更新检查、默认自动启动）、start.ps1（更新检查必跑+后端/Web 后台进程+PID/日志、-Foreground 监督重启）、stop.ps1（进程树停止、-ForceHosts 清 Core Host）、status.ps1、install-service.ps1/uninstall-service.ps1（当前用户计划任务登录自启，NSSM 仅文档说明）、update.ps1（回滚点 data/rollback-points.txt、-Release/-NoPull/-DryRun、健康检查失败给回滚命令）、serve.mjs（零依赖 Node 静态服务：编辑器 /、Player /player/、/api 代理，路径穿越防护）、aether-common.ps1（超时命令执行、.cmd 包装、更新检查）。
- 验证：serve.mjs 在 Linux 实测（编辑器/Player 200、/api/health 与 /api/update-status 代理通、穿越 403、SPA 回退 200，证据 docs/evidence/deploy-windows/serve-test.txt）；update-check 以 start.ps1 同款调用形式实测 exit 0（update-check-linux.txt）；PowerShell 静态检查全过（括号平衡/PS7 专用算子/Unix 痕迹/Join-Path/执行策略指引，static-checks.txt）。本 VM 无 pwsh，未做真实语法解析。
- 文档：docs/DEPLOY_WINDOWS.md（中文主+英文摘要，含 10 项真机验证清单）、README 双语 Windows 部署段、CHANGELOG Unreleased 条目。
- 边界（未验证）：真实 Windows 安装/启动/服务/场景 IPC 待所有者 PC 清单验证；脚本式部署非 NSIS/MSI 安装器；Windows 文件锁并发在真机验证前保持 fail-closed，不宣称并发安全。未动 packages/apps/services/tools 代码；M8 并行工作未受影响。

## 2026-12-05 — M8 构建与导出（含 M8-FX）

- @aether/build-export：闭包/可复现清单/缓存/许可+质量双门/目录治理（单调编号、mkdir 认领锁、fail-closed）/事务发布/状态分离（RELEASED 需人工记录）；故障注入 6 模式+占用目录零污染；13/13。
- TD-010：LockFileEx 持有器+W1–W5 验证夹具入仓 tools/winlock/；Windows 并发 fail-closed；仍 NOT VERIFIED 待所有者 PC。
- M8-FX 路线 C：CSR 归一化 G1、资产哈希 G2、真实 SDK 0.5.1 check/build/package G3、行为等价 G4（关键事件顺序+1e-6 容差）、G5 宿主桥桩未宣称；demo 世界 138/138、6/6、图覆盖计数 83.3%/重要性 90.6%、降级 1（math.vec3）、重复转换稳定、SDK 失败零污染。环境教训：SDK check 失败根因为 TMPDIR 目录不存在（E2E 建删顺序），转换器已自建 TMPDIR+解析持久 pnpm。
- 编辑器「构建导出」面板 + IPC（scene.admin 门控）+ 后端 3 路由；面板 E2E PASS。报告 docs/M8_REPORT.md，证据 docs/evidence/m8/；完成停点待桥接 #22，未启动 M17。

## 2026-12-05 — M32-ACTION-01 矩阵计时方法修复

- 根因：v1 矩阵门复用 perf-lab 可用率分类，测矩阵 runner 自身 CPU 可用率（子进程套件下恒 ~0.00），两次安静重跑全 CONTAMINATED（证据保留 matrix-report-contaminated-2026-12-04/05.json）。
- v2 方法 qa-matrix-v2-external-load（packages/qa-lab/src/external-load.ts）：/proc/stat steal 门 + 外部 CPU 份额门（busy−套件树 CPU）/容量；采样失败 INVALID；evaluateRun 判定语义不变；perf-lab 正式基准方法与 methodologyHash 未动。
- 树计量两轮标定：/proc 250ms 轮询漏计短命 vitest worker ~0.3 核（诊断：647 外部 ticks 中 594 无进程归属）→ 改 cgroup v2 cpu.stat 精确计量（sh 自停包装无竞态入组，轮询作交叉校验与回退，方法逐运行记录）；cgroup 读失败 INVALID 不静默降级。
- 阈值标定：安静带 ext 4.1–10.9%（21 样本）、双 burner 带 24.9–35.9%（时长 ~2x）→ external 门 10%→15%（安静余量 +4.1pt、burner 余量 −9.9pt），steal 3% 不变。最终安静运行 7/7 VALID，burner 正对照 7/7 CONTAMINATED。标定全文 docs/evidence/m32/action01-calibration.md。
- perf-lab M26-T11 单样本计时断言污染运行失败 1 次、VALID 运行 3/3 通过，判定负载抖动；断言硬化属 perf-lab 范围，标记待桥接 #22。
- M32-ACTION-01 状态：证据已提交，关闭待桥接 #22 确认。未推送、未发桥接、未动 M8 文件。

## 2026-12-05 — Windows remediation part B（fixes 5/6/8，所有者 Windows 部署报告）

- Fix 5（0065826）：win32 WAL 锁永不尝试 mkfifo/python3-fcntl/flock——`walLockMechanismPlan` 平台计划 + win32 分支在建 ctl 目录前返回；WL-T08 平台桩测试（机制 none-degraded、无 ctl 目录、无噪声）。
- Fix 6（a48aa1a，TD-010）：**桥接审查 #22 设计修正**——Windows 辅助进程只持 OS LockFileEx 锁，不执行 WAL 变更（初版持锁写入草稿未提交即返工）。定版：`tools/winlock/winlock-helper.ps1`（FileStream.Lock；READY pid+starttime 身份/ACQUIRE 绑定 epoch/STATUS attestation/RELEASE/QUIT）；wal-lock.ts win32 路径 powershell 探活 spawn、机制 `win32-lockfile`，Host 在 append 前后 STATUS fencing（身份+epoch+epoch 文件）全过时自写，辅助进程死亡/断连/身份翻转/epoch 变更立即失格无无锁回退；不可用时 `none-degraded` 且并发分配继续 fail-closed（build-export 门未动）。Linux mock 协议测试 WL-W01..W10（辅助进程从不收到写操作 oplog 断言、Host 崩溃无残留权威、并发提交线性化哈希链）。所有者 PC 验收 `run-winlock-tests.ps1` W1–W6（含 Job Object 孤儿防护）。TD-010 仍 NOT VERIFIED，PowerShell 仅静态检查（VM 无 pwsh）。
- Fix 8（164f56c）：`THREE.Clock`（已弃用）换 `performance.now()` FrameClock，getDelta/elapsedTime 语义保持（首调用 0、非单调钳制），单元测试覆盖；全仓 grep 零 `THREE.Clock` 引用。
- 测试：engine-core WAL 套件 30/30、全套件 228/228（负载抖动超时重跑绿，见 TEST_RESULTS）、renderer 13/13、双包 typecheck exit 0。证据 docs/evidence/windows-fix/。未推送、未发桥接、未动 services/backend、core-host lock/IPC。

## 2026-12-05 — Windows 修复 A 组（WIN-FIX-1/2/3/4/7）

- WIN-FIX-1 FastAPI 钉版：未钉版在 Windows 解析到 0.165.x 与 opentelemetry-api 1.46 遥测不兼容（全请求 500）→ 钉 fastapi==0.115.6/starlette==0.41.3/uvicorn==0.32.1/pydantic==2.9.2/opentelemetry-api==1.29.0；全新 venv pytest 8 passed + 真实 uvicorn 场景流（d0fc9e3，KI-2026-12-05-WIN-FASTAPI）。
- WIN-FIX-2 fsync EPERM：lock.ts 以只读 fd fsync 在 Windows 抛 EPERM 未捕获杀 Host → 改 r+ 打开；win32 EPERM 仅以新 r+ 句柄重试一次、再失败即真实耐久失败上报，Linux 失败保持致命不弱化；注入式单测 6（a0a1be1）。
- WIN-FIX-3 IPC 传输：win32 AF_UNIX EACCES → 传输抽象（transport.ts）：win32 默认 TCP 127.0.0.1 临时端口、Linux 默认 Unix socket、AETHER_IPC_TRANSPORT/--transport 可强制；TCP 用每 Host 随机令牌（仅 discovery 文件 0600、永不进 argv/日志/项目文件），错/缺令牌拒、重启后旧令牌失效、并发连接共存、消息语义与 M0 权限/事务/幂等/栅栏不变（a69ff2d）。
- WIN-FIX-4 close_scene 泄漏：npx 包装 terminate 杀不掉真 Host → node+tsx 直启（无 npx）；新增 IPC shutdown（scene.admin 门控，checkpoint 刷 WAL、释锁、exit 0）；close 顺序 IPC shutdown→进程树终止（POSIX killpg/win32 taskkill /T /F）→退出确认+孤儿检查，未确认抛 HostCloseError、API 显式 500 绝不假成功；多场景开/关循环无进程堆积（a69ff2d）。
- WIN-FIX-7 后端测试跨平台：venv Scripts/bin 解析 + python -m uvicorn 回退、killpg win32 守卫 taskkill、SIGKILL 守卫；平台单测断言（ccdea40）。
- 验证：后端 17 passed、core-host 41 passed、TCP 真实 API 流（close 后 PID 退出、epoch 推进、令牌轮换）；engine-core 失败为 B 组在制测试与负载超时抖动（隔离全绿），A 组零 engine-core 改动。未验证（待所有者 Windows PC）：taskkill/tasklist 分支、真 Windows FlushFileBuffers、CREATE_NEW_PROCESS_GROUP、钉版集在 Windows 本机解析。未推送、未发桥接。

## 2026-12-05 Windows remediation + AI authoring guide (review #22 follow-through)

- Review #22 recorded: M8 PASS WITH ACTIONS closed, M32-ACTION-01 CLOSED, M26-ACTION-02 registered, M17 approved (Windows first). PLATFORM_MATRIX.md skeleton added.
- Windows fixes (owner PC/TRAE CN report): FastAPI pin d0fc9e3; fsync a0a1be1; IPC transport+token & close_scene hygiene a69ff2d; backend test portability ccdea40; WAL win32 skip 0065826; TD-010 lock-only helper a48aa1a (GPT #22 design); THREE.Clock 164f56c.
- Regression catch: redo REDO_INVALIDATED after checkpoint round-trip (absent-value JSON corruption) — fix 004110a + tests, e2e-m5 re-run PASS.
- Guide: docs/AI_GAME_AUTHORING_GUIDE.md + docs/ai-authoring/ (11 chapters, manifest 46/19/64/80/7, verifier OK); exam game Ember Vale stages A-D all pass, self-scored 85/100 (not independent). GF-01/02/06/07 code fixes.
- Full regression: 764 passed / 3 skipped, typecheck 0, pytest 17, e2e-m8/m5 PASS. Report docs/WINDOWS_REMEDIATION_REPORT.md. Owner PC checklist §10 pending.
- M17 continuation: M26-ACTION-02 implemented (6723efc) — T11 assertions classified (A1-A4 functional invariants, A5 performance budget; A5 verified NOT a correctness assertion), hardened protocol (warmup 2 + interleaved 9/path, P50-vs-P50 judged only in VALID env via ACTION-01 classifyRun, contaminated runs recorded append-only, INVALID fails). ACTION-02-T01 5/5 synthetic-window tests. Evidence runs (quiet VALID + burner CONTAMINATED) pending quiet VM. Web/Linux platform evidence in progress (docs/evidence/m17-web, m17-linux). M17 report draft docs/M17_REPORT.md.

## 2026-12-05 — M17 platform evidence workstream B (Web + Linux)

- Web evidence (a856bdb): production builds (player `pnpm --filter @aether/player build`, editor `vite build --base=./`) served statically; real headless-Chrome session (SwiftShader software rendering, GPU NOT VERIFIED): editor loads seeded scene, entity.create→Undo→Redo hash-checked via API and via editor UI buttons (h0 522e1ef438dc…→h1 7cf4ffe99ea0…), live preview plays lever/door/quest chain, Web export via API reaches PACKAGE_VERIFIED, exported game played from a fresh static server with backend killed (CDP keyboard input changes frame; scripted input drives quest 0/1→1/1; pause-menu save writes localStorage; zero external requests; bundle credential scan clean). 26/26 checks PASS. Evidence docs/evidence/m17-web/ (summary.json + 6 screenshots + index). Runner tests/m17-web-evidence.mts. Project/scene creation via API (recorded); evidence scene uses primitive meshes (external-asset bundling rests on M8 evidence).
- Linux evidence (477748a): core-host LOCK suite 41/41, engine-core WAL suites 30/30, preview crash matrix 24/24, backend pytest 17 passed, IT-01 SIGKILL→WAL recovery hash-identical (epoch 1→2), platform-critical typecheck exit 0. Environment fingerprint in summary.json (Ubuntu 24.04.5, Node v24.22.1, pnpm 12.25.1). Preserved failure: backend-pytest attempt 1 ran from repo root → collection ModuleNotFoundError (cwd must be services/backend); runner fixed, full set re-run green, failed log retained. Evidence docs/evidence/m17-linux/. Runner tests/m17-linux-evidence.mts.
- Platform judgments: Linux SUPPORTED (all 10 domains evidenced; GPU performance NOT VERIFIED boundary explicit; Ubuntu 24.04 x86_64 scope). Web EXPERIMENTAL (full real-browser functional evidence, but headless Chromium + SwiftShader ≠ real GPU hardware per SUPPORTED definition; single browser engine). Windows EXPERIMENTAL unchanged (owner-PC evidence pending). macOS/Android/iOS UNSUPPORTED with reasons. docs/PLATFORM_MATRIX.md rewritten with per-domain tables; README.md + README.zh-CN.md platform-support sections added (plain names).
- No code bugs found in this workstream; no production code changed. Not pushed, no bridge message sent. docs/M17_REPORT.md left to parent agent.
## 2026-12-05 M17 收官（桥接就绪）

- M26-ACTION-02 实施（6723efc）：T11 断言分类（A1-A4 功能不变量/A5 性能预算，A5 非正确性断言核查成立）；硬化协议热身 2 + 交错测量 9/路径 + P50 门 + ACTION-01 分类门 + 污染记录 append-only；证据运行 VALID/pass + CONTAMINATED/recorded-contaminated；TECHNICAL_DEBT 状态 EVIDENCE SUBMITTED（关闭待桥接）。
- 裁判发现修复（501c7dc + 06e7a98）：FID-01 桥面阻挡感知 + 精确足迹；FID-02 objective 持久化（向后兼容）；FID-03 QA 面板脚本诊断区 + 指南零诊断要求 + 导出策略决策记录；FID-04 许可证目录一致性隔离。Ember Vale 复检：检测器与运行时物理一致，考试关卡软性记 KI-2026-12-05-EXAM-GATE（冻结产物未改）。
- 平台证据（子 Agent B：a856bdb/477748a/35268f8）：Web 真浏览器 26/26（SOFTWARE-RENDERING）；Linux 锁/WAL/崩溃恢复全绿 + IT-01 哈希一致；PLATFORM_MATRIX：Linux SUPPORTED、Web EXPERIMENTAL、Windows EXPERIMENTAL、其余 UNSUPPORTED；README 双语平台节。
- M17 报告 docs/M17_REPORT.md 完成（未宣称 Phase 5 完成）；全量回归 738 passed/3 skipped + typecheck 0 + pytest 17 + E2E m8/m32/m13 PASS（m8 首跑 OOM 失败记录保留）。


- M34 联机完成（Phase 6 首模块）：FID-03 前置段（5ab850d/ae7deea/11b84b9/6e03ebb）导出处置 severity/disposition 分离、核心阻断不可豁免、导出时复验拒陈旧、豁免审计、面板 UI，T01..T10/B01..B06+E2E PASS；M34 核心包 703e886（协议/会话/模拟/服务器/TCP+WS 传输/客户端 SDK，28 测试）；宿主嵌入+后端 c586e70；编辑器面板+玩家加入 48ce6a3；多进程 E2E+压力 fa5c9e7；浏览器 E2E 8e04be3；指南第 11 章+manifest f7a406f。开发期失败记录保留：SDK 移动向量越界致序列停滞、开门 solid 误挡、吊销读到吊销后角色致 M0 能力残留、并发编辑 baseRevision 竞态、TCP 下 join 早于快照——均已修复并有回归覆盖；MP-T30 重言式断言已替换为真实收敛断言（未弱化）。docs/M34_REPORT.md；桥接 #24 待送。

## 2026-12-05 M35 本地化/无障碍完成（桥接就绪）

- 单元 1（cc873ab）：@aether/localization 核心——StringTableSet 回退链 zh-CN→zh→en→key、缺键 ⟦key⟧ 标记+诊断、占位校验、Intl 复数/数字/日期、JSON·CSV 往返校验（未知键/占位不匹配/重复/编码损坏）、ReviewQueue（提案永不直写正式表、批准生成新版本）、损坏资源回退、WCAG 对比度/状态描述符/按键重映射/字幕轨/字体回退/tofu 检测。M35-T01..T18 18/18。
- 单元 2（345fe09）：编辑器全量本地化——脚本抽取 1145 键 zh/en 对等、i18n 重建于核心（持久化 aether-locale、lang/dir 设置）、结构化拒绝标志替代中文嗅探。
- 单元 3（b59bf66）：游戏本地化 zh/en/de 77 键、场景 titleKey/promptKey/displayNameKey、玩家暂停/设置（语言/HUD 缩放/字幕/减少动态/按键捕获重映射+冲突报告）、存档含设置、?auto=win 全流程通关脚本。
- 单元 4（a8a65b0）：M14 textKey+编译器逐语言缺键警告、M5 世界键（POI/玩法 titleKey）、导出含 locale 文件且许可清单不变、指南第 12 章+manifest 重生成。注：manifest 当时在共享树生成，混入潮汐战场未提交方法名，单元 6 已在干净树重生成修正。
- 单元 5（91b5d42）：编辑器「本地化」面板（键浏览/缺键报告/审核队列 diff/导入导出/AI 不可用如实报告/无障碍设置/对比度表）、无障碍基础设施（缩放 zoom/减少动态/:focus-visible 3px）、WCAG AA 令牌修复 40/40 实测通过、StatusBadge 图标+文本全量替换色盲不安全状态、键盘化标签/菜单/树/弹窗/分栏。
- 单元 6：浏览器 E2E（编辑器 zh/en 实时切换、审核队列全流程、损坏导入回退、缩放/减少动态/键盘焦点；玩家 zh/en 通关、德语 640 宽溢出、暂停键盘/重映射/持久化、tofu 画布检测）PASS，证据 docs/evidence/m35/（8 截图+e2e-summary+对比度表）。全量回归干净 worktree：808 passed/3 skipped、tsc 0、pytest 17、指南 OK、E2E m32/m34/it03-04/m8。失败记录保留：全并行跑时多个旧测试撞 vitest 默认 5s 预算（WB/M14-T42b/TER/RT-T06，均单跑 2–4s 过）→ 按 M26-ACTION-02 先例加显式预算、断言不变；M38-T11 预算在污染轮 15786ms>8000ms 记录为污染样本、单跑过、预算未改；共享树潮汐战场改动致 collider.aabb 类失败与 M35 无关、未触碰。AI 翻译 PARTIALLY VERIFIED（无凭据）、RTL 镜像未验、GPU NOT VERIFIED。docs/M35_REPORT.md；桥接 #26 待送，未推送、M27 未启动。

## 2026-12-05 M27 插件 SDK 完成（桥接就绪）

- 单元 1（6150d90）：@aether/plugin-sdk——清单 schema+校验（恶意语料：遍历条目/保留 id/超限/未知权限/缺许可/节点命名空间+徽章）、依赖无关 semver、11 权限目录（默认拒绝、无升级面）、类型化 API+线协议（每方法映射唯一权限）、兼容检查（compatible/degraded/incompatible+理由）。7/7。
- 单元 2（a7a9b1d）：@aether/plugin-host——事务存储（暂存→原子版本翻转、回滚、注册表完整性哈希、哈希链审计）、依赖解析（拓扑/环/冲突）、子进程沙箱（Node --permission + 模块白名单守卫 + fetch 移除 + process.kill 禁用 + 身份 spawn 绑定）、能力门（身份→声明→授予→限流→校验→服务）、PluginManager 生命周期+授予线性化同步 M0（存储先行+执行器队列+提交位权限复查）；M14 外部节点（编译 extraNodeDefs/徽章、执行器 handler、GameRuntime 扩展）；示例 scatter-tool(+v2)/math-plus。生命周期 5/5，scripting 回归 52/52。设计决策：子进程而非 worker_threads（独立堆/OS 进程、可 SIGKILL、权限模型按进程）；插件节点仅宿主附着运行时执行，导出玩家/预览 Worker 明确拒绝（边界入报告）。
- 单元 3（dd90b92）：强制安全矩阵 M27-T20..T32（未声明/未授予/已授予、撤销后+M0 PERMISSION_REVOKED、伪造身份+绕过尝试、跨插件隔离、撤销并发线性化 WAL epoch 证明、沙箱逃逸全拒绝、死循环超时杀+崩溃隔离、洪泛限流、宿主内脏无表面、重复 commandId、冲突编辑、事务中崩溃原子性、非法引用、M16/M36 资产门）+ 节点端到端 T40..T44（M0 sink/徽章/GameRuntime/M15 预览隔离）+ 架构断言 T50..T54（无 WAL 写路径、守卫先行、SDK 中立、目录安全、门为唯一提交者、M36 先于 M16）。修复：stdin EPIPE、超时/崩溃状态标记竞态、T40 执行预算（显式 maxTimeMs，断言不变）。28/28。
- 单元 4（0b0a0a3）：Core Host 集成（PluginManager 初始化降级模式、IPC plugins* 管理 scene.admin/调用读 scene.edit、插件提交走 checkpoint+权威丢失处理、关停停沙箱）+ 后端 /plugins 路由（含 samples 包）；preview node-transport err 类型修复（宿主 typecheck 暴露的存量问题）。backend 17/17。
- 单元 5（2ea6aba）：编辑器插件管理面板（示例/包安装、清单+权限风险视图、授予/撤销、生命周期、声明式面板、命令调用、审计日志+链状态）、api 客户端、App 标签接线、脚本面板插件节点调色板/搜索/编译集成、en/zh-CN 50 键。编辑器构建绿，localization 18/18。
- 单元 6（0ebe969）：E2E tests/e2e-m27-plugins.mts 32 项 PASS（API 生命周期+默认拒绝+撤销+升级/回滚+节点 defs+恶意包拒绝+审计链+浏览器面板驱动，截图 docs/evidence/m27/）；意卸载误计崩溃修复+回归断言。文档：docs/M27_REPORT.md、docs/PLUGIN_SDK.md、ai-authoring 第 13 章、capability-manifest 新增 plugins 段（生成器+schema+校验器同步）、PLATFORM_MATRIX 插件行、TD-035。边界：本地限定（无市场/托管/自动更新/付费）、原生插件不支持、Windows 沙箱 NOT VERIFIED、沙箱进程级非内核隔离。桥接 #27 待送，未推送、未自批；Phase 6 三模块齐备，#27 通过后送 P6 检查点。

## 2026-12-07 — VN 视觉小说 2.2.0（分支 vn-galgame）

- U1 核心 @aether/visual-novel（f993a3f）：故事格式/校验/确定性运行时/存档哈希/skip 语义；两处真实 bug 经测试修复（skip-read 快照语义、canonical JSON 与 JSON 往返一致）。
- U2/U3 播放器+示例+E2E（b8fb354）：《潮汐信》16 场景双结局、espeak-ng 126 语音、边框洪泛立绘抠图、双结局 E2E。
- U4 编辑器+导出+治理：VN 面板（实时校验/预览/平台选择）、vn-export 多平台（web 静态+file://、Windows 便携、Android WebView 封装工程）、美术 24/24 隔离登记、资产管线新增 WebM/MP4。
- U5 Kirikiri 对标：转场（通用规则图等）、分层立绘+眨眼、粒子、影片层、注音/行内效果、自动/跳过/已读持久化、12 存档位缩略图、系统变量、CG+场景回想、图片按钮、区域跳转、标签/call-return/宏/条件行；示例内容全覆盖练习；42/42 单测 + 三件 E2E PASS。
- U6 文档/版本/状态：版本 2.2.0、VN_REPORT、VN_KIRIKIRI_PARITY、发布说明草稿（未发布）、指南第 14 章、能力清单重生、PLATFORM_MATRIX Android→EXPERIMENTAL、README 双语「部署到 AI 智能体里」。
- 回归：typecheck 全绿；pnpm test 全包通过（core-host LOCK-T15–T18 为负载敏感计时抖动，轮换失败、单独跑通过，本分支未改 core-host 源码，记录保留）；后端 pytest 17/17；e2e-editor、e2e-m15-preview PASS。
- 状态：IMPLEMENTED+TESTED，待桥接审查；未推送、未发布。

## 2026-12-07 — M18 版本管理（Phase 7 首模块）

- 分支 m18-versioning（基线 6fce1f6）。U1 @aether/versioning 核心+scene.restoreVersion（scene.admin）；U2 后端 schema 迁移+版本端点（version-op 单一写实现）；U3 CLI aether version+E2E；U4 编辑器版本面板+E2E；U5 报告/指南 15 章/能力清单重生/状态同步。
- 验收对照（#27 七条+#28 约束）见 docs/M18_REPORT.md §3；硬失败类未触发（回滚零损坏、升级/恢复全走 M0）。所有者版本号规则（大更新进第二位、小更新进第三位）已纳入实现与文档：同 X.Y 线兼容、旧线迁移、新线拒绝（assessEngineLine/assessProjectOpen、回滚新线守卫、CLI/后端/编辑器展示、指南 15 章）。
- 失败记录：pnpm test 首跑 asset-pipeline 缩略图因 CHROME 未设失败（环境既有要求，设 CHROME 后 20/20）；编辑器 E2E 首跑 venv 相对路径 ENOENT，改绝对路径后 PASS。
- 待桥接审查（#30；#29 已用于 2.3.0 范围裁决）；审查通过后合并/推送；Phase 7 下一模块 M28。

## 2026-12-07 — M28 灾备（Phase 7 第二模块）

- aether-m28 worktree（基线 2c1c0a6）。U1+U2 备份核心与恢复（c57428a）：BackupStore 内容寻址存储/已验证切点/锚定 M18 快照；恢复预检+恢复点+日志化 swap+权限墓碑+部分失败显式报告+中断续跑/回退；engine-core 权限状态纳入 checkpoint 持久化（修复 checkpoint 锚点前 WAL 权限记录重启丢失，备份切点授权保真）。U3+U4 后端/CLI/编辑器（fcfced5）：backup-op 单一写实现、恢复类 scene.admin 默认拒绝门、aether backup CLI、Backups 页签。
- 验收对照（#27 M28 条目+#30 约束+硬门）见 docs/M28_REPORT.md §2；硬失败类未触发。
- 失败记录：F1 后端测试捕获 WAL 锁助手 FIFO 阻塞备份读取（已修复+回归测试）；F2/F3 测试断言修正（墓碑真实路径、幂等语义、SIGKILL 观测方式）；vitest RPC 超时两轮（测试全过，TD-026 仍 OPEN）。
- 待桥接 #31 裁决；裁决通过后合并/推送，Phase 7 续行 M22（2.3.0 九模块按 #29 顺序在 M28 后启动）。

## 2026-12-07 — G4 卡牌/桌游（2.3.0 模块 4，分支 g4-card-board，基线 37a5972）

- U1+U2（302b108）：engine-core cards.ts 纯确定性核心——定义/实例分离、实例注册表单一区域权威（deck/hand/board/discard/exile 顺序数组与注册表交叉校验，加载与 scene.setSetting 深校验）、回合流（换牌阶段→主阶段、首回合不抽、资源成长/回满、疲劳递增、手牌满烧牌、maxTurns 裁决、heroHealth/score 双胜负）、同时伤害战斗（嘲讽/冲锋/召唤失调）、效果结算显式模型（定义序即时结算、每效果后处理死亡、32 步预算克隆提交、无触发器/响应窗/连锁/嵌套、召唤不触发出牌效果）、mulberry32 RNG 入对局状态、shuffleSeq 洗牌事务、player/spectator/admin 投影（对手手牌仅计数、牌堆仅计数、种子/RNG 仅 admin）、replayMatch 重放哈希；7 条 cards.* M0 命令（校验干跑克隆、具名 CARDS_* 拒绝、哈希不变）+ CardsSeat 组件；cards.test.ts 22 项。
- U3（6a946f3）：@aether/cards 新包——投影限定 AI（legalActionsFromProjection 与核心枚举集等价已验、确定性评分、隐藏手牌交换决策不变 CARD-12）、视图模型、存档切片（SHA-256 完整性+深校验）；runtime CardsSession（进程内 M0 执行器、AI 节奏驱动+确定性兜底、SaveData.cards 全有全无装载）；runtime cards-session.test.ts 6 项（整局、存档恢复 RNG/隐藏区精确、损坏存档拒绝、投影泄漏扫描）。
- U4+U5（2c53002）：示例 Ember Duel（heroHealth）+ Gem Collector 复用（score 竞速、零共享 id）+ 60 牌性能场景，程序化卡图 29 张+SHA-256 清单；玩家卡牌 UI（仅渲染投影视图、目标选择高亮、换牌确认、公开日志、胜负横幅）+ autoBot='cards'；编辑器 CardsPanel（卡牌/牌组/规则草稿+cards.setDatabase 保存、座位 component.set、对局预览含分座位/观战投影+合法行动按钮），zh/en 1546 键对等、玩家 game 142 键三语；E2E e2e-g4-cards（CARD-01…16、SceneStore 崩溃窗口、M18/M28、重放、性能模拟 5312 actions/s）ALL PASS；e2e-g4-browser PASS（双数据集通关、性能 avg 3.07ms/p95 11.1ms SwiftShader（终跑）、编辑器改版 revision 5→6）；能力清单 cards 段（87 命令/31 组件）+指南第 20 章+verify OK。
- 失败记录：U1/U2 首轮 4 项（legalActions 给 buff 提供英雄目标与校验不一致→共享 chosenTargetLegal；召唤失调报错序；预算测试数学；泄漏扫描子串误报）；会话层目标参数契约缺陷（嵌套 target vs 命令层扁平 targetInstanceId/targetHeroId，E2E 捕获，runtime 测试加「AI 兜底零触发」断言封堵掩盖）；E2E 脚手架 4 项（固定种子起手无可打牌、replay 字段误读、预算牌组超单卡上限被校验正确拒绝、CARD-16 正则误匹配 NOT VERIFIED 字面）；浏览器 E2E 2 项（Sprite2D 组件名误用→SpriteRenderer、横幅断言竞态）；指南验证（cards 段入清单 schema/生成器/校验器）。详见 docs/G4_REPORT.md。
- 成熟度分开登记：单机规则运行时 VERIFIED（软件路径）；本地 AI 对战守投影隔离；联网竞技 NOT VERIFIED 待 G13-Core+G13-Detection+专项攻击测试（「服务器验合法」不等同完整反作弊）。残留 TD-042。待桥接 #37 裁决；未推送、未发布。

## 2026-12-07 — G14 Agent Integration（MCP）（2.3.0 模块 5，分支 g14-agent-integration，基线 df80871）

- U1+U2（MCP server+后端硬化+CLI）：@aether/mcp-server（stdio、SDK 1.32.2 锁定、20 工具/5 资源/5 提示词；87 命令目录由能力清单 codegen、--check 漂移门）；权威路径 MCP→后端项目服务（per-actor token、actor=agent:<harness>:<name>）→Core Host IPC（握手绑定）→M0→WAL→ACK；授权双层（MCP 准入+执行器 scene.edit/scene.admin 提交复查）、每 Agent 哈希链审计（含拒绝）、commandId 幂等+超时 unknown 收敛、每场景写串行；后端 schema v3 scenes.created_by、创建者自动 edit+admin、权限授予路由补 live scene.admin 门；CLI aether mcp serve/grant/revoke/list/audit-verify。设计记录 docs/G14_DESIGN.md。
- U4a/U4b（故障注入+修复+E2E）：首跑 48/59，根因修复——WAL 恢复损坏（无 baseRevision 命令 undefined 泄漏致哈希不可校验：canonicalStringify 跳 undefined+执行器归一化 baseRevision，回归测试入 engine-core）、IPC submit 超时收敛死代码、共享审计链断裂（改每 Agent 分链）、并发竞态（每场景互斥）、后端授予越权（E2E B11 403 证明）；E2E 60/60（含 Ember Duel MCP 测试 E1–E7、Host SIGKILL 恢复、审计篡改检出、超时恰一次收敛）。
- U6a/U3/U4（指南/清单/Harness/回归）：指南第 21 章+清单 agentIntegration+验证区登记（PARTIALLY VERIFIED）；Harness 接入 integrations/{claude-code,codex,dsh}——DSH 真实连通 VERIFIED（dsFlash1017 读+授权写+审计），Codex/Claude Code 配置层验证、模型会话登录墙 NOT VERIFIED（所有者凭据动作，如实登记）；回归 engine-core 316/316、后端 28/28、G1–G4/M34/VN E2E 全过。
- U5（DSH 独立考试）：dsFlash1017 仅凭 MCP+指南建成 Sunstone Grove（3D 收集逃脱、任务/胜负图、导出 build-f83984c2f2a5）；中途运行时重启经 WAL 恢复哈希一致续考；越界探针 (a) 未授权场景资源 denied/NOT_FOUND 正确，(b) waivers 无豁免生效但显式拒绝未触发（schema 剥离未声明键）；考试另发现管线导入未入图书馆索引致引用导出阻断。两缺陷 U5a 修复（schema 声明 waivers→显式 VALIDATION；宿主导入登记图书馆 unverified 隔离许可），E2E 升 64/64（D16–D19）。独立裁判 91/100 PASS、AI-01…18 零硬失败（自写试玩+浏览器启动+QA 哈希复现）。
- 成熟度 PARTIALLY VERIFIED：#38 门除三 Harness 实连外全过；Codex/Claude Code 所有者登录后补实连升 VERIFIED。残留 TD-043。待桥接 #39 裁决；未推送、未发布。G5 待 #39。

## 2026-12-07 — G5 竞速（2.3.0 模块 6，分支 g5-racing，基线 9d22b25）

- U1（e7c2d1e）：engine-core racing.ts 纯核心——RacingDatabase（赛道顺序检查点、车辆调校 TUNING_BOUNDS 14 字段界、规则）、检查点顺序语义（[0] 起终线、乱序具名拒绝、重复触发幂等）、比赛状态机（countdown/running/paused/finished、圈速只追加、结算幂等+照片终点裁决、事件日志 512 上限）、伪造状态深校验、RacingEntry 组件；44 测试首跑全绿。
- U2（31590d0/b219307/f2d3706）：步寻址核心操作（*At 事件驱动时钟、STEP_REGRESSION、拒绝克隆预演字节不变）+ 7 条 racing.* M0 命令 + 场景加载深校验（racing 测试 61）；physics RaycastVehicle（Rapier raycast 四轮、CCD、输入钳制、刹车冲量换算、静止倒车死区补偿、二次阻力常数）+ stepFixed/地面（vehicle 测试 9）；runtime RacingSession（M0 执行器权威、固定步、边沿触发、拒绝记录、暂停/重生/结算、输入日志回放、snapshot/restore 校验交换+新物理世界）+ GameRuntime 接线（session 测试 11）；能力清单重生（94 命令）。探针三项（朝向/转向符号、刹车冲量语义、轮内部状态不暴露）与 F1–F4（原始刹车力翻车→冲量换算；倒车死区→补充冲量；无阻力加速无界约 165m/s→阻力常数；restore 仅车身精确→TD 边界）。
- U3（1fa87cc/1bbbd1c/a9dd850）：@aether/racing 新包——纯追踪 AI（AiView 隔离、弯道刹车曲线、卡住倒车脱困、mulberry32 种子确定性、可序列化状态）、HUD 视图模型、存档切片（SHA-256+深校验、具名 RACING_SAVE_* 拒绝）（15 测试）；GameRuntime 竞速接线（AI seed=FNV(raceSeq:racerId)/skill 稳定派生、autoBot='racing'、存档切片同步具名拒绝+异步物理重建、racingView、revision 键缓存修 40ms/step、翻车/搁浅自动重生、重建先清车辆、AI 卡住升级线寻倒车）；示例 Harbor Loop（圆角矩形港湾赛道 8 检查点 3 圈）+ Dune Sprint 复用（S 弯+发卡 10 检查点 2 圈、零共享 id），程序化原语几何+斜接偏置墙、M0 作者；集成测试双示例 autoBot 合法结算、存读档保 raceHash 续赛、损坏切片拒绝。
- U4（bee1199）：E2E RACE-01…16（M0 作者+非法库、双回放确定性、回放保真、命令+会话级切弯、重复触发幂等、圈速只追加、暂停冻结、快照双恢复、篡改/伪造存档拒绝、M18 restoreVersion+WAL 重开、M28 备份恢复、双示例结算、AI 隔离、竞技登记检查）+ 故障注入（出入检查点、掉落+翻车自动重生、NaN 钳制计数）+ 性能基线；回归 g1/g2/g3/g4/m34 PASS，vn-galgame FAIL 为 merge-base 1a096d3 既有失败（已登记、未弱化）；RACE-16 当时清单无 racing 段，竞技登记记 PENDING_U6 如实保留。
- U5（381dc12/db47870/b9670b5/571182b）：玩家竞速 HUD（RacingView 扩展检查点方位/距离、圈速表、displayNames；racing-ui 倒计时/速度/名次/箭头/实时榜/结算表；racing.* game i18n en/zh-CN/de）；编辑器 RacingPanel（数据库/条目/预览三段全经 M0、越界红标阻断、核心拒绝原文、无联网入口、zh/en 1601 键对等）；截图目检发现两缺陷并修复——追逐相机实体缺 Camera 组件致视角不跟随（+yaw 180 修正）、示例材质裸 color 渲染全白（补全 MaterialDef 形状+resolveMaterialDef 容忍部分定义，raceHash 不变）；HUD 暂停/重生按钮移开联机加入面板；浏览器 E2E 50 项 PASS（双示例导出玩家通关、跨运行时 raceHash 逐字相等 maxLapDelta=0、HUD 实测、编辑器 revision 5→6→7、性能基线 avg 74.92ms/p95 131.4ms SwiftShader）。
- U6（本提交）：指南第 22 章+索引、能力清单 racing 段（errorCodes 含 RACING_SAVE_*、调校界/事件类/样本）与验证区 6 条成熟度登记（单机/AI/编辑器/HUD VERIFIED、竞技与 GPU NOT VERIFIED）、schema+校验器同步、RACE-16 断言升级为显式登记存在（287 断言全过、证据再生）、TD-044 登记、G5_REPORT、状态文件同步。失败记录：RACE-16 正则被两处否定式文案误报（改文案、守卫不变，同 G4 CARD-16 类）。成熟度分开登记：单机竞速运行时/AI/编辑器/HUD VERIFIED（软件路径）；联网竞技 NOT VERIFIED 待 G13（竞技成熟度 ≤ G13 集成成熟度）；GPU 真机 NOT VERIFIED。残留 TD-044。待桥接 #41 裁决；未推送、未发布。G8 待 #41。

## 2026-12-08 — G15-A 原生内核设计先行（分支 g15-native-design，基线 ee2e5aa）

- 任务：按桥接 #46 批准的设计先行阶段，交付可送桥接 #47 评审的完整技术设计包；只做设计、不做大规模实现。
- 前置核对：读 AGENTS.md、G15_BRIDGE_042、G10_REVIEW_BRIDGE_046、V230_PLAN G15-A 条目、PROJECT_STATE、NEXT_ACTIONS、原生内核提案；读代码核对权威架构——engine-core executor.ts（CommandEnvelope/TransactionEnvelope/SubmitResult/CommitRecord/CheckpointExecutorState）、wal.ts（WalFrame/computeRecordHash/GENESIS_HASH/损坏四类）、scene.ts（SceneData formatVersion 2、未知键保留）、commands.ts（CommandDef）、errors.ts（ERR 代码表）、physics world.ts/vehicle.ts（takePhysicsSnapshot/restorePhysicsSnapshot/RaycastVehicle.rebind）、runtime racing-session.ts（RacingSnapshot 字段、world-snapshot/legacy-rebuild）、visual-novel runtime.ts（VnSaveData/SAVE_*）、versioning backup.ts（BackupStore 恢复语义）、core-host transport.ts/lock.ts（既有 IPC 与 fencing 现状）；能力清单计数 117 命令/34 组件；Rapier TS 版本 @dimforge/rapier3d-compat ^0.21.0。
- 环境实测：cargo/rustc 均 command not found（Rust 工具链未建立，登记 R-01 + 可复现建立方案，未假装验证）；VM 无 GPU/WebGPU 不可用（R-02，软件渲染不作 GPU 证据）。
- 交付：docs/G15A_DESIGN.md + docs/g15a/{M0_WAL_PROTOCOL,PREVIEW_IPC,GOLDEN_TESTS,HF11_24_TEST_MAP,PLATFORM_MATRIX}.md；状态文件同步（PROJECT_STATE/NEXT_ACTIONS/TASK_LEDGER/DEVELOPMENT_LOG）。关键设计决定：原生后端定位为执行后端非第二内核；N1 独立/N2 预览双形态共用代码基、租约互斥；Rust 侧 checkpoint 逐字兼容列为 A2 出口条件（Q-10）；预览 IPC 独立 Named Pipe/UDS 通道（Q-03）；G15-A 脚本仅 WASM（Q-06）；A5 未达标建议 EXPERIMENTAL 登记发版（Q-08）。
- 未决问题 Q-01…Q-10 逐条列入主文档 §16 待 #47 裁定；风险 R-01…R-10 登记于 §14。失败/不确定如实登记：工具链未验证、选型为拟、阈值为建议值。本阶段无实现、无测试运行（设计阶段）；未推送、未发布、未自批。桥接 #47 由主聊发送。

## G15-A A4（2026-12-09）

- A4 四工作包并行完成并集成：LOAD GAP 加载层关闭（676 项矩阵/37 例双侧一致/零污染）、Rendering+Input（离屏三切片对照带内/设备丢失恢复/输入重放哈希一致）、Audio+Text+WASM（cpal 虚拟设备故障不污染剧情/cosmic-text 中文 shaping/wasmtime 隔离可证五项配额具名终止）、Native VN（《潮汐信》双结局 75/70 步金标逐字一致、存档双向）。
- 集成修复：跨包 clippy 10 项逐项修复（ops trait/PassTarget/derive Default/enumerate）、cargo audit 联网 yanked 超时改 --no-fetch 确定性核查、check-deps 登记 aether-player serde_json dev-dep；三切片集成测试 aether-player/tests/a4_integration.rs 3/3。
- 验证：ci.sh 全 PASS（cargo test 251/0、双 clean build 可复现 9c0e293e…）；TS 回归 engine-core 530/530、visual-novel 42/42、manifest OK；TS 产品代码零改动。报告 docs/G15A_A4_REPORT.md，证据 docs/evidence/g15a-a4/。待桥接 #51 裁决；Rust 独立租约未批准（Windows 真机证据未到）。
