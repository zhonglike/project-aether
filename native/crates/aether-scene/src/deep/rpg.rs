//! RPG 域加载深校验（TS `rpg.ts` validateRpgDatabase /
//! validateInstanceLocation / validateRpgWorld / validateRpgActor /
//! validateRpgBattle / validateRpgNpc / validateRpgEnemy 逐字镜像，
//! 含 deriveStats 重算与实例注册表一致性）。

use aether_core_types::Value;
use std::collections::HashSet;

use super::{
    arr, finite_num, get, is_int, js_entries, js_num, js_str, non_empty_str, non_neg_int, num,
    pos_int, truthy,
};

const RPG_STAT_KEYS: [&str; 7] = ["maxHp", "maxMp", "atk", "def", "mag", "spd", "luk"];
const EQUIP_SLOTS: [&str; 3] = ["weapon", "armor", "accessory"];
const STATUS_KINDS: [&str; 6] = ["poison", "regen", "atkUp", "defUp", "atkDown", "defDown"];

fn is_obj(v: Option<&Value>) -> bool {
    matches!(v, Some(Value::Object(_)))
}

fn str_field<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    get(v, key).and_then(|x| x.as_str())
}

fn find_def<'a>(db: &'a Value, list: &str, id: &Value) -> Option<&'a Value> {
    arr(get(db, list)).iter().find(|e| get(e, "id") == Some(id))
}

fn validate_stats_shape(v: Option<&Value>, path: &str, errors: &mut Vec<String>) {
    if !is_obj(v) {
        errors.push(format!("{path} must be an object"));
        return;
    }
    let v = v.expect("object");
    for k in RPG_STAT_KEYS {
        if !finite_num(get(v, k)) {
            errors.push(format!("{path}.{k} must be a finite number"));
        }
    }
}

fn validate_mods(v: Option<&Value>, path: &str, errors: &mut Vec<String>) {
    let Some(v) = v else { return };
    if !v.is_object() {
        errors.push(format!("{path} must be an object"));
        return;
    }
    for part in ["flat", "pct"] {
        let Some(m) = get(v, part) else { continue };
        if !m.is_object() {
            errors.push(format!("{path}.{part} must be an object"));
            continue;
        }
        if let Value::Object(mm) = m {
            for (k, val) in js_entries(mm) {
                if !RPG_STAT_KEYS.contains(&k.as_str()) {
                    errors.push(format!("{path}.{part}.{k} is not a stat key"));
                } else if !finite_num(Some(val)) {
                    errors.push(format!("{path}.{part}.{k} must be a finite number"));
                }
            }
        }
    }
}

fn check_ids(list: &[Value], name: &str, errors: &mut Vec<String>) -> HashSet<String> {
    let mut seen: HashSet<String> = HashSet::new();
    for (i, e) in list.iter().enumerate() {
        if !e.is_object() || !non_empty_str(get(e, "id")) {
            errors.push(format!("{name}[{i}].id must be a non-empty string"));
            continue;
        }
        let id = str_field(e, "id").expect("checked");
        if seen.contains(id) {
            errors.push(format!("duplicate {name} id '{id}'"));
        }
        seen.insert(id.to_string());
    }
    seen
}

pub fn validate_rpg_database(db: &Value) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    if !db.is_object() {
        return vec!["rpg database must be an object".to_string()];
    }
    for key in [
        "classes",
        "items",
        "skills",
        "enemies",
        "quests",
        "shops",
        "dialogues",
    ] {
        if !matches!(get(db, key), Some(Value::Array(_))) {
            errors.push(format!("database.{key} must be an array"));
        }
    }
    if !errors.is_empty() {
        return errors;
    }
    let class_ids = check_ids(arr(get(db, "classes")), "classes", &mut errors);
    let item_ids = check_ids(arr(get(db, "items")), "items", &mut errors);
    let skill_ids = check_ids(arr(get(db, "skills")), "skills", &mut errors);
    let enemy_ids = check_ids(arr(get(db, "enemies")), "enemies", &mut errors);
    let quest_ids = check_ids(arr(get(db, "quests")), "quests", &mut errors);
    let shop_ids = check_ids(arr(get(db, "shops")), "shops", &mut errors);
    let _ = check_ids(arr(get(db, "dialogues")), "dialogues", &mut errors);
    let _ = class_ids;

    for c in arr(get(db, "classes")) {
        let cid = js_str(get(c, "id"));
        if !non_empty_str(get(c, "name")) {
            errors.push(format!("class '{cid}' name must be a non-empty string"));
        }
        validate_stats_shape(get(c, "base"), &format!("class '{cid}'.base"), &mut errors);
        validate_stats_shape(
            get(c, "growth"),
            &format!("class '{cid}'.growth"),
            &mut errors,
        );
        if is_obj(get(c, "base"))
            && finite_num(get(c, "base").and_then(|b| get(b, "maxHp")))
            && num(get(c, "base").and_then(|b| get(b, "maxHp"))) < 1.0
        {
            errors.push(format!("class '{cid}' base.maxHp must be >= 1"));
        }
        if !pos_int(get(c, "xpBase")) {
            errors.push(format!("class '{cid}' xpBase must be a positive integer"));
        }
        if !non_neg_int(get(c, "xpGrowthPct")) || num(get(c, "xpGrowthPct")) > 1000.0 {
            errors.push(format!(
                "class '{cid}' xpGrowthPct must be an integer in [0, 1000]"
            ));
        }
        if !pos_int(get(c, "maxLevel")) || num(get(c, "maxLevel")) > 999.0 {
            errors.push(format!(
                "class '{cid}' maxLevel must be an integer in [1, 999]"
            ));
        }
        if !non_neg_int(get(c, "skillPointsPerLevel")) {
            errors.push(format!(
                "class '{cid}' skillPointsPerLevel must be a non-negative integer"
            ));
        }
    }
    for it in arr(get(db, "items")) {
        let iid = js_str(get(it, "id"));
        if !non_empty_str(get(it, "name")) {
            errors.push(format!("item '{iid}' name must be a non-empty string"));
        }
        let kind = str_field(it, "kind");
        if !matches!(kind, Some("consumable" | "equipment" | "material" | "key")) {
            errors.push(format!(
                "item '{iid}' kind must be consumable|equipment|material|key"
            ));
        }
        if !matches!(get(it, "stackable"), Some(Value::Bool(_))) {
            errors.push(format!("item '{iid}' stackable must be a boolean"));
        }
        if !pos_int(get(it, "maxStack")) || num(get(it, "maxStack")) > 9999.0 {
            errors.push(format!(
                "item '{iid}' maxStack must be an integer in [1, 9999]"
            ));
        }
        if get(it, "stackable") == Some(&Value::Bool(false)) && num(get(it, "maxStack")) != 1.0 {
            errors.push(format!(
                "item '{iid}' is non-stackable but maxStack is {} (must be 1)",
                js_str(get(it, "maxStack"))
            ));
        }
        if kind == Some("equipment") {
            let slot = str_field(it, "slot");
            if !slot.map(|s| EQUIP_SLOTS.contains(&s)).unwrap_or(false) {
                errors.push(format!(
                    "equipment '{iid}' slot must be weapon|armor|accessory"
                ));
            }
            if get(it, "stackable") == Some(&Value::Bool(true)) {
                errors.push(format!("equipment '{iid}' must not be stackable"));
            }
        } else if get(it, "slot").is_some() {
            errors.push(format!(
                "item '{iid}' has slot but kind is {} (only equipment has slots)",
                js_str(get(it, "kind"))
            ));
        }
        validate_mods(get(it, "mods"), &format!("item '{iid}'.mods"), &mut errors);
        if kind == Some("consumable") {
            if !matches!(get(it, "effects"), Some(Value::Array(a)) if !a.is_empty()) {
                errors.push(format!("consumable '{iid}' must have at least one effect"));
            } else {
                for fx in arr(get(it, "effects")) {
                    let fkind = str_field(fx, "kind");
                    if !matches!(fkind, Some("healHp" | "healMp" | "cureStatus")) {
                        errors.push(format!(
                            "consumable '{iid}' effect kind '{}' invalid",
                            js_str(get(fx, "kind"))
                        ));
                    }
                    if matches!(fkind, Some("healHp" | "healMp")) && !pos_int(get(fx, "amount")) {
                        errors.push(format!(
                            "consumable '{iid}' {} amount must be a positive integer",
                            fkind.expect("checked")
                        ));
                    }
                    if fkind == Some("cureStatus") {
                        let sk = str_field(fx, "statusKind");
                        if !sk.map(|s| STATUS_KINDS.contains(&s)).unwrap_or(false) {
                            errors.push(format!(
                                "consumable '{iid}' cureStatus needs a valid statusKind"
                            ));
                        }
                    }
                }
            }
        }
        if !non_neg_int(get(it, "price")) {
            errors.push(format!("item '{iid}' price must be a non-negative integer"));
        }
        if !matches!(get(it, "sellable"), Some(Value::Bool(_))) {
            errors.push(format!("item '{iid}' sellable must be a boolean"));
        }
    }
    for s in arr(get(db, "skills")) {
        let sid = js_str(get(s, "id"));
        if !non_empty_str(get(s, "name")) {
            errors.push(format!("skill '{sid}' name must be a non-empty string"));
        }
        if !non_neg_int(get(s, "mpCost")) {
            errors.push(format!(
                "skill '{sid}' mpCost must be a non-negative integer"
            ));
        }
        let kind = str_field(s, "kind");
        if !matches!(kind, Some("damage" | "heal" | "status")) {
            errors.push(format!("skill '{sid}' kind must be damage|heal|status"));
        }
        if !pos_int(get(s, "power")) || num(get(s, "power")) > 10000.0 {
            errors.push(format!(
                "skill '{sid}' power must be an integer in [1, 10000]"
            ));
        }
        if str_field(s, "stat") != Some("atk") && str_field(s, "stat") != Some("mag") {
            errors.push(format!("skill '{sid}' stat must be atk|mag"));
        }
        let target = str_field(s, "target");
        if !matches!(
            target,
            Some("enemy" | "ally" | "self" | "allEnemies" | "allAllies")
        ) {
            errors.push(format!("skill '{sid}' target invalid"));
        }
        if kind == Some("damage") && target != Some("enemy") && target != Some("allEnemies") {
            errors.push(format!("damage skill '{sid}' must target enemy|allEnemies"));
        }
        if kind == Some("heal")
            && target != Some("ally")
            && target != Some("self")
            && target != Some("allAllies")
        {
            errors.push(format!(
                "heal skill '{sid}' must target ally|self|allAllies"
            ));
        }
        if let Some(status) = get(s, "status") {
            let sk = str_field(status, "kind");
            if !sk.map(|k| STATUS_KINDS.contains(&k)).unwrap_or(false) {
                errors.push(format!("skill '{sid}' status.kind invalid"));
            }
            if !pos_int(get(status, "turns")) {
                errors.push(format!(
                    "skill '{sid}' status.turns must be a positive integer"
                ));
            }
            if !pos_int(get(status, "power")) {
                errors.push(format!(
                    "skill '{sid}' status.power must be a positive integer"
                ));
            }
            if !non_neg_int(get(status, "chancePct")) || num(get(status, "chancePct")) > 100.0 {
                errors.push(format!(
                    "skill '{sid}' status.chancePct must be in [0, 100]"
                ));
            }
        }
        if kind == Some("status") && !get(s, "status").map(truthy).unwrap_or(false) {
            errors.push(format!("status skill '{sid}' must define status"));
        }
        if !pos_int(get(s, "unlockLevel")) {
            errors.push(format!(
                "skill '{sid}' unlockLevel must be a positive integer"
            ));
        }
        if let Some(pre) = get(s, "prereqSkillId") {
            if !matches!(pre, Value::String(p) if skill_ids.contains(p)) {
                errors.push(format!(
                    "skill '{sid}' prereqSkillId '{}' does not exist",
                    js_str(Some(pre))
                ));
            }
        }
        if !non_neg_int(get(s, "pointCost")) {
            errors.push(format!(
                "skill '{sid}' pointCost must be a non-negative integer"
            ));
        }
    }
    // Skill prereq cycle check.
    for s in arr(get(db, "skills")) {
        let mut seen: HashSet<String> = HashSet::new();
        let mut cur: Option<&Value> = Some(s);
        while let Some(c) = cur {
            let Some(pre) = get(c, "prereqSkillId").filter(|p| truthy(p)) else {
                break;
            };
            let pre_s = js_str(Some(pre));
            if seen.contains(&pre_s) {
                errors.push(format!(
                    "skill prereq cycle involving '{}'",
                    js_str(get(s, "id"))
                ));
                break;
            }
            seen.insert(pre_s);
            cur = find_def(db, "skills", pre);
        }
    }
    for e in arr(get(db, "enemies")) {
        let eid = js_str(get(e, "id"));
        if !non_empty_str(get(e, "name")) {
            errors.push(format!("enemy '{eid}' name must be a non-empty string"));
        }
        if !pos_int(get(e, "level")) {
            errors.push(format!("enemy '{eid}' level must be a positive integer"));
        }
        validate_stats_shape(
            get(e, "stats"),
            &format!("enemy '{eid}'.stats"),
            &mut errors,
        );
        if is_obj(get(e, "stats"))
            && finite_num(get(e, "stats").and_then(|s| get(s, "maxHp")))
            && num(get(e, "stats").and_then(|s| get(s, "maxHp"))) < 1.0
        {
            errors.push(format!("enemy '{eid}' stats.maxHp must be >= 1"));
        }
        if !non_neg_int(get(e, "xpReward")) {
            errors.push(format!(
                "enemy '{eid}' xpReward must be a non-negative integer"
            ));
        }
        if !non_neg_int(get(e, "goldReward")) {
            errors.push(format!(
                "enemy '{eid}' goldReward must be a non-negative integer"
            ));
        }
        if !matches!(get(e, "drops"), Some(Value::Array(_))) {
            errors.push(format!("enemy '{eid}' drops must be an array"));
        } else {
            for dr in arr(get(e, "drops")) {
                if !matches!(get(dr, "itemId"), Some(Value::String(s)) if item_ids.contains(s)) {
                    errors.push(format!(
                        "enemy '{eid}' drop item '{}' does not exist",
                        js_str(get(dr, "itemId"))
                    ));
                }
                if !non_neg_int(get(dr, "chancePct")) || num(get(dr, "chancePct")) > 100.0 {
                    errors.push(format!("enemy '{eid}' drop chancePct must be in [0, 100]"));
                }
                if !pos_int(get(dr, "count")) {
                    errors.push(format!(
                        "enemy '{eid}' drop count must be a positive integer"
                    ));
                }
            }
        }
        if !matches!(
            str_field(e, "ai"),
            Some("aggressive" | "cautious" | "support")
        ) {
            errors.push(format!(
                "enemy '{eid}' ai must be aggressive|cautious|support"
            ));
        }
        if !matches!(get(e, "skills"), Some(Value::Array(_))) {
            errors.push(format!("enemy '{eid}' skills must be an array"));
        } else {
            for sid in arr(get(e, "skills")) {
                if !matches!(sid, Value::String(s) if skill_ids.contains(s)) {
                    errors.push(format!(
                        "enemy '{eid}' skill '{}' does not exist",
                        js_str(Some(sid))
                    ));
                }
            }
        }
    }
    for q in arr(get(db, "quests")) {
        let qid = js_str(get(q, "id"));
        if !non_empty_str(get(q, "title")) {
            errors.push(format!("quest '{qid}' title must be a non-empty string"));
        }
        if !matches!(get(q, "objectives"), Some(Value::Array(a)) if !a.is_empty()) {
            errors.push(format!("quest '{qid}' must have at least one objective"));
        } else {
            for o in arr(get(q, "objectives")) {
                let okind = str_field(o, "kind");
                if !matches!(okind, Some("kill" | "collect" | "talk" | "reach")) {
                    errors.push(format!(
                        "quest '{qid}' objective kind '{}' invalid",
                        js_str(get(o, "kind"))
                    ));
                }
                if !non_empty_str(get(o, "targetId")) {
                    errors.push(format!(
                        "quest '{qid}' objective targetId must be a non-empty string"
                    ));
                }
                if okind == Some("kill")
                    && !matches!(get(o, "targetId"), Some(Value::String(s)) if enemy_ids.contains(s))
                {
                    errors.push(format!(
                        "quest '{qid}' kill target '{}' is not an enemy def",
                        js_str(get(o, "targetId"))
                    ));
                }
                if okind == Some("collect")
                    && !matches!(get(o, "targetId"), Some(Value::String(s)) if item_ids.contains(s))
                {
                    errors.push(format!(
                        "quest '{qid}' collect target '{}' is not an item def",
                        js_str(get(o, "targetId"))
                    ));
                }
                if !pos_int(get(o, "count")) {
                    errors.push(format!(
                        "quest '{qid}' objective count must be a positive integer"
                    ));
                }
            }
        }
        if !is_obj(get(q, "rewards")) {
            errors.push(format!("quest '{qid}' rewards must be an object"));
        } else {
            let rewards = get(q, "rewards").expect("object");
            if !non_neg_int(get(rewards, "xp")) {
                errors.push(format!(
                    "quest '{qid}' rewards.xp must be a non-negative integer"
                ));
            }
            if !non_neg_int(get(rewards, "gold")) {
                errors.push(format!(
                    "quest '{qid}' rewards.gold must be a non-negative integer"
                ));
            }
            if !matches!(get(rewards, "items"), Some(Value::Array(_))) {
                errors.push(format!("quest '{qid}' rewards.items must be an array"));
            } else {
                for ri in arr(get(rewards, "items")) {
                    if !matches!(get(ri, "itemId"), Some(Value::String(s)) if item_ids.contains(s))
                    {
                        errors.push(format!(
                            "quest '{qid}' reward item '{}' does not exist",
                            js_str(get(ri, "itemId"))
                        ));
                    }
                    if !pos_int(get(ri, "count")) {
                        errors.push(format!(
                            "quest '{qid}' reward item count must be a positive integer"
                        ));
                    }
                }
            }
        }
        if let Some(pre) = get(q, "prereqQuestId") {
            if !matches!(pre, Value::String(p) if quest_ids.contains(p)) {
                errors.push(format!(
                    "quest '{qid}' prereqQuestId '{}' does not exist",
                    js_str(Some(pre))
                ));
            }
        }
        if let Some(c) = get(q, "consumeOnTurnIn") {
            if !matches!(c, Value::Bool(_)) {
                errors.push(format!("quest '{qid}' consumeOnTurnIn must be a boolean"));
            }
        }
    }
    for q in arr(get(db, "quests")) {
        let mut seen: HashSet<String> = HashSet::new();
        let mut cur: Option<&Value> = Some(q);
        while let Some(c) = cur {
            let Some(pre) = get(c, "prereqQuestId").filter(|p| truthy(p)) else {
                break;
            };
            let pre_s = js_str(Some(pre));
            if seen.contains(&pre_s) {
                errors.push(format!(
                    "quest prereq cycle involving '{}'",
                    js_str(get(q, "id"))
                ));
                break;
            }
            seen.insert(pre_s);
            cur = find_def(db, "quests", pre);
        }
    }
    for s in arr(get(db, "shops")) {
        let sid = js_str(get(s, "id"));
        if !non_empty_str(get(s, "name")) {
            errors.push(format!("shop '{sid}' name must be a non-empty string"));
        }
        if !matches!(get(s, "stock"), Some(Value::Array(_))) {
            errors.push(format!("shop '{sid}' stock must be an array"));
        } else {
            let mut seen: HashSet<String> = HashSet::new();
            for e in arr(get(s, "stock")) {
                let item = js_str(get(e, "itemId"));
                if !matches!(get(e, "itemId"), Some(Value::String(x)) if item_ids.contains(x)) {
                    errors.push(format!("shop '{sid}' stock item '{item}' does not exist"));
                }
                if seen.contains(&item) {
                    errors.push(format!("shop '{sid}' duplicate stock entry '{item}'"));
                }
                seen.insert(item.clone());
                if let Some(price) = get(e, "price") {
                    if !non_neg_int(Some(price)) {
                        errors.push(format!(
                            "shop '{sid}' stock '{item}' price must be a non-negative integer"
                        ));
                    }
                }
                if get(e, "stock") != Some(&Value::Null) && !non_neg_int(get(e, "stock")) {
                    errors.push(format!(
                        "shop '{sid}' stock '{item}' stock must be null or a non-negative integer"
                    ));
                }
            }
        }
        if !non_neg_int(get(s, "sellRatePct")) || num(get(s, "sellRatePct")) > 100.0 {
            errors.push(format!("shop '{sid}' sellRatePct must be in [0, 100]"));
        }
    }
    for dlg in arr(get(db, "dialogues")) {
        let did = js_str(get(dlg, "id"));
        if !matches!(get(dlg, "nodes"), Some(Value::Array(a)) if !a.is_empty()) {
            errors.push(format!("dialogue '{did}' must have nodes"));
            continue;
        }
        let mut node_ids: HashSet<String> = HashSet::new();
        for n in arr(get(dlg, "nodes")) {
            if !non_empty_str(get(n, "id")) {
                errors.push(format!(
                    "dialogue '{did}' node id must be a non-empty string"
                ));
                continue;
            }
            let nid = str_field(n, "id").expect("checked");
            if node_ids.contains(nid) {
                errors.push(format!("dialogue '{did}' duplicate node '{nid}'"));
            }
            node_ids.insert(nid.to_string());
            if !matches!(get(n, "speaker"), Some(Value::String(_))) {
                errors.push(format!(
                    "dialogue '{did}' node '{nid}' speaker must be a string"
                ));
            }
            if !matches!(get(n, "text"), Some(Value::String(_))) {
                errors.push(format!(
                    "dialogue '{did}' node '{nid}' text must be a string"
                ));
            }
        }
        if !matches!(get(dlg, "startNode"), Some(Value::String(s)) if node_ids.contains(s)) {
            errors.push(format!(
                "dialogue '{did}' startNode '{}' does not exist",
                js_str(get(dlg, "startNode"))
            ));
        }
        let check_effect = |fx: &Value, where_: &str, errors: &mut Vec<String>| match str_field(
            fx, "kind",
        ) {
            Some("acceptQuest" | "turnInQuest") => {
                if !matches!(get(fx, "questId"), Some(Value::String(s)) if quest_ids.contains(s)) {
                    errors.push(format!(
                        "{where_} quest '{}' does not exist",
                        js_str(get(fx, "questId"))
                    ));
                }
            }
            Some("giveItem" | "takeItem") => {
                if !matches!(get(fx, "itemId"), Some(Value::String(s)) if item_ids.contains(s)) {
                    errors.push(format!(
                        "{where_} item '{}' does not exist",
                        js_str(get(fx, "itemId"))
                    ));
                }
                if !pos_int(get(fx, "count")) {
                    errors.push(format!("{where_} count must be a positive integer"));
                }
            }
            Some("giveGold") => {
                if !is_int(get(fx, "amount")) {
                    errors.push(format!("{where_} giveGold amount must be an integer"));
                }
            }
            Some("questProgress") => {
                if !matches!(
                    str_field(fx, "progressKind"),
                    Some("kill" | "talk" | "reach")
                ) {
                    errors.push(format!(
                        "{where_} questProgress kind must be kill|talk|reach"
                    ));
                }
                if !non_empty_str(get(fx, "targetId")) {
                    errors.push(format!(
                        "{where_} questProgress targetId must be a non-empty string"
                    ));
                }
                if !pos_int(get(fx, "amount")) {
                    errors.push(format!(
                        "{where_} questProgress amount must be a positive integer"
                    ));
                }
            }
            Some("openShop") => {
                if !matches!(get(fx, "shopId"), Some(Value::String(s)) if shop_ids.contains(s)) {
                    errors.push(format!(
                        "{where_} shop '{}' does not exist",
                        js_str(get(fx, "shopId"))
                    ));
                }
            }
            Some("rest") => {
                if !non_neg_int(get(fx, "cost")) {
                    errors.push(format!("{where_} rest cost must be a non-negative integer"));
                }
            }
            Some("startBattle") => {
                if !matches!(get(fx, "enemyDefIds"), Some(Value::Array(a)) if !a.is_empty()) {
                    errors.push(format!("{where_} startBattle needs enemyDefIds"));
                } else {
                    for eid in arr(get(fx, "enemyDefIds")) {
                        if !matches!(eid, Value::String(s) if enemy_ids.contains(s)) {
                            errors.push(format!(
                                "{where_} enemy '{}' does not exist",
                                js_str(Some(eid))
                            ));
                        }
                    }
                }
                if !non_empty_str(get(fx, "encounterId")) {
                    errors.push(format!(
                        "{where_} startBattle encounterId must be a non-empty string"
                    ));
                }
            }
            Some("setFlag") => {
                if !non_empty_str(get(fx, "flag")) {
                    errors.push(format!("{where_} setFlag flag must be a non-empty string"));
                }
            }
            _ => {
                errors.push(format!(
                    "{where_} unknown effect kind '{}'",
                    js_str(get(fx, "kind"))
                ));
            }
        };
        let check_condition =
            |c: &Value, where_: &str, errors: &mut Vec<String>| match str_field(c, "kind") {
                Some("questStatus") => {
                    if !matches!(get(c, "questId"), Some(Value::String(s)) if quest_ids.contains(s))
                    {
                        errors.push(format!(
                            "{where_} quest '{}' does not exist",
                            js_str(get(c, "questId"))
                        ));
                    }
                    if !matches!(
                        str_field(c, "status"),
                        Some("notAccepted" | "active" | "readyToTurnIn" | "turnedIn")
                    ) {
                        errors.push(format!("{where_} quest status invalid"));
                    }
                }
                Some("hasItem") => {
                    if !matches!(get(c, "itemId"), Some(Value::String(s)) if item_ids.contains(s)) {
                        errors.push(format!(
                            "{where_} item '{}' does not exist",
                            js_str(get(c, "itemId"))
                        ));
                    }
                    if !pos_int(get(c, "count")) {
                        errors.push(format!("{where_} count must be a positive integer"));
                    }
                }
                Some("flag") => {
                    if !non_empty_str(get(c, "flag")) {
                        errors.push(format!("{where_} flag must be a non-empty string"));
                    }
                }
                Some("levelAtLeast") => {
                    if !pos_int(get(c, "level")) {
                        errors.push(format!("{where_} level must be a positive integer"));
                    }
                }
                Some("goldAtLeast") => {
                    if !non_neg_int(get(c, "gold")) {
                        errors.push(format!("{where_} gold must be a non-negative integer"));
                    }
                }
                _ => {
                    errors.push(format!(
                        "{where_} unknown condition kind '{}'",
                        js_str(get(c, "kind"))
                    ));
                }
            };
        for n in arr(get(dlg, "nodes")) {
            let nid = js_str(get(n, "id"));
            if let Some(next) = get(n, "next") {
                if !matches!(next, Value::String(s) if node_ids.contains(s)) {
                    errors.push(format!(
                        "dialogue '{did}' node '{nid}' next '{}' does not exist",
                        js_str(Some(next))
                    ));
                }
            }
            for fx in arr(get(n, "effects")) {
                check_effect(fx, &format!("dialogue '{did}' node '{nid}'"), &mut errors);
            }
            for ch in arr(get(n, "choices")) {
                if !matches!(str_field(ch, "text"), Some(s) if !s.is_empty()) {
                    errors.push(format!(
                        "dialogue '{did}' node '{nid}' choice text must be non-empty"
                    ));
                }
                if !matches!(get(ch, "next"), Some(Value::String(s)) if node_ids.contains(s)) {
                    errors.push(format!(
                        "dialogue '{did}' node '{nid}' choice next '{}' does not exist",
                        js_str(get(ch, "next"))
                    ));
                }
                if let Some(cond) = get(ch, "condition").filter(|c| truthy(c)) {
                    check_condition(
                        cond,
                        &format!("dialogue '{did}' node '{nid}' choice"),
                        &mut errors,
                    );
                }
                for fx in arr(get(ch, "effects")) {
                    check_effect(
                        fx,
                        &format!("dialogue '{did}' node '{nid}' choice"),
                        &mut errors,
                    );
                }
            }
        }
    }
    if let Some(initial) = get(db, "initialInstances") {
        if !matches!(initial, Value::Array(_)) {
            errors.push("database.initialInstances must be an array".to_string());
        } else {
            for (i, ii) in arr(Some(initial)).iter().enumerate() {
                if !matches!(get(ii, "defId"), Some(Value::String(s)) if item_ids.contains(s)) {
                    errors.push(format!(
                        "initialInstances[{i}] defId '{}' does not exist",
                        js_str(get(ii, "defId"))
                    ));
                }
                if !pos_int(get(ii, "count")) {
                    errors.push(format!(
                        "initialInstances[{i}] count must be a positive integer"
                    ));
                }
                let def = get(ii, "defId").and_then(|d| find_def(db, "items", d));
                if let Some(def) = def {
                    if get(def, "stackable") != Some(&Value::Bool(true))
                        && num(get(ii, "count")) != 1.0
                    {
                        errors.push(format!(
                            "initialInstances[{i}] '{}' is non-stackable, count must be 1",
                            js_str(get(ii, "defId"))
                        ));
                    }
                    if get(def, "stackable") == Some(&Value::Bool(true))
                        && num(get(ii, "count")) > num(get(def, "maxStack"))
                    {
                        errors.push(format!(
                            "initialInstances[{i}] count {} exceeds maxStack {}",
                            js_str(get(ii, "count")),
                            js_str(get(def, "maxStack"))
                        ));
                    }
                }
                errors.extend(validate_instance_location(
                    get(ii, "location"),
                    &format!("initialInstances[{i}]"),
                ));
                let loc = get(ii, "location");
                if loc.and_then(|l| str_field(l, "kind")) == Some("equipment") {
                    if let Some(def) = def {
                        if get(def, "slot") != loc.and_then(|l| get(l, "slot")) {
                            errors.push(format!(
                                "initialInstances[{i}] equipment slot '{}' does not match item slot '{}'",
                                js_str(loc.and_then(|l| get(l, "slot"))),
                                js_str(get(def, "slot"))
                            ));
                        }
                    }
                }
                if loc.and_then(|l| str_field(l, "kind")) == Some("shop")
                    && !matches!(loc.and_then(|l| get(l, "shopId")), Some(Value::String(s)) if shop_ids.contains(s))
                {
                    errors.push(format!(
                        "initialInstances[{i}] shop '{}' does not exist",
                        js_str(loc.and_then(|l| get(l, "shopId")))
                    ));
                }
            }
        }
    }
    errors
}

pub fn validate_instance_location(loc: Option<&Value>, path: &str) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    let Some(loc) = loc.filter(|l| l.is_object()) else {
        return vec![format!("{path}.location must be an object")];
    };
    match str_field(loc, "kind") {
        Some("inventory" | "storage") => {
            if !non_empty_str(get(loc, "actorId")) {
                errors.push(format!(
                    "{path}.location.actorId must be a non-empty string"
                ));
            }
        }
        Some("equipment") => {
            if !non_empty_str(get(loc, "actorId")) {
                errors.push(format!(
                    "{path}.location.actorId must be a non-empty string"
                ));
            }
            if !str_field(loc, "slot")
                .map(|s| EQUIP_SLOTS.contains(&s))
                .unwrap_or(false)
            {
                errors.push(format!(
                    "{path}.location.slot must be weapon|armor|accessory"
                ));
            }
        }
        Some("shop") => {
            if !non_empty_str(get(loc, "shopId")) {
                errors.push(format!("{path}.location.shopId must be a non-empty string"));
            }
        }
        Some("ground") => {
            if !non_empty_str(get(loc, "sceneId")) {
                errors.push(format!(
                    "{path}.location.sceneId must be a non-empty string"
                ));
            }
            if !non_empty_str(get(loc, "dropId")) {
                errors.push(format!("{path}.location.dropId must be a non-empty string"));
            }
            if !finite_num(get(loc, "x")) || !finite_num(get(loc, "y")) {
                errors.push(format!("{path}.location x/y must be finite numbers"));
            }
        }
        _ => {
            errors.push(format!(
                "{path}.location.kind must be inventory|equipment|storage|shop|ground"
            ));
        }
    }
    errors
}

/// Object.entries 视图：对象走 js_entries，数组走索引键，其余为空。
fn entries_of(v: &Value) -> Vec<(String, &Value)> {
    match v {
        Value::Object(m) => js_entries(m)
            .into_iter()
            .map(|(k, v)| (k.clone(), v))
            .collect(),
        Value::Array(a) => a
            .iter()
            .enumerate()
            .map(|(i, v)| (i.to_string(), v))
            .collect(),
        _ => Vec::new(),
    }
}

pub fn validate_rpg_world(world: &Value) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    if !world.is_object() {
        return vec!["rpg world must be an object".to_string()];
    }
    if !matches!(get(world, "enabled"), Some(Value::Bool(_))) {
        errors.push("rpg.enabled must be a boolean".to_string());
    }
    if let Some(db) = get(world, "database").filter(|d| !d.is_null()) {
        errors.extend(validate_rpg_database(db));
    }
    if !is_obj(get(world, "instances")) {
        errors.push("rpg.instances must be an object".to_string());
    }
    if !pos_int(get(world, "nextInstanceSeq")) {
        errors.push("rpg.nextInstanceSeq must be a positive integer".to_string());
    }
    if !non_neg_int(get(world, "ledgerSeq")) {
        errors.push("rpg.ledgerSeq must be a non-negative integer".to_string());
    }
    if !matches!(get(world, "ledger"), Some(Value::Array(_))) {
        errors.push("rpg.ledger must be an array".to_string());
    }
    if !non_neg_int(get(world, "defeatGoldLossPct")) || num(get(world, "defeatGoldLossPct")) > 100.0
    {
        errors.push("rpg.defeatGoldLossPct must be in [0, 100]".to_string());
    }
    if !errors.is_empty() {
        return errors;
    }
    let db = get(world, "database").filter(|d| truthy(d));
    let instances = get(world, "instances").expect("object checked");
    let mut equip_seen: HashSet<String> = HashSet::new();
    for (id, inst) in entries_of(instances) {
        if !inst.is_object() {
            errors.push(format!("instance '{id}' must be an object"));
            continue;
        }
        if get(inst, "instanceId") != Some(&Value::String(id.clone())) {
            errors.push(format!(
                "instance key '{id}' != instanceId '{}'",
                js_str(get(inst, "instanceId"))
            ));
        }
        let def = db.and_then(|d| get(inst, "defId").and_then(|x| find_def(d, "items", x)));
        if db.is_some() && def.is_none() {
            errors.push(format!(
                "instance '{id}' defId '{}' does not exist in database",
                js_str(get(inst, "defId"))
            ));
        }
        let status = str_field(inst, "status");
        if !matches!(
            status,
            Some("active" | "consumed" | "sold" | "destroyed" | "merged")
        ) {
            errors.push(format!("instance '{id}' status invalid"));
        }
        errors.extend(validate_instance_location(
            get(inst, "location"),
            &format!("instance '{id}'"),
        ));
        if status == Some("active") {
            if !pos_int(get(inst, "count")) {
                errors.push(format!(
                    "active instance '{id}' count must be a positive integer"
                ));
            }
            if let Some(def) = def {
                if get(def, "stackable") == Some(&Value::Bool(true))
                    && num(get(inst, "count")) > num(get(def, "maxStack"))
                {
                    errors.push(format!(
                        "instance '{id}' count {} exceeds maxStack {}",
                        js_str(get(inst, "count")),
                        js_str(get(def, "maxStack"))
                    ));
                }
                if get(def, "stackable") != Some(&Value::Bool(true))
                    && num(get(inst, "count")) != 1.0
                {
                    errors.push(format!(
                        "instance '{id}' is non-stackable but count is {}",
                        js_str(get(inst, "count"))
                    ));
                }
            }
            let loc = get(inst, "location");
            if loc.and_then(|l| str_field(l, "kind")) == Some("equipment") {
                if let Some(def) = def {
                    if get(def, "slot") != loc.and_then(|l| get(l, "slot")) {
                        errors.push(format!(
                            "instance '{id}' equipped in '{}' but item slot is '{}'",
                            js_str(loc.and_then(|l| get(l, "slot"))),
                            js_str(get(def, "slot"))
                        ));
                    }
                }
                let key = format!(
                    "{}:{}",
                    js_str(loc.and_then(|l| get(l, "actorId"))),
                    js_str(loc.and_then(|l| get(l, "slot")))
                );
                if equip_seen.contains(&key) {
                    errors.push(format!(
                        "two active instances equipped at {key} (instance '{id}')"
                    ));
                }
                equip_seen.insert(key);
            }
        } else {
            if num(get(inst, "count")) != 0.0 || get(inst, "count").is_none() {
                // TS: inst.count !== 0（缺失 undefined !== 0 亦报错）
                errors.push(format!("terminal instance '{id}' count must be 0"));
            }
            let terminal = get(inst, "terminal");
            let terminal_ok = is_obj(terminal)
                && non_empty_str(terminal.and_then(|t| get(t, "reason")))
                && pos_int(terminal.and_then(|t| get(t, "ledgerSeq")));
            if !terminal_ok {
                errors.push(format!(
                    "terminal instance '{id}' must carry terminal {{reason, ledgerSeq}}"
                ));
            }
        }
    }
    if let Some(db) = db {
        let shop_stock = get(world, "shopStock").cloned().unwrap_or(Value::Null);
        for (shop_id, stock) in entries_of(&shop_stock) {
            let shop = find_def(db, "shops", &Value::String(shop_id.clone()));
            let Some(shop) = shop else {
                errors.push(format!("shopStock references unknown shop '{shop_id}'"));
                continue;
            };
            for (item_id, n) in entries_of(stock) {
                let is_stock = arr(get(shop, "stock"))
                    .iter()
                    .any(|s| get(s, "itemId") == Some(&Value::String(item_id.clone())));
                if !is_stock {
                    errors.push(format!(
                        "shopStock '{shop_id}.{item_id}' is not a stock entry"
                    ));
                }
                if !n.is_null() && !non_neg_int(Some(n)) {
                    errors.push(format!(
                        "shopStock '{shop_id}.{item_id}' must be null or a non-negative integer"
                    ));
                }
            }
        }
    }
    errors
}

fn clamp_stat(key: &str, v: f64) -> f64 {
    if key == "maxHp" || key == "maxMp" {
        (v.floor()).clamp(1.0, 99999.0)
    } else {
        (v.floor()).clamp(0.0, 9999.0)
    }
}

fn derive_stats(db: &Value, world: &Value, actor_id: &str, actor: &Value) -> Option<[f64; 7]> {
    let cls = get(actor, "classId").and_then(|c| find_def(db, "classes", c))?;
    let mut equip_flat = [0.0f64; 7];
    let mut equip_pct = [0.0f64; 7];
    if let Some(instances) = get(world, "instances") {
        for (_, inst) in entries_of(instances) {
            if str_field(inst, "status") != Some("active") {
                continue;
            }
            let loc = get(inst, "location");
            if loc.and_then(|l| str_field(l, "kind")) != Some("equipment")
                || loc.and_then(|l| str_field(l, "actorId")) != Some(actor_id)
            {
                continue;
            }
            let Some(def) = get(inst, "defId").and_then(|d| find_def(db, "items", d)) else {
                continue;
            };
            let Some(mods) = get(def, "mods").filter(|m| truthy(m)) else {
                continue;
            };
            for (i, k) in RPG_STAT_KEYS.iter().enumerate() {
                if let Some(f) = get(mods, "flat")
                    .and_then(|m| get(m, k))
                    .filter(|v| truthy(v))
                {
                    equip_flat[i] += num(Some(f));
                }
                if let Some(p) = get(mods, "pct")
                    .and_then(|m| get(m, k))
                    .filter(|v| truthy(v))
                {
                    equip_pct[i] += num(Some(p));
                }
            }
        }
    }
    let mut status_pct = [0.0f64; 7];
    for fx in arr(get(actor, "statusEffects")) {
        let power = num(get(fx, "power"));
        match str_field(fx, "kind") {
            Some("atkUp") => status_pct[2] += power,
            Some("atkDown") => status_pct[2] -= power,
            Some("defUp") => status_pct[3] += power,
            Some("defDown") => status_pct[3] -= power,
            _ => {}
        }
    }
    let level = num(get(actor, "level"));
    let mut out = [0.0f64; 7];
    for (i, k) in RPG_STAT_KEYS.iter().enumerate() {
        let base = num(get(cls, "base").and_then(|b| get(b, k)));
        let growth = num(get(cls, "growth").and_then(|g| get(g, k)));
        let mut v = base + growth * (level - 1.0);
        v += equip_flat[i];
        v = (v * (100.0 + equip_pct[i]) / 100.0).floor();
        v = (v * (100.0 + status_pct[i]) / 100.0).floor();
        out[i] = clamp_stat(k, v);
    }
    Some(out)
}

fn count_instances_at(world: &Value, actor_id: &str, kind: &str) -> usize {
    let Some(instances) = get(world, "instances") else {
        return 0;
    };
    entries_of(instances)
        .into_iter()
        .filter(|(_, inst)| {
            str_field(inst, "status") == Some("active")
                && get(inst, "location").and_then(|l| str_field(l, "kind")) == Some(kind)
                && get(inst, "location").and_then(|l| str_field(l, "actorId")) == Some(actor_id)
        })
        .count()
}

pub fn validate_rpg_actor(
    db: Option<&Value>,
    world: Option<&Value>,
    actor_id: &str,
    data: &Value,
) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    let a = data;
    if !matches!(get(a, "classId"), Some(Value::String(_))) {
        errors.push("RpgActor.classId must be a string".to_string());
    }
    if !pos_int(get(a, "level")) {
        errors.push("RpgActor.level must be a positive integer".to_string());
    }
    if !non_neg_int(get(a, "xp")) {
        errors.push("RpgActor.xp must be a non-negative integer".to_string());
    }
    if !non_neg_int(get(a, "hp")) {
        errors.push("RpgActor.hp must be a non-negative integer".to_string());
    }
    if !non_neg_int(get(a, "mp")) {
        errors.push("RpgActor.mp must be a non-negative integer".to_string());
    }
    if !non_neg_int(get(a, "gold")) {
        errors.push("RpgActor.gold must be a non-negative integer".to_string());
    }
    if !pos_int(get(a, "capacity")) || num(get(a, "capacity")) > 10000.0 {
        errors.push("RpgActor.capacity must be an integer in [1, 10000]".to_string());
    }
    if !non_neg_int(get(a, "storageCapacity")) || num(get(a, "storageCapacity")) > 100000.0 {
        errors.push("RpgActor.storageCapacity must be an integer in [0, 100000]".to_string());
    }
    if !non_neg_int(get(a, "skillPoints")) {
        errors.push("RpgActor.skillPoints must be a non-negative integer".to_string());
    }
    if !non_neg_int(get(a, "battleSeq")) {
        errors.push("RpgActor.battleSeq must be a non-negative integer".to_string());
    }
    let learned_ok = matches!(get(a, "learnedSkills"), Some(Value::Array(arrv)) if arrv.iter().all(|s| matches!(s, Value::String(_))));
    if !learned_ok {
        errors.push("RpgActor.learnedSkills must be string[]".to_string());
    }
    if !is_obj(get(a, "quests")) {
        errors.push("RpgActor.quests must be an object".to_string());
    }
    let flags_ok = is_obj(get(a, "flags"))
        && matches!(get(a, "flags"), Some(Value::Object(m)) if m.values().all(|v| matches!(v, Value::Bool(_))));
    if !flags_ok {
        errors.push("RpgActor.flags must be a boolean record".to_string());
    }
    if !matches!(get(a, "statusEffects"), Some(Value::Array(_))) {
        errors.push("RpgActor.statusEffects must be an array".to_string());
    } else {
        for fx in arr(get(a, "statusEffects")) {
            if !str_field(fx, "kind")
                .map(|k| STATUS_KINDS.contains(&k))
                .unwrap_or(false)
            {
                errors.push(format!(
                    "RpgActor status effect kind '{}' invalid",
                    js_str(get(fx, "kind"))
                ));
            }
            if !pos_int(get(fx, "turnsLeft")) {
                errors.push(
                    "RpgActor status effect turnsLeft must be a positive integer".to_string(),
                );
            }
            if !pos_int(get(fx, "power")) {
                errors.push("RpgActor status effect power must be a positive integer".to_string());
            }
        }
    }
    if !errors.is_empty() {
        return errors;
    }
    let Some(db) = db else { return errors };
    let class_id = str_field(a, "classId").unwrap_or("");
    let cls = get(a, "classId").and_then(|c| find_def(db, "classes", c));
    if !class_id.is_empty() && cls.is_none() {
        errors.push(format!(
            "RpgActor classId '{class_id}' does not exist in database"
        ));
    }
    if let Some(cls) = cls {
        if num(get(a, "level")) > num(get(cls, "maxLevel")) {
            errors.push(format!(
                "RpgActor level {} exceeds class maxLevel {}",
                js_str(get(a, "level")),
                js_str(get(cls, "maxLevel"))
            ));
        }
    }
    let learned_list: Vec<String> = arr(get(a, "learnedSkills"))
        .iter()
        .filter_map(|s| s.as_str().map(|x| x.to_string()))
        .collect();
    let mut learned: HashSet<String> = HashSet::new();
    for sid in &learned_list {
        if learned.contains(sid) {
            errors.push(format!("RpgActor learnedSkills duplicate '{sid}'"));
        }
        learned.insert(sid.clone());
        let Some(def) = find_def(db, "skills", &Value::String(sid.clone())) else {
            errors.push(format!("RpgActor learned skill '{sid}' does not exist"));
            continue;
        };
        if let Some(pre) = get(def, "prereqSkillId").filter(|p| truthy(p)) {
            let pre_s = js_str(Some(pre));
            if !learned.contains(&pre_s) && !learned_list.contains(&pre_s) {
                errors.push(format!(
                    "RpgActor skill '{sid}' learned without prereq '{pre_s}'"
                ));
            }
        }
    }
    if let Some(quests) = get(a, "quests") {
        for (qid, qs) in entries_of(quests) {
            let Some(def) = find_def(db, "quests", &Value::String(qid.clone())) else {
                errors.push(format!("RpgActor quest '{qid}' does not exist in database"));
                continue;
            };
            if !matches!(
                str_field(qs, "status"),
                Some("notAccepted" | "active" | "readyToTurnIn" | "turnedIn")
            ) {
                errors.push(format!("quest '{qid}' status invalid"));
            }
            let objectives = arr(get(def, "objectives"));
            let progress = get(qs, "progress");
            if !matches!(progress, Some(Value::Array(p)) if p.len() == objectives.len()) {
                errors.push(format!(
                    "quest '{qid}' progress must have {} entries",
                    objectives.len()
                ));
            } else {
                for (i, p) in arr(progress).iter().enumerate() {
                    let cap = num(get(&objectives[i], "count"));
                    if !non_neg_int(Some(p)) || num(Some(p)) > cap {
                        errors.push(format!(
                            "quest '{qid}' progress[{i}] {} out of range [0, {}]",
                            js_str(Some(p)),
                            js_num(cap)
                        ));
                    }
                }
            }
            if str_field(qs, "status") == Some("turnedIn") && !non_empty_str(get(qs, "rewardTxId"))
            {
                errors.push(format!(
                    "quest '{qid}' turnedIn without rewardTxId (settlement record missing)"
                ));
            }
        }
    }
    if let (Some(world), Some(_)) = (world, cls) {
        if let Some(stats) = derive_stats(db, world, actor_id, a) {
            if num(get(a, "hp")) > stats[0] {
                errors.push(format!(
                    "RpgActor hp {} exceeds derived maxHp {}",
                    js_str(get(a, "hp")),
                    js_num(stats[0])
                ));
            }
            if num(get(a, "mp")) > stats[1] {
                errors.push(format!(
                    "RpgActor mp {} exceeds derived maxMp {}",
                    js_str(get(a, "mp")),
                    js_num(stats[1])
                ));
            }
            let slots = count_instances_at(world, actor_id, "inventory");
            if slots as f64 > num(get(a, "capacity")) {
                errors.push(format!(
                    "RpgActor inventory slots {slots} exceed capacity {}",
                    js_str(get(a, "capacity"))
                ));
            }
            let storage = count_instances_at(world, actor_id, "storage");
            if storage as f64 > num(get(a, "storageCapacity")) {
                errors.push(format!(
                    "RpgActor storage exceeds storageCapacity {}",
                    js_str(get(a, "storageCapacity"))
                ));
            }
        }
    }
    errors
}

pub fn validate_rpg_battle(db: Option<&Value>, data: &Value) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    let b = data;
    if !matches!(get(b, "active"), Some(Value::Bool(_))) {
        errors.push("RpgBattle.active must be a boolean".to_string());
    }
    if !matches!(
        str_field(b, "phase"),
        Some("idle" | "active" | "victory" | "defeat" | "fled")
    ) {
        errors.push("RpgBattle.phase invalid".to_string());
    }
    if !non_neg_int(get(b, "rngState")) || num(get(b, "rngState")) > 4294967295.0 {
        errors.push("RpgBattle.rngState must be a uint32".to_string());
    }
    if !pos_int(get(b, "round")) {
        errors.push("RpgBattle.round must be a positive integer".to_string());
    }
    if !non_neg_int(get(b, "turnIndex")) {
        errors.push("RpgBattle.turnIndex must be a non-negative integer".to_string());
    }
    if !matches!(get(b, "combatants"), Some(Value::Array(_))) {
        errors.push("RpgBattle.combatants must be an array".to_string());
    }
    if !matches!(get(b, "turnOrder"), Some(Value::Array(_))) {
        errors.push("RpgBattle.turnOrder must be an array".to_string());
    }
    let log_ok = matches!(get(b, "log"), Some(Value::Array(a)) if a.iter().all(|l| matches!(l, Value::String(_))));
    if !log_ok {
        errors.push("RpgBattle.log must be string[]".to_string());
    }
    if !errors.is_empty() {
        return errors;
    }
    let mut cids: HashSet<String> = HashSet::new();
    for c in arr(get(b, "combatants")) {
        if !non_empty_str(get(c, "cid")) {
            errors.push("combatant cid must be a non-empty string".to_string());
            continue;
        }
        let cid = str_field(c, "cid").expect("checked");
        if cids.contains(cid) {
            errors.push(format!("duplicate combatant '{cid}'"));
        }
        cids.insert(cid.to_string());
        if str_field(c, "side") != Some("party") && str_field(c, "side") != Some("enemy") {
            errors.push(format!("combatant '{cid}' side invalid"));
        }
        if !non_neg_int(get(c, "hp")) || num(get(c, "hp")) > num(get(c, "maxHp")) {
            errors.push(format!(
                "combatant '{cid}' hp {} out of range [0, {}]",
                js_str(get(c, "hp")),
                js_str(get(c, "maxHp"))
            ));
        }
        if !non_neg_int(get(c, "mp")) || num(get(c, "mp")) > num(get(c, "maxMp")) {
            errors.push(format!("combatant '{cid}' mp out of range"));
        }
        let alive = get(c, "alive") == Some(&Value::Bool(true));
        let alive_is_bool = matches!(get(c, "alive"), Some(Value::Bool(_)));
        if !alive_is_bool || alive != (num(get(c, "hp")) > 0.0) {
            // TS: c.alive !== (c.hp > 0)（alive 非布尔亦不等）
            errors.push(format!(
                "combatant '{cid}' alive flag inconsistent with hp {}",
                js_str(get(c, "hp"))
            ));
        }
        validate_stats_shape(
            get(c, "stats"),
            &format!("combatant '{cid}'.stats"),
            &mut errors,
        );
        if let Some(db) = db {
            if let Some(def_id) = get(c, "defId").filter(|d| truthy(d)) {
                if find_def(db, "enemies", def_id).is_none() {
                    errors.push(format!(
                        "combatant '{cid}' defId '{}' does not exist",
                        js_str(Some(def_id))
                    ));
                }
            }
            for sid in arr(get(c, "skills")) {
                if find_def(db, "skills", sid).is_none() {
                    errors.push(format!(
                        "combatant '{cid}' skill '{}' does not exist",
                        js_str(Some(sid))
                    ));
                }
            }
        }
    }
    for cid in arr(get(b, "turnOrder")) {
        if !matches!(cid, Value::String(s) if cids.contains(s)) {
            errors.push(format!(
                "turnOrder references unknown combatant '{}'",
                js_str(Some(cid))
            ));
        }
    }
    if get(b, "active") == Some(&Value::Bool(true)) {
        let combatants = arr(get(b, "combatants"));
        if combatants.is_empty() {
            errors.push("active battle must have combatants".to_string());
        }
        if !combatants
            .iter()
            .any(|c| str_field(c, "side") == Some("party"))
        {
            errors.push("active battle must have a party side".to_string());
        }
        if !combatants
            .iter()
            .any(|c| str_field(c, "side") == Some("enemy"))
        {
            errors.push("active battle must have an enemy side".to_string());
        }
        let order_len = arr(get(b, "turnOrder")).len() as f64;
        if num(get(b, "turnIndex")) >= order_len.max(1.0) {
            errors.push("RpgBattle.turnIndex out of range".to_string());
        }
    }
    if get(b, "settled").map(truthy).unwrap_or(false)
        && get(b, "active") == Some(&Value::Bool(true))
    {
        errors.push("settled battle must not be active".to_string());
    }
    if get(b, "settled").map(truthy).unwrap_or(false) && !non_empty_str(get(b, "settleTxId")) {
        errors.push("settled battle must carry settleTxId".to_string());
    }
    errors
}

pub fn validate_rpg_npc(data: &Value) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    if let Some(v) = get(data, "dialogueId") {
        if !matches!(v, Value::String(_)) {
            errors.push("RpgNpc.dialogueId must be a string".to_string());
        }
    }
    if let Some(v) = get(data, "shopId") {
        if !matches!(v, Value::String(_)) {
            errors.push("RpgNpc.shopId must be a string".to_string());
        }
    }
    if let Some(v) = get(data, "displayName") {
        if !matches!(v, Value::String(_)) {
            errors.push("RpgNpc.displayName must be a string".to_string());
        }
    }
    if let Some(v) = get(data, "innCost") {
        if !non_neg_int(Some(v)) {
            errors.push("RpgNpc.innCost must be a non-negative integer".to_string());
        }
    }
    errors
}

pub fn validate_rpg_enemy(db: Option<&Value>, data: &Value) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    if let Some(v) = get(data, "enemyDefId") {
        if !matches!(v, Value::String(_)) {
            errors.push("RpgEnemy.enemyDefId must be a string".to_string());
        }
    }
    if let Some(db) = db {
        if let Some(s) = str_field(data, "enemyDefId") {
            if !s.is_empty() && find_def(db, "enemies", &Value::String(s.to_string())).is_none() {
                errors.push(format!(
                    "RpgEnemy.enemyDefId '{s}' does not exist in database"
                ));
            }
        }
    }
    if let Some(v) = get(data, "behavior") {
        if !matches!(v.as_str(), Some("patrol" | "chase" | "idle")) {
            errors.push("RpgEnemy.behavior must be patrol|chase|idle".to_string());
        }
    }
    if let Some(v) = get(data, "senseRange") {
        if !finite_num(Some(v)) || num(Some(v)) < 0.0 {
            errors.push("RpgEnemy.senseRange must be a number >= 0".to_string());
        }
    }
    if let Some(v) = get(data, "speed") {
        if !finite_num(Some(v)) || num(Some(v)) < 0.0 {
            errors.push("RpgEnemy.speed must be a number >= 0".to_string());
        }
    }
    if let Some(v) = get(data, "respawn") {
        if !matches!(v, Value::Bool(_)) {
            errors.push("RpgEnemy.respawn must be a boolean".to_string());
        }
    }
    if let Some(v) = get(data, "fleeAllowed") {
        if !matches!(v, Value::Bool(_)) {
            errors.push("RpgEnemy.fleeAllowed must be a boolean".to_string());
        }
    }
    errors
}
