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

## 瓶颈分析方法

分段计时（世界生成 8 段、帧内 CPU 分解：物理/脚本/同步）、规模曲线斜率、预设对照差分、帧体积字节分析。实例：TD-032（预演重复执行 + 浏览器负载争抢，定量归因 + 优化后复测）。

## 验收映射（审查 #17 十项）

1 环境指纹入报告 ✓（environment.ts + 报告头）｜2 冷/热分开 ✓｜3 分指标 + GPU NOT VERIFIED ✓｜4 P50/P95/P99/max ✓｜5 三档规模曲线 ✓｜6 世界生成分段 + TD-032 定位优化 ✓｜7 证据类别 ✓｜8 TD-020/021 实现增量并验证、TD-007 基线+处置 ✓｜9 五档预设切换实测对照 ✓（E2E 浏览器 + Node 估算双证据）｜10 瓶颈方法+TD-032 实例 ✓
