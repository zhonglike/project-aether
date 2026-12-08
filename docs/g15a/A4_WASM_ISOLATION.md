# G15-A A4 WASM Component 隔离结论（aether-script，Q-06）

状态：A4 证据结论。**隔离与五项配额均已实证，脚本能力按
Q-06 保持启用（配额内）；任一不可证即关闭的触发条件未成立。**
证据：`docs/evidence/g15a-a4/wasm/isolation-cases.json` +
`crates/aether-script/tests/wasm_a4.rs`（19 项全过）。

## 宿主构成

- wasmtime 51.0.1 + wasmtime-wasi 51.0.1（Apache-2.0 WITH
  LLVM-exception），特性最小化见 `A4_DEPS.md`。Cranelift JIT
  后端；fuel 计量 + epoch 中断 + max_wasm_stack +
  ResourceLimiter 内存/表限制。
- Host API 仅 `aether:host/commands` 四函数：`submit`（命令码
  → M0 信封 → `Executor::submit`）、`state-hash-lo`（哈希变化
  探测）、`revision`、`log`。脚本不持有场景引用；命令面为
  4 条 M0 子集命令的码表（incrementCounter/entity.create/
  entity.delete/entity.rename），参数由宿主构造。
- 脚本 actor 仅授予 `scene.edit`；owner 级能力永不授予。
  执行器层拒绝（PERMISSION_DENIED/REVOKED 等）原样入审计。

## 隔离证明（逃逸测试）

| 攻击面 | 结果 |
|---|---|
| 文件系统（wasi:filesystem/preopens 导入） | 默认与授予 clocks/random/stdio 后均 SCRIPT_MISSING_IMPORT（接口未链接，实例化即失败） |
| 网络（wasi:sockets/tcp-create-socket） | SCRIPT_MISSING_IMPORT |
| 环境变量（wasi:cli/environment） | SCRIPT_MISSING_IMPORT |
| Shell/进程 | Host API 与 WASI 链接面均无此能力（结构性缺席）；WASI allowlist 中 filesystem/environment/network 置 true 具名 SCRIPT_WASI_NOT_GRANTABLE |
| 伪造 Host 调用（导入不存在的 write-state） | SCRIPT_MISSING_IMPORT（实例化拒绝） |
| 越权命令（未授予 delete） | SCRIPT_CAPABILITY_DENIED + 审计，哈希不变 |
| 未知命令码 999 | SCRIPT_UNKNOWN_COMMAND + 审计，哈希不变 |
| 无限循环 | fuel 配额 SCRIPT_FUEL_EXHAUSTED / 时间配额 SCRIPT_TIME_QUOTA，哈希不变 |
| 内存炸弹（无界 grow） | SCRIPT_MEMORY_QUOTA（ResourceLimiter 拒绝→trap），哈希不变 |
| 栈溢出（无界递归） | SCRIPT_STACK_QUOTA，哈希不变 |
| 实例数超限 | SCRIPT_INSTANCE_QUOTA_EXCEEDED，释放后恢复 |

WASI 授予面：clocks（wall/monotonic）、random（get-random-u64）、
stdio_capture（stdin 关闭、stdout/stderr 捕获管道 64KiB）逐接口
链接；未授予接口在 linker 中不存在（能力缺席而非运行时拒绝）。
WasiCtx 另行显式 allow_tcp/udp/ip_name_lookup=false、无 env/args/
preopens（纵深防御）。

## 配额审计

每次 run 产出 RunReport（outcome 码/fuel 消耗/哈希与 revision
前后）并入审计日志；每次 submit 决策（提交/能力拒绝/未知码/
执行器拒绝）入审计（actor/详情/哈希前后/revision）。配额终止
后宿主重建 Store 恢复可用性（wasmtime 组件 trap 后 entered
残留态的确定性恢复路径），权威状态与审计经 into_data 保留，
全部存活实例句柄失效（后续调用具名 SCRIPT_UNKNOWN_INSTANCE）。

## 边界与未验证项

- guest 夹具为手写 WAT 组件（原始类型 Host API）；字符串/列表
  规范 ABI 的 Host API 扩展未做（命令参数由宿主按码构造，
  无需 guest 传字符串）——若未来 Host API 需复杂类型，须补
  realloc/memory 规范 ABI 夹具并复测逃逸面。
- stdio 写入路径（streams.write 的 list<u8> 规范 ABI）未以
  guest 夹具实证；已实证的是 stdio 能力门控（未授予即实例化
  失败、授予后可取得流句柄）与捕获管道接线。写入字节级证据
  登记 NOT VERIFIED。
- 多线程 guest（wasm threads）未启用（特性未开）；组件模型
  async 未启用。
- Rhai：接口预留、ENABLED=false、调用具名
  SCRIPT_RHAI_NOT_ENABLED；未以 Rhai 降级替代任何结论。
- 性能：JIT 编译与 fuel 开销未做基准（非 A4 验收面）；
  构建体积影响见 A4_DEPS.md。
