# Platform Matrix — 平台支持矩阵

States: **SUPPORTED**（有真机证据：安装/启动/IPC/持久化/生命周期/编辑器/运行时/构建/安全全过）/ **EXPERIMENTAL**（可运行但证据不全或降级）/ **UNSUPPORTED**（未实现或已知不可用）。编译成功 ≠ SUPPORTED（审查 #22）。

| 平台 | 状态 | 证据与边界 |
|---|---|---|
| Linux (Ubuntu 24.04 x86_64) | SUPPORTED（待本轮回归复核） | 开发与全部自动化验证平台：锁（python-fcntl holder==writer）、WAL 恢复、IPC Unix socket、部署包 systemd。GPU 性能 NOT VERIFIED（SwiftShader 软件渲染）。 |
| Windows 10/11 x64 | EXPERIMENTAL | 所有者 PC 实测可运行但降级（2026-12-05 TRAE CN 报告）：IPC/锁/fsync/close_scene 修复进行中；TD-010 LockFileEx 助手已实现待真机验收（W1–W5 + 故障注入 + 接管）；真实安装/场景全链路/后端 pytest 待所有者 PC 证据。升 SUPPORTED 需真机全项通过。 |
| Web (browser, static player/editor preview) | EXPERIMENTAL | 在线预览可玩（zhonglike.tech/aether）；完整浏览器验证（多浏览器、真实 GPU、编辑器全功能经后端）待补。 |
| macOS | UNSUPPORTED | 未验证；代码路径以 POSIX 为主，锁/IPC 需单独验证后方可宣称。 |
| Android / iOS | UNSUPPORTED | 未实现（导出目标预留，见 M17 后续）。 |

维护规则：状态变更须附证据链接（测试报告/真机记录）；降级模式必须明示，不得以 EXPERIMENTAL 冒充 SUPPORTED。
