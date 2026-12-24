//! This server's links to other servers: its agents can hand work to agents
//! there. The other end, which decides what a link may do, is `links.rs`; the
//! calls themselves are shared with the desktop (`commands/remote_link.rs`).
//!
//! The user's app sets a link up (`link_join`) by bringing a one-time code from
//! the other server. The key stays here, in a file only this OS user can read:
//! a headless server has no keychain. No command returns it and no tool shows
//! it, but it is no secret from programs this same user runs.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::ServerState;
use crate::commands::remote_link::{self as link, Approver, Caller, LinkRecord};

#[derive(Serialize, Deserialize, Clone)]
struct Saved {
    link: LinkRecord,
    token: String,
}

/// Beside the machine id: a link belongs to this machine, not to a project.
#[cfg(not(test))]
fn file() -> Option<PathBuf> {
    Some(dirs::config_dir()?.join("spacron").join("link-keys.json"))
}

#[cfg(test)]
fn file() -> Option<PathBuf> {
    Some(std::env::temp_dir().join(format!("spacron-test-{}", std::process::id())).join("link-keys.json"))
}

fn read(path: &Path) -> Result<Vec<Saved>, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("The saved links on this server cannot be read: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("The saved links on this server cannot be read: {e}")),
    }
}

fn saved() -> Vec<Saved> {
    file().and_then(|path| read(&path).map_err(|e| eprintln!("{e}")).ok()).unwrap_or_default()
}

fn change(path: &Path, change: impl FnOnce(&mut Vec<Saved>)) -> Result<(), String> {
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = read(path)?;
    change(&mut all);
    let save = || -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
        // One left by a crash could carry looser permissions.
        let _ = std::fs::remove_file(&tmp);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&tmp)?;
        file.write_all(&serde_json::to_vec_pretty(&all)?)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, path)
    };
    save().map_err(|e| format!("Could not save the link on this server: {e}"))
}

fn field<'a>(args: &'a Value, name: &str) -> Result<&'a str, String> {
    args[name].as_str().map(str::trim).filter(|v| !v.is_empty() && v.len() <= 2048).ok_or_else(|| format!("Missing {name}."))
}

/// `link_join`: swap a code from another server for a key, and keep the key.
pub(super) async fn join(args: &Value) -> Result<Value, String> {
    let path = file().ok_or("This server has nowhere to keep a link.")?;
    let (machine, name, url) = (field(args, "machineId")?, field(args, "name")?, field(args, "url")?);
    let (link, token) = link::redeem(machine, name, url, machine, field(args, "access")?, field(args, "code")?).await?;
    let kept = change(&path, |all| {
        all.retain(|s| s.link.machine_id != link.machine_id);
        all.push(Saved { link: link.clone(), token: token.clone() });
    });
    if let Err(e) = kept {
        // Do not leave a link in force over there that nobody here can use.
        let _ = link::leave(&link.url, &token).await;
        return Err(e);
    }
    Ok(json!({ "linkId": link.link_id }))
}

/// `link_forget`: end this server's link to another and delete its key.
pub(super) async fn forget(args: &Value) -> Result<Value, String> {
    let machine = field(args, "machineId")?;
    let Some(gone) = saved().into_iter().find(|s| s.link.machine_id == machine) else { return Ok(json!({ "told": true })) };
    let told = link::leave(&gone.link.url, &gone.token).await;
    change(&file().ok_or("This server has nowhere to keep a link.")?, |all| all.retain(|s| s.link.machine_id != machine))?;
    Ok(json!({ "told": told }))
}

pub(super) fn describe_tools(tools: &mut Vec<Value>) {
    let names: Vec<String> = saved().into_iter().map(|s| s.link.name).collect();
    link::add_machine_tools(tools, &names);
}

/// Runs a tool on a linked server for an agent here.
pub(super) async fn call_tool(state: &ServerState, tool: &str, args: &Value, machine: &str, agent: Option<&str>) -> Result<String, String> {
    if agent.is_some_and(super::links::is_guest) {
        return Err("You are working for another machine, so you cannot use this one's links. Do the work here.".into());
    }
    let all = saved();
    let links: Vec<LinkRecord> = all.iter().map(|s| s.link.clone()).collect();
    let link = link::pick(&links, machine)?;
    let token = all.iter().find(|s| s.link.machine_id == link.machine_id).map(|s| s.token.clone()).unwrap_or_default();
    let root = agent
        .and_then(|name| super::box_agents::find(state, name))
        .map_or_else(|| super::active_root(state), |rec| PathBuf::from(rec.cwd));
    link::run_on(link, token, Caller { agent, root: Some(root), approver: Approver::There }, tool, args).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_private_and_a_broken_file_is_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("deep").join("keys.json");
        change(&path, |all| all.push(Saved { link: LinkRecord::test("m1", "Box"), token: "secret".into() })).unwrap();
        assert_eq!(read(&path).unwrap()[0].token, "secret");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        std::fs::write(&path, "not json").unwrap();
        assert!(change(&path, |all| all.clear()).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "not json");
    }
}
