# G15-A A3 Rapier TS/Rust 浮点分叉尖峰对照报告（机器判定部分）

容差与判定层见预登记 `SPIKE_PREREGISTRATION.md`（运行前落盘，未事后放宽）。
原始 trace 在 `docs/evidence/g15a-a3/traces/`（每场景每侧 3 次运行）。

## 同侧确定性自检（3 次运行逐字一致性）

| 场景 | TS 侧 | Rust 侧 |
|---|---|---|
| S1 | PASS | PASS |
| S2 | PASS | PASS |
| S2b | PASS | PASS |
| S3 | PASS | PASS |
| S4 | PASS | PASS |

## S1

- L0: **PASS**
  - ✅ final resting contact-pair set — ts=[['box0', 'box1'], ['box0', 'ground'], ['box1', 'box2'], ['box2', 'box3'], ['box3', 'box4']] rust=[['box0', 'box1'], ['box0', 'ground'], ['box1', 'box2'], ['box2', 'box3'], ['box3', 'box4']]
  - ✅ final box vertical ordering — ts=['box0', 'box1', 'box2', 'box3', 'box4'] rust=['box0', 'box1', 'box2', 'box3', 'box4']
- L1: **PASS**
  - ✅ body position ≤ 0.02 m/axis — max=0.000710 m
  - ✅ linear velocity ≤ 0.05 m/s — max=0.006693 m/s
  - ✅ orientation ≤ 1.0° — max=0.0000°
- 首个 L1 越界采样步: 无
- L2（独立记录，无相等主张）: {"ts_solver_iterations": 4, "rust_solver_iterations": 4, "ts_final_manifolds": 5, "rust_final_manifolds": 5, "ts_final_sleeping": 5, "rust_final_sleeping": 5, "ts_raw_events": 9, "rust_raw_events": 9}

## S2

- L0: **PASS**
  - ✅ grounded-wheel count at sample points — mismatches=[]
  - ✅ checkpoint-plane crossing order — ts=[50, 100] rust=[50, 100]
- L1: **PASS**
  - ✅ vehicle position ≤ 0.5 m/axis — max=0.000000 m
  - ✅ vehicle speed ≤ 0.5 m/s — max=0.000008 m/s
  - ✅ vehicle heading ≤ 2.0° — max=0.0000°
- 首个 L1 越界采样步: 无
- L2（独立记录，无相等主张）: {"ts_solver_iterations": 4, "rust_solver_iterations": 4, "ts_final_manifolds": 0, "rust_final_manifolds": 0, "ts_final_sleeping": 0, "rust_final_sleeping": 0, "ts_raw_events": 0, "rust_raw_events": 0}

## S2b

- L0: **PASS**
  - ✅ grounded-wheel count at sample points — mismatches=[]
  - ✅ checkpoint-plane crossing order — ts=[50] rust=[50]
- L1: **PASS**
  - ✅ vehicle position ≤ 0.5 m/axis — max=0.000459 m
  - ✅ vehicle speed ≤ 0.5 m/s — max=0.000024 m/s
  - ✅ vehicle heading ≤ 2.0° — max=0.0002°
- 首个 L1 越界采样步: 无
- L2（独立记录，无相等主张）: {"ts_solver_iterations": 4, "rust_solver_iterations": 4, "ts_final_manifolds": 0, "rust_final_manifolds": 0, "ts_final_sleeping": 0, "rust_final_sleeping": 0, "ts_raw_events": 0, "rust_raw_events": 0}

## S3

- L0: **PASS**
  - ✅ collision event pair sequence (step tol ±2) — ts_events=8 rust_events=8 max_step_delta=0
- L1: **PASS**
  - ✅ body position ≤ 0.05 m/axis — max=0.000893 m
  - ✅ sphere velocity/orientation (recorded, no prereg tolerance) — max_vel=0.000648 m/s max_ang=0.0460°
- 首个 L1 越界采样步: 无
- L2（独立记录，无相等主张）: {"ts_solver_iterations": 4, "rust_solver_iterations": 4, "ts_final_manifolds": 3, "rust_final_manifolds": 3, "ts_final_sleeping": 0, "rust_final_sleeping": 0, "ts_raw_events": 11, "rust_raw_events": 11}

## S4

- L0: **PASS**
  - ✅ final resting contact-pair set — ts=[['box0', 'box1'], ['box0', 'ground'], ['box1', 'box2'], ['box2', 'box3'], ['box3', 'box4']] rust=[['box0', 'box1'], ['box0', 'ground'], ['box1', 'box2'], ['box2', 'box3'], ['box3', 'box4']]
  - ✅ final box vertical ordering — ts=['box0', 'box1', 'box2', 'box3', 'box4'] rust=['box0', 'box1', 'box2', 'box3', 'box4']
- L1: **PASS**
  - ✅ body position ≤ 0.02 m/axis — max=0.000205 m
  - ✅ linear velocity ≤ 0.05 m/s — max=0.000000 m/s
  - ✅ orientation ≤ 1.0° — max=0.0000°
- 首个 L1 越界采样步: 无
- L2（独立记录，无相等主张）: {"ts_solver_iterations": 4, "rust_solver_iterations": 4, "ts_final_manifolds": 5, "rust_final_manifolds": 5, "ts_final_sleeping": 5, "rust_final_sleeping": 5, "ts_raw_events": 9, "rust_raw_events": 9}

## 机器判定汇总

- L0 全过: True
- L1 全过: True

（根因分析与 R-04 处置建议见本文件末尾人工部分。）

## 人工分析（根因与处置）

### 结论三选一：**容差内**（非逐位一致）

双侧不是逐位一致：每个场景在第一个采样点即出现 ulp 量级偏差
（S2/S2b 步 30：4.47e-8，约 1 ulp；S1/S3 步 60：3.4e-5）。但全部
L0 离散结果逐字相同（接触对集合、堆叠顺序、着地轮数、检查点穿越
顺序、碰撞事件序列含步序号 delta=0），全部 L1 连续量远在预登记
容差内（最差占用：S3 位置 0.000893m / 容差 0.05m = 1.8%；S2b
位置 0.000459m / 0.5m = 0.09%；S1 速度 0.0067 / 0.05 = 13%）。
同侧 3 次运行逐字一致（双侧确定性自检全过）。

### 首分叉步与量级演化

| 场景 | 首个逐位分叉采样步 | 量级演化 |
|---|---|---|
| S1 | 60（3.39e-5） | 步 120 峰值 6.69e-3（落堆冲击期），步 180 后收敛冻结于 2.05e-4（全堆睡眠，偏差不再增长） |
| S2 | 30（4.47e-8） | 全程 1e-8–7.6e-6 振荡，无增长趋势（直行无混沌放大通道） |
| S2b | 30（4.47e-8） | 转向期单调缓增至步 720 的 4.59e-4（转向反馈放大，720 步约放大 1e4 倍但绝对值仍为容差的 0.09%） |
| S3 | 60（3.48e-5） | 滚动接触持续放大至步 600 的 8.93e-4（容差占用 1.8%） |
| S4 | 600（2.05e-4） | 3600 步全程恒定 2.05e-4（睡眠冻结，长漂移为零增长） |

L2 独立量双侧全等：求解器迭代 4=4、最终流形数（5/0/0/3/5）全等、
睡眠体数全等、原始事件数全等。

### 根因分析

分叉源分类：**版本差 + 平台浮点代码生成差异**，非求解器算法差异、
非控制器差异、非 harness bug（harness bug F1 已单独记录修复，
见 spike-failures.md）。

证据链：
1. TS 侧 `@dimforge/rapier3d-compat` 0.21.0 的引擎基线为 Rapier
   0.36.0（WASM 构建）；Rust 侧为 crates.io `rapier3d` 0.36.1
   （原生 x86-64 构建）。补丁级版本差 + WASM/x86-64 代码生成差
   （FMA 收缩、SIMD 车道、超越函数实现）都会产生 ulp 级浮点差。
2. 分叉在首个采样点即以 1 ulp 量级出现（S2 步 30 悬挂沉降期，
   尚无复杂接触），与「同算法、异代码生成」的签名一致；若为
   求解器/控制器语义差异，偏差会在接触/转向事件处阶跃出现而非
   从自由沉降期起平滑存在。
3. 离散结构（事件序列含步序号、流形数、睡眠数）全程逐字相同，
   说明求解路径与接触拓扑双侧一致，差异仅为连续量的末位噪声
   及其在转向/滚动中的温和放大。
4. 局限：未单独构建 Rust 0.36.0 做版本差与代码生成差的分离
   实验；两者贡献不可分，但合计上限已由实测封顶（≤9e-4m）。

### R-04 处置建议

建议将 R-04（TS/Rust 物理分叉风险）处置为**「容差对等接受」**：
- 同构建内逐位连续性（快照恢复）已由双侧各自证明（TS TD-044(4)、
  Rust 本阶段快照测试），不受本分叉影响。
- 跨运行时（TS↔Rust）回放/对照一律使用容差带（本预登记 L1 值
  实测裕量 ≥7 倍、最差 13% 占用），禁止跨运行时逐位相等主张。
- 若未来需要跨运行时逐位一致，路径是双侧锁定同一引擎版本 +
  Rapier 确定性构建（enhanced-determinism）并重跑本尖峰至逐位
  归零；当前证据不支持为此付出性能与版本锁定成本。
- 长时混沌放大（S2b/S3 的缓增趋势）在更长时域（>3600 步活跃
  接触）下需复测；睡眠冻结（S4）表明静止场景无漂移风险。

本建议待 GPT/所有者裁决，执行方不自批关闭 R-04。
