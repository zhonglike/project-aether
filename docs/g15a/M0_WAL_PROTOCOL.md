# G15-A 附属规格 — M0/WAL 跨运行时命令与事务协议

状态：设计规格（桥接 #47 已批准为基线）；A2 已按本规格实现并经桥接
#49 验收（Linux PASS WITH ACTIONS），TD-050 修复已落地 §2.2 注入语义。
TS 侧现状引用逐字来自 `packages/engine-core/src/executor.ts`、`wal.ts`、
`commands.ts`、`errors.ts`、`serialize.ts`、`hash.ts`（2026-12-08 读代码
核对，TD-050 于 2026-12-09 复核 executor.ts processSubmit/
processTransaction/ids.ts）。

## 1. 适用范围

Rust Native Backend 以两种身份使用本协议：

- **协议客户端**（N2 预览/镜像形态）：向 TS Core Host 提交命令信封，
  消费 ACK 与镜像同步帧。
- **协议执行者**（N1 独立形态，须过 A2 出口门）：实现与 TS
  `CommandExecutor` 等价的语义并持有单写者租约。

两种身份共用同一信封与结果类型；执行者身份额外承担 WAL 写入、
哈希链维护与恢复职责。

## 2. 信封（逐字沿用既有字段）

```text
CommandEnvelope {
  commandId: string,            // 幂等键，调用方生成，UUID
  transactionId?: string,
  actor: string,                // 权限主体，如 "player" / "agent:<harness>:<name>"
  baseRevision: number,         // 镜像所据 revision；缺省 = 当前（见 §2.1）
  type: string,                 // 命令类型，如 "racing.sessionStep"
  params: object,               // canonical 化后入帧
  declaredReadSet?: Scope[],
  declaredWriteSet?: Scope[],
  preconditions?: Precondition[] // fieldEquals/entityExists/entityAbsent/
                                 // settingEquals/terrainHeightEquals
}
TransactionEnvelope {
  transactionId: string,
  actor: string,
  baseRevision: number,
  commands: [{ commandId, type, params, preconditions? }]
}
SubmitResult =
  | { status: "committed", revision, commandId, rebased? }
  | { status: "rejected", code, message, commandId, details? }
```

### 2.1 信封卫生

- 可选字段缺省即**不序列化**（不得以 `undefined`/`null` 占位入帧）；
  TS 侧 G14 教训（无 baseRevision 命令的 undefined 泄漏致哈希不可
  校验）在 Rust 侧以 serde `skip_serializing_if` 等价执行，并由
  L0 向量锁定：缺省 baseRevision 的信封经 canonical 序列化后
  不含该键。
- `baseRevision` 缺省语义 = 基于当前 revision（与 TS 执行器
  归一化一致）；`baseRevision > revision` → 终局拒绝
  `INVALID_REVISION`；`baseRevision < historyFloor` → 瞬时拒绝
  `RESYNC_REQUIRED`（不入终局账本）。
- params canonical 化：命令的 `canonicalize` 步骤（生成 ID 等）
  在足迹计算前执行，canonical 后 params 入帧（WAL 记录存 canonical
  params）；**指纹按注入前原始 params 计算**（见 §2.2/§3，TD-050
  复核更正：此前「canonical 后参与指纹」表述与 TS 实现不符）。

### 2.2 entity.create 缺省 ID 注入语义（TD-050 定版）

TS 基线（`executor.ts` processSubmit / processTransaction，逐字核对）：

1. **注入条件**：`cmd.type === 'entity.create'` 且
   `typeof params.entityId !== 'string'`——即 entityId 缺失、null、
   数字、布尔、对象、数组均注入；空字符串是 string，**不注入**，
   随后由 `str` 校验以 `VALIDATION_ERROR` 具名拒绝。
2. **注入时机**：信封校验与 baseRevision 判定之后、`canonicalize`
   之前（TS 中注入代码紧贴 canonicalize 调用之前），在足迹
   （footprint）计算之前完成；注入后的 params 成为 canonical
   params，参与足迹/校验/应用，并写入 WAL 记录
   （CommitRecord.params / TransactionRecord.commands[].params）。
3. **指纹口径**：`commandFingerprint` 在提交入口按**原始 params**
   计算（单命令在 `submit()`、事务每命令在 canonicalCommands 构造
   时以 `c.params` 原始值计算）；注入不改变指纹。幂等以原始指纹
   判定：同 commandId + 同原始 payload 重提交返回已记录终局结果、
   不重执行、不产生第二个实体、ID 不变；同 commandId 改带显式
   entityId（即便等于已注入值）属异指纹 → `IDEMPOTENCY_KEY_REUSE`。
4. **重放**：WAL 重放应用记录中的 delta 与 canonical params
   （entityId 已存在），**不再注入**；恢复重建账本时以记录中指纹
   为准。崩溃恢复后实体 ID 与提交时注入值逐字一致。
5. **事务**：事务内每条 entity.create 独立按同一规则注入；
   TransactionRecord.commands[].params 存注入后 params，
   commands[].fingerprint 按各自原始 params。
6. **UUID 来源（TD-050(2) 熵 fail-closed，桥接 #51 批准、
   2026-12-17 实施，待 #52 关闭裁决）**：双侧均只从密码学随机源
   铸 ID，熵源不可用时**具名 fail-closed**，永不以
   `Math.random`/时间/计数等非密码学来源冒充随机、永不静默
   生成替代 ID。TS `newUuid()`（ids.ts）：`crypto.randomUUID()`
   → `crypto.getRandomValues()` 手工拼 v4 → 抛
   `AetherError(PERSISTENCE_FAULT, 'secure random source unavailable…')`
   （旧 `Math.random` fallback 已删除，旧行为记录见迁移说明）。
   Rust：OS 随机源 `/dev/urandom` 读 16 字节置 v4 位，失败同
   码。注入点熵失败为**瞬时拒绝**（不入终局账本、不写 WAL、
   不 write-block、发 `entropy-unavailable` audit 事件、熵恢复
   后同 commandId/transactionId 可重试），单命令/事务/非
   string entityId/undo/redo 同口径；显式 string entityId 与
   已提交命令的幂等重提交/重放不受熵故障影响。生成器可注入，
   金标以确定性生成器喂 TS 捕获的 ID 序列逐字对照，熵失败步
   （t015–t020，`entropyFailure` 标记）双侧同码逐字对照
   （`native/golden/td050/`）。迁移说明：
   `docs/g15a/ENTROPY_FAILCLOSED_MIGRATION.md`。
7. **显式 ID**：字符串 entityId 原样保留；与既有实体（含此前
   注入生成的实体）冲突 → `ENTITY_EXISTS`（双侧一致）。

## 3. 指纹与幂等

- `commandFingerprint(actor, type, params, preconditions)` 与
  `transactionFingerprint(actor, commands)` 的 Rust 等价实现，
  输出逐字相等（L0 向量锁定，含浮点格式化边界 R-06）。
  指纹的 params 入参恒为**提交时原始 params**（§2.2 第 3 条）；
  Rust 实现经 TD-050 复核与 TS 一致（submit/submit_transaction
  在 canonicalize 之前计算指纹），td050 金标以记录指纹逐字锁定。
- 终局账本：commandId → (fingerprint, SubmitResult)。同 id 同
  指纹 → 返回账本终局结果（不重执行）；同 id 异指纹 →
  `IDEMPOTENCY_KEY_REUSE`。在途同 id 异指纹同判。
- 账本随 checkpoint 持久化（`CheckpointExecutorState` 等价：
  `idempotency[] / txIdempotency[] / undo / redo / permissions`）；
  恢复时由 WAL 重放重建账本（同 TS `restoreFromRecords` 语义）。
- 账本不得静默修剪：修剪策略若引入，须以可验证快照起点替代
  并登记（沿用 TD-045(7) 数据治理口径：权威记录不随会话日志
  轮转删除）。

## 4. WAL 帧与哈希链

```text
WalFrame {
  logSeq: number,               // 单调递增
  prevHash: string,             // GENESIS_HASH = "0"×64
  recordHash: string,
  epoch?: number,               // 写者 authority epoch；旧帧缺省 = 0 前缀
  ts?: number,                  // 信封元数据，不入哈希
  record: WalRecord             // commit | transaction | decision | permission
}
computeRecordHash:
  epoch 缺省: sha256Hex(prevHash + ":" + logSeq + ":" + canonicalStringify(record))
  epoch 存在: sha256Hex(prevHash + ":" + logSeq + ":e" + epoch + ":" + canonicalStringify(record))
stateHash(scene) = sha256Hex(canonicalStringify(scene))
```

- 帧编码：长度前缀 + CRC32（`crc32` 与 TS `hash.ts` 同实现）；
  分段文件 `wal-<6位序号>.log`（`segmentName` 逐字沿用）。
- 记录类型逐字沿用：`CommitRecord { kind:"commit", commandId,
  transactionId?, actor, type, params, baseRevision, revision,
  delta, inverseDelta, footprint, affectedPaths, permissionEpoch,
  resultingStateHash, assetRefs, fingerprint, undoOf?, redoOf?,
  forceUndo?, overriddenCommands? }`；`TransactionRecord`、
  `DecisionRecord`、`PermissionRecord` 同 TS 定义。
- 损坏分类四类逐字沿用：`INCOMPLETE_TAIL`（可截断）、
  `CORRUPTED_RECORD`（写阻断）、`CHAIN_OR_SEQUENCE_BREAK`
  （写阻断）、`STALE_EPOCH_TAIL`（可截断）；完整但无效帧
  一律写阻断（`WRITE_BLOCKED`），不得截断后继续。
- epoch 单调性：恢复要求 epoch 单调不减（旧无 epoch 帧仅作
  前缀）；被取代写者的帧即使链上自洽也不得在后继帧之后
  成为历史（excision 语义逐字沿用）。

## 5. 提交流程与 ACK

```text
submit(envelope):
  1. 信封校验（Schema/长度/类型）→ 失败: 终局拒绝 VALIDATION_ERROR（入 DecisionRecord 前先过 §5.1）
  2. 幂等查账本 → 命中: 返回终局结果 / IDEMPOTENCY_KEY_REUSE
  3. 写阻断检查 → WRITE_BLOCKED（瞬时，不入账本）
  4. baseRevision 判定 → INVALID_REVISION（终局）/ RESYNC_REQUIRED（瞬时）
  5. 足迹计算与冲突判定 → 冲突且不可重基: CONFLICT/STALE_READ（终局）；
     可重基: revalidate 后以新 params 继续，ACK 带 rebased=true
  6. 前置条件检查 → PRECONDITION_FAILED（终局）
  7. 权限复查（capability + permissionEpoch）→ PERMISSION_DENIED /
     PERMISSION_REVOKED（终局，入 DecisionRecord）
  8. 克隆预演 apply → 校验失败: 命令具名代码（终局，零变化）
  9. 构造 CommitRecord（delta/inverseDelta/footprint/resultingStateHash）
 10. fence 复验（epoch/持有证明）→ 失败: AUTHORITY_LOCK_LOST（未承诺）
 11. WAL append + fsync → 失败: PERSISTENCE_FAULT（未承诺）/
     WAL_EXTERNAL_CHANGE（外部改动，须重启权威）
 12. 应用到活状态、入账本、ACK committed(revision)
     —— 11 与 12 之间崩溃: 恢复后同 commandId 重试返回 committed
        （AUTHORITY_RECOVERY_REQUIRED 收敛语义）
```

事务提交同构：全部命令预演通过才构造单个 `TransactionRecord`
帧；任一失败整批拒绝、零变化、终局结果以 transactionId 入账。

### 5.1 拒绝分类（重试语义）

| 类 | 代码例 | 入账本 | 重试 |
|---|---|---|---|
| 终局拒绝 | VALIDATION_ERROR、CONFLICT、PERMISSION_DENIED、命令具名代码 | 是（DecisionRecord） | 同 id 返回同拒绝 |
| 瞬时拒绝 | RESYNC_REQUIRED、WRITE_BLOCKED | 否 | 条件消除后同 id 可重试 |
| 未承诺故障 | PERSISTENCE_FAULT、AUTHORITY_LOCK_LOST | 否 | 恢复后同 id 重试收敛 |
| 已承诺待收敛 | AUTHORITY_RECOVERY_REQUIRED | WAL 已有帧 | 同 id 返回 committed |

## 6. 租约与 fencing

- 租约记录：`authority.epoch`（单调递增、fsync）+ `authority.lock`
  信息（hostInstanceId/fencingEpoch/pid/processStartTime/bootId/
  acquiredAt/mechanism，沿用 `LockInfo` 字段）。
- 获取：OS 锁（Linux flock 语义；Windows LockFileEx 助手语义）
  保护下递增 epoch 并发布 lock 信息；获取失败 →
  `AUTHORITY_LOCK_HELD` 具名拒绝（带超时，禁止无限等待）。
- 持有证明：每次 WAL append 前复验（锁存活 + epoch 文件 ==
  我的 epoch + hostInstanceId == 我的）；复验在 WAL 临界区内
  完成（同 TS `wal-lock` 纪律：检查与 append 同临界区，
  被取代写者以零字节中止）。
- 释放：正常退出释放 OS 锁；崩溃由 OS 回收；新持有者 epoch
  必大于旧持有者（fencing 单调性）。
- Rust 侧机制登记：`mechanism` 字段取值在 A2 定版
  （`flock` / `lockfileex`）；`oxcl-fallback` 类降级机制
  在原生侧不作为 SUPPORTED 证据（Q-04）。
- **fencing token 要求（#47 Q-04/R-12）**：持有者切换须以单调 fencing token（authority epoch 或等价单调令牌）证明新旧次序；租约过期判定不得仅依赖本地时钟（须结合 OS 锁存活/持有证明复验）；过期持有者在休眠恢复、进程重启、时钟回拨后提交仍须被拒（append 前复验 token 等于当前值）；多进程竞争、崩溃、句柄残留、休眠/恢复、时钟变更均为 A2 fencing 测试范围（NAT-L1-10/42/43）；Windows 管道/锁行为须真机证据，A2 租约出口门未含 fencing 证据前 Windows 原生独立形态不得登记 VERIFIED。

## 7. 协议契约测试清单（A2 出口门）

| ID | 用例 | 断言要点 |
|---|---|---|
| NAT-L1-01 | 信封 canonical 序列化向量 | 与 TS 同字节（含缺省字段、浮点边界、键排序） |
| NAT-L1-02 | 指纹向量 | command/transaction 指纹逐字相等 |
| NAT-L1-03 | 幂等同 id 同指纹 | 第二次返回同一终局结果、revision 不增 |
| NAT-L1-04 | 幂等同 id 异指纹 | IDEMPOTENCY_KEY_REUSE、零变化 |
| NAT-L1-05 | 事务原子性 | 中途命令失败整批零变化、WAL 无半帧 |
| NAT-L1-06 | 重基成功/失败 | rebased 标记与 TS 一致；不可重基 CONFLICT |
| NAT-L1-07 | 权限线性化 | revoke 后提交 PERMISSION_REVOKED；epoch 记录一致 |
| NAT-L1-08 | WAL 损坏四类注入 | 分类与截断/阻断行为与 TS 一致 |
| NAT-L1-09 | ACK 前崩溃收敛 | kill -9 于 fsync 后 ACK 前，恢复后重试返回 committed |
| NAT-L1-10 | fencing 双写者 | 旧持有者 append 零字节中止；其帧不成为历史 |
| NAT-L1-11 | 未移植命令 | UNKNOWN_COMMAND 具名拒绝 + 审计，零变化 |
| NAT-L1-12 | RESULT_RECORDED 重放 | 重放结果与记录逐字一致，不重算分叉 |
| NAT-L1-13 | checkpoint 双向兼容 | TS 写 → Rust 读、Rust 写 → TS 读均可恢复且权威语义一致；恢复后状态哈希/权限 epoch/事务水位/审计连续性一致；未知字段/版本不兼容/损坏/部分写 fail-closed，不静默丢字段/猜格式/默认值掩盖（#47 Q-10，A2 出口硬条件；通过前 Rust 不得持有独立权威租约） |
| NAT-L1-14 | 场景迁移链 | formatVersion 0/1 样本迁移结果与 TS 逐字一致；>2 拒绝 |

## 8. 版本与兼容

- 本协议版本 `m0ProtocolVersion: 1`（G15-A 首版，与既有 TS
  语义同版）；信封增字段走可选字段 + 双侧忽略未知字段
  （保留往返）；语义变更须升版并双侧同步，旧版执行者
  遇新版帧具名拒绝（不得误读）。
- WAL 帧格式变更 = L3 级变更（治理文件口径），须桥接
  审查；G15-A 内不变更帧格式。
