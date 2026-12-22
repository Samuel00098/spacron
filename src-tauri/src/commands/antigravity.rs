//! Google now ships the ACP runtime in the agy CLI. Prefer the installed CLI.
//! A standalone installation uses the same release manifest and checksum as
//! Google's CLI installer. Leave older versions intact for running sessions.
use sha2::{Digest, Sha512};
use std::path::PathBuf;

const BASE: &str = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app";
static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn platform() -> Option<String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "windows",
        "linux" => "linux",
        _ => return None,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        _ => return None,
    };
    Some(format!("{os}_{arch}"))
}

fn version(value: &str) -> Option<[u64; 3]> {
    let mut parts = value.split('.');
    let core = [
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    ];
    (parts.next().is_none() && value.bytes().all(|c| c.is_ascii_digit() || c == b'.'))
        .then_some(core)
}

#[derive(serde::Deserialize)]
pub(super) struct Release {
    pub version: String,
    url: String,
    sha512: String,
}

impl Release {
    fn valid(&self) -> bool {
        version(&self.version).is_some()
            && self
                .url
                .starts_with("https://storage.googleapis.com/antigravity-public/antigravity-cli/")
            && self.sha512.len() == 128
            && self.sha512.bytes().all(|c| c.is_ascii_hexdigit())
    }
}

pub(super) async fn release(client: &reqwest::Client) -> Result<Release, String> {
    let key = platform().ok_or("Unsupported Antigravity platform")?;
    let release = client
        .get(format!("{BASE}/manifests/{key}.json"))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?
        .json::<Release>()
        .await
        .map_err(|e| e.to_string())?;
    if !release.valid() {
        return Err("Invalid Antigravity release manifest".into());
    }
    Ok(release)
}

fn root() -> PathBuf {
    crate::mcp::config_dir().join("antigravity")
}

fn binary() -> &'static str {
    if cfg!(windows) {
        "agy.exe"
    } else {
        "antigravity"
    }
}

#[derive(serde::Serialize)]
pub struct AntigravityRuntimeStatus {
    pub installed: bool,
    pub managed: bool,
    pub version: String,
    pub path: Option<String>,
    supported: bool,
    pub legacy: bool,
}

pub(super) fn managed_status() -> AntigravityRuntimeStatus {
    let newest = std::fs::read_dir(root())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let key = version(&name)?;
            let path = entry.path();
            let legacy = !path.join(binary()).is_file();
            let file = if legacy {
                path.join(if cfg!(windows) {
                    "agy_acp_server.exe"
                } else {
                    "agy_acp_server.par"
                })
            } else {
                path.join(binary())
            };
            (entry.file_type().ok()?.is_dir() && file.is_file())
                .then_some((key, name, file, legacy))
        })
        .max_by_key(|item| item.0);
    let installed = newest.is_some();
    let (_, version, file, legacy) = newest.unwrap_or_default();
    AntigravityRuntimeStatus {
        installed,
        managed: installed,
        version,
        legacy,
        path: installed.then(|| file.to_string_lossy().into_owned()),
        supported: platform().is_some(),
    }
}

#[spacron_rpc_macro::spacron_command]
pub async fn antigravity_runtime_status() -> AntigravityRuntimeStatus {
    if let Some(exe) = super::agent_probe::which("agy") {
        if let Some(version) = super::agent_updates::cli_version(&exe).await {
            return AntigravityRuntimeStatus {
                installed: true,
                managed: false,
                version,
                legacy: false,
                path: Some(exe.to_string_lossy().into_owned()),
                supported: platform().is_some(),
            };
        }
    }
    managed_status()
}

#[spacron_rpc_macro::spacron_command]
pub async fn antigravity_runtime_install() -> Result<AntigravityRuntimeStatus, String> {
    let _lock = INSTALL.lock().await;
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(600))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let target = release(&client).await?;
    let current = managed_status();
    if current.installed && version(&current.version) >= version(&target.version) {
        return Ok(current);
    }
    let mut response = client
        .get(&target.url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > 512 * 1024 * 1024 {
            return Err("Antigravity download exceeds size limit".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if !format!("{:x}", Sha512::digest(&bytes)).eq_ignore_ascii_case(&target.sha512) {
        return Err("Antigravity checksum mismatch. Nothing was installed.".into());
    }
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        std::fs::create_dir_all(root()).map_err(|e| e.to_string())?;
        let tmp = tempfile::tempdir_in(root()).map_err(|e| e.to_string())?;
        let file = tmp.path().join(binary());
        #[cfg(windows)]
        std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
        #[cfg(not(windows))]
        {
            use std::os::unix::fs::PermissionsExt;
            let archive = tmp.path().join("cli.tar.gz");
            std::fs::write(&archive, bytes).map_err(|e| e.to_string())?;
            let result = std::process::Command::new("tar")
                .current_dir(tmp.path())
                .args(["-xzf", "cli.tar.gz", "antigravity"])
                .output()
                .map_err(|e| e.to_string())?;
            if !result.status.success() || !file.symlink_metadata().is_ok_and(|m| m.is_file()) {
                return Err("Could not extract the Antigravity CLI".into());
            }
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755))
                .map_err(|e| e.to_string())?;
            std::fs::remove_file(archive).map_err(|e| e.to_string())?;
        }
        std::fs::rename(tmp.path(), root().join(target.version)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(managed_status())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn runtime_versions_are_numeric_and_safe_directory_names() {
        assert!(version("1.10.0") > version("1.9.9"));
        for bad in ["../1.2.3", "1.2.3/other", "1.2", "1.2.3.4"] {
            assert_eq!(version(bad), None);
        }
    }
    #[test]
    fn rejects_untrusted_runtime_downloads() {
        let mut r = Release {
            version: "1.6.2".into(),
            url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/cli.exe".into(),
            sha512: "a".repeat(128),
        };
        assert!(r.valid());
        r.url = "https://example.org/cli.exe".into();
        assert!(!r.valid());
    }
}
