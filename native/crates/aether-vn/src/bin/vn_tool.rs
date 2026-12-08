//! A4 VN 金标/存档对照工具（Rust 侧）：与 native/tools/vn-golden.mts
//! 同驱动规则、同记录格式，逐步比对剧情权威状态。
//!
//! 驱动规则（双侧逐字一致）：start 后循环——finished 停；moviePending
//! → endMovie；有选项 → choose(script.choices[cursor++])；
//! useRegionOnce 且未用过且 regions 非空 → activateRegion(0)；否则
//! advance。每步记录 {step, action, events, sceneId, lineIndex, flags,
//! choicesVisible, finished, endingId, backlogLen, readCount, cgs,
//! sprites, storyHash}。script.saveRestoreAtStep 命中时快照→新运行时
//! restore→多记一条 save-restore 步。
//!
//! 模式：
//!   run <story.json> <script.json> [out.jsonl]
//!   save-write <story.json> <script.json> <out-save.json>
//!     （script.stopAtFirstChoices=true 时在首个选项屏停步写档）
//!   save-read <story.json> <save.json> <script.json> [out-save.json]
//!   validate <story.json> [packageRoot]

use std::path::Path;
use std::process::ExitCode;

use serde_json::{json, Value};

use aether_vn::{
    check_asset_files, validate_story, Bgm, VnEvent, VnRuntime, VnRuntimeOptions, VnValidateOptions,
};

fn read_json(path: &str) -> Value {
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("read {path}: {e}"));
    aether_core_types::parse_json(&text).unwrap_or_else(|e| panic!("parse {path}: {e}"))
}

fn fixed_now(script: &Value) -> String {
    script
        .get("now")
        .and_then(|v| v.as_str())
        .unwrap_or("2026-12-09T00:00:00.000Z")
        .to_string()
}

fn make_runtime(story: &Value, script: &Value) -> VnRuntime {
    let now = fixed_now(script);
    VnRuntime::new(
        story,
        VnRuntimeOptions {
            now: Some(Box::new(move || now.clone())),
            initial_read_lines: Vec::new(),
            initial_cgs: Vec::new(),
        },
    )
}

fn record(rt: &VnRuntime, step: usize, action: &str, events: &[VnEvent]) -> Value {
    let view = rt.view();
    json!({
        "step": step,
        "action": action,
        "events": events.iter().map(|e| e.encode()).collect::<Vec<_>>(),
        "sceneId": view.scene_id,
        "lineIndex": view.line_index,
        "flags": aether_vn::flags_to_value(&rt.get_flags()),
        "choicesVisible": view.choices.as_ref().map(|cs| cs.iter().map(|c| c.index).collect::<Vec<_>>()),
        "finished": view.finished,
        "endingId": view.ending_id,
        "backlogLen": rt.get_backlog().len(),
        "readCount": rt.get_read_lines().len(),
        "cgs": rt.get_unlocked_cgs(),
        "sprites": view.sprites.iter().map(|s| json!({
            "character": s.character, "expression": s.expression, "position": s.position,
            "dress": s.dress,
        })).collect::<Vec<_>>(),
        "bgm": match &view.bgm { Bgm::Absent => json!("<keep>"), Bgm::Null => Value::Null, Bgm::Track(t) => json!(t) },
        "storyHash": rt.story_state_hash(),
    })
}

struct DriverResult {
    records: Vec<Value>,
    runtime: VnRuntime,
    stopped_at_choices: bool,
}

fn drive(
    story: &Value,
    script: &Value,
    mut rt: VnRuntime,
    start_events: Vec<VnEvent>,
    start_action: &str,
) -> DriverResult {
    // core parse_json 按 JS Number 语义把数字存为 f64，as_u64 不可用。
    let num_usize = |v: &Value| v.as_f64().map(|n| n as usize);
    let choices: Vec<usize> = script
        .get("choices")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(num_usize).collect())
        .unwrap_or_default();
    let use_region_once = script
        .get("useRegionOnce")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let max_steps = script.get("maxSteps").and_then(num_usize).unwrap_or(500);
    let save_restore_at = script.get("saveRestoreAtStep").and_then(num_usize);
    let stop_at_first_choices = script
        .get("stopAtFirstChoices")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let mut records = vec![record(&rt, 0, start_action, &start_events)];
    let mut step = 0usize;
    let mut choice_cursor = 0usize;
    let mut region_used = false;
    let mut save_restored = false;
    let mut stopped_at_choices = false;

    loop {
        if rt.is_finished() || step >= max_steps {
            break;
        }
        let view = rt.view();
        if stop_at_first_choices && view.choices.is_some() {
            stopped_at_choices = true;
            break;
        }
        let (action, events) = if view.movie_pending {
            (
                "endMovie".to_string(),
                rt.end_movie().unwrap_or_else(|e| panic!("endMovie: {e}")),
            )
        } else if view.choices.is_some() {
            let idx = *choices
                .get(choice_cursor)
                .unwrap_or_else(|| panic!("script choices exhausted at step {step}"));
            choice_cursor += 1;
            (
                format!("choose:{idx}"),
                rt.choose(idx).unwrap_or_else(|e| panic!("choose: {e}")),
            )
        } else if use_region_once && !region_used && !view.regions.is_empty() {
            region_used = true;
            (
                "region:0".to_string(),
                rt.activate_region(0)
                    .unwrap_or_else(|e| panic!("region: {e}")),
            )
        } else {
            (
                "advance".to_string(),
                rt.advance().unwrap_or_else(|e| panic!("advance: {e}")),
            )
        };
        step += 1;
        if std::env::var("VN_TOOL_TRACE").is_ok() {
            eprintln!(
                "step {step} action {action} scene {} line {} choices {:?}",
                rt.scene_id(),
                rt.line_index(),
                rt.view().choices.map(|c| c.len())
            );
        }
        records.push(record(&rt, step, &action, &events));
        if events.iter().any(|e| matches!(e, VnEvent::Stuck { .. })) {
            break;
        }
        if !save_restored && save_restore_at == Some(step) {
            save_restored = true;
            let save = rt.snapshot().unwrap_or_else(|e| panic!("snapshot: {e}"));
            let mut fresh = make_runtime(story, script);
            let restore_events = fresh
                .restore(&save)
                .unwrap_or_else(|e| panic!("restore: {e}"));
            rt = fresh;
            step += 1;
            records.push(record(&rt, step, "save-restore", &restore_events));
        }
    }
    DriverResult {
        records,
        runtime: rt,
        stopped_at_choices,
    }
}

fn write_records(records: &[Value], out: Option<&str>) {
    let mut text = String::new();
    for r in records {
        // canonical 序列化（键 UTF-16 序 + JS 数字格式），与 TS 侧
        // canonicalJson 逐字一致，金标可直接 diff。
        text.push_str(&aether_core_types::canonical_stringify(r));
        text.push('\n');
    }
    match out {
        Some(path) => std::fs::write(path, text).unwrap_or_else(|e| panic!("write {path}: {e}")),
        None => print!("{text}"),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    let mode = args.get(1).map(|s| s.as_str()).unwrap_or("");
    match mode {
        "run" => {
            let story = read_json(&args[2]);
            let script = read_json(&args[3]);
            let mut rt = make_runtime(&story, &script);
            let events = rt.start().unwrap_or_else(|e| panic!("start: {e}"));
            let result = drive(&story, &script, rt, events, "start");
            write_records(&result.records, args.get(4).map(|s| s.as_str()));
            ExitCode::SUCCESS
        }
        "save-write" => {
            let story = read_json(&args[2]);
            let script = read_json(&args[3]);
            let mut rt = make_runtime(&story, &script);
            let events = rt.start().unwrap_or_else(|e| panic!("start: {e}"));
            let result = drive(&story, &script, rt, events, "start");
            let save = result
                .runtime
                .snapshot()
                .unwrap_or_else(|e| panic!("snapshot: {e}"));
            std::fs::write(&args[4], serde_json::to_string_pretty(&save).unwrap())
                .unwrap_or_else(|e| panic!("write save: {e}"));
            println!(
                "{}",
                json!({
                    "stoppedAtChoices": result.stopped_at_choices,
                    "sceneId": result.runtime.scene_id(),
                    "lineIndex": result.runtime.line_index(),
                    "storyHash": result.runtime.story_state_hash(),
                    "integrity": save.get("integrity"),
                })
            );
            ExitCode::SUCCESS
        }
        "save-read" => {
            let story = read_json(&args[2]);
            let save = read_json(&args[3]);
            let script = read_json(&args[4]);
            let mut rt = make_runtime(&story, &script);
            match rt.restore(&save) {
                Ok(events) => {
                    let result = drive(&story, &script, rt, events, "restore");
                    if let Some(out) = args.get(5) {
                        let final_save = result
                            .runtime
                            .snapshot()
                            .unwrap_or_else(|e| panic!("snapshot: {e}"));
                        std::fs::write(out, serde_json::to_string_pretty(&final_save).unwrap())
                            .unwrap_or_else(|e| panic!("write save: {e}"));
                    }
                    println!(
                        "{}",
                        json!({
                            "ok": true,
                            "endingId": result.runtime.ending_id(),
                            "finished": result.runtime.is_finished(),
                            "storyHash": result.runtime.story_state_hash(),
                            "steps": result.records.len(),
                        })
                    );
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    println!(
                        "{}",
                        json!({"ok": false, "code": e.code, "message": e.message})
                    );
                    ExitCode::from(2)
                }
            }
        }
        "validate" => {
            let story = read_json(&args[2]);
            let result = validate_story(&story, &VnValidateOptions::default());
            let mut issues: Vec<Value> = result
                .issues
                .iter()
                .map(|i| json!({"severity": i.severity, "code": i.code, "path": i.path, "message": i.message}))
                .collect();
            let mut asset_ok = true;
            if let Some(root) = args.get(3) {
                let asset_issues = check_asset_files(&story, Path::new(root));
                asset_ok = asset_issues.is_empty();
                for i in &asset_issues {
                    issues.push(json!({"severity": i.severity, "code": i.code, "path": i.path, "message": i.message}));
                }
            }
            println!(
                "{}",
                serde_json::to_string_pretty(&json!({
                    "ok": result.ok && asset_ok,
                    "storyOk": result.ok,
                    "assetsOk": asset_ok,
                    "issues": issues,
                }))
                .unwrap()
            );
            if result.ok && asset_ok {
                ExitCode::SUCCESS
            } else {
                ExitCode::from(1)
            }
        }
        _ => {
            eprintln!("usage: vn_tool run|save-write|save-read|validate ...");
            ExitCode::from(64)
        }
    }
}
