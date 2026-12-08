//! 权威边界证明（任务 4c）：公开 API 无权威写路径的机器审查。
//!
//! 扫描 lib.rs 的全部 `pub fn`，与白名单逐项比对：写入口只有
//! from_scene / rebuild_from_scene / sync_to_scene（三者只接受权威
//! 场景）；drain_events 只排空事件队列；其余全部只读查询。
//! 新增公开方法必须先过本审查（更新白名单 = 显式评审动作），
//! 任何 set_/insert/spawn/despawn 类绕过权威的写路径都会在此失败。

use std::collections::BTreeSet;

const LIB_SRC: &str = include_str!("../src/lib.rs");

/// 允许的公开方法全集（写入口 3 + 事件消费 1 + 只读查询）。
const ALLOWED_PUB_FNS: &[&str] = &[
    // crate 冒烟
    "crate_name",
    "dependency_names",
    // 写入口（只接受权威场景）
    "from_scene",
    "rebuild_from_scene",
    "sync_to_scene",
    // 事件队列消费（不改变镜像投影）
    "drain_events",
    "peek_events",
    "pending_event_count",
    // 投影与哈希（只读）
    "to_scene",
    "state_hash",
    "authoritative_hash",
    "scene_id",
    "sync_count",
    // 只读查询
    "handle_of",
    "uuid_of",
    "entity_count",
    "entities",
    "name",
    "parent",
    "parent_uuid",
    "children",
    "tags",
    "entity_field",
    "get_component",
    "has_component",
    "component_types",
    "all_component_types",
    "query",
    "query_by_tag",
    "transform",
    "collider",
    "rigidbody",
    // EntityHandle 只读
    "is_valid",
];

fn pub_fn_names(src: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for line in src.lines() {
        let t = line.trim_start();
        if let Some(rest) = t.strip_prefix("pub fn ") {
            let name: String = rest
                .chars()
                .take_while(|c| c.is_alphanumeric() || *c == '_')
                .collect();
            if !name.is_empty() {
                out.insert(name);
            }
        }
    }
    out
}

#[test]
fn public_api_has_no_authority_bypass() {
    let found = pub_fn_names(LIB_SRC);
    let allowed: BTreeSet<String> = ALLOWED_PUB_FNS.iter().map(|s| s.to_string()).collect();
    assert_eq!(
        found, allowed,
        "public API drifted from the reviewed allowlist; \
         new pub fns must be reviewed against the authority boundary"
    );
}

#[test]
fn no_mutator_named_public_fns() {
    // 双保险：即便白名单被误改，绕过权威的典型写路径命名仍被拦截。
    let found = pub_fn_names(LIB_SRC);
    for name in &found {
        for prefix in [
            "set_", "insert", "remove", "spawn", "despawn", "push", "clear", "apply_",
        ] {
            assert!(
                !name.starts_with(prefix),
                "forbidden mutator-style public fn: {name}"
            );
        }
    }
}

#[test]
fn mirror_fields_are_private() {
    // EcsMirror 字段必须全私有：外部代码无法直接改投影状态。
    let start = LIB_SRC.find("pub struct EcsMirror").expect("struct exists");
    let block = &LIB_SRC[start..];
    let end = block.find("\n}").expect("struct end");
    let fields_block = &block[..end];
    for line in fields_block.lines().skip(1) {
        let t = line.trim_start();
        if t.is_empty() || t.starts_with("//") {
            continue;
        }
        assert!(
            !t.starts_with("pub "),
            "EcsMirror field must be private: {t}"
        );
    }
}
