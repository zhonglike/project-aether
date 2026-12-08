#!/usr/bin/env python3
"""依赖方向自动检查：解析各 crate Cargo.toml 内部依赖，与设计允许表比对；违规退出 1。

A3 增补外部依赖允许表：外部依赖同样按 crate 登记（新增外部依赖须
在此登记并注明理由，许可证须在 docs/g15a/VENDOR_POLICY.md §1
允许集内，清单由 tools/third-party-licenses.py 核对）。
aether-physics 的 rapier3d/serde/bincode 登记见 docs/g15a/RAPIER_RUST.md。
"""
import pathlib, re, sys
ROOT = pathlib.Path(__file__).resolve().parent.parent
ALLOWED = {
 "aether-core-types": set(),
 "aether-scene": {"aether-core-types"},
 "aether-ecs": {"aether-core-types","aether-scene"},
 "aether-authority": {"aether-core-types","aether-scene","aether-ecs"},
 "aether-assets": {"aether-core-types"},
 "aether-physics": {"aether-core-types","aether-ecs"},
 "aether-render": {"aether-core-types","aether-ecs","aether-assets"},
 "aether-audio": {"aether-core-types"},
 "aether-input": {"aether-core-types"},
 "aether-vn": {"aether-core-types","aether-scene"},
 "aether-racing": {"aether-core-types","aether-physics"},
 "aether-script": {"aether-core-types","aether-authority"},
 "aether-ipc": {"aether-core-types","aether-authority"},
 "aether-player": {"aether-core-types","aether-scene","aether-ecs","aether-authority","aether-assets","aether-physics","aether-render","aether-audio","aether-input","aether-vn","aether-racing","aether-script","aether-ipc"},
 "aether-golden": {"aether-core-types","aether-scene","aether-authority","aether-vn","aether-racing"},
}
FORBIDDEN = {  # 结构禁令（HF-11/13 骨架）
 "aether-authority": {"aether-render","aether-audio","aether-player","aether-script","aether-ipc"},
 "aether-render": {"aether-authority"},
 "aether-script": {"aether-ecs","aether-scene","aether-render","aether-physics"},
}
EXTERNAL_ALLOWED = {  # 外部依赖登记表（crate -> 允许的 crates.io 依赖）
 "aether-core-types": {"serde_json"},
 "aether-authority": {"serde_json"},
 "aether-golden": {"serde_json"},
 # A4 原生 VN 运行时：serde_json 承载故事格式 v1 / 存档 JSON 解析与
 # canonical 哈希输入构造（与 aether-core-types 同口径，MIT/Apache-2.0）。
 "aether-vn": {"serde_json"},
 "aether-ipc": {"libc"},
 # aether-render 外部依赖登记见下方 A4 条目（wgpu 为 A1 既有）
 # A3 物理层：rapier3d（f32 物理引擎，serde-serialize 特性供快照
 # 序列化）、serde（封套元数据派生）、bincode（封套二进制编码）。
 # 理由与许可证清单见 docs/g15a/RAPIER_RUST.md。
 "aether-physics": {"rapier3d", "serde", "bincode"},
 # A4 音频/文本/WASM（Audio+Text+WASM 工作包）：cpal 0.18.2
 # （Apache-2.0）、cosmic-text 0.19.0（MIT OR Apache-2.0）、
 # wasmtime/wasmtime-wasi 51.0.1（Apache-2.0 WITH LLVM-exception）。
 # 版本/许可证/传递依赖登记见 docs/g15a/A4_DEPS.md；文本落 render
 # 呈现层（VN 不依赖 render，方向不变）；脚本宿主仅经 authority
 # 命令路径影响世界（方向不变）。
 "aether-audio": {"cpal"},
 "aether-render": {"wgpu", "cosmic-text"},
 "aether-script": {"wasmtime", "wasmtime-wasi"},
 # A4 Rendering+Input 工作包：winit 0.30（Apache-2.0）窗口冒烟与
 # 输入事件归一化适配；渲染/输入核心不依赖 winit 类型。
 "aether-input": {"winit"},
 # A4 三切片集成测试（aether-player dev-dep）：serde_json 构造 VN
 # 故事夹具（与 aether-vn 同口径，仅测试不进库依赖图）。
 "aether-player": {"serde_json"},
}
EXTERNAL_ALLOWED["aether-render"] = {"wgpu", "cosmic-text", "winit", "unicode-script"}  # A4 增 winit；unicode-script 为 cosmic-text Fallback 参数类型直连
# dev-dependencies 允许表（仅测试/示例，不进库依赖图）：A4 Input
# 的意图→A2 命令路径集成验证用 aether-authority（库代码无此边，
# 由 aether-input 的 API 审查测试拦截）。
DEV_ALLOWED = {
 "aether-input": {"aether-authority"},
}
DEP_LINE = re.compile(r'^([a-zA-Z0-9_-]+) = (?:\{([^}]*)\}|"[^"]*")', re.M)
fail = 0
for toml in sorted((ROOT/"crates").glob("*/Cargo.toml")):
    text = toml.read_text()
    name = re.search(r'name = "([^"]+)"', text).group(1)
    deps = set(re.findall(r'^(aether-[a-z-]+) = \{ path', text, re.M))
    # dev-dependencies 段内的内部依赖单列核对（不进库依赖图）
    dev_deps = set()
    in_dev = False
    for line in text.splitlines():
        if re.match(r'^\[dev-dependencies\]', line):
            in_dev = True
            continue
        if line.startswith('['):
            in_dev = False
        if in_dev:
            m = re.match(r'^(aether-[a-z-]+) = \{ path', line)
            if m:
                dev_deps.add(m.group(1))
    deps -= dev_deps
    dev_extra = dev_deps - DEV_ALLOWED.get(name, set())
    if dev_extra: print(f"  FAIL dev deps not registered: {sorted(dev_extra)}"); fail = 1
    extra = deps - ALLOWED.get(name, set())
    bad = deps & FORBIDDEN.get(name, set())
    # 外部依赖：依赖段内非 path、非 workspace 的条目
    external = set()
    in_deps = False
    for line in text.splitlines():
        if re.match(r'^\[(dev-)?dependencies\]', line):
            in_deps = True
            continue
        if line.startswith('['):
            in_deps = False
        if in_deps:
            m = DEP_LINE.match(line)
            if m and 'path' not in (m.group(2) or '') and m.group(1) not in deps:
                external.add(m.group(1))
    ext_extra = external - EXTERNAL_ALLOWED.get(name, set())
    print(f"{name}: deps={sorted(deps)} external={sorted(external)}")
    if extra: print(f"  FAIL extra deps not in design: {sorted(extra)}"); fail = 1
    if bad: print(f"  FAIL forbidden deps: {sorted(bad)}"); fail = 1
    if ext_extra: print(f"  FAIL external deps not registered: {sorted(ext_extra)}"); fail = 1
print("DEPENDENCY CHECK:", "FAIL" if fail else "PASS")
sys.exit(fail)
