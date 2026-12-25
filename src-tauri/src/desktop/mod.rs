//! Computer use: letting agents see and operate the user's desktop windows.
//! Design and threat model: docs/computer-use.md.
//!
//! Tools come in two kinds. **See** tools (list windows, read a window's UI
//! Automation tree, search it, capture it) and **act** tools (click, type,
//! press keys, scroll, drag, bring to front). Every call passes through:
//!
//! 1. A global switch (`Allow computer use`, off by default). While it is off
//!    the tools are not even listed, so an agent cannot ask for them.
//! 2. A grant, asked for in a dialog: the window list, seeing one window, or
//!    controlling one window (which includes seeing it). Grants live in memory,
//!    belong to one agent session or one chat turn, and bind to the exact
//!    window (handle, process id and image path).
//! 3. For acts: a rate limit, a pause while the user is using the mouse or
//!    keyboard, and a single app-wide input lease, so only one agent drives
//!    the machine at a time. While a lease is held the agent's cursor shows on
//!    the window, and Ctrl+Alt+Esc withdraws everything at once.
//! 4. The platform backend's own checks right before input is sent: the window
//!    is still the same process, it is in front, nothing else is on top of the
//!    click point, it is not elevated, and focus is not in a password field.
//!
//! Every act is written to an activity log. Windows only for now: elsewhere
//! `supported()` is false, the tools are never listed, and every entry point
//! returns an explanation.

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod unix;
#[cfg(windows)]
mod win;
mod overview;
mod payments;

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use dashmap::DashMap;
use serde::Serialize;
use tokio::sync::oneshot;

use payments::{has_phrase, is_money_or_access_label, is_sensitive_action, label_words, TargetInfo};

/// One thing the user asked for that needs no agent; `None` leaves it to the agent.
pub async fn quick_action(action: String, target: String, amount: Option<f32>) -> Result<Option<String>, String> {
    #[cfg(windows)]
    return tokio::task::spawn_blocking(move || win::quick::run(&action, &target, amount)).await.map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    {
        let _ = (action, target, amount);
        Ok(None)
    }
}

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Debug, Serialize)]
pub struct WindowInfo {
    /// Stable for the window's lifetime; the handle, as a decimal string.
    pub id: String,
    pub title: String,
    /// Image file name, e.g. `notepad.exe`.
    pub process: String,
    /// Full image path. Part of a grant's identity; not shown to agents.
    #[serde(skip)]
    pub process_path: String,
    #[serde(skip)]
    pub pid: u32,
    /// Window frame in physical screen pixels.
    pub bounds: Bounds,
    pub focused: bool,
    pub minimized: bool,
}

#[derive(Clone, Copy, Debug)]
#[cfg_attr(not(windows), allow(dead_code))] // the element tree (and its limits) is Windows-only for now
pub struct TreeLimits {
    pub max_depth: usize,
    pub max_nodes: usize,
    pub time_budget_ms: u64,
}

/// Where a pointer action lands.
#[derive(Clone, Debug, PartialEq)]
pub enum Point {
    /// An element ref from the latest `desktop_ui_tree` (`e…`) or `desktop_find` (`f…`).
    Ref(String),
    /// Normalized 0–1 within the window frame.
    At(f64, f64),
    Centre,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum MouseButton {
    Left,
    Right,
    Middle,
}

impl MouseButton {
    fn name(self) -> &'static str {
        match self {
            MouseButton::Left => "left",
            MouseButton::Right => "right",
            MouseButton::Middle => "middle",
        }
    }
}

/// One act, already parsed and validated as far as that is possible without
/// touching the window.
#[derive(Clone, Debug, PartialEq)]
pub enum Act {
    Focus,
    Click { at: Point, button: MouseButton, double: bool },
    Type { at: Option<String>, text: String, replace: bool },
    Key { keys: String },
    Scroll { at: Point, dx: i32, dy: i32 },
    Drag { from: Point, to: Point },
}

/// One step in a multi-action `desktop_actions` batch.
#[derive(Clone, Debug, PartialEq)]
pub enum BatchStep {
    Act(Act),
    /// A click or type step that names its control instead of giving a ref. It
    /// is looked up when the step runs, so it can appear after an earlier step.
    Named { act: Act, find: String, role: Option<String> },
    Wait { ms: u64 },
}

/// One parsed annotation item before element refs are resolved to screen fractions.
#[derive(Clone, Debug, PartialEq)]
pub struct ParsedAnnotation {
    pub kind: String,
    pub target: Point,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub from: Option<(f64, f64)>,
    pub label: Option<String>,
    pub color: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AnnotationRequest {
    pub clear: bool,
    pub items: Vec<ParsedAnnotation>,
    pub duration_ms: u64,
}

/// What `desktop_ui_tree` walks by default. Enough for a dialog or a normal app
/// window; a browser page or an IDE will hit a bound and say so.
const TREE_LIMITS: TreeLimits = TreeLimits { max_depth: 12, max_nodes: 600, time_budget_ms: 8_000 };
/// `desktop_find` searches deeper, since it prints only the matches.
const FIND_LIMITS: TreeLimits = TreeLimits { max_depth: 40, max_nodes: 5_000, time_budget_ms: 12_000 };
const MAX_TREE_DEPTH_ARG: usize = 40;
const MAX_FIND_RESULTS: usize = 40;
const MAX_TYPE_CHARS: usize = 4_096;
const MAX_SCROLL_STEPS: i32 = 50;
const MAX_BATCH_STEPS: usize = 12;
const MAX_BATCH_WAIT_MS: u64 = 2_000;
const MAX_ANNOTATIONS: usize = 10;
const DEFAULT_ANNOTATION_TTL_MS: u64 = 8_000;
const MIN_ANNOTATION_TTL_MS: u64 = 1_000;
const MAX_ANNOTATION_TTL_MS: u64 = 30_000;
const MAX_ANNOTATION_LABEL_CHARS: usize = 80;

/// How long the agent's cursor gets to glide to its spot before the act. Sent
/// with the spot, so the drawn cursor arrives as the act runs.
const POINTER_GLIDE: Duration = Duration::from_millis(80);
/// Slightly brisker cursor glide between consecutive steps in a `desktop_actions` batch.
const BATCH_POINTER_GLIDE: Duration = Duration::from_millis(50);
/// Short settle between chained steps inside `desktop_actions`.
const BATCH_STEP_GAP: Duration = Duration::from_millis(25);

/// Whether the caller may still act; asked again while text is being typed.
type StillAllowed = Arc<dyn Fn() -> bool + Send + Sync>;

/// Typing shows one letter at a time, but quicker than a person. Longer text speeds up, and
/// very long text goes a few letters at a time, so it all fits in the limit
/// (well inside `LEASE_IDLE`).
const TYPE_LETTER_MS: u64 = 4;
const TYPE_MIN_STEP_MS: u64 = 2;
const TYPE_TOTAL_MS: u64 = 1_200;

/// (letters per step, average milliseconds per step) for `count` letters.
fn typing_pace(count: usize) -> (usize, u64) {
    let count = count.max(1) as u64;
    let letters = (count * TYPE_MIN_STEP_MS).div_ceil(TYPE_TOTAL_MS).max(1);
    let steps = count.div_ceil(letters);
    (letters as usize, (TYPE_TOTAL_MS / steps).clamp(TYPE_MIN_STEP_MS, TYPE_LETTER_MS))
}

/// Longest side of a screenshot we hand to a model. Larger images are
/// downscaled rather than refused: vision models resize anyway, and a 4K frame
/// as base64 is megabytes of tool result.
const MAX_SCREENSHOT_SIDE: u32 = 1568;

/// How long a tool call waits for the user to answer a grant dialog.
const GRANT_TIMEOUT: Duration = Duration::from_secs(120);

/// The input lease is released after this long without an act, so an agent
/// that stopped mid-task does not keep the indicator up and the others out.
const LEASE_IDLE: Duration = Duration::from_secs(30);

/// Acts per caller per second. Far above any honest use; low enough that a
/// runaway loop cannot outpace the user reaching for the stop shortcut.
const MAX_ACTS_PER_SECOND: usize = 10;

/// How recently the user must have touched the mouse or keyboard for an act to
/// wait for them, and how long it waits before giving up.
const USER_ACTIVE_MS: u64 = 500;
const USER_QUIET_WAIT: Duration = Duration::from_secs(5);

/// After an act: time for the app to react, then a quick look at the result.
const AFTER_ACT_SETTLE: Duration = Duration::from_millis(90);
const AFTER_ACT_LIMITS: TreeLimits = TreeLimits { max_depth: 12, max_nodes: 250, time_budget_ms: 1_000 };
/// Antigravity saves an answer of more than about 8 KB to a file, and reading
/// that takes it another step. This leaves room for the list of actions.
const AFTER_ACT_MAX_BYTES: usize = 6_500;

const ACTIVITY_KEEP: usize = 200;
const ACTIVITY_LOG_MAX_BYTES: u64 = 5 * 1024 * 1024;

pub const STOP_SHORTCUT: &str = "Ctrl+Alt+Esc";

pub fn supported() -> bool {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        unix::supported()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        cfg!(windows)
    }
}

#[cfg_attr(any(windows, target_os = "macos", target_os = "linux"), allow(dead_code))]
fn unsupported() -> String {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        unix::unsupported_reason()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        "Computer use is not available on this operating system.".to_string()
    }
}

/// Registers (`true`) or removes (`false`) the stop shortcut on macOS and
/// Linux, where it goes through Tauri's global-shortcut plugin (Windows uses
/// its own hook in `win.rs`). Set once by the app at startup; returns whether
/// it worked.
#[cfg_attr(windows, allow(dead_code))]
pub type StopShortcutFn = Arc<dyn Fn(bool) -> bool + Send + Sync>;
#[cfg_attr(windows, allow(dead_code))]
static STOP_SHORTCUT_FN: std::sync::OnceLock<StopShortcutFn> = std::sync::OnceLock::new();
#[cfg_attr(windows, allow(dead_code))]
static STOP_TARGET: std::sync::Mutex<Option<Weak<DesktopState>>> = std::sync::Mutex::new(None);

#[cfg_attr(windows, allow(dead_code))]
pub fn set_stop_shortcut_registrar(f: StopShortcutFn) {
    let _ = STOP_SHORTCUT_FN.set(f);
}

/// The stop shortcut was pressed (macOS and Linux).
#[cfg_attr(windows, allow(dead_code))]
pub fn stop_shortcut_pressed() {
    let target = STOP_TARGET.lock().ok().and_then(|t| t.as_ref().and_then(Weak::upgrade));
    if let Some(state) = target {
        if state.enabled.load(Ordering::SeqCst) {
            state.stop_by_shortcut();
        }
    }
}

/// Run blocking platform work off the async runtime.
#[cfg_attr(not(windows), allow(dead_code))]
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| format!("Computer-use worker failed: {e}"))?
}

// ---------------------------------------------------------------------------
// Callers and grants
// ---------------------------------------------------------------------------

/// Who a grant belongs to.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum CallerKey {
    /// A CLI agent, by the PTY session its token proved.
    Session(u32),
    /// The in-app orchestrator, by chat conversation. Its grants end with the
    /// turn (see [`DesktopState::end_chat_turn`]).
    Chat(String),
}

impl CallerKey {
    fn as_string(&self) -> String {
        match self {
            CallerKey::Session(s) => format!("s:{s}"),
            CallerKey::Chat(c) => format!("c:{c}"),
        }
    }
}

/// The identified caller of a tool. Anonymous callers are refused before they
/// get here: a grant has to belong to something that can end.
pub struct DesktopCaller {
    pub key: CallerKey,
    pub agent_name: Option<String>,
}

impl DesktopCaller {
    fn display_name(&self) -> String {
        self.agent_name.clone().unwrap_or_else(|| match &self.key {
            CallerKey::Chat(_) => "Spacron chat".to_string(),
            CallerKey::Session(_) => "An agent".to_string(),
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct WindowIdent {
    id: String,
    pid: u32,
    process_path: String,
}

impl WindowIdent {
    fn of(w: &WindowInfo) -> Self {
        Self { id: w.id.clone(), pid: w.pid, process_path: w.process_path.clone() }
    }
}

/// What a grant is for.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Subject {
    /// The titles, processes and positions of every open window.
    WindowList,
    /// Read one window. A recycled handle in another process is another window.
    See(WindowIdent),
    /// Click, type and press keys in one window. Implies `See`.
    Control(WindowIdent),
}

impl Subject {
    fn kind(&self) -> &'static str {
        match self {
            Subject::WindowList => "window_list",
            Subject::See(_) => "window",
            Subject::Control(_) => "control",
        }
    }
}

#[derive(Default)]
struct CallerGrants {
    name: String,
    allowed: Vec<(Subject, String)>,
    /// Remembered so a declined caller cannot re-raise the same dialog in a loop.
    denied: Vec<Subject>,
}

/// Sent to the frontend, which shows the dialog and answers through
/// `mcp_desktop_grant_respond`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantRequest {
    pub request_id: String,
    /// The CLI agent's session, when the caller is one.
    pub session_id: Option<u32>,
    /// The chat conversation, when the caller is the orchestrator.
    pub chat_id: Option<String>,
    /// The agent's registered name, when it has one.
    pub agent_name: Option<String>,
    /// `"window_list"`, `"window"`, `"control"` or `"confirm"` (one-shot risky action).
    pub kind: &'static str,
    pub window_title: Option<String>,
    pub process: Option<String>,
    /// The agent's own explanation. Untrusted text; the dialog shows it quoted.
    pub reason: String,
    /// For `"confirm"`, the exact risky action Spacron is about to perform.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    /// For `"confirm"`: it is about money, a password or account access, which
    /// no Full access setting may answer for the user.
    pub sensitive: bool,
}

/// One visual annotation drawn on the click-through overlay over a window.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndicatorAnnotation {
    /// `"circle"`, `"box"`, `"arrow"` or `"label"`.
    pub kind: String,
    /// Normalized 0–1 centre (or arrow tip) within the window.
    pub x: f64,
    pub y: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Accent colour token: `"purple"`, `"amber"`, `"red"`, `"green"`, `"blue"`.
    pub color: String,
}

/// What the indicator over a controlled window shows.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Indicator {
    pub agent: String,
    pub window_title: String,
    pub bounds: Bounds,
    pub last_action: String,
    pub stop_shortcut: &'static str,
    /// Where the agent's own cursor goes; `None` leaves it where it is.
    pub pointer: Option<IndicatorPointer>,
    /// On-screen annotations: `None` keeps existing ones; `Some(vec![])` clears them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub annotations: Option<Vec<IndicatorAnnotation>>,
    /// How long annotations stay visible before fading out.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub annotations_ttl_ms: Option<u64>,
}

/// The agent's cursor, drawn over the window. The user's real pointer is not it.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndicatorPointer {
    /// Fractions of the window, so the app need not know its scaling.
    pub x: f64,
    pub y: f64,
    /// "move" glides there; "click" also shows a ripple.
    pub action: &'static str,
    /// How long the glide takes.
    pub glide_ms: u64,
}

/// One logged act (or refused act).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEntry {
    pub at_ms: u64,
    pub agent: String,
    pub tool: String,
    pub window: String,
    pub process: String,
    pub detail: String,
    pub ok: bool,
}

/// A grant as the Settings pane lists it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantSummary {
    /// Opaque; pass back to `revoke`.
    pub caller: String,
    pub agent: String,
    pub kind: &'static str,
    pub target: String,
}

type GrantFn = Arc<dyn Fn(&GrantRequest) + Send + Sync>;
type IndicatorFn = Arc<dyn Fn(Option<&Indicator>) + Send + Sync>;
type NoticeFn = Arc<dyn Fn(&str) + Send + Sync>;
type StopFn = Arc<dyn Fn() + Send + Sync>;

/// How the desktop module reaches the app. Kept as callbacks so this module
/// (and the MCP server that owns it) do not depend on a Tauri handle.
#[derive(Clone)]
pub struct DesktopHooks {
    /// Ask the user for a grant.
    pub grant: GrantFn,
    /// Show (`Some`), move, or hide (`None`) the control indicator.
    pub indicator: IndicatorFn,
    /// A one-line message for the user (e.g. "stopped by the shortcut").
    pub notice: NoticeFn,
    /// Fired when the user triggers the global stop shortcut (Ctrl+Alt+Esc or Escape twice).
    pub stopped: StopFn,
}

impl DesktopHooks {
    /// Hooks that do nothing; for tests.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn noop() -> Self {
        Self {
            grant: Arc::new(|_| {}),
            indicator: Arc::new(|_| {}),
            notice: Arc::new(|_| {}),
            stopped: Arc::new(|| {}),
        }
    }
}

struct Lease {
    holder: CallerKey,
    holder_name: String,
    last_act: Instant,
}

/// Computer-use state shared by the MCP server and the app's commands.
pub struct DesktopState {
    me: Weak<DesktopState>,
    enabled: AtomicBool,
    grants: Mutex<HashMap<CallerKey, CallerGrants>>,
    pending: DashMap<String, oneshot::Sender<bool>>,
    lease: Mutex<Option<Lease>>,
    lease_watch: AtomicBool,
    recent_acts: Mutex<HashMap<CallerKey, VecDeque<Instant>>>,
    activity: Mutex<VecDeque<ActivityEntry>>,
    annotation_gen: std::sync::atomic::AtomicU64,
    annotation_owner: Mutex<Option<CallerKey>>,
    hooks: DesktopHooks,
}

impl DesktopState {
    pub fn new(hooks: DesktopHooks) -> Arc<Self> {
        Arc::new_cyclic(|me| Self {
            me: me.clone(),
            enabled: AtomicBool::new(false),
            grants: Mutex::new(HashMap::new()),
            pending: DashMap::new(),
            lease: Mutex::new(None),
            lease_watch: AtomicBool::new(false),
            recent_acts: Mutex::new(HashMap::new()),
            activity: Mutex::new(VecDeque::new()),
            annotation_gen: std::sync::atomic::AtomicU64::new(0),
            annotation_owner: Mutex::new(None),
            hooks,
        })
    }

    /// Whether the tools should be listed at all.
    pub fn available(&self) -> bool {
        supported() && self.enabled.load(Ordering::SeqCst)
    }

    /// The user's global switch. Turning it off withdraws every grant, releases
    /// the lease and declines every open dialog, so "off" means off at once.
    /// Turning it on starts the guard (stop shortcut + user-activity hooks).
    pub fn set_enabled(&self, on: bool) {
        let was = self.enabled.swap(on, Ordering::SeqCst);
        if on && !was {
            self.start_guard();
        }
        if !on {
            self.withdraw_everything();
            #[cfg(windows)]
            win::stop_guard();
            #[cfg(not(windows))]
            if was {
                if let Some(f) = STOP_SHORTCUT_FN.get() {
                    f(false);
                }
            }
        }
    }

    /// Turn on without the guard, for tests elsewhere in the crate: the guard
    /// installs a global shortcut and system-wide input hooks.
    #[cfg(test)]
    pub(crate) fn enable_for_test(&self) {
        self.enabled.store(true, Ordering::SeqCst);
    }

    #[cfg(windows)]
    fn start_guard(&self) {
        let me = self.me.clone();
        let registered = win::start_guard(Arc::new(move || {
            if let Some(state) = me.upgrade() {
                state.stop_by_shortcut();
            }
        }));
        if !registered {
            (self.hooks.notice)(&format!(
                "Computer use is on, but {STOP_SHORTCUT} could not be registered as the stop shortcut \
                 (another app may own it). Turn computer use off in Settings to stop an agent."
            ));
        }
    }

    #[cfg(not(windows))]
    fn start_guard(&self) {
        if let Ok(mut t) = STOP_TARGET.lock() {
            *t = Some(self.me.clone());
        }
        let registered = STOP_SHORTCUT_FN.get().is_some_and(|f| f(true));
        if !registered {
            (self.hooks.notice)(&format!(
                "Computer use is on, but {STOP_SHORTCUT} could not be registered as the stop shortcut \
                 (another app may own it). Turn computer use off in Settings to stop an agent."
            ));
        }
    }

    /// The stop shortcut: everything withdrawn, the switch stays on so the user
    /// can grant again deliberately.
    pub fn stop_by_shortcut(&self) {
        let had_lease = self.lease.lock().map(|l| l.is_some()).unwrap_or(false);
        self.withdraw_everything();
        (self.hooks.stopped)();
        (self.hooks.notice)(if had_lease {
            "Stopped. Every computer-use permission was withdrawn."
        } else {
            "Every computer-use permission was withdrawn."
        });
    }

    fn withdraw_everything(&self) {
        let callers: Vec<CallerKey> = self.grants.lock().map(|g| g.keys().cloned().collect()).unwrap_or_default();
        if let Ok(mut g) = self.grants.lock() {
            g.clear();
        }
        for c in callers {
            forget_refs(&c);
        }
        let ids: Vec<String> = self.pending.iter().map(|e| e.key().clone()).collect();
        for id in ids {
            self.respond(&id, false);
        }
        self.clear_annotations_if_owned(None);
        self.release_lease();
    }

    /// Drop everything granted to a CLI session that has ended.
    pub fn forget_session(&self, session_id: u32) {
        self.forget_caller(&CallerKey::Session(session_id));
    }

    /// The orchestrator's grants last one turn; the store calls this when a
    /// turn ends (however it ends).
    pub fn end_chat_turn(&self, chat_id: &str) {
        self.forget_caller(&CallerKey::Chat(chat_id.to_string()));
    }

    fn forget_caller(&self, key: &CallerKey) {
        if let Ok(mut g) = self.grants.lock() {
            g.remove(key);
        }
        forget_refs(key);
        self.clear_annotations_if_owned(Some(key));
        let holds_lease = self
            .lease
            .lock()
            .map(|l| l.as_ref().map(|l| &l.holder == key).unwrap_or(false))
            .unwrap_or(false);
        if holds_lease {
            self.release_lease();
        }
    }

    fn clear_annotations_if_owned(&self, caller: Option<&CallerKey>) {
        let should_clear = if let Ok(mut owner) = self.annotation_owner.lock() {
            match (owner.as_ref(), caller) {
                (Some(_), None) => {
                    *owner = None;
                    true
                }
                (Some(o), Some(c)) if o == c => {
                    *owner = None;
                    true
                }
                _ => false,
            }
        } else {
            false
        };
        if should_clear {
            self.annotation_gen.fetch_add(1, Ordering::SeqCst);
            let has_lease = self.lease.lock().map(|l| l.is_some()).unwrap_or(false);
            if !has_lease {
                (self.hooks.indicator)(None);
            }
        }
    }

    /// Revoke one caller's grants from the Settings pane. `caller` is the
    /// opaque id from [`GrantSummary`].
    pub fn revoke(&self, caller: &str) {
        let key = self
            .grants
            .lock()
            .ok()
            .and_then(|g| g.keys().find(|k| k.as_string() == caller).cloned());
        if let Some(key) = key {
            self.forget_caller(&key);
        }
    }

    pub fn active_grants(&self) -> Vec<GrantSummary> {
        let Ok(g) = self.grants.lock() else { return Vec::new() };
        let mut out = Vec::new();
        for (key, grants) in g.iter() {
            for (subject, label) in &grants.allowed {
                out.push(GrantSummary {
                    caller: key.as_string(),
                    agent: grants.name.clone(),
                    kind: subject.kind(),
                    target: label.clone(),
                });
            }
        }
        out
    }

    pub fn recent_activity(&self) -> Vec<ActivityEntry> {
        self.activity.lock().map(|a| a.iter().rev().cloned().collect()).unwrap_or_default()
    }

    /// Extra apps the user never wants agents to see (Settings).
    pub fn set_blocked_apps(&self, names: Vec<String>) {
        let cleaned: Vec<String> = names
            .into_iter()
            .map(|n| n.trim().to_ascii_lowercase())
            .filter(|n| !n.is_empty())
            .map(|n| if n.ends_with(".exe") { n } else { format!("{n}.exe") })
            .collect();
        #[cfg(windows)]
        win::set_user_denylist(cleaned);
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        unix::set_user_denylist(cleaned);
        #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
        let _ = cleaned;
    }

    /// The user's answer to a grant dialog.
    pub fn respond(&self, request_id: &str, allow: bool) {
        if let Some((_, tx)) = self.pending.remove(request_id) {
            let _ = tx.send(allow);
        }
    }

    fn lookup(&self, key: &CallerKey, subject: &Subject) -> Option<bool> {
        let g = self.grants.lock().ok()?;
        let s = g.get(key)?;
        let covers = |granted: &Subject| {
            granted == subject || matches!((granted, subject), (Subject::Control(a), Subject::See(b)) if a == b)
        };
        if s.allowed.iter().any(|(granted, _)| covers(granted)) {
            Some(true)
        } else if s.denied.contains(subject) {
            Some(false)
        } else {
            None
        }
    }

    fn record(&self, caller: &DesktopCaller, subject: Subject, label: String, allow: bool) {
        if let Ok(mut g) = self.grants.lock() {
            let s = g.entry(caller.key.clone()).or_default();
            s.name = caller.display_name();
            if allow {
                s.allowed.push((subject, label));
            } else {
                s.denied.push(subject);
            }
        }
    }

    /// Succeed if the caller may do `subject`, asking the user if it has not
    /// been decided yet. Blocks for up to [`GRANT_TIMEOUT`].
    async fn ensure(
        &self,
        caller: &DesktopCaller,
        subject: Subject,
        window: Option<&WindowInfo>,
        reason: &str,
    ) -> Result<(), String> {
        match self.lookup(&caller.key, &subject) {
            Some(true) => return Ok(()),
            Some(false) => return Err(declined(&subject)),
            None => {}
        }

        let request_id = uuid::Uuid::new_v4().simple().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.insert(request_id.clone(), tx);
        let (session_id, chat_id) = match &caller.key {
            CallerKey::Session(s) => (Some(*s), None),
            CallerKey::Chat(c) => (None, Some(c.clone())),
        };
        (self.hooks.grant)(&GrantRequest {
            request_id: request_id.clone(),
            session_id,
            chat_id,
            agent_name: caller.agent_name.clone(),
            kind: subject.kind(),
            window_title: window.map(|w| w.title.clone()),
            process: window.map(|w| w.process.clone()),
            reason: reason.chars().take(300).collect(),
            action: None,
            sensitive: false,
        });

        match tokio::time::timeout(GRANT_TIMEOUT, rx).await {
            Ok(Ok(allow)) => {
                // The switch may have been turned off while the dialog was up;
                // that path answers `false`, but check anyway so a late `true`
                // cannot slip through after "off".
                let allow = allow && self.enabled.load(Ordering::SeqCst);
                let label = match window {
                    Some(w) => format!("\"{}\" ({})", w.title, w.process),
                    None => "the list of open windows".to_string(),
                };
                self.record(caller, subject.clone(), label, allow);
                if allow {
                    Ok(())
                } else {
                    Err(declined(&subject))
                }
            }
            _ => {
                self.pending.remove(&request_id);
                Err("The user did not answer the permission request within 2 minutes. \
                     Ask them in your reply before trying again."
                    .to_string())
            }
        }
    }

    /// One-shot enforced confirmation before a risky action (sending, buying,
    /// deleting, account/security changes). Never cached. A `sensitive` one
    /// (money, passwords, account access) is always the user's to answer; the
    /// others may be answered by a Full access setting in the frontend.
    async fn confirm_action(
        &self,
        caller: &DesktopCaller,
        window: &WindowInfo,
        action_desc: &str,
        sensitive: bool,
        reason: &str,
    ) -> Result<(), String> {
        let request_id = uuid::Uuid::new_v4().simple().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.insert(request_id.clone(), tx);
        let (session_id, chat_id) = match &caller.key {
            CallerKey::Session(s) => (Some(*s), None),
            CallerKey::Chat(c) => (None, Some(c.clone())),
        };
        (self.hooks.grant)(&GrantRequest {
            request_id: request_id.clone(),
            session_id,
            chat_id,
            agent_name: caller.agent_name.clone(),
            kind: "confirm",
            window_title: Some(window.title.clone()),
            process: Some(window.process.clone()),
            reason: reason.chars().take(300).collect(),
            action: Some(action_desc.chars().take(200).collect()),
            sensitive,
        });

        match tokio::time::timeout(GRANT_TIMEOUT, rx).await {
            Ok(Ok(true)) if self.enabled.load(Ordering::SeqCst) => Ok(()),
            Ok(Ok(_)) => Err(format!(
                "The user did not approve this action ({action_desc}). Ask them before trying again."
            )),
            _ => {
                self.pending.remove(&request_id);
                Err(format!(
                    "The user did not answer the confirmation prompt for ({action_desc}) within 2 minutes. \
                     Ask them in your reply before trying again."
                ))
            }
        }
    }

    // --- acts --------------------------------------------------------------

    fn check_rate(&self, key: &CallerKey) -> Result<(), String> {
        let mut map = self.recent_acts.lock().map_err(|_| "rate limiter poisoned".to_string())?;
        let q = map.entry(key.clone()).or_default();
        let now = Instant::now();
        while q.front().map(|t| now.duration_since(*t) > Duration::from_secs(1)).unwrap_or(false) {
            q.pop_front();
        }
        if q.len() >= MAX_ACTS_PER_SECOND {
            return Err("Too many actions in one second. Slow down and check the result of each step.".into());
        }
        q.push_back(now);
        Ok(())
    }

    /// Take (or keep) the single input lease.
    fn acquire_lease(&self, caller: &DesktopCaller) -> Result<(), String> {
        let mut lease = self.lease.lock().map_err(|_| "lease poisoned".to_string())?;
        if let Some(l) = lease.as_ref() {
            if l.holder != caller.key && l.last_act.elapsed() < LEASE_IDLE {
                return Err(format!(
                    "The computer is being controlled by {} right now. Try again in a little while.",
                    l.holder_name
                ));
            }
        }
        *lease = Some(Lease { holder: caller.key.clone(), holder_name: caller.display_name(), last_act: Instant::now() });
        drop(lease);
        #[cfg(windows)]
        win::set_lease_active(true);
        self.watch_lease();
        Ok(())
    }

    fn touch_lease(&self) {
        if let Ok(mut lease) = self.lease.lock() {
            if let Some(l) = lease.as_mut() {
                l.last_act = Instant::now();
            }
        }
    }

    fn release_lease(&self) {
        let had = self.lease.lock().map(|mut l| l.take().is_some()).unwrap_or(false);
        #[cfg(windows)]
        win::set_lease_active(false);
        if had {
            (self.hooks.indicator)(None);
        }
    }

    /// Yield the input lease held by a chat/voice caller without withdrawing its
    /// window grants (e.g. when Live Voice hands work off to the computer agent
    /// or finishes an action and goes idle).
    pub fn release_lease_for_chat(&self, chat_id: &str) {
        let key = CallerKey::Chat(chat_id.to_string());
        let holds = self
            .lease
            .lock()
            .map(|l| l.as_ref().is_some_and(|l| l.holder == key))
            .unwrap_or(false);
        if holds {
            self.release_lease();
        }
    }

    /// Release an idle lease (and hide the indicator) in the background.
    fn watch_lease(&self) {
        if self.lease_watch.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.me.clone();
        crate::rpc::runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                let Some(state) = me.upgrade() else { return };
                let idle = state
                    .lease
                    .lock()
                    .map(|l| l.as_ref().map(|l| l.last_act.elapsed() >= LEASE_IDLE))
                    .unwrap_or(None);
                match idle {
                    Some(true) => state.release_lease(),
                    Some(false) => {}
                    None => {
                        state.lease_watch.store(false, Ordering::SeqCst);
                        return;
                    }
                }
            }
        });
    }

    fn log(&self, caller: &DesktopCaller, tool: &str, window: &WindowInfo, detail: &str, ok: bool) {
        let entry = ActivityEntry {
            at_ms: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
            agent: caller.display_name(),
            tool: tool.to_string(),
            window: window.title.clone(),
            process: window.process.clone(),
            detail: detail.chars().take(300).collect(),
            ok,
        };
        append_activity_log(&entry);
        if let Ok(mut a) = self.activity.lock() {
            a.push_back(entry);
            while a.len() > ACTIVITY_KEEP {
                a.pop_front();
            }
        }
    }
}

fn declined(subject: &Subject) -> String {
    match subject {
        Subject::WindowList => "The user declined to let you see their open windows. Do not ask again.",
        Subject::See(_) => "The user declined to let you see this window. Do not ask again.",
        Subject::Control(_) => "The user declined to let you control this window. Do not ask again.",
    }
    .to_string()
}

fn forget_refs(key: &CallerKey) {
    #[cfg(windows)]
    {
        let k = key.as_string();
        win::post(move |w| w.forget_caller(&k));
    }
    #[cfg(not(windows))]
    let _ = key;
}

/// Append one entry to the on-disk log (JSON lines). Best-effort: a log that
/// cannot be written must not block the act. Rotated at 5 MB into a `.1` file.
fn append_activity_log(entry: &ActivityEntry) {
    use std::io::Write as _;
    let Some(path) = activity_log_path() else { return };
    if std::fs::metadata(&path).map(|m| m.len() > ACTIVITY_LOG_MAX_BYTES).unwrap_or(false) {
        let _ = std::fs::rename(&path, path.with_extension("1.jsonl"));
    }
    if let (Ok(line), Ok(mut f)) = (
        serde_json::to_string(entry),
        std::fs::OpenOptions::new().create(true).append(true).open(&path),
    ) {
        let _ = writeln!(f, "{line}");
    }
}

pub fn activity_log_path() -> Option<std::path::PathBuf> {
    dirs::config_dir().map(|d| d.join("spacron").join("computer-use-activity.jsonl"))
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

pub const SEE_TOOLS: &[&str] = &[
    "desktop_list_windows",
    "desktop_ui_tree",
    "desktop_find",
    "desktop_screenshot",
    "desktop_annotate",
];
pub const ACT_TOOLS: &[&str] = &[
    "desktop_focus_window",
    "desktop_click",
    "desktop_type",
    "desktop_key",
    "desktop_scroll",
    "desktop_drag",
    "desktop_actions",
];

pub fn is_desktop_tool(name: &str) -> bool {
    SEE_TOOLS.contains(&name) || ACT_TOOLS.contains(&name)
}

pub fn is_act_tool(name: &str) -> bool {
    ACT_TOOLS.contains(&name)
}

fn common_props(with_token: bool) -> serde_json::Map<String, serde_json::Value> {
    let mut m = serde_json::Map::new();
    m.insert(
        "reason".into(),
        serde_json::json!({
            "type": "string",
            "description": "One sentence, shown to the user when they are asked to allow this: why you need it."
        }),
    );
    if with_token {
        m.insert(
            "agent_token".into(),
            serde_json::json!({
                "type": "string",
                "description": "Your SPACRON_AGENT_TOKEN environment variable. Computer use has to know which agent is asking; pass it unless your MCP connection already identifies you."
            }),
        );
    }
    m
}

fn tool(name: &str, description: &str, extra: serde_json::Value, required: &[&str], with_token: bool) -> serde_json::Value {
    let mut props = common_props(with_token);
    if let Some(e) = extra.as_object() {
        for (k, v) in e {
            props.insert(k.clone(), v.clone());
        }
    }
    serde_json::json!({
        "name": name,
        "description": description,
        "inputSchema": { "type": "object", "properties": props, "required": required }
    })
}

/// Every computer-use tool definition. `with_token` adds the `agent_token`
/// argument MCP callers need; the orchestrator is identified by its chat.
pub fn tool_definitions(with_token: bool) -> Vec<serde_json::Value> {
    let window = serde_json::json!({ "type": "string", "description": "Window id from desktop_list_windows." });
    let reference = serde_json::json!({ "type": "string", "description": "Element ref from the latest desktop_ui_tree (e12) or desktop_find (f3) of this window. Preferred over x/y." });
    let x = serde_json::json!({ "type": "number", "description": "Horizontal position, 0-1 across the window (0 = left edge)." });
    let y = serde_json::json!({ "type": "number", "description": "Vertical position, 0-1 down the window (0 = top edge)." });
    let control_note = "The user is asked to allow control of each window the first time; your cursor shows on the window and the user can stop you with Ctrl+Alt+Esc or by pressing Escape twice. Risky actions (sending, posting, buying, paying, deleting, security changes) always pause for user confirmation. Actions wait while the user is using the mouse or keyboard. The answer includes the window's controls afterwards when they can be read, with new refs that replace the old e… ones; otherwise read the window again.";
    vec![
        tool(
            "desktop_list_windows",
            "List the user's open desktop windows: id, title, process, position and size (physical pixels), and whether each is focused or minimised. The user is asked to allow this the first time.",
            serde_json::json!({
                "desktop": { "type": "boolean", "description": "Also list the apps on the taskbar (pinned and running, with the id that opens each), its corner icons, and what is on the desktop." }
            }),
            &[],
            with_token,
        ),
        tool(
            "desktop_ui_tree",
            "Read one window's UI Automation tree as indented text: a ref (e12) plus the role, name, value and state of each control, with its centre as normalized 0-1 coordinates within the window (@x,y). This is the reliable way to learn what is on screen, and refs are how to click and type precisely. Refs stay valid until the next desktop_ui_tree of the same window. Password values are never returned. Long trees are cut off with a note; use desktop_find to search instead. The user is asked to allow each window the first time.",
            serde_json::json!({
                "window": window,
                "depth": { "type": "integer", "description": "How many levels to descend (default 12, max 40)." }
            }),
            &["window"],
            with_token,
        ),
        tool(
            "desktop_find",
            "Search one window's UI Automation tree for controls whose name, value or automation id contains `query` (case-insensitive), optionally only of one `role` (Button, Edit, MenuItem, …). Returns each match with a ref (f3) and its path from the window. Refs stay valid until the next desktop_find of the same window. The user is asked to allow each window the first time.",
            serde_json::json!({
                "window": window,
                "query": { "type": "string", "description": "Text to look for." },
                "role": { "type": "string", "description": "Only controls of this role." }
            }),
            &["window"],
            with_token,
        ),
        tool(
            "desktop_screenshot",
            "Capture one window's own pixels as a PNG (other windows lying on top are not included), cropped to the window frame so a pixel at (px, py) is the normalized point (px/width, py/height). Large windows are downscaled to at most 1568 px on the long side. The user is asked to allow each window the first time.",
            serde_json::json!({ "window": window }),
            &["window"],
            with_token,
        ),
        tool(
            "desktop_annotate",
            "Draw temporary click-through highlights (circles, boxes, arrows, or labels) on top of a window to point something out to the user without clicking it. Pass element refs (preferred: sizes the shape to the control) or normalized x,y (0-1). Use clear=true to remove highlights early. Disappears automatically after duration_ms (default 8000, max 30000).",
            serde_json::json!({
                "window": window,
                "clear": { "type": "boolean", "description": "Remove current highlights on this window." },
                "duration_ms": { "type": "integer", "description": "How long to show highlights in ms (1000-30000, default 8000)." },
                "annotations": {
                    "type": "array",
                    "description": "Up to 10 shapes/callouts to draw on the window.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "kind": { "type": "string", "enum": ["circle", "box", "arrow", "label"], "description": "Default circle." },
                            "ref": reference,
                            "x": x,
                            "y": y,
                            "width": { "type": "number", "description": "Normalized 0-1 width for circle/box when not using ref." },
                            "height": { "type": "number", "description": "Normalized 0-1 height for circle/box when not using ref." },
                            "from_x": x,
                            "from_y": y,
                            "label": { "type": "string", "description": "Short callout text (max 80 chars)." },
                            "color": { "type": "string", "enum": ["purple", "amber", "red", "green", "blue"], "description": "Default purple." }
                        }
                    }
                }
            }),
            &["window"],
            with_token,
        ),
        tool(
            "desktop_focus_window",
            &format!("Bring a window to the front (restoring it if minimised). {control_note}"),
            serde_json::json!({ "window": window }),
            &["window"],
            with_token,
        ),
        tool(
            "desktop_click",
            &format!("Click in a window, on an element `ref` (preferred: buttons, checkboxes, list items and menus are activated directly, without moving the pointer) or at normalized `x`,`y`. {control_note}"),
            serde_json::json!({
                "window": window,
                "ref": reference,
                "x": x,
                "y": y,
                "button": { "type": "string", "enum": ["left", "right", "middle"], "description": "Default left." },
                "double": { "type": "boolean", "description": "Double-click. Default false." }
            }),
            &["window"],
            with_token,
        ),
        tool(
            "desktop_type",
            &format!("Type text into a window: into the element `ref` if given (it is focused first), otherwise wherever keyboard focus is. Newlines press Enter. With `replace`, the field's content is replaced instead of appended to. Password fields are refused. Max 4096 characters. {control_note}"),
            serde_json::json!({
                "window": window,
                "ref": reference,
                "text": { "type": "string", "description": "The text to type." },
                "replace": { "type": "boolean", "description": "Replace the field's current content. Default false." }
            }),
            &["window", "text"],
            with_token,
        ),
        tool(
            "desktop_key",
            &format!("Press a key or shortcut in a window, e.g. \"enter\", \"ctrl+s\", \"shift+tab\", \"f5\". The Windows key, Alt+Tab, Alt+F4, Ctrl+Esc and similar combinations that leave the window are refused. {control_note}"),
            serde_json::json!({
                "window": window,
                "keys": { "type": "string", "description": "Keys joined with +." }
            }),
            &["window", "keys"],
            with_token,
        ),
        tool(
            "desktop_scroll",
            &format!("Scroll in a window, over an element `ref`, at normalized `x`,`y`, or at the window centre. Positive dy scrolls down, positive dx scrolls right; each unit is one wheel notch (max 50). {control_note}"),
            serde_json::json!({
                "window": window,
                "ref": reference,
                "x": x,
                "y": y,
                "dx": { "type": "integer" },
                "dy": { "type": "integer" }
            }),
            &["window"],
            with_token,
        ),
        tool(
            "desktop_drag",
            &format!("Drag with the left button from one point to another in a window. Each end is a ref (from_ref / to_ref) or normalized coordinates (from_x, from_y / to_x, to_y). {control_note}"),
            serde_json::json!({
                "window": window,
                "from_ref": reference, "from_x": x, "from_y": y,
                "to_ref": reference, "to_x": x, "to_y": y
            }),
            &["window"],
            with_token,
        ),
        tool(
            "desktop_actions",
            &format!("Run a sequence of 1 to 12 actions in one window in a single turn (for example: click a search box, type a query, and press Enter). Much faster than separate tool calls because the window is read only once at the end. Stops immediately if any step fails, the user takes over, or a risky step is declined. {control_note}"),
            serde_json::json!({
                "window": window,
                "actions": {
                    "type": "array",
                    "description": "Ordered steps to run in this window.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "action": { "type": "string", "enum": ["focus", "click", "type", "key", "scroll", "drag", "wait"], "description": "Step type." },
                            "ref": reference,
                            "find": { "type": "string", "description": "For click and type, instead of ref: the control's visible name. It is looked up when the step runs, waiting up to 4 s for it to appear, so no desktop_find is needed first. To search a website or app, name its own search box (usually Search); a browser's address bar is never picked for that." },
                            "role": { "type": "string", "description": "With find, when several controls share the name: Button, Edit, Link, ListItem…" },
                            "x": x,
                            "y": y,
                            "button": { "type": "string", "enum": ["left", "right", "middle"] },
                            "double": { "type": "boolean" },
                            "text": { "type": "string" },
                            "replace": { "type": "boolean" },
                            "keys": { "type": "string" },
                            "dx": { "type": "integer" },
                            "dy": { "type": "integer" },
                            "from_ref": reference, "from_x": x, "from_y": y,
                            "to_ref": reference, "to_x": x, "to_y": y,
                            "ms": { "type": "integer", "description": "Wait duration in ms (50-2000, default 250) when action is wait." }
                        },
                        "required": ["action"]
                    }
                }
            }),
            &["window", "actions"],
            with_token,
        ),
    ]
}

/// The computer-use tools, for MCP `tools/list`. Only listed while
/// [`DesktopState::available`].
pub fn mcp_tools() -> Vec<serde_json::Value> {
    tool_definitions(true)
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

type Args<'a> = Option<&'a serde_json::Map<String, serde_json::Value>>;

fn str_arg<'a>(args: Args<'a>, key: &str) -> Option<&'a str> {
    args.and_then(|a| a.get(key)).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty())
}

/// Numbers may arrive as numbers or as numeric strings (models do both).
fn num_arg(args: Args, key: &str) -> Option<f64> {
    let v = args.and_then(|a| a.get(key))?;
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
}

fn bool_arg(args: Args, key: &str) -> bool {
    args.and_then(|a| a.get(key))
        .map(|v| v.as_bool().unwrap_or_else(|| v.as_str().map(|s| s.eq_ignore_ascii_case("true")).unwrap_or(false)))
        .unwrap_or(false)
}

fn point_arg(args: Args, prefix: &str, required: bool) -> Result<Point, String> {
    if let Some(r) = str_arg(args, &format!("{prefix}ref")) {
        return Ok(Point::Ref(r.to_string()));
    }
    match (num_arg(args, &format!("{prefix}x")), num_arg(args, &format!("{prefix}y"))) {
        (Some(x), Some(y)) => {
            if !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y) {
                return Err("Coordinates are normalized to the window: x and y must be between 0 and 1.".into());
            }
            Ok(Point::At(x, y))
        }
        (None, None) if !required => Ok(Point::Centre),
        _ => Err(format!("Give either '{prefix}ref', or both '{prefix}x' and '{prefix}y' (0-1 within the window).")),
    }
}

/// Turn an act tool's arguments into an [`Act`].
pub fn parse_act(name: &str, args: Args) -> Result<Act, String> {
    match name {
        "desktop_focus_window" => Ok(Act::Focus),
        "desktop_click" => {
            let button = match str_arg(args, "button").map(str::to_ascii_lowercase).as_deref() {
                None | Some("left") => MouseButton::Left,
                Some("right") => MouseButton::Right,
                Some("middle") => MouseButton::Middle,
                Some(other) => return Err(format!("Unknown button '{other}'. Use left, right or middle.")),
            };
            Ok(Act::Click { at: point_arg(args, "", true)?, button, double: bool_arg(args, "double") })
        }
        "desktop_type" => {
            let text = args
                .and_then(|a| a.get("text"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "desktop_type needs 'text'.".to_string())?;
            if text.is_empty() {
                return Err("desktop_type needs non-empty 'text'.".into());
            }
            if text.chars().count() > MAX_TYPE_CHARS {
                return Err(format!("desktop_type accepts at most {MAX_TYPE_CHARS} characters."));
            }
            Ok(Act::Type {
                at: str_arg(args, "ref").map(str::to_string),
                text: text.to_string(),
                replace: bool_arg(args, "replace"),
            })
        }
        "desktop_key" => {
            let keys = str_arg(args, "keys")
                .ok_or_else(|| "desktop_key needs 'keys', e.g. \"enter\" or \"ctrl+s\".".to_string())?;
            #[cfg(windows)]
            win::parse_keys(keys)?;
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            unix::parse_keys(keys)?;
            Ok(Act::Key { keys: keys.to_string() })
        }
        "desktop_scroll" => {
            let clamp = |v: Option<f64>| (v.unwrap_or(0.0).round() as i32).clamp(-MAX_SCROLL_STEPS, MAX_SCROLL_STEPS);
            let (dx, dy) = (clamp(num_arg(args, "dx")), clamp(num_arg(args, "dy")));
            if dx == 0 && dy == 0 {
                return Err("desktop_scroll needs a non-zero 'dx' or 'dy'.".into());
            }
            Ok(Act::Scroll { at: point_arg(args, "", false)?, dx, dy })
        }
        "desktop_drag" => Ok(Act::Drag { from: point_arg(args, "from_", true)?, to: point_arg(args, "to_", true)? }),
        other => Err(format!("Unknown computer-use tool: '{other}'")),
    }
}

/// Parse a `desktop_actions` batch up front so malformed steps never raise a grant dialog.
pub fn parse_batch(args: Args) -> Result<Vec<BatchStep>, String> {
    let raw = args
        .and_then(|a| a.get("actions"))
        .and_then(|v| v.as_array())
        .ok_or_else(|| "desktop_actions needs an 'actions' array of 1 to 12 steps.".to_string())?;
    if raw.is_empty() || raw.len() > MAX_BATCH_STEPS {
        return Err(format!("desktop_actions accepts 1 to {MAX_BATCH_STEPS} actions per call (got {}).", raw.len()));
    }
    let mut steps = Vec::with_capacity(raw.len());
    for (idx, item) in raw.iter().enumerate() {
        let obj = item
            .as_object()
            .ok_or_else(|| format!("Action #{} must be an object.", idx + 1))?;
        let kind = str_arg(Some(obj), "action")
            .or_else(|| str_arg(Some(obj), "type"))
            .map(str::to_ascii_lowercase)
            .ok_or_else(|| format!("Action #{} needs 'action' (focus, click, type, key, scroll, drag or wait).", idx + 1))?;
        if kind == "wait" {
            let ms = num_arg(Some(obj), "ms")
                .map(|v| (v.round() as i64).clamp(50, MAX_BATCH_WAIT_MS as i64) as u64)
                .unwrap_or(250);
            steps.push(BatchStep::Wait { ms });
            continue;
        }
        let tool_name = match kind.as_str() {
            "focus" | "desktop_focus_window" => "desktop_focus_window",
            "click" | "desktop_click" => "desktop_click",
            "type" | "desktop_type" => "desktop_type",
            "key" | "desktop_key" => "desktop_key",
            "scroll" | "desktop_scroll" => "desktop_scroll",
            "drag" | "desktop_drag" => "desktop_drag",
            other => {
                return Err(format!(
                    "Action #{} has unknown action '{other}'. Use focus, click, type, key, scroll, drag or wait.",
                    idx + 1
                ))
            }
        };
        let wrong = |e: String| format!("Action #{} ({kind}): {e}", idx + 1);
        let find = str_arg(Some(obj), "find").filter(|_| str_arg(Some(obj), "ref").is_none());
        if let Some(find) = find {
            if !matches!(tool_name, "desktop_click" | "desktop_type") {
                return Err(wrong("'find' works with click and type only.".into()));
            }
            // Stands in for the ref until the step runs.
            let mut named = obj.clone();
            named.insert("ref".into(), "f0".into());
            steps.push(BatchStep::Named {
                act: parse_act(tool_name, Some(&named)).map_err(wrong)?,
                find: find.to_string(),
                role: str_arg(Some(obj), "role").map(str::to_string),
            });
            continue;
        }
        steps.push(BatchStep::Act(parse_act(tool_name, Some(obj)).map_err(wrong)?));
    }
    // Each lookup renumbers the f… refs, so an older one would hit another control.
    let old_find_ref = |p: &Point| matches!(p, Point::Ref(r) if r.starts_with('f'));
    let uses_find_ref = steps.iter().any(|step| match step {
        BatchStep::Act(Act::Click { at, .. } | Act::Scroll { at, .. }) => old_find_ref(at),
        BatchStep::Act(Act::Type { at: Some(r), .. }) => r.starts_with('f'),
        BatchStep::Act(Act::Drag { from, to }) => old_find_ref(from) || old_find_ref(to),
        _ => false,
    });
    if uses_find_ref && steps.iter().any(|step| matches!(step, BatchStep::Named { .. })) {
        return Err("Do not mix 'find' steps with f… refs in one call: each find replaces those refs. Use 'find' for all of them.".into());
    }
    Ok(steps)
}

/// Parse a `desktop_annotate` call.
pub fn parse_annotations(args: Args) -> Result<AnnotationRequest, String> {
    let clear = bool_arg(args, "clear");
    let duration_ms = num_arg(args, "duration_ms")
        .map(|v| (v.round() as i64).clamp(MIN_ANNOTATION_TTL_MS as i64, MAX_ANNOTATION_TTL_MS as i64) as u64)
        .unwrap_or(DEFAULT_ANNOTATION_TTL_MS);
    let raw = args.and_then(|a| a.get("annotations")).and_then(|v| v.as_array());
    let Some(list) = raw else {
        if clear {
            return Ok(AnnotationRequest { clear: true, items: Vec::new(), duration_ms });
        }
        return Err("desktop_annotate needs 'annotations' (an array of 1 to 10 items) or clear=true.".into());
    };
    if list.is_empty() {
        if clear {
            return Ok(AnnotationRequest { clear: true, items: Vec::new(), duration_ms });
        }
        return Err("desktop_annotate needs at least 1 annotation, or pass clear=true.".into());
    }
    if list.len() > MAX_ANNOTATIONS {
        return Err(format!("desktop_annotate accepts at most {MAX_ANNOTATIONS} annotations at once."));
    }
    let mut items = Vec::with_capacity(list.len());
    for (idx, entry) in list.iter().enumerate() {
        let obj = entry
            .as_object()
            .ok_or_else(|| format!("Annotation #{} must be an object.", idx + 1))?;
        let kind = match str_arg(Some(obj), "kind").map(str::to_ascii_lowercase).as_deref() {
            None | Some("circle") => "circle".to_string(),
            Some("box") | Some("rect") => "box".to_string(),
            Some("arrow") => "arrow".to_string(),
            Some("label") | Some("text") => "label".to_string(),
            Some(other) => {
                return Err(format!("Annotation #{}: unknown kind '{other}'. Use circle, box, arrow or label.", idx + 1))
            }
        };
        let target = point_arg(Some(obj), "", true).map_err(|e| format!("Annotation #{}: {e}", idx + 1))?;
        let dim = |k: &str| -> Result<Option<f64>, String> {
            match num_arg(Some(obj), k) {
                Some(v) if (0.005..=1.0).contains(&v) => Ok(Some(v)),
                Some(_) => Err(format!("Annotation #{}: '{k}' must be between 0.005 and 1.0.", idx + 1)),
                None => Ok(None),
            }
        };
        let width = dim("width")?;
        let height = dim("height")?;
        let from = match (num_arg(Some(obj), "from_x"), num_arg(Some(obj), "from_y")) {
            (Some(fx), Some(fy)) if (0.0..=1.0).contains(&fx) && (0.0..=1.0).contains(&fy) => Some((fx, fy)),
            (None, None) => None,
            _ => return Err(format!("Annotation #{}: 'from_x' and 'from_y' must both be between 0 and 1.", idx + 1)),
        };
        let label = str_arg(Some(obj), "label").map(|s| {
            let cleaned = s.replace(['\r', '\n'], " ");
            cleaned.chars().take(MAX_ANNOTATION_LABEL_CHARS).collect::<String>()
        });
        let color = match str_arg(Some(obj), "color").map(str::to_ascii_lowercase).as_deref() {
            None | Some("purple") => "purple",
            Some("amber") | Some("yellow") | Some("orange") => "amber",
            Some("red") => "red",
            Some("green") => "green",
            Some("blue") => "blue",
            Some(other) => {
                return Err(format!("Annotation #{}: unknown color '{other}'. Use purple, amber, red, green or blue.", idx + 1))
            }
        }
        .to_string();
        items.push(ParsedAnnotation { kind, target, width, height, from, label, color });
    }
    Ok(AnnotationRequest { clear: false, items, duration_ms })
}

// ---------------------------------------------------------------------------
// Enforced risky-action detection
// ---------------------------------------------------------------------------

/// Whether a clickable control's label means sending, posting, submitting, buying,
/// paying, deleting, or changing an account/security setting.
pub(crate) fn is_risky_control_label(label: &str) -> bool {
    let words = label_words(label);
    if words.is_empty() {
        return false;
    }
    // Harmless layout/editing actions that share a word with risky ones.
    for safe in [
        &["send", "to", "back"][..],
        &["send", "backward"][..],
        &["post", "processing"][..],
    ] {
        if has_phrase(&words, safe) {
            return false;
        }
    }
    const SINGLE_WORD: &[&str] = &[
        "send", "post", "publish", "submit", "tweet",
        "delete", "erase", "wipe", "uninstall", "revoke", "deactivate", "terminate", "destroy", "purge",
    ];
    if is_money_or_access_label(label) || words.iter().any(|w| SINGLE_WORD.contains(&w.as_str())) {
        return true;
    }
    const PHRASES: &[&[&str]] = &[
        &["place", "order"],
        &["complete", "order"],
        &["complete", "purchase"],
        &["confirm", "order"],
        &["confirm", "purchase"],
        &["confirm", "payment"],
        &["confirm", "transfer"],
        &["confirm", "delete"],
        &["confirm", "send"],
        &["check", "out"],
        &["reply", "all"],
        &["share", "publicly"],
        &["make", "public"],
        &["remove", "permanently"],
        &["remove", "account"],
        &["remove", "member"],
        &["remove", "access"],
        &["remove", "card"],
        &["remove", "payment"],
        &["remove", "all"],
        &["empty", "trash"],
        &["empty", "recycle", "bin"],
        &["clear", "all"],
        &["reset", "all"],
        &["factory", "reset"],
        &["format", "drive"],
        &["format", "disk"],
        &["format", "volume"],
        &["close", "account"],
        &["change", "password"],
        &["reset", "password"],
        &["disable", "2fa"],
        &["sign", "out"],
        &["log", "out"],
        &["grant", "access"],
        &["allow", "access"],
    ];
    PHRASES.iter().any(|p| has_phrase(&words, p))
}

fn is_communication_context(info: &WindowInfo, target: Option<&TargetInfo>) -> bool {
    let hay = format!(
        "{} {} {}",
        info.title.to_ascii_lowercase(),
        info.process.to_ascii_lowercase(),
        target.map(|t| t.name.to_ascii_lowercase()).unwrap_or_default()
    );
    [
        "outlook", "thunderbird", "gmail", "mail", "slack", "discord", "teams",
        "whatsapp", "telegram", "signal", "messenger", "messages", "compose",
        "reply", "comment", "tweet", "linkedin", "reddit", "x.com",
    ]
    .iter()
    .any(|kw| hay.contains(kw))
}

/// If `act` targets a risky control or destructive shortcut, return a short
/// human-readable summary of the action to confirm with the user.
pub(crate) fn risky_action_prompt(info: &WindowInfo, act: &Act, target: Option<&TargetInfo>) -> Option<String> {
    match act {
        Act::Click { .. } => {
            if let Some(prompt) = payments::click_prompt(info, target) {
                return Some(prompt);
            }
            let t = target?;
            let role = t.role.as_str();
            // Never flag plain text inputs or structural chrome.
            if matches!(
                role,
                "Edit" | "Document" | "Text" | "TitleBar" | "ScrollBar" | "Thumb"
                    | "ProgressBar" | "StatusBar" | "ToolTip" | "Separator" | "Window" | "Pane" | "Group"
            ) {
                return None;
            }
            let label = if !t.name.trim().is_empty() { t.name.trim() } else { t.automation_id.trim() };
            if label.is_empty() {
                return None;
            }
            // Navigation tabs/trees like "Sent" or "Trash" are benign; only explicit destructive items flag.
            if matches!(role, "TabItem" | "TreeItem") {
                let words = label_words(label);
                let destructive = has_phrase(&words, &["delete", "forever"])
                    || has_phrase(&words, &["permanently", "delete"])
                    || has_phrase(&words, &["empty", "trash"])
                    || has_phrase(&words, &["empty", "recycle", "bin"])
                    || words.iter().any(|w| matches!(w.as_str(), "uninstall" | "erase" | "wipe"));
                if !destructive {
                    return None;
                }
            } else if !is_risky_control_label(label) {
                return None;
            }
            let role_label = if role.is_empty() { "control" } else { role };
            Some(format!("click {role_label} \"{label}\""))
        }
        Act::Key { keys } => {
            let parts: Vec<String> = keys
                .split('+')
                .map(|p| p.trim().to_ascii_lowercase())
                .filter(|p| !p.is_empty())
                .collect();
            let has = |k: &str| parts.iter().any(|p| p == k);
            let is_del = has("delete") || has("del");
            let is_enter = has("enter") || has("return");
            if is_del && has("shift") {
                return Some(format!("press {keys} (permanent delete)"));
            }
            if is_del && parts.len() == 1 {
                if let Some(t) = target {
                    if !matches!(t.role.as_str(), "Edit" | "Document" | "") {
                        let what = if t.name.trim().is_empty() {
                            t.role.clone()
                        } else {
                            format!("{} \"{}\"", t.role, t.name.trim())
                        };
                        return Some(format!("press Delete on {what}"));
                    }
                }
            }
            if is_enter && (has("ctrl") || has("control") || has("cmd") || has("command"))
                && is_communication_context(info, target)
            {
                return Some(format!("press {keys} (send / submit)"));
            }
            payments::keyboard_prompt(info, act, target)
        }
        Act::Type { .. } => payments::keyboard_prompt(info, act, target),
        _ => None,
    }
}

async fn check_risky_confirmation(
    state: &DesktopState,
    caller: &DesktopCaller,
    info: &WindowInfo,
    act: &Act,
    reason: &str,
) -> Result<(), String> {
    let target = inspect_target(caller.key.as_string(), info.clone(), act.clone()).await;
    if let Some(action_desc) = risky_action_prompt(info, act, target.as_ref()) {
        let sensitive = is_sensitive_action(info, act, target.as_ref());
        state.confirm_action(caller, info, &action_desc, sensitive, reason).await?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Tool calls
// ---------------------------------------------------------------------------

fn text(t: impl Into<String>) -> serde_json::Value {
    serde_json::json!({ "content": [{ "type": "text", "text": t.into() }] })
}

/// Run one computer-use tool for an identified caller. Returns the MCP
/// `result` object (`{ content: [...] }`) or an error message.
///
/// For the orchestrator (`CallerKey::Chat`) screenshots are written to a file
/// and only the path is returned: its providers have no vision path, and a
/// base64 image would be tens of thousands of useless characters.
pub async fn call_tool(
    state: &DesktopState,
    caller: DesktopCaller,
    name: &str,
    args: Args<'_>,
) -> Result<serde_json::Value, String> {
    if !supported() {
        return Err(unsupported());
    }
    if !state.enabled.load(Ordering::SeqCst) {
        return Err("Computer use is turned off. The user can enable it in Settings → Agents → Computer use.".into());
    }
    let reason = str_arg(args, "reason").unwrap_or("(no reason given)").to_string();

    if name == "desktop_list_windows" {
        state.ensure(&caller, Subject::WindowList, None, &reason).await?;
        let (windows, rest) = tokio::join!(list_windows(), async {
            if bool_arg(args, "desktop") { desktop_overview().await } else { String::new() }
        });
        return Ok(text(format_window_list(&windows?) + &rest));
    }

    let window_id = str_arg(args, "window")
        .ok_or_else(|| format!("{name} needs 'window' — an id from desktop_list_windows."))?
        .to_string();
    // Parse before asking: a malformed call should not raise a dialog.
    let batch = if name == "desktop_actions" { Some(parse_batch(args)?) } else { None };
    let annotate = if name == "desktop_annotate" { Some(parse_annotations(args)?) } else { None };
    let act = if is_act_tool(name) && name != "desktop_actions" { Some(parse_act(name, args)?) } else { None };
    let info = window(window_id.clone()).await?;
    let ident = WindowIdent::of(&info);

    if let Some(steps) = batch {
        state.ensure(&caller, Subject::Control(ident), Some(&info), &reason).await?;
        return run_batch(state, &caller, &info, steps, &reason).await;
    }

    if let Some(act) = act {
        state.ensure(&caller, Subject::Control(ident), Some(&info), &reason).await?;
        return run_act(state, &caller, name, &info, act, &reason).await;
    }

    state.ensure(&caller, Subject::See(ident), Some(&info), &reason).await?;
    if let Some(req) = annotate {
        return run_annotate(state, &caller, &info, req).await;
    }
    let key = caller.key.as_string();
    match name {
        "desktop_ui_tree" => {
            let depth = args
                .and_then(|a| a.get("depth"))
                .and_then(|v| v.as_u64())
                .map(|d| (d as usize).clamp(1, MAX_TREE_DEPTH_ARG))
                .unwrap_or(TREE_LIMITS.max_depth);
            let limits = TreeLimits { max_depth: depth, ..TREE_LIMITS };
            let (info, nodes, truncated) = walk(key, window_id, false, limits).await?;
            Ok(text(format_tree(&info, &nodes, truncated)))
        }
        "desktop_find" => {
            let query = str_arg(args, "query").map(str::to_lowercase);
            let role = str_arg(args, "role").map(str::to_lowercase);
            if query.is_none() && role.is_none() {
                return Err("desktop_find needs a 'query', a 'role', or both.".into());
            }
            let (info, nodes, truncated) = walk(key, window_id, true, FIND_LIMITS).await?;
            Ok(text(format_find(&info, &nodes, truncated, query.as_deref(), role.as_deref())))
        }
        "desktop_screenshot" => screenshot(window_id, matches!(caller.key, CallerKey::Chat(_))).await,
        other => Err(format!("Unknown computer-use tool: '{other}'")),
    }
}

/// One picture of a window for a live voice call, which can look at images
/// directly.
#[derive(Debug, Serialize)]
pub struct LiveFrame {
    /// Base64 JPEG.
    pub data: String,
    pub title: String,
}

/// Capture a window the caller may already see. With `ask` the user is asked
/// when it has not been decided yet; without it (the repeating live view) a
/// missing permission is an error and never raises a dialog.
pub async fn live_frame(
    state: &DesktopState,
    caller: DesktopCaller,
    window_id: String,
    ask: Option<String>,
) -> Result<LiveFrame, String> {
    if !supported() {
        return Err(unsupported());
    }
    if !state.enabled.load(Ordering::SeqCst) {
        return Err("Computer use is turned off. The user can enable it in Settings → Agents → Computer use.".into());
    }
    let info = window(window_id.clone()).await?;
    let subject = Subject::See(WindowIdent::of(&info));
    match ask {
        Some(reason) => state.ensure(&caller, subject.clone(), Some(&info), &reason).await?,
        None if state.lookup(&caller.key, &subject) != Some(true) => {
            return Err("There is no permission to see this window.".into());
        }
        None => {}
    }
    let frame = blocking(move || {
        let (info, img) = capture(&window_id)?;
        Ok(LiveFrame { data: jpeg_base64(img)?, title: info.title })
    })
    .await?;
    // Withdrawn while the picture was being taken: do not hand it over.
    if state.lookup(&caller.key, &subject) != Some(true) {
        return Err("Permission to see this window was withdrawn.".into());
    }
    Ok(frame)
}

fn jpeg_base64(img: image::RgbaImage) -> Result<String, String> {
    use base64::Engine as _;
    let rgb = image::DynamicImage::ImageRgba8(downscale(img)).to_rgb8();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 75)
        .encode_image(&rgb)
        .map_err(|e| format!("Could not encode the picture: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&jpeg))
}

#[cfg(windows)]
fn capture(id: &str) -> Result<(WindowInfo, image::RgbaImage), String> {
    win::capture(id)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn capture(id: &str) -> Result<(WindowInfo, image::RgbaImage), String> {
    unix::capture(id)
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn capture(_id: &str) -> Result<(WindowInfo, image::RgbaImage), String> {
    Err(unsupported())
}

fn make_indicator(
    caller: &DesktopCaller,
    info: &WindowInfo,
    last: &str,
    pointer: Option<IndicatorPointer>,
    annotations: Option<Vec<IndicatorAnnotation>>,
    annotations_ttl_ms: Option<u64>,
) -> Indicator {
    Indicator {
        agent: caller.display_name(),
        window_title: info.title.clone(),
        bounds: info.bounds.clone(),
        last_action: last.to_string(),
        stop_shortcut: STOP_SHORTCUT,
        pointer,
        annotations,
        annotations_ttl_ms,
    }
}

async fn execute_single_act(
    state: &DesktopState,
    caller: &DesktopCaller,
    info: &WindowInfo,
    act: &Act,
    reason: &str,
    glide: Duration,
    allowed: &StillAllowed,
) -> Result<String, String> {
    // Enforced confirmation before risky clicks/keys — even in Full access.
    check_risky_confirmation(state, caller, info, act, reason).await?;
    if !allowed() {
        return Err("Permission to control this window was withdrawn, so nothing was sent.".to_string());
    }
    let at = |(x, y): (f64, f64), action| IndicatorPointer { x, y, action, glide_ms: glide.as_millis() as u64 };
    // Keys go to the focused control wherever the cursor is, so only acts with a
    // place of their own query a spot and wait for the cursor to arrive.
    let has_place = !matches!(act, Act::Focus | Act::Key { .. } | Act::Type { at: None, .. });
    // Only for show, so failing to find the spot is not an error here: the
    // act itself reports it.
    let mut shown = info.clone();
    let mut spots = Vec::new();
    // Bringing a window forward can restore or move it: its spot is known after.
    if has_place {
        if let Ok((bounds, found)) = pointer_spots(caller.key.as_string(), info.clone(), act.clone()).await {
            shown.bounds = bounds;
            spots = found;
        }
    }
    let doing = describe_act(act);
    let arriving = if has_place { "move" } else { "click" };
    (state.hooks.indicator)(Some(&make_indicator(
        caller,
        &shown,
        &doing,
        spots.first().map(|s| at(*s, arriving)),
        None,
        None,
    )));
    if let (Some(first), true) = (spots.first(), has_place) {
        // The real OS cursor itself glides smoothly in `perform()` on Windows,
        // macOS, and Linux, so trigger the click ripple directly without a pre-sleep.
        if matches!(act, Act::Click { .. } | Act::Type { .. } | Act::Drag { .. }) {
            (state.hooks.indicator)(Some(&make_indicator(
                caller,
                &shown,
                &doing,
                Some(at(*first, "click")),
                None,
                None,
            )));
        }
    }
    let done = perform(caller.key.as_string(), info.clone(), act.clone(), allowed.clone()).await;
    state.touch_lease();
    let mut end = if spots.len() > 1 { spots.last().map(|s| at(*s, "move")) } else { None };
    if matches!((&done, act), (Ok(_), Act::Focus)) {
        if let Ok((bounds, found)) = pointer_spots(caller.key.as_string(), info.clone(), act.clone()).await {
            shown.bounds = bounds;
            end = found.first().map(|s| at(*s, "move"));
        }
    }
    // Stopped meanwhile: the indicator is hidden and must stay so.
    if let (Ok(summary), true) = (&done, allowed()) {
        (state.hooks.indicator)(Some(&make_indicator(caller, &shown, summary, end, None, None)));
    }
    done
}

async fn run_act(
    state: &DesktopState,
    caller: &DesktopCaller,
    tool_name: &str,
    info: &WindowInfo,
    act: Act,
    reason: &str,
) -> Result<serde_json::Value, String> {
    let outcome = async {
        state.check_rate(&caller.key)?;
        wait_for_user_quiet().await?;
        // The permission may have been withdrawn during that wait: pressing the
        // stop shortcut or ending a voice call is itself user input, so the wait
        // starts then and the act must not run when it ends.
        if state.lookup(&caller.key, &Subject::Control(WindowIdent::of(info))) != Some(true) {
            return Err("Permission to control this window was withdrawn, so nothing was sent.".to_string());
        }
        state.acquire_lease(caller)?;
        let allowed: StillAllowed = {
            let (me, key, subject) = (state.me.clone(), caller.key.clone(), Subject::Control(WindowIdent::of(info)));
            Arc::new(move || me.upgrade().is_some_and(|s| s.lookup(&key, &subject) == Some(true)))
        };
        execute_single_act(state, caller, info, &act, reason, POINTER_GLIDE, &allowed).await
    }
    .await;

    match outcome {
        Ok(summary) => {
            state.log(caller, tool_name, info, &format!("{} — {summary}", describe_act(&act)), true);
            Ok(text(match window_after(state, caller, info).await {
                Some(tree) => format!("{summary} The window now, with new refs (older e… refs no longer work):\n{tree}"),
                None => format!("{summary} Read the window again to check the result."),
            }))
        }
        Err(e) => {
            state.log(caller, tool_name, info, &format!("{} — refused: {e}", describe_act(&act)), false);
            Err(e)
        }
    }
}

/// How long a named control may take to appear, for example while a page loads.
const NAMED_WAIT: Duration = Duration::from_secs(4);

/// How long to wait for the old page to go after an address is opened.
const PAGE_CHANGE_WAIT: Duration = Duration::from_secs(3);

/// Whether this is a browser's own address bar. Its name has "search" in it
/// ("Address and search bar", "Search with Google or enter address"), so it
/// would otherwise answer for a site's search box that has not loaded yet.
fn is_address_bar(n: &Node) -> bool {
    let name = n.name.to_lowercase();
    matches!(n.role, "Edit" | "ComboBox") && name.contains("address") && name.contains("search")
}

/// Notices when a batch opens an address in a browser: ctrl+l, then Enter.
#[derive(Default)]
struct AddressSteps {
    in_bar: bool,
}

impl AddressSteps {
    /// True when `act` is the one that leaves the page.
    fn opens_page(&mut self, act: &Act) -> bool {
        match act {
            Act::Key { keys } => {
                let keys = keys.trim().to_lowercase().replace(' ', "");
                let opens = self.in_bar && matches!(keys.as_str(), "enter" | "return");
                self.in_bar = matches!(keys.as_str(), "ctrl+l" | "alt+d" | "ctrl+t");
                opens
            }
            Act::Type { at: None, text, .. } => {
                let opens = self.in_bar && text.ends_with('\n');
                self.in_bar &= !opens;
                opens
            }
            _ => {
                self.in_bar = false;
                false
            }
        }
    }
}

/// Wait for the window's title to change, so a step does not land in the page
/// that is being left. Opening the same page again keeps its title: give up then.
async fn wait_for_new_page(id: &str, old_title: &str, allowed: &StillAllowed) {
    let started = Instant::now();
    while allowed() && started.elapsed() < PAGE_CHANGE_WAIT {
        if !window(id.to_string()).await.is_ok_and(|w| w.title == old_title) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(60)).await;
    }
}

/// The one control a `find` step means, or why it cannot be told.
/// `Ok(None)` is no match (yet).
fn pick_named(nodes: &[Node], find: &str, role: Option<&str>, typing: bool) -> Result<Option<String>, String> {
    let query = find.trim().to_lowercase();
    let mut best: Option<(u8, bool, u8)> = None;
    let mut hits: Vec<&Node> = Vec::new();
    for n in nodes.iter().filter(|n| n.depth > 0 && n.enabled && n.at.is_some()) {
        if role.is_some_and(|r| !n.role.eq_ignore_ascii_case(r)) {
            continue;
        }
        if typing && !matches!(n.role, "Edit" | "ComboBox" | "Document") {
            continue;
        }
        if is_address_bar(n) && !query.contains("address") {
            continue;
        }
        let name = n.name.trim().to_lowercase();
        let id = n.automation_id.to_lowercase();
        let closeness = if name == query || id == query {
            0
        } else if name.starts_with(&query) {
            1
        } else if name.contains(&query) {
            2
        } else {
            continue;
        };
        // A label or box around a control often has the control's own name.
        let kind = match n.role {
            "Document" => 2,
            "Text" | "Pane" | "Group" | "Custom" | "Image" | "Window" | "TitleBar" => 1,
            _ => 0,
        };
        let rank = (closeness, n.offscreen, kind);
        match best {
            Some(b) if rank > b => continue,
            Some(b) if rank == b => {}
            _ => {
                best = Some(rank);
                hits.clear();
            }
        }
        // The same spot twice is one control inside another.
        let same = |o: &&Node| matches!((o.at, n.at), (Some(a), Some(b)) if (a.0 - b.0).abs() < 0.005 && (a.1 - b.1).abs() < 0.005);
        if !hits.iter().any(same) {
            hits.push(n);
        }
    }
    if hits.len() > 1 {
        let list: Vec<String> = hits.iter().take(8).map(|n| format!("- {}", describe_node(n))).collect();
        return Err(format!(
            "{} controls match \"{find}\". Use one of these refs, or add a role:\n{}",
            hits.len(),
            list.join("\n")
        ));
    }
    Ok(hits.first().map(|n| n.reference.clone()))
}

/// Turn a `find` step into an ordinary one, waiting briefly for its control.
async fn resolve_named(
    caller: &DesktopCaller,
    info: &WindowInfo,
    act: Act,
    find: &str,
    role: Option<&str>,
    allowed: &StillAllowed,
) -> Result<Act, String> {
    let typing = matches!(act, Act::Type { .. });
    let started = Instant::now();
    let (found, filled) = loop {
        if !allowed() {
            return Err("Permission to control this window was withdrawn.".into());
        }
        let (_, nodes, _) = walk(caller.key.as_string(), info.id.clone(), true, FIND_LIMITS).await?;
        if let Some(found) = pick_named(&nodes, find, role, typing)? {
            let filled = nodes.iter().any(|n| n.reference == found && n.value.as_deref().is_some_and(|v| !v.is_empty()));
            break (found, filled);
        }
        if started.elapsed() >= NAMED_WAIT {
            let what = if typing { "text box" } else { "control" };
            return Err(format!("No {what} called \"{find}\" in this window. Look with desktop_find or desktop_ui_tree."));
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    };
    Ok(match act {
        Act::Click { button, double, .. } => Act::Click { at: Point::Ref(found), button, double },
        // A new search takes the place of the last one, never joins on to it.
        Act::Type { text, replace, .. } => {
            Act::Type { at: Some(found), text, replace: replace || (filled && find.to_lowercase().contains("search")) }
        }
        other => other,
    })
}

async fn run_batch(
    state: &DesktopState,
    caller: &DesktopCaller,
    info: &WindowInfo,
    steps: Vec<BatchStep>,
    reason: &str,
) -> Result<serde_json::Value, String> {
    state.check_rate(&caller.key)?;
    wait_for_user_quiet().await?;
    if state.lookup(&caller.key, &Subject::Control(WindowIdent::of(info))) != Some(true) {
        return Err("Permission to control this window was withdrawn, so nothing was sent.".to_string());
    }
    state.acquire_lease(caller)?;
    let allowed: StillAllowed = {
        let (me, key, subject) = (state.me.clone(), caller.key.clone(), Subject::Control(WindowIdent::of(info)));
        Arc::new(move || me.upgrade().is_some_and(|s| s.lookup(&key, &subject) == Some(true)))
    };

    let total = steps.len();
    let mut completed: Vec<String> = Vec::with_capacity(total);
    let mut address = AddressSteps::default();
    let mut leaving: Option<String> = None;
    for (idx, step) in steps.into_iter().enumerate() {
        if idx > 0 {
            if let Err(e) = wait_for_user_quiet().await {
                let msg = format!("Completed {idx} of {total} actions, then stopped: {e}");
                state.log(caller, "desktop_actions", info, &msg, false);
                return Err(msg);
            }
            if !allowed() {
                let msg = format!(
                    "Completed {idx} of {total} actions, then stopped: permission to control this window was withdrawn."
                );
                state.log(caller, "desktop_actions", info, &msg, false);
                return Err(msg);
            }
        }
        let step = match step {
            BatchStep::Named { act, find, role } => {
                if let Some(old_title) = leaving.take() {
                    wait_for_new_page(&info.id, &old_title, &allowed).await;
                }
                match resolve_named(caller, info, act, &find, role.as_deref(), &allowed).await {
                    Ok(act) => BatchStep::Act(act),
                    Err(e) => {
                        let msg = format!("Completed {idx} of {total} actions, then stopped on step {}: {e}", idx + 1);
                        // The log gets no window text beyond what was asked for.
                        state.log(caller, "desktop_actions", info, &format!("[{}/{total}] find \"{find}\" — not found or unclear", idx + 1), false);
                        return Err(msg);
                    }
                }
            }
            other => other,
        };
        match step {
            BatchStep::Named { .. } => unreachable!("resolved above"),
            BatchStep::Wait { ms } => {
                let deadline = Instant::now() + Duration::from_millis(ms);
                while Instant::now() < deadline {
                    if !allowed() {
                        let msg = format!(
                            "Completed {idx} of {total} actions, then stopped: permission to control this window was withdrawn."
                        );
                        state.log(caller, "desktop_actions", info, &msg, false);
                        return Err(msg);
                    }
                    tokio::time::sleep(Duration::from_millis(50).min(deadline.saturating_duration_since(Instant::now()))).await;
                }
                completed.push(format!("{}. Waited {ms} ms.", idx + 1));
            }
            BatchStep::Act(act) => {
                let glide = if total > 1 { BATCH_POINTER_GLIDE } else { POINTER_GLIDE };
                if address.opens_page(&act) {
                    leaving = window(info.id.clone()).await.ok().map(|w| w.title);
                }
                match execute_single_act(state, caller, info, &act, reason, glide, &allowed).await {
                    Ok(summary) => {
                        state.log(caller, "desktop_actions", info, &format!("[{}/{}] {} — {summary}", idx + 1, total, describe_act(&act)), true);
                        completed.push(format!("{}. {summary}", idx + 1));
                        if idx + 1 < total {
                            tokio::time::sleep(BATCH_STEP_GAP).await;
                        }
                    }
                    Err(e) => {
                        state.log(caller, "desktop_actions", info, &format!("[{}/{}] {} — refused: {e}", idx + 1, total, describe_act(&act)), false);
                        let prefix = if completed.is_empty() {
                            String::new()
                        } else {
                            format!("Completed {} of {total} actions ({}), then failed on step {}: ", completed.len(), completed.join(" "), idx + 1)
                        };
                        return Err(format!("{prefix}{e}"));
                    }
                }
            }
        }
    }

    let summary = format!("Ran {total} action{}:\n{}", if total == 1 { "" } else { "s" }, completed.join("\n"));
    Ok(text(match window_after(state, caller, info).await {
        Some(tree) => format!("{summary}\n\nThe window now, with new refs (older e… refs no longer work):\n{tree}"),
        None => format!("{summary}\n\nRead the window again to check the result."),
    }))
}

async fn run_annotate(
    state: &DesktopState,
    caller: &DesktopCaller,
    info: &WindowInfo,
    req: AnnotationRequest,
) -> Result<serde_json::Value, String> {
    if req.clear {
        let gen = state.annotation_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let _ = gen;
        if let Ok(mut owner) = state.annotation_owner.lock() {
            *owner = None;
        }
        let has_lease = state.lease.lock().map(|l| l.is_some()).unwrap_or(false);
        if has_lease {
            (state.hooks.indicator)(Some(&make_indicator(caller, info, "Cleared highlights", None, Some(Vec::new()), None)));
        } else {
            (state.hooks.indicator)(None);
        }
        return Ok(text(format!("Cleared highlights on \"{}\".", info.title)));
    }

    let mut resolved = Vec::with_capacity(req.items.len());
    for item in req.items {
        let (x, y, width, height) = match item.target {
            Point::Ref(r) => {
                let (cx, cy, w, h) = resolve_element_box(caller.key.as_string(), info.clone(), r).await?;
                (cx, cy, item.width.or(Some(w)), item.height.or(Some(h)))
            }
            Point::At(x, y) => (x, y, item.width, item.height),
            Point::Centre => (0.5, 0.5, item.width, item.height),
        };
        resolved.push(IndicatorAnnotation {
            kind: item.kind,
            x,
            y,
            width,
            height,
            from_x: item.from.map(|(fx, _)| fx),
            from_y: item.from.map(|(_, fy)| fy),
            label: item.label,
            color: item.color,
        });
    }

    let count = resolved.len();
    let gen = state.annotation_gen.fetch_add(1, Ordering::SeqCst) + 1;
    if let Ok(mut owner) = state.annotation_owner.lock() {
        *owner = Some(caller.key.clone());
    }
    (state.hooks.indicator)(Some(&make_indicator(
        caller,
        info,
        &format!("Highlighted {count} item{}", if count == 1 { "" } else { "s" }),
        None,
        Some(resolved),
        Some(req.duration_ms),
    )));

    // Hide the overlay window after the annotations expire if no input lease is active.
    let me = state.me.clone();
    let ttl = Duration::from_millis(req.duration_ms + 300);
    crate::rpc::runtime::spawn(async move {
        tokio::time::sleep(ttl).await;
        let Some(state) = me.upgrade() else { return };
        if state.annotation_gen.load(Ordering::SeqCst) != gen {
            return;
        }
        if let Ok(mut owner) = state.annotation_owner.lock() {
            *owner = None;
        }
        let has_lease = state.lease.lock().map(|l| l.is_some()).unwrap_or(false);
        if !has_lease {
            (state.hooks.indicator)(None);
        }
    });

    Ok(text(format!(
        "Drew {count} highlight{} on \"{}\" for {:.1}s.",
        if count == 1 { "" } else { "s" },
        info.title,
        req.duration_ms as f64 / 1000.0
    )))
}

/// The window's controls just after an act, so an agent need not spend a whole
/// turn asking. Only for agent sessions: a chat's answers must mark app content
/// as untrusted, which its see tools do.
async fn window_after(state: &DesktopState, caller: &DesktopCaller, info: &WindowInfo) -> Option<String> {
    if !matches!(caller.key, CallerKey::Session(_)) {
        return None;
    }
    tokio::time::sleep(AFTER_ACT_SETTLE).await;
    let (now, nodes, truncated) = walk(caller.key.as_string(), info.id.clone(), false, AFTER_ACT_LIMITS).await.ok()?;
    // Permission may have been withdrawn meanwhile, or the id reused.
    let allowed = state.lookup(&caller.key, &Subject::See(WindowIdent::of(&now))) == Some(true);
    (allowed && !nodes.is_empty()).then(|| format_after_act(&now, nodes, truncated))
}

/// A short, log-safe description of an act. Typed text is summarised by length
/// only: the log should not become a copy of whatever an agent typed.
fn describe_act(act: &Act) -> String {
    let point = |p: &Point| match p {
        Point::Ref(r) => r.clone(),
        Point::At(x, y) => format!("({x:.3}, {y:.3})"),
        Point::Centre => "centre".into(),
    };
    match act {
        Act::Focus => "bring to front".into(),
        Act::Click { at, button, double } => {
            format!("{}{} click at {}", if *double { "double " } else { "" }, button.name(), point(at))
        }
        Act::Type { at, text, replace } => format!(
            "{} {} characters{}",
            if *replace { "replace with" } else { "type" },
            text.chars().count(),
            at.as_ref().map(|r| format!(" into {r}")).unwrap_or_default()
        ),
        Act::Key { keys } => format!("press {keys}"),
        Act::Scroll { at, dx, dy } => format!("scroll {dx},{dy} at {}", point(at)),
        Act::Drag { from, to } => format!("drag {} → {}", point(from), point(to)),
    }
}

/// Wait until the user has not touched the mouse or keyboard for a moment.
/// The agent must never fight the user for control; it waits, and gives up if
/// the user keeps working.
async fn wait_for_user_quiet() -> Result<(), String> {
    let started = Instant::now();
    loop {
        match ms_since_real_input() {
            Some(ms) if ms < USER_ACTIVE_MS => {}
            _ => return Ok(()),
        }
        if started.elapsed() > USER_QUIET_WAIT {
            return Err("The user is using the mouse or keyboard right now, so nothing was sent. \
                        Try the same action again straight away, without sleeping first: \
                        it waits for them by itself."
                .into());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

// ---------------------------------------------------------------------------
// Platform dispatch
// ---------------------------------------------------------------------------

#[cfg(windows)]
use win::Node;

#[cfg(windows)]
async fn inspect_target(caller: String, info: WindowInfo, act: Act) -> Option<TargetInfo> {
    win::on_worker(move |w| Ok(win::inspect_action_target(w, &caller, &info, &act)))
        .await
        .ok()
        .flatten()
}

#[cfg(not(windows))]
async fn inspect_target(_caller: String, info: WindowInfo, act: Act) -> Option<TargetInfo> {
    blocking(move || Ok(unix::inspect_action_target(&info, &act))).await.ok().flatten()
}

#[cfg(windows)]
async fn resolve_element_box(caller: String, info: WindowInfo, r: String) -> Result<(f64, f64, f64, f64), String> {
    win::on_worker(move |w| win::element_box(w, &caller, &info, &r)).await
}

#[cfg(not(windows))]
async fn resolve_element_box(_caller: String, _info: WindowInfo, _r: String) -> Result<(f64, f64, f64, f64), String> {
    Err("Element refs are only available on Windows. Pass x and y as fractions of the window instead.".into())
}

#[cfg(windows)]
fn ms_since_real_input() -> Option<u64> {
    win::ms_since_real_input()
}

#[cfg(windows)]
async fn list_windows() -> Result<Vec<WindowInfo>, String> {
    blocking(win::list_windows).await
}

#[cfg(windows)]
async fn window(id: String) -> Result<WindowInfo, String> {
    blocking(move || win::window(&id)).await
}

#[cfg(windows)]
async fn walk(caller: String, id: String, find: bool, limits: TreeLimits) -> Result<(WindowInfo, Vec<Node>, bool), String> {
    let kind = if find { win::RefKind::Find } else { win::RefKind::Tree };
    win::on_worker(move |w| win::walk(w, &caller, &id, kind, limits)).await
}

#[cfg(windows)]
async fn perform(caller: String, info: WindowInfo, act: Act, allowed: StillAllowed) -> Result<String, String> {
    win::on_worker(move |w| win::act(w, &caller, &info, &act, &*allowed)).await
}

/// Where the window is now and where the agent's cursor goes for `act`, as
/// fractions of it: two for a drag, the focused control for keys.
#[cfg(windows)]
async fn pointer_spots(caller: String, info: WindowInfo, act: Act) -> Result<(Bounds, Vec<(f64, f64)>), String> {
    win::on_worker(move |w| win::pointer_spots(w, &caller, &info, &act)).await
}

#[cfg(not(windows))]
async fn pointer_spots(_caller: String, info: WindowInfo, act: Act) -> Result<(Bounds, Vec<(f64, f64)>), String> {
    let spot = |p: &Point| match p {
        Point::At(x, y) => Some((*x, *y)),
        Point::Centre => Some((0.5, 0.5)),
        Point::Ref(_) => None,
    };
    let spots = match &act {
        Act::Click { at, .. } | Act::Scroll { at, .. } => spot(at).into_iter().collect(),
        Act::Drag { from, to } => spot(from).into_iter().chain(spot(to)).collect(),
        Act::Type { at: Some(_), .. } => Vec::new(),
        Act::Focus | Act::Type { at: None, .. } | Act::Key { .. } => vec![(0.5, 0.5)],
    };
    Ok((info.bounds, spots))
}

#[cfg(windows)]
async fn screenshot(id: String, to_file: bool) -> Result<serde_json::Value, String> {
    blocking(move || {
        let (info, img) = win::capture(&id)?;
        if to_file {
            screenshot_to_file(&info, img)
        } else {
            encode_screenshot(&info, img)
        }
    })
    .await
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn ms_since_real_input() -> Option<u64> {
    unix::ms_since_real_input()
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
async fn list_windows() -> Result<Vec<WindowInfo>, String> {
    blocking(unix::list_windows).await
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
async fn window(id: String) -> Result<WindowInfo, String> {
    blocking(move || unix::window(&id)).await
}

/// No UI element tree on macOS and Linux yet: say how to work instead.
#[cfg(any(target_os = "macos", target_os = "linux"))]
async fn walk(_caller: String, _id: String, _find: bool, _limits: TreeLimits) -> Result<(WindowInfo, Vec<Node>, bool), String> {
    Err(unix::walk_unsupported())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
async fn perform(caller: String, info: WindowInfo, act: Act, allowed: StillAllowed) -> Result<String, String> {
    blocking(move || unix::act(&caller, &info, &act, &*allowed)).await
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
async fn screenshot(id: String, to_file: bool) -> Result<serde_json::Value, String> {
    blocking(move || {
        let (info, img) = unix::capture(&id)?;
        if to_file {
            screenshot_to_file(&info, img)
        } else {
            encode_screenshot(&info, img)
        }
    })
    .await
}

/// Only built by the Windows backend (and tests); the formatters read it everywhere.
#[cfg(not(windows))]
#[allow(dead_code)]
pub struct Node {
    pub depth: usize,
    pub reference: String,
    pub role: &'static str,
    pub name: String,
    pub value: Option<String>,
    pub automation_id: String,
    pub enabled: bool,
    pub focused: bool,
    pub offscreen: bool,
    pub at: Option<(f64, f64)>,
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn ms_since_real_input() -> Option<u64> {
    None
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
async fn list_windows() -> Result<Vec<WindowInfo>, String> {
    Err(unsupported())
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
async fn window(_id: String) -> Result<WindowInfo, String> {
    Err(unsupported())
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
async fn walk(_c: String, _id: String, _find: bool, _l: TreeLimits) -> Result<(WindowInfo, Vec<Node>, bool), String> {
    Err(unsupported())
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
async fn perform(_c: String, _info: WindowInfo, _act: Act, _allowed: StillAllowed) -> Result<String, String> {
    Err(unsupported())
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
async fn screenshot(_id: String, _to_file: bool) -> Result<serde_json::Value, String> {
    Err(unsupported())
}

fn downscale(img: image::RgbaImage) -> image::RgbaImage {
    let (w, h) = (img.width(), img.height());
    let longest = w.max(h);
    if longest <= MAX_SCREENSHOT_SIDE {
        return img;
    }
    let scale = MAX_SCREENSHOT_SIDE as f64 / longest as f64;
    let nw = ((w as f64 * scale).round() as u32).max(1);
    let nh = ((h as f64 * scale).round() as u32).max(1);
    // Through `DynamicImage`, whose resize is compiled inside the image crate:
    // development builds optimise that crate but not this one, and unoptimised
    // it takes seconds per picture.
    image::DynamicImage::ImageRgba8(img).resize_exact(nw, nh, image::imageops::FilterType::Triangle).into_rgba8()
}

fn png_bytes(img: &image::RgbaImage) -> Result<Vec<u8>, String> {
    let mut png = Vec::new();
    image::DynamicImage::ImageRgba8(img.clone())
        .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
        .map_err(|e| format!("Could not encode the screenshot: {e}"))?;
    Ok(png)
}

#[cfg_attr(not(windows), allow(dead_code))]
fn encode_screenshot(info: &WindowInfo, img: image::RgbaImage) -> Result<serde_json::Value, String> {
    let (w, h) = (img.width(), img.height());
    let img = downscale(img);
    let (iw, ih) = (img.width(), img.height());
    let data = jpeg_base64(img)?;
    let note = format!(
        "Screenshot of window {} \"{}\" ({}): {}x{} px{}. A pixel (px, py) is the normalized point (px/{}, py/{}).",
        info.id,
        info.title,
        info.process,
        iw,
        ih,
        if iw != w { format!(", downscaled from {w}x{h}") } else { String::new() },
        iw,
        ih
    );
    Ok(serde_json::json!({
        "content": [
            { "type": "text", "text": note },
            {
                "type": "image",
                "data": data,
                "mimeType": "image/jpeg"
            }
        ]
    }))
}

/// The orchestrator's screenshot: a file in the temp dir (never the project,
/// which would put binaries in the user's `git status`), and a note saying the
/// model cannot see it — same contract as `emulator_screenshot`.
#[cfg_attr(not(windows), allow(dead_code))]
fn screenshot_to_file(info: &WindowInfo, img: image::RgbaImage) -> Result<serde_json::Value, String> {
    let img = downscale(img);
    let png = png_bytes(&img)?;
    let dir = std::env::temp_dir().join("spacron-screenshots");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("window-{}-{stamp}.png", info.id));
    std::fs::write(&path, png).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    let mut result = text(format!(
        "Screenshot of \"{}\" saved to {} ({}x{}). If your model accepts images, it is attached to this result; \
         if not, it is for the user to open, and desktop_ui_tree or desktop_find tell you what is in the window.",
        info.title,
        path.display(),
        img.width(),
        img.height()
    ));
    // Not part of MCP: the chat's command reads it to attach the image for
    // models that can see (commands/secrets/agent_turn/vision.rs).
    result["images"] = serde_json::json!([path.display().to_string()]);
    Ok(result)
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/// How long the taskbar and desktop may hold up the window list.
const OVERVIEW_WAIT: Duration = Duration::from_millis(500);

/// The taskbar and the desktop as text. Whatever cannot be read in time is left out.
async fn desktop_overview() -> String {
    #[cfg(windows)]
    use win as platform;
    #[cfg(not(windows))]
    use unix as platform;
    #[cfg(windows)]
    let taskbar = blocking(win::taskbar);
    #[cfg(not(windows))]
    let taskbar = async { Ok::<_, String>(overview::Taskbar::default()) };
    let (taskbar, icons) = tokio::join!(
        tokio::time::timeout(OVERVIEW_WAIT, taskbar),
        tokio::time::timeout(OVERVIEW_WAIT, blocking(|| Ok(overview::desktop_icons()))),
    );
    let taskbar = taskbar.ok().and_then(Result::ok).unwrap_or_default();
    let icons = icons.ok().and_then(Result::ok).unwrap_or_default();
    overview::format(&taskbar, &icons, &platform::blocked_names())
}

fn format_window_list(windows: &[WindowInfo]) -> String {
    if windows.is_empty() {
        return "No windows are available to agents.".into();
    }
    let mut out = format!("{} windows (Spacron and protected apps are not listed):\n", windows.len());
    for w in windows {
        let mut flags = Vec::new();
        if w.focused {
            flags.push("focused");
        }
        if w.minimized {
            flags.push("minimised");
        }
        out.push_str(&format!(
            "- id {} · \"{}\" · {} · {}x{} at {},{}{}\n",
            w.id,
            w.title,
            w.process,
            w.bounds.width,
            w.bounds.height,
            w.bounds.x,
            w.bounds.y,
            if flags.is_empty() { String::new() } else { format!(" · {}", flags.join(", ")) }
        ));
    }
    out
}

fn describe_node(n: &Node) -> String {
    let mut line = format!("[{}] {} \"{}\"", n.reference, n.role, n.name.replace('"', "'"));
    if let Some(v) = &n.value {
        line.push_str(&format!(" value=\"{}\"", v.replace('"', "'")));
    }
    if !n.automation_id.is_empty() && n.automation_id.chars().count() <= 60 {
        line.push_str(&format!(" #{}", n.automation_id));
    }
    let mut flags = Vec::new();
    if !n.enabled {
        flags.push("disabled");
    }
    if n.focused {
        flags.push("focused");
    }
    if n.offscreen {
        flags.push("offscreen");
    }
    if !flags.is_empty() {
        line.push_str(&format!(" [{}]", flags.join(", ")));
    }
    if let (Some((x, y)), false) = (n.at, n.offscreen) {
        line.push_str(&format!(" @{x:.3},{y:.3}"));
    }
    line
}

/// Layout boxes and empty text that say nothing. Left out of the printed tree,
/// so the model has less to read before its next step.
fn says_nothing(n: &Node) -> bool {
    matches!(n.role, "Pane" | "Group" | "Custom" | "Text")
        && n.name.trim().is_empty()
        && n.value.is_none()
        && n.automation_id.is_empty()
        && !n.focused
}

/// The tree without what a next step does not need: every control has a ref, so
/// not its position, nor where a link leads. Cut at a line if still too long.
fn format_after_act(info: &WindowInfo, mut nodes: Vec<Node>, truncated: bool) -> String {
    for n in &mut nodes {
        n.at = None;
        if n.role == "Hyperlink" && !n.name.trim().is_empty() {
            n.value = None;
        }
    }
    let full = format_tree(info, &nodes, truncated);
    if full.len() <= AFTER_ACT_MAX_BYTES {
        return full;
    }
    let mut out = String::new();
    for line in full.lines() {
        if out.len() + line.len() + 1 > AFTER_ACT_MAX_BYTES {
            break;
        }
        out.push_str(line);
        out.push('\n');
    }
    out.push_str("… there is more. Use desktop_find for anything not listed.\n");
    out
}

fn format_tree(info: &WindowInfo, nodes: &[Node], truncated: bool) -> String {
    let mut out = format!(
        "UI tree of window {} \"{}\" ({}), {} elements:\n",
        info.id,
        info.title,
        info.process,
        nodes.len()
    );
    // Depths of the printed ancestors: what is inside a left-out box moves up.
    let mut above: Vec<usize> = Vec::new();
    for n in nodes.iter().filter(|n| !says_nothing(n)) {
        while above.last().is_some_and(|depth| *depth >= n.depth) {
            above.pop();
        }
        out.push_str(&"  ".repeat(above.len()));
        above.push(n.depth);
        out.push_str(&describe_node(n));
        out.push('\n');
    }
    if truncated {
        out.push_str("… cut off at a depth, size or time limit. Use desktop_find to search the rest.\n");
    }
    out
}

fn format_find(info: &WindowInfo, nodes: &[Node], truncated: bool, query: Option<&str>, role: Option<&str>) -> String {
    let mut path: Vec<String> = Vec::new();
    let mut hits = Vec::new();
    let mut total = 0usize;
    for n in nodes {
        path.truncate(n.depth);
        let role_ok = role.map(|r| n.role.eq_ignore_ascii_case(r)).unwrap_or(true);
        let query_ok = query
            .map(|q| {
                n.name.to_lowercase().contains(q)
                    || n.value.as_deref().map(|v| v.to_lowercase().contains(q)).unwrap_or(false)
                    || n.automation_id.to_lowercase().contains(q)
            })
            .unwrap_or(true);
        if role_ok && query_ok && n.depth > 0 {
            total += 1;
            if hits.len() < MAX_FIND_RESULTS {
                let trail = if path.len() > 1 { format!("{} > ", path[1..].join(" > ")) } else { String::new() };
                hits.push(format!("- {trail}{}", describe_node(n)));
            }
        }
        let label = if n.name.is_empty() { n.role.to_string() } else { format!("{} \"{}\"", n.role, n.name) };
        path.push(label);
    }
    let mut out = format!(
        "{} match{} in window {} \"{}\" ({} elements searched):\n",
        total,
        if total == 1 { "" } else { "es" },
        info.id,
        info.title,
        nodes.len()
    );
    for h in &hits {
        out.push_str(h);
        out.push('\n');
    }
    if total > hits.len() {
        out.push_str(&format!("… and {} more. Narrow the query or add a role.\n", total - hits.len()));
    }
    if truncated {
        out.push_str("The search stopped at a size or time limit, so there may be more.\n");
    }
    out
}

/// User-triggered desktop window snapshot (screenshot + optional UI Automation text).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSnapshot {
    pub path: String,
    pub name: String,
    pub data_url: String,
    pub title: String,
    pub app_name: String,
    pub width: u32,
    pub height: u32,
    pub ui_text: Option<String>,
    pub ui_text_truncated: bool,
}

const SNAPSHOT_TREE_LIMITS: TreeLimits = TreeLimits {
    max_depth: 10,
    max_nodes: 250,
    time_budget_ms: 1_000,
};
const SNAPSHOT_UI_TIMEOUT_MS: u64 = 1_200;
const SNAPSHOT_UI_MAX_CHARS: usize = 6_000;

/// Permanent folder where user-triggered SnapShot captures are saved so they
/// remain readable across app restarts.
pub fn snapshots_dir() -> std::path::PathBuf {
    dirs::data_local_dir()
        .or_else(dirs::config_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("spacron")
        .join("snapshots")
}

fn snapshot_slug(input: &str) -> String {
    let mut out = String::with_capacity(32);
    let mut prev_dash = true;
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 32 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "window".to_string()
    } else {
        trimmed
    }
}

fn format_snapshot_text(nodes: &[Node], truncated: bool) -> (Option<String>, bool) {
    let mut lines: Vec<String> = Vec::new();
    let mut chars = 0usize;
    let mut cut = truncated;
    for n in nodes {
        if n.offscreen {
            continue;
        }
        let name = n.name.trim();
        let val = n.value.as_deref().map(str::trim).filter(|s| !s.is_empty());
        if name.is_empty() && val.is_none() {
            continue;
        }
        let indent = "  ".repeat(n.depth.min(6));
        let mut line = format!("{indent}{}", n.role);
        if !name.is_empty() {
            line.push_str(&format!(" \"{}\"", name.replace('\n', " ")));
        }
        if let Some(v) = val {
            if v != name {
                line.push_str(&format!(" = \"{}\"", v.replace('\n', " ")));
            }
        }
        if n.focused {
            line.push_str(" [focused]");
        }
        if chars + line.len() + 1 > SNAPSHOT_UI_MAX_CHARS {
            cut = true;
            break;
        }
        chars += line.len() + 1;
        lines.push(line);
    }
    if lines.is_empty() {
        (None, cut)
    } else {
        (Some(lines.join("\n")), cut)
    }
}

/// Smaller than this, an unfocused window is a floating widget, not an app.
const SNAPSHOT_MIN_WIDTH: i32 = 160;
const SNAPSHOT_MIN_HEIGHT: i32 = 120;

/// The window the user is looking at: the focused one, or else the frontmost
/// open window that is big enough to be an app.
fn pick_snapshot_target(windows: &[WindowInfo]) -> Option<&WindowInfo> {
    windows.iter().find(|w| w.focused && !w.minimized).or_else(|| {
        windows.iter().find(|w| {
            !w.minimized && w.bounds.width >= SNAPSHOT_MIN_WIDTH && w.bounds.height >= SNAPSHOT_MIN_HEIGHT
        })
    })
}

#[cfg(windows)]
async fn list_snapshot_windows() -> Result<Vec<WindowInfo>, String> {
    blocking(win::list_snapshot_windows).await
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
async fn list_snapshot_windows() -> Result<Vec<WindowInfo>, String> {
    blocking(unix::list_snapshot_windows).await
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
async fn list_snapshot_windows() -> Result<Vec<WindowInfo>, String> {
    Err(unsupported())
}

#[cfg(windows)]
async fn capture_window_image(id: String) -> Result<(WindowInfo, image::RgbaImage), String> {
    blocking(move || win::capture_snapshot(&id)).await
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
async fn capture_window_image(id: String) -> Result<(WindowInfo, image::RgbaImage), String> {
    blocking(move || unix::capture_snapshot(&id)).await
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
async fn capture_window_image(_id: String) -> Result<(WindowInfo, image::RgbaImage), String> {
    Err(unsupported())
}

/// Store a picture the user's own SnapShot produced in the app (an area, the
/// whole screen, or one they drew on) next to the window captures.
pub fn save_snapshot(png: &[u8], title: &str) -> Result<DesktopSnapshot, String> {
    let img = image::load_from_memory_with_format(png, image::ImageFormat::Png)
        .map_err(|e| format!("Could not read the snapshot: {e}"))?
        .to_rgba8();
    let img = downscale(img);
    write_snapshot(&snapshots_dir(), &img, title).map(|(path, name, data_url)| DesktopSnapshot {
        path,
        name,
        data_url,
        title: title.to_string(),
        app_name: String::new(),
        width: img.width(),
        height: img.height(),
        ui_text: None,
        ui_text_truncated: false,
    })
}

/// Write the picture and return its path, file name and data URL.
fn write_snapshot(dir: &std::path::Path, img: &image::RgbaImage, label: &str) -> Result<(String, String, String), String> {
    use base64::Engine as _;
    let png = png_bytes(img)?;
    std::fs::create_dir_all(dir)
        .map_err(|e| format!("Could not create snapshots folder {}: {e}", dir.display()))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let name = format!("snapshot-{}-{stamp}.png", snapshot_slug(label));
    let path = dir.join(&name);
    std::fs::write(&path, &png)
        .map_err(|e| format!("Could not save snapshot to {}: {e}", path.display()))?;
    let data_url = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(&png));
    Ok((path.display().to_string(), name, data_url))
}

/// Capture the window the user is looking at, Spacron's own included, for their
/// SnapShots shortcut. Does not prompt for agent computer-use grants because the
/// user explicitly invoked it. Spacron's own window yields an image without UI
/// text: `walk` keeps refusing it, as it must for agents.
pub async fn snapshot_foreground(include_app_text: bool) -> Result<DesktopSnapshot, String> {
    let windows = list_snapshot_windows().await?;
    let target = pick_snapshot_target(&windows)
        .ok_or_else(|| "No open window to capture.".to_string())?
        .clone();

    let (info, raw_img) = capture_window_image(target.id.clone()).await?;
    let img = downscale(raw_img);
    let width = img.width();
    let height = img.height();
    let app_stem = info
        .process
        .strip_suffix(".exe")
        .or_else(|| info.process.strip_suffix(".EXE"))
        .unwrap_or(&info.process);
    let label = if !app_stem.is_empty() { app_stem } else { &info.title };
    let (path, name, data_url) = write_snapshot(&snapshots_dir(), &img, label)?;

    let (ui_text, ui_text_truncated) = if include_app_text {
        match tokio::time::timeout(
            std::time::Duration::from_millis(SNAPSHOT_UI_TIMEOUT_MS),
            walk(
                "__snapshot__".to_string(),
                info.id.clone(),
                false,
                SNAPSHOT_TREE_LIMITS,
            ),
        )
        .await
        {
            Ok(Ok((_w, nodes, truncated))) => format_snapshot_text(&nodes, truncated),
            _ => (None, false),
        }
    } else {
        (None, false)
    };

    Ok(DesktopSnapshot {
        path,
        name,
        data_url,
        title: info.title,
        app_name: app_stem.to_string(),
        width,
        height,
        ui_text,
        ui_text_truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn caller() -> DesktopCaller {
        DesktopCaller { key: CallerKey::Session(7), agent_name: Some("Iris".into()) }
    }

    fn ident(id: &str, pid: u32, path: &str) -> WindowIdent {
        WindowIdent { id: id.into(), pid, process_path: path.into() }
    }

    fn state_with(answer: Option<bool>) -> Arc<DesktopState> {
        let slot: Arc<Mutex<Option<Arc<DesktopState>>>> = Arc::new(Mutex::new(None));
        let slot2 = slot.clone();
        let hooks = DesktopHooks {
            grant: Arc::new(move |req: &GrantRequest| {
                if let (Some(allow), Some(s)) = (answer, slot2.lock().unwrap().clone()) {
                    s.respond(&req.request_id, allow);
                }
            }),
            ..DesktopHooks::noop()
        };
        let state = DesktopState::new(hooks);
        *slot.lock().unwrap() = Some(state.clone());
        // Not `set_enabled`: that would start the real guard (hooks and a
        // global shortcut) inside a unit test.
        state.enabled.store(true, Ordering::SeqCst);
        state
    }

    #[test]
    fn a_live_frame_is_a_shrunk_jpeg() {
        use base64::Engine as _;
        let data = jpeg_base64(image::RgbaImage::new(3000, 1500)).unwrap();
        let bytes = base64::engine::general_purpose::STANDARD.decode(data).unwrap();
        assert_eq!(image::guess_format(&bytes).unwrap(), image::ImageFormat::Jpeg);
        let img = image::load_from_memory(&bytes).unwrap();
        assert_eq!((img.width(), img.height()), (1568, 784));
    }

    #[tokio::test]
    async fn an_act_is_dropped_when_control_was_withdrawn() {
        let state = state_with(Some(true));
        let info = WindowInfo {
            id: "1".into(),
            title: "Notes".into(),
            process: "a.exe".into(),
            process_path: "C:\\a.exe".into(),
            pid: 10,
            bounds: Bounds { x: 0, y: 0, width: 10, height: 10 },
            focused: false,
            minimized: false,
        };
        let who = DesktopCaller { key: CallerKey::Chat("voice:1".into()), agent_name: None };
        state.ensure(&who, Subject::Control(WindowIdent::of(&info)), Some(&info), "r").await.unwrap();
        state.end_chat_turn("voice:1");
        assert!(run_act(&state, &who, "desktop_focus_window", &info, Act::Focus, "r").await.is_err());
        assert!(state.lease.lock().unwrap().is_none(), "it never took the mouse and keyboard");
    }

    #[test]
    fn a_saved_snapshot_is_shrunk_and_written() {
        let dir = tempfile::tempdir().unwrap();
        let img = downscale(image::RgbaImage::new(3000, 1500));
        assert_eq!((img.width(), img.height()), (1568, 784));
        let (path, name, url) = write_snapshot(dir.path(), &img, "Part of the screen").unwrap();
        assert!(name.starts_with("snapshot-part-of-the-screen-"));
        assert!(std::path::Path::new(&path).is_file());
        assert!(url.starts_with("data:image/png;base64,"));
        assert!(save_snapshot(b"not a picture", "x").is_err());
    }

    #[test]
    fn snapshot_helpers_slugify_and_format_ui_text() {
        assert_eq!(snapshot_slug("Google Chrome"), "google-chrome");
        assert_eq!(snapshot_slug("   ---   "), "window");
        let dir = snapshots_dir();
        assert!(dir.ends_with(std::path::Path::new("spacron").join("snapshots")));

        let nodes = vec![
            Node {
                depth: 0,
                reference: "e0".into(),
                role: "Window",
                name: "Docs".into(),
                value: None,
                automation_id: String::new(),
                enabled: true,
                focused: false,
                offscreen: false,
                at: None,
            },
            Node {
                depth: 1,
                reference: "e1".into(),
                role: "Edit",
                name: "Search".into(),
                value: Some("SnapShots".into()),
                automation_id: String::new(),
                enabled: true,
                focused: true,
                offscreen: false,
                at: None,
            },
            Node {
                depth: 1,
                reference: "e2".into(),
                role: "Text",
                name: "Hidden".into(),
                value: None,
                automation_id: String::new(),
                enabled: true,
                focused: false,
                offscreen: true,
                at: None,
            },
        ];
        let (text, cut) = format_snapshot_text(&nodes, false);
        let text = text.expect("formatted text");
        assert!(text.contains("Window \"Docs\""));
        assert!(text.contains("Edit \"Search\" = \"SnapShots\" [focused]"));
        assert!(!text.contains("Hidden"));
        assert!(!cut);

        let wins = vec![
            WindowInfo {
                id: "1".into(),
                title: "Bg".into(),
                process: "bg.exe".into(),
                process_path: String::new(),
                pid: 1,
                bounds: Bounds { x: 0, y: 0, width: 100, height: 100 },
                focused: false,
                minimized: false,
            },
            WindowInfo {
                id: "2".into(),
                title: "Active".into(),
                process: "app.exe".into(),
                process_path: String::new(),
                pid: 2,
                bounds: Bounds { x: 0, y: 0, width: 100, height: 100 },
                focused: true,
                minimized: false,
            },
        ];
        assert_eq!(pick_snapshot_target(&wins).map(|w| w.id.as_str()), Some("2"));
    }

    #[test]
    fn a_snapshot_never_falls_back_to_a_small_floating_widget() {
        let win = |id: &str, width, height, minimized| WindowInfo {
            id: id.into(),
            title: id.into(),
            process: "app.exe".into(),
            process_path: String::new(),
            pid: 1,
            bounds: Bounds { x: 0, y: 0, width, height },
            focused: false,
            minimized,
        };
        // The voice-typing pill floats above everything, so it is listed first.
        let wins = vec![win("pill", 32, 39, false), win("hidden", 1920, 1040, true), win("app", 1920, 1040, false)];
        assert_eq!(pick_snapshot_target(&wins).map(|w| w.id.as_str()), Some("app"));
        assert!(pick_snapshot_target(&wins[..2]).is_none());
    }

    /// Real desktop: prints what a SnapShot would capture and saves it.
    /// Run with `cargo test --lib live_snapshot -- --ignored --nocapture`.
    #[cfg(windows)]
    #[test]
    #[ignore = "needs a desktop session"]
    fn live_snapshot_target() {
        let wins = win::list_snapshot_windows().unwrap();
        for w in &wins {
            println!("{} {}x{} focused={} minimized={}", w.process, w.bounds.width, w.bounds.height, w.focused, w.minimized);
        }
        let agent = win::list_windows().unwrap();
        assert!(!agent.iter().any(|w| w.process.eq_ignore_ascii_case("spacron.exe")));
        for w in wins.iter().filter(|w| w.process.eq_ignore_ascii_case("spacron.exe") && !w.minimized) {
            assert!(win::capture(&w.id).is_err(), "agents must not capture Spacron");
            let (_, img) = win::capture_snapshot(&w.id).unwrap();
            println!("spacron image {}x{}", img.width(), img.height());
            assert!(img.pixels().any(|p| p != img.get_pixel(0, 0)), "blank capture");
        }
        println!("target: {:?}", pick_snapshot_target(&wins).map(|w| &w.process));
    }

    #[tokio::test]
    async fn a_granted_subject_is_not_asked_again() {
        let state = state_with(Some(true));
        state.ensure(&caller(), Subject::WindowList, None, "r").await.unwrap();
        assert_eq!(state.lookup(&caller().key, &Subject::WindowList), Some(true));
        state.ensure(&caller(), Subject::WindowList, None, "r").await.unwrap();
    }

    #[tokio::test]
    async fn a_declined_subject_stays_declined_without_a_new_dialog() {
        let state = state_with(Some(false));
        assert!(state.ensure(&caller(), Subject::WindowList, None, "r").await.is_err());
        assert_eq!(state.lookup(&caller().key, &Subject::WindowList), Some(false));
    }

    #[tokio::test]
    async fn grants_are_per_caller_and_per_window_identity() {
        let state = state_with(Some(true));
        let a = Subject::See(ident("1", 10, "C:\\a.exe"));
        state.ensure(&caller(), a.clone(), None, "r").await.unwrap();
        assert_eq!(state.lookup(&CallerKey::Session(8), &a), None, "another session must ask for itself");
        assert_eq!(state.lookup(&CallerKey::Chat("7".into()), &a), None, "a chat is not a session");
        let recycled = Subject::See(ident("1", 11, "C:\\b.exe"));
        assert_eq!(state.lookup(&caller().key, &recycled), None, "a reused handle in another process is a new window");
    }

    #[tokio::test]
    async fn control_implies_see_but_not_the_reverse() {
        let state = state_with(Some(true));
        let w = ident("1", 10, "C:\\a.exe");
        state.ensure(&caller(), Subject::See(w.clone()), None, "r").await.unwrap();
        assert_eq!(state.lookup(&caller().key, &Subject::Control(w.clone())), None, "seeing must not grant control");
        let other = CallerKey::Session(9);
        state.record(&DesktopCaller { key: other.clone(), agent_name: None }, Subject::Control(w.clone()), "x".into(), true);
        assert_eq!(state.lookup(&other, &Subject::See(w)), Some(true));
    }

    #[tokio::test]
    async fn turning_off_withdraws_grants_and_declines_open_dialogs() {
        let state = state_with(None);
        state.record(&caller(), Subject::WindowList, "list".into(), true);
        let s2 = state.clone();
        let waiting = tokio::spawn(async move { s2.ensure(&caller(), Subject::See(ident("5", 1, "x")), None, "r").await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        state.enabled.store(false, Ordering::SeqCst);
        state.withdraw_everything();
        assert!(waiting.await.unwrap().is_err());
        assert_eq!(state.lookup(&caller().key, &Subject::WindowList), None);
    }

    #[tokio::test]
    async fn the_stop_shortcut_withdraws_everything_and_releases_the_lease() {
        let notices: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let hidden = Arc::new(AtomicBool::new(false));
        let (n2, h2) = (notices.clone(), hidden.clone());
        let state = DesktopState::new(DesktopHooks {
            notice: Arc::new(move |m| n2.lock().unwrap().push(m.to_string())),
            indicator: Arc::new(move |i| {
                if i.is_none() {
                    h2.store(true, Ordering::SeqCst)
                }
            }),
            ..DesktopHooks::noop()
        });
        state.enabled.store(true, Ordering::SeqCst);
        state.record(&caller(), Subject::Control(ident("1", 1, "x")), "w".into(), true);
        state.acquire_lease(&caller()).unwrap();

        state.stop_by_shortcut();

        assert!(state.active_grants().is_empty());
        assert!(state.lease.lock().unwrap().is_none());
        assert!(hidden.load(Ordering::SeqCst), "the indicator must be hidden");
        assert_eq!(notices.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn only_one_caller_holds_the_input_lease() {
        let state = state_with(None);
        state.acquire_lease(&caller()).unwrap();
        state.acquire_lease(&caller()).unwrap();
        let other = DesktopCaller { key: CallerKey::Session(8), agent_name: Some("Neo".into()) };
        let err = state.acquire_lease(&other).unwrap_err();
        assert!(err.contains("Iris"), "{err}");
        state.forget_session(7);
        state.acquire_lease(&other).unwrap();
    }

    #[test]
    fn acts_are_rate_limited_per_caller() {
        let state = DesktopState::new(DesktopHooks::noop());
        for _ in 0..MAX_ACTS_PER_SECOND {
            state.check_rate(&caller().key).unwrap();
        }
        assert!(state.check_rate(&caller().key).is_err());
        state.check_rate(&CallerKey::Session(8)).unwrap();
    }

    #[tokio::test]
    async fn ending_a_session_or_chat_turn_forgets_its_grants() {
        let state = state_with(Some(true));
        state.ensure(&caller(), Subject::WindowList, None, "r").await.unwrap();
        state.forget_session(7);
        assert_eq!(state.lookup(&caller().key, &Subject::WindowList), None);

        let chat = DesktopCaller { key: CallerKey::Chat("conv-1".into()), agent_name: None };
        state.ensure(&chat, Subject::WindowList, None, "r").await.unwrap();
        state.end_chat_turn("conv-1");
        assert_eq!(state.lookup(&chat.key, &Subject::WindowList), None);
    }

    #[tokio::test]
    async fn revoke_by_summary_id() {
        let state = state_with(Some(true));
        state.ensure(&caller(), Subject::WindowList, None, "r").await.unwrap();
        let grants = state.active_grants();
        assert_eq!(grants.len(), 1);
        assert_eq!(grants[0].agent, "Iris");
        state.revoke(&grants[0].caller);
        assert!(state.active_grants().is_empty());
    }

    #[test]
    fn act_arguments_are_parsed_and_validated() {
        let args = |v: serde_json::Value| v.as_object().cloned();
        let a = args(serde_json::json!({ "ref": "e3" }));
        assert_eq!(
            parse_act("desktop_click", a.as_ref()).unwrap(),
            Act::Click { at: Point::Ref("e3".into()), button: MouseButton::Left, double: false }
        );
        let a = args(serde_json::json!({ "x": "0.5", "y": 0.25, "button": "Right", "double": true }));
        assert_eq!(
            parse_act("desktop_click", a.as_ref()).unwrap(),
            Act::Click { at: Point::At(0.5, 0.25), button: MouseButton::Right, double: true }
        );
        let a = args(serde_json::json!({ "x": 1.5, "y": 0.2 }));
        assert!(parse_act("desktop_click", a.as_ref()).is_err(), "out of range");
        let a = args(serde_json::json!({ "x": 0.5 }));
        assert!(parse_act("desktop_click", a.as_ref()).is_err(), "half a point");
        let a = args(serde_json::json!({ "dy": 3 }));
        assert_eq!(parse_act("desktop_scroll", a.as_ref()).unwrap(), Act::Scroll { at: Point::Centre, dx: 0, dy: 3 });
        let a = args(serde_json::json!({ "text": "" }));
        assert!(parse_act("desktop_type", a.as_ref()).is_err());
        let a = args(serde_json::json!({ "text": "x".repeat(MAX_TYPE_CHARS + 1) }));
        assert!(parse_act("desktop_type", a.as_ref()).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn keys_that_leave_the_window_are_refused() {
        for bad in ["win+r", "alt+tab", "ctrl+esc", "alt+f4", "ctrl+alt+delete", "ctrl+alt+esc", "meta", "ctrl+v", "shift+insert", "ctrl+shift+v"] {
            assert!(win::parse_keys(bad).is_err(), "{bad} should be refused");
        }
        for ok in ["enter", "ctrl+s", "shift+tab", "f5", "a", "ctrl+shift+z", "pagedown"] {
            assert!(win::parse_keys(ok).is_ok(), "{ok} should be allowed");
        }
    }

    #[test]
    fn logged_typing_records_length_not_content() {
        let d = describe_act(&Act::Type { at: Some("e2".into()), text: "hunter2".into(), replace: false });
        assert!(!d.contains("hunter2"), "{d}");
        assert!(d.contains("7 characters"), "{d}");
    }

    #[test]
    fn find_reports_the_path_to_each_match() {
        let node = |depth, role, name: &str, r: &str| Node {
            depth,
            reference: r.into(),
            role,
            name: name.into(),
            value: None,
            automation_id: String::new(),
            enabled: true,
            focused: false,
            offscreen: false,
            at: Some((0.5, 0.5)),
        };
        let info = WindowInfo {
            id: "1".into(),
            title: "T".into(),
            process: "p.exe".into(),
            process_path: String::new(),
            pid: 1,
            bounds: Bounds { x: 0, y: 0, width: 10, height: 10 },
            focused: false,
            minimized: false,
        };
        let nodes = vec![
            node(0, "Window", "T", "f0"),
            node(1, "Pane", "Toolbar", "f1"),
            node(2, "Button", "Save", "f2"),
            node(1, "Button", "Save as", "f3"),
        ];
        let out = format_find(&info, &nodes, false, Some("save"), Some("button"));
        assert!(out.starts_with("2 matches"), "{out}");
        assert!(out.contains("- Pane \"Toolbar\" > [f2] Button \"Save\""), "{out}");
        assert!(out.contains("- [f3] Button \"Save as\""), "{out}");
    }

    /// Drives every act through the full tool path — grant lookup, lease,
    /// worker, pre-input checks, input — against a throwaway WinForms window
    /// this test launches itself. Opt-in: it moves the real mouse (and puts it
    /// back). `cargo test --lib desktop::tests::real_acts -- --ignored --nocapture`
    #[cfg(windows)]
    #[tokio::test]
    #[ignore]
    async fn real_acts_drive_a_test_window() {
        let script = std::env::temp_dir().join("spacron-desktop-test-form.ps1");
        std::fs::write(&script, TEST_FORM).unwrap();
        let mut child = std::process::Command::new("powershell")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(&script)
            .spawn()
            .unwrap();

        let state = DesktopState::new(DesktopHooks::noop());
        state.enable_for_test();
        let text_of = |v: &serde_json::Value| v["content"][0]["text"].as_str().unwrap_or_default().to_string();
        let run = |name: &'static str, args: serde_json::Value| {
            let state = state.clone();
            async move { call_tool(&state, caller(), name, args.as_object()).await }
        };

        let mut target = None;
        for _ in 0..100 {
            if let Ok(ws) = list_windows().await {
                target = ws.into_iter().find(|w| w.title == "SpacronActTest");
            }
            if target.is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        let target = target.expect("test window never appeared");
        tokio::time::sleep(Duration::from_millis(400)).await;
        // Pre-grant instead of answering dialogs: this test is about acting.
        state.record(&caller(), Subject::Control(WindowIdent::of(&target)), "test".into(), true);
        let window = target.id.clone();

        // First `[fN]` ref in a desktop_find answer.
        let first_ref = |out: &str| {
            out.lines()
                .find_map(|l| l.split_once("[f").map(|(_, rest)| format!("f{}", rest.split(']').next().unwrap_or(""))))
        };
        let find = |q: &'static str| {
            let window = window.clone();
            let run = run.clone();
            async move {
                let out = run("desktop_find", serde_json::json!({ "window": window, "query": q })).await.unwrap();
                out["content"][0]["text"].as_str().unwrap_or_default().to_string()
            }
        };

        // Click by ref: InvokePattern, no pointer.
        let out = find("Press me").await;
        let r = run("desktop_click", serde_json::json!({ "window": window, "ref": first_ref(&out).unwrap() })).await.unwrap();
        println!("click by ref: {}", text_of(&r));
        assert!(find("clicked").await.contains("clicked 1"));

        // Toggle a checkbox by ref.
        let out = find("Check me").await;
        let r = run("desktop_click", serde_json::json!({ "window": window, "ref": first_ref(&out).unwrap() })).await.unwrap();
        println!("checkbox: {}", text_of(&r));

        // Type into the text box by ref (focus + synthesized keys), then a key.
        let out = find("Input").await;
        let input = first_ref(&out).expect("input ref");
        run("desktop_type", serde_json::json!({ "window": window, "ref": input, "text": "héllo ✓" })).await.unwrap();
        run("desktop_key", serde_json::json!({ "window": window, "keys": "end" })).await.unwrap();
        let out = find("héllo").await;
        assert!(out.contains("héllo ✓"), "typed text not found: {out}");

        // Replace the content through ValuePattern (refs from the last find).
        let out = find("Input").await;
        let input = first_ref(&out).expect("input ref");
        run("desktop_type", serde_json::json!({ "window": window, "ref": input, "text": "replaced", "replace": true }))
            .await
            .unwrap();
        let out = find("replaced").await;
        assert!(out.contains("value=\"replaced\""), "{out}");

        // A real pointer click at normalized coordinates on the button.
        let out = find("Press me").await;
        let at = out.split('@').nth(1).expect("button centre").lines().next().unwrap().trim().to_string();
        let (x, y) = at.split_once(',').unwrap();
        let r = run(
            "desktop_click",
            serde_json::json!({ "window": window, "x": x.parse::<f64>().unwrap(), "y": y.parse::<f64>().unwrap() }),
        )
        .await
        .unwrap();
        println!("click at point: {}", text_of(&r));
        let out = find("clicked").await;
        assert!(out.contains("clicked 2"), "{out}");

        // Refusals.
        let out = find("Secret").await;
        let err = run("desktop_type", serde_json::json!({ "window": window, "ref": first_ref(&out).unwrap(), "text": "x" }))
            .await
            .unwrap_err();
        assert!(err.contains("password"), "{err}");
        let err = run("desktop_key", serde_json::json!({ "window": window, "keys": "alt+f4" })).await.unwrap_err();
        assert!(err.contains("not allowed"), "{err}");
        let err = run("desktop_click", serde_json::json!({ "window": window, "ref": "e9999" })).await.unwrap_err();
        assert!(err.contains("latest read"), "{err}");

        // Another caller cannot take the lease while this one holds it.
        let other = DesktopCaller { key: CallerKey::Session(8), agent_name: Some("Neo".into()) };
        state.record(&other, Subject::Control(WindowIdent::of(&target)), "test".into(), true);
        let err = call_tool(&state, other, "desktop_focus_window", serde_json::json!({ "window": window }).as_object())
            .await
            .unwrap_err();
        assert!(err.contains("Iris"), "{err}");

        println!("activity entries: {}", state.recent_activity().len());
        let _ = child.kill();
        let _ = child.wait();
    }

    #[cfg(windows)]
    const TEST_FORM: &str = r#"Add-Type -AssemblyName System.Windows.Forms
$f = New-Object System.Windows.Forms.Form
$f.Text = 'SpacronActTest'; $f.Width = 420; $f.Height = 300; $f.StartPosition = 'Manual'; $f.Left = 240; $f.Top = 240; $f.TopMost = $true
$tb = New-Object System.Windows.Forms.TextBox; $tb.AccessibleName = 'Input'; $tb.Left = 20; $tb.Top = 20; $tb.Width = 360
$b = New-Object System.Windows.Forms.Button; $b.Text = 'Press me'; $b.Left = 20; $b.Top = 70; $b.Width = 150; $b.Height = 40
$c = New-Object System.Windows.Forms.CheckBox; $c.Text = 'Check me'; $c.Left = 200; $c.Top = 75; $c.Width = 150
$l = New-Object System.Windows.Forms.Label; $l.Text = 'clicked 0'; $l.Left = 20; $l.Top = 130; $l.Width = 360
$pw = New-Object System.Windows.Forms.TextBox; $pw.AccessibleName = 'Secret'; $pw.UseSystemPasswordChar = $true; $pw.Left = 20; $pw.Top = 170; $pw.Width = 200
$script:n = 0
$b.Add_Click({ $script:n++; $l.Text = "clicked $script:n" })
$f.Controls.AddRange(@($tb, $b, $c, $l, $pw))
[System.Windows.Forms.Application]::Run($f)
"#;

    #[test]
    fn tool_list_matches_the_see_and_act_sets() {
        let names: Vec<String> = mcp_tools().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        let expected: Vec<&str> = SEE_TOOLS.iter().chain(ACT_TOOLS).copied().collect();
        assert_eq!(names, expected);
        assert!(mcp_tools().iter().all(|t| t["inputSchema"]["properties"]["agent_token"].is_object()));
        assert!(tool_definitions(false).iter().all(|t| t["inputSchema"]["properties"]["agent_token"].is_null()));
    }

    /// Drives the real Windows backend against whatever is open on this
    /// machine. Opt-in (`cargo test --lib desktop -- --ignored`): it needs a
    /// desktop session, and prints counts only — never titles or contents.
    /// Looks only, and prints counts, never names.
    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "reads the real taskbar"]
    async fn live_desktop_overview() {
        for _ in 0..3 {
            let started = Instant::now();
            let text = desktop_overview().await;
            let took = started.elapsed();
            let bar = win::taskbar().expect("taskbar");
            println!("{took:?} chars: {} apps: {} tray: {} lines: {}", text.len(), bar.apps.len(), bar.tray.len(), text.lines().count());
            assert!(!bar.apps.is_empty() && text.contains("Apps on the taskbar"));
        }
    }

    /// Looks only. SPACRON_TEST_TITLE names a browser window whose lower half is
    /// one button; prints what the payment stop makes of a click there.
    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "reads a real browser window"]
    async fn live_payment_reading() {
        let title = std::env::var("SPACRON_TEST_TITLE").expect("SPACRON_TEST_TITLE");
        let info = list_windows().await.expect("list").into_iter().find(|w| w.title.contains(&title)).expect("window");
        let act = Act::Click { at: Point::At(0.5, 0.75), button: MouseButton::Left, double: false };
        for _ in 0..3 {
            let started = Instant::now();
            let target = inspect_target("test".into(), info.clone(), act.clone()).await;
            println!("{:?} {target:?} sensitive: {}", started.elapsed(), is_sensitive_action(&info, &act, target.as_ref()));
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore]
    async fn real_backend_lists_walks_and_captures() {
        let windows = list_windows().await.expect("list");
        assert!(!windows.is_empty(), "no windows visible to agents");
        assert!(
            windows.iter().all(|w| w.pid != std::process::id() && (!w.process.eq_ignore_ascii_case("spacron.exe") || w.title == "Spacron")),
            "only Spacron's main window may be listed"
        );
        // SPACRON_TEST_LARGEST=1 picks the biggest restored window, to exercise
        // the tree limits on something heavier than a dialog.
        let mut restored: Vec<&WindowInfo> = windows.iter().filter(|w| !w.minimized).collect();
        if std::env::var_os("SPACRON_TEST_LARGEST").is_some() {
            restored.sort_by_key(|w| std::cmp::Reverse(w.bounds.width * w.bounds.height));
        }
        // SPACRON_TEST_PROCESS=explorer.exe targets one app instead.
        if let Ok(p) = std::env::var("SPACRON_TEST_PROCESS") {
            restored.retain(|w| w.process.eq_ignore_ascii_case(&p));
        }
        let target = (*restored.first().expect("a restored window")).clone();
        let started = std::time::Instant::now();
        let (_, nodes, truncated) = walk("test".into(), target.id.clone(), false, TREE_LIMITS).await.expect("walk");
        println!(
            "{} windows; walked {} elements of a {} window in {:?} (truncated: {truncated})",
            windows.len(),
            nodes.len(),
            target.process,
            started.elapsed()
        );
        assert!(!nodes.is_empty());
        assert!(nodes.iter().all(|n| n.value.as_deref() != Some("")));
        let shot = screenshot(target.id.clone(), false).await.expect("capture");
        assert_eq!(shot["content"][1]["mimeType"], "image/jpeg");
    }

    #[cfg(windows)]
    #[test]
    fn a_printed_tree_leaves_out_empty_boxes_but_keeps_refs_and_nesting() {
        let node = |depth, i: usize, role, name: &str| Node {
            depth,
            reference: format!("e{i}"),
            role,
            name: name.into(),
            value: None,
            automation_id: String::new(),
            enabled: true,
            focused: false,
            offscreen: false,
            at: None,
        };
        let nodes = [
            node(0, 0, "Window", "App"),
            node(1, 1, "Pane", ""),
            node(2, 2, "Group", " "),
            node(3, 3, "Button", "Save"),
            node(3, 4, "Button", ""),
            Node { focused: true, ..node(1, 5, "Group", "") },
            node(2, 6, "Text", "Inside"),
        ];
        let info = WindowInfo {
            id: "1".into(),
            title: "App".into(),
            process: "app.exe".into(),
            process_path: String::new(),
            pid: 1,
            bounds: Bounds { x: 0, y: 0, width: 10, height: 10 },
            focused: true,
            minimized: false,
        };
        // After an act: no positions or link targets, and never too long.
        let link = || Node { value: Some("https://a.test".into()), at: Some((0.5, 0.5)), ..node(0, 9, "Hyperlink", "More") };
        let short = format_after_act(&info, vec![link()], false);
        assert!(short.ends_with("[e9] Hyperlink \"More\"\n"), "{short}");
        let long = format_after_act(&info, (0..600).map(|_| link()).collect(), false);
        assert!(long.len() < AFTER_ACT_MAX_BYTES + 100 && long.contains("desktop_find"), "{}", long.len());

        let printed = format_tree(&info, &nodes, false);
        let lines: Vec<&str> = printed.lines().skip(1).collect();
        assert_eq!(
            lines,
            ["[e0] Window \"App\"", "  [e3] Button \"Save\"", "  [e4] Button \"\"", "  [e5] Group \"\" [focused]", "    [e6] Text \"Inside\""]
        );
    }

    #[test]
    fn typing_is_one_letter_at_a_time_and_bounded() {
        assert_eq!(typing_pace(0), (1, TYPE_LETTER_MS));
        assert_eq!(typing_pace(20), (1, TYPE_LETTER_MS));
        let (letters, ms) = typing_pace(600);
        assert_eq!(letters, 1);
        assert!(ms < TYPE_LETTER_MS);
        for count in [1usize, 100, 1_000, 1_001, MAX_TYPE_CHARS] {
            let (letters, ms) = typing_pace(count);
            let total = count.div_ceil(letters) as u64 * ms;
            assert!(total <= TYPE_TOTAL_MS, "{count} letters would take {total} ms");
        }
        assert!(Duration::from_millis(TYPE_TOTAL_MS) < LEASE_IDLE);
    }

    fn named(reference: &str, role: &'static str, name: &str, at: (f64, f64)) -> Node {
        Node {
            depth: 1, reference: reference.into(), role, name: name.into(), value: None, automation_id: String::new(),
            enabled: true, focused: false, offscreen: false, at: Some(at),
        }
    }

    #[test]
    fn a_find_step_picks_the_control_it_names_or_asks_which() {
        let nodes = [
            named("f1", "Text", "Search", (0.5, 0.1)),
            named("f2", "Edit", "Search", (0.5, 0.1)),
            named("f3", "Button", "Search", (0.7, 0.1)),
            named("f4", "Button", "Search with your voice", (0.8, 0.1)),
        ];
        // Typing means the text box, whatever else has the name.
        assert_eq!(pick_named(&nodes, "search", None, true).unwrap().as_deref(), Some("f2"));
        assert_eq!(pick_named(&nodes, "Search", Some("button"), false).unwrap().as_deref(), Some("f3"));
        assert_eq!(pick_named(&nodes, "with your voice", None, false).unwrap().as_deref(), Some("f4"));
        // Two real choices: never guess.
        let unclear = pick_named(&nodes, "Search", None, false).unwrap_err();
        assert!(unclear.contains("[f2]") && unclear.contains("[f3]") && !unclear.contains("[f1]"), "{unclear}");
        assert_eq!(pick_named(&nodes, "Play", None, false).unwrap(), None);
    }

    #[test]
    fn a_search_never_goes_to_the_browsers_address_bar() {
        for bar in ["Address and search bar", "Search with Google or enter address"] {
            // The page has not loaded: keep waiting instead of taking the bar.
            let mut nodes = vec![named("f1", "Edit", bar, (0.4, 0.05))];
            assert_eq!(pick_named(&nodes, "Search", None, true).unwrap(), None, "{bar}");
            assert_eq!(pick_named(&nodes, bar, None, true).unwrap().as_deref(), Some("f1"));
            nodes.push(named("f2", "ComboBox", "Search", (0.5, 0.12)));
            assert_eq!(pick_named(&nodes, "Search", None, true).unwrap().as_deref(), Some("f2"));
        }
    }

    #[test]
    fn opening_an_address_is_told_from_an_ordinary_enter() {
        let key = |k: &str| Act::Key { keys: k.into() };
        let typed = |t: &str| Act::Type { at: None, text: t.into(), replace: false };
        let mut a = AddressSteps::default();
        assert!(!a.opens_page(&key("enter")));
        assert!(!a.opens_page(&key("Ctrl+L")) && !a.opens_page(&typed("youtube.com")));
        assert!(a.opens_page(&key("enter")) && !a.opens_page(&key("enter")));
        assert!(!a.opens_page(&key("ctrl+l")) && a.opens_page(&typed("youtube.com\n")));
    }

    #[test]
    fn find_steps_parse_and_do_not_mix_with_find_refs() {
        let parse = |actions: serde_json::Value| parse_batch(serde_json::json!({ "actions": actions }).as_object());
        let steps = parse(serde_json::json!([{ "action": "type", "find": "Search", "text": "hello" }])).unwrap();
        assert!(matches!(&steps[0], BatchStep::Named { act: Act::Type { .. }, find, role: None } if find == "Search"));
        assert!(parse(serde_json::json!([{ "action": "click", "find": "Search" }, { "action": "click", "ref": "f3" }])).is_err());
        assert!(parse(serde_json::json!([{ "action": "click", "find": "Search" }, { "action": "click", "ref": "e3" }])).is_ok());
        assert!(parse(serde_json::json!([{ "action": "scroll", "find": "List", "dy": 2 }])).is_err());
    }

    #[test]
    fn risky_control_labels_are_caught_without_false_positives() {
        for risky in [
            "Send",
            "&Send",
            "Send email",
            "Post reply",
            "Publish",
            "Submit order",
            "Buy now",
            "Place order",
            "Pay $49.00",
            "Checkout",
            "Check out",
            "Delete",
            "&Delete forever",
            "Empty trash",
            "Uninstall",
            "Sign out",
            "Change password",
            "Confirm & Send",
            "Grant access",
        ] {
            assert!(is_risky_control_label(risky), "expected risky: {risky}");
        }
        for safe in [
            "Sent",
            "Sent Mail",
            "Deleted Items",
            "Purchases",
            "Paid invoices",
            "Display",
            "Playback",
            "Settings",
            "Save",
            "Search",
            "Compose",
            "Format document",
            "Send to back",
            "Post-processing",
            "Ascending",
            "Download",
            "Cancel",
        ] {
            assert!(!is_risky_control_label(safe), "expected safe: {safe}");
        }
    }

    #[test]
    fn risky_action_prompt_catches_risky_clicks_and_shortcuts_only() {
        let mail = WindowInfo {
            id: "1".into(),
            title: "Compose - Gmail".into(),
            process: "chrome.exe".into(),
            process_path: String::new(),
            pid: 10,
            bounds: Bounds { x: 0, y: 0, width: 1000, height: 800 },
            focused: true,
            minimized: false,
        };
        let notepad = WindowInfo { title: "notes.txt - Notepad".into(), process: "notepad.exe".into(), ..mail.clone() };
        let click = Act::Click { at: Point::Ref("e1".into()), button: MouseButton::Left, double: false };

        let send_btn = TargetInfo { role: "Button".into(), name: "Send".into(), automation_id: String::new(), ..Default::default() };
        assert!(risky_action_prompt(&mail, &click, Some(&send_btn)).unwrap().contains("Button \"Send\""));

        let edit_field = TargetInfo { role: "Edit".into(), name: "Send to".into(), automation_id: String::new(), ..Default::default() };
        assert!(risky_action_prompt(&mail, &click, Some(&edit_field)).is_none());

        let sent_tab = TargetInfo { role: "TabItem".into(), name: "Sent".into(), automation_id: String::new(), ..Default::default() };
        assert!(risky_action_prompt(&mail, &click, Some(&sent_tab)).is_none());

        assert!(risky_action_prompt(&notepad, &Act::Key { keys: "shift+delete".into() }, None).is_some());

        let file_row = TargetInfo { role: "ListItem".into(), name: "invoice.pdf".into(), automation_id: String::new(), ..Default::default() };
        assert!(risky_action_prompt(&notepad, &Act::Key { keys: "delete".into() }, Some(&file_row)).is_some());
        assert!(risky_action_prompt(&notepad, &Act::Key { keys: "delete".into() }, Some(&edit_field)).is_none());

        let ctrl_enter = Act::Key { keys: "ctrl+enter".into() };
        assert!(risky_action_prompt(&mail, &ctrl_enter, Some(&edit_field)).is_some());
        assert!(risky_action_prompt(&notepad, &ctrl_enter, Some(&edit_field)).is_none());
    }

    #[test]
    fn money_and_passwords_are_never_left_to_full_access() {
        let page = |title: &str| WindowInfo {
            id: "1".into(),
            title: title.into(),
            process: "chrome.exe".into(),
            process_path: String::new(),
            pid: 10,
            bounds: Bounds { x: 0, y: 0, width: 1000, height: 800 },
            focused: true,
            minimized: false,
        };
        let on = |role: &str, name: &str| TargetInfo { role: role.into(), name: name.into(), automation_id: String::new(), ..Default::default() };
        let click = Act::Click { at: Point::Ref("e1".into()), button: MouseButton::Left, double: false };
        let enter = Act::Key { keys: "enter".into() };
        let typed = |text: &str| Act::Type { at: None, text: text.into(), replace: false };
        let shop = page("Shoes - Shop");

        for name in ["Buy now", "Pay $20.00", "Proceed to checkout", "Place order", "Confirm payment", "Change password", "Allow access", "Delete account"] {
            let t = on("Button", name);
            assert!(risky_action_prompt(&shop, &click, Some(&t)).is_some(), "{name}");
            assert!(is_sensitive_action(&shop, &click, Some(&t)), "{name}");
        }
        for name in ["Send", "Post", "Delete", "Submit", "Uninstall", "Sign out"] {
            let t = on("Button", name);
            assert!(risky_action_prompt(&shop, &click, Some(&t)).is_some(), "{name}");
            assert!(!is_sensitive_action(&shop, &click, Some(&t)), "{name}");
        }
        // The page decides when the button does not say it.
        assert!(is_sensitive_action(&page("Checkout - Shop"), &click, Some(&on("Button", "Submit"))));
        assert!(!is_sensitive_action(&page("Lofi - YouTube - Google Chrome"), &click, Some(&on("Button", "Subscribe to Lofi"))));

        // The keyboard is not a way round it.
        assert!(risky_action_prompt(&shop, &enter, Some(&on("Button", "Buy now"))).is_some());
        assert!(risky_action_prompt(&shop, &enter, Some(&on("Edit", "Search"))).is_none());
        assert!(risky_action_prompt(&page("Payment - Shop"), &enter, Some(&on("Edit", "Name"))).is_some());
        assert!(risky_action_prompt(&page("Payment - Shop"), &typed("Ada\n"), Some(&on("Edit", "Name"))).is_some());
        assert!(risky_action_prompt(&page("Payment - Shop"), &typed("Ada"), Some(&on("Edit", "Name"))).is_none());
        let card = on("Edit", "Card number");
        assert!(risky_action_prompt(&shop, &typed("4242"), Some(&card)).is_some());
        assert!(is_sensitive_action(&shop, &typed("4242"), Some(&card)));
        let editor = WindowInfo { process: "Code.exe".into(), ..page("payment.ts - app") };
        assert!(risky_action_prompt(&editor, &enter, Some(&on("Edit", "payment.ts"))).is_none());
    }

    #[tokio::test]
    async fn confirm_action_is_one_shot_and_never_cached() {
        let asked: Arc<Mutex<Vec<(String, Option<String>)>>> = Arc::new(Mutex::new(Vec::new()));
        let asked2 = asked.clone();
        let slot: Arc<Mutex<Option<Arc<DesktopState>>>> = Arc::new(Mutex::new(None));
        let slot2 = slot.clone();
        let allow_next = Arc::new(AtomicBool::new(true));
        let allow_next2 = allow_next.clone();
        let state = DesktopState::new(DesktopHooks {
            grant: Arc::new(move |req: &GrantRequest| {
                asked2.lock().unwrap().push((req.kind.to_string(), req.action.clone()));
                if let Some(s) = slot2.lock().unwrap().clone() {
                    s.respond(&req.request_id, allow_next2.load(Ordering::SeqCst));
                }
            }),
            ..DesktopHooks::noop()
        });
        *slot.lock().unwrap() = Some(state.clone());
        state.enabled.store(true, Ordering::SeqCst);

        let info = WindowInfo {
            id: "1".into(),
            title: "Gmail".into(),
            process: "chrome.exe".into(),
            process_path: String::new(),
            pid: 10,
            bounds: Bounds { x: 0, y: 0, width: 100, height: 100 },
            focused: true,
            minimized: false,
        };
        state.confirm_action(&caller(), &info, "click Button \"Send\"", false, "send email").await.unwrap();
        // Second call MUST ask again (never cached).
        allow_next.store(false, Ordering::SeqCst);
        let err = state.confirm_action(&caller(), &info, "click Button \"Send\"", false, "send email").await.unwrap_err();
        assert!(err.contains("click Button \"Send\""), "{err}");
        let log = asked.lock().unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].0, "confirm");
        assert_eq!(log[0].1.as_deref(), Some("click Button \"Send\""));
        assert!(state.active_grants().is_empty(), "confirmations are never persisted as grants");
    }

    #[test]
    fn batch_actions_parse_valid_and_reject_invalid() {
        let args = |v: serde_json::Value| v.as_object().cloned();
        let ok = args(serde_json::json!({
            "actions": [
                { "action": "click", "ref": "e4" },
                { "action": "type", "text": "OBS Studio", "replace": true },
                { "action": "wait", "ms": 150 },
                { "action": "key", "keys": "enter" }
            ]
        }));
        let parsed = parse_batch(ok.as_ref()).unwrap();
        assert_eq!(parsed.len(), 4);
        assert_eq!(parsed[2], BatchStep::Wait { ms: 150 });
        assert_eq!(parsed[3], BatchStep::Act(Act::Key { keys: "enter".into() }));

        assert!(parse_batch(args(serde_json::json!({ "actions": [] })).as_ref()).is_err());
        let too_many: Vec<_> = (0..13).map(|_| serde_json::json!({ "action": "focus" })).collect();
        assert!(parse_batch(args(serde_json::json!({ "actions": too_many })).as_ref()).is_err());
        assert!(parse_batch(args(serde_json::json!({ "actions": [{ "action": "explode" }] })).as_ref()).is_err());
    }

    #[test]
    fn annotations_parse_valid_and_reject_invalid() {
        let args = |v: serde_json::Value| v.as_object().cloned();
        let clear = parse_annotations(args(serde_json::json!({ "clear": true })).as_ref()).unwrap();
        assert!(clear.clear);
        assert!(clear.items.is_empty());

        let ok = parse_annotations(args(serde_json::json!({
            "duration_ms": 12000,
            "annotations": [
                { "kind": "circle", "ref": "e5", "label": "Click here", "color": "amber" },
                { "kind": "arrow", "x": 0.5, "y": 0.4, "from_x": 0.3, "from_y": 0.2, "color": "green" }
            ]
        })).as_ref()).unwrap();
        assert!(!ok.clear);
        assert_eq!(ok.duration_ms, 12_000);
        assert_eq!(ok.items.len(), 2);
        assert_eq!(ok.items[0].color, "amber");
        assert_eq!(ok.items[1].from, Some((0.3, 0.2)));

        assert!(parse_annotations(args(serde_json::json!({})).as_ref()).is_err());
        assert!(parse_annotations(args(serde_json::json!({
            "annotations": [{ "kind": "circle", "x": 1.5, "y": 0.5 }]
        })).as_ref()).is_err());
    }

    #[tokio::test]
    async fn stop_shortcut_fires_stopped_hook() {
        let stopped = Arc::new(AtomicBool::new(false));
        let stopped2 = stopped.clone();
        let state = DesktopState::new(DesktopHooks {
            stopped: Arc::new(move || stopped2.store(true, Ordering::SeqCst)),
            ..DesktopHooks::noop()
        });
        state.enabled.store(true, Ordering::SeqCst);
        state.stop_by_shortcut();
        assert!(stopped.load(Ordering::SeqCst));
    }
}
