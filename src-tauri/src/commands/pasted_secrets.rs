//! API keys pasted into a chat. The key goes into a private file and the chat
//! only carries the file's path, so the value never reaches the transcript.
//! Files are short-lived: anything older than a day is removed.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

const MAX_AGE: Duration = Duration::from_secs(24 * 60 * 60);

fn secrets_dir() -> Result<PathBuf, String> {
    dirs::data_local_dir()
        .map(|dir| dir.join("spacron").join("pasted-keys"))
        .ok_or_else(|| "Could not find a private folder for this key".to_string())
}

fn save_in(dir: &Path, name: &str, value: &str) -> Result<PathBuf, String> {
    let label: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(64)
        .collect();
    if label.is_empty() || value.is_empty() || value.len() > 16 * 1024 {
        return Err("That key could not be saved".to_string());
    }
    let failed = |e: std::io::Error| format!("Could not save the key: {}", e.kind());
    std::fs::create_dir_all(dir).map_err(failed)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).map_err(failed)?;
    }
    let path = dir.join(format!("{label}-{}.txt", uuid::Uuid::new_v4().simple()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&path).map_err(failed)?;
    file.write_all(value.as_bytes()).map_err(failed)?;
    Ok(path)
}

fn prune_in(dir: &Path, now: SystemTime) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let expired = entry
            .metadata()
            .ok()
            .filter(|meta| meta.is_file())
            .and_then(|meta| meta.modified().ok())
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > MAX_AGE);
        if expired {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Only a file directly inside `dir` can be read.
fn read_in(dir: &Path, path: &Path) -> Result<String, String> {
    let name = path.file_name().ok_or("Not a saved key")?;
    if path.parent() != Some(dir) {
        return Err("Not a saved key".to_string());
    }
    std::fs::read_to_string(dir.join(name)).map_err(|e| format!("Could not read the key: {}", e.kind()))
}

/// Only a file directly inside `dir` can be removed.
fn delete_in(dir: &Path, path: &Path) -> Result<(), String> {
    let name = path.file_name().ok_or("Not a saved key")?;
    if path.parent() != Some(dir) {
        return Err("Not a saved key".to_string());
    }
    match std::fs::remove_file(dir.join(name)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Could not remove the key: {}", e.kind())),
    }
}

/// Remove keys that have outlived their day.
#[spacron_rpc_macro::spacron_command(async)]
pub fn pasted_secrets_prune() -> Result<(), String> {
    prune_in(&secrets_dir()?, SystemTime::now());
    Ok(())
}

/// Save a pasted key to a private file and return its path.
#[spacron_rpc_macro::spacron_command(async)]
pub fn pasted_secret_save(name: String, value: String) -> Result<String, String> {
    let dir = secrets_dir()?;
    // A server has no app to clean up for it.
    prune_in(&dir, SystemTime::now());
    Ok(save_in(&dir, &name, &value)?.to_string_lossy().to_string())
}

/// Read a key saved by [`pasted_secret_save`], for an agent whose file reads go
/// through Spacron and are otherwise limited to the project.
#[spacron_rpc_macro::spacron_command(async)]
pub fn pasted_secret_read(path: String) -> Result<String, String> {
    read_in(&secrets_dir()?, Path::new(&path))
}

/// Remove a key saved by [`pasted_secret_save`].
#[spacron_rpc_macro::spacron_command(async)]
pub fn pasted_secret_delete(path: String) -> Result<(), String> {
    delete_in(&secrets_dir()?, Path::new(&path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_expires_and_only_deletes_its_own_files() {
        let root = std::env::temp_dir().join(format!("spacron-keys-{}", uuid::Uuid::new_v4()));
        let dir = root.join("keys");
        let path = save_in(&dir, "../OPENAI_API_KEY", "sk-test").unwrap();
        assert_eq!(path.parent(), Some(dir.as_path()));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "sk-test");

        prune_in(&dir, SystemTime::now());
        assert!(path.exists());
        prune_in(&dir, SystemTime::now() + MAX_AGE + Duration::from_secs(60));
        assert!(!path.exists());

        let outside = root.join("notes.txt");
        std::fs::write(&outside, "keep").unwrap();
        assert!(read_in(&dir, &outside).is_err());
        assert!(read_in(&dir, &dir.join("..").join("notes.txt")).is_err());
        assert!(delete_in(&dir, &outside).is_err());
        assert!(delete_in(&dir, &dir.join("..").join("notes.txt")).is_err());
        assert!(outside.exists());

        let second = save_in(&dir, "TOKEN", "abc").unwrap();
        assert_eq!(read_in(&dir, &second).unwrap(), "abc");
        delete_in(&dir, &second).unwrap();
        assert!(!second.exists());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
