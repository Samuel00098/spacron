mod acp;
mod commands;
mod desktop;
mod error;
mod lsp;
mod mcp;
mod pi;
mod preview;
mod project_sync;
pub mod pty;
// Headless remote-workspace server: reuses the PTY core over a WebSocket so the
// desktop app can attach to a workspace running on a remote box. See
// `docs/remote-workspace.md`. Compiled into the lib; run by `spacron-server`.
pub mod remote;
pub mod rpc;
pub mod state;
mod theme;
mod workspace;
mod worktree_snapshot;

use state::AppState;
use std::io;
use std::path::PathBuf;
use std::sync::Arc;

/// Boot the full Spacron backend inside `spacron-daemon` (for Electron).
pub fn boot_daemon_context(
    config_dir: PathBuf,
    daemon: Arc<rpc::host::DaemonHost>,
) -> (Arc<rpc::RpcContext>, Option<u16>) {
    let host = rpc::HostHandle::from_daemon(Arc::clone(&daemon));
    rpc::host::set_daemon_host(host.clone());
    let app_state = AppState::new(config_dir.clone());
    let pty_manager = app_state.pty_manager.clone();

    commands::local_bots::start(&config_dir);
    commands::secrets::agent_turn::start_capability_refresh(host.clone());
    commands::images::allow_image_dirs(&host, &config_dir);

    let read_cb: mcp::ReadFn = {
        let pm = pty_manager.clone();
        Arc::new(move |session_id| match pm.get(session_id) {
            Some(session) => session.read_output(),
            None => Vec::new(),
        })
    };

    let spawn_fn: mcp::SpawnFn = {
        let h = host.clone();
        Arc::new(move |req| {
            let _ = h.emit("mcp:spawn-agent", &req);
        })
    };

    let deliver_emit_fn: mcp::DeliverEmitFn = {
        let h = host.clone();
        Arc::new(move |request_id, session_id, message| {
            let _ = h.emit(
                "mcp:deliver-prompt",
                serde_json::json!({
                    "request_id": request_id,
                    "session_id": session_id,
                    "message": message,
                }),
            );
        })
    };

    let report_fn: mcp::ReportFn = {
        let h = host.clone();
        Arc::new(move |report| {
            let _ = h.emit("mcp:agent-report", &report);
        })
    };

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let shortcut_host = host.clone();
        desktop::set_stop_shortcut_registrar(Arc::new(move |on| {
            shortcut_host.notify_shell(
                "desktop.stopShortcut",
                serde_json::json!({ "enabled": on }),
            );
            true
        }));
    }

    {
        let link_h = host.clone();
        commands::remote_link::set_emitter(Arc::new(move |event, payload| {
            let _ = link_h.emit(event, payload);
        }));
    }

    let desktop_hooks = {
        let grant_h = host.clone();
        let indicator_h = host.clone();
        let notice_h = host.clone();
        let stopped_h = host.clone();
        desktop::DesktopHooks {
            grant: Arc::new(move |request| {
                let _ = grant_h.emit("mcp:desktop-grant-request", request);
            }),
            indicator: Arc::new(move |state| {
                let payload = match state {
                    Some(ind) => serde_json::to_value(ind).unwrap_or(serde_json::Value::Null),
                    None => serde_json::Value::Null,
                };
                indicator_h.notify_shell("desktop.indicator", payload);
            }),
            notice: Arc::new(move |message| {
                let _ = notice_h.emit("mcp:desktop-notice", message);
            }),
            stopped: Arc::new(move || {
                let _ = stopped_h.emit("mcp:desktop-stopped", serde_json::json!({}));
            }),
        }
    };

    let mut ctx = rpc::RpcContext::new(host.clone());
    ctx.manage(app_state);
    ctx.manage(Arc::new(commands::browser_tools::BrowserSessions::default()));
    ctx.manage(Arc::new(commands::mcp_client::McpClients::default()));

    let mcp_port = match mcp::start(0, read_cb, spawn_fn, deliver_emit_fn, report_fn, desktop_hooks) {
        Ok((handle, port)) => {
            ctx.manage(mcp::McpServer(Some(handle)));
            eprintln!("[spacron-daemon] MCP server started on port {}", port);
            Some(port)
        }
        Err(e) => {
            eprintln!("[spacron-daemon] Failed to start MCP server: {}", e);
            ctx.manage(mcp::McpServer(None));
            None
        }
    };

    (Arc::new(ctx), mcp_port)
}

/// Best-effort cleanup when `spacron-daemon` exits.
pub fn shutdown_daemon(ctx: &rpc::RpcContext) {
    if let Ok(state) = ctx.state::<AppState>() {
        state.preview_manager.flush_cookies();
    }
    let _ = commands::file_system::clear_pasted_images();
    commands::deepseek_harness::shutdown_all();
}

/// Relocate the previous ("Soryq") config directory to the current one on first
/// launch after the rename. Best-effort: it never panics, and it refuses to run
/// if the destination already holds data, so it can never clobber the renamed
/// build's own files.
pub fn migrate_legacy_config_dir(old_dir: &std::path::Path, new_dir: &std::path::Path) {
    if !old_dir.is_dir() {
        return;
    }

    let new_has_data = std::fs::read_dir(new_dir)
        .map(|mut entries| entries.next().is_some())
        .unwrap_or(false);
    if new_has_data {
        return;
    }

    if new_dir.exists() {
        let _ = std::fs::remove_dir(new_dir);
    }

    match std::fs::rename(old_dir, new_dir) {
        Ok(()) => eprintln!("[spacron] migrated data from {old_dir:?} to {new_dir:?}"),
        Err(_) => match copy_dir_recursive(old_dir, new_dir) {
            Ok(()) => eprintln!("[spacron] copied data from {old_dir:?} to {new_dir:?}"),
            Err(err) => eprintln!("[spacron] legacy data migration failed: {err}"),
        },
    }
}

/// Recursively copy `src` into `dst`, creating directories as needed. Symlinks are
/// skipped (app data contains none) to avoid following links outside the tree.
fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else if file_type.is_symlink() {
            continue;
        } else {
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}
