use crate::rpc::host::{DaemonHost, WsOutFrame};
use crate::rpc::registry::RpcRegistry;
use crate::rpc::{RpcContext, RpcOutput};
use axum::body::{Body, Bytes};
use axum::extract::ws::{Message, WebSocket};
use axum::extract::{DefaultBodyLimit, FromRequest, Path, Query, Request, State, WebSocketUpgrade};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

#[derive(Clone)]
struct ServerState {
    token: Arc<String>,
    ctx: Arc<RpcContext>,
    daemon: Arc<DaemonHost>,
    registry: Arc<RpcRegistry>,
}

const RPC_BODY_LIMIT: usize = 2 * 1024 * 1024;
// Clipboard bytes travel as JSON integers, taking up to four bytes each.
const PASTED_IMAGE_RPC_BODY_LIMIT: usize = 64 * 1024 * 1024;

fn verify_token(expected: &str, candidate: &str) -> bool {
    let a = expected.as_bytes();
    let b = candidate.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn check_auth(headers: &HeaderMap, query_token: Option<&str>, expected: &str) -> bool {
    if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(bearer) = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer ")) {
            return verify_token(expected, bearer.trim());
        }
    }
    if let Some(tok) = query_token {
        return verify_token(expected, tok);
    }
    false
}

/// Build the Axum loopback router for `spacron-daemon`.
pub fn build_router(
    token: String,
    ctx: Arc<RpcContext>,
    daemon: Arc<DaemonHost>,
    registry: Arc<RpcRegistry>,
) -> Router {
    let state = ServerState {
        token: Arc::new(token),
        ctx,
        daemon,
        registry,
    };

    Router::new()
        .route("/health", get(health_handler))
        .route("/rpc/{cmd}", post(rpc_handler))
        .route("/ws", get(ws_handler))
        .route("/asset", get(asset_handler))
        .with_state(state)
}

async fn health_handler() -> impl IntoResponse {
    (StatusCode::OK, axum::Json(json!({ "ok": true })))
}

async fn rpc_handler(
    State(state): State<ServerState>,
    Path(cmd): Path<String>,
    mut request: Request,
) -> Response {
    if !check_auth(request.headers(), None, &state.token) {
        return (
            StatusCode::UNAUTHORIZED,
            axum::Json(json!({ "error": "Unauthorized" })),
        )
            .into_response();
    }

    let image_upload = cmd == "save_pasted_image";
    let limit = if image_upload { PASTED_IMAGE_RPC_BODY_LIMIT } else { RPC_BODY_LIMIT };
    DefaultBodyLimit::max(limit).apply(&mut request);
    let body = match Bytes::from_request(request, &state).await {
        Ok(body) => body,
        Err(error) => {
            let too_large = error.status() == StatusCode::PAYLOAD_TOO_LARGE;
            let (status, message) = if too_large && image_upload {
                (StatusCode::PAYLOAD_TOO_LARGE, "Pasted image is too large to upload. Try a smaller image.")
            } else if too_large {
                (StatusCode::PAYLOAD_TOO_LARGE, "RPC request is too large.")
            } else {
                (StatusCode::BAD_REQUEST, "Could not read RPC request body.")
            };
            return (status, axum::Json(json!({ "error": message }))).into_response();
        }
    };

    let args: Value = if body.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice(&body) {
            Ok(v) => v,
            Err(e) => {
                return (
                    StatusCode::BAD_REQUEST,
                    axum::Json(json!({ "error": format!("Invalid JSON arguments: {e}") })),
                )
                    .into_response();
            }
        }
    };

    match state.registry.call(&cmd, state.ctx.clone(), args).await {
        Ok(RpcOutput::Json(val)) => (StatusCode::OK, axum::Json(val)).into_response(),
        Ok(RpcOutput::Binary(bytes)) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .body(Body::from(bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            axum::Json(json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct TokenQuery {
    token: Option<String>,
}

async fn ws_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(query): Query<TokenQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if !check_auth(&headers, query.token.as_deref(), &state.token) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    ws.max_message_size(64 * 1024 * 1024)
        .on_upgrade(move |socket| handle_ws(socket, state))
}

async fn handle_ws(socket: WebSocket, state: ServerState) {
    let (mut sink, mut stream) = socket.split();
    let mut rx = state.daemon.subscribe();

    // Forward daemon events, channel frames, and reverse-RPC requests to Electron.
    let send_task = tokio::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(frame) => {
                    let msg = match frame {
                        WsOutFrame::Event { event, payload } => {
                            let text = json!({
                                "type": "event",
                                "event": event,
                                "payload": payload,
                            })
                            .to_string();
                            Message::Text(text.into())
                        }
                        WsOutFrame::ChannelJson {
                            channel_id,
                            payload,
                        } => {
                            let text = json!({
                                "type": "channel_json",
                                "channelId": channel_id,
                                "payload": payload,
                            })
                            .to_string();
                            Message::Text(text.into())
                        }
                        WsOutFrame::ChannelBinary { channel_id, bytes } => {
                            // Binary envelope: [1u8][id_len: u8][id_utf8][raw_bytes]
                            let id_bytes = channel_id.as_bytes();
                            let id_len = id_bytes.len().min(255);
                            let mut buf = Vec::with_capacity(2 + id_len + bytes.len());
                            buf.push(1u8);
                            buf.push(id_len as u8);
                            buf.extend_from_slice(&id_bytes[..id_len]);
                            buf.extend_from_slice(&bytes);
                            Message::Binary(buf.into())
                        }
                        WsOutFrame::ShellRpcRequest { id, method, params } => {
                            let text = json!({
                                "type": "shell_rpc_req",
                                "id": id,
                                "method": method,
                                "params": params,
                            })
                            .to_string();
                            Message::Text(text.into())
                        }
                    };
                    if sink.send(msg).await.is_err() {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                    eprintln!("[spacron-daemon] WS broadcast lagged by {skipped} frames");
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    // Read reverse-RPC responses (and optional ping/pong) from Electron.
    while let Some(Ok(msg)) = stream.next().await {
        match msg {
            Message::Text(text) => {
                if let Ok(val) = serde_json::from_str::<Value>(&text) {
                    if val.get("type").and_then(Value::as_str) == Some("shell_rpc_res") {
                        if let Some(id) = val.get("id").and_then(Value::as_str) {
                            let ok = val.get("ok").and_then(Value::as_bool).unwrap_or(false);
                            if ok {
                                let res = val.get("result").cloned().unwrap_or(Value::Null);
                                state.daemon.resolve_shell_rpc(id, Ok(res));
                            } else {
                                let err = val
                                    .get("error")
                                    .and_then(Value::as_str)
                                    .unwrap_or("Shell RPC failed")
                                    .to_string();
                                state.daemon.resolve_shell_rpc(id, Err(err));
                            }
                        }
                    }
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    send_task.abort();
}

async fn asset_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let token = params.get("token").map(String::as_str);
    if !check_auth(&headers, token, &state.token) {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    let Some(raw_path) = params.get("path") else {
        return StatusCode::BAD_REQUEST.into_response();
    };

    let Some(allowed_path) = state.daemon.asset_scope.is_allowed(&PathBuf::from(raw_path)) else {
        return StatusCode::FORBIDDEN.into_response();
    };

    let mut file = match tokio::fs::File::open(&allowed_path).await {
        Ok(file) => file,
        Err(_) => return StatusCode::NOT_FOUND.into_response(),
    };

    let size = match file.metadata().await {
        Ok(metadata) if metadata.is_file() => metadata.len(),
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, guess_mime(&allowed_path))
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store");
    let length = if let Some(range) = headers.get(header::RANGE) {
        let Some((start, end)) = range.to_str().ok().and_then(|value| asset_range(value, size)) else {
            return (StatusCode::RANGE_NOT_SATISFIABLE, [(header::CONTENT_RANGE, format!("bytes */{size}"))]).into_response();
        };
        if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        response = response.status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
        end - start + 1
    } else {
        size
    };
    let chunks = futures_util::stream::try_unfold(file.take(length), |mut reader| async move {
        let mut chunk = vec![0; 64 * 1024];
        let read = reader.read(&mut chunk).await?;
        if read == 0 {
            return Ok::<_, std::io::Error>(None);
        }
        chunk.truncate(read);
        Ok(Some((Bytes::from(chunk), reader)))
    });
    response.header(header::CONTENT_LENGTH, length)
        .body(Body::from_stream(chunks))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn asset_range(value: &str, size: u64) -> Option<(u64, u64)> {
    let last = size.checked_sub(1)?;
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    if start.is_empty() {
        let suffix = end.parse::<u64>().ok()?;
        return (suffix > 0).then(|| (size.saturating_sub(suffix), last));
    }
    let start = start.parse::<u64>().ok()?;
    let end = if end.is_empty() { last } else { end.parse::<u64>().ok()?.min(last) };
    (start <= end).then_some((start, end))
}

fn guess_mime(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("mp4" | "m4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("ogv") => "video/ogg",
        Some("mkv") => "video/x-matroska",
        Some("avi") => "video/x-msvideo",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("ogg" | "oga" | "opus") => "audio/ogg",
        Some("m4a") => "audio/mp4",
        Some("aac") => "audio/aac",
        Some("flac") => "audio/flac",
        Some("weba") => "audio/webm",
        Some("pdf") => "application/pdf",
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js" | "mjs") => "application/javascript; charset=utf-8",
        Some("json") => "application/json",
        _ => "application/octet-stream",
    }
}
