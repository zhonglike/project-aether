# TASK_LEDGER.md — 模块与任务台账

## G15-A A4（2026-12-09）

| 任务 | 状态 | 证据 |
|---|---|---|
| TD-050(3) LOAD GAP 加载层关闭 | VERIFIED（金标锁定） | native/validation-matrix.json（676 项）、load-gap 金标 37/37、docs/evidence/g15a-a4/load-gap/ |
| 命令层深校验 | NOT PORTED | docs/g15a/DEEP_VALIDATION_MATRIX.md |
| TD-050(2) 熵失败残余 | OPEN（提案成文） | docs/g15a/ENTROPY_FAILCLOSED_PROPOSAL.md |
| wgpu 离屏渲染+TS 对照 | IMPLEMENTED+TESTED（软件路径） | docs/evidence/g15a-a4/render/、docs/g15a/RENDER_EVIDENCE_LAYERS.md |
| 设备丢失恢复 | IMPLEMENTED+TESTED（模拟） | render device_loss 测试 |
| 输入分层+重放确定性 | IMPLEMENTED+TESTED（注入源） | docs/evidence/g15a-a4/input/replay.json |
| cpal 音频后端+虚拟设备 | IMPLEMENTED+TESTED（虚拟） | docs/evidence/g15a-a4/audio/、docs/g15a/A4_AUDIO_PLATFORM.md |
| cosmic-text 中文 shaping | IMPLEMENTED+TESTED（系统字体） | docs/evidence/g15a-a4/text/ |
| WASM Component 隔离+五项配额 | VERIFIED（隔离可证） | docs/evidence/g15a-a4/wasm/、docs/g15a/A4_WASM_ISOLATION.md |
| VN 原生运行时双结局 | IMPLEMENTED+TESTED | docs/evidence/g15a-a4/vn/ |
| 三切片集成 | IMPLEMENTED+TESTED 3/3 | aether-player/tests/a4_integration.rs |
| GPU/窗口/Windows/Android/真实设备 | NOT VERIFIED | docs/evidence/g15a-a4/CAPABILITY_STATUS.md |
| Rust 独立租约 | NOT APPROVED | #50 口径不变 |

## G15-A A3（2026-12-09）

| 任务 | 状态 | 证据 |
|---|---|---|
| ECS 镜像（sync-only、哈希证明投影） | IMPLEMENTED+TESTED | aether-ecs 15+3 测试、docs/g15a/ECS_MIRROR.md |
| Rapier Rust 0.36.1 物理+车辆+角色控制器 | IMPLEMENTED+TESTED | aether-physics、docs/g15a/RAPIER_RUST.md |
| 快照封套 validate-then-swap+连续性 | IMPLEMENTED+TESTED | 物理快照测试、切片 continuityBitwise |
| TS/Rust 分叉尖峰（预登记） | 容差对等（L0/L1/L2 全过） | docs/evidence/g15a-a3/spike-comparison.md |
| 资源生命周期+泄漏证据 | IMPLEMENTED+TESTED | aether-assets 11 测试、1000 循环 live=0 |
| 三切片复用 | IMPLEMENTED+TESTED | docs/evidence/g15a-a3/slices/ |
| TD-050(1)(2)(4) | CLOSED | docs/G15A_TD050_REPORT.md、td050 金标 |
| TD-050(3) 深校验/LOAD GAP | OPEN（矩阵成文） | docs/g15a/DEEP_VALIDATION_MATRIX.md |
| TD-049(6) vendor 分发 | 定版双通道，A5 实测关闭 | docs/g15a/VENDOR_POLICY.md §3 |
| Windows 真机门 | NOT VERIFIED（服务器配通中） | native/tools/win-fixture/ |
| Rust 独立租约 | NOT APPROVED | #49 口径不变 |

## G15-A A2（2026-12-09）

| 任务 | 状态 | 证据 |
|---|---|---|
| 能力矩阵 117 命令分类（21 ported/96 unported） | IMPLEMENTED+TESTED | native/command-matrix.json、command-matrix --check PASS |
| M0/WAL Rust 协议（信封/事务/幂等/哈希链/四类损坏/canonical 浮点规范） | IMPLEMENTED+TESTED | NAT-L1-01…08/11/12/14 PASS、金标 96/96 |
| ACK 前崩溃收敛（真 SIGKILL） | IMPLEMENTED+TESTED | NAT-L1-09 boundary 测试 |
| Fencing（Linux flock/epoch/时钟无关/句柄残留） | IMPLEMENTED+TESTED（Linux） | NAT-L1-10/42/43 PASS |
| Checkpoint 双向兼容（硬条件） | IMPLEMENTED+TESTED | NAT-L1-13、docs/evidence/g15a-a2/cp/ |
| Preview IPC 攻击面 | IMPLEMENTED+TESTED（Linux UDS） | NAT-L1-20…31、ipc 18/18 |
| Windows Named Pipe/LockFileEx 真机 | NOT VERIFIED（夹具就绪） | native/tools/win-fixture/ |
| 漂移防护 R-11 入 CI | IMPLEMENTED+TESTED | drift-check PASS、ci.sh |
| TD-049 推进 | (4) 收窄、(8) 关闭、策略成文 | docs/g15a/VENDOR_POLICY.md |
| 音频/文本尖峰 Q-05 | 续行登记未定版 | docs/g15a/A2_AUDIO_TEXT_SPIKE.md |

## G15-A A1（2026-12-08）

- [x] #47 裁定落设计基线（01cc29b）
- [x] 工具链锁定 1.100.1 + bootstrap + 离线 vendor 干净重建
- [x] native/ 15 crate + 依赖方向自动检查
- [x] fmt/clippy/test/audit CI 等效 PASS
- [x] 软件渲染冒烟（SwiftShader，GPU NOT VERIFIED）
- [x] 权威边界测试骨架（占位登记）
- [x] 平台矩阵登记（Win/Android NOT VERIFIED）
- [x] TS 冒烟（manifest + engine-core 530/530）
- [x] 音频/文本候选尖峰登记（未定版）
- [ ] 桥接 #48 验收（主聊送桥）→ A2 准入


状态词：NOT STARTED / IN PROGRESS / BLOCKED / IMPLEMENTED / VERIFIED / PARTIALLY VERIFIED。每完成一个 M 更新本表并附证据链接。

## P 检查点

| 检查点 | 状态 | 报告 | 批准 |
|---|---|---|---|
| P0 架构就绪 | VERIFIED（2026-12-03 批准关闭） | docs/P0_FINAL_REPORT.md | 已批准 |
| M0 Core Foundation | IMPLEMENTED（CP-T01…T78 全过，基线已测） | docs/M0_ACCEPTANCE_REPORT.md | P1 前不需停 |
| M30 UI 设计系统 | IMPLEMENTED（tokens/组件/图标/i18n/布局持久化/命令面板，编辑器已迁移） | docs/evidence/m0/editor-m30.png | P1 检查点停 |
| M2 资产管线 | IMPLEMENTED（格式检测/验证/元数据/去重/缺失依赖/批量/热重载/缩略图 + Host/后端/编辑器全链） | asset-pipeline 19/19 + M2 E2E PASS | P1 检查点停 |
| M31 渲染/物理/动画/音频/NPC/模板 | PARTIALLY VERIFIED（WebGL2 渲染+物理+动画状态机+NPC+模板已验证；WebGPU/光追待真机，音频真机播放待浏览器实测） | docs/evidence/m31/ + physics 5/5 + runtime 11/11 + renderer 3/3 | P1 检查点停 |
| M33 材质系统 | IMPLEMENTED（P1 已接受） | renderer 12/12 + M33 E2E PASS + 截图对比 | — |
| RC-P1-01 单写者锁加固 | PASS（审查 #6 裁决，Linux python-fcntl 路径：WAL 持锁写入（持锁者==写入者）+ epoch++ 入 WAL 临界区 + 恢复运行最大值判过期；LOCK-T19a/b/c、LOCK-T20、WL-T04..T07、EP-T11/T12 全过；最终回归 FAIL=0（engine-core 103/103、core-host 30/30）。剩余标注：flock-cli 回退 NOT VERIFIED（TD-019）、Windows LockFileEx 未验证（TD-010）） | docs/RC-P1-01_FENCING_CHAIN.md、docs/reviews/P2_REVIEW_BRIDGE_006.md、docs/P2_FINAL_REPORT_006.md | 所有者批准 P2 |
| M1 地形系统 | VERIFIED（TER 15/15、TER-P 2/2、e2e-terrain、IT-01、三视角截图；桥接 #2 PASS WITH ACTIONS，非阻塞债务见 TECHNICAL_DEBT） | Phase 2 | 流式加载为分块+LOD（全图常驻内存，超大世界流式进出为后续优化） |
| IT-01 M1+M0 集成 | VERIFIED（tests/it01-terrain-recovery.mts PASS） | Phase 2 | 地形编辑/Undo/崩溃恢复/保存重开 |
| IT-02 M1+M3 集成 | VERIFIED（WB-T09：地形抬升→审计标记道路→重建→干净） | Phase 2 | 道路/水体/建筑随地形更新 |
| IT-03 M3+M6 集成 | VERIFIED（tests/it03-it04-game.mts IT03_PASS + RT-T06：生成世界中移动/过桥/拾取/任务完成） | Phase 2 | 玩家在生成世界移动/碰撞/交互 |
| IT-04 垂直切片 | VERIFIED（IT04_PASS：地形生成→世界构建→游玩→存档→重启运行时→读档验证→场景切换→继续收集） | Phase 2 | 生成世界→构建→游玩→存档→重启验证（P2 核心） |
| M16 资产库 | APPROVED（审查 #12 PASS WITH ACTIONS；行动项 ACTION-01 真实网络集成与 ACTION-02 ZIP 治理已在 M4 段 0 闭环，TD-023 关闭） | Phase 4 | docs/M16_REPORT.md、docs/reviews/M16_REVIEW_BRIDGE_012.md |
| M4 AI 资产生成 | APPROVED（审查 #13 PASS WITH ACTIONS；Agent 中介图片生成 VERIFIED 限定通道与样本；API/3D PARTIALLY VERIFIED） | Phase 4 | docs/M4_REPORT.md、docs/reviews/M4_REVIEW_BRIDGE_013.md |
| M36 Professional 3D Generation | APPROVED（审查 #14 PASS WITH ACTIONS；质量门行动项已在 M38 前置段闭环 7454e33；神经 3D Provider PARTIALLY VERIFIED 待凭据） | Phase 4 | docs/M36_REPORT.md |
| M3 世界构建 | VERIFIED（WB-T01..T10 10/10、WB-P01 桥面碰撞、e2e-world PASS：城镇+河流+桥+路→审计干净→注入悬空建筑被检出→一键修复→Undo/Redo→保存重开哈希一致；三视角截图 docs/evidence/m3/；编辑器「世界」面板+视口路径工具已接线） | Phase 2 | 限制：建筑为程序化盒体（M16 资产库后替换）；道路无纹理贴图（纯色带）；桥梁无拱形/缆索结构；坡度双阈值规格见 docs/WORLD_BUILDER_SPEC.md；审查 #3 后续项 TD-011..TD-013 |
| M6 游戏运行时 | VERIFIED（RT-T01..T12 + CC-T01/T02：移动/疾跑/跳跃/墙体碰撞/双视角相机/拾取/任务/触发器/场景切换/NPC 巡逻-追击-对话-返回/存档往返/暂停重启/刚体；IT-03/IT-04 PASS；独立 Player 外壳构建+静态托管实玩截图 docs/evidence/m6/，不依赖编辑器/后端/Vite） | Phase 2 | 限制：角色为程序化胶囊化身（骨骼动画需 GLTF 资产，M16/M31 样本后）；音效为程序化提示音（真实音频资产 M16）；NPC 导航为 2D 网格 A*+地形贴高（非完整 3D 导航网格）；存档健壮性 RT-T13..T16（损坏/版本/缺字段拒绝、两阶段写中断保旧档）；审查 #3 后续项 TD-014..TD-018 |
| P1 引擎基础 | NOT STARTED | — | — |
| P2 世界与运行时 | PASS WITH ACTIONS（审查 #6 裁决：技术阻塞关闭，建议所有者批准进入 Phase 3，明确非代替签字；批准前不启动 Phase 3） | docs/P2_REPORT.md、docs/reviews/P2_REVIEW_BRIDGE_006.md、docs/P2_FINAL_REPORT_006.md、docs/PHASE3_KICKOFF.md | 所有者批准 |
| P3 开发环境 | PASS（审查 #11，2026-12-04） | docs/P3_REPORT.md、docs/reviews/ | — |
| P4 资产生态 | PASS WITH ACTIONS（审查 #17，2026-12-04）；GitHub 开源存储+恢复验证完成（docs/GITHUB_STORAGE_REPORT.md） | docs/P4_REPORT.md、docs/reviews/P4_REVIEW_BRIDGE_017.md | Phase 5 已启动 |
| P5 QA 与导出 | PASS WITH ACTIONS（审查 #23，2026-12-05） | docs/reviews/M17_P5_REVIEW_BRIDGE_023.md | Phase 6 已批准（M34→M35→M27） |
| P6 高级系统 | NOT STARTED | — | — |
| P7 自动化平台 | NOT STARTED | — | — |
| P8 文档与发布 | NOT STARTED | — | — |

## M 模块

| 模块 | 阶段 | 状态 | 证据 |
|---|---|---|---|
| M0 Core Foundation | Phase 0 | NOT STARTED | — |
| M30 Design System | Phase 1 | NOT STARTED | — |
| M2 Asset Pipeline | Phase 1 | NOT STARTED | — |
| M31 Advanced Engine | Phase 1 | NOT STARTED | — |
| M33 Material & Shader | Phase 1 | NOT STARTED | — |
| M1 Terrain | Phase 2 | NOT STARTED | — |
| M3 World Builder | Phase 2 | NOT STARTED | — |
| M6 Game Runtime | Phase 2 | NOT STARTED | — |
| M9 Editor | Phase 3 | VERIFIED | 审查 #8 PASS WITH ACTIONS（2026-12-04）；行动项 M9-T36 已闭环（批量删除五规则，commit dfac301） |
| M14 Visual Scripting | Phase 3 | VERIFIED | 审查 #9 PASS WITH ACTIONS（2026-12-04）；行动项 M14-T42/ACTION-03/外部副作用规则于 M15 段 0 闭环；NL PARTIALLY VERIFIED（docs/M14_REPORT.md） |
| M15 Live Preview | Phase 3 | APPROVED | 审查 #10 PASS WITH ACTIONS（2026-12-04）；行动项 M15-T50 于 M13 段 0 闭环（commit record 判定 generation，preview 23/23），待 P3 裁决确认关闭（docs/M15_REPORT.md） |
| M13 AI Visual Debugger | Phase 3 | IMPLEMENTED | 五类确定性几何检测+结构化诊断+受控批量修复（单 M0 事务/过期锁定拒绝/Undo 恢复）+模板解释契约+编辑器诊断面板；engine-core 161/161、e2e-m13-diagnostics PASS；报告 docs/M13_REPORT.md，P3 报告 docs/P3_REPORT.md 待 GPT 裁决 |
| M16 Asset Library | Phase 4 | APPROVED（审查 #12） | — |
| M4 AI Asset Generator | Phase 4 | IMPLEMENTED（第一层；第二层 PARTIALLY VERIFIED） | — |
| M36 AI 3D Studio | Phase 4 | IMPLEMENTED（待裁决） | — |
| M38 External Tools | Phase 4 | APPROVED（审查 #15 PASS WITH ACTIONS；行动项已在 M5 前置段闭环：脚本哈希登记/许可三状态/TD-031+TD-024 补全；Blender 真实执行 PARTIALLY VERIFIED 待安装；远程工具/MCP 第三方 PARTIALLY VERIFIED） | docs/M38_REPORT.md |
| M5 AI World Builder | Phase 4 | APPROVED（审查 #17 PASS WITH ACTIONS；LLM 规划 PARTIALLY VERIFIED 待凭据；TD-032 已于 M26 关闭） | docs/M5_REPORT.md |
| M7 One-Prompt Game（复合） | Phase 4–5 | NOT STARTED | — |
| M26 Perf Lab | Phase 5 | PASS WITH ACTIONS（审查 #19）；ACTION-01 负载污染控制已闭环（b228a03：VALID/CONTAMINATED/INVALID、≥3 独立进程正式运行、暂停感知门控；GPU 与真机 NOT VERIFIED） | docs/M26_REPORT.md、docs/M26_PERF_LAB.md、docs/evidence/m26/ |
| F1–F10 功能批次 | Phase 5 | IMPLEMENTED+TESTED+VERIFIED（11 项独立提交 dba6ba8..d089ff8，待桥接 #20 复核，未自批） | docs/FEATURES_F1_F10_REPORT.md、docs/evidence/features/ |
| M32 QA Lab | Phase 5 | APPROVED（审查 #21 PASS WITH ACTIONS；ACTION-01 已关闭） | docs/M32_REPORT.md |
| M8 Export | Phase 5 | APPROVED（审查 #22 PASS WITH ACTIONS） | docs/M8_REPORT.md；TD-010 NOT VERIFIED |
| M17 Multi-Platform | Phase 5 | APPROVED（审查 #23 PASS） | docs/M17_REPORT.md、docs/PLATFORM_MATRIX.md |
| M34 Multiplayer | Phase 6 | IMPLEMENTED+TESTED（桥接就绪待 #24）：权威联机（意图→M0、会话/令牌/防重放/限流、角色吊销、快照+增量、崩溃恰好一次）、TCP/WS、编辑器面板、玩家加入；multiplayer 28/28、多进程 E2E PASS、压力 8/16 PASS（ack p95 32/64ms、0 断线）、浏览器 E2E PASS；FID-03 导出处置闭环（T01..T10/B01..B06+E2E） | docs/M34_REPORT.md、docs/evidence/m34/ |
| M35 Localization/A11y | Phase 6 | PASS WITH ACTIONS（审查 #26 收官）：本地化核心（回退链/缺键标记/占位/复数/JSON·CSV 往返/审核队列）、编辑器 1145 键 zh·en 对等+玩家 zh/en/de 实时切换、脚本/世界 textKey+编译警告、导出含 locale 资源；无障碍：UI 缩放/键盘导航/焦点指示/WCAG AA 对比度 40/40 修复/字幕/减少动态/图标+文本状态/按键重映射；M35-T01..T26 + 浏览器 E2E（zh/en 通关、德语溢出）PASS；AI 翻译/RTL 镜像 PARTIALLY VERIFIED | docs/M35_REPORT.md、docs/evidence/m35/ |
| M27 Plugin SDK | Phase 6 | IMPLEMENTED+TESTED（桥接就绪待 #27）：plugin-sdk（清单校验/恶意语料、semver、11 权限目录、类型化 API+线协议、兼容检查）+ plugin-host（事务存储+哈希链审计、依赖解析、子进程沙箱、能力门、撤销线性化）；M14 外部节点（徽章三层强制）；Core Host IPC+后端路由+编辑器插件面板；安全矩阵 T20..T32+节点 T40..T44+架构 T50..T54 全过，E2E 32 项 PASS；边界：本地限定、原生插件不支持、Windows 沙箱 NOT VERIFIED、预览 Worker 节点桥接未实现（TD-035） | docs/M27_REPORT.md、docs/evidence/m27/ |
| M18 Versioning | Phase 7 | IMPLEMENTED+TESTED（#30 PASS WITH ACTIONS） | docs/M18_REPORT.md |
| M28 Backup/DR | Phase 7 | IMPLEMENTED+TESTED（待桥接 #31） | docs/M28_REPORT.md |
| M22 Universal FS | Phase 7 | NOT STARTED | — |
| M23 Env Manager | Phase 7 | NOT STARTED | — |
| M10 WSL | Phase 7 | NOT STARTED | — |
| M12 Remote Host | Phase 7 | NOT STARTED | — |
| M29 Sandbox | Phase 7 | NOT STARTED | — |
| M11 Agent Integration | Phase 7 | NOT STARTED | — |
| M20 Browser Automation | Phase 7 | NOT STARTED | — |
| M21 Desktop Automation | Phase 7 | NOT STARTED | — |
| M19 AI Workflow | Phase 7 | NOT STARTED | — |
| M24 AI Memory | Phase 7 | NOT STARTED | — |
| M25 Multi-Agent | Phase 7 | NOT STARTED | — |
| M37 Documentation | Phase 8 | NOT STARTED | — |

## P0 任务

| 任务 | 状态 | 证据 |
|---|---|---|
| 全量阅读计划（4431 行） | VERIFIED | docs/MASTER_PLAN_SOURCE.md |
| 环境实测与技术探针 | VERIFIED | docs/evidence/p0/ |
| 主文档集 | IMPLEMENTED | docs/ |
| 追溯矩阵与去重 | IMPLEMENTED | docs/TRACEABILITY_MATRIX.md |
| 连续性文件集 | IMPLEMENTED | 根目录 |
| P0 报告 | IMPLEMENTED（待批准） | docs/P0_REPORT.md |
| 联合审查材料（10 项） | IMPLEMENTED（待审查） | docs/P0_FULL_REPORT.md |
| monorepo 脚手架实测 | VERIFIED | TEST_RESULTS.md #7–12 |
| 审查修复1 命令管线权威 | IMPLEMENTED（设计定版，待审查） | docs/COMMAND_PIPELINE.md |
| 审查修复2 运行时边界+依赖图 | VERIFIED（依赖证据实测） | docs/RUNTIME_BOUNDARY.md + evidence |
| 审查修复3 Host Bridge 安全 | IMPLEMENTED（设计定版，待审查） | docs/HOST_BRIDGE.md |
| 审查修复4 导出优先级对账 | IMPLEMENTED | ADR-011 |
| 审查修复5 职责审计 | IMPLEMENTED | 追溯矩阵 R-M5/R-M7/R-M14/R-M35 |
| Round2 提交原子性+冲突+Undo+幂等 | IMPLEMENTED（设计定版+测试规格） | docs/COMMAND_PIPELINE.md + TEST_SPECS |
| Round2 manifest 精修 | IMPLEMENTED | docs/RUNTIME_BOUNDARY.md §4 |
| Round2 Host Bridge 威胁场景 | IMPLEMENTED | docs/HOST_BRIDGE.md §11–12 |
| Round2.1 命令管线硬化 | IMPLEMENTED（设计定版+测试规格 T01–T64） | docs/P0_REVIEW_ROUND_2_1.md |
| Round2.2 最终关闭 | IMPLEMENTED（设计定版+测试规格 T01–T78） | docs/P0_FINAL_REPORT.md |
| M32 QA Lab（六类检测器+qa-lab 基础设施+TD-011/012/014/016/017+LOCK-T03+M14-T35） | IMPLEMENTED（待桥接 #21） | docs/M32_REPORT.md、docs/evidence/m32/ |
## M17（2026-12-05 完成，桥接就绪）

- 状态：IMPLEMENTED（待桥接 #23 裁决；未自批 P5）。
- 平台：Linux SUPPORTED（GPU NOT VERIFIED）、Web EXPERIMENTAL、Windows EXPERIMENTAL（所有者 PC 待验）、macOS/Android/iOS UNSUPPORTED。
- M26-ACTION-02：EVIDENCE SUBMITTED（关闭待桥接）。
- FID-01..04：已修复并回归；FID-03 导出阻断策略待桥接裁决。
- 报告：docs/M17_REPORT.md。

## VN 视觉小说（引擎 2.2.0，2026-12-07，分支 vn-galgame，待桥接审查）

- 状态：IMPLEMENTED + TESTED（未自批；不推送、不发布 Release，待桥接裁决）。
- 内容：@aether/visual-novel（故事格式 v1/校验器/确定性运行时/Kirikiri 对标脚本：标签、call/return、条件行、宏、区域、影片）；播放器 VN 模式全呈现面（转场/分层立绘/粒子/影片/注音/自动跳过/12 存档位缩略图/CG+场景回想/图片按钮）；编辑器 VN 面板（含平台选择）；多平台导出（web 静态+file:// 已验、Windows 结构验、Android 封装工程生成/APK NOT VERIFIED）；示例游戏《潮汐信》双结局；资产管线新增 WebM/MP4 识别。
- 证据：visual-novel 42/42；E2E vn-galgame / vn-export / vn-editor PASS；docs/VN_REPORT.md、docs/VN_KIRIKIRI_PARITY.md、docs/evidence/vn/。
- 边界：示例美术隔离登记（非商用）；语音为 espeak-ng 机器人声；BGM 程序化；Windows 真机运行与 Android APK 构建 NOT VERIFIED。

## M18 版本管理（Phase 7 首模块，2026-12-07，分支 m18-versioning，待桥接审查）

- 状态：IMPLEMENTED + TESTED（未自批；不推送、不发布，待桥接裁决）。
- 内容：@aether/versioning（四域注册表/兼容判定/迁移框架/哈希链审计/快照与非破坏回滚/场景+项目 diff/资产版本索引；所有者版本号规则：大更新进第二位、小更新进第三位，同 X.Y 线兼容、旧线按格式迁移、新线拒绝，assessEngineLine/assessProjectOpen+回滚新线守卫）；engine-core 新增 scene.restoreVersion 命令（scene.admin，M0 权威路径，expectedCurrentHash 防覆盖）；后端 schema 迁移（v1 基线收养+v2 scenes.format_version，校验和+事务回滚）与版本端点（info/list/diff/audit/snapshot/rollback，含 versionRule 与 projectOpen，经 version-op 单一写实现+Host M0 恢复）；CLI aether version 全子命令（info 显示规则、check 报项目打开判定）；编辑器「版本」面板（快照/diff/回滚确认/审计状态/下一大·小版本与打开判定，zh/en 键对等）。
- 证据：versioning 23/23、engine-core 249/249、后端 pytest 25/25、E2E e2e-m18-versioning + e2e-m18-editor PASS；能力清单重生（47 命令/109 路由）verify OK；指南第 15 章；docs/M18_REPORT.md、docs/evidence/m18/。
- 边界：多场景回滚非跨场景事务、快照全量副本、CLI 需关场景、Windows 真机未验（TD-037）。

## M28 灾备（Phase 7 第二模块，2026-12-07，aether-m28 worktree，待桥接 #31 审查）

- 状态：IMPLEMENTED + TESTED（未自批；不推送、不发布，待桥接裁决）。
- 内容：@aether/versioning BackupStore（内容寻址 blob 存储+逐文件哈希清单+已验证切点、备份点锚定 M18 快照、版本/审计存储整份复制；恢复：预检验证与兼容拒绝（compat.reject 审计）、pre-restore 恢复点、日志化逐场景 swap+trash 保全、权限墓碑（epoch>恢复前活 epoch、无复活）、部分失败显式报告、中断续跑/回退、新位置恢复；verify/drill/prune（验证后删、永不删最后可用备份、blob GC）；全事件入 M18 哈希链审计）；engine-core 权限状态纳入 checkpoint 持久化（修复锚点前权限记录重启丢失）；后端备份端点（恢复类 scene.admin 默认拒绝门、create 经 Host checkpoint、backup-op 单一写实现）；CLI aether backup 全子命令；编辑器 Backups 页签（zh/en 对等）。
- 证据：versioning 43/43、engine-core 250/250、后端 test_m28_backups 3/3、E2E e2e-m28-backup（真 SIGKILL 中断恢复，31 项检查）+ e2e-m28-editor PASS；能力清单重生 verify OK（47 命令/110 路由）；指南第 16 章；docs/M28_REPORT.md、docs/evidence/m28/。
- 边界：跨场景恢复非单事务（TD-037 保持 OPEN）、restore-new 场景 id 冲突 409、后端 DB 不在备份范围、Windows 真机未验（TD-038）。

## G3 骨骼动画（2.3.0 模块 1，2026-12-07，分支 g3-skeletal-animation，待桥接 #32 审查）

- 状态：IMPLEMENTED + TESTED（未自批；不推送、不发布，待桥接裁决）。软件渲染范围 VERIFIED 证据齐备；GPU 真机 NOT VERIFIED。
- 内容：@aether/animation（AnimatorRuntime 确定性状态机/交叉淡化/exitTime/trigger/根运动积分、inspectGltfAnimation 蒙皮结构校验、CPU 蒙皮数值证据）；engine-core Animator 组件+4 条 M0 命令 animation.setStateMachine/setState/setParameter/setPlayback（scene.edit 门、非法状态机拒绝）；renderer SkeletalAnimator 每实体 SkeletonUtils 克隆+独立 mixer、外部混合模式、本地预览覆盖、卸载零悬空；M2 导入蒙皮校验+动画元数据；运行时玩家/NPC 参数驱动与根运动驱动；编辑器动画面板（zh/en 对等）；原创程序化示例（英雄 16 关节/机器人 12 关节四足）可玩通关+复用场景+24 角色性能基线。
- 证据：animation 18/18、engine-core 257/257、renderer 13/13、asset-pipeline 20/20、runtime 54/54、modeling 54/54、build-export 20/20、visual-novel 42/42、localization 18/18；E2E e2e-g3-animation ALL PASS + e2e-g3-browser PASS（截图 docs/evidence/g3/）；能力清单重生 verify OK（51 命令/20 组件）；指南第 17 章；docs/G3_REPORT.md。
- 边界：GPU 真机 NOT VERIFIED、morph 权重不参与状态机混合、多皮肤根轨道取首个检出、无重定向/IK（TD-039）。

## G2 2D 管线（2.3.0 模块 2，2026-12-07，分支 g2-2d-pipeline，待桥接 #33 审查）

- 状态：IMPLEMENTED + TESTED（未自批；不推送、不发布，待桥接裁决）。软件渲染范围 VERIFIED 证据齐备；GPU 真机 NOT VERIFIED。
- 内容：@aether/two-d（坐标/相机/排序/帧动画复用 G3 AnimatorRuntime/tilemap/扫掠碰撞防穿隧/平台控制器/输入闩锁）；engine-core 6 组件+4 条 twod.* M0 命令（paintTiles 原子、component.set 深校验）；runtime TwoDSession 确定性平台模拟；renderer 正交 2D 路径（缺纹理洋红+具名错误）；资产管线精灵表切片校验；编辑器 2D 面板（zh/en 70 键对等）；原创程序化示例 Meadow Dash 通关+Night Yard 复用+200×60/300 精灵性能基线。
- 证据：two-d 27/27、engine-core 269/269、runtime 64/64、renderer 20/20、asset-pipeline 21/21、localization 18/18、visual-novel 42/42；E2E e2e-g2-twod ALL PASS + e2e-g2-browser PASS（截图 docs/evidence/g2/）；G3 回归（animation 18/18+e2e-g3 ALL PASS）、M34 回归（multiplayer 28/28+e2e-m34 PASS）；能力清单重生（55 命令/26 组件）；指南第 18 章；docs/G2_REPORT.md。
- 边界：GPU 真机 NOT VERIFIED、圆形静态碰撞体 AABB 近似、无 2D 骨骼变形/光照/等距六角/关节（TD-040）。

## G1 RPG（2.3.0 模块 3，2026-12-07，分支 g1-rpg，待桥接 #35 审查）

- 状态：IMPLEMENTED + TESTED（未自批；不推送、不发布，待桥接裁决）。软件路径 VERIFIED 证据齐备；GPU 真机 NOT VERIFIED。
- 内容：engine-core RPG 核心（定义/实例分离、全局唯一 instanceId+单一所有权结算路径+终态审计账本、纯函数 deriveStats 单一派生源、任务状态机+幂等奖励 qr-/bs- 结算标识、确定性回合战斗 mulberry32 随机态持久化+回合原子存档点+恰一次结算）；25 条 rpg.* M0 命令（commandId 幂等、崩溃窗口故障注入）；@aether/rpg（对话运行器条件门控/意图 AI 只提意图/存档切片 SHA-256 完整性/纯视图模型）；runtime RpgSession（复用 G2 2D 管线+G3 帧动画、场景切换 carry 先验后弃、#33 A04 在途守卫复验）；玩家 RPG UI+settings.autoBot='rpg' 数据驱动 bot；编辑器 RpgPanel 全经 M0（zh/en 1490 键对等，玩家 game 125 键 en/zh-CN/de）；原创示例 Ember Village 通关+Frost Harbor 复用（零共享 id，RPG-12）+60 NPC/20 敌人性能基线。
- 证据：engine-core 293/293、rpg 11/11、runtime 73/73、two-d 28/28；E2E e2e-g1-rpg ALL PASS（RPG-01…12、崩溃窗口、M18/M28、双通关×2 哈希一致）+ e2e-g1-browser PASS（截图 docs/evidence/g1/）；VN 回归（42/42+e2e-vn PASS）、G3 回归（e2e-g3 ALL PASS）、M34 回归（28/28+e2e-m34 PASS）；能力清单重生（80 命令/30 组件）+指南验证 OK；指南第 19 章；docs/G1_REPORT.md。
- 边界：GPU 真机 NOT VERIFIED、单队长主导战斗模型、无即时战斗/网格战术/制作系统、编辑器对话单效果编辑、RPG 状态不经 M34 同步、账本 1000 条上限（TD-041）。

## G4 卡牌/桌游（2.3.0 模块 4，2026-12-07，分支 g4-card-board，待桥接 #37 审查）

- 状态：IMPLEMENTED + TESTED（未自批；不推送、不发布，待桥接裁决）。单机规则运行时软件路径 VERIFIED 证据齐备；联网竞技 NOT VERIFIED（待 G13）；GPU 真机 NOT VERIFIED。
- 内容：engine-core 卡牌核心（定义/实例分离、实例注册表单一区域权威、效果结算显式模型+32 步预算、无触发器/连锁、确定性 RNG+洗牌事务+重放、可见性投影）；7 条 cards.* M0 命令（commandId 幂等、崩溃窗口故障注入）；@aether/cards（投影限定 AI/视图模型/存档切片）；runtime CardsSession；玩家卡牌 UI+autoBot='cards'；编辑器 CardsPanel 全经 M0（zh/en 1546 键对等，玩家 game 142 键 en/zh-CN/de）；原创示例 Ember Duel + Gem Collector 复用（零共享 id）+性能基线。
- 证据：engine-core 315/315、cards 6/6、runtime 79/79；E2E e2e-g4-cards ALL PASS（CARD-01…16、崩溃窗口、M18/M28、双数据集重放哈希一致）+ e2e-g4-browser PASS（截图 docs/evidence/g4/）；VN/G3/G2/G1/M34 回归 PASS；能力清单重生（87 命令/31 组件）+指南验证 OK；指南第 20 章；docs/G4_REPORT.md。
- 边界：联网竞技 NOT VERIFIED 待 G13-Core+G13-Detection+专项攻击测试、GPU 真机 NOT VERIFIED、无触发器/连锁/复制/变形、仅 2 人、日志/结算 200 条上限（TD-042）。

## G14 Agent Integration（MCP）（2.3.0 模块 5，2026-12-07，分支 g14-agent-integration，待桥接 #39 审查）

- 状态：IMPLEMENTED + TESTED（未自批；不推送、不发布，待桥接裁决）。成熟度 PARTIALLY VERIFIED（#38 门除三 Harness 实连外全过）。
- 内容：@aether/mcp-server（stdio、官方 SDK 1.32.2 锁定、20 工具/5 资源/5 提示词；87 命令目录由 capability-manifest 生成、--check 漂移门）；权威路径 MCP→后端项目服务（per-actor token）→Core Host IPC（握手绑定 actor）→M0→WAL→ACK，MCP 不直写场景文件/DB；权限默认只读、所有者授权（身份+项目+read/edit/admin+有效期）双层强制（MCP 准入+执行器 scene.edit/scene.admin 提交时复查、撤权线性化）、删除/覆盖/恢复需 admin；每 Agent 哈希链审计（含每次拒绝，audit-verify 全链复走）；commandId 幂等+超时显式 unknown+command_status 收敛、每场景写串行化；资源授权过滤（未授权场景 NOT_FOUND 不泄漏存在性）；资产导入走 M2 管线+图书馆索引登记（unverified 许可隔离）；QA 仅已登记检查；导出 admin 门+waivers 显式拒绝；CLI aether mcp serve/grant/revoke/list/audit-verify；场景创建者自动 edit+admin（审计 scene-creator）；后端权限授予/撤销路由补 live scene.admin 门（关闭预存越权）；Harness 接入 integrations/{claude-code,codex,dsh}（安装/启动/授权/撤销/排障/安全限制）；指南第 21 章+清单 agentIntegration 段。
- 证据：mcp-server 23/23（授权/审计/去重/目录+SDK 内存协议）；E2E e2e-g14-mcp 64/64（A 协议/B 权限含执行器层撤权与后端自授 403/C 幂等并发/D 工具/E Ember Duel MCP 测试/G 故障注入含 Host SIGKILL 恢复哈希一致、审计篡改检出、超时 unknown 恰一次收敛；D16–D19 考试缺陷回归）；engine-core 316/316（含 WAL 无 baseRevision 回归）；后端 pytest 28/28（schema v3 created_by）；G1–G4/M34/VN E2E 回归 PASS；能力清单重生+目录 --check+指南验证 OK（23 文件/87 命令）。Harness：DSH 真实连通 VERIFIED（dsFlash1017 读+授权写+审计，docs/evidence/g14/harness-dsh.json）；Codex/Claude Code 配置层验证、模型会话登录墙 NOT VERIFIED（harness-codex.json/harness-claude-code.json）。DSH 独立考试 91/100 PASS、AI-01…18 零硬失败（独立裁判自写 34 项试玩+浏览器启动+QA 哈希复现，docs/evidence/g14/exam/judge-report.md）。
- 边界：Codex/Claude Code 实连待所有者登录（TD-043(1)）；修复前 WAL 帧场景写阻塞无自动修复（TD-043(2)）；同身份多进程审计竞态窗（TD-043(3)）；同 OS 用户 Shell 访问待 M29（TD-043(4)）；清单参数提取未表达 CardsSeat 座位来源（TD-043(5)）；MCP 导入资产商用导出须人工许可（TD-043(6)）。故障注入修复 8 项与首跑失败记录（48/59）见 docs/G14_REPORT.md。

## G5 竞速（2.3.0 模块 6，2026-12-07，分支 g5-racing，待桥接 #41 审查）

- 状态：IMPLEMENTED + TESTED（未自批；不推送、不发布，待桥接裁决）。成熟度分开登记：单机竞速运行时/AI 对手/编辑器创作/玩家 HUD VERIFIED（软件路径）；联网竞技 NOT VERIFIED 待 G13；GPU 真机 NOT VERIFIED。
- 内容：engine-core racing.ts 纯核心——RacingDatabase（赛道顺序检查点、车辆 VehicleTuning 14 字段 TUNING_BOUNDS、规则）、检查点顺序语义（[0] 起终线、1..n-1 后回 0 完成一圈、乱序 RACING_CHECKPOINT_OUT_OF_ORDER 拒绝哈希不变、重复触发幂等）、比赛状态机（countdown/running/paused/finished、圈速只追加、结算幂等+同刻照片终点最佳圈裁决、事件日志上限 512+prunedEvents 计数）、事件驱动步寻址时钟（*At、STEP_REGRESSION、拒绝克隆预演字节不变）、伪造状态深校验（validateRaceState 重算圈速算术）；7 条 racing.* M0 命令 + RacingEntry 组件；physics RaycastVehicle（Rapier raycast 四轮、CCD、输入钳制计数、刹车冲量换算、静止倒车死区补偿、二次阻力模型常数）+ PhysicsWorld.stepFixed；runtime RacingSession（进程内 M0 执行器、固定步 1/60、检查点边沿触发、拒绝记录、倒计时零输入、暂停冻结、掉落/翻车自动重生、输入日志回放、snapshot/restore 校验交换+新物理世界、revision 键缓存）+ GameRuntime 接线（AI 驱动 seed=FNV(raceSeq:racerId)/skill 稳定派生、autoBot='racing'、存档切片全有全无装载、追逐相机）；@aether/racing（纯追踪 AI 仅 AiView 输入、卡住倒车脱困升级、HUD 视图模型、存档切片 SHA-256+深校验）；玩家竞速 HUD（仅渲染 racingView：倒计时/速度/名次/圈速/检查点箭头/结算表）+ game i18n en/zh-CN/de；编辑器 RacingPanel（数据库数值编辑+TUNING_BOUNDS 红标阻断、RacingEntry 行、预览启停结算，全经 M0，zh/en 1601 键对等）；示例 Harbor Loop（8 检查点/3 圈/玩家+3AI）+ Dune Sprint 复用（10 检查点/2 圈/零共享 id）；指南第 22 章+清单 racing 段与验证区 6 条。
- 证据：engine-core racing 61/61、physics vehicle 9/9、racing 16/16、runtime session 11/11、localization PASS；E2E e2e-g5-racing ALL PASS（RACE-01…16 共 287 断言：非法数据库具名拒绝、双回放确定性、回放保真、命令+会话级切弯拒绝、重复触发幂等、圈速只追加、暂停冻结、快照双恢复逐字一致、篡改/伪造存档拒绝、M18 restoreVersion+WAL 重开、M28 备份恢复、双示例 autoBot 结算、AI 隔离、竞技 NOT VERIFIED 显式登记断言；故障注入掉落/翻车自动重生各 1、NaN 钳制 3；模拟基线 Harbor 4 车 2946 步 mean 3.584ms/step p95 5.305ms）；e2e-g5-browser PASS 50 项（双示例导出玩家通关、跨运行时 raceHash 逐字相等 maxLapDelta=0、HUD 倒计时/名次/箭头实测、编辑器 revision 5→6→7、性能基线 avg 74.92ms/p95 131.4ms SwiftShader，GPU NOT VERIFIED；截图 docs/evidence/g5/g5-01…03）；回归 G1/G2/G3/G4/M34 PASS，VN 转场竞态既有失败（merge-base 1a096d3 复现，非 G5 回归）；能力清单重生（94 命令/32 组件，--check 干净）+指南验证 OK（24 文件）；docs/G5_REPORT.md。
- 边界：联网竞技 NOT VERIFIED 待 G13-Core+G13-Detection（竞技成熟度 ≤ G13 集成成熟度，TD-044(1)）；GPU 真机 NOT VERIFIED（TD-044(2)）；阻力为模型常数非调校字段（TD-044(3)）；restore 与不间断运行浮点级差异、双恢复逐字一致（TD-044(4)）；AI 无防守/超车策略（TD-044(5)）；程序化低模美术（TD-044(6)）；事件日志上限 512（TD-044(7)）；M0 submit 大场景摊销成本（TD-044(8)）。失败记录（U2 探针 F1–F4、U3 五项、U4 脚本 bug、U5 截图两缺陷等八项、U6 正则误报）见 docs/G5_REPORT.md。

## G10 音乐节奏（2.3.0 模块 11，2026-12-08，分支 g10-rhythm，待桥接 #46 审查）

- 状态：IMPLEMENTED + TESTED（未自批；不推送、不发布，待桥接裁决）。成熟度分开登记：单机节奏运行时/autoBot/编辑器创作/玩家 HUD VERIFIED（软件路径）；联网竞技节奏 NOT VERIFIED 待 G13 集成样本；GPU 真机 NOT VERIFIED。
- 内容：engine-core rhythm.ts 纯核心——整数微秒逻辑时间轴（milli-beat/milli-BPM、BigInt 有理拍→µs 半上舍入、停顿段严格后移）、谱面模型（1..8 轨、BPM 段、停顿、tap/hold、难度、musicKind='procedural-synth' 程序化合成如实标注）、判定（包含式 Perfect/Great/Good 窗±1ms 边界、早晚有符号 delta、最近匹配同分取早、hold 头尾三段、Miss 窗口关闭、血量失败截断、纯函数 judgeChart 与音频时钟分离、calibrationUs 显式校准）；6 条 rhythm.* M0 命令（scene.edit、DETERMINISTIC、结算恰好一次内容绑定 settlementId、加载重算拒伪造）；@aether/rhythm（双样本 Ember Beat/Frost Waltz 零共享 id、种子 autoBot、HUD 视图、存档切片 SHA-256+深校验）；runtime RhythmSession（5000µs 步、自适应提交节奏、snapshot 携带 pending、回放逐字一致）+ GameRuntime 接线（墙钟锚点打点+追赶推进+定时推进、autoBot='rhythm'、存档切片）；玩家节奏 HUD（落音/判定线/连击/分数/血量/早晚读数/结算屏、键盘+指针、WebAudio 仅表现层）+ game i18n en/zh-CN/de 255 对等；编辑器 RhythmPanel 全经 M0（草稿/BPM 行/停顿行/音符网格/实时校验阻断/判定窗/试听，zh/en 1766 对等）；指南第 26 章+清单 rhythm 段与验证区 6 条（117 命令，含 #45 反作弊检测 PARTIALLY VERIFIED 修正登记）；MCP 目录重生 117 命令。
- 证据：engine-core rhythm 31/31、rhythm 包 11/11、runtime 143/143、engine-core 全套 530/530、mcp-server 23/23；E2E e2e-g10-rhythm RHY-01…18 ALL PASS（窗边界/早晚/hold/变速/停顿/回放逐字/结算恰一次+伪造拒绝/谱面伪造拒绝/双样本通关/校准精确/M18/M28/SIGKILL/存档篡改/性能基线 CONTAMINATED/登记断言）；e2e-g10-browser RHY-17 ALL PASS（跨运行时 judgementHash/playHash/settlementId 逐字相等 Ember 0be21933bf8a…/Frost 2257f37f2c4f…、手动键盘 8 命中 6 Perfect、编辑器面板 revision 1→2+非法草稿阻断；截图 docs/evidence/g10/g10-01…06）；回归 E2E g1–g6/g8/g13/g14/m34/vn 全 PASS（G6 三次 VOX-14 尝试超时零失败后 G6_VOX14_ATTEMPTS=1 复跑全过、VN 首跑缺 CHROME 重跑过）；清单 --check 干净+指南验证 OK（28 文件）；docs/G10_REPORT.md。
- 边界：联网竞技节奏 NOT VERIFIED 待 G13 节奏集成样本（竞技成熟度 ≤ G13 集成成熟度，不得借用 G4/G5 证据，TD-048(1)）；仅程序化合成音乐、录制音频谱面不支持（TD-048(2)）；无长按中段判定/雷擦盘音符/段内 BPM 渐变（TD-048(3)）；设备实测延迟校准 NOT VERIFIED（TD-048(4)）；性能基线 CONTAMINATED 不作帧率声明（TD-048(5)）；编辑器网格半拍粒度+固定两拍 hold（TD-048(6)）。失败记录 12 项见 docs/G10_REPORT.md（手动键盘三层根因：帧量化打点/歌曲时钟滞后/rAF 停滞，墙钟锚点+追赶+定时推进修复）。

## G15-A 原生内核基础 — 设计先行（2.3.0 模块 12，2026-12-08，分支 g15-native-design，基线 ee2e5aa，待桥接 #47 设计评审）

- 状态：设计 IN_PROGRESS（设计包已落盘，未自批）；实现 NOT_STARTED（#46 明确设计评审通过后才批准主实现）。不推送、不发布。
- 内容：主文档 docs/G15A_DESIGN.md（总体架构/单写者租约模型、Rust workspace 与 15 crate 划分、TS↔Rust 职责边界与命令语义等价性五条、M0/WAL 协议摘要、Preview IPC 摘要、资源生命周期与存档兼容、Rapier 快照信封与恢复五步、WASM 脚本边界、A1→A5 三切片计划、分层金标、平台矩阵、性能预登记、HF-11…24 摘要、风险 R-01…R-10、不做清单、未决问题 Q-01…Q-10）+ 附属规格 docs/g15a/ 五件（M0_WAL_PROTOCOL：信封/幂等/事务/ACK/哈希链/fencing/契约测试 NAT-L1-01…14；PREVIEW_IPC：Named Pipe/UDS、HMAC 握手防重放、消息集、资产句柄、吊销、攻击面 NAT-L1-20…31；GOLDEN_TESTS：三层金标/金标包格式/容差预登记/NAT-L2-01…10；HF11_24_TEST_MAP：逐项结构性防护+测试映射；PLATFORM_MATRIX：平台登记表/真机清单/性能预登记模板）。
- 证据：设计引用接口与仓库代码核对记录（SceneData CURRENT_FORMAT_VERSION=2、CommandEnvelope/TransactionEnvelope/SubmitResult、WalFrame/computeRecordHash/GENESIS_HASH、CommandDef 五字段、PhysicsWorld.takePhysicsSnapshot/restorePhysicsSnapshot validate-then-swap、RacingSession.snapshot 字段与 world-snapshot/legacy-rebuild 双模式、VnRuntime SAVE_* 具名拒绝、BackupStore 恢复语义、capability-manifest 117 命令）；环境实测 cargo/rustc command not found（工具链 NOT_STARTED）。
- 边界：本阶段零实现代码；所有性能阈值为预登记建议值（Q-07 待裁定）；wgpu/Rapier Rust/cpal 等选型为拟（A1/A3 尖峰后定版）；Windows 真 GPU、Android 真机均 NOT VERIFIED；G1/G2/G4/G8/G10 移植与编辑器重写归 G16 不做。
