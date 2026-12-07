# PROJECT_STATE.md — 当前项目状态

更新：2026-12-07（**G2 2D 管线 IMPLEMENTED+TESTED，分支 g2-2d-pipeline 待桥接 #33 裁决**：@aether/two-d 2D 核心（坐标/相机/排序/帧动画复用 G3 AnimatorRuntime/tilemap/扫掠碰撞防穿隧/平台控制器/输入闩锁）；engine-core 6 组件+4 条 twod.* M0 命令（paintTiles 原子、component.set 深校验无旁路）；runtime TwoDSession 确定性平台模拟；renderer 正交 2D 路径（缺纹理洋红+具名错误）；资产管线精灵表切片校验；编辑器 2D 面板 zh/en；原创程序化示例 Meadow Dash 可通关+Night Yard 复用+200×60/300 精灵性能基线（SwiftShader，GPU NOT VERIFIED）；two-d 27/27、engine-core 269/269、runtime 64/64、renderer 20/20、asset-pipeline 21/21、E2E 两件 PASS、G3+M34 回归 PASS；报告 docs/G2_REPORT.md，TD-040 登记残留。未推送、未发布。）（**G3 骨骼动画 IMPLEMENTED+TESTED，分支 g3-skeletal-animation 待桥接 #32 裁决**：@aether/animation 确定性状态机运行时+glTF 蒙皮结构校验+CPU 蒙皮数值证据；engine-core Animator 组件+4 条 M0 命令（animation.*，权限门+非法状态机拒绝）；renderer SkeletalAnimator 每实体独立克隆/mixer（修预存克隆不动画缺陷）+预览覆盖+卸载零悬空；M2 导入蒙皮校验与动画元数据；运行时玩家/NPC 参数驱动+根运动驱动；编辑器动画面板 zh/en；原创程序化示例（英雄 16 关节+机器人 12 关节四足）可玩通关+复用场景+24 角色性能基线（SwiftShader，GPU NOT VERIFIED）；animation 18/18、engine-core 257/257、renderer 13/13、asset-pipeline 20/20、runtime 54/54、visual-novel 42/42、E2E 两件 PASS；报告 docs/G3_REPORT.md，TD-039 登记残留。未推送、未发布。）（**M28 灾备 IMPLEMENTED+TESTED，aether-m28 worktree 待桥接 #31 裁决**：@aether/versioning BackupStore 内容寻址备份（逐文件哈希清单+已验证切点、锚定 M18 快照）/恢复（恢复点+日志化 swap+权限墓碑无复活+部分失败显式报告+中断续跑/回退）/verify/drill/prune（永不删最后可用备份）；后端备份端点（恢复类 scene.admin 默认拒绝门）；CLI aether backup；编辑器 Backups 页签；engine-core 权限状态纳入 checkpoint 持久化修复；versioning 43/43、engine-core 250/250、后端 M28 3/3、E2E 两件 PASS（真 SIGKILL 中断恢复）；报告 docs/M28_REPORT.md，TD-038 登记残留，TD-037 保持 OPEN。未推送、未发布。）（**M18 版本管理 IMPLEMENTED+TESTED，分支 m18-versioning 待桥接审查**：@aether/versioning 四域版本注册/兼容判定/迁移框架/哈希链审计/快照+非破坏回滚（scene.restoreVersion 经 M0、scene.admin 门）/diff/资产版本索引；后端 schema 迁移 v2+版本端点；CLI aether version；编辑器版本面板；versioning 23/23、engine-core 249/249、后端 25/25、E2E 两件 PASS；所有者版本号规则已纳入（大更新进第二位 2.3.0、小更新进第三位 2.2.1；同 X.Y 线兼容、旧线迁移、新线拒绝，含项目打开判定与回滚新线守卫）；报告 docs/M18_REPORT.md，TD-037 登记限制。未推送、未发布。）（**VN 视觉小说 2.2.0 已发布**：@aether/visual-novel 故事格式/校验/运行时（Kirikiri 对标脚本全套）+ 播放器 VN 全呈现面（转场/分层立绘/粒子/影片/注音/自动跳过/12 存档位/CG+回想）+ 编辑器 VN 面板（平台选择）+ 多平台导出（web 静态与 file:// 通关已验、Windows 结构验真机 NOT VERIFIED、Android 封装工程生成 APK NOT VERIFIED）+ 示例游戏《潮汐信》双结局；visual-novel 42/42、三件 VN E2E PASS；示例美术 24/24 隔离登记非商用；报告 docs/VN_REPORT.md、docs/VN_KIRIKIRI_PARITY.md。未推送、未发布 Release。Phase 7 的 M18 待 VN 2.2 落地后启动。）2026-12-05（**M27 插件 SDK IMPLEMENTED+TESTED，桥接 #27 待送**：@aether/plugin-sdk+plugin-host，子进程沙箱（Node --permission+模块白名单）、权限门默认拒绝+撤销线性化（WAL epoch 证明）+重启持久+哈希链审计、事务安装/升级/回滚、依赖解析、M14 插件节点（徽章三层强制）、M16/M36 资产门、M13 只读诊断、M15 预览；编辑器插件管理面板+后端 /plugins 路由；安全矩阵 M27-T20..T32+架构断言 T50..T54 全过、E2E 32 项 PASS（docs/evidence/m27/）；边界：仅本地插件（无市场/托管/自动更新）、原生插件不支持、Windows 沙箱 NOT VERIFIED、预览 Worker 节点桥接未实现（导出玩家明确拒绝）；docs/M27_REPORT.md。**M35 本地化/无障碍 PASS WITH ACTIONS #26 收官**：本地化核心+编辑器 1145 键 zh/en 对等+玩家 zh/en/de 实时切换+M14/M5 textKey+导出 locale；无障碍全套（缩放/键盘/焦点/WCAG AA 40/40/字幕/减少动态/图标+文本状态/按键重映射）；M35-T01..T26+E2E zh/en 通关 PASS；AI 翻译与 RTL 镜像 PARTIALLY VERIFIED；docs/M35_REPORT.md。**M34 审查 #24 PASS WITH ACTIONS 收官**：已验证范围仅 localhost/LAN 权威合作联机，边界已写入 PLATFORM_MATRIX（A25-01 已执行）；20Hz 为合作基线非竞技结论，TD-010 继续跟踪。所有者同日纠正：大逃杀 FPS 游戏为独立额外分支项目（《潮汐战场》），不与以太计划作项目关联，M39/M40 编号作废，其技术裁决数值由该项目自有 M/P 体系承接；本计划不设游戏模块。Phase 6 批准序不变 M34→M35→M27）

## 当前位置

- 阶段：**Phase 6 进行中**（P5 PASS WITH ACTIONS 审查 #23；Phase 6 批准序 M34→M35→M27）；开源仓库 https://github.com/zhonglike/project-aether；**M34 联机完成**（@aether/multiplayer：权威服务器内嵌 Core Host、TCP/WS 传输、编辑器联机面板、玩家按地址加入；multiplayer 28/28 + 多进程/压力/浏览器 E2E PASS；docs/M34_REPORT.md）；**FID-03 导出处置闭环**（severity/disposition 分离、核心阻断不可豁免、导出时复验拒陈旧报告、豁免审计、面板 UI；FID03-T01..T10/B01..B06 + E2E PASS）
- P3 报告：docs/P3_REPORT.md；M13 报告：docs/M13_REPORT.md；M15 报告：docs/M15_REPORT.md；审查 #7–#10：docs/reviews/
- RC-P1-01：**PASS（Linux python-fcntl 路径，审查 #6 裁决）**——WAL 持锁写入（持锁者==写入者）+ epoch++ 入 WAL 临界区 + 恢复运行最大值判过期 + excision 纵深；LOCK-T17..T20 全过。剩余标注：flock-cli 回退 **NOT VERIFIED**（未同等故障注入，TD-019）；Windows LockFileEx 未验证（TD-010）；全部失败/审查记录保留
- M38 主体已完成：@aether/external-tools（注册表+真实探测、CLI/HTTP/文件/MCP 四通道、任务可靠性、M2→M36→M16 治理链导入、安全隔离、架构断言无 SceneStore 写路径）+ Core Host IPC/后端 10 路由/编辑器「外部工具」面板 + 真实本地工具 E2E PASS（ffmpeg/python3/Node 真实执行、故障注入零污染、截图 docs/evidence/m38/）；Blender 未装标 PARTIALLY VERIFIED；全量回归 pnpm test exit 0（external-tools 30、modeling 54、engine-core 179 等）、E2E m38/m36/m4/m16 全 PASS
- M5 已完成（IMPLEMENTED）：@aether/world-builder（Blueprint 模型/两层校验/版本存储、规则规划器、Agent 通道、单事务确定性生成、许可门控资产、M13 质量闭环、演示世界实玩）+ 编辑器「AI 世界构建」面板 + E2E 全链 PASS（138 实体、M13 零问题、重开哈希一致、整世界 Undo/Redo、商用排除、Agent 通道、Runtime 实玩、M15 预览运行）；LLM 规划 PARTIALLY VERIFIED 待凭据；TD-032 生成延迟
- 下一步：M27 报告送桥接 #27 裁决（未自批）；Phase 6 三模块齐备（M34/M35 已收官），#27 通过后送 P6 检查点。M27 边界：本地插件限定、Windows 沙箱待真机、预览 Worker/导出玩家插件节点明确拒绝待桥接、沙箱为进程级非内核隔离（M29）。M35 边界：AI 翻译待凭据 PARTIALLY VERIFIED、RTL 镜像未验、3D 视口非读屏可玩、GPU NOT VERIFIED。M34 边界：localhost/LAN 合作范围，公网匹配/NAT/TLS/竞技/FPS 回溯/每玩家背包未实现，Windows 联机待真机（TD-010 仍 NOT VERIFIED）。大逃杀 FPS 为独立项目《潮汐战场》（自有 M0–M15/P0–P5 治理，仅以本引擎代码为技术底座），其进度不在本计划台账内。Phase 5 收官状态：M26/M32/M8/M17 全过（审查 #19/#21/#22/#23），M26-ACTION-01/02 关闭

## 已完成（有证据）

- P0 APPROVED；M0 COMPLETE；Phase 1（M30/M2/M31/M33）COMPLETE，P1 有条件批准（RC-P1-01/02/03）
- M1 地形 VERIFIED：格式 v2 分块地形、生成/笔刷/河道/整平命令、LOD 网格、高度场碰撞、散布、导入导出（TER 15/15、IT-01、docs/evidence/m1/）
- M3 世界构建 VERIFIED：道路/河流/湖/桥/建筑/城镇、空间质量检测器、编辑器世界面板（WB 10/10、IT-02、e2e-world、docs/evidence/m3/）
- M6 游戏运行时 VERIFIED：玩家控制器/双视角/交互/任务/NPC/触发器/场景切换/存档、独立 Player 外壳（RT 12/12、CC 2/2、IT-03/04、docs/evidence/m6/）
- 全量回归 2026-12-04（P3 时点）：tsc 全仓绿；engine-core 161、scripting 43、runtime 39、preview 23、physics 10、terrain 15、asset-pipeline 19、renderer 12、core-host 30、backend 5；E2E 十二件（editor/m9/m14/m14-gameplay/m9-crossmodule/terrain/world/materials/assets/m15-preview/m13-diagnostics）+ IT-01/03/04 全 PASS；editor/player 构建成功
- M15 APPROVED（审查 #10）：真 Worker 隔离、M15-T01 原子切换、状态迁移、50 次热重载泄漏计数、五场景真实崩溃注入、编辑器预览面板实玩 E2E；M15-T50 已闭环（commit record 判定 generation）（docs/M15_REPORT.md、docs/evidence/m15/）
- M13 IMPLEMENTED（待裁决）：五类确定性几何检测（悬空/穿地/道路断连/桥梁连通/越界）、结构化诊断、误报反例零误报、授权批量修复单 M0 事务、模板解释契约、编辑器诊断面板 E2E（docs/M13_REPORT.md、docs/evidence/m13/）

## 未完成 / 待办

- **M8 待桥接 #22 裁决**（未自批）；M32-ACTION-01 安静环境矩阵计时仍 OPEN（主 Agent 排期，本任务未运行）；Blender 真实执行待安装验证（TD-028）；LLM 规划待所有者凭据；GPU/真机性能待用户 PC 验收；矩阵计时证据在共享 VM 高负载下为 CONTAMINATED（正确性全绿，VALID 计时见 audit-scale/IS-03）
- M14 NL 真生成、M13 LLM 解释、M4/M36 API Provider 真实端到端待所有者凭据，凭据到达后按 docs/M4_PROVIDER_ONBOARDING.md / docs/M36_PROVIDER_ONBOARDING.md 验收
- LOCK-T14 已标记 RESOLVED—TEST HARNESS SYNCHRONIZATION DEFECT（审查 #4 裁决），历史失败记录保留，见 KI-2026-12-03-D
- 技术债务：TD-004..021（M1 LOD 接缝等、调色、程序化建筑、Windows LockFileEx、审查 #3 M3/M6 后续项、flock-cli 同等故障注入、预览帧全量变换/地形全量重载 LOW 两项）
- 外部条件：Provider 凭据（M4）、PC 配对（未授权）、Blender（未装）、WebGPU/光追真机验证

## 关键决策（详见 ARCHITECTURE_DECISIONS.md）

ADR-001 pnpm monorepo + TS 引擎 + FastAPI/SQLite；ADR-002 自研 ECS 与规范场景格式；ADR-003 Command 管线；ADR-004 Three.js 仅渲染后端；ADR-005 Rapier；ADR-010 Core Host 单写者；ADR-011 导出优先级 Windows→Web→Linux→macOS→移动；ADR-012 提交原子性；ADR-013 权威所有权；ADR-014 权限耐久性/IPC 安全。DLSS 在 Web 不可用（原生槽位预留）；M31 PARTIALLY VERIFIED。

## 环境事实

Ubuntu 24.04.5 x86_64；CPU 配额约 1.5 核；内存约 6GB；持久盘 150G；无 GPU；WebGL2=SwiftShader；WebGPU 不可用。pnpm 12.25.1（VM 替换会丢，构建前 `pnpm --version`）。单 Agent 串行；所有等待带超时。
