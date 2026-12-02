//! Per-session token causes for Settings > Stats > Token doctor.
//!
//! The ledger in `usage_stats.rs` says how much was spent; this says what made a
//! session expensive: how full the context was before the first reply, how far
//! it grew, how many replies carried it, and how big the tool output was. Only
//! counts, model names and folder names leave this module, never message text.
//! Claude Code and Codex only: their transcripts record all of it.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;

use crate::commands::agent_accounts;

const DAYS: u64 = 7;
const MAX_FILE_BYTES: u64 = 60 * 1024 * 1024;
const MAX_FILES: usize = 400;
const MAX_SESSIONS: usize = 15;
/// A tool result this long (characters) is worth pointing out.
const BIG_OUTPUT_CHARS: usize = 20_000;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DoctorSession {
    pub id: String,
    pub agent: String,
    pub project: String,
    pub model: String,
    pub effort: String,
    pub last_active_ms: u64,
    pub replies: u64,
    /// Everything sent and received, cached input included.
    pub total_tokens: u64,
    pub cached_tokens: u64,
    pub output_tokens: u64,
    pub start_context: u64,
    pub peak_context: u64,
    pub big_outputs: u64,
    pub tool_output_chars: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DoctorAgent {
    pub agent: String,
    pub sessions: u64,
    pub total_tokens: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DoctorReport {
    pub days: u64,
    pub agents: Vec<DoctorAgent>,
    /// The most expensive sessions, largest first.
    pub sessions: Vec<DoctorSession>,
}

fn num(value: &Value, key: &str) -> u64 {
    value.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn text(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn folder_name(path: &str) -> String {
    path.rsplit(['/', '\\']).find(|part| !part.is_empty()).unwrap_or_default().to_string()
}

fn records(path: &Path) -> impl Iterator<Item = Value> {
    fs::File::open(path)
        .ok()
        .into_iter()
        .flat_map(|file| BufReader::new(file).split(b'\n').map_while(Result::ok))
        .filter_map(|line| serde_json::from_slice(&line).ok())
}

fn add_output(session: &mut DoctorSession, chars: usize) {
    session.tool_output_chars += chars as u64;
    if chars > BIG_OUTPUT_CHARS {
        session.big_outputs += 1;
    }
}

/// Characters of text in a tool result, which is a string or a list of blocks.
fn result_chars(content: &Value) -> usize {
    match content {
        Value::String(s) => s.len(),
        Value::Array(blocks) => blocks.iter().filter_map(|b| b.get("text").and_then(Value::as_str)).map(str::len).sum(),
        _ => 0,
    }
}

/// Fold one Claude transcript into `sessions`. Subagent files carry their
/// parent's `sessionId`, so their cost lands on the session that spawned them.
/// `seen` drops turns copied into forked or resumed files.
fn read_claude(path: &Path, modified: u64, sessions: &mut HashMap<String, DoctorSession>, seen: &mut HashSet<String>) {
    for record in records(path) {
        let Some(message) = record.get("message") else { continue };
        let id = text(&record, "sessionId");
        if id.is_empty() {
            continue;
        }
        let kind = text(&record, "type");
        let session = sessions.entry(id.clone()).or_insert_with(|| DoctorSession {
            id,
            agent: "claude".into(),
            ..Default::default()
        });
        session.last_active_ms = session.last_active_ms.max(modified);
        if session.project.is_empty() {
            session.project = folder_name(&text(&record, "cwd"));
        }
        if kind == "assistant" {
            let Some(usage) = message.get("usage") else { continue };
            let key = format!("{}:{}", text(message, "id"), text(&record, "requestId"));
            if key != ":" && !seen.insert(key) {
                continue;
            }
            let cached = num(usage, "cache_read_input_tokens");
            let context = num(usage, "input_tokens") + num(usage, "cache_creation_input_tokens") + cached;
            let output = num(usage, "output_tokens");
            if context + output == 0 {
                continue;
            }
            session.replies += 1;
            session.cached_tokens += cached;
            session.output_tokens += output;
            session.total_tokens += context + output;
            if record.get("isSidechain").and_then(Value::as_bool) != Some(true) {
                if session.start_context == 0 {
                    session.start_context = context;
                }
                session.peak_context = session.peak_context.max(context);
                session.model = text(message, "model");
            }
        } else if kind == "user" {
            for block in message.get("content").and_then(Value::as_array).into_iter().flatten() {
                if block.get("type").and_then(Value::as_str) == Some("tool_result") {
                    add_output(session, block.get("content").map(result_chars).unwrap_or(0));
                }
            }
        }
    }
}

fn read_codex(path: &Path, modified: u64) -> Option<DoctorSession> {
    let mut session = DoctorSession { agent: "codex".into(), last_active_ms: modified, ..Default::default() };
    let mut last_total = 0;
    for record in records(path) {
        let Some(payload) = record.get("payload") else { continue };
        match (text(&record, "type").as_str(), text(payload, "type").as_str()) {
            ("session_meta", _) => {
                session.id = text(payload, "id");
                session.project = folder_name(&text(payload, "cwd"));
            }
            ("turn_context", _) => {
                session.model = text(payload, "model");
                session.effort = text(payload, "effort");
            }
            (_, "token_count") => {
                let Some(info) = payload.get("info").filter(|v| !v.is_null()) else { continue };
                let (Some(total), Some(last)) = (info.get("total_token_usage"), info.get("last_token_usage")) else { continue };
                let sum = num(total, "input_tokens") + num(total, "output_tokens");
                // The same count is repeated when only the rate limits changed.
                if sum == last_total {
                    continue;
                }
                last_total = sum;
                session.replies += 1;
                session.total_tokens = sum;
                session.cached_tokens = num(total, "cached_input_tokens");
                session.output_tokens = num(total, "output_tokens");
                let context = num(last, "input_tokens");
                if session.start_context == 0 {
                    session.start_context = context;
                }
                session.peak_context = session.peak_context.max(context);
            }
            (_, "function_call_output" | "custom_tool_call_output") => {
                let chars = match payload.get("output") {
                    Some(Value::String(s)) => s.len(),
                    Some(other) => result_chars(other),
                    None => 0,
                };
                add_output(&mut session, chars);
            }
            _ => {}
        }
    }
    if session.id.is_empty() {
        session.id = path.file_stem()?.to_string_lossy().into_owned();
    }
    (session.total_tokens > 0).then_some(session)
}

/// `.jsonl` files under `roots` changed since `cutoff`, newest first.
fn recent_files(roots: &[PathBuf], cutoff: SystemTime) -> Vec<(PathBuf, u64)> {
    fn walk(dir: &Path, cutoff: SystemTime, depth: usize, out: &mut HashMap<PathBuf, u64>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() && depth < 6 {
                walk(&path, cutoff, depth + 1, out);
            } else if path.extension().is_some_and(|e| e == "jsonl") {
                let Ok(meta) = entry.metadata() else { continue };
                let Ok(modified) = meta.modified() else { continue };
                if modified >= cutoff && meta.len() <= MAX_FILE_BYTES {
                    let ms = modified.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
                    out.insert(path, ms);
                }
            }
        }
    }
    let mut found = HashMap::new();
    for root in roots {
        walk(root, cutoff, 0, &mut found);
    }
    let mut files: Vec<_> = found.into_iter().collect();
    files.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    files.truncate(MAX_FILES);
    files
}

/// The CLI's own folder plus every account Spacron manages for it.
fn transcript_roots(provider: &str, own: &str, subdir: &str) -> Vec<PathBuf> {
    let mut homes: Vec<PathBuf> = dirs::home_dir().map(|home| home.join(own)).into_iter().collect();
    if let Some(spec) = agent_accounts::provider_spec(provider) {
        homes.extend(agent_accounts::account_ids(provider).iter().filter_map(|id| agent_accounts::config_dir_for(spec, id)));
    }
    homes.into_iter().map(|home| home.join(subdir)).collect()
}

fn build_report(claude_roots: &[PathBuf], codex_roots: &[PathBuf]) -> DoctorReport {
    let cutoff = SystemTime::now() - Duration::from_secs(DAYS * 86_400);
    let mut claude = HashMap::new();
    let mut seen = HashSet::new();
    for (path, modified) in recent_files(claude_roots, cutoff) {
        read_claude(&path, modified, &mut claude, &mut seen);
    }
    let mut sessions: Vec<DoctorSession> = claude.into_values().filter(|s| s.total_tokens > 0).collect();
    sessions.extend(recent_files(codex_roots, cutoff).iter().filter_map(|(path, modified)| read_codex(path, *modified)));

    let agents = ["claude", "codex"]
        .iter()
        .filter_map(|agent| {
            let own: Vec<_> = sessions.iter().filter(|s| s.agent == *agent).collect();
            (!own.is_empty()).then(|| DoctorAgent {
                agent: agent.to_string(),
                sessions: own.len() as u64,
                total_tokens: own.iter().map(|s| s.total_tokens).sum(),
            })
        })
        .collect();
    sessions.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens).then_with(|| a.id.cmp(&b.id)));
    sessions.truncate(MAX_SESSIONS);
    DoctorReport { days: DAYS, agents, sessions }
}

#[spacron_rpc_macro::spacron_command]
pub async fn token_doctor_report() -> Result<DoctorReport, String> {
    tokio::task::spawn_blocking(|| {
        build_report(
            &transcript_roots("claude", ".claude", "projects"),
            &transcript_roots("codex", ".codex", "sessions"),
        )
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_each_turn_once_and_flags_big_output() {
        let root = std::env::temp_dir().join(format!("spacron-doctor-{}", std::process::id()));
        let claude = root.join("claude");
        let codex = root.join("codex");
        fs::create_dir_all(&claude).unwrap();
        fs::create_dir_all(&codex).unwrap();
        let reply = r#"{"type":"assistant","sessionId":"s1","cwd":"C:\\w\\app","requestId":"r","message":{"id":"m","model":"x","usage":{"input_tokens":10,"cache_read_input_tokens":90,"output_tokens":5}}}"#;
        let result = format!(
            r#"{{"type":"user","sessionId":"s1","message":{{"content":[{{"type":"tool_result","content":"{}"}}]}}}}"#,
            "a".repeat(BIG_OUTPUT_CHARS + 1)
        );
        // A fork copies the earlier turn into a second file.
        fs::write(claude.join("a.jsonl"), format!("{reply}\n{result}\n")).unwrap();
        fs::write(claude.join("b.jsonl"), format!("{reply}\n")).unwrap();
        let count = r#"{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":200,"cached_input_tokens":50,"output_tokens":20},"last_token_usage":{"input_tokens":200}}}}"#;
        fs::write(codex.join("c.jsonl"), format!("{count}\n{count}\nnot json\n")).unwrap();

        let report = build_report(&[claude], &[codex]);
        fs::remove_dir_all(&root).ok();

        assert_eq!(report.sessions.len(), 2);
        let c = &report.sessions[0];
        assert_eq!((c.agent.as_str(), c.total_tokens, c.replies), ("codex", 220, 1));
        let s = &report.sessions[1];
        assert_eq!((s.total_tokens, s.replies, s.big_outputs, s.start_context), (105, 1, 1, 100));
        assert_eq!(s.project, "app");
    }
}
