//! Free memory and disk space on this computer, for the low-resource warnings.

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
pub struct MachineHealth {
    pub memory_total: u64,
    pub memory_available: u64,
    /// `None` when the disk could not be read.
    pub disk: Option<DiskHealth>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskHealth {
    pub name: String,
    pub total: u64,
    pub available: u64,
}

/// The disk holding `path`: the one with the longest matching mount point.
fn holding<'a>(path: &Path, mounts: impl Iterator<Item = &'a Path>) -> Option<&'a Path> {
    let key = |p: &Path| {
        let text = p.to_string_lossy().replace('\\', "/");
        if cfg!(windows) { text.to_lowercase() } else { text }
    };
    let target = PathBuf::from(key(path));
    mounts
        .filter(|mount| target.starts_with(key(mount)))
        .max_by_key(|mount| mount.as_os_str().len())
}

/// Memory for the machine, and the disk holding `path` (the home folder's disk
/// when there is no path or it matches none).
#[spacron_rpc_macro::spacron_command(async)]
pub fn machine_health(path: Option<String>) -> Result<MachineHealth, String> {
    let mut system = sysinfo::System::new();
    system.refresh_memory();
    let disks = sysinfo::Disks::new_with_refreshed_list();
    let mounts = || disks.iter().map(|disk| disk.mount_point());
    let mount = path
        .and_then(|path| holding(Path::new(&path), mounts()))
        .or_else(|| dirs::home_dir().and_then(|home| holding(&home, mounts())));
    let disk = disks
        .iter()
        .find(|disk| Some(disk.mount_point()) == mount)
        .filter(|disk| disk.total_space() > 0)
        .map(|disk| DiskHealth {
            name: disk.mount_point().to_string_lossy().to_string(),
            total: disk.total_space(),
            available: disk.available_space(),
        });
    Ok(MachineHealth {
        memory_total: system.total_memory(),
        memory_available: system.available_memory(),
        disk,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_closest_mount() {
        let mounts = [Path::new("/"), Path::new("/data"), Path::new("/data/work")];
        let pick = |p: &str| holding(Path::new(p), mounts.iter().copied());
        assert_eq!(pick("/data/work/app"), Some(mounts[2]));
        assert_eq!(pick("/database"), Some(mounts[0]));
    }

    #[test]
    fn reads_this_machine() {
        let health = machine_health(None).unwrap();
        assert!(health.memory_total > 0);
        assert!(health.memory_available <= health.memory_total);
        assert!(health.disk.is_some());
    }
}
