//! Which folder on this server a linked machine's task runs in.
//!
//! Every machine keeps its projects in its own places, so a caller names the
//! project by its Git address and this server finds its own copy. With no
//! single copy it says what there is, and the agent asks the user.

use std::path::{Path, PathBuf};

const MAX_FOLDERS: usize = 200;

/// `host/owner/name` for any way of writing a Git address, so ssh and https
/// copies match. Drops a user name and password: this goes to another machine.
pub(crate) fn repo_key(url: &str) -> Option<String> {
    let url = url.trim();
    let (host, path) = match url.split_once("://") {
        Some(("file", _)) => return None,
        Some((_, rest)) => rest.split_once('/')?,
        // git@host:owner/name. A single letter before the colon is a drive.
        None => url.split_once(':').filter(|(host, _)| host.len() > 1 && !host.contains(['/', '\\']))?,
    };
    let host = host.rsplit('@').next()?.split(':').next()?;
    let path = path.split(['?', '#']).next()?.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    (!host.is_empty() && !path.is_empty()).then(|| format!("{host}/{path}").to_ascii_lowercase())
}

/// The project a folder belongs to, for sending to a linked machine.
pub(crate) fn repo_of(folder: &Path) -> Option<String> {
    let out = super::git_cmd().arg("-C").arg(folder).args(["remote", "get-url", "origin"]).output().ok()?;
    out.status.success().then(|| repo_key(&String::from_utf8_lossy(&out.stdout)))?
}

/// Reads the address straight from a repository's config: starting git for
/// every folder would be slow.
fn origin(repo: &Path) -> Option<String> {
    let config = std::fs::read_to_string(repo.join(".git").join("config")).ok()?;
    let mut inside = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            inside = line == "[remote \"origin\"]";
        } else if let Some(("url", url)) = line.split_once('=').map(|(k, v)| (k.trim(), v.trim())).filter(|_| inside) {
            return repo_key(url.trim_matches('"'));
        }
    }
    None
}

/// Git projects in the server's folder, itself included, at most two levels down.
fn projects(workspace: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut level = vec![workspace.to_path_buf()];
    for depth in 0..3 {
        let mut next = Vec::new();
        for dir in level {
            // Worktrees have a `.git` file, not a folder, and are not projects.
            if dir.join(".git").is_dir() {
                found.push(dir.clone());
            }
            if depth == 2 || found.len() >= MAX_FOLDERS {
                continue;
            }
            let mut inside: Vec<PathBuf> = std::fs::read_dir(&dir)
                .into_iter()
                .flatten()
                .flatten()
                // `file_type` does not follow links, so nothing outside the folder is reached.
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .filter(|e| !matches!(e.file_name().to_string_lossy().as_ref(), n if n.starts_with('.') || n == "node_modules" || n == "target"))
                .map(|e| e.path())
                .collect();
            inside.sort();
            next.extend(inside);
        }
        level = next;
    }
    found.truncate(MAX_FOLDERS);
    found
}

/// This server's copies of a project, by its Git address.
pub(super) fn copies(workspace: &Path, repo: &str) -> Vec<PathBuf> {
    projects(workspace).into_iter().filter(|p| origin(p).as_deref() == Some(repo)).collect()
}

/// How a folder is shown and asked for: its path inside the server's folder.
pub(crate) fn label(workspace: &Path, folder: &Path) -> String {
    let inside = folder.strip_prefix(workspace).unwrap_or(folder).to_string_lossy().replace('\\', "/");
    if inside.is_empty() { ".".into() } else { inside }
}

/// The folder for a task: the one asked for by name, else this server's copy of
/// the caller's project, else (no project given) the folder open here.
pub(crate) fn choose(workspace: &Path, open: &Path, folder: Option<&str>, repo: Option<&str>) -> Result<PathBuf, String> {
    let folder = folder.map(|f| f.trim().trim_end_matches(['/', '\\']).replace('\\', "/")).filter(|f| !f.is_empty());
    if folder.is_none() && repo.is_none() {
        return Ok(open.to_path_buf());
    }
    let mut all = projects(workspace);
    if !all.iter().any(|p| p == open) {
        all.insert(0, open.to_path_buf());
    }
    let found: Vec<&PathBuf> = match &folder {
        Some(name) => match all.iter().find(|p| label(workspace, p) == *name) {
            Some(exact) => vec![exact],
            None => all.iter().filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy() == name.as_str())).collect(),
        },
        None => {
            let same: Vec<&PathBuf> = all.iter().filter(|p| origin(p).as_deref() == repo).collect();
            // The copy the user has open is the one they mean.
            if same.iter().any(|p| *p == open) { vec![] } else { same }
        }
    };
    match found.as_slice() {
        [one] => return Ok((*one).clone()),
        [] if folder.is_none() && origin(open).as_deref() == repo => return Ok(open.to_path_buf()),
        _ => {}
    }
    let choices = if folder.is_none() && found.len() > 1 { found.into_iter().collect::<Vec<_>>() } else { all.iter().collect() };
    let names: Vec<String> = choices.iter().take(30).map(|p| label(workspace, p)).collect();
    let why = match &folder {
        Some(name) => format!("There is no single folder '{name}' on that machine."),
        None if choices.len() > 1 && choices.len() < all.len() => "That machine has more than one copy of this project.".into(),
        None => "That machine has no copy of this project.".to_string(),
    };
    Err(format!("{why} Nothing was started. Ask the user which folder to use, then pass it as 'folder'. Folders there ('.' is the top one): {}.", names.join(", ")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo(root: &Path, name: &str, url: &str) -> PathBuf {
        let dir = root.join(name);
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        std::fs::write(dir.join(".git").join("config"), format!("[core]\n\turl = no\n[remote \"origin\"]\n\turl = {url}\n[branch \"main\"]\n\tremote = origin\n")).unwrap();
        dir
    }

    #[test]
    fn every_way_of_writing_an_address_is_the_same_project() {
        for url in ["https://github.com/Me/Shop.git", "git@github.com:me/shop.git", "ssh://git@github.com:22/me/shop", "https://me:secret@github.com/me/shop/"] {
            assert_eq!(repo_key(url).as_deref(), Some("github.com/me/shop"), "{url}");
        }
        for url in ["", "/srv/git/shop", "C:/git/shop", "C:\\git\\shop", "file:///srv/shop.git", "../shop"] {
            assert_eq!(repo_key(url), None, "{url}");
        }
    }

    #[test]
    fn the_only_copy_is_used_and_anything_else_is_asked() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let shop = repo(root, "work/shop", "git@github.com:me/shop.git");
        let blog = repo(root, "blog", "https://github.com/me/blog");
        let pick = |open: &Path, folder, repo| choose(root, open, folder, repo);

        assert_eq!(pick(root, None, None).unwrap(), root);
        assert_eq!(pick(root, None, Some("github.com/me/shop")).unwrap(), shop);
        assert_eq!(pick(&blog, None, Some("github.com/me/blog")).unwrap(), blog);
        assert_eq!(pick(root, Some("shop"), Some("github.com/me/blog")).unwrap(), shop);
        assert_eq!(pick(root, Some("work/shop/"), None).unwrap(), shop);
        assert_eq!(pick(&blog, Some("blog"), None).unwrap(), blog);

        let none = pick(root, None, Some("github.com/me/other")).unwrap_err();
        assert!(none.contains("no copy") && none.contains("work/shop") && none.contains("blog"), "{none}");
        assert!(pick(root, Some("../outside"), None).is_err());

        let copy = repo(root, "old/shop", "https://github.com/me/shop.git");
        let two = pick(root, None, Some("github.com/me/shop")).unwrap_err();
        assert!(two.contains("more than one") && two.contains("old/shop") && !two.contains("blog"), "{two}");
        assert!(pick(root, Some("shop"), None).unwrap_err().contains("no single"));
        // The copy that is open wins.
        assert_eq!(pick(&copy, None, Some("github.com/me/shop")).unwrap(), copy);
    }
}
