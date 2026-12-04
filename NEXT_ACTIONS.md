# NEXT_ACTIONS.md

更新：2026-12-04（Phase 4：M36 APPROVED 审查 #14；M38 IMPLEMENTED 待桥接裁决）

1. M38 已完成（0245fd2/8ac5539/1e53218）：docs/M38_REPORT.md 送桥接第 15 条裁决；PASS 后按 Phase 4 序进 M5（需所有者 Provider 凭据，凭据前 PARTIALLY VERIFIED）；PASS WITH ACTIONS/BLOCKED 按清单整改复审。**裁决前不启动 M5。**
2. M36 审查 #14 行动项已在前置段闭环（7454e33）：UV 意图/豁免/警告可见/哈希入阈值/TD-025·026·027 回归。
3. 神经 3D Provider（tripo/meshy）真实集成待所有者凭据：接入清单 docs/M36_PROVIDER_ONBOARDING.md，一键验收 tests/m36-provider-acceptance.mts（无凭据 BLOCKED 退出码 2）。M4 API Provider 同理（docs/M4_PROVIDER_ONBOARDING.md）。
4. 悬置：TD-019 flock-cli（NOT VERIFIED）、TD-010 Windows LockFileEx、TD-020/021/022/024（LOW）、TD-025 PARTIALLY CLOSED（QEM/真机视觉开放）、TD-028 Blender 真实执行待安装、TD-029 MTL 参数、TD-030 第三方 MCP/远程工具待端点；TD-026/027 已关闭。A 类待决（A3 凭据/A4 规划 LLM/A5 PC 配对/A6 Blender/A7 资产源/A8 发布分期）。

## 所有者指令（2026-12-04 17:23）：Phase 4 做完后存 GitHub 私人仓库

- 时机：P4 裁决通过（Phase 4 完成）后一次性执行，不提前。
- 方式：GitHub 连接器快照推送（本机 git 推送通道被代理拦：SSH 22/443 均断，HTTPS 推送无令牌通路）。新建私人仓库 zhonglike/project-aether，推全部文本文件（代码+文档+测试）；47 个二进制文件（证据截图 PNG + samples/agent-generated 3 张 webp，约 15MiB）快照推不了、留本地，推送时向所有者明示清单；本地完整 git 历史保留。
- 推送前复查：密钥扫描（2026-12-04 已扫：无 .env/密钥文件、无 sk-/ghp_ 模式命中）、文件清单重生成（manifest 排除 *.muse-github-snapshot-sync.json）、目标仓库确认为空/新建。
- 完成后回报仓库链接与快照提交 SHA，并把 sync 记录写到仓库同级 project-aether.muse-github-snapshot-sync.json。
