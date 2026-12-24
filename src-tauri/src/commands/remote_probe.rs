//! Asks one saved server whether it is up and who it is, without making it the
//! active workspace.
//!
//! Done here rather than from the WebView because a browser WebSocket reports
//! every failure the same way: only this side can tell a machine that is off
//! from one that refused the saved token.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, http::HeaderValue, Error, Message};

use super::remote_relay::{connect_upstream, default_tls_config, upstream_authority};

/// Covers a sleeping machine or a dead Tailscale route, where the TCP connect
/// would otherwise hang far longer. The server delays a refused token by 1s.
const PROBE_TIMEOUT: Duration = Duration::from_secs(6);

/// `{ state, machine?, detail? }`. `state` is `online`, `unauthorized` or
/// `offline`; `machine` is null when the server predates `machine_info`.
#[spacron_rpc_macro::spacron_command(async)]
pub async fn remote_machine_probe(id: String, url: String) -> Result<Value, String> {
    let token = super::secrets::remote_token_get(id)?.unwrap_or_default();
    Ok(probe(&url, &token, PROBE_TIMEOUT).await)
}

async fn probe(url: &str, token: &str, timeout: Duration) -> Value {
    if token.is_empty() {
        return json!({ "state": "unauthorized", "detail": "No token is saved for this server." });
    }
    match tokio::time::timeout(timeout, ask(url, token)).await {
        Ok(Ok(machine)) => json!({ "state": "online", "machine": machine }),
        Ok(Err(Failure::Refused)) => json!({ "state": "unauthorized", "detail": "The server refused the saved token." }),
        Ok(Err(Failure::Other(detail))) => json!({ "state": "offline", "detail": detail }),
        Err(_) => json!({ "state": "offline", "detail": "The server did not answer in time." }),
    }
}

enum Failure {
    Refused,
    Other(String),
}

async fn ask(url: &str, token: &str) -> Result<Value, Failure> {
    let (scheme, authority) = upstream_authority(url).map_err(Failure::Other)?;
    let tls = match scheme.as_str() {
        "wss" => Some(default_tls_config().map_err(Failure::Other)?),
        _ => None,
    };
    let stream = connect_upstream(&scheme, &authority, tls.as_ref()).await.map_err(Failure::Other)?;
    let mut request = url
        .into_client_request()
        .map_err(|e| Failure::Other(format!("Invalid remote URL: {e}")))?;
    let protocols = HeaderValue::from_str(&format!("spacron.v1, token.{token}")).map_err(|_| Failure::Refused)?;
    request.headers_mut().insert("Sec-WebSocket-Protocol", protocols);
    let (mut ws, _) = tokio_tungstenite::client_async(request, stream).await.map_err(|e| match e {
        Error::Http(resp) if resp.status() == 401 => Failure::Refused,
        Error::Http(resp) => Failure::Other(format!("The server answered {}.", resp.status())),
        other => Failure::Other(format!("Could not reach the server: {other}")),
    })?;

    let call = json!({ "t": "invoke", "reqId": 1, "cmd": "machine_info", "args": {} });
    ws.send(Message::Text(call.to_string().into()))
        .await
        .map_err(|e| Failure::Other(e.to_string()))?;
    while let Some(msg) = ws.next().await {
        let msg = msg.map_err(|e| Failure::Other(e.to_string()))?;
        // The server also sends chat events to every client; skip those.
        let Message::Text(text) = msg else { continue };
        let reply: Value = serde_json::from_str(text.as_str()).unwrap_or_default();
        if reply["reqId"].as_u64() != Some(1) {
            continue;
        }
        let machine = match reply["t"].as_str() {
            Some("invokeOk") => reply["value"].clone(),
            // An older server: up and signed in, but it cannot say who it is.
            _ => Value::Null,
        };
        let _ = ws.close(None).await;
        return Ok(machine);
    }
    Err(Failure::Other("The server closed the connection.".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn free_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    #[tokio::test]
    async fn tells_online_refused_and_offline_apart() {
        let dir = tempfile::tempdir().unwrap();
        let port = free_port();
        let cfg = crate::remote::ServerConfig {
            workspace: dir.path().to_path_buf(),
            port,
            token: "right-token".into(),
            auto_commit_interval: None,
            tls: None,
        };
        tokio::spawn(async move { let _ = crate::remote::serve(cfg).await; });
        for _ in 0..100 {
            if tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_ok() { break; }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let url = format!("ws://127.0.0.1:{port}/pty");

        let up = probe(&url, "right-token", PROBE_TIMEOUT).await;
        assert_eq!(up["state"], "online", "{up}");
        assert!(up["machine"]["id"].is_string(), "{up}");
        assert_eq!(up["machine"]["os"], std::env::consts::OS);
        let again = probe(&url, "right-token", PROBE_TIMEOUT).await;
        assert_eq!(again["machine"]["id"], up["machine"]["id"]);

        assert_eq!(probe(&url, "wrong-token", PROBE_TIMEOUT).await["state"], "unauthorized");
        assert_eq!(probe(&url, "", PROBE_TIMEOUT).await["state"], "unauthorized");

        let dead = format!("ws://127.0.0.1:{}/pty", free_port());
        assert_eq!(probe(&dead, "right-token", PROBE_TIMEOUT).await["state"], "offline");
    }

    #[tokio::test]
    async fn a_machine_that_accepts_but_never_answers_is_offline() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/pty", listener.local_addr().unwrap());
        assert_eq!(probe(&url, "t", Duration::from_millis(200)).await["state"], "offline");
    }
}
