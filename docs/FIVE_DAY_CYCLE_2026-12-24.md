# 五天自主更新周期报告 — 2026-12-24

- 周期 ID：2026-12-24
- 起止（北京时间）：2026-12-24 19:16 CST 开始；本报告落盘时约 19:25 CST（提交/推送时间见 git log 与远程 main）
- 治理依据：审查 #18（`docs/reviews/FEATURES_GOVERNANCE_BRIDGE_018.md`）、AGENTS.md「开源与五天自主更新治理」节、`docs/FEATURE_ROADMAP.md`
- 工作线：`g15-native-design`（worktree `~/workspace/aether-g15`，基线 `cdee8b9`，与远程 main `64db783` 树一致）；`~/workspace/project-aether` 为 VN 2.2.0 旧线（master `b4c536a`），本周期未动

## 1. 状态读取（周期开始）

- 2.3.0：11/11 完成，桥接 #53 APPROVED FOR RELEASE；正式发布只差所有者对 LLVM-exception / self_cell 两项许可追认点头（所有者例外，本周期不触碰），批后按 #53 顺序发版。TS 唯一默认路径、native EXPERIMENTAL 未接线。
- 每日小更新线运行中：12-20 TD-029 MTL 求值、12-21 OBJ/STL 畸形坐标拒绝、12-22 OBJ 畸形面索引拒绝、12-23 导出 scene-id 碰撞拒绝、12-24 OBJ 校验/导入对齐，均已推送远程 main。
- TD-051 OPEN（仅 vitest RPC 类，12-19 周期两跑全量未复现，无根因修复证据，维持 OPEN）；Q-07 性能债务 OPEN（GPU 帧 NOT VERIFIED）。

## 2. GitHub 检查（2026-12-24 19:16–19:18 CST，GitHub 连接器只读工具）

| 项 | 范围 | 结果 |
|---|---|---|
| Open PR | `list_pull_requests state=open` | 0 |
| Open Issues | `list_issues state=OPEN` | 0 |
| 远程 main | `list_commits sha=main` | 头 `64db783`（12-24 OBJ 校验对齐每日更新），与本地基线树一致 |
| CI | 仓库 `.github/workflows/` | 不存在——未配置 GitHub Actions，无 CI 状态可查（如实登记，非「CI 绿」） |
| 安全公告 | 连接器只读工具集 | 无安全公告/Dependabot 只读端点；本周期改动 diff 密钥模式扫描见 §5 |

PR 定夺：无 PR，无 L0–L3 定夺对象。Issue 定夺：无 Issue，无复现对象。

## 3. 路线图选项（1–2 项，可为空）

路线图下一项 R11 资产拖拽导入 / R10 诊断过滤均为新功能，属 L2（须 GPT 桥接审查、不得自合并）；2.3.0 发版阻塞于所有者许可追认（L3/所有者例外）。按「主线阻塞时路线图让路」本周期不启动新功能，改为 L1 局部修复，延续 12-24 每日更新的「校验/导入一致性」线，补齐其剩余两处同类缺口：

1. **OBJ 坐标字段校验**：`validateObj` 此前只计数 `v`/`vn`/`vt` 行不查坐标，`v a b c` / `v 0 0` / `vt`（无 u）/ `vt 0.5 nope` 均通过校验、只在 `parseObj` 导入时失败。
2. **ASCII STL 校验**：`validateStl` 此前只查 `facet`/`endsolid` 存在，NaN/缺失 vertex 坐标、截断 facet（2 顶点）、facet 与顶点数不符均通过校验，导入时才失败或被静默重组；且二进制 STL 头部以 `solid` 开头含 `facet` 时被误判 ASCII（经典 STL 二义性），与 `parseStl` 的二进制优先判定不一致。

## 4. 实施内容与测试证据（真实命令）

改动：`packages/asset-pipeline/src/validate.ts`（仅校验侧，导入器零改动）。

- OBJ：`v`/`vn` 须三个有限数（第 4 个 w 字段与导入器同口径忽略），`vt` 须有限 u、v 出现时须有限（单坐标 vt 合法）；错误具名到行号。计数口径不变，避免级联报错。
- STL：二进制判定优先（`84 + count*50 === length`，与 `parseStl` 一致），`solid` 头二进制文件按二进制校验；ASCII 路径逐行查 vertex 三有限坐标、facet 数×3 === 顶点数，错误具名到行号；元数据补 `vertices` 与 `bounds`（与二进制路径同形）。`endsolid` 缺失仍拒绝（规格要求，严于导入器、明示）。
- 无新依赖、不触权限/事务/迁移/存档格式/许可/发布渠道；合法文件判定不变，畸形文件由「校验过、导入炸」变为校验期具名拒绝。

证据：

- 基线（改动前）：asset-pipeline 全套 **21/22**，唯一失败为已知 Chrome 缩略图测试（`spawn google-chrome ENOENT`，本环境无 Chrome，与本改动无关）。
- 新增 2 例回归测试（OBJ 畸形坐标六形 + 合法 vt/w 形；ASCII STL 合法/NaN/缺坐标/截断 facet/facet-顶点不符 + `solid facet` 头二进制文件）。
- 改动后：asset-pipeline **23/24**（同上唯一已知失败），`tsc --noEmit` exit 0；导入侧回归 modeling 全套 **57/57 PASS**（5 文件）。

未验证边界：编辑器/播放器浏览器实玩本周期未重跑（改动为资产校验纯函数，导入管线测试覆盖注册/拒绝路径）；GPU/真机口径不变。

## 5. 质量门

- **A 基线**：改动前 asset-pipeline 21/22（已知失败单独列：Chrome 缩略图 ENOENT）；改动后 23/24，同项失败、无新增。pnpm 本周期开始时缺失，未重装——直接用仓库 `node_modules/.bin/vitest`/`tsc`（与每日更新线同法）。
- **B 变更影响**：1 代码文件 + 1 测试文件 + 本报告 + CHANGELOG/NEXT_ACTIONS。影响面：资产导入校验（OBJ/STL）；diff 密钥模式扫描（`sk-`/`ghp_`/`github_pat_`/`AKIA`/PEM 头）见推送记录。
- **C 恢复验证**：不触存档/WAL/资产库格式/场景格式/配置；校验拒绝不注册资产的既有管线测试仍 PASS。
- **D 发布**：本周期无新 Release（2.3.0 等所有者许可追认）、无 X 帖（发版才发帖）；无预览构建产物变化，不同步 zhonglike.tech/aether 预览。README 双语状态无变化、不动。区分状态：已合并（本地提交）/已推送（远程 main，见周期报告回执）/未发布。

## 6. 推送

删除门：本周期 diff 删除文件数 0（`git diff --diff-filter=D` 对基线计数），≤20。经 GitHub 连接器快照推送（既有通道，仅提交本周期变更文件），推送后回读远程 main 验证。远程 SHA 见所有者周期报告。

## 7. 技术债与下周期

- TD-051：维持 OPEN（仅 RPC 类）；本周期未跑 runtime 全量（改动不触 runtime），不宣称新证据。
- TD-050 残余：(3) 命令层深校验 NOT PORTED、(7) Windows 原生 fencing 真机、(8) Rust 独立租约未批准、(9) 溢出算术——均 L3/桥接事项，本周期未动。
- Q-07 性能债务 OPEN（GPU 帧 NOT VERIFIED）。
- 下周期：所有者许可追认后按 #53 顺序发 2.3.0（改版本→构建→tag→Release→X 帖）；路线图 R11/R10 先送 GPT 桥接设计审查再实施；每日小更新线继续。
