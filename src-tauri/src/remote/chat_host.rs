//! Lets the server carry a chat on by itself while the desktop is away.
//!
//! Agent processes already outlive the desktop's connection, but only the
//! desktop knew how to talk to them. Every message to and from an agent passes
//! through `acp_bridge`, so this module learns what it needs from that traffic:
//! which protocol the agent speaks, its conversation id, whether a turn is
//! running and what it is waiting for. With that a phone that was given control
//! can send, stop and answer here, with no desktop involved.
//!
//! What the server does on its own is journaled as `acp://<id>/server` events,
//! so a desktop that was only asleep replays it. One that was quit asks for the
//! chat back with `acp_takeover`, which ends the process here and hands over
//! what was said, so two processes never drive one conversation.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use super::acp_bridge;

/// Most transcript items kept per chat, and the longest text of one.
const MAX_ITEMS: usize = 600;
const MAX_TEXT: usize = 60_000;
const MAX_WAITING: usize = 20;
/// How long a connected desktop has to act before the server does it instead.
pub(super) const DESKTOP_GRACE: Duration = Duration::from_millis(3500);

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
enum Kind {
    Claude,
    Codex,
    Acp,
}

/// Everything the server needs to restart an agent after a server reboot.
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Launch {
    start: crate::acp::AcpStartArgs,
    kind: Kind,
    #[serde(default)]
    access: String,
    #[serde(default)]
    auto_read: bool,
    #[serde(default)]
    turn_params: Map<String, Value>,
    #[serde(default)]
    brief: Option<String>,
    #[serde(default)]
    started: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(super) struct Item {
    pub id: String,
    /// `user`, `assistant`, `tool` or `notice`.
    pub kind: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    pub at: u64,
    /// Journal position where the item began and last changed.
    pub first: u64,
    pub seq: u64,
}

#[derive(Clone, Debug)]
enum AskKind {
    ClaudeTool { tool: String, input: Value, suggestions: Value },
    ClaudeQuestions { input: Value },
    CodexDecision,
    CodexQuestions { ids: Vec<String> },
    AcpPermission { tool_kind: String, options: Vec<Value> },
    /// Only the desktop knows how to answer this one.
    Desktop,
}

#[derive(Clone, Debug)]
struct Ask {
    request_id: Value,
    kind: AskKind,
    questions: Vec<Value>,
}

struct Host {
    workspace: PathBuf,
    kind: Option<Kind>,
    native: Option<String>,
    chat: Option<String>,
    access: String,
    auto_read: bool,
    /// The last `turn/start` settings, so a phone turn keeps the model and sandbox.
    turn_params: Map<String, Value>,
    turn_id: Option<String>,
    busy: bool,
    asks: Vec<Ask>,
    /// Requests the server answered; a late answer from the desktop is dropped.
    answered: HashSet<String>,
    items: Vec<Item>,
    /// The ACP assistant message currently being streamed.
    open_text: Option<String>,
    waiting: VecDeque<String>,
    /// The earlier conversation, for an agent that has not been told it yet.
    /// It goes in front of the first message, whoever sends that.
    brief: Option<String>,
    /// A turn has been started, so a brief that arrives now is too late.
    started: bool,
    /// What the server did with it, for a desktop that comes back.
    briefed: bool,
    phone_turns: bool,
    /// Original launch args for this process so the server can restart it after a reboot.
    start: Option<crate::acp::AcpStartArgs>,
    counter: u64,
}

impl Host {
    fn new(workspace: &Path) -> Self {
        Host {
            workspace: workspace.to_path_buf(),
            kind: None,
            native: None,
            chat: None,
            access: String::new(),
            auto_read: false,
            turn_params: Map::new(),
            turn_id: None,
            busy: false,
            asks: Vec::new(),
            answered: HashSet::new(),
            items: Vec::new(),
            open_text: None,
            waiting: VecDeque::new(),
            brief: None,
            started: false,
            briefed: false,
            phone_turns: false,
            start: None,
            counter: 0,
        }
    }

    fn next_id(&mut self) -> String {
        self.counter += 1;
        format!("server-{}-{}", now_ms(), self.counter)
    }

    fn upsert(&mut self, id: &str, kind: &str, text: &str, status: Option<&str>, seq: u64) {
        let text = clip(text);
        if let Some(item) = self.items.iter_mut().rev().find(|i| i.id == id) {
            if !text.is_empty() {
                item.text = text;
            }
            if status.is_some() {
                item.status = status.map(str::to_string);
            }
            item.seq = seq;
            return;
        }
        if text.is_empty() {
            return;
        }
        self.items.push(Item {
            id: id.into(),
            kind: kind.into(),
            text,
            status: status.map(str::to_string),
            at: now_ms(),
            first: seq,
            seq,
        });
        if self.items.len() > MAX_ITEMS {
            let cut = self.items.len() - MAX_ITEMS;
            self.items.drain(..cut);
        }
    }

    fn append(&mut self, id: &str, text: &str, seq: u64) {
        if let Some(item) = self.items.iter_mut().rev().find(|i| i.id == id) {
            if item.text.len() < MAX_TEXT {
                item.text.push_str(text);
            }
            item.seq = seq;
        } else {
            self.upsert(id, "assistant", text, None, seq);
        }
    }

    /// Adopt the conversation id, picking up what an earlier process left.
    fn learn_native(&mut self, id: &str) {
        if id.is_empty() || self.native.as_deref() == Some(id) {
            return;
        }
        self.native = Some(id.to_string());
        if let Some(chat) = &self.chat {
            let _ = std::fs::remove_file(saved_file(&self.workspace, &format!("chat:{chat}")));
        }
        if let Some(saved) = read_saved(&self.workspace, id) {
            let mut items = saved.items;
            let known: HashSet<String> = self.items.iter().map(|i| i.id.clone()).collect();
            items.retain(|i| !known.contains(&i.id));
            items.append(&mut self.items);
            self.items = items;
            if self.chat.is_none() {
                self.chat = saved.chat;
            }
        }
    }

    /// The desktop started a turn, and sent the brief itself if there was one.
    fn desktop_turn(&mut self) {
        self.busy = true;
        self.started = true;
        self.brief = None;
    }

    fn end_turn(&mut self) {
        self.busy = false;
        self.turn_id = None;
        self.asks.clear();
        self.open_text = None;
        for item in self.items.iter_mut().filter(|i| i.status.as_deref() == Some("running")) {
            item.status = Some("done".into());
        }
    }

    fn allowed_by_access(&self, ask: &Ask) -> bool {
        let (read, write) = match &ask.kind {
            AskKind::ClaudeTool { tool, .. } => {
                let t = tool.to_lowercase();
                let has = |words: &[&str]| words.iter().any(|w| t.contains(w));
                (has(&["read", "view", "list", "glob", "grep", "search"]), has(&["edit", "write", "create", "replace"]))
            }
            AskKind::AcpPermission { tool_kind, .. } => {
                let k = tool_kind.to_lowercase();
                (matches!(k.as_str(), "read" | "search" | "think"), k == "edit")
            }
            // Codex applies its own approval policy before it asks at all.
            _ => return false,
        };
        self.access == "full-access" || (self.access == "auto" && (read || write)) || (self.auto_read && read)
    }
}

fn clip(text: &str) -> String {
    if text.len() <= MAX_TEXT {
        return text.to_string();
    }
    let mut end = MAX_TEXT;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn hosts() -> MutexGuard<'static, HashMap<u32, Host>> {
    static HOSTS: OnceLock<Mutex<HashMap<u32, Host>>> = OnceLock::new();
    HOSTS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

fn text_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn key_of(id: &Value) -> String {
    id.as_str().map(str::to_string).unwrap_or_else(|| id.to_string())
}

// ── what survives a restart of this server ──────────────────────────────────

#[derive(Serialize, Deserialize, Default)]
struct Saved {
    native: String,
    chat: Option<String>,
    items: Vec<Item>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    launch: Option<Launch>,
}

impl Saved {
    fn can_resume(&self) -> bool {
        self.launch.is_some()
    }
}

fn saved_dir(workspace: &Path) -> PathBuf {
    workspace.join(".spacron").join("chats").join("hosted")
}

fn saved_file(workspace: &Path, native: &str) -> PathBuf {
    let hash: String = Sha256::digest(native.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect();
    saved_dir(workspace).join(format!("{hash}.json"))
}

fn read_saved(workspace: &Path, native: &str) -> Option<Saved> {
    serde_json::from_str(&std::fs::read_to_string(saved_file(workspace, native)).ok()?).ok()
}

fn saved_for_chat(workspace: &Path, chat: &str) -> Option<Saved> {
    let mut best: Option<Saved> = None;
    for entry in std::fs::read_dir(saved_dir(workspace)).ok()?.flatten() {
        let Ok(text) = std::fs::read_to_string(entry.path()) else { continue };
        let Ok(saved) = serde_json::from_str::<Saved>(&text) else { continue };
        if saved.chat.as_deref() != Some(chat) {
            continue;
        }
        // Prefer an entry with a real native id and launch info over an older fallback.
        let better = match &best {
            None => true,
            Some(prev) => {
                (saved.launch.is_some() && prev.launch.is_none())
                    || (saved.launch.is_some() == prev.launch.is_some() && !saved.native.starts_with("chat:") && prev.native.starts_with("chat:"))
                    || (saved.launch.is_some() == prev.launch.is_some() && saved.items.len() > prev.items.len())
            }
        };
        if better {
            best = Some(saved);
        }
    }
    best
}

fn save(host: &Host) {
    let launch = match (&host.start, host.kind) {
        (Some(start), Some(kind)) => Some(Launch {
            start: start.clone(),
            kind,
            access: host.access.clone(),
            auto_read: host.auto_read,
            turn_params: host.turn_params.clone(),
            brief: host.brief.clone(),
            started: host.started,
        }),
        _ => None,
    };
    let key = match (&host.native, &host.chat) {
        (Some(native), _) if !native.is_empty() => native.clone(),
        (_, Some(chat)) if !chat.is_empty() && launch.is_some() => format!("chat:{chat}"),
        _ => return,
    };
    if host.items.is_empty() && launch.is_none() {
        return;
    }
    let path = saved_file(&host.workspace, &key);
    let saved = Saved { native: key, chat: host.chat.clone(), items: host.items.clone(), launch };
    let write = || -> std::io::Result<()> {
        std::fs::create_dir_all(saved_dir(&host.workspace))?;
        let tmp = path.with_extension("tmp");
        std::fs::write(&tmp, serde_json::to_string(&saved).unwrap_or_default())?;
        std::fs::rename(&tmp, &path)
    };
    if let Err(e) = write() {
        eprintln!("spacron-server: could not save a chat: {e}");
    }
}

/// Record how an agent process was launched so the server can restart it after a reboot.
pub(super) fn note_start(workspace: &Path, id: u32, start: &crate::acp::AcpStartArgs) {
    let mut all = hosts();
    let host = all.entry(id).or_insert_with(|| Host::new(workspace));
    host.start = Some(start.clone());
    save(host);
}

// ── learning from the desktop's side of the traffic ─────────────────────────

/// Called before a desktop `acp_*` command runs. `false` means the server has
/// already answered that request, so the command must be dropped.
pub(super) fn note_out(workspace: &Path, cmd: &str, args: &Value) -> bool {
    let Some(id) = args.get("id").and_then(Value::as_u64).map(|n| n as u32) else { return true };
    let mut all = hosts();
    if cmd == "acp_close" {
        if let Some(host) = all.remove(&id) {
            save(&host);
        }
        return true;
    }
    let host = all.entry(id).or_insert_with(|| Host::new(workspace));
    match cmd {
        "acp_request" => {
            let params = args.get("params").cloned().unwrap_or(Value::Null);
            match text_of(args, "method") {
                "session/prompt" => {
                    host.kind = Some(Kind::Acp);
                    host.desktop_turn();
                    host.open_text = None;
                    host.learn_native(text_of(&params, "sessionId"));
                }
                "session/new" => host.kind = Some(Kind::Acp),
                "session/load" | "session/resume" => {
                    host.kind = Some(Kind::Acp);
                    host.learn_native(text_of(&params, "sessionId"));
                }
                "thread/start" => host.kind = Some(Kind::Codex),
                "thread/resume" => {
                    host.kind = Some(Kind::Codex);
                    host.learn_native(text_of(&params, "threadId"));
                }
                "turn/start" => {
                    host.kind = Some(Kind::Codex);
                    host.desktop_turn();
                    host.learn_native(text_of(&params, "threadId"));
                    if let Value::Object(mut map) = params {
                        map.remove("input");
                        host.turn_params = map;
                    }
                }
                _ => {}
            }
            true
        }
        "acp_respond" => {
            let key = key_of(args.get("requestId").unwrap_or(&Value::Null));
            host.asks.retain(|a| key_of(&a.request_id) != key);
            !host.answered.contains(&key)
        }
        "acp_write_raw" => {
            let mut allow = true;
            for frame in text_of(args, "text").lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
                match text_of(&frame, "type") {
                    "user" => {
                        host.kind = Some(Kind::Claude);
                        host.desktop_turn();
                    }
                    "control_response" => {
                        let key = key_of(&frame["response"]["request_id"]);
                        host.asks.retain(|a| key_of(&a.request_id) != key);
                        allow &= !host.answered.contains(&key);
                    }
                    _ => {}
                }
            }
            allow
        }
        _ => true,
    }
}

/// Called with the agent's answer to a desktop `acp_request`.
pub(super) fn note_result(id: u32, method: &str, result: &Result<Value, String>) {
    let native = result.as_ref().ok().and_then(|r| match method {
        "session/new" => r["result"]["sessionId"].as_str(),
        "thread/start" | "thread/resume" | "thread/fork" => r["result"]["thread"]["id"].as_str(),
        _ => None,
    });
    if let (Some(native), Some(host)) = (native, hosts().get_mut(&id)) {
        host.learn_native(native);
    }
    if method == "session/prompt" {
        turn_ended(id);
    }
}

// ── learning from the agent's side ──────────────────────────────────────────

/// Called for every journaled agent event.
pub(super) fn note_in(workspace: &Path, name: &str, payload: &Value, seq: u64) {
    let Some((id, event)) = name.strip_prefix("acp://").and_then(|r| r.split_once('/')) else { return };
    let Ok(id) = id.parse::<u32>() else { return };
    let mut ended = false;
    let mut asked = None;
    let mut changed = false;
    match event {
        "exit" => {
            let host = hosts().remove(&id);
            if let Some(host) = host {
                save(&host);
                // Never lose a phone message the agent did not get to.
                if let Some(chat) = &host.chat {
                    for text in &host.waiting {
                        let _ = super::phone_gateway::queue_message(workspace, chat, text);
                    }
                }
                super::phone_gateway::chats_changed();
            }
            return;
        }
        "request" => {
            let mut all = hosts();
            let host = all.entry(id).or_insert_with(|| Host::new(workspace));
            let ask = read_request(payload);
            asked = Some((ask.request_id.clone(), host.allowed_by_access(&ask)));
            host.asks.push(ask);
            save(host);
        }
        "notification" => {
            let mut all = hosts();
            let host = all.entry(id).or_insert_with(|| Host::new(workspace));
            let kind = host.kind.or_else(|| payload.get("session_id").map(|_| Kind::Claude));
            match kind {
                Some(Kind::Claude) => {
                    let before = host.asks.len();
                    ended = read_claude(host, payload, seq);
                    if host.asks.len() > before {
                        let ask = host.asks.last().expect("just pushed");
                        asked = Some((ask.request_id.clone(), host.allowed_by_access(ask)));
                    }
                    changed = matches!(text_of(payload, "type"), "assistant" | "result" | "user");
                }
                Some(Kind::Codex) => {
                    ended = read_codex(host, payload, seq);
                    changed = !text_of(payload, "method").ends_with("elta");
                }
                Some(Kind::Acp) => {
                    read_acp(host, payload, seq);
                    changed = payload["params"]["update"]["sessionUpdate"] != "agent_message_chunk";
                }
                None => {}
            }
        }
        _ => return,
    }
    if ended {
        turn_ended(id);
        return;
    }
    if let Some((request_id, true)) = asked.clone() {
        // The desktop applies the chat's access level itself; do it here only
        // when it is not around to.
        let wait = if acp_bridge::has_clients() { DESKTOP_GRACE } else { Duration::ZERO };
        std::thread::spawn(move || {
            std::thread::sleep(wait);
            let _ = settle(id, &request_id, Reply::Accept);
        });
    }
    if changed || asked.is_some() {
        super::phone_gateway::chats_changed();
    }
}

fn joined_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts.iter().filter_map(|p| p.get("text")?.as_str()).collect::<Vec<_>>().join(""),
        _ => String::new(),
    }
}

fn tool_line(name: &str, input: &Value) -> String {
    let detail = ["command", "cmd", "path", "file_path", "pattern", "query", "url", "description"]
        .iter()
        .find_map(|k| input.get(*k)?.as_str())
        .unwrap_or_default();
    let line = if detail.is_empty() { name.to_string() } else { format!("{name}: {detail}") };
    line.lines().next().unwrap_or_default().chars().take(300).collect()
}

/// Returns whether the turn ended.
fn read_claude(host: &mut Host, frame: &Value, seq: u64) -> bool {
    host.kind = Some(Kind::Claude);
    host.learn_native(text_of(frame, "session_id"));
    let subagent = frame.get("parent_tool_use_id").is_some_and(|v| !v.is_null());
    let id = [text_of(frame, "uuid"), text_of(&frame["message"], "id")].into_iter().find(|s| !s.is_empty()).unwrap_or_default().to_string();
    match text_of(frame, "type") {
        "assistant" if !subagent => {
            host.busy = true;
            let content = &frame["message"]["content"];
            let parts = content.as_array().cloned().unwrap_or_default();
            // The same ids the desktop gives these items, so the two copies match.
            for (i, part) in parts.iter().enumerate() {
                let part_id = if parts.len() > 1 { format!("{id}-{i}") } else { id.clone() };
                match text_of(part, "type") {
                    "text" if !text_of(part, "text").trim().is_empty() => host.upsert(&part_id, "assistant", text_of(part, "text"), None, seq),
                    "tool_use" => host.upsert(text_of(part, "id"), "tool", &tool_line(text_of(part, "name"), &part["input"]), Some("running"), seq),
                    _ => {}
                }
            }
        }
        "user" if !subagent => {
            for part in frame["message"]["content"].as_array().into_iter().flatten() {
                if text_of(part, "type") == "tool_result" {
                    let status = if part["is_error"] == true { "error" } else { "done" };
                    host.upsert(text_of(part, "tool_use_id"), "tool", "", Some(status), seq);
                }
            }
        }
        "control_cancel_request" => {
            let key = key_of(&frame["request_id"]);
            host.asks.retain(|a| key_of(&a.request_id) != key);
        }
        "control_request" if frame["request"]["subtype"] == "can_use_tool" => {
            let ask = claude_ask(frame);
            host.asks.push(ask);
            save(host);
        }
        "result" => {
            if frame["is_error"] == true {
                let why = joined_text(&frame["result"]);
                host.upsert(&id, "notice", if why.is_empty() { "Claude could not finish this turn." } else { &why }, None, seq);
            }
            return true;
        }
        _ => {}
    }
    false
}

fn read_codex(host: &mut Host, message: &Value, seq: u64) -> bool {
    let params = &message["params"];
    // A subagent has a thread of its own.
    let thread = text_of(params, "threadId");
    if !thread.is_empty() && host.native.as_deref().is_some_and(|n| n != thread) {
        return false;
    }
    match text_of(message, "method") {
        "turn/started" => {
            host.busy = true;
            host.turn_id = params["turn"]["id"].as_str().map(str::to_string);
        }
        "turn/completed" => {
            if let Some(why) = params["turn"]["error"]["message"].as_str() {
                let id = host.next_id();
                host.upsert(&id, "notice", why, None, seq);
            }
            return true;
        }
        method @ ("item/started" | "item/completed") => {
            let item = &params["item"];
            let status = if method == "item/started" {
                "running"
            } else if text_of(item, "status") == "failed" {
                "error"
            } else {
                "done"
            };
            let id = text_of(item, "id");
            match text_of(item, "type") {
                "agentMessage" => host.upsert(id, "assistant", text_of(item, "text"), None, seq),
                "commandExecution" => host.upsert(id, "tool", &tool_line("shell", item), Some(status), seq),
                "fileChange" => host.upsert(id, "tool", "Changed files", Some(status), seq),
                "mcpToolCall" => host.upsert(id, "tool", text_of(item, "tool"), Some(status), seq),
                _ => {}
            }
        }
        "item/agentMessage/delta" => host.append(text_of(params, "itemId"), text_of(params, "delta"), seq),
        "serverRequest/resolved" => {
            let key = key_of(&params["requestId"]);
            host.asks.retain(|a| key_of(&a.request_id) != key);
        }
        _ => {}
    }
    false
}

fn read_acp(host: &mut Host, message: &Value, seq: u64) {
    // Loading a saved conversation replays it; only a turn adds to it.
    if text_of(message, "method") != "session/update" || !host.busy {
        return;
    }
    let update = &message["params"]["update"];
    match text_of(update, "sessionUpdate") {
        "agent_message_chunk" => {
            let id = match host.open_text.clone() {
                Some(id) => id,
                None => {
                    let id = host.next_id();
                    host.open_text = Some(id.clone());
                    id
                }
            };
            host.append(&id, text_of(&update["content"], "text"), seq);
        }
        "tool_call" | "tool_call_update" => {
            host.open_text = None;
            let status = match text_of(update, "status") {
                "completed" => "done",
                "failed" => "error",
                _ => "running",
            };
            host.upsert(text_of(update, "toolCallId"), "tool", text_of(update, "title"), Some(status), seq);
        }
        _ => {}
    }
}

// ── questions ───────────────────────────────────────────────────────────────

fn question(header: &str, text: &str, options: Vec<(String, String)>) -> Value {
    json!({
        "header": header,
        "text": text.chars().take(1500).collect::<String>(),
        "options": options.into_iter().map(|(id, label)| json!({ "id": id, "label": label, "description": null })).collect::<Vec<_>>(),
        "multiple": false,
        "allowOther": false,
    })
}

fn allow_or_decline() -> Vec<(String, String)> {
    [("accept", "Allow once"), ("acceptForSession", "Allow for this chat"), ("decline", "Decline")]
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .to_vec()
}

/// The `questions[]` Claude and Codex both send, as the phone's card wants them.
fn agent_questions(raw: &Value, text_key: &str, always_other: bool) -> Vec<Value> {
    raw.as_array()
        .into_iter()
        .flatten()
        .map(|q| {
            let options: Vec<Value> = q["options"]
                .as_array()
                .into_iter()
                .flatten()
                .enumerate()
                .map(|(i, o)| json!({ "id": i.to_string(), "label": text_of(o, "label"), "description": o["description"] }))
                .collect();
            json!({
                "header": q["header"],
                "text": q[text_key],
                "multiple": q["multiSelect"] == true,
                "allowOther": always_other || q["isOther"] == true || options.is_empty(),
                "options": options,
            })
        })
        .collect()
}

fn claude_ask(frame: &Value) -> Ask {
    let request = &frame["request"];
    let input = request["input"].clone();
    let tool = text_of(request, "tool_name").to_string();
    let request_id = frame["request_id"].clone();
    if tool == "AskUserQuestion" {
        let questions = agent_questions(&input["questions"], "question", true);
        if !questions.is_empty() {
            return Ask { request_id, kind: AskKind::ClaudeQuestions { input }, questions };
        }
    }
    let text = format!("Claude wants to use {tool}\n{}", tool_line(&tool, &input));
    Ask {
        request_id,
        questions: vec![question("Approval needed", &text, allow_or_decline())],
        kind: AskKind::ClaudeTool { tool, input, suggestions: request["permission_suggestions"].clone() },
    }
}

fn read_request(payload: &Value) -> Ask {
    let request_id = payload["requestId"].clone();
    let method = text_of(payload, "method");
    let params = &payload["params"];
    match method {
        "item/commandExecution/requestApproval" | "execCommandApproval" => {
            let command = params["command"].as_array().map_or_else(
                || text_of(params, "command").to_string(),
                |parts| parts.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "),
            );
            let detail = if command.is_empty() { text_of(params, "reason") } else { &command };
            let q = question("Command approval", &format!("Run this command?\n{detail}"), allow_or_decline());
            Ask { request_id, kind: AskKind::CodexDecision, questions: vec![q] }
        }
        "item/fileChange/requestApproval" | "applyPatchApproval" => {
            let q = question("File change approval", &format!("Apply these file changes?\n{}", text_of(params, "reason")), allow_or_decline());
            Ask { request_id, kind: AskKind::CodexDecision, questions: vec![q] }
        }
        "item/tool/requestUserInput" => {
            let raw = params["questions"].as_array().cloned().unwrap_or_default();
            // A secret is typed on the computer, not sent through the phone.
            if raw.is_empty() || raw.iter().any(|q| q["isSecret"] == true) {
                return Ask { request_id, kind: AskKind::Desktop, questions: vec![] };
            }
            Ask {
                request_id,
                kind: AskKind::CodexQuestions { ids: raw.iter().map(|q| text_of(q, "id").to_string()).collect() },
                questions: agent_questions(&params["questions"], "question", false),
            }
        }
        m if m.contains("permission") => {
            let options = params["options"].as_array().cloned().unwrap_or_default();
            let shown: Vec<(String, String)> = options
                .iter()
                .map(|o| {
                    let id = option_id(o);
                    let label = [text_of(o, "name"), text_of(o, "label"), &id].into_iter().find(|s| !s.is_empty()).unwrap_or_default().to_string();
                    (id, label)
                })
                .filter(|(id, _)| !id.is_empty())
                .collect();
            let tool = &params["toolCall"];
            let title = if text_of(tool, "title").is_empty() { "Allow this agent action?" } else { text_of(tool, "title") };
            // Options with no allow/reject meaning are a question in disguise,
            // which no access level may answer.
            let is_question = !options.iter().any(|o| text_of(o, "kind").starts_with("allow") || text_of(o, "kind").starts_with("reject"));
            Ask {
                request_id,
                questions: vec![question("Approval needed", title, if shown.is_empty() { allow_or_decline() } else { shown })],
                kind: AskKind::AcpPermission { tool_kind: if is_question { "question".into() } else { text_of(tool, "kind").into() }, options },
            }
        }
        _ => Ask { request_id, kind: AskKind::Desktop, questions: vec![] },
    }
}

fn option_id(option: &Value) -> String {
    let id = text_of(option, "optionId");
    if id.is_empty() { text_of(option, "id") } else { id }.to_string()
}

enum Reply {
    /// The chat's access level allows it.
    Accept,
    /// Chosen on the phone: `[{ optionIds, other }]`, one per question.
    Answers(Vec<Value>),
    /// The turn is being stopped.
    Cancel,
}

/// Labels chosen for one question, checked against what was offered.
fn chosen(question: &Value, answer: &Value) -> Result<(Vec<String>, Vec<String>), String> {
    let ids: Vec<String> = answer["optionIds"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_string)).collect();
    let other = text_of(answer, "other").trim();
    let offered = question["options"].as_array().cloned().unwrap_or_default();
    let mut labels = Vec::new();
    for id in &ids {
        let option = offered.iter().find(|o| o["id"] == id.as_str()).ok_or("Invalid answer.")?;
        labels.push(text_of(option, "label").to_string());
    }
    if (ids.len() > 1 && question["multiple"] != true) || (!other.is_empty() && question["allowOther"] != true) || other.chars().count() > 4000 {
        return Err("Invalid answer.".into());
    }
    if !other.is_empty() {
        labels.push(other.to_string());
    }
    if labels.is_empty() {
        return Err("Answer each question.".into());
    }
    Ok((ids, labels))
}

fn acp_outcome(options: &[Value], want: &[&str]) -> Value {
    want.iter()
        .find_map(|kind| options.iter().find(|o| text_of(o, "kind") == *kind))
        .map_or_else(|| json!({ "outcome": { "outcome": "cancelled" } }), |o| json!({ "outcome": { "outcome": "selected", "optionId": option_id(o) } }))
}

/// The agent's answer, as the protocol wants it.
fn build_answer(ask: &Ask, reply: &Reply) -> Result<Value, String> {
    let picks = match reply {
        Reply::Answers(answers) => {
            if answers.len() != ask.questions.len() || answers.is_empty() {
                return Err("Answer each question.".into());
            }
            ask.questions.iter().zip(answers).map(|(q, a)| chosen(q, a)).collect::<Result<Vec<_>, _>>()?
        }
        _ => Vec::new(),
    };
    let accept = matches!(reply, Reply::Accept);
    let decision = picks.first().and_then(|(ids, _)| ids.first()).map_or(if accept { "accept" } else { "decline" }, String::as_str);
    let deny = || json!({ "behavior": "deny", "message": "The user declined this action." });
    Ok(match &ask.kind {
        AskKind::ClaudeTool { input, suggestions, .. } => match decision {
            "accept" => json!({ "behavior": "allow", "updatedInput": input }),
            "acceptForSession" if suggestions.is_array() => json!({ "behavior": "allow", "updatedInput": input, "updatedPermissions": suggestions }),
            "acceptForSession" => json!({ "behavior": "allow", "updatedInput": input }),
            _ => deny(),
        },
        AskKind::ClaudeQuestions { input } => {
            if picks.is_empty() {
                return Ok(deny());
            }
            let answers: Map<String, Value> = ask.questions.iter().zip(&picks).map(|(q, (_, labels))| (text_of(q, "text").to_string(), json!(labels.join(", ")))).collect();
            let mut updated = input.clone();
            updated["answers"] = Value::Object(answers);
            json!({ "behavior": "allow", "updatedInput": updated })
        }
        AskKind::CodexDecision => json!({ "decision": decision }),
        AskKind::CodexQuestions { ids } => {
            let answers: Map<String, Value> = ids.iter().zip(&picks).map(|(id, (_, labels))| (id.clone(), json!({ "answers": labels }))).collect();
            json!({ "answers": answers })
        }
        AskKind::AcpPermission { options, .. } => match reply {
            Reply::Cancel => json!({ "outcome": { "outcome": "cancelled" } }),
            Reply::Accept => acp_outcome(options, &["allow_once", "allow_always"]),
            Reply::Answers(_) if options.iter().any(|o| option_id(o) == decision) => json!({ "outcome": { "outcome": "selected", "optionId": decision } }),
            Reply::Answers(_) => match decision {
                "accept" => json!({ "outcome": { "outcome": "selected", "optionId": "allow_once" } }),
                "acceptForSession" => json!({ "outcome": { "outcome": "selected", "optionId": "allow_always" } }),
                _ => json!({ "outcome": { "outcome": "cancelled" } }),
            },
        },
        AskKind::Desktop => return Err("This question can only be answered in Spacron on your computer.".into()),
    })
}

/// Answer a pending request, unless someone else got there first.
fn settle(id: u32, request_id: &Value, reply: Reply) -> Result<(), String> {
    let (workspace, claude, answer) = {
        let mut all = hosts();
        let host = all.get_mut(&id).ok_or("This chat is no longer running on the server.")?;
        let at = host.asks.iter().position(|a| a.request_id == *request_id).ok_or("This question is no longer active.")?;
        let answer = build_answer(&host.asks[at], &reply)?;
        host.asks.remove(at);
        host.answered.insert(key_of(request_id));
        (host.workspace.clone(), host.kind == Some(Kind::Claude), answer)
    };
    if claude {
        write_claude(id, &json!({ "type": "control_response", "response": { "subtype": "success", "request_id": request_id, "response": answer } }))?;
    } else {
        acp_bridge::manager().respond(id, request_id.clone(), answer, None)?;
    }
    acp_bridge::broadcast(&workspace, &format!("acp://{id}/server"), json!({ "type": "answered", "requestId": request_id }));
    super::phone_gateway::chats_changed();
    Ok(())
}

// ── acting for the phone ────────────────────────────────────────────────────

fn write_claude(id: u32, frame: &Value) -> Result<(), String> {
    acp_bridge::manager().write_raw(id, format!("{frame}\n"))
}

fn find(all: &HashMap<u32, Host>, workspace: &Path, chat: &str) -> Option<u32> {
    // Claude names its conversation only once the first turn runs, and does not
    // need the name to be sent one.
    let ready = |h: &Host| h.kind == Some(Kind::Claude) || (h.kind.is_some() && h.native.is_some());
    all.iter()
        .filter(|(_, h)| h.workspace == workspace && h.chat.as_deref() == Some(chat) && ready(h))
        .map(|(id, _)| *id)
        .max()
}

/// Whether the server can talk to this chat's agent right now (either live,
/// or saved with launch info so the server can restart it after a reboot).
pub(super) fn can_reach(workspace: &Path, chat: &str) -> bool {
    find(&hosts(), workspace, chat).is_some() || saved_for_chat(workspace, chat).is_some_and(|s| s.can_resume())
}

fn resuming_set() -> &'static Mutex<HashSet<(PathBuf, String)>> {
    static RESUMING: OnceLock<Mutex<HashSet<(PathBuf, String)>>> = OnceLock::new();
    RESUMING.get_or_init(|| Mutex::new(HashSet::new()))
}

struct ResumeGuard(PathBuf, String);

impl Drop for ResumeGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = resuming_set().lock() {
            set.remove(&(self.0.clone(), self.1.clone()));
        }
    }
}

/// Build a concise fallback continuation brief from saved transcript items
/// when native CLI session resume isn't available.
fn transcript_brief(items: &[Item]) -> Option<String> {
    let turns: Vec<String> = items
        .iter()
        .filter(|i| matches!(i.kind.as_str(), "user" | "assistant") && !i.text.trim().is_empty())
        .rev()
        .take(20)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|i| {
            let role = if i.kind == "user" { "User" } else { "Assistant" };
            let text = if i.text.chars().count() > 2000 {
                format!("{}…", i.text.chars().take(2000).collect::<String>())
            } else {
                i.text.clone()
            };
            format!("{role}: {text}")
        })
        .collect();
    if turns.is_empty() {
        return None;
    }
    Some(format!(
        "The server restarted, so you are continuing an earlier conversation. Here is what was said before:\n\n{}\n\nContinue from the user's next message below.",
        turns.join("\n\n")
    ))
}

fn safe_session_id(id: &str) -> bool {
    !id.is_empty() && !id.starts_with("chat:") && id.len() <= 200 && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
}

/// Prepare Claude CLI start args for resuming `native`, removing any older `--resume` / `--fork-session`.
fn claude_resume_args(base: &crate::acp::AcpStartArgs, native: Option<&str>) -> crate::acp::AcpStartArgs {
    let mut start = base.clone();
    if let Some(raw) = &mut start.raw_args {
        if let Some(id) = native.filter(|s| safe_session_id(s)) {
            if !raw.contains("--resume") {
                raw.push_str(&format!(" --resume {id}"));
            }
        }
        return start;
    }
    let mut cleaned = Vec::with_capacity(start.args.len() + 2);
    let mut i = 0;
    while i < start.args.len() {
        match start.args[i].as_str() {
            "--resume" | "-r" => {
                i += 2;
            }
            "--fork-session" => {
                i += 1;
            }
            _ => {
                cleaned.push(start.args[i].clone());
                i += 1;
            }
        }
    }
    if let Some(id) = native.filter(|s| safe_session_id(s)) {
        cleaned.push("--resume".into());
        cleaned.push(id.to_string());
    }
    start.args = cleaned;
    start
}

/// Restart a saved chat's agent process after a server restart, claiming it as `busy`.
fn resume_saved(workspace: &Path, chat: &str, saved: Saved) -> Result<u32, String> {
    let launch = saved.launch.ok_or("This chat is not running on the server.")?;
    let real_native = safe_session_id(&saved.native).then_some(saved.native.as_str());
    let cwd = launch.start.cwd.clone();
    let (id, native, brief, started) = match launch.kind {
        Kind::Claude => {
            // Claude only writes a resumable session after at least one turn completed.
            let resume_id = if launch.started { real_native } else { None };
            let start = claude_resume_args(&launch.start, resume_id);
            let id = acp_bridge::spawn_process(workspace, start)?.id;
            let _ = write_claude(id, &json!({
                "type": "control_request",
                "request_id": format!("resume-init-{}", uuid::Uuid::new_v4()),
                "request": { "subtype": "initialize" },
            }));
            let brief = if resume_id.is_some() { None } else { launch.brief.clone().or_else(|| transcript_brief(&saved.items)) };
            (id, resume_id.map(str::to_string), brief, launch.started && resume_id.is_some())
        }
        Kind::Codex => {
            let id = acp_bridge::spawn_process(workspace, launch.start.clone())?.id;
            let rt = tokio::runtime::Builder::new_current_thread().enable_time().build().map_err(|e| e.to_string())?;
            let mgr = acp_bridge::manager();
            let init_req = mgr.start_request(
                id,
                format!("resume-init-{}", uuid::Uuid::new_v4()),
                "initialize".into(),
                json!({ "clientInfo": { "name": "spacron", "title": "Spacron", "version": env!("CARGO_PKG_VERSION") }, "capabilities": { "experimentalApi": true } }),
            )?;
            if let Err(e) = rt.block_on(init_req.wait()) {
                let _ = mgr.close(id);
                return Err(format!("Could not restart Codex after server reboot: {e}"));
            }
            let _ = mgr.notify(id, "initialized".into(), json!({}));
            let mut resumed_native: Option<String> = None;
            let mut resumed_ok = false;
            if let Some(tid) = real_native {
                if let Ok(req) = mgr.start_request(id, format!("resume-thread-{}", uuid::Uuid::new_v4()), "thread/resume".into(), json!({ "threadId": tid, "cwd": cwd })) {
                    if let Ok(reply) = rt.block_on(req.wait()) {
                        if reply.get("error").is_none() {
                            resumed_native = reply["result"]["thread"]["id"].as_str().map(str::to_string).or_else(|| Some(tid.to_string()));
                            resumed_ok = true;
                        }
                    }
                }
            }
            if resumed_native.is_none() {
                let req = mgr.start_request(id, format!("resume-start-{}", uuid::Uuid::new_v4()), "thread/start".into(), json!({ "cwd": cwd }))?;
                let reply = match rt.block_on(req.wait()) {
                    Ok(r) if r.get("error").is_none() => r,
                    Ok(r) => {
                        let _ = mgr.close(id);
                        return Err(format!("Could not restart Codex thread: {}", text_of(&r["error"], "message")));
                    }
                    Err(e) => {
                        let _ = mgr.close(id);
                        return Err(format!("Could not restart Codex thread: {e}"));
                    }
                };
                resumed_native = reply["result"]["thread"]["id"].as_str().map(str::to_string);
            }
            let brief = if resumed_ok { None } else { launch.brief.clone().or_else(|| transcript_brief(&saved.items)) };
            (id, resumed_native, brief, resumed_ok)
        }
        Kind::Acp => {
            let id = acp_bridge::spawn_process(workspace, launch.start.clone())?.id;
            let rt = tokio::runtime::Builder::new_current_thread().enable_time().build().map_err(|e| e.to_string())?;
            let mgr = acp_bridge::manager();
            let init_req = mgr.start_request(
                id,
                format!("resume-init-{}", uuid::Uuid::new_v4()),
                "initialize".into(),
                json!({ "protocolVersion": 1, "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false } }),
            )?;
            if let Err(e) = rt.block_on(init_req.wait()) {
                let _ = mgr.close(id);
                return Err(format!("Could not restart agent after server reboot: {e}"));
            }
            let mut resumed_native: Option<String> = None;
            let mut resumed_ok = false;
            if let Some(sid) = real_native {
                if let Ok(req) = mgr.start_request(id, format!("resume-load-{}", uuid::Uuid::new_v4()), "session/load".into(), json!({ "sessionId": sid, "cwd": cwd, "mcpServers": [] })) {
                    if let Ok(reply) = rt.block_on(req.wait()) {
                        if reply.get("error").is_none() {
                            resumed_native = reply["result"]["sessionId"].as_str().map(str::to_string).or_else(|| Some(sid.to_string()));
                            resumed_ok = true;
                        }
                    }
                }
            }
            if resumed_native.is_none() {
                let req = mgr.start_request(id, format!("resume-new-{}", uuid::Uuid::new_v4()), "session/new".into(), json!({ "cwd": cwd, "mcpServers": [] }))?;
                let reply = match rt.block_on(req.wait()) {
                    Ok(r) if r.get("error").is_none() => r,
                    Ok(r) => {
                        let _ = mgr.close(id);
                        return Err(format!("Could not restart agent session: {}", text_of(&r["error"], "message")));
                    }
                    Err(e) => {
                        let _ = mgr.close(id);
                        return Err(format!("Could not restart agent session: {e}"));
                    }
                };
                resumed_native = reply["result"]["sessionId"].as_str().map(str::to_string);
            }
            let brief = if resumed_ok { None } else { launch.brief.clone().or_else(|| transcript_brief(&saved.items)) };
            (id, resumed_native, brief, resumed_ok)
        }
    };
    let mut all = hosts();
    let host = all.entry(id).or_insert_with(|| Host::new(workspace));
    host.kind = Some(launch.kind);
    host.native = native;
    host.chat = Some(chat.to_string());
    host.access = launch.access;
    host.auto_read = launch.auto_read;
    host.turn_params = launch.turn_params;
    host.items = saved.items;
    host.start = Some(launch.start);
    host.brief = brief;
    host.started = started;
    host.phone_turns = true;
    host.busy = true;
    save(host);
    Ok(id)
}

/// Send a phone message straight to the agent, or hold it for the next turn.
/// If the server restarted since the chat was last active, restarts and resumes
/// the agent automatically from its saved launch info.
pub(super) fn send(workspace: &Path, chat: &str, text: &str) -> Result<(), String> {
    let live_id = {
        let mut all = hosts();
        if let Some(id) = find(&all, workspace, chat) {
            let host = all.get_mut(&id).expect("found above");
            if host.busy {
                if host.waiting.len() >= MAX_WAITING {
                    return Err("Too many messages are waiting for this agent.".into());
                }
                host.waiting.push_back(text.to_string());
                return Ok(());
            }
            // Claimed under the lock, so two messages cannot both start a turn.
            host.busy = true;
            Some(id)
        } else {
            None
        }
    };
    let id = match live_id {
        Some(id) => id,
        None => {
            let saved = saved_for_chat(workspace, chat)
                .filter(|s| s.can_resume())
                .ok_or("This chat is not running on the server.")?;
            let key = (workspace.to_path_buf(), chat.to_string());
            {
                let mut set = resuming_set().lock().unwrap_or_else(|e| e.into_inner());
                if !set.insert(key.clone()) {
                    return Err("This agent is restarting right now. Try again in a moment.".into());
                }
            }
            let _guard = ResumeGuard(key.0, key.1);
            // Another thread may have finished resuming while we checked.
            let existing = {
                let mut all = hosts();
                find(&all, workspace, chat).map(|id| {
                    let host = all.get_mut(&id).expect("found above");
                    if host.busy {
                        if host.waiting.len() < MAX_WAITING {
                            host.waiting.push_back(text.to_string());
                            return Ok(None);
                        }
                        return Err("Too many messages are waiting for this agent.".to_string());
                    }
                    host.busy = true;
                    Ok(Some(id))
                })
            };
            match existing {
                Some(Ok(None)) => return Ok(()),
                Some(Ok(Some(id))) => id,
                Some(Err(e)) => return Err(e),
                None => resume_saved(workspace, chat, saved)?,
            }
        }
    };
    start_turn(id, text)
}

fn start_turn(id: u32, text: &str) -> Result<(), String> {
    let message_id = uuid::Uuid::new_v4().to_string();
    let item_id = format!("user-{message_id}");
    let (workspace, kind, native, mut turn, brief) = {
        let mut all = hosts();
        let host = all.get_mut(&id).ok_or("This chat is no longer running on the server.")?;
        host.open_text = None;
        // As on the desktop: nothing may come before a slash command.
        let brief = if text.starts_with('/') { None } else { host.brief.take() };
        (host.workspace.clone(), host.kind, host.native.clone().unwrap_or_default(), host.turn_params.clone(), brief)
    };
    let wire = match &brief {
        Some(brief) => format!("{brief}\n\n{text}"),
        None => text.to_string(),
    };
    let request = match kind {
        Some(Kind::Claude) => {
            write_claude(id, &json!({
                "type": "user", "uuid": message_id,
                "message": { "role": "user", "content": [{ "type": "text", "text": wire }] },
            }))
            .map(|_| None)
        }
        Some(Kind::Codex) => {
            turn.insert("threadId".into(), json!(native));
            turn.insert("input".into(), json!([{ "type": "text", "text": wire, "text_elements": [] }]));
            acp_bridge::manager().start_request(id, format!("phone-{message_id}"), "turn/start".into(), Value::Object(turn)).map(Some)
        }
        Some(Kind::Acp) => {
            let params = json!({ "sessionId": native, "prompt": [{ "type": "text", "text": wire }] });
            acp_bridge::manager().start_request(id, format!("phone-{message_id}"), "session/prompt".into(), params).map(Some)
        }
        None => Err("This agent can only be used from Spacron on your computer.".into()),
    };
    let request = match request {
        Ok(r) => r,
        Err(e) => {
            if let Some(host) = hosts().get_mut(&id) {
                host.busy = false;
                host.brief = brief;
            }
            return Err(e);
        }
    };
    let seq = acp_bridge::broadcast(&workspace, &format!("acp://{id}/server"), json!({ "type": "user", "id": item_id, "text": text, "briefed": brief.is_some() })).unwrap_or(0);
    if let Some(host) = hosts().get_mut(&id) {
        host.phone_turns = true;
        host.briefed |= brief.is_some();
        // A slash command is not a conversation yet: the brief can still come.
        host.started |= brief.is_some() || !text.starts_with('/');
        host.upsert(&item_id, "user", text, None, seq);
        save(host);
    }
    super::phone_gateway::chats_changed();
    if let Some(request) = request {
        let whole_turn = kind == Some(Kind::Acp);
        std::thread::spawn(move || {
            let Ok(rt) = tokio::runtime::Builder::new_current_thread().enable_time().build() else { return };
            let error = match rt.block_on(request.wait()) {
                Ok(reply) => reply.get("error").map(|e| text_of(e, "message").to_string()),
                Err(e) => Some(e),
            };
            if let Some(why) = &error {
                let seq = acp_bridge::latest_seq(&workspace);
                if let Some(host) = hosts().get_mut(&id) {
                    let notice = host.next_id();
                    host.upsert(&notice, "notice", if why.is_empty() { "The agent could not start this turn." } else { why }, None, seq);
                }
            }
            if whole_turn || error.is_some() {
                turn_ended(id);
            }
        });
    }
    Ok(())
}

/// A turn is over: tell the desktop, then start the next waiting message.
fn turn_ended(id: u32) {
    let (workspace, next) = {
        let mut all = hosts();
        let Some(host) = all.get_mut(&id) else { return };
        host.end_turn();
        let next = host.waiting.pop_front();
        host.busy = next.is_some();
        save(host);
        (host.workspace.clone(), next)
    };
    acp_bridge::broadcast(&workspace, &format!("acp://{id}/server"), json!({ "type": "idle" }));
    super::phone_gateway::chats_changed();
    if let Some(text) = next {
        if let Err(e) = start_turn(id, &text) {
            eprintln!("spacron-server: a waiting phone message could not be sent: {e}");
            let chat = hosts().get(&id).and_then(|h| h.chat.clone());
            if let Some(chat) = chat {
                let _ = super::phone_gateway::queue_message(&workspace, &chat, &text);
            }
        }
    }
}

pub(super) fn stop(workspace: &Path, chat: &str) -> Result<(), String> {
    let (id, kind, native, turn, asks) = {
        let mut all = hosts();
        let id = find(&all, workspace, chat).ok_or("This chat is not running on the server.")?;
        let host = all.get_mut(&id).expect("found above");
        if !host.busy {
            return Ok(());
        }
        let asks: Vec<Value> = host.asks.iter().map(|a| a.request_id.clone()).collect();
        (id, host.kind, host.native.clone().unwrap_or_default(), host.turn_id.clone(), asks)
    };
    match kind {
        Some(Kind::Claude) => write_claude(id, &json!({
            "type": "control_request", "request_id": format!("phone-{}", uuid::Uuid::new_v4()), "request": { "subtype": "interrupt" },
        })),
        Some(Kind::Codex) => {
            let turn = turn.ok_or("This turn has only just started. Try again in a moment.")?;
            let request = acp_bridge::manager().start_request(id, format!("phone-{}", uuid::Uuid::new_v4()), "turn/interrupt".into(), json!({ "threadId": native, "turnId": turn }))?;
            std::thread::spawn(move || {
                if let Ok(rt) = tokio::runtime::Builder::new_current_thread().enable_time().build() {
                    let _ = rt.block_on(request.wait());
                }
            });
            Ok(())
        }
        Some(Kind::Acp) => {
            acp_bridge::manager().notify(id, "session/cancel".into(), json!({ "sessionId": native }))?;
            // The protocol wants every open permission request cancelled too.
            for ask in asks {
                let _ = settle(id, &ask, Reply::Cancel);
            }
            Ok(())
        }
        None => Err("This agent can only be stopped from Spacron on your computer.".into()),
    }
}

fn ask_key(id: u32, ask: &Ask) -> String {
    json!([id, ask.request_id, ask.questions]).to_string()
}

pub(super) fn answer(workspace: &Path, chat: &str, params: &Value) -> Result<(), String> {
    let (id, request_id) = {
        let all = hosts();
        let id = find(&all, workspace, chat).ok_or("This question is no longer active.")?;
        let ask = all[&id].asks.iter().find(|a| ask_key(id, a) == text_of(params, "key")).ok_or("This question has changed. Refresh the chat.")?;
        (id, ask.request_id.clone())
    };
    settle(id, &request_id, Reply::Answers(params["answers"].as_array().cloned().unwrap_or_default()))
}

// ── what the phone sees ─────────────────────────────────────────────────────

pub(super) struct View {
    pub items: Vec<Item>,
    pub running: bool,
    /// Not currently running (e.g. after a server restart), but can restart automatically on the next message.
    pub resumable: bool,
    pub busy: bool,
    pub ask: Option<Value>,
    /// Waiting for something only the desktop can answer.
    pub needs_desktop: bool,
    pub waiting: Vec<String>,
}

pub(super) fn view(workspace: &Path, chat: &str) -> Option<View> {
    {
        let all = hosts();
        if let Some(id) = find(&all, workspace, chat) {
            let host = &all[&id];
            let ask = host.asks.iter().find(|a| !a.questions.is_empty());
            return Some(View {
                items: host.items.clone(),
                running: true,
                resumable: false,
                busy: host.busy,
                ask: ask.map(|a| json!({ "key": ask_key(id, a), "requestId": a.request_id, "questions": a.questions })),
                needs_desktop: ask.is_none() && !host.asks.is_empty(),
                waiting: host.waiting.iter().cloned().collect(),
            });
        }
    }
    let saved = saved_for_chat(workspace, chat)?;
    let resumable = saved.can_resume();
    Some(View { items: saved.items, running: false, resumable, busy: false, ask: None, needs_desktop: false, waiting: Vec::new() })
}

/// Add what happened after the desktop's last snapshot (`seq`) to its messages.
/// A message the snapshot caught half-written is replaced, not repeated.
pub(super) fn overlay(messages: &mut Vec<Value>, items: &[Item], seq: u64, with_steps: bool) {
    let last_user = items.iter().rposition(|i| i.kind == "user").unwrap_or(0);
    for (at, item) in items.iter().enumerate().filter(|(_, i)| i.seq > seq) {
        let row = match item.kind.as_str() {
            "tool" if with_steps && at >= last_user => {
                json!({ "id": item.id, "kind": "activity", "text": item.text, "status": item.status, "at": item.at })
            }
            "tool" => continue,
            "notice" => json!({ "id": item.id, "kind": "divider", "text": item.text }),
            kind => json!({ "id": item.id, "kind": kind, "text": item.text, "at": item.at }),
        };
        let same = messages.iter().rposition(|m| m["id"] == item.id.as_str()).or_else(|| {
            if item.first > seq {
                return None;
            }
            let last = messages.iter().rposition(|m| m["kind"] == item.kind.as_str())?;
            let known = text_of(&messages[last], "text").trim_end_matches('…').trim();
            (!known.is_empty() && item.text.trim().starts_with(known)).then_some(last)
        });
        match same {
            Some(i) => {
                messages[i]["text"] = row["text"].clone();
                if row.get("status").is_some() {
                    messages[i]["status"] = row["status"].clone();
                }
            }
            None => messages.push(row),
        }
    }
}

// ── the desktop's side ──────────────────────────────────────────────────────

/// Which chat each agent process belongs to, sent with every snapshot.
pub(super) fn bind(workspace: &Path, bindings: &Value) {
    let mut all = hosts();
    for b in bindings.as_array().into_iter().flatten() {
        let Some(id) = b.get("acpId").and_then(Value::as_u64) else { continue };
        let Some(host) = all.get_mut(&(id as u32)).filter(|h| h.workspace == workspace) else { continue };
        let chat = text_of(b, "chatId");
        if !chat.is_empty() && host.chat.as_deref() != Some(chat) {
            host.chat = Some(chat.to_string());
            save(host);
        }
        host.access = text_of(b, "access").to_string();
        host.auto_read = b["autoRead"] == true;
        if host.kind.is_none() && text_of(b, "provider") == "claude" {
            host.kind = Some(Kind::Claude);
        }
        if !host.started {
            host.brief = Some(text_of(b, "brief").to_string()).filter(|t| !t.is_empty());
        }
        if host.start.is_some() && host.kind.is_some() {
            save(host);
        }
    }
}

/// `acp_takeover`: a desktop that was quit opens this chat again. The process
/// left here is ended first, unless it is in the middle of a turn.
pub(super) fn takeover(workspace: &Path, args: &Value) -> Result<Value, String> {
    let (native, chat) = (text_of(args, "nativeId"), text_of(args, "chatId"));
    if native.is_empty() && chat.is_empty() {
        return Err("acp_takeover needs nativeId or chatId".into());
    }
    let mut all = hosts();
    let ids: Vec<u32> = all
        .iter()
        .filter(|(_, h)| h.workspace == workspace && ((!native.is_empty() && h.native.as_deref() == Some(native)) || (!chat.is_empty() && h.chat.as_deref() == Some(chat))))
        .map(|(id, _)| *id)
        .collect();
    if ids.is_empty() {
        drop(all);
        let saved = if native.is_empty() { saved_for_chat(workspace, chat) } else { read_saved(workspace, native) };
        let items = saved.map(|s| s.items).unwrap_or_default();
        return Ok(json!({ "state": "none", "items": items }));
    }
    if let Some(host) = ids.iter().filter_map(|id| all.get(id)).find(|h| h.busy && h.asks.is_empty()) {
        return Ok(json!({ "state": "busy", "items": host.items }));
    }
    let mut items = Vec::new();
    let mut unanswered = false;
    let mut briefed = false;
    // The conversation a phone began, which the desktop has never heard of.
    let mut begun = None;
    let mut waiting = Vec::new();
    for id in &ids {
        if let Some(host) = all.remove(id) {
            save(&host);
            unanswered |= !host.asks.is_empty();
            briefed |= host.briefed;
            if host.phone_turns {
                begun = host.native.clone().or(begun);
            }
            waiting.extend(host.waiting);
            items.extend(host.items);
        }
    }
    drop(all);
    for id in ids {
        let _ = acp_bridge::manager().close(id);
    }
    if !chat.is_empty() {
        for text in waiting {
            let _ = super::phone_gateway::queue_message(workspace, chat, &text);
        }
    }
    Ok(json!({ "state": "closed", "items": items, "unanswered": unanswered, "briefed": briefed, "nativeId": begun }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Process ids no real agent in this test run will be given.
    fn fresh_id() -> u32 {
        static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(900_000);
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    }

    fn claude(ws: &Path, chat: &str) -> u32 {
        let id = fresh_id();
        note_out(ws, "acp_write_raw", &json!({ "id": id, "text": "{\"type\":\"user\",\"uuid\":\"u1\"}\n" }));
        note_in(ws, &format!("acp://{id}/notification"), &json!({ "type": "system", "session_id": format!("n-{id}") }), 1);
        bind(ws, &json!([{ "acpId": id, "chatId": chat, "access": "ask" }]));
        id
    }

    #[test]
    fn learns_a_claude_chat_and_its_question_from_the_traffic() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path();
        let id = claude(ws, "c1");
        let event = format!("acp://{id}/notification");
        note_in(ws, &event, &json!({ "type": "assistant", "uuid": "a1", "message": { "content": [{ "type": "text", "text": "Hello" }] } }), 2);
        note_in(ws, &event, &json!({ "type": "control_request", "request_id": "r1", "request": { "subtype": "can_use_tool", "tool_name": "Bash", "input": { "command": "ls" } } }), 3);
        let v = view(ws, "c1").unwrap();
        assert!(v.busy && v.running);
        assert_eq!(v.items[0].text, "Hello");
        assert_eq!(v.ask.as_ref().unwrap()["requestId"], "r1");
        assert!(v.ask.unwrap()["questions"][0]["text"].as_str().unwrap().contains("ls"));
        // The desktop answers it: the card goes, and the answer goes through.
        let reply = json!({ "id": id, "text": "{\"type\":\"control_response\",\"response\":{\"request_id\":\"r1\"}}\n" });
        assert!(note_out(ws, "acp_write_raw", &reply));
        assert!(view(ws, "c1").unwrap().ask.is_none());
        // Had the server answered first, the desktop's copy is dropped.
        hosts().get_mut(&id).unwrap().answered.insert("r1".into());
        assert!(!note_out(ws, "acp_write_raw", &reply));
    }

    #[test]
    fn a_message_during_a_turn_waits_and_other_chats_are_not_reachable() {
        let dir = tempfile::tempdir().unwrap();
        claude(dir.path(), "c1");
        send(dir.path(), "c1", "next").unwrap();
        assert_eq!(view(dir.path(), "c1").unwrap().waiting, vec!["next"]);
        assert!(send(dir.path(), "c2", "hi").is_err());
        assert!(!can_reach(tempfile::tempdir().unwrap().path(), "c1"));
    }

    #[test]
    fn a_moved_chat_is_reachable_before_its_first_message_and_carries_its_brief() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path();
        let id = fresh_id();
        note_out(ws, "acp_write_raw", &json!({ "id": id, "text": "{\"type\":\"control_request\"}\n" }));
        let binding = json!([{ "acpId": id, "chatId": "m1", "access": "ask", "provider": "claude", "brief": "earlier" }]);
        bind(ws, &binding);
        assert!(can_reach(ws, "m1"));
        // The process is not real, so the send fails, and the brief is kept.
        assert!(send(ws, "m1", "go on").is_err());
        assert_eq!(hosts()[&id].brief.as_deref(), Some("earlier"));
        // The desktop sends first: its message carried the brief, and a snapshot
        // made just before that does not bring it back.
        note_out(ws, "acp_write_raw", &json!({ "id": id, "text": "{\"type\":\"user\"}\n" }));
        bind(ws, &binding);
        assert!(hosts()[&id].brief.is_none());
    }

    #[test]
    fn takeover_by_chat_names_the_conversation_a_phone_began() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path();
        let id = claude(ws, "m2");
        {
            let mut all = hosts();
            let host = all.get_mut(&id).unwrap();
            (host.busy, host.briefed, host.phone_turns) = (false, true, true);
        }
        let reply = takeover(ws, &json!({ "chatId": "m2" })).unwrap();
        assert_eq!((&reply["state"], &reply["briefed"]), (&json!("closed"), &json!(true)));
        assert_eq!(reply["nativeId"], json!(format!("n-{id}")));
        assert_eq!(takeover(ws, &json!({ "chatId": "m2" })).unwrap()["state"], "none");
        assert!(takeover(ws, &json!({})).is_err());
    }

    #[test]
    fn access_decides_what_runs_unasked_and_never_answers_a_question() {
        let mut host = Host::new(Path::new("/w"));
        let tool = |name: &str| claude_ask(&json!({ "request_id": "r", "request": { "tool_name": name, "input": {} } }));
        assert!(!host.allowed_by_access(&tool("Read")));
        host.access = "auto".into();
        assert!(host.allowed_by_access(&tool("Edit")));
        assert!(!host.allowed_by_access(&tool("Bash")));
        host.access = "full-access".into();
        assert!(host.allowed_by_access(&tool("Bash")));
        let asked = claude_ask(&json!({ "request_id": "r", "request": { "tool_name": "AskUserQuestion", "input": { "questions": [{ "question": "Which?", "options": [{ "label": "A" }] }] } } }));
        assert!(!host.allowed_by_access(&asked));
    }

    #[test]
    fn answers_take_each_protocols_own_shape() {
        let pick = |id: &str| Reply::Answers(vec![json!({ "optionIds": [id], "other": "" })]);
        let codex = read_request(&json!({ "requestId": 4, "method": "item/commandExecution/requestApproval", "params": { "command": "ls" } }));
        assert_eq!(build_answer(&codex, &pick("acceptForSession")).unwrap(), json!({ "decision": "acceptForSession" }));
        assert!(build_answer(&codex, &pick("made-up")).is_err());
        assert!(build_answer(&codex, &Reply::Answers(vec![])).is_err());

        let acp = read_request(&json!({ "requestId": 5, "method": "session/request_permission", "params": { "options": [
            { "optionId": "yes", "name": "Yes", "kind": "allow_once" }, { "optionId": "no", "name": "No", "kind": "reject_once" }] } }));
        assert_eq!(build_answer(&acp, &pick("no")).unwrap()["outcome"]["optionId"], "no");
        assert_eq!(build_answer(&acp, &Reply::Accept).unwrap()["outcome"]["optionId"], "yes");
        assert_eq!(build_answer(&acp, &Reply::Cancel).unwrap()["outcome"]["outcome"], "cancelled");

        let asked = claude_ask(&json!({ "request_id": "r", "request": { "tool_name": "AskUserQuestion", "input": { "questions": [{ "question": "Which?", "options": [{ "label": "A" }, { "label": "B" }] }] } } }));
        let sent = build_answer(&asked, &pick("1")).unwrap();
        assert_eq!(sent["updatedInput"]["answers"]["Which?"], "B");

        let secret = read_request(&json!({ "requestId": 6, "method": "item/tool/requestUserInput", "params": { "questions": [{ "id": "q", "question": "Key?", "isSecret": true }] } }));
        assert!(build_answer(&secret, &pick("0")).is_err());
    }

    #[test]
    fn overlay_finishes_a_half_written_message_and_adds_the_rest() {
        let item = |id: &str, kind: &str, text: &str, first, seq| Item { id: id.into(), kind: kind.into(), text: text.into(), status: None, at: 0, first, seq };
        let items = vec![item("a", "assistant", "old", 1, 2), item("b", "assistant", "Half done now", 4, 9), item("c", "user", "go on", 10, 10), item("t", "tool", "shell: ls", 11, 11)];
        let start = || vec![json!({ "id": "x", "kind": "assistant", "text": "old" }), json!({ "id": "local", "kind": "assistant", "text": "Half" })];
        let mut read_only = start();
        overlay(&mut read_only, &items, 5, false);
        let texts: Vec<&str> = read_only.iter().map(|m| m["text"].as_str().unwrap()).collect();
        assert_eq!(texts, ["old", "Half done now", "go on"]);
        let mut control = start();
        overlay(&mut control, &items, 5, true);
        assert_eq!(control.last().unwrap()["kind"], "activity");
    }

    #[test]
    fn takeover_waits_for_a_turn_and_the_transcript_outlives_the_process() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path();
        let id = claude(ws, "c1");
        let native = format!("n-{id}");
        let event = format!("acp://{id}/notification");
        note_in(ws, &event, &json!({ "type": "assistant", "uuid": "a1", "message": { "content": [{ "type": "text", "text": "Done" }] } }), 2);
        let ask = json!({ "nativeId": native, "chatId": "c1" });
        assert_eq!(takeover(ws, &ask).unwrap()["state"], "busy");
        note_in(ws, &event, &json!({ "type": "result", "subtype": "success" }), 3);
        let taken = takeover(ws, &ask).unwrap();
        assert_eq!(taken["state"], "closed");
        assert_eq!(taken["items"][0]["text"], "Done");
        // As after a restart: nothing runs, but the words are still here.
        assert_eq!(takeover(ws, &ask).unwrap()["state"], "none");
        let v = view(ws, "c1").unwrap();
        assert!(!v.running);
        assert_eq!(v.items[0].text, "Done");
    }

    #[test]
    fn claude_resume_args_replaces_old_resume_and_fork_flags() {
        let base = crate::acp::AcpStartArgs {
            command: "claude".into(),
            args: vec!["-p".into(), "--resume".into(), "old-id".into(), "--fork-session".into(), "--verbose".into()],
            cwd: "/ws".into(),
            env: HashMap::new(),
            raw_args: None,
        };
        let next = claude_resume_args(&base, Some("new-id"));
        assert_eq!(next.args, vec!["-p", "--verbose", "--resume", "new-id"]);
        let fresh = claude_resume_args(&base, None);
        assert_eq!(fresh.args, vec!["-p", "--verbose"]);
    }

    #[test]
    fn saved_launch_allows_phone_auto_resume_after_server_restart() {
        let dir = tempfile::tempdir().unwrap();
        let ws = crate::commands::clean_path_buf(std::fs::canonicalize(dir.path()).unwrap());
        let id = fresh_id();
        // A tiny process that stays alive reading stdin (mocking a Claude CLI process).
        let (command, args) = if cfg!(windows) {
            ("cmd".to_string(), vec!["/c".to_string(), "more".to_string()])
        } else {
            ("cat".to_string(), vec![])
        };
        let start = crate::acp::AcpStartArgs {
            command,
            args,
            cwd: ws.to_string_lossy().to_string(),
            env: HashMap::new(),
            raw_args: None,
        };
        note_start(&ws, id, &start);
        note_out(&ws, "acp_write_raw", &json!({ "id": id, "text": "{\"type\":\"user\",\"uuid\":\"u1\"}\n" }));
        note_in(&ws, &format!("acp://{id}/notification"), &json!({ "type": "system", "session_id": "sess-restart-1" }), 1);
        note_in(&ws, &format!("acp://{id}/notification"), &json!({ "type": "assistant", "uuid": "a1", "message": { "content": [{ "type": "text", "text": "Before reboot" }] } }), 2);
        note_in(&ws, &format!("acp://{id}/notification"), &json!({ "type": "result", "subtype": "success" }), 3);
        bind(&ws, &json!([{ "acpId": id, "chatId": "reboot-chat", "access": "ask", "provider": "claude" }]));

        // Simulate a server restart: every live host disappears from memory.
        hosts().remove(&id);
        assert!(can_reach(&ws, "reboot-chat"));
        let before = view(&ws, "reboot-chat").unwrap();
        assert!(!before.running && before.resumable);
        assert_eq!(before.items[0].text, "Before reboot");

        // Sending a phone message automatically respawns the agent and delivers the turn.
        // Note: `cmd /c more` ignores unknown flags? Use `findstr` or avoid `--resume` by setting `started: false`?
        // With `started: true`, `--resume sess-restart-1` is passed to `cmd /c more`, which is fine on `cat` but on
        // Windows `cmd /c` passes extra args to `more` which may reject `--resume`. Test fresh-brief restart on Windows!
        let mut saved = saved_for_chat(&ws, "reboot-chat").unwrap();
        saved.launch.as_mut().unwrap().started = false;
        let path = saved_file(&ws, &saved.native);
        std::fs::write(&path, serde_json::to_string(&saved).unwrap()).unwrap();

        send(&ws, "reboot-chat", "Continue after reboot").unwrap();
        let after = view(&ws, "reboot-chat").unwrap();
        assert!(after.running && after.busy);
        assert!(after.items.iter().any(|i| i.kind == "user" && i.text == "Continue after reboot"));

        // Clean up the spawned mock process.
        let live_id = find(&hosts(), &ws, "reboot-chat").unwrap();
        hosts().remove(&live_id);
        let _ = acp_bridge::manager().close(live_id);
    }
}
