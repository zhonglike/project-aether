# 五天自主更新周期报告 — 2026-12-09

- 周期 ID：2026-12-09
- 起止（北京时间）：2026-12-09 19:16 CST 开始；本报告落盘时 19:28 CST 后（提交时间见 git log）
- 治理依据：审查 #18（`docs/reviews/FEATURES_GOVERNANCE_BRIDGE_018.md`）、AGENTS.md「开源与五天自主更新治理」节、`docs/FEATURE_ROADMAP.md`
- 工作线：`g15-native-design`（worktree `~/workspace/aether-g15`，基线 `f96b7bf`）——2.3.0 集成线尖端；`m27-fix`（`ee2e5aa`）为其父线，本地 `main`（`1a096d3`）已被集成线包含且落后远程，`master`（`b4c536a`）为 VN 2.2.0 旧线（与远程分叉 4/45）

## 1. 状态读取（周期开始）

- 集成线状态：G15-A A4 IMPLEMENTED+TESTED 待桥接 #51 验收；TD-010 Windows 真机证据（tongyong，W1–W6 PASS、step-4 retest PASS）已落盘 `f96b7bf`，关闭请求随桥接 #51/#52 送 GPT 裁决（未自批、未关闭）。
- 2.3.0 模块：10/11 完成（G3/G2/G1/G4/G14/G5/G8/G6/G13/G10 均经桥接 PASS WITH ACTIONS 合并），只剩 G15-A 发版门。
- 远程：`origin/main` 经 fetch 同步至 `df80871`（2026-12-07，G4 桥接 #37 存档）；集成线领先远程 87 提交、落后 0，可快进。

## 2. GitHub 检查（2026-12-09 19:16–19:20 CST，GitHub 连接器只读工具）

| 项 | 范围 | 结果 |
|---|---|---|
| Open PR | `list_pull_requests state=open` | 0 |
| Open Issues | `list_issues state=OPEN` | 0 |
| 近期 PR/Issue 活动 | `search_issues` repo 内 `updated:>2026-12-04`（PR 与 Issue 各一次） | 均为 0 |
| 远程 main | `list_commits sha=main` + `git fetch` | 头 `df80871`，与本地 fetch 一致 |
| CI | 仓库 `.github/workflows/` | 不存在——仓库未配置 GitHub Actions，CI 状态无从查询（如实登记，非「CI 绿」） |
| 安全公告 | 连接器只读工具集 | 无安全公告/Dependabot 只读端点；`run_secret_scanning` 为写类工具（需新鲜批准），本周期未运行，改以本地 diff 密钥模式扫描替代（见 §5） |

PR 定夺：无 PR，无 L0–L3 定夺对象。Issue 定夺：无 Issue，无复现对象。

## 3. 路线图选项（1–2 项，可为空）

主线 2.3.0 阻塞于 GPT 桥接裁决（#51/#52：G15-A A4 验收 + TD-010 关闭 + A2 Windows 门），按路线图规则「主线阻塞时路线图让路」且 R11/R10 等新功能属 L2（须 GPT 审查、不得自合并），本周期不启动新功能。改为两项低耦合维护：

1. **L1 局部修复**：把 master 线已验证的 VN 导出修复移植到集成线（集成线缺失，见 §4）。
2. **L0 文档同步**：路线图 R1/R19 状态与 M35 实际交付对齐；F1–F10「待桥接 #20 复核」过期标注更正。

另在质量门 A 基线检查中发现 1 个既有类型错误，作 L1 类型修复（§4）。

未取项及原因：R11 拖拽导入/R10 诊断过滤等 L2 新功能须先送 GPT 设计审查；master 线 `94f612d` movement-core WIP（提交信息明示「Aether review to confirm before push」）属 L2 跨模块，未经审查不移植。

## 4. 实施内容

### 4.1 L1：VN 导出修复移植（来源 master `45d69fd` + `b4c536a`）

集成线缺口（移植前实测）：`tools/vn-export.mts` 只拷 `voice/`、`movie/` 不拷 `audio/`；`apps/player/src/main.ts` 无 `?vn=` 参数时不挂载内联 VN、落入 3D 运行时；导出壳标题为模板/示例名（Android label 硬编码 "Letters of the Tide"）。

移植后（与 master 修复逐 hunk 一致，`vn-export.mts` 移植后 blob 与 master 修复后 blob 同为 `e47d2a5`）：

- `audio/` 目录随 `voice/`、`movie/` 一并拷入 web/windows/android payload；
- 浏览器标签、Windows 启动页、Android 应用名用故事本地化标题（zh-CN → en → story.id，XML 转义）；
- Android README 不再声称自带 Gradle wrapper；
- 播放器在无 `?vn=` 且 `window.__VN_INLINE__` 恰含 1 个故事时挂载该故事。

### 4.2 L1：节奏状态类型修复

`packages/runtime/src/game-runtime.ts` 的 `rhythmState()` 返回对象含 `anchorTimeUs`/`anchorAgeMs`，但声明的返回类型交集未含这两字段，致 player/runtime 类型检查各 1 个既有错误（改动前后 stash 对照均存在，非本周期引入）。补齐类型声明（纯类型、无行为/存档格式变化）后两处类型检查全绿。

### 4.3 L0：路线图状态同步

- R1 编辑器 EN/ZH 切换：待实施 → 已实施（经 M35，桥接 #26 PASS WITH ACTIONS；RTL 镜像与 AI 翻译 PARTIALLY VERIFIED）。
- R19 游戏文本本地化表编辑器：待实施 → 已实施（经 M35 LocalizationPanel game scope，与 editor scope 共用结构、审核队列把关；AI 翻译提案无凭据报不可用，PARTIALLY VERIFIED）。
- F1–F10 标题「待桥接 #20 复核」→「桥接 #20 已复核确认」。

## 5. 质量门

- **A 基线**：移植前基线含 1 个既有 TS 错误（上 §4.2，stash 对照确认与本周期改动无关）；修复后 player + runtime 类型检查 exit 0。pnpm 本周期开始时缺失，按 AGENTS.md 恢复法 `npm i -g pnpm` 重装（12.28.0）。
- **B 变更影响**：改动 5 文件（`apps/player/src/main.ts`、`tools/vn-export.mts`、`packages/runtime/src/game-runtime.ts`、`docs/FEATURE_ROADMAP.md`、`CHANGELOG.md`）+ 本报告 + 状态文件。影响面：VN 导出 payload 与播放器 VN 挂载选择、节奏状态类型面；不涉及权限/事务/迁移/存档兼容/许可/发布渠道；无新依赖、无脚本/Action 变更。diff 密钥模式扫描（`sk-`/`ghp_`/`github_pat_`/`AKIA`/PEM 头）无命中。
- **C 恢复验证**：本周期改动不触存档/WAL/资产库/场景格式/配置，无恢复门触发项。导出冒烟的 manifest 全量哈希校验（151/151）覆盖 payload 完整性。
- **D 发布**：本周期无发布（见 §6）。导出冒烟产物哈希：`player.js` sha256 `25dd9f66ad856e81a15dafc3c5e0f3cfa9a4a1cd764be961b56c357e5a40021e`、`index.html` `459086110c96a7668948c6f42ff107c56b56ebfd77e126bad69149ee6f74bb3f`、`vn-package.json` `9f017167d961d8a8f4edb03f4712dd06f059e9fce7f54e5af272b2cbdf3eecc6`（冒烟产物在 /tmp，非正式产物，不入仓）。

### 测试证据（真实命令）

| 命令 | 结果 |
|---|---|
| `vitest run --root packages/visual-novel` | 42/42 PASS（2 文件） |
| `vitest run --root packages/localization` | 18/18 PASS（R1/R19 键对等守卫） |
| `tsc --noEmit -p apps/player/tsconfig.json` | 修复前 1 既有错误（基线对照同）；修复后 exit 0 |
| `tsc --noEmit -p packages/runtime/tsconfig.json` | exit 0 |
| `vitest run --root packages/runtime test/rhythm-session.test.ts` | 7/7 PASS（另有 1 个 vitest RPC 已知类 error，与 G10 报告登记同类，测试本身全过） |
| VN 导出冒烟：临时故事（《潮汐信》副本 + `audio/se-cycle-test.ogg` SE 引用）→ `tsx tools/vn-export.mts <story> /tmp/vn-cycle-out --platform web` | exit 0；payload 含 `vn/letters-of-the-tide/audio/se-cycle-test.ogg` 且与源文件 sha256 一致（`638ad89b…281ae1b`）；manifest 151 文件全量哈希校验 0 坏；`index.html` 标题为本地化名「潮汐信」；`player.js` 含 `__VN_INLINE__` 挂载逻辑 |

未验证边界：浏览器 `file://` 无参数挂载本周期未重跑（逻辑与 master `b4c536a` 逐字一致，该提交已用《词元小镇》B12 验证 file:// 有/无参数双通）；Windows/Android 真机 NOT VERIFIED（口径不变）；全量回归（engine-core 530 等）本周期未重跑——改动面不触 engine-core，A4 报告的 TS 回归证据仍为最近全量基线。

## 6. 推送与发版（未执行，原因如实登记）

- **删除计数门**：`git diff --diff-filter=D origin/main...g15-native-design` = 0（≤20，门通过）。
- **分支同步**：集成线领先 `origin/main` 87、落后 0，可快进；本地 `main` 分支落后远程 33 且已被集成线包含，推送目标应为集成线快进而非本地 `main`。
- **未推送原因**（两项，任一即阻断）：
  1. 推送凭据缺失：`git push --dry-run` 实测 `fatal: could not read Username for 'https://github.com'`（HTTPS 无令牌通路）；`scripts/push.sh` 需细粒度 PAT 环境变量，属所有者例外（凭据），本周期无可用凭据。所有者既定路线为重注册细粒度 PAT 后整仓 git push，不用逐文件快照上传。
  2. 治理门未过：集成线含 TD-010 WAL/锁语义相关改动（win32 epoch REBIND、helper 传输）与 G15-A A4，属 L3（持久化/WAL），须 GPT 桥接 #51/#52 裁决后才可进公开主线；本周期不得自批。
- **预览站**（zhonglike.tech/aether）：未同步——从未裁决集成线构建预览等于公开发布 2.3.0 存量，属 L3 发布动作，待发版门通过后随正式发布同步。
- **GitHub Release / X 帖**：本周期无新版本发布（2.3.0 发版门待 GPT 裁决），故无 Release、无 X 帖。已合并（本地）/已构建（冒烟）/已发布（无）三状态如实区分。

## 7. 技术债状态

- TD-010：真机证据已齐（W1–W6 PASS），关闭待 GPT 桥接裁决，本周期未改其状态登记。
- TD-007（地形流式计时）：保持 OPEN（缺一档 VALID 计时证据，口径不变）。
- TD-049/TD-050：随 G15-A 逐级处理，A4 已关 LOAD GAP；命令层深校验仍 NOT PORTED（独立租约前置）。
- 本周期新发现并已修复：rhythmState 类型声明缺字段（无 TD 编号，L1 已关闭）。
- 51 个未推送二进制证据文件的灾备风险登记不变。

## 8. 下一周期计划

1. 桥接 #51/#52 送审与裁决（主线动作）：G15-A A4 验收、TD-010 关闭、A2 Windows 门；裁决 PASS 后进 2.3.0 发版门（版本标记、Release、预览同步、X 帖按既定结构）。
2. 推送通道：所有者重注册细粒度 PAT（仅 project-aether 仓 Contents 读写）后整仓快进推送集成线；推送前重跑删除计数门与分支同步检查。
3. 路线图下一候选（L2，先送 GPT 设计审查）：R11 资产拖拽导入（完整 M2→M16→M36 治理链）或 R10 诊断严重度过滤；R2 场景缩略图为低耦合备选。
4. movement-core WIP（master `94f612d`）送 GPT 审查后再定移植与否。
5. 仓库无 GitHub Actions CI：是否补最小 CI（typecheck+单测）属 L2（构建/发布面），随发版门一并送审，不自行添加。
