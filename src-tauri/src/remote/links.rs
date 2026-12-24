//! Links: another machine's agents allowed to use this server's agents.
//!
//! A link never carries the server's main token, which unlocks a shell. The app
//! (holding the main token) asks for a one-use code; the other machine swaps it
//! on `/link` for a token of its own that reaches only the methods in `call`.
//! What a link may do is decided here, on the machine being used, so a modified
//! caller gains nothing.
//!
//! Access: `read` looks; `ask` needs a yes from the user for each task it
//! starts or sends back; `full` does not ask and may also act on agents it did
//! not start. Approvals come in with the main token (`link_request_answer`) or
//! from a phone that was given control (`phone_answer`), and the approved request
//! runs exactly as it was shown: its text is kept here and cannot be changed
//! afterwards. A caller with no user in front of it (another server) sets
//! `approveThere`: the request is listed by `link_list` for the user's app to
//! answer, and the caller asks again until it is.
//!
//! Links do not chain: an agent started through one cannot use this server's own
//! links (`is_guest`).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use axum::{
    extract::{
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
        State,
    },
    http::{header::SEC_WEBSOCKET_PROTOCOL, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use futures_util::{sink::SinkExt, stream::StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::mpsc::UnboundedSender;

use super::{box_agents, box_mcp, ct_eq, link_folders, phone_push, ServerState, FAILED_AUTH_DELAY, TOKEN_PROTO_PREFIX, WS_SUBPROTOCOL};

const MINUTE: u64 = 60_000;
const CODE_LIFE: u64 = 5 * MINUTE;
const REQUEST_LIFE: u64 = 30 * MINUTE;
const IDLE_LIFE: u64 = 30 * 24 * 60 * MINUTE;
/// `last_used` only has to be good enough for a 30-day limit.
const TOUCH_EVERY: u64 = 60 * MINUTE;
/// The state and handle of a task the user has not answered yet.
pub(crate) const AWAITING: &str = "awaiting_approval";
pub(crate) const REQUEST_HANDLE: &str = "request-";
const MAX_REQUESTS_PER_LINK: usize = 10;
const MAX_TEXT: usize = 30_000;
const MAX_READ_LINES: u64 = 400;
/// One `agents.check` waits this long at most; callers repeat it. A short call
/// survives a dropped connection and notices a revoked link soon.
const MAX_WAIT_SECONDS: u64 = 20;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Access {
    Read,
    Ask,
    Full,
}

impl Access {
    fn from_args(args: &Value) -> Result<Self, String> {
        serde_json::from_value(args["access"].clone()).map_err(|_| "Access must be read, ask or full.".to_string())
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct Link {
    id: String,
    source_id: String,
    source_name: String,
    hash: String,
    access: Access,
    created: u64,
    last_used: u64,
}

struct Offer {
    workspace: PathBuf,
    source_id: String,
    source_name: String,
    access: Access,
    expires: u64,
}

struct Request {
    link: String,
    method: String,
    params: Value,
    /// None until the user answers.
    answer: Option<bool>,
    /// What running it gave, for a caller whose connection dropped meanwhile.
    outcome: Option<Value>,
    expires: u64,
}

fn locked<T: Default + Send>(cell: &'static OnceLock<Mutex<T>>) -> MutexGuard<'static, T> {
    cell.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// By code hash. In memory: a restart cancels unused codes.
fn offers() -> MutexGuard<'static, HashMap<String, Offer>> {
    static CELL: OnceLock<Mutex<HashMap<String, Offer>>> = OnceLock::new();
    locked(&CELL)
}

fn requests() -> MutexGuard<'static, HashMap<String, Request>> {
    static CELL: OnceLock<Mutex<HashMap<String, Request>>> = OnceLock::new();
    locked(&CELL)
}

/// Agents each link started. In memory because the agents end with the server.
fn started() -> MutexGuard<'static, HashMap<String, Vec<String>>> {
    static CELL: OnceLock<Mutex<HashMap<String, Vec<String>>>> = OnceLock::new();
    locked(&CELL)
}

fn live() -> MutexGuard<'static, Vec<(String, UnboundedSender<Message>)>> {
    static CELL: OnceLock<Mutex<Vec<(String, UnboundedSender<Message>)>>> = OnceLock::new();
    locked(&CELL)
}

/// Held across every read-change-write of the links file.
fn store() -> MutexGuard<'static, ()> {
    static CELL: OnceLock<Mutex<()>> = OnceLock::new();
    locked(&CELL)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn secret() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

fn hash(secret: &str) -> String {
    Sha256::digest(secret.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

fn file(workspace: &Path) -> PathBuf {
    workspace.join(".spacron").join("links").join("links.json")
}

/// Links still in force; one unused for 30 days is over.
fn load(workspace: &Path) -> Vec<Link> {
    let mut links: Vec<Link> = std::fs::read_to_string(file(workspace))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    let now = now_ms();
    links.retain(|l| now < l.last_used.saturating_add(IDLE_LIFE));
    links
}

fn save(workspace: &Path, links: &[Link]) -> Result<(), String> {
    super::automations::write_json(&file(workspace), &links)
}

fn text<'a>(args: &'a Value, key: &str, max: usize) -> Result<&'a str, String> {
    let value = args[key].as_str().map(str::trim).unwrap_or("");
    if value.is_empty() {
        return Err(format!("'{key}' is missing."));
    }
    if value.len() > max {
        return Err(format!("'{key}' is too long."));
    }
    Ok(value)
}

// ── the app's side (main token) ──────────────────────────────────────────────

pub(super) fn invoke(cmd: &str, args: &Value, workspace: &Path) -> Option<Result<Value, String>> {
    Some(match cmd {
        "link_offer" => offer(args, workspace),
        "link_list" => {
            let links = {
                let _guard = store();
                load(workspace)
            };
            Ok(json!({ "links": links.iter().map(public).collect::<Vec<_>>(), "requests": waiting(&links) }))
        }
        "link_set_access" => set_access(args, workspace),
        "link_revoke" => text(args, "id", 64).and_then(|id| revoke(workspace, id)),
        "link_request_answer" => answer_request(args),
        _ => return None,
    })
}

fn public(l: &Link) -> Value {
    json!({ "id": l.id, "sourceId": l.source_id, "sourceName": l.source_name, "access": l.access, "created": l.created, "lastUsed": l.last_used })
}

/// Requests only the user's app can answer.
fn waiting(links: &[Link]) -> Vec<Value> {
    let now = now_ms();
    requests()
        .iter()
        .filter(|(_, r)| r.answer.is_none() && r.expires > now && r.params["approveThere"] == true)
        .filter_map(|(id, r)| {
            let link = links.iter().find(|l| l.id == r.link)?;
            Some(json!({
                "id": id, "sourceName": link.source_name, "folder": r.params["folder"], "agent": r.params["agent"],
                "handle": r.params["handle"], "preset": r.params["preset"], "workspace": r.params["workspace"],
                "text": r.params["prompt"].as_str().or(r.params["feedback"].as_str()),
            }))
        })
        .collect()
}

/// Agents working for another machine, and any they started. Kept apart from
/// `started`, which forgets a link's agents when it is revoked.
fn guests() -> MutexGuard<'static, HashSet<String>> {
    static CELL: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    locked(&CELL)
}

pub(super) fn is_guest(agent: &str) -> bool {
    guests().contains(&agent.to_ascii_lowercase())
}

/// An agent started by one that works for another machine does too.
pub(super) fn inherit(caller: Option<&str>, started: &str) {
    if caller.is_some_and(is_guest) {
        guests().insert(started.to_ascii_lowercase());
    }
}

fn offer(args: &Value, workspace: &Path) -> Result<Value, String> {
    let machine = super::identity::machine_info();
    let own_id = machine["id"].as_str().ok_or("This server cannot keep a permanent id, so it cannot be linked.")?;
    let source_id = text(args, "sourceId", 64)?;
    if source_id == own_id {
        return Err("A machine cannot be linked to itself.".into());
    }
    let access = Access::from_args(args)?;
    let code = secret();
    let now = now_ms();
    let mut offers = offers();
    offers.retain(|_, o| o.expires > now);
    offers.insert(hash(&code), Offer {
        workspace: workspace.to_path_buf(),
        source_id: source_id.into(),
        source_name: text(args, "sourceName", 100)?.into(),
        access,
        expires: now + CODE_LIFE,
    });
    Ok(json!({ "code": code, "machine": machine }))
}

fn set_access(args: &Value, workspace: &Path) -> Result<Value, String> {
    let id = text(args, "id", 64)?;
    let access = Access::from_args(args)?;
    let _guard = store();
    let mut links = load(workspace);
    let link = links.iter_mut().find(|l| l.id == id).ok_or("That link no longer exists.")?;
    link.access = access;
    let shown = public(link);
    save(workspace, &links)?;
    // Whatever was waiting was asked under the old rules.
    requests().retain(|_, r| r.link != id);
    Ok(shown)
}

fn revoke(workspace: &Path, id: &str) -> Result<Value, String> {
    let _guard = store();
    let mut links = load(workspace);
    let before = links.len();
    links.retain(|l| l.id != id);
    save(workspace, &links)?;
    forget(id);
    Ok(json!({ "revoked": links.len() != before }))
}

/// Ends open connections and pending requests. Agents it started keep running.
fn forget(id: &str) {
    requests().retain(|_, r| r.link != id);
    started().remove(id);
    live().retain(|(link, out)| {
        if link == id {
            let _ = out.send(Message::Close(Some(CloseFrame { code: 4401, reason: "revoked".into() })));
        }
        link != id
    });
}

/// The same list for a phone that was given control.
pub(super) fn phone_requests(workspace: &Path) -> Vec<Value> {
    let links = {
        let _guard = store();
        load(workspace)
    };
    waiting(&links)
}

/// A phone answers only what it can be shown.
pub(super) fn phone_answer(workspace: &Path, args: &Value) -> Result<Value, String> {
    let id = text(args, "id", 64)?;
    if !phone_requests(workspace).iter().any(|r| r["id"] == id) {
        return Err("That request was already answered or has expired.".into());
    }
    let answered = answer_request(args);
    super::phone_gateway::links_changed();
    answered
}

fn answer_request(args: &Value) -> Result<Value, String> {
    let id = text(args, "id", 64)?;
    let allow = args["allow"].as_bool().unwrap_or(false);
    let mut requests = requests();
    requests.retain(|_, r| r.expires > now_ms());
    match requests.get_mut(id) {
        // The first answer counts; a second app may be showing it too.
        Some(request) => {
            let answer = *request.answer.get_or_insert(allow);
            Ok(json!({ "allowed": answer }))
        }
        None if allow => Err("That request has expired.".into()),
        None => Ok(json!({ "allowed": false })),
    }
}

// ── the other machine's side (`/link`) ───────────────────────────────────────

fn redeem(code: &str, state: &ServerState) -> Result<Value, String> {
    let offer = {
        let mut offers = offers();
        // Taken out before anything else, so it can only ever work once.
        let key = hash(code);
        let here = offers.get(&key).is_some_and(|o| o.workspace == state.workspace && o.expires > now_ms());
        if here { offers.remove(&key) } else { None }
    }
    .ok_or("This link code has expired or was already used.")?;

    let token = secret();
    let now = now_ms();
    let link = Link {
        id: uuid::Uuid::new_v4().simple().to_string(),
        source_id: offer.source_id,
        source_name: offer.source_name,
        hash: hash(&token),
        access: offer.access,
        created: now,
        last_used: now,
    };
    let _guard = store();
    let mut links = load(&state.workspace);
    // Linking again replaces the old link rather than leaving two in force.
    let old: Vec<String> = links.iter().filter(|l| l.source_id == link.source_id).map(|l| l.id.clone()).collect();
    links.retain(|l| l.source_id != link.source_id);
    links.push(link.clone());
    save(&state.workspace, &links)?;
    old.iter().for_each(|id| forget(id));
    Ok(json!({ "link": public(&link), "token": token }))
}

fn find(workspace: &Path, token: &str) -> Option<Link> {
    let hash = hash(token);
    let _guard = store();
    let mut links = load(workspace);
    let link = links.iter_mut().find(|l| ct_eq(l.hash.as_bytes(), hash.as_bytes()))?;
    let now = now_ms();
    let stale = now.saturating_sub(link.last_used) > TOUCH_EVERY;
    if stale {
        link.last_used = now;
    }
    let found = link.clone();
    if stale {
        let _ = save(workspace, &links);
    }
    Some(found)
}

/// The link as it is now: revoked or changed since the connection opened?
fn current(workspace: &Path, id: &str) -> Option<Link> {
    let _guard = store();
    load(workspace).into_iter().find(|l| l.id == id)
}

#[derive(Clone)]
enum Who {
    Code(String),
    Link(String),
}

pub(super) async fn ws_handler(ws: WebSocketUpgrade, State(state): State<Arc<ServerState>>, headers: HeaderMap) -> Response {
    let presented = headers
        .get(SEC_WEBSOCKET_PROTOCOL)
        .and_then(|v| v.to_str().ok())
        .into_iter()
        .flat_map(|s| s.split(','))
        .find_map(|p| p.trim().strip_prefix(TOKEN_PROTO_PREFIX));
    let who = presented.and_then(|t| match find(&state.workspace, t) {
        Some(link) => Some(Who::Link(link.id)),
        None => offers().contains_key(&hash(t)).then(|| Who::Code(t.to_string())),
    });
    let Some(who) = who else {
        tokio::time::sleep(FAILED_AUTH_DELAY).await;
        return (StatusCode::UNAUTHORIZED, "invalid or missing token").into_response();
    };
    ws.max_message_size(256 * 1024)
        .protocols([WS_SUBPROTOCOL])
        .on_upgrade(move |socket| serve(socket, state, who))
}

async fn serve(socket: WebSocket, state: Arc<ServerState>, who: Who) {
    let (mut sender, mut receiver) = socket.split();
    let (out, mut out_rx) = tokio::sync::mpsc::unbounded_channel::<Message>();
    if let Who::Link(id) = &who {
        let mut live = live();
        live.retain(|(_, o)| !o.is_closed());
        live.push((id.clone(), out.clone()));
    }
    let writer = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            let closing = matches!(msg, Message::Close(_));
            if sender.send(msg).await.is_err() || closing {
                break;
            }
        }
    });
    // One request at a time per connection, which also bounds the waits a
    // link can hold open.
    while let Some(Ok(msg)) = receiver.next().await {
        let frame = match msg {
            Message::Text(frame) => frame,
            Message::Close(_) => break,
            _ => continue,
        };
        let req: Value = serde_json::from_str(frame.as_str()).unwrap_or_default();
        let (st, caller) = (state.clone(), who.clone());
        let method = req["method"].as_str().unwrap_or("").to_string();
        let params = req["params"].clone();
        // Leaving ends every connection of the link; this one still owes a
        // reply, so it closes itself afterwards instead.
        let leaving = method == "link.leave";
        if leaving {
            live().retain(|(_, o)| !o.same_channel(&out));
        }
        let result = tokio::task::spawn_blocking(move || match caller {
            Who::Code(code) if method == "link.redeem" => redeem(&code, &st),
            Who::Code(_) => Err("Redeem the link code first.".into()),
            Who::Link(id) => match current(&st.workspace, &id) {
                Some(link) => call(&st, &link, &method, &params),
                None => Err("This link was removed.".into()),
            },
        })
        .await
        .unwrap_or_else(|_| Err("The server could not complete the request.".into()));
        let reply = match result {
            Ok(value) => json!({ "id": req["id"], "result": value }),
            Err(message) => json!({ "id": req["id"], "error": { "message": message } }),
        };
        if out.send(Message::Text(reply.to_string().into())).is_err() || leaving {
            let _ = out.send(Message::Close(None));
            break;
        }
    }
    live().retain(|(_, o)| !o.same_channel(&out));
    drop(out);
    // Let a queued reply or close frame go out, but never linger on a dead peer.
    let _ = tokio::time::timeout(Duration::from_secs(2), writer).await;
}

fn call(state: &ServerState, link: &Link, method: &str, params: &Value) -> Result<Value, String> {
    match method {
        "link.leave" => revoke(&state.workspace, &link.id),
        "agents.list" => list(state, link),
        "agents.read" => read(state, params),
        "agents.check" => check(state, params),
        // Ending your own work is always allowed; it never does more than undo.
        "agents.stop" => stop(state, link, params),
        "agents.delegate" | "agents.bounce" => match link.access {
            Access::Read => Err("This link is read-only. The user can change that in Settings > Connections.".into()),
            Access::Full => act(state, link, method, params),
            Access::Ask => ask(state, link, method, params),
        },
        "request.run" => run_request(state, link, params),
        _ => Err(format!("A link cannot do '{method}'.")),
    }
}

/// Runs an approved request once. Asked again, it gives the same answer.
fn run_request(state: &ServerState, link: &Link, params: &Value) -> Result<Value, String> {
    let id = text(params, "request", 64)?;
    let not_yet = json!({ "state": AWAITING });
    let (method, task) = {
        let mut requests = requests();
        requests.retain(|_, r| r.expires > now_ms());
        let request = requests.get_mut(id).filter(|r| r.link == link.id).ok_or("That request was not approved, or has expired.")?;
        match (request.answer, &request.outcome) {
            (_, Some(done)) => return Ok(done.clone()),
            (Some(true), None) => {}
            (Some(false), None) => return Err("The user did not allow this. Do not try again unless they ask.".into()),
            (None, None) if params["wait"] == true => return Ok(not_yet),
            (None, None) => return Err("That request was not approved yet.".into()),
        }
        request.outcome = Some(not_yet);
        (request.method.clone(), request.params.clone())
    };
    let done = match link.access {
        Access::Read => Err("This link is read-only.".into()),
        _ => act(state, link, &method, &task),
    };
    let mut requests = requests();
    match &done {
        Ok(value) => {
            if let Some(request) = requests.get_mut(id) {
                request.outcome = Some(value.clone());
            }
        }
        Err(_) => {
            requests.remove(id);
        }
    }
    done
}

/// Stops an agent this link started, or takes back a request nobody answered.
fn stop(state: &ServerState, link: &Link, params: &Value) -> Result<Value, String> {
    let handle = text(params, "handle", 64)?;
    let Some(id) = handle.strip_prefix(REQUEST_HANDLE) else { return act(state, link, "agents.stop", params) };
    let request = {
        let mut requests = requests();
        let mine = requests.get(id).is_some_and(|r| r.link == link.id);
        if mine { requests.remove(id) } else { None }
    }
    .ok_or("That request is no longer waiting.")?;
    match request.outcome.as_ref().and_then(|o| o["handle"].as_str()) {
        Some(agent) => act(state, link, "agents.stop", &json!({ "handle": agent })),
        None => Ok(json!({ "handle": handle, "state": "stopped" })),
    }
}

fn place(state: &ServerState, params: &Value) -> Result<PathBuf, String> {
    link_folders::choose(&state.workspace, &super::active_root(state), params["folder"].as_str(), params["repo"].as_str())
}

/// Checks a write before the user is asked, so they never approve a dud.
fn vet(state: &ServerState, link: &Link, method: &str, params: &Value) -> Result<(), String> {
    match method {
        "agents.delegate" => {
            text(params, "prompt", MAX_TEXT)?;
            preset(state, params)?;
            place(state, params).map(|_| ())
        }
        "agents.bounce" => {
            text(params, "feedback", MAX_TEXT)?;
            own_agent(state, link, params).map(|_| ())
        }
        _ => own_agent(state, link, params).map(|_| ()),
    }
}

fn ask(state: &ServerState, link: &Link, method: &str, params: &Value) -> Result<Value, String> {
    vet(state, link, method, params)?;
    // Settled now, so the task runs in the folder the user was shown.
    let mut params = params.clone();
    params["folder"] = json!(match method {
        "agents.delegate" => link_folders::label(&state.workspace, &place(state, &params)?),
        _ => folder(state, &own_agent(state, link, &params)?),
    });
    let now = now_ms();
    let mut requests = requests();
    requests.retain(|_, r| r.expires > now);
    if requests.values().filter(|r| r.link == link.id && r.answer.is_none()).count() >= MAX_REQUESTS_PER_LINK {
        return Err("Too many requests are already waiting for the user's approval.".into());
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    if params["approveThere"] == true {
        phone_push::notify(&state.workspace, &link.source_name, "needs_input", Some("An agent there wants to start work here. Answer in Spacron on your computer, or on this phone if it has control."));
    }
    let shown = params["folder"].clone();
    requests.insert(id.clone(), Request { link: link.id.clone(), method: method.into(), params, answer: None, outcome: None, expires: now + REQUEST_LIFE });
    drop(requests);
    super::phone_gateway::links_changed();
    Ok(json!({ "needsApproval": id, "folder": shown }))
}

/// The launch command for what the caller named: the exact command, its label,
/// or the program name (`claude`), since each machine has its own list.
fn preset(state: &ServerState, params: &Value) -> Result<String, String> {
    let wanted = text(params, "preset", 200)?;
    let names = box_agents::preset_names(&state.workspace);
    if names.is_empty() {
        return Ok(wanted.to_string());
    }
    let split = |entry: &str| match entry.strip_suffix(')').and_then(|e| e.rsplit_once(" (")) {
        Some((command, label)) => (command.to_string(), label.to_string()),
        None => (entry.to_string(), String::new()),
    };
    let known: Vec<(String, String)> = names.iter().map(|n| split(n)).collect();
    known
        .iter()
        .find(|(command, _)| command == wanted)
        .or_else(|| known.iter().find(|(_, label)| label.eq_ignore_ascii_case(wanted)))
        .or_else(|| known.iter().find(|(command, _)| box_agents::program(command) == box_agents::program(wanted)))
        .map(|(command, _)| command.clone())
        .ok_or_else(|| format!("That machine has no agent '{wanted}'. It has: {}.", names.join(", ")))
}

fn own_agent(state: &ServerState, link: &Link, params: &Value) -> Result<box_agents::AgentRecord, String> {
    let who = text(params, "handle", 64)?;
    let rec = box_agents::find(state, who).ok_or_else(|| format!("{who} is not running on that machine."))?;
    let mine = started().get(&link.id).is_some_and(|names| names.contains(&rec.name));
    if mine || link.access == Access::Full {
        Ok(rec)
    } else {
        Err(format!("{who} was not started through this link, so it can only be read."))
    }
}

fn act(state: &ServerState, link: &Link, method: &str, params: &Value) -> Result<Value, String> {
    vet(state, link, method, params)?;
    match method {
        "agents.delegate" => {
            let preset = preset(state, params)?;
            let program = box_agents::program(&preset);
            let name = format!("{}-link-{}", program.chars().take(20).collect::<String>(), &uuid::Uuid::new_v4().simple().to_string()[..8]);
            let prompt = format!("{}{}", text(params, "prompt", MAX_TEXT)?, box_agents::worker_instructions(&name));
            let rec = box_agents::spawn_in(state, &place(state, params)?, &json!({
                "preset": preset,
                "prompt": prompt,
                "name": name,
                "workspace": params["workspace"].as_str().unwrap_or("new_worktree"),
                "worktree": params["worktree"],
            }))?;
            guests().insert(rec.name.to_ascii_lowercase());
            started().entry(link.id.clone()).or_default().push(rec.name.clone());
            Ok(result(state, &rec, false))
        }
        "agents.bounce" => {
            let rec = own_agent(state, link, params)?;
            let gone = || format!("{} is not running any more.", rec.name);
            let session = state.pty.get(rec.id).filter(|s| !s.has_exited()).ok_or_else(gone)?;
            box_agents::clear_report(state, &rec.name);
            let feedback = format!("{}{}", text(params, "feedback", MAX_TEXT)?, box_agents::worker_instructions(&rec.name));
            session.write(&format!("\x1b[200~{feedback}\x1b[201~"))?;
            std::thread::sleep(Duration::from_millis(150));
            session.write("\r")?;
            Ok(result(state, &box_agents::find(state, &rec.name).ok_or_else(gone)?, false))
        }
        "agents.stop" => {
            let rec = own_agent(state, link, params)?;
            if let Some(session) = state.pty.get(rec.id) {
                session.close()?;
            }
            Ok(json!({ "handle": rec.name, "state": "stopped" }))
        }
        _ => Err(format!("A link cannot do '{method}'.")),
    }
}

/// Where an agent works, inside the server's folder.
fn folder(state: &ServerState, rec: &box_agents::AgentRecord) -> String {
    link_folders::label(&state.workspace, Path::new(&rec.cwd))
}

fn result(state: &ServerState, rec: &box_agents::AgentRecord, exited: bool) -> Value {
    let status = match rec.state.as_str() {
        "done" | "failed" => rec.state.as_str(),
        _ if exited => "exited",
        "" => "working",
        other => other,
    };
    json!({ "handle": rec.name, "state": status, "summary": rec.summary, "folder": folder(state, rec) })
}

fn check(state: &ServerState, params: &Value) -> Result<Value, String> {
    let handle = text(params, "handle", 64)?;
    let seconds = params["waitSeconds"].as_u64().unwrap_or(0).min(MAX_WAIT_SECONDS);
    let (rec, exited) = box_agents::wait(state, handle, seconds)?;
    Ok(result(state, &rec, exited))
}

fn list(state: &ServerState, link: &Link) -> Result<Value, String> {
    let mine = started().get(&link.id).cloned().unwrap_or_default();
    let agents: Vec<Value> = box_agents::list(state)?
        .as_array()
        .into_iter()
        .flatten()
        .map(|a| json!({
            "name": a["name"], "preset": a["preset"], "status": a["state"], "last_report": a["summary"],
            "started_by_you": mine.iter().any(|n| a["name"] == n.as_str()),
        }))
        .collect();
    Ok(json!({ "agents": agents, "presets": box_agents::preset_names(&state.workspace), "folder": link_folders::label(&state.workspace, &super::active_root(state)), "access": link.access }))
}

fn read(state: &ServerState, params: &Value) -> Result<Value, String> {
    let who = text(params, "handle", 64)?;
    let rec = box_agents::find(state, who).ok_or_else(|| format!("{who} is not running on that machine."))?;
    let session = state.pty.get(rec.id).ok_or_else(|| format!("{who} is not running any more."))?;
    let lines = params["lines"].as_u64().unwrap_or(80).clamp(1, MAX_READ_LINES) as usize;
    let output = box_mcp::plain_text(&session.output_tail(256 * 1024));
    let all: Vec<&str> = output.lines().collect();
    Ok(json!({ "output": all[all.len().saturating_sub(lines)..].join("\n") }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(workspace: &Path, access: &str) -> (Link, String) {
        let made = offer(&json!({ "sourceId": "pc-1", "sourceName": "My PC", "access": access }), workspace).unwrap();
        let state = server(workspace);
        let got = redeem(made["code"].as_str().unwrap(), &state).unwrap();
        let token = got["token"].as_str().unwrap().to_string();
        (find(workspace, &token).unwrap(), token)
    }

    fn server(workspace: &Path) -> ServerState {
        ServerState {
            pty: super::super::PtyManager::new(),
            rate: super::super::WriteRateLimiter::new(),
            workspace: workspace.to_path_buf(),
            token: "main".into(),
            lsp_tokens: Default::default(),
        }
    }

    #[test]
    fn a_code_works_once_and_only_on_its_own_server() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let made = offer(&json!({ "sourceId": "pc-1", "sourceName": "My PC", "access": "ask" }), a.path()).unwrap();
        let code = made["code"].as_str().unwrap();
        assert!(redeem(code, &server(b.path())).is_err(), "wrong machine");
        assert!(redeem(code, &server(a.path())).is_ok());
        assert!(redeem(code, &server(a.path())).is_err(), "reused");
    }

    #[test]
    fn an_expired_code_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let made = offer(&json!({ "sourceId": "pc-1", "sourceName": "My PC", "access": "ask" }), dir.path()).unwrap();
        let code = made["code"].as_str().unwrap();
        offers().get_mut(&hash(code)).unwrap().expires = now_ms() - 1;
        assert!(redeem(code, &server(dir.path())).is_err());
    }

    #[test]
    fn a_machine_cannot_link_to_itself_or_invent_an_access_level() {
        let dir = tempfile::tempdir().unwrap();
        let own = super::super::identity::machine_info()["id"].as_str().unwrap().to_string();
        assert!(offer(&json!({ "sourceId": own, "sourceName": "x", "access": "ask" }), dir.path()).unwrap_err().contains("itself"));
        assert!(offer(&json!({ "sourceId": "pc", "sourceName": "x", "access": "root" }), dir.path()).is_err());
    }

    #[test]
    fn tokens_are_stored_hashed_and_end_after_thirty_idle_days() {
        let dir = tempfile::tempdir().unwrap();
        let (_, token) = link(dir.path(), "ask");
        assert!(!std::fs::read_to_string(file(dir.path())).unwrap().contains(&token));
        let mut links = load(dir.path());
        links[0].last_used = now_ms() - IDLE_LIFE - 1;
        save(dir.path(), &links).unwrap();
        assert!(find(dir.path(), &token).is_none());
    }

    #[test]
    fn linking_again_replaces_the_old_link() {
        let dir = tempfile::tempdir().unwrap();
        let (_, first) = link(dir.path(), "full");
        let (_, second) = link(dir.path(), "read");
        assert!(find(dir.path(), &first).is_none());
        assert_eq!(find(dir.path(), &second).unwrap().access, Access::Read);
        assert_eq!(load(dir.path()).len(), 1);
    }

    #[test]
    fn read_only_cannot_start_work_and_no_link_reaches_other_commands() {
        let dir = tempfile::tempdir().unwrap();
        let state = server(dir.path());
        let (link, _) = link(dir.path(), "read");
        let task = json!({ "preset": "claude", "prompt": "hi" });
        assert!(call(&state, &link, "agents.delegate", &task).unwrap_err().contains("read-only"));
        assert!(call(&state, &link, "agents.list", &Value::Null).is_ok());
        for method in ["fs_read_file", "spawn", "link_offer", "link_set_access", "link_request_answer"] {
            assert!(call(&state, &link, method, &json!({ "access": "full" })).unwrap_err().contains("cannot do"));
        }
    }

    #[test]
    fn ask_first_runs_nothing_until_approved_and_then_only_once() {
        let dir = tempfile::tempdir().unwrap();
        let state = server(dir.path());
        let (link, _) = link(dir.path(), "ask");
        // An existing worktree that is not there: once approved the request is
        // really attempted, but no agent is launched by this test.
        let task = json!({ "preset": "claude", "prompt": "hi", "workspace": "existing", "worktree": "nope" });
        let asked = call(&state, &link, "agents.delegate", &task).unwrap();
        let run = json!({ "request": asked["needsApproval"] });
        assert!(call(&state, &link, "request.run", &run).unwrap_err().contains("not approved"));

        let answer = json!({ "id": asked["needsApproval"], "allow": true });
        invoke("link_request_answer", &answer, dir.path()).unwrap().unwrap();
        let mut other = link.clone();
        other.id = "someone-else".into();
        assert!(call(&state, &other, "request.run", &run).unwrap_err().contains("not approved"));
        assert!(call(&state, &link, "request.run", &run).unwrap_err().contains("No worktree"));
        assert!(call(&state, &link, "request.run", &run).unwrap_err().contains("not approved"));

        let asked = call(&state, &link, "agents.delegate", &task).unwrap();
        invoke("link_request_answer", &json!({ "id": asked["needsApproval"], "allow": false }), dir.path());
        assert!(call(&state, &link, "request.run", &json!({ "request": asked["needsApproval"] })).is_err());
    }

    #[test]
    fn a_phone_answers_only_requests_shown_for_its_own_folder() {
        let (dir, other) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let state = server(dir.path());
        let (link, _) = link(dir.path(), "ask");
        let mut task = json!({ "preset": "claude", "prompt": "hi", "agent": "Iris" });
        // Asked on the caller's own screen, so not a phone's to answer.
        let hidden = call(&state, &link, "agents.delegate", &task).unwrap();
        assert!(phone_requests(dir.path()).is_empty());
        assert!(phone_answer(dir.path(), &json!({ "id": hidden["needsApproval"], "allow": true })).is_err());

        task["approveThere"] = json!(true);
        let asked = call(&state, &link, "agents.delegate", &task).unwrap();
        let answer = json!({ "id": asked["needsApproval"], "allow": true });
        assert_eq!(phone_requests(dir.path())[0]["id"], asked["needsApproval"]);
        assert!(phone_requests(other.path()).is_empty());
        assert!(phone_answer(other.path(), &answer).is_err());
        assert_eq!(phone_answer(dir.path(), &answer).unwrap()["allowed"], true);
        assert!(phone_answer(dir.path(), &answer).is_err(), "answered once");
    }

    #[test]
    fn a_request_from_a_server_waits_in_the_list_and_answers_the_same_twice() {
        let dir = tempfile::tempdir().unwrap();
        let state = server(dir.path());
        let (link, _) = link(dir.path(), "ask");
        let task = json!({ "preset": "claude", "prompt": "hi", "agent": "Iris", "approveThere": true });
        let listed = || invoke("link_list", &Value::Null, dir.path()).unwrap().unwrap()["requests"].clone();

        let asked = call(&state, &link, "agents.delegate", &task).unwrap();
        assert_eq!(asked["folder"], ".");
        assert_eq!(listed()[0]["agent"], "Iris");
        assert_eq!(listed()[0]["text"], "hi");
        let run = json!({ "request": asked["needsApproval"], "wait": true });
        assert_eq!(call(&state, &link, "request.run", &run).unwrap()["state"], AWAITING);

        // Pretend it ran and the answer was lost on the way back.
        invoke("link_request_answer", &json!({ "id": asked["needsApproval"], "allow": true }), dir.path()).unwrap().unwrap();
        assert_eq!(listed(), json!([]));
        let done = json!({ "handle": "claude-link-1", "state": "working" });
        requests().get_mut(asked["needsApproval"].as_str().unwrap()).unwrap().outcome = Some(done.clone());
        assert_eq!(call(&state, &link, "request.run", &run).unwrap(), done);

        // Refused, and taken back by the agent that asked.
        let asked = call(&state, &link, "agents.delegate", &task).unwrap();
        invoke("link_request_answer", &json!({ "id": asked["needsApproval"], "allow": false }), dir.path()).unwrap().unwrap();
        let run = json!({ "request": asked["needsApproval"], "wait": true });
        assert!(call(&state, &link, "request.run", &run).unwrap_err().contains("did not allow"));
        let asked = call(&state, &link, "agents.delegate", &task).unwrap();
        let handle = format!("{REQUEST_HANDLE}{}", asked["needsApproval"].as_str().unwrap());
        assert_eq!(call(&state, &link, "agents.stop", &json!({ "handle": handle })).unwrap()["state"], "stopped");
        assert_eq!(listed(), json!([]));
    }
}
