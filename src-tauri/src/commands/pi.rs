use crate::pi::{PiStartArgs, PiStartResult};
use crate::rpc::{HostHandle, State};
use crate::state::AppState;
use serde_json::Value;

#[spacron_rpc_macro::spacron_command]
pub fn pi_start(args: PiStartArgs, host: HostHandle, state: State<AppState>) -> Result<PiStartResult, String> {
    state.pi_manager.start(args, host)
}

#[spacron_rpc_macro::spacron_command]
pub fn pi_command(id: u32, record: Value, state: State<AppState>) -> Result<(), String> {
    state.pi_manager.command(id, record)
}

#[spacron_rpc_macro::spacron_command]
pub fn pi_close(id: u32, state: State<AppState>) -> Result<(), String> {
    state.pi_manager.close(id)
}
