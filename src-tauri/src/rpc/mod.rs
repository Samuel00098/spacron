pub mod host;
pub mod registry;
pub mod server;

pub use host::{DaemonHost, HostHandle};

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use std::any::{Any, TypeId};
use std::collections::HashMap;
use std::future::Future;
use std::marker::PhantomData;
use std::ops::Deref;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};

/// Result payload returned by an RPC command.
pub enum RpcOutput {
    Json(Value),
    Binary(Vec<u8>),
}

pub type RpcResult = Result<RpcOutput, String>;
pub type RpcFuture = Pin<Box<dyn Future<Output = RpcResult> + Send>>;

/// Shell-agnostic managed state wrapper (drop-in replacement for `tauri::State<'r, T>`).
pub struct State<'r, T: Send + Sync + 'static>(&'r T);

impl<'r, T: Send + Sync + 'static> State<'r, T> {
    pub fn new(inner: &'r T) -> Self {
        Self(inner)
    }

    pub fn inner(&self) -> &'r T {
        self.0
    }
}

impl<'r, T: Send + Sync + 'static> Deref for State<'r, T> {
    type Target = T;

    fn deref(&self) -> &Self::Target {
        self.0
    }
}

impl<'r, T: Send + Sync + 'static> Clone for State<'r, T> {
    fn clone(&self) -> Self {
        Self(self.0)
    }
}

impl<'r, T: Send + Sync + 'static> Copy for State<'r, T> {}

/// Raw binary response returned by commands like `terminal_attach`.
/// In daemon mode returns `Content-Type: application/octet-stream`.
pub struct BinaryResponse(pub Vec<u8>);

impl BinaryResponse {
    pub fn new(bytes: Vec<u8>) -> Self {
        Self(bytes)
    }
}

/// Typed streaming channel over the daemon WebSocket.
pub struct RpcChannel<T> {
    channel_id: String,
    daemon: Arc<DaemonHost>,
    _marker: PhantomData<fn(T)>,
}

impl<T> Clone for RpcChannel<T> {
    fn clone(&self) -> Self {
        Self {
            channel_id: self.channel_id.clone(),
            daemon: Arc::clone(&self.daemon),
            _marker: PhantomData,
        }
    }
}

unsafe impl<T> Send for RpcChannel<T> {}
unsafe impl<T> Sync for RpcChannel<T> {}

impl<T: Serialize> RpcChannel<T> {
    pub fn from_daemon(channel_id: String, daemon: Arc<DaemonHost>) -> Self {
        Self {
            channel_id,
            daemon,
            _marker: PhantomData,
        }
    }

    pub fn send(&self, data: T) -> Result<(), String> {
        let value = serde_json::to_value(data).map_err(|e| e.to_string())?;
        self.daemon.send_channel_json(&self.channel_id, value)
    }
}

/// High-throughput binary streaming channel over the daemon WebSocket.
#[derive(Clone)]
pub struct BinaryChannel {
    channel_id: String,
    daemon: Arc<DaemonHost>,
}

impl BinaryChannel {
    pub fn from_daemon(channel_id: String, daemon: Arc<DaemonHost>) -> Self {
        Self { channel_id, daemon }
    }

    pub fn send_bytes(&self, bytes: Vec<u8>) -> Result<(), String> {
        self.daemon.send_channel_binary(&self.channel_id, bytes)
    }
}

/// Execution context shared across all RPC command invocations in `spacron-daemon`.
pub struct RpcContext {
    pub host: HostHandle,
    states: HashMap<TypeId, Box<dyn Any + Send + Sync>>,
}

impl RpcContext {
    pub fn new(host: HostHandle) -> Self {
        Self {
            host,
            states: HashMap::new(),
        }
    }

    pub fn manage<T: Send + Sync + 'static>(&mut self, value: T) {
        self.states.insert(TypeId::of::<T>(), Box::new(value));
    }

    pub fn state<T: Send + Sync + 'static>(&self) -> Result<&T, String> {
        self.states
            .get(&TypeId::of::<T>())
            .and_then(|boxed| boxed.downcast_ref::<T>())
            .ok_or_else(|| format!("Managed state not registered: {}", std::any::type_name::<T>()))
    }

    pub fn extract_channel<T: Serialize>(
        &self,
        args: &Value,
        camel_key: &str,
        snake_key: &str,
    ) -> Result<RpcChannel<T>, String> {
        let id = extract_channel_id(args, camel_key, snake_key)?;
        let daemon = self
            .host
            .daemon()
            .ok_or_else(|| "Daemon host unavailable for channel".to_string())?;
        Ok(RpcChannel::from_daemon(id, Arc::clone(daemon)))
    }

    pub fn extract_binary_channel(
        &self,
        args: &Value,
        camel_key: &str,
        snake_key: &str,
    ) -> Result<BinaryChannel, String> {
        let id = extract_channel_id(args, camel_key, snake_key)?;
        let daemon = self
            .host
            .daemon()
            .ok_or_else(|| "Daemon host unavailable for binary channel".to_string())?;
        Ok(BinaryChannel::from_daemon(id, Arc::clone(daemon)))
    }
}

fn extract_channel_id(args: &Value, camel_key: &str, snake_key: &str) -> Result<String, String> {
    let val = lookup_arg(args, camel_key, snake_key)
        .ok_or_else(|| format!("Missing channel argument '{camel_key}'"))?;
    if let Some(s) = val.as_str() {
        if let Some(stripped) = s.strip_prefix("__CHANNEL__:") {
            return Ok(stripped.to_string());
        }
        return Ok(s.to_string());
    }
    if let Some(id) = val.get("id").and_then(Value::as_str) {
        return Ok(id.to_string());
    }
    if let Some(id) = val.get("id").and_then(Value::as_u64) {
        return Ok(id.to_string());
    }
    Err(format!("Invalid channel argument '{camel_key}'"))
}

fn lookup_arg<'a>(args: &'a Value, camel_key: &str, snake_key: &str) -> Option<&'a Value> {
    let obj = args.as_object()?;
    obj.get(camel_key).or_else(|| obj.get(snake_key))
}

pub fn extract_arg<T: DeserializeOwned>(
    args: &Value,
    camel_key: &str,
    snake_key: &str,
) -> Result<T, String> {
    let val = lookup_arg(args, camel_key, snake_key)
        .ok_or_else(|| format!("Missing required argument '{camel_key}'"))?;
    serde_json::from_value(val.clone())
        .map_err(|e| format!("Invalid argument '{camel_key}': {e}"))
}

pub fn extract_optional_arg<T: DeserializeOwned>(
    args: &Value,
    camel_key: &str,
    snake_key: &str,
) -> Result<T, String> {
    match lookup_arg(args, camel_key, snake_key) {
        None | Some(Value::Null) => {
            serde_json::from_value(Value::Null).map_err(|e| format!("Invalid argument '{camel_key}': {e}"))
        }
        Some(val) => serde_json::from_value(val.clone())
            .map_err(|e| format!("Invalid argument '{camel_key}': {e}")),
    }
}

pub trait IntoRpcSuccess {
    fn into_rpc_success(self) -> RpcResult;
}

impl<T: Serialize> IntoRpcSuccess for T {
    fn into_rpc_success(self) -> RpcResult {
        serde_json::to_value(self)
            .map(RpcOutput::Json)
            .map_err(|e| format!("Failed to serialize command output: {e}"))
    }
}

impl IntoRpcSuccess for BinaryResponse {
    fn into_rpc_success(self) -> RpcResult {
        Ok(RpcOutput::Binary(self.0))
    }
}

pub trait IntoRpcError {
    fn into_rpc_error(self) -> String;
}

impl IntoRpcError for String {
    fn into_rpc_error(self) -> String {
        self
    }
}

impl IntoRpcError for &str {
    fn into_rpc_error(self) -> String {
        self.to_string()
    }
}

/// Shell-agnostic async runtime helpers replacing `tauri::async_runtime`.
/// Works inside a live Tokio runtime (daemon, tests) AND from non-Tokio threads
/// (Tauri main thread, OS callbacks) once `init_runtime` or `tauri` is running.
pub mod runtime {
    use super::*;

    static RUNTIME_HANDLE: OnceLock<tokio::runtime::Handle> = OnceLock::new();

    /// Register the process's Tokio runtime handle (called once at daemon startup).
    pub fn init(handle: tokio::runtime::Handle) {
        let _ = RUNTIME_HANDLE.set(handle);
    }

    fn fallback_handle() -> &'static tokio::runtime::Handle {
        static FALLBACK: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
        RUNTIME_HANDLE.get().unwrap_or_else(|| {
            FALLBACK
                .get_or_init(|| {
                    tokio::runtime::Builder::new_multi_thread()
                        .enable_all()
                        .build()
                        .expect("failed to build fallback tokio runtime")
                })
                .handle()
        })
    }

    pub fn spawn<F>(future: F) -> tokio::task::JoinHandle<F::Output>
    where
        F: Future + Send + 'static,
        F::Output: Send + 'static,
    {
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            return handle.spawn(future);
        }
        fallback_handle().spawn(future)
    }

    pub fn spawn_blocking<F, R>(func: F) -> tokio::task::JoinHandle<R>
    where
        F: FnOnce() -> R + Send + 'static,
        R: Send + 'static,
    {
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            return handle.spawn_blocking(func);
        }
        fallback_handle().spawn_blocking(func)
    }

    pub fn block_on<F: Future>(future: F) -> F::Output {
        fallback_handle().block_on(future)
    }
}
