use super::clean_path_buf;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Something the system asked Spacron to open: a project folder, and the file
/// inside it when a file was what was opened.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct LaunchTarget {
    pub folder: String,
    pub file: Option<String>,
}

/// macOS hands over opened files as events, which can arrive before the window
/// is listening: (the window has asked, what is still waiting for it).
static OPENED: Mutex<(bool, Vec<LaunchTarget>)> = Mutex::new((false, Vec::new()));

/// What the app was launched to open: paths on the command line ("Open with",
/// or `spacron <path>` in a terminal), plus anything macOS has sent since.
#[tauri::command]
pub fn app_launch_paths() -> Vec<LaunchTarget> {
    let cwd = std::env::current_dir().unwrap_or_default();
    let mut targets = launch_targets_from_args(std::env::args_os().skip(1), &cwd);
    if let Ok(mut opened) = OPENED.lock() {
        opened.0 = true;
        targets.append(&mut opened.1);
    }
    targets
}

/// Files and folders opened through Finder.
#[cfg(target_os = "macos")]
pub fn opened(app: &tauri::AppHandle, urls: Vec<url::Url>) {
    use tauri::{Emitter, Manager};
    let paths = urls.iter().filter_map(|url| url.to_file_path().ok());
    let targets = launch_targets_from_args(paths.map(PathBuf::into_os_string), Path::new("/"));
    if targets.is_empty() {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    if let Ok(mut opened) = OPENED.lock() {
        if opened.0 {
            let _ = app.emit("app:open-paths", targets);
        } else {
            opened.1.extend(targets);
        }
    }
}

/// What a command line (without the executable itself) asks to open. Relative
/// paths resolve against `cwd`, which for a forwarded second launch is that
/// process's working directory, not this one's.
pub fn launch_targets_from_args<I, S>(args: I, cwd: &Path) -> Vec<LaunchTarget>
where
    I: IntoIterator<Item = S>,
    S: Into<OsString>,
{
    args.into_iter()
        .map(Into::into)
        .filter(|arg| !arg.to_string_lossy().starts_with('-'))
        .filter_map(|arg| resolve_target(cwd.join(arg_path(arg))))
        .collect()
}

/// Linux file managers may pass `file://` addresses instead of paths.
fn arg_path(arg: OsString) -> PathBuf {
    arg.to_str()
        .filter(|text| text.starts_with("file://"))
        .and_then(|text| url::Url::parse(text).ok())
        .and_then(|url| url.to_file_path().ok())
        .unwrap_or_else(|| PathBuf::from(arg))
}

fn resolve_target(path: PathBuf) -> Option<LaunchTarget> {
    let path = path.canonicalize().ok().map(clean_path_buf)?;
    let text = |path: &Path| path.to_string_lossy().into_owned();
    if path.is_dir() {
        return Some(LaunchTarget { folder: text(&path), file: None });
    }
    let parent = path.parent().filter(|parent| parent.is_dir())?;
    Some(LaunchTarget { folder: text(parent), file: Some(text(&path)) })
}

#[cfg(test)]
mod tests {
    use super::{launch_targets_from_args, resolve_target};
    use std::fs;
    use std::path::Path;

    /// A path as `resolve_target` reports it: the real one. On macOS the temp
    /// dir itself sits under the `/var` -> `/private/var` symlink.
    fn real(path: &Path) -> String {
        crate::commands::clean_path_buf(fs::canonicalize(path).unwrap())
            .to_string_lossy()
            .into_owned()
    }

    #[test]
    fn a_folder_opens_as_itself() {
        let root = tempfile::tempdir().unwrap();
        let target = resolve_target(root.path().to_path_buf()).unwrap();
        assert_eq!((target.folder, target.file), (real(root.path()), None));
    }

    #[test]
    fn a_file_opens_with_its_folder() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("notes.md");
        fs::write(&file, "# Notes").unwrap();
        let target = resolve_target(file.clone()).unwrap();
        assert_eq!((target.folder, target.file), (real(root.path()), Some(real(&file))));
    }

    #[test]
    fn forwarded_args_skip_flags_and_resolve_relative_paths() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("app")).unwrap();
        let targets = launch_targets_from_args(["--flag", "app", "missing"], root.path());
        assert_eq!(targets.len(), 1);
        assert_eq!(targets[0].folder, real(&root.path().join("app")));
    }

    #[test]
    fn file_addresses_are_read_as_paths() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("a b.md");
        fs::write(&file, "").unwrap();
        let address = url::Url::from_file_path(&file).unwrap().to_string();
        let targets = launch_targets_from_args([address], root.path());
        assert_eq!(targets[0].file, Some(real(&file)));
    }
}
