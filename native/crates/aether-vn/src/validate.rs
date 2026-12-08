//! 故事校验器（TS `validate.ts` 镜像）：带位置的结构检查。坏输入不抛
//! 错——返回能找到的全部问题供编辑器一次展示。`error` 阻断游玩；
//! `warning`（如缺失 locale 键/资产）不阻断。错误码与 TS 同名，资源
//! 引用缺失一律具名拒绝（SPRITE_CHARACTER / TARGET_SCENE 等）。
//!
//! 另提供 `check_asset_files`：对故事引用的每个资产路径做磁盘存在性
//! 检查，缺失以 ASSET_FILE_MISSING 具名拒绝（原生包加载门）。

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;

use serde_json::Value;

use crate::macros::expand_macros;
use crate::model::{caps, parse_target, sort_utf16, VN_FORMAT_VERSION, VN_RULE_PATTERNS};

#[derive(Debug, Clone, PartialEq)]
pub struct VnIssue {
    pub severity: String,
    pub code: String,
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct VnValidationResult {
    pub ok: bool,
    pub story: Option<Value>,
    pub issues: Vec<VnIssue>,
}

#[derive(Default)]
pub struct VnValidateOptions {
    /// 每 locale 已知本地化键；给出时缺失键记 warning。
    pub locale_keys: Option<HashMap<String, HashSet<String>>>,
    /// 已知资产路径；给出时缺失资产记 warning。
    pub known_assets: Option<HashSet<String>>,
}

fn is_obj(v: &Value) -> bool {
    v.is_object()
}

fn str_field<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(|x| x.as_str())
}

pub fn validate_story(input: &Value, opts: &VnValidateOptions) -> VnValidationResult {
    let mut issues: Vec<VnIssue> = Vec::new();
    let err = |issues: &mut Vec<VnIssue>, code: &str, path: &str, message: String| {
        issues.push(VnIssue {
            severity: "error".to_string(),
            code: code.to_string(),
            path: path.to_string(),
            message,
        });
    };
    let warn = |issues: &mut Vec<VnIssue>, code: &str, path: &str, message: String| {
        issues.push(VnIssue {
            severity: "warning".to_string(),
            code: code.to_string(),
            path: path.to_string(),
            message,
        });
    };

    if !is_obj(input) {
        err(
            &mut issues,
            "STORY_NOT_OBJECT",
            "$",
            "story root must be an object".to_string(),
        );
        return VnValidationResult {
            ok: false,
            story: None,
            issues,
        };
    }
    let (s, macro_issues) = expand_macros(input);
    for mi in &macro_issues {
        err(
            &mut issues,
            "MACRO",
            &format!("$.{}", mi.path),
            mi.message.clone(),
        );
    }

    let fv = s.get("formatVersion").and_then(|v| v.as_f64());
    if fv != Some(VN_FORMAT_VERSION as f64) {
        err(
            &mut issues,
            "FORMAT_VERSION",
            "$.formatVersion",
            format!(
                "formatVersion must be {VN_FORMAT_VERSION}, got {}",
                s.get("formatVersion")
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "undefined".to_string())
            ),
        );
    }
    if str_field(&s, "id").map(|x| x.is_empty()).unwrap_or(true) {
        err(
            &mut issues,
            "STORY_ID",
            "$.id",
            "story id must be a non-empty string".to_string(),
        );
    }
    if str_field(&s, "titleKey")
        .map(|x| x.is_empty())
        .unwrap_or(true)
    {
        err(
            &mut issues,
            "TITLE_KEY",
            "$.titleKey",
            "titleKey must be a non-empty string".to_string(),
        );
    }
    if str_field(&s, "version")
        .map(|x| x.is_empty())
        .unwrap_or(true)
    {
        err(
            &mut issues,
            "STORY_VERSION",
            "$.version",
            "version must be a non-empty string".to_string(),
        );
    }

    // characters
    let characters: Vec<Value> = s
        .get("characters")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if s.get("characters").map(|v| !v.is_array()).unwrap_or(true) {
        err(
            &mut issues,
            "CHARACTERS",
            "$.characters",
            "characters must be an array".to_string(),
        );
    }
    if characters.len() > caps::CHARACTERS {
        err(
            &mut issues,
            "TOO_MANY_CHARACTERS",
            "$.characters",
            format!("characters exceed cap {}", caps::CHARACTERS),
        );
    }
    let mut char_ids: HashSet<String> = HashSet::new();
    let mut char_expressions: HashMap<String, HashSet<String>> = HashMap::new();
    for (i, c) in characters.iter().enumerate() {
        let p = format!("$.characters[{i}]");
        if !is_obj(c) {
            err(
                &mut issues,
                "CHARACTER_SHAPE",
                &p,
                "character must be an object".to_string(),
            );
            continue;
        }
        match str_field(c, "id") {
            Some(id) if !id.is_empty() => {
                if char_ids.contains(id) {
                    err(
                        &mut issues,
                        "DUPLICATE_CHARACTER",
                        &format!("{p}.id"),
                        format!("duplicate character id \"{id}\""),
                    );
                } else {
                    char_ids.insert(id.to_string());
                }
            }
            _ => err(
                &mut issues,
                "CHARACTER_ID",
                &format!("{p}.id"),
                "character id must be a non-empty string".to_string(),
            ),
        }
        if str_field(c, "nameKey")
            .map(|x| x.is_empty())
            .unwrap_or(true)
        {
            err(
                &mut issues,
                "CHARACTER_NAME_KEY",
                &format!("{p}.nameKey"),
                "nameKey must be a non-empty string".to_string(),
            );
        }
        let exprs = c
            .get("expressions")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        if c.get("expressions").map(|v| !v.is_object()).unwrap_or(true) {
            err(
                &mut issues,
                "CHARACTER_EXPRESSIONS",
                &format!("{p}.expressions"),
                "expressions must be an object".to_string(),
            );
        }
        let mut names: Vec<String> = exprs.keys().cloned().collect();
        if names.len() > caps::EXPRESSIONS_PER_CHARACTER {
            err(
                &mut issues,
                "TOO_MANY_EXPRESSIONS",
                &format!("{p}.expressions"),
                format!("expressions exceed cap {}", caps::EXPRESSIONS_PER_CHARACTER),
            );
        }
        for n in &names.clone() {
            match exprs.get(n).and_then(|v| v.as_str()) {
                Some(a) if !a.is_empty() => {
                    if let Some(known) = &opts.known_assets {
                        if !known.contains(a) {
                            warn(
                                &mut issues,
                                "ASSET_MISSING",
                                &format!("{p}.expressions.{n}"),
                                format!("asset \"{a}\" not in known asset set"),
                            );
                        }
                    }
                }
                _ => err(
                    &mut issues,
                    "EXPRESSION_ASSET",
                    &format!("{p}.expressions.{n}"),
                    "expression asset must be a non-empty path".to_string(),
                ),
            }
        }
        if let Some(layered) = c.get("layered").filter(|v| v.is_object()) {
            let check_asset = |issues: &mut Vec<VnIssue>, v: Option<&Value>, path: &str| match v
                .and_then(|x| x.as_str())
            {
                Some(a) if !a.is_empty() => {
                    if let Some(known) = &opts.known_assets {
                        if !known.contains(a) {
                            warn(
                                issues,
                                "ASSET_MISSING",
                                path,
                                format!("asset \"{a}\" not in known asset set"),
                            );
                        }
                    }
                }
                _ => err(
                    issues,
                    "LAYER_ASSET",
                    path,
                    "layer asset must be a non-empty path".to_string(),
                ),
            };
            check_asset(
                &mut issues,
                layered.get("base"),
                &format!("{p}.layered.base"),
            );
            let faces = layered
                .get("faces")
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            if layered.get("faces").map(|v| !v.is_object()).unwrap_or(true) {
                err(
                    &mut issues,
                    "LAYER_FACES",
                    &format!("{p}.layered.faces"),
                    "faces must be an object".to_string(),
                );
            }
            for fn_name in faces.keys() {
                check_asset(
                    &mut issues,
                    faces.get(fn_name),
                    &format!("{p}.layered.faces.{fn_name}"),
                );
                names.push(fn_name.clone());
            }
            if layered.get("dress").is_some() {
                check_asset(
                    &mut issues,
                    layered.get("dress"),
                    &format!("{p}.layered.dress"),
                );
            }
            if layered.get("blinkFace").is_some() {
                check_asset(
                    &mut issues,
                    layered.get("blinkFace"),
                    &format!("{p}.layered.blinkFace"),
                );
            }
        }
        if let Some(id) = str_field(c, "id") {
            char_expressions.insert(id.to_string(), names.into_iter().collect());
        }
    }

    // endings
    let endings: Vec<Value> = s
        .get("endings")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if s.get("endings").map(|v| !v.is_array()).unwrap_or(true) {
        err(
            &mut issues,
            "ENDINGS",
            "$.endings",
            "endings must be an array".to_string(),
        );
    }
    let mut ending_ids: HashSet<String> = HashSet::new();
    for (i, e) in endings.iter().enumerate() {
        let p = format!("$.endings[{i}]");
        if !is_obj(e) {
            err(
                &mut issues,
                "ENDING_SHAPE",
                &p,
                "ending must be an object".to_string(),
            );
            continue;
        }
        match str_field(e, "id") {
            Some(id) if !id.is_empty() => {
                if ending_ids.contains(id) {
                    err(
                        &mut issues,
                        "DUPLICATE_ENDING",
                        &format!("{p}.id"),
                        format!("duplicate ending id \"{id}\""),
                    );
                } else {
                    ending_ids.insert(id.to_string());
                }
            }
            _ => err(
                &mut issues,
                "ENDING_ID",
                &format!("{p}.id"),
                "ending id must be a non-empty string".to_string(),
            ),
        }
        if str_field(e, "titleKey")
            .map(|x| x.is_empty())
            .unwrap_or(true)
        {
            err(
                &mut issues,
                "ENDING_TITLE",
                &format!("{p}.titleKey"),
                "titleKey must be a non-empty string".to_string(),
            );
        }
        if !matches!(str_field(e, "kind"), Some("good" | "normal" | "bad")) {
            err(
                &mut issues,
                "ENDING_KIND",
                &format!("{p}.kind"),
                "kind must be good|normal|bad".to_string(),
            );
        }
    }

    // cgs
    let cgs: Vec<Value> = s
        .get("cgs")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if s.get("cgs").map(|v| !v.is_array()).unwrap_or(true) {
        err(
            &mut issues,
            "CGS",
            "$.cgs",
            "cgs must be an array".to_string(),
        );
    }
    let mut cg_ids: HashSet<String> = HashSet::new();
    for (i, c) in cgs.iter().enumerate() {
        let p = format!("$.cgs[{i}]");
        if !is_obj(c) {
            err(
                &mut issues,
                "CG_SHAPE",
                &p,
                "cg must be an object".to_string(),
            );
            continue;
        }
        match str_field(c, "id") {
            Some(id) if !id.is_empty() => {
                if cg_ids.contains(id) {
                    err(
                        &mut issues,
                        "DUPLICATE_CG",
                        &format!("{p}.id"),
                        format!("duplicate cg id \"{id}\""),
                    );
                } else {
                    cg_ids.insert(id.to_string());
                }
            }
            _ => err(
                &mut issues,
                "CG_ID",
                &format!("{p}.id"),
                "cg id must be a non-empty string".to_string(),
            ),
        }
        match str_field(c, "asset") {
            Some(a) if !a.is_empty() => {
                if let Some(known) = &opts.known_assets {
                    if !known.contains(a) {
                        warn(
                            &mut issues,
                            "ASSET_MISSING",
                            &format!("{p}.asset"),
                            format!("asset \"{a}\" not in known asset set"),
                        );
                    }
                }
            }
            _ => err(
                &mut issues,
                "CG_ASSET",
                &format!("{p}.asset"),
                "asset must be a non-empty path".to_string(),
            ),
        }
    }

    // scenes index
    let scenes: Vec<Value> = s
        .get("scenes")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if s.get("scenes").map(|v| !v.is_array()).unwrap_or(true) {
        err(
            &mut issues,
            "SCENES",
            "$.scenes",
            "scenes must be an array".to_string(),
        );
    }
    if scenes.is_empty() {
        err(
            &mut issues,
            "NO_SCENES",
            "$.scenes",
            "story must contain at least one scene".to_string(),
        );
    }
    if scenes.len() > caps::SCENES {
        err(
            &mut issues,
            "TOO_MANY_SCENES",
            "$.scenes",
            format!("scenes exceed cap {}", caps::SCENES),
        );
    }
    let mut scene_ids: HashSet<String> = HashSet::new();
    let mut scene_labels: HashMap<String, HashSet<String>> = HashMap::new();
    for (i, sc) in scenes.iter().enumerate() {
        if let Some(id) = str_field(sc, "id").filter(|x| !x.is_empty()) {
            if scene_ids.contains(id) {
                err(
                    &mut issues,
                    "DUPLICATE_SCENE",
                    &format!("$.scenes[{i}].id"),
                    format!("duplicate scene id \"{id}\""),
                );
            }
            scene_ids.insert(id.to_string());
            let mut labels: HashSet<String> = HashSet::new();
            if let Some(lines) = sc.get("lines").and_then(|v| v.as_array()) {
                for (j, ln) in lines.iter().enumerate() {
                    if let Some(label) = str_field(ln, "label").filter(|x| !x.is_empty()) {
                        if labels.contains(label) {
                            err(
                                &mut issues,
                                "DUPLICATE_LABEL",
                                &format!("$.scenes[{i}].lines[{j}].label"),
                                format!("duplicate label \"{label}\" in scene \"{id}\""),
                            );
                        }
                        labels.insert(label.to_string());
                    }
                }
            }
            scene_labels.insert(id.to_string(), labels);
        }
    }

    let check_target = |issues: &mut Vec<VnIssue>, target: Option<&Value>, path: &str| match target
        .and_then(|v| v.as_str())
    {
        Some(t) if !t.is_empty() => {
            let (scene_id, label) = parse_target(t);
            if !scene_ids.contains(&scene_id) {
                err(
                    issues,
                    "TARGET_SCENE",
                    path,
                    format!("target scene \"{scene_id}\" does not exist"),
                );
                return;
            }
            if let Some(label) = label {
                if !scene_labels
                    .get(&scene_id)
                    .map(|s| s.contains(&label))
                    .unwrap_or(false)
                {
                    err(
                        issues,
                        "TARGET_LABEL",
                        path,
                        format!("label \"{label}\" does not exist in scene \"{scene_id}\""),
                    );
                }
            }
        }
        _ => err(
            issues,
            "TARGET",
            path,
            "target must be a non-empty string".to_string(),
        ),
    };

    match str_field(&s, "startScene") {
        Some(start) if scene_ids.contains(start) => {}
        other => err(
            &mut issues,
            "START_SCENE",
            "$.startScene",
            format!(
                "startScene \"{}\" does not match any scene id",
                other.unwrap_or("undefined")
            ),
        ),
    }

    let check_key = |issues: &mut Vec<VnIssue>,
                     key: Option<&Value>,
                     path: &str,
                     literal: Option<&Value>,
                     opts: &VnValidateOptions| {
        match key.and_then(|v| v.as_str()) {
            Some(k) if !k.is_empty() => {
                if let Some(locale_keys) = &opts.locale_keys {
                    for (locale, keys) in locale_keys {
                        if !keys.contains(k) && literal.and_then(|v| v.as_str()).is_none() {
                            warn(
                                issues,
                                "KEY_MISSING",
                                path,
                                format!("key \"{k}\" missing in locale {locale}"),
                            );
                        }
                    }
                }
            }
            _ => err(
                issues,
                "TEXT_KEY",
                path,
                "textKey must be a non-empty string".to_string(),
            ),
        }
    };

    let check_sprites = |issues: &mut Vec<VnIssue>, sprites: Option<&Value>, path: &str| {
        let Some(sprites) = sprites else { return };
        let Some(arr) = sprites.as_array() else {
            err(
                issues,
                "SPRITES_SHAPE",
                path,
                "sprites must be an array".to_string(),
            );
            return;
        };
        for (j, sp) in arr.iter().enumerate() {
            let p = format!("{path}[{j}]");
            if !is_obj(sp) {
                err(
                    issues,
                    "SPRITE_SHAPE",
                    &p,
                    "sprite placement must be an object".to_string(),
                );
                continue;
            }
            let character = str_field(sp, "character").unwrap_or("");
            if !char_ids.contains(character) {
                err(
                    issues,
                    "SPRITE_CHARACTER",
                    &format!("{p}.character"),
                    format!("unknown character \"{character}\""),
                );
                continue;
            }
            let exprs = char_expressions.get(character).cloned().unwrap_or_default();
            let expression = str_field(sp, "expression").unwrap_or("");
            if !exprs.contains(expression) {
                err(
                    issues,
                    "SPRITE_EXPRESSION",
                    &format!("{p}.expression"),
                    format!("character \"{character}\" has no expression \"{expression}\""),
                );
            }
            if !matches!(str_field(sp, "position"), Some("left" | "center" | "right")) {
                err(
                    issues,
                    "SPRITE_POSITION",
                    &format!("{p}.position"),
                    "position must be left|center|right".to_string(),
                );
            }
        }
    };

    for (i, sc) in scenes.iter().enumerate() {
        let p = format!("$.scenes[{i}]");
        if !is_obj(sc) {
            err(
                &mut issues,
                "SCENE_SHAPE",
                &p,
                "scene must be an object".to_string(),
            );
            continue;
        }
        if str_field(sc, "id").map(|x| x.is_empty()).unwrap_or(true) {
            err(
                &mut issues,
                "SCENE_ID",
                &format!("{p}.id"),
                "scene id must be a non-empty string".to_string(),
            );
        }
        match sc.get("background") {
            None => {}
            Some(v) => match v.as_str() {
                Some(a) if !a.is_empty() => {
                    if let Some(known) = &opts.known_assets {
                        if !known.contains(a) {
                            warn(
                                &mut issues,
                                "ASSET_MISSING",
                                &format!("{p}.background"),
                                format!("asset \"{a}\" not in known asset set"),
                            );
                        }
                    }
                }
                _ => err(
                    &mut issues,
                    "SCENE_BACKGROUND",
                    &format!("{p}.background"),
                    "background must be a non-empty path".to_string(),
                ),
            },
        }
        if let Some(cg) = sc.get("unlockCg") {
            let cg = cg.as_str().unwrap_or("");
            if !cg_ids.contains(cg) {
                err(
                    &mut issues,
                    "SCENE_CG",
                    &format!("{p}.unlockCg"),
                    format!("unknown cg \"{cg}\""),
                );
            }
        }
        check_sprites(&mut issues, sc.get("sprites"), &format!("{p}.sprites"));
        if let Some(tr) = sc.get("transition") {
            let kind = str_field(tr, "kind").unwrap_or("");
            if !matches!(
                kind,
                "none" | "crossfade" | "universal" | "scroll" | "mosaic"
            ) {
                err(
                    &mut issues,
                    "TRANSITION_KIND",
                    &format!("{p}.transition.kind"),
                    "transition kind must be none|crossfade|universal|scroll|mosaic".to_string(),
                );
            } else if kind == "universal" {
                let rule = str_field(tr, "rule").unwrap_or("gradient-down");
                if !VN_RULE_PATTERNS.contains(&rule) {
                    if let Some(known) = &opts.known_assets {
                        if !known.contains(rule) {
                            warn(
                                &mut issues,
                                "ASSET_MISSING",
                                &format!("{p}.transition.rule"),
                                format!("rule image \"{rule}\" not in known asset set"),
                            );
                        }
                    }
                }
            }
        }
        if let Some(mv) = sc.get("movie") {
            match str_field(mv, "src") {
                Some(src) if !src.is_empty() => {
                    if let Some(known) = &opts.known_assets {
                        if !known.contains(src) {
                            warn(
                                &mut issues,
                                "ASSET_MISSING",
                                &format!("{p}.movie.src"),
                                format!("asset \"{src}\" not in known asset set"),
                            );
                        }
                    }
                }
                _ => err(
                    &mut issues,
                    "MOVIE_SRC",
                    &format!("{p}.movie.src"),
                    "movie src must be a non-empty path".to_string(),
                ),
            }
        }
        if let Some(regions) = sc.get("regions") {
            match regions.as_array() {
                None => err(
                    &mut issues,
                    "REGIONS_SHAPE",
                    &format!("{p}.regions"),
                    "regions must be an array".to_string(),
                ),
                Some(arr) => {
                    for (j, r) in arr.iter().enumerate() {
                        let rp = format!("{p}.regions[{j}]");
                        if !is_obj(r) {
                            err(
                                &mut issues,
                                "REGION_SHAPE",
                                &rp,
                                "region must be an object".to_string(),
                            );
                            continue;
                        }
                        for k in ["x", "y", "w", "h"] {
                            match r.get(k).and_then(|v| v.as_f64()) {
                                Some(v) if (0.0..=100.0).contains(&v) => {}
                                _ => err(
                                    &mut issues,
                                    "REGION_BOUNDS",
                                    &format!("{rp}.{k}"),
                                    "region coordinates must be numbers in 0..100".to_string(),
                                ),
                            }
                        }
                        check_target(&mut issues, r.get("target"), &format!("{rp}.target"));
                    }
                }
            }
        }

        let lines: Vec<Value> = sc
            .get("lines")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if sc.get("lines").map(|v| !v.is_array()).unwrap_or(true) {
            err(
                &mut issues,
                "SCENE_LINES",
                &format!("{p}.lines"),
                "lines must be an array".to_string(),
            );
        }
        if lines.len() > caps::LINES_PER_SCENE {
            err(
                &mut issues,
                "TOO_MANY_LINES",
                &format!("{p}.lines"),
                format!("lines exceed cap {}", caps::LINES_PER_SCENE),
            );
        }
        let mut cond_groups_seen: HashSet<String> = HashSet::new();
        for (j, ln) in lines.iter().enumerate() {
            let lp = format!("{p}.lines[{j}]");
            if !is_obj(ln) {
                err(
                    &mut issues,
                    "LINE_SHAPE",
                    &lp,
                    "line must be an object".to_string(),
                );
                continue;
            }
            if let Some(speaker) = ln.get("speaker") {
                if !speaker.is_null() {
                    let sp = speaker.as_str().unwrap_or("");
                    if !char_ids.contains(sp) {
                        err(
                            &mut issues,
                            "LINE_SPEAKER",
                            &format!("{lp}.speaker"),
                            format!("unknown speaker \"{sp}\""),
                        );
                    }
                }
            }
            let is_control = str_field(ln, "call").is_some()
                || ln.get("return").and_then(|v| v.as_bool()) == Some(true);
            if !is_control {
                check_key(
                    &mut issues,
                    ln.get("textKey"),
                    &format!("{lp}.textKey"),
                    ln.get("text"),
                    opts,
                );
            }
            if str_field(ln, "call").is_some() {
                check_target(&mut issues, ln.get("call"), &format!("{lp}.call"));
            }
            if ln.get("when").is_some() {
                if let Some(g) = str_field(ln, "condGroup") {
                    cond_groups_seen.insert(g.to_string());
                }
            }
            if ln.get("elseOf").and_then(|v| v.as_bool()) == Some(true) {
                match str_field(ln, "condGroup") {
                    Some(g) if cond_groups_seen.contains(g) => {}
                    _ => err(&mut issues, "ELSE_WITHOUT_WHEN", &lp, "elseOf line has no earlier when-line with the same condGroup in this scene".to_string()),
                }
            }
            if let Some(cg) = ln.get("unlockCg") {
                let cg = cg.as_str().unwrap_or("");
                if !cg_ids.contains(cg) {
                    err(
                        &mut issues,
                        "LINE_CG",
                        &format!("{lp}.unlockCg"),
                        format!("unknown cg \"{cg}\""),
                    );
                }
            }
            check_sprites(&mut issues, ln.get("sprites"), &format!("{lp}.sprites"));
        }

        let choices_arr = sc.get("choices").and_then(|v| v.as_array());
        let has_choices = choices_arr.map(|a| !a.is_empty()).unwrap_or(false);
        if sc.get("choices").map(|v| !v.is_array()).unwrap_or(false) {
            err(
                &mut issues,
                "CHOICES_SHAPE",
                &format!("{p}.choices"),
                "choices must be an array".to_string(),
            );
        }
        if let Some(arr) = choices_arr {
            if arr.len() > caps::CHOICES_PER_SCENE {
                err(
                    &mut issues,
                    "TOO_MANY_CHOICES",
                    &format!("{p}.choices"),
                    format!("choices exceed cap {}", caps::CHOICES_PER_SCENE),
                );
            }
        }
        if has_choices && sc.get("next").is_some() {
            err(
                &mut issues,
                "CHOICES_AND_NEXT",
                &p,
                "scene must not define both choices and next".to_string(),
            );
        }
        if let Some(arr) = choices_arr {
            for (j, ch) in arr.iter().enumerate() {
                let cp = format!("{p}.choices[{j}]");
                if !is_obj(ch) {
                    err(
                        &mut issues,
                        "CHOICE_SHAPE",
                        &cp,
                        "choice must be an object".to_string(),
                    );
                    continue;
                }
                check_key(
                    &mut issues,
                    ch.get("textKey"),
                    &format!("{cp}.textKey"),
                    ch.get("text"),
                    opts,
                );
                check_target(&mut issues, ch.get("target"), &format!("{cp}.target"));
            }
        }
        if sc.get("next").is_some() {
            check_target(&mut issues, sc.get("next"), &format!("{p}.next"));
        }
        if let Some(ending) = sc.get("ending") {
            let ending = ending.as_str().unwrap_or("");
            if !ending_ids.contains(ending) {
                err(
                    &mut issues,
                    "SCENE_ENDING",
                    &format!("{p}.ending"),
                    format!("unknown ending \"{ending}\""),
                );
            }
        }
        if !has_choices && sc.get("next").is_none() && sc.get("ending").is_none() {
            err(
                &mut issues,
                "SCENE_DEAD_END",
                &p,
                "scene has no choices, next, or ending — play would stall here".to_string(),
            );
        }
    }

    let ok = !issues.iter().any(|i| i.severity == "error");
    VnValidationResult {
        ok,
        story: if ok { Some(s) } else { None },
        issues,
    }
}

/// 收集故事引用的全部本地化键（TS `storyTextKeys` 镜像）。
pub fn story_text_keys(story: &Value) -> Vec<String> {
    let mut keys: BTreeSet<String> = BTreeSet::new();
    if let Some(k) = str_field(story, "titleKey") {
        keys.insert(k.to_string());
    }
    let arr = |key: &str| {
        story
            .get(key)
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()
    };
    for c in arr("characters") {
        if let Some(k) = str_field(&c, "nameKey") {
            keys.insert(k.to_string());
        }
    }
    for e in arr("endings") {
        if let Some(k) = str_field(&e, "titleKey") {
            keys.insert(k.to_string());
        }
    }
    for c in arr("cgs") {
        if let Some(k) = str_field(&c, "titleKey") {
            keys.insert(k.to_string());
        }
    }
    for sc in arr("scenes") {
        if let Some(k) = str_field(&sc, "chapterKey") {
            keys.insert(k.to_string());
        }
        if let Some(lines) = sc.get("lines").and_then(|v| v.as_array()) {
            for ln in lines {
                if let Some(k) = str_field(ln, "textKey") {
                    keys.insert(k.to_string());
                }
            }
        }
        if let Some(choices) = sc.get("choices").and_then(|v| v.as_array()) {
            for ch in choices {
                if let Some(k) = str_field(ch, "textKey") {
                    keys.insert(k.to_string());
                }
            }
        }
    }
    let mut out: Vec<String> = keys.into_iter().collect();
    sort_utf16(&mut out);
    out
}

/// 收集故事引用的全部资产路径（TS `storyAssetRefs` 镜像，导出闭包输入）。
pub fn story_asset_refs(story: &Value) -> Vec<String> {
    let mut refs: BTreeSet<String> = BTreeSet::new();
    let arr = |key: &str| {
        story
            .get(key)
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()
    };
    for c in arr("characters") {
        if let Some(obj) = c.get("expressions").and_then(|v| v.as_object()) {
            for v in obj.values() {
                if let Some(s) = v.as_str() {
                    refs.insert(s.to_string());
                }
            }
        }
        if let Some(l) = c.get("layered") {
            if let Some(s) = str_field(l, "base") {
                refs.insert(s.to_string());
            }
            if let Some(obj) = l.get("faces").and_then(|v| v.as_object()) {
                for v in obj.values() {
                    if let Some(s) = v.as_str() {
                        refs.insert(s.to_string());
                    }
                }
            }
            if let Some(s) = str_field(l, "dress") {
                refs.insert(s.to_string());
            }
            if let Some(s) = str_field(l, "blinkFace") {
                refs.insert(s.to_string());
            }
        }
    }
    for c in arr("cgs") {
        if let Some(s) = str_field(&c, "asset") {
            refs.insert(s.to_string());
        }
    }
    for sc in arr("scenes") {
        if let Some(s) = str_field(&sc, "background") {
            refs.insert(s.to_string());
        }
        if let Some(bgm) = str_field(&sc, "bgm") {
            if bgm.contains('/') || bgm.contains('.') {
                refs.insert(bgm.to_string());
            }
        }
        if let Some(src) = sc.get("movie").and_then(|m| str_field(m, "src")) {
            refs.insert(src.to_string());
        }
        if let Some(tr) = sc.get("transition") {
            if str_field(tr, "kind") == Some("universal") {
                if let Some(rule) = str_field(tr, "rule") {
                    if !VN_RULE_PATTERNS.contains(&rule) {
                        refs.insert(rule.to_string());
                    }
                }
            }
        }
        if let Some(choices) = sc.get("choices").and_then(|v| v.as_array()) {
            for ch in choices {
                if let Some(img) = ch.get("image") {
                    let collect = |refs: &mut BTreeSet<String>, set: &Value| {
                        for k in ["normal", "hover", "pressed"] {
                            if let Some(s) = str_field(set, k) {
                                refs.insert(s.to_string());
                            }
                        }
                    };
                    if str_field(img, "normal").is_some() {
                        collect(&mut refs, img);
                    } else if let Some(obj) = img.as_object() {
                        for set in obj.values() {
                            collect(&mut refs, set);
                        }
                    }
                }
            }
        }
        let collect_dress = |refs: &mut BTreeSet<String>, sprites: Option<&Value>| {
            if let Some(arr) = sprites.and_then(|v| v.as_array()) {
                for sp in arr {
                    if let Some(s) = str_field(sp, "dress") {
                        refs.insert(s.to_string());
                    }
                }
            }
        };
        if let Some(lines) = sc.get("lines").and_then(|v| v.as_array()) {
            for ln in lines {
                match ln.get("voice") {
                    Some(Value::String(s)) => {
                        refs.insert(s.clone());
                    }
                    Some(Value::Object(obj)) => {
                        for v in obj.values() {
                            if let Some(s) = v.as_str() {
                                refs.insert(s.to_string());
                            }
                        }
                    }
                    _ => {}
                }
                if let Some(sfx) = str_field(ln, "sfx") {
                    if sfx.contains('/') || sfx.contains('.') {
                        refs.insert(sfx.to_string());
                    }
                }
                if let Some(src) = ln.get("se").and_then(|se| str_field(se, "src")) {
                    refs.insert(src.to_string());
                }
                collect_dress(&mut refs, ln.get("sprites"));
            }
        }
        collect_dress(&mut refs, sc.get("sprites"));
    }
    let mut out: Vec<String> = refs.into_iter().collect();
    sort_utf16(&mut out);
    out
}

/// 资产文件存在性门：故事引用的每个资产路径在包根下必须存在，缺失
/// 以 ASSET_FILE_MISSING 具名拒绝（原生加载门；TS 侧以 knownAssets
/// warning 表达，文件级把关在导出/加载层）。
pub fn check_asset_files(story: &Value, package_root: &Path) -> Vec<VnIssue> {
    let mut issues = Vec::new();
    for asset in story_asset_refs(story) {
        let path = package_root.join(&asset);
        if !path.is_file() {
            issues.push(VnIssue {
                severity: "error".to_string(),
                code: "ASSET_FILE_MISSING".to_string(),
                path: asset.clone(),
                message: format!("asset file \"{asset}\" not found under package root"),
            });
        }
    }
    issues
}
