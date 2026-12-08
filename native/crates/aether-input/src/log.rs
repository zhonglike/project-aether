//! 输入日志：录制事件流 → 序列化 → 重放（意图序列与权威结果
//! 哈希逐字一致的载体，G15A_DESIGN §A4「步索引 + 输入边沿」）。
//!
//! 格式 `aether-input-log/1`：
//! `{"format":"aether-input-log/1","totalSteps":N,
//!   "events":[{"step":0,"kind":"keyDown","code":"KeyW","repeat":false},...]}`

use aether_core_types::{Map, Number, Value};

use crate::event::{FocusTarget, Modifiers, MouseButton, RawEvent};
use crate::intent::{derive_intents, Intent};
use crate::pipeline::{InputPipeline, InputSnapshot};

/// 日志格式损坏/不支持。
pub const ERR_LOG_INVALID: &str = "INPUT_LOG_INVALID";

pub const LOG_FORMAT: &str = "aether-input-log/1";

/// 一条带步索引的事件。
#[derive(Clone, Debug, PartialEq)]
pub struct LoggedEvent {
    pub step: u64,
    pub event: RawEvent,
}

/// 输入日志。
#[derive(Clone, Debug, PartialEq)]
pub struct InputLog {
    pub total_steps: u64,
    pub events: Vec<LoggedEvent>,
}

fn num(x: f64) -> Value {
    Value::Number(Number::from_f64(if x.is_finite() { x } else { 0.0 }).expect("finite"))
}

fn event_to_value(step: u64, event: &RawEvent) -> Value {
    let mut m = Map::new();
    m.insert("step".into(), Value::Number(Number::from(step)));
    m.insert("kind".into(), Value::String(event.kind().to_string()));
    match event {
        RawEvent::KeyDown { code, repeat } => {
            m.insert("code".into(), Value::String(code.clone()));
            m.insert("repeat".into(), Value::Bool(*repeat));
        }
        RawEvent::KeyUp { code } => {
            m.insert("code".into(), Value::String(code.clone()));
        }
        RawEvent::MouseButton { button, pressed } => {
            m.insert("button".into(), Value::String(button.name()));
            m.insert("pressed".into(), Value::Bool(*pressed));
        }
        RawEvent::MouseMove { dx, dy } => {
            m.insert("dx".into(), num(*dx));
            m.insert("dy".into(), num(*dy));
        }
        RawEvent::MouseWheel { dy } => {
            m.insert("dy".into(), num(*dy));
        }
        RawEvent::ModifiersChanged(mods) => {
            m.insert("ctrl".into(), Value::Bool(mods.ctrl));
            m.insert("shift".into(), Value::Bool(mods.shift));
            m.insert("alt".into(), Value::Bool(mods.alt));
            m.insert("meta".into(), Value::Bool(mods.meta));
        }
        RawEvent::PointerLockChanged(locked) => {
            m.insert("locked".into(), Value::Bool(*locked));
        }
        RawEvent::SetFocusTarget(target) => {
            m.insert("target".into(), Value::String(target.name().to_string()));
        }
        RawEvent::FocusGained | RawEvent::FocusLost => {}
    }
    Value::Object(m)
}

fn event_from_value(v: &Value) -> Result<LoggedEvent, &'static str> {
    let obj = v.as_object().ok_or(ERR_LOG_INVALID)?;
    let step = obj
        .get("step")
        .and_then(|s| s.as_f64())
        .filter(|s| *s >= 0.0)
        .ok_or(ERR_LOG_INVALID)? as u64;
    let kind = obj
        .get("kind")
        .and_then(|k| k.as_str())
        .ok_or(ERR_LOG_INVALID)?;
    let code = || -> Result<String, &'static str> {
        obj.get("code")
            .and_then(|c| c.as_str())
            .map(|s| s.to_string())
            .ok_or(ERR_LOG_INVALID)
    };
    let event = match kind {
        "keyDown" => RawEvent::KeyDown {
            code: code()?,
            repeat: obj.get("repeat").and_then(|r| r.as_bool()).unwrap_or(false),
        },
        "keyUp" => RawEvent::KeyUp { code: code()? },
        "mouseButton" => RawEvent::MouseButton {
            button: obj
                .get("button")
                .and_then(|b| b.as_str())
                .and_then(MouseButton::from_name)
                .ok_or(ERR_LOG_INVALID)?,
            pressed: obj
                .get("pressed")
                .and_then(|p| p.as_bool())
                .ok_or(ERR_LOG_INVALID)?,
        },
        "mouseMove" => RawEvent::MouseMove {
            dx: obj
                .get("dx")
                .and_then(|x| x.as_f64())
                .ok_or(ERR_LOG_INVALID)?,
            dy: obj
                .get("dy")
                .and_then(|x| x.as_f64())
                .ok_or(ERR_LOG_INVALID)?,
        },
        "mouseWheel" => RawEvent::MouseWheel {
            dy: obj
                .get("dy")
                .and_then(|x| x.as_f64())
                .ok_or(ERR_LOG_INVALID)?,
        },
        "modifiers" => RawEvent::ModifiersChanged(Modifiers {
            ctrl: obj.get("ctrl").and_then(|x| x.as_bool()).unwrap_or(false),
            shift: obj.get("shift").and_then(|x| x.as_bool()).unwrap_or(false),
            alt: obj.get("alt").and_then(|x| x.as_bool()).unwrap_or(false),
            meta: obj.get("meta").and_then(|x| x.as_bool()).unwrap_or(false),
        }),
        "pointerLock" => RawEvent::PointerLockChanged(
            obj.get("locked")
                .and_then(|x| x.as_bool())
                .ok_or(ERR_LOG_INVALID)?,
        ),
        "focusGained" => RawEvent::FocusGained,
        "focusLost" => RawEvent::FocusLost,
        "setFocusTarget" => RawEvent::SetFocusTarget(
            obj.get("target")
                .and_then(|t| t.as_str())
                .and_then(FocusTarget::from_name)
                .ok_or(ERR_LOG_INVALID)?,
        ),
        _ => return Err(ERR_LOG_INVALID),
    };
    Ok(LoggedEvent { step, event })
}

impl InputLog {
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("format".into(), Value::String(LOG_FORMAT.to_string()));
        m.insert(
            "totalSteps".into(),
            Value::Number(Number::from(self.total_steps)),
        );
        m.insert(
            "events".into(),
            Value::Array(
                self.events
                    .iter()
                    .map(|e| event_to_value(e.step, &e.event))
                    .collect(),
            ),
        );
        Value::Object(m)
    }

    pub fn from_value(v: &Value) -> Result<InputLog, &'static str> {
        let obj = v.as_object().ok_or(ERR_LOG_INVALID)?;
        if obj.get("format").and_then(|f| f.as_str()) != Some(LOG_FORMAT) {
            return Err(ERR_LOG_INVALID);
        }
        let total_steps = obj
            .get("totalSteps")
            .and_then(|t| t.as_f64())
            .filter(|t| *t >= 0.0)
            .ok_or(ERR_LOG_INVALID)? as u64;
        let events_arr = obj
            .get("events")
            .and_then(|e| e.as_array())
            .ok_or(ERR_LOG_INVALID)?;
        let mut events = Vec::with_capacity(events_arr.len());
        let mut last_step = 0u64;
        for e in events_arr {
            let le = event_from_value(e)?;
            if le.step < last_step
                || le.step >= total_steps.max(1) && total_steps > 0 && le.step >= total_steps
            {
                // 步索引必须单调且落在总步数内（totalSteps=0 时仅允许空）
                if le.step < last_step {
                    return Err(ERR_LOG_INVALID);
                }
                if total_steps > 0 && le.step >= total_steps {
                    return Err(ERR_LOG_INVALID);
                }
            }
            last_step = le.step;
            events.push(le);
        }
        Ok(InputLog {
            total_steps,
            events,
        })
    }

    /// 日志内容哈希（录制/重放同一性断言面）。
    pub fn hash(&self) -> String {
        aether_core_types::state_hash(&self.to_value())
    }
}

/// 录制器：包裹管线，feed 的同时按当前步记录。
pub struct Recorder {
    pipeline: InputPipeline,
    events: Vec<LoggedEvent>,
    current_step: u64,
}

impl Recorder {
    pub fn new(pipeline: InputPipeline) -> Recorder {
        Recorder {
            pipeline,
            events: Vec::new(),
            current_step: 0,
        }
    }

    pub fn feed(&mut self, event: RawEvent) {
        self.events.push(LoggedEvent {
            step: self.current_step,
            event: event.clone(),
        });
        self.pipeline.feed(&event);
    }

    pub fn poll(&mut self) -> InputSnapshot {
        let snap = self.pipeline.poll(self.current_step);
        self.current_step += 1;
        snap
    }

    pub fn finish(self) -> InputLog {
        InputLog {
            total_steps: self.current_step,
            events: self.events,
        }
    }
}

/// 重放结果：快照序列 + 意图序列。
#[derive(Clone, Debug)]
pub struct ReplayOutcome {
    pub snapshots: Vec<InputSnapshot>,
    pub intents: Vec<Intent>,
}

/// 重放日志：按步喂事件、poll、派生意图（确定性）。
pub fn replay(log: &InputLog, mut pipeline: InputPipeline) -> ReplayOutcome {
    let mut snapshots = Vec::with_capacity(log.total_steps as usize);
    let mut intents = Vec::new();
    let mut idx = 0usize;
    for step in 0..log.total_steps {
        while idx < log.events.len() && log.events[idx].step == step {
            pipeline.feed(&log.events[idx].event);
            idx += 1;
        }
        let snap = pipeline.poll(step);
        intents.extend(derive_intents(&snap));
        snapshots.push(snap);
    }
    ReplayOutcome { snapshots, intents }
}
