//! 确定性 VN 运行时状态机（TS `runtime.ts` 逐字镜像）。
//!
//! 运行时是纯逻辑：动作返回事件列表，表现层负责渲染。转移内无时钟
//! （存档时间戳来自注入的 now）、无随机、无 DOM——同一故事上同一动作
//! 序列恒得同一状态与同一事件。这使脚本化双结局 E2E 与存档/恢复哈希
//! 测试有意义。剧情权威状态只经既有存档/checkpoint 路径持久化，不绕
//! M0 语义：本运行时不写权威场景，只产出可嵌入 checkpoint 的存档值。
//!
//! 音频播放状态（设备/位置/暂停）与剧情权威状态分离：`audio` 字段不
//! 进入存档、不进入剧情哈希（测试证明，见 tests）。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde_json::{json, Value};

use aether_core_types::{canonical_stringify, sha256_hex};

use crate::flags::{apply_effects, eval_condition, flags_from_value, flags_to_value, FlagStore};
use crate::macros::{expand_macros, MacroIssue};
use crate::model::{
    caps, parse_target, sort_utf16, Bgm, Choice, Line, Region, Scene, SpritePlacement, Story,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkipMode {
    Off,
    Read,
    All,
}

#[derive(Debug, Clone)]
pub struct VisibleChoice {
    /// 场景 choices 数组下标（稳定身份）。
    pub index: usize,
    pub choice: Choice,
}

#[derive(Debug, Clone, PartialEq)]
pub enum VnEvent {
    Scene {
        scene_id: String,
        background: Option<String>,
        bgm: Bgm,
    },
    Line {
        scene_id: String,
        line_index: i64,
        sprites: Vec<SpritePlacement>,
    },
    Choices {
        scene_id: String,
        choices: Vec<usize>,
    },
    Cg {
        cg_id: String,
    },
    Ending {
        ending_id: String,
    },
    Stuck {
        scene_id: String,
        reason: String,
    },
    SkipCapped {
        scene_id: String,
    },
}

impl VnEvent {
    /// 金标对照用的紧凑事件编码（TS 对照脚本同格式）。
    pub fn encode(&self) -> String {
        match self {
            VnEvent::Scene { scene_id, .. } => format!("scene:{scene_id}"),
            VnEvent::Line {
                scene_id,
                line_index,
                ..
            } => format!("line:{scene_id}:{line_index}"),
            VnEvent::Choices { scene_id, choices } => {
                let idx: Vec<String> = choices.iter().map(|c| c.to_string()).collect();
                format!("choices:{scene_id}:[{}]", idx.join(","))
            }
            VnEvent::Cg { cg_id } => format!("cg:{cg_id}"),
            VnEvent::Ending { ending_id } => format!("ending:{ending_id}"),
            VnEvent::Stuck { scene_id, reason } => format!("stuck:{scene_id}:{reason}"),
            VnEvent::SkipCapped { scene_id } => format!("skip-capped:{scene_id}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct BacklogEntry {
    pub scene_id: String,
    pub line_index: i64,
    pub speaker: Option<String>,
    pub text_key: String,
    pub text: Option<String>,
    pub is_choice: bool,
}

impl BacklogEntry {
    fn to_value(&self) -> Value {
        let mut map = serde_json::Map::new();
        map.insert("sceneId".into(), json!(self.scene_id));
        map.insert("lineIndex".into(), json!(self.line_index));
        map.insert(
            "speaker".into(),
            self.speaker
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        map.insert("textKey".into(), json!(self.text_key));
        if let Some(t) = &self.text {
            map.insert("text".into(), json!(t));
        }
        if self.is_choice {
            map.insert("kind".into(), json!("choice"));
        }
        Value::Object(map)
    }

    fn from_value(v: &Value) -> Self {
        BacklogEntry {
            scene_id: v
                .get("sceneId")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_string(),
            line_index: v.get("lineIndex").and_then(|x| x.as_f64()).unwrap_or(0.0) as i64,
            speaker: v.get("speaker").and_then(|x| x.as_str()).map(String::from),
            text_key: v
                .get("textKey")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_string(),
            text: v.get("text").and_then(|x| x.as_str()).map(String::from),
            is_choice: v.get("kind").and_then(|x| x.as_str()) == Some("choice"),
        }
    }
}

#[derive(Debug, Clone)]
pub struct VnView {
    pub scene_id: String,
    pub background: Option<String>,
    pub bgm: Bgm,
    pub sprites: Vec<SpritePlacement>,
    pub line_index: i64,
    pub choices: Option<Vec<VisibleChoice>>,
    pub finished: bool,
    pub ending_id: Option<String>,
    pub regions: Vec<Region>,
    pub movie_pending: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VnError {
    pub code: String,
    pub message: String,
}

impl VnError {
    fn new(code: &str, message: String) -> Self {
        VnError {
            code: code.to_string(),
            message,
        }
    }
}

impl std::fmt::Display for VnError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for VnError {}

pub type VnResult<T> = Result<T, VnError>;

/// 音频播放状态（设备层）：与剧情权威状态严格分离。不进存档、不进
/// 剧情哈希；设备切换/位置推进/暂停只改本结构。
#[derive(Debug, Clone, PartialEq)]
pub struct AudioPlayback {
    pub device_id: String,
    pub bgm_track: Option<String>,
    pub bgm_position_ms: u64,
    pub bgm_playing: bool,
    pub voice_src: Option<String>,
    pub se_loop_src: Option<String>,
    pub volume: f32,
}

impl Default for AudioPlayback {
    fn default() -> Self {
        AudioPlayback {
            device_id: "default".to_string(),
            bgm_track: None,
            bgm_position_ms: 0,
            bgm_playing: false,
            voice_src: None,
            se_loop_src: None,
            volume: 1.0,
        }
    }
}

impl AudioPlayback {
    pub fn set_device(&mut self, device_id: &str) {
        self.device_id = device_id.to_string();
    }
    pub fn advance_clock(&mut self, ms: u64) {
        if self.bgm_playing {
            self.bgm_position_ms += ms;
        }
    }
    pub fn pause(&mut self) {
        self.bgm_playing = false;
    }
    pub fn resume(&mut self) {
        self.bgm_playing = self.bgm_track.is_some();
    }
    /// 按场景 BGM 意图同步播放（意图来自剧情数据，播放状态属设备层）。
    pub fn sync_to_intent(&mut self, intent: &Bgm) {
        match intent {
            Bgm::Absent => {}
            Bgm::Null => {
                self.bgm_track = None;
                self.bgm_playing = false;
                self.bgm_position_ms = 0;
            }
            Bgm::Track(t) => {
                if self.bgm_track.as_deref() != Some(t.as_str()) {
                    self.bgm_track = Some(t.clone());
                    self.bgm_position_ms = 0;
                }
                self.bgm_playing = true;
            }
        }
    }
}

const SKIP_STEP_CAP: usize = 10000;
const CALL_DEPTH_CAP: usize = 32;

pub struct VnRuntime {
    pub story: Story,
    macro_issues: Vec<MacroIssue>,
    scene_index: HashMap<String, usize>,
    now: Box<dyn Fn() -> String>,

    scene_id: String,
    line_index: i64,
    flags: FlagStore,
    backlog: Vec<BacklogEntry>,
    read_lines: BTreeSet<String>,
    unlocked_cgs: BTreeSet<String>,
    visited_endings: BTreeSet<String>,
    sprites: Vec<SpritePlacement>,
    pending_choices: Option<Vec<VisibleChoice>>,
    finished: bool,
    ending_id: Option<String>,
    started: bool,
    call_stack: Vec<(String, i64)>,
    cond_groups: HashMap<String, bool>,
    movie_pending: bool,
    initial_read_lines: Vec<String>,
    initial_cgs: Vec<String>,

    pub skip_mode: SkipMode,
    /// 设备层音频播放状态（非剧情权威状态）。
    pub audio: AudioPlayback,
}

#[derive(Default)]
pub struct VnRuntimeOptions {
    pub now: Option<Box<dyn Fn() -> String>>,
    pub initial_read_lines: Vec<String>,
    pub initial_cgs: Vec<String>,
}

fn system_now_iso() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    iso_from_unix(now.as_secs() as i64, now.subsec_millis())
}

/// Unix 秒 → ISO-8601 UTC（毫秒三位，与 JS toISOString 同形）。
pub fn iso_from_unix(secs: i64, millis: u32) -> String {
    let days = secs.div_euclid(86400);
    let secs_of_day = secs.rem_euclid(86400);
    let (h, mi, s) = (
        secs_of_day / 3600,
        (secs_of_day % 3600) / 60,
        secs_of_day % 60,
    );
    // civil-from-days (Howard Hinnant 算法)。
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{millis:03}Z")
}

impl VnRuntime {
    pub fn new(story_value: &Value, opts: VnRuntimeOptions) -> Self {
        let (expanded, macro_issues) = expand_macros(story_value);
        let story = Story::from_value(&expanded);
        let mut scene_index = HashMap::new();
        for (i, sc) in story.scenes.iter().enumerate() {
            scene_index.insert(sc.id.clone(), i);
        }
        // 立即播种，使 get_read_lines 在 start() 前也反映持久已读状态
        // （TS 同行为：skip-read 判定与 UI 徽标依赖之）。
        let read_lines: BTreeSet<String> = opts.initial_read_lines.iter().cloned().collect();
        let unlocked_cgs: BTreeSet<String> = opts.initial_cgs.iter().cloned().collect();
        VnRuntime {
            story,
            macro_issues,
            scene_index,
            now: opts.now.unwrap_or_else(|| Box::new(system_now_iso)),
            scene_id: String::new(),
            line_index: -1,
            flags: BTreeMap::new(),
            backlog: Vec::new(),
            read_lines,
            unlocked_cgs,
            visited_endings: BTreeSet::new(),
            sprites: Vec::new(),
            pending_choices: None,
            finished: false,
            ending_id: None,
            started: false,
            call_stack: Vec::new(),
            cond_groups: HashMap::new(),
            movie_pending: false,
            initial_read_lines: opts.initial_read_lines,
            initial_cgs: opts.initial_cgs,
            skip_mode: SkipMode::Off,
            audio: AudioPlayback::default(),
        }
    }

    pub fn macro_issues(&self) -> &[MacroIssue] {
        &self.macro_issues
    }

    fn scene(&self, id: &str) -> Option<&Scene> {
        self.scene_index.get(id).map(|i| &self.story.scenes[*i])
    }

    fn current_scene(&self) -> Option<&Scene> {
        self.scene(&self.scene_id.clone())
    }

    pub fn start(&mut self) -> VnResult<Vec<VnEvent>> {
        self.reset_run_state();
        let start = self.story.start_scene.clone();
        self.enter_scene(&start, None)
    }

    /// 从指定场景全新开始（场景回想/recollection）。
    pub fn start_at(&mut self, scene_id: &str) -> VnResult<Vec<VnEvent>> {
        self.reset_run_state();
        self.enter_scene(scene_id, None)
    }

    fn reset_run_state(&mut self) {
        self.flags = BTreeMap::new();
        self.backlog = Vec::new();
        self.read_lines = self.initial_read_lines.iter().cloned().collect();
        self.unlocked_cgs = self.initial_cgs.iter().cloned().collect();
        self.visited_endings = BTreeSet::new();
        self.call_stack = Vec::new();
        self.finished = false;
        self.ending_id = None;
        self.started = true;
    }

    /// 推进一逻辑步（或按 skipMode 跑一段跳过）。
    pub fn advance(&mut self) -> VnResult<Vec<VnEvent>> {
        self.assert_started()?;
        if self.finished || self.pending_choices.is_some() || self.movie_pending {
            return Ok(Vec::new());
        }
        // Skip-read 以本次 advance 开始时的已读集合判定：显示一行即标
        // 已读，查活集合会冲过未读行（TS 同口径）。
        let read_at_start: BTreeSet<String> = self.read_lines.clone();
        let mut events = self.step_once()?;
        if self.skip_mode == SkipMode::Off {
            return Ok(events);
        }
        let mut steps = 0usize;
        while !self.finished && self.pending_choices.is_none() && steps < SKIP_STEP_CAP {
            if self.skip_mode == SkipMode::Read
                && !read_at_start.contains(&format!("{}:{}", self.scene_id, self.line_index))
            {
                break;
            }
            events.extend(self.step_once()?);
            steps += 1;
        }
        if steps >= SKIP_STEP_CAP {
            events.push(VnEvent::SkipCapped {
                scene_id: self.scene_id.clone(),
            });
        }
        Ok(events)
    }

    pub fn choose(&mut self, visible_index: usize) -> VnResult<Vec<VnEvent>> {
        self.assert_started()?;
        let Some(pending) = self.pending_choices.take() else {
            return Err(VnError::new(
                "NO_CHOICES",
                "choose() called with no choices presented".to_string(),
            ));
        };
        let Some(picked) = pending.get(visible_index) else {
            self.pending_choices = Some(pending);
            return Err(VnError::new(
                "CHOICE_INDEX",
                format!("choice index {visible_index} out of range"),
            ));
        };
        let picked = picked.clone();
        // Backlog 记录玩家选了什么，不只是展示了什么。
        self.backlog.push(BacklogEntry {
            scene_id: self.scene_id.clone(),
            line_index: self.line_index,
            speaker: None,
            text_key: picked.choice.text_key.clone(),
            text: picked.choice.text.clone(),
            is_choice: true,
        });
        self.cap_backlog();
        apply_effects(&picked.choice.effects, &mut self.flags);
        let (scene_id, label) = parse_target(&picked.choice.target);
        self.enter_scene(&scene_id, label.as_deref())
    }

    /// 激活可点击舞台区域（下标为 view().regions 序）。
    pub fn activate_region(&mut self, index: usize) -> VnResult<Vec<VnEvent>> {
        self.assert_started()?;
        let regions = self.visible_regions();
        let Some(region) = regions.get(index) else {
            return Err(VnError::new(
                "REGION_INDEX",
                format!("region index {index} out of range"),
            ));
        };
        let region = region.clone();
        apply_effects(&region.effects, &mut self.flags);
        let (scene_id, label) = parse_target(&region.target);
        self.enter_scene(&scene_id, label.as_deref())
    }

    /// 电影层结束或被跳过：推进解封。
    pub fn end_movie(&mut self) -> VnResult<Vec<VnEvent>> {
        self.assert_started()?;
        if !self.movie_pending {
            return Ok(Vec::new());
        }
        self.movie_pending = false;
        self.step_once()
    }

    fn visible_regions(&self) -> Vec<Region> {
        let Some(scene) = self.current_scene() else {
            return Vec::new();
        };
        scene
            .regions
            .iter()
            .filter(|r| match &r.condition {
                None => true,
                Some(c) => eval_condition(c, &self.flags),
            })
            .cloned()
            .collect()
    }

    pub fn view(&self) -> VnView {
        let scene = self.current_scene();
        VnView {
            scene_id: self.scene_id.clone(),
            background: scene.and_then(|s| s.background.clone()),
            bgm: scene.map(|s| s.bgm.clone()).unwrap_or(Bgm::Absent),
            sprites: self.sprites.clone(),
            line_index: self.line_index,
            choices: self.pending_choices.clone(),
            finished: self.finished,
            ending_id: self.ending_id.clone(),
            regions: self.visible_regions(),
            movie_pending: self.movie_pending,
        }
    }

    pub fn current_line(&self) -> Option<Line> {
        let scene = self.current_scene()?;
        if self.line_index < 0 {
            return None;
        }
        scene.lines.get(self.line_index as usize).cloned()
    }

    pub fn get_read_lines(&self) -> Vec<String> {
        let mut out: Vec<String> = self.read_lines.iter().cloned().collect();
        sort_utf16(&mut out);
        out
    }

    pub fn get_backlog(&self) -> Vec<BacklogEntry> {
        self.backlog.clone()
    }

    pub fn get_flags(&self) -> FlagStore {
        self.flags.clone()
    }

    pub fn get_unlocked_cgs(&self) -> Vec<String> {
        let mut out: Vec<String> = self.unlocked_cgs.iter().cloned().collect();
        sort_utf16(&mut out);
        out
    }

    pub fn get_visited_endings(&self) -> Vec<String> {
        let mut out: Vec<String> = self.visited_endings.iter().cloned().collect();
        sort_utf16(&mut out);
        out
    }

    pub fn is_line_read(&self, scene_id: &str, line_index: i64) -> bool {
        self.read_lines
            .contains(&format!("{scene_id}:{line_index}"))
    }

    pub fn is_finished(&self) -> bool {
        self.finished
    }

    pub fn ending_id(&self) -> Option<&str> {
        self.ending_id.as_deref()
    }

    pub fn scene_id(&self) -> &str {
        &self.scene_id
    }

    pub fn line_index(&self) -> i64 {
        self.line_index
    }

    fn cap_backlog(&mut self) {
        if self.backlog.len() > caps::BACKLOG_ENTRIES {
            let drop = self.backlog.len() - caps::BACKLOG_ENTRIES;
            self.backlog.drain(..drop);
        }
    }

    /// 存档快照（TS `VnSaveData`）：integrity = SHA-256(canonical(其余
    /// 全部字段))。音频播放状态不入存档。
    pub fn snapshot(&self) -> VnResult<Value> {
        self.assert_started()?;
        let base = self.snapshot_base();
        let integrity = sha256_hex(canonical_stringify(&base).as_bytes());
        let mut save = base;
        if let Some(obj) = save.as_object_mut() {
            obj.insert("integrity".into(), Value::String(integrity));
        }
        Ok(save)
    }

    fn snapshot_base(&self) -> Value {
        json!({
            "formatVersion": 1,
            "storyId": self.story.id,
            "storyVersion": self.story.version,
            "sceneId": self.scene_id,
            "lineIndex": self.line_index,
            "flags": flags_to_value(&self.flags),
            "backlog": self.backlog.iter().map(|b| b.to_value()).collect::<Vec<_>>(),
            "readLines": self.get_read_lines(),
            "unlockedCgs": self.get_unlocked_cgs(),
            "visitedEndings": self.get_visited_endings(),
            "choicesPending": self.pending_choices.is_some(),
            "callStack": self.call_stack.iter().map(|(s, l)| json!({"sceneId": s, "lineIndex": l})).collect::<Vec<_>>(),
            "moviePending": self.movie_pending,
            "savedAt": (self.now)(),
        })
    }

    /// 剧情权威状态投影（金标/哈希口径）：存档字段减 savedAt/格式字段，
    /// 加 finished/endingId。音频状态不在内。
    pub fn story_state_projection(&self) -> Value {
        json!({
            "sceneId": self.scene_id,
            "lineIndex": self.line_index,
            "flags": flags_to_value(&self.flags),
            "backlog": self.backlog.iter().map(|b| b.to_value()).collect::<Vec<_>>(),
            "readLines": self.get_read_lines(),
            "unlockedCgs": self.get_unlocked_cgs(),
            "visitedEndings": self.get_visited_endings(),
            "choicesPending": self.pending_choices.is_some(),
            "callStack": self.call_stack.iter().map(|(s, l)| json!({"sceneId": s, "lineIndex": l})).collect::<Vec<_>>(),
            "moviePending": self.movie_pending,
            "finished": self.finished,
            "endingId": self.ending_id,
        })
    }

    /// 剧情权威状态哈希：SHA-256(canonical(投影))，与 TS 对照脚本同口径。
    pub fn story_state_hash(&self) -> String {
        sha256_hex(canonical_stringify(&self.story_state_projection()).as_bytes())
    }

    /// 恢复快照。行效果不重放（flags 已含之）；立绘状态由场景定义确定
    /// 性重算至存档行。拒绝码与 TS 同名同序：SAVE_FORMAT →
    /// SAVE_STORY_MISMATCH → SAVE_INTEGRITY → SAVE_SCENE → SAVE_LINE。
    pub fn restore(&mut self, save: &Value) -> VnResult<Vec<VnEvent>> {
        let format_ok = save
            .get("formatVersion")
            .and_then(|v| v.as_f64())
            .map(|n| n == 1.0)
            .unwrap_or(false);
        if !format_ok {
            return Err(VnError::new(
                "SAVE_FORMAT",
                "unsupported save format".to_string(),
            ));
        }
        let save_story_id = save.get("storyId").and_then(|v| v.as_str()).unwrap_or("");
        if save_story_id != self.story.id {
            return Err(VnError::new(
                "SAVE_STORY_MISMATCH",
                format!(
                    "save is for story \"{save_story_id}\", not \"{}\"",
                    self.story.id
                ),
            ));
        }
        let integrity = save.get("integrity").and_then(|v| v.as_str()).unwrap_or("");
        let mut rest = save.clone();
        if let Some(obj) = rest.as_object_mut() {
            obj.remove("integrity");
        }
        if sha256_hex(canonical_stringify(&rest).as_bytes()) != integrity {
            return Err(VnError::new(
                "SAVE_INTEGRITY",
                "save integrity hash mismatch — save is corrupt or tampered".to_string(),
            ));
        }
        let save_scene_id = save.get("sceneId").and_then(|v| v.as_str()).unwrap_or("");
        let Some(scene) = self.scene(save_scene_id).cloned() else {
            return Err(VnError::new(
                "SAVE_SCENE",
                format!("save scene \"{save_scene_id}\" not in story"),
            ));
        };
        let line_index_f = save.get("lineIndex").and_then(|v| v.as_f64());
        let line_index = match line_index_f {
            Some(n) if n.fract() == 0.0 => n as i64,
            _ => {
                return Err(VnError::new(
                    "SAVE_LINE",
                    format!(
                        "save line index {} out of range for scene \"{save_scene_id}\"",
                        save.get("lineIndex")
                            .map(|v| v.to_string())
                            .unwrap_or_else(|| "undefined".to_string())
                    ),
                ))
            }
        };
        let max_line = (scene.lines.len() as i64).max(1);
        if line_index < -1 || line_index >= max_line {
            return Err(VnError::new(
                "SAVE_LINE",
                format!("save line index {line_index} out of range for scene \"{save_scene_id}\""),
            ));
        }
        self.started = true;
        self.flags = flags_from_value(save.get("flags"));
        self.backlog = save
            .get("backlog")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().map(BacklogEntry::from_value).collect())
            .unwrap_or_default();
        self.cap_backlog();
        let str_set = |key: &str| -> BTreeSet<String> {
            save.get(key)
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default()
        };
        self.read_lines = str_set("readLines");
        self.unlocked_cgs = str_set("unlockedCgs");
        self.visited_endings = str_set("visitedEndings");
        self.call_stack = save
            .get("callStack")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|c| {
                        Some((
                            c.get("sceneId")?.as_str()?.to_string(),
                            c.get("lineIndex")?.as_f64()? as i64,
                        ))
                    })
                    .collect()
            })
            .unwrap_or_default();
        self.movie_pending = save
            .get("moviePending")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        self.cond_groups = HashMap::new();
        self.finished = false;
        self.ending_id = None;
        self.pending_choices = None;
        self.scene_id = save_scene_id.to_string();
        self.line_index = line_index;
        self.sprites = Self::compute_sprites(&scene, line_index);
        let mut events = vec![VnEvent::Scene {
            scene_id: scene.id.clone(),
            background: scene.background.clone(),
            bgm: scene.bgm.clone(),
        }];
        if line_index >= 0 && (line_index as usize) < scene.lines.len() {
            events.push(VnEvent::Line {
                scene_id: scene.id.clone(),
                line_index,
                sprites: self.sprites.clone(),
            });
            // 存于选项屏：立即重呈，玩家在决策点续玩，flags 精确如存。
            let choices_pending = save
                .get("choicesPending")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if choices_pending && !scene.choices.is_empty() {
                events.extend(self.finish_scene()?);
            }
        } else {
            // 存于场景边界（选项待呈或场景已完）：不重放行效果地重跑
            // 收尾逻辑。
            events.extend(self.finish_scene()?);
        }
        Ok(events)
    }

    // ---- internals ----

    fn assert_started(&self) -> VnResult<()> {
        if !self.started {
            return Err(VnError::new(
                "NOT_STARTED",
                "call start() or restore() first".to_string(),
            ));
        }
        Ok(())
    }

    fn compute_sprites(scene: &Scene, up_to_line: i64) -> Vec<SpritePlacement> {
        let mut sprites = scene.sprites.clone();
        let mut i = 0i64;
        while i <= up_to_line && (i as usize) < scene.lines.len() {
            if let Some(sp) = &scene.lines[i as usize].sprites {
                sprites = sp.clone();
            }
            i += 1;
        }
        sprites
    }

    fn enter_scene(&mut self, scene_id: &str, label: Option<&str>) -> VnResult<Vec<VnEvent>> {
        let Some(scene) = self.scene(scene_id).cloned() else {
            return Err(VnError::new(
                "SCENE_MISSING",
                format!("scene \"{scene_id}\" not in story"),
            ));
        };
        self.scene_id = scene_id.to_string();
        self.line_index = -1;
        self.pending_choices = None;
        self.cond_groups = HashMap::new();
        self.sprites = scene.sprites.clone();
        let mut events = vec![VnEvent::Scene {
            scene_id: scene_id.to_string(),
            background: scene.background.clone(),
            bgm: scene.bgm.clone(),
        }];
        if let Some(cg) = &scene.unlock_cg {
            if self.unlocked_cgs.insert(cg.clone()) {
                events.push(VnEvent::Cg { cg_id: cg.clone() });
            }
        }
        if scene.movie.is_some() {
            // 电影层阻塞推进直至 end_movie（播完或跳过）。
            self.movie_pending = true;
            self.sprites = Self::compute_sprites(&scene, -1);
            return Ok(events);
        }
        let mut start_at = 0usize;
        if let Some(label) = label {
            let Some(idx) = scene
                .lines
                .iter()
                .position(|l| l.label.as_deref() == Some(label))
            else {
                return Err(VnError::new(
                    "LABEL_MISSING",
                    format!("label \"{label}\" not in scene \"{scene_id}\""),
                ));
            };
            start_at = idx;
            self.sprites = Self::compute_sprites(&scene, idx as i64 - 1);
        }
        events.extend(self.show_from(start_at)?);
        Ok(events)
    }

    /// 显示 `from` 起下一可显示行，处理条件跳过、else 分支与
    /// call/return 控制行（TS `showFrom` 逐字镜像）。
    fn show_from(&mut self, from: usize) -> VnResult<Vec<VnEvent>> {
        let scene = self
            .current_scene()
            .cloned()
            .ok_or_else(|| VnError::new("SCENE_MISSING", "current scene missing".to_string()))?;
        for (i, line) in scene.lines.iter().enumerate().skip(from) {
            if line.else_of {
                let key = line.cond_group.clone().unwrap_or_default();
                if self.cond_groups.get(&key) != Some(&false) {
                    continue;
                }
            } else if let Some(when) = &line.when {
                let ok = eval_condition(when, &self.flags);
                if let Some(group) = &line.cond_group {
                    self.cond_groups.insert(group.clone(), ok);
                }
                if !ok {
                    continue;
                }
            }
            if let Some(call) = &line.call {
                apply_effects(&line.effects, &mut self.flags);
                if self.call_stack.len() >= CALL_DEPTH_CAP {
                    return Ok(vec![VnEvent::Stuck {
                        scene_id: self.scene_id.clone(),
                        reason: "call depth exceeded (32)".to_string(),
                    }]);
                }
                self.call_stack.push((self.scene_id.clone(), i as i64));
                let (scene_id, label) = parse_target(call);
                return self.enter_scene(&scene_id, label.as_deref());
            }
            if line.is_return {
                let Some((ret_scene_id, ret_line)) = self.call_stack.pop() else {
                    return Ok(vec![VnEvent::Stuck {
                        scene_id: self.scene_id.clone(),
                        reason: "return with empty call stack".to_string(),
                    }]);
                };
                let Some(ret_scene) = self.scene(&ret_scene_id).cloned() else {
                    return Ok(vec![VnEvent::Stuck {
                        scene_id: self.scene_id.clone(),
                        reason: format!("return scene \"{ret_scene_id}\" missing"),
                    }]);
                };
                self.scene_id = ret_scene_id.clone();
                self.line_index = ret_line;
                self.cond_groups = HashMap::new();
                self.sprites = Self::compute_sprites(&ret_scene, ret_line);
                let mut events = vec![VnEvent::Scene {
                    scene_id: ret_scene_id,
                    background: ret_scene.background.clone(),
                    bgm: ret_scene.bgm.clone(),
                }];
                events.extend(self.show_from(ret_line as usize + 1)?);
                return Ok(events);
            }
            return self.show_line(i);
        }
        self.finish_scene()
    }

    fn show_line(&mut self, index: usize) -> VnResult<Vec<VnEvent>> {
        let scene = self
            .current_scene()
            .cloned()
            .ok_or_else(|| VnError::new("SCENE_MISSING", "current scene missing".to_string()))?;
        let line = scene.lines[index].clone();
        self.line_index = index as i64;
        if let Some(sp) = &line.sprites {
            self.sprites = sp.clone();
        }
        apply_effects(&line.effects, &mut self.flags);
        let mut events = Vec::new();
        if let Some(cg) = &line.unlock_cg {
            if self.unlocked_cgs.insert(cg.clone()) {
                events.push(VnEvent::Cg { cg_id: cg.clone() });
            }
        }
        self.backlog.push(BacklogEntry {
            scene_id: self.scene_id.clone(),
            line_index: index as i64,
            speaker: line.speaker.clone(),
            text_key: line.text_key.clone(),
            text: line.text.clone(),
            is_choice: false,
        });
        self.cap_backlog();
        self.read_lines
            .insert(format!("{}:{}", self.scene_id, index));
        events.push(VnEvent::Line {
            scene_id: self.scene_id.clone(),
            line_index: index as i64,
            sprites: self.sprites.clone(),
        });
        Ok(events)
    }

    fn step_once(&mut self) -> VnResult<Vec<VnEvent>> {
        self.show_from((self.line_index + 1) as usize)
    }

    fn finish_scene(&mut self) -> VnResult<Vec<VnEvent>> {
        let scene = self
            .current_scene()
            .cloned()
            .ok_or_else(|| VnError::new("SCENE_MISSING", "current scene missing".to_string()))?;
        if !scene.choices.is_empty() {
            let mut visible: Vec<VisibleChoice> = Vec::new();
            for (index, choice) in scene.choices.iter().enumerate() {
                let show = match &choice.condition {
                    None => true,
                    Some(c) => eval_condition(c, &self.flags),
                };
                if show {
                    visible.push(VisibleChoice {
                        index,
                        choice: choice.clone(),
                    });
                }
            }
            if visible.is_empty() {
                return Ok(vec![VnEvent::Stuck {
                    scene_id: self.scene_id.clone(),
                    reason: "all choices are hidden by flag conditions".to_string(),
                }]);
            }
            let indices: Vec<usize> = visible.iter().map(|v| v.index).collect();
            self.pending_choices = Some(visible);
            return Ok(vec![VnEvent::Choices {
                scene_id: self.scene_id.clone(),
                choices: indices,
            }]);
        }
        if let Some(ending) = &scene.ending {
            self.finished = true;
            self.ending_id = Some(ending.clone());
            self.visited_endings.insert(ending.clone());
            return Ok(vec![VnEvent::Ending {
                ending_id: ending.clone(),
            }]);
        }
        if let Some(next) = &scene.next {
            let (scene_id, label) = parse_target(next);
            return self.enter_scene(&scene_id, label.as_deref());
        }
        Ok(vec![VnEvent::Stuck {
            scene_id: self.scene_id.clone(),
            reason: "scene has no choices, next, or ending".to_string(),
        }])
    }
}

/// 解析一行语音资产（精确 locale → 语言前缀 → 无），TS `voiceFor` 镜像。
pub fn voice_for(line: &Line, locale: &str) -> Option<String> {
    let voice = line.voice.as_ref()?;
    if let Some(s) = voice.as_str() {
        return Some(s.to_string());
    }
    let obj = voice.as_object()?;
    if let Some(v) = obj.get(locale).and_then(|x| x.as_str()) {
        return Some(v.to_string());
    }
    let lang = locale.split('-').next().unwrap_or(locale);
    for (k, v) in obj {
        if k.split('-').next() == Some(lang) {
            return v.as_str().map(String::from);
        }
    }
    None
}

/// 确定性自动推进延迟：基础 + 每字阅读时间，钳制（TS `autoDelayMs`）。
pub fn auto_delay_ms(text: &str, base_ms: f64, per_char_ms: f64) -> i64 {
    let raw = base_ms + text.chars().count() as f64 * per_char_ms;
    (raw.round() as i64).clamp(400, 12000)
}

/// 存档槽元数据（TS `slotMeta`）：槽列表预览用。
pub fn slot_meta(slot: usize, save: &Value) -> Value {
    let preview = save
        .get("backlog")
        .and_then(|b| b.as_array())
        .and_then(|a| a.last())
        .and_then(|e| e.get("textKey"))
        .cloned()
        .unwrap_or(Value::Null);
    json!({
        "slot": slot,
        "storyId": save.get("storyId").cloned().unwrap_or(Value::Null),
        "sceneId": save.get("sceneId").cloned().unwrap_or(Value::Null),
        "lineIndex": save.get("lineIndex").cloned().unwrap_or(Value::Null),
        "savedAt": save.get("savedAt").cloned().unwrap_or(Value::Null),
        "previewKey": preview,
    })
}
