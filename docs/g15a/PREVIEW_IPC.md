# G15-A 附属规格 — Core Host ↔ Native Preview IPC

状态：设计规格（待桥接 #47 评审），未实现。要求来源：
`docs/reviews/G15_BRIDGE_042.md`「IPC 与脚本安全」节全量。

## 1. 角色与边界

- **Core Host（TS）**：会话签发者与权威持有者；校验每条预览请求；
  修改类请求转 M0 信封提交；维护审计。
- **Native Player（Rust，预览形态 N2）**：镜像模拟与呈现；发起
  预览请求；永不直写权威。
- **Editor**：经 Core Host 申请预览会话，将会话凭据经受控通道
  交给 Player 进程（启动参数文件/继承句柄，见 §3.2）。

硬边界（违反 = HF-20/HF-11）：预览进程永不打开 SQLite、永不
读写 WAL 文件、永不写场景文件、永不直连后端数据库；其文件
系统访问限于：自身二进制与只读资产包、会话发现文件（只读）、
崩溃报告目录（只写自身报告）。

## 2. 传输

| 平台 | 传输 | 访问控制 |
|---|---|---|
| Windows | Named Pipe `\\.\pipe\aether-preview-<sessionId>` | ACL：仅当前用户 SID + Core Host 进程 SID；拒绝远程客户端（PIPE_REJECT_REMOTE_CLIENTS） |
| Linux | Unix Domain Socket `<runtimeDir>/aether-preview-<sessionId>.sock` | 文件 0600 + 属主 uid 校验 + SO_PEERCRED 对端 pid/uid 复核 |
| macOS | Unix Domain Socket（同 Linux） | 0600 + 属主校验（G15-A 不承诺 macOS 支持，规格预留） |

- **无默认公网 TCP**；回环 TCP 不作预览传输（与既有 Core Host
  win32 TCP 通道的衔接见主设计 Q-03：建议并存独立）。
- 帧格式：4 字节大端长度前缀 + UTF-8 JSON 消息体；单帧上限
  1 MiB（超限具名拒绝 `IPC_FRAME_TOO_LARGE` 并断开会话）；
  长度为 0 或负数等价畸形帧具名拒绝。
- 连接模型：单会话单连接；第二连接以同 sessionId 接入 →
  具名拒绝（防会话劫持双连）；断连后会话进入宽限期
  （30s，拟）供同进程重连，重连须重做 §3 握手且 sequence
  不回退。

## 3. 会话与握手

### 3.1 会话绑定

```text
PreviewSession {
  sessionId: string,          // UUID，Core Host 生成
  projectId: string,
  sceneId: string,
  actor: string,              // 权限主体，修改请求以此 actor 提交 M0
  scope: ["preview.read" | "preview.edit" | "preview.control"],
  issuedAt: number, expiresAt: number,   // 有效期上限 8h（拟），到期具名拒绝
  protocolVersion: number
}
```

scope 语义：`preview.read` = 镜像同步与状态查询；
`preview.edit` = 可提交修改请求（仍经 M0 权限复查，scope
不替代 capability）；`preview.control` = 播放控制（步进/
暂停/重置预览模拟）。scope 之外操作具名拒绝。

### 3.2 凭据传递

- 会话令牌：256 位随机（CSPRNG），Core Host 生成；经**发现
  文件**传递：`<runtimeDir>/aether-preview-<sessionId>.json`
  （0600，含 endpoint + token + session 绑定摘要），Player
  启动时读取后立即删除或 Core Host 在握手成功后删除
  （二选一，A2 定版并登记）。
- 令牌永不入普通日志、永不进崩溃报告、永不进审计明细
  （审计只记 sessionId）。
- 令牌比较用恒定时间比较；令牌错误 → `IPC_AUTH_FAILED`
  （沿用既有 ERR 代码）并计数，连续失败达阈值（5 次/分钟，
  拟）吊销会话。

### 3.3 握手（防重放三件套）

```text
1. Player → Host: hello { sessionId, protocolVersion, clientNonce }
2. Host → Player: challenge { serverNonce, serverTimeMs }
3. Player → Host: auth { proof = HMAC-SHA256(token, clientNonce || serverNonce || sessionId) }
4. Host 校验 proof + 绑定 (projectId/sceneId/actor/scope/expiry) + 对端身份
   → sessionEstablished { nextSequence: 1 } 或具名拒绝
   （IPC_AUTH_FAILED / IPC_EPOCH_MISMATCH / IPC_ACTOR_MISMATCH 沿用既有代码）
```

- 每条后续消息带 `requestId`（UUID）+ `sequence`（单调递增，
  从 1 起）；Host 维护已见 requestId 集（会话内）与期望
  sequence：重复 requestId → 幂等返回原响应；sequence 回退
  → `IPC_REPLAY` 具名拒绝；sequence 跳变超窗（>64，拟）→
  具名拒绝并要求重握手。
- 旧 protocolVersion / 未知消息类型 / 未登记能力 → 具名拒绝
  （`IPC_PROTOCOL_VERSION` / `IPC_UNKNOWN_OP`），不得静默
  降级宽松模式。

## 4. 消息集（拟，A2 定版并入能力清单）

| op | 方向 | scope | 语义 |
|---|---|---|---|
| `preview.hello` / `preview.auth` | P→H | — | §3.3 握手 |
| `preview.syncRequest` | P→H | read | 请求镜像全量/增量同步（带 lastRevision） |
| `preview.syncDelta` | H→P | read | 权威增量帧（revision + delta + stateHash） |
| `preview.submitCommand` | P→H | edit | 提交 M0 信封；Host 以会话 actor 复查后提交，返回 SubmitResult |
| `preview.control` | P→H | control | 步进/暂停/继续/重置预览模拟 |
| `preview.assetRequest` | P→H | read | 以 assetId 请求资产句柄（§5） |
| `preview.heartbeat` | 双向 | — | 保活；超时（15s，拟）会话挂起 |
| `preview.close` | 双向 | — | 有序关闭；Host 吊销会话 |

消息信封：`{ op, requestId, sequence, sessionId, payload }`；
响应信封：`{ requestId, sequence, status: "ok"|"rejected",
code?, payload? }`。payload 逐 op 做 Schema 校验：字段类型、
数值范围、字符串长度、数组长度上限；校验失败具名拒绝
`IPC_VALIDATION` 并审计，不执行。

## 5. 文件与资产访问

- Player 请求资产只以 `assetId`（+ 可选 contentHash 期望值）；
  Host 查资产登记表（M2/M16 治理结果）后返回受控句柄：
  只读内存映射句柄或只读文件句柄（Windows HANDLE 继承 /
  Unix fd 传递），**永不返回任意系统路径供 Player 自行打开**。
- contentHash 失配 → `ASSET_HASH_MISMATCH`（沿用既有代码）；
  未登记/未发布资产 → `ASSET_NOT_PUBLISHED`；隔离（许可
  未验证）资产在预览中可呈现但标记隔离态，商业导出仍
  被 M16 门阻断（HF-18）。
- 资源包（导出包）加载：包清单哈希校验 + 条目路径规范化
  （拒绝 `..`、绝对路径、符号链接条目）；超大条目/总大小
  上限具名拒绝（恶意资源包防护）。
- 路径穿越/符号链接逃逸：凡 Host 代开文件，打开后以
  规范化路径复核位于授权根内；符号链接目标出根 → 具名拒绝。

## 6. 吊销与生命周期

- 吊销触发：Editor 关闭预览、权限撤销（actor capability
  revoke）、会话到期、令牌失败阈值、Host 重启。
- 吊销即时性：吊销后在途请求以 `IPC_SESSION_REVOKED` 拒绝；
  已提交 M0 的命令按 M0 语义收敛（不回滚已承诺帧）；
  Player 收到吊销通知后停止模拟推进并明示状态。
- Player 崩溃重启：旧会话作废；新进程须经 Editor 重新申请
  会话；**不得恢复已撤销授权**（重启不继承旧 scope/actor）。
- Host 重启：全部预览会话作废；Player 心跳超时后明示
  「预览会话已失效」并停止接受编辑输入（只读呈现最后一帧
  并标注过期）。

## 7. 审计

每条请求与响应记一条审计（Host 侧哈希链审计，与 G14 每
Agent 审计同构）：

```text
{ ts, sessionId, actor, requestId, sequence, op, result: ok|rejected,
  code?, correlationId, revisionBefore?, revisionAfter? }
```

不记录：令牌、资产字节内容、系统绝对路径、params 中的
敏感值（params 只记指纹）。审计链可验证（audit-verify
等价命令覆盖预览审计段）。

## 8. 攻击面测试清单（A2 出口门）

| ID | 用例 | 断言要点 |
|---|---|---|
| NAT-L1-20 | 无令牌/错令牌握手 | IPC_AUTH_FAILED，会话不建立 |
| NAT-L1-21 | 重放已用 requestId+sequence | 幂等返回或 IPC_REPLAY，零重复执行 |
| NAT-L1-22 | sequence 回退/跳变 | 具名拒绝 |
| NAT-L1-23 | scope 越权（read 会话 submitCommand） | 具名拒绝 + 审计 |
| NAT-L1-24 | 吊销后请求 | IPC_SESSION_REVOKED，在途收敛正确 |
| NAT-L1-25 | 超大帧/畸形帧 | IPC_FRAME_TOO_LARGE / 具名拒绝，会话按规处理 |
| NAT-L1-26 | 任意路径资产请求 | 拒绝；仅 assetId 通道可用 |
| NAT-L1-27 | 资源包路径穿越条目 | 拒绝加载，零文件落盘 |
| NAT-L1-28 | 预览直写尝试（打开场景文件/SQLite） | 架构断言：Player 进程无此代码路径 + 运行时拒绝实证 |
| NAT-L1-29 | 旧协议版本接入 | IPC_PROTOCOL_VERSION 拒绝，不降级 |
| NAT-L1-30 | Player 崩溃重启 | 旧授权不恢复，须重新签发 |
| NAT-L1-31 | 第二连接同 sessionId | 具名拒绝，原会话不受影响 |
