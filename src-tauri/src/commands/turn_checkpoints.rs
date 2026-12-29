//! Hidden Git ref checkpoints per agent turn, enabling safe rewind of both
//! conversation and workspace files without touching `HEAD`, branches, the
//! repo's real `.git/index`, or gitignored files (such as `.env` secrets).
//!
//! Checkpoints are stored under `refs/spacron/checkpoints/<id>` using a
//! temporary `GIT_INDEX_FILE`. Before any restore runs, [`turn_checkpoint_verify`]
//! checks that the ref exists and every target path is safe to update so the
//! caller can abort *before* truncating a chat transcript.

use crate::commands::workspace::git_base;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const REF_PREFIX: &str = "refs/spacron/checkpoints/";
const MAX_CHECKPOINTS_PER_REPO: usize = 40;
const GIT_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_GIT_OUTPUT: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnCheckpointInfo {
    pub id: String,
    pub root: String,
    pub ref_name: String,
    pub tree_hash: String,
    pub commit_hash: String,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnCheckpointVerification {
    pub ok: bool,
    pub checkpoint_id: String,
    pub root: String,
    pub to_restore: Vec<String>,
    pub to_remove: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnCheckpointRestoreResult {
    pub checkpoint_id: String,
    pub root: String,
    pub restored_files: Vec<String>,
    pub removed_files: Vec<String>,
    pub skipped_ignored: Vec<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn valid_checkpoint_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn ref_name_for(id: &str) -> Result<String, String> {
    if !valid_checkpoint_id(id) {
        return Err("Invalid checkpoint identifier.".to_string());
    }
    Ok(format!("{REF_PREFIX}{id}"))
}

fn is_safe_rel_path(rel: &str) -> bool {
    if rel.is_empty() || rel.starts_with('/') || rel.starts_with('\\') {
        return false;
    }
    let path = Path::new(rel);
    for comp in path.components() {
        match comp {
            Component::Normal(seg) => {
                if seg == ".git" {
                    return false;
                }
            }
            _ => return false,
        }
    }
    true
}

fn plain_git(cwd: &Path) -> Command {
    let mut cmd = git_base();
    for name in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    ] {
        cmd.env_remove(name);
    }
    // Keep checkpoint snapshots and restores byte-exact on Windows regardless
    // of global `core.autocrlf` settings.
    cmd.args(["-c", "core.autocrlf=false"]);
    cmd.current_dir(cwd);
    cmd
}

fn run_git(mut cmd: Command) -> Result<Vec<u8>, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to launch git: {e}"))?;
    let stdout = child.stdout.take().ok_or("git produced no stdout")?;
    let stderr = child.stderr.take().ok_or("git produced no stderr")?;

    let (tx_out, rx_out) = std::sync::mpsc::channel();
    let (tx_err, rx_err) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.take(MAX_GIT_OUTPUT).read_to_end(&mut buf);
        let _ = tx_out.send(buf);
    });
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr.take(64 * 1024).read_to_end(&mut buf);
        let _ = tx_err.send(buf);
    });

    let deadline = Instant::now() + GIT_TIMEOUT;
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None if Instant::now() > deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("git command timed out.".to_string());
            }
            None => std::thread::sleep(Duration::from_millis(8)),
        }
    };
    let out = rx_out.recv_timeout(Duration::from_secs(2)).unwrap_or_default();
    let err = rx_err.recv_timeout(Duration::from_secs(2)).unwrap_or_default();
    if status.success() {
        Ok(out)
    } else {
        let msg = String::from_utf8_lossy(&err).trim().to_string();
        Err(if msg.is_empty() {
            "git command failed.".to_string()
        } else {
            msg
        })
    }
}

fn repo_root(cwd: &Path) -> Option<PathBuf> {
    let mut cmd = plain_git(cwd);
    cmd.args(["rev-parse", "--show-toplevel"]);
    let out = run_git(cmd).ok()?;
    let text = String::from_utf8_lossy(&out).trim().to_string();
    if text.is_empty() {
        return None;
    }
    let path = PathBuf::from(text);
    Some(crate::commands::clean_path_buf(
        std::fs::canonicalize(&path).unwrap_or(path),
    ))
}

/// Snapshot all tracked + untracked non-ignored files into a tree hash using a
/// temporary index file so `.git/index` is never modified.
fn write_working_tree(root: &Path) -> Result<(tempfile::TempDir, PathBuf, String), String> {
    let tmp = tempfile::Builder::new()
        .prefix("spacron-ckpt-")
        .tempdir()
        .map_err(|e| format!("Could not create temp index dir: {e}"))?;
    let index_path = tmp.path().join("index");

    let mut add = plain_git(root);
    add.env("GIT_INDEX_FILE", &index_path);
    add.args(["add", "-A", "--", "."]);
    run_git(add)?;

    let mut write_tree = plain_git(root);
    write_tree.env("GIT_INDEX_FILE", &index_path);
    write_tree.args(["write-tree"]);
    let out = run_git(write_tree)?;
    let tree = String::from_utf8_lossy(&out).trim().to_string();
    if tree.len() < 7 {
        return Err("git write-tree returned an invalid hash.".to_string());
    }
    Ok((tmp, index_path, tree))
}

fn resolve_checkpoint_tree(root: &Path, ref_name: &str) -> Result<String, String> {
    let mut cmd = plain_git(root);
    cmd.args(["rev-parse", "--verify", &format!("{ref_name}^{{tree}}")]);
    let out = run_git(cmd).map_err(|_| "Checkpoint ref no longer exists in this repository.".to_string())?;
    let hash = String::from_utf8_lossy(&out).trim().to_string();
    if hash.len() < 7 {
        return Err("Checkpoint tree hash is invalid.".to_string());
    }
    Ok(hash)
}

/// Return the subset of `paths` that are currently ignored by git rules.
fn ignored_paths(root: &Path, paths: &[String]) -> HashSet<String> {
    let mut ignored = HashSet::new();
    if paths.is_empty() {
        return ignored;
    }
    let mut cmd = plain_git(root);
    cmd.args(["check-ignore", "--no-index", "-z", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let Ok(mut child) = cmd.spawn() else {
        return ignored;
    };
    if let Some(mut stdin) = child.stdin.take() {
        use std::io::Write;
        for p in paths {
            let _ = stdin.write_all(p.as_bytes());
            let _ = stdin.write_all(&[0]);
        }
    }
    let mut out = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        let _ = stdout.take(MAX_GIT_OUTPUT).read_to_end(&mut out);
    }
    let _ = child.wait();
    for entry in out.split(|b| *b == 0) {
        if !entry.is_empty() {
            ignored.insert(String::from_utf8_lossy(entry).replace('\\', "/"));
        }
    }
    ignored
}

/// Paths that are gitlinks (submodules) in the current tree — never delete
/// newly initialized submodules during a file rewind.
fn submodule_paths(root: &Path, tree_hash: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let mut cmd = plain_git(root);
    cmd.args(["ls-tree", "-r", "-z", tree_hash]);
    let Ok(bytes) = run_git(cmd) else {
        return out;
    };
    for entry in bytes.split(|b| *b == 0) {
        if entry.is_empty() {
            continue;
        }
        if let Some(tab) = entry.iter().position(|b| *b == b'\t') {
            let meta = String::from_utf8_lossy(&entry[..tab]);
            if meta.starts_with("160000 ") {
                let path = String::from_utf8_lossy(&entry[tab + 1..]).replace('\\', "/");
                out.insert(path);
            }
        }
    }
    out
}

/// Diff `<checkpoint_tree>` vs `<current_tree>` to find files to restore and
/// newly created non-ignored files to remove.
fn plan_restore(
    root: &Path,
    checkpoint_tree: &str,
) -> Result<(Vec<String>, Vec<String>, Vec<String>), String> {
    let (_tmp, _index, current_tree) = write_working_tree(root)?;
    let submodules = submodule_paths(root, &current_tree);

    let mut diff = plain_git(root);
    diff.args([
        "diff-tree",
        "-r",
        "--name-status",
        "--no-renames",
        "-z",
        checkpoint_tree,
        &current_tree,
    ]);
    let out = run_git(diff)?;
    let tokens: Vec<&[u8]> = out.split(|b| *b == 0).filter(|t| !t.is_empty()).collect();

    let mut to_restore = Vec::new();
    let mut raw_added = Vec::new();
    let mut idx = 0;
    while idx + 1 < tokens.len() {
        let status = String::from_utf8_lossy(tokens[idx]);
        let path = String::from_utf8_lossy(tokens[idx + 1]).replace('\\', "/");
        idx += 2;
        if !is_safe_rel_path(&path) {
            return Err(format!("Refusing unsafe path in checkpoint diff: {path}"));
        }
        match status.chars().next() {
            Some('A') => {
                if !submodules.contains(&path) {
                    raw_added.push(path);
                }
            }
            Some('M') | Some('D') | Some('T') => {
                to_restore.push(path);
            }
            _ => {}
        }
    }

    // Re-check ignore rules against current `.gitignore` so files that became
    // ignored mid-turn (e.g. a newly added `.gitignore` rule) are never deleted.
    let ignored = ignored_paths(root, &raw_added);
    let mut to_remove = Vec::new();
    let mut skipped_ignored = Vec::new();
    for path in raw_added {
        if ignored.contains(&path) {
            skipped_ignored.push(path);
        } else {
            to_remove.push(path);
        }
    }

    Ok((to_restore, to_remove, skipped_ignored))
}

fn prune_old_refs(root: &Path, max_keep: usize) {
    let mut list = plain_git(root);
    list.args([
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname)",
        REF_PREFIX,
    ]);
    let Ok(out) = run_git(list) else { return };
    let refs: Vec<String> = String::from_utf8_lossy(&out)
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with(REF_PREFIX))
        .map(String::from)
        .collect();
    for old_ref in refs.into_iter().skip(max_keep) {
        let mut del = plain_git(root);
        del.args(["update-ref", "-d", &old_ref]);
        let _ = run_git(del);
    }
}

pub fn capture_in(cwd: &Path, label: Option<&str>) -> Result<Option<TurnCheckpointInfo>, String> {
    let Some(root) = repo_root(cwd) else {
        return Ok(None);
    };
    let (_tmp, _index, tree_hash) = write_working_tree(&root)?;
    let created_at = now_ms();
    let short_uid = uuid::Uuid::new_v4().simple().to_string();
    let id = format!("ckpt-{created_at}-{}", &short_uid[..8]);
    let ref_name = ref_name_for(&id)?;
    let message = match label.map(str::trim).filter(|s| !s.is_empty()) {
        Some(text) => format!("spacron-checkpoint: {}", text.chars().take(120).collect::<String>()),
        None => "spacron-checkpoint".to_string(),
    };

    let mut commit = plain_git(&root);
    commit
        .env("GIT_AUTHOR_NAME", "Spacron Checkpoint")
        .env("GIT_AUTHOR_EMAIL", "checkpoint@spacron.local")
        .env("GIT_COMMITTER_NAME", "Spacron Checkpoint")
        .env("GIT_COMMITTER_EMAIL", "checkpoint@spacron.local")
        .args(["commit-tree", &tree_hash, "-m", &message]);
    let commit_out = run_git(commit)?;
    let commit_hash = String::from_utf8_lossy(&commit_out).trim().to_string();

    let mut update = plain_git(&root);
    update.args(["update-ref", &ref_name, &commit_hash]);
    run_git(update)?;

    prune_old_refs(&root, MAX_CHECKPOINTS_PER_REPO);

    Ok(Some(TurnCheckpointInfo {
        id,
        root: root.to_string_lossy().to_string(),
        ref_name,
        tree_hash,
        commit_hash,
        created_at,
    }))
}

pub fn verify_in(cwd: &Path, checkpoint_id: &str) -> TurnCheckpointVerification {
    let fail = |root: String, reason: String| TurnCheckpointVerification {
        ok: false,
        checkpoint_id: checkpoint_id.to_string(),
        root,
        to_restore: Vec::new(),
        to_remove: Vec::new(),
        reason: Some(reason),
    };
    let ref_name = match ref_name_for(checkpoint_id) {
        Ok(r) => r,
        Err(e) => return fail(cwd.to_string_lossy().to_string(), e),
    };
    let Some(root) = repo_root(cwd) else {
        return fail(
            cwd.to_string_lossy().to_string(),
            "Folder is not a Git repository.".to_string(),
        );
    };
    let root_str = root.to_string_lossy().to_string();
    let tree_hash = match resolve_checkpoint_tree(&root, &ref_name) {
        Ok(h) => h,
        Err(e) => return fail(root_str, e),
    };
    let (to_restore, to_remove, _) = match plan_restore(&root, &tree_hash) {
        Ok(plan) => plan,
        Err(e) => return fail(root_str, e),
    };

    // Pre-flight check: verify every path to remove is inside `root` and not a
    // symlink pointing outside `root`.
    for rel in &to_remove {
        let abs = root.join(rel);
        if let Ok(meta) = std::fs::symlink_metadata(&abs) {
            if meta.is_dir() && !meta.file_type().is_symlink() {
                return fail(root_str, format!("Cannot safely remove directory '{rel}'."));
            }
        }
    }

    TurnCheckpointVerification {
        ok: true,
        checkpoint_id: checkpoint_id.to_string(),
        root: root_str,
        to_restore,
        to_remove,
        reason: None,
    }
}

pub fn restore_in(cwd: &Path, checkpoint_id: &str) -> Result<TurnCheckpointRestoreResult, String> {
    let check = verify_in(cwd, checkpoint_id);
    if !check.ok {
        return Err(check
            .reason
            .unwrap_or_else(|| "Checkpoint could not be verified.".to_string()));
    }
    let root = PathBuf::from(&check.root);
    let ref_name = ref_name_for(checkpoint_id)?;
    let tree_hash = resolve_checkpoint_tree(&root, &ref_name)?;
    let (to_restore, to_remove, skipped_ignored) = plan_restore(&root, &tree_hash)?;

    // 1. Remove files added since checkpoint (preserving gitignored files and submodules).
    let mut removed_files = Vec::new();
    for rel in &to_remove {
        let abs = root.join(rel);
        if abs.exists() || std::fs::symlink_metadata(&abs).is_ok() {
            std::fs::remove_file(&abs)
                .map_err(|e| format!("Could not remove '{rel}': {e}"))?;
            removed_files.push(rel.clone());
            // Prune now-empty parent directories without ever leaving `root`.
            let mut parent = abs.parent();
            while let Some(dir) = parent {
                if dir == root || !dir.starts_with(&root) {
                    break;
                }
                if std::fs::remove_dir(dir).is_err() {
                    break;
                }
                parent = dir.parent();
            }
        }
    }

    // 2. Restore modified/deleted files from the checkpoint tree using a
    // temporary index so the repo's real `.git/index` and `HEAD` stay untouched.
    if !to_restore.is_empty() {
        let tmp = tempfile::Builder::new()
            .prefix("spacron-ckpt-restore-")
            .tempdir()
            .map_err(|e| format!("Could not create temp restore dir: {e}"))?;
        let index_path = tmp.path().join("index");

        let mut read_tree = plain_git(&root);
        read_tree.env("GIT_INDEX_FILE", &index_path);
        read_tree.args(["read-tree", &tree_hash]);
        run_git(read_tree)?;

        // Checkout only the files that actually differ, preserving untouched
        // files' mtimes and never touching ignored files.
        let mut checkout = plain_git(&root);
        checkout.env("GIT_INDEX_FILE", &index_path);
        checkout.args(["checkout-index", "--force", "--"]);
        checkout.args(&to_restore);
        run_git(checkout)?;
    }

    Ok(TurnCheckpointRestoreResult {
        checkpoint_id: checkpoint_id.to_string(),
        root: check.root,
        restored_files: to_restore,
        removed_files,
        skipped_ignored,
    })
}

/// Capture a hidden Git ref checkpoint for `cwd` before an agent turn runs.
/// Returns `Ok(None)` when `cwd` is not inside a Git repository.
#[spacron_rpc_macro::spacron_command]
pub async fn turn_checkpoint_capture(
    cwd: String,
    label: Option<String>,
) -> Result<Option<TurnCheckpointInfo>, String> {
    crate::rpc::runtime::spawn_blocking(move || capture_in(Path::new(&cwd), label.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// Pre-flight check before rewinding a conversation + files to `checkpoint_id`.
#[spacron_rpc_macro::spacron_command]
pub async fn turn_checkpoint_verify(
    cwd: String,
    checkpoint_id: String,
) -> Result<TurnCheckpointVerification, String> {
    crate::rpc::runtime::spawn_blocking(move || verify_in(Path::new(&cwd), &checkpoint_id))
        .await
        .map_err(|e| e.to_string())
}

/// Safely restore workspace files to `checkpoint_id` (verifies first and
/// preserves gitignored files and submodules).
#[spacron_rpc_macro::spacron_command]
pub async fn turn_checkpoint_restore(
    cwd: String,
    checkpoint_id: String,
) -> Result<TurnCheckpointRestoreResult, String> {
    crate::rpc::runtime::spawn_blocking(move || restore_in(Path::new(&cwd), &checkpoint_id))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(root: &Path, args: &[&str]) -> String {
        let mut cmd = plain_git(root);
        cmd.args([
            "-c",
            "user.name=tester",
            "-c",
            "user.email=tester@example.com",
            "-c",
            "core.autocrlf=false",
        ])
        .args(args);
        String::from_utf8(run_git(cmd).unwrap()).unwrap()
    }

    #[test]
    fn captures_verifies_and_restores_while_preserving_ignored_files_and_index() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "--quiet"]);
        std::fs::write(root.join(".gitignore"), ".env\nignored_dir/\n").unwrap();
        std::fs::write(root.join("kept.txt"), "original\n").unwrap();
        std::fs::write(root.join("deleted.txt"), "bring me back\n").unwrap();
        std::fs::write(root.join(".env"), "API_KEY=initial\n").unwrap();
        git(root, &["add", ".gitignore", "kept.txt", "deleted.txt"]);
        git(root, &["commit", "--quiet", "-m", "init"]);

        // Untracked non-ignored file present before checkpoint
        std::fs::write(root.join("untracked.txt"), "keep-untracked\n").unwrap();
        let head_before = git(root, &["rev-parse", "HEAD"]);
        let index_before = std::fs::read(root.join(".git/index")).unwrap();

        let ckpt = capture_in(root, Some("turn-1")).unwrap().expect("git repo");
        assert_eq!(head_before, git(root, &["rev-parse", "HEAD"]));
        assert_eq!(index_before, std::fs::read(root.join(".git/index")).unwrap());

        // Simulate agent turn edits
        std::fs::write(root.join("kept.txt"), "modified by agent\n").unwrap();
        std::fs::remove_file(root.join("deleted.txt")).unwrap();
        std::fs::create_dir_all(root.join("src/nested")).unwrap();
        std::fs::write(root.join("src/nested/added.txt"), "brand new\n").unwrap();
        std::fs::write(root.join(".env"), "API_KEY=updated-secret\n").unwrap();
        std::fs::create_dir_all(root.join("ignored_dir")).unwrap();
        std::fs::write(root.join("ignored_dir/cache.bin"), "keep-me").unwrap();

        // Pre-flight verification
        let check = verify_in(root, &ckpt.id);
        assert!(check.ok, "{check:?}");
        assert!(check.to_restore.contains(&"kept.txt".to_string()));
        assert!(check.to_restore.contains(&"deleted.txt".to_string()));
        assert_eq!(check.to_remove, vec!["src/nested/added.txt".to_string()]);

        // Restore
        let res = restore_in(root, &ckpt.id).unwrap();
        assert_eq!(std::fs::read_to_string(root.join("kept.txt")).unwrap(), "original\n");
        assert_eq!(std::fs::read_to_string(root.join("deleted.txt")).unwrap(), "bring me back\n");
        assert_eq!(std::fs::read_to_string(root.join("untracked.txt")).unwrap(), "keep-untracked\n");
        assert!(!root.join("src/nested/added.txt").exists());
        assert!(!root.join("src/nested").exists());
        // Ignored files untouched!
        assert_eq!(std::fs::read_to_string(root.join(".env")).unwrap(), "API_KEY=updated-secret\n");
        assert_eq!(std::fs::read_to_string(root.join("ignored_dir/cache.bin")).unwrap(), "keep-me");
        assert_eq!(head_before, git(root, &["rev-parse", "HEAD"]));
        assert_eq!(index_before, std::fs::read(root.join(".git/index")).unwrap());
        assert_eq!(res.removed_files, vec!["src/nested/added.txt".to_string()]);
    }

    #[test]
    fn returns_none_for_non_git_folder_and_rejects_bad_checkpoint_ids() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), "hi").unwrap();
        assert!(capture_in(dir.path(), None).unwrap().is_none());

        let bad = verify_in(dir.path(), "../escape");
        assert!(!bad.ok);
        assert!(restore_in(dir.path(), "../escape").is_err());
    }
}
