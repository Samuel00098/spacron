//! Mobile device panels backend.
//!
//! Two device families share this module:
//!
//! * **Android** — driven through `adb`/`emulator` (Android SDK platform-tools +
//!   emulator on PATH). The frontend mirrors the screen by polling
//!   `android_screencap` and injects input via `android_tap`/`_swipe`/`_key`/
//!   `_text`, so the mirror is fully interactive without bundling scrcpy.
//! * **iOS** — driven through `xcrun simctl`, which only exists on macOS. Every
//!   iOS command guards on the platform and returns a clear error elsewhere, so
//!   the panel can stay gated to Mac users.
//!
//! All child processes use CREATE_NO_WINDOW on Windows so no console flashes.

use std::path::PathBuf;
use std::process::Command;

use base64::Engine;
use serde::Serialize;

#[path = "mobile_capture.rs"]
mod mobile_capture;

/// Run a blocking closure off the async runtime's worker threads.
///
/// Every call in this module shells out with `Command::output()`, which blocks
/// until adb answers — hundreds of milliseconds is normal. Done directly inside
/// an `async` command that occupies a runtime worker, so a screen capture in
/// flight can delay the tap the user just made. Handing the blocking work to
/// the blocking pool keeps input responsive no matter what else is running.
async fn blocking<T, F>(work: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    crate::rpc::runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("Device command failed to run: {e}"))?
}

/// Build a `Command` that never flashes a console window on Windows.
pub(crate) fn quiet_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

// Used only by the macOS/Linux SDK-location branches; dead on Windows.
#[cfg_attr(windows, allow(dead_code))]
fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
}

/// Locate the Android SDK root. Honours `ANDROID_HOME`/`ANDROID_SDK_ROOT`, then
/// falls back to the default Android Studio install location per platform — so
/// the panel works even when `adb`/`emulator` aren't on PATH (the common case
/// after a fresh Android Studio install).
fn android_sdk_root() -> Option<PathBuf> {
    for key in ["ANDROID_HOME", "ANDROID_SDK_ROOT"] {
        if let Some(v) = std::env::var_os(key) {
            let p = PathBuf::from(v);
            if p.is_dir() {
                return Some(p);
            }
        }
    }
    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let p = PathBuf::from(local).join("Android").join("Sdk");
        if p.is_dir() {
            return Some(p);
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(h) = home_dir() {
        let p = h.join("Library").join("Android").join("sdk");
        if p.is_dir() {
            return Some(p);
        }
    }
    #[cfg(target_os = "linux")]
    if let Some(h) = home_dir() {
        let p = h.join("Android").join("Sdk");
        if p.is_dir() {
            return Some(p);
        }
    }
    None
}

/// Full path to an SDK tool (e.g. `platform-tools`/`adb`) if it exists, with the
/// right extension per platform.
fn tool_in_sdk(subdir: &str, exe: &str) -> Option<String> {
    let root = android_sdk_root()?;
    let exe_name = if cfg!(windows) {
        format!("{exe}.exe")
    } else {
        exe.to_string()
    };
    let p = root.join(subdir).join(&exe_name);
    if p.is_file() {
        Some(p.to_string_lossy().into_owned())
    } else {
        None
    }
}

/// The `adb` binary: SDK copy if found, otherwise rely on PATH.
pub(crate) fn adb_program() -> String {
    tool_in_sdk("platform-tools", "adb").unwrap_or_else(|| "adb".to_string())
}

/// The `emulator` binary: SDK copy if found, otherwise rely on PATH.
fn emulator_program() -> String {
    tool_in_sdk("emulator", "emulator").unwrap_or_else(|| "emulator".to_string())
}

/// Turn a failed `Command::output()` (missing binary, etc.) into a friendly msg.
fn missing_tool(tool: &str, err: std::io::Error) -> String {
    if err.kind() == std::io::ErrorKind::NotFound {
        // `adb` and `emulator` both ship with the Android SDK, and `xcrun` comes
        // with Xcode (macOS only), so point the user at how to get the right
        // toolchain for their OS rather than a bare "install it".
        if matches!(tool, "adb" | "emulator") {
            format!("`{tool}` was not found. {}", super::deps::ANDROID_SDK.missing_message())
        } else if tool == "xcrun" {
            format!("`{tool}` was not found. {}", super::deps::XCODE.missing_message())
        } else {
            format!("`{tool}` was not found on your PATH. Install it and restart Spacron.")
        }
    } else {
        format!("Failed to run `{tool}`: {err}")
    }
}

// ---------------------------------------------------------------------------
// Platform
// ---------------------------------------------------------------------------

/// The host OS: "macos", "windows", "linux", … . Used to gate the iOS panel.
#[spacron_rpc_macro::spacron_command]
pub fn mobile_platform() -> String {
    std::env::consts::OS.to_string()
}

// ---------------------------------------------------------------------------
// Android
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct AndroidDevice {
    pub serial: String,
    pub state: String,
    /// Human label: emulator AVD name, or device model, falling back to serial.
    pub label: String,
    pub model: String,
}

#[derive(Serialize)]
pub struct AndroidTools {
    pub adb: bool,
    pub emulator: bool,
}

fn tool_present(program: &str, version_args: &[&str]) -> bool {
    quiet_command(program)
        .args(version_args)
        .output()
        .map(|o| o.status.success() || !o.stdout.is_empty())
        .unwrap_or(false)
}

/// Report whether `adb` and `emulator` are available on PATH.
#[spacron_rpc_macro::spacron_command]
pub async fn android_check() -> AndroidTools {
    blocking(|| {
        Ok(AndroidTools {
            adb: tool_present(&adb_program(), &["version"]),
            emulator: tool_present(&emulator_program(), &["-version"]),
        })
    })
    .await
    .unwrap_or(AndroidTools { adb: false, emulator: false })
}

/// List attached devices and running emulators (`adb devices -l`).
#[spacron_rpc_macro::spacron_command]
pub async fn android_list_devices() -> Result<Vec<AndroidDevice>, String> {
    blocking(list_devices).await
}

fn list_devices() -> Result<Vec<AndroidDevice>, String> {
    let out = quiet_command(&adb_program())
        .args(["devices", "-l"])
        .output()
        .map_err(|e| missing_tool("adb", e))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut devices = Vec::new();
    for line in text.lines().skip(1) {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let serial = match parts.next() {
            Some(s) => s.to_string(),
            None => continue,
        };
        let state = parts.next().unwrap_or("unknown").to_string();
        // The remaining `key:value` fields carry model / device names.
        let mut model = String::new();
        for kv in parts {
            if let Some(v) = kv.strip_prefix("model:") {
                model = v.replace('_', " ");
            } else if model.is_empty() {
                if let Some(v) = kv.strip_prefix("device:") {
                    model = v.replace('_', " ");
                }
            }
        }
        let label = if serial.starts_with("emulator-") {
            // Try to resolve the running AVD's friendly name.
            android_avd_name(&serial).unwrap_or_else(|| serial.clone())
        } else if !model.is_empty() {
            model.clone()
        } else {
            serial.clone()
        };
        devices.push(AndroidDevice { serial, state, label, model });
    }
    Ok(devices)
}

/// Ask a running emulator for its AVD name (`adb -s <serial> emu avd name`).
fn android_avd_name(serial: &str) -> Option<String> {
    let out = quiet_command(&adb_program())
        .args(["-s", serial, "emu", "avd", "name"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && *l != "OK")
        .map(|s| s.to_string())
}

/// List installed AVDs available to launch (`emulator -list-avds`).
#[spacron_rpc_macro::spacron_command]
pub async fn android_list_avds() -> Result<Vec<String>, String> {
    blocking(|| {
        let out = quiet_command(&emulator_program())
            .args(["-list-avds"])
            .output()
            .map_err(|e| missing_tool("emulator", e))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(|s| s.to_string())
            .collect())
    })
    .await
}

/// Read installed emulator metadata without booting devices or querying their shells.
#[spacron_rpc_macro::spacron_command]
pub async fn android_avd_details() -> Result<std::collections::BTreeMap<String, Vec<String>>, String> {
    blocking(|| {
        let home = std::env::var_os("ANDROID_AVD_HOME").map(PathBuf::from)
            .or_else(|| std::env::var_os("ANDROID_USER_HOME").map(|p| PathBuf::from(p).join("avd")))
            .or_else(|| std::env::var_os("ANDROID_EMULATOR_HOME").map(|p| PathBuf::from(p).join("avd")))
            .or_else(|| std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))
                .map(|p| PathBuf::from(p).join(".android").join("avd")));
        let mut result = std::collections::BTreeMap::new();
        let Some(home) = home else { return Ok(result); };
        let Ok(entries) = std::fs::read_dir(&home) else { return Ok(result); };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|v| v.to_str()) != Some("ini") { continue; }
            let Ok(contents) = std::fs::read_to_string(&path) else { continue; };
            let values: std::collections::BTreeMap<_, _> = contents.lines()
                .filter_map(|line| line.split_once('=')).map(|(k,v)| (k.trim(),v.trim())).collect();
            let config = values.get("path").map(PathBuf::from)
                .unwrap_or_else(|| home.join(format!("{}.avd", path.file_stem().unwrap_or_default().to_string_lossy())))
                .join("config.ini");
            let Ok(contents) = std::fs::read_to_string(config) else { continue; };
            let fields: std::collections::BTreeMap<_, _> = contents.lines()
                .filter_map(|line| line.split_once('=')).map(|(k,v)| (k.trim(),v.trim())).collect();
            let mut details = Vec::new();
            for (key,label,unit) in [
                ("hw.device.name","Model",""), ("hw.device.manufacturer","Manufacturer",""),
                ("abi.type","Architecture",""), ("hw.cpu.ncore","CPU cores",""),
                ("hw.ramSize","RAM"," MB"), ("disk.dataPartition.size","Storage",""),
                ("hw.lcd.density","Density"," dpi"), ("tag.display","System image",""),
            ] {
                if let Some(value) = fields.get(key).filter(|v| !v.is_empty()) {
                    details.push(format!("{label}: {value}{unit}"));
                }
            }
            if let Some(target) = values.get("target") { details.push(format!("Android target: {target}")); }
            if let (Some(width),Some(height)) = (fields.get("hw.lcd.width"),fields.get("hw.lcd.height")) {
                details.push(format!("Display: {width} ? {height} px"));
            }
            result.insert(path.file_stem().unwrap_or_default().to_string_lossy().into_owned(),details);
        }
        Ok(result)
    }).await
}

/// Boot an AVD without opening its graphical window. Spacron shows the device
/// through its in-app emulator stream, so a separate Emulator window is not
/// needed. The process remains detached and available to adb/gRPC as usual.
#[spacron_rpc_macro::spacron_command]
pub async fn android_launch_avd(name: String) -> Result<(), String> {
    blocking(move || {
        if name.is_empty() || name.len() > 200 || !name.chars().all(|c| c.is_alphanumeric() || "._-".contains(c)) {
            return Err("Invalid emulator name".to_string());
        }
        if list_devices()?.iter().any(|device| device.serial.starts_with("emulator-") && device.label == name) {
            return Ok(());
        }
        let log_path = std::env::temp_dir().join(format!("spacron-emulator-{name}.log"));
        // `-no-window` causes Android Emulator's `auto` GPU mode to silently
        // fall back to CPU software rendering (SwiftShader / lavapipe), which
        // makes headless AVDs laggy and prone to hangs on high-res displays.
        // Request the host GPU explicitly, falling back to default if the host
        // driver rejects it during startup.
        let spawn_avd = |extra_args: &[&str]| -> Result<std::process::Child, String> {
            let log = std::fs::File::create(&log_path)
                .map_err(|e| format!("Cannot create emulator log: {e}"))?;
            let stderr = log.try_clone().map_err(|e| e.to_string())?;
            let mut cmd = quiet_command(&emulator_program());
            cmd.args(["-avd", &name, "-no-window", "-no-boot-anim"])
                .args(extra_args)
                .stdin(std::process::Stdio::null())
                .stdout(log)
                .stderr(stderr);
            cmd.spawn().map_err(|e| missing_tool("emulator", e))
        };
        let mut child = spawn_avd(&["-gpu", "host"])?;
        std::thread::sleep(std::time::Duration::from_secs(1));
        if child.try_wait().map_err(|e| e.to_string())?.is_some() {
            child = spawn_avd(&[])?;
            std::thread::sleep(std::time::Duration::from_secs(1));
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                return Err(format!("Emulator exited during startup ({status}). See {}", log_path.display()));
            }
        }
        // Reap the child when it exits while leaving it independent of the panel.
        std::thread::spawn(move || { let _ = child.wait(); });
        Ok(())
    }).await
}

/// ADB becoming online precedes Android completing boot.
#[spacron_rpc_macro::spacron_command]
pub async fn android_boot_ready(serial: String) -> Result<bool, String> {
    blocking(move || {
        check_serial(&serial)?;
        let out = quiet_command(&adb_program())
            .args(["-s", &serial, "shell", "getprop", "sys.boot_completed"])
            .output().map_err(|e| missing_tool("adb", e))?;
        Ok(out.status.success() && String::from_utf8_lossy(&out.stdout).trim() == "1")
    }).await
}

#[derive(Serialize)]
pub struct AndroidFrame {
    /// Base64 JPEG of the (downscaled) screen — no data-URL prefix.
    pub image: String,
    /// Original device pixel dimensions, so the UI can map taps to real
    /// coordinates even though the streamed image is downscaled.
    pub width: u32,
    pub height: u32,
}

/// Longest side (px) the streamed frame is downscaled to. The full device
/// resolution is far more than a panel needs and dominates the per-frame cost,
/// so shrinking it here is the single biggest smoothness win.
const FRAME_MAX_SIDE: u32 = 900;

/// Capture the device screen, downscale it, and return it as a base64 JPEG plus
/// the original device dimensions. `exec-out` avoids Windows newline mangling of
/// the raw PNG; the JPEG re-encode keeps the streamed payload small.
#[spacron_rpc_macro::spacron_command]
pub async fn android_screencap(serial: String) -> Result<AndroidFrame, String> {
    blocking(move || screencap(&serial)).await
}

fn screencap(serial: &str) -> Result<AndroidFrame, String> {
    check_serial(serial)?;
    let state = if serial.starts_with("emulator-") { read_display_state(serial).ok() } else { None };
    let mut command = quiet_command(&adb_program());
    command.args(["-s", serial, "exec-out", "screencap", "-p"]);
    if let Some(id) = state.as_ref().and_then(|s| s.physical_id.as_ref()) { command.args(["-d", id]); }
    let out = command.output()
        .map_err(|e| missing_tool("adb", e))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    if out.stdout.is_empty() {
        return Err("Empty screen capture (is the device unlocked?)".to_string());
    }

    let img = image::load_from_memory(mobile_capture::png_payload(&out.stdout)?)
        .map_err(|e| format!("Failed to decode capture: {e}"))?;
    let (width, height) = (img.width(), img.height());

    // Fit within FRAME_MAX_SIDE on the long edge, preserving aspect; only shrink.
    let scaled = if width.max(height) > FRAME_MAX_SIDE {
        img.resize(FRAME_MAX_SIDE, FRAME_MAX_SIDE, image::imageops::FilterType::Triangle)
    } else {
        img
    };

    let mut buf = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(scaled.to_rgb8())
        .write_to(&mut buf, image::ImageFormat::Jpeg)
        .map_err(|e| format!("Failed to encode frame: {e}"))?;

    Ok(AndroidFrame {
        image: base64::engine::general_purpose::STANDARD.encode(buf.get_ref()),
        width,
        height,
    })
}

/// Reject a device serial / simulator UDID that is not shaped like one.
///
/// Nothing here spawns a shell — adb, xcrun and the emulator are all invoked
/// with a raw argv — so this is defence in depth rather than an injection fix.
/// It exists because the *rest* of the mobile surface already validates
/// (`mobile_stream`, `ios_sim`, and the MCP server's `require_target` all share
/// this charset), and a single unguarded entry point is how that kind of
/// invariant quietly stops being true. Guarding the chokepoints below means a
/// new command inherits the check instead of having to remember it.
pub(crate) fn check_serial(serial: &str) -> Result<(), String> {
    if crate::commands::mobile_stream::valid_serial(serial) {
        Ok(())
    } else {
        Err("Invalid device serial.".to_string())
    }
}

fn adb_shell(serial: &str, args: &[&str]) -> Result<(), String> {
    check_serial(serial)?;
    let mut full = vec!["-s", serial, "shell"];
    full.extend_from_slice(args);
    let out = quiet_command(&adb_program())
        .args(&full)
        .output()
        .map_err(|e| missing_tool("adb", e))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(())
}

/// Inject a tap at device coordinates.
///
/// Note for callers on a latency budget: `input tap` boots an ART VM on the
/// device for every single event, so this costs a few hundred milliseconds at
/// best. When a live stream is running, `mobile_stream::mobile_input_touch`
/// injects over scrcpy's control socket instead and is ~100× faster; this
/// remains the fallback for the snapshot-polling mirror and for MCP callers.
#[spacron_rpc_macro::spacron_command]
pub async fn android_tap(serial: String, x: i32, y: i32) -> Result<(), String> {
    blocking(move || adb_shell(&serial, &["input", "tap", &x.to_string(), &y.to_string()])).await
}

/// Inject a swipe between two device coordinates over `duration_ms`.
#[spacron_rpc_macro::spacron_command]
pub async fn android_swipe(
    serial: String,
    x1: i32,
    y1: i32,
    x2: i32,
    y2: i32,
    duration_ms: i32,
) -> Result<(), String> {
    blocking(move || {
        adb_shell(
            &serial,
            &[
                "input",
                "swipe",
                &x1.to_string(),
                &y1.to_string(),
                &x2.to_string(),
                &y2.to_string(),
                &duration_ms.to_string(),
            ],
        )
    })
    .await
}

/// Inject a hardware key event by Android keycode (e.g. 4 = BACK, 3 = HOME).
#[spacron_rpc_macro::spacron_command]
pub async fn android_key(serial: String, keycode: i32) -> Result<(), String> {
    blocking(move || adb_shell(&serial, &["input", "keyevent", &keycode.to_string()])).await
}

/// Type a string of text into the focused field.
#[spacron_rpc_macro::spacron_command]
pub async fn android_text(serial: String, text: String) -> Result<(), String> {
    // `adb shell input text <arg>` is interpreted by the *device's* shell, so any
    // metacharacter in `text` (`;`, `$`, backtick, `|`, newline, …) would be
    // parsed by sh rather than typed. Encode spaces as %s (what `input text`
    // expects), then single-quote the whole argument for the device shell —
    // escaping embedded single quotes via the `'\''` idiom — so every character
    // reaches `input text` literally. (The host side never invokes a shell: adb
    // is run via Command::args, i.e. a raw argv.)
    blocking(move || {
        let encoded = text.replace(' ', "%s");
        let quoted = format!("'{}'", encoded.replace('\'', "'\\''"));
        adb_shell(&serial, &["input", "text", &quoted])
    })
    .await
}

/// Rotate the device display. `rotation` is 0–3: 0 = portrait, 1 = landscape
/// (90° clockwise), 2 = reverse portrait, 3 = reverse landscape.
///
/// Auto-rotate is locked off so the requested orientation sticks instead of
/// being overridden by the accelerometer a moment later.
#[spacron_rpc_macro::spacron_command]
pub async fn android_rotate(serial: String, rotation: i32) -> Result<(), String> {
    blocking(move || {
        let rotation = rotation.clamp(0, 3);

        // Modern API (Android 11+): `wm set-user-rotation lock <n>` sets both the
        // lock state and the orientation in one call. Older devices don't know the
        // verb, so fall back to the settings-database dance below.
        let modern = adb_shell(&serial, &["wm", "set-user-rotation", "lock", &rotation.to_string()]);
        if modern.is_ok() {
            return Ok(());
        }

        // Classic path: disable auto-rotate, then write the orientation. The first
        // call is best-effort — it only fails when the value already matches, which
        // is fine.
        let _ = adb_shell(
            &serial,
            &["settings", "put", "system", "accelerometer_rotation", "0"],
        );
        adb_shell(&serial, &["settings", "put", "system", "user_rotation", &rotation.to_string()])
    })
    .await
}

#[derive(Serialize)]
pub struct AndroidDisplayState {
    pub physical_id: Option<String>,
    pub port: u32,
    pub width: u32,
    pub height: u32,
    pub posture: Option<String>,
}

fn read_display_state(serial: &str) -> Result<AndroidDisplayState, String> {
    check_serial(serial)?;
    let out = quiet_command(&adb_program()).args(["-s", serial, "shell", "dumpsys", "display"]).output().map_err(|e| missing_tool("adb", e))?;
    if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().into()); }
    let display = mobile_capture::active_display(&String::from_utf8_lossy(&out.stdout));
    let state = quiet_command(&adb_program()).args(["-s", serial, "shell", "dumpsys", "device_state"]).output().map_err(|e| missing_tool("adb", e))?;
    let posture = mobile_capture::committed_posture(&String::from_utf8_lossy(&state.stdout)).map(str::to_string);
    Ok(AndroidDisplayState {
        physical_id: display.as_ref().map(|d| d.physical_id.clone()), port: display.as_ref().map_or(0, |d| d.port),
        width: display.as_ref().map_or(0, |d| d.width), height: display.as_ref().map_or(0, |d| d.height), posture,
    })
}

#[spacron_rpc_macro::spacron_command]
pub async fn android_display_state(serial: String) -> Result<AndroidDisplayState, String> {
    blocking(move || read_display_state(&serial)).await
}

/// Change the actual emulator hinge posture, rather than resizing the framebuffer.
#[spacron_rpc_macro::spacron_command]
pub async fn android_fold(serial: String, folded: bool) -> Result<(), String> {
    check_serial(&serial)?;
    if !serial.starts_with("emulator-") {
        return Err("Folding requires a foldable Android AVD, not a physical device".into());
    }
    blocking(move || {
        let action = if folded { "fold" } else { "unfold" };
        let out = quiet_command(&adb_program())
            .args(["-s", &serial, "emu", action])
            .output().map_err(|e| missing_tool("adb", e))?;
        let reply = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        // The emulator console can return KO even when adb exits successfully.
        if !out.status.success() || reply.lines().any(|line| line.trim_start().starts_with("KO")) {
            return Err(format!("Cannot {action} this AVD. Use a foldable hardware profile in Android Studio. {}", reply.trim()));
        }
        Ok(())
    }).await
}

/// Apply a reversible display-size override to an emulator, leaving physical devices untouched.
#[spacron_rpc_macro::spacron_command]
pub async fn android_preview_resolution(serial: String, width: u32, height: u32) -> Result<(), String> {
    check_serial(&serial)?;
    if !serial.starts_with("emulator-") { return Err("Resolution overrides require an Android emulator".into()); }
    if (width != 0 || height != 0) && (!(320..=3840).contains(&width) || !(320..=3840).contains(&height)) {
        return Err("Display dimensions must be between 320 and 3840 pixels".into());
    }
    blocking(move || {
        let size = if width == 0 && height == 0 { "reset".to_string() } else { format!("{width}x{height}") };
        adb_shell(&serial, &["wm", "size", &size])
    }).await
}

/// Query the device's current screen size (`wm size`), returning (width,
/// height) in device pixels.
///
/// A plain text call — no screen capture — so MCP input tools can convert
/// normalized (0–1) coordinates to pixels without decoding a frame. Not a
/// `#[spacron_rpc_macro::spacron_command]`: the panel already gets dimensions from the streamed
/// frame; only the MCP server needs this.
pub async fn android_screen_size(serial: &str) -> Result<(u32, u32), String> {
    check_serial(serial)?;
    let out = quiet_command(&adb_program())
        .args(["-s", serial, "shell", "wm", "size"])
        .output()
        .map_err(|e| missing_tool("adb", e))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    // Output is one or more `size:` lines, e.g. "Physical size: 1080x2400"
    // ("Override size: …" when a scrcpy/ADB override is active). Prefer the
    // physical size so normalized coordinates track the real framebuffer even
    // when an override is set.
    let dims = text.lines().find_map(|line| {
        let line = line.trim();
        if !line.to_ascii_lowercase().starts_with("physical size:") {
            return None;
        }
        let (w, h) = line.split(':').nth(1)?.trim().split_once('x')?;
        Some((w.trim().parse().ok()?, h.trim().parse().ok()?))
    });
    dims.ok_or_else(|| format!("Could not parse screen size from `wm size`: {text}"))
}

/// Power off a running Android emulator by serial (`adb emu kill`). No-op-safe:
/// adb reports an error if the serial is not an emulator, which surfaces here.
#[spacron_rpc_macro::spacron_command]
pub async fn android_emu_kill(serial: String) -> Result<(), String> {
    check_serial(&serial)?;
    let out = quiet_command(&adb_program())
        .args(["-s", &serial, "emu", "kill"])
        .output()
        .map_err(|e| missing_tool("adb", e))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(())
}

/// Dump the most recent device logcat lines (`adb logcat -d -t <lines>`), so
/// agents can read what an app actually logged. `filter` (optional,
/// case-insensitive substring) is applied here in Rust rather than in a device
/// shell, so no shell metacharacter from the caller ever reaches the device.
#[spacron_rpc_macro::spacron_command]
pub async fn android_logcat(
    serial: String,
    lines: Option<i32>,
    filter: Option<String>,
) -> Result<String, String> {
    check_serial(&serial)?;
    let lines = lines.unwrap_or(100).clamp(10, 500);
    let out = quiet_command(&adb_program())
        .args(["-s", &serial, "logcat", "-d", "-t", &lines.to_string()])
        .output()
        .map_err(|e| missing_tool("adb", e))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    if let Some(needle) = filter.as_deref().map(str::trim).filter(|f| !f.is_empty()) {
        let lower = needle.to_lowercase();
        text = text
            .lines()
            .filter(|line| line.to_lowercase().contains(&lower))
            .collect::<Vec<_>>()
            .join("\n");
        if text.is_empty() {
            return Ok(format!("No logcat lines matched '{needle}'."));
        }
    }
    Ok(text)
}

// ---------------------------------------------------------------------------
// iOS (macOS only)
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct IosSimulator {
    pub udid: String,
    pub name: String,
    pub state: String,
    pub runtime: String,
}

#[cfg(not(target_os = "macos"))]
fn require_macos() -> Result<(), String> {
    Err("The iOS Simulator is only available on macOS.".to_string())
}

#[cfg(target_os = "macos")]
fn require_macos() -> Result<(), String> {
    Ok(())
}

/// Whether iOS simulator tooling can run here (macOS + `xcrun simctl` present).
#[spacron_rpc_macro::spacron_command]
pub async fn ios_available() -> bool {
    if cfg!(not(target_os = "macos")) {
        return false;
    }
    quiet_command("xcrun")
        .args(["simctl", "help"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// List available simulators grouped from `xcrun simctl list devices --json`.
#[spacron_rpc_macro::spacron_command]
pub async fn ios_list_simulators() -> Result<Vec<IosSimulator>, String> {
    require_macos()?;
    let out = quiet_command("xcrun")
        .args(["simctl", "list", "devices", "available", "--json"])
        .output()
        .map_err(|e| missing_tool("xcrun", e))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    parse_simctl_devices(&String::from_utf8_lossy(&out.stdout))
}

/// Parse the `devices` map of `simctl list devices --json` into a flat list.
/// `pub(crate)` so the serve-sim streamer (`ios_sim`) can resolve a UDID to a
/// device name without re-invoking simctl.
pub(crate) fn parse_simctl_devices(json: &str) -> Result<Vec<IosSimulator>, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(json).map_err(|e| format!("Failed to parse simctl output: {e}"))?;
    let mut sims = Vec::new();
    if let Some(map) = parsed.get("devices").and_then(|d| d.as_object()) {
        for (runtime, list) in map {
            // Runtime keys look like "com.apple.CoreSimulator.SimRuntime.iOS-17-0".
            let runtime_label = runtime
                .rsplit('.')
                .next()
                .unwrap_or(runtime)
                .replace('-', " ");
            if let Some(arr) = list.as_array() {
                for dev in arr {
                    let udid = dev.get("udid").and_then(|v| v.as_str()).unwrap_or("");
                    let name = dev.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    let state = dev.get("state").and_then(|v| v.as_str()).unwrap_or("Unknown");
                    if udid.is_empty() {
                        continue;
                    }
                    sims.push(IosSimulator {
                        udid: udid.to_string(),
                        name: name.to_string(),
                        state: state.to_string(),
                        runtime: runtime_label.clone(),
                    });
                }
            }
        }
    }
    Ok(sims)
}

fn simctl(args: &[&str]) -> Result<(), String> {
    require_macos()?;
    let mut full = vec!["simctl"];
    full.extend_from_slice(args);
    let out = quiet_command("xcrun")
        .args(&full)
        .output()
        .map_err(|e| missing_tool("xcrun", e))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(())
}

/// Boot a simulator by UDID without launching an external simulator window.
#[spacron_rpc_macro::spacron_command]
pub async fn ios_boot(udid: String) -> Result<(), String> {
    check_serial(&udid)?;
    // `boot` errors if already booted; treat that as success.
    if let Err(e) = simctl(&["boot", &udid]) {
        if !e.to_lowercase().contains("booted") {
            return Err(e);
        }
    }
    Ok(())
}

/// Shut down a simulator by UDID.
#[spacron_rpc_macro::spacron_command]
pub async fn ios_shutdown(udid: String) -> Result<(), String> {
    check_serial(&udid)?;
    simctl(&["shutdown", &udid])
}

/// Open the Simulator app window (without booting a specific device).
#[spacron_rpc_macro::spacron_command]
pub async fn ios_open_simulator() -> Result<(), String> {
    require_macos()?;
    quiet_command("open")
        .args(["-a", "Simulator"])
        .output()
        .map_err(|e| missing_tool("open", e))?;
    Ok(())
}

/// Capture a booted simulator's screen as base64 PNG (view-only mirror).
#[spacron_rpc_macro::spacron_command]
pub async fn ios_screenshot(udid: String) -> Result<String, String> {
    require_macos()?;
    check_serial(&udid)?;
    let out = quiet_command("xcrun")
        .args(["simctl", "io", &udid, "screenshot", "--type", "png", "-"])
        .output()
        .map_err(|e| missing_tool("xcrun", e))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    if out.stdout.is_empty() {
        return Err("Empty screenshot (is the simulator booted?)".to_string());
    }

    // Downscale to the same long-edge cap as Android frames. The panel displays
    // the result in an `<img>` that scales it down anyway, and the MCP server
    // returns it to an agent verbatim — a full-res modern simulator screenshot
    // can be several megabytes as base64, which is a hostile MCP response.
    let img = image::load_from_memory(&out.stdout)
        .map_err(|e| format!("Failed to decode screenshot: {e}"))?;
    let scaled = if img.width().max(img.height()) > FRAME_MAX_SIDE {
        img.resize(FRAME_MAX_SIDE, FRAME_MAX_SIDE, image::imageops::FilterType::Triangle)
    } else {
        img
    };
    let mut buf = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(scaled.to_rgb8())
        .write_to(&mut buf, image::ImageFormat::Png)
        .map_err(|e| format!("Failed to encode screenshot: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(buf.get_ref()))
}
