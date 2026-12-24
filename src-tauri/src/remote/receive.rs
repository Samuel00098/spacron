//! Receiving a project from the desktop.
//!
//! The desktop packs the project's git history into a bundle (`git bundle
//! create --all`), uploads it in chunks (`remote_upload_chunk`), then asks for a
//! clone (`remote_clone_repo`). A bundle carries every commit, unpushed ones
//! included, and needs no access to the project's git host from the box. After
//! the clone the bundle is deleted and `origin` is pointed back at the
//! project's real remote, so pushes from the box go where they always went.
//!
//! `remote_project_*` move a project with its uncommitted work, both ways, for a
//! chat that changes machine (`project_sync.rs`).

use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};

/// Largest project history accepted, so a mistaken upload cannot fill the disk.
const MAX_UPLOAD: u64 = 2 * 1024 * 1024 * 1024;

fn uploads(workspace: &Path) -> PathBuf {
    workspace.join(".spacron").join("uploads")
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

/// Folder names a project may be cloned into: one plain path segment.
pub(crate) fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && name != "."
        && name != ".."
        && !name.starts_with('.')
        && name.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
}

/// `remote_upload_chunk`: write one base64 chunk at `offset` of upload `uploadId`.
pub(super) fn upload_chunk(args: &Value, workspace: &Path) -> Result<Value, String> {
    use std::io::{Seek, SeekFrom, Write};
    let id = args.get("uploadId").and_then(|v| v.as_str()).filter(|id| valid_id(id)).ok_or("Invalid upload id.")?;
    let offset = args.get("offset").and_then(|v| v.as_u64()).ok_or("Missing offset.")?;
    let data = STANDARD
        .decode(args.get("data").and_then(|v| v.as_str()).unwrap_or_default())
        .map_err(|_| "Upload chunk is not valid base64.")?;
    if offset + data.len() as u64 > MAX_UPLOAD {
        return Err("This project's history is larger than 2 GB, too big to send.".into());
    }
    let dir = uploads(workspace);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(offset == 0)
        .open(dir.join(format!("{id}.bundle")))
        .map_err(|e| format!("Could not store the upload: {e}"))?;
    file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    file.write_all(&data).map_err(|e| format!("Could not store the upload: {e}"))?;
    Ok(json!({ "received": offset + data.len() as u64 }))
}

fn git(args: &[&str], cwd: Option<&Path>) -> Result<String, String> {
    let mut cmd = std::process::Command::new("git");
    cmd.args(args);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| format!("Could not run git on the box (is it installed?): {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// `remote_clone_repo`: clone an uploaded bundle into `<workspace>/<name>`.
/// Blocking (a clone takes a while), so the server runs it off its socket loop.
pub(super) fn clone_upload(args: &Value, workspace: &Path) -> Result<Value, String> {
    let id = args.get("uploadId").and_then(|v| v.as_str()).filter(|id| valid_id(id)).ok_or("Invalid upload id.")?;
    let name = args.get("name").and_then(|v| v.as_str()).unwrap_or_default();
    if !valid_name(name) {
        return Err("Use a folder name made of letters, numbers, dots, dashes or underscores.".into());
    }
    let dest = workspace.join(name);
    if dest.exists() {
        return Err(format!("A folder named '{name}' already exists on the box. Pick another name."));
    }
    let bundle = uploads(workspace).join(format!("{id}.bundle"));
    if !bundle.is_file() {
        return Err("The upload is missing; send the project again.".into());
    }
    let bundle_str = bundle.to_string_lossy().to_string();
    // No separate `git bundle verify`: it needs a repository, and the box folder
    // may not be one. `git clone` rejects a damaged bundle itself.
    let result = (|| {
        let dest_str = dest.to_string_lossy().to_string();
        git(&["clone", &bundle_str, &dest_str], Some(workspace))?;
        // The clone's origin is the bundle file, which is about to be deleted.
        let _ = git(&["remote", "remove", "origin"], Some(&dest));
        if let Some(url) = args.get("originUrl").and_then(|v| v.as_str()).filter(|u| !u.trim().is_empty()) {
            git(&["remote", "add", "origin", url], Some(&dest))?;
        }
        if let Some(branch) = args.get("branch").and_then(|v| v.as_str()).filter(|b| !b.is_empty() && *b != "HEAD") {
            let _ = git(&["checkout", branch], Some(&dest));
        }
        Ok::<_, String>(())
    })();
    let _ = std::fs::remove_file(&bundle);
    if let Err(e) = result {
        let _ = std::fs::remove_dir_all(&dest);
        return Err(format!("Could not clone the project on the box: {e}"));
    }
    Ok(json!({ "path": dest.to_string_lossy(), "name": name }))
}

fn text<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(|v| v.as_str()).filter(|s| !s.is_empty())
}

fn bundle_file(args: &Value, workspace: &Path) -> Result<PathBuf, String> {
    let id = text(args, "uploadId").filter(|id| valid_id(id)).ok_or("Invalid upload id.")?;
    Ok(uploads(workspace).join(format!("{id}.bundle")))
}

/// `remote_project_*`. `folder` resolves a path to one inside the box folder.
/// Blocking, so the server runs these off its socket loop.
pub(super) fn project(cmd: &str, args: &Value, workspace: &Path, folder: impl Fn(&str) -> Result<PathBuf, String>) -> Result<Value, String> {
    use crate::project_sync::{apply_existing, apply_new, pack, top_folder, Synced};
    // Git works on the whole repository, which must be inside the box folder too.
    let project = || -> Result<PathBuf, String> {
        let root = folder(text(args, "path").ok_or("Missing folder path.")?)?;
        folder(&top_folder(&root)?.to_string_lossy())?;
        Ok(root)
    };
    let value = |v: Result<Value, serde_json::Error>| v.map_err(|e| e.to_string());
    match cmd {
        "remote_project_find" => {
            let repo = text(args, "repo").ok_or("Missing project address.")?;
            Ok(json!(super::link_folders::copies(workspace, repo).iter().map(|p| p.to_string_lossy()).collect::<Vec<_>>()))
        }
        "remote_project_state" => value(serde_json::to_value(crate::project_sync::state(&project()?, text(args, "commit"))?)),
        "remote_project_missing" => {
            let paths: Vec<String> = serde_json::from_value(args["paths"].clone()).map_err(|_| "Missing file names.")?;
            Ok(json!(crate::project_sync::private_missing(&project()?, &paths)))
        }
        "remote_project_private" => {
            let files: Vec<crate::project_sync::PrivateFile> = serde_json::from_value(args["files"].clone()).map_err(|_| "Missing files.")?;
            Ok(json!(crate::project_sync::write_private(&project()?, &files)?))
        }
        "remote_project_pack" => {
            let root = project()?;
            std::fs::create_dir_all(uploads(workspace)).map_err(|e| e.to_string())?;
            let id = uuid::Uuid::new_v4().simple().to_string();
            let bundle = uploads(workspace).join(format!("{id}.bundle"));
            match pack(&root, &bundle, text(args, "base")) {
                Ok(packed) => {
                    let mut out = value(serde_json::to_value(packed))?;
                    out["uploadId"] = json!(id);
                    Ok(out)
                }
                Err(e) => {
                    let _ = std::fs::remove_file(&bundle);
                    Err(e)
                }
            }
        }
        "remote_project_read_chunk" => {
            use std::io::{Read, Seek, SeekFrom};
            let mut file = std::fs::File::open(bundle_file(args, workspace)?).map_err(|_| "The packed project is gone; try again.")?;
            let offset = args.get("offset").and_then(|v| v.as_u64()).ok_or("Missing offset.")?;
            let length = args.get("length").and_then(|v| v.as_u64()).unwrap_or(0).min(8 * 1024 * 1024);
            file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
            let mut buf = Vec::new();
            file.take(length).read_to_end(&mut buf).map_err(|e| e.to_string())?;
            Ok(json!(STANDARD.encode(buf)))
        }
        "remote_project_discard" => {
            let _ = std::fs::remove_file(bundle_file(args, workspace)?);
            Ok(Value::Null)
        }
        "remote_project_apply" => {
            let bundle = bundle_file(args, workspace)?;
            if !bundle.is_file() {
                return Err("The upload is missing; try again.".into());
            }
            let branch = text(args, "branch");
            let applied = if text(args, "path").is_some() {
                project().and_then(|root| {
                    let synced = Synced { head: text(args, "syncedHead").unwrap_or_default(), tree: text(args, "syncedTree").unwrap_or_default() };
                    apply_existing(&bundle, &root, branch, synced, text(args, "from").unwrap_or("pc"))
                })
            } else {
                let name = text(args, "name").unwrap_or_default();
                if valid_name(name) {
                    apply_new(&bundle, &free_folder(workspace, name), text(args, "prefix").unwrap_or_default(), branch, text(args, "originUrl"))
                } else {
                    Err("Use a folder name made of letters, numbers, dots, dashes or underscores.".into())
                }
            };
            let _ = std::fs::remove_file(&bundle);
            value(serde_json::to_value(applied?))
        }
        _ => Err(format!("unsupported remote command: {cmd}")),
    }
}

/// `name`, or `name-2`, `name-3`… when that folder is taken.
fn free_folder(workspace: &Path, name: &str) -> PathBuf {
    (1..)
        .map(|n| workspace.join(if n == 1 { name.to_string() } else { format!("{name}-{n}") }))
        .find(|p| !p.exists())
        .unwrap_or_else(|| workspace.join(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(dir: &Path, args: &[&str]) {
        assert!(git(args, Some(dir)).is_ok(), "git {args:?} failed");
    }

    #[test]
    fn names_are_single_safe_segments() {
        assert!(valid_name("my-app_2.0"));
        for bad in ["", ".", "..", ".git", "a/b", "a\\b", "x y"] {
            assert!(!valid_name(bad), "{bad}");
        }
    }

    #[test]
    fn a_project_moves_in_and_out_and_stays_inside_the_box_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = &tmp.path().join("ws");
        let outside = tmp.path().join("outside");
        std::fs::create_dir_all(ws.join("app")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let app = ws.join("app");
        run(&app, &["init", "-q", "-b", "main"]);
        run(&app, &["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "first"]);
        std::fs::write(app.join("draft.txt"), "x").unwrap();
        let call = |cmd: &str, args: Value| {
            project(cmd, &args, ws, |p| {
                let p = PathBuf::from(p);
                if p.starts_with(ws) { Ok(p) } else { Err("outside".into()) }
            })
        };
        assert_eq!(call("remote_project_pack", json!({ "path": outside })).unwrap_err(), "outside");
        let packed = call("remote_project_pack", json!({ "path": app })).unwrap();
        let id = packed["uploadId"].clone();
        let data = call("remote_project_read_chunk", json!({ "uploadId": id, "offset": 0, "length": 8_000_000 })).unwrap();
        assert_eq!(STANDARD.decode(data.as_str().unwrap()).unwrap().len() as u64, packed["size"].as_u64().unwrap());
        assert!(call("remote_project_read_chunk", json!({ "uploadId": "../x", "offset": 0, "length": 1 })).is_err());

        // The name is taken by the project itself, so the copy gets another.
        let applied = call("remote_project_apply", json!({ "uploadId": id, "name": "app", "branch": "main" })).unwrap();
        assert!(applied["path"].as_str().unwrap().ends_with("app-2"));
        assert!(ws.join("app-2/draft.txt").exists());
        assert!(!uploads(ws).join(format!("{}.bundle", id.as_str().unwrap())).exists());
        run(&app, &["remote", "add", "origin", "git@github.com:me/app.git"]);
        assert_eq!(call("remote_project_find", json!({ "repo": "github.com/me/app" })).unwrap(), json!([app]));
        assert_eq!(call("remote_project_find", json!({ "repo": "github.com/me/other" })).unwrap(), json!([]));
        let state = call("remote_project_state", json!({ "path": app, "commit": packed["head"] })).unwrap();
        assert_eq!((&state["head"], &state["tree"], &state["contains"]), (&packed["head"], &packed["tree"], &json!(true)));
        for cmd in ["remote_project_state", "remote_project_missing", "remote_project_private"] {
            assert_eq!(call(cmd, json!({ "path": outside, "paths": [], "files": [] })).unwrap_err(), "outside");
        }
        // A repository that starts above the box folder is out of reach.
        run(tmp.path(), &["init", "-q"]);
        std::fs::create_dir_all(ws.join("plain")).unwrap();
        assert_eq!(call("remote_project_pack", json!({ "path": ws.join("plain") })).unwrap_err(), "outside");
    }

    #[test]
    fn a_bundle_uploaded_in_chunks_clones_with_its_real_origin() {
        let src = tempfile::tempdir().unwrap();
        run(src.path(), &["init", "-q", "-b", "main"]);
        run(src.path(), &["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "first"]);
        run(src.path(), &["checkout", "-q", "-b", "feature"]);
        run(src.path(), &["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "unpushed"]);
        let bundle = src.path().join("p.bundle");
        run(src.path(), &["bundle", "create", "-q", &bundle.to_string_lossy(), "--all"]);
        let bytes = std::fs::read(&bundle).unwrap();

        let box_dir = tempfile::tempdir().unwrap();
        let ws = box_dir.path();
        let half = bytes.len() / 2;
        for (offset, chunk) in [(0usize, &bytes[..half]), (half, &bytes[half..])] {
            upload_chunk(&json!({ "uploadId": "u-1", "offset": offset, "data": STANDARD.encode(chunk) }), ws).unwrap();
        }
        let out = clone_upload(&json!({ "uploadId": "u-1", "name": "proj", "originUrl": "https://example.com/r.git", "branch": "feature" }), ws).unwrap();
        let dest = PathBuf::from(out["path"].as_str().unwrap());
        assert_eq!(git(&["remote", "get-url", "origin"], Some(&dest)).unwrap(), "https://example.com/r.git");
        assert_eq!(git(&["log", "-1", "--format=%s"], Some(&dest)).unwrap(), "unpushed");
        assert!(!uploads(ws).join("u-1.bundle").exists(), "the bundle is deleted after cloning");
        // A second send to the same name is refused rather than overwritten.
        upload_chunk(&json!({ "uploadId": "u-2", "offset": 0, "data": STANDARD.encode(&bytes) }), ws).unwrap();
        assert!(clone_upload(&json!({ "uploadId": "u-2", "name": "proj" }), ws).is_err());
    }
}
