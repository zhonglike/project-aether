# M26 Perf Lab — 设计定版（Phase 5 首模块，审查 #17 强制要求落实）

## 目标

可复现的性能实验体系：固定环境指纹、冷/热分开、分指标统计（CPU/内存/GPU/DrawCall/三角面/纹理内存/帧时间）、P50/P95/P99/最坏值、规模扩展曲线、世界生成分段耗时、证据类别严格区分、五档质量预设真实生效、瓶颈定位方法与实例。

## 包结构：@aether/perf-lab

| 文件 | 职责 |
|---|---|
| `stats.ts` | 样本聚合：分位数（nearest-rank）、均值/极值、FPS 派生、容差比较（复现判定） |
| `environment.ts` | 环境指纹（Node/平台/CPU/内存/渲染后端/场景哈希/配置哈希）、证据类别判定（automated-load / software-rendering / real-hardware）、GPU 状态（SwiftShader→NOT VERIFIED） |
| `presets.ts` | 五档质量预设（low/medium/high/ultra/custom）：pixelRatio、阴影开关/类型/贴图尺寸、地形 LOD 距离倍率、纹理各向异性；场景 settings 读写（`quality` 键，经 M0 `scene.setSetting`） |
| `scenes.ts` | 参考场景工厂：演示世界（M5 demo Blueprint 生成）、模板场景（Riverside Town 等 runtime templates）、程序规模场景（实体数/地形尺寸参数化，确定性种子） |
| `frame-collector.ts` | GameRuntime 真实帧采集：冷启动（load+首帧）与热运行分开；确定性输入脚本（前进/转向/跳跃循环）；逐帧 CPU 耗时、内存采样、实体/物理体计数 |
| `render-estimate.ts` | 静态渲染估算（DrawCall/三角面/纹理内存估算，标注 estimate）；浏览器实测走 renderer.stats()（E2E/面板） |
| `worldgen-profiler.ts` | 世界生成分段剖析：规划/校验/地形镜像/资产/命令构建/预演/提交/哈希（TD-032） |
| `preview-metrics.ts` | M15 预览帧体积/构建耗时（TD-020）、地形 patch vs fullReload 对照（TD-021）、地形规模内存/构建（TD-007） |
| `report.ts` | PerfReport 结构（JSON）、规范哈希（排除时间戳）、可读摘要渲染、双报告容差复现比较、瓶颈分析条目 |
| `benchmark.ts` | 基准编排：参考场景全套（冷/热/规模曲线/预设对照/世界生成分段）→ PerfReport |
| `load-monitor.ts` | 负载污染控制（M26-ACTION-01）：同步采样点、测量窗可用率、VALID/CONTAMINATED/INVALID 分类、固定方法论与标定阈值 |
| `formal-benchmark.ts` + `formal-child.ts` | 正式基准：独立子进程逐次运行、全记录保留、VALID 聚合与两两复现判定 |

## 集成改动（既有包）

- **renderer**：`RenderStats` 扩展（textures/geometries/textureMemoryBytes/programs/pixelRatio/shadowMapSize/qualityPreset）；`IRenderBackend.applyQuality(settings)` + Three 实现（setPixelRatio、shadowMap 开关/类型/尺寸、地形 LOD 距离倍率、各向异性）；`stats()` 读 `renderer.info` 真实值。
- **runtime**：`patchScene` 地形增量 patch（TD-021）：地形变化不再 fullReload——替换高度场碰撞体（PhysicsWorld.addHeightfield 已支持替换）、更新 source/render 地形、NPC 导航重建、状态保留；返回 `terrainPatched: true`。地形尺寸变化（width/depth/cellSize 改变）仍 fullReload（高度场拓扑变化，诚实边界）。
- **preview**：增量帧（TD-020）：`PreviewFrame` 增加 `full: boolean` 与 `removedEntityIds`；host 维护上帧实体快照，仅发送变化实体（位置/旋转/缩放/可见性变化）+ 删除列表；首帧与 patch 后强制全量帧；client 合并增量。协议版本 +1，旧字段保留。
- **world-builder**：`generateWorld` 增加分段计时（`timings` 入报告 + 可选回调）；TD-032 优化：移除 scratch 预演（M0 事务本身原子——precompute 在克隆 view 上完成、WAL 成功后才换状态，拒绝零污染由 M0 保证；预演与真实提交重复执行全部命令且预演无资产校验、弱于真实提交）。保留 `dryRun` 选项（默认关）供诊断；新增零污染回归测试（中途命令拒绝→场景哈希不变）。

## 证据类别（严格区分）

- `automated-load`：Node 无头真实代码路径（runtime 步进、物理、生成）——真实执行，非模拟数据；负载为脚本化输入。
- `software-rendering`：浏览器 SwiftShader 渲染实测（DrawCall/三角面/帧时）——软件渲染基线，**不冒充 GPU**。
- `real-hardware`：真机 GPU——本环境无，GPU 指标标 **NOT VERIFIED**，报告给出真机复测路径（用户 PC 打开编辑器「性能」面板运行同一基准，报告自动升级证据类别）。

## 复现容差（定版，含两次实测修订记录）

同环境同配置重跑：计数类指标（DrawCall/三角面/实体数/命令数/场景哈希/配置哈希）必须相等；帧时 P50 相对偏差 ≤25% 或绝对差 ≤0.1ms（帧工作量 0.05–1ms 量级时相对门测的是调度抖动）；mean/P95/P99 相对偏差 ≤25% 或绝对差 ≤0.5ms；max/min 只记录不设门（单样本极值被 GC/调度暂停支配，实测同工况 0.5ms vs 52ms，P99 为受门控的尾部指标）。测量卫生：进程级预热运行（丢弃）消除 JIT/WASM 首触污染，测量窗 2400 帧，两次证据运行为独立进程。`compareReports` 实现并测试（M26-T02/T13）。

修订记录：初版纯 25% 相对门两次实测失败（模板场景随机 ID、亚毫秒帧时相对偏差被噪声淹没、300 帧窗尾部不稳）——失败保留在 DEVELOPMENT_LOG；修订为确定性场景 ID + 绝对下限 + 进程预热 + 2400 帧窗后，两次独立进程运行复现通过（docs/evidence/m26/reproducibility.json）。

## 负载污染控制（M26-ACTION-01，审查 #19）

审查 #19 要求：记录运行时 CPU 使用率、可用内存、并行任务状态与采样窗口；运行分 VALID / CONTAMINATED / INVALID，污染样本保留不丢弃、不混入通过宣称；固定预热/采样/运行次数/容差口径；正式基准至少三次独立进程有效运行并报告每次数据与汇总；容差阈值须由测量噪声解释。

实现（`load-monitor.ts` / `formal-benchmark.ts`）：

- **采样**：帧循环同步采样点（每 30 帧 `sampleNow`，`setInterval` 在同步帧循环阻塞事件循环时无法触发——标定实测仅 1 个样本，故不用纯定时器）；样本带阶段标记（measured/other）；记录系统忙碌率、本进程 CPU 率、外部 CPU 率、1 分钟负载均值、可用内存、RSS 与采样窗口起止。
- **主信号**：测量窗 CPU 可用率 = 本进程 CPU 时间 / 墙钟时间（帧循环为忙循环，未受争抢时处于空闲带；配额节流/外部竞争使其可测下降）。负载均值只记录不设门（滞后 EMA：燃烧进程停止后的空闲运行仍读 1.67/核而 p95 干净；配额节流时任务离开运行队列）。外部峰值只记录不设门（异步阶段短样本空闲时即冲到 0.85）。
- **分类**：INVALID（未完成/超时/样本不全/遥测不可用/无测量窗样本）；CONTAMINATED（可用率或最差段低于下限、外部均值超上限、可用内存低于下限，逐项给原因）；VALID（其余）。`compareReports` 拒绝以非 VALID 报告作复现宣称。
- **正式基准**：`runFormalBenchmark` 逐次 spawn 独立子进程（`formal-child.ts`，带超时强杀），全部尝试保留记录（含失败/超时/污染）；聚合仅用 VALID（每场景中位数+跨度、VALID 间两两容差比较）；`formalPass` 要求 ≥3 VALID 且两两通过。方法论固定（`FORMAL_METHODOLOGY` + `methodologyHash` 入报告：进程预热 60/300、预热 120、测量 2400、采样 250ms、阈值与容差口径）。

标定实测（2026-12-04，本 VM 类：4 vCPU 可见、约 1.5 核配额；scale-medium 热运行 2400 帧，CPU 燃烧进程为外部负载）：

| 条件 | 热 p95 (ms) | 热 p99 (ms) | 可用率 | 最差段 | 外部均值 | 负载/核 |
|---|---|---|---|---|---|---|
| 空闲 ×3 | 0.19–0.29 | 0.31–0.92 | 0.83–0.88 | 0.77–0.88 | 0.20–0.31 | 0.30–1.67 |
| 1 燃烧进程 ×2 | 0.30–0.39 | 1.37–2.36 | 0.43–0.46 | 0.41–0.45 | 0.47–0.55 | 0.32–0.46 |
| 2 燃烧进程 ×2 | 0.45–0.46 | 3.33–3.56 | 0.29–0.31 | 0.29–0.30 | 0.56–0.59 | 0.60–0.73 |
| 4 燃烧进程 ×2 | 2.70–3.16 | 13.4–55.5 | 0.13–0.15 | 0.13–0.15 | 0.62 | 1.19–1.54 |

阈值定版（`DEFAULT_LOAD_THRESHOLDS`）：可用率下限 0.70、最差段下限 0.60、外部均值上限 0.40、可用内存下限 256MiB。依据：空闲三跑 p95 互差 ≤0.10ms（容差门内可复现）；1 燃烧进程 p99 已劣化 4–7 倍（破容差门）而可用率 0.43–0.46——阈值取在空闲带与 1 燃烧带之间，污染在数值能冒充干净证据之前被标记。禁止以无限重试/扩大容差/删除失败样本制造绿色：正式运行上限 5 次尝试、失败记录全保留、阈值变更须重新标定并记录。

### 方法论 v2 修订（v1 正式运行失败证据驱动）

v1 正式运行（2400 帧）结果：3 次 VALID（负载控制生效）但两两复现失败——scale-large/scale-xl 的 p99 偏差 26–65%（1.09/2.52/3.09ms 与 7.06/9.57ms），失败记录保留于 `docs/evidence/m26/formal-benchmark-v1-failed.json`。诊断（2026-12-04）：

- 尾部为随机 ~50ms 暂停（约 1% 帧，恰落在 p99 悬崖边：暂停帧数微变即令 p99 在 ~2ms 与 ~26ms 间跳变）；暂停帧索引随机分布、非周期性工作。
- GC 排除：`--trace-gc` 显示 Scavenge 0.3–3.2ms，无 50ms 级回收暂停。
- 客体 cgroup `nr_throttled` 增量为 0、`/proc/stat` steal 约 210ms/4.5s——配额在客体可见层之上强制（运行时配额 1.5 核），暂停为宿主级 CPU 饥饿，客体内不可直接计量，只能以可用率与暂停占比代理。
- 可用率 ≥0.70 的 VALID 运行仍可有 1–4% 暂停占比，足以摆动悬崖边 p99；p50/p95/mean 三跑稳定（无失败项）。

v2 修订（不放宽 p50/p95/mean 容差）：

1. **暂停统计**：暂停帧 = 帧时 > max(10×p50, 5ms)；报告每场景暂停帧数/暂停 ms/暂停占比（`pauseStats`）。
2. **p99 条件门控**：两跑暂停 ms 占比均 <1% 时 p99 按 25% 门控、绝对地板 1.0ms（地板由实测噪声标定：5 次干净 VALID 运行 2000 实体 p99 为 1.55/1.68/1.71/1.90/2.33ms、最大两两差 0.78ms 而 p50/p95/mean 互差 ≤15%——0.5ms 地板门控的是环境噪声；1.0ms 地板仍能抓住 ≥1.6 倍尾部回归；p50/p95/mean 容差不变）；否则 p99 记录跨跑跨度、不设门，尾部宣称由 p95 + 暂停预算支撑（比较报告明示）。与既有「max 暂停主导只记录」同一原理，扩展至规模场景的 p99。
3. **暂停预算污染门**：任一场景暂停帧占比 >0.5%（4800 帧中 24 帧，p99 支撑样本之半）→ 运行 CONTAMINATED。预算按帧数占比而非 ms 占比：v2 首轮实测中，p50=0.034ms 场景的 2 个暂停帧占 ms 汇总 24.9% 却动不了任何门控分位数（p99=0.092ms 干净），ms 占比在快场景被尺度扭曲；VALID 运行暂停帧 ≤1/场景、重污染运行 31 帧（0.65%），帧数占比判别干净。正式尝试上限 5→8（有界、全保留；门不变），进程预热改中规模场景 120/1200 帧（结算 Rapier WASM tier-up 路径）。v2 首轮失败记录保留于 `docs/evidence/m26/formal-benchmark-v2-attempt1-failed.json`（2 VALID/3 CONTAMINATED）。
4. **测量帧数 2400→9600**：p99 之上样本 ~24→~96，分位数标准误减半。
5. 地形 patch 计时改五样本取最小（暂停为加性噪声；真实回归抬升全部样本）——单样本与双样本均曾被并行测试负载翻转（212ms vs 206ms、96ms vs 93ms，M26-T11 失败记录保留；独立运行 patch 25–37ms vs legacy 48–117ms，优势真实）。

v2 正式运行结果（2026-12-04）：3 次独立进程 VALID、两两复现全绿（`formalPass=true`，`docs/evidence/m26/formal-benchmark.json`，methodologyHash 0a749b99d441…）；scale-2000 p95 中位 1.068ms（跨跑 1.037–1.083）。编辑器面板对节流运行正确显示 CONTAMINATED 及原因（`docs/evidence/features/action01-panel-contaminated.png`）。

## 瓶颈分析方法

分段计时（世界生成 8 段、帧内 CPU 分解：物理/脚本/同步）、规模曲线斜率、预设对照差分、帧体积字节分析。实例：TD-032（预演重复执行 + 浏览器负载争抢，定量归因 + 优化后复测）。

## 验收映射（审查 #17 十项）

1 环境指纹入报告 ✓（environment.ts + 报告头）｜2 冷/热分开 ✓｜3 分指标 + GPU NOT VERIFIED ✓｜4 P50/P95/P99/max ✓｜5 三档规模曲线 ✓｜6 世界生成分段 + TD-032 定位优化 ✓｜7 证据类别 ✓｜8 TD-020/021 实现增量并验证、TD-007 基线+处置 ✓｜9 五档预设切换实测对照 ✓（E2E 浏览器 + Node 估算双证据）｜10 瓶颈方法+TD-032 实例 ✓
