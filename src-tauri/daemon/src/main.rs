use anyhow::Context;
use spacron_lib::rpc::host::DaemonHost;
use spacron_lib::rpc::registry::build_registry;
use spacron_lib::rpc::server::build_router;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::sync::oneshot;

fn main() -> anyhow::Result<()> {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .context("failed to build tokio runtime")?;

    spacron_lib::rpc::runtime::init(rt.handle().clone());

    rt.block_on(async_main())
}

async fn async_main() -> anyhow::Result<()> {
    // Auth secret: Electron pipes a per-launch 256-bit hex token on stdin
    // line 1 (or sets SPACRON_DAEMON_TOKEN for local smoke tests). Never CLI args.
    let (token, stdin_eof_rx) = read_auth_token_and_watch_parent()?;

    let base_config_dir = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    let config_dir = base_config_dir.join("spacron");
    spacron_lib::migrate_legacy_config_dir(&base_config_dir.join("soryq"), &config_dir);
    std::fs::create_dir_all(&config_dir).context("failed to create spacron config directory")?;

    let daemon_host = DaemonHost::new(config_dir.clone());
    let (ctx, mcp_port) = spacron_lib::boot_daemon_context(config_dir, Arc::clone(&daemon_host));
    let registry = Arc::new(build_registry());

    let router = build_router(token, Arc::clone(&ctx), daemon_host, registry);

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .context("failed to bind loopback daemon listener")?;
    let port = listener.local_addr()?.port();

    // Handshake line consumed by Electron's DaemonSupervisor.
    let handshake = serde_json::json!({
        "port": port,
        "mcpPort": mcp_port,
        "pid": std::process::id(),
    });
    {
        let mut stdout = std::io::stdout().lock();
        writeln!(stdout, "{handshake}")?;
        stdout.flush()?;
    }

    eprintln!("[spacron-daemon] listening on 127.0.0.1:{port} (mcp={mcp_port:?})");

    let shutdown = async move {
        let ctrl_c = async {
            let _ = tokio::signal::ctrl_c().await;
        };
        let parent_gone = async {
            let _ = stdin_eof_rx.await;
        };
        tokio::select! {
            _ = ctrl_c => { eprintln!("[spacron-daemon] received ctrl-c, shutting down"); }
            _ = parent_gone => { eprintln!("[spacron-daemon] parent stdin closed, shutting down"); }
        }
    };

    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown)
        .await
        .context("daemon HTTP server error")?;

    spacron_lib::shutdown_daemon(&ctx);
    Ok(())
}

/// Read the bearer token from `SPACRON_DAEMON_TOKEN` or line 1 of stdin, and
/// spawn a watcher thread that fires the returned oneshot when stdin closes
/// (so the daemon automatically exits if Electron dies).
fn read_auth_token_and_watch_parent() -> anyhow::Result<(String, oneshot::Receiver<()>)> {
    let (eof_tx, eof_rx) = oneshot::channel();
    let env_token = std::env::var("SPACRON_DAEMON_TOKEN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let watch_stdin = std::env::var("SPACRON_DAEMON_NO_STDIN_WATCH").is_err();

    if let Some(token) = env_token {
        if watch_stdin {
            std::thread::Builder::new()
                .name("spacron-parent-watch".into())
                .spawn(move || {
                    let stdin = std::io::stdin();
                    let mut lock = stdin.lock();
                    let mut line = String::new();
                    loop {
                        line.clear();
                        match lock.read_line(&mut line) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {}
                        }
                    }
                    let _ = eof_tx.send(());
                })
                .ok();
        } else {
            // Keep sender alive in a detached leak only for standalone manual testing.
            std::mem::forget(eof_tx);
        }
        return Ok((token, eof_rx));
    }

    // Read token from line 1 of stdin, then keep reading until EOF.
    let (tok_tx, tok_rx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("spacron-stdin-token".into())
        .spawn(move || {
            let stdin = std::io::stdin();
            let mut lock = stdin.lock();
            let mut first = String::new();
            let res = match lock.read_line(&mut first) {
                Ok(0) => Err(anyhow::anyhow!("stdin closed before auth token arrived")),
                Ok(_) => {
                    let tok = first.trim().to_string();
                    if tok.is_empty() {
                        Err(anyhow::anyhow!("empty auth token on stdin"))
                    } else {
                        Ok(tok)
                    }
                }
                Err(e) => Err(anyhow::anyhow!("failed to read auth token from stdin: {e}")),
            };
            let ok = res.is_ok();
            let _ = tok_tx.send(res);
            if ok && watch_stdin {
                let mut line = String::new();
                loop {
                    line.clear();
                    match lock.read_line(&mut line) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {}
                    }
                }
                let _ = eof_tx.send(());
            }
        })
        .context("failed to spawn stdin reader thread")?;

    let token = tok_rx
        .recv()
        .context("stdin reader exited before sending token")??;
    Ok((token, eof_rx))
}
