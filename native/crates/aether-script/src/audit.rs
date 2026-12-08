//! 脚本审计日志：每一次命令提交决策、配额终止、实例化拒绝与
//! guest 日志都入账（actor/码/详情/哈希前后/revision），可序列化
//! 为 JSON 供证据与复核。审计只追加，不回写权威状态。

use aether_core_types::{Map, Value};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditRecord {
    pub seq: u64,
    pub code: &'static str,
    pub actor: String,
    pub detail: String,
    pub hash_before: String,
    pub hash_after: String,
    pub revision: u64,
}

#[derive(Debug, Default, Clone)]
pub struct AuditLog {
    records: Vec<AuditRecord>,
    next_seq: u64,
}

impl AuditLog {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record(
        &mut self,
        code: &'static str,
        actor: &str,
        detail: impl Into<String>,
        hash_before: &str,
        hash_after: &str,
        revision: u64,
    ) {
        self.next_seq += 1;
        self.records.push(AuditRecord {
            seq: self.next_seq,
            code,
            actor: actor.to_string(),
            detail: detail.into(),
            hash_before: hash_before.to_string(),
            hash_after: hash_after.to_string(),
            revision,
        });
    }

    pub fn records(&self) -> &[AuditRecord] {
        &self.records
    }

    pub fn count_code(&self, code: &str) -> usize {
        self.records.iter().filter(|r| r.code == code).count()
    }

    pub fn to_json(&self) -> Value {
        let items: Vec<Value> = self
            .records
            .iter()
            .map(|r| {
                let mut m = Map::new();
                m.insert("seq".to_string(), Value::Number(r.seq.into()));
                m.insert("code".to_string(), Value::String(r.code.to_string()));
                m.insert("actor".to_string(), Value::String(r.actor.clone()));
                m.insert("detail".to_string(), Value::String(r.detail.clone()));
                m.insert(
                    "hashBefore".to_string(),
                    Value::String(r.hash_before.clone()),
                );
                m.insert("hashAfter".to_string(), Value::String(r.hash_after.clone()));
                m.insert("revision".to_string(), Value::Number(r.revision.into()));
                Value::Object(m)
            })
            .collect();
        Value::Array(items)
    }
}
