//! Commands an agent left running after its reply.
//!
//! The chat protocol (ACP) says when such a command starts but, for some agents,
//! never when it ends. Each keeps the answer elsewhere on this machine:
//! Antigravity and Copilot in their own session log, Cursor at the top of each
//! command's output file, OpenCode only in whether the process is still alive. This reads those places and changes nothing.

use super::agent_history::{env_dir, home, session_homes};
use percent_encoding::percent_decode_str;
use serde::Serialize;
use serde_json::Value;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use sysinfo::{Pid, ProcessesToUpdate, System};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundCommand {
    pub id: String,
    pub command: String,
    /// What the agent called it, when it gave a name.
    pub title: Option<String>,
    pub output_file: Option<String>,
    /// ISO time, as the agent wrote it.
    pub started_at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FinishedShell {
    pub shell_id: String,
    pub at: String,
}

#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundReport {
    /// Antigravity: every command its log shows as started and not ended.
    /// Cursor: every command still running, from any of its chats.
    pub running: Vec<BackgroundCommand>,
    /// Copilot: every background shell its log shows as ended.
    pub finished_shells: Vec<FinishedShell>,
    /// Hermes, Kimi and OpenCode: which of the asked processes no longer exist.
    pub ended_pids: Vec<u32>,
}

fn native_id_is_safe(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn agent_homes(agent: &str) -> Vec<PathBuf> {
    let (variable, folder) = match agent {
        "antigravity" => ("GEMINI_HOME", ".gemini"),
        "copilot" => ("COPILOT_HOME", ".copilot"),
        "grok" => ("GROK_HOME", ".grok"),
        "cursor" => ("CURSOR_DATA_DIR", ".cursor"),
        _ => return Vec::new(),
    };
    let mut homes: Vec<PathBuf> = session_homes(agent, home().map(|h| h.join(folder))).into_iter().map(|(_, path)| path).collect();
    homes.extend(env_dir(variable));
    homes
}

/// A chat continued under another account exists in both folders; the one being
/// written to is the live one.
fn newest(files: impl Iterator<Item = PathBuf>) -> Option<PathBuf> {
    files.filter_map(|path| Some((path.metadata().ok()?.modified().ok()?, path))).max().map(|(_, path)| path)
}

/// The log lines holding any of `needles`, parsed. A line still being written is skipped.
fn matching_lines(path: &Path, needles: &[&str]) -> Vec<Value> {
    let Ok(file) = std::fs::File::open(path) else { return Vec::new() };
    let mut reader = BufReader::new(file);
    let mut line = Vec::new();
    let mut found = Vec::new();
    while matches!(reader.read_until(b'\n', &mut line), Ok(n) if n > 0) {
        let text = String::from_utf8_lossy(&line);
        if needles.iter().any(|needle| text.contains(needle)) {
            found.extend(serde_json::from_str(&text).ok());
        }
        drop(text);
        line.clear();
    }
    found
}

const AGY_START: &str = "Tool is running as a background task with task id: ";
const AGY_STOPPED_ALL: &str = "background tasks have been stopped";

fn file_url_path(url: &str) -> Option<String> {
    let path = percent_decode_str(url.trim().strip_prefix("file://")?).decode_utf8().ok()?.into_owned();
    // `/C:/Users/…` on Windows.
    let drive = path.as_bytes().get(2) == Some(&b':') && path.starts_with('/');
    Some(if drive { path[1..].to_string() } else { path })
}

fn antigravity_running(transcript: &Path, native_id: &str) -> Vec<BackgroundCommand> {
    let own = format!("{native_id}/task-");
    let mut running: Vec<BackgroundCommand> = Vec::new();
    for row in matching_lines(transcript, &[AGY_START, "Task id ", AGY_STOPPED_ALL]) {
        let Some(content) = row["content"].as_str() else { continue };
        // Only the agent's system speaks for a task's end: a command's own output may quote these words.
        if row["source"] == "SYSTEM" {
            if content.contains(AGY_STOPPED_ALL) {
                running.clear();
            }
            for part in content.split("Task id \"").skip(1) {
                let Some((id, rest)) = part.split_once('"') else { continue };
                if rest.starts_with(" finished") || rest.starts_with(" was canceled") {
                    running.retain(|task| task.id != id);
                }
            }
            continue;
        }
        let Some(at) = content.find(AGY_START) else { continue };
        // It opens the result, after a "Created At" line at most.
        if content[..at].lines().count() > 2 {
            continue;
        }
        let rest = &content[at + AGY_START.len()..];
        let id = rest.lines().next().unwrap_or_default().trim();
        if !id.starts_with(&own) || running.iter().any(|task| task.id == id) {
            continue;
        }
        let (head, logs) = rest.split_once("\nTask logs are available at: ").unwrap_or((rest, ""));
        let command = head.split_once("Task Description: ").map(|(_, text)| text.trim()).unwrap_or_default();
        // The agent's own reminders are listed the same way, but run nothing and often log no end.
        if command.starts_with("Timer: ") {
            continue;
        }
        running.push(BackgroundCommand {
            id: id.to_string(),
            command: command.to_string(),
            title: None,
            output_file: logs.lines().next().and_then(file_url_path),
            started_at: row["created_at"].as_str().unwrap_or_default().to_string(),
        });
    }
    running
}

/// Cursor opens each output file with a `---` block it keeps up to date.
fn cursor_header(text: &str) -> Option<(&str, &str)> {
    text.strip_prefix("---\n")?.split_once("\n---\n")
}

fn cursor_command(path: &Path) -> Option<(u32, BackgroundCommand)> {
    let mut head = Vec::new();
    std::fs::File::open(path).ok()?.take(64 * 1024).read_to_end(&mut head).ok()?;
    let text = String::from_utf8_lossy(&head);
    let (header, _) = cursor_header(&text)?;
    let field = |name: &str| header.lines().find_map(|line| line.strip_prefix(name)?.strip_prefix(": ")).map(str::trim);
    let quoted = |name: &str| field(name).and_then(|value| serde_json::from_str::<String>(value).ok());
    if field("status") != Some("running") {
        return None;
    }
    Some((field("pid")?.parse().ok()?, BackgroundCommand {
        id: format!("cursor-{}", path.file_stem()?.to_str()?),
        command: quoted("command")?,
        title: quoted("title"),
        output_file: Some(path.to_string_lossy().into_owned()),
        started_at: field("started_at")?.to_string(),
    }))
}

fn cursor_running(home: &Path) -> Vec<BackgroundCommand> {
    let entries = |dir: PathBuf| std::fs::read_dir(dir).into_iter().flatten().flatten().map(|entry| entry.path());
    let commands: Vec<_> = entries(home.join("projects"))
        .flat_map(|project| entries(project.join("terminals")))
        .filter(|path| path.extension().is_some_and(|e| e == "txt"))
        .filter_map(|path| cursor_command(&path))
        .collect();
    // A Cursor that was killed leaves "running" behind.
    let gone = ended(commands.iter().map(|(pid, _)| *pid).collect());
    commands.into_iter().filter(|(pid, _)| !gone.contains(pid)).map(|(_, command)| command).collect()
}

fn copilot_finished(events: &Path) -> Vec<FinishedShell> {
    matching_lines(events, &["\"shell_completed\""])
        .into_iter()
        .filter(|row| row["type"] == "system.notification" && row["data"]["kind"]["type"] == "shell_completed")
        .filter_map(|row| {
            Some(FinishedShell {
                shell_id: row["data"]["kind"]["shellId"].as_str()?.to_string(),
                at: row["timestamp"].as_str()?.to_string(),
            })
        })
        .collect()
}

fn ended(pids: Vec<u32>) -> Vec<u32> {
    let wanted: Vec<Pid> = pids.iter().copied().map(Pid::from_u32).collect();
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::Some(&wanted), true);
    pids.into_iter().filter(|pid| system.process(Pid::from_u32(*pid)).is_none()).collect()
}

/// What `agent` has recorded about the background commands of one chat.
#[spacron_rpc_macro::spacron_command(async)]
pub fn agent_background_status(agent: String, native_id: String, pids: Vec<u32>) -> Result<BackgroundReport, String> {
    if !native_id_is_safe(&native_id) {
        return Err("Invalid session id".to_string());
    }
    let mut report = BackgroundReport::default();
    match agent.as_str() {
        "antigravity" => {
            let logs = agent_homes(&agent).into_iter()
                .map(|home| home.join("antigravity-cli/brain").join(&native_id).join(".system_generated/logs/transcript.jsonl"));
            if let Some(path) = newest(logs) {
                report.running = antigravity_running(&path, &native_id);
            }
        }
        "copilot" => {
            let logs = agent_homes(&agent).into_iter().map(|home| home.join("session-state").join(&native_id).join("events.jsonl"));
            if let Some(path) = newest(logs) {
                report.finished_shells = copilot_finished(&path);
            }
        }
        "cursor" => report.running = agent_homes(&agent).iter().flat_map(|home| cursor_running(home)).collect(),
        "hermes" | "kimi" | "opencode" => report.ended_pids = ended(pids.into_iter().take(64).collect()),
        _ => return Err("This agent keeps no record of background commands".to_string()),
    }
    Ok(report)
}

/// Whether `path` (canonical) is a file one of these agents writes a background
/// command's output to. Nothing else in their folders may be read this way.
pub fn is_agent_task_output(path: &Path) -> bool {
    let data = env_dir("XDG_DATA_HOME").or_else(|| home().map(|h| h.join(".local").join("share")));
    agent_homes("antigravity").iter().any(|home| antigravity_output(home, path))
        || is_cursor_output(path)
        || agent_homes("grok").iter().any(|home| grok_output(home, path))
        || data.is_some_and(|data| opencode_output(&data, path))
}

fn is_cursor_output(path: &Path) -> bool {
    agent_homes("cursor").iter().any(|home| cursor_output(home, path))
}

/// `text`, read from the start of `path`, without Cursor's own block at the top.
pub fn without_header(path: &Path, text: String) -> String {
    match cursor_header(&text) {
        Some((_, output)) if is_cursor_output(path) => output.to_string(),
        _ => text,
    }
}

/// The folder and file names of `path` below `base`, when it is below it.
fn below(base: &Path, path: &Path) -> Option<Vec<String>> {
    let base = std::fs::canonicalize(base).ok()?;
    path.strip_prefix(base).ok()?.iter().map(|part| part.to_str().map(str::to_string)).collect()
}

fn named(name: &str, start: &str, end: &str) -> bool {
    name.len() > start.len() + end.len() && name.starts_with(start) && name.ends_with(end)
}

fn antigravity_output(home: &Path, path: &Path) -> bool {
    below(&home.join("antigravity-cli/brain"), path).is_some_and(|parts| {
        matches!(parts.as_slice(), [_, system, tasks, file] if system == ".system_generated" && tasks == "tasks" && named(file, "task-", ".log"))
    })
}

fn cursor_output(home: &Path, path: &Path) -> bool {
    below(&home.join("projects"), path).is_some_and(|parts| {
        matches!(parts.as_slice(), [_, terminals, file] if terminals == "terminals"
            && file.strip_suffix(".txt").is_some_and(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_digit())))
    })
}

fn grok_output(home: &Path, path: &Path) -> bool {
    below(&home.join("sessions"), path)
        .is_some_and(|parts| matches!(parts.as_slice(), [_, _, terminal, file] if terminal == "terminal" && named(file, "", ".log")))
}

fn opencode_output(data: &Path, path: &Path) -> bool {
    below(&data.join("opencode/shell"), path).is_some_and(|parts| matches!(parts.as_slice(), [_, file] if named(file, "sh_", ".out")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn log(rows: &[Value]) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("log.jsonl");
        std::fs::write(&path, rows.iter().map(|row| format!("{row}\n")).collect::<String>()).unwrap();
        (dir, path)
    }

    fn started(n: u32) -> Value {
        json!({"source": "MODEL", "type": "GENERIC", "status": "RUNNING", "created_at": "2026-12-26T13:13:44Z", "content": format!(
            "Created At: 2026-12-26T14:13:44+01:00\nTool is running as a background task with task id: abc/task-{n}\nTask Description: npm test\nTask logs are available at: file:///C:/Users/A%20B/task-{n}.log\nMore text")})
    }

    fn system(content: &str) -> Value {
        json!({"source": "SYSTEM", "type": "SYSTEM_MESSAGE", "created_at": "2026-12-26T13:14:44Z", "content": content})
    }

    fn ids(rows: &[Value]) -> Vec<String> {
        let (_dir, path) = log(rows);
        antigravity_running(&path, "abc").into_iter().map(|task| task.id).collect()
    }

    #[test]
    fn antigravity_start_is_read_in_full() {
        let (_dir, path) = log(&[started(1)]);
        assert_eq!(antigravity_running(&path, "abc"), vec![BackgroundCommand {
            id: "abc/task-1".into(),
            command: "npm test".into(),
            title: None,
            output_file: Some("C:/Users/A B/task-1.log".into()),
            started_at: "2026-12-26T13:13:44Z".into(),
        }]);
        assert_eq!(file_url_path("file:///home/a%20b/t.log").as_deref(), Some("/home/a b/t.log"));
    }

    #[test]
    fn antigravity_ends_only_on_the_system_message() {
        let quoted = json!({"source": "MODEL", "content": "Task id \"abc/task-1\" finished with result:"});
        assert_eq!(ids(&[started(1), started(2), quoted]), ["abc/task-1", "abc/task-2"]);
        assert_eq!(ids(&[started(1), started(2), system("Task id \"abc/task-1\" finished with result:\nok")]), ["abc/task-2"]);
        assert_eq!(ids(&[started(1), system("Task id \"abc/task-1\" was canceled with result:")]), Vec::<String>::new());
        assert_eq!(ids(&[started(1), started(2), system("All your subagents and background tasks have been stopped due to user force cancellation")]), Vec::<String>::new());
    }

    #[test]
    fn antigravity_ignores_quoted_starts() {
        let quoted = json!({"source": "MODEL", "content": format!("a\nb\nc\nd\n{}", started(1)["content"].as_str().unwrap())});
        let mut other = started(1);
        other["content"] = json!(other["content"].as_str().unwrap().replace("abc/", "other/"));
        assert_eq!(ids(&[quoted, other]), Vec::<String>::new());
    }

    #[test]
    fn antigravity_reminders_are_not_commands() {
        let mut timer = started(1);
        timer["content"] = json!(timer["content"].as_str().unwrap().replace("npm test", "Timer: 30s, Prompt: check the build"));
        assert_eq!(ids(&[timer]), Vec::<String>::new());
    }

    #[test]
    fn cursor_lists_only_live_running_commands() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("projects").join("C-a").join("terminals");
        std::fs::create_dir_all(&folder).unwrap();
        // Padded as Cursor pads them, so it can rewrite them in place.
        let write = |id: u32, pid: u32, status: &str| std::fs::write(folder.join(format!("{id}.txt")), format!(
            "---\npid: {pid}\ncwd: \"C:\\\\a b\"\ncommand: \"echo \\\"hi\\\"\\nnpm test\"\ntitle: \"Run tests\"\nstatus: {status:<9}\nstarted_at: 2026-12-26T13:00:00.123Z\nrunning_for_ms: 5000     \n---\nstatus: succeeded\n")).unwrap();
        write(1, std::process::id(), "running");
        write(2, std::process::id(), "succeeded");
        write(3, u32::MAX - 7, "running");
        assert_eq!(cursor_running(dir.path()), vec![BackgroundCommand {
            id: "cursor-1".into(),
            command: "echo \"hi\"\nnpm test".into(),
            title: Some("Run tests".into()),
            output_file: Some(folder.join("1.txt").to_string_lossy().into_owned()),
            started_at: "2026-12-26T13:00:00.123Z".into(),
        }]);
        assert_eq!(cursor_header("---\npid: 1\n---\nout\n---\n").unwrap().1, "out\n---\n");
    }

    #[test]
    fn copilot_finishes_come_from_its_notification() {
        let (_dir, path) = log(&[
            json!({"type": "hook.start", "data": {"input": {"notificationType": "shell_completed"}}, "timestamp": "x"}),
            json!({"type": "system.notification", "data": {"kind": {"type": "shell_completed", "shellId": "21", "exitCode": 0}}, "timestamp": "2026-12-09T17:33:46.285Z"}),
        ]);
        assert_eq!(copilot_finished(&path), vec![FinishedShell { shell_id: "21".into(), at: "2026-12-09T17:33:46.285Z".into() }]);
    }

    #[test]
    fn a_live_process_is_not_reported_as_ended() {
        assert_eq!(ended(vec![std::process::id(), u32::MAX - 7]), vec![u32::MAX - 7]);
    }

    #[test]
    fn session_ids_cannot_leave_the_folder() {
        for id in ["", "..", "a/b", "a\\b", "C:"] {
            assert!(!native_id_is_safe(id), "{id}");
        }
        assert!(native_id_is_safe("ses_d7293e0c2ffe-1"));
    }

    #[test]
    fn only_output_files_are_readable() {
        let dir = tempfile::tempdir().unwrap();
        let file = |relative: &str| {
            let path = dir.path().join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "x").unwrap();
            std::fs::canonicalize(path).unwrap()
        };
        assert!(antigravity_output(dir.path(), &file("antigravity-cli/brain/abc/.system_generated/tasks/task-1.log")));
        assert!(!antigravity_output(dir.path(), &file("antigravity-cli/brain/abc/.system_generated/logs/task-1.log")));
        assert!(!antigravity_output(dir.path(), &file("antigravity-cli/antigravity-oauth-token")));
        assert!(grok_output(dir.path(), &file("sessions/C%3A/s1/terminal/call-1.log")));
        assert!(!grok_output(dir.path(), &file("sessions/C%3A/s1/updates.jsonl")));
        assert!(!grok_output(dir.path(), &file("auth.json")));
        assert!(cursor_output(dir.path(), &file("projects/C-a/terminals/123.txt")));
        assert!(!cursor_output(dir.path(), &file("projects/C-a/terminals/notes.txt")));
        assert!(!cursor_output(dir.path(), &file("projects/C-a/mcp-auth.json")));
        assert!(opencode_output(dir.path(), &file("opencode/shell/abc/sh_1.out")));
        assert!(!opencode_output(dir.path(), &file("opencode/auth.json")));
        assert!(!opencode_output(dir.path(), &file("opencode/shell/abc/other.txt")));
    }
}
