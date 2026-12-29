use crate::pty::session;
use crate::pty::shell::{self, ShellConfig};
use crate::rpc::{BinaryChannel, BinaryResponse, RpcChannel, State};
use crate::state::AppState;
use std::path::{Path, PathBuf};

fn resolve_terminal_cwd(cwd: Option<String>, state: &AppState) -> Result<String, String> {
    let raw = match cwd
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    {
        Some(value) => PathBuf::from(value),
        None => state
            .workspace_manager
            .get_active_project()
            .map(|project| project.root_path)
            .ok_or_else(|| "No project is open - open a project folder first".to_string())?,
    };

    let canonical = if raw.exists() {
        std::fs::canonicalize(&raw).map_err(|_| "Invalid terminal directory".to_string())?
    } else if let Some(parent) = raw.parent() {
        if parent.as_os_str().is_empty() || parent == Path::new(".") {
            raw
        } else {
            let parent = std::fs::canonicalize(parent)
                .map_err(|_| "Invalid terminal directory".to_string())?;
            parent.join(raw.file_name().unwrap_or_default())
        }
    } else {
        raw
    };
    let clean = crate::commands::clean_path_buf(canonical);
    // With no project open there is nothing to confine to: a shell in the home
    // folder (or a no-project chat's folder) is a normal request. Once any
    // project is open, terminals stay inside the open projects.
    if !state.workspace_manager.list_projects().is_empty() {
        super::file_system::require_in_project(&clean, state)?;
    }
    if !clean.is_dir() {
        return Err("Terminal directory must be a folder inside an open project".to_string());
    }
    Ok(clean.to_string_lossy().to_string())
}

/// Create a new terminal session with the specified shell (or auto-detect)
#[spacron_rpc_macro::spacron_command]
pub fn terminal_create(
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    shell_program: Option<String>,
    on_data: BinaryChannel,
    on_exit: RpcChannel<i32>,
    env: Option<std::collections::HashMap<String, String>>,
    state: State<AppState>,
) -> Result<u32, String> {
    let shell = match shell_program {
        Some(prog) if !prog.is_empty() => {
            let available = shell::available_shells();
            let found = available.iter().find(|s| {
                s.program.to_lowercase().contains(&prog.to_lowercase())
                    || prog.to_lowercase().contains(
                        std::path::Path::new(&s.program)
                            .file_stem()
                            .and_then(|n| n.to_str())
                            .unwrap_or("")
                            .to_lowercase()
                            .as_str(),
                    )
            });
            match found {
                Some(s) => s.clone(),
                None => {
                    return Err(format!(
                        "Unrecognized shell program: {}. Available shells: {}",
                        prog,
                        available
                            .iter()
                            .map(|s| s.program.as_str())
                            .collect::<Vec<_>>()
                            .join(", ")
                    ))
                }
            }
        }
        _ => shell::detect_shell(),
    };
    let clean_cwd = resolve_terminal_cwd(cwd, &state)?;
    // Provider keys never cross IPC; a launch asks for one by marker.
    let env = env.map(|mut env| {
        super::deepseek_harness::resolve_env_markers(&mut env);
        env
    });
    let launch = (clean_cwd.clone(), env.clone());
    let pty_session = session::spawn(
        cols,
        rows,
        shell,
        clean_cwd,
        Box::new(on_data),
        Box::new(on_exit),
        env,
    )?;
    let id = state.pty_manager.insert(pty_session);
    super::codex_terminal::remember_terminal(id, &launch.0, launch.1);
    Ok(id)
}

// Launch only the provider's login process. No shell prompt survives a login,
// and interactive prompts stay out of project terminals and agent history.
fn login_args(agent: &str) -> Result<Vec<String>, String> {
    let args: &[&str] = match agent {
        "claude" | "opencode" | "cody" => &["auth", "login"],
        "grok" => &["login", "--oauth"],
        "copilot" => &["login", "--web-flow"],
        "cursor-agent" | "agy" | "amp" | "kimi" => &["login"],
        "gemini" | "droid" => &[], // first-run interactive authentication
        _ => return Err("Unsupported sign-in provider".into()),
    };
    Ok(args.iter().map(|arg| arg.to_string()).collect())
}

#[spacron_rpc_macro::spacron_command]
pub async fn terminal_agent_login(
    agent: String,
    account_id: Option<String>,
    cols: u16,
    rows: u16,
    on_data: BinaryChannel,
    on_exit: RpcChannel<i32>,
    state: State<'_, AppState>,
) -> Result<u32, String> {
    use super::agent_accounts as accounts;
    let mut args = login_args(&agent)?;
    let provider = match agent.as_str() {
        "agy" => "antigravity",
        "cursor-agent" => "cursor",
        other => other,
    };
    let account = account_id.unwrap_or_else(|| accounts::selected_account(provider));
    let env = accounts::usage_account_env(provider.into(), Some(account.clone())).await;
    if account != accounts::DEFAULT_ACCOUNT_ID && (env.is_empty() || provider == "cursor") {
        return Err("This account cannot use browser sign-in".into());
    }
    if agent == "agy" {
        if let Some(home) = env.get("GEMINI_HOME") {
            args.insert(0, format!("--gemini_dir={home}"));
        }
    }
    let path = super::agent_probe::which(&agent).ok_or("Agent executable not found")?;
    let program = path.to_string_lossy().to_string();
    #[cfg(windows)]
    let program = if matches!(path.extension().and_then(|s| s.to_str()).map(str::to_lowercase).as_deref(), Some("cmd" | "bat")) {
        // npm launchers need a command interpreter. Quote all values as literal
        // PowerShell strings, including account paths containing spaces.
        let quote = |s: &str| format!("'{}'", s.replace('\'', "''"));
        let line = format!("& {} {}; exit $LASTEXITCODE", quote(&program),
            args.iter().map(|a| quote(a)).collect::<Vec<_>>().join(" "));
        args = vec!["-NoProfile".into(), "-NonInteractive".into(), "-Command".into(), line];
        "powershell.exe".to_string()
    } else { program };
    let cwd = dirs::home_dir().ok_or("Home directory unavailable")?;
    let child = session::spawn(
        cols, rows, ShellConfig { program, args }, cwd.to_string_lossy().into_owned(),
        Box::new(on_data), Box::new(on_exit), Some(env),
    )?;
    Ok(state.pty_manager.insert(child))
}

#[test]
fn login_commands_are_restricted_to_sign_in_providers() {
    assert_eq!(login_args("claude").unwrap(), ["auth", "login"]);
    assert_eq!(login_args("grok").unwrap(), ["login", "--oauth"]);
    assert!(login_args("cmd").is_err());
    assert!(login_args("claude; echo").is_err());
}

/// Attach a fresh frontend channel pair to an existing backend PTY session.
/// Used after the webview reloads while the Rust process kept the shell alive.
/// Returns the buffered output history; it is deliberately NOT sent over
/// `on_data` so the frontend can replay it through xterm's gated path (see
/// `PtySession::attach`).
#[spacron_rpc_macro::spacron_command]
pub fn terminal_attach(
    id: u32,
    on_data: BinaryChannel,
    on_exit: RpcChannel<i32>,
    state: State<AppState>,
) -> Result<BinaryResponse, String> {
    let session = state
        .pty_manager
        .get(id)
        .ok_or_else(|| format!("Session not found: {id}"))?;
    let replay = session.attach(Box::new(on_data), Box::new(on_exit))?;
    Ok(BinaryResponse::new(replay))
}

/// Identifies this backend process. PTY ids come from a counter that restarts at
/// 1 on every launch, so a session id saved by the frontend only names the same
/// shell when it was saved under the same instance — after a relaunch it names
/// whatever unrelated session happens to hold that number now.
#[spacron_rpc_macro::spacron_command]
pub fn terminal_instance_id() -> String {
    static ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    ID.get_or_init(|| {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        format!("{}-{nanos}", std::process::id())
    })
    .clone()
}

/// List available shells on the system
#[spacron_rpc_macro::spacron_command]
pub fn terminal_list_shells() -> Result<Vec<ShellConfig>, String> {
    Ok(shell::available_shells())
}

#[spacron_rpc_macro::spacron_command]
pub fn terminal_write(id: u32, data: String, state: State<AppState>) -> Result<(), String> {
    const MAX_WRITE_LEN: usize = 256 * 1024;
    if data.len() > MAX_WRITE_LEN {
        return Err("Data exceeds maximum write size".to_string());
    }
    if !state.write_rate_limiter.check_and_record(id, data.len()) {
        return Err("Write rate limit exceeded (1 MB/s per session)".to_string());
    }
    let session = state
        .pty_manager
        .get(id)
        .ok_or_else(|| format!("Session not found: {id}"))?;
    session.write(&data)
}

#[spacron_rpc_macro::spacron_command]
pub fn terminal_resize(
    id: u32,
    rows: u16,
    cols: u16,
    state: State<AppState>,
) -> Result<(), String> {
    let session = state
        .pty_manager
        .get(id)
        .ok_or_else(|| format!("Session not found: {id}"))?;
    session.resize(rows, cols)
}

#[spacron_rpc_macro::spacron_command]
pub fn terminal_close(id: u32, state: State<AppState>) -> Result<(), String> {
    let session = state
        .pty_manager
        .remove(id)
        .ok_or_else(|| format!("Session not found: {id}"))?;
    state.write_rate_limiter.remove(id);
    let _ = session.close();
    super::codex_terminal::forget_terminal(id);
    Ok(())
}

#[spacron_rpc_macro::spacron_command]
pub fn terminal_list(state: State<AppState>) -> Result<Vec<u32>, String> {
    Ok(state.pty_manager.list_ids())
}

#[spacron_rpc_macro::spacron_command]
pub fn terminal_get_windows_build() -> Result<u32, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        // No console window: a GUI parent's console child would flash one up.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let output = Command::new("cmd")
            .args(&["/c", "ver"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| e.to_string())?;
        
        let stdout = String::from_utf8_lossy(&output.stdout);
        // ver output looks like: Microsoft Windows [Version 10.0.19045.4412]
        if let Some(start) = stdout.find("[Version ") {
            let version_str = &stdout[start + 9..];
            if let Some(end) = version_str.find(']') {
                let version_num_str = &version_str[..end]; // "10.0.19045.4412"
                let parts: Vec<&str> = version_num_str.split('.').collect();
                if parts.len() >= 3 {
                    if let Ok(build) = parts[2].parse::<u32>() {
                        return Ok(build);
                    }
                }
            }
        }
        
        // Fallback if parsing fails but we are on Windows
        Ok(22000)
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Not a Windows host".to_string())
    }
}

