//! Who this server is: a permanent id, a readable name and the kind of machine.
//!
//! The id is what the desktop recognises a machine by. An address can change
//! (Tailscale rename, new port, LAN to VPN) and two saved addresses can lead to
//! the same box, so neither the URL nor the saved name can stand in for it.
//! It is one file per OS user, outside the workspace, so it is never committed
//! and does not change when the server is pointed at another folder.

use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

/// `null` id when the box has nowhere to keep one: an id that changed on every
/// call would be worse than none.
pub(crate) fn machine_info() -> Value {
    let id = id_file().and_then(|path| match machine_id(&path) {
        Ok(id) => Some(id),
        Err(e) => {
            eprintln!("could not keep a machine id in {}: {e}", path.display());
            None
        }
    });
    json!({
        "id": id,
        "name": machine_name(),
        "kind": machine_kind(),
        "os": std::env::consts::OS,
        "version": env!("CARGO_PKG_VERSION"),
    })
}

#[cfg(not(test))]
fn id_file() -> Option<PathBuf> {
    Some(dirs::config_dir()?.join("spacron").join("machine-id"))
}

/// Tests that boot a server must not write into the developer's own config.
#[cfg(test)]
fn id_file() -> Option<PathBuf> {
    Some(std::env::temp_dir().join(format!("spacron-test-{}", std::process::id())).join("machine-id"))
}

fn read_id(path: &Path) -> std::io::Result<Option<String>> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(uuid::Uuid::parse_str(text.trim()).ok().map(|id| id.to_string())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// The saved id, minted on first use or when the file holds no id.
fn machine_id(path: &Path) -> std::io::Result<String> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(id) = read_id(path)? {
        return Ok(id);
    }
    let dir = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    // Written beside the target and renamed, so a crash leaves no partial id.
    let id = uuid::Uuid::new_v4().to_string();
    let tmp = dir.join(format!("machine-id.{}.tmp", std::process::id()));
    let mut file = std::fs::File::create(&tmp)?;
    file.write_all(id.as_bytes())?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&tmp, path)?;
    // Another server started at the same moment may have renamed after us.
    Ok(read_id(path)?.unwrap_or(id))
}

fn machine_name() -> Option<String> {
    let name = sysinfo::System::host_name()?;
    let name = name.trim().trim_end_matches(".local");
    (!name.is_empty()).then(|| name.to_string())
}

/// `cloud`, `server`, `laptop`, `desktop`, or `computer` when the OS gives no
/// cheap answer (only Linux exposes this without elevated rights or a subprocess).
fn machine_kind() -> &'static str {
    if !cfg!(target_os = "linux") {
        return "computer";
    }
    let dmi = |name: &str| std::fs::read_to_string(format!("/sys/class/dmi/id/{name}")).unwrap_or_default();
    kind_from_dmi(&dmi("chassis_type"), &dmi("sys_vendor"), &dmi("product_name"))
}

fn kind_from_dmi(chassis: &str, vendor: &str, product: &str) -> &'static str {
    const VIRTUAL: &[&str] = &[
        "qemu", "kvm", "vmware", "virtualbox", "xen", "amazon ec2", "google compute", "digitalocean",
        "hetzner", "openstack", "virtual machine", "droplet", "vultr", "linode", "akamai",
    ];
    let maker = format!("{vendor} {product}").to_lowercase();
    if VIRTUAL.iter().any(|marker| maker.contains(marker)) {
        return "cloud";
    }
    // SMBIOS chassis types.
    match chassis.trim().parse::<u32>().unwrap_or(0) {
        8 | 9 | 10 | 14 | 30 | 31 | 32 => "laptop",
        3..=7 | 13 | 15 | 16 | 24 | 35 | 36 => "desktop",
        17 | 23 | 25 | 28 | 29 => "server",
        _ => "computer",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_id_is_kept_and_replaced_only_when_unreadable_as_an_id() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("nested/machine-id");
        let first = machine_id(&path).unwrap();
        assert_eq!(machine_id(&path).unwrap(), first);
        std::fs::write(&path, format!("{first}\n")).unwrap();
        assert_eq!(machine_id(&path).unwrap(), first);
        std::fs::write(&path, "garbage").unwrap();
        let second = machine_id(&path).unwrap();
        assert_ne!(second, first);
        assert_eq!(machine_id(&path).unwrap(), second);
    }

    #[test]
    fn machine_kinds() {
        assert_eq!(kind_from_dmi("1\n", "QEMU\n", "Standard PC"), "cloud");
        assert_eq!(kind_from_dmi("10\n", "LENOVO\n", "ThinkPad"), "laptop");
        assert_eq!(kind_from_dmi("3", "Dell Inc.", "OptiPlex"), "desktop");
        assert_eq!(kind_from_dmi("23", "Dell Inc.", "PowerEdge"), "server");
        assert_eq!(kind_from_dmi("", "", ""), "computer");
    }
}
