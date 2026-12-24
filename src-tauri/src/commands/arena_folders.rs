use std::fs;
use std::path::{Path, PathBuf};

// Only copy regular files and real directories. Never follow links into other
// projects, or bring project state and previous agent sessions into a run.
fn snapshot(source: &Path, destination: &Path) -> std::io::Result<()> {
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let name = entry.file_name();
        let lower = name.to_string_lossy().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            ".git" | ".spacron" | "node_modules" | ".venv" | "target" | ".env"
        ) || lower.starts_with(".env.")
        {
            continue;
        }
        let kind = entry.file_type()?;
        let target = destination.join(name);
        if kind.is_dir() {
            fs::create_dir(&target)?;
            snapshot(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

fn valid_run_name(run: &str) -> bool {
    let valid_prefix = run.starts_with("arena-")
        || (run.len() >= 12
            && run.as_bytes().get(4) == Some(&b'-')
            && run.as_bytes().get(7) == Some(&b'-')
            && run.as_bytes().get(10) == Some(&b'-')
            && run.bytes().take(4).all(|b| b.is_ascii_digit())
            && run.bytes().skip(5).take(2).all(|b| b.is_ascii_digit())
            && run.bytes().skip(8).take(2).all(|b| b.is_ascii_digit()));
    valid_prefix
        && run.len() <= 80
        && run.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

pub(super) fn scratch_root(shelf: &Path) -> Option<PathBuf> {
    let root = shelf.join("arena");
    if !fs::symlink_metadata(&root).ok()?.is_dir() {
        return None;
    }
    let root = fs::canonicalize(&root)
        .map(crate::commands::clean_path_buf)
        .unwrap_or(root);
    Some(root)
}

pub(super) fn legacy_managed_root(home: &Path) -> Option<PathBuf> {
    let root = home.join("Spacron Arena");
    let marker = root.join(".arena-workspace");
    if !fs::symlink_metadata(&root).ok()?.is_dir()
        || !fs::symlink_metadata(&marker).ok()?.is_file()
        || fs::read(marker).ok()? != b"Spacron Arena v1"
    {
        return None;
    }
    Some(root)
}

pub(super) fn managed_root(home: &Path, shelf: &Path) -> Option<PathBuf> {
    scratch_root(shelf).or_else(|| legacy_managed_root(home))
}

pub(super) fn prepare(
    shelf: &Path,
    source: Option<&Path>,
    run: &str,
    count: usize,
) -> Result<(PathBuf, PathBuf), String> {
    prepare_in(shelf, source, run, count, false)
}

/// A server keeps its shelf in the box folder's own `.spacron`, which `snapshot`
/// skips, so there the box folder itself can be copied too.
pub(super) fn prepare_on_server(
    workspace: &Path,
    source: Option<&Path>,
    run: &str,
    count: usize,
) -> Result<(PathBuf, PathBuf), String> {
    let state = workspace.join(".spacron");
    if fs::symlink_metadata(&state).is_ok_and(|meta| !meta.is_dir()) {
        return Err("The server's .spacron folder is not a real folder.".into());
    }
    prepare_in(&state.join("scratch"), source, run, count, true)
}

fn prepare_in(
    shelf: &Path,
    source: Option<&Path>,
    run: &str,
    count: usize,
    shelf_is_skipped: bool,
) -> Result<(PathBuf, PathBuf), String> {
    if !valid_run_name(run) || count < 2 || count > 100 {
        return Err("Invalid Arena run".into());
    }
    // Check before create_dir_all so a symlink at `shelf` or `root` is never followed.
    if let Ok(meta) = fs::symlink_metadata(shelf) {
        if !meta.is_dir() {
            return Err("Scratch folder path exists and is not a directory.".into());
        }
    }
    let root = shelf.join("arena");
    if let Ok(meta) = fs::symlink_metadata(&root) {
        if !meta.is_dir() {
            return Err("Arena scratch folder exists and is not a directory.".into());
        }
    }
    fs::create_dir_all(&root).map_err(|e| format!("Could not create Arena scratch folder: {e}"))?;
    let root = fs::canonicalize(&root)
        .map(crate::commands::clean_path_buf)
        .unwrap_or(root);
    if let Some(src) = source {
        let canonical_src = fs::canonicalize(src)
            .map(crate::commands::clean_path_buf)
            .unwrap_or_else(|_| src.to_path_buf());
        if (!shelf_is_skipped && root.starts_with(&canonical_src)) || canonical_src.starts_with(&root) {
            return Err(
                "Select a source project outside the Arena scratch folder or start with empty folders."
                    .into(),
            );
        }
    }
    let dir = root.join(run);
    fs::create_dir(&dir).map_err(|e| format!("Could not create Arena run: {e}"))?;
    for index in 1..=count {
        let dest = dir.join(index.to_string());
        fs::create_dir(&dest).map_err(|e| e.to_string())?;
        if let Some(src) = source {
            // Freeze one starting point before any competitor launches.
            let first = dir.join("1");
            snapshot(if index == 1 { src } else { &first }, &dest)
                .map_err(|e| format!("Could not copy the project into Arena: {e}"))?;
        }
    }
    Ok((root, dir))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_can_copy_its_own_box_folder() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("index.html"), "site").unwrap();
        fs::write(tmp.path().join(".env"), "secret").unwrap();
        let (root, first) = prepare_on_server(tmp.path(), Some(tmp.path()), "arena-one", 2).unwrap();
        assert!(root.ends_with(".spacron/scratch/arena"));
        assert_eq!(fs::read_to_string(first.join("2/index.html")).unwrap(), "site");
        assert!(!first.join("1/.env").exists() && !first.join("1/.spacron").exists());
        // A run cannot be the source of another run.
        assert!(prepare_on_server(tmp.path(), Some(&first), "arena-two", 2).is_err());
    }

    #[test]
    fn independent_folders_and_snapshots_in_scratch() {
        let base = std::env::temp_dir().join(format!("arena-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let home = base.join("home");
        let shelf = home.join(".spacron").join("scratch");
        fs::create_dir_all(&home).unwrap();
        assert_eq!(managed_root(&home, &shelf), None);

        let src = home.join("project");
        fs::create_dir_all(src.join("src")).unwrap();
        fs::write(src.join("src/index.html"), "original").unwrap();
        fs::write(src.join(".env"), "skip").unwrap();

        let (root, run_dir) = prepare(&shelf, None, "arena-new", 2).unwrap();
        assert_eq!(root, fs::canonicalize(shelf.join("arena")).map(crate::commands::clean_path_buf).unwrap());
        assert_eq!(managed_root(&home, &shelf), Some(root.clone()));
        assert!(run_dir.join("2").is_dir());

        // Dated scratch folder names work too, without needing a marker file.
        let (_, dated_dir) = prepare(&shelf, None, "2026-12-24-hello-world-a1b2c3d4", 2).unwrap();
        assert!(dated_dir.join("1").is_dir());

        // Existing folder without any .arena-workspace marker keeps working.
        let _ = fs::remove_file(root.join(".arena-workspace"));
        assert!(prepare(&shelf, None, "arena-no-marker", 2).is_ok());

        // Snapshot isolates competitors and strips secrets.
        let (_, copy_dir) = prepare(&shelf, Some(&src), "arena-copy", 2).unwrap();
        fs::write(copy_dir.join("1/src/index.html"), "edited").unwrap();
        assert_eq!(
            fs::read_to_string(copy_dir.join("2/src/index.html")).unwrap(),
            "original"
        );
        assert_eq!(
            fs::read_to_string(src.join("src/index.html")).unwrap(),
            "original"
        );
        assert!(!copy_dir.join("2/.env").exists());

        // Reject duplicates, overlapping source, and path traversal.
        assert!(prepare(&shelf, None, "arena-new", 2).is_err());
        assert!(prepare(&shelf, Some(&home), "arena-loop", 2).is_err());
        assert!(prepare(&shelf, None, "arena-../escape", 2).is_err());
        assert!(prepare(&shelf, None, "not-valid-name", 2).is_err());

        // Reject a regular file masquerading as the arena scratch root.
        let file_shelf = base.join("bad-shelf");
        fs::create_dir_all(&file_shelf).unwrap();
        fs::write(file_shelf.join("arena"), b"not a dir").unwrap();
        assert!(prepare(&file_shelf, None, "arena-bad", 2).is_err());

        fs::remove_dir_all(&base).unwrap();
    }
}
