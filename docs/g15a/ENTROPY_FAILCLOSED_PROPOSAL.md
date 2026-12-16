# TD-050(2) 残余：TS 熵源 fail-closed 提案

状态：**已实施 + 已测试（2026-12-17，桥接 #51 批准），待桥接 #52
关闭裁决，未 CLOSED。** 迁移说明与覆盖/金标证据见
`docs/g15a/ENTROPY_FAILCLOSED_MIGRATION.md`。以下提案原文保留
不删（旧行为与失败样本记录）。原状态：提案（未实施；TS 产品
代码未改动）。Rust 侧已 fail-closed 并有注入测试锁定（见 §5）。
本提案建议 TS 侧对齐，消除双侧熵失败语义分叉。

## 1. 现状

TS `packages/engine-core/src/ids.ts` 的 `newUuid()`：

```ts
const c = globalThis.crypto;
if (c && typeof c.randomUUID === 'function') return c.randomUUID();
// Fallback (non-secure environments): RFC4122 v4 from Math.random.
```

`crypto.randomUUID` 不可用时静默降级为 `Math.random` 拼装
UUID v4。`Math.random` 不是密码学熵源：其状态可由少量输出
推断，生成的 ID 可预测。对本引擎而言 UUID 是**持久标识**
（entityId、assetId、sceneId、undo/redo commandId），可预测
ID 的风险不是保密性，而是**碰撞与可预测性**：

- 弱熵下跨会话/跨客户端 ID 碰撞概率显著高于 122 位真随机
  的生日界；`entity.create` 的默认 ID 注入一旦碰撞，命令以
  `ENTITY_EXISTS` 具名拒绝——用户面表现为「偶发创建失败」，
  且与 TD-050(2) 定版的「注入即 canonical params」语义叠加后，
  失败不可复现、难定位。
- 可预测 ID 使外部构造者能预先占用 ID（抢占实体/资产 ID），
  在多 Agent / 远程主机（Phase 7 M10/M11）场景下是真实的
  完整性面问题。

Rust 侧（A2 定版，TD-050(2)）：`os_random_uuid` 读
`/dev/urandom`，失败返回 `PERSISTENCE_FAULT`，调用方以**瞬时
拒绝**处理（不入账本、不 write-block、同 commandId 可重试）。
双侧分叉：同一熵失败事件，TS 降级产出弱 ID 并提交，Rust
拒绝提交。金标无法覆盖此分叉（生成环境恒有熵源），属
TD-050(2) 残余。

## 2. 提案

`newUuid()` 改为 fail-closed，三级降级、末级具名抛错：

1. `crypto.randomUUID()`（现行主路径，不变）；
2. `crypto.getRandomValues()` 手工拼装 v4（覆盖
   `randomUUID` 缺失但 WebCrypto 可用的环境，如旧版
   Safari/嵌入式 WebView 的部分版本）；
3. 两者皆不可用时抛
   `AetherError(ERR.PERSISTENCE_FAULT, 'secure random source unavailable: crypto.randomUUID/getRandomValues missing')`，
   **删除 `Math.random` 分支**。

Node 侧入口（`engine-core/src/node.ts` 若需）可用
`node:crypto` 的 `randomUUID` 作为第 2 级的等价实现；
`ids.ts` 本身保持平台无关，只认 WebCrypto 面。

### 调用方语义（无需改调用方结构）

| 调用点 | 现行 | 提案后 |
| --- | --- | --- |
| `executor.ts:636` submit 注入 | 弱 ID 提交 | 抛错点位于 `recordDecision` 之前：**须**把注入包进与 footprint 相同的 try/catch，转为瞬时 `PERSISTENCE_FAULT` 拒绝（不入账本、可重试），与 Rust 对齐。注意：瞬时拒绝**不得**走 `recordDecision`（入账本即不可重试），须仿 `RESYNC_REQUIRED` 的直接 return 形。 |
| `executor.ts:885` 事务注入 | 弱 ID 提交 | 同上：整事务瞬时拒绝、零 WAL。 |
| `executor.ts:1018/1068` undo/redo commandId | 弱 ID | 抛错向上传播为拒绝结果；undo/redo 在无熵环境不可用是可接受降级（状态未动）。须确认 undo/redo 外层有统一错误转换，不裸抛到宿主。 |
| `assets.ts:42` assetId | 弱 ID | 抛错 → 资产导入具名失败，调用方已有错误面。 |
| `runtime/templates.ts:27/63` 实体/scene ID | 弱 ID | 抛错 → 模板实例化失败；运行环境恒为浏览器安全上下文或 Node，实际不可达。 |

`ids.ts` 抛错用 `AetherError` 须引入 `errors.ts` 依赖；
`errors.ts` 无反向依赖，无环。

## 3. 影响面

- **安全上下文矩阵**：`crypto.randomUUID` 与
  `getRandomValues` 在浏览器均要求安全上下文
  （https / localhost / file:// 均属 trustworthy）。受影响
  的真实场景只有：http 非 localhost 部署的编辑器/导出游戏、
  极旧浏览器、个别嵌入式 WebView。此类环境当前靠
  `Math.random` 「能跑」；提案后 `entity.create` 默认注入、
  资产导入、undo/redo 将具名失败，其余功能不受影响。
  显式提供 entityId 的命令路径完全不受影响。
- **确定性/金标**：金标生成环境恒有 WebCrypto，生成物不变；
  td050 金标的 UUID 归一化（GENID 占位）不受影响。
- **API 兼容**：`newUuid()` 签名不变（仍 `string`），新增
  抛错路径。包内调用方见上表；包外调用方（编辑器、导出
  运行时）若未捕获，表现为未捕获异常——须在迁移中逐一核查
  捕获面（见 §4）。
- **Rust 对齐**：提案后双侧熵失败语义一致
  （`PERSISTENCE_FAULT` 瞬时拒绝、零 WAL、可重试），
  TD-050(2) 残余关闭。

## 4. 迁移步骤

1. `ids.ts`：三级降级 + 具名抛错，删 `Math.random` 分支；
   补单测：mock `globalThis.crypto` 三态
   （randomUUID / 仅 getRandomValues / 皆无）断言行为与错误码。
2. `executor.ts` submit/事务注入点包 try/catch 转瞬时拒绝
   （仿 `RESYNC_REQUIRED` 直接 return，不入账本）；补单测：
   注入熵失败 → `PERSISTENCE_FAULT`、revision/WAL 不变、
   恢复后同 commandId 重试成功（与 Rust 三条注入测试同口径）。
3. 核查 undo/redo、assets、runtime templates 的错误转换面；
   无转换面者补转换或在文档登记「无熵环境该功能不可用」。
4. 文档：`docs/g15a/DEEP_VALIDATION_MATRIX.md` §5 TD-050(2)
   残余条目改记关闭；协议文档 §2.2 注入语义补熵失败条款。
5. 发布说明标注：http 非 localhost 部署需改 https 或
   localhost，否则默认 ID 注入类操作具名失败（给迁移指引，
   不静默降级）。

## 5. Rust 侧现状（已实施，A4 LOAD GAP 包）

- `os_random_uuid`：`/dev/urandom` 读取失败/短读 →
  `PERSISTENCE_FAULT`（`executor.rs:230`）。
- 注入测试（`aether-authority` executor 测试）：
  - `td050_uuid_failure_fail_closed_transient`：单命令路径；
  - `td050_transaction_entropy_failure_fail_closed`：事务路径；
  - `td050_nonstring_id_entropy_failure_fail_closed`：非 string
    entityId 与非对象 params 两条注入路径。
  三者均断言：具名拒绝、零 WAL、revision/stateHash 不变、
  非 write-block、熵恢复后可重试。

## 6. 回归清单（实施时逐项跑）

- [ ] engine-core 全量单测（`pnpm test`，含 executor/assets）
- [ ] td050 金标 `--check` + a2-parity 金标 `--check`
- [ ] 新增熵三态单测（ids + executor 注入失败重试）
- [ ] 编辑器冒烟：https 与 file:// 各建一实体（默认注入）
- [ ] 导出 HTML 游戏 file:// 冒烟（runtime templates 路径）
- [ ] Node 侧：`node --version` 矩阵下 `newUuid()` 可用性
      （Node ≥19 globalThis.crypto 完整；低版本走 node 入口）
- [ ] Rust 双侧对照：同一熵失败注入脚本在 TS/Rust 得同码
      `PERSISTENCE_FAULT` 且均可重试

## 7. 不采纳的备选

- **保留 Math.random 但加警告日志**：弱 ID 仍入权威状态，
  碰撞/可预测风险不消除，且双侧分叉保留。否决。
- **计数器+时间戳拼 ID**：非随机、可预测更甚，且与
  「UUID v4」既有校验（`isUuid`、金标格式）冲突。否决。
- **注入失败时改用确定性派生（如 commandId 哈希）**：
  改变 TD-050(2) 定版注入语义（指纹按原始 params、重放
  不重注入），且同 commandId 不同 params 会撞 ID。否决。
