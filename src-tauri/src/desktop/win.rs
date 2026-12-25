//! Windows backend for computer use: window enumeration, UI Automation, capture.
//!
//! Everything here is blocking and COM-bound, so callers run it on a blocking
//! thread (see `desktop::blocking`). Each entry point initialises COM for the
//! duration of the call and opts the thread into per-monitor-v2 DPI awareness,
//! so coordinates are physical pixels no matter what the process manifest says
//! — the class of bug that sank the native preview overlay
//! (docs/browser-pillar-spike.md, "Bounds and DPI").

use std::collections::HashMap;
use std::ffi::c_void;
use std::time::{Duration, Instant};

use windows::core::{w, BOOL, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, POINT, RECT, TRUE, WPARAM};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::HiDpi::{
    SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

use super::overview::{Taskbar, TaskbarApp};
use super::payments::{self, TargetInfo};
use super::{Bounds, TreeLimits, WindowInfo};

pub mod quick;

// ---------------------------------------------------------------------------
// Thread setup
// ---------------------------------------------------------------------------

/// COM + DPI awareness for one call, undone on drop.
///
/// Blocking-pool threads are reused, so both have to be restored: a thread left
/// in an MTA or a different DPI context would change behaviour for whatever
/// unrelated work lands on it next.
struct ThreadScope {
    com: bool,
    prev_dpi: DPI_AWARENESS_CONTEXT,
}

impl ThreadScope {
    fn enter() -> Self {
        // S_FALSE (already initialised) still needs a matching uninit; a mode
        // clash (RPC_E_CHANGED_MODE) does not, and UIA works from either model.
        let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
        let prev_dpi = unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        Self { com, prev_dpi }
    }
}

impl Drop for ThreadScope {
    fn drop(&mut self) {
        unsafe {
            if !self.prev_dpi.0.is_null() {
                SetThreadDpiAwarenessContext(self.prev_dpi);
            }
            if self.com {
                CoUninitialize();
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

/// Processes whose windows are never shown to or targeted by an agent, in
/// addition to Spacron's own. Lower-case image names.
///
/// Credential and security surfaces: an agent must not be able to read or (from
/// phase 2) drive them, whatever the user granted. Password managers are here
/// for the same reason. See docs/computer-use.md, "Never-targetable".
const NEVER_TARGETABLE: &[&str] = &[
    // Spacron itself, by its shipped name; `own_exe_name` covers renamed builds.
    "spacron.exe",
    "credentialuibroker.exe",
    "consent.exe",
    "logonui.exe",
    "lockapp.exe",
    "taskmgr.exe",
    "sechealthui.exe",
    "securityhealthsystray.exe",
    "1password.exe",
    "bitwarden.exe",
    "keepass.exe",
    "keepassxc.exe",
    "dashlane.exe",
    "enpass.exe",
    "nordpass.exe",
    "protonpass.exe",
];

/// Our own executable's file name, lower-cased. Any process running it is
/// Spacron — another instance (a dev build beside the installed app) included —
/// and an agent must never see or drive Spacron's approval surfaces.
fn own_exe_name() -> Option<String> {
    static NAME: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    NAME.get_or_init(|| {
        std::env::current_exe()
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()))
    })
    .clone()
}

/// Extra image names the user added in Settings (lower-case). Checked with the
/// built-in list everywhere a window is described, so a blocked app is invisible
/// to every tool, not just refused by some.
static USER_DENYLIST: std::sync::RwLock<Vec<String>> = std::sync::RwLock::new(Vec::new());

pub fn set_user_denylist(names: Vec<String>) {
    if let Ok(mut list) = USER_DENYLIST.write() {
        *list = names;
    }
}

fn user_denied(lower_process: &str) -> bool {
    USER_DENYLIST.read().map(|l| l.iter().any(|n| n == lower_process)).unwrap_or(false)
}

/// Program names of the apps agents never see. Spacron is not among them: its
/// main window can be used.
pub fn blocked_names() -> Vec<String> {
    let user = USER_DENYLIST.read().map(|l| l.clone()).unwrap_or_default();
    NEVER_TARGETABLE.iter().filter(|n| **n != "spacron.exe").map(|n| n.to_string()).chain(user).collect()
}

/// Shell windows that agents may interact with directly (Taskbar for Search/Start/pinned apps,
/// Desktop for desktop icons), plus the secondary/worker classes we still hide.
const HIDDEN_SHELL_CLASSES: &[&str] = &["WorkerW", "Shell_SecondaryTrayWnd"];
const SHELL_FLYOUT_PROCESSES: &[&str] = &["searchhost.exe", "startmenuexperiencehost.exe"];

fn hwnd_from_id(id: &str) -> Result<HWND, String> {
    let raw: isize = id
        .trim()
        .parse()
        .map_err(|_| format!("'{id}' is not a window id. Use an id from desktop_list_windows."))?;
    let hwnd = HWND(raw as *mut c_void);
    if raw == 0 || !unsafe { IsWindow(Some(hwnd)) }.as_bool() {
        return Err(format!(
            "Window {id} no longer exists. Call desktop_list_windows for current ids."
        ));
    }
    Ok(hwnd)
}

fn process_image(pid: u32) -> Option<String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut size).is_ok();
        let _ = CloseHandle(handle);
        ok.then(|| String::from_utf16_lossy(&buf[..size as usize]))
    }
}

fn frame_bounds(hwnd: HWND) -> Bounds {
    let mut r = RECT::default();
    let ok = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut r as *mut _ as *mut c_void,
            std::mem::size_of::<RECT>() as u32,
        )
        .is_ok()
    };
    if !ok || r.right <= r.left || r.bottom <= r.top {
        let _ = unsafe { GetWindowRect(hwnd, &mut r) };
    }
    Bounds { x: r.left, y: r.top, width: (r.right - r.left).max(0), height: (r.bottom - r.top).max(0) }
}

/// Describe one window, or `None` when it is not something an agent may see:
/// invisible, cloaked (another virtual desktop, a suspended UWP app), untitled,
/// one of Spacron's small windows, or on the never-targetable list.
fn describe(hwnd: HWND, foreground: HWND) -> Option<WindowInfo> {
    describe_for(hwnd, foreground, Viewer::Agent)
}

/// Who a window is being described for.
#[derive(Clone, Copy, PartialEq)]
enum Viewer {
    /// Computer use: of Spacron's own windows only the main one counts, and
    /// parts of that are the user's alone (see [`check_own_app`]).
    Agent,
    /// The user's own SnapShot shortcut: Spacron's window counts, but overlays
    /// that float above every app (voice-typing pills, click-through HUDs) do
    /// not, because they are never what the user is looking at. Protected and
    /// blocked apps stay out here too.
    UserSnapshot,
}

/// Whether a window can never take focus or lets clicks through: an overlay
/// drawn over other apps rather than an app window.
fn is_overlay(ex_style: u32) -> bool {
    ex_style & (WS_EX_NOACTIVATE.0 | WS_EX_TRANSPARENT.0) != 0
}

fn is_spacron(lower_process: &str) -> bool {
    lower_process == "spacron.exe" || own_exe_name().as_deref() == Some(lower_process)
}

/// The program that started this one, by full path. A dev build runs in plain
/// `electron.exe`, so its windows (the pill, with its Allow buttons) are not
/// recognised by name; other Electron apps must stay usable.
fn is_host_app(image: &str) -> bool {
    static HOST: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    let host = HOST.get_or_init(|| std::env::var("SPACRON_HOST_EXE").ok().filter(|p| !p.trim().is_empty()));
    host.as_deref().is_some_and(|host| same_path(host, image))
}

fn is_own_app(info: &WindowInfo) -> bool {
    is_spacron(&info.process.to_ascii_lowercase()) || is_host_app(&info.process_path)
}

/// Spacron's main window, as opposed to the pill (with its Allow buttons), the
/// control overlay, sign-in windows and pop-ups, which agents never see.
fn is_main_window(hwnd: HWND, title: &str, ex_style: u32) -> bool {
    let owned = unsafe { GetWindow(hwnd, GW_OWNER) }.is_ok_and(|owner| !owner.is_invalid());
    title == "Spacron" && !owned && !is_overlay(ex_style) && ex_style & (WS_EX_TOPMOST.0 | WS_EX_TOOLWINDOW.0) == 0
}

fn same_path(a: &str, b: &str) -> bool {
    let plain = |p: &str| p.trim_start_matches(r"\\?\").replace('/', "\\").to_lowercase();
    plain(a) == plain(b)
}

#[cfg(test)]
#[test]
fn the_host_app_is_matched_by_full_path() {
    assert!(same_path(r"C:\dev\Electron.exe", r"\\?\c:\dev\electron.exe"));
    assert!(!same_path(r"C:\dev\electron.exe", r"C:\other\electron.exe"));
}

fn describe_for(hwnd: HWND, foreground: HWND, viewer: Viewer) -> Option<WindowInfo> {
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() {
            return None;
        }
        let mut cloaked: u32 = 0;
        let _ = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut c_void, 4);
        if cloaked != 0 {
            return None;
        }
        let mut class_buf = [0u16; 64];
        let class_len = GetClassNameW(hwnd, &mut class_buf);
        let class = if class_len > 0 {
            String::from_utf16_lossy(&class_buf[..class_len as usize])
        } else {
            String::new()
        };
        if HIDDEN_SHELL_CLASSES.contains(&class.as_str()) {
            return None;
        }
        let for_user = viewer == Viewer::UserSnapshot;
        // Expose the primary Taskbar and Desktop to agents so they can move the
        // mouse to Search/Start, pinned taskbar apps, and desktop icons.
        let shell_title = match class.as_str() {
            "Shell_TrayWnd" => Some("Taskbar"),
            "Progman" => Some("Desktop"),
            _ => None,
        };
        if shell_title.is_some() && for_user {
            return None;
        }

        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == std::process::id() && !for_user {
            return None;
        }
        let image = process_image(pid).unwrap_or_default();
        let process = image.rsplit(['\\', '/']).next().unwrap_or("").to_string();
        let lower = process.to_ascii_lowercase();
        let is_shell_flyout = !for_user && SHELL_FLYOUT_PROCESSES.contains(&lower.as_str());

        let title = if let Some(name) = shell_title {
            name.to_string()
        } else {
            let mut buf = [0u16; 512];
            let len = GetWindowTextW(hwnd, &mut buf);
            if len > 0 {
                String::from_utf16_lossy(&buf[..len as usize])
            } else if is_shell_flyout {
                if lower == "searchhost.exe" { "Search".to_string() } else { "Start".to_string() }
            } else {
                return None;
            }
        };

        // Tool windows (overlays, floating palettes) are left out of Alt-Tab
        // for the same reason: they are not something a user thinks of as an
        // open app. Keep the Taskbar/Desktop and Windows Search/Start flyouts.
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        if shell_title.is_none() && !is_shell_flyout && ex_style & WS_EX_TOOLWINDOW.0 != 0 && ex_style & WS_EX_APPWINDOW.0 == 0 {
            return None;
        }
        if for_user && is_overlay(ex_style) {
            return None;
        }

        let own = is_spacron(&lower) || is_host_app(&image);
        if (own && !for_user && !is_main_window(hwnd, &title, ex_style)) || (!own && NEVER_TARGETABLE.contains(&lower.as_str())) || user_denied(&lower) {
            return None;
        }

        Some(WindowInfo {
            id: (hwnd.0 as isize).to_string(),
            title,
            process,
            process_path: image,
            pid,
            bounds: frame_bounds(hwnd),
            focused: hwnd == foreground,
            minimized: IsIconic(hwnd).as_bool(),
        })
    }
}

unsafe extern "system" fn collect_window(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let out = &mut *(lparam.0 as *mut Vec<HWND>);
    out.push(hwnd);
    TRUE
}

pub fn list_windows() -> Result<Vec<WindowInfo>, String> {
    list_windows_for(Viewer::Agent)
}

/// The windows a user-triggered SnapShot may capture, front to back.
pub fn list_snapshot_windows() -> Result<Vec<WindowInfo>, String> {
    list_windows_for(Viewer::UserSnapshot)
}

fn list_windows_for(viewer: Viewer) -> Result<Vec<WindowInfo>, String> {
    let _scope = ThreadScope::enter();
    let mut handles: Vec<HWND> = Vec::new();
    unsafe {
        EnumWindows(Some(collect_window), LPARAM(&mut handles as *mut _ as isize))
            .map_err(|e| format!("Could not enumerate windows: {e}"))?;
    }
    let foreground = unsafe { GetForegroundWindow() };
    Ok(handles.into_iter().filter_map(|h| describe_for(h, foreground, viewer)).collect())
}

/// Resolve an id to a window an agent may see, or say why not.
pub fn window(id: &str) -> Result<WindowInfo, String> {
    let _scope = ThreadScope::enter();
    let hwnd = hwnd_from_id(id)?;
    describe(hwnd, unsafe { GetForegroundWindow() }).ok_or_else(|| {
        format!("Window {id} is not available to agents (hidden, one of Spacron's own pop-ups, or a protected app).")
    })
}

// ---------------------------------------------------------------------------
// The UI Automation worker
// ---------------------------------------------------------------------------
//
// Every UIA read and every act runs on ONE long-lived thread. Two reasons:
//
// - Element refs (`e12`) have to outlive the call that printed them, so the
//   `IUIAutomationElement`s behind them must live in a COM apartment that stays
//   initialised. A blocking-pool thread uninitialises COM when it is done.
// - Acts must never overlap. A click racing a keystroke lands somewhere nobody
//   intended; a single queue makes them sequential by construction.

type Job = Box<dyn FnOnce(&mut Worker) + Send>;

static WORKER: std::sync::OnceLock<std::sync::Mutex<std::sync::mpsc::Sender<Job>>> =
    std::sync::OnceLock::new();

/// Run `f` on the UIA worker and wait for its answer.
pub async fn on_worker<T: Send + 'static>(
    f: impl FnOnce(&mut Worker) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let job: Job = Box::new(move |w| {
        let _ = tx.send(f(w));
    });
    let sender = WORKER.get_or_init(|| std::sync::Mutex::new(spawn_worker()));
    sender
        .lock()
        .map_err(|_| "The computer-use worker is unavailable.".to_string())?
        .send(job)
        .map_err(|_| "The computer-use worker stopped.".to_string())?;
    rx.await.map_err(|_| "The computer-use worker dropped the request.".to_string())?
}

/// Queue `f` on the worker without waiting for it (clean-up work).
pub fn post(f: impl FnOnce(&mut Worker) + Send + 'static) {
    if let Some(sender) = WORKER.get() {
        if let Ok(sender) = sender.lock() {
            let _ = sender.send(Box::new(f));
        }
    }
}

fn spawn_worker() -> std::sync::mpsc::Sender<Job> {
    let (tx, rx) = std::sync::mpsc::channel::<Job>();
    std::thread::Builder::new()
        .name("spacron-desktop".into())
        .spawn(move || {
            // Never undone: this thread lives as long as the app.
            let _scope = ThreadScope::enter();
            let mut worker = Worker { ui: None, cache: None, refs: HashMap::new() };
            while let Ok(job) = rx.recv() {
                // A panic in one job must not take the queue down with it.
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| job(&mut worker)));
            }
        })
        .expect("spawn computer-use worker");
    tx
}

/// Which snapshot a ref came from. `desktop_ui_tree` refs are `e…`,
/// `desktop_find` refs are `f…`; each walk replaces only its own kind, so a
/// search does not invalidate the refs of a tree the agent is still reading.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum RefKind {
    Tree,
    Find,
}

impl RefKind {
    fn prefix(self) -> char {
        match self {
            RefKind::Tree => 'e',
            RefKind::Find => 'f',
        }
    }
}

pub struct Worker {
    ui: Option<IUIAutomation>,
    cache: Option<IUIAutomationCacheRequest>,
    /// (caller, window, kind) → the elements of the last walk, index = ref number.
    refs: HashMap<(String, String, RefKind), Vec<IUIAutomationElement>>,
}

/// Most snapshots kept at once. Each holds COM references into another
/// process; a caller that walks many windows should not pin them all forever.
const MAX_SNAPSHOTS: usize = 32;

impl Worker {
    fn ui(&mut self) -> Result<IUIAutomation, String> {
        if self.ui.is_none() {
            self.ui = Some(automation()?);
        }
        Ok(self.ui.clone().unwrap())
    }

    fn cache(&mut self) -> Result<IUIAutomationCacheRequest, String> {
        if self.cache.is_none() {
            let ui = self.ui()?;
            self.cache = Some(cache_request(&ui)?);
        }
        Ok(self.cache.clone().unwrap())
    }

    /// Forget every snapshot a caller holds (its grants ended).
    pub fn forget_caller(&mut self, caller: &str) {
        self.refs.retain(|(c, _, _), _| c != caller);
    }

    fn element(&self, caller: &str, window: &str, r: &str) -> Result<IUIAutomationElement, String> {
        let r = r.trim();
        let kind = match r.chars().next() {
            Some('e') => RefKind::Tree,
            Some('f') => RefKind::Find,
            _ => return Err(format!("'{r}' is not a ref. Refs look like e12 (from desktop_ui_tree) or f3 (from desktop_find).")),
        };
        let index: usize = r[1..]
            .parse()
            .map_err(|_| format!("'{r}' is not a ref. Refs look like e12 or f3."))?;
        self.refs
            .get(&(caller.to_string(), window.to_string(), kind))
            .and_then(|v| v.get(index))
            .cloned()
            .ok_or_else(|| {
                format!("Ref {r} is not from the latest read of window {window}. Call desktop_ui_tree or desktop_find again.")
            })
    }
}

// ---------------------------------------------------------------------------
// UI Automation
// ---------------------------------------------------------------------------

/// One element of a walked tree, already flattened to what we print.
pub struct Node {
    pub depth: usize,
    /// e.g. `e12`; see [`RefKind`].
    pub reference: String,
    pub role: &'static str,
    pub name: String,
    pub value: Option<String>,
    pub automation_id: String,
    pub enabled: bool,
    pub focused: bool,
    pub offscreen: bool,
    /// Element centre, normalized 0–1 within the window frame. `None` when the
    /// element has no on-screen rectangle.
    pub at: Option<(f64, f64)>,
}

/// How long UIA may wait on a target that is slow or hung. Without these the
/// defaults let one frozen app stall the call for far longer than any agent's
/// tool timeout.
const UIA_CONNECTION_TIMEOUT_MS: u32 = 2_000;
const UIA_TRANSACTION_TIMEOUT_MS: u32 = 5_000;

/// Longest text we return for a name or value. Documents and chat logs expose
/// their whole contents as a value; the agent needs to know it is there, not
/// read all of it through a tree dump.
const MAX_TEXT_CHARS: usize = 200;

fn clip(s: &str) -> String {
    let s = s.replace(['\r', '\n'], " ");
    if s.chars().count() <= MAX_TEXT_CHARS {
        s
    } else {
        let mut out: String = s.chars().take(MAX_TEXT_CHARS).collect();
        out.push('…');
        out
    }
}

pub fn role_name(control_type: i32) -> &'static str {
    match control_type {
        50000 => "Button",
        50001 => "Calendar",
        50002 => "CheckBox",
        50003 => "ComboBox",
        50004 => "Edit",
        50005 => "Hyperlink",
        50006 => "Image",
        50007 => "ListItem",
        50008 => "List",
        50009 => "Menu",
        50010 => "MenuBar",
        50011 => "MenuItem",
        50012 => "ProgressBar",
        50013 => "RadioButton",
        50014 => "ScrollBar",
        50015 => "Slider",
        50016 => "Spinner",
        50017 => "StatusBar",
        50018 => "Tab",
        50019 => "TabItem",
        50020 => "Text",
        50021 => "ToolBar",
        50022 => "ToolTip",
        50023 => "Tree",
        50024 => "TreeItem",
        50025 => "Custom",
        50026 => "Group",
        50027 => "Thumb",
        50028 => "DataGrid",
        50029 => "DataItem",
        50030 => "Document",
        50031 => "SplitButton",
        50032 => "Window",
        50033 => "Pane",
        50034 => "Header",
        50035 => "HeaderItem",
        50036 => "Table",
        50037 => "TitleBar",
        50038 => "Separator",
        50039 => "SemanticZoom",
        50040 => "AppBar",
        _ => "Element",
    }
}

fn automation() -> Result<IUIAutomation, String> {
    unsafe {
        // CUIAutomation8 exposes IUIAutomation2, which is where the timeouts live.
        let ui: IUIAutomation = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)
            .or_else(|_| CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER))
            .map_err(|e| format!("UI Automation is unavailable: {e}"))?;
        if let Ok(ui2) = windows::core::Interface::cast::<IUIAutomation2>(&ui) {
            let _ = ui2.SetConnectionTimeout(UIA_CONNECTION_TIMEOUT_MS);
            let _ = ui2.SetTransactionTimeout(UIA_TRANSACTION_TIMEOUT_MS);
        }
        Ok(ui)
    }
}

/// One cache request for every property we print, so each element costs one
/// cross-process round-trip instead of one per property. Uncached, the spike
/// measured 12–20 ms per element — seconds for a real app.
fn cache_request(ui: &IUIAutomation) -> Result<IUIAutomationCacheRequest, String> {
    unsafe {
        let cr = ui.CreateCacheRequest().map_err(|e| e.to_string())?;
        for prop in [
            UIA_NamePropertyId,
            UIA_ControlTypePropertyId,
            UIA_AutomationIdPropertyId,
            UIA_IsEnabledPropertyId,
            UIA_HasKeyboardFocusPropertyId,
            UIA_IsOffscreenPropertyId,
            UIA_IsPasswordPropertyId,
            UIA_BoundingRectanglePropertyId,
            UIA_ValueValuePropertyId,
        ] {
            cr.AddProperty(prop).map_err(|e| e.to_string())?;
        }
        cr.AddPattern(UIA_ValuePatternId).map_err(|e| e.to_string())?;
        Ok(cr)
    }
}

/// What the main taskbar shows. It has its own UI Automation client, as the
/// shared one may be busy with a slow window.
pub fn taskbar() -> Result<Taskbar, String> {
    let _scope = ThreadScope::enter();
    let ui = automation()?;
    let request = cache_request(&ui)?;
    let mut bar = Taskbar::default();
    unsafe {
        let hwnd = FindWindowW(w!("Shell_TrayWnd"), None).map_err(|e| e.to_string())?;
        let buttons = ui
            .CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(UIA_ButtonControlTypeId.0))
            .and_then(|is_button| ui.ElementFromHandle(hwnd)?.FindAllBuildCache(TreeScope_Descendants, &is_button, &request))
            .map_err(|e| e.to_string())?;
        for i in 0..buttons.Length().unwrap_or(0) {
            let Ok(el) = buttons.GetElement(i) else { continue };
            let name = el.CachedName().map(|n| n.to_string()).unwrap_or_default();
            let id = el.CachedAutomationId().map(|n| n.to_string()).unwrap_or_default();
            if name.trim().is_empty() {
                continue;
            }
            if let Some(app_id) = id.strip_prefix("Appid: ") {
                bar.apps.push(TaskbarApp { name, app_id: app_id.to_string() });
            } else if matches!(id.as_str(), "SystemTrayIcon" | "NotifyItemIcon") {
                bar.tray.push(name);
            }
        }
    }
    Ok(bar)
}

/// Searches this large fetch the whole window at once; smaller reads go level by
/// level, since a big page holds far more than they would use.
const WHOLE_TREE_NODES: usize = 1_000;

/// The children that came along with a cached element.
unsafe fn cached_children(el: &IUIAutomationElement) -> Vec<IUIAutomationElement> {
    // No children is a null array, which reads as an error.
    let Ok(list) = el.GetCachedChildren() else { return Vec::new() };
    (0..list.Length().unwrap_or(0)).filter_map(|i| list.GetElement(i).ok()).collect()
}

fn node_of(el: &IUIAutomationElement, depth: usize, reference: String, frame: &Bounds) -> Node {
    unsafe {
        let name = el.CachedName().map(|b| b.to_string()).unwrap_or_default();
        let control_type = el.CachedControlType().map(|c| c.0).unwrap_or(0);
        let password = el.CachedIsPassword().map(|b| b.as_bool()).unwrap_or(false);
        let value = if password {
            // Never returned, whatever it holds — see docs/computer-use.md.
            Some("[password field — value hidden]".to_string())
        } else {
            el.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .and_then(|p| p.CachedValue())
                .map(|b| b.to_string())
                .ok()
                .filter(|v| !v.is_empty())
                .map(|v| clip(&v))
        };
        let at = el.CachedBoundingRectangle().ok().and_then(|r| normalize_rect_centre(&r, frame));
        Node {
            depth,
            reference,
            role: role_name(control_type),
            name: clip(&name),
            value,
            automation_id: el.CachedAutomationId().map(|b| b.to_string()).unwrap_or_default(),
            enabled: el.CachedIsEnabled().map(|b| b.as_bool()).unwrap_or(true),
            focused: el.CachedHasKeyboardFocus().map(|b| b.as_bool()).unwrap_or(false),
            offscreen: el.CachedIsOffscreen().map(|b| b.as_bool()).unwrap_or(false),
            at,
        }
    }
}

fn normalize_rect_centre(r: &RECT, frame: &Bounds) -> Option<(f64, f64)> {
    if r.right <= r.left || r.bottom <= r.top || frame.width <= 0 || frame.height <= 0 {
        return None;
    }
    let cx = (r.left + r.right) as f64 / 2.0;
    let cy = (r.top + r.bottom) as f64 / 2.0;
    Some(((cx - frame.x as f64) / frame.width as f64, (cy - frame.y as f64) / frame.height as f64))
}

/// Walk a window's control view depth-first, bounded by depth, node count and
/// wall time, and remember the elements so their refs can be acted on. Returns
/// the nodes and whether any bound cut the walk short. Runs on the worker.
pub fn walk(
    w: &mut Worker,
    caller: &str,
    id: &str,
    kind: RefKind,
    limits: TreeLimits,
) -> Result<(WindowInfo, Vec<Node>, bool), String> {
    let hwnd = hwnd_from_id(id)?;
    let foreground = unsafe { GetForegroundWindow() };
    let info = describe(hwnd, foreground).ok_or_else(|| {
        format!("Window {id} is not available to agents (hidden, one of Spacron's own pop-ups, or a protected app).")
    })?;
    // When the Windows Search/Start flyout is open in front while targeting the
    // Taskbar, walk the flyout so the agent sees the Search results and "Open" button.
    let walk_hwnd = if is_taskbar(&info) && is_taskbar_flyout_pid(&info, window_pid(foreground)) {
        foreground
    } else {
        hwnd
    };
    let walk_bounds = if walk_hwnd != hwnd { frame_bounds(walk_hwnd) } else { info.bounds.clone() };

    let ui = w.ui()?;
    let cr = w.cache()?;
    let started = Instant::now();
    let deadline = Duration::from_millis(limits.time_budget_ms);
    let mut nodes = Vec::new();
    let mut elements = Vec::new();
    let mut truncated = false;

    unsafe {
        let walker = ui.ControlViewWalker().map_err(|e| e.to_string())?;
        // One round trip per element is the slow part, so ask for all children
        // of an element together, or for a large search the whole window.
        let scoped = |scope: TreeScope| {
            let request = cr.Clone()?;
            request.SetTreeScope(scope)?;
            Ok::<_, windows::core::Error>(request)
        };
        let with_children = scoped(TreeScope(TreeScope_Element.0 | TreeScope_Children.0)).map_err(|e| e.to_string())?;
        let whole = if limits.max_nodes >= WHOLE_TREE_NODES {
            scoped(TreeScope_Subtree).and_then(|all| ui.ElementFromHandleBuildCache(walk_hwnd, &all)).ok()
        } else {
            None
        };
        let fetched_whole = whole.is_some();
        let root = match whole {
            Some(root) => root,
            // A window too large or slow to give at once is read level by level.
            None => ui
                .ElementFromHandleBuildCache(walk_hwnd, &cr)
                .map_err(|e| format!("Could not read window {id} through UI Automation: {e}"))?,
        };

        // Explicit stack instead of recursion: a pathological tree must not be
        // able to overflow the worker's stack.
        let mut stack: Vec<(IUIAutomationElement, usize)> = vec![(root, 0)];
        while let Some((el, depth)) = stack.pop() {
            if nodes.len() >= limits.max_nodes || started.elapsed() > deadline {
                truncated = true;
                break;
            }
            let reference = format!("{}{}", kind.prefix(), nodes.len());
            nodes.push(node_of(&el, depth, reference, &walk_bounds));
            elements.push(el.clone());
            if depth >= limits.max_depth {
                truncated = truncated
                    || if fetched_whole { !cached_children(&el).is_empty() } else { walker.GetFirstChildElement(&el).is_ok() };
                continue;
            }
            let mut children = if fetched_whole {
                cached_children(&el)
            } else if let Ok(parent) = el.BuildUpdatedCache(&with_children) {
                cached_children(&parent)
            } else {
                let mut one_by_one = Vec::new();
                let mut child = walker.GetFirstChildElementBuildCache(&el, &cr).ok();
                while let Some(c) = child {
                    if one_by_one.len() + nodes.len() > limits.max_nodes || started.elapsed() > deadline {
                        break;
                    }
                    child = walker.GetNextSiblingElementBuildCache(&c, &cr).ok();
                    one_by_one.push(c);
                }
                one_by_one
            };
            if children.len() + nodes.len() > limits.max_nodes {
                truncated = true;
                children.truncate(limits.max_nodes + 1 - nodes.len());
            }
            // Reverse so the first child is popped first: output stays in
            // reading order.
            for c in children.into_iter().rev() {
                stack.push((c, depth + 1));
            }
        }
    }

    if w.refs.len() >= MAX_SNAPSHOTS {
        w.refs.clear();
    }
    w.refs.insert((caller.to_string(), info.id.clone(), kind), elements);
    Ok((info, nodes, truncated))
}

// ---------------------------------------------------------------------------
// Acting
// ---------------------------------------------------------------------------

pub use super::{Act, MouseButton, Point};

/// Is `pid` running elevated? A non-elevated process cannot send input to an
/// elevated one (UIPI): Windows drops it silently, so we refuse up front
/// instead of reporting a click that never happened.
fn is_elevated(pid: u32) -> Option<bool> {
    use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
    use windows::Win32::System::Threading::OpenProcessToken;
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut token = windows::Win32::Foundation::HANDLE::default();
        let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token).is_ok();
        let _ = CloseHandle(process);
        if !opened {
            return None;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elevation as *mut _ as *mut c_void),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(token);
        ok.then_some(elevation.TokenIsElevated != 0)
    }
}

fn is_taskbar(info: &WindowInfo) -> bool {
    info.title == "Taskbar" && info.process.eq_ignore_ascii_case("explorer.exe")
}

fn refuse_if_elevated(info: &WindowInfo) -> Result<(), String> {
    // Windows Search and Start flyouts are packaged AppContainer shell processes
    // (never elevated admin processes), even if OpenProcessToken returns None.
    if SHELL_FLYOUT_PROCESSES.contains(&info.process.to_ascii_lowercase().as_str()) {
        return Ok(());
    }
    let theirs = is_elevated(info.pid);
    let ours = is_elevated(std::process::id()).unwrap_or(false);
    // `None` for theirs means we could not even open its token — which is what
    // an elevated process looks like from a normal one.
    if !ours && theirs != Some(false) {
        return Err(format!(
            "\"{}\" is running as administrator, and Windows blocks input to it from Spacron. \
             Ask the user to do this step themselves.",
            info.title
        ));
    }
    Ok(())
}

fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    pid
}

/// Bring the target to the foreground, and fail rather than guess if Windows
/// will not let us: typing into whatever *did* take focus is the failure this
/// check exists to prevent. The window's own dialogs and menus count as the
/// target (see [`belongs_to_target`]).
fn ensure_foreground(info: &WindowInfo) -> Result<(), String> {
    let hwnd = hwnd_from_id(&info.id)?;
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        let owns_foreground = || belongs_to_target(GetForegroundWindow(), info);
        // The switch usually takes a few milliseconds, so look often.
        let took_foreground = || {
            for _ in 0..12 {
                std::thread::sleep(Duration::from_millis(10));
                if owns_foreground() {
                    return true;
                }
            }
            false
        };
        if owns_foreground() {
            return Ok(());
        }
        let _ = SetForegroundWindow(hwnd);
        if took_foreground() {
            return Ok(());
        }
        // Foreground lock: Windows only lets the process that owns the input
        // queue change the foreground. Joining the current foreground thread's
        // input queue for the moment of the switch makes us part of it. (The
        // usual "press ALT first" trick is not used: that ALT goes to whatever
        // app is in front, which is not the window the agent was granted, and
        // opens its menu bar.)
        let foreground_thread = GetWindowThreadProcessId(GetForegroundWindow(), None);
        let me = windows::Win32::System::Threading::GetCurrentThreadId();
        if foreground_thread != 0 && foreground_thread != me {
            let attached = windows::Win32::System::Threading::AttachThreadInput(me, foreground_thread, true).as_bool();
            let _ = BringWindowToTop(hwnd);
            let _ = SetForegroundWindow(hwnd);
            if attached {
                let _ = windows::Win32::System::Threading::AttachThreadInput(me, foreground_thread, false);
            }
            if took_foreground() {
                return Ok(());
            }
        }
    }
    Err(format!(
        "Windows would not bring \"{}\" to the front, so nothing was sent. Ask the user to click on it, then try again.",
        info.title
    ))
}

/// Clicking Search or Start on the Windows Taskbar opens the Search/Start flyout
/// (`SearchHost.exe` / `StartMenuExperienceHost.exe`), which is a separate process
/// that takes keyboard focus for typing and clicking search results.
fn is_taskbar_flyout_pid(info: &WindowInfo, pid: u32) -> bool {
    if !is_taskbar(info) {
        return false;
    }
    let image = process_image(pid).unwrap_or_default();
    let proc = image.rsplit(['\\', '/']).next().unwrap_or("").to_ascii_lowercase();
    SHELL_FLYOUT_PROCESSES.contains(&proc.as_str())
}

/// Whether `h` is the granted window, one of its own dialogs (owned by it), or
/// a popup menu of the same process. Another top-level window of the same app
/// (a second browser window, say) is NOT the target: the grant was for one
/// window.
fn belongs_to_target(h: HWND, info: &WindowInfo) -> bool {
    let Ok(target) = hwnd_from_id(&info.id) else { return false };
    if h == target {
        return true;
    }
    if is_taskbar_flyout_pid(info, window_pid(h)) {
        return true;
    }
    unsafe {
        if GetAncestor(h, GA_ROOTOWNER) == target {
            return true;
        }
        let mut class = [0u16; 16];
        let len = GetClassNameW(h, &mut class);
        let is_menu = len > 0 && String::from_utf16_lossy(&class[..len as usize]) == "#32768";
        is_menu && window_pid(h) == info.pid
    }
}

/// The top-level window a real click at (x, y) would reach. Click-through
/// windows are skipped, because a real click passes through them; that is how
/// the control indicator stays out of the way. Our OTHER windows are not
/// skipped: if Spacron itself is on top of the target, the click would land on
/// Spacron (on its permission dialog, say), and it must be refused.
fn window_at(x: i32, y: i32) -> Option<HWND> {
    unsafe {
        let mut h = GetTopWindow(None).ok()?;
        loop {
            let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
            let mut cloaked: u32 = 0;
            let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut c_void, 4);
            let mut r = RECT::default();
            if IsWindowVisible(h).as_bool()
                && cloaked == 0
                && ex & WS_EX_TRANSPARENT.0 == 0
                && GetWindowRect(h, &mut r).is_ok()
                && x >= r.left
                && x < r.right
                && y >= r.top
                && y < r.bottom
            {
                return Some(h);
            }
            h = GetWindow(h, GW_HWNDNEXT).ok()?;
        }
    }
}

fn check_hit(info: &WindowInfo, x: i32, y: i32) -> Result<(), String> {
    match window_at(x, y) {
        Some(h) if belongs_to_target(h, info) => Ok(()),
        _ => Err(format!(
            "Something else is on top of \"{}\" at that point, so the click was not sent. \
             Use desktop_focus_window, or target a ref instead of coordinates.",
            info.title
        )),
    }
}

fn to_screen(info: &WindowInfo, p: (f64, f64)) -> Result<(i32, i32), String> {
    let (x, y) = p;
    if !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y) || x.is_nan() || y.is_nan() {
        return Err("Coordinates are normalized to the window: x and y must be between 0 and 1.".into());
    }
    let b = &info.bounds;
    let px = b.x + ((x * b.width as f64).round() as i32).clamp(0, (b.width - 1).max(0));
    let py = b.y + ((y * b.height as f64).round() as i32).clamp(0, (b.height - 1).max(0));
    Ok((px, py))
}

fn send(inputs: &[INPUT]) -> Result<(), String> {
    let sent = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize != inputs.len() {
        return Err("Windows blocked the input (another program may be holding the desktop).".into());
    }
    Ok(())
}

fn key_input(vk: VIRTUAL_KEY, up: bool) -> INPUT {
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    if is_extended(vk) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    }
}

fn is_extended(vk: VIRTUAL_KEY) -> bool {
    matches!(
        vk,
        VK_LEFT | VK_RIGHT | VK_UP | VK_DOWN | VK_HOME | VK_END | VK_PRIOR | VK_NEXT | VK_INSERT | VK_DELETE
    )
}

fn unicode_input(unit: u16, up: bool) -> INPUT {
    let mut flags = KEYEVENTF_UNICODE;
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0), wScan: unit, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    }
}

fn mouse_input(x: i32, y: i32, flags: MOUSE_EVENT_FLAGS, data: i32) -> INPUT {
    unsafe {
        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
        // Absolute coordinates are 0..65535 across the whole virtual desktop.
        let ax = (((x - vx) as f64 + 0.5) * 65535.0 / vw as f64).round() as i32;
        let ay = (((y - vy) as f64 + 0.5) * 65535.0 / vh as f64).round() as i32;
        INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: ax,
                    dy: ay,
                    mouseData: data as u32,
                    dwFlags: flags | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }
}

/// Smoothly glide the real Windows cursor from its current position to `(tx, ty)`
/// along a quick, natural cubic ease-out arc (like a human hand taking over the
/// mouse). Stops immediately if permission is withdrawn or the user moves the
/// mouse themselves.
fn glide_cursor(tx: i32, ty: i32, allowed: &dyn Fn() -> bool) -> Result<(), String> {
    let mut cur = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut cur);
    }
    let dx = (tx - cur.x) as f64;
    let dy = (ty - cur.y) as f64;
    let dist = dx.hypot(dy);
    if dist < 4.0 {
        return send(&[mouse_input(tx, ty, MOUSEEVENTF_MOVE, 0)]);
    }
    // Slow enough to follow on screen (and on a recording): short hops ~220 ms,
    // cross-screen moves ~550 ms.
    let total_ms = (dist * 0.35).clamp(220.0, 550.0);
    let steps = (total_ms / 14.0).round().clamp(10.0, 40.0) as usize;
    let step_dur = Duration::from_millis((total_ms / steps as f64).round().max(6.0) as u64);
    // Subtle perpendicular arc so the pointer glides like a person rather than a laser.
    let bend = (dist * 0.035).min(16.0) * if (tx + ty) % 2 == 0 { 1.0 } else { -1.0 };
    let nx = -dy / dist;
    let ny = dx / dist;
    for i in 1..=steps {
        if !allowed() {
            return Err("Permission to control this window was withdrawn, so nothing was sent.".into());
        }
        if ms_since_real_input().is_some_and(|ms| ms < TYPE_USER_QUIET_MS) {
            return Err("The user is using the mouse or keyboard, so the pointer movement stopped.".into());
        }
        let t = i as f64 / steps as f64;
        let ease = 1.0 - (1.0 - t).powi(3);
        let arc = (std::f64::consts::PI * t).sin() * bend;
        let x = (cur.x as f64 + dx * ease + nx * arc).round() as i32;
        let y = (cur.y as f64 + dy * ease + ny * arc).round() as i32;
        send(&[mouse_input(x, y, MOUSEEVENTF_MOVE, 0)])?;
        if i < steps {
            std::thread::sleep(step_dur);
        }
    }
    Ok(())
}

fn click_at(x: i32, y: i32, button: MouseButton, double: bool) -> Result<(), String> {
    let (down, up) = match button {
        MouseButton::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        MouseButton::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        MouseButton::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
    };
    // A beat on the target so the click is seen as a separate step.
    std::thread::sleep(Duration::from_millis(120));
    let mut inputs = vec![mouse_input(x, y, MOUSEEVENTF_MOVE, 0)];
    for _ in 0..if double { 2 } else { 1 } {
        inputs.push(mouse_input(x, y, down, 0));
        inputs.push(mouse_input(x, y, up, 0));
    }
    send(&inputs)
}

/// Parse `ctrl+shift+s`, `enter`, `f5`, `a`. Refuses combinations that would
/// take input out of the granted window (the Windows key, Alt+Tab, Ctrl+Esc)
/// or reach system surfaces (Ctrl+Alt+Del, Ctrl+Shift+Esc), and the kill
/// switch itself.
pub fn parse_keys(combo: &str) -> Result<Vec<VIRTUAL_KEY>, String> {
    let parts: Vec<String> = combo
        .split('+')
        .map(|p| p.trim().to_ascii_lowercase())
        .filter(|p| !p.is_empty())
        .collect();
    if parts.is_empty() {
        return Err("desktop_key needs 'keys', e.g. \"enter\" or \"ctrl+s\".".into());
    }
    let mut keys = Vec::new();
    for p in &parts {
        let vk = match p.as_str() {
            "ctrl" | "control" => VK_CONTROL,
            "shift" => VK_SHIFT,
            "alt" => VK_MENU,
            "win" | "windows" | "meta" | "super" | "cmd" => {
                return Err("The Windows key is not allowed: it opens things outside the granted window.".into())
            }
            "enter" | "return" => VK_RETURN,
            "tab" => VK_TAB,
            "esc" | "escape" => VK_ESCAPE,
            "space" => VK_SPACE,
            "backspace" => VK_BACK,
            "delete" | "del" => VK_DELETE,
            "insert" | "ins" => VK_INSERT,
            "home" => VK_HOME,
            "end" => VK_END,
            "pageup" | "pgup" => VK_PRIOR,
            "pagedown" | "pgdn" => VK_NEXT,
            "up" => VK_UP,
            "down" => VK_DOWN,
            "left" => VK_LEFT,
            "right" => VK_RIGHT,
            "f1" => VK_F1,
            "f2" => VK_F2,
            "f3" => VK_F3,
            "f4" => VK_F4,
            "f5" => VK_F5,
            "f6" => VK_F6,
            "f7" => VK_F7,
            "f8" => VK_F8,
            "f9" => VK_F9,
            "f10" => VK_F10,
            "f11" => VK_F11,
            "f12" => VK_F12,
            s if s.len() == 1 && s.as_bytes()[0].is_ascii_alphanumeric() => {
                VIRTUAL_KEY(s.as_bytes()[0].to_ascii_uppercase() as u16)
            }
            other => return Err(format!("Unknown key '{other}'.")),
        };
        keys.push(vk);
    }
    let has = |vk: VIRTUAL_KEY| keys.contains(&vk);
    let blocked = (has(VK_MENU) && has(VK_TAB))
        || (has(VK_CONTROL) && has(VK_ESCAPE))
        || (has(VK_CONTROL) && has(VK_MENU) && has(VK_DELETE))
        || (has(VK_MENU) && has(VK_ESCAPE))
        || (has(VK_MENU) && has(VK_F4));
    if blocked {
        return Err(format!(
            "'{combo}' is not allowed: it switches away from, closes, or escapes the granted window, or is the stop shortcut."
        ));
    }
    // Paste would put whatever is on the user's clipboard (possibly a password)
    // into an app the agent controls.
    let paste = (has(VK_CONTROL) && has(VIRTUAL_KEY(b'V' as u16))) || (has(VK_SHIFT) && has(VK_INSERT));
    if paste {
        return Err("Pasting is not allowed: the clipboard may hold something private. Use desktop_type with the text instead.".into());
    }
    Ok(keys)
}

/// Where a pointer action lands: a ref's centre, a normalized point, or the
/// middle of the window.
fn resolve_point(w: &Worker, caller: &str, info: &WindowInfo, p: &Point) -> Result<(i32, i32), String> {
    match p {
        Point::Ref(r) => {
            let el = w.element(caller, &info.id, r)?;
            check_element_owner(&el, info)?;
            let rect = unsafe { el.CurrentBoundingRectangle() }.map_err(stale)?;
            if rect.right <= rect.left || rect.bottom <= rect.top {
                return Err(format!("{r} has no on-screen area (it may be scrolled out of view)."));
            }
            Ok(((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2))
        }
        Point::At(x, y) => to_screen(info, (*x, *y)),
        Point::Centre => to_screen(info, (0.5, 0.5)),
    }
}

fn stale(e: windows::core::Error) -> String {
    format!("That element is no longer available ({e}). Read the window again.")
}

/// A ref must still belong to the granted window's process. Elements can be
/// re-parented or recycled; acting on one that moved to another app would be
/// acting outside the grant.
fn is_webview2_pid(pid: u32) -> bool {
    let image = process_image(pid).unwrap_or_default();
    let proc = image.rsplit(['\\', '/']).next().unwrap_or("");
    proc.eq_ignore_ascii_case("msedgewebview2.exe")
}

fn check_element_owner(el: &IUIAutomationElement, info: &WindowInfo) -> Result<(), String> {
    let pid = unsafe { el.CurrentProcessId() }.map_err(stale)? as u32;
    if pid == info.pid || is_taskbar_flyout_pid(info, pid) {
        return Ok(());
    }
    // Windows 11 Search (`SearchHost.exe`) and other WebView2 apps render their
    // results/buttons in a child `msedgewebview2.exe` process. Allow it only when
    // the element's on-screen centre actually hits the granted window/flyout.
    if is_webview2_pid(pid) {
        if let Ok(rect) = unsafe { el.CurrentBoundingRectangle() } {
            if rect.right > rect.left && rect.bottom > rect.top {
                let cx = (rect.left + rect.right) / 2;
                let cy = (rect.top + rect.bottom) / 2;
                if window_at(cx, cy).is_some_and(|h| belongs_to_target(h, info)) {
                    return Ok(());
                }
            }
        }
    }
    Err("That element no longer belongs to the granted window.".into())
}

/// Keystrokes go wherever keyboard focus is. Right before sending any, make
/// sure that is inside the granted window and not a password field.
fn check_focus(w: &mut Worker, info: &WindowInfo) -> Result<(), String> {
    let ui = w.ui()?;
    if let Ok(focused) = unsafe { ui.GetFocusedElement() } {
        if is_password(&focused) {
            return Err("Keyboard focus is in a password field. Agents may not type into password fields.".into());
        }
        let pid = unsafe { focused.CurrentProcessId() }.unwrap_or(0) as u32;
        if pid != info.pid && !is_taskbar_flyout_pid(info, pid) && !is_webview2_pid(pid) {
            return Err("Keyboard focus is not in the granted window, so nothing was sent.".into());
        }
        check_own_app(w, info, &focused)?;
    } else if is_own_app(info) {
        return Err("Could not tell where the keyboard focus is in Spacron, so nothing was sent.".into());
    }
    if !belongs_to_target(unsafe { GetForegroundWindow() }, info) {
        return Err("The granted window lost the foreground, so nothing was sent.".into());
    }
    Ok(())
}

/// What an agent may not touch in Spacron itself: anything the app marks with
/// the `user-only` class (permission questions, access settings, keys) and its
/// terminals, where other agents ask their own permission questions.
/// `agent-ok` takes a control inside such an area out of it again.
fn own_app_rule(class_name: &str) -> Option<bool> {
    let classes: Vec<&str> = class_name.split_whitespace().collect();
    if classes.contains(&"agent-ok") {
        return Some(true);
    }
    classes.iter().any(|c| *c == "user-only" || *c == "xterm" || c.starts_with("xterm-")).then_some(false)
}

const USER_ONLY: &str = "This part of Spacron is for the user alone: permission questions, access settings, \
     keys and terminals. Nothing was sent. The rest of Spacron's window can be used; ask the user to do this step.";

/// Spacron's own window may be used like any other app, except where that would
/// let an agent answer its own permission question or widen its own access.
/// Anything that cannot be checked is refused.
fn check_own_app(w: &mut Worker, info: &WindowInfo, el: &IUIAutomationElement) -> Result<(), String> {
    if !is_own_app(info) {
        return Ok(());
    }
    let unsure = || "Could not check which part of Spacron that is, so nothing was sent. Read the window again.".to_string();
    let target = hwnd_from_id(&info.id)?;
    unsafe {
        let walker = w.ui()?.RawViewWalker().map_err(|_| unsure())?;
        let mut el = el.clone();
        for _ in 0..200 {
            match own_app_rule(&el.CurrentClassName().map_err(|_| unsure())?.to_string()) {
                Some(true) => return Ok(()),
                Some(false) => return Err(USER_ONLY.into()),
                None => {}
            }
            if el.CurrentNativeWindowHandle().is_ok_and(|h| h == target) {
                return Ok(());
            }
            el = walker.GetParentElement(&el).map_err(|_| unsure())?;
        }
    }
    Err(unsure())
}

/// [`check_own_app`] for whatever is at a point on the screen.
fn check_own_app_at(w: &mut Worker, info: &WindowInfo, x: i32, y: i32) -> Result<(), String> {
    if !is_own_app(info) {
        return Ok(());
    }
    let el = unsafe { w.ui()?.ElementFromPoint(POINT { x, y }) }.map_err(stale)?;
    check_own_app(w, info, &el)
}

/// Whether a key is a digit on its own. Outside a text field Spacron takes
/// those as the answer to a permission question.
fn is_plain_digit(vks: &[VIRTUAL_KEY]) -> bool {
    matches!(vks, [vk] if (0x30..=0x39).contains(&vk.0) || (0x60..=0x69).contains(&vk.0))
}

fn check_own_app_digits(w: &mut Worker, info: &WindowInfo) -> Result<(), String> {
    if !is_own_app(info) {
        return Ok(());
    }
    let in_field = focused(w).is_some_and(|el| {
        matches!(unsafe { el.CurrentControlType() }, Ok(t) if t == UIA_EditControlTypeId || t == UIA_ComboBoxControlTypeId)
    });
    if in_field { Ok(()) } else { Err("Click a text field in Spacron first; nothing was typed.".into()) }
}

/// Chat commands that change what an agent may do, also half typed: the chat's
/// menu completes them.
fn changes_access(text: &str) -> bool {
    text.to_lowercase().split_whitespace().any(|word| {
        word.len() > 1 && word.starts_with('/')
            && ["/permissions", "/access"].iter().any(|c| c.starts_with(word) || word.starts_with(c))
    })
}

/// Refuses keys that would type or send one of those commands in Spacron,
/// judging the field as it would read with `adding` at its end.
fn check_own_app_command(w: &mut Worker, info: &WindowInfo, adding: &str) -> Result<(), String> {
    if !is_own_app(info) {
        return Ok(());
    }
    let written = focused(w)
        .and_then(|el| unsafe { el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }.ok())
        .and_then(|vp| unsafe { vp.CurrentValue() }.ok())
        .map(|v| v.to_string())
        .unwrap_or_default();
    // With only a slash written, keys pick from the menu of commands.
    let picking = adding.is_empty() && written.trim() == "/";
    if picking || changes_access(adding) || changes_access(&format!("{written}{adding}")) { Err(USER_ONLY.into()) } else { Ok(()) }
}

fn is_password(el: &IUIAutomationElement) -> bool {
    unsafe { el.CurrentIsPassword() }.map(|b| b.as_bool()).unwrap_or(true)
}

fn focused(w: &mut Worker) -> Option<IUIAutomationElement> {
    let ui = w.ui().ok()?;
    unsafe { ui.GetFocusedElement() }.ok()
}

fn read_target_info(el: &IUIAutomationElement) -> TargetInfo {
    unsafe {
        let control_type = el.CurrentControlType().map(|c| c.0).unwrap_or(0);
        let name = el.CurrentName().map(|b| b.to_string()).unwrap_or_default();
        let automation_id = el.CurrentAutomationId().map(|b| b.to_string()).unwrap_or_default();
        TargetInfo {
            role: role_name(control_type).to_string(),
            name: clip(&name),
            automation_id: clip(&automation_id),
            ..Default::default()
        }
    }
}

/// Inspect the control targeted by `action` (or the focused control for key
/// presses). Best-effort: returns `None` if the element cannot be read.
pub fn inspect_action_target(
    w: &mut Worker,
    caller: &str,
    info: &WindowInfo,
    action: &Act,
) -> Option<TargetInfo> {
    let hwnd = hwnd_from_id(&info.id).ok()?;
    let fresh = describe(hwnd, unsafe { GetForegroundWindow() }).filter(|f| f.pid == info.pid)?;
    let el = match action {
        Act::Click { at: Point::Ref(r), .. } | Act::Type { at: Some(r), .. } => w.element(caller, &fresh.id, r).ok()?,
        Act::Click { at: Point::At(x, y), .. } => {
            let (px, py) = to_screen(&fresh, (*x, *y)).ok()?;
            let ui = w.ui().ok()?;
            unsafe { ui.ElementFromPoint(POINT { x: px, y: py }) }.ok()?
        }
        Act::Key { .. } | Act::Type { at: None, .. } => focused(w)?,
        _ => return None,
    };
    check_element_owner(&el, &fresh).ok()?;
    let mut target = read_target_info(&el);
    if matches!(action, Act::Click { .. }) && payments::is_inner_role(&target.role) {
        target = clickable_around(w, &el).unwrap_or(target);
    }
    if payments::wants_page(&fresh, action, &target) {
        target.page = read_page(w, hwnd);
    }
    Some(target)
}

/// The button or link that the text or picture `el` is part of.
fn clickable_around(w: &mut Worker, el: &IUIAutomationElement) -> Option<TargetInfo> {
    let walker = unsafe { w.ui().ok()?.ControlViewWalker() }.ok()?;
    let mut at = el.clone();
    for _ in 0..4 {
        at = unsafe { walker.GetParentElement(&at) }.ok()?;
        let info = read_target_info(&at);
        if payments::is_clickable_role(&info.role) {
            return Some(info);
        }
        if !payments::is_inner_role(&info.role) {
            return None;
        }
    }
    None
}

/// What a browser window's page takes: its text boxes and its address. One
/// round trip for all of them.
fn read_page(w: &mut Worker, hwnd: HWND) -> payments::Page {
    let mut read = || -> Result<payments::Page, String> {
        let ui = w.ui()?;
        let request = w.cache()?;
        unsafe {
            let is = |kind: UIA_CONTROLTYPE_ID| ui.CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(kind.0));
            let found = (|| {
                let boxes = ui.CreateOrCondition(&is(UIA_EditControlTypeId)?, &is(UIA_DocumentControlTypeId)?)?;
                ui.ElementFromHandle(hwnd)?.FindAllBuildCache(TreeScope_Descendants, &boxes, &request)
            })()
            .map_err(|e: windows::core::Error| e.to_string())?;
            let mut fields = Vec::new();
            let mut url = None;
            for i in 0..found.Length().unwrap_or(0) {
                let Ok(el) = found.GetElement(i) else { continue };
                if el.CachedControlType().is_ok_and(|c| c == UIA_DocumentControlTypeId) {
                    // The outermost document comes first; its value is the address.
                    if url.is_none() {
                        url = el.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).ok()
                            .and_then(|v| v.CachedValue().ok())
                            .map(|v| v.to_string())
                            .filter(|v| v.contains("://"));
                    }
                    continue;
                }
                fields.push(payments::PageField {
                    name: el.CachedName().map(|n| n.to_string()).unwrap_or_default(),
                    id: el.CachedAutomationId().map(|n| n.to_string()).unwrap_or_default(),
                });
            }
            Ok(payments::page_from(&fields, url.as_deref()))
        }
    };
    read().unwrap_or_default()
}

/// Normalized `(cx, cy, width, height)` of an element ref within its window,
/// for drawing circles/boxes right around controls (`desktop_annotate`).
pub fn element_box(w: &mut Worker, caller: &str, info: &WindowInfo, r: &str) -> Result<(f64, f64, f64, f64), String> {
    let hwnd = hwnd_from_id(&info.id)?;
    let fresh = describe(hwnd, unsafe { GetForegroundWindow() })
        .filter(|f| f.pid == info.pid)
        .ok_or_else(|| "The window is no longer available.".to_string())?;
    let el = w.element(caller, &fresh.id, r)?;
    check_element_owner(&el, &fresh)?;
    let rect = unsafe { el.CurrentBoundingRectangle() }.map_err(stale)?;
    if rect.right <= rect.left || rect.bottom <= rect.top || fresh.bounds.width <= 0 || fresh.bounds.height <= 0 {
        return Err(format!("{r} has no on-screen area (it may be scrolled out of view)."));
    }
    let b = &fresh.bounds;
    let cx = (((rect.left + rect.right) as f64 / 2.0) - b.x as f64) / b.width as f64;
    let cy = (((rect.top + rect.bottom) as f64 / 2.0) - b.y as f64) / b.height as f64;
    let width = ((rect.right - rect.left) as f64 / b.width as f64).clamp(0.01, 1.0);
    let height = ((rect.bottom - rect.top) as f64 / b.height as f64).clamp(0.01, 1.0);
    Ok((cx.clamp(0.0, 1.0), cy.clamp(0.0, 1.0), width, height))
}

/// The middle of the control with the keyboard focus, or of the window when the
/// focus is elsewhere or cannot be read.
fn focus_spot(w: &mut Worker, info: &WindowInfo) -> (i32, i32) {
    let b = &info.bounds;
    focused(w)
        .filter(|el| unsafe { el.CurrentProcessId() }.is_ok_and(|pid| pid as u32 == info.pid))
        .and_then(|el| unsafe { el.CurrentBoundingRectangle() }.ok())
        .filter(|r| r.right > r.left && r.bottom > r.top)
        .map(|r| ((r.left + r.right) / 2, (r.top + r.bottom) / 2))
        .filter(|(x, y)| (b.x..b.x + b.width).contains(x) && (b.y..b.y + b.height).contains(y))
        .unwrap_or((b.x + b.width / 2, b.y + b.height / 2))
}

/// Where the agent's cursor should be drawn for `action` (see `Indicator`), and
/// where the window is now. Only looks; the act checks everything again itself.
pub fn pointer_spots(
    w: &mut Worker,
    caller: &str,
    info: &WindowInfo,
    action: &Act,
) -> Result<(Bounds, Vec<(f64, f64)>), String> {
    let hwnd = hwnd_from_id(&info.id)?;
    let fresh = describe(hwnd, unsafe { GetForegroundWindow() })
        .filter(|f| f.pid == info.pid)
        .ok_or_else(|| "The window is no longer available.".to_string())?;
    let info = &fresh;
    let points = match action {
        Act::Click { at, .. } | Act::Scroll { at, .. } => vec![resolve_point(w, caller, info, at)?],
        Act::Drag { from, to } => vec![resolve_point(w, caller, info, from)?, resolve_point(w, caller, info, to)?],
        Act::Type { at: Some(r), .. } => vec![resolve_point(w, caller, info, &Point::Ref(r.clone()))?],
        Act::Focus | Act::Type { at: None, .. } | Act::Key { .. } => vec![focus_spot(w, info)],
    };
    let b = &info.bounds;
    let fraction = |p: i32, start: i32, size: i32| (f64::from(p - start) / f64::from(size.max(1))).clamp(0.0, 1.0);
    let spots = points.into_iter().map(|(x, y)| (fraction(x, b.x, b.width), fraction(y, b.y, b.height))).collect();
    Ok((b.clone(), spots))
}

/// How long typing waits for the user to stop using the mouse or keyboard.
const TYPE_USER_WAIT: Duration = Duration::from_secs(10);
/// The user counts as busy for this long after their last input.
const TYPE_USER_QUIET_MS: u64 = 500;

/// The key presses for one letter.
fn letter_inputs(letter: char) -> Vec<INPUT> {
    let key = |vk| vec![key_input(vk, false), key_input(vk, true)];
    match letter {
        // Newlines and tabs as real keys: many controls ignore them as Unicode
        // input.
        '\n' => key(VK_RETURN),
        '\r' => Vec::new(),
        '\t' => key(VK_TAB),
        c => c
            .encode_utf16(&mut [0; 2])
            .iter()
            .flat_map(|u| [unicode_input(*u, false), unicode_input(*u, true)])
            .collect(),
    }
}

/// Type `text` letter by letter. This takes seconds, so between letters it keeps
/// checking what the act checked once: permission, foreground, and focus. It
/// waits while the user is using the computer, so their keys do not mix in.
fn type_letters(w: &mut Worker, info: &WindowInfo, text: &str, allowed: &dyn Fn() -> bool) -> Result<(), String> {
    let letters: Vec<char> = text.chars().collect();
    let (per_step, step_ms) = super::typing_pace(letters.len());
    let mut field = focused(w);
    let mut waited = Duration::ZERO;
    let mut typed = 0;
    for (i, step) in letters.chunks(per_step).enumerate() {
        let stopped = |why: &str| format!("Stopped after typing {typed} of {} characters: {why}", letters.len());
        let mut user_was_busy = false;
        loop {
            if !allowed() {
                return Err(stopped("permission to control this window was withdrawn."));
            }
            if !ms_since_real_input().is_some_and(|ms| ms < TYPE_USER_QUIET_MS) {
                break;
            }
            user_was_busy = true;
            if waited >= TYPE_USER_WAIT {
                return Err(stopped("the user is using the computer."));
            }
            std::thread::sleep(Duration::from_millis(50));
            waited += Duration::from_millis(50);
        }
        if !belongs_to_target(unsafe { GetForegroundWindow() }, info) {
            return Err(stopped("the window lost the foreground."));
        }
        // Enter and Tab can move the focus themselves; the user can too.
        let after_key = i > 0 && letters[typed - per_step..typed].iter().any(|c| matches!(c, '\n' | '\t'));
        if after_key || user_was_busy || i % 10 == 9 {
            check_focus(w, info).map_err(|e| stopped(&e))?;
            let now = focused(w);
            if user_was_busy && !after_key {
                if let (Some(a), Some(b)) = (&field, &now) {
                    let same = unsafe { w.ui()?.CompareElements(a, b) }.map(|s| s.as_bool()).unwrap_or(true);
                    if !same {
                        return Err(stopped("the user moved to another field."));
                    }
                }
            }
            field = now;
        }
        let inputs: Vec<INPUT> = step.iter().flat_map(|c| letter_inputs(*c)).collect();
        if !inputs.is_empty() {
            send(&inputs).map_err(|e| stopped(&e))?;
        }
        typed += step.len();
        if typed < letters.len() {
            // Uneven, as a hand is: 60% to 140% of the pace.
            let uneven = 60 + (i as u64 * 37) % 81;
            std::thread::sleep(Duration::from_micros(step_ms * uneven * 10));
        }
    }
    Ok(())
}

/// Carry out one act. Runs on the worker, so acts are strictly sequential.
/// Returns a one-line description of what happened, for the agent and the log.
pub fn act(
    w: &mut Worker,
    caller: &str,
    info: &WindowInfo,
    action: &Act,
    allowed: &dyn Fn() -> bool,
) -> Result<String, String> {
    // Re-describe: the window may have moved, closed, or changed hands since the
    // grant check read it.
    let hwnd = hwnd_from_id(&info.id)?;
    let fresh = describe(hwnd, unsafe { GetForegroundWindow() })
        .ok_or_else(|| "The window is no longer available.".to_string())?;
    if fresh.pid != info.pid {
        return Err("The window now belongs to a different process; nothing was sent.".into());
    }
    let info = &fresh;

    match action {
        Act::Focus => {
            refuse_if_elevated(info)?;
            ensure_foreground(info)?;
            Ok(format!("\"{}\" is now in front.", info.title))
        }

        Act::Click { at, button, double } => {
            // Prefer moving the real mouse cursor smoothly and clicking visibly
            // (OpenAI Computer Use style); fall back to UIA pattern invoke only
            // when the element has no clickable on-screen area.
            let visual = (|| -> Result<String, String> {
                refuse_if_elevated(info)?;
                let (x, y) = resolve_point(w, caller, info, at)?;
                // The Windows Taskbar is always-on-top (WS_EX_TOPMOST) and Windows
                // often refuses SetForegroundWindow on it; check_hit already guarantees
                // nothing is covering the click spot.
                if !is_taskbar(info) {
                    ensure_foreground(info)?;
                }
                check_hit(info, x, y)?;
                check_own_app_at(w, info, x, y)?;
                glide_cursor(x, y, allowed)?;
                click_at(x, y, *button, *double)?;
                Ok(format!(
                    "{} {}-clicked at {}.",
                    if *double { "Double" } else { "Single" },
                    button.name(),
                    describe_point(at)
                ))
            })();
            match visual {
                Ok(msg) => Ok(msg),
                Err(err) => {
                    eprintln!("[desktop] visual click on \"{}\" failed, trying the element's own action: {err}", info.title);
                    if let (Point::Ref(r), MouseButton::Left, false) = (at, button, double) {
                        let el = w.element(caller, &info.id, r)?;
                        check_element_owner(&el, info)?;
                        check_own_app(w, info, &el)?;
                        if let Some(done) = invoke_by_pattern(&el)? {
                            return Ok(format!("{done} {r}."));
                        }
                    }
                    Err(err)
                }
            }
        }

        Act::Type { at, text, replace } => {
            if is_own_app(info) && changes_access(text) {
                return Err(USER_ONLY.into());
            }
            if let Some(r) = at {
                let el = w.element(caller, &info.id, r)?;
                check_element_owner(&el, info)?;
                check_own_app(w, info, &el)?;
                if is_password(&el) {
                    return Err("That is a password field. Agents may not type into password fields.".into());
                }
                let settable = if *replace {
                    unsafe { el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }
                        .ok()
                        .filter(|vp| !unsafe { vp.CurrentIsReadOnly() }.map(|b| b.as_bool()).unwrap_or(true))
                } else {
                    None
                };
                // Visually glide the cursor to the field and click it to focus,
                // falling back to UIA SetFocus if clicking does not take focus.
                let clicked_focus = refuse_if_elevated(info)
                    .and_then(|()| {
                        let (x, y) = resolve_point(w, caller, info, &Point::Ref(r.clone()))?;
                        ensure_foreground(info)?;
                        check_hit(info, x, y)?;
                        check_own_app_at(w, info, x, y)?;
                        glide_cursor(x, y, allowed)?;
                        click_at(x, y, MouseButton::Left, false)?;
                        std::thread::sleep(Duration::from_millis(25));
                        check_focus(w, info)
                    });
                let ready = clicked_focus.or_else(|_| {
                    refuse_if_elevated(info).and_then(|()| ensure_foreground(info)).and_then(|()| {
                        unsafe { el.SetFocus() }.map_err(stale)?;
                        std::thread::sleep(Duration::from_millis(30));
                        check_focus(w, info)
                    })
                });
                if let Some(vp) = settable {
                    let set = |value: &str| unsafe { vp.SetValue(&windows::core::BSTR::from(value)) };
                    let is_text = matches!(
                        unsafe { el.CurrentControlType() },
                        Ok(t) if t == UIA_EditControlTypeId || t == UIA_DocumentControlTypeId
                    );
                    // A slider or list has no letters to type, and a field that
                    // cannot take the keyboard can still be given its value.
                    if !is_text || ready.is_err() {
                        set(text).map_err(stale)?;
                        return Ok(format!("Set the value of {r} ({} characters).", text.chars().count()));
                    }
                    if set("").is_ok() {
                        type_letters(w, info, text, allowed)?;
                        return Ok(format!("Replaced the text of {r} ({} characters).", text.chars().count()));
                    }
                }
                ready?;
            } else {
                refuse_if_elevated(info)?;
                ensure_foreground(info)?;
            }
            // Whatever has focus now is where the keystrokes go; check it again.
            check_focus(w, info)?;
            check_own_app_digits(w, info)?;
            check_own_app_command(w, info, if *replace { "" } else { text })?;
            if *replace {
                send(&[
                    key_input(VK_CONTROL, false),
                    key_input(VIRTUAL_KEY(b'A' as u16), false),
                    key_input(VIRTUAL_KEY(b'A' as u16), true),
                    key_input(VK_CONTROL, true),
                ])?;
            }
            type_letters(w, info, text, allowed)?;
            Ok(format!("Typed {} characters.", text.chars().count()))
        }

        Act::Key { keys } => {
            let vks = parse_keys(keys)?;
            refuse_if_elevated(info)?;
            ensure_foreground(info)?;
            check_focus(w, info)?;
            if is_plain_digit(&vks) {
                check_own_app_digits(w, info)?;
            }
            // Deleting and cancelling stay possible, or the field could not be emptied.
            if !vks.iter().any(|vk| matches!(*vk, VK_BACK | VK_DELETE | VK_ESCAPE | VK_CONTROL)) || vks.contains(&VK_RETURN) {
                check_own_app_command(w, info, "")?;
            }
            let mut inputs: Vec<INPUT> = vks.iter().map(|vk| key_input(*vk, false)).collect();
            inputs.extend(vks.iter().rev().map(|vk| key_input(*vk, true)));
            send(&inputs)?;
            Ok(format!("Pressed {keys}."))
        }

        Act::Scroll { at, dx, dy } => {
            if let Point::Ref(r) = at {
                let el = w.element(caller, &info.id, r)?;
                check_element_owner(&el, info)?;
                if let Ok(sp) = unsafe { el.GetCurrentPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId) } {
                    let step = |d: i32| {
                        if d > 0 {
                            ScrollAmount_SmallIncrement
                        } else if d < 0 {
                            ScrollAmount_SmallDecrement
                        } else {
                            ScrollAmount_NoAmount
                        }
                    };
                    for i in 0..dx.abs().max(dy.abs()) {
                        let h = if i < dx.abs() { step(*dx) } else { ScrollAmount_NoAmount };
                        let v = if i < dy.abs() { step(*dy) } else { ScrollAmount_NoAmount };
                        unsafe { sp.Scroll(h, v) }.map_err(stale)?;
                    }
                    return Ok(format!("Scrolled {r} by {dx},{dy} steps."));
                }
            }
            refuse_if_elevated(info)?;
            let (x, y) = resolve_point(w, caller, info, at)?;
            ensure_foreground(info)?;
            check_hit(info, x, y)?;
            glide_cursor(x, y, allowed)?;
            let mut inputs = vec![mouse_input(x, y, MOUSEEVENTF_MOVE, 0)];
            // Positive dy scrolls down, like the page moving under the finger;
            // the wheel's positive direction is away from the user (up).
            if *dy != 0 {
                inputs.push(mouse_input(x, y, MOUSEEVENTF_WHEEL, -dy * 120));
            }
            if *dx != 0 {
                inputs.push(mouse_input(x, y, MOUSEEVENTF_HWHEEL, dx * 120));
            }
            send(&inputs)?;
            Ok(format!("Scrolled at {} by {dx},{dy} notches.", describe_point(at)))
        }

        Act::Drag { from, to } => {
            refuse_if_elevated(info)?;
            let (x1, y1) = resolve_point(w, caller, info, from)?;
            let (x2, y2) = resolve_point(w, caller, info, to)?;
            ensure_foreground(info)?;
            check_hit(info, x1, y1)?;
            check_hit(info, x2, y2)?;
            check_own_app_at(w, info, x1, y1)?;
            check_own_app_at(w, info, x2, y2)?;
            glide_cursor(x1, y1, allowed)?;
            send(&[mouse_input(x1, y1, MOUSEEVENTF_LEFTDOWN, 0)])?;
            // Smoothly drag along intermediate points so apps recognise the drag naturally.
            let drag_res = glide_cursor(x2, y2, allowed);
            let _ = send(&[mouse_input(x2, y2, MOUSEEVENTF_LEFTUP, 0)]);
            drag_res?;
            Ok(format!("Dragged from {} to {}.", describe_point(from), describe_point(to)))
        }
    }
}

fn describe_point(p: &Point) -> String {
    match p {
        Point::Ref(r) => r.clone(),
        Point::At(x, y) => format!("({x:.3}, {y:.3})"),
        Point::Centre => "the window centre".into(),
    }
}

/// Click an element through its automation pattern, when it has one that means
/// "activate". `Ok(None)` means none applies and a real click is needed.
fn invoke_by_pattern(el: &IUIAutomationElement) -> Result<Option<&'static str>, String> {
    unsafe {
        if let Ok(p) = el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
            // A button that opens a modal dialog can hold Invoke until the
            // transaction timeout; the click has still happened.
            return match p.Invoke() {
                Ok(()) => Ok(Some("Invoked")),
                Err(e) if e.code() == windows::Win32::Foundation::E_FAIL => Ok(Some("Invoked (the app is slow to respond; it may have opened a dialog)")),
                Err(e) => Err(stale(e)),
            };
        }
        if let Ok(p) = el.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) {
            p.Toggle().map_err(stale)?;
            return Ok(Some("Toggled"));
        }
        if let Ok(p) = el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId) {
            p.Select().map_err(stale)?;
            return Ok(Some("Selected"));
        }
        if let Ok(p) = el.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId) {
            let state = p.CurrentExpandCollapseState().map_err(stale)?;
            if state == ExpandCollapseState_Collapsed {
                p.Expand().map_err(stale)?;
                return Ok(Some("Expanded"));
            }
            p.Collapse().map_err(stale)?;
            return Ok(Some("Collapsed"));
        }
    }
    Ok(None)
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

/// Capture one window's own pixels (not the screen region it covers, which
/// would include whatever other app is lying on top of it), cropped to the
/// same frame rectangle that normalized coordinates are measured against — so
/// a point picked from the screenshot is the point a click lands on.
pub fn capture(id: &str) -> Result<(WindowInfo, image::RgbaImage), String> {
    capture_described(window(id)?)
}

/// Capture for the user's own SnapShot. Unlike `capture`, Spacron's window is allowed.
pub fn capture_snapshot(id: &str) -> Result<(WindowInfo, image::RgbaImage), String> {
    let info = {
        let _scope = ThreadScope::enter();
        describe_for(hwnd_from_id(id)?, unsafe { GetForegroundWindow() }, Viewer::UserSnapshot)
            .ok_or_else(|| "That window closed before it could be captured.".to_string())?
    };
    capture_described(info)
}

fn capture_described(info: WindowInfo) -> Result<(WindowInfo, image::RgbaImage), String> {
    let id = info.id.clone();
    if info.minimized {
        return Err(format!("Window {id} is minimised, so there is nothing to capture."));
    }
    let _scope = ThreadScope::enter();
    let wanted: u32 = info
        .id
        .parse::<isize>()
        .map(|v| v as u32)
        .map_err(|_| "bad window id".to_string())?;
    let windows = xcap::Window::all().map_err(|e| format!("Could not list windows for capture: {e}"))?;
    let (origin, img) = if let Some(target) = windows.into_iter().find(|w| w.id().map(|v| v == wanted).unwrap_or(false)) {
        let origin = (target.x().unwrap_or(info.bounds.x), target.y().unwrap_or(info.bounds.y));
        let img = target.capture_image().map_err(|e| format!("Could not capture window {id}: {e}"))?;
        (origin, img)
    } else {
        // Shell windows like Taskbar and Desktop are not in `Window::all()`: capture the monitor and crop below.
        let cx = info.bounds.x + info.bounds.width / 2;
        let cy = info.bounds.y + info.bounds.height / 2;
        let monitor = xcap::Monitor::from_point(cx, cy)
            .map_err(|e| format!("Window {id} could not be found for capture: {e}"))?;
        let origin = (monitor.x().unwrap_or(0), monitor.y().unwrap_or(0));
        let img = monitor.capture_image().map_err(|e| format!("Could not capture window {id}: {e}"))?;
        (origin, img)
    };
    // xcap links its own `image`; round-trip through raw bytes so the two crate
    // versions never have to agree on a type.
    let (w, h) = (img.width(), img.height());
    let img = image::RgbaImage::from_raw(w, h, img.into_raw())
        .ok_or_else(|| "The captured image had an unexpected size.".to_string())?;

    // Crop to the DWM frame. The spike measured the capture a few pixels off the
    // frame (507×316 frame, 500×314 capture); without this, coordinates read off
    // a screenshot miss by that much.
    let b = &info.bounds;
    let left = (b.x - origin.0).clamp(0, w as i32) as u32;
    let top = (b.y - origin.1).clamp(0, h as i32) as u32;
    let right = ((b.x + b.width - origin.0).clamp(0, w as i32) as u32).max(left);
    let bottom = ((b.y + b.height - origin.1).clamp(0, h as i32) as u32).max(top);
    let img = if right - left >= 1 && bottom - top >= 1 && (left, top, right, bottom) != (0, 0, w, h) {
        image::DynamicImage::ImageRgba8(img).crop_imm(left, top, right - left, bottom - top).into_rgba8()
    } else {
        img
    };
    Ok((info, img))
}

// ---------------------------------------------------------------------------
// The guard: kill switch and "the user is using the computer"
// ---------------------------------------------------------------------------
//
// One thread, alive while computer use is switched on. It registers the global
// stop shortcut and low-level mouse/keyboard hooks. The hooks store only a
// timestamp — never which key or where — and tell real input from ours by the
// INJECTED flag Windows sets on everything SendInput produces.

static LAST_REAL_INPUT_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// The same, for plain movement of the mouse with no button held.
static LAST_REAL_MOVE_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// The user is holding a mouse button, so moving it is a drag.
static REAL_BUTTON_HELD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Plain movement counts as this much older than a click or key: a nudged
/// mouse should hold the agent up only briefly, and typing not at all.
const MOVE_HEAD_START_MS: u64 = 600;
static GUARD_THREAD: std::sync::Mutex<Option<u32>> = std::sync::Mutex::new(None);
/// True while an agent holds the input lease; enables pressing Escape twice to
/// stop control immediately without interfering with normal Escape use.
static LEASE_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static ESC_HELD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static LAST_ESC_DOWN_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
const DOUBLE_ESC_MS: u64 = 450;
const WM_DOUBLE_ESC_KILL: u32 = WM_APP + 1;
type KillFn = std::sync::Arc<dyn Fn() + Send + Sync>;
static KILL_FN: std::sync::OnceLock<std::sync::Mutex<Option<KillFn>>> =
    std::sync::OnceLock::new();

const KILL_HOTKEY_ID: i32 = 0x5C01;

pub fn set_lease_active(active: bool) {
    use std::sync::atomic::Ordering::SeqCst;
    LEASE_ACTIVE.store(active, SeqCst);
    if !active {
        LAST_ESC_DOWN_MS.store(0, SeqCst);
    }
}

fn double_esc_triggered(now: u64, prev: u64) -> bool {
    prev != 0 && now.saturating_sub(prev) <= DOUBLE_ESC_MS
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Milliseconds since the user last touched the mouse or keyboard themselves,
/// or `None` if the guard has not seen any real input.
pub fn ms_since_real_input() -> Option<u64> {
    let since = |at: &std::sync::atomic::AtomicU64| match at.load(std::sync::atomic::Ordering::SeqCst) {
        0 => None,
        t => Some(now_ms().saturating_sub(t)),
    };
    sooner_input(since(&LAST_REAL_INPUT_MS), since(&LAST_REAL_MOVE_MS))
}

/// The two ages as one, with plain movement weighing less.
fn sooner_input(touched: Option<u64>, moved: Option<u64>) -> Option<u64> {
    touched.into_iter().chain(moved.map(|ms| ms + MOVE_HEAD_START_MS)).min()
}

unsafe extern "system" fn guard_mouse(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code >= 0 {
        use std::sync::atomic::Ordering::SeqCst;
        let info = &*(l.0 as *const MSLLHOOKSTRUCT);
        if info.flags & LLMHF_INJECTED == 0 {
            match w.0 as u32 {
                WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN => REAL_BUTTON_HELD.store(true, SeqCst),
                WM_LBUTTONUP | WM_RBUTTONUP | WM_MBUTTONUP => REAL_BUTTON_HELD.store(false, SeqCst),
                _ => {}
            }
            let plain_move = w.0 as u32 == WM_MOUSEMOVE && !REAL_BUTTON_HELD.load(SeqCst);
            let at = if plain_move { &LAST_REAL_MOVE_MS } else { &LAST_REAL_INPUT_MS };
            at.store(now_ms(), SeqCst);
        }
    }
    CallNextHookEx(None, code, w, l)
}

unsafe extern "system" fn guard_keyboard(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code >= 0 {
        use std::sync::atomic::Ordering::SeqCst;
        let info = &*(l.0 as *const KBDLLHOOKSTRUCT);
        if info.flags.0 & LLKHF_INJECTED.0 == 0 {
            let now = now_ms();
            LAST_REAL_INPUT_MS.store(now, SeqCst);
            let msg = w.0 as u32;
            if info.vkCode == VK_ESCAPE.0 as u32 {
                if msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN {
                    // Ignore key auto-repeat while Escape is held down.
                    if !ESC_HELD.swap(true, SeqCst) && LEASE_ACTIVE.load(SeqCst) {
                        let prev = LAST_ESC_DOWN_MS.swap(now, SeqCst);
                        if double_esc_triggered(now, prev) {
                            LAST_ESC_DOWN_MS.store(0, SeqCst);
                            if let Ok(slot) = GUARD_THREAD.try_lock() {
                                if let Some(tid) = *slot {
                                    let _ = PostThreadMessageW(tid, WM_DOUBLE_ESC_KILL, WPARAM(0), LPARAM(0));
                                }
                            }
                        }
                    }
                } else if msg == WM_KEYUP || msg == WM_SYSKEYUP {
                    ESC_HELD.store(false, SeqCst);
                }
            } else if msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN {
                // Any other key between two Escapes cancels the double-Escape pair.
                LAST_ESC_DOWN_MS.store(0, SeqCst);
            }
        }
    }
    CallNextHookEx(None, code, w, l)
}

/// Start the guard (idempotent). `on_kill` runs on the guard thread when the
/// user presses the stop shortcut. Returns whether the shortcut registered —
/// another app may already own it.
pub fn start_guard(on_kill: KillFn) -> bool {
    *KILL_FN.get_or_init(|| std::sync::Mutex::new(None)).lock().unwrap() = Some(on_kill);
    let mut slot = GUARD_THREAD.lock().unwrap();
    if slot.is_some() {
        return true;
    }
    let (tx, rx) = std::sync::mpsc::channel::<(u32, bool)>();
    let spawned = std::thread::Builder::new().name("spacron-desktop-guard".into()).spawn(move || unsafe {
        let thread_id = windows::Win32::System::Threading::GetCurrentThreadId();
        let hotkey = RegisterHotKey(None, KILL_HOTKEY_ID, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_ESCAPE.0 as u32).is_ok();
        let mouse = SetWindowsHookExW(WH_MOUSE_LL, Some(guard_mouse), None, 0).ok();
        let keyboard = SetWindowsHookExW(WH_KEYBOARD_LL, Some(guard_keyboard), None, 0).ok();
        let _ = tx.send((thread_id, hotkey));
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let is_kill = (msg.message == WM_HOTKEY && msg.wParam.0 as i32 == KILL_HOTKEY_ID)
                || msg.message == WM_DOUBLE_ESC_KILL;
            if is_kill {
                let kill = KILL_FN.get().and_then(|m| m.lock().ok().and_then(|g| g.clone()));
                if let Some(kill) = kill {
                    kill();
                }
            }
        }
        if hotkey {
            let _ = UnregisterHotKey(None, KILL_HOTKEY_ID);
        }
        if let Some(h) = mouse {
            let _ = UnhookWindowsHookEx(h);
        }
        if let Some(h) = keyboard {
            let _ = UnhookWindowsHookEx(h);
        }
    });
    if spawned.is_err() {
        return false;
    }
    match rx.recv_timeout(Duration::from_secs(2)) {
        Ok((thread_id, hotkey)) => {
            *slot = Some(thread_id);
            hotkey
        }
        Err(_) => false,
    }
}

/// Stop the guard: unregister the shortcut and remove the hooks.
pub fn stop_guard() {
    if let Some(thread_id) = GUARD_THREAD.lock().unwrap().take() {
        unsafe {
            let _ = PostThreadMessageW(thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{double_esc_triggered, sooner_input, DOUBLE_ESC_MS};

    #[test]
    fn a_nudged_mouse_counts_less_than_a_click_or_key() {
        assert_eq!(sooner_input(None, None), None);
        assert_eq!(sooner_input(Some(100), None), Some(100));
        assert_eq!(sooner_input(None, Some(50)), Some(650));
        assert_eq!(sooner_input(Some(100), Some(0)), Some(100));
        assert_eq!(sooner_input(Some(9_000), Some(300)), Some(900));
    }

    #[test]
    fn the_users_own_parts_of_spacron_are_recognised() {
        use super::{changes_access, is_plain_digit, own_app_rule, parse_keys};
        assert_eq!(own_app_rule("permission-card user-only"), Some(false));
        assert_eq!(own_app_rule("xterm-helper-textarea"), Some(false));
        assert_eq!(own_app_rule("settings-topbar-close agent-ok"), Some(true));
        assert_eq!(own_app_rule("bots-sidebar-row"), None);
        assert!(changes_access("/Permissions full-access") && changes_access("/perm") && !changes_access("open the bots page / access") && !changes_access("/"));
        assert!(is_plain_digit(&parse_keys("1").unwrap()) && !is_plain_digit(&parse_keys("ctrl+1").unwrap()));
    }

    #[test]
    fn double_escape_triggers_only_within_the_window() {
        assert!(!double_esc_triggered(1_000, 0));
        assert!(double_esc_triggered(1_200, 1_000));
        assert!(double_esc_triggered(1_000 + DOUBLE_ESC_MS, 1_000));
        assert!(!double_esc_triggered(1_000 + DOUBLE_ESC_MS + 1, 1_000));
    }
}
