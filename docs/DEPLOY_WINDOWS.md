# 在 Windows 上部署 Project Aether

> English summary at the end of this document.

Aether 是本地优先（local-first）系统：一台 Windows 机器上跑两个部分——Python 后端（FastAPI + SQLite，并按场景拉起 Core Host 进程）与静态网页（编辑器 + Player，由部署包自带的 Node 静态服务器托管并代理 `/api`）。部署包在仓库 `deploy/windows/`，本文档说明安装、启停、服务模式、更新、安全、排障与真机验证清单。

> **状态说明（重要）**：本部署包是脚本式部署（PowerShell），**不是 NSIS/MSI 安装器**（正式安装器不在本包范围内）。脚本已做静态审查（开发机无 PowerShell 解析器），**尚未在真实 Windows PC 上验证**；真实安装/启动/服务行为须按文末清单在你的机器上逐项验证。场景 Core Host 的进程间通信与 Windows 文件锁行为同样待真机验证——在验证通过前，并发导出/目录分配路径保持 fail-closed（宁可拒绝也不无锁写入），本包不构成「Windows 并发安全」的证明。

## 前置条件

- Windows 10（1803+）或 Windows 11，64 位。
- Windows PowerShell 5.1+（系统自带）或 PowerShell 7。
- Node.js 20+（https://nodejs.org/en/download ，选 LTS）。
- Python 3.11+（https://www.python.org/downloads/windows/ ；安装时勾选 py launcher，或「Add python.exe to PATH」）。
- Git（https://git-scm.com/download/win ；仅 git 方式更新需要）。
- 磁盘：仓库 + 依赖约 2GB 起，数据目录随项目增长另算。内存建议 4GB+（构建时 Vite 较吃内存）。
- 安装路径尽量短（如 `C:\aether`）：`node_modules` 路径很深，长路径可能触发 Windows 路径长度问题（见排障）。

缺 Node/Python 时安装脚本会停下并给出下载链接，**不会静默安装系统软件**；加 `-InstallDeps` 才是显式同意用 winget 自动安装。

## 安装（三步）

```powershell
git clone https://github.com/zhonglike/project-aether.git
cd project-aether
powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1
```

先看会发生什么、不真正执行：

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1 -DryRun
```

常用参数：`-InstallDeps`（缺依赖时用 winget 安装 Node/Python/Git）、`-NoStart`（只安装不自动启动）、`-InstallDir <路径>`（指定安装目录，默认脚本所在仓库根）。

执行策略：上面命令里的 `-ExecutionPolicy Bypass` 只对这一次调用生效，推荐。想一劳永逸可运行一次 `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`。

安装脚本是幂等的：重复运行会更新依赖与构建、保留已有 `.env` 与数据目录。安装完成后自动启动（除非 `-NoStart`）：

- 编辑器：`http://127.0.0.1:8080/`
- Player：`http://127.0.0.1:8080/player/`
- 后端健康检查：`http://127.0.0.1:8000/api/health`

## 启停与状态

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\start.ps1    # 启动
powershell -ExecutionPolicy Bypass -File deploy\windows\stop.ps1     # 停止
powershell -ExecutionPolicy Bypass -File deploy\windows\status.ps1   # 状态
```

- `start.ps1` 先跑启动更新检查（见下节），再以后台进程启动后端与 Web 服务器，PID 文件在 `data\run\`，日志在 `data\logs\`（`backend.out.log` / `backend.err.log` / `web.out.log` / `web.err.log` / `update-check.log`）。已在运行时重复执行只会报告状态、不会重复启动。
- `stop.ps1` 按 PID 文件终止进程树并确认端口释放；后端崩溃后若有 Core Host 残留占锁，加 `-ForceHosts` 一并清理本安装目录的 Core Host 进程。
- `status.ps1` 报告 PID、监听端口、健康检查、上次更新检查结果、计划任务状态与日志尾部。
- 两个进程都默认只绑 `127.0.0.1`（`.env` 里 `AETHER_BACKEND_HOST` / `AETHER_WEB_HOST`）。

## 启动更新检查（每次启动必跑）

所有者规则：**引擎每次启动都必须检查 GitHub 上是否有新版本，并告诉使用者；可以不更新，但检查不能省。** Windows 部署同样执行：

1. `start.ps1`（含服务模式的每次拉起）在启动服务前运行 `aether update-check`，输出直接显示，离线/失败时输出「检查已跳过」且不阻塞启动。
2. 手动/AI 启动：任何人（包括 AI Agent）手动启动引擎前，运行 `start.ps1` 即可（检查已内置）；或单独运行 `node_modules\.bin\tsx.cmd tools\cli\src\cli.ts update-check --project . --data-dir data`。有新版本时把版本与链接告诉使用者。**AI Agent 不得未经使用者批准自动更新。**
3. 编辑器：检查结果写入 `data\update-status.json`，后端 `GET /api/update-status` 提供给编辑器；有新版本时编辑器顶部出现可忽略的提示条。

检查逻辑：本地版本对比 GitHub 最新 Release 标签，并对比 main 分支最新提交时间（没有新 Release 但 main 有新提交也会提示）。5 秒超时，失败退出码恒为 0。

## 服务模式（登录自启）

默认用 Windows 计划任务（无需管理员、无需额外下载）：

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1          # 注册（当前用户登录时启动）
powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1 -StartNow # 注册并立即启动
powershell -ExecutionPolicy Bypass -File deploy\windows\uninstall-service.ps1        # 移除并停机
```

任务以当前用户身份运行 `start.ps1 -Foreground`：监督进程在后端/Web 退出时自动重启（5 分钟内最多 10 次，之后停监督并等你看日志），任务本身失败时由任务计划程序按 1 分钟间隔重试 3 次。

替代方案（文档说明、未自动化）：用 NSSM（https://nssm.cc）把同一命令注册为真正的 Windows 服务：`nssm install ProjectAether powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<安装目录>\deploy\windows\start.ps1" -Foreground`。服务账户需对安装目录与数据目录有读写权限；NSSM 的 stdout/stderr 重定向建议指向 `data\logs\`。

## 更新

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\update.ps1                  # 更新到最新 main
powershell -ExecutionPolicy Bypass -File deploy\windows\update.ps1 -Release v0.1.0-p4
powershell -ExecutionPolicy Bypass -File deploy\windows\update.ps1 -DryRun          # 只看计划
```

流程：跑更新检查 → 把当前 HEAD 记入 `data\rollback-points.txt`（回滚点）→ 停机 → 拉取 → 重装依赖、重建编辑器与 Player → 启动 → 健康检查。数据目录与 `.env` 不动。

回滚（更新后异常时）：

```powershell
git checkout <回滚点SHA>
powershell -ExecutionPolicy Bypass -File deploy\windows\update.ps1 -NoPull
```

非 git 安装（zip 解压）：`update.ps1` 会停下并给出手动步骤——下载新 Release zip、停机、覆盖解压（保留 `.env` 与 `data`）、`update.ps1 -NoPull` 重建。

## 安全说明（重要）

- 默认一切只绑 `127.0.0.1`：后端 8000、Web 8080。先在本机使用。
- 引擎是单写者本地优先设计，**尚无多用户账号体系**。`.env` 里 `AETHER_DEV=1` 时编辑器通过 `/api/dev/session` 取得 API token——等于「能打开页面的人就是所有者」。**绝不能把 dev 模式直接暴露到公网。**
- 要远程访问，二选一：
  1. 网络层隔离：Tailscale/WireGuard、SSH 隧道、仅局域网（推荐，零额外配置）。
  2. 反向代理前置 TLS + 认证：用 IIS/nginx/Caddy 把 443 代理到 `127.0.0.1:8080`，启用证书与认证（Basic/OAuth/SSO）；通过认证的人拥有完整所有者权限，请知悉。不要直接把 `.env` 的 HOST 改成 `0.0.0.0` 裸奔。
- 备份：`AETHER_DATA_DIR`（默认安装目录下 `data\`）包含全部项目/场景/资产/WAL，定期备份这个目录。若在 `.env` 里设置了 `AETHER_ACTOR_TOKENS`，该文件含密钥，用 `icacls .env /inheritance:r /grant:r "$env:USERNAME:(R,W)"` 收紧权限。

## 排障

| 现象 | 检查 |
| --- | --- |
| 脚本被执行策略拦截 | 用 `powershell -ExecutionPolicy Bypass -File ...` 运行；或 `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |
| 后端起不来 | 看 `data\logs\backend.err.log`；常见：venv 没装好（重跑 install.ps1）、8000 端口被占（`Get-NetTCPConnection -LocalPort 8000`） |
| 编辑器白屏/连不上后端 | `curl http://127.0.0.1:8000/api/health`；看 `data\logs\web.err.log`；确认 `apps\editor\dist\index.html` 存在（不存在就重跑 install.ps1） |
| `python` 打开 Microsoft Store | Store 占位程序：改装 python.org 版本并确认 `py -3 --version` 可用 |
| pnpm 安装卡住/文件被锁 | 杀毒软件实时扫描 `node_modules` 常见；把安装目录加入杀毒排除项后重试；构建失败先看脚本输出的命令尾部 |
| 路径太长/文件名过长 | 把仓库放到短路径（如 `C:\aether`）；或以管理员运行 `New-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name "LongPathsEnabled" -Value 1 -PropertyType DWORD -Force` 后重启 |
| 场景打开失败/Core Host 无响应 | 看 `data\logs\backend.err.log` 与场景目录下 `core-host.json`；先 `stop.ps1 -ForceHosts` 清理残留宿主再 `start.ps1`；若仍失败，把日志留存并回报——Windows 进程间通信属待真机验证项（见清单第 6 项） |
| 更新检查总是「已跳过」 | 机器能否访问 `api.github.com`（代理/防火墙）；离线跳过是设计行为，不影响使用 |

## 真机验证清单（请在你的 Windows PC 上逐项跑并回报）

开发环境没有 Windows 机器，以下项目全部待你的 PC 验证。建议按序执行并记录每项结果（成功/失败+日志尾部）：

1. **脚本解析**：`powershell -NoProfile -Command "[System.Management.Automation.Language.Parser]::ParseFile('deploy\windows\install.ps1',[ref]`$null,[ref]`$null)"`（对其余 .ps1 同样）——无报错即语法通过；或直接跑第 2 项，解析错误会当场暴露。
2. **DryRun**：`install.ps1 -DryRun` 输出 9 步计划且不改动系统。
3. **安装**：`install.ps1` 全程完成（pnpm install、双构建、venv、.env、数据目录）；记录耗时与任何报错。
4. **启动与健康**：`start.ps1` 输出更新检查结果；`status.ps1` 显示 backend/web 均 healthy；浏览器打开编辑器与 Player 正常。
5. **更新检查**：`data\update-status.json` 存在且字段完整；断网时重跑 `start.ps1` 输出「已跳过」且仍能启动。
6. **场景全链路（关键门）**：编辑器新建项目→新建场景→打开场景（Core Host 拉起）→放一个物体→Undo/Redo→保存→关闭→重开场景状态一致。任一步失败即停下留存 `data\logs\` 与场景目录文件回报。
7. **停止**：`stop.ps1` 后端口 8000/8080 释放、`status.ps1` 显示 stopped。
8. **服务模式**：`install-service.ps1 -StartNow` 后引擎起来；注销/重新登录后自动启动；`uninstall-service.ps1` 后任务消失且引擎停机。
9. **更新**：`update.ps1 -DryRun` 计划正确；`update.ps1` 真更新后健康检查通过；`data\rollback-points.txt` 有记录。
10. **回滚演练**：按回滚点 SHA 执行回滚命令，引擎恢复可用。

验证结果请回报给 Muse：哪项通过、哪项失败（附日志）。第 6 项（场景 IPC）与文件锁并发行为是 Windows 支持等级的决定项——通过前，Windows 部署状态记为「脚本已交付、真机验证中」。

## English summary

Project Aether deploys on Windows as a Python backend (FastAPI + SQLite, spawning per-scene Core Host processes) plus a dependency-free Node static server (`deploy/windows/serve.mjs`) for the editor/player with an `/api` proxy. Install with `git clone` + `powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1` (idempotent; `-DryRun` previews; missing Node/Python stop with download links unless `-InstallDeps` opts in to winget). `start.ps1` runs the mandatory startup update check (GitHub release + main commits; offline never blocks startup), then starts backend + web server with PID files and logs under `data\`. Service mode is a per-user Scheduled Task (`install-service.ps1`, supervised restarts; NSSM documented as an alternative). `update.ps1` records a rollback point, pulls, rebuilds, restarts, and health-checks. Everything binds `127.0.0.1` by default; the engine is single-writer local-first with no multi-user auth yet — keep it on localhost/VPN, or put TLS + authentication in front before any public exposure. Honest boundaries: this is a script-based package, not an NSIS/MSI installer; it has not yet been verified on a real Windows PC (run the checklist above, especially the scene-open IPC gate); Windows file-lock concurrency stays fail-closed until verified on real hardware.
