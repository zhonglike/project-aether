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
 "aether-ipc": {"libc"},
 "aether-render": {"wgpu"},  # A1 既有渲染依赖（本次登记补齐，非 A3 新增）
 # A3 物理层：rapier3d（f32 物理引擎，serde-serialize 特性供快照
 # 序列化）、serde（封套元数据派生）、bincode（封套二进制编码）。
 # 理由与许可证清单见 docs/g15a/RAPIER_RUST.md。
 "aether-physics": {"rapier3d", "serde", "bincode"},
}
DEP_LINE = re.compile(r'^([a-zA-Z0-9_-]+) = (?:\{([^}]*)\}|"[^"]*")', re.M)
fail = 0
for toml in sorted((ROOT/"crates").glob("*/Cargo.toml")):
    text = toml.read_text()
    name = re.search(r'name = "([^"]+)"', text).group(1)
    deps = set(re.findall(r'^(aether-[a-z-]+) = \{ path', text, re.M))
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
