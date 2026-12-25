//! What changed in a project between the start and the end of an agent's turn,
//! whoever changed it. The chat's "Edited N files" card uses it to find files
//! a terminal command changed, which no agent reports.
//!
//! Each turn gets a private folder with its own index and object store, so the
//! project's real index, objects and refs are never written. Comparing two
//! trees of file contents also means a commit made mid-turn hides nothing.
//!
//! Files git ignores, and folders too large to copy, are compared by size and
//! time only. Their contents are never read into a snapshot or shown: ignored
//! files are often secrets.

use crate::commands::workspace::git_base;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Larger files are compared by size and time only, and shown without a diff.
const MAX_BLOB_BYTES: u64 = 2 * 1024 * 1024;
/// More changed or untracked files than this: compared by size and time only.
const MAX_DIRTY_FILES: usize = 20_000;
/// A folder without git has to be read whole, so its limit is lower.
const MAX_PLAIN_FILES: usize = 5_000;
const MAX_PLAIN_BYTES: u64 = 200 * 1024 * 1024;
/// Files compared by size and time only: at most this many, for this long.
const MAX_LOOSE_FILES: usize = 300_000;
const WALKERS: usize = 8;
const LOOSE_TIMEOUT: Duration = Duration::from_secs(10);
/// More changes than this in one ignored folder are shown as that folder.
const MAX_IGNORED_ROWS: usize = 20;
/// Never worth a row: other tools' own bookkeeping.
const SKIPPED_FOLDERS: &[&str] = &[".git", ".spacron", ".cache", ".vite", ".vitest", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".turbo", "AppData"];
const MAX_FILES: usize = 200;
const MAX_LINES_PER_FILE: usize = 400;
const MAX_LINE_CHARS: usize = 2_000;
const MAX_PATCH_BYTES: u64 = 4 * 1024 * 1024;
const GIT_TIMEOUT: Duration = Duration::from_secs(20);
const STALE_AFTER: Duration = Duration::from_secs(2 * 24 * 60 * 60);

/// Folders skipped where there is no `.gitignore` to say so.
const PLAIN_EXCLUDES: &str = "node_modules/\n.git/\n.venv/\nvenv/\n__pycache__/\ntarget/\ndist/\nbuild/\n.next/\n.cache/\n.spacron/\nAppData/\n";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnSnapshot {
    pub id: String,
    /// The folder compared: the repository's top, or the agent's own folder.
    pub root: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TurnLine {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnFile {
    /// Relative to the root, with forward slashes.
    pub path: String,
    /// `added`, `modified` or `deleted`.
    pub status: &'static str,
    pub added: u32,
    pub removed: u32,
    /// When the file was last written; none for a deleted file.
    pub modified_ms: Option<u64>,
    /// When Spacron itself last wrote it for the user (an editor save).
    pub app_write_ms: Option<u64>,
    /// The ignored folder it is in, ending in a slash.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    /// Set when this stands for a whole folder: how many files changed in it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    pub lines: Vec<TurnLine>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnFileChanges {
    pub root: String,
    pub files: Vec<TurnFile>,
    pub truncated: bool,
}

struct Snapshot {
    dir: tempfile::TempDir,
    root: PathBuf,
    /// None for a folder without git.
    objects: Option<PathBuf>,
    /// None when there are too many files to copy: `loose` then has them all.
    tree: Option<String>,
    large: Stamps,
    /// None when the ignored files could not be listed.
    loose: Option<Loose>,
    at: Instant,
}

/// Size and last write of each file, by path.
type Stamps = BTreeMap<String, (u64, u64)>;

/// Files compared by size and time only.
#[derive(Default)]
struct Loose {
    files: Stamps,
    /// The ignored folders, each ending in a slash.
    folders: Vec<String>,
    /// Folders that took too long to read.
    unread: Vec<String>,
}

fn snapshots() -> &'static Mutex<HashMap<String, Snapshot>> {
    static MAP: OnceLock<Mutex<HashMap<String, Snapshot>>> = OnceLock::new();
    MAP.get_or_init(Default::default)
}

fn app_writes() -> &'static Mutex<HashMap<String, u64>> {
    static MAP: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    MAP.get_or_init(Default::default)
}

fn ms(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn path_key(path: &Path) -> String {
    let real = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let text = crate::commands::clean_path_buf(real).to_string_lossy().replace('\\', "/");
    if cfg!(windows) { text.to_lowercase() } else { text }
}

/// Spacron wrote this file for the user, so no agent's command did.
pub(crate) fn note_app_write(path: &Path) {
    let mut writes = app_writes().lock().unwrap_or_else(|e| e.into_inner());
    if writes.len() > 2_000 {
        let oldest = ms(SystemTime::now()).saturating_sub(STALE_AFTER.as_millis() as u64);
        writes.retain(|_, at| *at > oldest);
    }
    writes.insert(path_key(path), ms(SystemTime::now()));
}

/// Run git with a time limit and at most `limit` bytes of output. The flag is
/// true when output was cut there.
fn run(mut cmd: Command, input: Option<Vec<u8>>, limit: u64) -> Result<(Vec<u8>, bool), String> {
    cmd.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("Failed to run git: {e}"))?;
    let writer = input.zip(child.stdin.take()).map(|(bytes, mut stdin)| {
        std::thread::spawn(move || { let _ = stdin.write_all(&bytes); })
    });
    let stdout = child.stdout.take().ok_or("git gave no output")?;
    let (sent, received) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.take(limit + 1).read_to_end(&mut out);
        let _ = sent.send(out);
    });
    let deadline = Instant::now() + GIT_TIMEOUT;
    let Ok(mut out) = received.recv_timeout(GIT_TIMEOUT) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("git took too long".to_string());
    };
    let cut = out.len() as u64 > limit;
    if cut {
        out.truncate(limit as usize);
        let _ = child.kill();
        let _ = child.wait();
        return Ok((out, true));
    }
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None if Instant::now() > deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("git took too long".to_string());
            }
            None => std::thread::sleep(Duration::from_millis(5)),
        }
    };
    if let Some(writer) = writer {
        let _ = writer.join();
    }
    if status.success() { Ok((out, false)) } else { Err("git could not read this folder".to_string()) }
}

fn plain_git(cwd: &Path) -> Command {
    let mut cmd = git_base();
    // Never this process's own repository variables, only the folder's.
    for name in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"] {
        cmd.env_remove(name);
    }
    cmd.current_dir(cwd).env("GIT_TERMINAL_PROMPT", "0").env("GIT_OPTIONAL_LOCKS", "0");
    cmd
}

/// The repository's top folder, index and object store.
fn repository(cwd: &Path) -> Option<(PathBuf, PathBuf, PathBuf)> {
    let mut cmd = plain_git(cwd);
    cmd.args(["rev-parse", "--show-toplevel", "--git-path", "index", "--git-path", "objects"]);
    let (out, _) = run(cmd, None, 64 * 1024).ok()?;
    let text = String::from_utf8(out).ok()?;
    let mut lines = text.lines();
    let root = PathBuf::from(lines.next()?);
    // `--git-path` answers relative to the folder asked from.
    let index = cwd.join(lines.next()?);
    let objects = cwd.join(lines.next()?);
    (root.is_dir() && objects.is_dir()).then_some((root, index, objects))
}

/// git over the project's files, with this turn's own index and objects.
fn snapshot_git(dir: &Path, root: &Path, objects: Option<&Path>) -> Command {
    let mut cmd = plain_git(root);
    let hooks = dir.join("no-hooks");
    cmd.args(["-c", "core.longpaths=true", "-c", "core.quotepath=false", "-c", "core.compression=0"])
        .args(["-c", "core.fsmonitor=false", "-c", "core.splitIndex=false", "-c", "core.untrackedCache=false"])
        .args(["-c", "core.safecrlf=false"])
        .arg("-c")
        .arg(format!("core.hooksPath={}", hooks.display()))
        .env("GIT_INDEX_FILE", dir.join("index"));
    match objects {
        Some(objects) => {
            // Quoted, because a path may hold the list separator.
            let quoted = format!("\"{}\"", objects.display().to_string().replace('\\', "/").replace('"', "\\\""));
            cmd.env("GIT_OBJECT_DIRECTORY", dir.join("objects")).env("GIT_ALTERNATE_OBJECT_DIRECTORIES", quoted);
        }
        None => {
            cmd.env("GIT_DIR", dir.join("repo")).env("GIT_WORK_TREE", root);
        }
    }
    cmd
}

fn nul_paths(bytes: &[u8]) -> Vec<String> {
    bytes.split(|b| *b == 0).filter(|p| !p.is_empty()).map(|p| String::from_utf8_lossy(p).into_owned()).collect()
}

/// Add every file below `start` (empty, or ending in a slash) to `files`. False
/// when that was too much; links are listed, never followed.
fn walk(root: &Path, start: &str, skip: &[String], files: &mut Stamps, deadline: Instant) -> bool {
    let mut level = vec![start.to_string()];
    while !level.is_empty() {
        // Reading folders is mostly waiting, so a few threads share each level.
        let share = level.len().div_ceil(WALKERS).max(16);
        let room = MAX_LOOSE_FILES.saturating_sub(files.len());
        let read: Vec<_> = std::thread::scope(|scope| {
            let walkers: Vec<_> = level.chunks(share).map(|folders| scope.spawn(move || read_folders(root, folders, skip, room, deadline))).collect();
            walkers.into_iter().map(|walker| walker.join().ok().flatten()).collect()
        });
        level = Vec::new();
        for part in read {
            let Some((found, below)) = part else { return false };
            files.extend(found);
            level.extend(below);
        }
        if files.len() > MAX_LOOSE_FILES {
            return false;
        }
    }
    true
}

/// The files directly in `folders`, and the folders below them.
fn read_folders(root: &Path, folders: &[String], skip: &[String], room: usize, deadline: Instant) -> Option<(Vec<(String, (u64, u64))>, Vec<String>)> {
    let (mut files, mut below) = (Vec::new(), Vec::new());
    for folder in folders {
        if Instant::now() > deadline || files.len() > room {
            return None;
        }
        for entry in std::fs::read_dir(root.join(folder)).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                let path = format!("{folder}{name}/");
                if !SKIPPED_FOLDERS.contains(&name.as_str()) && !(name == "cache" && folder.ends_with(".next/")) && skip.binary_search(&path).is_err() {
                    below.push(path);
                }
            } else if let Ok(meta) = entry.metadata() {
                files.push((format!("{folder}{name}"), (meta.len(), meta.modified().map(ms).unwrap_or(0))));
            }
        }
    }
    Some((files, below))
}

/// The ignored files, or with `whole` every file of the project.
fn read_loose(dir: &Path, root: &Path, objects: Option<&Path>, whole: bool) -> Result<Loose, String> {
    let mut cmd = snapshot_git(dir, root, objects);
    cmd.args(["ls-files", "-z", "-o", "-i", "--exclude-standard", "--directory"]);
    let (out, cut) = run(cmd, None, 16 * 1024 * 1024)?;
    if cut {
        return Err("Too many ignored files".to_string());
    }
    let deadline = Instant::now() + LOOSE_TIMEOUT;
    let (mut folders, singles): (Vec<_>, Vec<_>) = nul_paths(&out).into_iter().partition(|path| path.ends_with('/'));
    folders.sort();
    let mut loose = Loose::default();
    if whole {
        if !walk(root, "", &folders, &mut loose.files, deadline) {
            return Err("Too many files to compare".to_string());
        }
    } else {
        for path in singles {
            if let Ok(meta) = std::fs::symlink_metadata(root.join(&path)) {
                loose.files.insert(path, (meta.len(), meta.modified().map(ms).unwrap_or(0)));
            }
        }
    }
    for folder in &folders {
        if folder.split('/').any(|name| SKIPPED_FOLDERS.contains(&name)) {
            continue;
        }
        if !walk(root, folder, &[], &mut loose.files, deadline) {
            loose.files.retain(|path, _| !path.starts_with(folder.as_str()));
            loose.unread.push(folder.clone());
        }
    }
    loose.folders = folders;
    Ok(loose)
}

/// What differs between two readings: files, or ignored folders with many.
fn compare_loose(root: &Path, before: &Loose, after: &Loose) -> Vec<TurnFile> {
    let mut folders: Vec<&String> = before.folders.iter().chain(&after.folders).collect();
    folders.sort();
    folders.dedup();
    let unread: Vec<&String> = before.unread.iter().chain(&after.unread).collect();
    let mut groups: BTreeMap<Option<&String>, Vec<TurnFile>> = BTreeMap::new();
    let changed = after.files.iter().filter(|(path, stamp)| before.files.get(*path) != Some(*stamp)).map(|(path, _)| path)
        .chain(before.files.keys().filter(|path| !after.files.contains_key(*path)));
    for path in changed {
        if unread.iter().any(|folder| path.starts_with(folder.as_str())) {
            continue;
        }
        let now = after.files.get(path);
        // No longer ignored rather than gone.
        if now.is_none() && std::fs::symlink_metadata(root.join(path)).is_ok() {
            continue;
        }
        let folder = folders.iter().find(|folder| path.starts_with(folder.as_str())).copied();
        groups.entry(folder).or_default().push(TurnFile {
            path: path.clone(),
            status: if now.is_none() { "deleted" } else if before.files.contains_key(path) { "modified" } else { "added" },
            added: 0, removed: 0, modified_ms: now.map(|stamp| stamp.1), app_write_ms: None,
            folder: folder.cloned(), count: None, lines: Vec::new(),
        });
    }
    let mut out = Vec::new();
    for (folder, mut files) in groups {
        files.sort_by(|a, b| a.path.cmp(&b.path));
        match folder {
            Some(folder) if files.len() > MAX_IGNORED_ROWS => out.push(TurnFile {
                path: folder.clone(),
                status: if !root.join(folder).exists() { "deleted" } else if before.files.keys().any(|path| path.starts_with(folder.as_str())) { "modified" } else { "added" },
                added: 0, removed: 0, modified_ms: files.iter().filter_map(|file| file.modified_ms).max(), app_write_ms: None,
                folder: Some(folder.clone()), count: Some(files.len() as u32), lines: Vec::new(),
            }),
            _ => out.extend(files),
        }
    }
    out
}

/// Bring this turn's index up to date with the folder and write it as a tree.
/// None when more than `room` times the usual number of files would be copied.
fn write_tree(dir: &Path, root: &Path, objects: Option<&Path>, room: usize) -> Result<Option<(String, Stamps)>, String> {
    let git = || snapshot_git(dir, root, objects);
    let mut cmd = git();
    cmd.args(["ls-files", "-z", "-m", "-d", "-o", "--exclude-standard"]);
    let (out, cut) = run(cmd, None, 16 * 1024 * 1024)?;
    let mut paths = nul_paths(&out);
    paths.sort();
    paths.dedup();
    let most = if objects.is_some() { MAX_DIRTY_FILES } else { MAX_PLAIN_FILES };
    if cut || paths.len() > most * room {
        return Ok(None);
    }
    let mut large = BTreeMap::new();
    let mut input = Vec::new();
    let mut total = 0u64;
    for path in paths {
        // A repository inside this one is listed as a folder.
        if path.ends_with('/') {
            continue;
        }
        if let Ok(meta) = std::fs::symlink_metadata(root.join(&path)) {
            if meta.is_dir() {
                continue;
            }
            if meta.len() > MAX_BLOB_BYTES {
                large.insert(path, (meta.len(), meta.modified().map(ms).unwrap_or(0)));
                continue;
            }
            total += meta.len();
        }
        input.extend_from_slice(path.as_bytes());
        input.push(0);
    }
    if objects.is_none() && total > MAX_PLAIN_BYTES * room as u64 {
        return Ok(None);
    }
    if !input.is_empty() {
        let mut cmd = git();
        cmd.args(["update-index", "--add", "--remove", "-z", "--stdin"]);
        run(cmd, Some(input), 1024 * 1024)?;
    }
    let mut cmd = git();
    cmd.arg("write-tree");
    let (out, _) = run(cmd, None, 1024)?;
    Ok(Some((String::from_utf8_lossy(&out).trim().to_string(), large)))
}

fn base_dir() -> PathBuf {
    std::env::temp_dir().join("spacron-turn-files")
}

/// Turns cut off by a crash leave their folder behind.
fn sweep(base: &Path) {
    for entry in std::fs::read_dir(base).into_iter().flatten().flatten() {
        let ours = entry.file_name().to_string_lossy().starts_with("turn-");
        let old = entry.metadata().and_then(|m| m.modified()).ok()
            .and_then(|at| at.elapsed().ok()).is_some_and(|age| age > STALE_AFTER);
        if ours && old {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

pub(crate) fn begin(cwd: &Path) -> Result<TurnSnapshot, String> {
    if !cwd.is_dir() {
        return Err("That folder is not on this computer".to_string());
    }
    let base = base_dir();
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    sweep(&base);
    snapshots().lock().unwrap_or_else(|e| e.into_inner()).retain(|_, old| old.at.elapsed() < STALE_AFTER);
    let dir = tempfile::Builder::new().prefix("turn-").tempdir_in(&base).map_err(|e| e.to_string())?;
    let (root, objects) = match repository(cwd) {
        Some((root, index, objects)) => {
            std::fs::create_dir(dir.path().join("objects")).map_err(|e| e.to_string())?;
            // Its cached file times are what make the comparison quick.
            if index.is_file() {
                std::fs::copy(&index, dir.path().join("index")).map_err(|e| e.to_string())?;
            }
            (root, Some(std::fs::canonicalize(&objects).map(crate::commands::clean_path_buf).unwrap_or(objects)))
        }
        None => {
            let root = std::fs::canonicalize(cwd).map(crate::commands::clean_path_buf).map_err(|e| e.to_string())?;
            let home = dirs::home_dir().and_then(|home| std::fs::canonicalize(home).ok()).map(crate::commands::clean_path_buf);
            if root.parent().is_none() || home.is_some_and(|home| home.starts_with(&root)) {
                return Err("That folder is too broad to compare".to_string());
            }
            let mut cmd = plain_git(dir.path());
            cmd.args(["init", "--quiet", "--bare", "--template=", "repo"]);
            run(cmd, None, 64 * 1024)?;
            let info = dir.path().join("repo").join("info");
            std::fs::create_dir_all(&info).map_err(|e| e.to_string())?;
            std::fs::write(info.join("exclude"), PLAIN_EXCLUDES).map_err(|e| e.to_string())?;
            (root, None)
        }
    };
    let (tree, large) = write_tree(dir.path(), &root, objects.as_deref(), 1)?.map_or((None, Stamps::new()), |(tree, large)| (Some(tree), large));
    let loose = read_loose(dir.path(), &root, objects.as_deref(), tree.is_none());
    let loose = if tree.is_none() { Some(loose?) } else { loose.ok() };
    let id = dir.path().file_name().unwrap_or_default().to_string_lossy().into_owned();
    let shown = crate::commands::clean_path_buf(root.clone()).to_string_lossy().replace('\\', "/");
    snapshots().lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), Snapshot { dir, root, objects, tree, large, loose, at: Instant::now() });
    Ok(TurnSnapshot { id, root: shown })
}

/// The lines of each file in a patch, by path.
fn parse_patch(patch: &str) -> HashMap<String, Vec<TurnLine>> {
    let mut out: HashMap<String, Vec<TurnLine>> = HashMap::new();
    let mut before: Option<String> = None;
    let mut path: Option<String> = None;
    // Lines left in the hunk, so a removed "-- x" is not read as a header.
    let (mut old, mut new) = (0u32, 0u32);
    let name = |raw: &str, side: &str| raw.trim_end_matches('\t').strip_prefix(side).map(str::to_string);
    let span = |part: &str| part.split_once(',').map_or(1, |(_, n)| n.parse().unwrap_or(0));
    for line in patch.split('\n') {
        if old > 0 || new > 0 {
            let (kind, text) = match line.as_bytes().first() {
                Some(b'+') => { new = new.saturating_sub(1); ("add", &line[1..]) }
                Some(b'-') => { old = old.saturating_sub(1); ("del", &line[1..]) }
                Some(b'\\') => continue,
                _ => {
                    old = old.saturating_sub(1);
                    new = new.saturating_sub(1);
                    ("ctx", line.get(1..).unwrap_or(""))
                }
            };
            if let Some(path) = &path {
                let lines = out.entry(path.clone()).or_default();
                if lines.len() < MAX_LINES_PER_FILE {
                    lines.push(TurnLine { kind, text: text.trim_end_matches('\r').chars().take(MAX_LINE_CHARS).collect() });
                }
            }
        } else if let Some(raw) = line.strip_prefix("--- ") {
            before = name(raw, "a/");
        } else if let Some(raw) = line.strip_prefix("+++ ") {
            path = name(raw, "b/").or(before.take());
        } else if let Some(raw) = line.strip_prefix("@@ -") {
            let mut parts = raw.split(' ');
            old = parts.next().map_or(0, span);
            new = parts.next().map_or(0, span);
        } else if line.starts_with("diff --git ") {
            path = None;
            before = None;
        }
    }
    out
}

/// VS Code's string hash, which names a file's folder in its save history.
fn vscode_hash(text: &str) -> String {
    let step = |hash: i32, unit: i32| hash.wrapping_shl(5).wrapping_sub(hash).wrapping_add(unit);
    let hash = text.encode_utf16().fold(step(0, 149_417), |hash, unit| step(hash, unit as i32));
    if hash < 0 { format!("-{:x}", hash.unsigned_abs()) } else { format!("{hash:x}") }
}

/// A file's address as VS Code writes it.
fn vscode_uri(path: &Path) -> String {
    let mut text = path.to_string_lossy().replace('\\', "/");
    if text.as_bytes().get(1) == Some(&b':') {
        text = format!("/{}{}", text[..1].to_lowercase(), &text[1..]);
    }
    let mut out = "file://".to_string();
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~/".contains(&byte) { out.push(byte as char) } else { out.push_str(&format!("%{byte:02X}")) }
    }
    out
}

/// Where VS Code and the editors built on it (Cursor, Windsurf…) keep a copy of each save.
fn editor_histories(config: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(config).into_iter().flatten().flatten()
        .map(|app| app.path().join("User").join("History")).filter(|dir| dir.is_dir()).collect()
}

/// When an editor last saved this file, by the copies it kept. A copy equal to
/// the file as it is now means that save is what wrote it.
fn editor_save(histories: &[PathBuf], file: &Path, modified: Option<u64>) -> Option<u64> {
    let folder = vscode_hash(&vscode_uri(file));
    let size = std::fs::metadata(file).ok().map(|meta| meta.len());
    let mut latest = None;
    for copy in histories.iter().filter_map(|dir| std::fs::read_dir(dir.join(&folder)).ok()).flatten().flatten() {
        let Ok(meta) = copy.metadata() else { continue };
        if copy.file_name() == "entries.json" || !meta.is_file() {
            continue;
        }
        let at = meta.modified().map(ms).unwrap_or(0);
        if let Some(modified) = modified {
            if at.abs_diff(modified) < 10_000 && size == Some(meta.len()) && meta.len() <= MAX_BLOB_BYTES
                && std::fs::read(copy.path()).ok().is_some_and(|saved| std::fs::read(file).is_ok_and(|now| now == saved)) {
                return Some(modified);
            }
        }
        latest = latest.max(Some(at));
    }
    latest
}

fn compare(snapshot: &Snapshot) -> Result<TurnFileChanges, String> {
    let (dir, root) = (snapshot.dir.path(), &snapshot.root);
    let mut files = Vec::new();
    let mut truncated = false;
    if let Some(before) = &snapshot.tree {
        // A command may have added many, so there is room for more than at the start.
        let (tree, large) = write_tree(dir, root, snapshot.objects.as_deref(), 4)?.ok_or("Too many files to compare")?;
        files = compare_trees(snapshot, before, &tree, &large)?;
    }
    if let Some(before) = &snapshot.loose {
        if let Ok(after) = read_loose(dir, root, snapshot.objects.as_deref(), snapshot.tree.is_none()) {
            // Ignored when the turn started and not any more.
            files.retain_mut(|file| match before.files.get(&file.path) {
                Some(stamp) if file.status == "added" => {
                    (file.status, file.added, file.lines) = ("modified", 0, Vec::new());
                    std::fs::symlink_metadata(root.join(&file.path)).ok().map(|m| (m.len(), m.modified().map(ms).unwrap_or(0))) != Some(*stamp)
                }
                _ => true,
            });
            files.extend(compare_loose(root, before, &after));
            truncated = !before.unread.is_empty() || !after.unread.is_empty();
        }
    }
    truncated |= files.len() > MAX_FILES;
    files.truncate(MAX_FILES);
    let writes = app_writes().lock().unwrap_or_else(|e| e.into_inner()).clone();
    let histories = if files.is_empty() { Vec::new() } else { dirs::config_dir().map(|dir| editor_histories(&dir)).unwrap_or_default() };
    let shown = crate::commands::clean_path_buf(root.clone());
    for file in files.iter_mut().filter(|file| file.count.is_none()) {
        let full = shown.join(&file.path);
        file.app_write_ms = writes.get(&path_key(&full)).copied().max(editor_save(&histories, &full, file.modified_ms));
    }
    Ok(TurnFileChanges { root: shown.to_string_lossy().replace('\\', "/"), files, truncated })
}

fn compare_trees(snapshot: &Snapshot, start: &str, tree: &str, large: &Stamps) -> Result<Vec<TurnFile>, String> {
    let (dir, root) = (snapshot.dir.path(), &snapshot.root);
    let diff = |args: &[&str], limit: u64| {
        let mut cmd = snapshot_git(dir, root, snapshot.objects.as_deref());
        cmd.args(["diff-tree", "-r", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color"])
            .args(args)
            .args([start, tree]);
        run(cmd, None, limit)
    };
    let mut found: BTreeMap<String, (&'static str, u32, u32)> = BTreeMap::new();
    if tree != start {
        let raw = nul_paths(&diff(&["--raw", "-z"], 16 * 1024 * 1024)?.0);
        for pair in raw.chunks_exact(2) {
            // ":<old mode> <new mode> <old id> <new id> <status>"
            let fields: Vec<&str> = pair[0].trim_start_matches(':').split(' ').collect();
            if fields.len() < 5 || fields[0] == "160000" || fields[1] == "160000" {
                continue;
            }
            // Only its permissions changed.
            if fields[2] == fields[3] {
                continue;
            }
            let status = match fields[4].as_bytes().first() {
                Some(b'A') => "added",
                Some(b'D') => "deleted",
                _ => "modified",
            };
            found.insert(pair[1].clone(), (status, 0, 0));
        }
        for row in nul_paths(&diff(&["--numstat", "-z"], 16 * 1024 * 1024)?.0) {
            let mut parts = row.splitn(3, '\t');
            let (Some(added), Some(removed), Some(path)) = (parts.next(), parts.next(), parts.next()) else { continue };
            if let Some(entry) = found.get_mut(path) {
                entry.1 = added.parse().unwrap_or(0);
                entry.2 = removed.parse().unwrap_or(0);
            }
        }
    }
    for path in snapshot.large.keys().chain(large.keys()) {
        let (before, after) = (snapshot.large.get(path), large.get(path));
        if before == after {
            found.remove(path);
            continue;
        }
        let exists = root.join(path).exists();
        // A file that crossed the size limit is in one tree and not the other.
        let was_there = before.is_some() || found.get(path).is_some_and(|f| f.0 != "added");
        let status = if !exists { "deleted" } else if was_there { "modified" } else { "added" };
        found.insert(path.clone(), (status, 0, 0));
    }
    let mut patches = if found.is_empty() || tree == start {
        HashMap::new()
    } else {
        let (out, _) = diff(&["-p", "-U3", "--src-prefix=a/", "--dst-prefix=b/"], MAX_PATCH_BYTES).unwrap_or_default();
        parse_patch(&String::from_utf8_lossy(&out))
    };
    // One more than is shown, so the caller knows some were left out.
    Ok(found.into_iter().take(MAX_FILES + 1).map(|(path, (status, added, removed))| {
        let full = root.join(&path);
        let modified_ms = std::fs::symlink_metadata(&full).ok().and_then(|m| m.modified().ok()).map(ms);
        TurnFile {
            status, added, removed, modified_ms,
            app_write_ms: None, folder: None, count: None,
            lines: patches.remove(&path).unwrap_or_default(),
            path,
        }
    }).collect())
}

pub(crate) fn end(id: &str, keep: bool) -> Result<TurnFileChanges, String> {
    let snapshot = snapshots().lock().unwrap_or_else(|e| e.into_inner()).remove(id)
        .ok_or_else(|| "That turn's snapshot is gone".to_string())?;
    let changes = compare(&snapshot);
    if keep {
        snapshots().lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string(), snapshot);
    }
    changes
}

/// Record a folder's files as an agent's turn starts.
#[spacron_rpc_macro::spacron_command(async)]
pub fn turn_files_begin(cwd: String) -> Result<TurnSnapshot, String> {
    begin(Path::new(&cwd))
}

/// The files that differ from the turn's start. The snapshot is deleted unless
/// `keep` says the turn may still be running.
#[spacron_rpc_macro::spacron_command(async)]
pub fn turn_files_end(id: String, keep: bool) -> Result<TurnFileChanges, String> {
    end(&id, keep)
}

/// Delete a snapshot whose turn will not be compared.
#[spacron_rpc_macro::spacron_command(async)]
pub fn turn_files_discard(id: String) -> Result<(), String> {
    snapshots().lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnFileTime {
    /// Which of the paths asked for this is.
    pub index: usize,
    pub path: String,
    /// None when there is no such file any more.
    pub modified_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnFileTimes {
    pub root: String,
    pub files: Vec<TurnFileTime>,
}

pub(crate) fn times(cwd: &Path, paths: &[String]) -> Result<TurnFileTimes, String> {
    let real = |path: &Path| std::fs::canonicalize(path).map(crate::commands::clean_path_buf);
    let cwd = real(cwd).map_err(|_| "That folder is not on this computer".to_string())?;
    let root = repository(&cwd).and_then(|found| real(&found.0).ok()).unwrap_or(cwd);
    let files = paths.iter().take(5_000).enumerate().filter_map(|(index, path)| {
        let path = Path::new(path);
        // A deleted file: the part of its path that is still there, then the rest.
        let there = path.ancestors().find(|part| part.exists())?;
        let full = real(there).ok()?.join(path.strip_prefix(there).ok()?);
        let relative = full.strip_prefix(&root).ok()?.to_string_lossy().trim_end_matches(['/', '\\']).replace('\\', "/");
        let meta = if there == path { Some(std::fs::metadata(path).ok()?) } else { None };
        if relative.is_empty() || meta.as_ref().is_some_and(|meta| meta.is_dir()) {
            return None;
        }
        Some(TurnFileTime { index, path: relative, modified_ms: meta.map(|meta| meta.modified().map(ms).unwrap_or(0)) })
    }).collect();
    Ok(TurnFileTimes { root: root.to_string_lossy().replace('\\', "/"), files })
}

/// Whether files a past turn's commands named are still there, and when each
/// was last written. Only those inside the project are answered.
#[spacron_rpc_macro::spacron_command(async)]
pub fn turn_files_times(cwd: String, paths: Vec<String>) -> Result<TurnFileTimes, String> {
    times(Path::new(&cwd), &paths)
}

/// The commands above for a desktop connected to this server. `folder` is the
/// folder it named, already known to be inside `workspace`.
pub(crate) fn remote(cmd: &str, args: &serde_json::Value, folder: Option<PathBuf>, workspace: &Path) -> Result<serde_json::Value, String> {
    let to_json = |value: Result<serde_json::Value, serde_json::Error>| value.map_err(|e| e.to_string());
    let inside = || {
        let folder = folder.clone().ok_or("Missing folder path.")?;
        // The folder may be part of a repository that starts above it.
        let top = repository(&folder).map(|found| crate::commands::clean_path_buf(std::fs::canonicalize(&found.0).unwrap_or(found.0)));
        if top.is_some_and(|top| !top.starts_with(workspace)) {
            return Err("That repository is outside the box folder.".to_string());
        }
        Ok(folder)
    };
    let id = || args.get("id").and_then(|v| v.as_str()).ok_or("Missing turn.".to_string());
    match cmd {
        "turn_files_begin" => to_json(serde_json::to_value(begin(&inside()?)?)),
        "turn_files_end" => to_json(serde_json::to_value(end(id()?, args.get("keep").and_then(|v| v.as_bool()).unwrap_or(false))?)),
        "turn_files_discard" => turn_files_discard(id()?.to_string()).map(|()| serde_json::Value::Null),
        "turn_files_times" => {
            let paths: Vec<String> = args.get("paths").cloned().and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default();
            to_json(serde_json::to_value(times(&inside()?, &paths)?))
        }
        _ => Err(format!("unsupported remote command: {cmd}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(root: &Path, args: &[&str]) -> String {
        let mut cmd = plain_git(root);
        cmd.args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false"]).args(args);
        String::from_utf8(run(cmd, None, 1024 * 1024).unwrap().0).unwrap()
    }

    fn file<'a>(changes: &'a TurnFileChanges, path: &str) -> &'a TurnFile {
        changes.files.iter().find(|f| f.path == path).unwrap_or_else(|| panic!("{path} missing: {changes:?}"))
    }

    #[test]
    fn finds_what_changed_in_a_repository_without_touching_it() {
        let folder = tempfile::Builder::new().prefix("turn files ").tempdir().unwrap();
        let root = folder.path();
        git(root, &["init", "--quiet"]);
        std::fs::write(root.join(".gitignore"), "out/\n").unwrap();
        for name in ["kept.txt", "edited.txt", "gone.txt", "dirty.txt", "committed.txt"] {
            std::fs::write(root.join(name), "one\n-- two\nthree\n").unwrap();
        }
        git(root, &["add", "-A"]);
        git(root, &["commit", "--quiet", "-m", "start"]);
        std::fs::write(root.join("dirty.txt"), "already changed\n").unwrap();
        let sub = root.join("sub");
        std::fs::create_dir(&sub).unwrap();
        let index = std::fs::read(root.join(".git/index")).unwrap();

        let turn = begin(&sub).unwrap();
        assert_eq!(index, std::fs::read(root.join(".git/index")).unwrap());

        std::fs::write(root.join("edited.txt"), "one\nthree\n++ four\n").unwrap();
        std::fs::remove_file(root.join("gone.txt")).unwrap();
        std::fs::write(sub.join("new file.txt"), "hi\n").unwrap();
        std::fs::create_dir(root.join("out")).unwrap();
        std::fs::write(root.join("out/ignored.txt"), "x").unwrap();
        std::fs::write(root.join("big.bin"), vec![0u8; MAX_BLOB_BYTES as usize + 1]).unwrap();
        std::fs::write(root.join("committed.txt"), "committed\n").unwrap();
        git(root, &["commit", "--quiet", "-m", "mid-turn", "committed.txt"]);
        note_app_write(&root.join("edited.txt"));
        let objects = git(root, &["count-objects"]);

        assert_eq!(end(&turn.id, true).unwrap().files.len(), 6);
        let changes = end(&turn.id, false).unwrap();
        let names: Vec<_> = changes.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(names, ["big.bin", "committed.txt", "edited.txt", "gone.txt", "sub/new file.txt", "out/ignored.txt"]);
        let ignored = file(&changes, "out/ignored.txt");
        assert_eq!((ignored.status, ignored.folder.as_deref(), ignored.lines.len()), ("added", Some("out/"), 0));
        let edited = file(&changes, "edited.txt");
        assert_eq!((edited.status, edited.added, edited.removed), ("modified", 1, 1));
        let shown: Vec<_> = edited.lines.iter().map(|l| (l.kind, l.text.as_str())).collect();
        assert_eq!(shown, [("ctx", "one"), ("del", "-- two"), ("ctx", "three"), ("add", "++ four")]);
        assert!(edited.app_write_ms.is_some() && edited.modified_ms.is_some());
        let gone = file(&changes, "gone.txt");
        assert_eq!((gone.status, gone.removed, gone.modified_ms), ("deleted", 3, None));
        assert_eq!(file(&changes, "sub/new file.txt").lines.len(), 1);
        assert_eq!(file(&changes, "big.bin").status, "added");
        assert_eq!(objects, git(root, &["count-objects"]));
        assert!(!base_dir().join(&turn.id).exists());
        assert!(end(&turn.id, false).is_err());
    }

    #[test]
    fn compares_a_folder_without_git() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        std::fs::write(root.join("a.txt"), "a\n").unwrap();
        std::fs::write(root.join("b.txt"), "b\n").unwrap();
        let turn = begin(root).unwrap();
        std::fs::write(root.join("a.txt"), "a\nmore\n").unwrap();
        std::fs::create_dir(root.join("node_modules")).unwrap();
        std::fs::write(root.join("node_modules/x.js"), "x").unwrap();
        let changes = end(&turn.id, false).unwrap();
        assert_eq!(changes.files.len(), 2);
        assert_eq!(changes.files[1].folder.as_deref(), Some("node_modules/"));
        assert_eq!((changes.files[0].path.as_str(), changes.files[0].added), ("a.txt", 1));
        assert!(!root.join(".git").exists());
    }

    #[test]
    fn compares_ignored_files_without_showing_what_they_hold() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        git(root, &["init", "--quiet"]);
        std::fs::write(root.join(".gitignore"), "node_modules/\n.env\n*.log\n").unwrap();
        std::fs::write(root.join(".env"), "KEY=secret-one\n").unwrap();
        std::fs::write(root.join("old.log"), "x").unwrap();
        std::fs::create_dir_all(root.join("node_modules/.cache")).unwrap();
        std::fs::write(root.join("node_modules/kept.js"), "x").unwrap();
        let turn = begin(root).unwrap();
        std::fs::write(root.join(".env"), "KEY=secret-number-two\n").unwrap();
        std::fs::write(root.join("node_modules/.cache/x"), "x").unwrap();
        for n in 0..=MAX_IGNORED_ROWS {
            std::fs::write(root.join(format!("node_modules/{n}.js")), "x").unwrap();
        }
        // Not ignored any more, but not changed either.
        std::fs::write(root.join(".gitignore"), "node_modules/\n.env\n").unwrap();
        let changes = end(&turn.id, false).unwrap();
        let names: Vec<_> = changes.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(names, [".gitignore", ".env", "node_modules/"]);
        assert_eq!((file(&changes, "node_modules/").count, file(&changes, "node_modules/").status), (Some(21), "modified"));
        assert!(!serde_json::to_string(&changes).unwrap().contains("secret"));
    }

    #[test]
    fn compares_a_folder_too_large_to_copy() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        std::fs::create_dir(root.join("many")).unwrap();
        for n in 0..=MAX_PLAIN_FILES {
            std::fs::write(root.join(format!("many/{n}")), "").unwrap();
        }
        let turn = begin(root).unwrap();
        std::fs::write(root.join("many/7"), "changed").unwrap();
        std::fs::remove_file(root.join("many/8")).unwrap();
        std::fs::write(root.join("new.txt"), "new").unwrap();
        let changes = end(&turn.id, false).unwrap();
        let shown: Vec<_> = changes.files.iter().map(|f| (f.path.as_str(), f.status)).collect();
        assert_eq!(shown, [("many/7", "modified"), ("many/8", "deleted"), ("new.txt", "added")]);
        assert!(!changes.truncated);
    }

    #[test]
    fn finds_what_an_editor_saved() {
        assert_eq!(vscode_uri(Path::new("C:\\Users\\A B\\é.ts")).replace('\\', "/"), "file:///c%3A/Users/A%20B/%C3%A9.ts");
        assert_eq!(vscode_hash("file:///c%3A/work/app/src/a.ts"), "-38d48ce2");
        let config = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let file = project.path().join("a.ts");
        std::fs::write(&file, "saved").unwrap();
        let kept = config.path().join("Cursor/User/History").join(vscode_hash(&vscode_uri(&file)));
        std::fs::create_dir_all(&kept).unwrap();
        std::fs::write(kept.join("AbCd.ts"), "saved").unwrap();
        let histories = editor_histories(config.path());
        let modified = std::fs::metadata(&file).unwrap().modified().map(ms).ok();
        assert_eq!(editor_save(&histories, &file, modified), modified);
        // A command wrote it after the save.
        std::fs::write(&file, "other").unwrap();
        let later = modified.map(|at| at + 60_000);
        assert!(editor_save(&histories, &file, later).is_some_and(|at| Some(at) < later));
        assert_eq!(editor_save(&histories, &project.path().join("b.ts"), modified), None);
    }

    #[test]
    fn answers_only_for_files_in_the_project() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("app");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/a.ts"), "a").unwrap();
        std::fs::write(folder.path().join("outside.txt"), "x").unwrap();
        let asked: Vec<String> = ["src/a.ts", "src/gone/b.ts", "../outside.txt", "src"].iter().map(|p| root.join(p).to_string_lossy().into_owned()).collect();
        let found: Vec<_> = times(&root, &asked).unwrap().files.into_iter().map(|f| (f.index, f.path, f.modified_ms.is_some())).collect();
        assert_eq!(found, [(0, "src/a.ts".to_string(), true), (1, "src/gone/b.ts".to_string(), false)]);
        let args = serde_json::json!({});
        git(folder.path(), &["init", "--quiet"]);
        let workspace = crate::commands::clean_path_buf(std::fs::canonicalize(&root).unwrap());
        assert!(remote("turn_files_begin", &args, Some(workspace.clone()), &workspace).is_err());
    }

    #[test]
    fn reports_nothing_when_nothing_changed() {
        let folder = tempfile::tempdir().unwrap();
        git(folder.path(), &["init", "--quiet"]);
        std::fs::write(folder.path().join("a.txt"), "a\n").unwrap();
        let turn = begin(folder.path()).unwrap();
        assert!(end(&turn.id, false).unwrap().files.is_empty());
    }
}
