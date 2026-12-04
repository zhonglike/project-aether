# M26 Perf Lab 报告（Phase 5 第一模块）

日期：2026-12-04（晚，CST）
状态：**IMPLEMENTED / TESTED（自动化与软件渲染证据）；GPU 与真机性能 NOT VERIFIED**
送审：桥接 #19（主 Agent 发送；本报告为送审材料，不自批）

## 模块边界

M26 规格（docs/MODULE_MAPPING.md）：FPS/帧时/CPU/GPU/内存/draw calls/三角数/纹理内存/加载时长采集、五档质量预设、性能报告、瓶颈分析；验收：参考场景实测报告（含环境标注）、预设切换生效。

交付构成：

- 新包 `@aether/perf-lab`（packages/perf-lab）：统计（nearest-rank 分位数/容差比较）、环境指纹与证据分类、五档预设、规模场景生成、帧采集（冷/热分离）、静态渲染估算、世界生成阶段剖析、预览帧/地形补丁/地形规模测量、结构化报告（JSON+摘要+哈希）、瓶颈分析、基准编排。
- 集成变更：
  - world-builder：生成报告新增逐阶段 `timings`（parse-validate+terrain-mirror / asset-sourcing / placement / commit / finalize / planning / quality-diagnose）；scratch dry-run 改为 opt-in（见 TD-032）。
  - modeling：程序化纹理噪声采样位精确优化（见 TD-032）。
  - renderer：`applyQuality`（像素比/阴影开关与类型/阴影贴图尺寸/色调曝光/各向异性/地形 LOD 距离）、RenderStats 扩展（纹理/几何/程序数、纹理内存估算、当前预设）、场景 `settings.quality` 同步应用。
  - runtime：地形同拓扑增量补丁（高度场原地替换 + 玩家抬升防穿透）；地形变更检测改数值哈希。
  - preview：协议 v2 增量帧（精确 diff、客户端合并、补丁/热重载强制全帧）。
  - Core Host：`perfPresets/perfSetPreset/perfRun/perfReport` IPC（预设写入走 M0 `scene.setSetting`，审计留痕）；后端 4 路由；编辑器「性能」面板（预设切换含自定义、基准运行、报告查看）+ 视口统计行显示当前预设/像素比/阴影/纹理内存。

## 审查 #17 强制要求逐项落实

1. **可复现实验体系**：报告含环境指纹（CPU/核数/内存/Node/平台/渲染后端字符串 + fingerprintHash）、场景哈希、配置哈希、报告哈希（排除时间戳的规范哈希）。同配置两次独立进程运行复现通过（docs/evidence/m26/reproducibility.json；容差口径见 docs/M26_PERF_LAB.md，含两次实测失败与修订记录）。
2. **冷/热启动分开**：每场景 cold 与 warm 两轮独立统计（各自 P50/P95/P99/max/加载时长）。
3. **指标分开统计**：CPU 帧时（真实 GameRuntime 步进计时）、内存（RSS 前/后/末）、DrawCall/三角面/纹理内存（静态估算，明确标 estimate；浏览器实测值由 E2E 记录）、加载时长。**GPU：本 VM 只有 SwiftShader，报告标 `gpuStatus: NOT_VERIFIED`**，证据类别 automated-load（Core Host 无渲染器）/ software-rendering（浏览器 SwiftShader），不冒充 GPU 性能。真机路径：用户 PC 打开编辑器「性能」面板运行基准（渲染器指纹自动识别真实硬件并标 real-hardware），或 Player 真机运行。
4. **P50/P95/P99 + 最坏情况**：所有帧时序列报告 count/min/max/mean/P50/P95/P99 及派生 FPS。
5. **扩展曲线**：4 档规模场景（50/250/800/2000 实体，65/129/257/257 地形格）：帧时 P95 0.072→0.221→0.563→1.502 ms（40× 实体 → 20.9× 帧时，亚线性）；加载 34→312 ms；内存增量逐档记录。
6. **世界生成阶段剖析（TD-032）**：见下。
7. **证据类别严格区分**：automated-load / software-rendering / real-hardware 三类在报告、面板、证据文件中一致标注；SwiftShader 数据只作软件渲染基线。
8. **TD-020/021/007**：见下逐项处置。
9. **五档预设真实生效**：low/medium/high/ultra/custom；切换经 M0 持久化并立即作用于视口（像素比/阴影/阴影贴图/LOD/各向异性/曝光）。浏览器实测（演示世界 138 实体，SwiftShader）：low = 37 fps · 2.9 ms · 62 draws · 13992 tris · 纹理 1.5 MiB；ultra = 21 fps · 16.4 ms · 363 draws · 114416 tris · 纹理 72.0 MiB（阴影通道 + 4096 阴影贴图）。静态估算对比同步入报告。自定义参数入库前钳制到安全范围（E2E 验证 pixelRatio 99→3、shadowMapSize 100000→4096）。
10. **瓶颈分析**：报告含 5 条 findings（BN-WORLDGEN/BN-SCALING/BN-PREVIEW-FRAME/BN-TERRAIN-PATCH/BN-TERRAIN-SCALE），每条含方法/证据/处置；TD-032 为真实瓶颈定位+处置实例。

## TD-032 世界生成延迟：剖析与处置（关闭）

- 剖析（演示蓝图，优化前）：总 7928 ms，asset-sourcing 7161 ms（90.3%）、commit 374 ms、parse-validate+terrain-mirror 236 ms、其余 <3%。旧 scratch dry-run 单独 371 ms（整段重复执行 267 命令）。
- 根因下钻：asset-sourcing 的 ~13 次生成调用中，单次 house 生成 1371 ms（仅 116 三角）——程序化纹理 fbm 每像素拼字符串键查 Map（每房子约 330 万次查找）。
- 优化（均不弱化断言/不删功能）：
  1. 纹理噪声采样改预计算八度格点 + 内联角点抓取，**位精确**（优化前后 GLB SHA-256 一致）：house 1371→253 ms、vegetation 954→119 ms、rock 605→94 ms。
  2. scratch dry-run 改 opt-in：M0 事务在克隆视图预计算、WAL 落盘后才换状态，被拒提交本就零污染（M26-T09 中段拒绝零污染实测）；dry-run 还跳过资产引用校验（更弱）。
- 结果：演示世界 7928→2285 ms；842 实体/1675 命令世界首次生成 8664→2789 ms、库复用再生 1838 ms（docs/evidence/m26/worldgen-scale.json，两次哈希一致）。分段计时永久入生成报告与性能面板。浏览器负载下约 26 s 为 1.5 核 VM 上 SwiftShader 渲染 + /changes 同步的 CPU 争抢，非生成代码本身（无浏览器负载实测 2.3 s）。
- 预算口径：首次生成由资产变体生成+质量门主导（每变体一次）；提交约 0.47 ms/命令（WAL+足迹检查）。用户 PC 实测仍待真机（GPU/真机边界内）。

## TD-020 预览帧全量发送（关闭）

- 增量帧落地：host 精确 diff（位置/旋转/缩放/可见），稳态只发变化实体；init/restart/scenePatch/hotReload 强制全帧；客户端合并后向消费者交付完整帧（消费者契约不变）。
- 实测（813 实体）：全帧 158571 B → 增量均值 1823 B（P95 1844 B），相对旧全帧节省 98.9%；帧构建 1.64 ms/帧。关闭条件（≥500 实体验证）满足：M26-T10、M26-T16、E2E。

## TD-021 地形变更全量重载（关闭，含边界）

- 同拓扑（宽/深/cellSize/原点不变）地形变更走增量补丁：高度场碰撞原地替换、玩家抬升防胶囊穿透（实测发现 2 m 抬升会埋没胶囊导致穿隧，已修复并有测试）、NPC 按 sampleHeight 自动重新接地、运行时状态保留。
- 实测（129² 网格）：补丁 33 ms vs 旧保状态重载 73 ms（×2.2；网格越大差距越大，旧路径含存档+全量加载）；玩家 Y 7.58→9.46（期望 9.58，容差内）；状态保留 true。
- 边界（诚实标注）：拓扑变更（网格增删/改尺寸）仍走保状态全量重载；桥面高度沿用存储值不随地形重算。

## TD-007 大世界地形常驻内存（保留 OPEN，基线已测）

- 基线（65²→513²）：网格字节 84.5 KB→5.26 MB；块构建 20→222 ms；高度场构建 1→51 ms；运行时加载 56→565 ms；帧 P95 均 <0.1 ms（模拟步进与地形规模弱相关）。
- 处置：全图常驻仍为当前设计（无流式）；513² 实测可用，流式加载排期保留，基线数据供其定容。TD-007 保留 OPEN 并更新实测边界。

## 证据

- 单元/集成：perf-lab 18/18（M26-T01..T15 + T02 容差口径；含失败注入：采集超时有界、生成中段拒绝零污染）；preview 24/24（新增 M26-T16 增量帧）；runtime 39/39；world-builder 20/20；modeling 54/54；renderer 12/12；core-host 30/30。
- 全量回归：`pnpm test` exit 0（全包）；`pnpm typecheck` exit 0；后端 pytest 5 passed。注：asset-pipeline 缩略图测试需 Chrome（AETHER_CHROME/PATH），无 Chrome 时该单测环境性失败（与 M26 无关，记录保留）。
- E2E：`tests/e2e-m26-perf.mts` PASS（预设 API 持久化/自定义钳制、API 基准报告全断言、浏览器 low↔ultra 实测切换、面板基准报告；截图 docs/evidence/m26/m26-01..03，SwiftShader 标注）。回归 E2E：见 TEST_RESULTS.md 本日条目。
- 证据基准：`tests/m26-benchmark.mts` 两次独立进程运行复现通过；报告 docs/evidence/m26/perf-report.json + perf-summary.md；世界生成规模 docs/evidence/m26/worldgen-scale.json。

## 未验证边界

- **GPU 性能 NOT VERIFIED**：无真机 GPU 测量；DrawCall/三角面/纹理内存为静态估算 + SwiftShader 浏览器实测（软件渲染基线）。真机验收路径：用户 PC 编辑器「性能」面板基准 + Player 真机帧率。
- 浏览器实测帧时为 SwiftShader 数字，不代表真实硬件帧率排序的绝对值（预设间相对开销方向可信：阴影通道与像素比是真实工作量）。
- 2000 实体以上规模、513² 以上地形未测；流式加载未实现（TD-007）。
- 世界生成用户 PC 实测未做（VM 数字已给预算口径）。

## 遗留问题

- 地形补丁 33 ms 中结构克隆占大头（129² 网格双份克隆）；更大网格可做增量克隆优化（非阻塞）。
- 预览帧构建 1.64 ms/帧（813 实体全量 diff）；可做脏标记增量化（非阻塞）。
- 预设对比的浏览器实测帧时未自动回填报告 PresetComparison.measuredFrameMs（字段已预留；E2E 已记录实测值，面板运行暂未采集——后续 M32 QA Lab 可承接）。
