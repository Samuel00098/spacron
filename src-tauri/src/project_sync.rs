//! Moving a project's work between this computer and a server, both ways.
//!
//! [`pack`] writes a git bundle holding the commits plus one extra commit, the
//! *snapshot*: the folder as it is now, with uncommitted and new files. The
//! project's own index, branches and files are not touched. The other machine
//! puts the snapshot in a new folder ([`apply_new`]) or in the copy it already
//! has ([`apply_existing`]), where the same files show up as uncommitted again.
//!
//! A copy that changed since the two last matched is never overwritten: the
//! incoming work is saved there on its own branch instead.
//!
//! Files git ignores (`.env`, `node_modules`) do not travel, except `.env` files
//! the user agrees to send ([`write_private`]). Used by the desktop
//! (`commands/remote_send.rs`) and by the server (`remote/receive.rs`).

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

/// Work moved between machines arrives under this ref, inside the bundle.
const SNAPSHOT_REF: &str = "refs/spacron/moved";
const NO_ID: [&str; 4] = ["-c", "user.name=Spacron", "-c", "user.email=agent@spacron.local"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Packed {
    pub size: u64,
    pub origin_url: Option<String>,
    /// None when no branch is checked out.
    pub branch: Option<String>,
    pub head: String,
    /// The folder's exact content; what "unchanged since the move" compares.
    pub tree: String,
    /// The project's place inside its repository, "" for the top folder.
    pub prefix: String,
    /// Files that were changed but not committed. They travel too.
    pub uncommitted: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub path: String,
    /// Set when this copy had changes of its own: nothing in the folder was
    /// touched, and the incoming work is on this branch.
    pub saved_branch: Option<String>,
    /// Non-fatal notices (for example, submodules or Git LFS that could not be fetched).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

fn run(dir: &Path, index: Option<&Path>, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(dir).args(args).env("GIT_TERMINAL_PROMPT", "0");
    if let Some(index) = index {
        cmd.env("GIT_INDEX_FILE", index);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| format!("Could not run git (is it installed?): {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    run(dir, None, args)
}

/// The repository's top folder for a project folder.
pub fn top_folder(root: &Path) -> Result<PathBuf, String> {
    let up = git(root, &["rev-parse", "--show-cdup"])
        .map_err(|_| "Only git projects can be moved. Run `git init` and make a commit first.".to_string())?;
    let mut top = root.to_path_buf();
    for _ in up.split('/').filter(|part| *part == "..") {
        top.pop();
    }
    Ok(top)
}

fn git_path(top: &Path, name: &str) -> Result<PathBuf, String> {
    // Relative to `top`, or absolute in a linked worktree; `join` handles both.
    Ok(top.join(git(top, &["rev-parse", "--git-path", name])?))
}

fn check_ready(top: &Path) -> Result<(), String> {
    git(top, &["rev-parse", "--verify", "-q", "HEAD"])
        .map_err(|_| "This project has no commits yet. Commit your work first, then move it.".to_string())?;
    for name in ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"] {
        if git_path(top, name)?.exists() {
            return Err(format!("{} is in the middle of a merge or rebase. Finish it first, then try again.", top.display()));
        }
    }
    Ok(())
}

/// A scratch index, removed when dropped.
struct ScratchIndex(PathBuf);

impl ScratchIndex {
    /// A copy of the project's index, so unchanged files are not hashed again
    /// and tracked-but-ignored files and file modes are kept. The copy keeps the
    /// index's own time: git only re-reads a file edited in the same second as
    /// its entry when the index is not newer, so a fresh time would hide that edit.
    fn of(top: &Path) -> Result<Self, String> {
        let scratch = Self(std::env::temp_dir().join(format!("spacron-index-{}", uuid::Uuid::new_v4().simple())));
        let own = git_path(top, "index")?;
        if own.is_file() {
            let copy = || {
                let written = std::fs::metadata(&own)?.modified()?;
                std::fs::copy(&own, &scratch.0)?;
                std::fs::File::options().write(true).open(&scratch.0)?.set_modified(written)
            };
            copy().map_err(|e| format!("Could not read the project's git index: {e}"))?;
        } else {
            run(top, Some(&scratch.0), &["read-tree", "HEAD"])?;
        }
        Ok(scratch)
    }
}

impl Drop for ScratchIndex {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        let _ = std::fs::remove_file(self.0.with_extension("lock"));
    }
}

/// Write the folder as it is now to a git tree, through a scratch index.
fn current_tree(top: &Path) -> Result<(ScratchIndex, String), String> {
    let index = ScratchIndex::of(top)?;
    run(top, Some(&index.0), &["add", "-A"]).map_err(|e| format!("Could not read the project's files: {e}"))?;
    let tree = run(top, Some(&index.0), &["write-tree"])?;
    Ok((index, tree))
}

/// Pack the project at `root` into `bundle`. With `base`, a commit the other
/// machine already has, only what came after it is packed.
pub fn pack(root: &Path, bundle: &Path, base: Option<&str>) -> Result<Packed, String> {
    let top = top_folder(root)?;
    check_ready(&top)?;
    if git(&top, &["rev-parse", "--is-shallow-repository"])? == "true" {
        return Err("This copy has only part of the project's history. Run `git fetch --unshallow` first, then move it.".into());
    }
    crate::commands::workspace::ensure_spacron_excluded(&top);
    let head = git(&top, &["rev-parse", "HEAD"])?;
    let (_index, tree) = current_tree(&top)?;
    let uncommitted = git(&top, &["diff-tree", "-r", "--name-only", "HEAD^{tree}", &tree])?.lines().count();
    let snapshot = {
        // Dated like its parent, so packing the same files twice gives the same
        // commit, and work already merged on the other side is recognised.
        let when = git(&top, &["show", "-s", "--format=%ct +0000", "HEAD"])?;
        let mut cmd = Command::new("git");
        cmd.arg("-C").arg(&top).args(NO_ID).args(["commit-tree", &tree, "-p", &head, "-m", "Uncommitted work moved by Spacron"]);
        for who in ["AUTHOR", "COMMITTER"] {
            cmd.env(format!("GIT_{who}_DATE"), &when)
                .env(format!("GIT_{who}_NAME"), "Spacron")
                .env(format!("GIT_{who}_EMAIL"), "agent@spacron.local");
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let out = cmd.output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(format!("Could not save the uncommitted work: {}", String::from_utf8_lossy(&out.stderr).trim()));
        }
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    let origin_url = git(&top, &["remote", "get-url", "origin"]).ok().filter(|u| !u.is_empty());
    let branch = git(&top, &["symbolic-ref", "-q", "--short", "HEAD"]).ok().filter(|b| !b.is_empty());
    let prefix = git(root, &["rev-parse", "--show-prefix"])?.trim_end_matches('/').to_string();
    let bundle_str = bundle.to_string_lossy().to_string();
    let base = base.filter(|b| valid_commit(b) && git(&top, &["cat-file", "-e", &format!("{b}^{{commit}}")]).is_ok());

    git(&top, &["update-ref", SNAPSHOT_REF, &snapshot])?;
    let packed = match base {
        Some(base) => git(&top, &["bundle", "create", "-q", &bundle_str, SNAPSHOT_REF, "--branches", "--not", base]),
        None => git(&top, &["bundle", "create", "-q", &bundle_str, "--branches", "--tags", "--remotes", SNAPSHOT_REF]),
    };
    let _ = git(&top, &["update-ref", "-d", SNAPSHOT_REF]);
    packed.map_err(|e| format!("Could not pack the project: {e}"))?;
    let size = std::fs::metadata(bundle).map_err(|e| e.to_string())?.len();
    Ok(Packed { size, origin_url, branch, head, tree, prefix, uncommitted })
}

/// Where a copy of a project stands, to compare it with the copy elsewhere.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyState {
    /// The project's Git address as `host/owner/name`; None without one.
    pub repo: Option<String>,
    pub prefix: String,
    pub head: String,
    pub tree: String,
    /// Everything is committed.
    pub clean: bool,
    /// The other copy's commit is part of this copy's history.
    pub contains: bool,
}

pub fn state(root: &Path, other: Option<&str>) -> Result<CopyState, String> {
    let top = top_folder(root)?;
    let head = git(&top, &["rev-parse", "--verify", "-q", "HEAD"])
        .map_err(|_| "This project has no commits yet. Commit your work first, then try again.".to_string())?;
    crate::commands::workspace::ensure_spacron_excluded(&top);
    let (_index, tree) = current_tree(&top)?;
    Ok(CopyState {
        repo: crate::remote::link_folders::repo_of(&top),
        prefix: git(root, &["rev-parse", "--show-prefix"])?.trim_end_matches('/').to_string(),
        clean: git(&top, &["rev-parse", "HEAD^{tree}"])? == tree,
        contains: other.is_some_and(|c| valid_commit(c) && git(&top, &["merge-base", "--is-ancestor", c, "HEAD"]).is_ok()),
        head,
        tree,
    })
}

const MAX_PRIVATE: usize = 40;
const MAX_PRIVATE_SIZE: u64 = 256 * 1024;

/// Directories whose ignored contents are build artifacts, caches or
/// dependencies rather than local configuration files worth syncing.
const SKIP_IGNORED_DIRS: &[&str] = &[
    ".git", ".spacron", "node_modules", "target", "dist", "build", "out",
    ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache", ".parcel-cache",
    ".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache",
    ".gradle", "pods", "deriveddata", "vendor", "coverage", ".nyc_output",
    ".idea", ".vs", "bin", "obj", "tmp", "temp",
];

const SKIP_IGNORED_EXTS: &[&str] = &[
    ".log", ".lock", ".map", ".tmp", ".bak", ".swp", ".pyc", ".pyo", ".class",
    ".o", ".obj", ".exe", ".dll", ".so", ".dylib", ".a", ".lib", ".pdb",
    ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".wasm",
    ".tsbuildinfo", ".ds_store",
];

/// An ignored local file (such as `.env` or local config). Files like these
/// often hold secrets, so they only travel when the user says so.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrivateFile {
    /// Inside the project folder, with `/` between the parts.
    pub path: String,
    pub text: String,
}

fn is_env_name(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or_default();
    name == ".env" || name.starts_with(".env.")
}

fn private_name(path: &str) -> bool {
    if path.is_empty() || path.contains(['\\', ':', '\0']) {
        return false;
    }
    let parts: Vec<&str> = path.split('/').collect();
    let Some((&name, dirs)) = parts.split_last() else { return false };
    if name.is_empty() || name == "." || name == ".." {
        return false;
    }
    let lower_name = name.to_ascii_lowercase();
    if SKIP_IGNORED_EXTS.iter().any(|ext| lower_name.ends_with(ext)) || lower_name == "thumbs.db" {
        return false;
    }
    for seg in dirs {
        if seg.is_empty() || *seg == "." || *seg == ".." {
            return false;
        }
        let lower = seg.to_ascii_lowercase();
        if SKIP_IGNORED_DIRS.iter().any(|skip| lower == *skip) {
            return false;
        }
    }
    !SKIP_IGNORED_DIRS.iter().any(|skip| lower_name == *skip)
}

/// Ignored text files in a project worth offering to send (`.env*` first,
/// followed by other small ignored config/local files), without following links.
pub fn private_files(root: &Path) -> Result<Vec<PrivateFile>, String> {
    let listed = git(root, &["ls-files", "-z", "--others", "--ignored", "--exclude-standard"])?;
    let mut env_paths: Vec<&str> = Vec::new();
    let mut other_paths: Vec<&str> = Vec::new();
    for p in listed.split('\0').filter(|p| private_name(p)) {
        if is_env_name(p) {
            env_paths.push(p);
        } else {
            other_paths.push(p);
        }
    }
    env_paths.sort_unstable();
    other_paths.sort_unstable();
    Ok(env_paths
        .into_iter()
        .chain(other_paths)
        .filter(|p| std::fs::symlink_metadata(root.join(p)).is_ok_and(|m| m.is_file() && m.len() <= MAX_PRIVATE_SIZE))
        .filter_map(|p| {
            let text = std::fs::read_to_string(root.join(p)).ok()?;
            (!text.contains('\0')).then(|| PrivateFile { path: p.to_string(), text })
        })
        .take(MAX_PRIVATE)
        .collect())
}

/// Which of `paths` this copy does not have and could take.
pub fn private_missing(root: &Path, paths: &[String]) -> Vec<String> {
    let Ok(real_root) = std::fs::canonicalize(root) else { return Vec::new() };
    paths
        .iter()
        .filter(|p| private_name(p))
        .filter(|p| {
            let file = root.join(p.as_str());
            std::fs::symlink_metadata(&file).is_err()
                // A linked folder could lead out of the project.
                && file.parent().and_then(|d| std::fs::canonicalize(d).ok()).is_some_and(|d| d.starts_with(&real_root))
                // Anywhere git would pick it up, a secret could end up in a commit.
                && git(root, &["check-ignore", "-q", "--", p.as_str()]).is_ok()
        })
        .take(MAX_PRIVATE)
        .cloned()
        .collect()
}

/// Add the files this copy lacks. One that is already here is never replaced.
pub fn write_private(root: &Path, files: &[PrivateFile]) -> Result<Vec<String>, String> {
    use std::io::Write;
    let missing = private_missing(root, &files.iter().map(|f| f.path.clone()).collect::<Vec<_>>());
    for file in files.iter().filter(|f| missing.contains(&f.path)) {
        if file.text.len() as u64 > MAX_PRIVATE_SIZE {
            return Err(format!("{} is too large to send.", file.path));
        }
        let mut open = std::fs::OpenOptions::new();
        open.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            open.mode(0o600);
        }
        open.open(root.join(&file.path))
            .and_then(|mut f| f.write_all(file.text.as_bytes()))
            .map_err(|e| format!("Could not write {}: {e}", file.path))?;
    }
    Ok(missing)
}

/// Commit ids come from the other machine and end up as git arguments.
fn valid_commit(id: &str) -> bool {
    (40..=64).contains(&id.len()) && id.bytes().all(|c| c.is_ascii_hexdigit())
}

fn valid_branch(top: &Path, name: &str) -> bool {
    !name.starts_with('-') && git(top, &["check-ref-format", "--branch", name]).is_ok()
}

fn valid_prefix(prefix: &str) -> bool {
    prefix.split('/').all(|p| p != ".." && p != ".git" && !p.contains(['\\', ':'])) && !prefix.starts_with('/')
}

/// Put a packed project in `dest`, a folder that does not exist yet.
pub fn apply_new(bundle: &Path, dest: &Path, prefix: &str, branch: Option<&str>, origin_url: Option<&str>) -> Result<Applied, String> {
    if dest.exists() {
        return Err(format!("{} already exists. Pick another name.", dest.display()));
    }
    if !valid_prefix(prefix) {
        return Err("Invalid project folder.".into());
    }
    let result = (|| {
        std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
        git(dest, &["init", "-q"])?;
        crate::commands::workspace::ensure_spacron_excluded(dest);
        git(dest, &[
            "fetch", "-q", "--update-head-ok", &bundle.to_string_lossy(),
            "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*", "+refs/remotes/*:refs/remotes/*",
            &format!("+{SNAPSHOT_REF}:{SNAPSHOT_REF}"),
        ])?;
        let head = git(dest, &["rev-parse", &format!("{SNAPSHOT_REF}^")])?;
        match branch.filter(|b| valid_branch(dest, b)) {
            Some(b) => {
                git(dest, &["symbolic-ref", "HEAD", &format!("refs/heads/{b}")])?;
                git(dest, &["update-ref", &format!("refs/heads/{b}"), &head])?;
            }
            None => {
                git(dest, &["update-ref", "--no-deref", "HEAD", &head])?;
            }
        }
        if let Some(url) = origin_url.map(str::trim).filter(|u| !u.is_empty() && !u.starts_with('-')) {
            git(dest, &["remote", "add", "origin", url])?;
            if let Some(b) = branch {
                let _ = git(dest, &["branch", "-q", &format!("--set-upstream-to=origin/{b}")]);
            }
        }
        git(dest, &["read-tree", "--reset", "-u", SNAPSHOT_REF])?;
        // Back to HEAD in the index, so what was uncommitted still is.
        git(dest, &["reset", "-q"])?;
        git(dest, &["update-ref", "-d", SNAPSHOT_REF])?;
        Ok::<_, String>(())
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_dir_all(dest);
        return Err(format!("Could not set up the project: {e}"));
    }
    let warnings = hydrate_extras(dest);
    Ok(Applied { path: dest.join(prefix).to_string_lossy().trim_end_matches(['/', '\\']).to_string(), saved_branch: None, warnings })
}

/// Best-effort submodule init and Git LFS pull after unpacking a repository.
/// Never fails the sync: offline or unauthenticated extras are reported as warnings.
fn hydrate_extras(top: &Path) -> Vec<String> {
    let mut warnings = Vec::new();
    if top.join(".gitmodules").is_file() {
        if let Err(e) = git(top, &["submodule", "update", "--init", "--recursive"]) {
            warnings.push(format!("Submodules could not be updated automatically: {e}"));
        }
    }
    let uses_lfs = top.join(".lfsconfig").is_file()
        || std::fs::read_to_string(top.join(".gitattributes")).is_ok_and(|t| t.contains("filter=lfs"));
    if uses_lfs {
        if let Err(e) = git(top, &["lfs", "pull"]) {
            warnings.push(format!("Git LFS files could not be pulled automatically: {e}"));
        }
    }
    warnings
}

/// Sync any additional local branches packed in `bundle` without touching
/// checked-out worktrees or overwriting branches that diverged locally.
fn sync_extra_branches(top: &Path, bundle: &Path, active_branch: Option<&str>) {
    let ns = format!("refs/spacron/branches-{}", uuid::Uuid::new_v4().simple());
    if git(top, &["fetch", "-q", "--no-tags", &bundle.to_string_lossy(), &format!("+refs/heads/*:{ns}/*")]).is_err() {
        return;
    }
    let worktree_branches: std::collections::HashSet<String> = git(top, &["worktree", "list", "--porcelain"])
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.strip_prefix("branch "))
        .map(str::to_string)
        .collect();
    let prefix = format!("{ns}/");
    let listed = git(top, &["for-each-ref", "--format=%(refname) %(objectname)", &ns]).unwrap_or_default();
    for line in listed.lines() {
        let Some((refname, oid)) = line.split_once(' ') else { continue };
        let Some(name) = refname.strip_prefix(&prefix) else { continue };
        let _ = git(top, &["update-ref", "-d", refname]);
        if active_branch == Some(name) || !valid_branch(top, name) || !valid_commit(oid) {
            continue;
        }
        let target = format!("refs/heads/{name}");
        if worktree_branches.contains(&target) {
            continue;
        }
        let exists = git(top, &["rev-parse", "--verify", "-q", &target]).is_ok();
        let can_update = !exists || git(top, &["merge-base", "--is-ancestor", &target, oid]).is_ok();
        if can_update {
            let _ = git(top, &["update-ref", "-m", "spacron: synced branch", &target, oid]);
        }
    }
}

/// What both machines held when they last matched.
pub struct Synced<'a> {
    pub head: &'a str,
    pub tree: &'a str,
}

/// Bring packed work into the copy at `root`. Only a copy that is exactly as it
/// was at `synced` is updated; otherwise the work goes to a new branch.
pub fn apply_existing(bundle: &Path, root: &Path, branch: Option<&str>, synced: Synced, from: &str) -> Result<Applied, String> {
    let top = top_folder(root)?;
    check_ready(&top)?;
    let incoming_ref = format!("refs/spacron/incoming-{}", uuid::Uuid::new_v4().simple());
    git(&top, &["fetch", "-q", "--no-tags", &bundle.to_string_lossy(), &format!("+{SNAPSHOT_REF}:{incoming_ref}")])
        .map_err(|e| format!("Could not read the incoming work: {e}"))?;
    let result = apply_fetched(&top, &incoming_ref, branch, synced, from);
    let _ = git(&top, &["update-ref", "-d", &incoming_ref]);
    let saved_branch = result?;
    sync_extra_branches(&top, bundle, branch);
    let warnings = if saved_branch.is_none() { hydrate_extras(&top) } else { Vec::new() };
    Ok(Applied { path: root.to_string_lossy().to_string(), saved_branch, warnings })
}

fn apply_fetched(top: &Path, incoming: &str, branch: Option<&str>, synced: Synced, from: &str) -> Result<Option<String>, String> {
    let snapshot = git(top, &["rev-parse", incoming])?;
    let head = git(top, &["rev-parse", &format!("{incoming}^")])?;
    let tree = git(top, &["rev-parse", &format!("{incoming}^{{tree}}")])?;
    let work = if git(top, &["rev-parse", &format!("{incoming}^^{{tree}}")])? == tree { &head } else { &snapshot };

    if head == synced.head && tree == synced.tree {
        return Ok(None); // nothing new came in; changes here are fine
    }
    let own_head = git(top, &["rev-parse", "HEAD"])?;
    if work != &own_head && git(top, &["merge-base", "--is-ancestor", work, "HEAD"]).is_ok() {
        // Already here: the user merged the branch an earlier move left.
        // `HEAD` moving on without any incoming work also lands here.
        return Ok(None);
    }
    let (index, own_tree) = current_tree(top)?;
    if own_head == head && own_tree == tree {
        return Ok(None);
    }

    let own_branch = git(top, &["symbolic-ref", "-q", "--short", "HEAD"]).ok().filter(|b| !b.is_empty());
    let branch = branch.filter(|b| valid_branch(top, b));
    let unchanged = own_head == synced.head && own_tree == synced.tree;
    if !unchanged || !branch_is_free(top, branch, own_branch.as_deref(), &head)? || hides_a_file(top, &own_tree, &tree)? {
        let name = free_branch(top, from)?;
        git(top, &["branch", "--no-track", &name, work])?;
        return Ok(Some(name));
    }

    // Files first: git refuses here, before anything moved, if one is in the way.
    run(top, Some(&index.0), &["read-tree", "-m", "-u", &own_tree, &tree])
        .map_err(|e| format!("Could not update the files in {}: {e}", top.display()))?;
    match branch {
        Some(b) => {
            git(top, &["update-ref", "-m", "spacron: moved work", &format!("refs/heads/{b}"), &head])?;
            git(top, &["symbolic-ref", "HEAD", &format!("refs/heads/{b}")])?;
        }
        None => {
            git(top, &["update-ref", "--no-deref", "-m", "spacron: moved work", "HEAD", &head])?;
        }
    }
    git(top, &["reset", "-q"])?;
    Ok(None)
}

/// Can `branch` be set to `head` here without losing commits or pulling it from
/// under another worktree?
fn branch_is_free(top: &Path, branch: Option<&str>, own: Option<&str>, head: &str) -> Result<bool, String> {
    let Some(branch) = branch else { return Ok(true) };
    if own == Some(branch) {
        return Ok(true); // the caller compared its commit with the last sync
    }
    let full = format!("refs/heads/{branch}");
    let used = git(top, &["worktree", "list", "--porcelain"])?.lines().any(|l| l.strip_prefix("branch ") == Some(&full));
    let exists = git(top, &["rev-parse", "--verify", "-q", &full]).is_ok();
    Ok(!used && (!exists || git(top, &["merge-base", "--is-ancestor", &full, head]).is_ok()))
}

/// Would an incoming new file replace one that is here but ignored by git?
fn hides_a_file(top: &Path, own: &str, incoming: &str) -> Result<bool, String> {
    let added = git(top, &["diff-tree", "-r", "-z", "--no-renames", "--diff-filter=A", "--name-only", own, incoming])?;
    let own_files = |path: &str| git(top, &["ls-tree", "--name-only", own, "--", path]).is_ok_and(|s| !s.is_empty());
    Ok(added.split('\0').filter(|p| !p.is_empty()).any(|p| {
        let here = top.join(p);
        // A tracked file whose name only differs in case, or a folder being
        // replaced, is git's business; a loose file is the user's.
        here.is_file() && !own_files(p) && git(top, &["check-ignore", "-q", "--", p]).is_ok()
    }))
}

fn free_branch(top: &Path, from: &str) -> Result<String, String> {
    let slug: String = from.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let slug = slug.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    let slug = if slug.is_empty() { "other".to_string() } else { slug.chars().take(40).collect() };
    (1..1000)
        .map(|n| if n == 1 { format!("spacron/from-{slug}") } else { format!("spacron/from-{slug}-{n}") })
        .find(|name| git(top, &["rev-parse", "--verify", "-q", &format!("refs/heads/{name}")]).is_err())
        .ok_or_else(|| "Too many saved branches; delete some `spacron/from-…` branches first.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn commit(dir: &Path, message: &str) {
        git(dir, &["add", "-A"]).unwrap();
        git(dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", message]).unwrap();
    }

    fn write(dir: &Path, name: &str, text: &str) {
        let path = dir.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn read(dir: &Path, name: &str) -> String {
        std::fs::read_to_string(dir.join(name)).unwrap_or_default().replace("\r\n", "\n")
    }

    /// A project with a commit, an edit, a new file, a deletion and an ignored file.
    fn project(tmp: &Path) -> PathBuf {
        let root = tmp.join("pc");
        std::fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]).unwrap();
        write(&root, ".gitignore", ".env\n");
        write(&root, "a.txt", "one\n");
        write(&root, "gone.txt", "x\n");
        commit(&root, "first");
        write(&root, "a.txt", "two\n");
        write(&root, "src/new.txt", "new\n");
        std::fs::remove_file(root.join("gone.txt")).unwrap();
        write(&root, ".env", "SECRET=1\n");
        root
    }

    fn moved(tmp: &Path) -> (PathBuf, PathBuf, Packed) {
        let pc = project(tmp);
        let bundle = tmp.join("out.bundle");
        let packed = pack(&pc, &bundle, None).unwrap();
        let server = tmp.join("server");
        apply_new(&bundle, &server, &packed.prefix, packed.branch.as_deref(), Some("https://example.com/r.git")).unwrap();
        (pc, server, packed)
    }

    fn back(tmp: &Path, from: &Path, to: &Path, synced: &Packed) -> (Applied, Packed) {
        let bundle = tmp.join("back.bundle");
        let packed = pack(from, &bundle, Some(&synced.head)).unwrap();
        let applied = apply_existing(&bundle, to, packed.branch.as_deref(), Synced { head: &synced.head, tree: &synced.tree }, "My Server").unwrap();
        (applied, packed)
    }

    #[test]
    fn uncommitted_work_arrives_uncommitted_and_the_sender_is_untouched() {
        let tmp = tempfile::tempdir().unwrap();
        let pc = project(tmp.path());
        git(&pc, &["add", "a.txt"]).unwrap();
        let status = git(&pc, &["status", "--porcelain"]).unwrap();
        let bundle = tmp.path().join("out.bundle");
        let packed = pack(&pc, &bundle, None).unwrap();
        assert_eq!(git(&pc, &["status", "--porcelain"]).unwrap(), status);
        assert!(git(&pc, &["for-each-ref", "refs/spacron"]).unwrap().is_empty());
        assert_eq!((packed.uncommitted, packed.branch.as_deref()), (3, Some("main")));

        let server = tmp.path().join("server");
        apply_new(&bundle, &server, "", Some("main"), Some("https://example.com/r.git")).unwrap();
        assert_eq!((read(&server, "a.txt").as_str(), read(&server, "src/new.txt").as_str()), ("two\n", "new\n"));
        assert!(!server.join("gone.txt").exists() && !server.join(".env").exists());
        assert_eq!(git(&server, &["rev-parse", "HEAD"]).unwrap(), packed.head);
        assert_eq!(git(&server, &["status", "--porcelain"]).unwrap().lines().count(), 3);
        assert_eq!(git(&server, &["remote", "get-url", "origin"]).unwrap(), "https://example.com/r.git");
        assert!(apply_new(&bundle, &server, "", None, None).is_err(), "never into a folder that exists");
    }

    /// An edit that leaves size and time as git last saw them, which is what a
    /// quick edit looks like where git compares whole seconds.
    #[test]
    fn an_edit_in_the_same_second_as_the_index_is_not_missed() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("pc");
        std::fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]).unwrap();
        git(&root, &["config", "core.trustctime", "false"]).unwrap();
        let then = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
        let set_time = |path: PathBuf| std::fs::File::options().write(true).open(path).unwrap().set_modified(then).unwrap();
        write(&root, "a.txt", "one\n");
        set_time(root.join("a.txt"));
        commit(&root, "first");
        let before = git(&root, &["rev-parse", "HEAD^{tree}"]).unwrap();
        write(&root, "a.txt", "two\n");
        set_time(root.join("a.txt"));
        set_time(root.join(".git").join("index"));
        assert_ne!(current_tree(&root).unwrap().1, before);
    }

    #[test]
    fn two_copies_can_be_compared() {
        let tmp = tempfile::tempdir().unwrap();
        let (pc, server, _) = moved(tmp.path());
        let here = state(&pc, None).unwrap();
        let there = state(&server, Some(&here.head)).unwrap();
        assert_eq!((&here.head, &here.tree), (&there.head, &there.tree));
        assert!(there.contains && !here.contains && !here.clean);
        assert_eq!(there.repo.as_deref(), Some("example.com/r"));

        commit(&server, "on the server");
        let there = state(&server, Some(&here.head)).unwrap();
        assert!(there.contains && there.clean);
        // The PC does not even have that commit; and an id is never an option.
        assert!(!state(&pc, Some(&there.head)).unwrap().contains);
        assert!(!state(&pc, Some("--all")).unwrap().contains);
        assert!(state(tmp.path(), None).is_err());
    }

    #[test]
    fn settings_files_are_added_but_never_replaced_or_put_where_git_sees_them() {
        let tmp = tempfile::tempdir().unwrap();
        let (pc, server, _) = moved(tmp.path());
        write(&pc, "src/.env", "INNER=1\n");
        write(&pc, "node_modules/x/.env", "NO=1\n");
        let files = private_files(&pc).unwrap();
        assert_eq!(files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), [".env", "src/.env"]);

        write(&server, ".env", "OWN=1\n");
        assert_eq!(write_private(&server, &files).unwrap(), ["src/.env"]);
        assert_eq!((read(&server, ".env").as_str(), read(&server, "src/.env").as_str()), ("OWN=1\n", "INNER=1\n"));

        let bad = |path: &str| write_private(&server, &[PrivateFile { path: path.into(), text: "x".into() }]).unwrap().is_empty();
        for path in ["../.env", ".git/.env", "a.txt", "/tmp/.env", "none/.env", ".env.local", "C:/.env"] {
            assert!(bad(path), "{path}");
        }
    }

    #[test]
    fn work_comes_back_with_commits_edits_and_deletions() {
        let tmp = tempfile::tempdir().unwrap();
        let (pc, server, synced) = moved(tmp.path());
        commit(&server, "on the server");
        write(&server, "a.txt", "three\n");
        std::fs::remove_file(server.join("src/new.txt")).unwrap();
        let (applied, packed) = back(tmp.path(), &server, &pc, &synced);
        assert_eq!(applied.saved_branch, None);
        assert_eq!(read(&pc, "a.txt"), "three\n");
        assert!(!pc.join("src/new.txt").exists());
        assert_eq!(read(&pc, ".env"), "SECRET=1\n", "ignored files stay");
        assert_eq!(git(&pc, &["rev-parse", "HEAD"]).unwrap(), packed.head);
        assert_eq!(git(&pc, &["log", "-1", "--format=%s"]).unwrap(), "on the server");
        assert_eq!(current_tree(&pc).unwrap().1, packed.tree);
        // And out again, to the copy the server still has.
        write(&pc, "a.txt", "four\n");
        assert_eq!(back(tmp.path(), &pc, &server, &packed).0.saved_branch, None);
        assert_eq!(read(&server, "a.txt"), "four\n");
    }

    #[test]
    fn a_copy_with_its_own_changes_is_kept_and_a_merge_settles_it() {
        let tmp = tempfile::tempdir().unwrap();
        let (pc, server, synced) = moved(tmp.path());
        write(&server, "server.txt", "s\n");
        write(&pc, "pc.txt", "p\n");
        let (applied, _) = back(tmp.path(), &server, &pc, &synced);
        assert_eq!(applied.saved_branch.as_deref(), Some("spacron/from-my-server"));
        assert!(pc.join("pc.txt").exists() && !pc.join("server.txt").exists());
        assert_eq!(git(&pc, &["show", "spacron/from-my-server:server.txt"]).unwrap(), "s");

        commit(&pc, "mine");
        git(&pc, &["-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "-X", "ours", "-m", "both", "spacron/from-my-server"]).unwrap();
        assert_eq!(back(tmp.path(), &server, &pc, &synced).0.saved_branch, None, "already merged");
        assert!(pc.join("server.txt").exists() && pc.join("pc.txt").exists());
    }

    #[test]
    fn nothing_new_coming_in_leaves_changes_here_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let (pc, server, synced) = moved(tmp.path());
        write(&pc, "a.txt", "pc\n");
        assert_eq!(back(tmp.path(), &server, &pc, &synced).0.saved_branch, None);
        assert_eq!(read(&pc, "a.txt"), "pc\n");
    }

    #[test]
    fn a_commit_here_alone_counts_as_a_change() {
        let tmp = tempfile::tempdir().unwrap();
        let (pc, server, synced) = moved(tmp.path());
        write(&server, "a.txt", "server\n");
        commit(&pc, "same files, new commit");
        assert!(back(tmp.path(), &server, &pc, &synced).0.saved_branch.is_some());
        assert_eq!(read(&pc, "a.txt"), "two\n");
    }

    #[test]
    fn an_ignored_file_in_the_way_is_not_replaced() {
        let tmp = tempfile::tempdir().unwrap();
        let (pc, server, synced) = moved(tmp.path());
        write(&server, ".env", "SECRET=server\n");
        git(&server, &["add", "-f", ".env"]).unwrap();
        commit(&server, "env");
        assert!(back(tmp.path(), &server, &pc, &synced).0.saved_branch.is_some());
        assert_eq!(read(&pc, ".env"), "SECRET=1\n");
    }

    #[test]
    fn a_new_branch_made_on_the_server_comes_back_checked_out() {
        let tmp = tempfile::tempdir().unwrap();
        let (pc, server, synced) = moved(tmp.path());
        git(&server, &["checkout", "-q", "-b", "feature"]).unwrap();
        commit(&server, "feature work");
        assert_eq!(back(tmp.path(), &server, &pc, &synced).0.saved_branch, None);
        assert_eq!(git(&pc, &["symbolic-ref", "--short", "HEAD"]).unwrap(), "feature");
        assert_eq!(git(&pc, &["rev-parse", "main"]).unwrap(), synced.head);
    }

    #[test]
    fn a_folder_inside_a_repository_keeps_its_place_and_bad_input_is_refused() {
        let tmp = tempfile::tempdir().unwrap();
        let pc = project(tmp.path());
        let bundle = tmp.path().join("out.bundle");
        let packed = pack(&pc.join("src"), &bundle, None).unwrap();
        assert_eq!(packed.prefix, "src");
        let applied = apply_new(&bundle, &tmp.path().join("server"), "src", Some("main"), None).unwrap();
        assert_eq!(read(Path::new(&applied.path), "new.txt"), "new\n");
        assert!(apply_new(&bundle, &tmp.path().join("other"), "../..", None, None).is_err());
        let plain = tmp.path().join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        assert!(pack(&plain, &bundle, None).unwrap_err().contains("git"));
        assert!(!valid_commit("--upload-pack=x"));
    }

    #[test]
    fn incremental_sync_carries_other_branches_without_overwriting_diverged_ones() {
        let tmp = tempfile::tempdir().unwrap();
        let pc = project(tmp.path());
        commit(&pc, "clean base");
        let bundle = tmp.path().join("init.bundle");
        let synced = pack(&pc, &bundle, None).unwrap();
        let server = tmp.path().join("server");
        apply_new(&bundle, &server, &synced.prefix, synced.branch.as_deref(), None).unwrap();

        // Create a new branch and a diverged branch on the server while returning to main.
        git(&server, &["checkout", "-q", "-b", "side-new"]).unwrap();
        write(&server, "side.txt", "from-server\n");
        commit(&server, "side commit");
        git(&server, &["checkout", "-q", "main"]).unwrap();
        git(&server, &["checkout", "-q", "-b", "diverged"]).unwrap();
        write(&server, "div.txt", "server\n");
        commit(&server, "server diverged");
        git(&server, &["checkout", "-q", "main"]).unwrap();

        // Diverged local branch on PC must stay untouched, while main stays clean at synced.
        git(&pc, &["checkout", "-q", "-b", "diverged"]).unwrap();
        write(&pc, "div.txt", "pc\n");
        commit(&pc, "pc diverged");
        let pc_div = git(&pc, &["rev-parse", "diverged"]).unwrap();
        git(&pc, &["checkout", "-q", "main"]).unwrap();

        write(&server, "a.txt", "updated\n");
        let (applied, _) = back(tmp.path(), &server, &pc, &synced);
        assert_eq!(applied.saved_branch, None);
        assert_eq!(git(&pc, &["show", "side-new:side.txt"]).unwrap(), "from-server");
        assert_eq!(git(&pc, &["rev-parse", "diverged"]).unwrap(), pc_div, "diverged branch kept");
    }

    #[test]
    fn extra_ignored_config_files_are_offered_while_build_and_log_junk_are_skipped() {
        let tmp = tempfile::tempdir().unwrap();
        let pc = project(tmp.path());
        write(&pc, ".gitignore", ".env\nlocal.config.json\ndist/\n*.log\nbin.dat\n");
        write(&pc, "local.config.json", "{\"port\":3000}\n");
        write(&pc, "dist/bundle.js", "console.log(1)\n");
        write(&pc, "debug.log", "noise\n");
        std::fs::write(pc.join("bin.dat"), [0u8, 1, 2, 3]).unwrap();

        let files = private_files(&pc).unwrap();
        let paths: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, [".env", "local.config.json"]);
    }
}
