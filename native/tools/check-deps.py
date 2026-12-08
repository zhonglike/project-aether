#!/usr/bin/env python3
"""依赖方向自动检查：解析各 crate Cargo.toml 内部依赖，与设计允许表比对；违规退出 1。"""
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
fail = 0
for toml in sorted((ROOT/"crates").glob("*/Cargo.toml")):
    text = toml.read_text()
    name = re.search(r'name = "([^"]+)"', text).group(1)
    deps = set(re.findall(r'^(aether-[a-z-]+) = \{ path', text, re.M))
    extra = deps - ALLOWED.get(name, set())
    bad = deps & FORBIDDEN.get(name, set())
    print(f"{name}: deps={sorted(deps)}")
    if extra: print(f"  FAIL extra deps not in design: {sorted(extra)}"); fail = 1
    if bad: print(f"  FAIL forbidden deps: {sorted(bad)}"); fail = 1
print("DEPENDENCY CHECK:", "FAIL" if fail else "PASS")
sys.exit(fail)
