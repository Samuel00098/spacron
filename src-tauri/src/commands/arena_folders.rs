use std::fs;
use std::path::Path;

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

pub(super) fn managed_root(home: &Path) -> Option<std::path::PathBuf> {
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

pub(super) fn prepare(
    home: &Path,
    source: Option<&Path>,
    run: &str,
    count: usize,
) -> Result<std::path::PathBuf, String> {
    if !run.starts_with("arena-")
        || run.len() > 80
        || !run.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        || count < 2
        || count > 100
    {
        return Err("Invalid Arena run".into());
    }
    let root = home.join("Spacron Arena");
    if source.is_some_and(|s| root.starts_with(s) || s.starts_with(&root)) {
        return Err(
            "Select a source project outside Spacron Arena or start with empty folders.".into(),
        );
    }
    if !root.exists() {
        fs::create_dir(&root).map_err(|e| e.to_string())?;
        fs::write(root.join(".arena-workspace"), b"Spacron Arena v1").map_err(|e| e.to_string())?;
    }
    if managed_root(home).is_none() {
        return Err("Spacron Arena already exists and is not an Arena workspace. Choose a different name for the existing folder.".into());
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
    Ok(root)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn independent_folders_and_snapshots() {
        let home = std::env::temp_dir().join(format!("arena-test-{}", std::process::id()));
        fs::create_dir(&home).unwrap();
        assert_eq!(managed_root(&home), None);
        let src = home.join("project");
        fs::create_dir_all(src.join("src")).unwrap();
        fs::write(src.join("src/index.html"), "original").unwrap();
        fs::write(src.join(".env"), "skip").unwrap();
        let root = prepare(&home, None, "arena-new", 2).unwrap();
        assert_eq!(managed_root(&home), Some(root.clone()));
        assert!(root.join("arena-new/2").is_dir());
        prepare(&home, Some(&src), "arena-copy", 2).unwrap();
        fs::write(root.join("arena-copy/1/src/index.html"), "edited").unwrap();
        assert_eq!(
            fs::read_to_string(root.join("arena-copy/2/src/index.html")).unwrap(),
            "original"
        );
        assert_eq!(
            fs::read_to_string(src.join("src/index.html")).unwrap(),
            "original"
        );
        assert!(!root.join("arena-copy/2/.env").exists());
        assert!(prepare(&home, None, "arena-new", 2).is_err());
        assert!(prepare(&home, Some(&home), "arena-loop", 2).is_err());
        assert!(prepare(&home, None, "arena-../escape", 2).is_err());
        fs::remove_dir_all(home).unwrap();
    }
}
