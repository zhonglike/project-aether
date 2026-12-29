# NEXT_ACTIONS.md

更新：2026-12-29（**五天自主更新周期 2026-12-29 已执行**：GitHub 检查 Open PR/Issue 均为 0、仓库无 Actions CI、远程 main `6f6edee`；路线图 R11/R10 属 L2 待 GPT 设计审查、2.3.0 发版等所有者两项许可追认，本周期做 L1 GLB 分块走查结构校验——全分块走查/重复与错位块拒绝/嵌入缓冲须有 BIN 承载/缺 asset.version 拒绝（asset-pipeline 29/30、唯一失败为已知 Chrome ENOENT，样本 GLB 仍 PASS）；报告 docs/FIVE_DAY_CYCLE_2026-12-29.md。无新 Release、无 X 帖。下一步不变：所有者许可追认后按 #53 顺序发 2.3.0；R11/R10 先送桥接审查）

更新：2026-12-24（**五天自主更新周期 2026-12-24 已执行**：GitHub 检查 Open PR/Issue 均为 0、仓库无 Actions CI、远程 main `64db783`；路线图 R11/R10 属 L2 待 GPT 设计审查、2.3.0 发版等所有者两项许可追认，本周期做 L1 校验/导入一致性收尾——OBJ `v`/`vn`/`vt` 坐标字段校验 + ASCII STL vertex/facet 完整性校验 + 二进制 STL `solid` 头误判修复（asset-pipeline 23/24、唯一失败为已知 Chrome ENOENT，modeling 回归 57/57）；报告 docs/FIVE_DAY_CYCLE_2026-12-24.md。无新 Release、无 X 帖。下一步不变：所有者许可追认后按 #53 顺序发 2.3.0；R11/R10 先送桥接审查）

更新：2026-12-19（**五天自主更新周期 2026-12-19 已执行**：GitHub 检查 Open PR/Issue 均为 0、仓库无 Actions CI、远程 main `a1a793c`；路线图 R11/R10 属 L2 待 GPT 设计审查、2.3.0 发版等所有者两项许可追认，本周期做 TD-051 全量确认（runtime 两跑 145/145、146/146 exit 0、无 RPC 错误，TD-051 仅 RPC 类维持 OPEN）+ L1 CardsSession match() revision 读缓存（7/7，3.6s→0.57s）；报告 docs/FIVE_DAY_CYCLE_2026-12-19.md。无新 Release、无 X 帖。下一步不变：所有者许可追认后按 #53 顺序发 2.3.0；R11/R10 先送桥接审查）

更新：2026-12-17（**桥接 #52 裁决：G15-A A5 PASS WITH ACTIONS，2.3.0 发版门准入 APPROVED（非发布批准）**，存档 docs/reviews/G15A_A5_BRIDGE_052.md）：TD-050(2) CLOSED（熵失败语义统一 fail-closed）、TD-049(4) CLOSED（release 双 clean-build 可复现）、TD-049(6) CLOSED（vendor tarball 离线重建，非公开分发许可）；发版策略 TS 唯一默认运行/导出路径、native 可选 EXPERIMENTAL 未接线永不默认/自动启用、**Rust 独立租约 NOT APPROVED**；保留行动：runtime 全量 rhythm-session 超时+vitest RPC 登记独立测试债务 TD-051、Q-07 Harbor CPU 帧超 16.7ms 参考线性能债务 OPEN 且 GPU 帧目标 NOT VERIFIED、平台边界不变（GPU/窗口/输入/音频/Android NOT VERIFIED、Windows EXPERIMENTAL、F2/F6 PARTIAL OPEN、命令层深校验 NOT PORTED、两项许可 PENDING OWNER）。发版门统一审查进行中（docs/RELEASE_GATE_2.3.0.md），最终发布仍须桥接裁决+所有者边界（PAT 推送/许可追认）。未推送、未发布）

更新：2026-12-17（**G15-A A5 IMPLEMENTED+TESTED，待桥接 #52 裁决**，报告 docs/G15A_A5_REPORT.md，证据 docs/evidence/g15a-a5/）：三切片全流程 load→play→save(WAL)→restore→continue→settle/end 终局哈希与不间断跑逐字一致（a5_integration 4/4，冒险 20bc1229…/Harbor 8744d530…/VN 双结局 1c397ec8…/813d638f…=A4 金标）；native 产出状态 TS 接管哈希连续+M18 回滚+M28 备份恢复+回退（native 失败/禁用 TS 全可用、未接线导出/播放器扫描 0 命中）脚本 5/5 PASS；TD-049(4) release 双 clean-build 字节可复现两次独立 PASS、TD-049(6) vendor tarball 打包→干净目录→离线构建两次 PASS（未对外发布），均申请 #52 关闭、未自批 CLOSED；Q-07 CPU 分量实测（原始样本 perf-raw.json，Harbor 321 实体全量构建 mean 18.651ms 如实登记），GPU 帧 NOT VERIFIED/无 GPU 主机不可评估（非未达标证明）；HF-11…24 全部未触发；CI 全 PASS（cargo test 255/0）、engine-core 550/550、manifest --check OK（117/34/64/122）。发版建议（Q-08）：2.3.0 TS 唯一默认/导出路径、native 可选 EXPERIMENTAL 永不默认，待 #52 发版门准入裁决。**Rust 独立租约 NOT APPROVED、两项许可证 PENDING OWNER、F2/F6 PARTIAL、GPU/窗口/音频设备/Android NOT VERIFIED 不变。**worker 重启中断后接管复验，失败记录全保留于报告。未推送、未发布）

更新：2026-12-17（**桥接 #51 裁决：G15-A A4 PASS WITH ACTIONS，A5 APPROVED 准入**，存档 docs/reviews/G15A_A4_BRIDGE_051.md）：TD-050(3) 加载层 CLOSED、命令层深校验 NOT PORTED/OPEN；TD-050(2) 熵 TS fallback→fail-closed APPROVED FOR IMPLEMENTATION/OPEN（实施+迁移+双侧金标后才可申请关闭）；TD-010 CLOSED（限定 Win32 WAL helper transport/rebind/fencing path，不含 authority flock 等价/F6/F2/Windows 全平台）；Q-04 Windows fencing 门 PASS WITH ACTIONS（W1–W6 真机 PASS 接受，F2/F6 PARTIAL 保留 OPEN，Windows 整体 EXPERIMENTAL）；两项许可（LLVM-exception 白名单、self_cell OR-选举）PENDING OWNER APPROVAL，未批准、对外许可声明不改；**Rust 独立权威租约 NOT APPROVED**，TS Core Host 仍唯一权威写入者。A5 已启动（熵实施+三切片全流程/金标/M18-M28 恢复/HF-11…24/性能平台/回退验证/能力登记+发版建议），其后桥接 #52 验收→2.3.0 发版门。未推送（PAT 凭据仍缺）、未发布）

更新：2026-12-09（**五天自主更新周期 2026-12-09 已执行**：GitHub 检查 Open PR/Issue 均为 0、仓库无 Actions CI；L1 移植 VN 导出修复（audio/ 拷贝+本地化标题+单内联故事无参数挂载）与 rhythmState 类型修复、L0 同步路线图 R1/R19 已实施状态，测试证据见 TEST_RESULTS 本周期节，报告 docs/FIVE_DAY_CYCLE_2026-12-09.md。**未推送**：删除门 0 且集成线可快进远程，但推送凭据（细粒度 PAT）缺失且 TD-010/G15-A A4 的 L3 裁决（桥接 #51/#52）未过；无新 Release、无 X 帖。下一步不变：送桥接 #51/#52 裁决→2.3.0 发版门；PAT 就绪后整仓快进推送）

更新：2026-12-09（**G15-A A4 Rendering/Input/Audio/WASM/VN 原生运行时 IMPLEMENTED+TESTED，待桥接 #51 验收**：TD-050(3) 加载层 LOAD GAP 全移植关闭（676 项校验矩阵+37 例双侧逐字一致+拒绝零污染，命令层深校验仍 NOT PORTED）；熵失败残余 Rust 注入测试已补、TS fallback 改 fail-closed 提案成文未改 TS；wgpu 离屏渲染三切片出帧且与 TS 对照在预登记容差内（SwiftShader 仅管线逻辑，L3 GPU/L4 性能 NOT VERIFIED）、设备丢失模拟恢复权威哈希不变；输入分层+重放确定性（intent/authority 哈希两跑逐字一致，真实设备 NOT VERIFIED）；cpal 0.18.2 音频后端+虚拟设备故障注入不污染剧情哈希（真实设备 NOT VERIFIED）；cosmic-text 中文 shaping/回退/字形缓存（系统字体，MiSans 待接入）；wasmtime 51.0.1 Component 隔离可证（逃逸全拒、五项配额具名终止、Host API 经 M0，stdio 写入 NOT VERIFIED）；VN 原生运行时《潮汐信》双结局真实运行+金标逐字一致+存档双向（表现层 NOT VERIFIED）；三切片集成测试 3/3；CI 全 PASS（cargo test 251/0、双 clean build 可复现 9c0e293e…、audit --no-fetch 12 allowed warnings）；TS 回归 engine-core 530/530+visual-novel 42/42+manifest OK、TS 产品代码零改动。**Rust 独立租约未批准**：Windows F1–F6/W1–W6 真机证据未到（tongyong/PC 提供）+命令层深校验评估+熵语义定版。报告 docs/G15A_A4_REPORT.md，证据 docs/evidence/g15a-a4/。未推送、未发布）

更新：2026-12-09（**G15-A A3 已完成待裁决**：docs/G15A_A3_REPORT.md 送桥接 #50（分支 g15-native-design，未推送，待主聊送桥）；#50 PASS 后按 #47 逐级准入申请 **A4 渲染/输入/音频+脚本边界+VN 原生运行时**。A3 边界：ECS 镜像/物理/快照/资源/三切片 Linux 全过、尖峰容差对等结论、TD-050(1)(2)(4) 关闭；**独立租约前置未齐**：Windows 真机 F1–F6+W1–W6 结果（tongyong 服务器配通中，需先推分支或传文件）、TD-050(3) 加载 LOAD GAP 关闭；GPU/Windows/Android/窗口/音频设备 NOT VERIFIED；R-04 处置建议（容差对等接受）待裁决）

更新：2026-12-09（**G15-A A2 已完成待裁决**：docs/G15A_A2_REPORT.md 送桥接 #49（分支 g15-native-design，未推送，待主聊送桥）；#49 PASS 后按 #47 逐级准入申请 **A3 渲染/输入/物理/音频**。A2 边界：Linux NAT-L1-01…14+20…31 全 PASS、checkpoint 双向达成、金标 96/96；Windows fencing 真机 NOT VERIFIED 待所有者 PC 跑 native/tools/win-fixture 回传 win-fixture-results.json（TD-010 W1–W6 口径不变）；Rust 独立租约未批准、权威仍经 TS Core Host/M0/WAL；TD-050 登记差异（serde 解析入口/entity.create UUID 策略/深校验矩阵等）随 A3 逐项处理）

更新：2026-12-08（**G15-A A1 已完成待裁决**：docs/G15A_A1_REPORT.md 送桥接 #48（分支 g15-native-design，未推送，待主聊送桥）；#48 PASS 后按 #47 逐级准入启动 **A2 权威与协议对等**（NAT-L1-01…14+20…31、租约 fencing、checkpoint 双向兼容硬条件）。A1 边界：工具链 1.100.1 锁定+15 crate 地基+软件冒烟 VERIFIED 口径仅 Linux 构建/测试/冒烟实测；Windows/Android/窗口/GPU NOT VERIFIED；字节级可复现未达成 TD-049(4)；权威行为测试占位未启用；A1 不含完整权威内核）

更新：2026-12-08（**G15-A 设计包已落盘待桥接 #47 设计评审**：docs/G15A_DESIGN.md + docs/g15a/ 五件附属规格（分支 g15-native-design，基线 ee2e5aa）；#47 须裁定未决问题 Q-01…Q-10（workspace 位置/命令移植子集/IPC 衔接/Windows fencing/音频文本选型/Rhai 启用/性能阈值量级/A5 未达标发版处置/容差定版/checkpoint 兼容）；设计评审 PASS 后才启动 A1 主实现（工具链尖峰是否先行随 Q-01 裁定）；其后 A1→A5 逐级出口门，A5 后进 2.3.0 发版门。Rust 工具链未建立（R-01）、VM 无 GPU（R-02）如实登记；G15-A 实现 NOT_STARTED）

更新：2026-12-08（**G10 音乐节奏 PASS WITH ACTIONS 已合并（桥接 #46，存档 docs/reviews/G10_REVIEW_BRIDGE_046.md）**；TD-048 残留（6 项全 OPEN）；单机运行时/autoBot/编辑器/HUD VERIFIED（软件路径）、联网竞技节奏 NOT VERIFIED 待 G13 集成样本、GPU 真机 NOT VERIFIED；跨运行时判定哈希逐字相等（Ember 0be21933bf8a…、Frost 2257f37f2c4f…）；未推送。G15-A 原生内核设计先行已批准启动（#42/#46：先交技术设计+实施计划送审，通过后才进主体实现），其后 2.3.0 发版门；合并已同步修正 G13-Detection 主线登记为 PARTIAL（#45 口径））

更新：2026-12-08（**G13 自研反作弊 IMPLEMENTED+TESTED，分支 g13-anticheat，报告 docs/G13_REPORT.md，待桥接 #45 裁决**；TD-047 残留 OPEN；G13-Core VERIFIED（软件路径）、G13-Detection VERIFIED（合成样本双指标 20/20 vs 0/20）、G4/G5 竞技 LAN 集成口径、G8/G6 竞技 NOT VERIFIED、公网部署 NOT VERIFIED、GPU 真机 NOT VERIFIED；未推送。#45 PASS 后按 2.3.0 序进 G10 节奏）

更新：2026-12-08（**G6 体素流式 IMPLEMENTED+TESTED，分支 g6-voxel-streaming，报告 docs/G6_REPORT.md，待桥接 #44 裁决**；TD-046 残留（10 项全 OPEN）；单机流式运行时/autoBot/编辑器/HUD VERIFIED（软件路径）、联网竞技 NOT VERIFIED 待 G13、GPU 真机 NOT VERIFIED；流式基线 r2/4/6=125/729/2197 驻留、派生内存 4.97/9.37/21.44MiB，计时样本 CONTAMINATED 标注（TD-007 证据节见报告）；未推送。#44 PASS 后按 2.3.0 序进 G13 反作弊）

更新：2026-12-08（**G8 RTS/塔防 IMPLEMENTED+TESTED，分支 g8-rts-td，报告 docs/G8_REPORT.md，待桥接 #43 裁决**；TD-045 残留（8 项全 OPEN）；单机运行时/autoBot/编辑器/HUD VERIFIED、联网竞技 NOT VERIFIED 待 G13、GPU 真机 NOT VERIFIED；规模基线 100/300 敌人 16.3/59.8ms CPU 中位（M0 提交主导，不宣称 60fps）；未推送。#43 PASS 后按 2.3.0 序进 G6 体素流式）

更新：2026-12-05（Phase 6：M27 插件 SDK IMPLEMENTED+TESTED 待桥接 #27 裁决；M35 PASS WITH ACTIONS #26 收官；M34 审查 #24 PASS WITH ACTIONS 已收官；大逃杀 FPS 已按所有者纠正拆为独立项目《潮汐战场》，不在本计划台账内）

更新：2026-12-07（G5 竞速 IMPLEMENTED+TESTED，分支 g5-racing，报告 docs/G5_REPORT.md，待桥接 #41 裁决；TD-044 残留；单机竞速运行时/AI/编辑器/HUD VERIFIED、联网竞技 NOT VERIFIED 待 G13、GPU 真机 NOT VERIFIED；未推送。#41 PASS 后按 2.3.0 序进 G8 塔防基础）

更新：2026-12-08（桥接 #45：G13 PASS WITH ACTIONS 已合并，G13-Core 软件路径 VERIFIED、G13-Detection 登记 PARTIAL（合成指标不外推），G4/G5 竞技 LAN 宿主集成验证、公网 NOT VERIFIED，G8/G6 竞技 NOT VERIFIED，TD-047 八项+A–D 强制行动 OPEN（身份绑定核查为首），存档 docs/reviews/G13_REVIEW_BRIDGE_045.md；G10 节奏正式启动，其后 G15-A 设计先行、2.3.0 发版门。桥接 #44：G6 PASS WITH ACTIONS 已合并 a805dbe，TD-007 保持 OPEN（缺口=有效计时证据，一档 VALID 按四项要求关闭，关闭≠性能达标），TD-046 十项 OPEN，存档 docs/reviews/G6_REVIEW_BRIDGE_044.md；G13 自研反作弊正式启动（复用 M34 权威模型、六子系统、Core/Detection 分别验收、设计先行）。桥接窗口 (8) 已耗尽，当前续开 (9) https://chatgpt.com/c/6b17934a-7088-83ee-96e3-892f35fd8eb4。桥接 #43：G8 PASS WITH ACTIONS 已合并，TD-045 八项 OPEN（300 敌人规模 PARTIAL；(3)(7) 专项治理要求已增补 TECHNICAL_DEBT），存档 docs/reviews/G8_REVIEW_BRIDGE_043.md；G6 体素流式正式启动。桥接 #41：TD-044(4) 批准关闭（同构建同平台口径），G8 正式启动（分支 g8-rts-td，基线 8c7a0c1）；桥接 #42：G15-A 原生内核批准进 2.3.0（G10 后、发版门前，Rust+wgpu+winit+Rapier Rust，三切片+分层金标+HF-11…24，设计先行 A1→A5），G16 全量对等进 2.4.0；存档 docs/reviews/TD0444_G8_BRIDGE_041.md、docs/reviews/G15_BRIDGE_042.md。G15 不得成为 G8–G10 隐性依赖；TD-044 其余子项与 TD-026 继续 OPEN；VN 既有失败保留 KNOWN_ISSUES）

更新：2026-12-08（G5 竞速已验收合并：桥接 #40 PASS WITH ACTIONS，合并提交 16a478c；存档 docs/reviews/G5_REVIEW_BRIDGE_040.md。G8 原则批准，**TD-044(4) 连续性验证（恢复运行 vs 不中断运行权威结果一致性）通过后正式启动 G8**，验证进行中。G5 边界：单机竞速运行时/本地 AI/编辑器/HUD+导出 VERIFIED（软件路径）；联网竞技 NOT VERIFIED 待 G13；GPU/真机 NOT VERIFIED；TD-044-01…08 全 OPEN（07 的 512 上限不得影响 WAL/审计/结算/M18/M28 数据）；TD-026 继续 OPEN；VN 既有失败保留 KNOWN_ISSUES）

更新：2026-12-08（**TD-044(4) 已修复关闭**：Rapier 世界级快照恢复（takePhysicsSnapshot/restorePhysicsSnapshot + RaycastVehicle.rebind），连续性复测双赛道 8/8 恢复路径权威结果逐字一致、浮点偏差精确为 0（证据 docs/evidence/g5/continuity.json；修复前负结果保留 continuity-prefix.json）；旧快照走具名 legacy-rebuild 降级（无连续性保证）；TD-044 其余子项保持 OPEN。G8 前置条件已满足，待桥接 #41 对修复送审后启动 G8）

更新：2026-12-07（G14 Agent Integration（MCP）已验收合并：桥接 #39 PASS WITH ACTIONS，合并提交 f6db542；存档 docs/reviews/G14_REVIEW_BRIDGE_039.md。下一步按 2.3.0 序启动 **G5 竞速**。G14 边界：整体 PARTIALLY VERIFIED——MCP 协议/工具映射/M0 权威路径/双层权限撤权/DSH 接入/DSH 独立考试（91/100）VERIFIED；每 Agent 审计 PARTIAL；Codex/Claude Code NOT VERIFIED 待所有者登录实连；同 OS 用户 Shell 隔离 NOT VERIFIED 待 M29；TD-043-01…07 全部 OPEN（03 须单实例锁或事务化审计追加、07 考试授权时间线证据）；TD-026 继续 OPEN；G5 不得依赖未验证的 Codex/Claude Code 能力，不得把 PARTIALLY VERIFIED 宣传为完整 Agent 生态支持）

更新：2026-12-07（G4 卡牌/桌游 IMPLEMENTED+TESTED，分支 g4-card-board，报告 docs/G4_REPORT.md，待桥接 #37；TD-042 残留；联网竞技 NOT VERIFIED 待 G13；未推送）

更新：2026-12-07（G1 RPG IMPLEMENTED+TESTED，分支 g1-rpg，报告 docs/G1_REPORT.md，待桥接 #35；TD-041 残留；未推送）

0-G6. **G6 体素流式已完成待裁决**：docs/G6_REPORT.md 送桥接 #44（分支 g6-voxel-streaming，未推送，待主 Agent 合并+送桥）；#44 PASS 后按 2.3.0 序进 **G13 反作弊**（G6 不过不启 G13）。G6 边界：单机体素流式运行时（种子确定性生成、规范编解码、边界一致网格化、预算流式、M0 权威、M18/M28 精确恢复、SIGKILL 恢复）VERIFIED（软件路径）、本地 autoBot VERIFIED、编辑器创作 VERIFIED、玩家 HUD 与导出玩家通关 VERIFIED（SwiftShader）；联网/竞技 NOT VERIFIED 待 G13-Core+G13-Detection（竞技成熟度 ≤ G13 集成成熟度，TD-046(1)）；GPU/真机 NOT VERIFIED（TD-046(2)）；流式计时样本 CONTAMINATED、TD-007 结论以报告证据节为准（TD-046(3)）；UV 拉伸、appliedEdits 账本增长、飞行无碰撞、网格数组内存、跨构建确定性、流体/光照/红石 UNSUPPORTED（TD-046(4)–(10) 全部 OPEN）；跨运行时哈希逐字相等仅 Node↔浏览器 SwiftShader 实测口径，不得扩展宣称全平台逐字确定。

0-TD044. **TD-044(4) 连续性修复已完成，待桥接 #41 送审**：Rapier 世界级快照恢复使中途 snapshot/restore 与不间断运行权威结果逐字一致（8/8 路径、偏差精确 0）；#41 PASS 后按 2.3.0 序正式启动 **G8 塔防基础**。边界：逐字等价以同一 Rapier 构建/平台为范围；legacy-rebuild 旧快照无连续性保证；TD-044(1)(2)(3)(5)(6)(7)(8) 保持 OPEN。

0-G5. **G5 竞速已完成待裁决**：docs/G5_REPORT.md 送桥接 #41（分支 g5-racing，未推送，待主 Agent 合并+送桥）；#41 PASS 后按 2.3.0 序进 **G8 塔防基础**（G5 不过不启 G8）。G5 边界：单机竞速运行时（raycast 车辆+调校界、顺序检查点、圈速只追加、确定性回放、M0 权威、M18/M28 精确恢复）VERIFIED、本地 AI 对手（AiView 隔离）VERIFIED、编辑器创作 VERIFIED、玩家 HUD 与导出玩家通关 VERIFIED（SwiftShader）；联网/竞技竞速 NOT VERIFIED 待 G13-Core+G13-Detection（竞技成熟度 ≤ G13 集成成熟度，TD-044(1)）；GPU/真机 NOT VERIFIED（TD-044(2)）；阻力模型常数、restore 浮点边界、AI 强度上限、程序化低模、事件日志 512 上限、M0 submit 大场景成本（TD-044(3)–(8) 全部 OPEN）；跨运行时哈希逐字相等仅 Node↔浏览器 SwiftShader 实测口径，不得扩展宣称全平台逐字确定；VN 转场竞态既有失败（merge-base 复现）已登记 KNOWN_ISSUES、非 G5 回归，修复归 VN 后续。

0-G14. **G14 Agent Integration（MCP）已完成待裁决**：docs/G14_REPORT.md 送桥接 #39（分支 g14-agent-integration，未推送，待主 Agent 合并+送桥）；#39 PASS 后按 2.3.0 序进 G5 竞速（G14 不过不启 G5）。G14 边界：成熟度 PARTIALLY VERIFIED——DSH 真实连通 VERIFIED、DSH 独立考试 91/100 PASS 零硬失败、E2E 64/64 与回归全过；Codex/Claude Code 模型会话 NOT VERIFIED（VM 内卡账号登录，所有者登录后各跑一次读+授权写实连即可升 VERIFIED，TD-043(1)）；修复前 WAL 帧场景仍写阻塞（TD-043(2)）；同 OS 用户 Shell 访问在 MCP 边界外待 M29（TD-043(4)）；MCP 导入资产隔离许可（商用导出须人工记录真实许可，TD-043(6)）。

0-G4. **G4 卡牌/桌游已验收合并**：桥接 #37 PASS WITH ACTIONS（2026-12-07），合并提交 8c8aa7e；存档 docs/reviews/G4_REVIEW_BRIDGE_037.md。下一步按 #38 排位启动 **G14 Agent Integration（MCP）**，G14 验收为桥接 #39，G14 不过不启 G5。G4 边界：单机规则运行时 VERIFIED、本地 AI 对战与投影隔离 VERIFIED、联网竞技 NOT VERIFIED 待 G13、GPU 真机 NOT VERIFIED、触发器/连锁/复制/变形 UNSUPPORTED、仅 2 人（TD-042 全部 OPEN；200 条日志/结算上限不得影响 M0 WAL/哈希链审计/M28 权威记录；admin 投影仅限本地工具；5312 actions/s 与 SwiftShader 数据仅为当前环境基线）。

0-G1. **G1 RPG 已完成待裁决**：docs/G1_REPORT.md 送桥接 #35（分支 g1-rpg，未推送，待主 Agent 合并+送桥）；#35 PASS 后按 2.3.0 序进 G4 卡牌。G1 边界：GPU 真机 NOT VERIFIED（TD-041）、单队长战斗模型、编辑器对话单效果、RPG 状态不经 M34 同步。

0-G2. **G2 2D 管线已完成待裁决**：docs/G2_REPORT.md 送桥接 #33（分支 g2-2d-pipeline，未推送，待主 Agent 合并+送桥）；#33 PASS 后按 2.3.0 序进 G1 RPG。G2 边界：GPU 真机 NOT VERIFIED（TD-040）、圆形静态碰撞体 AABB 近似、无 2D 骨骼变形/光照/等距六角/关节。

0-G3. **G3 骨骼动画已完成待裁决**：docs/G3_REPORT.md 送桥接 #32（分支 g3-skeletal-animation，未推送，待主 Agent 合并+送桥）；#32 PASS 后按 2.3.0 序进 G2 2D。G3 边界：GPU 真机 NOT VERIFIED（TD-039）、morph 权重不参与状态机混合、多皮肤根轨道取首个检出、无重定向/IK。

0. **M27 已完成待裁决**：docs/M27_REPORT.md 送桥接 #27（分支 m27-plugin-sdk，未推送，待主 Agent 合并+送桥）；#27 PASS 后送 P6 检查点（Phase 7 序 M18→M28→M22→M23→M10→M12→M29→M11→M20→M21→M19→M24→M25）。M27 边界：仅本地插件（无市场/托管/自动更新/付费服务）；原生/二进制插件不支持；沙箱进程级隔离非内核隔离（M29）；Windows 沙箱 NOT VERIFIED 待所有者 PC；插件脚本节点在导出玩家/预览 Worker 明确拒绝（UNSUPPORTED_NODE），预览 Worker 桥接为后续工作；插件按场景安装（无跨场景注册表）。**M35 已收官（#26 PASS WITH ACTIONS）**：M35 边界：AI 翻译 PARTIALLY VERIFIED 待凭据（审核队列已验）、RTL 布局镜像未验、屏幕阅读器 3D 游玩不在范围、编辑器片段键翻译上下文清理为低优先债务。**M34 已收官（#24 PASS WITH ACTIONS）**：边界已写入 PLATFORM_MATRIX（A25-01 已执行）；20Hz 为合作基线。审查存档 docs/reviews/BR_FPS_REVIEW_BRIDGE_024_025.md（其中游戏部分已被所有者纠正取代：M39/M40 编号作废，游戏以独立项目《潮汐战场》自有 M/P 体系推进，仅以本引擎为技术底座）。M34 已知限制：NAT/TLS/公网匹配不在范围、对话任务进度重启清零、恢复化身重生、Windows 联机待真机（TD-010 门控）、LAN 真实延迟未验证。Windows 待所有者 PC §10 清单（deploy 重跑/场景全链哈希/winlock W1–W6/walLockMechanism/Windows pytest）。Web 升 SUPPORTED 需真机 GPU + 多浏览器证据。考试游戏关卡软性（KI-2026-12-05-EXAM-GATE）待指南维护者后续处理（冻结产物未改）；M34/M35/M27 后需独立 Agent 回归 Ember Vale 或新考试游戏（审查 #23 治理）。

1. M26 Perf Lab 已完成：docs/M26_REPORT.md 送桥接 #19 裁决；PASS 后按 Phase 5 序进 M32 QA Lab，并按审查 #18 定序启动 F1–F10 功能增补（F10→F4→F5→F6→F7→F8→F1→F2→F3→F9，docs/FEATURE_ROADMAP.md）；PASS WITH ACTIONS/BLOCKED 按清单整改复审。**裁决前不启动 M32。**
2. M36 审查 #14 行动项已在前置段闭环（7454e33）：UV 意图/豁免/警告可见/哈希入阈值/TD-025·026·027 回归。
3. 神经 3D Provider（tripo/meshy）真实集成待所有者凭据：接入清单 docs/M36_PROVIDER_ONBOARDING.md，一键验收 tests/m36-provider-acceptance.mts（无凭据 BLOCKED 退出码 2）。M4 API Provider 同理（docs/M4_PROVIDER_ONBOARDING.md）。
4. 悬置：TD-019 flock-cli（NOT VERIFIED）、TD-010 Windows LockFileEx、TD-007 地形流式（M26 基线已测）、TD-022/024（LOW）、TD-025 PARTIALLY CLOSED（QEM/真机视觉开放）、TD-028 Blender 真实执行待安装、TD-029 MTL 参数、TD-030 第三方 MCP/远程工具待端点；TD-020/021/032 已于 M26 关闭。GPU/真机性能待用户 PC 验收（编辑器「性能」面板基准）。A 类待决（A3 凭据/A4 规划 LLM/A5 PC 配对/A6 Blender/A7 资产源/A8 发布分期）。

## 所有者指令（2026-12-04 17:23）：Phase 4 做完后存 GitHub 私人仓库

- 时机：P4 裁决通过（Phase 4 完成）后一次性执行，不提前。
- 方式：GitHub 连接器快照推送（本机 git 推送通道被代理拦：SSH 22/443 均断，HTTPS 推送无令牌通路）。新建私人仓库 zhonglike/project-aether，推全部文本文件（代码+文档+测试）；47 个二进制文件（证据截图 PNG + samples/agent-generated 3 张 webp，约 15MiB）快照推不了、留本地，推送时向所有者明示清单；本地完整 git 历史保留。
- 推送前复查：密钥扫描（2026-12-04 已扫：无 .env/密钥文件、无 sk-/ghp_ 模式命中）、文件清单重生成（manifest 排除 *.muse-github-snapshot-sync.json）、目标仓库确认为空/新建。
- 完成后回报仓库链接与快照提交 SHA，并把 sync 记录写到仓库同级 project-aether.muse-github-snapshot-sync.json。

## 所有者提案（2026-12-04 17:59）：Aether → ForgeAX 天工转换器

- 顺序：先完成 M5+P4 → 存 GitHub 私人仓库 → 再实施转换器。桥接 #16 已送 GPT 裁决可行性/路线/模块归属/验收标准（实施等裁决+P4+仓库存储后启动）。
- 需求：转换 Aether 项目到 ForgeAX 天工引擎（造化插件）项目；默认输出路径=默认盘根目录 aether_game_build/game(数字)（自动编号），支持自定义路径；一键安装包（Windows 等）。
- 本机事实：ForgeAX SDK 0.5.1 已装并实测（init/new/check/build/package，web-zip/single-html/tauri）；项目形态 forge.json(schemaVersion 3.0.0)+template.json(game-3d)+package.json(@forgeax/engine, three)+assets/+TS 源码；造化插件 fast_upload 跳过验证、上传≠发布、裸包缺 zaohua-platform-sdk 桥可能异常，插件侧验证在所有者 PC；@forgeax/game 0.4.2 与 SDK 0.5.1 错位记录在案。

## M8-FX 登记（审查 #16，2026-12-04）

ForgeAX 转换器归 Phase 5 M8 子模块 M8-FX — ForgeAX Export Adapter，顺序 M26 → M32 → M8（含 M8-FX）→ M17。实施前置：M5 完成、P4 通过、GitHub 私人仓库存储完成。裁决细节见 docs/reviews/FORGEAX_PROPOSAL_BRIDGE_016.md。

## M5/P4 后续（2026-12-04）

- 主 Agent 送 docs/P4_REPORT.md + docs/M5_REPORT.md 经桥接第 17 条裁决（#16 为 ForgeAX 提案，CONCEPT APPROVED — IMPLEMENTATION DEFERRED）。
- 桥接验收时主 Agent 实际经 Agent 通道提交一个世界需求走通（API: POST /world/agent/requirement → 在场景目录 world-agent/ 履约 Blueprint 文件 → POST /world/agent/collect → 生成），作为 Agent 通道真实验收证据（E2E 已以测试进程履约全链）。
- P4 PASS 后：① 按所有者指令存 GitHub 私人仓库 zhonglike/project-aether（快照推送，见下节细则）；② 启动 Phase 5：M26→M32→M8（含 M8-FX）→M17。
- P4 BLOCKED/PASS WITH ACTIONS：按清单整改复审，不启动 Phase 5。

## 当前动作（审查 #17 后，2026-12-04）

1. GitHub 私人仓库存储：密钥扫描 → 快照清单 → 建私人仓库 zhonglike/project-aether → 快照推送 → 恢复验证（回读校验+可见性）→ 同步记录 → 报告。快照不含本地 git 历史与二进制证据（本地保留）。
2. 存储验证通过后启动 M26 Perf Lab（TD-032/020/021/007；可复现基准体系）。
3. Phase 5 顺序：M26 → M32 → M8（含 M8-FX）→ M17；每模块完成送桥接裁决。


## 当前动作（F1–F10 批次后，2026-12-04）

1. 主 Agent 送桥接 #20：F1–F10 批次汇总（docs/FEATURES_F1_F10_REPORT.md）+ M32 正式实施确认请求。子 Agent 不发桥接消息、不自批。
2. #20 确认后启动 M32 QA Lab，按 docs/M32_ENTRY_PREP.md 承接 TD-011/012/014/016/017 + M14-T35 隔离定版 + M13 检测核扩展；顺序 M32→M8（含 M8-FX）→M17 不变。
3. 本地新提交（b228a03..d089ff8 及批次收尾提交）待主 Agent 按快照同步规则推送 GitHub（批次 ≤~5MB）。

## 当前动作（M32 完成后，2026-12-04）

1. 主 Agent 送桥接 #21：M32 QA Lab 验收（docs/M32_REPORT.md）。子 Agent 已停，未启动 M8/M17、未自批。
2. #21 PASS 后启动 M8 Build & Export（含 M8-FX ForgeAX 适配，审查 #16 路线 C）；TD-010 Windows LockFileEx 为导出门优先项，不得降级绕过。
3. 本地提交 aebfeea 之后全部（含审查 #20、README 清理、M32 单元提交）待主 Agent 按快照同步规则推送 GitHub（远端头 a449275）。

## 部署交接（2026-12-05）

- Ubuntu 部署包 + 启动更新检查完成（提交 792999a/0a8f8b2/0c238e0 + 文档收尾）；待主 Agent 快照推送 GitHub。
- 所有者服务器部署：克隆后 `sudo bash deploy/ubuntu/install.sh`；真实安装结果待所有者回报（systemd 真实 boot、nginx -t 在目标机验证）。
- 每次启动必跑 update-check 已入 AGENTS.md 规则与 systemd ExecStartPre；AI 不得未经批准自动更新。

## Windows 部署交接（2026-12-05）

- Windows 部署包完成（提交 4d63c9e + 本状态提交）；待主 Agent 快照推送 GitHub。
- 所有者 PC 验证：按 docs/DEPLOY_WINDOWS.md 10 项清单逐项跑并回报（第 6 项场景全链路为关键门：Core Host IPC + 文件锁行为）；结果决定 Windows 支持等级表述。
- 若场景打开失败：优先查 Core Host IPC 传输（当前 Unix socket 路径 + 后端以 npx 拉起宿主）在 Windows 上的兼容性，再决定是否做传输层移植（属多平台工作，不在本包范围）。

## M32-ACTION-01 交接（2026-12-05）

- 证据已提交：docs/evidence/m32/action01-calibration.md + matrix-report.json（7/7 VALID，15% 门）+ matrix-report-burner-control.json（7/7 CONTAMINATED）+ 标定运行与 v1 污染报告全保留。
- 主 Agent 送桥接 #22 时一并提交 ACTION-01 关闭确认；GPT 另需定夺 perf-lab M26-T11 计时断言硬化（单样本 ~70ms 比较，负载抖动已证）。
- 本地提交 1f93784/ce4b6ac/5f41149 及证据提交待主 Agent 快照推送 GitHub。

## 审查 #22 交接（2026-12-05）

- M8 PASS WITH ACTIONS 正式关闭；M32-ACTION-01 CLOSED；M26-ACTION-02 OPEN（独立跟进）。
- M17 已批准：Windows 真机修复为第一优先（FastAPI 锁定、fsync、跨平台 IPC+认证、close_scene、TD-010 锁助手），随后平台矩阵与 Web 真机证据；M17 完成送 P 检查点裁决（桥接 #23）。
- AI 游戏制作指南（docs/AI_GAME_AUTHORING_GUIDE.md + docs/ai-authoring/）与实作考试游戏为 M17 验证项目；独立评审在后续阶段（制作者≠评审者）。

## Windows remediation 交接（2026-12-05）

- 8 项修复 + redo 检查点缺陷修复全部完成并 Linux 回归全绿（报告 docs/WINDOWS_REMEDIATION_REPORT.md）；待主 Agent 推送 GitHub。
- 所有者 PC 清单（报告 §10）：部署复跑、场景全链路、winlock W1–W6 + verify-winlock.mjs 回传、walLockMechanism 报告、Windows pytest 回传。TD-010 关闭需 W1–W6 全绿 + 桥接复核。
- M17 主体在 Windows 证据后继续（Web 真机证据、平台矩阵升版）；独立考试（制作者≠评审者）为后续阶段。

## M17 平台证据 B 交接（2026-12-05）

- Web/Linux 证据完成并提交（a856bdb、477748a；矩阵+README 见本提交）：Linux SUPPORTED（GPU 性能 NOT VERIFIED 边界明示）、Web EXPERIMENTAL（无头 Chromium+SwiftShader 非真 GPU 硬件、单浏览器引擎）、Windows EXPERIMENTAL 待所有者 PC、macOS/Android/iOS UNSUPPORTED。
- 所有者 PC 仍待办（Windows 升 SUPPORTED 的全部剩余项）：docs/WINDOWS_REMEDIATION_REPORT.md §10 清单（部署复跑、场景全链路哈希校验、winlock W1–W6 + verify-winlock 回传、walLockMechanism 报告、Windows pytest 回传）；另 Web 真 GPU/多浏览器验证需所有者 PC 或真机浏览器证据。
- docs/M17_REPORT.md 由主 Agent 在合并 A+B 后撰写；M17 完成送 P 检查点裁决（桥接 #23）。

## VN 2.2.0 交接（2026-12-07）

- 分支 vn-galgame 已完成全部单元（核心/播放器/编辑器/导出/示例/文档），报告 docs/VN_REPORT.md + docs/VN_KIRIKIRI_PARITY.md 就绪，待主 Agent 送桥接审查；审查通过后再合并 master、推送并发布 GitHub Release v2.2.0（草稿 docs/RELEASE_NOTES_2.2.0.md）。
- 审查后待办：所有者 PC 验证 Windows 便携包真机运行；有 Android SDK 的机器构建 APK 并真机运行（关闭 TD-036 对应项）；Phase 7 的 M18 在 VN 2.2 落地后启动。

## M18 后续（2026-12-07）

- 桥接 #30 送 M18 报告裁决（#29 已用于 2.3.0 范围裁决）；PASS 后合并 m18-versioning、推送，Phase 7 进 M28 灾备（依赖 M18 快照/审计基础）。
- 所有者 PC 待验：Windows 便携包（TD-036）、winlock W1–W6（TD-010）；M18 Windows 路径随 TD-010 一并真机验。

## M28 后续（2026-12-07）

- 桥接 #31 送 M28 报告裁决；PASS 后合并 aether-m28、推送，Phase 7 按 #29 顺序启动 2.3.0 九模块（G3 骨骼动画起），其后 M22 续行。
- TD-026 A01 基线对照归主 Agent（aether-baseline 全量结果待收集）；M28 未宣称全量套件全绿。
- 所有者 PC 待验：Windows 便携包（TD-036）、winlock W1–W6（TD-010）；M28 Windows 路径随 TD-010 一并真机验（TD-038(4)）。
