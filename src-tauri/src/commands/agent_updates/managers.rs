//! Which package manager owns a CLI, and the command that updates it there.

use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Manager {
    Npm,
    Pnpm,
    Bun,
    Yarn,
    Volta,
    Brew(&'static str),
}

fn home(key: &str, fallback: Option<PathBuf>) -> Option<PathBuf> {
    std::env::var_os(key)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or(fallback)
}

fn roots() -> Vec<(Manager, PathBuf, PathBuf)> {
    let mut roots = Vec::new();
    let user = dirs::home_dir();
    let mut add = |manager, base: Option<PathBuf>, sub: &str| {
        if let Some(base) = base {
            let dir = base.join(sub);
            roots.push((manager, base, dir));
        }
    };
    add(
        Manager::Pnpm,
        home("PNPM_HOME", dirs::data_local_dir().map(|p| p.join("pnpm"))),
        "global",
    );
    if cfg!(target_os = "macos") {
        add(Manager::Pnpm, user.as_ref().map(|p| p.join("Library/pnpm")), "global");
    }
    add(
        Manager::Volta,
        home(
            "VOLTA_HOME",
            if cfg!(windows) {
                dirs::data_local_dir().map(|p| p.join("Volta"))
            } else {
                user.as_ref().map(|p| p.join(".volta"))
            },
        ),
        "tools/image/packages",
    );
    if let Some(base) = home("BUN_INSTALL", user.as_ref().map(|p| p.join(".bun"))) {
        let dir = home("BUN_INSTALL_GLOBAL_DIR", Some(base.join("install/global"))).unwrap();
        roots.push((Manager::Bun, base, dir));
    }
    if let Some(user) = user {
        roots.push((Manager::Yarn, user.join(".yarn"), user.join(".config/yarn/global")));
    }
    if cfg!(windows) {
        if let Some(base) = dirs::data_local_dir().map(|p| p.join("Yarn")) {
            roots.push((Manager::Yarn, base.clone(), base.join("Data/global")));
        }
    }
    roots
}

// pnpm uses versioned global directories. Volta keeps an image per package,
// with an extra directory for scoped packages and, on Unix, for `lib`.
fn manifests(root: &Path, command: &str, depth: u8, found: &mut Vec<serde_json::Value>) {
    let modules = root.join("node_modules");
    if modules.is_dir() {
        if let Some(m) = scan_node_modules(&modules, command) {
            found.push(m);
        }
        return;
    }
    if depth == 0 {
        return;
    }
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                manifests(&entry.path(), command, depth - 1, found);
            }
        }
    }
}

/// PATH entries may differ from the real folder in case or through a link.
fn same_dir(a: &Path, b: &Path) -> bool {
    a == b || matches!((a.canonicalize(),b.canonicalize()),(Ok(a),Ok(b)) if a==b)
}

// Outer None blocks native fallback for a recognized but ambiguous manager.
// Some(None) permits the existing native updater.
pub(super) fn detect(command: &str) -> Option<Option<ManagedInstall>> {
    let (name, shim) = installed_command(command)?;
    // Windows app execution aliases cannot be canonicalized.
    let target = std::fs::canonicalize(&shim).unwrap_or_else(|_| shim.clone());
    resolve(name, &shim, &target, roots())
}

fn resolve(
    command: &str,
    shim: &Path,
    target: &Path,
    roots: Vec<(Manager, PathBuf, PathBuf)>,
) -> Option<Option<ManagedInstall>> {
    for shelf in target.ancestors() {
        let kind = match shelf.file_name().and_then(|s| s.to_str()) {
            Some("Cellar") => "formula",
            Some("Caskroom") => "cask",
            _ => continue,
        };
        let prefix = shelf.parent()?.to_path_buf();
        if !prefix.join("bin/brew").is_file() {
            return None;
        }
        let mut parts = target.strip_prefix(shelf).ok()?.iter();
        let package = parts.next()?.to_str()?;
        let version = parts.next()?.to_str()?.split('_').next()?;
        if !valid_part(package) || parse_version(version).is_none() {
            return None;
        }
        return Some(Some(ManagedInstall {
            manager: Manager::Brew(kind),
            package: package.into(),
            version: version.into(),
            prefix,
            shim: shim.to_owned(),
            home: None,
        }));
    }
    for (manager, base, global) in roots {
        let bin = shim.parent()?;
        let linked = global
            .join("node_modules")
            .canonicalize()
            .is_ok_and(|p| target.starts_with(p));
        if !same_dir(bin, &base.join("bin")) && !(manager == Manager::Pnpm && same_dir(bin, &base)) && !linked {
            continue;
        }
        let mut found = Vec::new();
        manifests(
            &global,
            command,
            match manager {
                Manager::Pnpm => 2,
                Manager::Volta => 3,
                _ => 0,
            },
            &mut found,
        );
        if found.len() != 1 {
            return None;
        }
        let mut install = install_from_manifest(&found[0], bin.to_owned(), shim)?;
        install.manager = manager;
        install.home = Some(base);
        return Some(Some(install));
    }
    Some(find_npm_install(command, shim))
}

fn valid_part(s: &str) -> bool {
    s.starts_with(|c: char| c.is_ascii_alphanumeric())
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
}

pub(super) async fn brew_tags(
    client: &reqwest::Client,
    kind: &str,
    package: &str,
) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let info: serde_json::Value = client
        .get(format!("https://formulae.brew.sh/api/{kind}/{package}.json"))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let latest = if kind == "formula" {
        &info["versions"]["stable"]
    } else {
        &info["version"]
    };
    latest
        .as_str()
        .and_then(parse_version)
        .ok_or("Unsupported Homebrew version")?;
    Ok([("latest".into(), latest.clone())].into_iter().collect())
}

fn plan(i: &ManagedInstall, target: &str) -> Result<(&'static str, Vec<String>), String> {
    let pkg = &i.package;
    let valid = valid_part(pkg)
        || pkg
            .strip_prefix('@')
            .and_then(|s| s.split_once('/'))
            .is_some_and(|(a, b)| valid_part(a) && valid_part(b));
    if !valid || !valid_part(target) || parse_version(target).is_none() {
        return Err("Invalid package or update version".into());
    }
    let spec = format!("{pkg}@{target}");
    Ok(match i.manager {
        Manager::Npm => (
            "npm",
            vec![
                "install".into(),
                "--global".into(),
                "--no-audit".into(),
                "--no-fund".into(),
                "--prefix".into(),
            ],
        ),
        Manager::Pnpm => ("pnpm", vec!["add".into(), "--global".into(), spec]),
        Manager::Bun => ("bun", vec!["add".into(), "--global".into(), spec]),
        Manager::Yarn => ("yarn", vec!["global".into(), "add".into(), spec]),
        Manager::Volta => ("volta", vec!["install".into(), spec]),
        Manager::Brew(kind) => ("brew", vec!["upgrade".into(), format!("--{kind}"), pkg.clone()]),
    })
}

pub(super) fn invocation(i: &ManagedInstall, target: &str) -> Result<(&'static str, tokio::process::Command), String> {
    let (tool, args) = plan(i, target)?;
    let mut cmd = match i.manager {
        Manager::Npm => {
            let (program, lead) = npm_invocation()?;
            let mut cmd = hidden_command(&program);
            cmd.args(lead)
                .args(args)
                .arg(&i.prefix)
                .arg(format!("{}@{}", i.package, target));
            return Ok((tool, cmd));
        }
        Manager::Brew(_) => hidden_command(&i.prefix.join("bin/brew")),
        _ => hidden_command(
            &super::super::agent_probe::which(tool).ok_or_else(|| format!("{tool} is missing from PATH"))?,
        ),
    };
    cmd.args(args);
    // pnpm refuses a global install unless its bin folder is on PATH, and
    // `child_path` may have cut it off.
    let path = child_path().unwrap_or_default();
    if let Ok(path) = std::env::join_paths(std::iter::once(i.prefix.clone()).chain(std::env::split_paths(&path))) {
        cmd.env("PATH", path);
    }
    let key = match i.manager {
        Manager::Pnpm => "PNPM_HOME",
        Manager::Bun => "BUN_INSTALL",
        Manager::Volta => "VOLTA_HOME",
        _ => return Ok((tool, cmd)),
    };
    if let Some(home) = &i.home {
        cmd.env(key, home);
    }
    Ok((tool, cmd))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn package(modules: &Path, name: &str, command: &str, version: &str) {
        let dir = modules.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        let manifest = serde_json::json!({"name":name,"version":version,"bin":{command:"cli.js"}});
        std::fs::write(dir.join("package.json"), manifest.to_string()).unwrap();
    }

    fn file(path: PathBuf) -> PathBuf {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "").unwrap();
        path
    }

    fn find(command: &str, shim: &Path, roots: Vec<(Manager, PathBuf, PathBuf)>) -> Option<Option<ManagedInstall>> {
        resolve(command, shim, &shim.canonicalize().unwrap(), roots)
    }

    #[test]
    fn finds_the_manager_that_owns_the_shim() {
        // (manager, bin folder, global folder, node_modules inside it)
        let layouts = [
            (Manager::Pnpm, "", "global", "5/node_modules"),
            (Manager::Pnpm, "bin", "global", "v11/abc123/node_modules"),
            (Manager::Bun, "bin", "install/global", "node_modules"),
            (Manager::Yarn, "bin", "Data/global", "node_modules"),
            (Manager::Volta, "bin", "tools/image/packages", "@acme/tool/node_modules"),
            (
                Manager::Volta,
                "bin",
                "tools/image/packages",
                "@acme/tool/lib/node_modules",
            ),
        ];
        for (manager, bin, global, modules) in layouts {
            let tmp = tempfile::tempdir().unwrap();
            let base = tmp.path().to_path_buf();
            let global = base.join(global);
            package(&global.join(modules), "@acme/tool", "tool", "1.2.3");
            let shim = file(base.join(bin).join("tool.cmd"));
            let found = find("tool", &shim, vec![(manager, base.clone(), global)])
                .flatten()
                .expect(modules);
            assert_eq!(
                (found.manager, found.package.as_str(), found.version.as_str()),
                (manager, "@acme/tool", "1.2.3")
            );
            assert_eq!((found.shim, found.home), (shim, Some(base)));
        }
    }

    #[test]
    fn ambiguous_manager_install_is_not_guessed() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().to_path_buf();
        let global = base.join("global");
        package(&global.join("4/node_modules"), "tool", "tool", "1.0.0");
        package(&global.join("5/node_modules"), "tool", "tool", "2.0.0");
        let shim = file(base.join("tool.cmd"));
        assert!(find("tool", &shim, vec![(Manager::Pnpm, base, global)]).is_none());
    }

    #[test]
    fn other_folders_fall_through_to_npm_then_native() {
        let tmp = tempfile::tempdir().unwrap();
        let bun = (
            Manager::Bun,
            tmp.path().join("bun"),
            tmp.path().join("bun/install/global"),
        );
        let native = file(tmp.path().join("native/tool.exe"));
        assert!(matches!(find("tool", &native, vec![bun.clone()]), Some(None)));
        let shim = file(tmp.path().join("npm/tool.cmd"));
        package(&tmp.path().join("npm/node_modules"), "tool", "tool", "1.0.0");
        assert_eq!(find("tool", &shim, vec![bun]).flatten().unwrap().manager, Manager::Npm);
    }

    #[test]
    fn homebrew_is_read_from_the_cellar_path() {
        let tmp = tempfile::tempdir().unwrap();
        file(tmp.path().join("bin/brew"));
        let shim = file(tmp.path().join("bin/tool"));
        for (shelf, kind) in [("Cellar", "formula"), ("Caskroom", "cask")] {
            let target = tmp.path().join(shelf).join("tool/1.2.3_1/bin/tool");
            let found = resolve("tool", &shim, &target, vec![]).flatten().unwrap();
            assert_eq!((found.manager, found.version.as_str()), (Manager::Brew(kind), "1.2.3"));
        }
    }

    #[test]
    fn plans_use_the_owning_manager_and_reject_bad_input() {
        let mut install = ManagedInstall {
            manager: Manager::Npm,
            package: "@acme/tool".into(),
            version: "1.0.0".into(),
            prefix: PathBuf::new(),
            shim: PathBuf::new(),
            home: None,
        };
        for (manager, expected) in [
            (Manager::Pnpm, "pnpm add --global @acme/tool@1.1.0"),
            (Manager::Bun, "bun add --global @acme/tool@1.1.0"),
            (Manager::Yarn, "yarn global add @acme/tool@1.1.0"),
            (Manager::Volta, "volta install @acme/tool@1.1.0"),
            (Manager::Brew("cask"), "brew upgrade --cask @acme/tool"),
        ] {
            install.manager = manager;
            let (tool, args) = plan(&install, "1.1.0").unwrap();
            assert_eq!(format!("{tool} {}", args.join(" ")), expected);
        }
        assert!(plan(&install, "1.1.0 & calc").is_err());
        install.package = "--registry=evil".into();
        assert!(plan(&install, "1.1.0").is_err());
    }
}
