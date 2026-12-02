use crate::acp::{AcpStartArgs, AcpStartResult};
use crate::rpc::{HostHandle, State};
use crate::state::AppState;
use serde_json::Value;

#[spacron_rpc_macro::spacron_command]
pub fn acp_start(
    args: AcpStartArgs,
    host: HostHandle,
    state: State<AppState>,
) -> Result<AcpStartResult, String> {
    state.acp_manager.start(args, host)
}

/// Write to the agent pipe off the main thread, then await its reply asynchronously.
#[spacron_rpc_macro::spacron_command]
pub async fn acp_request(
    id: u32,
    request_id: String,
    method: String,
    params: Value,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let manager = std::sync::Arc::clone(&state.acp_manager);
    let request = crate::rpc::runtime::spawn_blocking(move || {
        manager.start_request(id, request_id, method, params)
    })
    .await
    .map_err(|error| error.to_string())??;
    request.wait().await
}

#[spacron_rpc_macro::spacron_command]
pub fn acp_respond(
    id: u32,
    request_id: Value,
    result: Value,
    error: Option<Value>,
    state: State<AppState>,
) -> Result<(), String> {
    state.acp_manager.respond(id, request_id, result, error)
}

#[spacron_rpc_macro::spacron_command]
pub fn acp_notify(
    id: u32,
    method: String,
    params: Value,
    state: State<AppState>,
) -> Result<(), String> {
    state.acp_manager.notify(id, method, params)
}

#[spacron_rpc_macro::spacron_command]
pub fn acp_write_raw(id: u32, text: String, state: State<AppState>) -> Result<(), String> {
    state.acp_manager.write_raw(id, text)
}

#[spacron_rpc_macro::spacron_command]
pub fn acp_close(id: u32, state: State<AppState>) -> Result<(), String> {
    state.acp_manager.close(id)
}
