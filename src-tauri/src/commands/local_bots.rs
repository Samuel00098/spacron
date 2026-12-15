//! Bots on this PC: the same runner as a box's (`remote/bots.rs`), run inside
//! the desktop app over its own folder, for people without a box yet.
//!
//! Local bots run while Spacron is open. Their files live in
//! `<config dir>/bots-local/.spacron/bots/`.

use std::path::PathBuf;

use serde_json::Value;
use crate::rpc::State;

use crate::remote::bots;
use crate::state::AppState;

/// The folder local bots live in.
pub fn local_root(config_dir: &std::path::Path) -> PathBuf {
    config_dir.join("bots-local")
}

/// Started once from `setup`, so schedules fire without opening the panel.
pub fn start(config_dir: &std::path::Path) {
    let root = local_root(config_dir);
    if std::fs::create_dir_all(&root).is_ok() {
        crate::rpc::runtime::spawn(bots::run_loop(root));
    }
}

#[spacron_rpc_macro::spacron_command]
pub fn local_bots_sync(args: Value, state: State<AppState>) -> Result<Value, String> {
    bots::sync(args, &local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub fn local_bots_state(state: State<AppState>) -> Result<Value, String> {
    bots::state(&local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub async fn local_bot_run_now(args: Value, state: State<'_, AppState>) -> Result<Value, String> {
    // Async so the run is spawned on Tauri's tokio runtime.
    bots::run_now(args, &local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub fn local_bot_log(args: Value, state: State<AppState>) -> Result<Value, String> {
    bots::log(args, &local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub fn local_bot_stop(args: Value, state: State<AppState>) -> Result<Value, String> {
    bots::stop(args, &local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub fn local_bot_delete(args: Value, state: State<AppState>) -> Result<Value, String> {
    bots::delete_run(args, &local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub fn local_bot_proposals_ack(args: Value, state: State<AppState>) -> Result<Value, String> {
    bots::proposals_ack(args, &local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub fn local_bot_attach(args: Value, state: State<AppState>) -> Result<Value, String> {
    bots::attach(args, &local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub fn local_bot_file(args: Value, state: State<AppState>) -> Result<Value, String> {
    bots::file(args, &local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub fn local_bot_groups_state(state: State<AppState>) -> Result<Value, String> {
    bots::groups_state(&local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub fn local_bot_group_save(args: Value, state: State<AppState>) -> Result<Value, String> {
    bots::group_save(args, &local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub fn local_bot_group_delete(args: Value, state: State<AppState>) -> Result<Value, String> {
    bots::group_delete(args, &local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub fn local_bot_group_clear(args: Value, state: State<AppState>) -> Result<Value, String> {
    bots::group_clear(args, &local_root(&state.config_dir))
}

#[spacron_rpc_macro::spacron_command]
pub async fn local_bot_group_send(args: Value, state: State<'_, AppState>) -> Result<Value, String> {
    // Async so the bots' turns are spawned on the runtime.
    bots::group_send(args, &local_root(&state.config_dir))
}
