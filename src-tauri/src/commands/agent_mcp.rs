//! Settings > MCP: list and switch the servers an agent CLI manages itself,
//! with that CLI's own `mcp` subcommands. The caller picks from a fixed set of
//! agents and actions and contributes only a checked server name.

use std::io::Read;
use std::process::Stdio;
use std::time::{Duration, Instant};

const TIMEOUT: Duration = Duration::from_secs(60);

fn arguments(agent: &str, action: &str, name: Option<&str>) -> Result<Vec<String>, String> {
    let json = match agent {
        "agy" | "cursor-agent" => false,
        "copilot" | "grok" => true,
        other => return Err(format!("No MCP commands are known for '{other}'")),
    };
    let mut args = vec!["mcp".to_string(), action.to_string()];
    match (action, name) {
        ("list", None) => {
            if json {
                args.push("--json".into());
            }
        }
        // A leading '-' would be read as an option; the rest keeps shell
        // metacharacters away from the `.cmd` shims these CLIs install as.
        ("enable" | "disable", Some(name))
            if !name.starts_with('-')
                && !name.is_empty()
                && name.len() <= 128
                && name.chars().all(|c| c.is_ascii_alphanumeric() || " _.:@/-".contains(c)) =>
        {
            args.push(name.to_string());
        }
        _ => return Err("Unsupported MCP command".into()),
    }
    Ok(args)
}

fn run(agent: &str, args: &[String], cwd: Option<String>) -> Result<String, String> {
    let program = super::agent_probe::which(agent).ok_or_else(|| format!("`{agent}` is not installed"))?;
    let directory = cwd
        .filter(|path| !path.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(dirs::home_dir)
        .ok_or("No folder to run in")?;
    let mut command = super::agent_probe::quiet_command(&program.to_string_lossy());
    if let Some(path) = super::agent_probe::search_path() {
        command.env("PATH", path);
    }
    let mut child = command
        .args(args)
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run `{agent}`: {e}"))?;
    fn drain(pipe: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<String> {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(pipe) = pipe {
                let _ = pipe.take(1024 * 1024).read_to_end(&mut bytes);
            }
            String::from_utf8_lossy(&bytes).into_owned()
        })
    }
    let out = drain(child.stdout.take());
    let err = drain(child.stderr.take());
    let deadline = Instant::now() + TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(40)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("`{agent}` did not answer in time"));
            }
        }
    };
    let (out, err) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    if status.success() {
        Ok(out)
    } else {
        Err(format!("`{agent}` failed: {}", err.trim().chars().take(300).collect::<String>()))
    }
}

#[spacron_rpc_macro::spacron_command]
pub async fn agent_mcp_cli(
    agent: String,
    action: String,
    name: Option<String>,
    cwd: Option<String>,
) -> Result<String, String> {
    let args = arguments(&agent, &action, name.as_deref())?;
    crate::rpc::runtime::spawn_blocking(move || run(&agent, &args, cwd))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::arguments;

    #[test]
    fn only_known_agents_actions_and_plain_names_reach_a_command_line() {
        assert_eq!(arguments("grok", "list", None).unwrap(), ["mcp", "list", "--json"]);
        assert_eq!(arguments("agy", "disable", Some("blender")).unwrap(), ["mcp", "disable", "blender"]);
        for (agent, action, name) in [
            ("sh", "list", None),
            ("agy", "remove", Some("blender")),
            ("agy", "disable", Some("--all")),
            ("agy", "disable", Some("a & calc")),
            ("agy", "enable", None),
        ] {
            assert!(arguments(agent, action, name).is_err(), "{agent} {action} {name:?}");
        }
    }
}
