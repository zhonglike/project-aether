# G15-A 附属规格 — 跨运行时金标一致性规范

状态：设计规格（待桥接 #47 评审），未实现。分层定义来源：
`docs/reviews/G15_BRIDGE_042.md`「跨运行时金标分三层」。

## 1. 三层定义

| 层 | 内容 | 判定 |
|---|---|---|
| L-A 权威语义层 | 命令接受/拒绝与代码、revision 序列、实体 ID 集、库存/任务状态、检查点事件序列、圈数/圈速结算、胜者、剧情选择/结局、stateHash、settlementId 等内容绑定标识 | **逐字相等**（字节级） |
| L-C 连续模拟层 | 位置/速度/角度/动画采样等连续量 | 预登记容差内相等；**影响权威事件时事件结果仍须逐字一致** |
| L-P 物理内部层 | Rapier 快照字节、求解器内部数据、GPU 句柄 | 跨运行时不要求相等，独立记录；同原生构建恢复须可复现（主设计 §7.4） |

铁律：浮点误差永不放宽胜负/结算/事件顺序；物理内部字节
不同不直接判玩法错误，但权威事件不同必判失败（HF-12）。

## 2. 金标包格式

金标包 = 一个目录（版本化入库 `native/golden/<suite>/`，
拟），含：

```text
manifest.json        // suite 名、生成工具版本、TS 基线提交、种子、规则版本
initial-scene.json   // 初始场景（SceneData，formatVersion 2）
commands.jsonl       // 命令序列（每行一个 CommandEnvelope/TransactionEnvelope）
inputs.jsonl         // 输入日志（步索引 + 输入边沿；切片类套件）
expected.json        // 期望：权威事件序列、终局 stateHash、结算标识、拒绝清单
tolerances.json      // L-C 容差表（本包适用的预登记容差，见 §4）
```

- 生成方：TS 侧脚本（`tools/golden/generate.mts`，拟）以固定
  种子生成；生成脚本与金标包同入库，可复现（同输入同输出
  由脚本自检断言）。
- 消费方：TS 自检（生成后立即重跑比对，防金标自相矛盾）与
  Rust `aether-golden` 比对器（独立执行、独立比对，输出
  逐层判定报告）。
- 金标包变更 = 显式提交 + 理由记录；不得为让失败转绿而改
  期望值（改期望须证明 TS 基线行为变化且经桥复核，同
  「不弱化断言」铁律）。

## 3. 套件清单（拟，A2/A4 分批落地）

| 套件 | 覆盖 | 层 |
|---|---|---|
| `core-serialize` | canonical 序列化向量（键序/浮点边界/缺省字段/Unicode 转义） | L-A |
| `core-hash` | SHA-256/CRC32 向量、computeRecordHash、stateHash | L-A |
| `core-migration` | formatVersion 0/1→2 迁移样本 | L-A |
| `m0-basic` | 场景基础命令接受/拒绝/重基/幂等/权限 | L-A |
| `m0-wal-recovery` | WAL 损坏四类、ACK 前崩溃、fencing | L-A |
| `slice-adventure` | 3D 冒险切片：输入日志 → 通关事件 + 终局哈希 | L-A + L-C |
| `slice-harbor` | Harbor Loop：检查点/圈速/胜负/恢复连续性 | L-A + L-C + L-P |
| `slice-vn` | 《潮汐信》双结局：选择序列 → 结局 + 剧情哈希 | L-A |
| `vn-save` | VN 存档往返与具名拒绝（SAVE_*） | L-A |
| `physics-restore` | 同构建快照恢复可复现（§7.4 定义） | L-P（+L-A 事件） |

## 4. 容差预登记

- 容差按**量类**登记（Q-09 建议口径）：

| 量类 | 建议容差（拟，A3 标定后定版） | 说明 |
|---|---|---|
| 位置（m） | 1e-3 | 检查点边沿判定不走容差（事件逐字） |
| 线速度（m/s） | 1e-3 | |
| 角速度（rad/s） | 1e-3 | |
| 角度（rad） | 1e-4 | |
| 圈速（步） | 0（整数步逐字） | 圈速以步计数结算，不走容差 |
| 动画采样（关节角 rad） | 1e-3 | 仅呈现层，不入权威 |

- 容差表文件 `tolerances.json` 随金标包入库；切片覆写
  容差须在包内明示并送桥复核。
- 容差只适用于 L-C 比对；任何 L-A 差异不得以容差解释。
- 容差标定方法：A3 以双运行时同输入实测差异分布标定
  （记录最大/分位差异），定版值须 ≥ 实测最大值的 2 倍
  余量（拟）且 ≤ 影响权威事件的最小量级；标定数据
  入库为证据。

## 5. 比对流程

```text
1. TS 生成金标包（或取入库包）→ TS 自检重跑（必须全过，否则包作废）
2. Rust aether-golden 执行同包：同初始场景、同命令序列、同输入日志、
   同种子、同规则版本，独立进程、独立目录（双运行时不得同时改
   同一权威场景——#42 双运行时规则）
3. 比对器逐层判定：
   - L-A：字节级 diff；差异逐项输出（路径/期望/实际）
   - L-C：按 tolerances.json 判定；超差输出量类/步索引/差值
   - L-P：记录物理内部指纹（快照字节哈希、求解器版本），不判定跨运行时相等
4. 报告落盘 docs/evidence/g15a/golden-<suite>-<date>.json；
   任一 L-A 差异 = 套件 FAIL（HF-12 候选，须归因：实现缺陷/
   容差误用/基线变更，三者必居其一并登记）
```

## 6. 与既有基线的关系

- G5 连续性 8/8（TS 基线，`docs/evidence/g5/continuity.json`）
  是 `slice-harbor` 的 TS 期望来源之一；原生侧重跑完整
  测试，不得继承 PASS（#42）。
- G10 跨运行时哈希逐字相等先例（Node↔浏览器）证明
  canonical + 纯函数判定路线可行；G15-A 将同一纪律
  扩展到 TS↔Rust（浮点格式化为主要风险，R-06）。
- 既有 E2E（RACE-*/RHY-*/VN）不因金标而删除；金标是
  跨运行时增量证据层。

## 7. 测试 ID

| ID | 内容 |
|---|---|
| NAT-L2-01 | core-serialize 向量全过 |
| NAT-L2-02 | core-hash 向量全过 |
| NAT-L2-03 | core-migration 逐字一致 |
| NAT-L2-04 | m0-basic L-A 全过 |
| NAT-L2-05 | m0-wal-recovery L-A 全过 |
| NAT-L2-06 | slice-adventure L-A 全过 + L-C 容差内 |
| NAT-L2-07 | slice-harbor L-A 全过 + 恢复连续性（同构建） |
| NAT-L2-08 | slice-vn 双结局 L-A 全过 |
| NAT-L2-09 | vn-save 往返 + 具名拒绝全过 |
| NAT-L2-10 | 金标包篡改检出（改期望一字节 → 比对器 FAIL 且定位） |
