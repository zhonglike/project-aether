# TD-050(2) 熵源 fail-closed 迁移说明

状态：**IMPLEMENTED + TESTED（2026-12-17），待桥接 #52 关闭申请裁决；
未 CLOSED。** 依据：桥接 #51 裁决（`docs/reviews/G15A_A4_BRIDGE_051.md`）
「TS fallback → fail-closed compatibility change APPROVED FOR
IMPLEMENTATION / OPEN」及强制项（迁移说明、具名/可观测/可审计拒绝、
故障/重试/幂等/重放/并发/SIGKILL 覆盖、TS/Rust 金标逐字一致、旧
失败样本保留）。提案原文保留不删：
`docs/g15a/ENTROPY_FAILCLOSED_PROPOSAL.md`。

## 1. 旧行为记录（变更前，保留备查）

TS `packages/engine-core/src/ids.ts` 的 `newUuid()` 旧实现：

```ts
const c = globalThis.crypto;
if (c && typeof c.randomUUID === 'function') return c.randomUUID();
// Fallback (non-secure environments): RFC4122 v4 from Math.random.
const b = new Uint8Array(16);
for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
b[6] = (b[6]! & 0x0f) | 0x40;
b[8] = (b[8]! & 0x3f) | 0x80;
// ... hex assembly, never throws
```

即：`crypto.randomUUID` 不可用时**静默降级**为 `Math.random` 拼装
UUID v4，永不失败。`Math.random` 非密码学熵源，产出的持久 ID
（entityId / assetId / sceneId / undo/redo commandId）可预测、弱熵下
碰撞概率显著高于 122 位真随机。Rust 侧同期已 fail-closed
（`os_random_uuid` 读 `/dev/urandom`，失败具名 `PERSISTENCE_FAULT`
瞬时拒绝），双侧语义分叉为 TD-050(2) 残余。旧行为的失败样本与
记录保留在：提案文档、桥接 #51 存档、TECHNICAL_DEBT.md TD-050
条目历史、td050 金标 t001–t014（逐字未改，见 §5）。

## 2. 新行为

`newUuid()` 三级、末级具名抛错，**删除 `Math.random` 分支**：

1. `crypto.randomUUID()`（主路径不变；返回值非 string 视为失败）；
2. `crypto.getRandomValues()` 手工拼装 v4（覆盖有 WebCrypto 无
   `randomUUID` 的环境）；
3. 两者皆不可用/抛错时抛
   `AetherError(ERR.PERSISTENCE_FAULT, 'secure random source unavailable: crypto.randomUUID/getRandomValues missing or failing; refusing to mint a non-cryptographic ID', { entropyFailures: [...] })`，
   `details.entropyFailures` 逐项记录每级失败原因。

**永不静默生成替代 ID**：无时间戳/计数器/`Math.random` 兜底
（提案 §7 已否决备选）。签名不变（仍返回 `string`），新增抛错路径。

### 调用方语义

| 调用点 | 新行为 |
| --- | --- |
| `executor.ts` submit 注入（entity.create 缺省/非 string entityId） | 瞬时拒绝 `{status:'rejected', code:'PERSISTENCE_FAULT', details:{transient:true, retryable:true, context, entropyFailures}}`，仿 `RESYNC_REQUIRED` 直接 return：**不入终局账本、零 WAL、不 write-block**，熵恢复后同 commandId（同或异 payload）可重试；与 Rust `td050_uuid_failure_fail_closed_transient` 同口径 |
| `executor.ts` 事务注入 | 整事务同上瞬时拒绝（不走 `rejectTransaction`，不写 per-command decision 记录），零 WAL、零部分应用，同 transactionId 可重试 |
| `executor.ts` undo/redo commandId | 同上具名瞬时拒绝（`commandId:'undo'/'redo'`），状态未动，恢复后可重试 |
| `assets.ts` `stage()` | 抛 `AetherError(PERSISTENCE_FAULT)`，且发生在任何文件写入之前，staging 目录零残留 |
| `runtime/templates.ts` 实体/scene ID | 抛 `AetherError(PERSISTENCE_FAULT)`，模板实例化具名失败，不返回半成品场景 |
| 编辑器 `apps/editor/src/store.ts` 等包外调用方 | `newUuid()` 抛错向上传播（store 层未捕获，见 §6 已知面）；安全上下文下不可达 |

可观测/可审计：executor 三条路径均发 `onAudit` 事件
`{event:'entropy-unavailable', code, commandId, context, revision, message, details}`；
拒绝结果本身带具名 code 与 `transient/retryable` 标记。拒绝刻意
**不入 WAL**（入账本即不可重试，与 Rust 一致），审计面为 audit
事件 + 返回结果。

## 3. 兼容性影响（迁移要点）

**此前可能成功的操作，现在必须拒绝**：在无安全随机源的环境中，
以下操作旧版靠 `Math.random` 弱 ID「能跑」，新版具名失败——

- `entity.create` 未提供 string entityId（缺省/null/数字/布尔/
  对象等注入路径），含事务内同类命令；
- undo / redo；
- 资产导入 `stage()`；
- 模板实例化（scene/entity ID 生成）；
- 编辑器侧一切 `newUuid()` 调用（commandId/transactionId/
  prefab/instance/preset 等）。

不受影响：显式提供 string entityId 的命令路径、其余全部命令、
已提交命令的幂等重提交与 WAL 重放（账本命中不重注入，熵故障下
亦然）、安全上下文（https / localhost / file:// 均为 trustworthy，
`crypto.randomUUID` 可用）与 Node ≥19（globalThis.crypto 完整；
更低版本若有 `getRandomValues` 走第 2 级）。

受影响的真实部署形态只有：http 非 localhost 部署的编辑器/导出
游戏、极旧浏览器、个别嵌入式 WebView。**迁移指引**：改走 https
或 localhost（或 file:// 打开导出包）；无法改部署时，调用方须
显式提供 entityId 并自行承担 ID 唯一性，且 undo/redo/资产导入/
模板实例化在该环境不可用。不提供静默降级开关。

## 4. 覆盖（桥接 #51 强制清单）

`packages/engine-core/test/entropy-failclosed.test.ts`（17 例）+
`packages/runtime/test/runtime.test.ts` 模板熵例（1 例）：

- **熵成功**：`randomUUID` 100 例唯一 v4；仅 `getRandomValues`
  环境手工拼装 v4（确定性字节断言）；executor 缺省注入成功且
  canonical params 入 WAL。
- **熵失败**：无 crypto 具名抛错且 `Math.random` 零调用（spy
  断言）；两级皆抛错时双因具名；`randomUUID` 返回非 string 不
  采信；单命令/非 string ID/事务/undo/redo/assets 全路径：
  `PERSISTENCE_FAULT`、revision/stateHash 不变、零 WAL、非
  write-block、audit 事件、显式 ID 命令在故障期仍可提交。
- **重试**：熵恢复后同 commandId / 同 transactionId 提交成功
  （单命令、非 string、事务、undo、redo、assets、模板）。
- **幂等**：瞬时拒绝未入账本——同 commandId 异 payload 重试不
  判 `IDEMPOTENCY_KEY_REUSE`；已提交缺省 ID 命令在熵故障期重
  提交返回账本结果、不重注入。
- **重放**：WAL 恢复后账本命中（熵故障下亦然）、新注入仍
  fail-closed、恢复后重试成功；td050 金标 replay 段双侧对照。
- **并发**：20 路并发缺省 ID 创建熵故障期全具名拒绝、零 WAL；
  并发重试全提交、ID 两两不同；同 commandId 并发重复提交恰
  一次提交。
- **SIGKILL**：子进程（`test/fixtures/entropy-sigkill-child.mts`）
  提交显式 ID 后断熵、缺省 ID 被瞬时拒绝，随即被 SIGKILL（无
  close）；父进程恢复断言 revision/hash 仅含已提交状态、非
  write-block，同 commandId 重试提交成功。

Rust 侧既有注入测试（不变）：`td050_uuid_failure_fail_closed_transient`、
`td050_transaction_entropy_failure_fail_closed`、
`td050_nonstring_id_entropy_failure_fail_closed`。

## 5. TS/Rust 金标逐字一致

td050 金标新增 t015–t020 六步（`entropyFailure` 标记步：TS 侧
移除 `globalThis.crypto`，Rust comparator 侧注入失败生成器）：
单命令失败→重试、事务失败→重试、非 string 失败→重试。双侧
逐字对照 status/code/revision/resultingStateHash/WAL 记录字段
与 canonical params；生成器调用计数 = 成功注入数 + 熵失败步数
（每步恰一次失败尝试）。旧 t001–t014 逐字保留（vectors.json
纯追加；t018 的 affectedPaths/delta/inverseDelta 集合顺序对齐
生成器从零运行顺序，manifest notes 已登记）。

- `generate-td050.mts --check`：PASS（20 steps，62 float vectors）
- `generate.mts --check`（a2-parity）：PASS（96 steps，finalRevision 51）
- `cargo test -p aether-golden -p aether-authority`：全绿
  （golden 4、authority lib 50、boundary 9）

注：拒绝 **code** 双侧逐字一致（`PERSISTENCE_FAULT`）；message
为平台侧文本（TS/Rust 各自措辞），不在金标逐字面内。

## 6. 未验证 / 已知面（不宣称完成）

- 编辑器 https 与 file:// 各建一实体冒烟、导出 HTML 游戏
  file:// 冒烟（提案 §6）：**未跑**（本机无浏览器冒烟条件），
  NOT VERIFIED。安全上下文下 `crypto.randomUUID` 可用为平台
  事实，但未实测不宣称。
- 编辑器 store 层 `newUuid()` 抛错未捕获面：非安全上下文下
  表现为未捕获 `AetherError`；是否在编辑器加具名错误 UI 属
  后续工作，本次仅登记（§2 表末行）。
- Node 版本矩阵（<19）未实测；第 2 级 `getRandomValues` 路径
  以 mock 单测锁定。
- Windows/Android 原生熵源（Rust 非 Unix fail-closed）不在本
  项范围，维持 TD-049/TD-050(7) 登记。

## 7. 状态

TD-050(2) 熵残余：IMPLEMENTED + TESTED，待桥接 #52 关闭申请
裁决；裁决前不标 CLOSED。协议文档 §2.2 第 6 条、
`DEEP_VALIDATION_MATRIX.md` §5、TECHNICAL_DEBT.md TD-050 已
同步登记。
