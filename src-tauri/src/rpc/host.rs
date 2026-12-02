use dashmap::DashMap;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::Duration;
use tokio::sync::{broadcast, oneshot};

static GLOBAL_DAEMON_HOST: OnceLock<HostHandle> = OnceLock::new();

/// Register the process's Electron daemon host handle (called once at daemon startup)
/// so subsystems like `spacron-mcp` and `html_preview` can reach Electron's CDP controller.
pub fn set_daemon_host(host: HostHandle) {
    let _ = GLOBAL_DAEMON_HOST.set(host);
}

/// Returns the active Electron daemon host handle when running inside `spacron-daemon`,
/// or `None` when running inside the legacy Tauri shell or standalone tests.
pub fn daemon_host() -> Option<HostHandle> {
    GLOBAL_DAEMON_HOST.get().cloned()
}

/// Server -> Electron/renderer broadcast event (replaces `app.emit(event, payload)`).
#[derive(Clone, Debug, Serialize)]
pub struct ServerEvent {
    pub event: String,
    pub payload: Value,
}

/// Outbound frame delivered over the daemon's WebSocket to connected clients.
#[derive(Clone, Debug)]
pub enum WsOutFrame {
    Event {
        event: String,
        payload: Value,
    },
    ChannelJson {
        channel_id: String,
        payload: Value,
    },
    ChannelBinary {
        channel_id: String,
        bytes: Vec<u8>,
    },
    ShellRpcRequest {
        id: String,
        method: String,
        params: Value,
    },
}

/// Confines `GET /asset?path=...` to files and directories explicitly allowed by
/// backend commands (replacing Tauri's `asset_protocol_scope()`).
#[derive(Default)]
pub struct AssetScope {
    files: RwLock<HashSet<PathBuf>>,
    dirs: RwLock<Vec<(PathBuf, bool)>>,
}

impl AssetScope {
    pub fn allow_file(&self, path: &Path) -> Result<(), String> {
        let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let clean = crate::commands::clean_path_buf(canonical);
        if let Ok(mut set) = self.files.write() {
            set.insert(clean);
        }
        Ok(())
    }

    pub fn allow_directory(&self, dir: &Path, recursive: bool) -> Result<(), String> {
        let canonical = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
        let clean = crate::commands::clean_path_buf(canonical);
        if let Ok(mut list) = self.dirs.write() {
            if let Some(existing) = list.iter_mut().find(|(d, _)| d == &clean) {
                existing.1 = existing.1 || recursive;
            } else {
                list.push((clean, recursive));
            }
        }
        Ok(())
    }

    pub fn is_allowed(&self, requested: &Path) -> Option<PathBuf> {
        let canonical = std::fs::canonicalize(requested).ok()?;
        let clean = crate::commands::clean_path_buf(canonical);
        if !clean.is_file() {
            return None;
        }
        if let Ok(files) = self.files.read() {
            if files.contains(&clean) {
                return Some(clean);
            }
        }
        if let Ok(dirs) = self.dirs.read() {
            for (dir, recursive) in dirs.iter() {
                if *recursive {
                    if clean.starts_with(dir) {
                        return Some(clean);
                    }
                } else if clean.parent() == Some(dir.as_path()) {
                    return Some(clean);
                }
            }
        }
        None
    }
}

/// Host implementation used by the headless `spacron-daemon` process when
/// running under the Electron desktop shell.
pub struct DaemonHost {
    pub config_dir: PathBuf,
    pub ws_tx: broadcast::Sender<WsOutFrame>,
    pub asset_scope: AssetScope,
    pending_shell_rpc: DashMap<String, oneshot::Sender<Result<Value, String>>>,
}

impl DaemonHost {
    pub fn new(config_dir: PathBuf) -> Arc<Self> {
        let (ws_tx, _) = broadcast::channel(4096);
        Arc::new(Self {
            config_dir,
            ws_tx,
            asset_scope: AssetScope::default(),
            pending_shell_rpc: DashMap::new(),
        })
    }

    pub fn subscribe(&self) -> broadcast::Receiver<WsOutFrame> {
        self.ws_tx.subscribe()
    }

    pub fn emit_value(&self, event: &str, payload: Value) {
        let _ = self.ws_tx.send(WsOutFrame::Event {
            event: event.to_string(),
            payload,
        });
    }

    pub fn send_channel_json(&self, channel_id: &str, payload: Value) -> Result<(), String> {
        let _ = self.ws_tx.send(WsOutFrame::ChannelJson {
            channel_id: channel_id.to_string(),
            payload,
        });
        Ok(())
    }

    pub fn send_channel_binary(&self, channel_id: &str, bytes: Vec<u8>) -> Result<(), String> {
        let _ = self.ws_tx.send(WsOutFrame::ChannelBinary {
            channel_id: channel_id.to_string(),
            bytes,
        });
        Ok(())
    }

    /// Resolve a reverse-RPC response arriving from the Electron main process.
    pub fn resolve_shell_rpc(&self, id: &str, result: Result<Value, String>) {
        if let Some((_, tx)) = self.pending_shell_rpc.remove(id) {
            let _ = tx.send(result);
        }
    }

    /// Send a reverse-RPC request to the Electron main process and await its reply.
    pub async fn call_shell(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending_shell_rpc.insert(id.clone(), tx);

        let sent = self.ws_tx.send(WsOutFrame::ShellRpcRequest {
            id: id.clone(),
            method: method.to_string(),
            params,
        });
        if sent.is_err() {
            self.pending_shell_rpc.remove(&id);
            return Err(format!("Electron shell is not connected (method: {method})"));
        }

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => {
                self.pending_shell_rpc.remove(&id);
                Err(format!("Electron shell closed before responding to {method}"))
            }
            Err(_) => {
                self.pending_shell_rpc.remove(&id);
                Err(format!("Timed out waiting for Electron shell ({method})"))
            }
        }
    }

    /// Fire-and-forget notification to the Electron main process (e.g. desktop indicator).
    pub fn notify_shell(&self, method: &str, params: Value) {
        let _ = self.ws_tx.send(WsOutFrame::ShellRpcRequest {
            id: String::new(),
            method: method.to_string(),
            params,
        });
    }
}

/// Handle for the Spacron daemon host passed to RPC commands and subsystems.
#[derive(Clone)]
pub struct HostHandle {
    daemon: Arc<DaemonHost>,
}

impl HostHandle {
    pub fn from_daemon(daemon: Arc<DaemonHost>) -> Self {
        Self { daemon }
    }

    pub fn is_daemon(&self) -> bool {
        true
    }

    pub fn daemon(&self) -> Option<&Arc<DaemonHost>> {
        Some(&self.daemon)
    }

    /// Emit a named event to the Electron shell.
    pub fn emit<S: Serialize>(&self, event: &str, payload: S) -> Result<(), String> {
        let value = serde_json::to_value(payload).map_err(|e| e.to_string())?;
        self.daemon.emit_value(event, value);
        Ok(())
    }

    /// Allow a single file to be served via the local asset endpoint.
    pub fn allow_asset_file(&self, path: &Path) -> Result<(), String> {
        self.daemon.asset_scope.allow_file(path)
    }

    /// Allow a directory to be served via the local asset endpoint.
    pub fn allow_asset_dir(&self, dir: &Path, recursive: bool) -> Result<(), String> {
        self.daemon.asset_scope.allow_directory(dir, recursive)
    }

    /// Open a URL or local path in the OS default handler.
    pub fn open_external(&self, target: &str) -> Result<(), String> {
        // Ask Electron shell first (non-blocking) if connected, and also
        // fall back to OS native opener when running standalone/headless.
        if self.daemon.ws_tx.receiver_count() > 0 {
            self.daemon.notify_shell(
                "shell.openExternal",
                serde_json::json!({ "target": target }),
            );
            return Ok(());
        }
        open_with_os(target)
    }

    pub fn document_dir(&self) -> Option<PathBuf> {
        dirs::document_dir()
    }

    pub fn download_dir(&self) -> Option<PathBuf> {
        dirs::download_dir()
    }

    /// Invoke a reverse-RPC method on the Electron main process (e.g. CDP browser
    /// automation, web-session login popup, screenshot capture, OS notification).
    pub async fn call_shell(&self, method: &str, params: Value) -> Result<Value, String> {
        self.call_shell_timeout(method, params, Duration::from_secs(60))
            .await
    }

    pub async fn call_shell_timeout(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        self.daemon.call_shell(method, params, timeout).await
    }

    pub fn notify_shell(&self, method: &str, params: Value) {
        self.daemon.notify_shell(method, params);
    }
}

fn open_with_os(target: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", target])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(target)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}
