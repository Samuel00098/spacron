//! Chats for paired phones, served by the box.
//!
//! The phone normally talks to the desktop app. With the laptop closed that
//! link is gone, so a phone can also dial this server on `/phone`. It never
//! holds the server's own token: each phone gets one of its own, stored here
//! only as a SHA-256 hash, and the desktop can revoke it.
//!
//! The box does not own chat titles, projects or rendered messages (the desktop
//! does), so the desktop publishes a snapshot (`phone_publish`) while it is
//! connected. After that the phone sees the assistant text the agents on the box
//! keep producing (the `tail`), so a turn that was running when the laptop closed
//! stays visible.
//!
//! By default nothing a phone sends reaches an agent here: messages wait in an
//! outbox for the desktop. A phone the desktop gave `control` may also send, stop
//! and answer directly (see `chat_host`), but only over an encrypted path.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        ConnectInfo, Extension, State,
    },
    http::{header::SEC_WEBSOCKET_PROTOCOL, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use futures_util::{sink::SinkExt, stream::StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::mpsc::UnboundedSender;

use super::{acp_bridge, chat_host, ct_eq, ServerState, FAILED_AUTH_DELAY, TOKEN_PROTO_PREFIX, WS_SUBPROTOCOL};

/// Most chats and messages per chat a snapshot may carry, so one publish cannot
/// grow the file without bound.
const MAX_CHATS: usize = 200;
const MAX_MESSAGES: usize = 2000;
/// Largest `events.since` answer.
const MAX_TAIL: usize = 500;

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Device {
    id: String,
    name: String,
    /// Hex SHA-256 of the token; the token itself is shown once, at creation.
    hash: String,
    created: u64,
    /// May drive agents on this server while the desktop is away.
    #[serde(default)]
    control: bool,
}

/// Marks requests that arrived over this server's own TLS.
#[derive(Clone, Copy)]
pub(super) struct Encrypted;

fn dir(workspace: &Path) -> PathBuf {
    workspace.join(".spacron").join("phone")
}

fn devices_file(workspace: &Path) -> PathBuf {
    dir(workspace).join("devices.json")
}

fn snapshot_file(workspace: &Path) -> PathBuf {
    dir(workspace).join("snapshot.json")
}

fn outbox_file(workspace: &Path) -> PathBuf {
    dir(workspace).join("outbox.json")
}

const MAX_OUTBOX: usize = 50;
const MAX_SEND_CHARS: usize = 16_000;

fn read_outbox(workspace: &Path) -> Vec<Value> {
    std::fs::read_to_string(outbox_file(workspace))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

/// A stop request waits in the outbox like a message; the desktop interrupts the chat when it picks it up.
fn queue_stop(workspace: &Path, chat: &str) -> Result<Value, String> {
    if chat.is_empty() {
        return Err("Choose a chat to stop.".into());
    }
    let _g = store_lock().lock();
    let mut items = read_outbox(workspace);
    if items.len() >= MAX_OUTBOX {
        return Err("Too many unsent requests. Open Spacron on your computer to deliver them.".into());
    }
    let key = format!("queued-{}-{}", now_ms(), items.len());
    items.push(json!({ "key": key, "chatId": chat, "stop": true, "at": now_ms() }));
    write_atomic(&outbox_file(workspace), &Value::Array(items).to_string())?;
    drop(_g);
    send_all(&json!({ "event": "chats.changed", "data": { "queued": true } }));
    Ok(json!({ "queued": true, "key": key }))
}

/// A phone message waits here until the desktop picks it up (`phone_outbox_take`).
pub(super) fn queue_message(workspace: &Path, chat: &str, text: &str) -> Result<Value, String> {
    let text = text.trim();
    if chat.is_empty() || text.is_empty() || text.chars().count() > MAX_SEND_CHARS {
        return Err("Enter a message of up to 16,000 characters.".into());
    }
    let _g = store_lock().lock();
    let mut items = read_outbox(workspace);
    if items.len() >= MAX_OUTBOX {
        return Err("Too many unsent messages. Open Spacron on your computer to deliver them.".into());
    }
    let key = format!("queued-{}-{}", now_ms(), items.len());
    items.push(json!({ "key": key, "chatId": chat, "text": text, "at": now_ms() }));
    write_atomic(&outbox_file(workspace), &Value::Array(items).to_string())?;
    drop(_g);
    send_all(&json!({ "event": "chats.changed", "data": { "queued": true } }));
    Ok(json!({ "queued": true, "key": key }))
}

/// Take one request back out of the outbox. `None` once the desktop has it.
fn withdraw(workspace: &Path, key: &Value) -> Option<Value> {
    let _g = store_lock().lock();
    let mut items = read_outbox(workspace);
    let at = items.iter().position(|m| m["key"] == *key)?;
    let item = items.remove(at);
    write_atomic(&outbox_file(workspace), &Value::Array(items).to_string()).ok()?;
    Some(item)
}

/// Hand an outbox request to the agent on this server.
fn deliver(workspace: &Path, item: &Value) -> Result<(), String> {
    let chat = item["chatId"].as_str().unwrap_or_default();
    if item["stop"] == true {
        chat_host::stop(workspace, chat)
    } else {
        chat_host::send(workspace, chat, item["text"].as_str().unwrap_or_default())
    }
}

/// A phone with control: act on the queued request now if no desktop is
/// connected, otherwise only if the desktop does not pick it up. The outbox
/// decides who gets it, so it is never acted on twice.
fn deliver_soon(workspace: &Path, chat: &str, queued: Value) -> Value {
    if !chat_host::can_reach(workspace, chat) {
        return queued;
    }
    let key = queued["key"].clone();
    let workspace = workspace.to_path_buf();
    let act = move || match withdraw(&workspace, &key) {
        Some(item) => match deliver(&workspace, &item) {
            Ok(()) => json!({ "queued": false }),
            Err(e) => {
                // A message goes back to wait for the desktop; a stop is only
                // worth something now.
                if item["stop"] != true {
                    let _ = queue_message(&workspace, item["chatId"].as_str().unwrap_or_default(), item["text"].as_str().unwrap_or_default());
                }
                json!({ "queued": item["stop"] != true, "note": e })
            }
        },
        None => json!({ "queued": false }),
    };
    if !acp_bridge::has_clients() {
        return act();
    }
    acp_bridge::tell_clients("phone://outbox");
    std::thread::spawn(move || {
        std::thread::sleep(chat_host::DESKTOP_GRACE);
        act();
        chats_changed();
    });
    queued
}

fn store_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn load_devices(workspace: &Path) -> Vec<Device> {
    std::fs::read_to_string(devices_file(workspace))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save_devices(workspace: &Path, devices: &[Device]) -> Result<(), String> {
    write_atomic(&devices_file(workspace), &serde_json::to_string(devices).map_err(|e| e.to_string())?)
}

fn write_atomic(path: &Path, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn hash_token(token: &str) -> String {
    Sha256::digest(token.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// The device whose token this is, compared in constant time.
fn find_device(workspace: &Path, token: &str) -> Option<Device> {
    let hash = hash_token(token);
    let _guard = store_lock().lock().ok()?;
    load_devices(workspace).into_iter().find(|d| ct_eq(d.hash.as_bytes(), hash.as_bytes()))
}

// ── live phones ─────────────────────────────────────────────────────────────

struct Live {
    device: String,
    out: UnboundedSender<Message>,
}

fn live() -> &'static Mutex<Vec<Live>> {
    static LIVE: OnceLock<Mutex<Vec<Live>>> = OnceLock::new();
    LIVE.get_or_init(|| Mutex::new(Vec::new()))
}

fn attach(device: &str, out: UnboundedSender<Message>) {
    if let Ok(mut list) = live().lock() {
        list.retain(|l| !l.out.is_closed());
        list.push(Live { device: device.to_string(), out });
    }
}

fn send_all(frame: &Value) {
    let text = frame.to_string();
    if let Ok(mut list) = live().lock() {
        list.retain(|l| l.out.send(Message::Text(text.clone().into())).is_ok());
    }
}

/// Close every live socket of a revoked phone (same code the desktop link uses).
fn drop_device(id: &str) {
    if let Ok(mut list) = live().lock() {
        list.retain(|l| {
            if l.device == id {
                let _ = l.out.send(Message::Close(Some(axum::extract::ws::CloseFrame {
                    code: 4401,
                    reason: "revoked".into(),
                })));
                false
            } else {
                true
            }
        });
    }
}

/// A request from a linked machine came in or was answered.
pub(super) fn links_changed() {
    send_all(&json!({ "event": "links.changed", "data": {} }));
}

/// A chat this server is running changed; phones reload what they show.
pub(super) fn chats_changed() {
    send_all(&json!({ "event": "chats.changed", "data": {} }));
}

/// Called for each journaled assistant-text event.
pub(super) fn push_tail(entry: Value) {
    send_all(&json!({ "event": "chat.tail", "data": entry }));
}

// ── desktop-facing commands (main token) ────────────────────────────────────

/// `phone_device_create`, `phone_device_list`, `phone_device_revoke`, `phone_device_set_control`,
/// `phone_publish`; `None` for any other `phone_*` name.
pub(super) fn invoke(cmd: &str, args: &Value, workspace: &Path) -> Option<Result<Value, String>> {
    Some(match cmd {
        "phone_device_create" => create_device(args, workspace),
        "phone_device_list" => {
            let _g = store_lock().lock();
            let list: Vec<Value> = load_devices(workspace)
                .iter()
                .map(|d| json!({ "id": d.id, "name": d.name, "created": d.created, "control": d.control }))
                .collect();
            Ok(json!({ "devices": list }))
        }
        "phone_device_revoke" => {
            let id = match args.get("id").and_then(|v| v.as_str()) {
                Some(id) => id.to_string(),
                None => return Some(Err("phone_device_revoke needs id".into())),
            };
            let _g = store_lock().lock();
            let mut devices = load_devices(workspace);
            let before = devices.len();
            devices.retain(|d| d.id != id);
            let removed = devices.len() != before;
            if let Err(e) = save_devices(workspace, &devices) {
                return Some(Err(e));
            }
            drop_device(&id);
            Ok(json!({ "revoked": removed }))
        }
        "phone_device_set_control" => set_control(args, workspace),
        "phone_publish" => publish(args, workspace),
        "phone_outbox_take" => {
            let _g = store_lock().lock();
            let items = read_outbox(workspace);
            if !items.is_empty() {
                if let Err(e) = write_atomic(&outbox_file(workspace), "[]") {
                    return Some(Err(e));
                }
            }
            Ok(json!({ "messages": items }))
        }
        _ => return None,
    })
}

fn set_control(args: &Value, workspace: &Path) -> Result<Value, String> {
    let control = args.get("control").and_then(Value::as_bool).ok_or("phone_device_set_control needs control")?;
    let _g = store_lock().lock();
    let mut devices = load_devices(workspace);
    let device = devices.iter_mut().find(|d| args["id"] == d.id.as_str()).ok_or("That phone is no longer paired.")?;
    device.control = control;
    save_devices(workspace, &devices)?;
    drop(_g);
    chats_changed();
    Ok(json!({ "control": control }))
}

fn create_device(args: &Value, workspace: &Path) -> Result<Value, String> {
    let name = args.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
    if name.is_empty() || name.len() > 60 {
        return Err("A phone name of 1-60 characters is required".into());
    }
    // Two v4 UUIDs: 244 random bits, hex so it is a legal subprotocol token.
    let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    let device = Device {
        id: uuid::Uuid::new_v4().simple().to_string(),
        name: name.to_string(),
        hash: hash_token(&token),
        created: now_ms(),
        control: false,
    };
    let _g = store_lock().lock();
    let mut devices = load_devices(workspace);
    devices.push(device.clone());
    save_devices(workspace, &devices)?;
    Ok(json!({ "id": device.id, "name": device.name, "token": token }))
}

fn publish(args: &Value, workspace: &Path) -> Result<Value, String> {
    let mut chats = args.get("chats").and_then(|v| v.as_array()).cloned().ok_or("phone_publish needs chats")?;
    chats.truncate(MAX_CHATS);
    let mut histories = serde_json::Map::new();
    if let Some(map) = args.get("histories").and_then(|v| v.as_object()) {
        for chat in &chats {
            let Some(id) = chat.get("id").and_then(|v| v.as_str()) else { continue };
            if let Some(h) = map.get(id) {
                // Current desktops send a plain list of messages.
                let mut h = if h.is_array() { json!({ "messages": h, "limited": false, "chat": chat }) } else { h.clone() };
                if let Some(msgs) = h.get_mut("messages").and_then(|m| m.as_array_mut()) {
                    if msgs.len() > MAX_MESSAGES {
                        let cut = msgs.len() - MAX_MESSAGES;
                        msgs.drain(..cut);
                    }
                }
                histories.insert(id.to_string(), h);
            }
        }
    }
    // How far the desktop had read when it wrote this; anything later is added
    // from what the server saw itself.
    let latest = acp_bridge::latest_seq(workspace);
    let seq = args.get("seenSeq").and_then(Value::as_u64).map_or(latest, |seen| seen.min(latest));
    chat_host::bind(workspace, args.get("agents").unwrap_or(&Value::Null));
    let snapshot = json!({ "seq": seq, "publishedAt": now_ms(), "chats": chats, "histories": histories });
    {
        let _g = store_lock().lock();
        write_atomic(&snapshot_file(workspace), &snapshot.to_string())?;
    }
    send_all(&json!({ "event": "chats.changed", "data": { "seq": seq } }));
    Ok(json!({ "seq": seq }))
}

// ── the /phone socket ───────────────────────────────────────────────────────

pub(super) async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<Arc<ServerState>>,
    peer: Option<Extension<ConnectInfo<std::net::SocketAddr>>>,
    encrypted: Option<Extension<Encrypted>>,
    headers: HeaderMap,
) -> Response {
    let presented = headers
        .get(SEC_WEBSOCKET_PROTOCOL)
        .and_then(|v| v.to_str().ok())
        .into_iter()
        .flat_map(|s| s.split(','))
        .find_map(|p| p.trim().strip_prefix(TOKEN_PROTO_PREFIX));
    let device = presented.and_then(|t| find_device(&state.workspace, t));
    let Some(device) = device else {
        tokio::time::sleep(FAILED_AUTH_DELAY).await;
        return (StatusCode::UNAUTHORIZED, "invalid or missing token").into_response();
    };
    // Control never crosses a network in the clear.
    let safe = encrypted.is_some() || peer.is_some_and(|Extension(ConnectInfo(addr))| crate::commands::remote_link::is_private_path(addr.ip()));
    ws.protocols([WS_SUBPROTOCOL]).on_upgrade(move |socket| serve(socket, state, device, safe))
}

async fn serve(socket: WebSocket, state: Arc<ServerState>, device: Device, safe: bool) {
    let (mut sender, mut receiver) = socket.split();
    let (out_tx, mut out_rx) = tokio::sync::mpsc::unbounded_channel::<Message>();
    attach(&device.id, out_tx.clone());
    let writer = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            if sender.send(msg).await.is_err() {
                break;
            }
        }
    });
    while let Some(Ok(msg)) = receiver.next().await {
        match msg {
            Message::Text(text) => {
                // A phone revoked while connected is dropped on its next request.
                let Some(current) = load_devices(&state.workspace).into_iter().find(|d| d.id == device.id) else { break };
                let workspace = state.workspace.clone();
                let control = Control { given: current.control, safe };
                let Ok(reply) = tokio::task::spawn_blocking(move || answer_as(text.as_str(), &workspace, control)).await else { break };
                if out_tx.send(Message::Text(reply.to_string().into())).is_err() {
                    break;
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
    writer.abort();
}

/// What this phone may do on this connection.
#[derive(Clone, Copy, Default)]
struct Control {
    given: bool,
    safe: bool,
}

impl Control {
    fn on(self) -> bool {
        self.given && self.safe
    }

    fn describe(self) -> Value {
        json!({ "on": self.on(), "blocked": self.given && !self.safe })
    }
}

/// Without control: what every phone may do.
#[cfg(test)]
fn answer(text: &str, workspace: &Path) -> Value {
    answer_as(text, workspace, Control::default())
}

/// The chat row with what this server knows about it right now.
fn live_chat(workspace: &Path, chat: &Value, control: Control) -> Value {
    let mut chat = chat.clone();
    let Some(view) = chat["id"].as_str().and_then(|id| chat_host::view(workspace, id)) else { return chat };
    if chat.is_object() && (view.running || view.resumable) {
        chat["busy"] = json!(view.busy);
        chat["phase"] = json!(if view.ask.is_some() || view.needs_desktop { "Needs input" } else if view.busy { "Running" } else { "Idle" });
        chat["reachable"] = json!(control.on());
    }
    chat
}

fn history(workspace: &Path, chat: &str, control: Control) -> Value {
    let snapshot = read_snapshot(workspace);
    let mut history = snapshot["histories"].get(chat).cloned().unwrap_or_else(|| json!({ "messages": [], "limited": false, "chat": null }));
    let mut messages = history["messages"].as_array().cloned().unwrap_or_default();
    let known = snapshot["chats"].as_array().is_some_and(|list| list.iter().any(|c| c["id"] == chat));
    let view = if known { chat_host::view(workspace, chat) } else { None };
    if let Some(view) = &view {
        chat_host::overlay(&mut messages, &view.items, snapshot["seq"].as_u64().unwrap_or(0), control.on());
        messages.extend(view.waiting.iter().enumerate().map(|(i, text)| json!({ "id": format!("waiting-{i}"), "kind": "user", "text": text, "queued": true })));
        if view.running {
            // The snapshot's question may be long answered; the live one counts.
            history["ask"] = if control.on() { view.ask.clone().unwrap_or(Value::Null) } else { Value::Null };
            history["needsDesktop"] = json!(view.needs_desktop || (view.ask.is_some() && !control.on()));
        }
    }
    // Messages sent from the phone that the desktop has not picked up yet.
    messages.extend(
        read_outbox(workspace)
            .into_iter()
            .filter(|m| m["chatId"] == chat && m.get("stop").is_none())
            .map(|m| json!({ "id": m["key"], "kind": "user", "text": m["text"], "queued": true })),
    );
    history["messages"] = json!(messages);
    history["chat"] = live_chat(workspace, &history["chat"], control);
    history["control"] = control.describe();
    history
}

fn answer_as(text: &str, workspace: &Path, control: Control) -> Value {
    let req: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(_) => return json!({ "id": null, "error": { "message": "bad message" } }),
    };
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let params = req.get("params").cloned().unwrap_or(Value::Null);
    match req.get("method").and_then(|m| m.as_str()).unwrap_or("") {
        "ping" => json!({ "id": id, "result": { "ok": true, "source": "server", "control": control.describe() } }),
        "chats.list" => {
            let snap = read_snapshot(workspace);
            let chats: Vec<Value> = snap["chats"].as_array().into_iter().flatten().map(|c| live_chat(workspace, c, control)).collect();
            json!({ "id": id, "result": {
                "chats": chats,
                "control": control.describe(),
                "seq": snap.get("seq").cloned().unwrap_or(json!(0)),
                "publishedAt": snap.get("publishedAt").cloned().unwrap_or(Value::Null),
                "source": "server",
            } })
        }
        "chats.history" => {
            let chat = params.get("id").and_then(|v| v.as_str()).unwrap_or("");
            json!({ "id": id, "result": history(workspace, chat, control) })
        }
        "chats.send" => {
            let chat = params.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let text = params.get("text").and_then(|v| v.as_str()).unwrap_or("");
            match queue_message(workspace, chat, text).map(|v| if control.on() { deliver_soon(workspace, chat, v) } else { v }) {
                Ok(v) => json!({ "id": id, "result": v }),
                Err(e) => json!({ "id": id, "error": { "message": e } }),
            }
        }
        "chats.stop" => {
            let chat = params.get("id").and_then(|v| v.as_str()).unwrap_or("");
            match queue_stop(workspace, chat).map(|v| if control.on() { deliver_soon(workspace, chat, v) } else { v }) {
                Ok(v) => json!({ "id": id, "result": v }),
                Err(e) => json!({ "id": id, "error": { "message": e } }),
            }
        }
        "chats.answer" => {
            let chat = params.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let done = if control.on() {
                chat_host::answer(workspace, chat, &params)
            } else {
                Err("This phone may not answer for you here. Allow it in Spacron on your computer, under Settings, Phone.".to_string())
            };
            match done {
                Ok(()) => json!({ "id": id, "result": { "ok": true } }),
                Err(e) => json!({ "id": id, "error": { "message": e } }),
            }
        }
        // What agents on other machines want to start here. Like `chats.answer`,
        // only for a phone that was given control.
        "links.requests" => {
            let waiting = if control.on() { super::links::phone_requests(workspace) } else { Vec::new() };
            json!({ "id": id, "result": { "requests": waiting } })
        }
        "links.answer" => {
            let done = if control.on() {
                super::links::phone_answer(workspace, &params)
            } else {
                Err("This phone may not answer for you here. Allow it in Spacron on your computer, under Settings, Phone.".to_string())
            };
            match done {
                Ok(v) => json!({ "id": id, "result": v }),
                Err(e) => json!({ "id": id, "error": { "message": e } }),
            }
        }
        "events.since" => {
            let after = params.get("after").and_then(|v| v.as_u64()).unwrap_or(0);
            let mut events = acp_bridge::tail_since(workspace, after);
            if events.len() > MAX_TAIL {
                let cut = events.len() - MAX_TAIL;
                events.drain(..cut);
            }
            json!({ "id": id, "result": { "events": events } })
        }
        other => json!({ "id": id, "error": { "message": format!("unsupported method: {other}") } }),
    }
}

fn read_snapshot(workspace: &Path) -> Value {
    std::fs::read_to_string(snapshot_file(workspace))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| json!({}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> tempfile::TempDir {
        tempfile::tempdir().unwrap()
    }

    #[test]
    fn token_is_shown_once_and_only_its_hash_is_stored() {
        let dir = tmp();
        let made = invoke("phone_device_create", &json!({ "name": "Pixel" }), dir.path()).unwrap().unwrap();
        let token = made["token"].as_str().unwrap().to_string();
        assert_eq!(token.len(), 64);
        let stored = std::fs::read_to_string(devices_file(dir.path())).unwrap();
        assert!(!stored.contains(&token));
        assert!(find_device(dir.path(), &token).is_some());
        assert!(find_device(dir.path(), "nope").is_none());
        let listed = invoke("phone_device_list", &json!({}), dir.path()).unwrap().unwrap();
        assert_eq!(listed["devices"][0]["name"], "Pixel");
        assert!(listed["devices"][0].get("token").is_none());
    }

    #[test]
    fn revoke_removes_the_device() {
        let dir = tmp();
        let made = invoke("phone_device_create", &json!({ "name": "A" }), dir.path()).unwrap().unwrap();
        let token = made["token"].as_str().unwrap().to_string();
        let id = made["id"].as_str().unwrap().to_string();
        let r = invoke("phone_device_revoke", &json!({ "id": id }), dir.path()).unwrap().unwrap();
        assert_eq!(r["revoked"], true);
        assert!(find_device(dir.path(), &token).is_none());
    }

    #[test]
    fn control_is_off_until_given_and_needs_a_safe_path() {
        let dir = tmp();
        let made = invoke("phone_device_create", &json!({ "name": "A" }), dir.path()).unwrap().unwrap();
        let listed = |d: &tempfile::TempDir| invoke("phone_device_list", &json!({}), d.path()).unwrap().unwrap()["devices"][0]["control"].clone();
        assert_eq!(listed(&dir), false);
        invoke("phone_device_set_control", &json!({ "id": made["id"], "control": true }), dir.path()).unwrap().unwrap();
        assert_eq!(listed(&dir), true);
        assert!(invoke("phone_device_set_control", &json!({ "id": "nope", "control": true }), dir.path()).unwrap().is_err());

        let ask = r#"{"id":1,"method":"chats.answer","params":{"id":"c1","key":"k","answers":[]}}"#;
        let refused = |c: Control| answer_as(ask, dir.path(), c)["error"]["message"].as_str().unwrap().contains("may not answer");
        assert!(refused(Control { given: false, safe: true }));
        assert!(refused(Control { given: true, safe: false }));
        let link = r#"{"id":1,"method":"links.answer","params":{"id":"r1","allow":true}}"#;
        for c in [Control { given: false, safe: true }, Control { given: true, safe: false }] {
            assert!(answer_as(link, dir.path(), c)["error"]["message"].as_str().unwrap().contains("may not answer"));
        }
        assert!(answer_as(link, dir.path(), Control { given: true, safe: true })["error"]["message"].as_str().unwrap().contains("expired"));
        // Allowed through, but no such question is pending.
        assert!(!refused(Control { given: true, safe: true }));
        // With no agent running here, a message still waits for the desktop.
        let sent = answer_as(r#"{"id":2,"method":"chats.send","params":{"id":"c1","text":"hi"}}"#, dir.path(), Control { given: true, safe: true });
        assert_eq!(sent["result"]["queued"], true);
    }

    #[test]
    fn devices_paired_before_control_existed_stay_read_only() {
        let old: Device = serde_json::from_str(r#"{"id":"a","name":"n","hash":"h","created":1}"#).unwrap();
        assert!(!old.control);
    }

    #[test]
    fn a_request_is_taken_by_the_desktop_or_the_server_never_both() {
        let dir = tmp();
        let key = queue_message(dir.path(), "c1", "hi").unwrap()["key"].clone();
        assert!(withdraw(dir.path(), &key).is_some());
        assert!(withdraw(dir.path(), &key).is_none());
        let key = queue_message(dir.path(), "c1", "hi").unwrap()["key"].clone();
        invoke("phone_outbox_take", &json!({}), dir.path());
        assert!(withdraw(dir.path(), &key).is_none());
    }

    #[test]
    fn a_history_sent_as_a_plain_list_is_readable() {
        let dir = tmp();
        invoke("phone_publish", &json!({ "chats": [{ "id": "c1" }], "histories": { "c1": [{ "id": "m", "kind": "user", "text": "hi" }] } }), dir.path()).unwrap().unwrap();
        let hist = answer(r#"{"id":1,"method":"chats.history","params":{"id":"c1"}}"#, dir.path());
        assert_eq!(hist["result"]["messages"][0]["text"], "hi");
    }

    #[test]
    fn rejects_an_empty_name() {
        let dir = tmp();
        assert!(invoke("phone_device_create", &json!({ "name": "  " }), dir.path()).unwrap().is_err());
    }

    #[test]
    fn phone_messages_queue_show_in_history_and_drain_once() {
        let dir = tmp();
        let sent = answer(r#"{"id":1,"method":"chats.send","params":{"id":"c1","text":"  run the tests "}}"#, dir.path());
        assert_eq!(sent["result"]["queued"], true);
        let empty = answer(r#"{"id":2,"method":"chats.send","params":{"id":"c1","text":"   "}}"#, dir.path());
        assert!(empty["error"].is_object());
        let hist = answer(r#"{"id":3,"method":"chats.history","params":{"id":"c1"}}"#, dir.path());
        assert_eq!(hist["result"]["messages"][0]["text"], "run the tests");
        assert_eq!(hist["result"]["messages"][0]["queued"], true);
        let other = answer(r#"{"id":4,"method":"chats.history","params":{"id":"c2"}}"#, dir.path());
        assert_eq!(other["result"]["messages"].as_array().unwrap().len(), 0);
        let taken = invoke("phone_outbox_take", &json!({}), dir.path()).unwrap().unwrap();
        assert_eq!(taken["messages"][0]["chatId"], "c1");
        let again = invoke("phone_outbox_take", &json!({}), dir.path()).unwrap().unwrap();
        assert_eq!(again["messages"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn publish_then_read_back_through_the_phone_methods() {
        let dir = tmp();
        let many: Vec<Value> = (0..MAX_MESSAGES + 40).map(|i| json!({ "id": format!("m{i}"), "kind": "user", "text": "hi" })).collect();
        invoke(
            "phone_publish",
            &json!({
                "chats": [{ "id": "c1", "title": "Fix login" }],
                "histories": { "c1": { "messages": many, "limited": false, "chat": { "id": "c1" } }, "ghost": { "messages": [] } },
            }),
            dir.path(),
        )
        .unwrap()
        .unwrap();
        let list = answer(r#"{"id":1,"method":"chats.list"}"#, dir.path());
        assert_eq!(list["result"]["chats"][0]["title"], "Fix login");
        assert_eq!(list["result"]["source"], "server");
        let hist = answer(r#"{"id":2,"method":"chats.history","params":{"id":"c1"}}"#, dir.path());
        assert_eq!(hist["result"]["messages"].as_array().unwrap().len(), MAX_MESSAGES);
        assert_eq!(hist["result"]["messages"][MAX_MESSAGES - 1]["id"], format!("m{}", MAX_MESSAGES + 39));
        // Histories for chats that are not in the list are dropped.
        let ghost = answer(r#"{"id":3,"method":"chats.history","params":{"id":"ghost"}}"#, dir.path());
        assert_eq!(ghost["result"]["messages"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn stop_is_queued_for_the_desktop_and_hidden_from_history() {
        let dir = tmp();
        let r = answer(r#"{"id":1,"method":"chats.stop","params":{"id":"c1"}}"#, dir.path());
        assert_eq!(r["result"]["queued"], true);
        let hist = answer(r#"{"id":2,"method":"chats.history","params":{"id":"c1"}}"#, dir.path());
        assert_eq!(hist["result"]["messages"].as_array().unwrap().len(), 0);
        let taken = invoke("phone_outbox_take", &json!({}), dir.path()).unwrap().unwrap();
        assert_eq!(taken["messages"][0]["stop"], true);
        assert_eq!(taken["messages"][0]["chatId"], "c1");
    }

    #[test]
    fn unknown_and_write_methods_are_refused() {
        let dir = tmp();
        let r = answer(r#"{"id":1,"method":"terminals.write","params":{"id":"c1","text":"rm -rf"}}"#, dir.path());
        assert!(r["error"]["message"].as_str().unwrap().contains("unsupported"));
    }

    #[test]
    fn only_assistant_text_is_shared() {
        let chunk = json!({ "params": { "update": { "sessionUpdate": "agent_message_chunk", "content": { "text": "Hello" } } } });
        let tool = json!({ "params": { "update": { "sessionUpdate": "tool_call", "content": { "text": "secret" } } } });
        let kept = acp_bridge::tail_entry_for_test(7, "acp://3/notification", &chunk).unwrap();
        assert_eq!(kept["text"], "Hello");
        assert_eq!(kept["acpId"], 3);
        assert!(acp_bridge::tail_entry_for_test(8, "acp://3/notification", &tool).is_none());
        assert!(acp_bridge::tail_entry_for_test(9, "acp://3/raw", &chunk).is_none());
    }
}
