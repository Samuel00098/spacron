//! Does this CLI read a rules file?
//!
//! When a user adds a custom agent, Spacron has to decide how to deliver the
//! standing brief: write it into `CLAUDE.md`/`AGENTS.md` and let the CLI load it
//! itself, or paste it into the live REPL. Guessing wrong is silent — a CLI that
//! ignores rules files gets no brief at all if we take the file path — so the
//! choice used to be a checkbox the user had to know the answer to.
//!
//! This asks the binary instead, in two passes:
//!
//! 1. **Help text.** `<exe> --help` is the one interface essentially every CLI
//!    exposes. Cheap, but measured against the real CLIs this turned out to
//!    catch only Claude Code — Grok, Cursor, Codex and OpenCode all read
//!    AGENTS.md and none of them mention it in `--help`.
//! 2. **The program's own bytes.** A CLI that opens `AGENTS.md` has to carry
//!    that filename as a literal, so scanning the executable (or, for a small
//!    shim like `cursor-agent.cmd`, its siblings) for `AGENTS.md`/`CLAUDE.md`
//!    finds the ones pass 1 misses. Verified against `grok.exe` and Cursor's
//!    `cursor-agent-svc.js`, which both contain the literal.
//!
//! Both are heuristics, not proofs, so the frontend presents the result as a
//! pre-filled checkbox the user can override rather than a locked decision.
//!
//! SAFETY — this runs a binary as a side effect of typing into a text field, so
//! it is deliberately narrow:
//!
//! * Only the *executable* is taken from the entered command. The user's own
//!   arguments are never passed on, so a half-typed `mytool deploy --prod`
//!   probes `mytool --help` and nothing else.
//! * No shell. The program is exec'd directly, so shell metacharacters in the
//!   field (`;`, `&&`, backticks) are never interpreted.
//! * Resolved on `PATH` only. The executable is looked up with [`which`] and
//!   spawned by absolute path, so the platform's own search order — which on
//!   Windows also takes in the current directory — never gets to pick the
//!   binary for us.
//! * stdin is `/dev/null`, so a CLI that would prompt gets EOF instead of
//!   hanging.
//! * A hard timeout kills the child, and the captured output is capped.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;

/// How long the probe waits before killing the child. `--help` is instant for a
/// well-behaved CLI; anything slower is a binary doing real work, which is
/// exactly what we don't want to sit through.
const PROBE_TIMEOUT: Duration = Duration::from_secs(6);

/// Cap on captured output. Help text is kilobytes; anything beyond this is a CLI
/// streaming something at us.
const MAX_OUTPUT_BYTES: u64 = 256 * 1024;

/// Strings that mean "this CLI loads instructions from a file in the repo".
/// Matched case-insensitively against the help text.
const RULES_MARKERS: &[&str] = &[
    "agents.md",
    "claude.md",
    "gemini.md",
    ".cursorrules",
    ".rules",
    "rules file",
    "rules files",
    "project instructions",
    "instructions file",
    "system prompt file",
    "context file",
    "memory file",
];

/// Rules-file names a CLI would have to carry as a literal in order to open one.
/// Matched case-insensitively against the program's bytes.
const RULES_LITERALS: &[&str] = &["agents.md", "claude.md", "gemini.md", ".cursorrules"];

/// A file at or below this size is treated as a launcher shim (`cursor-agent.cmd`
/// is 363 bytes) whose real payload lives beside it, so the scan looks at its
/// siblings too.
const SHIM_MAX_BYTES: u64 = 64 * 1024;

/// Per-file and total ceilings for the byte scan. `grok.exe` is ~138 MB, so the
/// per-file cap has to clear that comfortably; the total stops a directory full
/// of large binaries from turning one keystroke into a disk crawl.
const MAX_SCAN_FILE_BYTES: u64 = 600 * 1024 * 1024;
const MAX_SCAN_TOTAL_BYTES: u64 = 900 * 1024 * 1024;
/// How many siblings of a shim to consider, largest first.
const MAX_SIBLINGS: usize = 6;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRulesProbe {
    /// The executable actually probed, after stripping env assignments,
    /// launcher prefixes, quotes and any path.
    pub executable: String,
    /// True when the probe ran AND found a marker. False covers both "ran, found
    /// nothing" and "could not run" — `ran` distinguishes them.
    pub reads_rules_file: bool,
    /// Whether the binary was found and produced output at all.
    pub ran: bool,
    /// The marker that matched, for showing the user why.
    pub evidence: Option<String>,
    /// Why the probe could not run, when `ran` is false.
    pub error: Option<String>,
}

impl AgentRulesProbe {
    fn failed(executable: String, error: impl Into<String>) -> Self {
        Self {
            executable,
            reads_rules_file: false,
            ran: false,
            evidence: None,
            error: Some(error.into()),
        }
    }
}

/// Tokens that wrap the real command and should be skipped when locating the
/// executable. Mirrors `COMMAND_LAUNCHER_PREFIXES` in `stores/terminal.ts`.
const LAUNCHER_PREFIXES: &[&str] = &["npx", "bunx", "pnpx", "sudo", "command", "exec", "time", "nice"];

/// Pull the executable out of a launch command: skips a leading PowerShell call
/// operator, `FOO=bar` assignments and launcher prefixes, then strips quotes,
/// any directory part and a Windows extension.
///
/// Returns `None` for input with no usable program token.
pub fn extract_executable(command: &str) -> Option<String> {
    let trimmed = command.trim().trim_start_matches('&').trim();
    let mut tokens = trimmed.split_whitespace();

    let program = loop {
        let token = tokens.next()?;
        // `FOO=bar cmd` — an env assignment, not the program.
        let is_assignment = token
            .split_once('=')
            .is_some_and(|(name, _)| {
                !name.is_empty()
                    && name.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
                    && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            });
        if is_assignment {
            continue;
        }
        if LAUNCHER_PREFIXES.contains(&token.to_ascii_lowercase().as_str()) {
            continue;
        }
        break token;
    };

    let program = program.trim_matches(|c| c == '"' || c == '\'');
    let basename = program
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(program);
    let stem = basename
        .strip_suffix(".exe")
        .or_else(|| basename.strip_suffix(".cmd"))
        .or_else(|| basename.strip_suffix(".bat"))
        .unwrap_or(basename);

    let stem = stem.trim();
    if stem.is_empty() {
        None
    } else {
        Some(stem.to_string())
    }
}

/// Find the first rules-file marker in `haystack`, case-insensitively.
pub fn find_rules_marker(haystack: &str) -> Option<&'static str> {
    let lower = haystack.to_ascii_lowercase();
    RULES_MARKERS.iter().copied().find(|m| lower.contains(m))
}

/// Build a `Command` that never flashes a console window on Windows.
pub(crate) fn quiet_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Run `<exe> --help` and return its combined output, or an error string.
///
/// Both pipes are drained on their own threads: a child that fills a pipe buffer
/// while we are blocked in `wait()` would deadlock, and help text is easily large
/// enough to do that.
fn capture_help(executable: &str) -> Result<String, String> {
    // Resolve on PATH ourselves and spawn the ABSOLUTE path, rather than handing
    // a bare name to the OS. Two reasons:
    //
    // * Security — the platform's own search for a bare program name is not
    //   PATH-only (on Windows it also considers the current directory), so a
    //   binary sitting next to the app could win over the real one. `which`
    //   reads `PATH` and nothing else, which makes the resolution explicit
    //   instead of something we'd have to reason about per-platform.
    // * Correctness — a bare name only picks up `.exe` on Windows, so npm's
    //   `.cmd` shims (`cursor-agent.cmd`) were never found here and pass 1
    //   silently did nothing for them. `which` honours `PATHEXT`.
    let program = which(executable)
        .ok_or_else(|| format!("`{executable}` was not found on your PATH"))?;

    let mut child = quiet_command(&program.to_string_lossy())
        .arg("--help")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                format!("`{executable}` was not found on your PATH")
            } else {
                format!("Could not run `{executable}`: {e}")
            }
        })?;

    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let drain = |pipe: Option<&mut dyn Read>| -> Vec<u8> {
        let mut buf = Vec::new();
        if let Some(p) = pipe {
            let _ = p.take(MAX_OUTPUT_BYTES).read_to_end(&mut buf);
        }
        buf
    };
    let out_handle = std::thread::spawn({
        let mut pipe = stdout.take();
        move || drain(pipe.as_mut().map(|p| p as &mut dyn Read))
    });
    let err_handle = std::thread::spawn({
        let mut pipe = stderr.take();
        move || drain(pipe.as_mut().map(|p| p as &mut dyn Read))
    });

    let deadline = Instant::now() + PROBE_TIMEOUT;
    let timed_out = loop {
        match child.try_wait() {
            Ok(Some(_)) => break false,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break true;
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(e) => return Err(format!("Could not run `{executable}`: {e}")),
        }
    };

    // The drains end when the child's pipes close, which the kill above forces.
    let out = out_handle.join().unwrap_or_default();
    let err = err_handle.join().unwrap_or_default();

    if timed_out {
        return Err(format!("`{executable} --help` did not finish in time"));
    }

    let mut text = String::from_utf8_lossy(&out).into_owned();
    text.push('\n');
    text.push_str(&String::from_utf8_lossy(&err));
    Ok(text)
}

#[spacron_rpc_macro::spacron_command]
pub async fn agent_probe_local_acp(
    commands: Vec<String>,
) -> Vec<(String, Option<String>, Option<String>, bool, Option<String>)> {
    crate::rpc::runtime::spawn_blocking(move || {
        commands
            .into_iter()
            .filter_map(|command| {
                let executable = extract_executable(&command)?;
                let help = capture_help(&executable).ok()?;
                let acp = acp_help_argument(&help).map(str::to_owned);
                let (full_access, approval_modes) = permission_help_options(&help);
                let remote = remote_control_launch_flag(&help).map(str::to_owned);
                Some((command, acp, full_access.map(str::to_owned), approval_modes, remote))
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

/// The launch option that starts a session with remote control, for a CLI whose
/// `--help` lists one. A name is always attached where the option takes one, so
/// it can never swallow whatever follows it on the command line.
fn remote_control_launch_flag(help: &str) -> Option<&'static str> {
    help.lines().find_map(|line| {
        let mut words = line.split_whitespace();
        (words.next()? == "--remote-control").then(|| {
            if words.next().is_some_and(|next| next.starts_with('[') || next.starts_with('<')) {
                "--remote-control=Spacron"
            } else {
                "--remote-control"
            }
        })
    })
}

fn permission_help_options(help: &str) -> (Option<&'static str>, bool) {
    let mut full_access = None;
    let mut approval_modes = false;
    for line in help.lines() {
        let line = line.trim_start();
        if !line.starts_with('-') {
            continue;
        }
        let options: Vec<_> = line
            .split(|ch: char| ch.is_whitespace() || matches!(ch, ',' | '=' | '[' | ']'))
            .take_while(|part| part.is_empty() || part.starts_with('-'))
            .collect();
        full_access = full_access.or_else(|| {
            [
                "--dangerously-bypass-approvals-and-sandbox",
                "--dangerously-skip-permissions",
                "--dangerously-allow-all",
                "--yolo",
            ]
            .into_iter()
            .find(|flag| options.contains(flag))
        });
        approval_modes |= options.contains(&"--approval-mode")
            || options.contains(&"--permission-mode");
    }
    (full_access, approval_modes)
}

fn acp_help_argument(help: &str) -> Option<&'static str> {
    let mut legacy = false;
    let mut subcommand = false;
    let mut lines = help.lines().peekable();
    while let Some(raw_line) = lines.next() {
        let line = raw_line.trim_start();
        let words: Vec<_> = line
            .split(|ch: char| ch.is_whitespace() || matches!(ch, ',' | '=' | '[' | ']'))
            .filter(|word| !word.is_empty())
            .collect();
        let option = words.first().is_some_and(|word| word.starts_with('-'));
        if option && words.contains(&"--acp") {
            return Some("--acp");
        }
        legacy |= option && words.contains(&"--experimental-acp");
        if words.first() == Some(&"acp") {
            let indent = raw_line.len() - line.len();
            let mut description = line.to_owned();
            while let Some(next) = lines.peek() {
                let continuation = next.trim_start();
                if continuation.is_empty()
                    || next.len() - continuation.len() <= indent
                    || continuation.starts_with('-')
                {
                    break;
                }
                description.push(' ');
                description.push_str(continuation);
                lines.next();
            }
            let description = description.split_whitespace().collect::<Vec<_>>()
                .join(" ").to_ascii_lowercase();
            subcommand |= description.contains("agent client protocol")
                || words.get(1).is_some_and(|word| ["server", "start", "run", "serve"].contains(word));
        }
    }
    if legacy {
        Some("--experimental-acp")
    } else if subcommand {
        Some("acp")
    } else {
        None
    }
}

#[cfg(any(not(windows), test))]
const SHELL_PATH_START: &str = "__SPACRON_PATH_START__";
#[cfg(any(not(windows), test))]
const SHELL_PATH_END: &str = "__SPACRON_PATH_END__";

/// Extract PATH directories emitted between our sentinel markers by a login/interactive shell.
#[cfg(any(not(windows), test))]
fn parse_marked_shell_path(stdout: &str) -> Vec<PathBuf> {
    let Some((_, rest)) = stdout.split_once(SHELL_PATH_START) else {
        return Vec::new();
    };
    let Some((raw, _)) = rest.split_once(SHELL_PATH_END) else {
        return Vec::new();
    };
    raw.trim()
        .split(':')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(PathBuf::from)
        .collect()
}

fn parse_semver_dir_name(name: &str) -> Option<(u64, u64, u64)> {
    let stripped = name.trim().trim_start_matches('v');
    let mut parts = stripped.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().and_then(|p| p.parse::<u64>().ok()).unwrap_or(0);
    let patch = parts
        .next()
        .and_then(|p| p.split('-').next())
        .and_then(|p| p.parse::<u64>().ok())
        .unwrap_or(0);
    Some((major, minor, patch))
}

/// Discover installed nvm Node `bin` directories (preferring `alias/default`, then newest semver).
fn nvm_node_bin_dirs(nvm_dir: &Path) -> Vec<PathBuf> {
    let versions_dir = nvm_dir.join("versions").join("node");
    let Ok(entries) = std::fs::read_dir(&versions_dir) else {
        return Vec::new();
    };
    let default_alias = std::fs::read_to_string(nvm_dir.join("alias").join("default"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut versions: Vec<(String, (u64, u64, u64), PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let bin = entry.path().join("bin");
            if !bin.is_dir() {
                return None;
            }
            let ver = parse_semver_dir_name(&name).unwrap_or((0, 0, 0));
            Some((name, ver, bin))
        })
        .collect();

    versions.sort_by(|a, b| b.1.cmp(&a.1));

    let mut out = Vec::new();
    if let Some(ref alias) = default_alias {
        let normalized = alias.trim_start_matches('v');
        if let Some((_, _, bin)) = versions.iter().find(|(name, _, _)| {
            let n = name.trim_start_matches('v');
            n == normalized || n.starts_with(&format!("{normalized}."))
        }) {
            out.push(bin.clone());
        }
    }
    for (_, _, bin) in versions {
        if !out.contains(&bin) {
            out.push(bin);
        }
    }
    out
}

/// Discover fnm Node `bin` directories under `$HOME`.
#[cfg(any(not(windows), test))]
fn fnm_node_bin_dirs(home: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for direct in [
        home.join(".fnm").join("current").join("bin"),
        home.join(".local").join("share").join("fnm").join("aliases").join("default").join("bin"),
    ] {
        if direct.is_dir() {
            out.push(direct);
        }
    }
    for root in [
        home.join(".local").join("share").join("fnm").join("node-versions"),
        home.join(".fnm").join("node-versions"),
    ] {
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        let mut versions: Vec<((u64, u64, u64), PathBuf)> = entries
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().to_string_lossy().into_owned();
                let bin = entry.path().join("installation").join("bin");
                if !bin.is_dir() {
                    return None;
                }
                Some((parse_semver_dir_name(&name).unwrap_or((0, 0, 0)), bin))
            })
            .collect();
        versions.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, bin) in versions {
            if !out.contains(&bin) {
                out.push(bin);
            }
        }
    }
    out
}

/// Standard user and package-manager bin directories on Linux and macOS that
/// GUI desktop launchers frequently omit from `PATH` (notably `~/.opencode/bin`,
/// `~/.local/bin`, nvm, pnpm, Bun, Volta, mise, Cargo, Go, and Homebrew).
#[cfg(any(not(windows), test))]
fn unix_fallback_dirs_from(home: &Path, is_macos: bool) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    for suffix in [
        ".opencode/bin",
        ".local/bin",
        ".claude/local",
        ".antigravity/bin",
        ".npm-global/bin",
        ".local/share/pnpm",
        ".pnpm-global/bin",
        ".volta/bin",
        ".bun/bin",
        ".local/share/mise/shims",
        ".asdf/shims",
        ".cargo/bin",
        "go/bin",
    ] {
        dirs.push(home.join(suffix));
    }
    dirs.extend(nvm_node_bin_dirs(&home.join(".nvm")));
    dirs.extend(fnm_node_bin_dirs(home));
    if is_macos {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/opt/homebrew/sbin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/usr/local/sbin"));
    } else {
        dirs.push(PathBuf::from("/home/linuxbrew/.linuxbrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/snap/bin"));
    }
    dirs
}

/// Directories pointed to by explicit CLI/toolchain environment variables.
fn env_tool_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    for var in ["OPENCODE_INSTALL_DIR", "PNPM_HOME", "NVM_BIN"] {
        if let Some(val) = std::env::var_os(var).filter(|v| !v.is_empty()) {
            dirs.push(PathBuf::from(val));
        }
    }
    for var in ["BUN_INSTALL", "VOLTA_HOME", "CARGO_HOME", "GOPATH"] {
        if let Some(val) = std::env::var_os(var).filter(|v| !v.is_empty()) {
            dirs.push(PathBuf::from(val).join("bin"));
        }
    }
    if let Some(nvm_dir) = std::env::var_os("NVM_DIR").filter(|v| !v.is_empty()) {
        dirs.extend(nvm_node_bin_dirs(&PathBuf::from(nvm_dir)));
    }
    dirs
}

#[cfg(not(windows))]
static UNIX_SHELL_PATH_CACHE: std::sync::Mutex<Option<(Instant, Vec<PathBuf>)>> =
    std::sync::Mutex::new(None);

#[cfg(not(windows))]
const UNIX_SHELL_PATH_TTL: Duration = Duration::from_secs(30);

#[cfg(not(windows))]
const UNIX_SHELL_PROBE_TIMEOUT: Duration = Duration::from_secs(2);

/// Clear any cached Unix login-shell PATH so a manual rescan immediately sees
/// directories added to `~/.bashrc`, `~/.zshrc`, or `~/.profile` since startup.
pub fn refresh_shell_path_cache() {
    #[cfg(not(windows))]
    if let Ok(mut guard) = UNIX_SHELL_PATH_CACHE.lock() {
        *guard = None;
    }
}

/// Query the user's login/interactive shell for its `PATH` on Linux and macOS.
///
/// Desktop launchers start GUI apps with a bare `/usr/bin:/bin` PATH without
/// evaluating `~/.bashrc` or `~/.zshrc` (where installers like OpenCode, nvm,
/// and Homebrew append their `bin` directories). On Linux (Debian/Ubuntu),
/// `~/.bashrc` returns early for non-interactive shells, so `-lic` is used for
/// bash/zsh with stdin closed (`/dev/null`) and a hard 2-second timeout.
#[cfg(not(windows))]
fn probe_unix_shell_path() -> Vec<PathBuf> {
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "/bin/sh".to_string());
    let shell_name = Path::new(&shell)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("sh");

    let mut cmd = Command::new(&shell);
    if shell_name == "fish" {
        let snippet = format!(
            "printf '{SHELL_PATH_START}%s{SHELL_PATH_END}' (string join : $PATH)"
        );
        cmd.args(["-l", "-c", &snippet]);
    } else if matches!(shell_name, "bash" | "zsh") {
        let snippet = format!(
            "printf '{SHELL_PATH_START}%s{SHELL_PATH_END}' \"$PATH\""
        );
        cmd.args(["-lic", &snippet]);
    } else {
        let snippet = format!(
            "printf '{SHELL_PATH_START}%s{SHELL_PATH_END}' \"$PATH\""
        );
        cmd.args(["-lc", &snippet]);
    }

    let Ok(mut child) = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return Vec::new();
    };

    let stdout = child.stdout.take();
    let out_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(pipe) = stdout {
            let _ = pipe.take(64 * 1024).read_to_end(&mut buf);
        }
        buf
    });

    let deadline = Instant::now() + UNIX_SHELL_PROBE_TIMEOUT;
    let finished = loop {
        match child.try_wait() {
            Ok(Some(_)) => break true,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };

    let bytes = out_handle.join().unwrap_or_default();
    if !finished && bytes.is_empty() {
        return Vec::new();
    }
    parse_marked_shell_path(&String::from_utf8_lossy(&bytes))
}

#[cfg(not(windows))]
fn unix_shell_path_dirs() -> Vec<PathBuf> {
    if let Ok(guard) = UNIX_SHELL_PATH_CACHE.lock() {
        if let Some((at, ref dirs)) = *guard {
            if at.elapsed() < UNIX_SHELL_PATH_TTL {
                return dirs.clone();
            }
        }
    }
    let probed = probe_unix_shell_path();
    if let Ok(mut guard) = UNIX_SHELL_PATH_CACHE.lock() {
        *guard = Some((Instant::now(), probed.clone()));
    }
    probed
}

#[cfg(not(windows))]
fn unix_extra_dirs() -> Vec<PathBuf> {
    let mut dirs = unix_shell_path_dirs();
    dirs.extend(env_tool_dirs());
    if let Some(home) = dirs::home_dir() {
        dirs.extend(unix_fallback_dirs_from(&home, cfg!(target_os = "macos")));
    }
    dirs.retain(|d| d.is_dir());
    dirs
}

#[cfg(windows)]
fn windows_user_fallback_dirs() -> Vec<PathBuf> {
    let mut dirs = env_tool_dirs();
    if let Some(home) = dirs::home_dir() {
        for suffix in [".opencode\\bin", ".local\\bin", ".bun\\bin", ".cargo\\bin"] {
            dirs.push(home.join(suffix));
        }
    }
    dirs.retain(|d| d.is_dir());
    dirs
}

/// The process PATH followed by platform-resolved directories (Windows live
/// registry `Path` + user tool dirs; Linux/macOS login-shell `PATH` + standard
/// user/package-manager bin dirs such as `~/.opencode/bin`, `~/.local/bin`,
/// nvm, pnpm, Bun, Cargo, Go, and Homebrew), each directory once.
fn search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    #[cfg(windows)]
    {
        dirs.extend(registry_path_dirs());
        dirs.extend(windows_user_fallback_dirs());
    }
    #[cfg(not(windows))]
    dirs.extend(unix_extra_dirs());

    // Search each directory once while preserving precedence.
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|dir| seen.insert(dir.clone()));
    dirs
}

/// A `PATH` value for child processes that must resolve the same tools a fresh
/// terminal would (an npm `.cmd` shim looks up `node` on PATH, and a Unix
/// `#!/usr/bin/env node` shim needs the user's nvm/Homebrew/Bun bin dir).
/// On Windows, the registry `Path` comes FIRST and the process PATH only fills
/// what room is left: cmd.exe's command search stops working once PATH passes
/// its 8191-character limit.
pub fn search_path() -> Option<std::ffi::OsString> {
    const CMD_PATH_LIMIT: usize = 8000;
    let mut dirs: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    dirs.extend(registry_path_dirs());
    let registry_count = dirs.len();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    #[cfg(windows)]
    dirs.extend(windows_user_fallback_dirs());
    #[cfg(not(windows))]
    dirs.extend(unix_extra_dirs());
    let mut seen = std::collections::HashSet::new();
    let mut length = 0usize;
    let mut kept = Vec::new();
    for (index, dir) in dirs.into_iter().enumerate() {
        if !seen.insert(dir.clone()) {
            continue;
        }
        #[cfg(windows)]
        {
            let cost = dir.as_os_str().len() + 1;
            if index >= registry_count && length + cost > CMD_PATH_LIMIT {
                continue;
            }
            length += cost;
        }
        #[cfg(not(windows))]
        let _ = (index, registry_count, CMD_PATH_LIMIT, &mut length);
        kept.push(dir);
    }
    std::env::join_paths(kept).ok()
}

/// Locate `program` on PATH, trying `PATHEXT` suffixes on Windows so `grok`
/// finds `grok.exe` and `cursor-agent` finds `cursor-agent.cmd`.
///
/// The search is deliberately broader than the GUI process environment:
/// - On Windows, the live registry `Path` (HKLM then HKCU, `%VAR%` expanded)
///   and standard user bin dirs are merged in.
/// - On macOS and Linux, the user's login/interactive shell `PATH` plus
///   standard user/package-manager bin dirs (`~/.opencode/bin`, `~/.local/bin`,
///   nvm, fnm, pnpm, Bun, Volta, mise, Cargo, Go, Homebrew) are merged in.
pub fn which(program: &str) -> Option<PathBuf> {
    let dirs = search_dirs();

    #[cfg(windows)]
    {
        // If caller already gave an extension, check candidate paths directly
        let p = std::path::Path::new(program);
        if p.extension().is_some() {
            if p.is_file() {
                return Some(p.to_path_buf());
            }
            for dir in &dirs {
                let candidate = dir.join(program);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
            return None;
        }

        let extensions: Vec<String> = std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".EXE;.CMD;.BAT;.COM".to_string())
            .split(';')
            .filter(|e| !e.is_empty())
            .map(|e| e.to_ascii_lowercase())
            .collect();

        // Pass 1: Extension-bearing candidates outrank bare bash scripts
        // across the entire search path (see windows-pathext-shims.md)
        for ext in &extensions {
            for dir in &dirs {
                let candidate = dir.join(format!("{program}{ext}"));
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }

        // Pass 2: Bare name fallback
        for dir in &dirs {
            let direct = dir.join(program);
            if direct.is_file() {
                return Some(direct);
            }
        }
        None
    }

    #[cfg(not(windows))]
    {
        use std::os::unix::fs::PermissionsExt;
        for dir in dirs {
            let direct = dir.join(program);
            if direct.is_file()
                && std::fs::metadata(&direct)
                    .map(|m| m.permissions().mode() & 0o111 != 0)
                    .unwrap_or(false)
            {
                return Some(direct);
            }
        }
        None
    }
}

/// Directories from the current registry `Path` — machine (HKLM) first, then
/// user (HKCU), which is the order Windows merges them into a process
/// environment. `%VAR%` references are expanded the same way a fresh shell
/// would. An empty or missing value contributes nothing.
///
/// The two hives keep `Path` under **different** subkeys, and that asymmetry is
/// the whole reason this function exists rather than one lookup: the user's
/// PATH is `HKCU\Environment`, but the machine's is under Session Manager —
/// `HKLM\Environment` is not a key Windows creates at all. Reading `Environment`
/// under both hives therefore made the HKLM half a silent no-op, and a CLI
/// installed machine-wide (an MSI, `winget` with `--scope machine`) stayed
/// invisible to detection until the app was restarted.
#[cfg(windows)]
fn registry_path_dirs() -> Vec<PathBuf> {
    use std::collections::HashSet;
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    let hives = [
        (
            HKEY_LOCAL_MACHINE,
            PCWSTR(w!(r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment").as_ptr()),
        ),
        (HKEY_CURRENT_USER, PCWSTR(w!("Environment").as_ptr())),
    ];

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for (hkey, subkey) in hives {
        if let Some(value) = registry_path_value(hkey, subkey) {
            for dir in std::env::split_paths(&value) {
                if seen.insert(dir.clone()) {
                    out.push(dir);
                }
            }
        }
    }
    out
}

/// Read the current `Path` value under `hkey\subkey` and expand its `%VAR%`
/// references. Returns `None` when the key or value is missing or empty — which
/// is the ordinary answer for a hive that has no `Path` of its own, not an
/// error worth surfacing.
#[cfg(windows)]
fn registry_path_value(
    hkey: windows::Win32::System::Registry::HKEY,
    subkey: windows::core::PCWSTR,
) -> Option<String> {
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
    use windows::Win32::System::Registry::{
        RegGetValueW, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };

    // 32 KiB matches the maximum size Windows returns for an environment
    // value; anything beyond that is not a PATH anyone can use.
    let mut buffer = [0u16; 32768];
    let mut len = (buffer.len() * 2) as u32;
    let result = unsafe {
        RegGetValueW(
            hkey,
            subkey,
            PCWSTR(w!("Path").as_ptr()),
            RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut len),
        )
    };
    if result.is_err() {
        return None;
    }
    let chars = (len as usize / 2).min(buffer.len());
    let text = String::from_utf16_lossy(&buffer[..chars]);
    let text = text.trim_end_matches('\0');
    if text.is_empty() {
        return None;
    }

    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let mut expanded = vec![0u16; 32768];
    let written = unsafe { ExpandEnvironmentStringsW(PCWSTR(wide.as_ptr()), Some(&mut expanded)) };
    if written == 0 {
        return Some(text.to_string());
    }
    // `written` is chars including the NUL. When the result outgrows the
    // buffer the API returns the *required* size rather than the copied count,
    // so clamp before slicing — a PATH beyond 32 KiB is absurd, but a panic
    // in a GUI app is not the right answer to it either.
    let end = (written as usize - 1).min(expanded.len());
    Some(String::from_utf16_lossy(&expanded[..end]))
}

/// Stream `path` looking for any of `RULES_LITERALS`, case-insensitively.
///
/// Chunked with an overlap of `needle - 1` bytes so a literal straddling a chunk
/// boundary is still found — the whole point of streaming is not holding a
/// 138 MB binary in memory, and a naive chunk loop would silently miss matches.
fn file_contains_literal(path: &Path) -> Option<&'static str> {
    let size = std::fs::metadata(path).ok()?.len();
    if size == 0 || size > MAX_SCAN_FILE_BYTES {
        return None;
    }
    let mut file = std::fs::File::open(path).ok()?;

    const CHUNK: usize = 1024 * 1024;
    let overlap = RULES_LITERALS.iter().map(|l| l.len()).max().unwrap_or(0).saturating_sub(1);
    let finders: Vec<(memchr::memmem::Finder<'_>, &'static str)> = RULES_LITERALS
        .iter()
        .map(|l| (memchr::memmem::Finder::new(l.as_bytes()), *l))
        .collect();
    let mut buf = vec![0u8; CHUNK + overlap];
    let mut carry = 0usize;

    loop {
        let read = match file.read(&mut buf[carry..]) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => break,
        };
        let filled = carry + read;
        buf[..filled].make_ascii_lowercase();
        let window = &buf[..filled];
        for (finder, literal) in &finders {
            if finder.find(window).is_some() {
                return Some(literal);
            }
        }
        // Keep the tail so a literal spanning the boundary still matches.
        carry = overlap.min(filled);
        buf.copy_within(filled - carry..filled, 0);
    }
    None
}

/// Files a launcher shim points at.
///
/// npm installs a CLI as a tiny `.cmd`/`.ps1`/sh trio that just execs the real
/// entry point — `codex.cmd` is nine lines ending in
/// `"%dp0%\node_modules\@openai\codex\bin\codex.js"`. Scanning the shim finds
/// nothing, so the referenced path is what has to be read. Placeholders for the
/// shim's own directory (`%dp0%`, `%~dp0`, `$basedir`) resolve against it.
pub(crate) fn shim_targets(shim: &Path) -> Vec<PathBuf> {
    let Ok(text) = std::fs::read_to_string(shim) else {
        return Vec::new();
    };
    let Some(dir) = shim.parent() else {
        return Vec::new();
    };

    let mut out: Vec<PathBuf> = Vec::new();
    for raw in text.split(['"', '\'', '\n', '\r', ' ', '\t', '(', ')']) {
        let token = raw.trim();
        if token.is_empty() {
            continue;
        }
        let lower = token.to_ascii_lowercase();
        let interesting = lower.contains("node_modules")
            || lower.ends_with(".js")
            || lower.ends_with(".mjs")
            || lower.ends_with(".cjs");
        if !interesting {
            continue;
        }
        let cleaned = token
            .replace("%~dp0", "")
            .replace("%dp0%", "")
            .replace("${basedir}", "")
            .replace("$basedir", "")
            .replace('\\', "/");
        let cleaned = cleaned.trim_start_matches('/');
        if cleaned.is_empty() {
            continue;
        }
        let candidate = dir.join(cleaned);
        if candidate.is_file() && !out.contains(&candidate) {
            out.push(candidate);
        }
    }
    out
}

/// Files in `dir` and its subdirectories, bounded in both count and depth so
/// following a shim into `node_modules` can never turn into a full tree walk.
///
/// The depth has to be generous: npm packages bury the real binary a long way
/// down. Codex's is seven levels below its package root, at
/// `@openai/codex/node_modules/@openai/codex-win32-x64/vendor/<triple>/bin/codex.exe`,
/// and a shallower sweep silently reported "no rules file" for it. The file
/// count cap, not the depth, is what keeps this cheap — and only *reading* files
/// costs real time, which the caller caps separately.
fn nearby_files(dir: &Path, depth: usize, out: &mut Vec<(u64, PathBuf)>) {
    if depth == 0 || out.len() > 200 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_file() {
            if meta.len() <= MAX_SCAN_FILE_BYTES {
                out.push((meta.len(), path));
            }
        } else if meta.is_dir() {
            nearby_files(&path, depth - 1, out);
        }
    }
}

/// Scan the program's own file for a rules-file literal, following a small shim
/// to its siblings. Returns the file that matched and the literal found.
fn scan_program_bytes(executable: &str) -> Option<(String, &'static str)> {
    let path = which(executable)?;
    let name = |p: &Path| p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();

    if let Some(literal) = file_contains_literal(&path) {
        return Some((name(&path), literal));
    }

    // Only a launcher shim sends us looking elsewhere. A real binary that does
    // not name a rules file simply does not read one.
    let is_shim = std::fs::metadata(&path).map(|m| m.len() <= SHIM_MAX_BYTES).unwrap_or(false);
    if !is_shim {
        return None;
    }

    let mut budget = MAX_SCAN_TOTAL_BYTES;
    let scan = |candidate: &Path, budget: &mut u64| -> Option<&'static str> {
        let len = std::fs::metadata(candidate).ok()?.len();
        if len > *budget {
            return None;
        }
        *budget -= len;
        file_contains_literal(candidate)
    };

    // What the shim itself points at — `codex.cmd` → `.../codex/bin/codex.js`.
    let targets = shim_targets(&path);
    for target in &targets {
        if let Some(literal) = scan(target, &mut budget) {
            return Some((name(target), literal));
        }
    }

    // That entry point is often another launcher (`codex.js` spawns a platform
    // binary in a sibling `vendor/` dir), so sweep the package it lives in.
    let mut candidates: Vec<(u64, PathBuf)> = Vec::new();
    for target in &targets {
        if let Some(package_dir) = target.parent().and_then(|d| d.parent()) {
            nearby_files(package_dir, 8, &mut candidates);
        }
    }
    // `cursor-agent.cmd` is a 363-byte launcher whose bundle simply sits beside
    // it, named nowhere in the shim.
    if let Some(dir) = path.parent() {
        nearby_files(dir, 1, &mut candidates);
    }
    candidates.sort_by_key(|c| std::cmp::Reverse(c.0));
    candidates.dedup_by(|a, b| a.1 == b.1);

    for (_, candidate) in candidates.into_iter().take(MAX_SIBLINGS) {
        if candidate == path {
            continue;
        }
        if let Some(literal) = scan(&candidate, &mut budget) {
            return Some((name(&candidate), literal));
        }
    }
    None
}

/// Probe a launch command for rules-file support. Never fails the caller: a
/// binary we cannot find or run comes back as `ran: false`, which the UI reports
/// as "couldn't check" rather than "does not read rules files".
#[spacron_rpc_macro::spacron_command(async)]
pub fn agent_probe_rules_file(command: String) -> AgentRulesProbe {
    let Some(executable) = extract_executable(&command) else {
        return AgentRulesProbe::failed(String::new(), "No launch command to check");
    };

    // Pass 1: help text. Cheap, and when it hits it is the most legible evidence
    // to show the user.
    let help = capture_help(&executable);
    if let Ok(text) = &help {
        if let Some(marker) = find_rules_marker(text) {
            return AgentRulesProbe {
                executable: executable.clone(),
                reads_rules_file: true,
                ran: true,
                evidence: Some(format!("{executable} --help mentions “{marker}”")),
                error: None,
            };
        }
    }

    // Pass 2: the program's own bytes.
    if let Some((file, literal)) = scan_program_bytes(&executable) {
        return AgentRulesProbe {
            executable,
            reads_rules_file: true,
            ran: true,
            evidence: Some(format!("{file} contains the name “{literal}”")),
            error: None,
        };
    }

    match help {
        // Ran the CLI, scanned its bytes, found nothing either way.
        Ok(_) => AgentRulesProbe {
            executable,
            reads_rules_file: false,
            ran: true,
            evidence: None,
            error: None,
        },
        // Could not even run it — say so rather than claiming "no support".
        Err(error) => AgentRulesProbe::failed(executable, error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The machine hive really does yield a PATH.
    ///
    /// This is the regression guard for reading `Path` out of the wrong subkey.
    /// `HKLM\Environment` — the key this used to query — does not exist on
    /// Windows, so the old code took the `None` branch on every machine and
    /// quietly contributed nothing: anything installed machine-wide stayed
    /// undetected. Asserting on the *presence* of a directory list rather than
    /// on any particular entry keeps this true on any Windows box, while still
    /// failing outright if the subkey regresses.
    #[cfg(windows)]
    #[test]
    fn the_machine_hive_contributes_real_directories() {
        use windows::core::{w, PCWSTR};
        use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

        let machine = registry_path_value(
            HKEY_LOCAL_MACHINE,
            PCWSTR(w!(r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment").as_ptr()),
        )
        .expect("machine PATH is readable from the Session Manager subkey");
        assert!(
            std::env::split_paths(&machine).any(|dir| dir.is_dir()),
            "machine PATH held no existing directory: {machine}"
        );

        // The user hive keeps its PATH somewhere else, and both must resolve —
        // reading one subkey for both hives is the bug this pair pins down.
        let user = registry_path_value(HKEY_CURRENT_USER, PCWSTR(w!("Environment").as_ptr()));
        assert!(user.is_some(), "user PATH is readable from HKCU\\Environment");

        // And the merge that `which` searches carries the machine entries.
        assert!(!registry_path_dirs().is_empty());
    }

    #[test]
    fn extracts_a_plain_program() {
        assert_eq!(extract_executable("claude").as_deref(), Some("claude"));
        assert_eq!(extract_executable("  aider  ").as_deref(), Some("aider"));
    }

    #[test]
    fn ignores_the_users_arguments() {
        assert_eq!(
            extract_executable("mytool deploy --prod --force").as_deref(),
            Some("mytool")
        );
    }

    #[test]
    fn skips_env_assignments_and_launchers() {
        assert_eq!(extract_executable("FOO=bar codex").as_deref(), Some("codex"));
        assert_eq!(extract_executable("npx opencode").as_deref(), Some("opencode"));
        assert_eq!(extract_executable("sudo NICE=1 aider").as_deref(), Some("aider"));
    }

    #[test]
    fn strips_paths_quotes_and_windows_extensions() {
        assert_eq!(
            extract_executable(r#""C:\Users\me\.grok\bin\grok.exe" --resume"#).as_deref(),
            Some("grok")
        );
        assert_eq!(
            extract_executable("/usr/local/bin/cursor-agent").as_deref(),
            Some("cursor-agent")
        );
        assert_eq!(extract_executable("agent.cmd").as_deref(), Some("agent"));
    }

    #[test]
    fn rejects_empty_input() {
        assert!(extract_executable("").is_none());
        assert!(extract_executable("   ").is_none());
    }

    #[test]
    fn finds_markers_case_insensitively() {
        assert_eq!(
            find_rules_marker("Reads AGENTS.md from the project root"),
            Some("agents.md")
        );
        assert_eq!(
            find_rules_marker("--rules <RULES>  Extra rules to append"),
            None,
            "a bare --rules flag is not a rules *file*"
        );
        assert_eq!(
            find_rules_marker("Loads project instructions at startup"),
            Some("project instructions")
        );
    }

    fn temp_file(name: &str, contents: &[u8]) -> PathBuf {
        let path = std::env::temp_dir().join(format!("spacron-probe-{name}"));
        std::fs::write(&path, contents).expect("write temp file");
        path
    }

    #[test]
    fn finds_a_literal_in_a_files_bytes() {
        let path = temp_file("hit.bin", b"\x00\x01binary junk AGENTS.md more junk\xff");
        assert_eq!(file_contains_literal(&path), Some("agents.md"));
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn finds_a_literal_split_across_a_chunk_boundary() {
        // 1 MB of filler puts the literal astride the 1 MB read boundary, which
        // a chunk loop without overlap would miss entirely.
        let mut bytes = vec![b'x'; 1024 * 1024 - 4];
        bytes.extend_from_slice(b"CLAUDE.md");
        bytes.extend_from_slice(&[b'y'; 128]);
        let path = temp_file("boundary.bin", &bytes);
        assert_eq!(file_contains_literal(&path), Some("claude.md"));
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn reports_no_literal_for_an_unrelated_file() {
        let path = temp_file("miss.bin", b"just some ordinary program bytes");
        assert_eq!(file_contains_literal(&path), None);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn ignores_an_empty_file() {
        let path = temp_file("empty.bin", b"");
        assert_eq!(file_contains_literal(&path), None);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn reports_a_missing_binary_without_claiming_no_support() {
        let probe = agent_probe_rules_file("spacron-no-such-binary-xyz".to_string());
        assert!(!probe.ran);
        assert!(!probe.reads_rules_file);
        assert!(probe.error.is_some());
    }

    /// Measures the heuristic against whichever agent CLIs are installed here.
    /// Ignored by default — the result depends on the machine, so it is a tool
    /// for re-checking accuracy, not a gate:
    ///
    /// ```text
    /// cargo test --lib agent_probe -- --ignored --nocapture
    /// ```
    #[test]
    #[ignore = "depends on which CLIs are installed on this machine"]
    fn measure_against_installed_clis() {
        // The first group reads AGENTS.md/CLAUDE.md; the second must not be
        // mistaken for an agent CLI. The registry agents added 2026-08 live in
        // the first group so the probe's help-text + byte-scan heuristics can be
        // re-measured against real installs as this machine changes — read the
        // output, don't gate on it (known oddity: `copilot` is a legitimate
        // false negative, its file discovery happens server-side).
        let expected_true = [
            "claude", "codex", "cursor-agent", "grok", "opencode",
            // Wider registry (added 2026-08): droid and devin carry the
            // AGENTS.md literal in their native binaries; kilo / omp /
            // command-code resolve through shims the scan follows.
            "droid", "copilot", "devin", "kilo", "omp", "command-code",
            // codebuff/freebuff added 2026-08-12 (AGENTS.md/CLAUDE.md knowledge
            // files, verified in CodebuffAI/codebuff source). Caveat: the npm
            // shim the probe follows is a launcher with no literals — the
            // authoritative scan is the downloaded binary under
            // `~/.config/manicode/` (freebuff.exe carries both literals), so a
            // probe miss here is a shim limitation, same class as copilot.
            "codebuff", "freebuff",
            // pi/omp added 2026-08-12 (AGENTS.md/CLAUDE.md context files,
            // verified in the installed bundles). Caveat: `omp` resolves through
            // Bun's `omp.bunx` shim, which is UTF-16LE — `shim_targets` only
            // reads UTF-8 text, so the probe reports reads=false for omp even
            // though the real bundle loads AGENTS.md/CLAUDE.md. Same class as
            // copilot/freebuff: the installed bundle is the authority.
            "pi", "omp",
        ];
        let expected_false = ["git", "node"];

        for exe in expected_true.iter().chain(expected_false.iter()) {
            if which(exe).is_none() {
                println!("{exe:>14}  (not installed)");
                continue;
            }
            let probe = agent_probe_rules_file((*exe).to_string());
            println!(
                "{exe:>14}  reads={:<5} ran={:<5} {}",
                probe.reads_rules_file,
                probe.ran,
                probe.evidence.or(probe.error).unwrap_or_default()
            );
        }
    }

    #[test]
    fn finds_a_remote_control_launch_option() {
        let flag = super::remote_control_launch_flag;
        assert_eq!(flag("  --remote-control [name]   Start with Remote Control"), Some("--remote-control=Spacron"));
        assert_eq!(flag("  --remote-control    Create a remote connection"), Some("--remote-control"));
        assert_eq!(flag("  remote-control  Manage the daemon\n  --remote-control-session-name-prefix <p>"), None);
    }

    #[test]
    fn reads_documented_acp_launch_arguments() {
        assert_eq!(super::acp_help_argument("  --acp    launch ACP"), Some("--acp"));
        assert_eq!(super::acp_help_argument("  --experimental-acp    launch ACP"), Some("--experimental-acp"));
        assert_eq!(super::acp_help_argument("  acp    start Agent Client Protocol server"), Some("acp"));
        let minimax = "  acp [options]    Run MiniMax Code as an Agent Client\n                   Protocol server over stdio";
        assert_eq!(super::acp_help_argument(minimax), Some("acp"));
        assert_eq!(super::acp_help_argument("  acp    Run an Agent\n         Client\n         Protocol server"), Some("acp"));
        assert_eq!(super::acp_help_argument("  acp\n         Run the Agent  Client Protocol server"), Some("acp"));
        assert_eq!(super::acp_help_argument("  acp    Agent Client\n         --acp    Start the server"), Some("--acp"));
        assert_eq!(super::acp_help_argument("  acp\n\n         Agent Client Protocol"), None);
        assert_eq!(super::acp_help_argument("  acp    Manage Agent Client\n  protocol    Show configuration"), None);
        assert_eq!(super::acp_help_argument("See the --acp compatibility issue"), None);
    }

    #[test]
    fn parses_marked_unix_shell_path_ignoring_motd_noise() {
        let raw = "Welcome to zsh!\n__SPACRON_PATH_START__/home/alice/.opencode/bin:/home/alice/.local/bin:/usr/bin__SPACRON_PATH_END__\nbye";
        assert_eq!(
            parse_marked_shell_path(raw),
            vec![
                PathBuf::from("/home/alice/.opencode/bin"),
                PathBuf::from("/home/alice/.local/bin"),
                PathBuf::from("/usr/bin"),
            ]
        );
        assert!(parse_marked_shell_path("no markers here").is_empty());
    }

    #[test]
    fn unix_fallback_dirs_include_opencode_nvm_and_platform_brew() {
        let tmp = std::env::temp_dir().join(format!("spacron-unix-home-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join(".nvm").join("versions").join("node").join("v20.11.0").join("bin")).unwrap();
        std::fs::create_dir_all(tmp.join(".nvm").join("versions").join("node").join("v22.14.0").join("bin")).unwrap();
        std::fs::create_dir_all(tmp.join(".nvm").join("alias")).unwrap();
        std::fs::write(tmp.join(".nvm").join("alias").join("default"), "20\n").unwrap();

        let linux = unix_fallback_dirs_from(&tmp, false);
        assert!(linux.contains(&tmp.join(".opencode/bin")));
        assert!(linux.contains(&tmp.join(".local/bin")));
        assert!(linux.contains(&tmp.join(".local/share/pnpm")));
        assert!(linux.contains(&PathBuf::from("/home/linuxbrew/.linuxbrew/bin")));
        assert!(linux.contains(&PathBuf::from("/snap/bin")));

        // nvm default alias (v20) ranks ahead of v22, and both are present.
        let v20 = tmp.join(".nvm").join("versions").join("node").join("v20.11.0").join("bin");
        let v22 = tmp.join(".nvm").join("versions").join("node").join("v22.14.0").join("bin");
        let idx20 = linux.iter().position(|p| p == &v20).expect("v20 present");
        let idx22 = linux.iter().position(|p| p == &v22).expect("v22 present");
        assert!(idx20 < idx22);

        let mac = unix_fallback_dirs_from(&tmp, true);
        assert!(mac.contains(&tmp.join(".opencode/bin")));
        assert!(mac.contains(&PathBuf::from("/opt/homebrew/bin")));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
