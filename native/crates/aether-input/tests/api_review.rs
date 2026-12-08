//! API 审查测试：输入层库代码无权威直写面。
//! - src/*.rs（库代码）不得引用 aether-authority / Executor；
//! - Cargo.toml [dependencies] 不得含 aether-authority
//!   （仅 dev-dependencies 集成验证允许，见 check-deps.py）；
//! - WorldView trait 只有只读方法（源码面断言：无 &mut self）。

use std::path::PathBuf;

fn crate_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

#[test]
fn library_sources_have_no_authority_references() {
    let src = crate_root().join("src");
    let mut checked = 0;
    for entry in std::fs::read_dir(&src).expect("read src") {
        let path = entry.expect("entry").path();
        if path.extension().and_then(|e| e.to_str()) != Some("rs") {
            continue;
        }
        let text = std::fs::read_to_string(&path).expect("read rs");
        // 只扫代码行（注释中的架构说明允许提及权威层）
        let code: String = text
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n");
        for token in ["aether_authority", "aether-authority", "Executor"] {
            let text = &code;
            assert!(
                !text.contains(token),
                "{} must not reference {token} (input layer has no authority write path)",
                path.display()
            );
        }
        checked += 1;
    }
    assert!(checked >= 5, "expected library sources, checked {checked}");
}

#[test]
fn cargo_dependencies_have_no_authority_edge() {
    let toml = std::fs::read_to_string(crate_root().join("Cargo.toml")).expect("toml");
    let mut in_deps = false;
    for line in toml.lines() {
        if line.trim() == "[dependencies]" {
            in_deps = true;
            continue;
        }
        if line.starts_with('[') {
            in_deps = false;
        }
        if in_deps {
            assert!(
                !line.contains("aether-authority"),
                "[dependencies] must not contain aether-authority: {line}"
            );
        }
    }
}

#[test]
fn world_view_is_read_only() {
    let intent_src =
        std::fs::read_to_string(crate_root().join("src/intent.rs")).expect("intent.rs");
    let view_start = intent_src
        .find("pub trait WorldView")
        .expect("WorldView trait exists");
    let view_end = intent_src[view_start..]
        .find("\n}")
        .map(|i| view_start + i)
        .expect("trait end");
    let trait_text = &intent_src[view_start..view_end];
    assert!(
        !trait_text.contains("&mut self"),
        "WorldView must be read-only (no &mut self methods)"
    );
    assert!(
        !trait_text.contains("fn submit"),
        "WorldView must not expose submit"
    );
}
