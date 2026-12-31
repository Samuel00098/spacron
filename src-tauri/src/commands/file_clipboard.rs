//! Put a file on the system clipboard, so it pastes as a file in Explorer,
//! Finder, Slack and the like (not as its path).
use crate::rpc::State;
use crate::state::AppState;
use std::path::Path;

#[spacron_rpc_macro::spacron_command(async)]
pub fn fs_copy_file_to_clipboard(path: String, state: State<AppState>) -> Result<(), String> {
    let file = std::fs::canonicalize(&path).map_err(|_| "This file no longer exists.".to_string())?;
    super::file_system::require_in_roots(&file, &super::file_system::project_roots(&state))?;
    if !file.is_file() {
        return Err("Not a file".to_string());
    }
    copy_file(&crate::commands::clean_path_buf(file))
}

/// A DROPFILES header (wide, no point) followed by one path and the list's end.
#[cfg(any(windows, test))]
fn drop_files(path: &[u16]) -> Vec<u8> {
    let mut data = Vec::with_capacity(20 + (path.len() + 2) * 2);
    data.extend_from_slice(&20u32.to_le_bytes());
    data.extend_from_slice(&[0; 12]);
    data.extend_from_slice(&1u32.to_le_bytes());
    for unit in path.iter().chain(&[0, 0]) {
        data.extend_from_slice(&unit.to_le_bytes());
    }
    data
}

#[cfg(windows)]
fn copy_file(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Foundation::{GlobalFree, HANDLE};
    use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    use windows::Win32::System::Ole::CF_HDROP;

    let data = drop_files(&path.as_os_str().encode_wide().collect::<Vec<u16>>());
    let failed = |_| "Could not copy the file.".to_string();
    // SAFETY: the block is written only within its size while locked. It belongs
    // to the clipboard once SetClipboardData succeeds, and is freed here if not.
    unsafe {
        let block = GlobalAlloc(GMEM_MOVEABLE, data.len()).map_err(failed)?;
        let target = GlobalLock(block);
        if target.is_null() {
            let _ = GlobalFree(Some(block));
            return Err("Could not copy the file.".to_string());
        }
        std::ptr::copy_nonoverlapping(data.as_ptr(), target.cast::<u8>(), data.len());
        let _ = GlobalUnlock(block);

        // Another program may hold the clipboard for a moment.
        let mut open = OpenClipboard(None).is_ok();
        for _ in 0..10 {
            if open {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(30));
            open = OpenClipboard(None).is_ok();
        }
        if !open {
            let _ = GlobalFree(Some(block));
            return Err("Another program is using the clipboard. Try again.".to_string());
        }
        let done = EmptyClipboard().and_then(|()| SetClipboardData(u32::from(CF_HDROP.0), Some(HANDLE(block.0))));
        let _ = CloseClipboard();
        if done.is_err() {
            let _ = GlobalFree(Some(block));
            return Err("Could not copy the file.".to_string());
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn copy_file(path: &Path) -> Result<(), String> {
    let status = std::process::Command::new("osascript")
        .args(["-e", "on run argv", "-e", "set the clipboard to (POSIX file (item 1 of argv))", "-e", "end run"])
        .arg(path)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
    match status {
        Ok(status) if status.success() => Ok(()),
        _ => Err("Could not copy the file.".to_string()),
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn copy_file(path: &Path) -> Result<(), String> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let uri = reqwest::Url::from_file_path(path).map_err(|()| "Could not copy the file.".to_string())?;
    let tools: [(&str, &[&str]); 2] = [
        ("wl-copy", &["--type", "text/uri-list"]),
        ("xclip", &["-selection", "clipboard", "-t", "text/uri-list", "-i"]),
    ];
    for (tool, args) in tools {
        let child = Command::new(tool).args(args).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
        let Ok(mut child) = child else { continue };
        let written = child.stdin.take().is_some_and(|mut stdin| write!(stdin, "{uri}\r\n").is_ok());
        if child.wait().is_ok_and(|status| status.success()) && written {
            return Ok(());
        }
    }
    Err("Install wl-clipboard or xclip to copy files.".to_string())
}

#[cfg(test)]
mod tests {
    use super::drop_files;

    #[test]
    fn drop_files_is_a_wide_header_a_path_and_two_nulls() {
        let data = drop_files(&"C:\\a.txt".encode_utf16().collect::<Vec<_>>());
        assert_eq!(data.len(), 20 + (8 + 2) * 2);
        assert_eq!(data[0..4], 20u32.to_le_bytes());
        assert_eq!(data[16..20], 1u32.to_le_bytes());
        assert_eq!(&data[20..24], &[b'C', 0, b':', 0]);
        assert_eq!(&data[data.len() - 4..], &[0, 0, 0, 0]);
    }
}
