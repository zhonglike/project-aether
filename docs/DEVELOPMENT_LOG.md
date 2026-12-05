
## 2026-12-05 — AI 创作指南 + 考试游戏（审查 #22 验证项目，自我狗食）

- 指南：`docs/AI_GAME_AUTHORING_GUIDE.md` 入口 + `docs/ai-authoring/` 00–10 章（10 为生成式 API 参考）；`capability-manifest.json` 由 `tools/generate-capability-manifest.mts` 从真实注册表/代码生成（46 命令、19 组件、64 脚本节点、80 后端路由、7 生成器），带 JSON schema 自校验与 `--check` 漂移检测；`tools/verify-agent-guide.mts` 校验指南内每个命令/节点/路由/错误码都存在于 manifest、链接与示例可运行。AGENTS.md/README（EN+zh）已链接（README 无内部编号）。
- 狗食修复（指南走不通即修代码或修指南）：GF-01 `game.getQuestStatus` 桥接返回形状（174b3dd，GUIDE-FIX-01）；GF-02 播放器 HUD 不显示脚本目标 + 场景名硬编码（174b3dd）；GF-06 碰撞修复 Y 轴分离致植被悬空/掩埋振荡（1351d86，GUIDE-FIX-02）；GF-07 NAV reach 修复移错实体（任务持有者而非目标）+ 修复规划丢弃巡逻点改写（dfde975，GUIDE-FIX-03）。GF-03/04/05/09 为文档化边界（npc.setBehavior 枚举、npcTalk 固定文案、资产 noFix 设计、NAV 可达≠控制器可走）；GF-08 为考试图设计教训（同帧事件覆盖胜利目标需守卫）。
- 考试游戏 Ember Vale（`docs/ai-authoring/examples/exam-adventure/`）：Stage A 后端 HTTP 全流程 15/15；Stage B 世界生成 138 实体、83 节点图、诊断修复 3 轮清零（24→0 错误）、60 项游玩断言全过（胜/负/存档/崩溃恢复）、商业 Web 构建 + 真实无头 Chrome 截图与 DOM 断言；Stage C 四类故障注入→检测→M0 授权修复→复测 27/27；Stage D 全新数据目录重开哈希一致、重建可复现哈希一致、胜利复现 18/18。自评分 85/100（SELF-SCORED，非独立通过；独立考试仍为未来工作）。证据 `docs/evidence/agent-guide/`。
- 边界不变：Windows/GPU/造化宿主 NOT VERIFIED；真实 Provider 与 NL→图 PARTIALLY VERIFIED；未推送、未发桥接。

- 2026-12-06 01:38 CST: bridge #27 (M27 report + P6 checkpoint request) was sent and GPT reply generated, but transcription is pending: device-browser route hit OpenAI IP block (20.2.248.241), cloud route reached the conversation but login card expired twice without user login. Next step: user logs in via secure card (cnzhong) or device-browser session recovers, then re-run read-only transcription of the #27 reply in conversation (6) https://chatgpt.com/c/6b13eb59-c330-83ee-877d-bec3aac83c9b — do NOT resend #27. M27 remains unapproved until verdict is transcribed and archived.
