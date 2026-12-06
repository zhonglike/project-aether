# Platform Matrix — 平台支持矩阵

States: **SUPPORTED**（有真机证据：安装/启动/IPC/文件系统/持久化/生命周期/编辑器/运行时/资产/构建/安全全过）/ **EXPERIMENTAL**（可运行但证据不全或降级）/ **UNSUPPORTED**（未实现或已知不可用）。编译成功 ≠ SUPPORTED（审查 #22）。验收十域：install/start、IPC、filesystem、persistence（WAL/fsync/recovery）、lifecycle、editor、runtime、assets、build、security。

| 平台 | 状态 | 证据与边界 |
|---|---|---|
| Linux (Ubuntu 24.04 x86_64) | **SUPPORTED** | 本轮全域复核通过（2026-12-05，见下表与 docs/evidence/m17-linux/）：单写者锁（python-fcntl holder==writer）、WAL 恢复、IPC Unix socket、部署包 systemd。**GPU 性能 NOT VERIFIED**（SwiftShader 软件渲染）——SUPPORTED 指功能平台行为，不含 GPU 帧率宣称。其他发行版/架构未单独验证。 |
| Windows 10/11 x64 | EXPERIMENTAL | 所有者 PC 实测可运行但降级（2026-12-05 TRAE CN 报告）：IPC/锁/fsync/close_scene 修复已完成并在 Linux 回归（docs/WINDOWS_REMEDIATION_REPORT.md）；TD-010 LockFileEx 助手已实现待真机验收（W1–W6 + 故障注入 + 接管）；真实安装/场景全链路/后端 pytest 待所有者 PC 证据（报告 §10 清单）。升 SUPPORTED 需真机全项通过。 |
| Web (browser, static player/editor) | EXPERIMENTAL | 真浏览器功能证据齐全（2026-12-05，见下表与 docs/evidence/m17-web/：生产编辑器加载、哈希校验的撤销/重做、实时预览游玩、导出游戏在无后端静态服务器上完成任务）。**未升 SUPPORTED 的原因**：SUPPORTED 按定义需真机证据；本轮为无头 Chromium + SwiftShader 软件渲染，非真实 GPU 硬件，且仅单一浏览器引擎（Firefox/Safari 未测）。真实 GPU 渲染与帧率 NOT VERIFIED。 |
| macOS | UNSUPPORTED | 未验证；代码路径以 POSIX 为主，锁/IPC 需在真实 macOS 硬件上单独验证后方可宣称（无 mac 硬件可测）。 |
| Android | EXPERIMENTAL | VN/网页导出可生成完整 Android 封装工程（Kotlin WebView 全屏外壳、网页构建离线打包进 assets、存档经 WebView localStorage 持久化；`tools/vn-export.mts --platform android`）。结构与打包载荷由自动测试验证（tests/e2e-vn-export.mts：工程文件齐全、MainActivity 载荷路径、assets 含 VN 构建）。**APK 构建 NOT VERIFIED**：生成环境无 Android SDK/JDK，未产出 APK；发布者须按工程 README 在有 SDK 的机器上 `./gradlew assembleDebug` 并真机运行后方可宣称 APK 可用。引擎宿主（编辑器/后端）不在 Android 上运行，本行仅指导出游戏的封装目标。 |
| iOS | UNSUPPORTED | 未实现（无 iOS 运行时/封装目标）。 |

## Linux 十域证据（2026-12-05 复核，docs/evidence/m17-linux/）

| 域 | 结果 | 证据 |
|---|---|---|
| install/start | PASS | 钉版后端启动并服务；生产构建（player/editor）成功；typecheck exit 0；Ubuntu 部署包 `deploy/ubuntu/` |
| IPC | PASS | Unix socket 默认传输；core-host transport 测试 + 后端 IPC-transport pytest（回环限制、旧令牌拒绝） |
| filesystem | PASS | LOCK-T06（tmpfs 可用、不可写目录干净失败）、LOCK-T09（写失败拒提交、修订不变） |
| persistence | PASS | WAL 套件 30/30；fsync 耐久测试；IT-01 真实 SIGKILL → WAL 恢复哈希一致、epoch+1；LOCK-T02/T14–T20 接管/栅栏矩阵 |
| lifecycle | PASS | 后端重启重连同一权威（无双写者）pytest；预览崩溃矩阵（真实 worker 退出→检查点恢复）24/24 |
| editor | PASS | 生产编辑器真浏览器驱动（docs/evidence/m17-web/：场景加载、UI 撤销/重做哈希校验） |
| runtime | PASS | 预览游玩 + 导出游戏游玩（Web 证据）；runtime 包全量回归绿 |
| assets | PASS | 资产管线/资产库全量回归绿；导出包自包含（Web 证据） |
| build | PASS | 生产构建 + typecheck exit 0 + 导出 PACKAGE_VERIFIED |
| security | PASS | 单写者锁 + 栅栏 epoch + 权限撤销跨接管存活（LOCK-T12）；IPC 令牌认证；导出包凭据扫描干净 |

## Web 十域证据（2026-12-05，docs/evidence/m17-web/，全部 SwiftShader 软件渲染）

| 域 | 结果 | 证据 |
|---|---|---|
| install/start | PASS | 后端启动；生产编辑器 dist 静态托管加载 |
| IPC | N/A（已说明） | Web 交付无 IPC 通道：编辑器↔后端为 HTTP/JSON；导出游戏无后端依赖（杀后端后游玩验证） |
| filesystem | PASS | 浏览器沙箱；玩家存档写 localStorage（实测） |
| persistence | PASS | 场景关/重开哈希一致；编辑器刷新恢复场景 |
| lifecycle | PASS | 杀后端后导出游戏仍可加载游玩；编辑器重载恢复 |
| editor | PASS | 生产编辑器加载场景；entity.create→撤销→重做哈希校验（API 与 UI 按钮双路） |
| runtime | PASS | 预览 Worker 游玩（拉杆开门、任务完成）；导出游戏键盘输入驱动 + 任务 0/1→1/1 |
| assets | PASS（范围注明） | 导出包自包含；证据场景为图元网格，外部资产打包见 M8 证据 |
| build | PASS | API 导出成功，状态达 PACKAGE_VERIFIED |
| security | PASS | 导出包无后端凭据/URL（模式扫描零命中、相对路径）；游玩期间零外部请求 |

维护规则：状态变更须附证据链接（测试报告/真机记录）；降级模式必须明示，不得以 EXPERIMENTAL 冒充 SUPPORTED。

## 视觉小说导出（2.2.0，2026-12-07）

| 目标 | 状态 | 证据与边界 |
|---|---|---|
| HTML/Web（静态服务器） | VERIFIED（样本范围） | 导出包在无头 Chrome 中从静态服务器完成 标题→选项→结局 通关（tests/e2e-vn-export.mts PASS）；经典脚本单文件束 + 剧情数据内联，无后端依赖。 |
| HTML/Web（file:// 本地文件） | VERIFIED（样本范围） | 同一导出包经 file:// 直接打开完成通关（同上 E2E）；存档走 localStorage（file:// 下可用性依浏览器而定，失败时静默降级不崩溃）。 |
| Windows 便携包 | EXPERIMENTAL | 结构验证通过（启动器 .bat + launch.html + VN 网页载荷 + NOT VERIFIED 说明文件）；**真实 Windows 运行 NOT VERIFIED**（Linux 上制备，与 M8 windows-portable 同口径）。 |
| Android 封装工程 | EXPERIMENTAL | 工程结构与 assets 载荷验证通过；**APK 构建 NOT VERIFIED**（无 Android SDK，未产出 APK；构建步骤见工程 README）。 |

## 联机（M34，2026-12-05）

| 平台 | 联机状态 | 证据与边界 |
|---|---|---|
| Linux (Ubuntu 24.04 x86_64) | VERIFIED（localhost/LAN 范围） | 多进程 E2E（真 Core Host + 2 TCP 客户端进程 + WS 客户端：合作通关、吊销、宿主 SIGKILL 恢复 epoch+1、客户端崩溃恰好一次、洪泛遏制）PASS；压力 8/16 客户端 ack p95 32/64ms、tick p95 1/3ms、0 断线；浏览器 E2E（面板+玩家加入）PASS。证据 `docs/evidence/m34/`，报告 docs/M34_REPORT.md。NAT 穿透/TLS 不在范围；LAN 真实延迟/丢包未单独验证。 |
| Web (browser player) | EXPERIMENTAL（加入已验证） | 无头 Chromium 加入 WS 会话、服务器任务 HUD、远程化身渲染 PASS（SwiftShader 标注）。浏览器不能做主机（无法监听），主机必须是运行中的 Core Host。真实 GPU/多浏览器证据待补。 |
| Windows 10/11 x64 | EXPERIMENTAL | TCP/WS 传输基于 Node net（平台中立，遵循 M17 TCP 经验：默认回环、LAN 显式绑定），但无真实 Windows 联机运行证据；TD-010 LockFileEx 仍 NOT VERIFIED，Windows 权威宣称继续受其门控。 |
| macOS / Android / iOS | UNSUPPORTED | 未实现/未验证（不变）。 |

M34 裁决边界（审查 #24 PASS WITH ACTIONS，2026-12-05，A25-01）：M34 已验证范围仅为 localhost/LAN 权威合作联机。以下未实现/未验证，不得宣传为已支持：公网匹配、NAT 穿透、TLS、竞技模式、FPS 命中回溯、每玩家独立背包（不在原 M34 范围）、Windows 真机联机（TD-010 继续跟踪、不关闭）。20Hz 模拟标记为合作基线，不得沿用为竞技 FPS 结论；竞技扩展另建 M39/M40 设计，不得塞回 M34 冒充已完成。审查存档：`docs/reviews/BR_FPS_REVIEW_BRIDGE_024_025.md`。

## 插件（M27，2026-12-05）

| 平台 | 插件状态 | 证据与边界 |
|---|---|---|
| Linux (Ubuntu 24.04 x86_64) | VERIFIED（本地沙箱范围） | 子进程沙箱（Node --permission + 模块白名单守卫）、权限门默认拒绝、撤销线性化（WAL epoch 证明）、安全矩阵 M27-T20..T32 + 架构断言 T50..T54、浏览器 E2E 32 项 PASS。证据 `docs/evidence/m27/`，报告 docs/M27_REPORT.md。沙箱为进程级隔离，非内核/容器隔离（深度加固属 M29）。 |
| Windows 10/11 x64 | NOT VERIFIED | 沙箱依赖 Node 权限模型与子进程（平台中立设计），但无真实 Windows 运行证据；路径守卫含 Windows 设备名/盘符拒绝（单元测试覆盖），真机验收待所有者 PC。 |
| Web (browser player) / 导出玩家 | 插件节点 NOT VERIFIED（明确拒绝） | 无宿主桥的运行时（导出玩家、预览 Worker）以 `UNSUPPORTED_NODE` 诊断拒绝插件节点类型；插件节点仅在宿主附着运行时执行（Core Host 服务、带扩展的 GameRuntime）。预览 Worker 桥接为后续工作。 |
| macOS / Android / iOS | UNSUPPORTED | 未实现/未验证（不变）。 |

M27 范围边界（审查 #26 批准）：仅本地插件——无市场、无托管、无自动更新、无付费服务；原生/二进制插件不支持。审查 #27 待送，M27 未自批。
