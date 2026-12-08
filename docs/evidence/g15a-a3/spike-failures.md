# G15-A A3 尖峰失败记录（保留，不删除）

## F1：TS 运行器首跑全部失败（harness bug，已修复同容差重跑）

- 时间：2026-12-09（尖峰首跑）
- 现象：TS 侧 5 场景 × 3 次全部 `TypeError: np.contactPairs is not a function`，
  无 trace 落盘；Rust 侧 15 条 trace 正常。
- 根因：harness 误用 rapier.js 0.21 不存在的 `narrowPhase.contactPairs()`
  迭代 API。该版本只有 `contactPairsWith(handle, cb)` + `contactPair(...)`。
- 处置：harness bug——按预登记「harness bug 修后同容差重跑并保留失败记录」
  修复：以 contactPairsWith 枚举候选对、contactPair 流形 numContacts>0
  判定活跃（对齐 Rust has_any_active_contact 的 solver_contacts 非空定义），
  容差不变，TS 侧重跑。Rust 侧 trace 不受影响（同规格未变）。
