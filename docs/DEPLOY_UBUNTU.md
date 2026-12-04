# 在 Ubuntu 服务器上部署 Project Aether

> English summary at the end of this document.

Aether 是本地优先（local-first）系统：一台 Ubuntu 机器上跑两个常驻部分——Python 后端（FastAPI + SQLite，并按场景拉起 Core Host 进程）与静态网页（编辑器 + Player）。部署包在仓库 `deploy/ubuntu/`，本文档说明安装、启停、更新、安全与排障。

## 前置条件

- Ubuntu 22.04 / 24.04（x86_64 或 arm64），root 或 sudo 权限。
- 能访问外网（安装 Node/pnpm/Python 依赖与克隆仓库需要；运行期更新检查需要访问 GitHub API，离线时自动跳过、不影响启动）。
- 磁盘：仓库 + 依赖约 2GB 起，数据目录随项目增长另算。
- 内存：建议 2GB 以上（构建时 Vite 较吃内存）。

安装脚本会自动处理 Node 20+、pnpm、Python 3.11+ venv，缺什么补什么。

## 安装（三条命令）

```bash
git clone https://github.com/zhonglike/project-aether.git
cd project-aether
sudo bash deploy/ubuntu/install.sh
```

想先看会发生什么、不真正执行：

```bash
sudo bash deploy/ubuntu/install.sh --dry-run
```

安装脚本是幂等的：重复运行会更新已有检出、保留 `.env` 与数据目录。常用参数：`--dir /opt/aether`（安装目录，默认 `/opt/aether`）、`--user aether`（服务用户）、`--skip-nginx`、`--no-start`。

安装完成后：

- 编辑器：`http://127.0.0.1:8080/`（nginx，默认只绑本机）
- Player：`http://127.0.0.1:8080/player/`
- 后端健康检查：`http://127.0.0.1:8000/api/health`

## 启停与日志

```bash
sudo systemctl start aether-backend     # 启动（host 前置单元随之运行）
sudo systemctl stop aether-backend      # 停止
sudo systemctl restart aether-backend   # 重启
systemctl status aether-backend         # 状态
journalctl -u aether-backend -f         # 后端日志
journalctl -u aether-host -n 20         # 启动更新检查日志
```

两个 systemd 单元：

- `aether-host.service`：oneshot 前置单元。Core Host 进程由后端按场景拉起（每场景单写者权威），没有常驻 host 守护进程；这个单元负责启动前置检查 + 更新检查。
- `aether-backend.service`：后端常驻服务，`Restart=on-failure`，以专用用户 `aether` 运行，环境来自 `/opt/aether/.env`。

## 启动更新检查（每次启动必跑）

所有者规则：**引擎每次启动都必须检查 GitHub 上是否有新版本，并告诉使用者；可以不更新，但检查不能省。** 三条路径都执行同一检查：

1. systemd：`aether-backend.service` 的 `ExecStartPre`（带 `-` 前缀，失败不阻塞）与 `aether-host.service` 在每次启动/重启时运行 `aether update-check`。
2. 手动/AI 启动：任何人（包括 AI Agent）手动启动引擎前，运行：
   ```bash
   cd /opt/aether && ./node_modules/.bin/tsx tools/cli/src/cli.ts update-check
   ```
   输出会明确说「有新版本可用 / 已是最新 / 检查已跳过（离线）」；有新版本时把版本与链接告诉使用者。**AI Agent 不得未经使用者批准自动更新。**
3. 编辑器：检查结果写入 `data/update-status.json`，后端 `GET /api/update-status` 提供给编辑器；有新版本时编辑器顶部出现可忽略的提示条。

检查逻辑：本地版本（根 `package.json`）对比 GitHub 最新 Release 标签；同时对比 main 分支最新提交时间与本地 HEAD 提交时间（没有新 Release 但 main 有新提交也会提示）。5 秒超时；离线/失败时输出「更新检查已跳过」且退出码为 0，永不阻塞启动。

## 更新

```bash
sudo bash /opt/aether/deploy/ubuntu/update.sh
```

流程：记录当前 HEAD（回滚点）→ 拉取最新 main（或 `--release <tag>` 指定版本）→ 重装依赖、重建编辑器与 Player → 重启后端 → 健康检查。数据目录与 `.env` 不动。

回滚（更新后异常时）：

```bash
git -C /opt/aether checkout <回滚点SHA>
sudo bash /opt/aether/deploy/ubuntu/update.sh --no-pull
```

## 安全说明（重要）

- 默认一切只绑 `127.0.0.1`：后端 8000、nginx 8080。先在本机或 SSH 隧道里用。
- 引擎是单写者本地优先设计，**尚无多用户账号体系**。`.env` 里 `AETHER_DEV=1` 时编辑器通过 `/api/dev/session` 取得 API token——这等于「能打开页面的人就是所有者」。**绝不能把 dev 模式直接暴露到公网。**
- 要公网访问，二选一：
  1. 网络层隔离：SSH 隧道、Tailscale/WireGuard、仅局域网绑定（推荐，零额外配置）。
  2. nginx 前置 TLS + 认证：改 `nginx-aether.conf` 的 `listen` 为 `443 ssl`，配置证书，并启用 `auth_basic`（示例已注释在文件里）或 OAuth/SSO 反向代理；通过认证的人拥有完整所有者权限，请知悉。
- 备份：`AETHER_DATA_DIR`（默认 `/opt/aether/data`）包含全部项目/场景/资产/WAL，定期备份这个目录；`.env` 权限 600。

## 排障

| 现象 | 检查 |
| --- | --- |
| 后端起不来 | `journalctl -u aether-backend -n 50`；常见：venv 没装好（重跑 install.sh）、端口 8000 被占（`ss -ltnp \| grep 8000`） |
| 编辑器白屏/连不上后端 | `curl http://127.0.0.1:8000/api/health`；nginx 侧 `nginx -t` 与 `systemctl status nginx`；确认 editor 已构建（`apps/editor/dist/index.html` 存在） |
| 更新检查总是「已跳过」 | 服务器能否访问 `api.github.com`（代理/防火墙）；手动跑 update-check 看输出；离线跳过是设计行为，不影响使用 |
| 场景打开失败/锁冲突 | 同一场景被两个后端实例打开会触发单写者锁（退出码 3 = LOCK_HELD）；确认只有一个 `aether-backend` 在跑 |
| 构建内存不足 | Vite 构建峰值较高；加 swap 或在内存大的机器上构建后拷 `dist` |

## English summary

Project Aether deploys on Ubuntu as a Python backend (FastAPI + SQLite, spawning per-scene Core Host processes) plus static editor/player builds. Install with `git clone` + `sudo bash deploy/ubuntu/install.sh` (idempotent; `--dry-run` previews). Services run under systemd (`aether-host` preflight + `aether-backend`), bind `127.0.0.1` only, and serve through the bundled nginx example. Every startup runs `aether update-check` against GitHub: it reports whether a newer release or main commit exists, writes `data/update-status.json`, and the editor shows a dismissible notice. Checking is mandatory, updating is optional (`deploy/ubuntu/update.sh`, with a recorded rollback point); a failed/offline check never blocks startup. Security: the engine is single-writer local-first with no multi-user auth yet — keep it on localhost/VPN/SSH tunnel, or put TLS + authentication in front before any public exposure. Back up the data directory (`/opt/aether/data` by default).
