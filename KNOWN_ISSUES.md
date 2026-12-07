# KNOWN_ISSUES.md — 已知问题与限制

## 环境限制（非缺陷，长期有效）

- KI-G3-1：G3 骨骼动画 GPU 真机渲染 NOT VERIFIED（SwiftShader 证据）；morph 权重不参与状态机混合；多皮肤根轨道取首个检出。见 TD-039 与 docs/G3_REPORT.md。

- KI-ENV-1：VM 无 GPU，WebGL2 为 SwiftShader 软件渲染；帧率与高级渲染正确性不能在本机最终验收，须用户 PC 真机。影响：M31 高级项、M26 GPU 指标。
- KI-ENV-2：WebGPU 本机不可用；WebGPU 后端只能代码级完成+接口测试，真机验收后才 VERIFIED。
- KI-ENV-3：CPU 配额约 1.5 核，构建与测试慢；对策：增量构建、缓存、选择性测试、命令全带超时。
- KI-ENV-4：Blender 未安装（M38 已按此事实交付：探测如实 unavailable、适配器 PARTIALLY VERIFIED，TD-028）；真实执行验证待安装 Blender（snap/官方 tarball 或用户 PC）后补全链验收。
- KI-ENV-5：DLSS 为专有原生技术，Web 平台不可用；FSR 类时域超分仅 WebGPU 后端评估。架构预留原生槽位，不假装。

## 待外部条件

- KI-EXT-1：AI 生成类能力（M4/M36/M5/M14 自然语言）需用户提供 Provider 凭据；到位前相关模块 PARTIALLY VERIFIED。
- KI-EXT-2：Windows 专属验证（M10/M21/UAC/Windows 构建/桌面工具）需用户 PC Host Bridge 配对授权。
- KI-EXT-3：macOS/iOS 构建需 Apple 硬件；无则保持「架构设计」状态。
- KI-EXT-4：Sketchfab 等资产源需认证账号；公开源（Poly Haven/ambientCG）先行。

## 产品风险

- KI-RISK-1：规格体量为多月级平台；以 P 检查点分段交付，Foundation Release（P2–P3）先成可用产品。
- KI-RISK-2：FBX/USD/BLEND 转换依赖外部转换器可用性；不可用时如实标 UNSUPPORTED 并给替代路径（用户 PC 转换）。
- KI-2026-12-03-A：RC-P1-01 经桥接 #2 判定 BLOCKED（L11 叙述与 flock 语义冲突、fencing 原子性未证）。整改已完成（LOCK-T13/T14、双检+回滚、WAL_EXTERNAL_CHANGE），本地全绿；裁决待桥接 #3。在此之前 M3 权威集成验收按「待锁安全闭环」标注（M3 本身功能证据完整）。
- KI-2026-12-03-A 更新（2026-12-04 审查 #6 裁决）：RC-P1-01 **PASS**（Linux python-fcntl 路径；LOCK-T19a/b/c、LOCK-T20 均 PASS），P2 **PASS WITH ACTIONS**，待所有者批准进入 Phase 3。残余标注：flock-cli 回退 NOT VERIFIED（TD-019）、Windows LockFileEx 未验证（TD-010）；liveness 边界保留：Host 临界区中途被 SIGSTOP 且 watchdog 同时被杀时接管有界等待后重生重试（恢复前不 ACK，无 ACKed-loss），见 docs/RC-P1-01_FENCING_CHAIN.md。全部失败/审查记录保留。
- KI-2026-12-03-B：地形色彩偏淡（雪线+环境光，M1 遗留，TD-008）；M3 建筑程序化盒体、道路纯色（TD-009）。视觉真实感待 M16 资产与材质调优，不阻塞功能验收。
- KI-2026-12-03-C：IT-01 测试需 AETHER_DATA_DIR 与后端数据目录一致（默认 /tmp/aether-m1-data）；环境不一致时报 ENOENT scandir，非产品缺陷。
- KI-2026-12-03-D：LOCK-T14 偶发失败**根因已判定为测试钩子同步缺陷**（固定 1200ms 睡眠 + Atomics.wait 阻塞事件循环致 flockChild exit 事件滞后，fence #2 在接管 epoch++ 前通过；A 的 ACK 线性化有效，无双写/分叉/丢失）。修复：钩子轮询 authority.epoch 接管就绪（断言不变）。修复后负载下 13 次连续干净运行（T14 单测 10/10 + lock-supplement 全套 3/3，失败率 0/13），证据 docs/evidence/p2-remediation/LOCK-T14-loop.log 与 LOCK-T14_ROOT_CAUSE.md。原 FLAKY/INVESTIGATING 标记按审查 #3 要求在本记录后解除；若再现双写/取代后旧 ACK/revision 分叉/已 ACK 丢失，立即升级关键阻塞。
  - 审查 #4（2026-12-04）裁决：**RESOLVED—TEST HARNESS SYNCHRONIZATION DEFECT**（接受根因判定，保留历史失败记录与压力回归）。后续：T14 证据补字段（接管 epoch、钩子阶段、Host PID、WAL offset、commandId，见 LOCK-T14.log）；审查 #4 整改后负载循环 5/5 干净（2 CPU 燃烧进程，docs/evidence/p2-remediation/LOCK-T14-loop2.log）。原始失败记录保留于 P2 报告与本条历史，未删除。
- KI-2026-12-03-E：M6 角色为程序化胶囊化身+状态机（idle/walk/run/jump/fall），骨骼动画播放待 GLTF 角色资产（M16 资产库/M31 样本实测）；音效为程序化提示音，真实音频资产与混音验证待 M16；NPC 导航为 2D 网格 A*（建筑 AABB 阻挡）+地形贴高，完整 3D 导航网格（多层/跳跃链接）未做。
- KI-2026-12-04-M9：Gizmo 旋转/缩放于旋转父级+非均匀缩放组合含剪切近似（位置精确、界面警告，hasShear 检测）；框选为中心投影判定；Mirror 1s 轮询未升级 WebSocket；Prefab 嵌套 define 时拍平；桥连接审计仅有路场景启用。均为定版策略或已标注限制，非缺陷待修项（详见 docs/M9_REPORT.md 已知限制）。
- KI-2026-12-04-M15：预览限制（如实标注，非缺陷）：帧全量实体变换（TD-020）、地形变更保状态全量重载（TD-021）、预览内 sceneSwitch 只上报不跨场景加载、预览音频静默（宿主未初始化 AudioEngine）、Worker 死循环靠 30s 请求超时兜底、SwiftShader 双画布帧率低（真机 GPU 未测）、StrictMode 开发双挂载多 spawn 一个 Worker 后终止。详见 docs/M15_REPORT.md 已知限制。
- KI-2026-12-04-M13：诊断限制（如实标注，非缺陷）：资产网格无 Collider 时单位盒近似包围盒；支撑者互穿不在五类检测内（建筑重叠由 M3 audit 覆盖）；道路/桥梁越界为手动修复；桥端吸附修复限 40m 内道路采样；支撑判定 AABB+3×3 足迹采样（极窄支撑可能漏报，阈值可配）；LLM 解释层 PARTIALLY VERIFIED（无凭据，模板解释为交付形态）；无地形网格场景跳过穿地/越界/桥-地形检查并明示。详见 docs/M13_REPORT.md 已知限制。
- KI-2026-12-04-M36：M36 限制（如实标注，非缺陷）：参数化生成非神经 text-to-3D（提示词仅溯源、参数驱动几何）；自动绑骨/权重绘制/面部动画/重定向不在范围；球面 UV 极点拉伸为警告级；部件穿插警告不阻断（solid 内自交阻断）；SwiftShader 帧率非 GPU 性能证据，真机验收待所有者 PC；神经 3D Provider（tripo/meshy）PARTIALLY VERIFIED 待凭据。详见 docs/M36_REPORT.md 已知限制。

## KI-2026-12-04-E M5 世界生成延迟（TD-032）— 已关闭（M26）

- 现象：演示世界生成在本 VM 无浏览器负载约 2.4s、浏览器负载下约 26s；IPC 默认 10s 超时曾致 UI 生成 500（已修：超时关 socket 上报 IPC_TIMEOUT、世界长操作 300s 预算）。
- M26 剖析与处置：asset-sourcing 占 90.3%，根因为程序化纹理噪声每像素字符串键查找；位精确优化 + dry-run 改 opt-in 后演示世界 2285ms、842 实体世界 2789ms；浏览器 26s 定因为 1.5 核 CPU 争抢。TD-032 CLOSED，详见 docs/M26_REPORT.md。用户 PC 实测归真机边界。

## KI-2026-12-04-M26 性能边界（如实标注，非缺陷）

- GPU 性能 NOT VERIFIED：本 VM 仅 SwiftShader；DrawCall/三角/纹理内存为静态估算 + 软件渲染浏览器实测。真机路径：用户 PC 编辑器「性能」面板基准（自动标 real-hardware）+ Player 真机帧率。
- 地形同拓扑补丁已落地；拓扑变更（网格增删/改尺寸）仍走保状态重载；桥面高度不随地形重算。
- 2000 实体以上规模、513² 以上地形未测；地形流式加载未实现（TD-007）。
- 预设对比的浏览器实测帧时未自动回填报告（字段已预留，E2E 已记录实测值）。

## KI-2026-12-04-F1F10 批次边界（如实标注）

- F2 时间线覆盖当前 WAL 保留窗口（checkpoint 前记录由幂等状态承接、不逐条展示）；旧帧无时间戳显示「时间未知」。
- F4 引用报告在 Core Host 层覆盖当前加载场景（函数支持多场景）；F5 近似重复仅名称/字节信号（无几何解码），仅候选不出合并动作。
- 全量 pnpm test 需 AETHER_CHROME 指向本地 Chrome（asset-pipeline 缩略图测试），无此环境变量时该 1 项 ENOENT 失败（环境项，非回归）。
- M14-T36/M14-T35 类负载抖动偶发（并行负载下执行预算 timeout），重跑通过；隔离定版归 M32（见 docs/M32_ENTRY_PREP.md）。

## KI-2026-12-04-M32 QA 边界（如实标注）

- 导航检测器为检测器侧 1m BFS 近似（engine-core 不依赖 runtime NavGrid），与运行时 2m A* 粒度不同；极端窄通道结论可能不一致，运行时行为以 TD-017 测试为准。
- UI 文本溢出为确定性宽度估算（CJK 14px/拉丁 7px，置信度 0.8），非真实渲染测量；碰撞检测用世界 AABB（旋转体近似，与 M13 同口径）。
- 移动平台机制不存在（TD-016 范围外声明）；动态刚体堆叠未专项测。
- 矩阵计时在共享 VM 高外部负载下产出 CONTAMINATED 裁决，需安静环境重跑取 VALID 计时；正确性结论不受影响。
- p2-remediation 证据日志为原地重写式；M32 失败记录为 append-only，新旧标准并存。

## KI-2026-12-05-M8：导出游戏 HUD 场景名沿用玩家外壳 scene1 标签

导出构建把主场景别名为 scenes/scene1.json（外壳硬编码启动场景），HUD 显示外壳的 scene1 标签（如「对岸」）而非导出场景名。功能无碍；外壳标签应改为读场景 name。M8 验收时记录，修复归 M17 或后续小修。

## KI-2026-12-05-WIN-FASTAPI FastAPI 未钉版遥测不兼容（Windows 部署报告，WIN-FIX-1 已修）

- 现象：`services/backend/pyproject.toml` 原 `fastapi>=0.115` 未钉版，Windows 全新安装解析到 FastAPI 0.165.x，其遥测集成与 opentelemetry-api 1.46 不兼容，全部请求 500。
- 处置：钉版已验证兼容集 fastapi==0.115.6 / starlette==0.41.3 / uvicorn==0.32.1 / pydantic==2.9.2 / opentelemetry-api==1.29.0（dev：pytest==8.3.4 / httpx==0.27.2）。VM 从零重建 `services/backend/.venv` 后 pytest 8 passed、真实 uvicorn 启动 `/api/health` 200、建项目/场景/open/命令 committed/close 全流程通过，证据 `docs/evidence/windows-fix/fastapi-health-scene-flow.txt`。
- 规则：升级任一成员须整套重验（全新 venv + pytest + 真实启动），不得单独放宽钉版。Windows 真机复验仍待所有者 PC。

## KI-2026-12-05-REDO-CHECKPOINT — redo invalidated after checkpoint round-trip (FIXED 004110a)

- Symptom: after checkpoint -> close -> reopen, undo worked but redo returned REDO_INVALIDATED on entities.* (e2e-m5-world regression catch, 2026-12-05).
- Root cause: undo-entry originalValues stored `undefined` for absent entities; JSON checkpoint serialization turned array undefined into null; redo precondition deepEqual(null, undefined) failed.
- Fix: absent-value sentinel encoding in serializeUndoEntry/decodeValueMap; legacy checkpoints decode null at entity-root paths as absent. Regression tests in executor.test.ts (checkpoint round-trip describe).

## KI-2026-12-05-EXAM-GATE — Ember Vale exam gate does not physically seal the crossing (level-design softness, detector accurate)

- Finding (M17 FID-01 spot-check, 2026-12-05): the exam game's bridge gate (x=31, bridge exit, 5.2m wide) can be walked around on the flat east bank, and the river (bed ≈2.0, waterLevel ≈2.17) is wadeable in the runtime. The scripted playthrough path is blocked by the closed gate, but a free player can detour/wade past it. Post-FID-01-fix detector verdicts agree with runtime physics in all tested configurations (docs/evidence/m17-judge-fixes/fid-spotcheck.json).
- Disposition: exam game is a judged artifact (80/100 PASS, evidence hash-frozen) — not modified in M17. Follow-up for the guide owner: reposition the gate onto the deck mid-span and deepen/steepen the channel (or add bank barriers) so the gating pattern is physically sealed, then re-run judge spot-checks. Detector-side FID-01 fix (deck obstacles respected, exact deck footprint) is covered by unit tests FID-01a-e on an isolated-crossing scene.

## KI-2026-12-05-FID03-EXPORT — graph UNREACHABLE warnings do not block save/export (decision recorded)

- FID-03 disposition (M17): compiler UNREACHABLE warnings now surface in the editor QA panel （诊断） alongside geometry/QA findings, and guide ch.06 requires zero diagnostics (incl. warnings) before graph.save. Warnings still do not block save/build/export by design: warning severity means "likely dead code", and hard-blocking on warnings would break legitimate work-in-progress graphs. NAV_UNREACHABLE (error severity) surfaces in the same panel. Making QA error findings block export is a release-policy change reserved for bridge decision; not implemented in M17.

## KI-2026-12-07-G1 RPG 边界（如实标注，非缺陷）

- GPU/真机性能 NOT VERIFIED（浏览器基线为 SwiftShader 软件渲染，avg 11.37ms/p95 61.3ms 含共享 VM 负载噪声）；Windows/Android 真机跑导出 RPG 玩家 NOT VERIFIED。
- 单队长主导战斗模型；无即时战斗/网格战术/制作系统；编辑器对话编辑为单效果（多效果经 JSON/Agent 作者，面板保结构）；RPG 状态不经 M34 联机同步（回归通过，无 RPG 联机宣称）。
- 账本上限 1000 条（pruned 计数记录），终态实例记录不设上限——长会话实例注册表单调增长（审计设计取舍，压缩为后续工作）。详见 TD-041 与 docs/G1_REPORT.md。

## KI-2026-12-07-G4 卡牌边界（如实标注，非缺陷）

- 联网竞技 NOT VERIFIED：待 G13-Core+G13-Detection+专项攻击测试；本模块交付投影隔离/确定性结算/恰一次命令等前置，「服务器验出牌合法」不等同完整反作弊（种子预测/时序旁路/串通/改客户端均未覆盖）。
- GPU/真机性能 NOT VERIFIED（浏览器基线为 SwiftShader 软件渲染 avg 3.07ms/p95 11.1ms（终跑））；Windows/Android 真机跑导出玩家 NOT VERIFIED。
- 无触发器/响应窗/连锁/嵌套（结算模型显式即时）；无复制/变形效果；仅 2 人对局（座位按 playerId 排序定回合序）。
- 公开日志与结算记录各上限 200 条（settlementsPruned 计数保留）；admin 投影仅限本地工具，未来网络传输不得序列化给客户端。
- 示例平衡：Ember Duel 后手优势（模拟 p2 18/20 胜），属示例数据平衡观察，非规则缺陷。详见 TD-042 与 docs/G4_REPORT.md。

## KI-2026-12-07-G14 MCP 边界（如实标注，非缺陷）

- Codex / Claude Code 真实模型会话 NOT VERIFIED：VM 内两者均卡账号登录（Codex HTTP 401、Claude Code Not logged in），登录属所有者凭据动作；配置层已验证（mcp list/get 往返），协议层由官方 SDK 客户端等价验证（E2E 64/64）；DSH 已真实连通验证。所有者登录后各跑一次读+授权写实连即可关闭（TD-043(1)）。
- G14 修复前 WAL 帧场景写阻塞：无 baseRevision 命令在修复前写出的帧哈希含 JSON 无法复现的 undefined 键，恢复为 CORRUPTED_RECORD 写阻塞，无自动修复（哈希输入不可逆）；修复后新帧可校验（回归测试覆盖）。此类场景需快照重建迁移逐个关闭（TD-043(2)）。
- MCP 权限边界只治理工具调用权限：同 OS 用户带 Shell 的 harness 进程可读用户文件，OS 级隔离待 M29；M27 进程隔离非 Agent 沙箱（TD-043(4)）。
- MCP 导入资产以 unverified 许可登记（隔离）：非商用导出可用，商用导出须人工经 librarySetLicense 记录真实许可（TD-043(6)）。详见 docs/G14_REPORT.md。

## KI-2026-12-07-G5 竞速边界（如实标注，非缺陷）

- 联网/竞技竞速 NOT VERIFIED：待 G13-Core+G13-Detection+专项攻击测试；竞技成熟度不得高于 G13 集成成熟度。本模块交付的核心检查点顺序强制、确定性回放与 M0 权威为 G13 前置，不等同反作弊（M34 合作联机回归通过不升级此登记）。
- GPU/真机性能与运行 NOT VERIFIED（浏览器基线为 SwiftShader 软件渲染 avg 74.92ms/p95 131.4ms）；Windows/Android 真机跑导出玩家 NOT VERIFIED。跨运行时 raceHash 逐字相等仅 Node↔浏览器 SwiftShader 实测口径，不同 CPU/引擎版本未验。
- 空气阻力为车辆模型常数（非 tuning 字段）；snapshot/restore 与不间断运行有浮点级差异（接触缓存不恢复，双恢复逐字一致）；AI 为纯追踪+刹车曲线，无防守/超车策略；赛道编辑为数值编辑（无可视化拖拽）；车辆/赛道为程序化低模美术。详见 TD-044 与 docs/G5_REPORT.md。

## KI-2026-12-07-VN 转场竞态（既有失败，非 G5 回归）

- `tests/e2e-vn-galgame.mts:220` 断言 `universal transition completed (crossfade)` 失败：G5 U4 回归时发现，已在 merge-base `1a096d3`（G5 之前）干净 worktree 复现同一失败（Playwright chrome-headless-shell 与完整 Chromium 143 均复现）；G5 范围未改 `apps/player/src/vn.ts`、VN 故事数据与该测试。疑似 vn.ts 并发 runTransition 在 dataset.transitionDone 上竞态（ch2_told 的 crossfade 覆盖 ch2_pier_told 的 universal）。证据 docs/evidence/g5/regressions.json。断言未弱化；修复归 VN 后续维护，不阻塞 G5 裁决口径（回归如实记 FAIL）。
