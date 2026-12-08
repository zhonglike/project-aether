//! A4 原生 VN 运行时测试：语义子集逐项对照 TS（flags 真值表、
//! labels/jumps/call-return/when-else/macros/region/movie/recollection、
//! 信任门控、多结局结算、存档 SAVE_* 拒绝码、音频/剧情分离、资源
//! 具名拒绝），并在《潮汐信》样本上实际走通双结局。

use serde_json::{json, Value};

use aether_vn::{
    check_asset_files, eval_condition, expand_macros, validate_story, Condition, FlagValue,
    SkipMode, VnEvent, VnRuntime, VnRuntimeOptions, VnValidateOptions,
};

const FIXED_NOW: &str = "2026-12-09T00:00:00.000Z";

fn runtime(story: &Value) -> VnRuntime {
    VnRuntime::new(
        story,
        VnRuntimeOptions {
            now: Some(Box::new(|| FIXED_NOW.to_string())),
            initial_read_lines: Vec::new(),
            initial_cgs: Vec::new(),
        },
    )
}

fn parity_story() -> Value {
    json!({
        "formatVersion": 1, "id": "parity", "titleKey": "t", "version": "1.0.0", "startScene": "s1",
        "characters": [{"id": "hero", "nameKey": "hero.name", "expressions": {"normal": "art/hero.webp", "smile": "art/hero-smile.webp"}}],
        "scenes": [
            {
                "id": "s1", "background": "art/bg.webp",
                "sprites": [{"character": "hero", "expression": "normal", "position": "center"}],
                "lines": [
                    {"speaker": "hero", "textKey": "s1.0", "label": "top"},
                    {"textKey": "s1.1", "call": "sub:inner"},
                    {"speaker": "hero", "textKey": "s1.2", "sprites": [{"character": "hero", "expression": "smile", "position": "left"}]},
                    {"textKey": "s1.rich", "when": {"flag": "gold", "op": "gte", "value": 5}, "condGroup": "gold"},
                    {"textKey": "s1.poor", "elseOf": true, "condGroup": "gold"}
                ],
                "choices": [
                    {"textKey": "s1.c0", "target": "s2", "effects": [{"flag": "gold", "op": "add", "value": 10}]},
                    {"textKey": "s1.c1", "target": "s3", "condition": {"flag": "gold", "op": "gte", "value": 5}},
                    {"textKey": "s1.c2", "target": "s3"}
                ]
            },
            {
                "id": "sub",
                "lines": [
                    {"textKey": "sub.0", "label": "inner"},
                    {"textKey": "", "return": true}
                ],
                "next": "s3"
            },
            {
                "id": "s2",
                "lines": [{"textKey": "s2.0", "unlockCg": "cg1"}],
                "next": "end_good"
            },
            {
                "id": "s3",
                "lines": [{"textKey": "s3.0"}],
                "next": "end_normal"
            },
            {"id": "end_good", "lines": [{"textKey": "eg.0"}], "ending": "good"},
            {"id": "end_normal", "lines": [{"textKey": "en.0"}], "ending": "normal"}
        ],
        "endings": [
            {"id": "good", "titleKey": "end.good", "kind": "good"},
            {"id": "normal", "titleKey": "end.normal", "kind": "normal"}
        ],
        "cgs": [{"id": "cg1", "titleKey": "cg.1", "asset": "art/cg1.webp"}]
    })
}

fn drive_to_choices(rt: &mut VnRuntime) {
    for _ in 0..50 {
        if rt.view().choices.is_some() || rt.is_finished() {
            return;
        }
        rt.advance().unwrap();
    }
    panic!("choices never presented");
}

fn drive_to_end(rt: &mut VnRuntime) {
    for _ in 0..200 {
        if rt.is_finished() {
            return;
        }
        let view = rt.view();
        if view.movie_pending {
            rt.end_movie().unwrap();
        } else if view.choices.is_some() {
            rt.choose(0).unwrap();
        } else {
            rt.advance().unwrap();
        }
    }
    panic!("never finished");
}

#[test]
fn condition_truth_table_matches_ts() {
    let mut flags = aether_vn::FlagStore::new();
    flags.insert("n".into(), FlagValue::Num(3.0));
    flags.insert("s".into(), FlagValue::Str("3".into()));
    flags.insert("b".into(), FlagValue::Bool(true));
    flags.insert("empty".into(), FlagValue::Str(String::new()));
    let ev = |v: Value| eval_condition(&Condition::from_value(&v).unwrap(), &flags);
    // eq 严格类型：1 !== "1"，true !== 1。
    assert!(ev(json!({"flag": "n", "op": "eq", "value": 3})));
    assert!(!ev(json!({"flag": "n", "op": "eq", "value": "3"})));
    assert!(!ev(json!({"flag": "b", "op": "eq", "value": 1})));
    // ne 未设置即 true。
    assert!(ev(json!({"flag": "missing", "op": "ne", "value": 1})));
    assert!(!ev(json!({"flag": "missing", "op": "eq", "value": 1})));
    // 数值比较强转："3" >= 3。
    assert!(ev(json!({"flag": "s", "op": "gte", "value": 3})));
    assert!(ev(json!({"flag": "b", "op": "gt", "value": 0})));
    // 非数值侧 → false，永不 NaN-true。
    {
        let mut flags2 = flags.clone();
        flags2.insert("word".into(), FlagValue::Str("abc".into()));
        assert!(!eval_condition(
            &Condition::from_value(&json!({"flag": "word", "op": "gt", "value": 0})).unwrap(),
            &flags2
        ));
    }
    // truthy/falsy/set/unset。
    assert!(ev(json!({"flag": "b", "op": "truthy"})));
    assert!(ev(json!({"flag": "empty", "op": "falsy"})));
    assert!(ev(json!({"flag": "missing", "op": "falsy"})));
    assert!(ev(json!({"flag": "n", "op": "set"})));
    assert!(ev(json!({"flag": "missing", "op": "unset"})));
    // 组合子。
    assert!(ev(
        json!({"all": [{"flag": "n", "op": "gt", "value": 1}, {"not": {"flag": "missing", "op": "set"}}]})
    ));
    assert!(ev(
        json!({"any": [{"flag": "n", "op": "lt", "value": 1}, {"flag": "b", "op": "truthy"}]})
    ));
}

#[test]
fn call_return_when_else_and_trust_gating() {
    let story = parity_story();
    let mut rt = runtime(&story);
    let events = rt.start().unwrap();
    assert_eq!(events[0].encode(), "scene:s1");
    assert_eq!(events[1].encode(), "line:s1:0");
    // advance → call sub:inner → sub.0
    let events = rt.advance().unwrap();
    assert!(
        events.iter().any(|e| e.encode() == "line:sub:0"),
        "{events:?}"
    );
    // advance → return → s1.2（立绘换 smile/left）
    let events = rt.advance().unwrap();
    assert!(
        events.iter().any(|e| e.encode() == "line:s1:2"),
        "{events:?}"
    );
    assert_eq!(rt.view().sprites[0].expression, "smile");
    // gold 未设置 → when 失败 → else 行 s1.poor（下标 4）
    let events = rt.advance().unwrap();
    assert!(
        events.iter().any(|e| e.encode() == "line:s1:4"),
        "{events:?}"
    );
    // 选项：c1 被 gold>=5 门控隐藏 → 可见 [0, 2]
    let events = rt.advance().unwrap();
    assert!(
        events.iter().any(|e| e.encode() == "choices:s1:[0,2]"),
        "{events:?}"
    );
    // 选 c0（gold += 10）→ s2 → CG 解锁 → good 结局
    rt.choose(0).unwrap();
    assert_eq!(rt.get_flags().get("gold"), Some(&FlagValue::Num(10.0)));
    drive_to_end(&mut rt);
    assert_eq!(rt.ending_id(), Some("good"));
    assert_eq!(rt.get_unlocked_cgs(), vec!["cg1".to_string()]);
    assert_eq!(rt.get_visited_endings(), vec!["good".to_string()]);
    // backlog 记录了所选选项。
    assert!(rt
        .get_backlog()
        .iter()
        .any(|b| b.is_choice && b.text_key == "s1.c0"));
}

#[test]
fn gated_choice_hidden_until_trust_and_normal_ending() {
    let story = parity_story();
    let mut rt = runtime(&story);
    rt.start().unwrap();
    drive_to_choices(&mut rt);
    // 可见第二项是 c2（原下标 2）→ s3 → normal
    rt.choose(1).unwrap();
    drive_to_end(&mut rt);
    assert_eq!(rt.ending_id(), Some("normal"));
}

#[test]
fn label_jump_via_next_and_region() {
    let mut story = parity_story();
    // s3 改为 region 跳 s1:top（label 跳转 + region 激活）。
    story["scenes"][3]["regions"] = json!([{"x": 0, "y": 0, "w": 10, "h": 10, "target": "s1:top"}]);
    let mut rt = runtime(&story);
    rt.start().unwrap();
    drive_to_choices(&mut rt);
    rt.choose(1).unwrap(); // → s3
    assert_eq!(rt.scene_id(), "s3");
    assert_eq!(rt.view().regions.len(), 1);
    let events = rt.activate_region(0).unwrap();
    assert!(
        events.iter().any(|e| e.encode() == "line:s1:0"),
        "{events:?}"
    );
    // region 越界具名拒绝。
    let err = rt.activate_region(9).unwrap_err();
    assert_eq!(err.code, "REGION_INDEX");
}

#[test]
fn movie_blocks_advance_until_end_movie() {
    let mut story = parity_story();
    story["scenes"][0]["movie"] = json!({"src": "movie/op.webm", "skippable": true});
    let mut rt = runtime(&story);
    let events = rt.start().unwrap();
    assert_eq!(events.len(), 1, "movie 场景只发 scene 事件");
    assert!(rt.view().movie_pending);
    assert!(rt.advance().unwrap().is_empty(), "movie 阻塞 advance");
    let events = rt.end_movie().unwrap();
    assert!(
        events.iter().any(|e| e.encode() == "line:s1:0"),
        "{events:?}"
    );
    assert!(
        rt.end_movie().unwrap().is_empty(),
        "无 movie 时 end_movie 为空"
    );
}

#[test]
fn macros_expand_and_unknown_macro_named() {
    let mut story = parity_story();
    story["macros"] = json!({
        "note": {"params": ["key"], "lines": [{"textKey": "${key}"}, {"textKey": "macro.tail", "effects": [{"flag": "noted_${key}", "op": "set", "value": true}]}]}
    });
    story["scenes"][2]["lines"] =
        json!([{"textKey": "", "macro": "note", "args": {"key": "hello"}}]);
    let (expanded, issues) = expand_macros(&story);
    assert!(issues.is_empty(), "{issues:?}");
    let s2_lines = expanded["scenes"][2]["lines"].as_array().unwrap();
    assert_eq!(s2_lines.len(), 2);
    assert_eq!(s2_lines[0]["textKey"], "hello");
    assert_eq!(s2_lines[1]["effects"][0]["flag"], "noted_hello");
    // 运行时实际走通宏展开行。
    let mut rt = runtime(&story);
    rt.start().unwrap();
    drive_to_choices(&mut rt);
    rt.choose(0).unwrap(); // s2 首行 hello
    rt.advance().unwrap(); // macro.tail 行带 effects
    assert_eq!(
        rt.get_flags().get("noted_hello"),
        Some(&FlagValue::Bool(true))
    );
    // 未知宏：校验具名 MACRO 错误，运行时丢弃该行（TS 同行为）。
    story["scenes"][2]["lines"] = json!([{"textKey": "", "macro": "nope"}]);
    let result = validate_story(&story, &VnValidateOptions::default());
    assert!(!result.ok);
    assert!(result
        .issues
        .iter()
        .any(|i| i.code == "MACRO" && i.message.contains("nope")));
}

#[test]
fn recollection_start_at() {
    let story = parity_story();
    let mut rt = runtime(&story);
    rt.start_at("s2").unwrap();
    assert_eq!(rt.scene_id(), "s2");
    drive_to_end(&mut rt);
    assert_eq!(rt.ending_id(), Some("good"));
    let err = rt.start_at("ghost").unwrap_err();
    assert_eq!(err.code, "SCENE_MISSING");
}

#[test]
fn skip_read_and_skip_all() {
    let story = parity_story();
    let mut rt = runtime(&story);
    rt.skip_mode = SkipMode::All;
    rt.start().unwrap();
    rt.advance().unwrap();
    assert!(rt.view().choices.is_some(), "skip-all 冲到选项屏");
    // skip-read：已读集合为空 → 只步进一行。
    let mut rt2 = runtime(&story);
    rt2.skip_mode = SkipMode::Read;
    rt2.start().unwrap();
    let events = rt2.advance().unwrap();
    assert_eq!(
        events
            .iter()
            .filter(|e| matches!(e, VnEvent::Line { .. }))
            .count(),
        1
    );
}

#[test]
fn save_restore_roundtrip_and_mid_choice() {
    let story = parity_story();
    let mut rt = runtime(&story);
    rt.start().unwrap();
    drive_to_choices(&mut rt);
    let save = rt.snapshot().unwrap();
    assert_eq!(save["choicesPending"], true);
    let hash_at_save = rt.story_state_hash();
    // 恢复到新运行时：选项重呈、flags 精确、哈希一致。
    let mut rt2 = runtime(&story);
    let events = rt2.restore(&save).unwrap();
    assert!(
        events.iter().any(|e| e.encode() == "choices:s1:[0,2]"),
        "{events:?}"
    );
    assert_eq!(rt2.story_state_hash(), hash_at_save);
    rt2.choose(0).unwrap();
    drive_to_end(&mut rt2);
    assert_eq!(rt2.ending_id(), Some("good"));
    // 原运行时同选同结局同哈希（恢复不重放行效果）。
    rt.choose(0).unwrap();
    drive_to_end(&mut rt);
    assert_eq!(rt.story_state_hash(), rt2.story_state_hash());
}

#[test]
fn save_rejection_codes_match_ts() {
    let story = parity_story();
    let mut rt = runtime(&story);
    rt.start().unwrap();
    let save = rt.snapshot().unwrap();
    let mut rt2 = runtime(&story);
    // SAVE_FORMAT
    let mut bad = save.clone();
    bad["formatVersion"] = json!(2);
    assert_eq!(rt2.restore(&bad).unwrap_err().code, "SAVE_FORMAT");
    // SAVE_STORY_MISMATCH
    let mut bad = save.clone();
    bad["storyId"] = json!("other");
    assert_eq!(rt2.restore(&bad).unwrap_err().code, "SAVE_STORY_MISMATCH");
    // SAVE_INTEGRITY（篡改 flags 不更新哈希）
    let mut bad = save.clone();
    bad["flags"] = json!({"gold": 999});
    assert_eq!(rt2.restore(&bad).unwrap_err().code, "SAVE_INTEGRITY");
    // SAVE_SCENE / SAVE_LINE（重算完整性后仍具名拒绝）
    let resign = |mut v: Value| -> Value {
        v.as_object_mut().unwrap().remove("integrity");
        let integrity =
            aether_core_types::sha256_hex(aether_core_types::canonical_stringify(&v).as_bytes());
        v["integrity"] = json!(integrity);
        v
    };
    let mut bad = save.clone();
    bad["sceneId"] = json!("ghost");
    assert_eq!(rt2.restore(&resign(bad)).unwrap_err().code, "SAVE_SCENE");
    let mut bad = save.clone();
    bad["lineIndex"] = json!(99);
    assert_eq!(rt2.restore(&resign(bad)).unwrap_err().code, "SAVE_LINE");
    let mut bad = save.clone();
    bad["lineIndex"] = json!(-2);
    assert_eq!(rt2.restore(&resign(bad)).unwrap_err().code, "SAVE_LINE");
}

#[test]
fn audio_playback_state_separated_from_story_hash() {
    let story = parity_story();
    let mut rt = runtime(&story);
    rt.start().unwrap();
    rt.advance().unwrap();
    let hash_before = rt.story_state_hash();
    let save_before = rt.snapshot().unwrap();
    // 设备层动作：切设备、推进时钟、暂停、同步 BGM 意图。
    rt.audio.set_device("usb-headset");
    rt.audio.sync_to_intent(&rt.view().bgm.clone());
    rt.audio.advance_clock(60_000);
    rt.audio.pause();
    rt.audio.voice_src = Some("voice/x.ogg".into());
    assert_eq!(rt.story_state_hash(), hash_before, "音频状态不进剧情哈希");
    let save_after = rt.snapshot().unwrap();
    assert_eq!(save_after["integrity"], save_before["integrity"]);
    let save_text = save_after.to_string();
    assert!(!save_text.contains("usb-headset") && !save_text.contains("bgm_position"));
    // checkpoint 衔接：存档值经 core state_hash 稳定（嵌入 checkpoint 可验）。
    let h1 = aether_core_types::state_hash(&save_after);
    let mut rt2 = runtime(&story);
    rt2.restore(&save_after).unwrap();
    assert_eq!(aether_core_types::state_hash(&rt2.snapshot().unwrap()), h1);
}

#[test]
fn resource_references_named_rejection() {
    let mut story = parity_story();
    // 未知说话者 / 未知立绘角色 / 未知表情 / 悬空目标 / 未知结局 / 未知 CG
    story["scenes"][0]["lines"][0]["speaker"] = json!("ghost");
    story["scenes"][0]["sprites"] =
        json!([{"character": "ghost", "expression": "normal", "position": "center"}]);
    story["scenes"][0]["lines"][2]["sprites"] =
        json!([{"character": "hero", "expression": "angry", "position": "middle"}]);
    story["scenes"][0]["choices"][0]["target"] = json!("nowhere");
    story["scenes"][0]["choices"][1]["target"] = json!("s3:missing-label");
    story["scenes"][4]["ending"] = json!("secret");
    story["scenes"][2]["lines"][0]["unlockCg"] = json!("cgX");
    let result = validate_story(&story, &VnValidateOptions::default());
    assert!(!result.ok);
    let codes: Vec<&str> = result.issues.iter().map(|i| i.code.as_str()).collect();
    for expected in [
        "LINE_SPEAKER",
        "SPRITE_CHARACTER",
        "SPRITE_EXPRESSION",
        "SPRITE_POSITION",
        "TARGET_SCENE",
        "TARGET_LABEL",
        "SCENE_ENDING",
        "LINE_CG",
    ] {
        assert!(codes.contains(&expected), "missing {expected}: {codes:?}");
    }
    // 合法故事通过校验。
    let ok = validate_story(&parity_story(), &VnValidateOptions::default());
    assert!(ok.ok, "{:?}", ok.issues);
}

#[test]
fn backlog_cap_and_choice_errors() {
    let story = parity_story();
    let mut rt = runtime(&story);
    assert_eq!(rt.choose(0).unwrap_err().code, "NOT_STARTED");
    rt.start().unwrap();
    assert_eq!(rt.choose(0).unwrap_err().code, "NO_CHOICES");
    drive_to_choices(&mut rt);
    assert_eq!(rt.choose(9).unwrap_err().code, "CHOICE_INDEX");
}

#[test]
fn call_depth_and_empty_return_stuck() {
    let mut story = parity_story();
    story["scenes"][1]["lines"] = json!([
        {"textKey": "sub.0", "label": "inner", "call": "sub:inner"}
    ]);
    let mut rt = runtime(&story);
    rt.start().unwrap();
    let events = rt.advance().unwrap();
    assert!(
        events
            .iter()
            .any(|e| e.encode().contains("call depth exceeded")),
        "{events:?}"
    );
    // 空栈 return → stuck（非崩溃）。
    let mut story2 = parity_story();
    story2["scenes"][0]["lines"] = json!([{"textKey": "", "return": true}]);
    let mut rt2 = runtime(&story2);
    let events = rt2.start().unwrap();
    assert!(
        events
            .iter()
            .any(|e| e.encode().contains("empty call stack")),
        "{events:?}"
    );
}

fn tide_story() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../samples/vn-letters-of-the-tide/story.json"
    );
    let text = std::fs::read_to_string(path).expect("tide story readable");
    aether_core_types::parse_json(&text).expect("tide story parses")
}

fn drive_tide(choices: &[usize], use_region: bool) -> (VnRuntime, Vec<String>) {
    let story = tide_story();
    let mut rt = runtime(&story);
    let mut actions = Vec::new();
    rt.start().unwrap();
    actions.push("start".to_string());
    let mut cursor = 0usize;
    let mut region_used = false;
    for _ in 0..500 {
        if rt.is_finished() {
            break;
        }
        let view = rt.view();
        if view.movie_pending {
            rt.end_movie().unwrap();
            actions.push("endMovie".to_string());
        } else if view.choices.is_some() {
            let idx = choices[cursor];
            cursor += 1;
            rt.choose(idx).unwrap();
            actions.push(format!("choose:{idx}"));
        } else if use_region && !region_used && !view.regions.is_empty() {
            region_used = true;
            rt.activate_region(0).unwrap();
            actions.push("region:0".to_string());
        } else {
            rt.advance().unwrap();
            actions.push("advance".to_string());
        }
    }
    (rt, actions)
}

#[test]
fn tide_both_endings_actually_run() {
    // 好结局：open_now → tell(trust+1) → together(信任门控, trust>=1)
    let (rt, _) = drive_tide(&[0, 0, 1], true);
    assert_eq!(rt.ending_id(), Some("good"));
    assert_eq!(rt.get_flags().get("trust"), Some(&FlagValue::Num(2.0)));
    assert_eq!(
        rt.get_flags().get("read_together"),
        Some(&FlagValue::Bool(true))
    );
    assert_eq!(rt.get_visited_endings(), vec!["good".to_string()]);
    // 普通结局：wait → secret → silent → alone（together 被门控隐藏）
    let (rt2, _) = drive_tide(&[1, 1, 1, 1], true);
    assert_eq!(rt2.ending_id(), Some("normal"));
    assert_eq!(
        rt2.get_flags().get("chenyu_hurt"),
        Some(&FlagValue::Bool(true))
    );
    assert_eq!(
        rt2.get_flags().get("truth_told"),
        Some(&FlagValue::Bool(false))
    );
    // 两条路径哈希不同（分歧证明）。
    assert_ne!(rt.story_state_hash(), rt2.story_state_hash());
    // 信任门控：普通路径在 ch3_letter2 时 together 不可见（trust=0）。
    let story = tide_story();
    let mut rt3 = runtime(&story);
    rt3.start().unwrap();
    let mut cursor = 0usize;
    let picks = [1usize, 1, 1];
    loop {
        let view = rt3.view();
        if view.scene_id == "ch3_letter2" {
            if let Some(choices) = &view.choices {
                let visible: Vec<usize> = choices.iter().map(|c| c.index).collect();
                assert_eq!(visible, vec![0, 2], "together(1) 须被 trust>=1 门控隐藏");
                break;
            }
        }
        if view.movie_pending {
            rt3.end_movie().unwrap();
        } else if view.choices.is_some() {
            rt3.choose(picks[cursor]).unwrap();
            cursor += 1;
        } else {
            rt3.advance().unwrap();
        }
    }
}

#[test]
fn tide_story_validates_and_assets_exist() {
    let story = tide_story();
    let result = validate_story(&story, &VnValidateOptions::default());
    assert!(result.ok, "tide story must validate: {:?}", result.issues);
    let root = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../samples/vn-letters-of-the-tide"
    );
    let issues = check_asset_files(&story, std::path::Path::new(root));
    assert!(issues.is_empty(), "missing asset files: {issues:?}");
}
