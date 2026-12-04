# NEXT_ACTIONS.md

更新：2026-12-04（Phase 4：M36 APPROVED 审查 #14；M38 实施中，前置段 7454e33 已提交）

1. M38 主体：@aether/external-tools（注册/四通道/任务/治理/安全）+ Core Host/后端/编辑器接线 + 真实本地工具 E2E；完成后 docs/M38_REPORT.md 送桥接裁决。**不启动 M5。**
2. M36 审查 #14 行动项已在前置段闭环（7454e33）：UV 意图/豁免/警告可见/哈希入阈值/TD-025·026·027 回归。
3. 神经 3D Provider（tripo/meshy）真实集成待所有者凭据：接入清单 docs/M36_PROVIDER_ONBOARDING.md，一键验收 tests/m36-provider-acceptance.mts（无凭据 BLOCKED 退出码 2）。M4 API Provider 同理（docs/M4_PROVIDER_ONBOARDING.md）。
4. 悬置：TD-019 flock-cli（NOT VERIFIED）、TD-010 Windows LockFileEx、TD-020/021/022（LOW）、TD-024 生成队列调度（LOW）、TD-025 LOD 顶点聚类、TD-026 质量套件大网格性能、TD-027 GLB 多 mesh/节点变换；A 类待决（A3 凭据/A4 规划 LLM/A5 PC 配对/A6 Blender/A7 资产源/A8 发布分期）。

## 所有者指令（2026-12-04 17:23）：Phase 4 做完后存 GitHub 私人仓库

- 时机：P4 裁决通过（Phase 4 完成）后一次性执行，不提前。
- 方式：GitHub 连接器快照推送（本机 git 推送通道被代理拦：SSH 22/443 均断，HTTPS 推送无令牌通路）。新建私人仓库 zhonglike/project-aether，推全部文本文件（代码+文档+测试）；47 个二进制文件（证据截图 PNG + samples/agent-generated 3 张 webp，约 15MiB）快照推不了、留本地，推送时向所有者明示清单；本地完整 git 历史保留。
- 推送前复查：密钥扫描（2026-12-04 已扫：无 .env/密钥文件、无 sk-/ghp_ 模式命中）、文件清单重生成（manifest 排除 *.muse-github-snapshot-sync.json）、目标仓库确认为空/新建。
- 完成后回报仓库链接与快照提交 SHA，并把 sync 记录写到仓库同级 project-aether.muse-github-snapshot-sync.json。
