# 2.3.0 发版门统一审查清单（2026-12-17，桥接 #52 准入）

状态：发版门审查中。**准入 ≠ 发布批准**；最终发布须桥接 #53 裁决 +
所有者边界（细粒度 PAT 推送、两项许可追认）。集成线 tip 见 git log，
领先远程 92+ 提交，未推送、未打 tag、未发布。

发版策略（#52 定版）：TS 唯一默认运行/导出路径；native 可选
EXPERIMENTAL、未接线、永不默认/自动启用；Rust 独立租约 NOT APPROVED。

## 一、模块状态（逐项证据）

| 模块 | 裁决 | 报告/证据 | 成熟度边界 |
|---|---|---|---|
| 版本管理 | #30 PASS WITH ACTIONS | docs/M18_REPORT.md, docs/evidence/m18/ | 软件路径 VERIFIED |
| 灾备恢复 | #31 PASS WITH ACTIONS | docs/M28_REPORT.md, docs/evidence/m28/ | 软件路径 VERIFIED；快照全拷贝/跨场景原子恢复 OPEN |
| 骨骼动画 | #32 PASS WITH ACTIONS | docs/G3_REPORT.md, docs/evidence/g3/ | 软件路径 VERIFIED；GPU NOT VERIFIED |
| 2D 管线 | #33 PASS WITH ACTIONS | docs/G2_REPORT.md, docs/evidence/g2/ | 软件路径 VERIFIED |
| RPG | #35 PASS WITH ACTIONS | docs/G1_REPORT.md, docs/evidence/g1/ | 软件路径 VERIFIED |
| 卡牌对战 | #37 PASS WITH ACTIONS | docs/G4_REPORT.md, docs/evidence/g4/ | 单机 VERIFIED；竞技 LAN 集成验证、公网 NOT VERIFIED |
| Agent 集成 (MCP) | #39 PASS WITH ACTIONS | docs/G14_REPORT.md, docs/evidence/g14/ | PARTIALLY VERIFIED（DSH 实连 91/100；Codex/Claude Code 登录墙 NOT VERIFIED） |
| 竞速 | #40/#41 PASS WITH ACTIONS | docs/G5_REPORT.md, docs/evidence/g5/ | 软件路径 VERIFIED；恢复连续性同构建同平台限定 |
| RTS/塔防 | #43 PASS WITH ACTIONS | docs/G8_REPORT.md, docs/evidence/g8/ | 单机 VERIFIED；300 敌人 PARTIAL；竞技 NOT VERIFIED |
| 体素流式 | #44 PASS WITH ACTIONS | docs/G6_REPORT.md, docs/evidence/g6/ | 单机 VERIFIED；性能计时 PARTIAL（TD-007 OPEN）；竞技 NOT VERIFIED |
| 自研反作弊 | #45 PASS WITH ACTIONS | docs/G13_REPORT.md, docs/evidence/g13/ | Core 软件路径 VERIFIED；Detection PARTIAL（合成指标不外推）；公网竞技 NOT VERIFIED |
| 音乐节奏 | #46 PASS WITH ACTIONS | docs/G10_REPORT.md, docs/evidence/g10/ | 单机 VERIFIED；联网竞技 NOT VERIFIED；性能基线 CONTAMINATED |
| 原生内核基础 | #47–#52 逐级 PASS WITH ACTIONS | docs/G15A_A1..A5_REPORT.md, docs/evidence/g15a*/ | EXPERIMENTAL 可选未接线；GPU/窗口/输入/音频/Android NOT VERIFIED；命令层深校验 NOT PORTED |
| UI Studio | 既有状态如实登记 | PROJECT_STATE.md / TASK_LEDGER.md | 未在本版本单独送审；不借其他模块证据升级 |

## 二、跨运行时一致性

- TS/Rust 权威金标逐字一致（A2 96/96、A4 加载 37/37、熵 t015–t020）；
  checkpoint 双向兼容 A2 出口达成；三切片全流程终局哈希连续（A5）。
- Rapier 跨版本容差对等（R-04 ACCEPTED WITH BOUNDARY/OPEN，非逐位）。
- 单写者：TS Core Host 唯一权威；native 经 M0 提交，租约未批准。

## 三、平台边界

Linux SUPPORTED（宿主功能，GPU NOT VERIFIED）；Web EXPERIMENTAL；
Windows EXPERIMENTAL（TD-010 限定 CLOSED，authority flock oxcl-fallback、
F2/F6 PARTIAL OPEN）；Android EXPERIMENTAL（APK 构建 NOT VERIFIED）；
macOS/iOS UNSUPPORTED。详见 docs/PLATFORM_MATRIX.md。

## 四、许可证与资产来源

- 项目 Apache-2.0。两项依赖许可 PENDING OWNER：Apache-2.0 WITH
  LLVM-exception 允许集（47 crate）、self_cell SPDX OR 选举
  （docs/evidence/g15a-a4/CAPABILITY_STATUS.md）。追认前对外许可声明不改、
  vendor tarball 不公开分发。
- 资产治理：隔离区未核验资产禁止商业导出（M16 四层判定）；样本资产
  来源见各模块报告。

## 五、回归与包完整性

见本文件附录（2026-12-17 回归扫掠实测后填入）。manifest --check 与
指南验证须干净；预览构建 --base=./ 本地验证，不部署。

## 六、NOT VERIFIED 总表（不得宣传为已验证）

GPU 渲染与 1080p 帧性能、真实窗口、真实输入/音频设备、Android 真机、
Windows 全平台等价、F2 跨机远程拒绝、F6 睡眠恢复、公网竞技、
G6/G8/G10 竞技集成、命令层深校验对等、Rust 独立租约、MiSans 集成、
WASM stdio 字节级写入、原生 VN 呈现层、TD-007 有效计时档。

## 七、发版前置（红项）

1. 细粒度 PAT 落地 → 整线推送（删除门核查）— 所有者。
2. 两项许可追认 — 所有者。
3. 桥接 #53 最终发版裁决 — GPT。
4. TD-051 测试债务如实列示（不阻断与否由 #53 裁定）。
5. 版本号 2.2.0→2.3.0 提升与 tag — 裁决后执行，本审查不预先改。

## 附录：2026-12-17 回归扫掠实测

顺序执行、TMPDIR=工作区 .tmp、每套 600s 超时。全部 exit 0、0 失败；
已知 flake 类（vitest RPC / rhythm-session 超时）本次未出现（TD-051
仍 OPEN，不以单次全绿关闭）。

| 套件 | 结果 |
|---|---|
| engine-core | 550/550 |
| visual-novel | 42/42 |
| rhythm / anticheat / voxel / rts / racing | 11/11、28/28、21/21、21/21、18/18 |
| cards / rpg / two-d / animation | 6/6、11/11、28/28、18/18 |
| mcp-server / localization | 23/23、18/18 |
| Vitest 合计 | 795/795（47 文件） |
| manifest --check | OK：117 命令/34 组件/64 节点/122 路由 |
| 指南验证 | OK：28 文件 |
| native cargo test --workspace --offline | 255/0（54 二进制） |

预览构建（本地，未部署）：apps/editor `vite build --base=./` exit 0，
产物 11 文件 9.5M，index.html 资源引用为相对路径 `./assets/…`，
全文件 SHA-256 清单聚合哈希
`eb96a366e519f5f15305b96a801e54b27261273fb9f84eb4b95a19e82fd65435`。
版本号现为 2.2.0（根/apps/packages 一致），2.3.0 提升待 #53 裁决后
统一执行，不预先改、不打 tag。
