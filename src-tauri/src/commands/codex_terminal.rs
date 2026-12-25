//! A hidden Codex app-server for each Codex terminal on Windows.
//!
//! Codex's phone remote control lives in its app-server. The TUI only offers it
//! through the shared background daemon, which cannot see a pane's environment
//! (`SPACRON_*`) and has opened console windows for the commands it runs. So
//! Spacron starts one app-server per terminal with that terminal's environment
//! and a hidden console, points the TUI at it with `--remote`, and switches
//! remote control on over a second connection. The TUI's own `/rc` refuses any
//! server but the daemon, hence the second connection.
//!
//! Every failure here is an `Err`: the caller then launches with `--no-daemon`.

use crate::rpc::HostHandle;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;

type Env = HashMap<String, String>;
type Reply = oneshot::Sender<Result<Value, String>>;
type Call = (&'static str, Value, Reply);

const READY_TIMEOUT: Duration = Duration::from_secs(12);
const CALL_TIMEOUT: Duration = Duration::from_secs(20);

struct Server {
    calls: mpsc::UnboundedSender<Call>,
    dir: PathBuf,
    child: std::process::Child,
    /// Closing it ends the server and everything it started, also when Spacron
    /// itself is killed.
    #[cfg(windows)]
    _job: Job,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        // Its socket cannot be removed until it has exited.
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[derive(Default)]
struct Registry {
    /// What each terminal was opened with, so its server matches.
    launches: HashMap<u32, (String, Env)>,
    servers: HashMap<u32, Server>,
}

fn registry() -> std::sync::MutexGuard<'static, Registry> {
    static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();
    REGISTRY.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn remember_terminal(id: u32, cwd: &str, env: Option<Env>) {
    if cfg!(windows) {
        registry().launches.insert(id, (cwd.to_string(), env.unwrap_or_default()));
    }
}

pub(crate) fn forget_terminal(id: u32) {
    let server = {
        let mut registry = registry();
        registry.launches.remove(&id);
        registry.servers.remove(&id)
    };
    drop(server);
}

/// The value of Spacron's own `-c "notify=[…]"` flag. The app-server runs the
/// notify hook, and ignores one given to the TUI.
fn notify_override(flags: &str) -> Option<String> {
    let value = flags.trim().strip_prefix("-c \"")?.strip_suffix('"')?;
    (value.starts_with("notify=[") && !value.contains('"')).then(|| value.to_string())
}

/// A chat the terminal is about to resume, with the permissions it should have.
/// The TUI refuses permission flags for a chat on a server, and would keep the
/// chat's old permissions, so it is loaded with the right ones beforehand.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeWith {
    thread_id: String,
    approval_policy: Option<String>,
    sandbox: Option<String>,
}

impl ResumeWith {
    fn params(&self) -> Value {
        let mut params = json!({ "threadId": self.thread_id, "excludeTurns": true });
        if let Some(policy) = &self.approval_policy {
            params["approvalPolicy"] = json!(policy);
        }
        if let Some(sandbox) = &self.sandbox {
            params["sandbox"] = json!(sandbox);
        }
        params
    }
}

/// Start the server for a terminal and return the address for `--remote`.
#[spacron_rpc_macro::spacron_command]
pub async fn codex_terminal_start(
    id: u32,
    notify_flags: Option<String>,
    resume: Option<ResumeWith>,
    host: HostHandle,
) -> Result<String, String> {
    if !cfg!(windows) {
        return Err("Codex's own background server is used on this system".into());
    }
    let (cwd, mut env) = registry()
        .launches
        .get(&id)
        .cloned()
        .ok_or("Spacron did not open this terminal")?;
    super::agent_accounts::add_account_secrets(&mut env);
    let notify = notify_flags.as_deref().and_then(notify_override);
    let (server, address) = launch(cwd, env, notify, move |status| {
        let _ = host.emit("codex-terminal-remote", json!({ "id": id, "status": status }));
    })
    .await?;
    if let Some(resume) = resume {
        send(&server.calls, "thread/resume", resume.params()).await?;
    }
    let mut registry = registry();
    if !registry.launches.contains_key(&id) {
        return Err("The terminal was closed".into());
    }
    let previous = registry.servers.insert(id, server);
    drop(registry);
    drop(previous);
    Ok(address)
}

#[spacron_rpc_macro::spacron_command]
pub fn codex_terminal_stop(id: u32) {
    let server = registry().servers.remove(&id);
    drop(server);
}

/// Turn phone remote control on or off. Returns Codex's status.
#[spacron_rpc_macro::spacron_command]
pub async fn codex_terminal_remote(id: u32, enabled: bool) -> Result<String, String> {
    let method = if enabled { "remoteControl/enable" } else { "remoteControl/disable" };
    let result = call(id, method, json!({})).await?;
    Ok(result["status"].as_str().unwrap_or_default().to_string())
}

#[spacron_rpc_macro::spacron_command]
pub async fn codex_terminal_pairing_code(id: u32) -> Result<String, String> {
    let result = call(id, "remoteControl/pairing/start", json!({ "manualCode": true })).await?;
    ["manualPairingCode", "pairingCode"]
        .iter()
        .find_map(|key| result[*key].as_str())
        .map(str::to_string)
        .ok_or_else(|| "Codex did not return a pairing code.".into())
}

async fn call(id: u32, method: &'static str, params: Value) -> Result<Value, String> {
    let calls = registry()
        .servers
        .get(&id)
        .map(|server| server.calls.clone())
        .ok_or("Codex is not running with remote control in this terminal.")?;
    send(&calls, method, params).await
}

async fn send(calls: &mpsc::UnboundedSender<Call>, method: &'static str, params: Value) -> Result<Value, String> {
    let (reply, answer) = oneshot::channel();
    calls.send((method, params, reply)).map_err(|_| "Codex's server has stopped.")?;
    tokio::time::timeout(CALL_TIMEOUT, answer)
        .await
        .map_err(|_| "Codex did not answer in time.")?
        .map_err(|_| "Codex's server has stopped.")?
}

async fn launch(
    cwd: String,
    env: Env,
    notify: Option<String>,
    on_status: impl Fn(&str) + Send + 'static,
) -> Result<(Server, String), String> {
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);
    let exe = super::open_with::resolve_codex()?;
    let base = dirs::data_local_dir().ok_or("No local data folder")?.join("spacron-codex");
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    // Codex creates this last folder itself, readable by this user only, and
    // refuses one that is not private.
    let serial = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = base.join(format!("{}-{serial}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let socket = dir.join("s").to_string_lossy().replace('\\', "/");
    if socket.len() > 100 || socket.contains(['"', '$', '`', '%', '!']) {
        return Err("The socket path cannot be used".into());
    }
    let address = format!("unix://{socket}");

    let mut command = std::process::Command::new(&exe);
    command.arg("app-server");
    if let Some(notify) = &notify {
        command.args(["-c", notify]);
    }
    command.args(["--listen", &address]).current_dir(cwd);
    for key in crate::acp::inherited_agent_session_vars() {
        command.env_remove(key);
    }
    command
        .envs(&env)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    hide(&mut command);
    let child = command.spawn().map_err(|e| format!("Could not start Codex's server: {e}"))?;
    #[cfg(windows)]
    let job = Job::holding(&child);
    let (calls, inbox) = mpsc::unbounded_channel();
    let mut server = Server {
        #[cfg(windows)]
        _job: job.inspect_err(|_| {
            let _ = std::fs::remove_dir_all(&dir);
        })?,
        calls,
        dir,
        child,
    };

    let deadline = tokio::time::Instant::now() + READY_TIMEOUT;
    let (proxy, ws) = loop {
        if let Ok(Some(status)) = server.child.try_wait() {
            return Err(format!("Codex's server stopped ({status})"));
        }
        // The socket file appears once the server listens.
        if server.dir.join("s").symlink_metadata().is_ok() {
            if let Ok(connected) = connect(&exe, &socket).await {
                break connected;
            }
        }
        if tokio::time::Instant::now() > deadline {
            return Err("Codex's server did not start in time".into());
        }
        tokio::time::sleep(Duration::from_millis(60)).await;
    };
    crate::rpc::runtime::spawn(pump(proxy, ws, inbox, on_status));
    let client = json!({
        "clientInfo": { "name": "spacron", "title": "Spacron", "version": env!("CARGO_PKG_VERSION") },
        "capabilities": { "experimentalApi": true },
    });
    send(&server.calls, "initialize", client).await?;
    Ok((server, address))
}

type Pipe = tokio::io::Join<tokio::process::ChildStdout, tokio::process::ChildStdin>;
type Socket = tokio_tungstenite::WebSocketStream<Pipe>;

/// `codex app-server proxy` relays our WebSocket bytes to the Unix socket.
async fn connect(exe: &std::path::Path, socket: &str) -> Result<(tokio::process::Child, Socket), String> {
    let mut command = std::process::Command::new(exe);
    command.args(["app-server", "proxy", "--sock", socket]);
    command
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    hide(&mut command);
    let mut command = tokio::process::Command::from(command);
    let mut proxy = command.kill_on_drop(true).spawn().map_err(|e| e.to_string())?;
    let pipe = tokio::io::join(
        proxy.stdout.take().ok_or("No proxy output")?,
        proxy.stdin.take().ok_or("No proxy input")?,
    );
    // Messages from a long chat can exceed the default limits.
    let config = tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
        .max_message_size(None)
        .max_frame_size(None);
    let handshake = tokio_tungstenite::client_async_with_config("ws://localhost/", pipe, Some(config));
    let (ws, _) = tokio::time::timeout(Duration::from_secs(5), handshake)
        .await
        .map_err(|_| "No answer")?
        .map_err(|e| e.to_string())?;
    Ok((proxy, ws))
}

/// Owns the connection until the server or its last sender goes away.
async fn pump(
    _proxy: tokio::process::Child,
    mut ws: Socket,
    mut inbox: mpsc::UnboundedReceiver<Call>,
    on_status: impl Fn(&str) + Send,
) {
    let mut waiting: HashMap<u64, Reply> = HashMap::new();
    let mut next = 0u64;
    loop {
        tokio::select! {
            call = inbox.recv() => {
                let Some((method, params, reply)) = call else { break };
                next += 1;
                waiting.insert(next, reply);
                let request = json!({ "id": next, "method": method, "params": params });
                if ws.send(Message::text(request.to_string())).await.is_err() { break }
                if method == "initialize"
                    && ws.send(Message::text(json!({ "method": "initialized" }).to_string())).await.is_err() { break }
            }
            message = ws.next() => {
                let Some(Ok(message)) = message else { break };
                let Message::Text(text) = message else { continue };
                let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
                if value["method"] == "remoteControl/status/changed" {
                    on_status(value["params"]["status"].as_str().unwrap_or_default());
                } else if value.get("method").is_none() {
                    // Requests (approvals) carry a method and are the TUI's to answer.
                    let Some(reply) = value["id"].as_u64().and_then(|id| waiting.remove(&id)) else { continue };
                    let _ = reply.send(match value["error"]["message"].as_str() {
                        Some(error) => Err(error.to_string()),
                        None => Ok(value["result"].clone()),
                    });
                }
            }
        }
    }
    on_status("disabled");
}

fn hide(command: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Unlike a detached process, this one has a (hidden) console, which the
        // commands it runs share instead of opening their own.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

#[cfg(windows)]
struct Job(windows::Win32::Foundation::HANDLE);
// A job handle may be used and closed from any thread.
#[cfg(windows)]
unsafe impl Send for Job {}

#[cfg(windows)]
impl Job {
    fn holding(child: &std::process::Child) -> Result<Self, String> {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::JobObjects::*;
        unsafe {
            let job = Self(CreateJobObjectW(None, None).map_err(|e| e.to_string())?);
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of_val(&info) as u32,
            )
            .and_then(|_| AssignProcessToJobObject(job.0, HANDLE(child.as_raw_handle())))
            .map_err(|e| e.to_string())?;
            Ok(job)
        }
    }
}

#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_spacrons_own_notify_flag_reaches_the_server() {
        assert_eq!(
            notify_override(" -c \"notify=['powershell.exe','C:/A B/x.ps1']\"").as_deref(),
            Some("notify=['powershell.exe','C:/A B/x.ps1']")
        );
        assert_eq!(notify_override(""), None);
        assert_eq!(notify_override(" -c \"model='x'\""), None);
        assert_eq!(notify_override(" -c \"notify=['a']\" --yolo -c \"b=1\""), None);
    }

    #[test]
    fn a_resumed_chat_is_loaded_with_the_asked_permissions() {
        let resume: ResumeWith = serde_json::from_value(json!({
            "threadId": "t", "approvalPolicy": "never", "sandbox": "danger-full-access"
        }))
        .unwrap();
        assert_eq!(
            resume.params(),
            json!({ "threadId": "t", "excludeTurns": true, "approvalPolicy": "never", "sandbox": "danger-full-access" })
        );
    }

    /// Runs the installed Codex with an empty, signed-out home folder:
    /// `cargo test codex_terminal -- --ignored`
    #[cfg(windows)]
    #[tokio::test]
    #[ignore]
    async fn a_real_server_starts_answers_and_ends() {
        let home = std::env::temp_dir().join(format!("spacron-codex-test-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let env = Env::from([("CODEX_HOME".to_string(), home.to_string_lossy().into_owned())]);
        let began = std::time::Instant::now();
        let (mut server, address) = launch(home.to_string_lossy().into_owned(), env, None, |_| {}).await.unwrap();
        eprintln!("ready in {:?} at {address}", began.elapsed());
        assert!(server.child.try_wait().unwrap().is_none());
        let refused = send(&server.calls, "remoteControl/enable", json!({})).await.unwrap_err();
        assert!(refused.contains("ChatGPT authentication"), "{refused}");
        let (pid, dir) = (server.child.id(), server.dir.clone());
        drop(server);
        tokio::time::sleep(Duration::from_secs(1)).await;
        let listed = std::process::Command::new("tasklist").args(["/FI", &format!("PID eq {pid}")]).output().unwrap();
        assert!(!String::from_utf8_lossy(&listed.stdout).contains("codex"));
        assert!(!dir.exists());
        let _ = std::fs::remove_dir_all(&home);
    }
}
