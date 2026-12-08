//! Cards 域加载深校验（TS `cards.ts` validateCardsDatabase /
//! validateCardsMatch / validateCardsWorld / validateCardsSeat 逐字镜像）。

use aether_core_types::Value;
use std::collections::{HashMap, HashSet};

use super::{arr, get, is_int, js_entries, js_str, num, truthy};

const MAX_EFFECTS_PER_CARD: usize = 8;
const CARD_KEYWORDS: [&str; 2] = ["taunt", "charge"];
const EFFECT_KINDS: [&str; 8] = [
    "damage",
    "heal",
    "draw",
    "buff",
    "summon",
    "destroy",
    "gainScore",
    "gainResource",
];
const EFFECT_TARGETS: [&str; 10] = [
    "none",
    "chosen",
    "enemyHero",
    "ownHero",
    "selfMinion",
    "allEnemyMinions",
    "allOwnMinions",
    "allMinions",
    "randomEnemyMinion",
    "randomMinion",
];
const ZONE_KINDS: [&str; 5] = ["deck", "hand", "board", "discard", "exile"];

pub fn card_def<'a>(db: &'a Value, id: &str) -> Option<&'a Value> {
    arr(get(db, "cards"))
        .iter()
        .find(|c| get(c, "id").and_then(|v| v.as_str()) == Some(id))
}

pub fn deck_def<'a>(db: &'a Value, id: &str) -> Option<&'a Value> {
    arr(get(db, "decks"))
        .iter()
        .find(|d| get(d, "id").and_then(|v| v.as_str()) == Some(id))
}

fn str_field<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    get(v, key).and_then(|x| x.as_str())
}

pub fn validate_cards_database(raw: &Value) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    if !truthy(raw) || !raw.is_object() {
        return vec!["cards database must be an object".to_string()];
    }
    let db = raw;
    if !matches!(get(db, "cards"), Some(Value::Array(_))) {
        errors.push("database.cards must be an array".to_string());
    }
    if !matches!(get(db, "decks"), Some(Value::Array(_))) {
        errors.push("database.decks must be an array".to_string());
    }
    if !get(db, "rules")
        .map(|r| truthy(r) && (r.is_object() || r.is_array()))
        .unwrap_or(false)
    {
        errors.push("database.rules must be an object".to_string());
    }
    if !errors.is_empty() {
        return errors;
    }
    let cards = arr(get(db, "cards"));
    let mut card_ids: HashSet<String> = HashSet::new();
    for c in cards {
        let cid = str_field(c, "id");
        if !truthy(c) || !matches!(cid, Some(s) if !s.is_empty()) {
            errors.push("card def missing id".to_string());
            continue;
        }
        let cid = cid.expect("checked");
        if card_ids.contains(cid) {
            errors.push(format!("duplicate card id '{cid}'"));
        }
        card_ids.insert(cid.to_string());
        if !matches!(str_field(c, "name"), Some(s) if !s.is_empty()) {
            errors.push(format!("card '{cid}' missing name"));
        }
        let kind = str_field(c, "kind");
        if kind != Some("minion") && kind != Some("spell") {
            errors.push(format!("card '{cid}' kind must be minion|spell"));
        }
        if !is_int(get(c, "cost")) || num(get(c, "cost")) < 0.0 || num(get(c, "cost")) > 30.0 {
            errors.push(format!("card '{cid}' cost must be an integer 0..30"));
        }
        if kind == Some("minion") {
            if !is_int(get(c, "attack"))
                || num(get(c, "attack")) < 0.0
                || num(get(c, "attack")) > 30.0
            {
                errors.push(format!("card '{cid}' attack must be an integer 0..30"));
            }
            if !is_int(get(c, "health"))
                || num(get(c, "health")) < 1.0
                || num(get(c, "health")) > 30.0
            {
                errors.push(format!("card '{cid}' health must be an integer 1..30"));
            }
        }
        if let Some(kw) = get(c, "keywords") {
            let bad = !matches!(kw, Value::Array(_))
                || arr(Some(kw))
                    .iter()
                    .any(|k| !CARD_KEYWORDS.contains(&k.as_str().unwrap_or("")));
            if bad {
                errors.push(format!(
                    "card '{cid}' keywords must be a subset of {}",
                    CARD_KEYWORDS.join("|")
                ));
            }
        }
        if !matches!(get(c, "effects"), Some(Value::Array(_))) {
            errors.push(format!("card '{cid}' effects must be an array"));
            continue;
        }
        let effects = arr(get(c, "effects"));
        if effects.len() > MAX_EFFECTS_PER_CARD {
            errors.push(format!(
                "card '{cid}' has more than {MAX_EFFECTS_PER_CARD} effects"
            ));
        }
        for (i, e) in effects.iter().enumerate() {
            let ekind = str_field(e, "kind");
            if !truthy(e) || !EFFECT_KINDS.contains(&ekind.unwrap_or("")) {
                errors.push(format!("card '{cid}' effect {i} has unknown kind"));
                continue;
            }
            let ekind = ekind.expect("checked");
            let etarget = str_field(e, "target");
            if !EFFECT_TARGETS.contains(&etarget.unwrap_or("")) {
                errors.push(format!("card '{cid}' effect {i} has unknown target"));
            }
            if [
                "damage",
                "heal",
                "draw",
                "gainScore",
                "gainResource",
                "summon",
            ]
            .contains(&ekind)
                && (!is_int(get(e, "amount"))
                    || num(get(e, "amount")) < 1.0
                    || num(get(e, "amount")) > 30.0)
            {
                errors.push(format!(
                    "card '{cid}' effect {i} amount must be an integer 1..30"
                ));
            }
            if ekind == "summon" && !matches!(str_field(e, "tokenId"), Some(s) if !s.is_empty()) {
                errors.push(format!("card '{cid}' effect {i} summon requires tokenId"));
            }
            if ekind == "buff" && !is_int(get(e, "atk")) && !is_int(get(e, "hp")) {
                errors.push(format!(
                    "card '{cid}' effect {i} buff requires atk and/or hp"
                ));
            }
            if etarget == Some("selfMinion") && kind != Some("minion") {
                errors.push(format!(
                    "card '{cid}' effect {i} selfMinion target requires a minion card"
                ));
            }
        }
        if !matches!(get(c, "text"), Some(Value::String(_))) {
            errors.push(format!("card '{cid}' text must be a string"));
        }
        if !is_int(get(c, "artSeed")) {
            errors.push(format!("card '{cid}' artSeed must be an integer"));
        }
    }
    // Summon token references resolve to token defs.
    for c in cards {
        if !truthy(c) {
            continue;
        }
        let cid = js_str(get(c, "id"));
        for e in arr(get(c, "effects")) {
            if str_field(e, "kind") == Some("summon") {
                if let Some(tok_id) = str_field(e, "tokenId").filter(|s| !s.is_empty()) {
                    match card_def(db, tok_id) {
                        None => {
                            errors.push(format!("card '{cid}' summons unknown token '{tok_id}'"))
                        }
                        Some(tok) => {
                            if get(tok, "token") != Some(&Value::Bool(true))
                                || str_field(tok, "kind") != Some("minion")
                            {
                                errors.push(format!(
                                    "card '{cid}' summon target '{tok_id}' must be a token minion"
                                ));
                            }
                        }
                    }
                }
            }
        }
    }
    let mut deck_ids: HashSet<String> = HashSet::new();
    for d in arr(get(db, "decks")) {
        let did = str_field(d, "id");
        if !truthy(d) || !matches!(did, Some(s) if !s.is_empty()) {
            errors.push("deck def missing id".to_string());
            continue;
        }
        let did = did.expect("checked");
        if deck_ids.contains(did) {
            errors.push(format!("duplicate deck id '{did}'"));
        }
        deck_ids.insert(did.to_string());
        if !matches!(get(d, "cards"), Some(Value::Array(a)) if !a.is_empty()) {
            errors.push(format!("deck '{did}' must list cards"));
            continue;
        }
        let mut total: f64 = 0.0;
        for entry in arr(get(d, "cards")) {
            let entry_card = js_str(get(entry, "cardId"));
            match str_field(entry, "cardId").and_then(|id| card_def(db, id)) {
                None => errors.push(format!(
                    "deck '{did}' references unknown card '{entry_card}'"
                )),
                Some(def) => {
                    if get(def, "token") == Some(&Value::Bool(true)) {
                        errors.push(format!("deck '{did}' contains token card '{entry_card}'"));
                    }
                }
            }
            if !is_int(get(entry, "count"))
                || num(get(entry, "count")) < 1.0
                || num(get(entry, "count")) > 10.0
            {
                errors.push(format!(
                    "deck '{did}' count for '{entry_card}' must be 1..10"
                ));
            } else {
                total += num(get(entry, "count"));
            }
        }
        if total < 5.0 || total > 60.0 {
            errors.push(format!(
                "deck '{did}' total cards {} outside 5..60",
                super::js_num(total)
            ));
        }
    }
    let r = get(db, "rules").cloned().unwrap_or(Value::Null);
    let num_field = |errors: &mut Vec<String>, k: &str, min: f64, max: f64| {
        if !is_int(get(&r, k)) || num(get(&r, k)) < min || num(get(&r, k)) > max {
            errors.push(format!(
                "rules.{k} must be an integer {}..{}",
                super::js_num(min),
                super::js_num(max)
            ));
        }
    };
    num_field(&mut errors, "startingHealth", 1.0, 999.0);
    num_field(&mut errors, "startingHand", 0.0, 20.0);
    num_field(&mut errors, "maxHand", 1.0, 30.0);
    num_field(&mut errors, "resourceStart", 0.0, 30.0);
    num_field(&mut errors, "resourceGainPerTurn", 0.0, 10.0);
    num_field(&mut errors, "resourceMax", 1.0, 30.0);
    num_field(&mut errors, "drawPerTurn", 0.0, 10.0);
    num_field(&mut errors, "maxBoard", 1.0, 20.0);
    num_field(&mut errors, "fatigueDamage", 0.0, 30.0);
    num_field(&mut errors, "maxTurns", 1.0, 500.0);
    if is_int(get(&r, "startingHand"))
        && is_int(get(&r, "maxHand"))
        && num(get(&r, "startingHand")) > num(get(&r, "maxHand"))
    {
        errors.push("rules.startingHand exceeds maxHand".to_string());
    }
    if is_int(get(&r, "resourceStart"))
        && is_int(get(&r, "resourceMax"))
        && num(get(&r, "resourceStart")) > num(get(&r, "resourceMax"))
    {
        errors.push("rules.resourceStart exceeds resourceMax".to_string());
    }
    let wc = get(&r, "winCondition");
    let wc_kind = wc.and_then(|w| str_field(w, "kind"));
    if !wc.map(truthy).unwrap_or(false)
        || (wc_kind != Some("heroHealth") && wc_kind != Some("score"))
    {
        errors.push("rules.winCondition.kind must be heroHealth|score".to_string());
    } else if wc_kind == Some("score") {
        let target = wc.and_then(|w| get(w, "target"));
        if !is_int(target) || num(target) < 1.0 {
            errors.push("rules.winCondition.target must be a positive integer".to_string());
        }
    }
    if !matches!(get(&r, "mulligan"), Some(Value::Bool(_))) {
        errors.push("rules.mulligan must be boolean".to_string());
    }
    errors
}

fn zone_order<'a>(match_state: &'a Value, zone: &str, player_id: &str) -> &'a [Value] {
    let key = match zone {
        "deck" => "deckOrder",
        "hand" => "handOrder",
        "board" => "boardOrder",
        "discard" => "discardOrder",
        _ => "exileOrder",
    };
    match get(match_state, key).and_then(|m| get(m, player_id)) {
        Some(Value::Array(a)) => a,
        _ => &[],
    }
}

fn minion_health(db: &Value, inst: &Value) -> f64 {
    let def_health = str_field(inst, "defId")
        .and_then(|id| card_def(db, id))
        .map(|d| num(get(d, "health")))
        .unwrap_or(0.0);
    // TS: (def?.health ?? 0) + inst.hpMod - inst.damage（非数字 → NaN）
    let base = if def_health.is_nan() { 0.0 } else { def_health };
    base + num(get(inst, "hpMod")) - num(get(inst, "damage"))
}

pub fn validate_cards_match(db: &Value, match_state: &Value) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    if (!truthy(match_state) || !match_state.is_object()) && !match_state.is_array() {
        return vec!["match must be an object".to_string()];
    }
    let m = match_state;
    let players = get(m, "players");
    if !matches!(players, Some(Value::Array(a)) if a.len() == 2) {
        errors.push("match must have exactly 2 players".to_string());
        return errors;
    }
    let rules = get(db, "rules").cloned().unwrap_or(Value::Null);
    let mut player_ids: Vec<String> = Vec::new();
    let mut player_set: HashSet<String> = HashSet::new();
    for p in arr(players) {
        let pid = js_str(get(p, "playerId"));
        if player_set.contains(&pid) {
            errors.push(format!("duplicate player '{pid}'"));
        }
        player_set.insert(pid.clone());
        player_ids.push(pid.clone());
        if !is_int(get(p, "heroHp")) {
            errors.push(format!("player '{pid}' heroHp must be an integer"));
        }
        if !is_int(get(p, "resource")) || num(get(p, "resource")) < 0.0 {
            errors.push(format!("player '{pid}' resource invalid"));
        }
        if !is_int(get(p, "resourceMax"))
            || num(get(p, "resourceMax")) < 0.0
            || num(get(p, "resourceMax")) > num(get(&rules, "resourceMax"))
        {
            errors.push(format!("player '{pid}' resourceMax outside rules"));
        }
        if num(get(p, "resource")) > num(get(p, "resourceMax"))
            && get(m, "finished") != Some(&Value::Bool(true))
            && num(get(p, "resource")) > num(get(p, "resourceMax")) + 30.0
        {
            errors.push(format!("player '{pid}' resource grossly exceeds max"));
        }
        if !is_int(get(p, "score")) || num(get(p, "score")) < 0.0 {
            errors.push(format!("player '{pid}' score invalid"));
        }
        if !is_int(get(p, "fatigue")) || num(get(p, "fatigue")) < 0.0 {
            errors.push(format!("player '{pid}' fatigue invalid"));
        }
    }
    if !player_set.contains(&js_str(get(m, "activePlayer"))) {
        errors.push("activePlayer is not a match player".to_string());
    }
    if !is_int(get(m, "rngState"))
        || num(get(m, "rngState")) < 0.0
        || num(get(m, "rngState")) > 4294967295.0
    {
        errors.push("rngState must be uint32".to_string());
    }
    if !is_int(get(m, "seed")) || num(get(m, "seed")) < 0.0 || num(get(m, "seed")) > 4294967295.0 {
        errors.push("seed must be uint32".to_string());
    }
    if !is_int(get(m, "turnNumber")) || num(get(m, "turnNumber")) < 1.0 {
        errors.push("turnNumber invalid".to_string());
    }
    let finished = get(m, "finished") == Some(&Value::Bool(true));
    if finished && str_field(m, "phase") != Some("finished") {
        errors.push("finished match must be in finished phase".to_string());
    }
    let winner = get(m, "winner").filter(|w| !w.is_null());
    if let Some(w) = winner {
        if !player_set.contains(&js_str(Some(w))) {
            errors.push("winner is not a match player".to_string());
        }
        if !finished {
            errors.push("winner set but match not finished".to_string());
        }
    }
    // Zone/registry coherence.
    let instances = get(m, "instances");
    let mut seen: HashMap<String, String> = HashMap::new();
    for pid in &player_ids {
        for zone in ZONE_KINDS {
            for idv in zone_order(m, zone, pid) {
                let id = js_str(Some(idv));
                let inst = instances.and_then(|i| get(i, &id));
                let Some(inst) = inst.filter(|i| truthy(i)) else {
                    errors.push(format!(
                        "zone {zone} of {pid} references missing instance '{id}'"
                    ));
                    continue;
                };
                if let Some(prev) = seen.get(&id) {
                    errors.push(format!(
                        "instance '{id}' appears in two zones ({prev} and {zone}/{pid})"
                    ));
                }
                seen.insert(id.clone(), format!("{zone}/{pid}"));
                if js_str(get(inst, "zone")) != zone {
                    errors.push(format!(
                        "instance '{id}' zone field {} != order zone {zone}",
                        js_str(get(inst, "zone"))
                    ));
                }
                if js_str(get(inst, "owner")) != *pid {
                    errors.push(format!(
                        "instance '{id}' owner {} != order owner {pid}",
                        js_str(get(inst, "owner"))
                    ));
                }
            }
        }
        if zone_order(m, "hand", pid).len() as f64 > num(get(&rules, "maxHand")) {
            errors.push(format!("player '{pid}' hand exceeds maxHand"));
        }
        if zone_order(m, "board", pid).len() as f64 > num(get(&rules, "maxBoard")) {
            errors.push(format!("player '{pid}' board exceeds maxBoard"));
        }
    }
    if let Some(Value::Object(inst_map)) = instances {
        for (_, inst) in js_entries(inst_map) {
            let iid = js_str(get(inst, "instanceId"));
            if !seen.contains_key(&iid) {
                errors.push(format!("instance '{iid}' is in no zone order"));
            }
            let def = str_field(inst, "defId").and_then(|id| card_def(db, id));
            if def.is_none() {
                errors.push(format!(
                    "instance '{iid}' has unknown def '{}'",
                    js_str(get(inst, "defId"))
                ));
            }
            if !player_set.contains(&js_str(get(inst, "owner"))) {
                errors.push(format!("instance '{iid}' has unknown owner"));
            }
            if !is_int(get(inst, "damage")) || num(get(inst, "damage")) < 0.0 {
                errors.push(format!("instance '{iid}' damage invalid"));
            }
            if str_field(inst, "status") == Some("destroyed")
                && str_field(inst, "zone") != Some("discard")
                && str_field(inst, "zone") != Some("exile")
            {
                errors.push(format!(
                    "destroyed instance '{iid}' must be in discard or exile"
                ));
            }
            if str_field(inst, "zone") == Some("board") {
                if let Some(def) = def {
                    if str_field(def, "kind") != Some("minion") {
                        errors.push(format!("non-minion instance '{iid}' on board"));
                    }
                    if minion_health(db, inst) <= 0.0 && !finished {
                        errors.push(format!("dead minion '{iid}' still on board"));
                    }
                }
            }
        }
    }
    errors
}

pub fn validate_cards_world(world: &Value) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    if !truthy(world) || (!world.is_object() && !world.is_array()) {
        return vec!["cards world must be an object".to_string()];
    }
    if let Some(db) = get(world, "database").filter(|d| truthy(d)) {
        errors.extend(validate_cards_database(db));
    }
    if let Some(m) = get(world, "match").filter(|x| truthy(x)) {
        match get(world, "database").filter(|d| truthy(d)) {
            None => errors.push("match present without database".to_string()),
            Some(db) => errors.extend(validate_cards_match(db, m)),
        }
    }
    if !is_int(get(world, "matchSeq")) || num(get(world, "matchSeq")) < 0.0 {
        errors.push("matchSeq invalid".to_string());
    }
    errors
}

pub fn validate_cards_seat(raw: &Value) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    if !matches!(str_field(raw, "playerId"), Some(s) if !s.is_empty()) {
        errors.push("CardsSeat.playerId must be a non-empty string".to_string());
    }
    if !matches!(str_field(raw, "deckId"), Some(s) if !s.is_empty()) {
        errors.push("CardsSeat.deckId must be a non-empty string".to_string());
    }
    if !matches!(get(raw, "isAi"), Some(Value::Bool(_))) {
        errors.push("CardsSeat.isAi must be boolean".to_string());
    }
    errors
}
