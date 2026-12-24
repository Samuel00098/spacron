//! Links from this computer to a saved server: agents here can hand work to
//! agents there. The server's half, which decides what a link may do, is
//! `remote/links.rs`.
//!
//! Only this computer dials out, so nothing has to run or listen here. Agents
//! never see a credential: they name a machine in a tool call and this module
//! makes the call. The link token is in the system keychain and, unlike the
//! server's main token, no command returns it to the app window.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use keyring::{Entry, Error as KeyringError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::oneshot;
use tokio_tungstenite::tungstenite::Message;

use super::remote_probe::{dial, invoke_once, Failure};
use super::remote_relay::upstream_authority;
use crate::mcp::McpServer;
use crate::rpc::State;

const CALL_TIMEOUT: Duration = Duration::from_secs(15);
/// The server answers a check within 20 seconds.
const CHECK_TIMEOUT: Duration = Duration::from_secs(35);
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(120);

const TOOLS: &[&str] = &["list_agents", "read_agent_output", "delegate_task", "bounce_task", "check_task"];

/// What is remembered about a link. No secret in here.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LinkRecord {
    /// The saved connection it belongs to.
    id: String,
    name: String,
    url: String,
    machine_id: String,
    link_id: String,
    access: String,
}

fn records_file() -> PathBuf {
    crate::mcp::config_dir().join("machine-links.json")
}

fn store() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

fn read_records(path: &Path) -> Vec<LinkRecord> {
    std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn change_records(path: &Path, change: impl FnOnce(&mut Vec<LinkRecord>)) -> Result<(), String> {
    let _guard = store();
    let mut records = read_records(path);
    change(&mut records);
    let save = || -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(&records)?)?;
        std::fs::rename(&tmp, path)
    };
    save().map_err(|e| format!("Could not save the link: {e}"))
}

fn record(id: &str) -> Result<LinkRecord, String> {
    read_records(&records_file()).into_iter().find(|r| r.id == id).ok_or_else(|| "This server is not linked.".into())
}

fn token_entry(id: &str) -> Result<Entry, String> {
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Invalid server id".into());
    }
    Entry::new("com.samue.spacron", &format!("machine_link_token_{id}")).map_err(|e| format!("Failed to access the system keychain: {e}"))
}

fn link_token(id: &str) -> Result<String, String> {
    token_entry(id)?.get_password().map_err(|e| match e {
        KeyringError::NoEntry => "The key for this link is missing. Link the server again in Settings > Connections.".to_string(),
        e => format!("Failed to read the link key: {e}"),
    })
}

fn main_token(id: &str) -> Result<String, String> {
    super::secrets::remote_token_get(id.to_string())?.ok_or_else(|| "No token is saved for this server.".into())
}

fn link_url(url: &str) -> Result<String, String> {
    let mut parsed = url::Url::parse(url).map_err(|e| format!("Invalid server address: {e}"))?;
    let base = parsed.path().trim_end_matches('/').trim_end_matches("/pty").trim_end_matches('/').to_string();
    parsed.set_path(&format!("{base}/link"));
    parsed.set_query(None);
    Ok(parsed.into())
}

/// Loopback, or an address Tailscale hands out (its traffic is encrypted).
pub(crate) fn is_private_path(ip: std::net::IpAddr) -> bool {
    match ip.to_canonical() {
        std::net::IpAddr::V4(ip) => ip.is_loopback() || (ip.octets()[0] == 100 && ip.octets()[1] & 0xc0 == 64),
        std::net::IpAddr::V6(ip) => ip.is_loopback() || ip.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
    }
}

/// A link's key must not cross a network in the clear.
async fn require_safe_path(url: &str) -> Result<(), String> {
    let (scheme, authority) = upstream_authority(url)?;
    if scheme == "wss" {
        return Ok(());
    }
    let mut found = tokio::net::lookup_host(&authority).await.map_err(|e| format!("Could not find the server: {e}"))?.peekable();
    if found.peek().is_some() && found.all(|addr| is_private_path(addr.ip())) {
        return Ok(());
    }
    Err("Linking needs an encrypted connection. Use this server's Tailscale address, or a wss:// address.".into())
}

#[derive(Debug)]
enum CallError {
    /// The server does not accept this link's key.
    Refused,
    /// No connection was made, so nothing ran.
    Unreachable(String),
    /// Sent, but no answer came back: it may have run.
    Lost(String),
    /// The server's own answer.
    Answer(String),
}

impl CallError {
    fn say(self) -> String {
        match self {
            CallError::Refused => "That machine no longer accepts this link: it was removed there or went unused for 30 days. The user can link it again in Settings > Connections.".into(),
            CallError::Unreachable(why) => format!("Could not reach that machine: {why}"),
            CallError::Lost(why) => format!("The connection dropped before the answer came ({why}). It may have gone through: call list_agents with this machine before trying again."),
            CallError::Answer(message) => message,
        }
    }
}

async fn link_call(url: &str, token: &str, method: &str, params: Value, timeout: Duration) -> Result<Value, CallError> {
    let mut ws = match tokio::time::timeout(CALL_TIMEOUT, dial(url, token)).await {
        Ok(Ok(ws)) => ws,
        Ok(Err(Failure::Refused)) => return Err(CallError::Refused),
        Ok(Err(Failure::Other(why))) => return Err(CallError::Unreachable(why)),
        Err(_) => return Err(CallError::Unreachable("it did not answer in time.".into())),
    };
    let exchange = async {
        let lost = |e: tokio_tungstenite::tungstenite::Error| CallError::Lost(e.to_string());
        ws.send(Message::Text(json!({ "id": 1, "method": method, "params": params }).to_string().into())).await.map_err(lost)?;
        while let Some(msg) = ws.next().await {
            let Message::Text(text) = msg.map_err(lost)? else { continue };
            let mut reply: Value = serde_json::from_str(text.as_str()).unwrap_or_default();
            let _ = ws.close(None).await;
            return match reply["error"]["message"].as_str() {
                Some(message) => Err(CallError::Answer(message.to_string())),
                None => Ok(reply["result"].take()),
            };
        }
        Err(CallError::Lost("the server closed the connection".into()))
    };
    tokio::time::timeout(timeout, exchange).await.unwrap_or_else(|_| Err(CallError::Lost("timed out".into())))
}

/// One command to the server with its main token.
async fn main_call(url: &str, token: &str, cmd: &str, args: Value) -> Result<Value, String> {
    match tokio::time::timeout(CALL_TIMEOUT, invoke_once(url, token, cmd, args)).await {
        Ok(Ok(Ok(value))) => Ok(value),
        Ok(Ok(Err(e))) if e.starts_with("unsupported remote command") => {
            Err("This server runs an older Spacron that cannot be linked. Update it, then try again.".into())
        }
        Ok(Ok(Err(e))) => Err(e),
        Ok(Err(Failure::Refused)) => Err("The server refused the saved token.".into()),
        Ok(Err(Failure::Other(e))) => Err(e),
        Err(_) => Err("The server did not answer in time.".into()),
    }
}

/// Gets a link of our own from the server. Returns the record and its token.
async fn establish(id: &str, name: &str, url: &str, access: &str, main: &str, source: &Value) -> Result<(LinkRecord, String), String> {
    require_safe_path(url).await?;
    let source_id = source["id"].as_str().ok_or("This computer has nowhere to keep a permanent id, so it cannot be linked.")?;
    let offer = main_call(url, main, "link_offer", json!({
        "sourceId": source_id,
        "sourceName": source["name"].as_str().unwrap_or("A computer"),
        "access": access,
    })).await?;
    let code = offer["code"].as_str().ok_or("The server did not return a link code.")?;
    let made = link_call(&link_url(url)?, code, "link.redeem", Value::Null, CALL_TIMEOUT).await.map_err(|e| match e {
        CallError::Refused => "The server did not accept the link code. Try again.".to_string(),
        CallError::Answer(message) => message,
        CallError::Unreachable(why) | CallError::Lost(why) => format!("Could not finish linking: {why}"),
    })?;
    let token = made["token"].as_str().ok_or("The server did not return a link key.")?;
    Ok((
        LinkRecord {
            id: id.into(),
            name: name.into(),
            url: url.into(),
            machine_id: offer["machine"]["id"].as_str().unwrap_or_default().into(),
            link_id: made["link"]["id"].as_str().unwrap_or_default().into(),
            access: access.into(),
        },
        token.into(),
    ))
}

// ── commands for the app ─────────────────────────────────────────────────────

#[spacron_rpc_macro::spacron_command]
pub fn remote_link_list() -> Result<Vec<LinkRecord>, String> {
    Ok(read_records(&records_file()))
}

#[spacron_rpc_macro::spacron_command(async)]
pub async fn remote_link_create(mcp: State<'_, McpServer>, id: String, name: String, url: String, access: String) -> Result<LinkRecord, String> {
    let entry = token_entry(&id)?;
    let source = crate::remote::identity::machine_info();
    let (made, token) = establish(&id, &name, &url, &access, &main_token(&id)?, &source).await?;
    let saved = entry
        .set_password(&token)
        .map_err(|e| format!("Failed to save the link key: {e}"))
        .and_then(|()| change_records(&records_file(), |all| {
            all.retain(|r| r.id != made.id);
            all.push(made.clone());
        }));
    if let Err(e) = saved {
        // Do not leave a link in force on the server that nobody here can use.
        let _ = link_call(&link_url(&url)?, &token, "link.leave", Value::Null, CALL_TIMEOUT).await;
        return Err(e);
    }
    refresh_tools(&mcp);
    Ok(made)
}

#[spacron_rpc_macro::spacron_command(async)]
pub async fn remote_link_set_access(id: String, access: String) -> Result<LinkRecord, String> {
    let mut link = record(&id)?;
    main_call(&link.url, &main_token(&id)?, "link_set_access", json!({ "id": link.link_id, "access": access })).await?;
    link.access = access;
    change_records(&records_file(), |all| all.iter_mut().filter(|r| r.id == id).for_each(|r| *r = link.clone()))?;
    Ok(link)
}

/// Ends a link. `false` means the server could not be told: its copy stays
/// valid there until it lapses, but the only key to it is deleted here.
#[spacron_rpc_macro::spacron_command(async)]
pub async fn remote_link_remove(mcp: State<'_, McpServer>, id: String) -> Result<bool, String> {
    let Ok(link) = record(&id) else { return Ok(true) };
    let told = match (link_url(&link.url), link_token(&id)) {
        (Ok(url), Ok(token)) => matches!(
            link_call(&url, &token, "link.leave", Value::Null, CALL_TIMEOUT).await,
            Ok(_) | Err(CallError::Refused)
        ),
        _ => false,
    };
    match token_entry(&id)?.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => {}
        Err(e) => return Err(format!("Failed to remove the link key: {e}")),
    }
    change_records(&records_file(), |all| all.retain(|r| r.id != id))?;
    refresh_tools(&mcp);
    Ok(told)
}

/// The saved connection was renamed or moved to another address.
#[spacron_rpc_macro::spacron_command(async)]
pub async fn remote_link_update(mcp: State<'_, McpServer>, id: String, name: String, url: String) -> Result<(), String> {
    let Ok(link) = record(&id) else { return Ok(()) };
    if link.name == name && link.url == url {
        return Ok(());
    }
    require_safe_path(&url).await?;
    change_records(&records_file(), |all| {
        all.iter_mut().filter(|r| r.id == id).for_each(|r| {
            r.name = name.clone();
            r.url = url.clone();
        })
    })?;
    refresh_tools(&mcp);
    Ok(())
}

/// The user's answer to a `link:approval-request`.
#[spacron_rpc_macro::spacron_command]
pub fn remote_link_answer(request_id: String, allow: bool) -> Result<(), String> {
    if let Some(waiting) = approvals().remove(&request_id) {
        let _ = waiting.send(allow);
    }
    Ok(())
}

fn refresh_tools(mcp: &McpServer) {
    if let Ok(handle) = mcp.get() {
        handle.notify_tools_changed();
    }
}

// ── asking the user ──────────────────────────────────────────────────────────

type EmitFn = Arc<dyn Fn(&str, Value) + Send + Sync>;
static EMIT: OnceLock<EmitFn> = OnceLock::new();

/// How requests reach the app window. Set once at startup.
pub fn set_emitter(emit: EmitFn) {
    let _ = EMIT.set(emit);
}

fn approvals() -> MutexGuard<'static, HashMap<String, oneshot::Sender<bool>>> {
    static CELL: OnceLock<Mutex<HashMap<String, oneshot::Sender<bool>>>> = OnceLock::new();
    CELL.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// Shows the request and waits. No answer is a no.
async fn ask_user(request_id: &str, details: Value) -> bool {
    let Some(emit) = EMIT.get() else { return false };
    let (tx, rx) = oneshot::channel();
    approvals().insert(request_id.to_string(), tx);
    emit("link:approval-request", details);
    let answer = tokio::time::timeout(APPROVAL_TIMEOUT, rx).await;
    approvals().remove(request_id);
    emit("link:approval-closed", json!({ "requestId": request_id }));
    matches!(answer, Ok(Ok(true)))
}

// ── agents' tools ────────────────────────────────────────────────────────────

/// Adds a `machine` argument to the tools that work on a linked machine. With
/// no links nothing changes, so agents carry no extra schema.
pub(crate) fn describe_tools(tools: &mut [Value]) {
    let names: Vec<String> = read_records(&records_file()).into_iter().map(|r| r.name).collect();
    add_machine_argument(tools, &names);
}

fn add_machine_argument(tools: &mut [Value], names: &[String]) {
    if names.is_empty() {
        return;
    }
    let description = format!(
        "Optional. Do this on another of the user's machines instead of this one. Linked: {}. Work there happens in that machine's own project folder and files, not this checkout; the same machine must be given again to check or bounce the task. The user may be asked to approve it.",
        names.join(", ")
    );
    for tool in tools.iter_mut().filter(|t| t["name"].as_str().is_some_and(|n| TOOLS.contains(&n))) {
        tool["inputSchema"]["properties"]["machine"] = json!({ "type": "string", "description": description });
    }
}

/// The machine a tool call names, when it is one that can go to a machine.
pub(crate) fn wanted_machine<'a>(tool: &str, args: &'a Value) -> Option<&'a str> {
    let machine = args["machine"].as_str().map(str::trim).filter(|m| !m.is_empty())?;
    TOOLS.contains(&tool).then_some(machine)
}

fn pick<'a>(links: &'a [LinkRecord], machine: &str) -> Result<&'a LinkRecord, String> {
    let mut found = links.iter().filter(|l| l.name.eq_ignore_ascii_case(machine) || l.id == machine);
    match (found.next(), found.next()) {
        (Some(link), None) => Ok(link),
        (Some(_), Some(_)) => Err(format!("Two linked machines are called '{machine}'. Ask the user to rename one.")),
        _ if links.is_empty() => Err("No machine is linked. The user can link one in Settings > Connections.".into()),
        _ => Err(format!("No linked machine is called '{machine}'. Linked: {}.", links.iter().map(|l| l.name.as_str()).collect::<Vec<_>>().join(", "))),
    }
}

/// Runs one of `TOOLS` on a linked machine and returns its text result.
pub(crate) async fn call_tool(tool: &str, args: &Value, machine: &str, agent: Option<&str>) -> Result<String, String> {
    let links = read_records(&records_file());
    let link = pick(&links, machine)?;
    require_safe_path(&link.url).await?;
    let target = Target { url: link_url(&link.url)?, token: link_token(&link.id)?, link };
    let result = run_tool(&target, tool, args, agent).await?;
    if tool == "read_agent_output" {
        let output = result["output"].as_str().unwrap_or("");
        return Ok(if output.trim().is_empty() { "(No output yet.)".into() } else { output.into() });
    }
    Ok(serde_json::to_string_pretty(&result).unwrap_or_default())
}

struct Target<'a> {
    link: &'a LinkRecord,
    url: String,
    token: String,
}

impl Target<'_> {
    async fn call(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, CallError> {
        link_call(&self.url, &self.token, method, params, timeout).await
    }
}

async fn run_tool(target: &Target<'_>, tool: &str, args: &Value, agent: Option<&str>) -> Result<Value, String> {
    // Tool calls are not all consistent about the word for an agent.
    let handle = args["handle"].as_str().or(args["name"].as_str()).unwrap_or("");
    let wait = Duration::from_secs(args["wait_seconds"].as_f64().map(|s| s as u64).unwrap_or(25).clamp(1, 600));
    match tool {
        "list_agents" => target.call("agents.list", Value::Null, CALL_TIMEOUT).await.map_err(CallError::say),
        "read_agent_output" => target.call("agents.read", json!({ "handle": handle }), CALL_TIMEOUT).await.map_err(CallError::say),
        "check_task" => follow(target, handle, wait).await,
        "delegate_task" => {
            let params = json!({
                "preset": args["preset"], "prompt": args["prompt"],
                "workspace": args["workspace"], "worktree": args["worktree"],
            });
            start(target, "agents.delegate", params, agent, wait).await
        }
        "bounce_task" => start(target, "agents.bounce", json!({ "handle": handle, "feedback": args["feedback"] }), agent, wait).await,
        _ => Err(format!("'{tool}' cannot run on another machine.")),
    }
}

/// Starts or redoes a task, asking the user first when the server says so.
async fn start(target: &Target<'_>, method: &str, params: Value, agent: Option<&str>, wait: Duration) -> Result<Value, String> {
    let mut result = target.call(method, params.clone(), CHECK_TIMEOUT).await.map_err(CallError::say)?;
    if let Some(request) = result["needsApproval"].as_str().map(str::to_string) {
        let allowed = ask_user(&request, json!({
            "requestId": request,
            "machine": target.link.name,
            "folder": result["folder"],
            "agent": agent,
            "handle": params["handle"],
            "preset": params["preset"],
            "workspace": params["workspace"],
            "text": params["prompt"].as_str().or(params["feedback"].as_str()),
        }))
        .await;
        let told = main_call(&target.link.url, &main_token(&target.link.id)?, "link_request_answer", json!({ "id": request, "allow": allowed })).await;
        if !allowed {
            return Err(format!("The user did not approve this on {}. Do not try again unless they ask.", target.link.name));
        }
        told?;
        result = target.call("request.run", json!({ "request": request }), CHECK_TIMEOUT).await.map_err(CallError::say)?;
    }
    let handle = result["handle"].as_str().unwrap_or("").to_string();
    // It is running by now, so a failure to follow it must not read as a failure to start.
    match follow(target, &handle, wait).await {
        Ok(done) => Ok(done),
        Err(why) => {
            result["note"] = json!(format!("Started, but its progress could not be read: {why} Call check_task with this handle and machine."));
            Ok(result)
        }
    }
}

/// Waits for a task in short calls, riding out dropped connections.
async fn follow(target: &Target<'_>, handle: &str, wait: Duration) -> Result<Value, String> {
    let deadline = Instant::now() + wait;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let step = target.call("agents.check", json!({ "handle": handle, "waitSeconds": left.as_secs().min(20) }), CHECK_TIMEOUT).await;
        match step {
            Ok(result) if result["state"] != "working" || Instant::now() + Duration::from_secs(1) >= deadline => return Ok(result),
            Ok(_) => {}
            Err(CallError::Unreachable(_) | CallError::Lost(_)) if left > Duration::from_secs(4) => {
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
            Err(e) => return Err(e.say()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn server(token: &str) -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let cfg = crate::remote::ServerConfig { workspace: dir.path().to_path_buf(), port, token: token.into(), auto_commit_interval: None, tls: None };
        tokio::spawn(async move { let _ = crate::remote::serve(cfg).await; });
        for _ in 0..100 {
            if tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_ok() { break; }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        (dir, format!("ws://127.0.0.1:{port}/pty"))
    }

    fn pc() -> Value {
        json!({ "id": "this-pc", "name": "My PC" })
    }

    async fn list(url: &str, token: &str) -> Result<Value, CallError> {
        link_call(&link_url(url).unwrap(), token, "agents.list", Value::Null, CALL_TIMEOUT).await
    }

    #[tokio::test]
    async fn a_link_works_on_its_server_only_until_it_is_revoked() {
        let ((_a, a), (_b, b)) = tokio::join!(server("main-a"), server("main-b"));
        let (link, token) = establish("conn-1", "Box", &a, "ask", "main-a", &pc()).await.unwrap();
        assert_eq!(list(&a, &token).await.unwrap()["access"], "ask");

        // Not on another server, not as a main token, and the main token is not a link.
        assert!(matches!(list(&b, &token).await, Err(CallError::Refused)));
        assert!(main_call(&a, &token, "machine_info", json!({})).await.is_err());
        assert!(matches!(list(&a, "main-a").await, Err(CallError::Refused)));

        main_call(&a, "main-a", "link_set_access", json!({ "id": link.link_id, "access": "read" })).await.unwrap();
        assert_eq!(list(&a, &token).await.unwrap()["access"], "read");

        // An open connection ends too, not only new ones.
        let mut open = dial(&link_url(&a).unwrap(), &token).await.unwrap();
        main_call(&a, "main-a", "link_revoke", json!({ "id": link.link_id })).await.unwrap();
        let ended = tokio::time::timeout(Duration::from_secs(5), open.next()).await.expect("the open connection was left alive");
        assert!(matches!(ended, Some(Ok(Message::Close(_))) | None), "{ended:?}");
        assert!(matches!(list(&a, &token).await, Err(CallError::Refused)));
    }

    #[tokio::test]
    async fn a_code_can_be_swapped_once_and_does_nothing_else() {
        let (_dir, url) = server("main").await;
        let offer = main_call(&url, "main", "link_offer", json!({ "sourceId": "pc", "sourceName": "PC", "access": "full" })).await.unwrap();
        let code = offer["code"].as_str().unwrap();
        let link = link_url(&url).unwrap();
        assert!(matches!(link_call(&link, code, "agents.list", Value::Null, CALL_TIMEOUT).await, Err(CallError::Answer(_))));
        assert!(link_call(&link, code, "link.redeem", Value::Null, CALL_TIMEOUT).await.is_ok());
        assert!(matches!(link_call(&link, code, "link.redeem", Value::Null, CALL_TIMEOUT).await, Err(CallError::Refused)));
    }

    #[tokio::test]
    async fn leaving_ends_the_link_and_a_machine_cannot_link_itself() {
        let (_dir, url) = server("main").await;
        let itself = crate::remote::identity::machine_info();
        assert!(establish("c", "Box", &url, "ask", "main", &itself).await.unwrap_err().contains("itself"));
        assert!(establish("c", "Box", &url, "ask", "wrong", &pc()).await.is_err());

        let (_, token) = establish("c", "Box", &url, "ask", "main", &pc()).await.unwrap();
        link_call(&link_url(&url).unwrap(), &token, "link.leave", Value::Null, CALL_TIMEOUT).await.unwrap();
        assert!(matches!(list(&url, &token).await, Err(CallError::Refused)));
    }

    #[tokio::test]
    async fn an_unanswerable_request_counts_as_a_no() {
        // No app window in a test, so nobody can be asked.
        assert!(!ask_user("r1", json!({})).await);
        assert!(approvals().is_empty());
    }

    #[tokio::test]
    async fn keys_only_cross_encrypted_paths() {
        for ok in ["wss://box.example.com", "ws://127.0.0.1:9000", "ws://[::1]:9000", "ws://100.101.1.2:9000", "ws://[fd7a:115c:a1e0::1]:9000"] {
            assert!(require_safe_path(ok).await.is_ok(), "{ok}");
        }
        for bad in ["ws://192.168.1.5:9000", "ws://8.8.8.8:9000", "ws://100.200.1.2:9000", "http://127.0.0.1"] {
            assert!(require_safe_path(bad).await.is_err(), "{bad}");
        }
    }

    #[test]
    fn link_addresses_keep_a_proxy_prefix() {
        assert_eq!(link_url("ws://h:9000").unwrap(), "ws://h:9000/link");
        assert_eq!(link_url("ws://h:9000/pty").unwrap(), "ws://h:9000/link");
        assert_eq!(link_url("wss://h/box/pty?x=1").unwrap(), "wss://h/box/link");
    }

    #[test]
    fn records_are_saved_and_machines_found_by_name() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("deep").join("links.json");
        let one = LinkRecord { id: "c1".into(), name: "Box".into(), url: "ws://h".into(), machine_id: "m".into(), link_id: "l".into(), access: "ask".into() };
        let two = LinkRecord { id: "c2".into(), ..one.clone() };
        change_records(&path, |all| all.push(one.clone())).unwrap();
        assert_eq!(read_records(&path), vec![one.clone()]);
        assert_eq!(pick(&[one.clone()], "bOX").unwrap().id, "c1");
        assert!(pick(&[one.clone()], "other").unwrap_err().contains("Linked: Box"));
        assert!(pick(&[one, two], "Box").unwrap_err().contains("Two"));
        assert!(pick(&[], "Box").unwrap_err().contains("No machine is linked"));
    }

    #[test]
    fn only_linked_users_get_the_machine_argument() {
        let tool = |name: &str| json!({ "name": name, "inputSchema": { "type": "object", "properties": {} } });
        let mut tools = vec![tool("delegate_task"), tool("generate_image")];
        add_machine_argument(&mut tools, &[]);
        assert_eq!(tools[0], tool("delegate_task"));
        add_machine_argument(&mut tools, &["Box".into()]);
        assert!(tools[0]["inputSchema"]["properties"]["machine"]["description"].as_str().unwrap().contains("Box"));
        assert_eq!(tools[1], tool("generate_image"));

        assert_eq!(wanted_machine("delegate_task", &json!({ "machine": " Box " })), Some("Box"));
        assert_eq!(wanted_machine("delegate_task", &json!({})), None);
        assert_eq!(wanted_machine("desktop_click", &json!({ "machine": "Box" })), None);
    }
}
