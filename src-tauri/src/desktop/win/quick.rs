//! Things the user asks Dash for that need no agent: open an app or folder,
//! move a window, change the sound. The words are read in
//! `src/lib/services/quick-commands.ts`, and only the user's own typed or spoken
//! words get here.
//!
//! `Ok(None)` means "not sure what is meant", and the agent gets the task. So
//! nothing here guesses.

use std::os::windows::process::CommandExt;


use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager as MediaSessions;
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::System::Com::{CoTaskMemFree, CLSCTX_ALL};
use windows::Win32::System::Shutdown::LockWorkStation;
use windows::Win32::UI::Shell::{
    BHID_EnumItems, FOLDERID_AppsFolder, IEnumShellItems, IShellItem, SHGetKnownFolderItem, KF_FLAG_DEFAULT, SIGDN,
    SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING,
};

use super::*;

const VOLUME_STEP: f32 = 0.10;

/// Do one thing; returns what it was done to, or `None` to leave it to the agent.
pub fn run(action: &str, target: &str, amount: Option<f32>) -> Result<Option<String>, String> {
    let _scope = ThreadScope::enter();
    match action {
        "open_app" => open_app(target),
        "open_folder" => open_folder(target),
        "switch" => Ok(match named_window(target)? {
            Some(info) => {
                ensure_foreground(&info)?;
                Some(app_name(&info))
            }
            None => None,
        }),
        "minimize" | "maximize" | "left" | "right" => place(action, target),
        "volume_up" | "volume_down" | "volume_set" | "mute" | "unmute" => sound(action, amount).map(Some),
        "play" | "pause" | "next" | "previous" => media(action),
        "lock" => {
            unsafe { LockWorkStation() }.map_err(|e| format!("Could not lock the computer: {e}"))?;
            Ok(Some(String::new()))
        }
        _ => Err(format!("Unknown quick action: {action}")),
    }
}

// --- Apps and folders ---------------------------------------------------------

fn words(name: &str) -> Vec<String> {
    name.to_lowercase().split(|c: char| !c.is_alphanumeric() && c != '+' && c != '#').filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// "Google Chrome" and "Chrome" are the same app to the user.
fn without_maker(mut name: Vec<String>) -> Vec<String> {
    if name.len() > 1 && ["google", "microsoft", "mozilla", "adobe"].contains(&name[0].as_str()) {
        name.remove(0);
    }
    name
}

/// The one entry the user can mean: its exact name, else the name without its
/// maker. Two different ones is not an answer.
fn pick<'a, T>(entries: &'a [(String, T)], said: &str) -> Option<&'a (String, T)> {
    let said = words(said);
    if said.is_empty() || said.iter().any(|w| w.starts_with("uninstall")) {
        return None;
    }
    if let Some(exact) = entries.iter().find(|(name, _)| words(name) == said) {
        return Some(exact);
    }
    let said = without_maker(said);
    let mut found = entries.iter().filter(|(name, _)| without_maker(words(name)) == said);
    let first = found.next()?;
    found.next().is_none().then_some(first)
}

unsafe fn item_name(item: &IShellItem, kind: SIGDN) -> Option<String> {
    let raw = item.GetDisplayName(kind).ok()?;
    let name = raw.to_string().ok();
    CoTaskMemFree(Some(raw.0 as *const c_void));
    name
}

/// Everything in the Start menu's app list, with the id that starts it.
fn installed_apps() -> Result<Vec<(String, String)>, String> {
    unsafe {
        let folder: IShellItem = SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None).map_err(|e| e.to_string())?;
        let items: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems).map_err(|e| e.to_string())?;
        let mut apps = Vec::new();
        loop {
            let mut next = [None];
            let mut got = 0;
            if items.Next(&mut next, Some(&mut got)).is_err() || got == 0 {
                return Ok(apps);
            }
            let Some(item) = next[0].take() else { return Ok(apps) };
            if let (Some(name), Some(id)) = (item_name(&item, SIGDN_NORMALDISPLAY), item_name(&item, SIGDN_PARENTRELATIVEPARSING)) {
                apps.push((name, id));
            }
        }
    }
}

/// Explorer starts it exactly as a click in the Start menu would.
fn explorer(what: &str) -> Result<(), String> {
    let windir = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    std::process::Command::new(format!(r"{windir}\explorer.exe"))
        .raw_arg(format!("\"{what}\""))
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open it: {e}"))
}

fn window_ids() -> Vec<String> {
    user_windows().unwrap_or_default().into_iter().map(|w| w.id).collect()
}

/// Windows can open what another program starts behind the window in use. Bring
/// its new window forward, or the one it already had.
fn show_when_open(before: Vec<String>, name: String) {
    std::thread::spawn(move || {
        let _scope = ThreadScope::enter();
        for _ in 0..20 {
            std::thread::sleep(Duration::from_millis(150));
            let new = user_windows().unwrap_or_default().into_iter().find(|w| !before.contains(&w.id));
            if let Some(info) = new {
                let _ = ensure_foreground(&info);
                return;
            }
        }
        if let Ok(Some(info)) = named_window(&name) {
            let _ = ensure_foreground(&info);
        }
    });
}

fn open_app(said: &str) -> Result<Option<String>, String> {
    let apps = installed_apps()?;
    let Some((name, id)) = pick(&apps, said) else { return Ok(None) };
    if id.contains('"') {
        return Ok(None);
    }
    let before = window_ids();
    explorer(&format!(r"shell:AppsFolder\{id}"))?;
    show_when_open(before, name.clone());
    Ok(Some(name.clone()))
}

fn open_folder(name: &str) -> Result<Option<String>, String> {
    let (shell, shown) = match name {
        "downloads" => ("shell:Downloads", "Downloads"),
        "documents" => ("shell:Personal", "Documents"),
        "pictures" => ("shell:My Pictures", "Pictures"),
        "music" => ("shell:My Music", "Music"),
        "videos" => ("shell:My Video", "Videos"),
        "desktop" => ("shell:Desktop", "Desktop"),
        _ => return Ok(None),
    };
    let before = window_ids();
    explorer(shell)?;
    show_when_open(before, shown.into());
    Ok(Some(shown.into()))
}

// --- Windows ------------------------------------------------------------------

/// The app part of a title such as "Inbox - Gmail - Google Chrome".
fn app_name(info: &WindowInfo) -> String {
    info.title.rsplit([" - ", " — ", " – "].iter().find(|s| info.title.contains(**s)).copied().unwrap_or(" - ")).next().unwrap_or(&info.title).trim().to_string()
}

/// The user's app windows, front to back. The pill is not one.
fn user_windows() -> Result<Vec<WindowInfo>, String> {
    let all = list_windows_for(Viewer::UserSnapshot)?;
    Ok(all
        .into_iter()
        .filter(|info| {
            let Ok(hwnd) = hwnd_from_id(&info.id) else { return false };
            let ex_style = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
            !is_own_app(info) || is_main_window(hwnd, &info.title, ex_style)
        })
        .collect())
}

/// The frontmost window of the app that was named. Titles hold pages and files
/// too, so only the app's own name counts.
fn named_window(said: &str) -> Result<Option<WindowInfo>, String> {
    let open: Vec<(String, WindowInfo)> = user_windows()?.into_iter().map(|info| (app_name(&info), info)).collect();
    let said = without_maker(words(said));
    if said.is_empty() {
        return Ok(None);
    }
    Ok(open
        .into_iter()
        .find(|(name, info)| {
            let program = info.process.to_lowercase();
            without_maker(words(name)) == said || program.trim_end_matches(".exe") == said.concat()
        })
        .map(|(_, info)| info))
}

fn front_window() -> Result<Option<WindowInfo>, String> {
    let open: Vec<WindowInfo> = user_windows()?.into_iter().filter(|w| !w.minimized).collect();
    let at = open.iter().position(|w| w.focused).or_else(|| {
        // Always-on-top windows come first whatever the user is looking at.
        open.iter().position(|w| {
            hwnd_from_id(&w.id).is_ok_and(|h| unsafe { GetWindowLongPtrW(h, GWL_EXSTYLE) } as u32 & WS_EX_TOPMOST.0 == 0)
        })
    });
    Ok(at.and_then(|i| open.into_iter().nth(i)))
}

fn place(how: &str, said: &str) -> Result<Option<String>, String> {
    let found = if said.is_empty() { front_window()? } else { named_window(said)? };
    let Some(info) = found else { return Ok(None) };
    let hwnd = hwnd_from_id(&info.id)?;
    unsafe {
        match how {
            "minimize" => {
                let _ = ShowWindow(hwnd, SW_MINIMIZE);
            }
            "maximize" => {
                let _ = ShowWindow(hwnd, SW_MAXIMIZE);
                ensure_foreground(&info)?;
            }
            _ => {
                let _ = ShowWindow(hwnd, SW_RESTORE);
                let mut monitor = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
                if !GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut monitor).as_bool() {
                    return Ok(None);
                }
                // Windows have an unseen border, which would leave a gap.
                let mut outer = RECT::default();
                GetWindowRect(hwnd, &mut outer).map_err(|e| e.to_string())?;
                let seen = frame_bounds(hwnd);
                let area = monitor.rcWork;
                let half = (area.right - area.left) / 2;
                let x = if how == "left" { area.left } else { area.right - half };
                let extra_w = (outer.right - outer.left) - seen.width;
                let extra_h = (outer.bottom - outer.top) - seen.height;
                SetWindowPos(
                    hwnd,
                    None,
                    x - (seen.x - outer.left),
                    area.top - (seen.y - outer.top),
                    half + extra_w,
                    (area.bottom - area.top) + extra_h,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                )
                .map_err(|e| format!("Windows would not move it: {e}"))?;
                ensure_foreground(&info)?;
            }
        }
    }
    Ok(Some(app_name(&info)))
}

// --- Sound --------------------------------------------------------------------

/// Returns the volume afterwards, as a percentage.
fn sound(action: &str, amount: Option<f32>) -> Result<String, String> {
    let run = || -> windows::core::Result<f32> {
        unsafe {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let volume: IAudioEndpointVolume = devices.GetDefaultAudioEndpoint(eRender, eMultimedia)?.Activate(CLSCTX_ALL, None)?;
            let now = volume.GetMasterVolumeLevelScalar()?;
            let next = match action {
                "volume_up" => now + VOLUME_STEP,
                "volume_down" => now - VOLUME_STEP,
                "volume_set" => amount.unwrap_or(now * 100.0) / 100.0,
                _ => now,
            }
            .clamp(0.0, 1.0);
            if next != now {
                volume.SetMasterVolumeLevelScalar(next, std::ptr::null())?;
            }
            // Turning it up while muted would otherwise do nothing to hear.
            if action != "volume_down" {
                volume.SetMute(action == "mute", std::ptr::null())?;
            }
            Ok(next)
        }
    };
    run().map(|v| format!("{}%", (v * 100.0).round())).map_err(|e| format!("Could not change the sound: {e}"))
}

/// What is playing now, whichever app plays it. Not the keyboard's play key:
/// that one toggles, so "pause" could start something.
fn media(action: &str) -> Result<Option<String>, String> {
    let run = || -> windows::core::Result<bool> {
        let session = MediaSessions::RequestAsync()?.get()?.GetCurrentSession()?;
        match action {
            "play" => session.TryPlayAsync()?.get(),
            "pause" => session.TryPauseAsync()?.get(),
            "next" => session.TrySkipNextAsync()?.get(),
            _ => session.TrySkipPreviousAsync()?.get(),
        }
    };
    // Nothing is playing, or it cannot do that.
    Ok(run().unwrap_or(false).then(String::new))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_app_is_only_picked_when_there_is_one_it_can_be() {
        let apps: Vec<(String, u8)> = [("Google Chrome", 1), ("Chrome Remote Desktop", 2), ("Word", 3), ("Paint", 4), ("Google Docs", 5), ("Microsoft Docs", 6), ("Uninstall Zoom", 7)]
            .map(|(n, i)| (n.to_string(), i))
            .into();
        let id = |said: &str| pick(&apps, said).map(|(_, id)| *id);
        assert_eq!(id("chrome"), Some(1));
        assert_eq!(id("Google Chrome"), Some(1));
        assert_eq!(id("microsoft word"), Some(3));
        assert_eq!(id("docs"), None);
        assert_eq!(id("remote desktop"), None);
        assert_eq!(id("uninstall zoom"), None);
        assert_eq!(id(""), None);
    }

    /// Reads the real app list; starts nothing.
    #[test]
    #[ignore = "needs a real desktop"]
    fn the_real_app_list_is_read_quickly() {
        let _scope = ThreadScope::enter();
        let start = Instant::now();
        let apps = installed_apps().unwrap();
        println!("{} apps in {:?}; notepad={:?} chrome={:?} settings={:?}", apps.len(), start.elapsed(), pick(&apps, "notepad"), pick(&apps, "chrome"), pick(&apps, "settings"));
        println!("windows: {:?}; front {:?}", user_windows().unwrap().iter().map(|w| w.process.clone()).collect::<Vec<_>>(), front_window().unwrap().map(|w| w.process));
        assert!(!apps.is_empty());
    }

    /// Opens Notepad, places it, and minimises it. Nothing is typed.
    #[test]
    #[ignore = "opens a window"]
    fn notepad_opens_and_moves() {
        println!("open {:?}", run("open_app", "notepad", None));
        std::thread::sleep(Duration::from_millis(2500));
        for how in ["switch", "left", "minimize"] {
            println!("{how} {:?}", run(how, "notepad", None));
            std::thread::sleep(Duration::from_millis(400));
        }
        println!("sound read-only {:?}", run("volume_set", "", None));
    }
}
