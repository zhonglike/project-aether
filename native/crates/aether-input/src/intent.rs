//! 意图层：快照 → 意图 → A2 命令信封（经 [`CommandSink`] 提交）。
//!
//! 权威纪律（HF-11 方向）：输入层只有只读 [`WorldView`] 与
//! 命令信封产出，**无权威直写 API**（API 审查测试拦截库代码
//! 中的权威引用）。意图的权威效果一律经 aether-authority 的
//! `Executor::submit` 命令路径（信封形状与 A2 一致）；提交方
//! （player 组合层/测试）实现 [`CommandSink`] 桥接执行器。
//!
//! 默认绑定（A4 命令路径证明绑定）：移动意图按固定步运动学
//! 产出 `component.set` Transform（生产运动由物理层消费意图、
//! 权威结果仍经命令提交，绑定面不变）；交互→计数器命令；
//! 暂停/相机→场景设置命令；编辑器删除→`entity.delete`；
//! 撤销/重做/保存不是 M0 命令，具名拒绝 `INTENT_NOT_COMMAND`
//! （宿主操作面，不静默吞掉）。

use aether_core_types::{Map, Number, Value};

use crate::action::{Action, EditorAction};
use crate::event::{FocusTarget, MouseButton};
use crate::pipeline::InputSnapshot;

/// 意图无法绑定为命令（具名拒绝，不崩溃）。
pub const ERR_INTENT_NOT_COMMAND: &str = "INTENT_NOT_COMMAND";
/// 意图缺少绑定上下文（无选中实体/玩家实体不存在）。
pub const ERR_INTENT_NO_TARGET: &str = "INTENT_NO_TARGET";

/// 输入意图（确定性：同快照序列→同意图序列）。
#[derive(Clone, Debug, PartialEq)]
pub enum Intent {
    PlayerMove {
        step: u64,
        /// 横移 -1..1（右为正）。
        move_x: f64,
        /// 纵移 -1..1（前为正）。
        move_z: f64,
        sprint: bool,
        jump: bool,
        look_yaw: f64,
        look_pitch: f64,
    },
    PlayerInteract {
        step: u64,
    },
    PlayerPause {
        step: u64,
    },
    PlayerCameraToggle {
        step: u64,
    },
    EditorDeleteSelected {
        step: u64,
    },
    EditorUndo {
        step: u64,
    },
    EditorRedo {
        step: u64,
    },
    EditorSave {
        step: u64,
    },
}

impl Intent {
    pub fn step(&self) -> u64 {
        match self {
            Intent::PlayerMove { step, .. } => *step,
            Intent::PlayerInteract { step } => *step,
            Intent::PlayerPause { step } => *step,
            Intent::PlayerCameraToggle { step } => *step,
            Intent::EditorDeleteSelected { step } => *step,
            Intent::EditorUndo { step } => *step,
            Intent::EditorRedo { step } => *step,
            Intent::EditorSave { step } => *step,
        }
    }

    pub fn kind(&self) -> &'static str {
        match self {
            Intent::PlayerMove { .. } => "playerMove",
            Intent::PlayerInteract { .. } => "playerInteract",
            Intent::PlayerPause { .. } => "playerPause",
            Intent::PlayerCameraToggle { .. } => "playerCameraToggle",
            Intent::EditorDeleteSelected { .. } => "editorDeleteSelected",
            Intent::EditorUndo { .. } => "editorUndo",
            Intent::EditorRedo { .. } => "editorRedo",
            Intent::EditorSave { .. } => "editorSave",
        }
    }

    /// 规范 Value（意图序列哈希输入）。
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("kind".into(), Value::String(self.kind().to_string()));
        m.insert("step".into(), Value::Number(Number::from(self.step())));
        if let Intent::PlayerMove {
            move_x,
            move_z,
            sprint,
            jump,
            look_yaw,
            look_pitch,
            ..
        } = self
        {
            m.insert("moveX".into(), num(*move_x));
            m.insert("moveZ".into(), num(*move_z));
            m.insert("sprint".into(), Value::Bool(*sprint));
            m.insert("jump".into(), Value::Bool(*jump));
            m.insert("lookYaw".into(), num(*look_yaw));
            m.insert("lookPitch".into(), num(*look_pitch));
        }
        Value::Object(m)
    }
}

fn num(x: f64) -> Value {
    Value::Number(Number::from_f64(if x.is_finite() { x } else { 0.0 }).expect("finite"))
}

/// 从一步快照派生意图（确定性纯函数）。
pub fn derive_intents(snapshot: &InputSnapshot) -> Vec<Intent> {
    let mut out = Vec::new();
    let step = snapshot.step;
    match snapshot.focus {
        FocusTarget::Player => {
            let move_z = (snapshot.is_held(Action::MoveForward) as i32
                - snapshot.is_held(Action::MoveBack) as i32) as f64;
            let move_x = (snapshot.is_held(Action::MoveRight) as i32
                - snapshot.is_held(Action::MoveLeft) as i32) as f64;
            let jump = snapshot.was_pressed(Action::Jump);
            let sprint = snapshot.is_held(Action::Sprint);
            if move_x != 0.0
                || move_z != 0.0
                || jump
                || snapshot.look_yaw != 0.0
                || snapshot.look_pitch != 0.0
            {
                out.push(Intent::PlayerMove {
                    step,
                    move_x,
                    move_z,
                    sprint,
                    jump,
                    look_yaw: snapshot.look_yaw,
                    look_pitch: snapshot.look_pitch,
                });
            }
            if snapshot.was_pressed(Action::Interact)
                || snapshot.mouse_pressed.contains(&MouseButton::Left)
            {
                out.push(Intent::PlayerInteract { step });
            }
            if snapshot.was_pressed(Action::Pause) {
                out.push(Intent::PlayerPause { step });
            }
            if snapshot.was_pressed(Action::CameraToggle) {
                out.push(Intent::PlayerCameraToggle { step });
            }
        }
        FocusTarget::Editor => {
            for action in &snapshot.editor_pressed {
                out.push(match action {
                    EditorAction::DeleteSelected => Intent::EditorDeleteSelected { step },
                    EditorAction::Undo => Intent::EditorUndo { step },
                    EditorAction::Redo => Intent::EditorRedo { step },
                    EditorAction::Save => Intent::EditorSave { step },
                });
            }
        }
        FocusTarget::None => {}
    }
    out
}

/// 意图序列哈希（canonical state_hash；重放逐字一致断言面）。
pub fn intent_sequence_hash(intents: &[Intent]) -> String {
    let arr: Vec<Value> = intents.iter().map(|i| i.to_value()).collect();
    let mut root = Map::new();
    root.insert("intents".into(), Value::Array(arr));
    aether_core_types::state_hash(&Value::Object(root))
}

/// 实体变换只读视图（绑定运动学用）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TransformView {
    pub position: [f64; 3],
    pub rotation_deg: [f64; 3],
    pub scale: [f64; 3],
}

/// 只读世界视图：绑定层读权威投影的唯一面（无写方法）。
pub trait WorldView {
    fn revision(&self) -> u64;
    fn entity_transform(&self, entity_id: &str) -> Option<TransformView>;
    fn setting(&self, key: &str) -> Option<Value>;
    fn selected_entity(&self) -> Option<String>;
}

/// 命令提交面：实现方桥接 aether-authority `Executor::submit`。
/// 输入层只产出信封，执行与权威判定在执行器。
pub trait CommandSink {
    fn submit(&mut self, envelope: &Value) -> Value;
}

/// 绑定配置（确定性：commandId 由 actor+step+序号派生，无随机）。
#[derive(Clone, Debug)]
pub struct BindingConfig {
    pub actor: String,
    pub player_entity: String,
    /// 步行速度（m/s）。
    pub walk_speed: f64,
    /// 疾跑倍率。
    pub sprint_multiplier: f64,
    /// 固定步长（s）。
    pub dt: f64,
    /// 跳跃垂直位移（m，A4 证明绑定的运动学简化，登记）。
    pub jump_height: f64,
}

impl Default for BindingConfig {
    fn default() -> Self {
        BindingConfig {
            actor: "player".to_string(),
            player_entity: "player".to_string(),
            walk_speed: 4.0,
            sprint_multiplier: 2.0,
            dt: 1.0 / 60.0,
            jump_height: 0.6,
        }
    }
}

/// 绑定拒绝（具名）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BindError {
    pub code: &'static str,
    pub message: String,
}

fn envelope(
    cfg: &BindingConfig,
    step: u64,
    seq: usize,
    base: u64,
    cmd: &str,
    params: Value,
) -> Value {
    let mut m = Map::new();
    m.insert(
        "commandId".into(),
        Value::String(format!("input-{}-{}-{}", cfg.actor, step, seq)),
    );
    m.insert("actor".into(), Value::String(cfg.actor.clone()));
    m.insert("baseRevision".into(), Value::Number(Number::from(base)));
    m.insert("type".into(), Value::String(cmd.to_string()));
    m.insert("params".into(), params);
    Value::Object(m)
}

fn vec3_value(v: [f64; 3]) -> Value {
    let mut m = Map::new();
    m.insert("x".into(), num(v[0]));
    m.insert("y".into(), num(v[1]));
    m.insert("z".into(), num(v[2]));
    Value::Object(m)
}

/// 把一条意图绑定为 A2 命令信封。`seq` 为该步内意图序号
/// （commandId 确定性派生）。
pub fn bind_intent(
    intent: &Intent,
    view: &dyn WorldView,
    cfg: &BindingConfig,
    seq: usize,
) -> Result<Value, BindError> {
    let step = intent.step();
    let base = view.revision();
    match intent {
        Intent::PlayerMove {
            move_x,
            move_z,
            sprint,
            jump,
            look_yaw,
            ..
        } => {
            let t = view
                .entity_transform(&cfg.player_entity)
                .ok_or_else(|| BindError {
                    code: ERR_INTENT_NO_TARGET,
                    message: format!("player entity {} not found", cfg.player_entity),
                })?;
            let yaw_deg = t.rotation_deg[1] + look_yaw.to_degrees();
            let yaw = yaw_deg.to_radians();
            // 前向 = -Z 旋转 yaw（右手系，yaw=0 面向 -Z）
            let forward = [-yaw.sin(), 0.0, -yaw.cos()];
            let right = [yaw.cos(), 0.0, -yaw.sin()];
            let speed = cfg.walk_speed * if *sprint { cfg.sprint_multiplier } else { 1.0 };
            let mut pos = t.position;
            for i in 0..3 {
                pos[i] += (forward[i] * move_z + right[i] * move_x) * speed * cfg.dt;
            }
            if *jump {
                pos[1] += cfg.jump_height;
            }
            let mut fields = Map::new();
            fields.insert("position".into(), vec3_value(pos));
            fields.insert(
                "rotation".into(),
                vec3_value([t.rotation_deg[0], yaw_deg, t.rotation_deg[2]]),
            );
            let mut params = Map::new();
            params.insert("entityId".into(), Value::String(cfg.player_entity.clone()));
            params.insert(
                "componentType".into(),
                Value::String("Transform".to_string()),
            );
            params.insert("fields".into(), Value::Object(fields));
            Ok(envelope(
                cfg,
                step,
                seq,
                base,
                "component.set",
                Value::Object(params),
            ))
        }
        Intent::PlayerInteract { .. } => {
            let mut params = Map::new();
            params.insert(
                "key".into(),
                Value::String("input.interactions".to_string()),
            );
            Ok(envelope(
                cfg,
                step,
                seq,
                base,
                "scene.incrementCounter",
                Value::Object(params),
            ))
        }
        Intent::PlayerPause { .. } => {
            let paused = view
                .setting("runtime.paused")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let mut params = Map::new();
            params.insert("key".into(), Value::String("runtime.paused".to_string()));
            params.insert("value".into(), Value::Bool(!paused));
            Ok(envelope(
                cfg,
                step,
                seq,
                base,
                "scene.setSetting",
                Value::Object(params),
            ))
        }
        Intent::PlayerCameraToggle { .. } => {
            let mode = view
                .setting("runtime.cameraMode")
                .and_then(|v| v.as_str().map(|s| s.to_string()))
                .unwrap_or_else(|| "third".to_string());
            let next = if mode == "third" { "first" } else { "third" };
            let mut params = Map::new();
            params.insert(
                "key".into(),
                Value::String("runtime.cameraMode".to_string()),
            );
            params.insert("value".into(), Value::String(next.to_string()));
            Ok(envelope(
                cfg,
                step,
                seq,
                base,
                "scene.setSetting",
                Value::Object(params),
            ))
        }
        Intent::EditorDeleteSelected { .. } => {
            let selected = view.selected_entity().ok_or_else(|| BindError {
                code: ERR_INTENT_NO_TARGET,
                message: "no entity selected".to_string(),
            })?;
            let mut params = Map::new();
            params.insert("entityId".into(), Value::String(selected));
            Ok(envelope(
                cfg,
                step,
                seq,
                base,
                "entity.delete",
                Value::Object(params),
            ))
        }
        Intent::EditorUndo { .. } | Intent::EditorRedo { .. } | Intent::EditorSave { .. } => {
            Err(BindError {
                code: ERR_INTENT_NOT_COMMAND,
                message: format!("{} is a host operation, not an M0 command", intent.kind()),
            })
        }
    }
}

/// 提交报告：每条意图的绑定/执行结果（拒绝具名保留）。
#[derive(Clone, Debug, Default)]
pub struct SubmitReport {
    /// (意图, 执行器结果 Value)
    pub submitted: Vec<(Intent, Value)>,
    /// (意图, 绑定拒绝)
    pub rejected: Vec<(Intent, BindError)>,
}

/// 绑定并提交一串意图（视图在每条提交前重读 revision：
/// 实现方以内部可变或重建视图保证 baseRevision 新鲜——
/// 此处视图为 &dyn，调用方以 RefCell 等方式提供活视图）。
pub fn submit_intents(
    intents: &[Intent],
    view: &dyn WorldView,
    sink: &mut dyn CommandSink,
    cfg: &BindingConfig,
) -> SubmitReport {
    let mut report = SubmitReport::default();
    for (seq, intent) in intents.iter().enumerate() {
        match bind_intent(intent, view, cfg, seq) {
            Ok(env) => {
                let result = sink.submit(&env);
                report.submitted.push((intent.clone(), result));
            }
            Err(e) => report.rejected.push((intent.clone(), e)),
        }
    }
    report
}
