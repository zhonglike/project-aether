# A5 Q-07 性能实测（VM CPU 口径，诚实登记）

- 环境：本 VM，1.5 核配额（系统显示 4 vCPU）、无 GPU、release 构型、
  `CARGO_BUILD_JOBS=2`、`TMPDIR=~/workspace/aether-g15/.tmp`。
- 程序：`native/crates/aether-player/examples/a5_perf.rs`
  （`cargo run --release --offline -p aether-player --example a5_perf`）。
- 原始样本全量保留：`perf-raw.json`（每项 rawMs 数组，不挑样本、
  首样本含冷缓存如实保留并单列 first）。
- 预登记目标（#47 Q-07，原文保留）：1080p P95 ≤16.7ms（目标档）/
  ≤33.3ms（最低档）。这是 GPU 帧目标；本机无 GPU 主机，
  **GPU 帧时间 NOT VERIFIED、目标不可评估**（非已证明未达标）。
  SwiftShader/软件渲染不作 GPU 证据（HF-16），本测量不跑渲染提交。

## 实测（CPU 分量，ms）

| 切片/分量 | 规模 | n | mean | p50 | p95 | p99 | max |
|---|---|---|---|---|---|---|---|
| 冒险 loadDeepValidate | g3 scene1，10 实体 | 30 | 0.270 | 0.251 | 0.343 | 0.658 | 0.658 |
| 冒险 cpuFrame（ECS 镜像+资产 lease+RenderScene 全量构建） | 同上 | 200 | 1.228 | 1.210 | 1.326 | 1.511 | 2.002 |
| 冒险 physicsStepFixed | 场景+100 动态探针箱 | 600 | 0.098 | 0.000 | 0.490 | 0.739 | 1.458 |
| Harbor loadDeepValidate | g5 scene1，321 实体 | 30 | 3.912 | 3.752 | 3.991 | 8.339 | 8.339 |
| Harbor cpuFrame（同上全量构建） | 321 实体 | 200 | 18.651 | 18.383 | 20.493 | 21.899 | 24.180 |
| Harbor physicsStepFixed | 180 body（场景碰撞体） | 600 | 0.000 | 0.000 | 0.000 | 0.000 | 0.001 |
| VN loadValidateStory | 《潮汐信》story.json | 30 | 0.913 | 0.895 | 1.023 | 1.067 | 1.067 |
| VN cpuFrame（start+10 步推进+状态哈希） | 同上 | 200 | 1.699 | 1.652 | 1.930 | 2.145 | 3.950 |
| VN textShapeLine | 系统字体一行 CJK | 200 | 0.014 | 0.011 | 0.011 | 0.026 | 0.546 |

内存：进程 RSS VmHWM 起 3084KB → 终 21028KB（测量程序全程峰值，
非长跑增长测量；Q-07 长跑 30min 内存增长项 NOT VERIFIED）。

## 口径与 caveat（不得外推）

- cpuFrame 是**每帧全量重建**镜像+RenderScene 的成本上界口径，
  不是稳态帧成本：A3 增量镜像（增量≡重建哈希已证）未在此测量。
  Harbor 321 实体全量重建 mean 18.651ms / p95 20.493ms，在本
  1.5 核 VM 上单 CPU 分量即超过 16.7ms——如实登记，不宣称达标；
  稳态增量帧与真机 GPU 帧均待 GPU 主机复测。
- 冒险资产 hero/robot 无 contentHash 且字节不在场景文件内
  （glTF 解码未实现，A4 登记）；测量以占位字节注册走真实
  lease/构建路径，不含真实资产解码成本（规模段明示）。
  首跑未注册直接 load 以 ASSET_MISSING panic（exit 101），
  失败保留于 A5 报告，修复后复跑 exit 0。
- 物理步：冒险 100 动态探针预热 60 步后多已静置/休眠，
  p50≈0、呈突发分布（p95 0.490ms）；Harbor 180 body 为场景
  静态碰撞体，步成本≈0。两者都不是持续动态负载上限证明；
  Q-07「物理步 CPU（4 车）≤4ms/步」车辆动态口径未在此复测，
  登记 NOT VERIFIED（A3 车辆物理确定性证据不变）。
- 加载：深校验加载冒险 p95 0.343ms / Harbor p95 3.991ms /
  VN p95 1.023ms，远低于预登记场景加载 ≤2s 目标档（CPU 口径）；
  冷启动到可交互、资源上传、场景切换 NOT VERIFIED（无窗口/GPU）。
- 八项口径对照：① CPU 主线程帧=上表 cpuFrame（全量重建口径）；
  ② GPU 帧 NOT VERIFIED；③ 渲染提交/同步等待 NOT VERIFIED；
  ④ 场景加载=loadDeepValidate（资源上传 NOT VERIFIED）；
  ⑤ 物理固定步=上表（caveat 如上）；⑥ 资产内存=RSS 峰值
  （显存 NOT VERIFIED）；⑦ P95/P99=上表（1% low 未测）；
  ⑧ 冷/热启动与场景切换 NOT VERIFIED。

## 判定

Q-07 GPU 目标（1080p P95 ≤16.7/33.3ms）：**不可评估，
NOT VERIFIED**，待所有者真机（真 GPU）按 PLATFORM_MATRIX §3/§4
复测。CPU 分量实测如上，无阈值事后修改（HF-23 未触发）。
发版处置按 Q-08：功能正确、数据安全、无 HF 硬失败，GPU 性能
未评估（非未达标证明）→ native 可登记可选 EXPERIMENTAL、
永不默认，TS 路径保持全可用（见 A5 报告发版建议）。
