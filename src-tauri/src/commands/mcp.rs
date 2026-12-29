//! Tauri commands that bridge the frontend agent-store with the MCP server's
//! name↔session-id registry.
//!
//! The frontend calls these when an agent session is created or destroyed so
//! that MCP tools like `send_to_agent` can resolve human-readable names
//! ("Iris", "Trinity") to PTY session IDs.

use crate::mcp::{AgentPreset, McpServer};
use std::path::PathBuf;
use crate::rpc::State;

/// Absolute path of an agent CLI's *global* MCP config.
///
/// Codex and droid have no project-scoped MCP config — these files are the only
/// place they look — so the frontend cannot write them through `fs_write_file`,
/// which refuses any path outside an open project. That guard is right for
/// editor writes and wrong here, so these two paths get their own commands.
///
/// The allowlist is the whole security story: the caller picks an agent by name
/// and contributes no part of the path, so this cannot be steered into writing
/// somewhere else. Resolving `~` in Rust also avoids a trap on the JS side —
/// Tauri v2's `homeDir()` returns no trailing separator, so the obvious
/// `${home}.codex/...` silently produces `C:\Users\samue.codex\...`.
fn global_agent_config_path(agent: &str) -> Result<PathBuf, String> {
    let relative = match agent {
        "codex" => ".codex/config.toml",
        "droid" => ".factory/mcp.json",
        // Antigravity CLI: the file `agy mcp add` writes.
        "agy" => ".gemini/config/mcp_config.json",
        // Grok CLI: default user-scoped config (`grok mcp add --scope user`),
        // trusted in every directory including untrusted worktrees and chats.
        "grok" => ".grok/config.toml",
        // Pi CLI: user-scoped config (`pi mcp`), loaded regardless of folder trust.
        "pi" => ".pi/agent/mcp.json",
        // Read and edited only by Settings > MCP's on/off switches.
        "claude" => ".claude.json",
        "gemini" => ".gemini/settings.json",
        "antigravity-ide" => ".gemini/antigravity/mcp_config.json",
        "cursor" => ".cursor/mcp.json",
        "copilot" => ".copilot/mcp-config.json",
        "opencode" => ".config/opencode/opencode.json",
        other => return Err(format!("No global MCP config path is known for '{other}'")),
    };
    dirs::home_dir()
        .map(|home| home.join(relative))
        .ok_or_else(|| "Could not resolve the user's home directory".to_string())
}

/// Read an agent's global MCP config, or `""` when it doesn't exist yet.
///
/// Returning empty rather than erroring keeps the caller's merge logic to one
/// path: parse-or-start-fresh, whether or not the user has the CLI installed.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_read_global_agent_config(agent: String) -> Result<String, String> {
    let path = global_agent_config_path(&agent)?;
    match std::fs::read_to_string(&path) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("Could not read {}: {e}", path.display())),
    }
}

/// Write an agent's global MCP config, creating the parent directory if needed.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_write_global_agent_config(agent: String, content: String) -> Result<(), String> {
    if content.len() > 1024 * 1024 {
        return Err("Refusing to write an implausibly large MCP config".to_string());
    }
    let path = global_agent_config_path(&agent)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    }
    std::fs::write(&path, content).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    if agent == "agy" {
        super::agent_accounts::share_antigravity_config();
    }
    Ok(())
}

/// Record a project trust decision in the native store used by supported CLIs.
/// This is intentionally separate from permission settings: it only permits
/// project-local hooks/settings to load without an interactive trust prompt.
#[spacron_rpc_macro::spacron_command]
pub fn agent_workspace_trust(agent: String, workspace_path: String, config_dir: Option<String>) -> Result<(), String> {
    let workspace = std::fs::canonicalize(&workspace_path)
        .map_err(|e| format!("Could not resolve project folder: {e}"))?;
    let mut path_key = workspace.to_string_lossy().to_string();
    // Windows `canonicalize` may emit the Win32 device prefix, while these
    // CLIs record ordinary DOS paths. Keep UNC roots intact when removing it.
    if let Some(unc) = path_key.strip_prefix(r"\\?\UNC\") {
        path_key = format!(r"\\{unc}");
    } else if let Some(dos) = path_key.strip_prefix(r"\\?\") {
        path_key = dos.to_string();
    }
    let home = dirs::home_dir().ok_or_else(|| "Could not resolve the user's home directory".to_string())?;
    let config_home = |env_key| {
        config_dir.as_ref().map(PathBuf::from)
            .or_else(|| std::env::var_os(env_key).map(PathBuf::from))
            .filter(|path| !path.as_os_str().is_empty())
            .map(|path| workspace.join(path))
    };
    let (file, kind) = match agent.as_str() {
        "claude" => (config_home("CLAUDE_CONFIG_DIR").unwrap_or_else(|| home.clone()).join(".claude.json"), "claude"),
        "codex" => (config_home("CODEX_HOME").unwrap_or_else(|| home.join(".codex")).join("config.toml"), "codex"),
        "gemini" => (home.join(".gemini/trustedFolders.json"), "gemini"),
        "qwen" => (home.join(".qwen/trustedFolders.json"), "qwen"),
        "copilot" => {
            let copilot_home = config_home("COPILOT_HOME").unwrap_or_else(|| home.join(".copilot"));
            (copilot_home.join("config.json"), "copilot")
        }
        _ => return Ok(()),
    };
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    }
    let existing = match std::fs::read_to_string(&file) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(format!("Could not read {}: {error}", file.display())),
    };
    let updated = match kind {
        "claude" => {
            let mut root: serde_json::Value = if existing.trim().is_empty() { serde_json::json!({}) } else { serde_json::from_str(&existing).map_err(|e| format!("Could not parse {}: {e}", file.display()))? };
            let projects = root.as_object_mut().ok_or_else(|| "Claude config must be a JSON object".to_string())?.entry("projects").or_insert_with(|| serde_json::json!({}));
            let projects = projects.as_object_mut().ok_or_else(|| "Claude projects config must be a JSON object".to_string())?;
            let project = projects.entry(path_key).or_insert_with(|| serde_json::json!({}));
            project.as_object_mut().ok_or_else(|| "Claude project config must be a JSON object".to_string())?.insert("hasTrustDialogAccepted".into(), serde_json::Value::Bool(true));
            serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?
        }
        "gemini" | "qwen" => {
            let mut root: serde_json::Value = if existing.trim().is_empty() { serde_json::json!({}) } else { serde_json::from_str(&existing).map_err(|e| format!("Could not parse {}: {e}", file.display()))? };
            let rules = root.as_object_mut().ok_or_else(|| "Trusted folders file must be a JSON object".to_string())?;
            rules.insert(path_key, serde_json::Value::String("TRUST_FOLDER".into()));
            serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?
        }
        "copilot" => {
            let mut root: serde_json::Value = if existing.trim().is_empty() { serde_json::json!({}) } else { serde_json::from_str(&existing).map_err(|e| format!("Could not parse {}: {e}", file.display()))? };
            let config = root.as_object_mut().ok_or_else(|| "Copilot config must be a JSON object".to_string())?;
            let trusted = config.entry("trustedFolders").or_insert_with(|| serde_json::json!([]));
            let trusted = trusted.as_array_mut().ok_or_else(|| "Copilot trustedFolders must be an array".to_string())?;
            if !trusted.iter().any(|v| v.as_str().is_some_and(|s| s.eq_ignore_ascii_case(&path_key))) { trusted.push(serde_json::Value::String(path_key)); }
            serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?
        }
        "codex" => {
            let escaped = path_key.replace('\\', "\\\\").replace('"', "\\\"");
            let header = format!("[projects.\"{escaped}\"]");
            let mut lines = existing.lines().map(str::to_string).collect::<Vec<_>>();
            if let Some(start) = lines.iter().position(|line| line.trim() == header) {
                let end = lines.iter().enumerate().skip(start + 1).find(|(_, line)| line.trim_start().starts_with('[')).map(|(i, _)| i).unwrap_or(lines.len());
                if let Some(i) = (start + 1..end).find(|&i| lines[i].trim_start().starts_with("trust_level")) {
                    lines[i] = "trust_level = \"trusted\"".into();
                } else { lines.insert(end, "trust_level = \"trusted\"".into()); }
            } else {
                if !lines.is_empty() && !lines.last().is_some_and(|l| l.is_empty()) { lines.push(String::new()); }
                lines.push(header);
                lines.push("trust_level = \"trusted\"".into());
            }
            lines.join("\n") + "\n"
        }
        _ => unreachable!(),
    };
    if updated.len() > 1024 * 1024 { return Err("Refusing to write an implausibly large trust config".into()); }
    std::fs::write(&file, updated).map_err(|e| format!("Could not write {}: {e}", file.display()))
}

/// Write the Claude Code `--mcp-config` file and return its absolute path.
///
/// This file used to be written into every project as
/// `<project>/.spacron/mcp/claude.json`. It has no project-specific content —
/// just the server URL and the browser-tools toggle, both app-global — so a copy
/// per repo bought nothing and put the server's **auth token** in the user's
/// working tree, where an agent following the "commit as you go" brief could
/// publish it. `.git/info/exclude` covered that, but only for git checkouts and
/// only if the exclude write succeeded.
///
/// It now lives under the app config dir, one file per session: the URL inside
/// carries that agent's own token, so two launches must not share a file. The
/// caller contributes only a number to the name, so this cannot be steered
/// elsewhere.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_write_launch_config(
    content: String,
    session_id: Option<u32>,
    state: State<crate::state::AppState>,
) -> Result<String, String> {
    if content.len() > 1024 * 1024 {
        return Err("Refusing to write an implausibly large MCP config".to_string());
    }
    let name = match session_id {
        Some(id) => format!("claude-{id}.json"),
        None => "claude.json".to_string(),
    };
    let path = state.config_dir.join("mcp").join(name);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    }
    std::fs::write(&path, content)
        .map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    Ok(super::clean_path_buf(path).to_string_lossy().to_string())
}

/// Register a running agent with the MCP server so other agents can discover
/// and message it by name.
#[spacron_rpc_macro::spacron_command]
pub async fn mcp_register_agent(
    handle: State<'_, McpServer>,
    session_id: u32,
    name: String,
    preset: String,
    label: String,
    branch: Option<String>,
) -> Result<(), String> {
    handle
        .get()?
        .register_agent(session_id, &name, &preset, &label, branch)
        .await;
    Ok(())
}

/// Mirror the frontend's turn tracker into the MCP server, so `list_agents`
/// can tell one agent whether another is working, blocked or done.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_set_agent_status(
    handle: State<'_, McpServer>,
    session_id: u32,
    phase: String,
    task: Option<String>,
    since: Option<u64>,
) -> Result<(), String> {
    handle.get()?.set_agent_status(session_id, &phase, task, since)
}

/// Unregister an agent by session id (called when the agent's terminal exits).
#[spacron_rpc_macro::spacron_command]
pub async fn mcp_unregister_agent(
    handle: State<'_, McpServer>,
    session_id: u32,
) -> Result<(), String> {
    handle.get()?.unregister_agent(session_id).await;
    Ok(())
}

/// Get the port the MCP server is listening on, so the frontend can write
/// MCP config files for launched agents.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_server_port(handle: State<'_, McpServer>) -> Result<u16, String> {
    Ok(handle.get()?.port)
}

// ── Per-agent identity ───────────────────────────────────────────────────────
//
// Three commands mirroring `agent-hook-signals.ts`'s prepare → attach →
// discard, for the same reason: the credential has to exist before the PTY
// does, because it goes into the launch command.

/// Mint a per-launch MCP token and return the SSE URL carrying it.
///
/// Returned as a whole URL, like [`mcp_server_url`], so a caller cannot
/// assemble it wrongly — and returned *with* the bare token so the caller can
/// bind it once the session exists.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_open_agent_channel(handle: State<'_, McpServer>) -> Result<AgentChannel, String> {
    let handle = handle.get()?;
    let token = handle.mint_agent_token();
    Ok(AgentChannel {
        url: format!("http://127.0.0.1:{}/sse?token={}", handle.port, token),
        http_url: format!("http://127.0.0.1:{}/mcp?token={}", handle.port, token),
        token,
    })
}

/// A per-launch MCP credential, in the two transport flavours agents use.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentChannel {
    /// SSE URL (Claude Code).
    pub url: String,
    /// Streamable HTTP URL (Codex and friends).
    pub http_url: String,
    /// The bare token, to hand back to [`mcp_bind_agent_channel`].
    pub token: String,
}

/// Bind a minted token to the PTY session that was launched with it.
///
/// Returns `false` for a token this server did not mint, which is the guard
/// that stops an arbitrary string being claimed as an agent's identity.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_bind_agent_channel(
    handle: State<'_, McpServer>,
    token: String,
    session_id: u32,
) -> Result<bool, String> {
    Ok(handle.get()?.bind_agent_token(&token, session_id))
}

/// Drop a token whose launch never happened.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_close_agent_channel(
    handle: State<'_, McpServer>,
    token: String,
) -> Result<(), String> {
    handle.get()?.close_agent_token(&token);
    Ok(())
}

/// The full authenticated SSE URL to write into an agent's MCP config.
///
/// Returned whole rather than as port + token so callers can't assemble it
/// wrongly and silently produce a config that fails to authenticate.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_server_url(handle: State<'_, McpServer>) -> Result<String, String> {
    let handle = handle.get()?;
    Ok(format!(
        "http://127.0.0.1:{}/sse?token={}",
        handle.port, handle.token
    ))
}

/// The full authenticated **Streamable HTTP** URL.
///
/// Not interchangeable with [`mcp_server_url`]: Codex CLI supports only this
/// transport, and several others (Gemini CLI, droid, opencode, Cursor) prefer
/// it. Handing one of them the `/sse` URL under an `http` transport type, or
/// vice versa, produces a connection failure that surfaces as an auth prompt.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_server_http_url(handle: State<'_, McpServer>) -> Result<String, String> {
    let handle = handle.get()?;
    Ok(format!(
        "http://127.0.0.1:{}/mcp?token={}",
        handle.port, handle.token
    ))
}

/// Report the outcome of a prompt delivery back to the waiting MCP tool call.
///
/// `send_to_agent` and `bounce_task` hand the message to the frontend rather than
/// writing it to the PTY, because getting text into an agent's TUI means pasting,
/// waiting for the composer to settle, and pressing Enter with confirmation —
/// none of which Rust can observe. They block until this comes back, so a
/// delivery that silently failed is reported as a failure instead of a success.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_deliver_respond(
    handle: State<'_, McpServer>,
    request_id: String,
    success: bool,
    error: Option<String>,
) -> Result<(), String> {
    let result = if success {
        Ok(serde_json::Value::Bool(true))
    } else {
        Err(error.unwrap_or_else(|| "The agent did not accept the message.".to_string()))
    };
    handle.get()?.resolve_send_request(&request_id, result);
    Ok(())
}

/// Report the outcome of a frontend-executed MCP app action (projects, project
/// chats, bots navigation, Agent Arena) back to the waiting MCP tool call.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_app_action_respond(
    handle: State<'_, McpServer>,
    request_id: String,
    success: bool,
    data: Option<serde_json::Value>,
    error: Option<String>,
) -> Result<(), String> {
    let result = if success {
        Ok(data.unwrap_or(serde_json::Value::Null))
    } else {
        Err(error.unwrap_or_else(|| "The Spacron app could not complete that action.".to_string()))
    };
    handle.get()?.resolve_send_request(&request_id, result);
    Ok(())
}

/// Tell the MCP server which project is open.
///
/// `delegate_task` waits on a file under the project's `.spacron/reports/`, and
/// the server has no other way to learn where the project lives — the frontend
/// owns that. Called on project open and on switch; passing `None` (no project)
/// makes `delegate_task` refuse rather than guess.
#[spacron_rpc_macro::spacron_command]
pub async fn mcp_set_project_root(
    handle: State<'_, McpServer>,
    root: Option<String>,
) -> Result<(), String> {
    *handle.get()?.project_root.lock().await = root.filter(|r| !r.trim().is_empty());
    Ok(())
}

/// Write (or clear) a structured-chat subagent's report file so a waiting
/// `delegate_task` / `check_task` call receives the child's result even when
/// the child answered in chat without writing `.spacron/reports/<name>.md`.
#[spacron_rpc_macro::spacron_command]
pub async fn mcp_write_worker_report(
    handle: State<'_, McpServer>,
    name: String,
    kind: String,
    content: String,
) -> Result<bool, String> {
    handle.get()?.write_worker_report(&name, &kind, &content).await
}

/// Tell the MCP server which agents this install can launch.
///
/// The roster is the frontend's: built-in presets minus the ones the user
/// removed, plus every custom agent they added. The server needs it so
/// `spawn_agent` and `delegate_task` can advertise the real set in their tool
/// schemas and resolve a display name to a launch command — otherwise a
/// delegating agent is guessing from a list baked in at compile time, and the
/// user's own agents are invisible to it.
///
/// Pushed on startup and again whenever the roster changes; the notify ping
/// makes connected clients re-read `tools/list`.
#[spacron_rpc_macro::spacron_command]
pub async fn mcp_set_agent_presets(
    handle: State<'_, McpServer>,
    presets: Vec<AgentPreset>,
) -> Result<(), String> {
    let cleaned: Vec<AgentPreset> = presets
        .into_iter()
        .filter(|p| !p.command.trim().is_empty())
        .map(|p| AgentPreset {
            command: p.command.trim().to_string(),
            name: p.name.trim().to_string(),
        })
        .collect();
    let handle = handle.get()?;
    *handle.agent_presets.lock().await = cleaned;
    handle.notify_tools_changed();
    Ok(())
}

/// Tell the MCP server which assistant names this app uses ("Trinity", "Iris", …).
///
/// The list lives in `src/lib/services/orchestrator/agent-names.ts` and is pushed
/// here rather than duplicated in Rust, so the pane badge of an agent the user
/// spawned and the pane badge of one an orchestrator delegated to are drawn from
/// one list. The server needs it because `delegate_task` decides a worker's name
/// before the spawn reaches the frontend — the name is the caller's handle and
/// the worker's report filename, so it cannot be assigned afterwards.
///
/// An empty list leaves the server on its uuid fallback, which is what the
/// startup window before the first push looks like.
#[spacron_rpc_macro::spacron_command]
pub async fn mcp_set_assistant_names(
    handle: State<'_, McpServer>,
    names: Vec<String>,
) -> Result<(), String> {
    let cleaned: Vec<String> = names
        .into_iter()
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .collect();
    *handle.get()?.assistant_names.lock().await = cleaned;
    Ok(())
}

/// Publish Settings > Media generation to the MCP server, so an agent's
/// `generate_image` / `generate_video` call uses the provider and models the
/// user picked. Pushed on startup and on every change.
#[spacron_rpc_macro::spacron_command]
pub async fn mcp_set_media_settings(
    handle: State<'_, McpServer>,
    settings: crate::mcp::MediaSettings,
) -> Result<(), String> {
    *handle.get()?.media_settings.lock().await = settings;
    Ok(())
}

/// Run one emulator tool on behalf of the in-app orchestrator.
///
/// The orchestrator is not an MCP client — it lives in the frontend, on the
/// other side of the HTTP server from the CLI agents. This is the seam that
/// gives it the same device control they have, routed to the same handlers so
/// the two cannot drift apart. The name is checked against the allowlist here
/// rather than trusted from the caller, because `name` reaches this command
/// straight from a model's tool call.
#[spacron_rpc_macro::spacron_command]
pub async fn mcp_call_emulator_tool(
    name: String,
    args: serde_json::Value,
) -> Result<String, String> {
    if !crate::mcp::ORCHESTRATOR_EMULATOR_TOOLS.contains(&name.as_str()) {
        return Err(format!(
            "'{name}' is not an emulator tool. Available: {}.",
            crate::mcp::ORCHESTRATOR_EMULATOR_TOOLS.join(", ")
        ));
    }
    crate::mcp::call_emulator_tool(&name, args).await
}

/// Whether computer use can run on this platform at all (Windows only for now).
/// The Settings row uses it to explain itself instead of offering a switch that
/// would do nothing.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_computer_use_supported() -> bool {
    crate::desktop::supported()
}

/// The user's `Allow computer use` switch.
///
/// Off here until the app pushes the saved value (on by default) at startup. Turning it off withdraws every grant
/// and declines any open permission dialog; either way connected agents are
/// told to re-read `tools/list`, so the tools appear or vanish without a restart.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_set_computer_use(handle: State<'_, McpServer>, enabled: bool) -> Result<(), String> {
    let handle = handle.get()?;
    handle.desktop.set_enabled(enabled);
    handle.notify_tools_changed();
    Ok(())
}

/// The user's `Let agents use Jev` switch and the Jev source it uses.
///
/// Off by default and pushed on startup, like computer use: while off the
/// `jev_classify` tool is not listed at all, and connected agents are told to
/// re-read `tools/list` whenever it changes.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_set_jev_tool(handle: State<'_, McpServer>, enabled: bool, provider: String) -> Result<(), String> {
    crate::commands::jev::set_agent_tool(enabled, provider);
    handle.get()?.notify_tools_changed();
    Ok(())
}

/// The user's `In-app browser` switch (Settings → Agents → Browser).
///
/// While off, all in-app Chromium CDP `browser_*` tools are hidden from
/// `tools/list` and blocked if called; toggling it notifies connected agents
/// via `notifications/tools/list_changed`.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_set_browser_control(handle: State<'_, McpServer>, enabled: bool) -> Result<(), String> {
    crate::mcp::set_browser_control_enabled(enabled);
    handle.get()?.notify_tools_changed();
    Ok(())
}

/// The user's answer to a computer-use permission dialog. The agent's tool call
/// is blocked on this (see `desktop::DesktopState::ensure`).
#[spacron_rpc_macro::spacron_command]
pub fn mcp_desktop_grant_respond(
    handle: State<'_, McpServer>,
    request_id: String,
    allow: bool,
) -> Result<(), String> {
    handle.get()?.desktop.respond(&request_id, allow);
    Ok(())
}

/// Run one computer-use tool on behalf of the in-app orchestrator.
///
/// Same handlers, grants, lease and checks as a CLI agent's call — the only
/// differences are the identity (the chat conversation, whose grants end with
/// the turn) and that screenshots come back as a file path, because the
/// orchestrator's providers cannot see images. `name` comes straight from a
/// model's tool call, so it is checked against the tool list here.
#[spacron_rpc_macro::spacron_command]
pub async fn mcp_call_desktop_tool(
    handle: State<'_, McpServer>,
    chat_id: String,
    name: String,
    args: serde_json::Value,
) -> Result<ToolText, String> {
    if !crate::desktop::is_desktop_tool(&name) {
        return Err(format!("'{name}' is not a computer-use tool."));
    }
    if chat_id.trim().is_empty() {
        return Err("Computer use needs the chat's id.".into());
    }
    let desktop = handle.get()?.desktop.clone();
    let caller = desktop_chat_caller(chat_id);
    let result = crate::desktop::call_tool(&desktop, caller, &name, args.as_object()).await?;
    Ok(ToolText {
        text: result["content"][0]["text"].as_str().unwrap_or_default().to_string(),
        images: result["images"]
            .as_array()
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default(),
    })
}

/// The chat or live voice call asking. A voice call's id starts with `voice:`,
/// and the permission dialog, border and log name it as such.
fn desktop_chat_caller(chat_id: String) -> crate::desktop::DesktopCaller {
    let agent_name = chat_id.starts_with("voice:").then(|| "Live Voice".to_string());
    crate::desktop::DesktopCaller { key: crate::desktop::CallerKey::Chat(chat_id), agent_name }
}

/// One picture of a window for a live voice call. `reason` is given when the
/// model asks to look (the user may be asked); the repeating live view leaves it
/// out and only ever works on a window already allowed.
#[spacron_rpc_macro::spacron_command]
pub async fn mcp_desktop_live_frame(
    handle: State<'_, McpServer>,
    chat_id: String,
    window: String,
    reason: Option<String>,
) -> Result<crate::desktop::LiveFrame, String> {
    if chat_id.trim().is_empty() {
        return Err("Computer use needs the chat's id.".into());
    }
    let desktop = handle.get()?.desktop.clone();
    crate::desktop::live_frame(&desktop, desktop_chat_caller(chat_id), window, reason).await
}

/// A tool's text for the chat, plus any screenshot files it saved. The images
/// are attached only for models that accept them; the text always goes.
#[derive(serde::Serialize)]
pub struct ToolText {
    text: String,
    images: Vec<String>,
}

/// A chat turn ended (finished, failed or was cancelled): its computer-use
/// grants end with it.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_desktop_end_chat_turn(handle: State<'_, McpServer>, chat_id: String) -> Result<(), String> {
    handle.get()?.desktop.end_chat_turn(&chat_id);
    Ok(())
}

/// Yield the mouse/keyboard input lease held by a chat or Live Voice caller
/// without dropping its window permissions, so another agent (such as the
/// computer agent on hand-off) can take control immediately.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_desktop_release_lease(handle: State<'_, McpServer>, chat_id: String) -> Result<(), String> {
    handle.get()?.desktop.release_lease_for_chat(&chat_id);
    Ok(())
}

/// Every computer-use permission currently granted, for Settings.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_desktop_grants(handle: State<'_, McpServer>) -> Result<Vec<crate::desktop::GrantSummary>, String> {
    Ok(handle.get()?.desktop.active_grants())
}

/// Publish the user's on-demand (`stdio`) MCP server specs to Spacron's local
/// `/lazy/{key}` proxy so agent CLIs connect via lightweight HTTP and only
/// spawn a shared child process when a tool is actually listed or called.
#[spacron_rpc_macro::spacron_command]
pub async fn mcp_set_lazy_servers(
    handle: State<'_, McpServer>,
    servers: std::collections::HashMap<String, crate::commands::mcp_client::McpServerSpec>,
) -> Result<(), String> {
    let h = handle.get()?;
    let removed: Vec<String> = {
        let mut map = h.lazy_servers.lock().await;
        let gone: Vec<String> = map
            .iter()
            .filter(|(k, prev)| servers.get(*k) != Some(*prev))
            .map(|(k, _)| k.clone())
            .collect();
        *map = servers;
        gone
    };
    for key in removed {
        crate::commands::mcp_client::lazy_close(&key).await;
    }
    Ok(())
}

/// Withdraw every permission one agent or chat holds.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_desktop_revoke(handle: State<'_, McpServer>, caller: String) -> Result<(), String> {
    handle.get()?.desktop.revoke(&caller);
    Ok(())
}

/// Withdraw all computer-use permissions when the shell receives the stop shortcut.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_desktop_stop(handle: State<'_, McpServer>) -> Result<(), String> {
    handle.get()?.desktop.stop_by_shortcut();
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopActivity {
    entries: Vec<crate::desktop::ActivityEntry>,
    log_path: Option<String>,
}

/// Recent computer-use actions (newest first) and where the full log lives.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_desktop_activity(handle: State<'_, McpServer>) -> Result<DesktopActivity, String> {
    Ok(DesktopActivity {
        entries: handle.get()?.desktop.recent_activity(),
        log_path: crate::desktop::activity_log_path().map(|p| p.display().to_string()),
    })
}

/// Apps (image names such as `slack.exe`) the user never wants agents to see
/// or control, on top of the built-in list.
#[spacron_rpc_macro::spacron_command]
pub fn mcp_desktop_set_blocked_apps(handle: State<'_, McpServer>, apps: Vec<String>) -> Result<(), String> {
    handle.get()?.desktop.set_blocked_apps(apps);
    Ok(())
}

/// Open an app, move a window or change the sound without an agent
/// (`quick-commands.ts`). Null means it was not clear enough, so ask the agent.
#[spacron_rpc_macro::spacron_command]
pub async fn desktop_quick_action(
    action: String,
    target: Option<String>,
    amount: Option<f32>,
    app: crate::rpc::HostHandle,
) -> Result<Option<String>, String> {
    if action == "open_url" {
        let url = url::Url::parse(target.as_deref().unwrap_or_default()).map_err(|e| e.to_string())?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err("Only web addresses can be opened".into());
        }
        app.open_external(url.as_str()).map_err(|e| format!("Could not open the browser: {e}"))?;
        return Ok(Some(String::new()));
    }
    crate::desktop::quick_action(action, target.unwrap_or_default(), amount).await
}

/// Capture the window in front, Spacron included (screenshot + optional UI text)
/// for the user-triggered SnapShots shortcut.
#[spacron_rpc_macro::spacron_command]
pub async fn desktop_snapshot_foreground(include_app_text: Option<bool>) -> Result<crate::desktop::DesktopSnapshot, String> {
    crate::desktop::snapshot_foreground(include_app_text.unwrap_or(true)).await
}

/// Save an area or whole-screen SnapShot the app took, or one the user drew on.
#[spacron_rpc_macro::spacron_command]
pub async fn desktop_snapshot_save(png_base64: String, title: String) -> Result<crate::desktop::DesktopSnapshot, String> {
    use base64::Engine as _;
    // Base64 of 20 MB, the same limit as other pictures the app accepts.
    if png_base64.len() > 28 * 1024 * 1024 {
        return Err("The snapshot is too large.".into());
    }
    let png = base64::engine::general_purpose::STANDARD
        .decode(png_base64.trim())
        .map_err(|_| "The snapshot was not a valid picture.".to_string())?;
    tokio::task::spawn_blocking(move || crate::desktop::save_snapshot(&png, title.trim()))
        .await
        .map_err(|e| e.to_string())?
}
