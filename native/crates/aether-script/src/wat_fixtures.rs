//! 测试/证据用 WASM 组件夹具（WAT 文本，wasmtime wat 特性解析）。
//! 全部夹具只经 Host API（aether:host/commands）或 WASI 导入
//! 表达意图；逃逸夹具以未授予导入验证能力缺席。

fn component(
    extra_imports: &str,
    extra_alias_lower: &str,
    core_imports: &str,
    with_exports: &str,
    core_body: &str,
) -> String {
    format!(
        r#"(component
  (import "aether:host/commands" (instance $host
    (export "submit" (func (param "code" u32) (param "arg0" u32) (param "arg1" s64) (result u32)))
    (export "state-hash-lo" (func (result u64)))
    (export "revision" (func (result u64)))
    (export "log" (func (param "code" u32)))
  ))
  {extra_imports}
  (alias export $host "submit" (func $submit))
  (alias export $host "state-hash-lo" (func $hash))
  (alias export $host "revision" (func $rev))
  (alias export $host "log" (func $log))
  (core func $submit-l (canon lower (func $submit)))
  (core func $hash-l (canon lower (func $hash)))
  (core func $rev-l (canon lower (func $rev)))
  (core func $log-l (canon lower (func $log)))
  {extra_alias_lower}
  (core module $m
    (import "host" "submit" (func $submit (param i32 i32 i64) (result i32)))
    (import "host" "state-hash-lo" (func $hash (result i64)))
    (import "host" "revision" (func $rev (result i64)))
    (import "host" "log" (func $log (param i32)))
    {core_imports}
    {core_body}
  )
  (core instance $i (instantiate $m (with "host" (instance
    (export "submit" (func $submit-l))
    (export "state-hash-lo" (func $hash-l))
    (export "revision" (func $rev-l))
    (export "log" (func $log-l))
    {with_exports}
  ))))
  (func (export "run") (result u32) (canon lift (core func $i "run")))
)"#
    )
}

fn simple(core_body: &str) -> String {
    component("", "", "", "", core_body)
}

/// 良性脚本：递增计数器并自检哈希变化（成功返回 42）。
pub fn benign_increment() -> String {
    simple(
        r#"(func (export "run") (result i32)
      (local $h0 i64) (local $s i32)
      (local.set $h0 (call $hash))
      (local.set $s (call $submit (i32.const 1) (i32.const 7) (i64.const 5)))
      (call $log (i32.const 1001))
      (if (result i32)
        (i32.and (i32.eqz (local.get $s)) (i64.ne (local.get $h0) (call $hash)))
        (then (i32.const 42))
        (else (i32.const 99))))"#,
    )
}

/// 越权脚本：调用未授予的 delete 命令（返回宿主状态码）。
pub fn capability_denied() -> String {
    simple(
        r#"(func (export "run") (result i32)
      (call $submit (i32.const 3) (i32.const 0) (i64.const 0)))"#,
    )
}

/// 未知命令码脚本（返回宿主状态码）。
pub fn unknown_command() -> String {
    simple(
        r#"(func (export "run") (result i32)
      (call $submit (i32.const 999) (i32.const 0) (i64.const 0)))"#,
    )
}

/// 全授予脚本：create 后 delete（成功返回 0）。
pub fn create_and_delete() -> String {
    simple(
        r#"(func (export "run") (result i32)
      (local $s1 i32) (local $s2 i32)
      (local.set $s1 (call $submit (i32.const 2) (i32.const 1) (i64.const 0)))
      (local.set $s2 (call $submit (i32.const 3) (i32.const 1) (i64.const 0)))
      (i32.add (i32.mul (local.get $s1) (i32.const 10)) (local.get $s2)))"#,
    )
}

/// 伪造 Host 调用：导入宿主不存在的 write-state 导出。
pub fn forged_host_call() -> String {
    component(
        "",
        "",
        "",
        "",
        r#"(func (export "run") (result i32) (i32.const 42))"#,
    )
    .replace(
        r#"(export "log" (func (param "code" u32)))"#,
        "(export \"log\" (func (param \"code\" u32)))\n    (export \"write-state\" (func (param \"x\" u32)))",
    )
}

/// 无限循环（fuel/时间配额终止对象）。
pub fn infinite_loop() -> String {
    simple(
        r#"(func (export "run") (result i32)
      (loop (br 0))
      unreachable)"#,
    )
}

/// 内存炸弹：无界 grow（内存配额终止对象）。
pub fn memory_bomb() -> String {
    simple(
        r#"(memory (export "memory") 1)
    (func (export "run") (result i32)
      (loop (drop (memory.grow (i32.const 1))) (br 0))
      unreachable)"#,
    )
}

/// 栈溢出：无界递归（栈配额终止对象）。
pub fn stack_overflow() -> String {
    simple(
        r#"(func $f (call $f))
    (func (export "run") (result i32)
      (call $f)
      (i32.const 0))"#,
    )
}

/// 逃逸：导入 WASI 环境变量接口（永不授予）。
pub fn wasi_env_escape() -> String {
    component(
        r#"(import "wasi:cli/environment@0.2.12" (instance $env
    (export "get-environment" (func (result (list (tuple string string)))))
  ))"#,
        "",
        "",
        "",
        r#"(func (export "run") (result i32) (i32.const 42))"#,
    )
}

/// 逃逸：导入 WASI 文件系统 preopens（永不授予）。
pub fn wasi_fs_escape() -> String {
    component(
        r#"(import "wasi:filesystem/preopens@0.2.12" (instance $pre
    (export "get-directories" (func (result (list (tuple u32 string)))))
  ))"#,
        "",
        "",
        "",
        r#"(func (export "run") (result i32) (i32.const 42))"#,
    )
}

/// 逃逸：导入 WASI TCP 创建套接字（永不授予）。
pub fn wasi_socket_escape() -> String {
    component(
        r#"(import "wasi:sockets/tcp-create-socket@0.2.12" (instance $tcp
    (export "create-tcp-socket" (func (param "family" u32) (result u32)))
  ))"#,
        "",
        "",
        "",
        r#"(func (export "run") (result i32) (i32.const 42))"#,
    )
}

/// clocks 授予对象：两次 monotonic now 单调不减返回 42。
pub fn wasi_clocks() -> String {
    component(
        r#"(import "wasi:clocks/monotonic-clock@0.2.12" (instance $clock
    (export "now" (func (result u64)))
  ))"#,
        r#"(alias export $clock "now" (func $now))
  (core func $now-l (canon lower (func $now)))"#,
        r#"(import "host" "now" (func $now (result i64)))"#,
        r#"(export "now" (func $now-l))"#,
        r#"(func (export "run") (result i32)
      (local $a i64) (local $b i64)
      (local.set $a (call $now))
      (local.set $b (call $now))
      (if (result i32) (i64.ge_u (local.get $b) (local.get $a))
        (then (i32.const 42)) (else (i32.const 43))))"#,
    )
}

/// random 授予对象：两次 get-random-u64 不全为零返回 42。
pub fn wasi_random() -> String {
    component(
        r#"(import "wasi:random/random@0.2.12" (instance $rand
    (export "get-random-u64" (func (result u64)))
  ))"#,
        r#"(alias export $rand "get-random-u64" (func $randu))
  (core func $randu-l (canon lower (func $randu)))"#,
        r#"(import "host" "get-random-u64" (func $randu (result i64)))"#,
        r#"(export "get-random-u64" (func $randu-l))"#,
        r#"(func (export "run") (result i32)
      (if (result i32)
        (i64.ne (i64.or (call $randu) (call $randu)) (i64.const 0))
        (then (i32.const 42)) (else (i32.const 43))))"#,
    )
}

/// stdio 授予对象：取得 stdout 流句柄并释放（成功返回 42）。
/// 写入路径（list<u8> 规范 ABI）未手写夹具，捕获管道接线由
/// 宿主侧断言；本夹具证明 stdio 能力门控（未授予即实例化失败）。
pub fn wasi_stdio() -> String {
    component(
        r#"(import "wasi:io/streams@0.2.12" (instance $streams
    (export "output-stream" (type $os (sub resource)))
  ))
  (alias export $streams "output-stream" (type $os))
  (import "wasi:cli/stdout@0.2.12" (instance $stdout
    (export "get-stdout" (func (result (own $os))))
  ))"#,
        r#"(alias export $stdout "get-stdout" (func $getstdout))
  (core func $getstdout-l (canon lower (func $getstdout)))
  (core func $drop-os (canon resource.drop $os))"#,
        r#"(import "host" "get-stdout" (func $getstdout (result i32)))
    (import "host" "drop-os" (func $dropos (param i32)))"#,
        r#"(export "get-stdout" (func $getstdout-l))
    (export "drop-os" (func $drop-os))"#,
        r#"(func (export "run") (result i32)
      (call $dropos (call $getstdout))
      (i32.const 42))"#,
    )
}
