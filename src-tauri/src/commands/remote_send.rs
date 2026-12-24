//! Sending a local project to a remote box: the desktop half.
//!
//! [`project_send_prepare`] packs the project's whole git history into a bundle
//! in the temp folder; the frontend reads it with [`project_send_read_chunk`]
//! and uploads each chunk over the remote socket (`remote_upload_chunk`), then
//! asks the box to clone it (`remote/receive.rs`). Uncommitted work cannot
//! travel in a bundle, so the result reports it for the user to see first.
//!
//! Moving a chat between machines uses the `project_sync_*` commands instead:
//! those carry uncommitted work too, in both directions (`project_sync.rs`).

use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendBundle {
    pub bundle_path: String,
    pub size: u64,
    pub origin_url: Option<String>,
    pub branch: Option<String>,
    /// Files changed but not committed; they stay behind on this computer.
    pub uncommitted: usize,
}

fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("-C").arg(root).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| format!("Could not run git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

fn bundle_dir() -> PathBuf {
    std::env::temp_dir().join("spacron-send")
}

/// Only bundles this module wrote may be read or deleted.
fn own_bundle(path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    let ok = p.parent() == Some(bundle_dir().as_path()) && p.extension().is_some_and(|e| e == "bundle");
    if ok { Ok(p) } else { Err("Not a Spacron send bundle.".into()) }
}

#[spacron_rpc_macro::spacron_command]
pub fn project_send_prepare(root: String) -> Result<SendBundle, String> {
    let root = PathBuf::from(root);
    if git(&root, &["rev-parse", "--git-dir"]).is_err() {
        return Err("Only git projects can be sent. Run `git init` and make a commit first.".into());
    }
    if git(&root, &["rev-parse", "--verify", "HEAD"]).is_err() {
        return Err("This project has no commits yet. Commit your work first, then send it.".into());
    }
    let origin_url = git(&root, &["remote", "get-url", "origin"]).ok().filter(|u| !u.is_empty());
    let branch = git(&root, &["rev-parse", "--abbrev-ref", "HEAD"]).ok().filter(|b| !b.is_empty() && b != "HEAD");
    let uncommitted = git(&root, &["status", "--porcelain"]).map(|s| s.lines().filter(|l| !l.trim().is_empty()).count()).unwrap_or(0);
    std::fs::create_dir_all(bundle_dir()).map_err(|e| e.to_string())?;
    let bundle = bundle_dir().join(format!("{}.bundle", uuid::Uuid::new_v4().simple()));
    let bundle_str = bundle.to_string_lossy().to_string();
    git(&root, &["bundle", "create", "-q", &bundle_str, "--all"]).map_err(|e| format!("Could not pack the project: {e}"))?;
    let size = std::fs::metadata(&bundle).map_err(|e| e.to_string())?.len();
    Ok(SendBundle { bundle_path: bundle_str, size, origin_url, branch, uncommitted })
}

#[spacron_rpc_macro::spacron_command]
pub fn project_send_read_chunk(path: String, offset: u64, length: u64) -> Result<String, String> {
    use std::io::{Read, Seek, SeekFrom};
    let path = own_bundle(&path)?;
    let mut file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; length.min(8 * 1024 * 1024) as usize];
    let n = file.read(&mut buf).map_err(|e| e.to_string())?;
    buf.truncate(n);
    Ok(STANDARD.encode(buf))
}

#[spacron_rpc_macro::spacron_command]
pub fn project_send_cleanup(path: String) -> Result<(), String> {
    let path = own_bundle(&path)?;
    let _ = std::fs::remove_file(path);
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncBundle {
    pub bundle_path: String,
    #[serde(flatten)]
    pub packed: crate::project_sync::Packed,
}

fn new_bundle() -> Result<PathBuf, String> {
    std::fs::create_dir_all(bundle_dir()).map_err(|e| e.to_string())?;
    Ok(bundle_dir().join(format!("{}.bundle", uuid::Uuid::new_v4().simple())))
}

/// Pack a project with its uncommitted work, to continue it on a server.
#[spacron_rpc_macro::spacron_command]
pub fn project_sync_pack(root: String, base: Option<String>) -> Result<SyncBundle, String> {
    let bundle = new_bundle()?;
    match crate::project_sync::pack(Path::new(&root), &bundle, base.as_deref()) {
        Ok(packed) => Ok(SyncBundle { bundle_path: bundle.to_string_lossy().to_string(), packed }),
        Err(e) => {
            let _ = std::fs::remove_file(&bundle);
            Err(e)
        }
    }
}

/// Store one chunk of a bundle coming from a server. The first call has no
/// `path`; the answer is the path to use for the rest.
#[spacron_rpc_macro::spacron_command]
pub fn project_sync_write_chunk(path: Option<String>, data: String) -> Result<String, String> {
    use std::io::Write;
    let path = match path {
        Some(path) => own_bundle(&path)?,
        None => new_bundle()?,
    };
    let data = STANDARD.decode(data).map_err(|_| "The download is damaged; try again.".to_string())?;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(&path).map_err(|e| e.to_string())?;
    file.write_all(&data).map_err(|e| format!("Could not store the download: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}

/// Whether the copy an earlier move left here is still there.
#[spacron_rpc_macro::spacron_command]
pub fn project_sync_has_copy(root: String) -> bool {
    crate::project_sync::top_folder(Path::new(&root)).is_ok()
}

/// Where the copy here stands, to compare it with a server's.
#[spacron_rpc_macro::spacron_command]
pub fn project_sync_state(root: String, commit: Option<String>) -> Result<crate::project_sync::CopyState, String> {
    crate::project_sync::state(Path::new(&root), commit.as_deref())
}

/// The project's ignored `.env` files, which only travel if the user says so.
#[spacron_rpc_macro::spacron_command]
pub fn project_sync_private(root: String) -> Result<Vec<crate::project_sync::PrivateFile>, String> {
    crate::project_sync::private_files(Path::new(&root))
}

/// Bring work from a server into the copy here (`root`), or, with `parent` and
/// `name`, into a new folder.
#[spacron_rpc_macro::spacron_command]
#[allow(clippy::too_many_arguments)]
pub fn project_sync_apply(
    path: String,
    from: String,
    branch: Option<String>,
    root: Option<String>,
    synced_head: Option<String>,
    synced_tree: Option<String>,
    parent: Option<String>,
    name: Option<String>,
    prefix: Option<String>,
    origin_url: Option<String>,
) -> Result<crate::project_sync::Applied, String> {
    use crate::project_sync::{apply_existing, apply_new, Synced};
    let bundle = own_bundle(&path)?;
    if let Some(root) = root {
        let synced = Synced { head: synced_head.as_deref().unwrap_or_default(), tree: synced_tree.as_deref().unwrap_or_default() };
        return apply_existing(&bundle, Path::new(&root), branch.as_deref(), synced, &from);
    }
    let (Some(parent), Some(name)) = (parent, name) else {
        return Err("Choose a folder for the project.".into());
    };
    if !crate::remote::valid_folder_name(&name) {
        return Err("Use a folder name made of letters, numbers, dots, dashes or underscores.".into());
    }
    apply_new(&bundle, &Path::new(&parent).join(name), prefix.as_deref().unwrap_or_default(), branch.as_deref(), origin_url.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_folders_that_are_not_git_projects_and_foreign_paths() {
        let dir = tempfile::tempdir().unwrap();
        assert!(project_send_prepare(dir.path().to_string_lossy().to_string()).unwrap_err().contains("git"));
        assert!(project_send_read_chunk(dir.path().join("x.bundle").to_string_lossy().to_string(), 0, 10).is_err());
    }

    #[test]
    fn a_download_written_in_chunks_becomes_a_new_folder() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src");
        std::fs::create_dir_all(&src).unwrap();
        git(&src, &["init", "-q", "-b", "main"]).unwrap();
        git(&src, &["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "c"]).unwrap();
        std::fs::write(src.join("draft.txt"), "x").unwrap();
        let out = project_sync_pack(src.to_string_lossy().to_string(), None).unwrap();
        let mut copy = None;
        for offset in (0..out.packed.size).step_by(100) {
            let chunk = project_send_read_chunk(out.bundle_path.clone(), offset, 100).unwrap();
            copy = Some(project_sync_write_chunk(copy, chunk).unwrap());
        }
        let copy = copy.unwrap();
        let parent = Some(dir.path().to_string_lossy().to_string());
        let apply = |name: &str| project_sync_apply(copy.clone(), "Box".into(), Some("main".into()), None, None, None, parent.clone(), Some(name.into()), None, None);
        assert!(apply("../escape").is_err());
        let applied = apply("copy").unwrap();
        assert!(Path::new(&applied.path).join("draft.txt").exists());
        assert!(project_sync_write_chunk(Some(src.join("x.bundle").to_string_lossy().to_string()), String::new()).is_err());
        project_send_cleanup(out.bundle_path).unwrap();
        project_send_cleanup(copy).unwrap();
    }

    #[test]
    fn packs_history_reports_uncommitted_files_and_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-q", "-b", "main"]).unwrap();
        git(root, &["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "c"]).unwrap();
        std::fs::write(root.join("draft.txt"), "x").unwrap();
        let out = project_send_prepare(root.to_string_lossy().to_string()).unwrap();
        assert_eq!(out.uncommitted, 1);
        assert_eq!(out.branch.as_deref(), Some("main"));
        let first = STANDARD.decode(project_send_read_chunk(out.bundle_path.clone(), 0, 64).unwrap()).unwrap();
        assert!(first.starts_with(b"# v"), "a git bundle header");
        project_send_cleanup(out.bundle_path.clone()).unwrap();
        assert!(!Path::new(&out.bundle_path).exists());
    }
}
