# P4 检查点裁决（桥接第 17 条）— ChatGPT 裁决存档

日期：2026-12-04 18:18 CST。对话「AI游戏引擎功能规划 (4)」。ChatGPT 声明：依据提交的报告及证据摘要裁决，未直接访问本地仓库或亲自执行测试；批准不等于独立复跑全部 528 项测试。

## 正式裁决

**M5 PASS WITH ACTIONS；P4 PASS WITH ACTIONS；Phase 4 正式收官；批准进入 Phase 5**，但须先完成 GitHub 私人仓库（zhonglike/project-aether）一次性存储与恢复验证，再启动 M26。

## M5 验收（PASS WITH ACTIONS）

PASS：World Blueprint、生成执行器、资产治理、M13 质量闭环、M14 玩法集成、Runtime 实玩、保存恢复、编辑器与预览、自动化回归。PASS WITH ACTIONS：规划层（规则规划器已验证、真实 LLM 未验证）。认可三个设计：规划执行分离、整世界事务提交、生成后质量闭环。保留行动项：LLM 规划 PARTIALLY VERIFIED；TD-032 交 M26 建基线（区分规划/生成/提交/资产耗时）；IPC 超时 502 语义与长操作预算持续回归；Agent 通道验证不泛化为所有 Provider；审查 #15 约束（脚本哈希强制/许可三状态/TD-024）不得放松。

## P4 总体（PASS WITH ACTIONS，Phase 4 收官）

最终状态：M16 APPROVED、M4 APPROVED、M36 APPROVED、M38 APPROVED、M5 PASS WITH ACTIONS。P4 通过不代表技术债关闭。未验证边界保留：M4 API/M36 神经 3D/M5 LLM 规划/M14 NL/M13 LLM 解释 PARTIALLY VERIFIED；TD-028/030 PARTIALLY VERIFIED；GPU NOT VERIFIED；TD-010 Windows LockFileEx NOT VERIFIED（HIGH，M8 门控重点，不得降级绕过）；TD-019 NOT VERIFIED。不得以降低状态/删除失败记录/扩大豁免宣称债务关闭。

## GitHub 存储前置条件（M26 启动前必须完成）

检查工作区与未提交变更；密钥扫描（禁止提交秘密）；排除缓存/临时文件/不必要构建产物；存储源码/配置/文档/测试/迁移及必要证据；确认 Private；提交/分支/标签可恢复；从远程重新克隆验证关键构建/测试/文档。未经所有者另行授权不得更改可见性或公开发布。提交存储与恢复验证报告之前不得启动 M26。

## Phase 5 开工授权（固定顺序）

GitHub 存储与恢复验证 → M26 Performance Lab（TD-032/020/021/007；可复现基准：冷热启动、CPU/GPU/内存/帧时间、P50/P95/P99、场景规模扩展曲线、世界生成各阶段耗时；SwiftShader 不得冒充 GPU 证据）→ M32 QA Lab（TD-011/012/014/016/017+M13 检测核扩展）→ M8 Build & Export（含 M8-FX；TD-010 高风险边界，未验证平台不标 VERIFIED）→ M17 Multi-Platform（平台矩阵逐项验证）。治理：不得跳过、不得并行启动后续主模块、每模块完成提交桥接裁决、保留失败记录与未验证边界；凭据/花钱/PC 配对/公开发布/删数据仍归所有者；P4 通过不构成例外事项授权。

## Muse 处置（2026-12-04）

接受裁决。立即执行 GitHub 私人仓库存储（所有者指令+裁决前置条件）：密钥扫描→快照清单→建私人仓库→快照推送→恢复验证（连接器回读校验+可见性确认；快照不含本地 git 历史，完整历史本地保留）→写同步记录→向所有者与桥接报告。存储验证通过后启动 M26。
