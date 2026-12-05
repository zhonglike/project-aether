# Windows Remediation Report — Windows 真机修复报告

- 日期：2026-12-05
- 来源：所有者 Windows 部署报告（TRAE CN 实测，引擎在 Windows 降级模式跑通，8 项发现）
- 治理：审查 #22（docs/reviews/M8_REVIEW_BRIDGE_022.md）P0/P1 裁决 + TD-010 锁助手设计纠正
- 状态口径：Linux 侧全部修复并回归验证；Windows 真机项待所有者 PC 证据（清单见 §10）。TD-010 仍 NOT VERIFIED。

## 1. FastAPI 版本未锁（全请求 500）— FIXED

- 根因：`fastapi>=0.115` 未钉版，Windows 解析到 FastAPI 0.165.x，其遥测代码与 opentelemetry-api 1.46 新签名不兼容，所有请求 500（非 Windows 独有，干净环境必现）。
- 修复：钉版 fastapi==0.115.6 / starlette==0.41.3 / uvicorn==0.32.1 / pydantic==2.9.2 / opentelemetry-api==1.29.0（dev：pytest==8.3.4 / httpx==0.27.2）。
- 验证：VM 从零重建 venv，pytest 17 passed；真实 uvicorn `/api/health` 200 + 建项目/场景/open/命令 committed/close 全通（docs/evidence/windows-fix/fastapi-health-scene-flow.txt）。KI-2026-12-05-WIN-FASTAPI 已记。
- 提交：d0fc9e3。

## 2. fsync EPERM 崩溃 — FIXED

- 根因：lock.ts 以只读 fd（'r'）fsyncSync，Windows FlushFileBuffers 需可写句柄抛 EPERM 未捕获 → Host 退出、场景打不开。
- 修复：`fsyncFileDurable` 改 'r+' 打开；win32 EPERM 仅以新 r+ 句柄重试一次，再失败即真实耐久失败上报；Linux 任何 fsync 失败保持致命（耐久语义不静默弱化）。
- 验证：注入式单测 6（r+ 打开、win32 EPERM 重试成功、双 EPERM 致命、Linux EPERM/EIO 致命、真文件）；core-host 41/41。
- 提交：a0a1be1。

## 3. IPC 传输不跨平台 — FIXED

- 根因：Core Host `net.listen(<unix 路径>)` + 后端 AF_UNIX，Windows EACCES（架构级）。
- 修复：transport 抽象（services/core-host/src/transport.ts）；win32 默认 TCP 127.0.0.1 临时端口，Linux 默认 Unix socket，`--transport`/`AETHER_IPC_TRANSPORT=tcp` 可强制（Linux 测试路径）。Discovery 记录 `tcp://127.0.0.1:<port>` + 每 Host 随机 ipcToken（仅 discovery 文件 0600，不进 argv/日志/项目文件）；后端 parse_endpoint 解析两种形式且拒绝非回环 TCP。
- 安全（审查 #22）：错/缺令牌拒；并发第二连接共存；重启后旧令牌重放失效（已测）；消息语义不变（submit 幂等/栅栏/M0 权限-事务-幂等-栅栏管线原样，TCP 上已验 committed+dedup）；IPC 不构成第二写通道。
- 验证：core-host transport 单测 5 + 后端 ipc-transport 8；TCP 真实 API 流（close 后 PID 退出、epoch 1→2、令牌轮换，docs/evidence/windows-fix/tcp-api-scene-flow.txt）。
- 提交：a69ff2d。

## 4. close_scene 进程泄漏 — FIXED

- 根因：backend terminate() 只杀 npx 包装进程，真实 node Host 存活累积、重开只是重连旧 Host（epoch 不变）。
- 修复：`node <tsx cli.mjs>` 直启（无 npx，含 `--import tsx` 回退）；新增 IPC `shutdown`（scene.admin 门控、checkpoint 刷 WAL、释锁、exit 0）；close 顺序 = IPC shutdown → 进程树终止（POSIX killpg / win32 taskkill /T /F）→ 退出确认 + 孤儿检查；未确认抛 HostCloseError、API 显式 500，绝不假成功；崩溃恢复不产生双权威写者。
- 验证：关后 PID 确认退出、重开 epoch+1、令牌轮换；多场景 3 场景×2 循环无进程堆积；close 失败显式报错单测。
- 提交：a69ff2d。

## 5. WAL 锁 win32 降级噪音 — FIXED

- 修复：`walLockMechanismPlan('win32')` = ['win32-lockfile', 'none-degraded']；win32 分支在任何 FIFO 控制目录创建前返回，mkfifo/python3-fcntl/flock 永不尝试。
- 验证：WL-T08（平台桩）：无助手时机制 none-degraded、helperPid null、零 .wal-lockctl-* 目录、降级操作进程内可用。
- 提交：0065826。

## 6. TD-010 Windows LockFileEx 助手 — IMPLEMENTED（NOT VERIFIED）

- 设计（审查 #22 纠正版）：助手**只持有 OS 锁，永不执行 WAL 变更/权威写入**（与 Linux holder==writer 不同）。协议：`READY <pid> <startTimeTicks>`、`ACQUIRE <sec> <epoch>` → `OK <epoch>`、`STATUS` → `OK HELD <epoch> <pid> <ticks>`、`RELEASE`、`QUIT`。Host 在每次 append 前后做 STATUS 栅栏校验（HELD + 绑定 epoch + pid/starttime 身份 + 权威 epoch 一致）；助手死亡/IPC 断开/身份翻转（PID 复用）/epoch 变化 → LOCK_LOST、写资格立即撤销、**无无锁回退**。
- 实现：tools/winlock/winlock-helper.ps1（.NET FileStream.Lock = LockFileEx）；wal-lock.ts win32 路径探针 powershell+脚本 → 机制 win32-lockfile，不可用 → none-degraded 且并发导出分配保持 fail-closed（build-export 门未动，M8-T11 绿）。
- 验收夹具：tools/winlock/run-winlock-tests.ps1（W1 单获取+双争用一胜；W2 正常退出+强杀接管；W3 Host 崩溃无残余权威+IPC 断开；W4 助手崩溃零字节取消资格+epoch 变化；W5 WAL 线性化哈希链+PID 复用身份；W6 Job Object KILL_ON_JOB_CLOSE 防孤儿），输出 winlock-results.json。
- Linux 侧验证：mock 助手协议测试 WL-W01..W10（含 oplog 断言助手从未收到写操作、Host 崩溃子进程测试、真实 WalWriter 哈希链线性化）；engine-core WAL 套件 30/30。PowerShell 脚本仅静态检查（本 VM 无 pwsh）。
- 提交：a48aa1a。TD-010 保持 OPEN/NOT VERIFIED，关闭需所有者 PC 证据（§10）。

## 7. 后端测试跨平台 — FIXED

- 修复：venv Scripts/bin 解析 + `python -m uvicorn` 回退、killpg win32 守卫 taskkill、SIGKILL 守卫、start_new_session win32 守卫；平台路径单测断言。
- 验证：后端 pytest 17 passed（Linux）。Windows 真跑待所有者 PC。
- 提交：ccdea40。

## 8. THREE.Clock 弃用警告 — FIXED

- 修复：performance.now() 版 FrameClock（首调 getDelta=0、秒差、elapsed 累积、非单调钳制）。
- 验证：renderer 13/13；grep 证明 packages/apps/services/tools 零 THREE.Clock 引用。
- 提交：164f56c。

## 9. 回归中发现并修复的既有缺陷：checkpoint 后 redo 失效

- 现象：全量回归 e2e-m5-world 在「redo restores the whole world」失败，redo 返回 REDO_INVALIDATED。
- 根因：undo 条目 originalValues 中「实体不存在」的 undefined 经 checkpoint JSON 序列化变 null（JSON 数组 undefined→null），恢复后 redo 前置校验 deepEqual(null, undefined) 失败。检查点/关闭/重开后所有涉及新建实体的 redo 均受影响（潜伏缺陷，本轮回归捕获）。
- 修复：absent 值哨兵编码（{__aetherAbsent:true}）往返；旧检查点兼容（实体根路径 null 解码为 absent，其余 null 为合法值）。回归单测 2（新格式往返 + 旧格式兼容）；e2e-m5-world 复跑 PASS。
- 提交：004110a。

## 10. 所有者 PC 验证清单（Windows 真机）

1. 拉最新代码，按 docs/DEPLOY_WINDOWS.md 安装（钉版依赖应直接装通，无需手动固定 fastapi）。
2. 启动后确认 `/api/health` 200、编辑器 0 console error（THREE.Clock 警告应消失）。
3. 场景全链路：打开场景 → entity.create → Undo → Redo（哈希一致）→ 关闭场景（确认 Host 进程退出）→ 重开（epoch 递增）→ 强杀 Host+后端后重开（stateHash 一致、epoch 递增）。
4. `cd tools\winlock` → `powershell -NoProfile -ExecutionPolicy Bypass -File .\run-winlock-tests.ps1` → 回传 winlock-results.json（W1–W6 须全过）。
5. `node verify-winlock.mjs`（先改名第 4 步结果文件）→ 回传输出。
6. 报告引擎 status 的 walLockMechanism（期望 win32-lockfile）。
7. 后端 pytest 在 Windows 真跑：`services\backend\.venv\Scripts\python -m pytest tests\ -q` 回传结果。
8. TD-010 关闭条件：W1–W6 全绿 + 桥接复核；在此之前 Windows 并发分配保持 fail-closed（设计如此）。

## 11. 全量回归（Linux，2026-12-05）

- pnpm 逐包串行（CHROME 已设）：engine-core 232、terrain 15、asset-pipeline 19、physics 10、runtime 53、renderer 13、core-host 41、scripting 50、preview 24、asset-library 35(+3 skipped 网络门控)、providers 17、modeling 54、external-tools 38、world-builder 35、perf-lab 36、qa-lab 23、build-export 13、cli 16 — 全绿（合计 764 passed / 3 skipped）。
- typecheck 全包 exit 0；后端 pytest 17 passed；E2E e2e-m8-export PASS、e2e-m5-world PASS（修复 §9 后）。
- 失败记录保留：首轮并行 pnpm test 因 google-chrome ENOENT 环境失败（设 CHROME 后全绿）；A/B 并行期 world.test.ts 5s 超时负载抖动（隔离跑全过，断言未改）。

## 12. 指南与考试游戏（同批交付）

- docs/AI_GAME_AUTHORING_GUIDE.md + docs/ai-authoring/ 11 章 + examples/ + capability-manifest.json（注册表生成：46 命令/19 组件/64 节点/80 路由/7 生成器；校验器扫全指南零虚构 API，5 示例全过）。
- 考试游戏 Ember Vale：阶段 A 15/15、B 10/10 + 游玩 60/60（胜负双路、存档/崩溃恢复）、C 故障修复 27/27（4 故障注入→检测→修复→复测）、D 干净重建 18/18（哈希一致）。自评分 85/100（SELF-SCORED，非独立通过；独立考试待后续制作者≠评审者阶段）。
- 指南实作发现并修复 GF-01/02/06/07 代码缺陷（桥接返回值、HUD 目标、碰撞修复振荡、NAV 修复目标错误），其余 GF 项已文档化边界。证据 docs/evidence/agent-guide/。
