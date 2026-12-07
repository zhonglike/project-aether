# HANDOFF.md — 交接文件

更新：2026-12-05（Phase 6：M34/M35 均 PASS WITH ACTIONS 收官（#24/#25、#26）；M27 插件 SDK IMPLEMENTED+TESTED 待桥接 #27 裁决（docs/M27_REPORT.md，分支 m27-plugin-sdk 未推送））

更新：2026-12-07（G5 竞速 IMPLEMENTED+TESTED，分支 g5-racing 基线 9d22b25，提交 e7c2d1e/31590d0/b219307/f2d3706/1fa87cc/1bbbd1c/a9dd850/bee1199/381dc12/db47870/b9670b5/571182b+U6，报告 docs/G5_REPORT.md，待桥接 #41；TD-044 残留；未推送、未发桥接。证据：engine-core racing 61/61、physics vehicle 9/9、racing 16/16、runtime session 11/11、e2e-g5-racing ALL PASS（RACE-01…16，287 断言）、e2e-g5-browser PASS 50 项（跨运行时 raceHash 逐字相等、编辑器 revision 5→6→7）、G1/G2/G3/G4/M34 回归 PASS、VN 转场竞态既有失败 merge-base 复现（非 G5 回归）、能力清单 racing 段+验证区 6 条（94 命令/32 组件，--check 干净）+指南第 22 章+verify OK（24 文件）。成熟度：单机运行时/AI/编辑器/HUD VERIFIED、联网竞技 NOT VERIFIED 待 G13、GPU 真机 NOT VERIFIED。下一步：#41 裁决→合并推送→G8 塔防基础。）

更新：2026-12-07（G14 Agent Integration（MCP）IMPLEMENTED+TESTED，分支 g14-agent-integration 基线 df80871，报告 docs/G14_REPORT.md，待桥接 #39；TD-043 残留；未推送、未发桥接。证据：mcp-server 23/23、G14 E2E 64/64（协议/权限/幂等并发/工具/故障注入/Ember Duel MCP 测试/考试缺陷回归 D16–D19）、engine-core 316/316、后端 28/28、G1–G4/M34/VN 回归 PASS、能力清单 agentIntegration+指南第 21 章+verify OK。Harness：DSH 真实连通 VERIFIED；Codex/Claude Code 配置层验证、模型会话登录墙 NOT VERIFIED。DSH 独立考试 91/100 PASS（裁判 docs/evidence/g14/exam/judge-report.md）。成熟度 PARTIALLY VERIFIED（#38 门仅三 Harness 实连未满）。下一步：#39 裁决→合并推送→G5 竞速；所有者登录 Codex/Claude Code 后补实连证据升 VERIFIED。）

更新：2026-12-07（G4 卡牌/桌游 IMPLEMENTED+TESTED，分支 g4-card-board 基线 37a5972，提交 302b108/6a946f3/2c53002+U6，报告 docs/G4_REPORT.md，待桥接 #37；TD-042 残留；未推送、未发桥接。证据：engine-core 315/315、cards 6/6、runtime 79/79、e2e-g4-cards ALL PASS（CARD-01…16）、e2e-g4-browser PASS、VN/G3/G2/G1/M34 回归 PASS、能力清单 87 命令/31 组件+指南验证 OK。成熟度：单机 VERIFIED、联网竞技 NOT VERIFIED 待 G13。下一步：#37 裁决→合并推送→G5 竞速。）

更新：2026-12-07（G2 2D 管线 IMPLEMENTED+TESTED，分支 g2-2d-pipeline，报告 docs/G2_REPORT.md，待桥接 #33；TD-040 残留；未推送）

更新：2026-12-07（G1 RPG IMPLEMENTED+TESTED，分支 g1-rpg 基线 e4671a6，提交 8eacade/843090d/ee69953/a71beca/1c4ef46+U6，报告 docs/G1_REPORT.md，待桥接 #35；TD-041 残留；未推送、未发桥接。证据：engine-core 293/293、rpg 11/11、runtime 73/73、two-d 28/28、e2e-g1-rpg ALL PASS、e2e-g1-browser PASS、VN/G3/M34 回归 PASS、能力清单 80 命令/30 组件+指南验证 OK。下一步：#35 裁决→合并推送→G4 卡牌。）

更新：2026-12-07（G3 骨骼动画 IMPLEMENTED+TESTED，分支 g3-skeletal-animation，报告 docs/G3_REPORT.md，待桥接 #32；TD-039 残留；未推送）

## A. 项目身份

- 项目：Project Aether 2.0（AI 原生 3D 游戏开发平台，localhost 网页运行，AI 能做出完整游戏并打包导出）
- 仓库：~/workspace/project-aether（git，pnpm monorepo）
- 当前阶段：Phase 6 进行中（P5 PASS WITH ACTIONS 审查 #23；M34 IMPLEMENTED+TESTED 待桥接 #24；神经 3D/API Provider PARTIALLY VERIFIED 待所有者凭据；GPU/真机性能 NOT VERIFIED 待用户 PC）
- P 检查点状态：P0–P4 已批准（P4 审查 #17 PASS WITH ACTIONS；flock-cli NOT VERIFIED TD-019；Windows 未验证 TD-010）；M26 裁决前不启动 M32
- 治理：PART 13 自主持续开发 + Chrome ChatGPT 审查桥（对话「AI游戏引擎功能规划 (4)」ChatGPT review bridge (private conversation, link withheld)）；所有者 2026-12-04 授权 P 检查点批准与技术 go/no-go 由 GPT 裁决代行（例外：凭据/花钱/PC 配对/公开发布/删数据归所有者）；永不自批

## B. 已验证进度

- M0 COMPLETE（CP-T01…T78）；Phase 1（M30/M2/M31/M33）COMPLETE，M31 PARTIALLY VERIFIED
- M1 地形 VERIFIED（TER 15/15、TER-P 2/2、e2e-terrain、IT-01、docs/evidence/m1/）；桥接 #2 PASS WITH ACTIONS（债务 TD-004..007）
- M3 世界构建 VERIFIED（WB-T01..T10、WB-P01、IT-02=WB-T09、e2e-world、docs/evidence/m3/）
- RC-P1-01：审查 #6 裁决 **PASS**（Linux python-fcntl 路径）——WAL 持锁写入（持锁者==写入者）+ epoch++ 入 WAL 临界区 + 恢复运行最大值判过期 + LOCK-T19a/b/c（辅助进程三段死亡）+ LOCK-T20（epoch 排序观测）+ WL-T04..T07/EP-T11/T12；全量回归 FAIL=0（engine-core 103/103、core-host 30/30、IT-02 明示重跑；docs/RC-P1-01_FENCING_CHAIN.md、docs/reviews/P2_REVIEW_BRIDGE_006.md）。残余标注：flock-cli NOT VERIFIED（TD-019）、Windows LockFileEx 未验证（TD-010）
- 全量回归 2026-12-03 22:15：engine-core 84、terrain 15、asset-pipeline 19、physics 8、runtime 11、renderer 12、core-host 22、backend 5；e2e-editor/assets/materials/terrain/world + IT-01 全 PASS

## C. 当前工作

1. M27 待裁决：docs/M27_REPORT.md 待主 Agent 送桥接 #27（分支 m27-plugin-sdk：6150d90/a7a9b1d/dd90b92/0b0a0a3/2ea6aba/0ebe969 + 文档提交；未推送、未送桥）。M27 要点：@aether/plugin-sdk（清单校验+恶意语料、semver、11 权限目录、类型化 API+线协议、兼容检查）+ @aether/plugin-host（事务存储+哈希链审计、依赖解析、子进程沙箱 Node --permission+模块白名单、能力门、PluginManager 生命周期+撤销线性化同步 M0）；M14 外部节点（编译 extraNodeDefs、执行器 handler、GameRuntime 扩展）；Core Host IPC plugins*（管理 scene.admin/调用读 scene.edit）+ 后端 /plugins 路由；编辑器插件面板+脚本面板插件节点集成；示例 scatter-tool(+v2)/math-plus。验证：sdk 7/7、plugin-host 28/28（安全矩阵 T20..T32、节点 T40..T44、架构 T50..T54）、scripting 52/52、backend 17/17、E2E 32 项 PASS（docs/evidence/m27/）。边界：本地限定、无市场/托管/自动更新；原生插件不支持；Windows 沙箱 NOT VERIFIED；导出玩家/预览 Worker 插件节点明确拒绝。M35 已收官（#26）。M35 要点：@aether/localization 核心（回退链 zh-CN→zh→en→key、缺键 ⟦key⟧ 标记+诊断、占位/复数/Intl 格式化、JSON·CSV 往返校验、审核队列新版本应用、损坏资源回退不阻塞启动）；编辑器 1145 键 zh/en 对等实时切换；玩家 zh/en/de+字幕+按键重映射+设置持久化；M14 textKey 编译警告、M5 世界键、导出含 locale；无障碍：缩放/键盘/焦点 3px/WCAG AA 40/40 实测修复/图标+文本状态全量审计。AI 翻译 PARTIALLY VERIFIED（无凭据如实 unavailable）；RTL 镜像未验。回归在干净 worktree（共享树有潮汐战场未提交改动，未触碰）：808 passed/3 skipped、tsc 0、pytest 17、指南校验 OK、E2E m35/m32/m34/it03-04 PASS。M34 已 PASS WITH ACTIONS 收官。M34 要点：@aether/multiplayer 权威联机（Core Host 内嵌服务器、意图→M0、会话令牌哈希存储+轮换、seq/幂等/防重放、角色即时吊销、快照+增量、崩溃恢复恰好一次）；多进程 E2E/压力 8+16/浏览器 E2E 全 PASS；边界 localhost/LAN（NAT/TLS 不在范围）。FID-03：导出处置 severity/disposition 分离、核心阻断不可豁免、导出时复验、豁免审计——已闭环。Phase 5 收官：M26/M32/M8/M17 全过（#19/#21/#22/#23），ACTION-01/02 关闭。
2. M26 要点：@aether/perf-lab（可复现基准：环境指纹/场景与配置哈希/冷热分离/2400 帧窗/独立进程复现；五档预设经 M0 持久化并真实作用于渲染器；瓶颈分析 5 条 findings）。TD-032 关闭（剖析定因纹理噪声字符串键查找，位精确优化 5–8×，演示世界 7928→2285ms，842 实体 2789ms）；TD-020 关闭（增量帧节省 98.9%）；TD-021 关闭（同拓扑地形补丁，拓扑变更仍重载）；TD-007 保留 OPEN（513² 基线已测）。GPU NOT VERIFIED（SwiftShader 基线，真机路径=用户 PC 性能面板）。证据 docs/evidence/m26/。
3. M5 要点：@aether/world-builder——Blueprint 是数据（规划模块无写路径架构断言）；生成=预演零污染+单 M0 事务（整世界 Undo、哈希派生 ID 幂等）；地形镜像+足迹接地使生成世界 M13 基线零问题；资产全经 M16+M36 门（商用排除报告）；玩法经 M14 图；演示世界实玩全链+重开哈希一致+M15 预览运行（E2E PASS，证据 docs/evidence/m5/）。LLM 规划 PARTIALLY VERIFIED 待凭据；生成延迟 TD-032。IPC 超时失步已修（关 socket+长预算）。限制见 docs/M5_REPORT.md。
4. M38 要点：@aether/external-tools（注册表+真实探测、CLI/HTTP/文件/MCP 四通道、任务幂等/重试/恢复、M2→M36→M16 治理链导入、工具产物默认隔离、建议命令永不执行、架构断言无 SceneStore 写路径）+ 前置段质量门行动项（UV 意图/豁免/警告可见/哈希含规则，TD-026/027 关闭、TD-025 部分关闭）+ 编辑器「外部工具」面板 + 真实本地工具 E2E PASS（截图 docs/evidence/m38/）。Blender 未装 PARTIALLY VERIFIED（TD-028）；远程工具/第三方 MCP 待端点（TD-030）。限制见 docs/M38_REPORT.md。

## D. 恢复协议

新会话先读：AGENTS.md → PROJECT_STATE.md → TASK_LEDGER.md → NEXT_ACTIONS.md → DEVELOPMENT_LOG.md 最新条目 → KNOWN_ISSUES.md → TEST_RESULTS.md 最新证据；查 git status 与代码对齐后再动手。

## E. 环境与命令

- Node v24.22.1；pnpm 12.25.1（VM 替换会丢，构建前 `pnpm --version`，丢了 `npm i -g pnpm`）；Python 3.12.3；无 GPU，WebGL2=SwiftShader
- 后端：`AETHER_DEV=1 AETHER_DATA_DIR=<dir> services/backend/.venv/bin/uvicorn app.main:app --app-dir services/backend --host 127.0.0.1 --port 8000`
- 编辑器：`cd apps/editor && npx vite --port 5173`，深链 `?project=<id>&scene=<id>&cam=x,y,z&target=x,y,z`
- 截图：`~/workspace/voxel-jam-2026/chrome-linux64/chrome --headless --no-sandbox --enable-unsafe-swiftshader --use-angle=swiftshader --window-size=1600,1000 --virtual-time-budget=30000 --screenshot=<out> <url>`
- 测试：`pnpm --filter @aether/<pkg> test`；backend `cd services/backend && .venv/bin/python -m pytest tests/ -q`；E2E `npx tsx tests/e2e-*.mts`（IT-01 需 AETHER_DATA_DIR 与后端一致）
- Core Host 退出码：3=LOCK_HELD，4=WAL_EXTERNAL_CHANGE/AUTHORITY_LOCK_LOST 清洁重启

## F. 铁律（摘要，详见 AGENTS.md）

所有等待带超时；不许沉默；不许假完成（IMPLEMENTED≠VERIFIED）；不许伪造；做不到直说并给真实原因；保护用户数据；安全边界不可绕过；不改产品愿景。失败测试不得靠弱化断言转绿。

## M9 交接（2026-12-04）

- M9 Customization Editor：审查 #8 PASS WITH ACTIONS（2026-12-04），行动项 M9-T36 已闭环（commit dfac301）。
- M14 Visual Scripting 八单元完成（commits 080530b/91ec6d3/77960dd）：scripting 包（Graph/Compiler/Executor/Adapter/诊断）、运行时集成（TD-015 闭环）、节点编辑器 UI、真实玩法 E2E；报告 docs/M14_REPORT.md（桥接审查待发稿），证据 docs/evidence/m14/；NL 子路径 PARTIALLY VERIFIED（待所有者凭据）。待 GPT 桥接审查裁决（PASS 进 M15，BLOCKED 整改；不自批；M15 未启动）。
- 证据：docs/evidence/m9/（差距表、6 张真实截图、regression-2026-12-04.log）；测试 M9-T01..T35、RT-T17/T18、unit-transform-math、e2e-editor-m9、e2e-m9-crossmodule。
- 语义定版（后续模块须遵守）：世界几何实体几何在组件坐标（Gizmo 平移几何）；删父=子节点提升；Prefab 覆写冲突策略（覆写胜出/被删组件覆写保留/版本冲突拒绝）；运行时参数仅开发者模式可写；导入守卫（版本/原型污染/深度/冒号 ID）；桥连接审计 BRIDGE_DISCONNECTED（有路场景启用）。
- M14 前置：NL 生成需 LLM 凭据（所有者例外事项）；核心先行、NL 路径标 PARTIALLY VERIFIED；LLM 生成 Graph 按不可信输入全量校验（桥接 #7）。
- 环境：后端/编辑器 dev 进程为临时启动（超时自停）；IT-01 需 AETHER_DATA_DIR 与后端一致（KI-2026-12-03-C）。

## M15 交接（2026-12-04）

- 审查 #9 裁决：M9-T36 PASS 关闭；M14 PASS WITH ACTIONS 批准；M15 批准开工（五方面+M15-T01）；M13 等待 M15；P3 未到达。存档 docs/reviews/M14_REVIEW_BRIDGE_009.md。
- M15 架构定版 docs/M15_ARCHITECTURE.md：真实 Worker 隔离（@aether/preview host-core + browser/node 传输）、热重载原子切换（Prepare→Quiesce→Swap 线性化点→Dispose fence）、场景增量 patch、崩溃真实终止+检查点恢复、资源计数。
- 段 0 先行：M14-T42（持久事件/持久意图键永不淘汰+随存档）、ACTION-03（三路持久化语义+setPersistentField+UI 标注）、外部副作用禁入 flow.atomic（编译定位+运行时守卫）。持久化语义定版 docs/SCRIPT_PERSISTENCE.md。
- 治理：GPT 代行批准（所有者授权）；凭据/花钱/PC 配对/发布/删数据归所有者；M15 完成由主 Agent 送桥接审查，不自批。

## F1–F10 批次交接（2026-12-04）

- 11 项全部完成并独立提交（b228a03 ACTION-01、dba6ba8 F10、94a4f37 F4、43916dd F5、46d4dfe F6、3b90267 F7、450e21f F8、dd66dd0 F1、ce3dbd5 F2、b121bf2 F3、d089ff8 F9）；报告 docs/FEATURES_F1_F10_REPORT.md，证据 docs/evidence/features/。
- 待主 Agent：送桥接 #20（批次汇总 + M32 正式实施确认）；新提交按快照规则推送 GitHub。M32 入口准备 docs/M32_ENTRY_PREP.md（仅准备，未实施）。
- 未验证边界不变：GPU 性能 NOT VERIFIED；API Provider/LLM 路径 PARTIALLY VERIFIED 待凭据；TD-010/019 未验证。

## M32 交接（2026-12-04）

- M32 完成 IMPLEMENTED（提交 67479f1..58d716d 及收尾提交）；报告 docs/M32_REPORT.md，证据 docs/evidence/m32/。
- 待主 Agent：送桥接 #21；#21 PASS 后启动 M8（含 M8-FX，TD-010 导出门优先）；aebfeea 之后本地提交按快照规则推送 GitHub（远端头 a449275）。
- TD-011/012/014/016/017 已关闭；TD-007/010/019 状态不变；GPU NOT VERIFIED 不变。

## 部署包交接（2026-12-05）

- Ubuntu 部署包（deploy/ubuntu/）+ 启动更新检查（CLI/后端接口/编辑器提示条）完成并验证：cli 16/16、pytest 8/8、E2E PASS、真实网络检查实测、install --dry-run、systemd-analyze 解析通过。证据 docs/evidence/deploy/。
- 待主 Agent：快照推送（792999a 起的部署提交）；桥接 #21 与 M8 顺序不变（部署不占 M8 范围）。
- 未验证：目标服务器真实 systemd boot 与 nginx 运行（VM 无 systemd 运行态、未装 nginx），待所有者部署后回报。

## Windows 部署包交接（2026-12-05）

- deploy/windows/ 完成（提交 4d63c9e）：install/start/stop/status/install-service/uninstall-service/update + serve.mjs + aether-common.ps1；文档 docs/DEPLOY_WINDOWS.md；证据 docs/evidence/deploy-windows/。
- 已验证（Linux 侧）：serve.mjs 全链、update-check 同款调用、PowerShell 静态检查全过。未验证：pwsh 解析、真实 Windows 安装/启动/服务、场景 IPC、文件锁并发——全部待所有者 PC 清单。
- 待主 Agent：快照推送 4d63c9e 起的提交；所有者回报 PC 清单后更新 Windows 支持等级表述（README/DEPLOY_WINDOWS 状态段）。

## M8 交接（2026-12-05）

- M8 构建与导出 IMPLEMENTED：提交 0d8f2a6（核心 13/13）、5f5e787（IPC/后端/面板）、8872e9c（E2E 全绿+winlock 入仓）、本批（报告+状态同步）。报告 docs/M8_REPORT.md，证据 docs/evidence/m8/。
- 待主 Agent：快照推送上述提交；送桥接 #22 裁决（P 检查点，含五道门结果、TD-010 NOT VERIFIED 边界、M32-ACTION-01 仍 OPEN）；PASS 后启动 M17。
- 未验证：TD-010 真机（tools/winlock/ 待所有者 PC）、Windows 便携版真机、造化宿主兼容、GPU 性能。

## M17 交接（2026-12-05，桥接就绪）

- M17 IMPLEMENTED：提交 6723efc（ACTION-02 硬化）、501c7dc + 06e7a98（FID-01..04 修复）、a856bdb（Web 证据）、477748a（Linux 证据）、35268f8（平台矩阵+README）、本批（报告+状态同步）。报告 docs/M17_REPORT.md。
- 平台状态：Linux SUPPORTED（GPU NOT VERIFIED）、Web EXPERIMENTAL、Windows EXPERIMENTAL（所有者 PC §10 清单待验）、macOS/Android/iOS UNSUPPORTED。M26-ACTION-02 证据提交待桥接关闭。
- 待主 Agent：推送上述提交；送桥接 #23（P5 裁决：M17 验收 + ACTION-02 关闭 + FID-03 导出阻断策略 + QA 错误阻断导出的发布策略问题）。未宣称 Phase 5 完成。
- 未验证：Windows 真机全项、真实 GPU、Firefox/Safari、造化宿主兼容。考试游戏关卡软性 KI-2026-12-05-EXAM-GATE 待指南维护者处理。

## VN 2.2.0 交接（2026-12-07）

- 分支 vn-galgame（worktree ~/workspace/aether-vn），基线 master ebd0e58；主工作区 Tidefront WIP 未触碰。
- 交付：视觉小说全链（核心/播放器/编辑器/多平台导出/示例《潮汐信》）；报告 docs/VN_REPORT.md + docs/VN_KIRIKIRI_PARITY.md；发布说明草稿 docs/RELEASE_NOTES_2.2.0.md（未发布）。
- 待办：桥接审查 → 合并/推送/发布 v2.2.0；所有者 PC 验 Windows 便携包；有 SDK 机器构建 Android APK（TD-036）；M18 在 VN 落地后启动。
- 环境备注：worktree 无后端 .venv（已软链主工作区 venv，gitignored）；/tmp tmpfs 512MB 易满，测试用 workspace TMPDIR；pnpm 12.25.1 已重装（VM 重启会丢）。

## M18 版本管理交接（2026-12-07）

- 分支 m18-versioning（worktree ~/workspace/aether-m18），基线 6fce1f6（2.2.0 已发布主线）；主工作区 Tidefront WIP 未触碰。
- 交付：@aether/versioning + scene.restoreVersion + 后端 schema 迁移/版本端点 + CLI + 编辑器版本面板；报告 docs/M18_REPORT.md；E2E tests/e2e-m18-versioning.mts、tests/e2e-m18-editor.mts。
- 待办：桥接 #30 裁决（#29 已用于 2.3.0 范围裁决） → 合并/推送 → M28。未推送、未发桥接、未发布（按任务约束）。
- 环境备注：aether-m18 后端 .venv 已建（gitignored）；重型测试用 TMPDIR=~/workspace/aether-m18/.tmp 与 CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome。

## M28 灾备交接（2026-12-07）

- worktree ~/workspace/aether-m28（分支 main，基线 2c1c0a6）；主工作区 Tidefront WIP 未触碰。
- 交付：BackupStore + 恢复/演练/保留全链 + 后端端点 + CLI + 编辑器 Backups 页签 + engine-core 权限 checkpoint 持久化修复；报告 docs/M28_REPORT.md；E2E tests/e2e-m28-backup.mts、tests/e2e-m28-editor.mts；证据 docs/evidence/m28/。
- 待办：桥接 #31 裁决 → 合并/推送 → 2.3.0（G3 起）。未推送、未发桥接、未发布（按任务约束）。
- 环境备注：aether-m28 后端 .venv 已建（gitignored，锁定版本）；pnpm 服务重启后丢失已重装 12.26.0；重型测试用 TMPDIR=~/workspace/aether-m28/.tmp 与 CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome。
