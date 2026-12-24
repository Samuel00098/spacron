//! Chat-view agents on the box.
//!
//! The desktop's chat view talks to an agent CLI over JSON-RPC on its stdio
//! (`crate::acp`). On a remote workspace that process has to run here, next to
//! the code, so the same `acp_*` calls arrive over the WebSocket and the
//! agent's events go back as `{ t: "event", name, payload }` frames.
//!
//! Events go to every desktop currently connected, not to the socket that
//! started the agent: a dropped link that reconnects keeps receiving the turn
//! that was in flight, which is the point of running it on the box.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use axum::extract::ws::Message;
use serde_json::{json, Value};
use tokio::sync::mpsc::UnboundedSender;

use crate::acp::{AcpManager, AcpStartArgs};

pub(super) fn manager() -> &'static Arc<AcpManager> {
    static MANAGER: OnceLock<Arc<AcpManager>> = OnceLock::new();
    MANAGER.get_or_init(|| Arc::new(AcpManager::new()))
}

fn clients() -> &'static Mutex<Vec<UnboundedSender<Message>>> {
    static CLIENTS: OnceLock<Mutex<Vec<UnboundedSender<Message>>>> = OnceLock::new();
    CLIENTS.get_or_init(|| Mutex::new(Vec::new()))
}

/// Register a connected desktop to receive agent events.
pub(super) fn attach_client(out: UnboundedSender<Message>) {
    if let Ok(mut list) = clients().lock() {
        list.retain(|c| !c.is_closed());
        list.push(out);
    }
}

/// Whether any desktop is connected (one that fell asleep still counts for a while).
pub(super) fn has_clients() -> bool {
    clients().lock().is_ok_and(|list| list.iter().any(|c| !c.is_closed()))
}

/// Tell connected desktops something that need not be replayed later.
pub(super) fn tell_clients(name: &str) {
    let frame = json!({ "t": "event", "name": name, "payload": {} }).to_string();
    if let Ok(mut list) = clients().lock() {
        list.retain(|c| c.send(Message::Text(frame.clone().into())).is_ok());
    }
}

/// Record the event in the workspace journal, then send it to whoever is
/// connected. The journal write comes first so an event is never delivered
/// without being replayable; a desktop (or phone) that was offline fetches what
/// it missed with `acp_events_since`.
pub(super) fn broadcast(workspace: &Path, name: &str, payload: Value) -> Option<u64> {
    let seq = journal_append(workspace, name, &payload);
    let frame = match seq {
        Some(seq) => json!({ "t": "event", "name": name, "payload": payload, "seq": seq }),
        None => json!({ "t": "event", "name": name, "payload": payload }),
    }
    .to_string();
    if let Ok(mut list) = clients().lock() {
        list.retain(|c| c.send(Message::Text(frame.clone().into())).is_ok());
    }
    if let Some(seq) = seq {
        if let Some(tail) = tail_entry(seq, name, &payload) {
            super::phone_gateway::push_tail(tail);
        }
    }
    super::chat_host::note_in(workspace, name, &payload, seq.unwrap_or(0));
    seq
}

/// The part of an event a phone may see: assistant text only, never tool
/// calls, file contents or permission requests. `None` for anything else.
fn tail_entry(seq: u64, name: &str, payload: &Value) -> Option<Value> {
    let id: u32 = name.strip_prefix("acp://")?.strip_suffix("/notification")?.parse().ok()?;
    let update = payload.get("params")?.get("update")?;
    if update.get("sessionUpdate")?.as_str()? != "agent_message_chunk" {
        return None;
    }
    let text = update.get("content")?.get("text")?.as_str()?;
    Some(json!({ "seq": seq, "acpId": id, "text": text }))
}

#[cfg(test)]
pub(super) fn tail_entry_for_test(seq: u64, name: &str, payload: &Value) -> Option<Value> {
    tail_entry(seq, name, payload)
}

/// Assistant-text events with `seq > after`, for a phone catching up.
pub(super) fn tail_since(workspace: &Path, after: u64) -> Vec<Value> {
    events_since(workspace, after)
        .iter()
        .filter_map(|e| tail_entry(e.get("seq")?.as_u64()?, e.get("name")?.as_str()?, e.get("payload")?))
        .collect()
}

/// The newest journaled sequence number (0 when nothing was journaled yet).
pub(super) fn latest_seq(workspace: &Path) -> u64 {
    let mut all = match journals().lock() {
        Ok(a) => a,
        Err(_) => return 0,
    };
    let journal = all
        .entry(workspace.to_path_buf())
        .or_insert_with(|| Journal::open(journal_file(workspace), JOURNAL_CAP_BYTES));
    journal.next_seq.saturating_sub(1)
}

/// Past this size the journal rolls over and the previous file is replaced, so
/// a long-lived box keeps roughly the last one-to-two caps of events.
const JOURNAL_CAP_BYTES: u64 = 8 * 1024 * 1024;

/// One append-only journal per workspace: `<workspace>/.spacron/chats/events.jsonl`.
/// Each line is `{ "seq", "name", "payload" }`; `seq` rises by one per event and
/// survives a restart (it resumes from the last line on disk).
struct Journal {
    path: PathBuf,
    next_seq: u64,
    size: u64,
    cap: u64,
}

fn journals() -> &'static Mutex<HashMap<PathBuf, Journal>> {
    static JOURNALS: OnceLock<Mutex<HashMap<PathBuf, Journal>>> = OnceLock::new();
    JOURNALS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn journal_file(workspace: &Path) -> PathBuf {
    workspace.join(".spacron").join("chats").join("events.jsonl")
}

fn older_file(path: &Path) -> PathBuf {
    path.with_extension("old.jsonl")
}

fn read_lines(path: &Path) -> Vec<Value> {
    std::fs::read_to_string(path)
        .map(|text| text.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).collect())
        .unwrap_or_default()
}

impl Journal {
    fn open(path: PathBuf, cap: u64) -> Journal {
        let last = read_lines(&path)
            .last()
            .or(read_lines(&older_file(&path)).last())
            .and_then(|v| v.get("seq").and_then(|s| s.as_u64()))
            .unwrap_or(0);
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        Journal { path, next_seq: last + 1, size, cap }
    }

    fn append(&mut self, name: &str, payload: &Value) -> Result<u64, String> {
        if self.size >= self.cap {
            let _ = std::fs::rename(&self.path, older_file(&self.path));
            self.size = 0;
        }
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let seq = self.next_seq;
        let mut line = json!({ "seq": seq, "name": name, "payload": payload }).to_string();
        line.push('\n');
        let mut file = std::fs::OpenOptions::new().create(true).append(true).open(&self.path).map_err(|e| e.to_string())?;
        file.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
        self.next_seq += 1;
        self.size += line.len() as u64;
        Ok(seq)
    }
}

fn journal_append(workspace: &Path, name: &str, payload: &Value) -> Option<u64> {
    let mut all = journals().lock().ok()?;
    let journal = all
        .entry(workspace.to_path_buf())
        .or_insert_with(|| Journal::open(journal_file(workspace), JOURNAL_CAP_BYTES));
    journal.append(name, payload).ok()
}

/// Every journaled event with `seq > after`, oldest first.
fn events_since(workspace: &Path, after: u64) -> Vec<Value> {
    // Hold the lock so a read never sees a half-written line or a mid-rotation gap.
    let _guard = journals().lock();
    let path = journal_file(workspace);
    let mut events = read_lines(&older_file(&path));
    events.extend(read_lines(&path));
    events.retain(|e| e.get("seq").and_then(|s| s.as_u64()).is_some_and(|s| s > after));
    events
}

/// The `acp_*` commands this bridge answers, or `None` for anything else.
/// `acp_request` waits on the agent, so it answers through `reply` later.
pub(super) fn handle(
    cmd: &str,
    args: &Value,
    workspace: &Path,
    reply: impl FnOnce(Result<Value, String>) + Send + 'static,
) -> Option<()> {
    let id = || args.get("id").and_then(|v| v.as_u64()).map(|n| n as u32).ok_or_else(|| "Missing ACP session id".to_string());
    // The server may have answered this request while the desktop was asleep.
    if !super::chat_host::note_out(workspace, cmd, args) {
        reply(Ok(Value::Null));
        return Some(());
    }
    match cmd {
        "acp_takeover" => {
            // Ending a process tree can take a moment.
            let (args, workspace) = (args.clone(), workspace.to_path_buf());
            tokio::task::spawn_blocking(move || reply(super::chat_host::takeover(&workspace, &args)));
        }
        "acp_start" => reply(start(args, workspace)),
        "acp_request" => {
            let (session, request_id, method, params) = match (
                id(),
                args.get("requestId").and_then(|v| v.as_str()),
                args.get("method").and_then(|v| v.as_str()),
            ) {
                (Ok(s), Some(r), Some(m)) => (s, r.to_string(), m.to_string(), args.get("params").cloned().unwrap_or(Value::Null)),
                _ => {
                    reply(Err("acp_request needs id, requestId and method".into()));
                    return Some(());
                }
            };
            tokio::spawn(async move {
                let manager = Arc::clone(manager());
                let asked = method.clone();
                let started = tokio::task::spawn_blocking(move || manager.start_request(session, request_id, method, params)).await;
                let result = match started {
                    Ok(Ok(request)) => request.wait().await,
                    Ok(Err(e)) => Err(e),
                    Err(e) => Err(e.to_string()),
                };
                super::chat_host::note_result(session, &asked, &result);
                reply(result);
            });
        }
        "acp_respond" => reply(id().and_then(|id| manager().respond(
            id,
            args.get("requestId").cloned().unwrap_or(Value::Null),
            args.get("result").cloned().unwrap_or(Value::Null),
            args.get("error").cloned().filter(|e| !e.is_null()),
        )).map(|_| Value::Null)),
        "acp_notify" => reply(id().and_then(|id| manager().notify(
            id,
            args.get("method").and_then(|v| v.as_str()).unwrap_or_default().to_string(),
            args.get("params").cloned().unwrap_or(Value::Null),
        )).map(|_| Value::Null)),
        "acp_write_raw" => reply(id().and_then(|id| manager().write_raw(
            id,
            args.get("text").and_then(|v| v.as_str()).unwrap_or_default().to_string(),
        )).map(|_| Value::Null)),
        "acp_close" => reply(id().and_then(|id| manager().close(id)).map(|_| Value::Null)),
        "acp_events_since" => {
            let after = args.get("after").and_then(|v| v.as_u64()).unwrap_or(0);
            reply(Ok(json!({ "events": events_since(workspace, after) })));
        }
        _ => return None,
    }
    Some(())
}

pub(super) fn spawn_process(workspace: &Path, mut start: AcpStartArgs) -> Result<crate::acp::AcpStartResult, String> {
    // The desktop sends agents by bare name (it can't know the box's OS); on
    // a Windows box that name is usually an npm `.cmd` shim only a PATHEXT
    // lookup finds. A pre-quoted cmd.exe line (`raw_args`) is left as sent.
    if start.raw_args.is_none() {
        start.command = super::automations::resolve_agent_program(&start.command);
    }
    // The agent works on this box's workspace and nothing outside it.
    let cwd = PathBuf::from(&start.cwd);
    crate::commands::file_system::require_in_roots(&cwd, &[workspace.to_path_buf()])?;
    let journal_root = workspace.to_path_buf();
    manager().start_with(start, Arc::new(move |name: &str, payload: Value| { broadcast(&journal_root, name, payload); }))
}

fn start(args: &Value, workspace: &Path) -> Result<Value, String> {
    let start: AcpStartArgs = serde_json::from_value(args.get("args").cloned().unwrap_or(Value::Null))
        .map_err(|e| format!("Invalid acp_start arguments: {e}"))?;
    let saved = start.clone();
    let result = spawn_process(workspace, start)?;
    super::chat_host::note_start(workspace, result.id, &saved);
    serde_json::to_value(result).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_a_working_directory_outside_the_workspace() {
        let ws = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let args = json!({ "args": { "command": "claude", "args": [], "cwd": other.path().to_string_lossy(), "env": {} } });
        assert!(start(&args, ws.path()).is_err());
    }

    #[test]
    fn events_are_journaled_with_no_client_connected_and_replay_after_a_seq() {
        let dir = tempfile::tempdir().unwrap();
        let ws = root(&dir);
        // Nobody is attached for this workspace's broadcasts: the journal still records.
        broadcast(&ws, "acp://1/notification", json!({ "n": 1 }));
        broadcast(&ws, "acp://1/notification", json!({ "n": 2 }));
        broadcast(&ws, "acp://1/exit", json!({}));
        let all = events_since(&ws, 0);
        assert_eq!(all.iter().map(|e| e["seq"].as_u64().unwrap()).collect::<Vec<_>>(), vec![1, 2, 3]);
        let tail = events_since(&ws, 1);
        assert_eq!(tail.len(), 2);
        assert_eq!(tail[0]["payload"]["n"], 2);
        assert_eq!(tail[1]["name"], "acp://1/exit");
        assert!(events_since(&ws, 3).is_empty());
    }

    #[test]
    fn seq_resumes_after_a_restart_and_survives_rotation() {
        let dir = tempfile::tempdir().unwrap();
        let ws = root(&dir);
        let mut j = Journal::open(journal_file(&ws), 200);
        for i in 0..6 {
            j.append("e", &json!({ "pad": "x".repeat(60), "i": i })).unwrap();
        }
        // A fresh Journal (as after a restart) carries on from the last seq.
        let mut again = Journal::open(journal_file(&ws), 200);
        assert_eq!(again.append("e", &json!({})).unwrap(), 7);
        assert!(older_file(&journal_file(&ws)).exists(), "journal should have rolled over");
        let seqs: Vec<u64> = events_since(&ws, 0).iter().map(|e| e["seq"].as_u64().unwrap()).collect();
        assert_eq!(*seqs.last().unwrap(), 7);
        assert!(seqs.windows(2).all(|w| w[1] == w[0] + 1), "{seqs:?}");
    }

    /// The server canonicalizes its workspace at startup; do the same here.
    fn root(dir: &tempfile::TempDir) -> PathBuf {
        crate::commands::clean_path_buf(std::fs::canonicalize(dir.path()).unwrap())
    }

    #[tokio::test]
    async fn an_agents_output_reaches_connected_desktops_as_events() {
        let dir = tempfile::tempdir().unwrap();
        let ws = root(&dir);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Message>();
        attach_client(tx);
        let line = r#"{"jsonrpc":"2.0","method":"session/update","params":{"x":1}}"#;
        // Printed from a file: `cmd echo` would mangle the quotes.
        std::fs::write(ws.join("line.json"), format!("{line}
")).unwrap();
        let (command, cmd_args) = if cfg!(windows) {
            ("cmd", vec!["/c".to_string(), "type".to_string(), "line.json".to_string()])
        } else {
            ("cat", vec!["line.json".to_string()])
        };
        let args = json!({ "args": { "command": command, "args": cmd_args, "cwd": ws.to_string_lossy(), "env": {} } });
        let id = start(&args, &ws).unwrap()["id"].as_u64().unwrap();
        let mut names = Vec::new();
        while let Ok(Some(Message::Text(text))) = tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv()).await {
            let frame: Value = serde_json::from_str(text.as_str()).unwrap();
            names.push(frame["name"].as_str().unwrap_or_default().to_string());
            if names.iter().any(|n| n.ends_with("/exit")) { break; }
        }
        assert!(names.contains(&format!("acp://{id}/notification")), "{names:?}");
        assert!(names.contains(&format!("acp://{id}/exit")), "{names:?}");
    }
}
